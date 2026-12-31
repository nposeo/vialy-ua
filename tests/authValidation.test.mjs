import test from 'node:test';
import assert from 'node:assert/strict';

import {
  buildRedirectPathWithAuth,
  formatUkrainianPhone,
  isSmsUnavailableError,
  isSyntheticAuthEmail,
  isValidOtpCode,
  isValidPassword,
  isValidUuid,
  normalizeEmail,
  normalizeUkrainianPhone,
  sanitizeNextPath,
  sanitizeNicknameCandidate,
} from '../src/lib/authValidation.ts';

test('authValidation: нормалізація українських номерів телефону', () => {
  assert.equal(normalizeUkrainianPhone('+380 67 123 45 67'), '+380671234567');
  assert.equal(normalizeUkrainianPhone('067-123-45-67'), '+380671234567');
  assert.equal(normalizeUkrainianPhone('380 (67) 123 45 67'), '+380671234567');
  assert.equal(normalizeUkrainianPhone('80671234567'), '+380671234567');
  assert.equal(normalizeUkrainianPhone('+38 (067) 123-45-67'), '+380671234567');

  assert.equal(normalizeUkrainianPhone('+38067123456'), null);
  assert.equal(normalizeUkrainianPhone('+3806712345678'), null);
  assert.equal(normalizeUkrainianPhone('+7 916 123 45 67'), null);
  assert.equal(normalizeUkrainianPhone('abc'), null);
  assert.equal(normalizeUkrainianPhone(null), null);
  assert.equal(normalizeUkrainianPhone(380671234567), null);
});

test('authValidation: форматування номера телефону для показу', () => {
  assert.equal(formatUkrainianPhone('+380671234567'), '+380 67 123 45 67');
  assert.equal(formatUkrainianPhone('380501112233'), '+380 50 111 22 33');
  assert.equal(formatUkrainianPhone('+1 555 000'), '+1 555 000');
});

test('authValidation: email, OTP, пароль, UUID і синтетичні email', () => {
  assert.equal(normalizeEmail('  User@Example.COM '), 'user@example.com');
  assert.equal(normalizeEmail('bad-email'), null);
  assert.equal(normalizeEmail('a@b'), null);
  assert.equal(normalizeEmail(null), null);

  assert.equal(isValidOtpCode('123456'), true);
  assert.equal(isValidOtpCode(' 123456 '), true);
  assert.equal(isValidOtpCode('12345'), false);
  assert.equal(isValidOtpCode('12345a'), false);

  assert.equal(isValidPassword('secret1'), true);
  assert.equal(isValidPassword('12345'), false);
  assert.equal(isValidPassword(null), false);

  const uuid = '123e4567-e89b-42d3-a456-426614174000';
  assert.equal(isValidUuid(uuid), true);
  assert.equal(isValidUuid(uuid.toUpperCase()), true);
  assert.equal(isValidUuid('not-a-uuid'), false);
  assert.equal(isValidUuid(null), false);

  assert.equal(isSyntheticAuthEmail('telegram-123@auth.vialy.ua'), true);
  assert.equal(isSyntheticAuthEmail('phantom-AbC@AUTH.VIALY.UA'), true);
  assert.equal(isSyntheticAuthEmail('user@gmail.com'), false);
});

test('authValidation: розпізнавання недоступності SMS-провайдера', () => {
  assert.equal(isSmsUnavailableError('Unsupported phone provider'), true);
  assert.equal(isSmsUnavailableError('Phone signups are disabled'), true);
  assert.equal(isSmsUnavailableError('SMS provider is not configured'), true);
  assert.equal(isSmsUnavailableError('Twilio is not enabled'), true);
  assert.equal(isSmsUnavailableError('Invalid phone number'), false);
  assert.equal(isSmsUnavailableError(''), false);
  assert.equal(isSmsUnavailableError(null), false);
});

test('authValidation: безпечний next-шлях, auth-редирект і позивний', () => {
  assert.equal(sanitizeNextPath('/roads?ref=H-08'), '/roads?ref=H-08');
  assert.equal(sanitizeNextPath('/'), '/');
  assert.equal(sanitizeNextPath('https://evil.example/'), '/');
  assert.equal(sanitizeNextPath('//evil.example/path'), '/');
  assert.equal(sanitizeNextPath('/\\evil.example'), '/');
  assert.equal(sanitizeNextPath(''), '/');
  assert.equal(sanitizeNextPath(null), '/');

  assert.equal(buildRedirectPathWithAuth('/', 'success'), '/?auth=success');
  assert.equal(buildRedirectPathWithAuth('/roads?ref=M-05', 'failed'), '/roads?ref=M-05&auth=failed');
  assert.equal(buildRedirectPathWithAuth('https://evil.example', 'success'), '/?auth=success');

  assert.equal(sanitizeNicknameCandidate('  Іван   Петренко  '), 'Іван Петренко');
  assert.equal(sanitizeNicknameCandidate('A'.repeat(40)).length, 24);
  assert.equal(sanitizeNicknameCandidate('x'), null);
  assert.equal(sanitizeNicknameCandidate(''), null);
  assert.equal(sanitizeNicknameCandidate(null), null);
});
