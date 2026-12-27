import { NextResponse } from 'next/server';
import {
  buildClientHash,
  getClientIp,
  isHoneypotTriggered,
  ROAD_PAINT_RATE_LIMIT,
} from '@/lib/antiSpam';
import { consumeSpamSlot } from '@/lib/spamRateLimit';
import { getSupabaseClient } from '@/lib/supabase';
import {
  parsePaintBatchPayload,
  parseSubmitRoadPaintResult,
} from '@/services/roadPaintService';

const RATE_LIMIT_MESSAGE = 'Забагато запитів. Спробуйте пізніше';
const DB_TIMEOUT_MS = 12_000;
const NO_STORE_HEADERS = { 'Cache-Control': 'no-store' };

function jsonResponse(body: unknown, status = 200): NextResponse {
  return NextResponse.json(body, { status, headers: NO_STORE_HEADERS });
}

function errorResponse(error: string, status: number): NextResponse {
  return jsonResponse({ error }, status);
}

function isMissingPaintRpc(error: { code?: string; message?: string }): boolean {
  if (error.code === 'PGRST202' || error.code === '42883') return true;
  return /could not find the function|schema cache|does not exist/i.test(error.message ?? '');
}

/**
 * Етап 15: пакетна оцінка відрізка дороги.
 * Приймає roadIds, rating (4.5 / 3.0 / 1.5) і device_id, перевіряє
 * honeypot + rate limit, а RPC submit_road_paint атомарно оновлює
 * road_ratings, додає відгуки та нараховує бонусні бали водію.
 */
export async function POST(request: Request): Promise<Response> {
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

  const parsed = parsePaintBatchPayload(body);
  if (!parsed.ok) {
    return errorResponse(parsed.error, 400);
  }

  const { roadIds, rating, deviceId } = parsed.payload;
  const clientHash = buildClientHash(getClientIp(request.headers), deviceId);

  try {
    const slot = await consumeSpamSlot(clientHash, 'road_paint', ROAD_PAINT_RATE_LIMIT);
    if (!slot.allowed) {
      return errorResponse(RATE_LIMIT_MESSAGE, 429);
    }
  } catch (error) {
    console.error('Road paint rate limit check failed:', error);
    return errorResponse(
      'Не вдалося перевірити обмеження запитів. Спробуйте пізніше.',
      500,
    );
  }

  try {
    const client = getSupabaseClient();
    const { data, error } = await client
      .rpc('submit_road_paint', {
        p_road_ids: roadIds,
        p_rating: rating,
        p_device_id: deviceId,
      })
      .abortSignal(AbortSignal.timeout(DB_TIMEOUT_MS));

    if (error) {
      console.error('submit_road_paint failed:', error.message);
      if (isMissingPaintRpc(error)) {
        return errorResponse(
          'База даних ще не оновлена для оцінки відрізків. Застосуйте міграцію supabase/migrations/20261227_road_paint.sql.',
          503,
        );
      }
      return errorResponse('Не вдалося зберегти оцінку. Спробуйте ще раз.', 500);
    }

    const result = parseSubmitRoadPaintResult(data, deviceId);
    return jsonResponse({ ok: true, ...result });
  } catch (error) {
    console.error('Road paint saving failed:', error);
    const message =
      error instanceof Error && error.message.startsWith('База даних')
        ? error.message
        : 'Не вдалося зберегти оцінку. Перевірте з’єднання та спробуйте ще раз.';
    return errorResponse(message, 500);
  }
}
