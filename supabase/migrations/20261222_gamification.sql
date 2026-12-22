-- Vialy UA — етап 5: гейміфікація та рейтинг водіїв тижня.
-- Виконайте цей файл у Supabase Dashboard → SQL Editor (або застосуйте через Supabase CLI).
-- Скрипт ідемпотентний: його можна запускати повторно, наявні оцінки не губляться.

-- 1. Анонімні профілі водіїв. Ідентифікація — device_id (UUID із localStorage),
--    без обов'язкової реєстрації.
create table if not exists public.driver_profiles (
  device_id text primary key
    check (device_id ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'),
  nickname text not null default 'Анонімний водій'
    check (char_length(btrim(nickname)) between 1 and 24),
  points integer not null default 0 check (points >= 0),
  weekly_points integer not null default 0 check (weekly_points >= 0),
  reports_count integer not null default 0 check (reports_count >= 0),
  helpful_votes integer not null default 0 check (helpful_votes >= 0),
  week_start date not null default (date_trunc('week', now() at time zone 'Europe/Kyiv'))::date,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

comment on table public.driver_profiles is
  'Анонімні профілі водіїв: позивні, бали, ранги та голоси «Актуально»';

comment on column public.driver_profiles.weekly_points is
  'Бали за поточний тиждень (понеділок 00:00 за Києвом); скидаються при зміні тижня';

create index if not exists driver_profiles_weekly_idx
  on public.driver_profiles (weekly_points desc, points desc, reports_count desc);

-- 2. Автор відгуку та лічильник підтверджень «Актуально» в road_reports.
alter table public.road_reports add column if not exists device_id text;
alter table public.road_reports add column if not exists author_nickname text;
alter table public.road_reports add column if not exists helpful_votes integer not null default 0;

do $$
begin
  if not exists (
    select 1
    from pg_constraint
    where conname = 'road_reports_device_id_fkey'
      and conrelid = 'public.road_reports'::regclass
  ) then
    alter table public.road_reports
      add constraint road_reports_device_id_fkey
      foreign key (device_id) references public.driver_profiles (device_id)
      on delete set null;
  end if;
end;
$$;

create index if not exists road_reports_device_id_idx
  on public.road_reports (device_id);

-- 3. Хто й який відгук уже підтвердив (захист від накрутки на рівні бази).
create table if not exists public.report_helpful_votes (
  report_id bigint not null references public.road_reports (id) on delete cascade,
  device_id text not null references public.driver_profiles (device_id) on delete cascade,
  created_at timestamptz not null default now(),
  primary key (report_id, device_id)
);

comment on table public.report_helpful_votes is
  'Підтвердження актуальності відгуків: один голос на пристрій для кожного відгуку';

-- 4. Допоміжна функція нормалізації device_id.
create or replace function public.normalize_device_id(p_device_id text)
returns text
language plpgsql
immutable
set search_path = public, pg_temp
as $$
declare
  v_id text := lower(btrim(coalesce(p_device_id, '')));
begin
  if v_id !~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' then
    raise exception 'Некоректний ідентифікатор пристрою';
  end if;
  return v_id;
end;
$$;

-- 5. Старі сигнатури функцій перед створенням актуальних.
drop function if exists public.submit_road_report(text, smallint, text[], text);
drop function if exists public.submit_road_report(text, integer, text[], text);
drop function if exists public.get_recent_road_reports(text, integer);
drop function if exists public.mark_report_helpful(bigint, text);
drop function if exists public.get_or_create_driver_profile(text);
drop function if exists public.update_driver_nickname(text, text);
drop function if exists public.get_weekly_leaderboard(text, integer);

-- 6. Профіль водія: створює запис при першому зверненні та скидає тижневі бали
--    на початку нового тижня (понеділок за київським часом).
create or replace function public.get_or_create_driver_profile(p_device_id text)
returns jsonb
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_device_id text := public.normalize_device_id(p_device_id);
  v_week date := (date_trunc('week', now() at time zone 'Europe/Kyiv'))::date;
  v_profile public.driver_profiles;
begin
  -- Вставляємо атомарно: два одночасні перші запити з одного пристрою
  -- не призведуть до помилки дублювання первинного ключа.
  insert into public.driver_profiles (device_id, week_start)
  values (v_device_id, v_week)
  on conflict (device_id) do nothing;

  select * into v_profile
    from public.driver_profiles
    where device_id = v_device_id
    for update;

  if v_profile.week_start < v_week then
    update public.driver_profiles
      set weekly_points = 0,
          week_start = v_week,
          updated_at = now()
      where device_id = v_device_id
      returning * into v_profile;
  end if;

  return to_jsonb(v_profile);
end;
$$;

comment on function public.get_or_create_driver_profile(text) is
  'Повертає профіль водія за device_id, створюючи його за потреби';

-- 7. Зміна позивного (2–24 символи).
create or replace function public.update_driver_nickname(p_device_id text, p_nickname text)
returns jsonb
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_device_id text := public.normalize_device_id(p_device_id);
  v_week date := (date_trunc('week', now() at time zone 'Europe/Kyiv'))::date;
  v_nickname text;
  v_profile public.driver_profiles;
begin
  v_nickname := regexp_replace(coalesce(p_nickname, ''), '[[:cntrl:]]', '', 'g');
  v_nickname := btrim(regexp_replace(v_nickname, '\s+', ' ', 'g'));

  if char_length(v_nickname) < 2 or char_length(v_nickname) > 24 then
    raise exception 'Позивний має містити від 2 до 24 символів';
  end if;

  insert into public.driver_profiles (device_id, week_start)
  values (v_device_id, v_week)
  on conflict (device_id) do nothing;

  update public.driver_profiles
    set nickname = v_nickname,
        weekly_points = case when week_start < v_week then 0 else weekly_points end,
        week_start = greatest(week_start, v_week),
        updated_at = now()
    where device_id = v_device_id
    returning * into v_profile;

  return to_jsonb(v_profile);
end;
$$;

comment on function public.update_driver_nickname(text, text) is
  'Оновлює позивний водія для таблиці лідерів';

-- 8. Збереження відгуку + нарахування балів + оновлення рейтингу ділянки.
--    Бали: +10 за звичайну оцінку, +20 — якщо ділянка до цього мала 0 оцінок.
--    Уся робота виконується в одній транзакції.
create or replace function public.submit_road_report(
  p_road_id text,
  p_rating integer,
  p_tags text[] default '{}',
  p_comment text default null,
  p_device_id text default null
)
returns table (
  rating numeric,
  reports_count integer,
  report jsonb,
  driver jsonb,
  points_awarded integer,
  is_pioneer boolean
)
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_report public.road_reports;
  v_driver public.driver_profiles;
  v_rating numeric(3, 2);
  v_count integer;
  v_prev_count integer;
  v_comment text;
  v_tags text[];
  v_device_id text;
  v_week date := (date_trunc('week', now() at time zone 'Europe/Kyiv'))::date;
  v_was_unrated boolean := false;
  v_has_driver boolean := false;
  v_points integer := 0;
  v_allowed_tags constant text[] := array[
    'Ями',
    'Колія',
    'Ремонт дороги',
    'Гарний асфальт',
    'Слизько'
  ];
begin
  if p_road_id is null or char_length(btrim(p_road_id)) not between 1 and 64 then
    raise exception 'Некоректний ідентифікатор ділянки';
  end if;

  if p_rating is null or p_rating < 1 or p_rating > 5 then
    raise exception 'Оцінка має бути від 1 до 5';
  end if;

  v_comment := nullif(btrim(coalesce(p_comment, '')), '');
  if v_comment is not null and char_length(v_comment) > 200 then
    raise exception 'Коментар не може бути довшим за 200 символів';
  end if;

  v_tags := coalesce(p_tags, '{}');
  if not (v_tags <@ v_allowed_tags) then
    raise exception 'Невідомий тег відгуку';
  end if;

  -- Блокуємо профіль водія (якщо він переданий), щоб паралельні оцінки
  -- з одного пристрою не загубили бали.
  if p_device_id is not null and btrim(p_device_id) <> '' then
    v_device_id := public.normalize_device_id(p_device_id);

    insert into public.driver_profiles (device_id, week_start)
    values (v_device_id, v_week)
    on conflict (device_id) do nothing;

    select * into v_driver
      from public.driver_profiles
      where device_id = v_device_id
      for update;

    v_has_driver := found;
  end if;

  -- Чи була ділянка оцінена раніше (для бонусу першопрохідця).
  select r.reports_count into v_prev_count
    from public.road_ratings r
    where r.road_id = btrim(p_road_id)
    for update;

  v_was_unrated := coalesce(v_prev_count, 0) = 0;

  insert into public.road_reports (road_id, rating, tags, comment, device_id, author_nickname)
  values (
    btrim(p_road_id),
    p_rating,
    v_tags,
    v_comment,
    v_device_id,
    case when v_has_driver then v_driver.nickname else null end
  )
  returning * into v_report;

  insert into public.road_ratings as r (road_id, rating, reports_count, updated_at)
  values (v_report.road_id, p_rating, 1, now())
  on conflict (road_id) do update
    set rating = round(
          (r.rating * r.reports_count + p_rating) / (r.reports_count + 1),
          2
        ),
        reports_count = r.reports_count + 1,
        updated_at = now()
  returning r.rating, r.reports_count into v_rating, v_count;

  if v_has_driver then
    v_points := case when v_was_unrated then 20 else 10 end;

    update public.driver_profiles as dp
      set points = dp.points + v_points,
          weekly_points = case
            when dp.week_start < v_week then v_points
            else dp.weekly_points + v_points
          end,
          week_start = v_week,
          reports_count = dp.reports_count + 1,
          updated_at = now()
      where dp.device_id = v_device_id
      returning * into v_driver;
  end if;

  return query
    select v_rating,
           v_count,
           to_jsonb(v_report),
           case when v_has_driver then to_jsonb(v_driver) else null end,
           v_points,
           v_was_unrated;
end;
$$;

comment on function public.submit_road_report(text, integer, text[], text, text) is
  'Додає відгук водія, атомарно оновлює рейтинг ділянки та нараховує бали водію';

-- 9. Останні відгуки ділянки разом із позивним, рангом і підтвердженнями авторів.
create or replace function public.get_recent_road_reports(
  p_road_id text,
  p_limit integer default 3
)
returns table (
  id bigint,
  road_id text,
  rating smallint,
  tags text[],
  comment text,
  created_at timestamptz,
  device_id text,
  author_nickname text,
  helpful_votes integer,
  author_reports_count integer
)
language sql
security definer
set search_path = public, pg_temp
as $$
  select rr.id,
         rr.road_id,
         rr.rating,
         rr.tags,
         rr.comment,
         rr.created_at,
         rr.device_id,
         coalesce(
           nullif(btrim(dp.nickname), ''),
           nullif(btrim(rr.author_nickname), ''),
           'Анонімний водій'
         ) as author_nickname,
         rr.helpful_votes,
         coalesce(dp.reports_count, 0) as author_reports_count
  from public.road_reports rr
  left join public.driver_profiles dp on dp.device_id = rr.device_id
  where rr.road_id = p_road_id
  order by rr.created_at desc, rr.id desc
  limit greatest(1, least(coalesce(p_limit, 3), 50));
$$;

comment on function public.get_recent_road_reports(text, integer) is
  'Останні відгуки ділянки з даними автора для картки дороги';

-- 10. Підтвердження «Актуально»: один голос на пристрій для кожного відгуку,
--     автору відгуку збільшується helpful_votes. Власний відгук підтвердити не можна.
create or replace function public.mark_report_helpful(p_report_id bigint, p_device_id text)
returns table (
  helpful_votes integer,
  already_voted boolean
)
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_device_id text := public.normalize_device_id(p_device_id);
  v_week date := (date_trunc('week', now() at time zone 'Europe/Kyiv'))::date;
  v_report public.road_reports;
  v_inserted integer := 0;
  v_votes integer := 0;
begin
  if p_report_id is null then
    raise exception 'Некоректний ідентифікатор відгуку';
  end if;

  select * into v_report
    from public.road_reports
    where id = p_report_id
    for update;

  if not found then
    raise exception 'Відгук не знайдено';
  end if;

  if v_report.device_id is not null and v_report.device_id = v_device_id then
    raise exception 'Не можна підтверджувати актуальність власного відгуку';
  end if;

  insert into public.driver_profiles (device_id, week_start)
  values (v_device_id, v_week)
  on conflict (device_id) do nothing;

  insert into public.report_helpful_votes (report_id, device_id)
  values (p_report_id, v_device_id)
  on conflict (report_id, device_id) do nothing;

  get diagnostics v_inserted = row_count;

  if v_inserted > 0 then
    update public.road_reports as rr
      set helpful_votes = rr.helpful_votes + 1
      where rr.id = p_report_id
      returning rr.helpful_votes into v_votes;

    if v_report.device_id is not null then
      update public.driver_profiles as dp
        set helpful_votes = dp.helpful_votes + 1,
            updated_at = now()
        where dp.device_id = v_report.device_id;
    end if;

    return query select v_votes, false;
  else
    select rr.helpful_votes into v_votes
      from public.road_reports rr
      where rr.id = p_report_id;
    return query select coalesce(v_votes, 0), true;
  end if;
end;
$$;

comment on function public.mark_report_helpful(bigint, text) is
  'Збільшує лічильник «Актуально» у відгуку та його автора (не більше одного разу на пристрій)';

-- 11. Топ-10 водіїв за балами поточного тижня.
create or replace function public.get_weekly_leaderboard(
  p_device_id text default null,
  p_limit integer default 10
)
returns table (
  place integer,
  nickname text,
  weekly_points integer,
  reports_count integer,
  helpful_votes integer,
  total_points integer,
  is_me boolean
)
language sql
security definer
set search_path = public, pg_temp
as $$
  with params as (
    select (date_trunc('week', now() at time zone 'Europe/Kyiv'))::date as week_start,
           lower(nullif(btrim(coalesce(p_device_id, '')), '')) as viewer
  ),
  scored as (
    select dp.device_id,
           dp.nickname,
           case when dp.week_start = params.week_start then dp.weekly_points else 0 end as weekly_points,
           dp.reports_count,
           dp.helpful_votes,
           dp.points,
           dp.updated_at
    from public.driver_profiles dp
    cross join params
  ),
  ranked as (
    select s.*,
           row_number() over (
             order by s.weekly_points desc,
                      s.points desc,
                      s.reports_count desc,
                      s.updated_at asc,
                      s.device_id asc
           ) as rn
    from scored s
    where s.weekly_points > 0
  )
  select r.rn::integer as place,
         r.nickname,
         r.weekly_points,
         r.reports_count,
         r.helpful_votes,
         r.points as total_points,
         (p.viewer is not null and r.device_id = p.viewer) as is_me
  from ranked r
  cross join params p
  where r.rn <= greatest(1, least(coalesce(p_limit, 10), 50))
  order by r.rn;
$$;

comment on function public.get_weekly_leaderboard(text, integer) is
  'Топ водіїв тижня за weekly_points із позначкою поточного користувача';

-- 12. Доступ для анонімного клієнта: таблиці профілів і голосів закриті,
--     читання й запис — лише через security definer функції вище.
alter table public.driver_profiles enable row level security;
alter table public.report_helpful_votes enable row level security;

revoke all on table public.driver_profiles from anon, authenticated;
revoke all on table public.report_helpful_votes from anon, authenticated;

grant execute on function public.normalize_device_id(text) to anon, authenticated;
grant execute on function public.get_or_create_driver_profile(text) to anon, authenticated;
grant execute on function public.update_driver_nickname(text, text) to anon, authenticated;
grant execute on function public.get_weekly_leaderboard(text, integer) to anon, authenticated;
grant execute on function public.mark_report_helpful(bigint, text) to anon, authenticated;
grant execute on function public.get_recent_road_reports(text, integer) to anon, authenticated;
grant execute on function public.submit_road_report(text, integer, text[], text, text)
  to anon, authenticated;

-- Оновлюємо кеш схеми PostgREST, щоб RPC стали доступні одразу.
notify pgrst, 'reload schema';
