import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  MIN_FORM_FILL_MS,
  buildClientHash,
  getClientIp,
  isHoneypotTriggered,
  normalizeDeviceId,
  validateFormTiming,
} from '../src/lib/antiSpam.ts';

test('antiSpam: honeypot спрацьовує на заповнене website_url або confirm_email', () => {
  assert.equal(isHoneypotTriggered({ website_url: '' }), false);
  assert.equal(isHoneypotTriggered({ website_url: '   ' }), false);
  assert.equal(isHoneypotTriggered({}), false);
  assert.equal(isHoneypotTriggered({ website_url: 'http://spam.example' }), true);
  assert.equal(isHoneypotTriggered({ confirm_email: 'bot@example.com' }), true);
});

test('antiSpam: time-to-submit відхиляє форму, заповнену швидше за 1.5 с', () => {
  assert.equal(MIN_FORM_FILL_MS, 1500);
  const now = 1_800_000_000_000;
  const fast = validateFormTiming(now - 1499, now);
  assert.equal(fast.ok, false);
  assert.match(fast.error ?? '', /надто швидко/i);

  const ok = validateFormTiming(now - 1500, now);
  assert.equal(ok.ok, true);

  const missing = validateFormTiming(undefined, now);
  assert.equal(missing.ok, false);
  assert.match(missing.error ?? '', /час відкриття форми/i);
});

test('antiSpam: IP береться з x-forwarded-for, потім x-real-ip', () => {
  assert.equal(
    getClientIp(new Headers({ 'x-forwarded-for': '203.0.113.7, 10.0.0.1' })),
    '203.0.113.7',
  );
  assert.equal(getClientIp(new Headers({ 'x-real-ip': '198.51.100.4' })), '198.51.100.4');
  assert.equal(getClientIp(new Headers()), 'unknown');
});

test('antiSpam: client_hash стабільний і залежить від IP та device_id', () => {
  const a = buildClientHash('203.0.113.7', '11111111-1111-4111-8111-111111111111');
  const b = buildClientHash('203.0.113.7', '11111111-1111-4111-8111-111111111111');
  assert.equal(a, b);
  assert.match(a, /^[0-9a-f]{64}$/);
  assert.notEqual(a, buildClientHash('203.0.113.8', '11111111-1111-4111-8111-111111111111'));
  assert.notEqual(a, buildClientHash('203.0.113.7', '22222222-2222-4222-8222-222222222222'));
});

test('antiSpam: normalizeDeviceId приймає лише UUID', () => {
  assert.equal(
    normalizeDeviceId('11111111-1111-4111-8111-111111111111'),
    '11111111-1111-4111-8111-111111111111',
  );
  assert.equal(normalizeDeviceId('  AAAAAAAA-AAAA-4AAA-8AAA-AAAAAAAAAAAA '), 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa');
  assert.equal(normalizeDeviceId('not-a-uuid'), null);
  assert.equal(normalizeDeviceId(null), null);
});
