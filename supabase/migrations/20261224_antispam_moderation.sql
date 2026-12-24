-- Vialy UA — етап 9: антиспам, серверні ліміти та народна модерація.
-- Виконайте цей файл у Supabase Dashboard → SQL Editor (або застосуйте через Supabase CLI).
-- Скрипт ідемпотентний: сумісний із частково створеними об'єктами етапу 9
-- (spam_logs, reports_flag, is_hidden) і не втрачає наявні відгуки та події.

-- 1. Журнал дій для rate limiting (5 оцінок / 3 події за 60 хвилин).
create table if not exists public.spam_logs (
  id uuid primary key default gen_random_uuid(),
  client_hash text not null,
  action_type text not null,
  created_at timestamptz not null default now()
);

alter table public.spam_logs add column if not exists id uuid default gen_random_uuid();
alter table public.spam_logs add column if not exists client_hash text;
alter table public.spam_logs add column if not exists action_type text;
alter table public.spam_logs add column if not exists created_at timestamptz default now();

alter table public.spam_logs alter column id set default gen_random_uuid();
alter table public.spam_logs alter column created_at set default now();

update public.spam_logs set created_at = now() where created_at is null;
update public.spam_logs set client_hash = '' where client_hash is null;
update public.spam_logs set action_type = 'unknown' where action_type is null;

create index if not exists spam_logs_client_action_created_idx
  on public.spam_logs (client_hash, action_type, created_at desc);

-- 2. Лічильник скарг і прапорець приховування для відгуків і живих подій.
alter table public.road_reports add column if not exists reports_flag integer not null default 0;
alter table public.road_reports add column if not exists is_hidden boolean not null default false;
alter table public.road_events add column if not exists reports_flag integer not null default 0;
alter table public.road_events add column if not exists is_hidden boolean not null default false;

update public.road_reports set reports_flag = 0 where reports_flag is null;
update public.road_reports set is_hidden = false where is_hidden is null;
update public.road_events set reports_flag = 0 where reports_flag is null;
update public.road_events set is_hidden = false where is_hidden is null;

-- 3. RLS і доступ: назовні видно лише не приховані записи; spam_logs закритий.
alter table public.road_reports enable row level security;
alter table public.road_events enable row level security;
alter table public.spam_logs enable row level security;

-- Прибираємо всі старі політики на цих таблицях, щоб жодна з них
-- не повертала приховані записи чи не відкривала spam_logs.
do $$
declare
  v_policy record;
begin
  for v_policy in
    select tablename, policyname
    from pg_policies
    where schemaname = 'public'
      and tablename in ('road_reports', 'road_events', 'spam_logs')
  loop
    execute format('drop policy if exists %I on public.%I', v_policy.policyname, v_policy.tablename);
  end loop;
end;
$$;

create policy "road_reports_public_read"
  on public.road_reports for select
  to anon, authenticated
  using (is_hidden = false);

create policy "road_events_public_read"
  on public.road_events for select
  to anon, authenticated
  using (expires_at > now() and is_hidden = false);

revoke all on table public.road_reports from anon, authenticated;
revoke all on table public.road_events from anon, authenticated;
revoke all on table public.spam_logs from anon, authenticated;
grant select on table public.road_reports to anon, authenticated;
grant select on table public.road_events to anon, authenticated;

-- 4. Оновлені останні відгуки: приховані записи більше не повертаються.
drop function if exists public.get_recent_road_reports(text, integer);

create function public.get_recent_road_reports(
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
    and rr.is_hidden = false
  order by rr.created_at desc, rr.id desc
  limit greatest(1, least(coalesce(p_limit, 3), 50));
$$;

comment on function public.get_recent_road_reports(text, integer) is
  'Останні не приховані відгуки ділянки з даними автора для картки дороги';

-- 5. Атомарна перевірка ліміту + запис спроби в spam_logs.
drop function if exists public.consume_spam_slot(text, text, integer, integer);

create function public.consume_spam_slot(
  p_client_hash text,
  p_action_type text,
  p_limit integer,
  p_window_minutes integer default 60
)
returns jsonb
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_hash text := btrim(coalesce(p_client_hash, ''));
  v_action text := btrim(coalesce(p_action_type, ''));
  v_limit integer := greatest(1, least(coalesce(p_limit, 5), 100));
  v_minutes integer := greatest(1, least(coalesce(p_window_minutes, 60), 1440));
  v_window interval := make_interval(mins => v_minutes);
  v_count integer;
  v_oldest timestamptz;
  v_retry integer;
begin
  if v_hash = '' or char_length(v_hash) > 128 then
    raise exception 'Некоректний ідентифікатор клієнта';
  end if;
  if v_action = '' or char_length(v_action) > 64 then
    raise exception 'Некоректний тип дії';
  end if;

  perform pg_advisory_xact_lock(hashtextextended(v_hash || ':' || v_action, 0));

  select count(*)::integer, min(created_at)
    into v_count, v_oldest
    from public.spam_logs
    where client_hash = v_hash
      and action_type = v_action
      and created_at > now() - v_window;

  if v_count >= v_limit then
    v_retry := greatest(
      1,
      ceil(extract(epoch from (coalesce(v_oldest, now()) + v_window - now())))::integer
    );
    return jsonb_build_object(
      'allowed', false,
      'remaining', 0,
      'retry_after_seconds', v_retry
    );
  end if;

  insert into public.spam_logs (client_hash, action_type)
  values (v_hash, v_action);

  return jsonb_build_object(
    'allowed', true,
    'remaining', greatest(0, v_limit - v_count - 1),
    'retry_after_seconds', 0
  );
end;
$$;

comment on function public.consume_spam_slot(text, text, integer, integer) is
  'Атомарно перевіряє ліміт дій клієнта у вікні та логує спробу в spam_logs';

-- 6. Скарга на відгук: +1 до reports_flag, після 3 скарг is_hidden = true.
drop function if exists public.flag_road_report(bigint);

create function public.flag_road_report(p_report_id bigint)
returns jsonb
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_report public.road_reports;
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

  v_report.reports_flag := least(coalesce(v_report.reports_flag, 0) + 1, 100);
  if v_report.reports_flag >= 3 then
    v_report.is_hidden := true;
  end if;

  update public.road_reports
    set reports_flag = v_report.reports_flag,
        is_hidden = v_report.is_hidden
    where id = p_report_id;

  return jsonb_build_object(
    'reports_flag', v_report.reports_flag,
    'is_hidden', v_report.is_hidden,
    'hidden', v_report.is_hidden
  );
end;
$$;

comment on function public.flag_road_report(bigint) is
  'Збільшує reports_flag відгуку; після 3 скарг автоматично приховує його';

-- 7. Скарга на живу подію: +1 до reports_flag, після 3 скарг is_hidden = true
--    і expires_at = now(), щоб подія миттєво зникла з карти.
drop function if exists public.flag_road_event(bigint);

create function public.flag_road_event(p_event_id bigint)
returns jsonb
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_event public.road_events;
begin
  if p_event_id is null then
    raise exception 'Некоректний ідентифікатор події';
  end if;

  select * into v_event
    from public.road_events
    where id = p_event_id
    for update;

  if not found then
    raise exception 'Подію не знайдено';
  end if;

  v_event.reports_flag := least(coalesce(v_event.reports_flag, 0) + 1, 100);
  if v_event.reports_flag >= 3 then
    v_event.is_hidden := true;
    v_event.expires_at := least(v_event.expires_at, now());
  end if;

  update public.road_events
    set reports_flag = v_event.reports_flag,
        is_hidden = v_event.is_hidden,
        expires_at = v_event.expires_at
    where id = p_event_id;

  return jsonb_build_object(
    'reports_flag', v_event.reports_flag,
    'is_hidden', v_event.is_hidden,
    'hidden', v_event.is_hidden
  );
end;
$$;

comment on function public.flag_road_event(bigint) is
  'Збільшує reports_flag події; після 3 скарг приховує подію та завершує її дію';

-- 8. Права на виконання нових RPC для анонімного клієнта.
grant execute on function public.consume_spam_slot(text, text, integer, integer)
  to anon, authenticated;
grant execute on function public.flag_road_report(bigint) to anon, authenticated;
grant execute on function public.flag_road_event(bigint) to anon, authenticated;
grant execute on function public.get_recent_road_reports(text, integer) to anon, authenticated;

notify pgrst, 'reload schema';
