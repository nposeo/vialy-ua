import { point as turfPoint, pointToLineDistance } from '@turf/turf';
import { getRoadsCatalog } from '@/lib/roadsCatalog';
import { normalizeTelegramRoadRef } from '@/lib/telegram';
import { getSupabaseAdmin, isSupabaseAdminConfigured } from '@/lib/supabaseAdmin';

const TELEGRAM_API_ORIGIN = 'https://api.telegram.org';
const TELEGRAM_REQUEST_TIMEOUT_MS = 10_000;

export interface TelegramApiResult {
  ok: boolean;
  status: number;
  errorCode?: number;
  description?: string;
  result?: unknown;
}

export interface NotifyRoadSubscribersResult {
  roadRef: string;
  subscribers: number;
  sent: number;
  removed: number;
  skipped: boolean;
}

export interface NearestNumberedRoad {
  ref: string;
  roadName: string;
  segmentId: string;
  distanceMeters: number;
}

interface TelegramSubscriptionRow {
  chat_id: number | string | null;
}

function getTelegramBotToken(): string {
  return (process.env.TELEGRAM_BOT_TOKEN ?? '').trim();
}

function parseTelegramResponse(data: unknown): {
  ok?: boolean;
  error_code?: number;
  description?: string;
  result?: unknown;
} {
  if (!data || typeof data !== 'object' || Array.isArray(data)) return {};
  const record = data as Record<string, unknown>;
  return {
    ok: typeof record.ok === 'boolean' ? record.ok : undefined,
    error_code: typeof record.error_code === 'number' ? record.error_code : undefined,
    description: typeof record.description === 'string' ? record.description : undefined,
    result: record.result,
  };
}

async function callTelegramApi(
  method: string,
  payload: Record<string, unknown>,
): Promise<TelegramApiResult> {
  const token = getTelegramBotToken();
  if (!token) {
    console.error('Telegram: не задано TELEGRAM_BOT_TOKEN.');
    return {
      ok: false,
      status: 0,
      description: 'Не задано TELEGRAM_BOT_TOKEN.',
    };
  }

  try {
    const response = await fetch(`${TELEGRAM_API_ORIGIN}/bot${token}/${method}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload),
      signal: AbortSignal.timeout(TELEGRAM_REQUEST_TIMEOUT_MS),
    });

    let data: unknown = null;
    try {
      data = await response.json();
    } catch {
      // Telegram інколи повертає порожнє або не-JSON тіло — орієнтуємось на HTTP-статус.
    }

    const parsed = parseTelegramResponse(data);
    const ok = response.ok && parsed.ok !== false;
    if (!ok) {
      return {
        ok: false,
        status: response.status,
        errorCode: parsed.error_code ?? response.status,
        description: parsed.description,
      };
    }

    return {
      ok: true,
      status: response.status,
      result: parsed.result,
    };
  } catch (error) {
    const description = error instanceof Error ? error.message : 'Невідома помилка мережі.';
    console.error(`Telegram API ${method} failed:`, description);
    return { ok: false, status: 0, description };
  }
}

/**
 * Надсилає повідомлення в Telegram через Bot API (parse_mode: 'HTML').
 * Не кидає винятків: повертає структурований результат, щоб виклик із
 * фонового сповіщення не ламав основний запит.
 */
export async function sendTelegramMessage(
  chatId: number | string,
  text: string,
  replyMarkup?: unknown,
): Promise<TelegramApiResult> {
  const payload: Record<string, unknown> = {
    chat_id: chatId,
    text,
    parse_mode: 'HTML',
  };
  if (replyMarkup !== undefined && replyMarkup !== null) {
    payload.reply_markup = replyMarkup;
  }
  return callTelegramApi('sendMessage', payload);
}

/** Відповідає на натискання inline-кнопки, щоб прибрати індикатор завантаження. */
export async function answerTelegramCallbackQuery(
  callbackQueryId: string,
  text: string,
): Promise<TelegramApiResult> {
  return callTelegramApi('answerCallbackQuery', {
    callback_query_id: callbackQueryId,
    text,
  });
}

/**
 * Реєструє URL вебхука в Telegram. Секретний токен (якщо задано
 * TELEGRAM_WEBHOOK_SECRET) Telegram передаватиме в заголовку
 * X-Telegram-Bot-Api-Secret-Token кожного оновлення.
 */
export async function setTelegramWebhook(
  webhookUrl: string,
  secretToken?: string,
): Promise<TelegramApiResult> {
  const payload: Record<string, unknown> = {
    url: webhookUrl,
    allowed_updates: ['message', 'callback_query'],
  };
  const secret = (secretToken ?? process.env.TELEGRAM_WEBHOOK_SECRET ?? '').trim();
  if (secret) payload.secret_token = secret;
  return callTelegramApi('setWebhook', payload);
}

/**
 * Сповіщає всіх підписників конкретної траси. Якщо Telegram повернув 403
 * (користувач заблокував бота), підписку автоматично видаляємо.
 */
export async function notifyRoadSubscribers(
  roadRef: string,
  messageText: string,
): Promise<NotifyRoadSubscribersResult> {
  const normalizedRef = normalizeTelegramRoadRef(roadRef);
  const empty: NotifyRoadSubscribersResult = {
    roadRef: normalizedRef,
    subscribers: 0,
    sent: 0,
    removed: 0,
    skipped: true,
  };

  if (!normalizedRef || !messageText.trim()) return empty;
  if (!getTelegramBotToken()) {
    console.warn('Telegram: сповіщення пропущено — не задано TELEGRAM_BOT_TOKEN.');
    return empty;
  }
  if (!isSupabaseAdminConfigured()) {
    console.warn('Telegram: сповіщення пропущено — не налаштовано Supabase Admin.');
    return empty;
  }

  try {
    const admin = getSupabaseAdmin();
    const { data, error } = await admin
      .from('telegram_subscriptions')
      .select('chat_id')
      .eq('road_ref', normalizedRef);

    if (error) {
      console.error('Telegram: не вдалося завантажити підписки:', error.message);
      return empty;
    }

    const rows = (data ?? []) as TelegramSubscriptionRow[];
    const chatIds = Array.from(
      new Set(
        rows
          .map((row) => row.chat_id)
          .filter((value): value is number | string => value !== null && value !== undefined),
      ),
    );

    let sent = 0;
    let removed = 0;

    for (const chatId of chatIds) {
      const result = await sendTelegramMessage(chatId, messageText);
      if (result.ok) {
        sent += 1;
        continue;
      }

      const blocked = result.status === 403 || result.errorCode === 403;
      if (!blocked) continue;

      const { error: deleteError } = await admin
        .from('telegram_subscriptions')
        .delete()
        .eq('road_ref', normalizedRef)
        .eq('chat_id', chatId);

      if (deleteError) {
        console.error(
          `Telegram: не вдалося видалити підписку chat_id=${chatId} (${normalizedRef}):`,
          deleteError.message,
        );
      } else {
        removed += 1;
      }
    }

    return {
      roadRef: normalizedRef,
      subscribers: chatIds.length,
      sent,
      removed,
      skipped: false,
    };
  } catch (error) {
    console.error('Telegram: помилка надсилання сповіщень:', error);
    return empty;
  }
}

/**
 * Знаходить найближчу пронумеровану трасу з public/roads.geojson у межах
 * заданого радіуса (за замовчуванням 150 м) для прив'язки живої події.
 */
export async function findNearestNumberedRoad(
  lat: number,
  lng: number,
  radiusMeters = 150,
): Promise<NearestNumberedRoad | null> {
  if (!Number.isFinite(lat) || !Number.isFinite(lng) || radiusMeters <= 0) return null;

  const roads = await getRoadsCatalog();
  if (roads.length === 0) return null;

  const deltaLat = radiusMeters / 111_320 + 0.0002;
  const cosLat = Math.max(0.2, Math.cos((lat * Math.PI) / 180));
  const deltaLng = radiusMeters / (111_320 * cosLat) + 0.0002;
  const eventPoint = turfPoint([lng, lat]);
  let best: NearestNumberedRoad | null = null;

  for (const feature of roads) {
    const ref = typeof feature.properties?.ref === 'string' ? feature.properties.ref.trim() : '';
    if (!ref) continue;

    const coords = feature.geometry?.coordinates;
    if (!Array.isArray(coords) || coords.length < 2) continue;

    let minLng = Infinity;
    let maxLng = -Infinity;
    let minLat = Infinity;
    let maxLat = -Infinity;
    for (const coord of coords) {
      const cLng = coord[0];
      const cLat = coord[1];
      if (!Number.isFinite(cLng) || !Number.isFinite(cLat)) continue;
      if (cLng < minLng) minLng = cLng;
      if (cLng > maxLng) maxLng = cLng;
      if (cLat < minLat) minLat = cLat;
      if (cLat > maxLat) maxLat = cLat;
    }

    if (!Number.isFinite(minLng) || !Number.isFinite(minLat)) continue;
    if (
      lng < minLng - deltaLng ||
      lng > maxLng + deltaLng ||
      lat < minLat - deltaLat ||
      lat > maxLat + deltaLat
    ) {
      continue;
    }

    let distanceMeters: number;
    try {
      distanceMeters = pointToLineDistance(eventPoint, feature, { units: 'meters' });
    } catch {
      continue;
    }

    if (!Number.isFinite(distanceMeters) || distanceMeters > radiusMeters) continue;
    if (best && distanceMeters >= best.distanceMeters) continue;

    best = {
      ref,
      roadName:
        typeof feature.properties.name === 'string' && feature.properties.name.trim()
          ? feature.properties.name.trim()
          : ref,
      segmentId: feature.properties.id,
      distanceMeters,
    };
  }

  return best;
}
