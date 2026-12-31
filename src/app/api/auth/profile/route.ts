import { NextResponse } from 'next/server';
import {
  extractAuthUserProfile,
  getAuthenticatedUser,
  syncDriverAuthProfile,
} from '@/lib/authServer';
import { isValidUuid } from '@/lib/authValidation';

const NO_STORE_HEADERS = { 'Cache-Control': 'no-store' } as const;

function jsonResponse(body: unknown, status = 200): NextResponse {
  return NextResponse.json(body, { status, headers: NO_STORE_HEADERS });
}

/**
 * GET /api/auth/profile?device_id=... — повертає профіль залогованого водія
 * та синхронізує локальний анонімний прогрес із акаунтом (злиття балів).
 */
export async function GET(request: Request): Promise<Response> {
  const user = await getAuthenticatedUser();
  if (!user) {
    return jsonResponse({ ok: true, authenticated: false });
  }

  const url = new URL(request.url);
  const rawDeviceId = url.searchParams.get('device_id') ?? '';
  const deviceId = isValidUuid(rawDeviceId)
    ? rawDeviceId.trim().toLowerCase()
    : crypto.randomUUID();

  try {
    const info = extractAuthUserProfile(user);
    const result = await syncDriverAuthProfile({
      authUserId: user.id,
      deviceId,
      email: info.email,
      phone: info.phone,
      avatarUrl: info.avatarUrl,
      nickname: info.nickname,
    });
    return jsonResponse({
      ok: true,
      authenticated: true,
      userId: user.id,
      profile: result.profile,
      deviceId: result.deviceId,
      linked: result.linked,
    });
  } catch (error) {
    const message =
      error instanceof Error ? error.message : 'Не вдалося завантажити профіль водія.';
    console.error('Auth profile GET failed:', error);
    return jsonResponse({ ok: false, authenticated: true, error: message }, 500);
  }
}
