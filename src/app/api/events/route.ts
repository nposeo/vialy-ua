import { after, NextResponse } from 'next/server';
import {
  buildClientHash,
  EVENT_RATE_LIMIT,
  getClientIp,
  isHoneypotTriggered,
  normalizeDeviceId,
  validateFormTiming,
} from '@/lib/antiSpam';
import { resolveSiteUrl } from '@/lib/siteUrl';
import { consumeSpamSlot } from '@/lib/spamRateLimit';
import { getSupabaseClient } from '@/lib/supabase';
import { buildTelegramRoadEventMessage } from '@/lib/telegram';
import { parseCreateRoadEventResult } from '@/services/eventsService';
import {
  findNearestNumberedRoad,
  notifyRoadSubscribers,
} from '@/services/telegramService';
import { validateCommentSpam } from '@/utils/spamFilter';
import {
  MAX_ROAD_EVENT_COMMENT_LENGTH,
  ROAD_EVENT_TYPE_META,
  isRoadEventType,
  type RoadEventType,
} from '@/types/event';

const NOTIFIABLE_EVENT_TYPES = new Set<RoadEventType>([
  'repair',
  'ice',
  'accident',
  'pothole',
]);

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

  // 1. Honeypot: тихо повертаємо 200 без запису в БД.
  if (isHoneypotTriggered(body)) {
    return jsonResponse({ ok: true });
  }

  // 4. Time-to-submit: форма має бути відкрита щонайменше 1.5 с.
  const timing = validateFormTiming(body.formOpenedAt);
  if (!timing.ok) {
    return errorResponse(timing.error, 400);
  }

  const type = body.type;
  if (!isRoadEventType(type)) {
    return errorResponse('Невідомий тип події.', 400);
  }

  const lat = Number(body.lat);
  const lng = Number(body.lng);
  if (
    !Number.isFinite(lat) ||
    !Number.isFinite(lng) ||
    lat < 40 ||
    lat > 56 ||
    lng < 18 ||
    lng > 45
  ) {
    return errorResponse('Некоректні координати події.', 400);
  }

  const comment = typeof body.comment === 'string' ? body.comment.trim() : '';
  if (comment.length > MAX_ROAD_EVENT_COMMENT_LENGTH) {
    return errorResponse(
      `Коментар не може бути довшим за ${MAX_ROAD_EVENT_COMMENT_LENGTH} символів.`,
      400,
    );
  }

  // 3. Фільтр спаму для коментаря.
  const spam = validateCommentSpam(comment, MAX_ROAD_EVENT_COMMENT_LENGTH);
  if (!spam.ok) {
    return errorResponse(spam.error ?? 'Коментар містить заборонений вміст.', 400);
  }

  const deviceId = normalizeDeviceId(body.deviceId);
  if (!deviceId) {
    return errorResponse('Некоректний ідентифікатор пристрою.', 400);
  }

  // 2. Rate limiting: до 3 подій за 60 хвилин на client_hash (IP + device_id).
  const clientHash = buildClientHash(getClientIp(request.headers), deviceId);
  try {
    const slot = await consumeSpamSlot(clientHash, 'road_event', EVENT_RATE_LIMIT);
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
      .rpc('create_road_event', {
        p_type: type,
        p_lat: lat,
        p_lng: lng,
        p_comment: comment.length > 0 ? comment : null,
        p_device_id: deviceId,
      })
      .abortSignal(AbortSignal.timeout(DB_TIMEOUT_MS));

    if (error) {
      console.error('create_road_event failed:', error.message);
      return errorResponse('Не вдалося опублікувати подію. Спробуйте ще раз.', 500);
    }

    const result = parseCreateRoadEventResult(data, deviceId);

    // Сповіщення підписників найближчої траси (у радіусі 150 м) надсилаємо
    // асинхронно після відповіді, щоб не затримувати публікацію події.
    if (NOTIFIABLE_EVENT_TYPES.has(type)) {
      const eventLat = lat;
      const eventLng = lng;
      const eventType = type;
      const eventComment = comment;
      after(async () => {
        try {
          const nearest = await findNearestNumberedRoad(eventLat, eventLng, 150);
          if (!nearest) return;
          const link = `${resolveSiteUrl().origin}/?road=${encodeURIComponent(nearest.segmentId)}`;
          const message = buildTelegramRoadEventMessage({
            roadRef: nearest.ref,
            eventLabel: ROAD_EVENT_TYPE_META[eventType].shortLabel,
            comment: eventComment.length > 0 ? eventComment : null,
            link,
          });
          await notifyRoadSubscribers(nearest.ref, message);
        } catch (error) {
          console.error('Telegram event notification failed:', error);
        }
      });
    }

    return jsonResponse(result);
  } catch (error) {
    console.error('Event creation failed:', error);
    const message =
      error instanceof Error && error.message.startsWith('База даних')
        ? error.message
        : 'Не вдалося опублікувати подію. Перевірте з’єднання та спробуйте ще раз.';
    return errorResponse(message, 500);
  }
}
