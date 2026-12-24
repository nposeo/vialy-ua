import { getSupabaseClient } from '@/lib/supabase';
import {
  mapDriverProfileRow,
  POINTS_FOR_ROAD_EVENT,
  type DriverProfileRow,
} from '@/services/gamificationService';
import {
  hasFlaggedEvent,
  markEventFlagged,
  REPORTS_HIDE_THRESHOLD,
} from '@/utils/moderation';
import type { DriverProfile } from '@/types/gamification';
import {
  MAX_ROAD_EVENT_COMMENT_LENGTH,
  isRoadEventType,
  type RoadEvent,
  type RoadEventType,
  type RoadEventVote,
} from '@/types/event';

/** Захист від нескінченного спінера, якщо мережа «зависла». */
const REQUEST_TIMEOUT_MS = 12_000;

export { POINTS_FOR_ROAD_EVENT };

export interface RoadEventRow {
  id: number | string;
  type: string | null;
  comment: string | null;
  lat: number | string | null;
  lng: number | string | null;
  confirmations?: number | string | null;
  created_at: string | null;
  expires_at: string | null;
  device_id?: string | null;
  is_hidden?: boolean | null;
  reports_flag?: number | string | null;
}

interface CreateRoadEventRow {
  event: RoadEventRow | null;
  driver?: DriverProfileRow | null;
  points_awarded?: number | string | null;
}

interface VoteRoadEventRow {
  event: RoadEventRow | null;
  hidden?: boolean | null;
  already_voted?: boolean | null;
}

export interface CreateRoadEventInput {
  type: RoadEventType;
  lat: number;
  lng: number;
  comment: string;
  deviceId: string;
  /** Час відкриття форми (мс) для перевірки time-to-submit на сервері. */
  formOpenedAt?: number;
  /** Приховане поле honeypot, яке заповнюють лише боти. */
  websiteUrl?: string;
}

export interface FlagRoadEventResult {
  reportsFlag: number;
  hidden: boolean;
}

export interface CreateRoadEventResult {
  event: RoadEvent;
  driver: DriverProfile | null;
  pointsAwarded: number;
}

export interface VoteRoadEventResult {
  event: RoadEvent | null;
  hidden: boolean;
  alreadyVoted: boolean;
}

function toNonNegativeInt(value: unknown): number {
  const parsed = Number(value);
  return Number.isFinite(parsed) && parsed > 0 ? Math.floor(parsed) : 0;
}

function toSignedInt(value: unknown): number {
  const parsed = Number(value);
  if (!Number.isFinite(parsed)) return 0;
  return Math.trunc(parsed);
}

export function mapRoadEventRow(row: RoadEventRow | null | undefined): RoadEvent | null {
  if (!row || typeof row !== 'object') return null;
  if (row.is_hidden === true) return null;
  if (!isRoadEventType(row.type)) return null;

  const id = Number(row.id);
  const lat = Number(row.lat);
  const lng = Number(row.lng);
  if (!Number.isFinite(id) || !Number.isFinite(lat) || !Number.isFinite(lng)) return null;

  const createdAt = typeof row.created_at === 'string' ? row.created_at : '';
  const expiresAt = typeof row.expires_at === 'string' ? row.expires_at : '';
  if (!createdAt || !expiresAt) return null;

  const comment =
    typeof row.comment === 'string' && row.comment.trim() ? row.comment.trim().slice(0, MAX_ROAD_EVENT_COMMENT_LENGTH) : null;

  return {
    id,
    type: row.type,
    comment,
    lat,
    lng,
    confirmations: toSignedInt(row.confirmations),
    createdAt,
    expiresAt,
    deviceId:
      typeof row.device_id === 'string' && row.device_id.trim() ? row.device_id.trim() : null,
  };
}

function extractRow<T>(data: unknown): T | null {
  if (Array.isArray(data)) return (data[0] as T | undefined) ?? null;
  return data && typeof data === 'object' ? (data as T) : null;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value);
}

/**
 * Перетворює відповідь RPC create_road_event у CreateRoadEventResult.
 * Використовується і серверним API-маршрутом /api/events.
 */
export function parseCreateRoadEventResult(
  data: unknown,
  deviceId: string,
): CreateRoadEventResult {
  const row = extractRow<CreateRoadEventRow>(data);
  const event = mapRoadEventRow(row?.event);
  if (!row || !event) {
    throw new Error('База даних повернула некоректну відповідь. Спробуйте опублікувати ще раз.');
  }

  const driver = mapDriverProfileRow(row.driver, deviceId);

  return {
    event,
    driver,
    pointsAwarded:
      toNonNegativeInt(row.points_awarded) > 0
        ? toNonNegativeInt(row.points_awarded)
        : POINTS_FOR_ROAD_EVENT,
  };
}

function isMissingHiddenColumn(error: { code?: string; message?: string }): boolean {
  if (error.code === '42703' || error.code === 'PGRST204') return true;
  return (error.message ?? '').toLowerCase().includes('is_hidden');
}

/**
 * Завантажує лише активні події: expires_at > now, confirmations >= 0
 * та is_hidden = false (дублює RLS-політику й відсікає приховані записи).
 * Якщо SQL-міграцію етапу 9 ще не застосовано і колонки is_hidden немає,
 * повертаємося до сумісного запиту без неї (приховані записи тоді відсутні).
 */
export async function fetchActiveRoadEvents(): Promise<RoadEvent[]> {
  const client = getSupabaseClient();
  const nowIso = new Date().toISOString();
  const nowMs = Date.now();

  const buildQuery = () =>
    client
      .from('road_events')
      .select('*')
      .gt('expires_at', nowIso)
      .gte('confirmations', 0)
      .order('created_at', { ascending: false })
      .abortSignal(AbortSignal.timeout(REQUEST_TIMEOUT_MS));

  let { data, error } = await buildQuery().eq('is_hidden', false);
  if (error && isMissingHiddenColumn(error)) {
    ({ data, error } = await buildQuery());
  }

  if (error) {
    throw new Error('Не вдалося завантажити активні події на дорогах. Спробуйте ще раз.');
  }

  return ((data ?? []) as RoadEventRow[])
    .map(mapRoadEventRow)
    .filter((event): event is RoadEvent => {
      if (!event) return false;
      return event.confirmations >= 0 && new Date(event.expiresAt).getTime() > nowMs;
    });
}

/**
 * Публікує подію на 4 години через серверний API-шлюз /api/events.
 * Сервер перевіряє honeypot, rate limit (3 події / 60 хв), spam-фільтр
 * і time-to-submit, а далі атомарно створює подію та нараховує +15 балів
 * у RPC create_road_event.
 */
export async function createRoadEvent(
  input: CreateRoadEventInput,
): Promise<CreateRoadEventResult> {
  const safeComment = input.comment.trim().slice(0, MAX_ROAD_EVENT_COMMENT_LENGTH);

  let response: Response;
  try {
    response = await fetch('/api/events', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        type: input.type,
        lat: input.lat,
        lng: input.lng,
        comment: safeComment,
        deviceId: input.deviceId,
        formOpenedAt: input.formOpenedAt,
        website_url: input.websiteUrl ?? '',
      }),
      signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
    });
  } catch {
    throw new Error('Не вдалося опублікувати подію. Перевірте з’єднання та спробуйте ще раз.');
  }

  const payload: unknown = await response.json().catch(() => null);

  if (!response.ok) {
    const message =
      isRecord(payload) && typeof payload.error === 'string' && payload.error.trim()
        ? payload.error
        : 'Не вдалося опублікувати подію. Спробуйте ще раз.';
    throw new Error(message);
  }

  if (!isRecord(payload) || !isRecord(payload.event)) {
    throw new Error('База даних повернула некоректну відповідь. Спробуйте опублікувати ще раз.');
  }

  return {
    event: payload.event as unknown as RoadEvent,
    driver: (payload.driver as DriverProfile | null | undefined) ?? null,
    pointsAwarded:
      toNonNegativeInt(payload.pointsAwarded) > 0
        ? toNonNegativeInt(payload.pointsAwarded)
        : POINTS_FOR_ROAD_EVENT,
  };
}

/**
 * Голосує за подію: «confirm» (👍, +1 підтвердження і +1 год дії) або
 * «clean» (👎, -1; якщо лічильник став від'ємним, подія ховається).
 * Один голос на пристрій для кожної події.
 */
export async function voteRoadEvent(
  eventId: number,
  vote: RoadEventVote,
  deviceId: string,
): Promise<VoteRoadEventResult> {
  const client = getSupabaseClient();

  const { data, error } = await client
    .rpc('vote_road_event', {
      p_event_id: eventId,
      p_vote: vote,
      p_device_id: deviceId,
    })
    .abortSignal(AbortSignal.timeout(REQUEST_TIMEOUT_MS));

  if (error) {
    throw new Error('Не вдалося зберегти голос. Спробуйте ще раз.');
  }

  const row = extractRow<VoteRoadEventRow>(data);
  const event = mapRoadEventRow(row?.event);
  const hidden =
    Boolean(row?.hidden) ||
    !event ||
    event.confirmations < 0 ||
    new Date(event.expiresAt).getTime() <= Date.now();

  return {
    event,
    hidden,
    alreadyVoted: Boolean(row?.already_voted),
  };
}

interface FlagRoadEventRow {
  reports_flag?: number | string | null;
  is_hidden?: boolean | null;
  hidden?: boolean | null;
}

/**
 * Скарга на живу подію: збільшує reports_flag і після 3 скарг автоматично
 * позначає подію is_hidden = true (RPC flag_road_event).
 */
export async function flagRoadEvent(eventId: number): Promise<FlagRoadEventResult> {
  if (hasFlaggedEvent(eventId)) {
    throw new Error('Ви вже скаржилися на цю подію.');
  }

  const client = getSupabaseClient();
  const { data, error } = await client
    .rpc('flag_road_event', { p_event_id: eventId })
    .abortSignal(AbortSignal.timeout(REQUEST_TIMEOUT_MS));

  if (error) {
    throw new Error('Не вдалося надіслати скаргу. Перевірте з’єднання та спробуйте ще раз.');
  }

  const row = extractRow<FlagRoadEventRow>(data);
  if (!row) {
    throw new Error('База даних повернула некоректну відповідь. Спробуйте ще раз.');
  }

  const reportsFlag = toNonNegativeInt(row.reports_flag);
  const hidden =
    Boolean(row.is_hidden) || Boolean(row.hidden) || reportsFlag >= REPORTS_HIDE_THRESHOLD;

  markEventFlagged(eventId);
  return { reportsFlag, hidden };
}
