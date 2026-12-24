import { NextResponse } from 'next/server';
import { ADMIN_SESSION_COOKIE } from '@/lib/adminAuth';

const NO_STORE_HEADERS = { 'Cache-Control': 'no-store' } as const;

function isHttpsRequest(request: Request): boolean {
  const forwardedProto = request.headers.get('x-forwarded-proto');
  if (forwardedProto) {
    return forwardedProto.split(',')[0]?.trim().toLowerCase() === 'https';
  }
  try {
    return new URL(request.url).protocol === 'https:';
  } catch {
    return false;
  }
}

function clearAdminSession(request: Request): NextResponse {
  const response = NextResponse.json({ ok: true }, { headers: NO_STORE_HEADERS });
  response.cookies.set({
    name: ADMIN_SESSION_COOKIE,
    value: '',
    httpOnly: true,
    sameSite: 'lax',
    secure: isHttpsRequest(request),
    path: '/',
    maxAge: 0,
    expires: new Date(0),
  });
  return response;
}

/** Вихід адміністратора: видаляє cookie admin_session. */
export async function POST(request: Request) {
  return clearAdminSession(request);
}

export async function GET(request: Request) {
  return clearAdminSession(request);
}
