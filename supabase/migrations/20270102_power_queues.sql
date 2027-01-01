-- Vialy UA — інтерактивні черги відключення світла (Черга 1.1 … 6.2).
-- Виконайте цей файл у Supabase Dashboard → SQL Editor (або через Supabase CLI).
-- Публічне читання дозволено через RLS (SELECT), а зміни виконуються
-- лише серверними API-маршрутами зі service_role ключем.

create table if not exists public.power_queues (
  city text not null check (
    city in ('dnipro', 'kyiv', 'zaporizhzhia', 'kharkiv', 'ivano-frankivsk')
  ),
  queue text not null check (
    queue in (
      '1.1', '1.2', '2.1', '2.2', '3.1', '3.2',
      '4.1', '4.2', '5.1', '5.2', '6.1', '6.2'
    )
  ),
  has_power boolean not null default true,
  schedule_text text check (
    schedule_text is null or char_length(schedule_text) <= 120
  ),
  updated_at timestamptz not null default now()
);

create unique index if not exists power_queues_city_queue_uidx
  on public.power_queues (city, queue);

create index if not exists power_queues_city_idx
  on public.power_queues (city);

alter table public.power_queues enable row level security;

drop policy if exists "power_queues_public_read" on public.power_queues;
create policy "power_queues_public_read"
  on public.power_queues
  for select
  to anon, authenticated
  using (true);

grant select on table public.power_queues to anon, authenticated;
revoke insert, update, delete on table public.power_queues from anon, authenticated;

comment on table public.power_queues is
  'Стан черг відключення світла по містах: чи є світло та години відключення.';
comment on column public.power_queues.has_power is
  'true — світло є (яскрава молния), false — світла немає.';
comment on column public.power_queues.schedule_text is
  'Години відключення або коротка примітка для черги (до 120 символів).';

-- Початкові дані: 5 міст × 12 черг. Повторний запуск не перезаписує зміни адміністратора.
insert into public.power_queues (city, queue, has_power, schedule_text, updated_at)
select c.city, q.queue, true, null, now()
from unnest(array['dnipro', 'kyiv', 'zaporizhzhia', 'kharkiv', 'ivano-frankivsk']) as c(city)
cross join unnest(array[
  '1.1', '1.2', '2.1', '2.2', '3.1', '3.2',
  '4.1', '4.2', '5.1', '5.2', '6.1', '6.2'
]) as q(queue)
on conflict (city, queue) do nothing;

notify pgrst, 'reload schema';
