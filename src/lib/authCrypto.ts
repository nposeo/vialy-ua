/**
 * Криптографія входу водія (Етап 20): перевірка Telegram Login Widget hash,
 * HMAC-nonce і Ed25519-підпису Phantom. Модуль використовує лише Node built-ins,
 * tweetnacl і bs58 — без Next-аліасів, щоб працювати в Node-тестах.
 */

import { createHash, createHmac, randomBytes, timingSafeEqual } from 'node:crypto';
import nacl from 'tweetnacl';
import bs58 from 'bs58';

export const PHANTOM_SIGN_IN_PREFIX = 'Вхід у Vialy UA. Код: ';
export const PHANTOM_NONCE_TTL_MS = 5 * 60 * 1000;
export const TELEGRAM_AUTH_MAX_AGE_SEC = 24 * 60 * 60;
export const TELEGRAM_AUTH_MAX_FUTURE_SKEW_SEC = 5 * 60;

export type VerifyTelegramResult =
  | {
      ok: true;
      user: {
        id: number;
        username: string | null;
        firstName: string;
        lastName: string | null;
        photoUrl: string | null;
        authDate: number;
      };
    }
  | { ok: false; error: string };

export type VerifyPhantomResult =
  | { ok: true; publicKey: string }
  | { ok: false; error: string };

function safeHexEqual(a: string, b: string): boolean {
  if (a.length !== b.length) return false;
  try {
    return timingSafeEqual(Buffer.from(a, 'hex'), Buffer.from(b, 'hex'));
  } catch {
    return false;
  }
}

/**
 * Перевіряє підпис Telegram Login Widget:
 * secret_key = SHA256(bot_token), HMAC-SHA256 від відсортованих key=value без hash.
 */
export function verifyTelegramLoginHash(
  payload: Record<string, unknown>,
  botToken: string,
  options: { nowSec?: number } = {},
): VerifyTelegramResult {
  const token = typeof botToken === 'string' ? botToken.trim() : '';
  if (!token) return { ok: false, error: 'Не задано токен Telegram-бота.' };

  const providedHash = typeof payload.hash === 'string' ? payload.hash.trim().toLowerCase() : '';
  if (!/^[0-9a-f]{64}$/.test(providedHash)) {
    return { ok: false, error: 'Відсутній або некоректний підпис Telegram.' };
  }

  const fields: string[] = [];
  for (const key of Object.keys(payload).sort()) {
    if (key === 'hash' || key === 'device_id' || key === 'link') continue;
    const value = payload[key];
    if (value === undefined || value === null) continue;
    if (typeof value !== 'string' && typeof value !== 'number') {
      return { ok: false, error: 'Некоректні дані Telegram.' };
    }
    fields.push(`${key}=${String(value)}`);
  }
  if (fields.length === 0) {
    return { ok: false, error: 'Порожні дані Telegram.' };
  }

  const secretKey = createHash('sha256').update(token).digest();
  const expectedHash = createHmac('sha256', secretKey)
    .update(fields.join('\n'))
    .digest('hex');

  if (!safeHexEqual(providedHash, expectedHash)) {
    return { ok: false, error: 'Підпис Telegram не збігається.' };
  }

  const id = Number(payload.id);
  if (!Number.isInteger(id) || id <= 0) {
    return { ok: false, error: 'Некоректний Telegram ID.' };
  }

  const authDate = Number(payload.auth_date);
  if (!Number.isFinite(authDate) || authDate <= 0) {
    return { ok: false, error: 'Некоректна дата авторизації Telegram.' };
  }

  const nowSec = options.nowSec ?? Math.floor(Date.now() / 1000);
  if (authDate > nowSec + TELEGRAM_AUTH_MAX_FUTURE_SKEW_SEC) {
    return { ok: false, error: 'Дата авторизації Telegram з майбутнього.' };
  }
  if (nowSec - authDate > TELEGRAM_AUTH_MAX_AGE_SEC) {
    return { ok: false, error: 'Термін дії авторизації Telegram минув.' };
  }

  const username =
    typeof payload.username === 'string' && payload.username.trim()
      ? payload.username.trim().replace(/^@+/, '')
      : null;
  const firstName =
    typeof payload.first_name === 'string' && payload.first_name.trim()
      ? payload.first_name.trim()
      : '';
  const lastName =
    typeof payload.last_name === 'string' && payload.last_name.trim()
      ? payload.last_name.trim()
      : null;
  const photoUrl =
    typeof payload.photo_url === 'string' && /^https?:\/\//i.test(payload.photo_url.trim())
      ? payload.photo_url.trim()
      : null;

  return {
    ok: true,
    user: {
      id,
      username,
      firstName,
      lastName,
      photoUrl,
      authDate: Math.floor(authDate),
    },
  };
}

function hmacHex(secret: string, data: string): string {
  return createHmac('sha256', secret).update(data).digest('hex');
}

export function buildPhantomSignInMessage(nonce: string): string {
  return `${PHANTOM_SIGN_IN_PREFIX}${nonce}`;
}

/** Створює підписаний HMAC nonce для повідомлення Phantom. */
export function createPhantomNonce(secret: string, nowMs: number = Date.now()): string {
  const timestamp = Math.floor(nowMs).toString(36);
  const random = randomBytes(12).toString('hex');
  const body = `${timestamp}.${random}`;
  const signature = hmacHex(secret, body).slice(0, 32);
  return `${body}.${signature}`;
}

/** Перевіряє цілісність, підпис і термін дії nonce. */
export function verifyPhantomNonce(
  nonce: string,
  secret: string,
  nowMs: number = Date.now(),
): boolean {
  if (typeof nonce !== 'string' || !secret) return false;
  const parts = nonce.split('.');
  if (parts.length !== 3) return false;
  const [timestampPart, randomPart, signature] = parts;
  if (!timestampPart || !randomPart || !signature) return false;

  const body = `${timestampPart}.${randomPart}`;
  const expected = hmacHex(secret, body).slice(0, 32);
  if (signature.length !== expected.length) return false;
  try {
    if (!timingSafeEqual(Buffer.from(signature), Buffer.from(expected))) return false;
  } catch {
    return false;
  }

  const issuedAt = parseInt(timestampPart, 36);
  if (!Number.isFinite(issuedAt)) return false;
  if (issuedAt > nowMs + 60_000) return false;
  return nowMs - issuedAt <= PHANTOM_NONCE_TTL_MS;
}

function decodeSignature(signature: unknown): Uint8Array | null {
  if (Array.isArray(signature)) {
    if (signature.length !== nacl.sign.signatureLength) return null;
    if (!signature.every((byte) => Number.isInteger(byte) && byte >= 0 && byte <= 255)) {
      return null;
    }
    return Uint8Array.from(signature as number[]);
  }
  if (typeof signature === 'string' && signature.trim()) {
    try {
      const decoded = Buffer.from(signature.trim(), 'base64');
      if (decoded.length !== nacl.sign.signatureLength) return null;
      return new Uint8Array(decoded);
    } catch {
      return null;
    }
  }
  return null;
}

/** Перевіряє Ed25519-підпис Phantom для повідомлення з nonce. */
export function verifyPhantomAuthPayload(input: {
  publicKey: unknown;
  signature: unknown;
  message: unknown;
  secret: string;
  nowMs?: number;
}): VerifyPhantomResult {
  const nowMs = input.nowMs ?? Date.now();
  if (typeof input.publicKey !== 'string' || !input.publicKey.trim()) {
    return { ok: false, error: 'Не вказано публічний ключ гаманця.' };
  }
  if (typeof input.message !== 'string' || !input.message.startsWith(PHANTOM_SIGN_IN_PREFIX)) {
    return { ok: false, error: 'Некоректне повідомлення для підпису.' };
  }

  const nonce = input.message.slice(PHANTOM_SIGN_IN_PREFIX.length);
  if (!verifyPhantomNonce(nonce, input.secret, nowMs)) {
    return { ok: false, error: 'Термін дії запиту минув. Спробуйте ще раз.' };
  }

  const publicKey = input.publicKey.trim();
  let publicKeyBytes: Uint8Array;
  try {
    publicKeyBytes = bs58.decode(publicKey);
  } catch {
    return { ok: false, error: 'Некоректний формат публічного ключа.' };
  }
  if (publicKeyBytes.length !== nacl.sign.publicKeyLength) {
    return { ok: false, error: 'Некоректна довжина публічного ключа.' };
  }

  const signatureBytes = decodeSignature(input.signature);
  if (!signatureBytes) {
    return { ok: false, error: 'Некоректний формат підпису.' };
  }

  let valid = false;
  try {
    valid = nacl.sign.detached.verify(
      new TextEncoder().encode(input.message),
      signatureBytes,
      publicKeyBytes,
    );
  } catch {
    valid = false;
  }
  if (!valid) return { ok: false, error: 'Підпис Phantom не збігається.' };

  return { ok: true, publicKey };
}

/** Повертає секрет HMAC для nonce: AUTH_SESSION_SECRET або fallback на service_role. */
export function resolveAuthSecret(env: Record<string, string | undefined> = process.env): string {
  const explicit = (env.AUTH_SESSION_SECRET ?? '').trim();
  if (explicit) return explicit;
  const fallback = (env.SUPABASE_SERVICE_ROLE_KEY ?? '').trim();
  if (fallback) return `vialy:${fallback}`;
  throw new Error('Не задано AUTH_SESSION_SECRET для підпису nonce Phantom.');
}
