# Етап 20 — опціональний вхід водія (Email, Google, Apple, телефон, Telegram, Phantom)

## Мета
Дати водієві можливість зберегти бали/ранг/прогрес в акаунті та увійти з іншого пристрою,
не блокуючи анонімну роботу карти й оцінок через `device_id`.

## Архітектура
- **Єдина сесія — Supabase Auth** (cookie-based PKCE через `@supabase/ssr`):
  Google/Apple OAuth, Email magic link/OTP або пароль, телефон OTP.
- **Telegram і Phantom** створюють/використовують синтетичного Supabase Auth користувача
  (`telegram-<id>@auth.vialy.ua`, `phantom-<wallet>@auth.vialy.ua`) через admin `generateLink`
  і встановлюють справжню cookie-сесію через `verifyOtp(token_hash)`. Прив’язка до вже
  залогованого акаунта (`link: true`) не змінює сесію, а лише оновлює профіль.
- **Профіль** зберігається в `driver_profiles` (PK `device_id`). Нові колонки:
  `auth_user_id`, `email`, `phone`, `telegram_id`, `telegram_username`, `phantom_wallet`, `avatar_url`.
- **Злиття**: SQL-функція `sync_driver_auth_profile(...)` (service_role):
  - знаходить профіль за `auth_user_id`;
  - якщо акаунта ще немає — прив’язує поточний `device_id` до акаунта;
  - якщо акаунт уже існує на іншому `device_id` — переносить `road_reports` і
    `report_helpful_votes`, сумує бали/тижневі бали/відгуки/голоси, видаляє тимчасовий
    профіль пристрою й повертає канонічний `device_id`.
- **Приватність**: публічні RPC (`get_or_create_driver_profile`, `update_driver_nickname`,
  `submit_road_report`, `create_road_event`, `submit_drive_session`, `submit_road_paint`)
  повертають лише публічні поля через `driver_profile_public_json(...)`; email/phone/
  telegram/phantom віддаються лише автентифікованому власнику через `/api/auth/profile`.
- **Після виходу** клієнт ротує локальний `vialy:device-id`, щоб анонімний режим не мав
  доступу до балів акаунта.

## Задачі
1. TDD-тести: `tests/authValidation.test.mjs`, `tests/authCrypto.test.mjs` (Telegram hash,
   Phantom nonce/підпис, телефон/email, deep-link, SQL-міграція).
2. `src/lib/authValidation.ts` — чисті валідатори (телефон +380, email, SMS-помилки, UUID, next).
3. `src/lib/authCrypto.ts` — перевірка Telegram Login Widget hash, Phantom nonce + підпис
   (`tweetnacl`, `bs58`, `node:crypto`), `resolveAuthSecret`.
4. `src/lib/telegram.ts` — deep-link `auth_<uuid>`, тексти/клавіатура підтвердження телефону.
5. Міграція `supabase/migrations/20261231_driver_auth.sql` + санітизація публічних RPC.
6. Сервер: `supabaseAuthServer.ts`, `authServer.ts`, `/auth/callback`, `/api/auth/profile`,
   `/api/auth/logout`, `/api/auth/telegram` (widget hash + deep-link start/poll),
   `/api/auth/phantom`, розширення Telegram webhook (`/start auth_...`, `contact`).
7. Клієнт: `supabaseAuth.ts`, `authService.ts`, `gamificationService.ts` (нові поля, ротація
   device_id), `AuthModal.tsx`, `UserProfileModal.tsx`, `AuthAccountButton.tsx`, інтеграція в
   `HomeClient.tsx`, хаки `useTelegramAuthFlow` / `usePhantomAuthFlow`.
8. Перевірки: `npm test`, `npm run typecheck`, `npm run lint`, `npm run build`; коміт і push.

## UX
- Кнопка «👤 Увійти» / чип акаунта (аватар, позивний, ранг) — праворуч зверху біля кубка.
- `AuthModal`: Google, Apple, вкладки Email/Телефон, Telegram і Phantom; українські помилки;
  якщо SMS недоступне — підказка про безкоштовний вхід через Telegram-бота.
- `UserProfileModal`: статистика, статус Email/телефону/Telegram/Phantom, прив’язка Telegram
  та Phantom до поточного акаунта, «Вийти з акаунту».

## Екологічні змінні
- Уже є: `NEXT_PUBLIC_SUPABASE_URL`, `NEXT_PUBLIC_SUPABASE_ANON_KEY`,
  `SUPABASE_SERVICE_ROLE_KEY`, `TELEGRAM_BOT_TOKEN`, `NEXT_PUBLIC_TELEGRAM_BOT_USERNAME`,
  `NEXT_PUBLIC_SITE_URL`.
- Новe (необов’язкове): `AUTH_SESSION_SECRET` — секрет HMAC для nonce Phantom
  (fallback: `SUPABASE_SERVICE_ROLE_KEY`).
- У Supabase Dashboard увімкнути провайдери Google/Apple/Email/Phone за потреби та додати
  `/auth/callback` у Redirect URLs.
