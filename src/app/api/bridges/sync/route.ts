import { NextResponse, type NextRequest } from 'next/server';
import { ADMIN_SESSION_COOKIE, isValidAdminSession } from '@/lib/adminAuth';
import { syncBridgesFromTelegram } from '@/lib/bridgesSync';

const NO_STORE_HEADERS = { 'Cache-Control': 'no-store' } as const;

function jsonResponse(body: unknown, status = 200): NextResponse {
  return NextResponse.json(body, { status, headers: NO_STORE_HEADERS });
}

function isAuthorized(request: NextRequest): boolean {
  const secret = (process.env.CRON_SECRET ?? '').trim();
  if (!secret) return true;

  const authorization = request.headers.get('authorization') ?? '';
  if (authorization === `Bearer ${secret}`) return true;
  if (request.headers.get('x-cron-secret') === secret) return true;
  // Простий секретний параметр для безкоштовного зовнішнього пінгу (cron-job.org):
  // /api/bridges/sync?key=<CRON_SECRET>
  if (request.nextUrl.searchParams.get('key') === secret) return true;
  return isValidAdminSession(request.cookies.get(ADMIN_SESSION_COOKIE)?.value);
}

/**
 * GET /api/bridges/sync — ручний/зовнішній пінг (cron-job.org, UptimeRobot тощо).
 * Якщо CRON_SECRET не задано — відкритий; інакше потрібен Bearer, x-cron-secret,
 * ?key=... або cookie адміністратора.
 */
export async function GET(request: NextRequest) {
  if (!isAuthorized(request)) {
    return jsonResponse({ error: 'Потрібна авторизація.' }, 401);
  }

  try {
    const result = await syncBridgesFromTelegram();
    return jsonResponse(result);
  } catch (error) {
    console.error('Bridges sync failed:', error);
    return jsonResponse(
      { error: 'Не вдалося оновити стан мостів із @mostykyiv. Спробуйте пізніше.' },
      502,
    );
  }
}

/** POST /api/bridges/sync — ручний запуск синхронізації з адмін-панелі. */
export async function POST(request: NextRequest) {
  if (!isAuthorized(request)) {
    return jsonResponse({ error: 'Потрібна авторизація.' }, 401);
  }

  try {
    const result = await syncBridgesFromTelegram();
    return jsonResponse(result);
  } catch (error) {
    console.error('Bridges manual sync failed:', error);
    return jsonResponse(
      { error: 'Не вдалося оновити стан мостів із @mostykyiv. Спробуйте пізніше.' },
      502,
    );
  }
}
