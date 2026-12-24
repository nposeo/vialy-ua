import { NextResponse } from 'next/server';
import {
  ADMIN_SESSION_COOKIE,
  ADMIN_SESSION_MAX_AGE_SECONDS,
  ADMIN_SESSION_VALUE,
  verifyAdminPassword,
} from '@/lib/adminAuth';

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

function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value);
}

/**
 * Вхід адміністратора: порівнює пароль із ADMIN_PASSWORD і встановлює
 * httpOnly cookie admin_session=true на 7 днів.
 */
export async function POST(request: Request) {
  const expectedPassword = process.env.ADMIN_PASSWORD;
  if (!expectedPassword) {
    return NextResponse.json(
      { error: 'Адмін-панель не налаштована: не задано ADMIN_PASSWORD.' },
      { status: 500, headers: NO_STORE_HEADERS },
    );
  }

  let payload: unknown;
  try {
    payload = await request.json();
  } catch {
    return NextResponse.json(
      { error: 'Некоректний запит.' },
      { status: 400, headers: NO_STORE_HEADERS },
    );
  }

  const password = isRecord(payload) ? payload.password : undefined;
  if (typeof password !== 'string' || password.length === 0) {
    return NextResponse.json(
      { error: 'Введіть пароль.' },
      { status: 400, headers: NO_STORE_HEADERS },
    );
  }

  if (!verifyAdminPassword(password, expectedPassword)) {
    return NextResponse.json(
      { error: 'Невірний пароль.' },
      { status: 401, headers: NO_STORE_HEADERS },
    );
  }

  const response = NextResponse.json({ ok: true }, { headers: NO_STORE_HEADERS });
  response.cookies.set({
    name: ADMIN_SESSION_COOKIE,
    value: ADMIN_SESSION_VALUE,
    httpOnly: true,
    sameSite: 'lax',
    secure: isHttpsRequest(request),
    path: '/',
    maxAge: ADMIN_SESSION_MAX_AGE_SECONDS,
  });
  return response;
}
