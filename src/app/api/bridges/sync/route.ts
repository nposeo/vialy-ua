import { NextResponse, type NextRequest } from 'next/server';
import { ADMIN_SESSION_COOKIE, isValidAdminSession } from '@/lib/adminAuth';
import {
  MOSTYKYIV_SOURCE_NAME,
  getBridgeCatalogEntry,
  mapBridgeRow,
  mergeBridgeUpdate,
  parseMostykyivHtml,
  toBridgeRow,
  type BridgeRow,
} from '@/lib/bridges';
import { getSupabaseAdmin } from '@/lib/supabaseAdmin';

const NO_STORE_HEADERS = { 'Cache-Control': 'no-store' } as const;
const MOSTYKYIV_URL = 'https://t.me/s/mostykyiv';
const FETCH_TIMEOUT_MS = 15_000;

function jsonResponse(body: unknown, status = 200): NextResponse {
  return NextResponse.json(body, { status, headers: NO_STORE_HEADERS });
}

function isAuthorized(request: NextRequest): boolean {
  const secret = (process.env.CRON_SECRET ?? '').trim();
  if (!secret) return true;

  const authorization = request.headers.get('authorization') ?? '';
  if (authorization === `Bearer ${secret}`) return true;
  if (request.headers.get('x-cron-secret') === secret) return true;
  return isValidAdminSession(request.cookies.get(ADMIN_SESSION_COOKIE)?.value);
}

/**
 * Завантажує публічну сторінку каналу @mostykyiv, парсить останнє
 * повідомлення зі статусами мостів Києва та оновлює таблицю bridges.
 */
async function syncBridgesFromMostykyiv(): Promise<{
  ok: true;
  updated: number;
  source: string;
  messageText: string | null;
  updatedIds: string[];
}> {
  const response = await fetch(MOSTYKYIV_URL, {
    headers: {
      'User-Agent': 'Mozilla/5.0 (compatible; VialyUA/1.0; +https://vialy.ua)',
      Accept: 'text/html,application/xhtml+xml',
      'Accept-Language': 'uk,en;q=0.8',
    },
    cache: 'no-store',
    signal: AbortSignal.timeout(FETCH_TIMEOUT_MS),
  });

  if (!response.ok) {
    throw new Error(`Telegram returned HTTP ${response.status}`);
  }

  const html = await response.text();
  const parsed = parseMostykyivHtml(html);

  if (parsed.updates.length === 0) {
    return {
      ok: true,
      updated: 0,
      source: MOSTYKYIV_SOURCE_NAME,
      messageText: parsed.messageText,
      updatedIds: [],
    };
  }

  const admin = getSupabaseAdmin();
  const ids = parsed.updates.map((update) => update.bridgeId);
  const { data: existingRows, error: selectError } = await admin
    .from('bridges')
    .select('*')
    .in('id', ids);

  if (selectError) throw selectError;

  const existingById = new Map<string, BridgeRow>();
  for (const row of (existingRows ?? []) as BridgeRow[]) {
    if (typeof row.id === 'string') existingById.set(row.id, row);
  }

  const nowIso = new Date().toISOString();
  const rowsToUpsert: Array<Record<string, unknown>> = [];
  const updatedIds: string[] = [];

  for (const update of parsed.updates) {
    const existingRow = existingById.get(update.bridgeId);
    const base = existingRow
      ? mapBridgeRow(existingRow)
      : getBridgeCatalogEntry(update.bridgeId);
    if (!base) continue;

    const merged = mergeBridgeUpdate(base, update, nowIso, MOSTYKYIV_SOURCE_NAME);
    rowsToUpsert.push(toBridgeRow(merged));
    updatedIds.push(merged.id);
  }

  if (rowsToUpsert.length > 0) {
    const { error: upsertError } = await admin
      .from('bridges')
      .upsert(rowsToUpsert, { onConflict: 'id' });
    if (upsertError) throw upsertError;
  }

  return {
    ok: true,
    updated: rowsToUpsert.length,
    source: MOSTYKYIV_SOURCE_NAME,
    messageText: parsed.messageText,
    updatedIds,
  };
}

/** GET /api/bridges/sync — викликається Vercel Cron кожні 5 хвилин. */
export async function GET(request: NextRequest) {
  if (!isAuthorized(request)) {
    return jsonResponse({ error: 'Потрібна авторизація.' }, 401);
  }

  try {
    const result = await syncBridgesFromMostykyiv();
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
    const result = await syncBridgesFromMostykyiv();
    return jsonResponse(result);
  } catch (error) {
    console.error('Bridges manual sync failed:', error);
    return jsonResponse(
      { error: 'Не вдалося оновити стан мостів із @mostykyiv. Спробуйте пізніше.' },
      502,
    );
  }
}
