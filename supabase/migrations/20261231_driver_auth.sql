-- Vialy UA — етап 20: опціональний вхід водія (Email, Google, Apple, телефон, Telegram, Phantom).
-- Скрипт ідемпотентний. Анонімна робота через device_id зберігається без змін.
-- Виконайте у Supabase Dashboard → SQL Editor (або через Supabase CLI).

-- 1. Нові поля профілю водія для прив’язаних акаунтів.
alter table public.driver_profiles add column if not exists auth_user_id uuid;
alter table public.driver_profiles add column if not exists email text;
alter table public.driver_profiles add column if not exists phone text;
alter table public.driver_profiles add column if not exists telegram_id bigint;
alter table public.driver_profiles add column if not exists telegram_username text;
alter table public.driver_profiles add column if not exists phantom_wallet text;
alter table public.driver_profiles add column if not exists avatar_url text;

create unique index if not exists driver_profiles_auth_user_idx
  on public.driver_profiles (auth_user_id)
  where auth_user_id is not null;

create unique index if not exists driver_profiles_telegram_id_idx
  on public.driver_profiles (telegram_id)
  where telegram_id is not null;

create unique index if not exists driver_profiles_phantom_wallet_idx
  on public.driver_profiles (phantom_wallet)
  where phantom_wallet is not null;

comment on column public.driver_profiles.auth_user_id is
  'ID користувача Supabase Auth, до якого прив’язано профіль водія';
comment on column public.driver_profiles.email is
  'Email акаунта (приватне поле, не віддається в публічних RPC)';
comment on column public.driver_profiles.phone is
  'Підтверджений номер телефону +380XXXXXXXXX (приватне поле)';
comment on column public.driver_profiles.telegram_id is
  'Telegram user id для входу/прив’язки';
comment on column public.driver_profiles.telegram_username is
  'Telegram @username (без @)';
comment on column public.driver_profiles.phantom_wallet is
  'Публічний ключ Phantom-гаманця (base58)';
comment on column public.driver_profiles.avatar_url is
  'URL аватара з OAuth/Telegram';

-- 2. Запити входу через Telegram deep-link (/start auth_<uuid> + підтвердження телефону).
create table if not exists public.telegram_auth_requests (
  id uuid primary key default gen_random_uuid(),
  device_id text not null
    check (device_id ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'),
  status text not null default 'pending'
    check (status in ('pending', 'completed', 'consumed', 'cancelled')),
  telegram_id bigint,
  telegram_username text,
  telegram_first_name text,
  phone text,
  link_auth_user_id uuid,
  auth_user_id uuid,
  created_at timestamptz not null default now(),
  completed_at timestamptz,
  expires_at timestamptz not null default (now() + interval '15 minutes')
);

comment on table public.telegram_auth_requests is
  'Тимчасові запити входу через Telegram-бота: очікування, підтвердження телефону, видача сесії';

create index if not exists telegram_auth_requests_device_idx
  on public.telegram_auth_requests (device_id, created_at desc);

create index if not exists telegram_auth_requests_pending_idx
  on public.telegram_auth_requests (device_id)
  where status = 'pending';

alter table public.telegram_auth_requests enable row level security;
revoke all on table public.telegram_auth_requests from anon, authenticated;

-- 3. Публічне представлення профілю: без email/phone/telegram/phantom/auth_user_id.
create or replace function public.driver_profile_public_json(p_profile public.driver_profiles)
returns jsonb
language sql
immutable
set search_path = public, pg_temp
as $$
  select case
    when p_profile.device_id is null then null
    else jsonb_build_object(
      'device_id', p_profile.device_id,
      'nickname', p_profile.nickname,
      'points', p_profile.points,
      'weekly_points', p_profile.weekly_points,
      'reports_count', p_profile.reports_count,
      'helpful_votes', p_profile.helpful_votes,
      'week_start', p_profile.week_start,
      'created_at', p_profile.created_at,
      'updated_at', p_profile.updated_at
    )
  end;
$$;

-- 4. Синхронізація/злиття профілю після входу.
--    Знаходить профіль за auth_user_id, прикріплює поточний device_id або переносить
--    локальний анонімний прогрес на канонічний device_id акаунта.
create or replace function public.sync_driver_auth_profile(
  p_auth_user_id uuid,
  p_device_id text,
  p_email text default null,
  p_phone text default null,
  p_telegram_id bigint default null,
  p_telegram_username text default null,
  p_phantom_wallet text default null,
  p_avatar_url text default null,
  p_nickname text default null
)
returns jsonb
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_device_id text := public.normalize_device_id(coalesce(p_device_id, gen_random_uuid()::text));
  v_week date := (date_trunc('week', now() at time zone 'Europe/Kyiv'))::date;
  v_account public.driver_profiles;
  v_local public.driver_profiles;
  v_canonical public.driver_profiles;
  v_nickname text := nullif(left(btrim(coalesce(p_nickname, '')), 24), '');
  v_telegram text := nullif(ltrim(btrim(coalesce(p_telegram_username, '')), '@'), '');
  v_phantom text := nullif(btrim(coalesce(p_phantom_wallet, '')), '');
begin
  if p_auth_user_id is null then
    raise exception 'Не вказано акаунт користувача';
  end if;

  if p_telegram_id is not null and exists (
    select 1 from public.driver_profiles
    where telegram_id = p_telegram_id
      and auth_user_id is distinct from p_auth_user_id
  ) then
    raise exception 'Цей Telegram уже прив’язано до іншого акаунта';
  end if;

  if v_phantom is not null and exists (
    select 1 from public.driver_profiles
    where phantom_wallet = v_phantom
      and auth_user_id is distinct from p_auth_user_id
  ) then
    raise exception 'Цей Phantom-гаманець уже прив’язано до іншого акаунта';
  end if;

  select * into v_account
    from public.driver_profiles
    where auth_user_id = p_auth_user_id
    for update;

  if found then
    v_canonical := v_account;

    if v_device_id <> v_canonical.device_id then
      select * into v_local
        from public.driver_profiles
        where device_id = v_device_id
        for update;

      if found then
        if v_local.auth_user_id is not null and v_local.auth_user_id <> p_auth_user_id then
          raise exception 'Цей пристрій уже прив’язано до іншого акаунта';
        end if;

        update public.road_reports
          set device_id = v_canonical.device_id
          where device_id = v_local.device_id;

        update public.road_events
          set device_id = v_canonical.device_id
          where device_id = v_local.device_id;

        update public.drive_sessions
          set device_id = v_canonical.device_id
          where device_id = v_local.device_id;

        insert into public.report_helpful_votes (report_id, device_id, created_at)
          select report_id, v_canonical.device_id, created_at
          from public.report_helpful_votes
          where device_id = v_local.device_id
          on conflict (report_id, device_id) do nothing;

        delete from public.report_helpful_votes
          where device_id = v_local.device_id;

        update public.driver_profiles as dp
          set points = dp.points + v_local.points,
              weekly_points = case
                when dp.week_start < v_week then
                  case when v_local.week_start = v_week then v_local.weekly_points else 0 end
                else dp.weekly_points
                  + case when v_local.week_start = v_week then v_local.weekly_points else 0 end
              end,
              week_start = v_week,
              reports_count = dp.reports_count + v_local.reports_count,
              helpful_votes = dp.helpful_votes + v_local.helpful_votes,
              nickname = case
                when btrim(coalesce(dp.nickname, '')) in ('', 'Анонімний водій')
                  and btrim(coalesce(v_local.nickname, '')) not in ('', 'Анонімний водій')
                  then v_local.nickname
                else dp.nickname
              end,
              email = coalesce(dp.email, v_local.email),
              phone = coalesce(dp.phone, v_local.phone),
              avatar_url = coalesce(dp.avatar_url, v_local.avatar_url),
              updated_at = now()
          where dp.device_id = v_canonical.device_id
          returning * into v_canonical;

        delete from public.driver_profiles
          where device_id = v_local.device_id;
      end if;
    end if;
  else
    select * into v_local
      from public.driver_profiles
      where device_id = v_device_id
      for update;

    if found then
      if v_local.auth_user_id is not null and v_local.auth_user_id <> p_auth_user_id then
        -- Пристрій уже належить іншому акаунту: створюємо окремий профіль.
        insert into public.driver_profiles (device_id, week_start)
        values (gen_random_uuid()::text, v_week)
        returning * into v_canonical;
      else
        v_canonical := v_local;
      end if;
    else
      insert into public.driver_profiles (device_id, week_start)
      values (v_device_id, v_week)
      on conflict (device_id) do nothing;

      select * into v_canonical
        from public.driver_profiles
        where device_id = v_device_id
        for update;
    end if;
  end if;

  update public.driver_profiles as dp
    set auth_user_id = p_auth_user_id,
        email = coalesce(nullif(lower(btrim(coalesce(p_email, ''))), ''), dp.email),
        phone = coalesce(nullif(btrim(coalesce(p_phone, '')), ''), dp.phone),
        telegram_id = coalesce(p_telegram_id, dp.telegram_id),
        telegram_username = coalesce(v_telegram, dp.telegram_username),
        phantom_wallet = coalesce(v_phantom, dp.phantom_wallet),
        avatar_url = coalesce(nullif(btrim(coalesce(p_avatar_url, '')), ''), dp.avatar_url),
        nickname = case
          when btrim(coalesce(dp.nickname, '')) in ('', 'Анонімний водій')
            and v_nickname is not null
            then v_nickname
          else dp.nickname
        end,
        weekly_points = case when dp.week_start < v_week then 0 else dp.weekly_points end,
        week_start = greatest(dp.week_start, v_week),
        updated_at = now()
    where dp.device_id = v_canonical.device_id
    returning * into v_canonical;

  return jsonb_build_object(
    'profile', public.driver_profile_public_json(v_canonical),
    'device_id', v_canonical.device_id,
    'linked', jsonb_build_object(
      'auth_user_id', v_canonical.auth_user_id,
      'email', v_canonical.email,
      'phone', v_canonical.phone,
      'telegram_id', v_canonical.telegram_id,
      'telegram_username', v_canonical.telegram_username,
      'phantom_wallet', v_canonical.phantom_wallet,
      'avatar_url', v_canonical.avatar_url
    )
  );
end;
$$;

comment on function public.sync_driver_auth_profile(
  uuid, text, text, text, bigint, text, text, text, text
) is
  'Прив’язує/зливає профіль водія з акаунтом Supabase Auth і повертає канонічний device_id';

revoke all on function public.sync_driver_auth_profile(
  uuid, text, text, text, bigint, text, text, text, text
) from public, anon, authenticated;
grant execute on function public.sync_driver_auth_profile(
  uuid, text, text, text, bigint, text, text, text, text
) to service_role;

-- 5. Публічні RPC повертають лише driver_profile_public_json (без приватних полів).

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

  return public.driver_profile_public_json(v_profile);
end;
$$;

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

  return public.driver_profile_public_json(v_profile);
end;
$$;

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
           case when v_has_driver then public.driver_profile_public_json(v_driver) else null end,
           v_points,
           v_was_unrated;
end;
$$;

create or replace function public.create_road_event(
  p_type text,
  p_lat double precision,
  p_lng double precision,
  p_comment text default null,
  p_device_id text default null
)
returns table (
  event jsonb,
  driver jsonb,
  points_awarded integer
)
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_device_id text := public.normalize_device_id(p_device_id);
  v_week date := (date_trunc('week', now() at time zone 'Europe/Kyiv'))::date;
  v_comment text;
  v_event public.road_events;
  v_driver public.driver_profiles;
  v_points integer := 15;
begin
  if p_type is null or p_type not in ('repair', 'ice', 'police', 'accident', 'pothole') then
    raise exception 'Невідомий тип події';
  end if;

  if p_lat is null or p_lng is null
     or p_lat::text in ('NaN', 'Infinity', '-Infinity')
     or p_lng::text in ('NaN', 'Infinity', '-Infinity')
     or p_lat < 40 or p_lat > 56
     or p_lng < 18 or p_lng > 45 then
    raise exception 'Некоректні координати події';
  end if;

  v_comment := nullif(btrim(coalesce(p_comment, '')), '');
  if v_comment is not null and char_length(v_comment) > 100 then
    raise exception 'Коментар не може бути довшим за 100 символів';
  end if;

  insert into public.driver_profiles (device_id, week_start)
  values (v_device_id, v_week)
  on conflict (device_id) do nothing;

  select * into v_driver
    from public.driver_profiles
    where device_id = v_device_id
    for update;

  insert into public.road_events (type, comment, lat, lng, expires_at, device_id)
  values (p_type, v_comment, p_lat, p_lng, now() + interval '4 hours', v_device_id)
  returning * into v_event;

  update public.driver_profiles as dp
    set points = dp.points + v_points,
        weekly_points = case
          when dp.week_start < v_week then v_points
          else dp.weekly_points + v_points
        end,
        week_start = v_week,
        updated_at = now()
    where dp.device_id = v_device_id
    returning * into v_driver;

  return query
    select to_jsonb(v_event),
           public.driver_profile_public_json(v_driver),
           v_points;
end;
$$;

create or replace function public.submit_drive_session(
  p_session_id uuid,
  p_segments jsonb,
  p_markers jsonb default '[]'::jsonb,
  p_distance_km numeric default 0,
  p_impacts_total integer default 0,
  p_device_id text default null
)
returns table (
  segments jsonb,
  markers jsonb,
  driver jsonb,
  points_awarded integer,
  already_processed boolean
)
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_device_id text := public.normalize_device_id(p_device_id);
  v_week date := (date_trunc('week', now() at time zone 'Europe/Kyiv'))::date;
  v_driver public.driver_profiles;
  v_session public.drive_sessions;
  v_segment jsonb;
  v_marker jsonb;
  v_road_id text;
  v_rating numeric(3,2);
  v_impacts integer;
  v_reports_count integer;
  v_report_id bigint;
  v_seen text[] := '{}';
  v_segments_result jsonb := '[]'::jsonb;
  v_markers_result jsonb := '[]'::jsonb;
  v_event public.road_events;
  v_points integer := 30;
  v_segments_count integer := 0;
  v_markers_count integer := 0;
  v_lat double precision;
  v_lng double precision;
  v_comment text;
begin
  if p_session_id is null then
    raise exception 'Некоректний ідентифікатор поїздки';
  end if;

  if v_device_id is null then
    raise exception 'Некоректний ідентифікатор пристрою';
  end if;

  if p_segments is null
     or jsonb_typeof(p_segments) <> 'array'
     or jsonb_array_length(p_segments) = 0 then
    raise exception 'Звіт не містить ділянок трас';
  end if;

  if jsonb_array_length(p_segments) > 100 then
    raise exception 'Забагато ділянок трас у звіті';
  end if;

  if p_markers is not null and jsonb_typeof(p_markers) <> 'array' then
    raise exception 'Некоректний список маркерів вибоїн';
  end if;

  if p_markers is not null and jsonb_array_length(p_markers) > 5 then
    raise exception 'Забагато маркерів вибоїн у звіті';
  end if;

  perform pg_advisory_xact_lock(hashtextextended(p_session_id::text, 0));

  select * into v_session
    from public.drive_sessions
    where id = p_session_id;

  if found then
    select * into v_driver
      from public.driver_profiles
      where device_id = v_device_id;
    return query
      select '[]'::jsonb,
             '[]'::jsonb,
             public.driver_profile_public_json(v_driver),
             0,
             true;
    return;
  end if;

  insert into public.driver_profiles (device_id, week_start)
  values (v_device_id, v_week)
  on conflict (device_id) do nothing;

  select * into v_driver
    from public.driver_profiles
    where device_id = v_device_id
    for update;

  for v_segment in select value from jsonb_array_elements(p_segments)
  loop
    v_road_id := btrim(coalesce(v_segment->>'roadId', ''));
    if char_length(v_road_id) not between 1 and 64 then
      raise exception 'Некоректний ідентифікатор ділянки траси';
    end if;

    if v_road_id = any(v_seen) then
      raise exception 'Ділянка траси повторюється у звіті';
    end if;
    v_seen := array_append(v_seen, v_road_id);

    begin
      v_impacts := (v_segment->>'impactsCount')::integer;
    exception when others then
      raise exception 'Некоректна кількість ям на ділянці';
    end;

    if v_impacts is null or v_impacts < 0 or v_impacts > 500 then
      raise exception 'Некоректна кількість ям на ділянці';
    end if;

    v_rating := case
      when v_impacts = 0 then 5.0::numeric(3,2)
      when v_impacts <= 2 then 3.0::numeric(3,2)
      else 1.5::numeric(3,2)
    end;

    insert into public.road_reports (road_id, rating, tags, comment, device_id, author_nickname)
    values (
      v_road_id,
      v_rating,
      array['Ями (авто-детектор)'],
      null,
      v_device_id,
      v_driver.nickname
    )
    returning id into v_report_id;

    insert into public.road_ratings as r (road_id, rating, reports_count, updated_at)
    values (v_road_id, v_rating, 1, now())
    on conflict (road_id) do update
      set rating = round(
            (r.rating * r.reports_count + v_rating) / (r.reports_count + 1),
            2
          ),
          reports_count = r.reports_count + 1,
          updated_at = now()
    returning r.reports_count into v_reports_count;

    v_segments_result := v_segments_result || jsonb_build_array(jsonb_build_object(
      'roadId', v_road_id,
      'rating', v_rating,
      'reportsCount', v_reports_count,
      'impactsCount', v_impacts,
      'reportId', v_report_id
    ));
  end loop;

  v_segments_count := jsonb_array_length(v_segments_result);

  if p_markers is not null then
    for v_marker in select value from jsonb_array_elements(p_markers)
    loop
      begin
        v_lat := (v_marker->>'lat')::double precision;
        v_lng := (v_marker->>'lng')::double precision;
      exception when others then
        raise exception 'Некоректні координати маркера вибоїни';
      end;

      if v_lat is null or v_lng is null
         or v_lat::text in ('NaN', 'Infinity', '-Infinity')
         or v_lng::text in ('NaN', 'Infinity', '-Infinity')
         or v_lat < 40 or v_lat > 56
         or v_lng < 18 or v_lng > 45 then
        raise exception 'Некоректні координати маркера вибоїни';
      end if;

      v_comment := nullif(left(btrim(coalesce(v_marker->>'comment', '')), 100), '');

      insert into public.road_events (type, comment, lat, lng, expires_at, device_id)
      values ('pothole', v_comment, v_lat, v_lng, now() + interval '4 hours', v_device_id)
      returning * into v_event;

      v_markers_result := v_markers_result || jsonb_build_array(to_jsonb(v_event));
    end loop;
  end if;

  v_markers_count := jsonb_array_length(v_markers_result);

  update public.driver_profiles as dp
    set points = dp.points + v_points,
        weekly_points = case
          when dp.week_start < v_week then v_points
          else dp.weekly_points + v_points
        end,
        week_start = v_week,
        reports_count = dp.reports_count + v_segments_count,
        updated_at = now()
    where dp.device_id = v_device_id
    returning * into v_driver;

  insert into public.drive_sessions (
    id, device_id, distance_km, impacts_count, segments_count, markers_count, points_awarded
  ) values (
    p_session_id,
    v_device_id,
    greatest(0, least(coalesce(p_distance_km, 0), 5000)),
    greatest(0, coalesce(p_impacts_total, 0)),
    v_segments_count,
    v_markers_count,
    v_points
  );

  return query
    select v_segments_result,
           v_markers_result,
           public.driver_profile_public_json(v_driver),
           v_points,
           false;
end;
$$;

create or replace function public.submit_road_paint(
  p_road_ids text[],
  p_rating numeric,
  p_device_id text default null
)
returns table (
  segments jsonb,
  driver jsonb,
  points_awarded integer
)
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_device_id text := public.normalize_device_id(p_device_id);
  v_week date := (date_trunc('week', now() at time zone 'Europe/Kyiv'))::date;
  v_driver public.driver_profiles;
  v_road_id text;
  v_report_id bigint;
  v_reports_count integer;
  v_rating numeric(3,2) := round(p_rating, 2);
  v_segments_result jsonb := '[]'::jsonb;
  v_segments_count integer := 0;
  v_points integer := 0;
begin
  if p_rating is null or v_rating is null or v_rating not in (1.50, 3.00, 4.50) then
    raise exception 'Некоректна оцінка відрізка';
  end if;

  if v_device_id is null then
    raise exception 'Некоректний ідентифікатор пристрою';
  end if;

  if p_road_ids is null or coalesce(array_length(p_road_ids, 1), 0) = 0 then
    raise exception 'Виділіть хоча б одну ділянку дороги';
  end if;

  if array_length(p_road_ids, 1) > 50 then
    raise exception 'Забагато ділянок в одній оцінці';
  end if;

  insert into public.driver_profiles (device_id, week_start)
  values (v_device_id, v_week)
  on conflict (device_id) do nothing;

  select * into v_driver
    from public.driver_profiles
    where device_id = v_device_id
    for update;

  for v_road_id in
    select distinct btrim(t.road_id)
      from unnest(p_road_ids) as t(road_id)
  loop
    if char_length(v_road_id) not between 1 and 64 then
      raise exception 'Некоректний ідентифікатор ділянки траси';
    end if;

    insert into public.road_reports (road_id, rating, tags, comment, device_id, author_nickname)
    values (
      v_road_id,
      v_rating,
      array['Оцінка відрізка'],
      null,
      v_device_id,
      v_driver.nickname
    )
    returning id into v_report_id;

    insert into public.road_ratings as r (road_id, rating, reports_count, updated_at)
    values (v_road_id, v_rating, 1, now())
    on conflict (road_id) do update
      set rating = round(
            (r.rating * r.reports_count + v_rating) / (r.reports_count + 1),
            2
          ),
          reports_count = r.reports_count + 1,
          updated_at = now()
    returning r.reports_count into v_reports_count;

    v_segments_result := v_segments_result || jsonb_build_array(jsonb_build_object(
      'roadId', v_road_id,
      'rating', v_rating,
      'reportsCount', v_reports_count,
      'reportId', v_report_id
    ));
    v_segments_count := v_segments_count + 1;
  end loop;

  v_points := least(v_segments_count * 5, 50);

  update public.driver_profiles as dp
    set points = dp.points + v_points,
        weekly_points = case
          when dp.week_start < v_week then v_points
          else dp.weekly_points + v_points
        end,
        week_start = v_week,
        reports_count = dp.reports_count + v_segments_count,
        updated_at = now()
    where dp.device_id = v_device_id
    returning * into v_driver;

  return query
    select v_segments_result,
           public.driver_profile_public_json(v_driver),
           v_points;
end;
$$;

grant execute on function public.driver_profile_public_json(public.driver_profiles)
  to anon, authenticated;

notify pgrst, 'reload schema';
