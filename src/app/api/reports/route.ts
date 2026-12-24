import { NextResponse } from 'next/server';
import {
  buildClientHash,
  getClientIp,
  isHoneypotTriggered,
  normalizeDeviceId,
  REPORT_RATE_LIMIT,
  validateFormTiming,
} from '@/lib/antiSpam';
import { consumeSpamSlot } from '@/lib/spamRateLimit';
import { getSupabaseClient } from '@/lib/supabase';
import { parseSubmitRoadReportResult } from '@/services/ratingsService';
import { validateCommentSpam } from '@/utils/spamFilter';
import {
  MAX_REPORT_COMMENT_LENGTH,
  REPORT_TAGS,
  type ReportTag,
} from '@/types/road';

const RATE_LIMIT_MESSAGE = 'Забагато запитів. Спробуйте пізніше';
const DB_TIMEOUT_MS = 12_000;
const NO_STORE_HEADERS = { 'Cache-Control': 'no-store' };

function jsonResponse(body: unknown, status = 200): NextResponse {
  return NextResponse.json(body, { status, headers: NO_STORE_HEADERS });
}

function errorResponse(error: string, status: number): NextResponse {
  return jsonResponse({ error }, status);
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value);
}

export async function POST(request: Request): Promise<Response> {
  let body: unknown;
  try {
    body = await request.json();
  } catch {
    return errorResponse('Некоректний формат запиту.', 400);
  }

  if (!isRecord(body)) {
    return errorResponse('Некоректний формат запиту.', 400);
  }

  // 1. Honeypot: бот заповнив приховане поле — тихо відповідаємо 200 без запису.
  if (isHoneypotTriggered(body)) {
    return jsonResponse({ ok: true });
  }

  // 4. Time-to-submit: форма має бути відкрита щонайменше 1.5 с.
  const timing = validateFormTiming(body.formOpenedAt);
  if (!timing.ok) {
    return errorResponse(timing.error, 400);
  }

  const roadId = typeof body.roadId === 'string' ? body.roadId.trim() : '';
  if (!roadId || roadId.length > 64) {
    return errorResponse('Некоректний ідентифікатор ділянки.', 400);
  }

  const rating = Number(body.rating);
  if (!Number.isInteger(rating) || rating < 1 || rating > 5) {
    return errorResponse('Оцінка має бути від 1 до 5.', 400);
  }

  const rawTags = Array.isArray(body.tags) ? body.tags : [];
  const tags = Array.from(
    new Set(
      rawTags.filter(
        (tag): tag is ReportTag =>
          typeof tag === 'string' && (REPORT_TAGS as readonly string[]).includes(tag),
      ),
    ),
  );

  const comment = typeof body.comment === 'string' ? body.comment.trim() : '';
  if (comment.length > MAX_REPORT_COMMENT_LENGTH) {
    return errorResponse(
      `Коментар не може бути довшим за ${MAX_REPORT_COMMENT_LENGTH} символів.`,
      400,
    );
  }

  // 3. Фільтр спаму для коментаря.
  const spam = validateCommentSpam(comment, MAX_REPORT_COMMENT_LENGTH);
  if (!spam.ok) {
    return errorResponse(spam.error ?? 'Коментар містить заборонений вміст.', 400);
  }

  const rawDeviceId = body.deviceId;
  let deviceId: string | null = null;
  if (rawDeviceId !== undefined && rawDeviceId !== null && rawDeviceId !== '') {
    deviceId = normalizeDeviceId(rawDeviceId);
    if (!deviceId) {
      return errorResponse('Некоректний ідентифікатор пристрою.', 400);
    }
  }

  // 2. Rate limiting: до 5 оцінок за 60 хвилин на client_hash (IP + device_id).
  const clientHash = buildClientHash(getClientIp(request.headers), deviceId);
  try {
    const slot = await consumeSpamSlot(clientHash, 'road_report', REPORT_RATE_LIMIT);
    if (!slot.allowed) {
      return errorResponse(RATE_LIMIT_MESSAGE, 429);
    }
  } catch (error) {
    console.error('Rate limit check failed:', error);
    return errorResponse('Не вдалося перевірити обмеження запитів. Спробуйте пізніше.', 500);
  }

  try {
    const client = getSupabaseClient();
    const { data, error } = await client
      .rpc('submit_road_report', {
        p_road_id: roadId,
        p_rating: rating,
        p_tags: tags,
        p_comment: comment.length > 0 ? comment : null,
        p_device_id: deviceId,
      })
      .abortSignal(AbortSignal.timeout(DB_TIMEOUT_MS));

    if (error) {
      console.error('submit_road_report failed:', error.message);
      return errorResponse('Не вдалося зберегти відгук. Спробуйте ще раз.', 500);
    }

    const result = parseSubmitRoadReportResult(data, deviceId);
    return jsonResponse(result);
  } catch (error) {
    console.error('Report creation failed:', error);
    const message =
      error instanceof Error && error.message.startsWith('База даних')
        ? error.message
        : 'Не вдалося зберегти відгук. Перевірте з’єднання та спробуйте ще раз.';
    return errorResponse(message, 500);
  }
}
