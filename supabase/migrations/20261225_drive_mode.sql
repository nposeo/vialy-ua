-- Vialy UA — етап 11: режим «Детектор ям» (пакетні звіти поїздки).
-- Виконайте цей файл у Supabase Dashboard → SQL Editor (або застосуйте через Supabase CLI).
-- Скрипт ідемпотентний: наявні відгуки, оцінки та події зберігаються.

-- 1. Авто-детектор виставляє дробові рекомендовані оцінки (1.5, 3.0, 5.0),
--    тому road_reports.rating стає numeric(3,2) замість smallint.
do $$
declare
  v_constraint record;
begin
  for v_constraint in
    select conname
    from pg_constraint
    where conrelid = 'public.road_reports'::regclass
      and contype = 'c'
      and pg_get_constraintdef(oid) ilike '%rating%'
  loop
    execute format('alter table public.road_reports drop constraint %I', v_constraint.conname);
  end loop;
end;
$$;

alter table public.road_reports
  alter column rating type numeric(3,2) using rating::numeric(3,2);
alter table public.road_reports
  alter column rating set not null;
alter table public.road_reports
  add constraint road_reports_rating_check check (rating between 1 and 5);

-- 2. Останні відгуки повертають дробову оцінку (для тегу «Ями (авто-детектор)»).
drop function if exists public.get_recent_road_reports(text, integer);

create function public.get_recent_road_reports(
  p_road_id text,
  p_limit integer default 3
)
returns table (
  id bigint,
  road_id text,
  rating numeric(3,2),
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

grant execute on function public.get_recent_road_reports(text, integer) to anon, authenticated;

-- 3. Журнал опублікованих поїздок: ідемпотентність бонусу +30 балів.
create table if not exists public.drive_sessions (
  id uuid primary key,
  device_id text not null references public.driver_profiles (device_id) on delete cascade,
  distance_km numeric(8,2) not null default 0 check (distance_km >= 0),
  impacts_count integer not null default 0 check (impacts_count >= 0),
  segments_count integer not null default 0 check (segments_count >= 0),
  markers_count integer not null default 0 check (markers_count >= 0),
  points_awarded integer not null default 30 check (points_awarded >= 0),
  created_at timestamptz not null default now()
);

comment on table public.drive_sessions is
  'Опубліковані звіти режиму «Детектор ям»: захист від повторного нарахування +30 балів';

alter table public.drive_sessions enable row level security;
revoke all on table public.drive_sessions from anon, authenticated;

-- 4. Атомарна публікація звіту поїздки: відгуки по ділянках із тегом
--    «Ями (авто-детектор)», оновлення road_ratings, маркери вибоїн у
--    road_events та бонус +30 балів водію.
drop function if exists public.submit_drive_session(uuid, jsonb, jsonb, numeric, integer, text);

create function public.submit_drive_session(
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
    return query select '[]'::jsonb, '[]'::jsonb, to_jsonb(v_driver), 0, true;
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

    -- Рекомендована оцінка за правилами детектора: 0 → 5.0, 1–2 → 3.0, 3+ → 1.5.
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
    id,
    device_id,
    distance_km,
    impacts_count,
    segments_count,
    markers_count,
    points_awarded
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
    select v_segments_result, v_markers_result, to_jsonb(v_driver), v_points, false;
end;
$$;

comment on function public.submit_drive_session(uuid, jsonb, jsonb, numeric, integer, text) is
  'Публікує звіт детектора ям: оцінки ділянок, маркери вибоїн і бонус +30 балів водію';

grant execute on function public.submit_drive_session(uuid, jsonb, jsonb, numeric, integer, text)
  to anon, authenticated;

notify pgrst, 'reload schema';
