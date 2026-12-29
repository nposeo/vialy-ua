import { NextResponse } from 'next/server';
import {
  ADMIN_SESSION_COOKIE,
  isValidAdminSession,
  verifyAdminPassword,
} from '@/lib/adminAuth';
import { setTelegramWebhook } from '@/services/telegramService';

const NO_STORE_HEADERS = { 'Cache-Control': 'no-store' } as const;

function jsonResponse(body: unknown, status = 200): NextResponse {
  return NextResponse.json(body, { status, headers: NO_STORE_HEADERS });
}

function readCookie(request: Request, name: string): string | null {
  const header = request.headers.get('cookie') ?? '';
  for (const part of header.split(';')) {
    const separator = part.indexOf('=');
    if (separator === -1) continue;
    const key = part.slice(0, separator).trim();
    if (key !== name) continue;
    return part.slice(separator + 1).trim();
  }
  return null;
}

function extractBearer(header: string | null): string {
  if (!header) return '';
  const match = header.match(/^Bearer\s+(.+)$/i);
  return match ? match[1].trim() : '';
}

function resolveWebhookUrl(request: Request): string {
  const explicit = (process.env.TELEGRAM_WEBHOOK_URL ?? '').trim();
  if (explicit) return explicit;

  const siteUrl = (process.env.NEXT_PUBLIC_SITE_URL ?? '').trim();
  if (siteUrl) {
    try {
      return `${new URL(siteUrl).origin}/api/telegram/webhook`;
    } catch {
      // Некоректний NEXT_PUBLIC_SITE_URL — візьмемо хост із запиту.
    }
  }

  const requestUrl = new URL(request.url);
  const host =
    request.headers.get('x-forwarded-host')?.split(',')[0]?.trim() ||
    request.headers.get('host')?.trim() ||
    requestUrl.host;
  const proto =
    request.headers.get('x-forwarded-proto')?.split(',')[0]?.trim() ||
    requestUrl.protocol.replace(':', '') ||
    'https';
  return `${proto}://${host}/api/telegram/webhook`;
}

/**
 * GET /api/telegram/setup?password=ADMIN_PASSWORD
 * Захищений ADMIN_PASSWORD (також приймає x-admin-password, Bearer-токен
 * або вже встановлену cookie адміністратора). Реєструє вебхук у Telegram.
 */
export async function GET(request: Request): Promise<Response> {
  const expectedPassword = process.env.ADMIN_PASSWORD;
  if (!expectedPassword) {
    return jsonResponse(
      { ok: false, error: 'Сервіс не налаштований: не задано ADMIN_PASSWORD.' },
      500,
    );
  }

  const url = new URL(request.url);
  const password =
    url.searchParams.get('password') ??
    url.searchParams.get('key') ??
    request.headers.get('x-admin-password') ??
    extractBearer(request.headers.get('authorization')) ??
    '';

  const adminCookie = readCookie(request, ADMIN_SESSION_COOKIE);
  const authorized =
    verifyAdminPassword(password, expectedPassword) ||
    isValidAdminSession(adminCookie);

  if (!authorized) {
    return jsonResponse(
      { ok: false, error: 'Потрібна авторизація адміністратора (ADMIN_PASSWORD).' },
      401,
    );
  }

  const token = (process.env.TELEGRAM_BOT_TOKEN ?? '').trim();
  if (!token) {
    return jsonResponse(
      { ok: false, error: 'Не задано TELEGRAM_BOT_TOKEN.' },
      500,
    );
  }

  const webhookUrl = resolveWebhookUrl(request);
  const result = await setTelegramWebhook(webhookUrl);
  if (!result.ok) {
    return jsonResponse(
      {
        ok: false,
        webhookUrl,
        error: result.description ?? 'Не вдалося зареєструвати вебхук у Telegram.',
        status: result.status,
        errorCode: result.errorCode,
      },
      502,
    );
  }

  return jsonResponse({
    ok: true,
    webhookUrl,
    result: result.result ?? null,
  });
}
