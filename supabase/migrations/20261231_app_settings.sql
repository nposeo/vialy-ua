-- Vialy UA — етап 18: налаштування застосунку (фідбек, підтримка, донати).
-- Виконайте цей файл у Supabase Dashboard → SQL Editor (або через Supabase CLI).
-- Читання налаштувань дозволено через RLS (SELECT), а зміни виконуються
-- лише серверними API-маршрутами зі service_role ключем.

create table if not exists public.app_settings (
  key text primary key,
  value text not null default '',
  updated_at timestamptz not null default now(),
  constraint app_settings_key_not_blank check (length(btrim(key)) > 0),
  constraint app_settings_value_length check (length(value) <= 500)
);

alter table public.app_settings enable row level security;

drop policy if exists "app_settings_public_read" on public.app_settings;
create policy "app_settings_public_read"
  on public.app_settings
  for select
  using (true);

grant select on table public.app_settings to anon, authenticated;
revoke insert, update, delete on table public.app_settings from anon, authenticated;

comment on table public.app_settings is
  'Налаштування Vialy UA (етап 18): Telegram для фідбеку, криптогаманець, картка та банки Monobank.';

insert into public.app_settings (key, value, updated_at)
values
  ('feedback_tg_username', 'MaksonXDefi', now()),
  ('support_crypto_wallet', '', now()),
  ('support_us_bank_url', '', now()),
  ('support_us_card', '', now()),
  ('support_military_bank_url', '', now())
on conflict (key) do nothing;
