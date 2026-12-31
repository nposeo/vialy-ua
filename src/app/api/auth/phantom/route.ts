import { createHash } from 'node:crypto';
import { NextResponse } from 'next/server';
import {
  establishSyntheticSession,
  findDriverProfileByAuthUserId,
  getAuthenticatedUser,
  syncDriverAuthProfile,
} from '@/lib/authServer';
import {
  PHANTOM_NONCE_TTL_MS,
  buildPhantomSignInMessage,
  createPhantomNonce,
  resolveAuthSecret,
  verifyPhantomAuthPayload,
} from '@/lib/authCrypto';
import { isValidUuid } from '@/lib/authValidation';

const NO_STORE_HEADERS = { 'Cache-Control': 'no-store' } as const;

function jsonResponse(body: unknown, status = 200): NextResponse {
  return NextResponse.json(body, { status, headers: NO_STORE_HEADERS });
}

function asRecord(value: unknown): Record<string, unknown> | null {
  return value && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
}

function syntheticPhantomEmail(publicKey: string): string {
  const hash = createHash('sha256').update(publicKey).digest('hex').slice(0, 32);
  return `phantom-${hash}@auth.vialy.ua`;
}

/**
 * POST /api/auth/phantom:
 *  - { action: 'nonce' } → HMAC-підписаний nonce і повідомлення для підпису;
 *  - { action: 'verify', publicKey, signature, message, deviceId, link? } →
 *    перевірка Ed25519-підпису, вхід або прив’язка гаманця до поточного акаунта.
 */
export async function POST(request: Request): Promise<Response> {
  let payload: unknown;
  try {
    payload = await request.json();
  } catch {
    return jsonResponse({ ok: false, error: 'Некоректний формат запиту.' }, 400);
  }
  const body = asRecord(payload);
  if (!body) {
    return jsonResponse({ ok: false, error: 'Некоректний формат запиту.' }, 400);
  }

  let secret: string;
  try {
    secret = resolveAuthSecret();
  } catch (error) {
    console.error('Phantom auth secret missing:', error);
    return jsonResponse(
      { ok: false, error: 'Вхід через Phantom тимчасово недоступний.' },
      503,
    );
  }

  if (body.action === 'nonce') {
    const nonce = createPhantomNonce(secret);
    return jsonResponse({
      ok: true,
      nonce,
      message: buildPhantomSignInMessage(nonce),
      expiresInSec: Math.floor(PHANTOM_NONCE_TTL_MS / 1000),
    });
  }

  if (body.action !== 'verify') {
    return jsonResponse({ ok: false, error: 'Невідома дія входу через Phantom.' }, 400);
  }

  const verification = verifyPhantomAuthPayload({
    publicKey: body.publicKey,
    signature: body.signature,
    message: body.message,
    secret,
  });
  if (!verification.ok) {
    return jsonResponse({ ok: false, error: verification.error }, 401);
  }

  const wallet = verification.publicKey;
  const rawDeviceId = typeof body.deviceId === 'string' ? body.deviceId.trim() : '';
  const deviceId = isValidUuid(rawDeviceId) ? rawDeviceId.toLowerCase() : crypto.randomUUID();

  try {
    const currentUser = await getAuthenticatedUser();
    if (currentUser) {
      const existing = await findDriverProfileByAuthUserId(currentUser.id);
      const result = await syncDriverAuthProfile({
        authUserId: currentUser.id,
        deviceId: existing?.deviceId ?? deviceId,
        phantomWallet: wallet,
      });
      return jsonResponse({ ok: true, mode: 'linked', ...result });
    }

    const syntheticEmail = syntheticPhantomEmail(wallet);
    const { user } = await establishSyntheticSession(syntheticEmail);
    const result = await syncDriverAuthProfile({
      authUserId: user.id,
      deviceId,
      email: syntheticEmail,
      phantomWallet: wallet,
    });
    return jsonResponse({ ok: true, mode: 'login', ...result });
  } catch (error) {
    const message =
      error instanceof Error ? error.message : 'Не вдалося увійти через Phantom.';
    console.error('Phantom auth verify failed:', error);
    return jsonResponse({ ok: false, error: message }, 500);
  }
}
