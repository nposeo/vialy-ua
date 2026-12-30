import test from 'node:test';
import assert from 'node:assert/strict';

import {
  DEFAULT_APP_SETTINGS,
  APP_SETTING_KEYS,
  buildFeedbackTelegramUrl,
  formatTelegramHandle,
  normalizeAppSettings,
  normalizeTelegramUsername,
  parseAppSettingsRows,
  safeExternalUrl,
} from '../src/lib/appSettings.ts';

test('appSettings: дефолти містять 5 ключів і Telegram MaksonXDefi', () => {
  assert.equal(APP_SETTING_KEYS.length, 5);
  assert.equal(DEFAULT_APP_SETTINGS.feedback_tg_username, 'MaksonXDefi');
  assert.equal(DEFAULT_APP_SETTINGS.support_crypto_wallet, '');
  assert.equal(DEFAULT_APP_SETTINGS.support_us_bank_url, '');
  assert.equal(DEFAULT_APP_SETTINGS.support_us_card, '');
  assert.equal(DEFAULT_APP_SETTINGS.support_military_bank_url, '');
});

test('appSettings: normalizeTelegramUsername прибирає @ та t.me і валідовує нік', () => {
  assert.equal(normalizeTelegramUsername('@MaksonXDefi'), 'MaksonXDefi');
  assert.equal(normalizeTelegramUsername('https://t.me/MaksonXDefi'), 'MaksonXDefi');
  assert.equal(normalizeTelegramUsername('t.me/some_user/'), 'some_user');
  assert.equal(normalizeTelegramUsername('too'), 'MaksonXDefi');
  assert.equal(normalizeTelegramUsername(''), 'MaksonXDefi');
  assert.equal(normalizeTelegramUsername(123), 'MaksonXDefi');
});

test('appSettings: buildFeedbackTelegramUrl і formatTelegramHandle', () => {
  assert.equal(buildFeedbackTelegramUrl('@abc_def'), 'https://t.me/abc_def');
  assert.equal(buildFeedbackTelegramUrl(''), 'https://t.me/MaksonXDefi');
  assert.equal(formatTelegramHandle('abc_def'), '@abc_def');
});

test('appSettings: parseAppSettingsRows застосовує валідні рядки й ігнорує невідомі', () => {
  const parsed = parseAppSettingsRows([
    { key: 'feedback_tg_username', value: '@DriverUA' },
    { key: 'support_crypto_wallet', value: '  TON_ADDR  ' },
    { key: 'unknown_key', value: 'x' },
    null,
    { key: 'support_us_card', value: 123 },
  ]);
  assert.equal(parsed.feedback_tg_username, 'DriverUA');
  assert.equal(parsed.support_crypto_wallet, 'TON_ADDR');
  assert.equal(parsed.support_us_card, '');
  assert.equal(parsed.support_military_bank_url, '');
});

test('appSettings: normalizeAppSettings стійкий до некоректного входу', () => {
  assert.deepEqual(normalizeAppSettings(null), DEFAULT_APP_SETTINGS);
  assert.deepEqual(normalizeAppSettings('bad'), DEFAULT_APP_SETTINGS);
  const normalized = normalizeAppSettings({
    feedback_tg_username: 'https://t.me/test_user',
    support_us_bank_url: 'https://send.monobank.ua/jar/abc',
  });
  assert.equal(normalized.feedback_tg_username, 'test_user');
  assert.equal(normalized.support_us_bank_url, 'https://send.monobank.ua/jar/abc');
});

test('appSettings: safeExternalUrl пропускає лише http(s)', () => {
  assert.equal(safeExternalUrl(''), null);
  assert.equal(safeExternalUrl('javascript:alert(1)'), null);
  assert.equal(safeExternalUrl('ftp://example.com'), null);
  assert.equal(safeExternalUrl('https://send.monobank.ua/jar/abc'), 'https://send.monobank.ua/jar/abc');
});
