import { NextResponse, type NextRequest } from 'next/server';
import {
  buildClientHash,
  getClientIp,
  isHoneypotTriggered,
  normalizeDeviceId,
} from '@/lib/antiSpam';
import {
  BRIDGE_INDICATOR_COLUMNS,
  DRIVER_BRIDGE_SOURCE_NAME,
  mapBridgeRow,
  parseBridgeReportPayload,
  type BridgeRow,
} from '@/lib/bridges';
import { consumeSpamSlot } from '@/lib/spamRateLimit';
import { getSupabaseAdmin } from '@/lib/supabaseAdmin';
import { validateCommentSpam } from '@/utils/spamFilter';

const NO_STORE_HEADERS = { 'Cache-Control': 'no-store' } as const;
const BRIDGE_REPORT_RATE_LIMIT = 15;
const RATE_LIMIT_MESSAGE = 'Забагато повідомлень про мости. Спробуйте пізніше.';

function jsonResponse(body: unknown, status = 200): NextResponse {
  return NextResponse.json(body, { status, headers: NO_STORE_HEADERS });
}

function errorResponse(error: string, status: number): NextResponse {
  return jsonResponse({ error }, status);
}

/** POST /api/bridges/report — швидкий репорт водія про зміну стану мосту. */
export async function POST(request: NextRequest): Promise<Response> {
  let body: unknown;
  try {
    body = await request.json();
  } catch {
    return errorResponse('Некоректний формат запиту.', 400);
  }

  if (body && typeof body === 'object' && !Array.isArray(body)) {
    if (isHoneypotTriggered(body as Record<string, unknown>)) {
      return jsonResponse({ ok: true });
    }
  }

  const parsed = parseBridgeReportPayload(body);
  if (!parsed.ok) {
    return errorResponse(parsed.error, 400);
  }

  const spam = validateCommentSpam(parsed.comment, 200);
  if (!spam.ok) {
    return errorResponse(spam.error ?? 'Коментар містить заборонений вміст.', 400);
  }

  const rawDeviceId =
    body && typeof body === 'object' && !Array.isArray(body)
      ? (body as Record<string, unknown>).deviceId
      : null;
  const deviceId = normalizeDeviceId(rawDeviceId);
  const clientHash = buildClientHash(getClientIp(request.headers), deviceId);

  try {
    const slot = await consumeSpamSlot(clientHash, 'bridge_report', BRIDGE_REPORT_RATE_LIMIT);
    if (!slot.allowed) {
      return errorResponse(RATE_LIMIT_MESSAGE, 429);
    }
  } catch (error) {
    console.error('Bridge report rate limit check failed:', error);
    return errorResponse('Не вдалося перевірити обмеження запитів. Спробуйте пізніше.', 500);
  }

  try {
    const admin = getSupabaseAdmin();
    const column = BRIDGE_INDICATOR_COLUMNS[parsed.indicator];
    const update: Record<string, unknown> = {
      [column]: parsed.status,
      updated_at: new Date().toISOString(),
      source_name: DRIVER_BRIDGE_SOURCE_NAME,
    };
    if (parsed.comment) update.comment = parsed.comment;

    const { data, error } = await admin
      .from('bridges')
      .update(update)
      .eq('id', parsed.bridgeId)
      .select('*')
      .maybeSingle();

    if (error) throw error;
    if (!data) {
      return errorResponse('Міст не знайдено.', 404);
    }

    const bridge = mapBridgeRow(data as BridgeRow);
    if (!bridge) {
      return errorResponse('Не вдалося прочитати оновлений стан мосту.', 500);
    }

    return jsonResponse({ ok: true, bridge });
  } catch (error) {
    console.error('Bridge report failed:', error);
    return errorResponse('Не вдалося оновити стан мосту. Спробуйте ще раз.', 500);
  }
}
