import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash, createHmac } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import nacl from 'tweetnacl';
import bs58 from 'bs58';

import {
  PHANTOM_SIGN_IN_PREFIX,
  buildPhantomSignInMessage,
  createPhantomNonce,
  resolveAuthSecret,
  verifyPhantomAuthPayload,
  verifyPhantomNonce,
  verifyTelegramLoginHash,
} from '../src/lib/authCrypto.ts';

function signTelegramPayload(fields, botToken) {
  const dataCheckString = Object.keys(fields)
    .filter((key) => key !== 'hash' && fields[key] !== undefined && fields[key] !== null)
    .sort()
    .map((key) => `${key}=${fields[key]}`)
    .join('\n');
  const secretKey = createHash('sha256').update(botToken).digest();
  return createHmac('sha256', secretKey).update(dataCheckString).digest('hex');
}

const BOT_TOKEN = '123456:TEST-bot-token';

function makeTelegramPayload(overrides = {}) {
  const base = {
    id: 987654321,
    first_name: 'Олена',
    last_name: 'Коваль',
    username: 'olena_kyiv',
    photo_url: 'https://t.me/i/userpic/320/olena.jpg',
    auth_date: 1_800_000_000,
  };
  const payload = { ...base, ...overrides };
  return { ...payload, hash: signTelegramPayload(payload, BOT_TOKEN) };
}

test('authCrypto: Telegram Login Widget — валідний підпис і поля користувача', () => {
  const payload = makeTelegramPayload();
  const result = verifyTelegramLoginHash(
    { ...payload, device_id: '123e4567-e89b-42d3-a456-426614174000', link: true },
    BOT_TOKEN,
    { nowSec: 1_800_000_100 },
  );

  assert.equal(result.ok, true);
  if (!result.ok) return;
  assert.equal(result.user.id, 987654321);
  assert.equal(result.user.username, 'olena_kyiv');
  assert.equal(result.user.firstName, 'Олена');
  assert.equal(result.user.lastName, 'Коваль');
  assert.equal(result.user.photoUrl, 'https://t.me/i/userpic/320/olena.jpg');
  assert.equal(result.user.authDate, 1_800_000_000);
});

test('authCrypto: Telegram — підміна поля, чужий токен, старий auth_date, відсутній hash', () => {
  const payload = makeTelegramPayload();
  const nowSec = 1_800_000_100;

  assert.equal(
    verifyTelegramLoginHash({ ...payload, username: 'intruder' }, BOT_TOKEN, { nowSec }).ok,
    false,
  );
  assert.equal(
    verifyTelegramLoginHash(payload, '999:OTHER-token', { nowSec }).ok,
    false,
  );
  assert.equal(
    verifyTelegramLoginHash({ ...payload, hash: 'deadbeef' }, BOT_TOKEN, { nowSec }).ok,
    false,
  );
  assert.equal(
    verifyTelegramLoginHash({ ...payload, hash: undefined }, BOT_TOKEN, { nowSec }).ok,
    false,
  );
  assert.equal(
    verifyTelegramLoginHash(payload, BOT_TOKEN, { nowSec: 1_800_000_000 + 2 * 86400 }).ok,
    false,
  );
  assert.equal(verifyTelegramLoginHash(payload, '', { nowSec }).ok, false);
});

test('authCrypto: Telegram — auth_date з майбутнього відхиляється', () => {
  const payload = makeTelegramPayload({ auth_date: 1_800_010_000 });
  const result = verifyTelegramLoginHash(payload, BOT_TOKEN, { nowSec: 1_800_000_000 });
  assert.equal(result.ok, false);
});

test('authCrypto: Phantom nonce — створення, перевірка, термін дії, підміна', () => {
  const secret = 'test-secret';
  const nowMs = 1_800_000_000_000;
  const nonce = createPhantomNonce(secret, nowMs);
  const message = buildPhantomSignInMessage(nonce);

  assert.match(message, /^Вхід у Vialy UA\. Код: /);
  assert.equal(message.startsWith(PHANTOM_SIGN_IN_PREFIX), true);
  assert.equal(verifyPhantomNonce(nonce, secret, nowMs + 1_000), true);
  assert.equal(verifyPhantomNonce(nonce, 'other-secret', nowMs + 1_000), false);
  assert.equal(verifyPhantomNonce(`${nonce}x`, secret, nowMs + 1_000), false);
  assert.equal(verifyPhantomNonce('сміття', secret, nowMs + 1_000), false);
  assert.equal(verifyPhantomNonce(nonce, secret, nowMs + 5 * 60 * 1000 + 1), false);
  assert.equal(verifyPhantomNonce('', secret, nowMs), false);
});

function makePhantomSigned(secret, nowMs, messageOverride) {
  const keyPair = nacl.sign.keyPair();
  const publicKey = bs58.encode(keyPair.publicKey);
  const nonce = createPhantomNonce(secret, nowMs);
  const message = messageOverride ?? buildPhantomSignInMessage(nonce);
  const signatureBytes = nacl.sign.detached(new TextEncoder().encode(message), keyPair.secretKey);
  return {
    publicKey,
    signature: Buffer.from(signatureBytes).toString('base64'),
    signatureBytes,
    message,
    nowMs,
  };
}

test('authCrypto: Phantom — валідний підпис Ed25519 (base64 і масив байтів)', () => {
  const secret = 'phantom-secret';
  const nowMs = 1_800_000_000_000;
  const signed = makePhantomSigned(secret, nowMs);

  const result = verifyPhantomAuthPayload({
    publicKey: signed.publicKey,
    signature: signed.signature,
    message: signed.message,
    secret,
    nowMs: nowMs + 2_000,
  });
  assert.equal(result.ok, true);
  if (result.ok) assert.equal(result.publicKey, signed.publicKey);

  const arrayResult = verifyPhantomAuthPayload({
    publicKey: signed.publicKey,
    signature: Array.from(signed.signatureBytes),
    message: signed.message,
    secret,
    nowMs: nowMs + 2_000,
  });
  assert.equal(arrayResult.ok, true);
});

test('authCrypto: Phantom — підміна повідомлення, підпису, ключа або прострочений nonce', () => {
  const secret = 'phantom-secret';
  const nowMs = 1_800_000_000_000;
  const signed = makePhantomSigned(secret, nowMs);

  assert.equal(
    verifyPhantomAuthPayload({
      publicKey: signed.publicKey,
      signature: signed.signature,
      message: `${signed.message} `,
      secret,
      nowMs: nowMs + 2_000,
    }).ok,
    false,
  );
  assert.equal(
    verifyPhantomAuthPayload({
      publicKey: signed.publicKey,
      signature: signed.signature,
      message: signed.message,
      secret: 'other-secret',
      nowMs: nowMs + 2_000,
    }).ok,
    false,
  );
  const other = makePhantomSigned(secret, nowMs);
  assert.equal(
    verifyPhantomAuthPayload({
      publicKey: other.publicKey,
      signature: signed.signature,
      message: signed.message,
      secret,
      nowMs: nowMs + 2_000,
    }).ok,
    false,
  );
  assert.equal(
    verifyPhantomAuthPayload({
      publicKey: signed.publicKey,
      signature: signed.signature,
      message: signed.message,
      secret,
      nowMs: nowMs + 5 * 60 * 1000 + 1,
    }).ok,
    false,
  );
  assert.equal(
    verifyPhantomAuthPayload({
      publicKey: signed.publicKey,
      signature: signed.signature,
      message: buildPhantomSignInMessage('не-той-nonce'),
      secret,
      nowMs: nowMs + 2_000,
    }).ok,
    false,
  );
  assert.equal(
    verifyPhantomAuthPayload({
      publicKey: 'not-a-key',
      signature: signed.signature,
      message: signed.message,
      secret,
      nowMs: nowMs + 2_000,
    }).ok,
    false,
  );
  assert.equal(
    verifyPhantomAuthPayload({
      publicKey: signed.publicKey,
      signature: signed.signature,
      message: 'Інше повідомлення',
      secret,
      nowMs: nowMs + 2_000,
    }).ok,
    false,
  );
});

test('authCrypto: resolveAuthSecret використовує AUTH_SESSION_SECRET або fallback', () => {
  assert.equal(resolveAuthSecret({ AUTH_SESSION_SECRET: ' explicit ' }), 'explicit');
  assert.match(resolveAuthSecret({ SUPABASE_SERVICE_ROLE_KEY: 'service-key' }), /^vialy:/);
  assert.throws(() => resolveAuthSecret({}), /AUTH_SESSION_SECRET/);
});

test('authCrypto: міграція Етапу 20 містить колонки, індекси, RLS і функцію злиття', async () => {
  const sql = await readFile(
    new URL('../supabase/migrations/20261231_driver_auth.sql', import.meta.url),
    'utf8',
  );
  for (const column of [
    'auth_user_id',
    'email',
    'phone',
    'telegram_id',
    'telegram_username',
    'phantom_wallet',
    'avatar_url',
  ]) {
    assert.match(sql, new RegExp(`add column if not exists ${column}`, 'i'));
  }
  assert.match(sql, /create unique index if not exists driver_profiles_auth_user_idx/i);
  assert.match(sql, /create unique index if not exists driver_profiles_telegram_id_idx/i);
  assert.match(sql, /create unique index if not exists driver_profiles_phantom_wallet_idx/i);
  assert.match(sql, /create table if not exists public\.telegram_auth_requests/i);
  assert.match(sql, /enable row level security/i);
  assert.match(sql, /create or replace function public\.sync_driver_auth_profile/i);
  assert.match(sql, /create or replace function public\.driver_profile_public_json/i);
  assert.doesNotMatch(sql, /return query select[^;]*to_jsonb\(v_driver\)/i);
  assert.match(sql, /grant execute on function public\.sync_driver_auth_profile[\s\S]*to service_role/i);
});
