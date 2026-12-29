import { after, NextResponse } from 'next/server';
import {
  buildClientHash,
  DRIVE_SESSION_RATE_LIMIT,
  getClientIp,
  isHoneypotTriggered,
  normalizeDeviceId,
  REPORT_RATE_LIMIT,
  validateFormTiming,
} from '@/lib/antiSpam';
import {
  DRIVE_SESSION_BONUS_POINTS,
  parseDriveSessionPayload,
} from '@/lib/potholeDetector';
import { findRoadInCatalog } from '@/lib/roadsCatalog';
import { resolveSiteUrl } from '@/lib/siteUrl';
import { consumeSpamSlot } from '@/lib/spamRateLimit';
import { getSupabaseClient } from '@/lib/supabase';
import { buildTelegramRoadDegradationMessage } from '@/lib/telegram';
import { parseSubmitRoadReportResult } from '@/services/ratingsService';
import { notifyRoadSubscribers } from '@/services/telegramService';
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

function toNonNegativeInt(value: unknown): number {
  const parsed = Number(value);
  return Number.isFinite(parsed) && parsed > 0 ? Math.floor(parsed) : 0;
}

/**
 * Пакетний звіт режиму «Детектор ям»: один запит до /api/reports створює
 * відгуки по всіх пройдених ділянках, маркери найсильніших вибоїн і +30 балів.
 */
async function handleDriveSessionRequest(
  body: Record<string, unknown>,
  request: Request,
): Promise<Response> {
  if (isHoneypotTriggered(body)) {
    return jsonResponse({ ok: true });
  }

  const timing = validateFormTiming(body.formOpenedAt);
  if (!timing.ok) {
    return errorResponse(timing.error, 400);
  }

  const parsed = parseDriveSessionPayload(body);
  if (!parsed.ok) {
    return errorResponse(parsed.error, 400);
  }

  const deviceId = normalizeDeviceId(body.deviceId);
  if (!deviceId) {
    return errorResponse('Некоректний ідентифікатор пристрою.', 400);
  }

  const clientHash = buildClientHash(getClientIp(request.headers), deviceId);
  try {
    const slot = await consumeSpamSlot(clientHash, 'drive_session', DRIVE_SESSION_RATE_LIMIT);
    if (!slot.allowed) {
      return errorResponse(RATE_LIMIT_MESSAGE, 429);
    }
  } catch (error) {
    console.error('Drive session rate limit check failed:', error);
    return errorResponse('Не вдалося перевірити обмеження запитів. Спробуйте пізніше.', 500);
  }

  try {
    const client = getSupabaseClient();
    const { data, error } = await client
      .rpc('submit_drive_session', {
        p_session_id: parsed.payload.sessionId,
        p_segments: parsed.payload.segments,
        p_markers: parsed.payload.markers,
        p_distance_km: parsed.payload.distanceKm,
        p_impacts_total: parsed.payload.impactsTotal,
        p_device_id: deviceId,
      })
      .abortSignal(AbortSignal.timeout(DB_TIMEOUT_MS));

    if (error) {
      console.error('submit_drive_session failed:', error.message);
      if (
        error.code === 'PGRST202' ||
        error.code === '42883' ||
        /could not find the function|schema cache/i.test(error.message)
      ) {
        return errorResponse(
          'База даних ще не оновлена для режиму поїздки. Застосуйте міграцію supabase/migrations/20261225_drive_mode.sql.',
          503,
        );
      }
      return errorResponse('Не вдалося опублікувати звіт поїздки. Спробуйте ще раз.', 500);
    }

    const row = Array.isArray(data) ? data[0] : data;
    if (
      !isRecord(row) ||
      !Array.isArray(row.segments) ||
      !Array.isArray(row.markers)
    ) {
      return errorResponse('База даних повернула некоректну відповідь. Спробуйте ще раз.', 500);
    }

    const alreadyProcessed = Boolean(row.already_processed);
    return jsonResponse({
      ok: true,
      segments: row.segments,
      markers: row.markers,
      driver: isRecord(row.driver) ? row.driver : null,
      pointsAwarded: alreadyProcessed
        ? 0
        : toNonNegativeInt(row.points_awarded) || DRIVE_SESSION_BONUS_POINTS,
      alreadyProcessed,
    });
  } catch (error) {
    console.error('Drive session publication failed:', error);
    return errorResponse(
      'Не вдалося опублікувати звіт поїздки. Перевірте з’єднання та спробуйте ще раз.',
      500,
    );
  }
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

  if (body.kind === 'drive-session') {
    return handleDriveSessionRequest(body, request);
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

    // Сповіщення підписників траси про погіршення стану надсилаємо після
    // відправки відповіді, щоб не затримувати водія.
    const criticalTags = new Set<string>([
      'Ями',
      'Ожеледиця',
      'Слизько',
      'Ремонт дороги',
      'Ями (авто-детектор)',
    ]);
    const isCriticalReport =
      rating <= 2 ||
      tags.some((tag) => criticalTags.has(tag) || tag === 'Ями (авто-детектор)');

    if (isCriticalReport) {
      const reportRoadId = roadId;
      const reportRating = rating;
      const reportTags = [...tags];
      after(async () => {
        try {
          const feature = await findRoadInCatalog(reportRoadId);
          const roadRef =
            typeof feature?.properties.ref === 'string' ? feature.properties.ref.trim() : '';
          if (!feature || !roadRef) return;
          const roadName =
            typeof feature.properties.name === 'string' && feature.properties.name.trim()
              ? feature.properties.name.trim()
              : roadRef;
          const link = `${resolveSiteUrl().origin}/?road=${encodeURIComponent(reportRoadId)}`;
          const message = buildTelegramRoadDegradationMessage({
            roadRef,
            roadName,
            score: reportRating,
            tags: reportTags,
            link,
          });
          await notifyRoadSubscribers(roadRef, message);
        } catch (error) {
          console.error('Telegram report notification failed:', error);
        }
      });
    }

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
