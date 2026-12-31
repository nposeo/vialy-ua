import { NextResponse } from 'next/server';
import {
  extractAuthUserProfile,
  getAuthenticatedUser,
  syncDriverAuthProfile,
} from '@/lib/authServer';
import { buildRedirectPathWithAuth, isValidUuid, sanitizeNextPath } from '@/lib/authValidation';
import { createSupabaseAuthServerClient } from '@/lib/supabaseAuthServer';

const OAUTH_DEVICE_COOKIE = 'vialy_oauth_device_id';

function readCookie(request: Request, name: string): string | null {
  const header = request.headers.get('cookie') ?? '';
  for (const part of header.split(';')) {
    const separator = part.indexOf('=');
    if (separator === -1) continue;
    if (part.slice(0, separator).trim() !== name) continue;
    try {
      return decodeURIComponent(part.slice(separator + 1).trim());
    } catch {
      return part.slice(separator + 1).trim();
    }
  }
  return null;
}

function redirectWithAuth(origin: string, next: string, status: string): NextResponse {
  const response = NextResponse.redirect(
    new URL(buildRedirectPathWithAuth(next, status), origin),
  );
  response.cookies.delete(OAUTH_DEVICE_COOKIE);
  return response;
}

/**
 * GET /auth/callback — завершення OAuth (Google/Apple) та Email-посилання.
 * Обмінює code на cookie-сесію і синхронізує/зливає профіль водія з поточним device_id.
 */
export async function GET(request: Request): Promise<Response> {
  const url = new URL(request.url);
  const origin = url.origin;
  const next = sanitizeNextPath(url.searchParams.get('next'));
  const errorParam = url.searchParams.get('error');
  const code = url.searchParams.get('code');

  if (errorParam || !code) {
    return redirectWithAuth(origin, next, 'failed');
  }

  try {
    const client = await createSupabaseAuthServerClient();
    const { error } = await client.auth.exchangeCodeForSession(code);
    if (error) {
      return redirectWithAuth(origin, next, 'failed');
    }

    const user = await getAuthenticatedUser();
    if (!user) {
      return redirectWithAuth(origin, next, 'failed');
    }

    const rawDeviceId = url.searchParams.get('device_id') ?? readCookie(request, OAUTH_DEVICE_COOKIE);
    if (rawDeviceId && isValidUuid(rawDeviceId)) {
      const info = extractAuthUserProfile(user);
      try {
        await syncDriverAuthProfile({
          authUserId: user.id,
          deviceId: rawDeviceId.trim().toLowerCase(),
          email: info.email,
          phone: info.phone,
          avatarUrl: info.avatarUrl,
          nickname: info.nickname,
        });
      } catch (syncError) {
        console.error('Auth callback: не вдалося синхронізувати профіль:', syncError);
      }
    }

    return redirectWithAuth(origin, next, 'success');
  } catch (error) {
    console.error('Auth callback error:', error);
    return redirectWithAuth(origin, next, 'failed');
  }
}
