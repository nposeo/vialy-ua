-- Vialy UA — етап 15: пакетна оцінка відрізка дороги («🖌️ Оцінити відрізок»).
-- Виконайте цей файл у Supabase Dashboard → SQL Editor (або застосовте через Supabase CLI).
-- Скрипт ідемпотентний: наявні оцінки, відгуки, події та профілі зберігаються.

-- 1. Дробові оцінки 4.5 / 3.0 / 1.5 для road_reports (якщо міграцію етапу 11
--    ще не застосовано, цей блок підготує сховище самостійно).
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

-- 2. Останні відгуки повертають дробову оцінку.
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

-- 3. Атомарна пакетна оцінка відрізка: один відгук на кожну ділянку,
--    оновлення road_ratings і бонус +5 балів за ділянку (максимум +50).
drop function if exists public.submit_road_paint(text[], numeric, text);

create function public.submit_road_paint(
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

  if array_length(p_road_ids, 1) > 200 then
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
    select v_segments_result, to_jsonb(v_driver), v_points;
end;
$$;

comment on function public.submit_road_paint(text[], numeric, text) is
  'Пакетно оцінює відрізок дороги: оновлює road_ratings, додає відгуки та бонусні бали водію';

grant execute on function public.submit_road_paint(text[], numeric, text)
  to anon, authenticated;

notify pgrst, 'reload schema';
