import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';

import {
  TELEGRAM_SUBSCRIBE_BUTTON_LABEL,
  buildTelegramAlreadySubscribedMessage,
  buildTelegramAuthContactKeyboard,
  buildTelegramAuthDeepLink,
  buildTelegramAuthPhonePromptMessage,
  buildTelegramAuthSuccessMessage,
  buildTelegramRoadDegradationMessage,
  buildTelegramRoadEventMessage,
  buildTelegramRoadNotFoundMessage,
  buildTelegramSubscribedMessage,
  buildTelegramSubscriptionUrl,
  buildTelegramSubscriptionsEmptyMessage,
  buildTelegramSubscriptionsListMessage,
  buildTelegramUnknownInputMessage,
  buildTelegramUnsubscribedMessage,
  buildTelegramUnsubscribeKeyboard,
  buildTelegramWelcomeMessage,
  decodeTelegramAuthStart,
  decodeTelegramStartRoadRef,
  encodeTelegramAuthStart,
  encodeTelegramStartRoadRef,
  escapeTelegramHtml,
  normalizeTelegramRoadRef,
  normalizeTelegramUsername,
  shouldNotifyRoadDegradation,
} from '../src/lib/telegram.ts';

test('telegram: нормалізація номера траси (латиниця, регістр, пробіли, дефіси)', () => {
  assert.equal(normalizeTelegramRoadRef('M-05'), 'М-05');
  assert.equal(normalizeTelegramRoadRef('h-08'), 'Н-08');
  assert.equal(normalizeTelegramRoadRef('p51'), 'Р-51');
  assert.equal(normalizeTelegramRoadRef(' t - 04 - 01 '), 'Т-04-01');
  assert.equal(normalizeTelegramRoadRef('Н\u201331'), 'Н-31');
  assert.equal(normalizeTelegramRoadRef('  '), '');
  assert.equal(normalizeTelegramRoadRef(null), '');
  assert.equal(normalizeTelegramRoadRef(42), '');
});

test('telegram: декодування deep-link payload та username бота', () => {
  assert.equal(normalizeTelegramRoadRef(encodeURIComponent('Н-31')), 'Н-31');
  assert.equal(normalizeTelegramUsername('@vialy_ua_bot'), 'vialy_ua_bot');
  assert.equal(normalizeTelegramUsername('  vialy_ua_bot '), 'vialy_ua_bot');
  assert.equal(normalizeTelegramUsername(null), '');
});

test('telegram: deep-link URL містить лише ASCII [A-Za-z0-9_] у start', () => {
  assert.equal(encodeTelegramStartRoadRef('М-05'), 'M_05');
  assert.equal(encodeTelegramStartRoadRef('Н-08'), 'H_08');
  assert.equal(encodeTelegramStartRoadRef('Р-51'), 'P_51');
  assert.equal(encodeTelegramStartRoadRef('Т-04-01'), 'T_04_01');
  assert.equal(encodeTelegramStartRoadRef('m-05'), 'M_05');
  assert.equal(encodeTelegramStartRoadRef(''), '');

  const url = buildTelegramSubscriptionUrl('М-05', '@vialy_ua_bot');
  assert.equal(url, 'https://t.me/vialy_ua_bot?start=road_M_05');
  assert.match(url, /\?start=road_[A-Za-z0-9_]+$/);
  assert.equal(
    buildTelegramSubscriptionUrl('Т-04-01', 'vialy_ua_bot'),
    'https://t.me/vialy_ua_bot?start=road_T_04_01',
  );
  assert.equal(buildTelegramSubscriptionUrl('', 'vialy_ua_bot'), '');
  assert.equal(buildTelegramSubscriptionUrl('Н-08', ''), '');
  assert.equal(buildTelegramSubscriptionUrl('Н-08', null), '');
});

test('telegram: декодування /start road_M_05 та сумісних форматів', () => {
  assert.equal(decodeTelegramStartRoadRef('road_M_05'), 'М-05');
  assert.equal(decodeTelegramStartRoadRef('road_H_08'), 'Н-08');
  assert.equal(decodeTelegramStartRoadRef('road_P_51'), 'Р-51');
  assert.equal(decodeTelegramStartRoadRef('road_T_04_01'), 'Т-04-01');
  assert.equal(decodeTelegramStartRoadRef('road_M-05'), 'М-05');
  assert.equal(decodeTelegramStartRoadRef('road_Н-31'), 'Н-31');
  assert.equal(decodeTelegramStartRoadRef(encodeURIComponent('road_М-05')), 'М-05');
  assert.equal(decodeTelegramStartRoadRef('road%5FM%5F05'), 'М-05');
  assert.equal(decodeTelegramStartRoadRef('M_05'), 'М-05');
  assert.equal(decodeTelegramStartRoadRef(''), '');
});

test('telegram: тригер сповіщення про погіршення стану', () => {
  assert.equal(shouldNotifyRoadDegradation(1, []), true);
  assert.equal(shouldNotifyRoadDegradation(2, ['Гарний асфальт']), true);
  assert.equal(shouldNotifyRoadDegradation(3, ['Ями']), true);
  assert.equal(shouldNotifyRoadDegradation(3, ['Колія']), true);
  assert.equal(shouldNotifyRoadDegradation(3, ['Ожеледиця']), true);
  assert.equal(shouldNotifyRoadDegradation(3, ['Ремонт дороги']), true);
  assert.equal(shouldNotifyRoadDegradation(3, ['Гарний асфальт']), false);
  assert.equal(shouldNotifyRoadDegradation(3, []), false);
  // Висока оцінка не сповіщає навіть із випадково вибраним тегом «Ями».
  assert.equal(shouldNotifyRoadDegradation(4, ['Ями']), false);
  assert.equal(shouldNotifyRoadDegradation(5, ['Ями', 'Ремонт дороги']), false);
});

test('telegram: екранування HTML і українські тексти', () => {
  assert.equal(
    escapeTelegramHtml('A&B <tag> "x"'),
    'A&amp;B &lt;tag&gt; "x"',
  );
  assert.match(TELEGRAM_SUBSCRIBE_BUTTON_LABEL, /Telegram/);

  assert.equal(
    buildTelegramSubscribedMessage('H-31'),
    "✅ Ви підписалися на сповіщення по трасі <b>Н-31</b>! Я повідомлю, якщо там з'являться нові ями, ожеледиця, ремонт чи ДТП.",
  );
  assert.match(buildTelegramAlreadySubscribedMessage('Н-08'), /вже підписані/);
  assert.match(buildTelegramUnsubscribedMessage('Н-08'), /відписалися/);
  assert.match(buildTelegramRoadNotFoundMessage('x'), /не знайдено/);
  assert.match(buildTelegramWelcomeMessage(), /Vialy UA/);
  assert.match(buildTelegramWelcomeMessage(), /\/list/);
  assert.match(buildTelegramSubscriptionsEmptyMessage(), /немає активних підписок/);
  assert.match(buildTelegramUnknownInputMessage(), /Не вдалося розпізнати/);
});

test('telegram: список підписок і inline-кнопки відписки', () => {
  const keyboard = buildTelegramUnsubscribeKeyboard(['h-31', 'М-05']);
  assert.deepEqual(keyboard, {
    inline_keyboard: [
      [{ text: '❌ Відписатися від Н-31', callback_data: 'unsubscribe:Н-31' }],
      [{ text: '❌ Відписатися від М-05', callback_data: 'unsubscribe:М-05' }],
    ],
  });

  const text = buildTelegramSubscriptionsListMessage([
    { ref: 'Н-31', name: 'Київ — Житомир' },
    { ref: 'М-05' },
  ]);
  assert.match(text, /Н-31/);
  assert.match(text, /Київ — Житомир/);
  assert.match(text, /М-05/);
});

test('telegram: повідомлення про погіршення стану траси', () => {
  const message = buildTelegramRoadDegradationMessage({
    roadRef: 'M-05',
    roadName: 'Київ — Одеса',
    score: 1.5,
    tags: ['Ями', 'Ремонт дороги'],
    link: 'https://vialy.ua/?road=m-05-1',
  });
  assert.match(message, /Погіршення стану на трасі М-05/);
  assert.match(message, /Київ — Одеса/);
  assert.match(message, /1\.5\/5/);
  assert.match(message, /Ями, Ремонт дороги/);
  assert.match(message, /https:\/\/vialy\.ua\/\?road=m-05-1/);

  const withoutTags = buildTelegramRoadDegradationMessage({
    roadRef: 'Н-08',
    roadName: '',
    score: 2,
    tags: [],
    link: 'https://vialy.ua/?road=n-08-1',
  });
  assert.match(withoutTags, /без тегів/);
});

test('telegram: повідомлення про нову подію на трасі', () => {
  const message = buildTelegramRoadEventMessage({
    roadRef: 'H-31',
    eventLabel: 'ДТП',
    comment: 'Перекрито праву смугу <важливо>',
    link: 'https://vialy.ua/?road=n-31-2',
  });
  assert.match(message, /Нова подія на трасі Н-31/);
  assert.match(message, /ДТП/);
  assert.match(message, /Перекрито праву смугу &lt;важливо&gt;/);
  assert.match(message, /https:\/\/vialy\.ua\/\?road=n-31-2/);

  const noComment = buildTelegramRoadEventMessage({
    roadRef: 'М-05',
    eventLabel: 'Ожеледиця',
    comment: null,
    link: 'https://vialy.ua/?road=m-05-1',
  });
  assert.match(noComment, /без коментаря/);
});

test('telegram: deep-link входу auth_<uuid> і клавіатура підтвердження телефону', () => {
  const deviceId = '123E4567-E89B-42D3-A456-426614174000';
  assert.equal(encodeTelegramAuthStart(deviceId), 'auth_123e4567-e89b-42d3-a456-426614174000');
  assert.equal(encodeTelegramAuthStart('bad'), '');
  assert.equal(decodeTelegramAuthStart('auth_123e4567-e89b-42d3-a456-426614174000'), deviceId.toLowerCase());
  assert.equal(decodeTelegramAuthStart('road_M_05'), null);
  assert.equal(decodeTelegramAuthStart('auth_not-uuid'), null);
  assert.equal(decodeTelegramAuthStart(''), null);

  assert.equal(
    buildTelegramAuthDeepLink(deviceId, '@vialy_ua_bot'),
    'https://t.me/vialy_ua_bot?start=auth_123e4567-e89b-42d3-a456-426614174000',
  );

  const keyboard = buildTelegramAuthContactKeyboard();
  assert.equal(keyboard.keyboard[0][0].text, '📱 Підтвердити номер телефону');
  assert.equal(keyboard.keyboard[0][0].request_contact, true);
  assert.equal(keyboard.resize_keyboard, true);
  assert.equal(keyboard.one_time_keyboard, true);

  assert.match(buildTelegramAuthPhonePromptMessage(), /підтверд/i);
  assert.match(buildTelegramAuthPhonePromptMessage(), /номер/i);
  assert.match(buildTelegramAuthSuccessMessage('+380671234567'), /\+380 67 123 45 67/);
});

test('telegram: міграція telegram_subscriptions містить таблицю, унікальність і RLS', async () => {
  const sql = await readFile(
    new URL('../supabase/migrations/20261228_telegram_subscriptions.sql', import.meta.url),
    'utf8',
  );
  assert.match(sql, /create table if not exists public\.telegram_subscriptions/);
  assert.match(sql, /chat_id bigint not null/);
  assert.match(sql, /road_ref text not null/);
  assert.match(sql, /unique \(chat_id, road_ref\)/);
  assert.match(sql, /enable row level security/);
  assert.match(sql, /telegram_subscriptions_road_ref_idx/);
});
