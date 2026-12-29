-- Vialy UA — етап 17: інтерактивний моніторинг статусу мостів (Київ, Дніпро та інші міста).
-- Виконайте цей файл у Supabase Dashboard → SQL Editor (або через Supabase CLI).
-- Публічне читання статусів дозволено через RLS (SELECT), а зміни виконуються
-- лише серверними API-маршрутами зі service_role ключем.

create table if not exists public.bridges (
  id text primary key,
  city text not null check (city in ('kyiv', 'dnipro')),
  name text not null,
  lat double precision not null,
  lng double precision not null,
  right_bank text not null default 'open' check (right_bank in ('open', 'restricted', 'closed')),
  left_bank text not null default 'open' check (left_bank in ('open', 'restricted', 'closed')),
  public_transport text not null default 'open' check (public_transport in ('open', 'restricted', 'closed')),
  metro text not null default 'none' check (metro in ('open', 'restricted', 'closed', 'none')),
  pedestrian text not null default 'open' check (pedestrian in ('open', 'restricted', 'closed', 'none')),
  comment text,
  source_name text,
  updated_at timestamptz not null default now(),
  constraint bridges_name_not_blank check (length(btrim(name)) > 0),
  constraint bridges_comment_length check (comment is null or length(comment) <= 200)
);

create index if not exists bridges_city_idx on public.bridges (city);
create index if not exists bridges_updated_at_idx on public.bridges (updated_at desc);

alter table public.bridges enable row level security;

drop policy if exists "bridges_public_read" on public.bridges;
create policy "bridges_public_read"
  on public.bridges
  for select
  using (true);

grant select on table public.bridges to anon, authenticated;
revoke insert, update, delete on table public.bridges from anon, authenticated;

comment on table public.bridges is
  'Моніторинг доступності мостів (Vialy UA, етап 17): 5 індикаторів, коментар і час оновлення.';
comment on column public.bridges.right_bank is
  'Рух на правий берег: open (відчинено) / restricted (обмежено) / closed (зачинено).';
comment on column public.bridges.left_bank is
  'Рух на лівий берег: open / restricted / closed.';
comment on column public.bridges.public_transport is
  'Громадський транспорт: open (курсує) / restricted (обмежено) / closed (не курсує).';
comment on column public.bridges.metro is
  'Метро: open / restricted / closed / none (не застосовується).';
comment on column public.bridges.pedestrian is
  'Піший прохід: open / restricted / closed / none (не застосовується).';
comment on column public.bridges.source_name is
  'Джерело останнього оновлення, наприклад «Мости Києва (@mostykyiv)».';

-- Початкові дані: 6 мостів Києва та 6 мостів Дніпра.
insert into public.bridges
  (id, city, name, lat, lng, right_bank, left_bank, public_transport, metro, pedestrian, comment, source_name, updated_at)
values
  ('kyiv-pivnichnyi', 'kyiv', 'Північний міст', 50.49068, 30.53591, 'open', 'open', 'open', 'none', 'open', null, null, now()),
  ('kyiv-podilskyi', 'kyiv', 'Подільсько-Воскресенський мостовий перехід', 50.47287, 30.53473, 'open', 'open', 'open', 'none', 'open', null, null, now()),
  ('kyiv-metro', 'kyiv', 'Міст Метро', 50.44284, 30.56573, 'open', 'open', 'open', 'open', 'none', null, null, now()),
  ('kyiv-paton', 'kyiv', 'Міст Патона', 50.42728, 30.58203, 'open', 'open', 'open', 'none', 'open', null, null, now()),
  ('kyiv-darnytskyi', 'kyiv', 'Дарницький міст', 50.41580, 30.58577, 'open', 'open', 'open', 'none', 'open', null, null, now()),
  ('kyiv-pivdennyi', 'kyiv', 'Південний міст', 50.39503, 30.58694, 'open', 'open', 'open', 'open', 'open', null, null, now()),
  ('dnipro-tsentralnyi', 'dnipro', 'Центральний міст', 48.47605, 35.05596, 'open', 'open', 'open', 'none', 'open', null, null, now()),
  ('dnipro-amurskyi', 'dnipro', 'Амурський міст (Старий)', 48.48674, 35.02756, 'open', 'open', 'open', 'none', 'open', null, null, now()),
  ('dnipro-merefo-khersonskyi', 'dnipro', 'Мерефо-Херсонський міст', 48.46625, 35.08266, 'open', 'open', 'open', 'none', 'open', null, null, now()),
  ('dnipro-kaydatskyi', 'dnipro', 'Кайдацький міст', 48.49854, 34.96795, 'open', 'open', 'open', 'none', 'open', null, null, now()),
  ('dnipro-pivdennyi', 'dnipro', 'Південний міст', 48.41031, 35.09595, 'open', 'open', 'open', 'none', 'open', null, null, now()),
  ('dnipro-ust-samarskyi', 'dnipro', 'Усть-Самарський міст', 48.45114, 35.12418, 'open', 'open', 'open', 'none', 'open', null, null, now())
on conflict (id) do nothing;
