import { getSupabaseClient } from '@/lib/supabase';
import {
  mapDriverProfileRow,
  POINTS_FOR_ROAD_EVENT,
  type DriverProfileRow,
} from '@/services/gamificationService';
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

interface RoadEventRow {
  id: number | string;
  type: string | null;
  comment: string | null;
  lat: number | string | null;
  lng: number | string | null;
  confirmations?: number | string | null;
  created_at: string | null;
  expires_at: string | null;
  device_id?: string | null;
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

function mapRoadEventRow(row: RoadEventRow | null | undefined): RoadEvent | null {
  if (!row || typeof row !== 'object') return null;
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

/**
 * Завантажує лише активні події: expires_at > now та confirmations >= 0.
 * Фільтр за часом дублює RLS-політику й відсікає прострочені записи на клієнті.
 */
export async function fetchActiveRoadEvents(): Promise<RoadEvent[]> {
  const client = getSupabaseClient();
  const nowIso = new Date().toISOString();
  const nowMs = Date.now();

  const { data, error } = await client
    .from('road_events')
    .select('id, type, comment, lat, lng, confirmations, created_at, expires_at, device_id')
    .gt('expires_at', nowIso)
    .gte('confirmations', 0)
    .order('created_at', { ascending: false })
    .abortSignal(AbortSignal.timeout(REQUEST_TIMEOUT_MS));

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
 * Публікує подію на 4 години й нараховує водію +15 балів.
 * Вставка та нарахування балів виконуються атомарно у RPC create_road_event.
 */
export async function createRoadEvent(
  input: CreateRoadEventInput,
): Promise<CreateRoadEventResult> {
  const client = getSupabaseClient();
  const safeComment = input.comment.trim().slice(0, MAX_ROAD_EVENT_COMMENT_LENGTH);

  const { data, error } = await client
    .rpc('create_road_event', {
      p_type: input.type,
      p_lat: input.lat,
      p_lng: input.lng,
      p_comment: safeComment.length > 0 ? safeComment : null,
      p_device_id: input.deviceId,
    })
    .abortSignal(AbortSignal.timeout(REQUEST_TIMEOUT_MS));

  if (error) {
    throw new Error('Не вдалося опублікувати подію. Перевірте з’єднання та спробуйте ще раз.');
  }

  const row = extractRow<CreateRoadEventRow>(data);
  const event = mapRoadEventRow(row?.event);
  if (!row || !event) {
    throw new Error('База даних повернула некоректну відповідь. Спробуйте опублікувати ще раз.');
  }

  const driver = mapDriverProfileRow(row.driver, input.deviceId);

  return {
    event,
    driver,
    pointsAwarded:
      toNonNegativeInt(row.points_awarded) > 0 ? toNonNegativeInt(row.points_awarded) : POINTS_FOR_ROAD_EVENT,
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
