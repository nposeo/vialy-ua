import { NextResponse } from 'next/server';
import {
  establishSyntheticSession,
  findDriverProfileByAuthUserId,
  getAuthenticatedUser,
  syncDriverAuthProfile,
} from '@/lib/authServer';
import {
  verifyTelegramLoginHash,
} from '@/lib/authCrypto';
import {
  isValidUuid,
  normalizeUkrainianPhone,
  sanitizeNicknameCandidate,
} from '@/lib/authValidation';
import {
  buildTelegramAuthDeepLink,
  normalizeTelegramUsername,
} from '@/lib/telegram';
import { getSupabaseAdmin, isSupabaseAdminConfigured } from '@/lib/supabaseAdmin';

const NO_STORE_HEADERS = { 'Cache-Control': 'no-store' } as const;
const DEFAULT_BOT_USERNAME = 'Vialy_UA_bot';
const REQUEST_TTL_MS = 15 * 60 * 1000;

function jsonResponse(body: unknown, status = 200): NextResponse {
  return NextResponse.json(body, { status, headers: NO_STORE_HEADERS });
}

function asRecord(value: unknown): Record<string, unknown> | null {
  return value && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
}

function readBotUsername(): string {
  return (
    normalizeTelegramUsername(process.env.NEXT_PUBLIC_TELEGRAM_BOT_USERNAME ?? '') ||
    DEFAULT_BOT_USERNAME
  );
}

function syntheticTelegramEmail(telegramId: number): string {
  return `telegram-${telegramId}@auth.vialy.ua`;
}

interface TelegramAuthRequestRow {
  id: string;
  device_id: string;
  status: string;
  telegram_id: number | string | null;
  telegram_username: string | null;
  telegram_first_name: string | null;
  phone: string | null;
  link_auth_user_id: string | null;
  expires_at: string | null;
}

async function handleWidgetLogin(body: Record<string, unknown>): Promise<NextResponse> {
  const botToken = (process.env.TELEGRAM_BOT_TOKEN ?? '').trim();
  const verification = verifyTelegramLoginHash(body, botToken);
  if (!verification.ok) {
    return jsonResponse({ ok: false, error: verification.error }, 401);
  }

  const rawDeviceId = typeof body.device_id === 'string' ? body.device_id.trim() : '';
  const deviceId = isValidUuid(rawDeviceId) ? rawDeviceId.toLowerCase() : crypto.randomUUID();
  const tgUser = verification.user;
  const nickname = sanitizeNicknameCandidate(
    [tgUser.firstName, tgUser.lastName].filter(Boolean).join(' ') || tgUser.username || '',
  );

  const currentUser = await getAuthenticatedUser();
  if (currentUser) {
    const existing = await findDriverProfileByAuthUserId(currentUser.id);
    const result = await syncDriverAuthProfile({
      authUserId: currentUser.id,
      deviceId: existing?.deviceId ?? deviceId,
      telegramId: tgUser.id,
      telegramUsername: tgUser.username,
      avatarUrl: tgUser.photoUrl,
      nickname,
    });
    return jsonResponse({ ok: true, mode: 'linked', ...result });
  }

  const syntheticEmail = syntheticTelegramEmail(tgUser.id);
  const { user } = await establishSyntheticSession(syntheticEmail);
  const result = await syncDriverAuthProfile({
    authUserId: user.id,
    deviceId,
    email: syntheticEmail,
    telegramId: tgUser.id,
    telegramUsername: tgUser.username,
    avatarUrl: tgUser.photoUrl,
    nickname,
  });
  return jsonResponse({ ok: true, mode: 'login', ...result });
}

async function handleStartDeepLink(
  body: Record<string, unknown>,
): Promise<NextResponse> {
  if (!isSupabaseAdminConfigured()) {
    return jsonResponse(
      { ok: false, error: 'Вхід через Telegram тимчасово недоступний.' },
      503,
    );
  }
  const rawDeviceId = typeof body.deviceId === 'string' ? body.deviceId.trim() : '';
  if (!isValidUuid(rawDeviceId)) {
    return jsonResponse({ ok: false, error: 'Некоректний ідентифікатор пристрою.' }, 400);
  }
  const deviceId = rawDeviceId.toLowerCase();
  const link = body.link === true;

  let linkAuthUserId: string | null = null;
  if (link) {
    const currentUser = await getAuthenticatedUser();
    if (!currentUser) {
      return jsonResponse(
        { ok: false, error: 'Спочатку увійдіть в акаунт, щоб прив’язати Telegram.' },
        401,
      );
    }
    linkAuthUserId = currentUser.id;
  }

  try {
    const admin = getSupabaseAdmin();
    await admin
      .from('telegram_auth_requests')
      .update({ status: 'cancelled' })
      .eq('device_id', deviceId)
      .eq('status', 'pending');

    const expiresAt = new Date(Date.now() + REQUEST_TTL_MS).toISOString();
    const { data, error } = await admin
      .from('telegram_auth_requests')
      .insert({
        device_id: deviceId,
        link_auth_user_id: linkAuthUserId,
        status: 'pending',
        expires_at: expiresAt,
      })
      .select('id')
      .single();
    if (error || !data) {
      console.error('Telegram auth start insert failed:', error?.message);
      return jsonResponse({ ok: false, error: 'Не вдалося створити запит входу.' }, 500);
    }

    const botUsername = readBotUsername();
    const deepLink = buildTelegramAuthDeepLink(deviceId, botUsername);
    return jsonResponse({
      ok: true,
      status: 'pending',
      requestId: String((data as Record<string, unknown>).id),
      deepLink,
      botUsername,
      expiresInSec: Math.floor(REQUEST_TTL_MS / 1000),
    });
  } catch (error) {
    console.error('Telegram auth start failed:', error);
    return jsonResponse({ ok: false, error: 'Не вдалося створити запит входу.' }, 500);
  }
}

/**
 * POST /api/auth/telegram:
 *  - Telegram Login Widget payload (id, hash, auth_date...) → вхід/прив’язка;
 *  - { action: 'start', deviceId, link? } → deep-link у @Vialy_UA_bot.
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

  try {
    if (body.action === 'start') {
      return await handleStartDeepLink(body);
    }
    if (typeof body.hash === 'string') {
      return await handleWidgetLogin(body);
    }
    return jsonResponse({ ok: false, error: 'Невідома дія входу через Telegram.' }, 400);
  } catch (error) {
    const message =
      error instanceof Error ? error.message : 'Не вдалося увійти через Telegram.';
    console.error('Telegram auth POST failed:', error);
    return jsonResponse({ ok: false, error: message }, 500);
  }
}

async function pollCompletedRequest(
  row: TelegramAuthRequestRow,
): Promise<NextResponse> {
  const admin = getSupabaseAdmin();

  const telegramId: number | null =
    row.telegram_id !== null && row.telegram_id !== undefined ? Number(row.telegram_id) : null;
  if (!telegramId || !Number.isFinite(telegramId)) {
    return jsonResponse({ ok: true, status: 'none' });
  }
  const phone = row.phone ? normalizeUkrainianPhone(row.phone) : null;
  const username = row.telegram_username
    ? normalizeTelegramUsername(row.telegram_username)
    : null;
  const nickname = sanitizeNicknameCandidate(row.telegram_first_name ?? '');

  // Атомарно забираємо завершений запит, щоб він не створив дві сесії.
  const { data: claimed, error: claimError } = await admin
    .from('telegram_auth_requests')
    .update({ status: 'consumed' })
    .eq('id', row.id)
    .eq('status', 'completed')
    .select('*')
    .maybeSingle();

  if (claimError || !claimed) {
    return jsonResponse({ ok: true, status: 'pending' });
  }

  try {
    if (row.link_auth_user_id) {
      const existing = await findDriverProfileByAuthUserId(row.link_auth_user_id);
      const result = await syncDriverAuthProfile({
        authUserId: row.link_auth_user_id,
        deviceId: existing?.deviceId ?? row.device_id,
        phone,
        telegramId,
        telegramUsername: username,
        nickname,
      });
      return jsonResponse({ ok: true, status: 'completed', mode: 'linked', ...result });
    }

    const syntheticEmail = syntheticTelegramEmail(telegramId);
    const { user } = await establishSyntheticSession(syntheticEmail);
    const result = await syncDriverAuthProfile({
      authUserId: user.id,
      deviceId: row.device_id,
      email: syntheticEmail,
      phone,
      telegramId,
      telegramUsername: username,
      nickname,
    });
    return jsonResponse({ ok: true, status: 'completed', mode: 'login', ...result });
  } catch (error) {
    // Повертаємо запит у completed, щоб користувач міг повторити спробу.
    await admin
      .from('telegram_auth_requests')
      .update({ status: 'completed' })
      .eq('id', row.id);
    const message =
      error instanceof Error ? error.message : 'Не вдалося завершити вхід через Telegram.';
    console.error('Telegram auth poll completion failed:', error);
    return jsonResponse({ ok: false, status: 'error', error: message }, 500);
  }
}

/**
 * GET /api/auth/telegram?device_id=... — полінг статусу deep-link входу.
 * Після підтвердження телефону в боті встановлює cookie-сесію та повертає профіль.
 */
export async function GET(request: Request): Promise<Response> {
  if (!isSupabaseAdminConfigured()) {
    return jsonResponse(
      { ok: false, status: 'error', error: 'Вхід через Telegram тимчасово недоступний.' },
      503,
    );
  }

  const url = new URL(request.url);
  const rawDeviceId = url.searchParams.get('device_id') ?? '';
  if (!isValidUuid(rawDeviceId)) {
    return jsonResponse({ ok: false, status: 'error', error: 'Некоректний пристрій.' }, 400);
  }
  const deviceId = rawDeviceId.toLowerCase();

  try {
    const admin = getSupabaseAdmin();
    const { data, error } = await admin
      .from('telegram_auth_requests')
      .select('*')
      .eq('device_id', deviceId)
      .order('created_at', { ascending: false })
      .limit(1)
      .maybeSingle();
    if (error) throw new Error(error.message);
    if (!data) return jsonResponse({ ok: true, status: 'none' });

    const row = data as TelegramAuthRequestRow;
    if (row.status === 'pending') {
      const expiresAt = row.expires_at ? Date.parse(row.expires_at) : 0;
      if (expiresAt && expiresAt < Date.now()) {
        await admin
          .from('telegram_auth_requests')
          .update({ status: 'cancelled' })
          .eq('id', row.id)
          .eq('status', 'pending');
        return jsonResponse({ ok: true, status: 'expired' });
      }
      return jsonResponse({ ok: true, status: 'pending', requestId: row.id });
    }
    if (row.status === 'completed') {
      return await pollCompletedRequest(row);
    }
    return jsonResponse({ ok: true, status: 'none' });
  } catch (error) {
    console.error('Telegram auth GET failed:', error);
    return jsonResponse(
      { ok: false, status: 'error', error: 'Не вдалося перевірити статус входу.' },
      500,
    );
  }
}
