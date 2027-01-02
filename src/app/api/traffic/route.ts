import { NextResponse } from 'next/server';
import {
  TRAFFIC_RATE_LIMIT,
  buildClientHash,
  getClientIp,
  isHoneypotTriggered,
  normalizeDeviceId,
} from '@/lib/antiSpam';
import { consumeSpamSlot } from '@/lib/spamRateLimit';
import { getSupabaseClient, supabaseStatus } from '@/lib/supabase';
import { getSupabaseAdmin, isSupabaseAdminConfigured } from '@/lib/supabaseAdmin';
import {
  TRAFFIC_REPORT_TTL_MINUTES,
  mapTrafficReportRow,
  parseTrafficCreateBody,
  type TrafficReportRow,
} from '@/lib/traffic';
import type { TrafficReport } from '@/types/traffic';

const NO_STORE_HEADERS = { 'Cache-Control': 'no-store' } as const;
const DB_TIMEOUT_MS = 12_000;
const RATE_LIMIT_MESSAGE = 'Забагато позначок трафіку. Спробуйте пізніше.';

function jsonResponse(body: unknown, status = 200): NextResponse {
  return NextResponse.json(body, { status, headers: NO_STORE_HEADERS });
}

function errorResponse(error: string, status: number): NextResponse {
  return NextResponse.json({ error }, { status, headers: NO_STORE_HEADERS });
}

function isMissingTrafficTableError(error: { code?: string; message?: string }): boolean {
  if (error.code === '42P01' || error.code === 'PGRST205') return true;
  const message = (error.message ?? '').toLowerCase();
  return (
    message.includes('traffic_reports') &&
    (message.includes('does not exist') ||
      message.includes('schema cache') ||
      message.includes('relation'))
  );
}

/**
 * GET /api/traffic — активні позначки рівня трафіку водіїв.
 * Читає через серверний Supabase (service_role, якщо налаштовано, інакше anon).
 * Якщо таблицю traffic_reports ще не створено міграцією, повертаємо порожній
 * список і ready=false, щоб карта працювала без помилок.
 */
export async function GET(): Promise<Response> {
  try {
    const client = isSupabaseAdminConfigured()
      ? getSupabaseAdmin()
      : supabaseStatus.configured
        ? getSupabaseClient()
        : null;

    if (!client) {
      return jsonResponse({ reports: [], ready: false });
    }

    const nowIso = new Date().toISOString();
    const { data, error } = await client
      .from('traffic_reports')
      .select('*')
      .gt('expires_at', nowIso)
      .order('created_at', { ascending: false })
      .limit(500)
      .abortSignal(AbortSignal.timeout(DB_TIMEOUT_MS));

    if (error) {
      if (isMissingTrafficTableError(error)) {
        return jsonResponse({ reports: [], ready: false });
      }
      console.error('Failed to load traffic reports:', error.message);
      return errorResponse('Не вдалося завантажити позначки трафіку. Спробуйте ще раз.', 500);
    }

    const nowMs = Date.now();
    const reports = ((data ?? []) as TrafficReportRow[])
      .map((row) => mapTrafficReportRow(row))
      .filter(
        (report): report is TrafficReport =>
          report !== null && new Date(report.expiresAt).getTime() > nowMs,
      );

    return jsonResponse({ reports, ready: true });
  } catch (error) {
    console.error('Traffic fetch failed:', error);
    return errorResponse('Не вдалося завантажити позначки трафіку. Спробуйте ще раз.', 500);
  }
}

/**
 * POST /api/traffic — водій позначає рівень трафіку (free/slow/jam).
 * Перевіряє honeypot, формат, device_id і rate limit (12 позначок / 60 хв).
 */
export async function POST(request: Request): Promise<Response> {
  let body: unknown;
  try {
    body = await request.json();
  } catch {
    return errorResponse('Некоректний формат запиту.', 400);
  }

  if (!body || typeof body !== 'object' || Array.isArray(body)) {
    return errorResponse('Некоректний формат запиту.', 400);
  }

  if (isHoneypotTriggered(body as Record<string, unknown>)) {
    return jsonResponse({ ok: true });
  }

  const parsed = parseTrafficCreateBody(body);
  if (!parsed.ok) {
    return errorResponse(parsed.error, parsed.status);
  }

  const record = body as Record<string, unknown>;
  const deviceId = normalizeDeviceId(record.deviceId);
  if (!deviceId) {
    return errorResponse('Некоректний ідентифікатор пристрою.', 400);
  }

  if (!isSupabaseAdminConfigured()) {
    return errorResponse(
      'Сервіс позначок трафіку недоступний: не налаштовано серверний ключ Supabase.',
      503,
    );
  }

  const clientHash = buildClientHash(getClientIp(request.headers), deviceId);
  try {
    const slot = await consumeSpamSlot(clientHash, 'traffic_report', TRAFFIC_RATE_LIMIT);
    if (!slot.allowed) {
      return errorResponse(RATE_LIMIT_MESSAGE, 429);
    }
  } catch (error) {
    console.error('Traffic rate limit check failed:', error);
    return errorResponse('Не вдалося перевірити обмеження запитів. Спробуйте пізніше.', 500);
  }

  try {
    const admin = getSupabaseAdmin();
    const expiresAt = new Date(
      Date.now() + TRAFFIC_REPORT_TTL_MINUTES * 60_000,
    ).toISOString();
    const { data, error } = await admin
      .from('traffic_reports')
      .insert({
        level: parsed.value.level,
        lat: parsed.value.lat,
        lng: parsed.value.lng,
        road_id: parsed.value.roadId,
        device_id: deviceId,
        expires_at: expiresAt,
      })
      .select('*')
      .abortSignal(AbortSignal.timeout(DB_TIMEOUT_MS))
      .single();

    if (error) {
      if (isMissingTrafficTableError(error)) {
        return errorResponse(
          'Сервіс позначок трафіку ще не налаштовано: застосуйте SQL-міграцію traffic_reports.',
          503,
        );
      }
      console.error('Traffic report insert failed:', error.message);
      return errorResponse('Не вдалося зберегти позначку трафіку. Спробуйте ще раз.', 500);
    }

    const report = mapTrafficReportRow(data as TrafficReportRow);
    if (!report) {
      return errorResponse('База даних повернула некоректну відповідь. Спробуйте ще раз.', 500);
    }

    return jsonResponse({ report });
  } catch (error) {
    console.error('Traffic report creation failed:', error);
    return errorResponse('Не вдалося зберегти позначку трафіку. Спробуйте ще раз.', 500);
  }
}
