/** Типи та чисті хелпери адмін-панелі (етап 10). */

import type { AppSettings } from './appSettings';
import {
  mapChatMessageRow,
  normalizeChatDeviceId,
  type ChatMessageRow,
  type ChatProfileRow,
} from './chat.ts';
import {
  MAX_POWER_SCHEDULE_LENGTH,
  isPowerQueueCodeInput,
  normalizePowerCity,
} from './powerQueues.ts';
import type { ChatTag } from '@/types/chat';
import type { PowerCity, PowerQueueCode } from '@/types/power';

const ADMIN_SETTING_KEYS = [
  'feedback_tg_username',
  'support_crypto_wallet',
  'support_us_bank_url',
  'support_us_card',
  'support_military_bank_url',
] as const;

export const ADMIN_EVENT_TYPES = ['repair', 'ice', 'police', 'accident', 'pothole'] as const;
export type AdminEventType = (typeof ADMIN_EVENT_TYPES)[number];

export interface AdminReport {
  id: number;
  roadId: string;
  roadRef: string | null;
  roadName: string | null;
  rating: number;
  comment: string | null;
  createdAt: string;
  authorNickname: string;
  reportsFlag: number;
  isHidden: boolean;
  helpfulVotes: number;
}

export interface AdminEvent {
  id: number;
  type: AdminEventType;
  comment: string | null;
  lat: number;
  lng: number;
  confirmations: number;
  createdAt: string;
  expiresAt: string;
  reportsFlag: number;
  isHidden: boolean;
}

export interface AdminChatMessage {
  id: number;
  deviceId: string;
  nickname: string;
  tag: ChatTag;
  message: string;
  createdAt: string;
  reportsFlag: number;
  isHidden: boolean;
  isBanned: boolean;
}

export interface AdminDriverUser {
  deviceId: string;
  nickname: string;
  points: number;
  weeklyPoints: number;
  reportsCount: number;
  helpfulVotes: number;
  createdAt: string;
  authUserId: string | null;
  email: string | null;
  phone: string | null;
  telegramId: string | null;
  telegramUsername: string | null;
  phantomWallet: string | null;
  isBanned: boolean;
}

export interface AdminDriverUserRow {
  device_id?: unknown;
  nickname?: unknown;
  points?: unknown;
  weekly_points?: unknown;
  reports_count?: unknown;
  helpful_votes?: unknown;
  created_at?: unknown;
  auth_user_id?: unknown;
  email?: unknown;
  phone?: unknown;
  telegram_id?: unknown;
  telegram_username?: unknown;
  phantom_wallet?: unknown;
}

export interface AdminRoadSegment {
  id: string;
  ref: string;
  name: string;
  region: string;
  roadClass: string;
  rating: number;
  reportsCount: number;
  hasOverride: boolean;
}

export interface AdminReportRow {
  id?: number | string | null;
  road_id?: string | null;
  rating?: number | string | null;
  comment?: string | null;
  created_at?: string | null;
  author_nickname?: string | null;
  reports_flag?: number | string | null;
  is_hidden?: boolean | null;
  helpful_votes?: number | string | null;
}

export interface AdminEventRow {
  id?: number | string | null;
  type?: string | null;
  comment?: string | null;
  lat?: number | string | null;
  lng?: number | string | null;
  confirmations?: number | string | null;
  created_at?: string | null;
  expires_at?: string | null;
  reports_flag?: number | string | null;
  is_hidden?: boolean | null;
}

export interface RoadLookupEntry {
  ref: string;
  name: string;
}

export type RoadLookup = Record<string, RoadLookupEntry>;

export interface RoadCatalogFeature {
  properties?: {
    id?: unknown;
    ref?: unknown;
    name?: unknown;
    region?: unknown;
    roadClass?: unknown;
    rating?: unknown;
  } | null;
}

export interface RoadRatingOverride {
  rating: number;
  reportsCount: number;
}

export const ADMIN_BRIDGE_INDICATORS = [
  'right_bank',
  'left_bank',
  'public_transport',
  'metro',
  'pedestrian',
] as const;
export type AdminBridgeIndicator = (typeof ADMIN_BRIDGE_INDICATORS)[number];

export const ADMIN_BRIDGE_STATUSES = ['open', 'restricted', 'closed'] as const;
export type AdminBridgeStatus = (typeof ADMIN_BRIDGE_STATUSES)[number] | 'none';

export type ParsedAdminAction =
  | { ok: true; action: 'delete_report'; id: number }
  | { ok: true; action: 'delete_event'; id: number }
  | {
      ok: true;
      action: 'update_road';
      roadId: string;
      rating: number;
      reportsCount: number;
    }
  | {
      ok: true;
      action: 'update_bridge';
      bridgeId: string;
      indicator: AdminBridgeIndicator | null;
      status: AdminBridgeStatus | null;
      /** Пакетне оновлення всіх 5 індикаторів одним запитом. */
      indicators: Partial<Record<AdminBridgeIndicator, AdminBridgeStatus>>;
      /** undefined — поле коментаря не передавали; null — очистити коментар. */
      comment: string | null | undefined;
    }
  | {
      ok: true;
      action: 'update_settings';
      settings: AppSettings;
    }
  | {
      ok: true;
      action: 'update_power_queue';
      city: PowerCity;
      queue: PowerQueueCode;
      hasPower: boolean | null;
      scheduleText: string | null | undefined;
    }
  | { ok: true; action: 'delete_chat_message'; id: number }
  | { ok: true; action: 'ban_chat_device'; deviceId: string }
  | { ok: true; action: 'ban_driver'; deviceId: string }
  | { ok: true; action: 'delete_driver'; deviceId: string }
  | { ok: false; error: string };

function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value);
}

function toNonNegativeInt(value: unknown): number {
  const parsed = Number(value);
  return Number.isFinite(parsed) && parsed > 0 ? Math.floor(parsed) : 0;
}

function toSignedInt(value: unknown): number {
  const parsed = Number(value);
  return Number.isFinite(parsed) ? Math.trunc(parsed) : 0;
}

function clampRating(value: number): number {
  if (!Number.isFinite(value)) return 0;
  return Math.min(5, Math.max(0, value));
}

function parseFiniteNumber(value: unknown): number | null {
  if (typeof value === 'number') return Number.isFinite(value) ? value : null;
  if (typeof value === 'string' && value.trim() !== '') {
    const parsed = Number(value.trim());
    return Number.isFinite(parsed) ? parsed : null;
  }
  return null;
}

function parsePositiveId(value: unknown): number | null {
  const parsed = parseFiniteNumber(value);
  if (parsed === null || !Number.isSafeInteger(parsed) || parsed <= 0) return null;
  return parsed;
}

/** Нормалізує рядок road_reports для адмін-панелі та додає індекс/назву траси. */
export function mapAdminReportRow(
  row: AdminReportRow | null | undefined,
  lookup: RoadLookup,
): AdminReport | null {
  if (!row || typeof row !== 'object') return null;

  const id = Number(row.id);
  if (!Number.isFinite(id)) return null;

  const roadId = typeof row.road_id === 'string' ? row.road_id.trim() : '';
  if (!roadId) return null;

  const road = lookup[roadId];
  const rating = clampRating(Number(row.rating));
  const comment =
    typeof row.comment === 'string' && row.comment.trim() ? row.comment.trim() : null;
  const authorNickname =
    typeof row.author_nickname === 'string' && row.author_nickname.trim()
      ? row.author_nickname.trim()
      : 'Анонімний водій';

  return {
    id,
    roadId,
    roadRef: road?.ref ?? null,
    roadName: road?.name ?? null,
    rating,
    comment,
    createdAt: typeof row.created_at === 'string' ? row.created_at : '',
    authorNickname,
    reportsFlag: toNonNegativeInt(row.reports_flag),
    isHidden: row.is_hidden === true,
    helpfulVotes: toNonNegativeInt(row.helpful_votes),
  };
}

/** Спочатку відгуки зі скаргами (reports_flag > 0), далі — найновіші. */
export function sortReportsForModeration<
  T extends { id: number; reportsFlag: number; createdAt: string },
>(reports: readonly T[]): T[] {
  return [...reports].sort((a, b) => {
    const flaggedDiff = Number(b.reportsFlag > 0) - Number(a.reportsFlag > 0);
    if (flaggedDiff !== 0) return flaggedDiff;

    const aTime = Date.parse(a.createdAt);
    const bTime = Date.parse(b.createdAt);
    const timeA = Number.isFinite(aTime) ? aTime : 0;
    const timeB = Number.isFinite(bTime) ? bTime : 0;
    if (timeB !== timeA) return timeB - timeA;

    return b.id - a.id;
  });
}

function optionalText(value: unknown): string | null {
  return typeof value === 'string' && value.trim() ? value.trim() : null;
}

/** Текстове або числове значення ідентифікатора (telegram_id, auth_user_id) у рядок. */
function optionalIdText(value: unknown): string | null {
  if (typeof value === 'string') return value.trim() ? value.trim() : null;
  if (typeof value === 'number' && Number.isFinite(value)) return String(value);
  return null;
}

/** Чи профіль належить зареєстрованому користувачу (прив'язаний акаунт). */
export function isRegisteredDriverUser(
  user: Pick<
    AdminDriverUser,
    'authUserId' | 'email' | 'phone' | 'telegramId' | 'phantomWallet'
  >,
): boolean {
  return Boolean(
    user.authUserId || user.email || user.phone || user.telegramId || user.phantomWallet,
  );
}

/** Нормалізує рядок driver_profiles для вкладки «Користувачі». */
export function mapAdminDriverUserRow(
  row: AdminDriverUserRow | null | undefined,
  isBanned: boolean,
): AdminDriverUser | null {
  if (!row || typeof row !== 'object') return null;
  const deviceId = normalizeChatDeviceId(row.device_id);
  if (!deviceId) return null;

  return {
    deviceId,
    nickname:
      typeof row.nickname === 'string' && row.nickname.trim()
        ? row.nickname.trim()
        : 'Анонімний водій',
    points: toNonNegativeInt(row.points),
    weeklyPoints: toNonNegativeInt(row.weekly_points),
    reportsCount: toNonNegativeInt(row.reports_count),
    helpfulVotes: toNonNegativeInt(row.helpful_votes),
    createdAt: typeof row.created_at === 'string' ? row.created_at : '',
    authUserId: optionalIdText(row.auth_user_id),
    email: optionalText(row.email),
    phone: optionalText(row.phone),
    telegramId: optionalIdText(row.telegram_id),
    telegramUsername: optionalText(row.telegram_username),
    phantomWallet: optionalText(row.phantom_wallet),
    isBanned,
  };
}

/** Нормалізує рядок chat_messages для адмін-панелі (позивний і ранг із профілю). */
export function mapAdminChatMessageRow(
  row: ChatMessageRow | null | undefined,
  profile: ChatProfileRow | null | undefined,
  isBanned: boolean,
): AdminChatMessage | null {
  const message = mapChatMessageRow(row, profile);
  if (!message) return null;
  return {
    id: message.id,
    deviceId: message.deviceId,
    nickname: message.nickname,
    tag: message.tag,
    message: message.message,
    createdAt: message.createdAt,
    reportsFlag: message.reportsFlag,
    isHidden: message.isHidden,
    isBanned,
  };
}

/** Спочатку приховані/зі скаргами, далі — найновіші повідомлення чату. */
export function sortChatForModeration<T extends AdminChatMessage>(
  messages: readonly T[],
): T[] {
  return [...messages].sort((a, b) => {
    const aPriority = Number(a.isHidden) * 2 + Number(a.reportsFlag > 0);
    const bPriority = Number(b.isHidden) * 2 + Number(b.reportsFlag > 0);
    if (bPriority !== aPriority) return bPriority - aPriority;

    const aTime = Date.parse(a.createdAt);
    const bTime = Date.parse(b.createdAt);
    const timeA = Number.isFinite(aTime) ? aTime : 0;
    const timeB = Number.isFinite(bTime) ? bTime : 0;
    if (timeB !== timeA) return timeB - timeA;

    return b.id - a.id;
  });
}

/** Активна подія: не прихована, не прострочена, confirmations >= 0. */
export function filterActiveEvents<
  T extends { confirmations: number; isHidden: boolean; expiresAt: string },
>(events: readonly T[], nowMs: number): T[] {
  return events.filter((event) => {
    if (event.isHidden || event.confirmations < 0) return false;
    const expiresMs = Date.parse(event.expiresAt);
    return Number.isFinite(expiresMs) && expiresMs > nowMs;
  });
}

/** Нормалізує рядок road_events; повертає null для невідомого типу чи координат. */
export function mapAdminEventRow(
  row: AdminEventRow | null | undefined,
): AdminEvent | null {
  if (!row || typeof row !== 'object') return null;

  const type = typeof row.type === 'string' ? row.type : '';
  if (!(ADMIN_EVENT_TYPES as readonly string[]).includes(type)) return null;
  const eventType = type as AdminEventType;

  const id = Number(row.id);
  const lat = Number(row.lat);
  const lng = Number(row.lng);
  if (!Number.isFinite(id) || !Number.isFinite(lat) || !Number.isFinite(lng)) return null;

  const comment =
    typeof row.comment === 'string' && row.comment.trim()
      ? row.comment.trim().slice(0, 100)
      : null;

  return {
    id,
    type: eventType,
    comment,
    lat,
    lng,
    confirmations: toSignedInt(row.confirmations),
    createdAt: typeof row.created_at === 'string' ? row.created_at : '',
    expiresAt: typeof row.expires_at === 'string' ? row.expires_at : '',
    reportsFlag: toNonNegativeInt(row.reports_flag),
    isHidden: row.is_hidden === true,
  };
}

/**
 * Перераховує середній рейтинг і кількість оцінок із масиву оцінок.
 * Порожній масив дає { rating: 0, reportsCount: 0 }.
 */
export function aggregateReportRatings(ratings: readonly number[]): {
  rating: number;
  reportsCount: number;
} {
  const valid = ratings.filter((rating) => Number.isFinite(rating));
  if (valid.length === 0) return { rating: 0, reportsCount: 0 };

  const sum = valid.reduce((total, rating) => total + rating, 0);
  return {
    rating: Math.round((sum / valid.length) * 100) / 100,
    reportsCount: valid.length,
  };
}

/**
 * Перевіряє та нормалізує тіло POST-запиту /api/admin/actions.
 * Підтримує як camelCase, так і snake_case поля.
 */
export function parseAdminActionPayload(payload: unknown): ParsedAdminAction {
  if (!isRecord(payload)) {
    return { ok: false, error: 'Некоректний запит.' };
  }

  const rawAction = payload.action ?? payload.type;
  const action = typeof rawAction === 'string' ? rawAction.trim() : '';
  if (
    action !== 'delete_report' &&
    action !== 'delete_event' &&
    action !== 'update_road' &&
    action !== 'update_bridge' &&
    action !== 'update_settings' &&
    action !== 'update_power_queue' &&
    action !== 'delete_chat_message' &&
    action !== 'ban_chat_device' &&
    action !== 'ban_driver' &&
    action !== 'delete_driver'
  ) {
    return { ok: false, error: 'Невідома дія адмін-панелі.' };
  }

  if (action === 'ban_driver' || action === 'delete_driver') {
    const deviceId = normalizeChatDeviceId(payload.deviceId ?? payload.device_id);
    if (!deviceId) return { ok: false, error: 'Некоректний ідентифікатор пристрою.' };
    return { ok: true, action, deviceId };
  }

  if (action === 'delete_chat_message') {
    const id = parsePositiveId(payload.id ?? payload.messageId);
    if (id === null) return { ok: false, error: 'Некоректний ідентифікатор повідомлення чату.' };
    return { ok: true, action, id };
  }

  if (action === 'ban_chat_device') {
    const deviceId = normalizeChatDeviceId(payload.deviceId ?? payload.device_id);
    if (!deviceId) return { ok: false, error: 'Некоректний ідентифікатор пристрою для бану.' };
    return { ok: true, action, deviceId };
  }

  if (action === 'update_power_queue') {
    const city = normalizePowerCity(payload.city ?? payload.powerCity);
    if (!city) {
      return { ok: false, error: 'Некоректне місто для черги світла.' };
    }
    const rawQueue = payload.queue ?? payload.queueCode ?? payload.queue_code;
    const queue = isPowerQueueCodeInput(rawQueue);
    if (!queue) {
      return { ok: false, error: 'Некоректна черга світла.' };
    }

    let hasPower: boolean | null = null;
    const rawHasPower = payload.hasPower ?? payload.has_power;
    if (rawHasPower !== undefined) {
      if (typeof rawHasPower !== 'boolean') {
        return { ok: false, error: 'Некоректний стан світла.' };
      }
      hasPower = rawHasPower;
    }

    let scheduleText: string | null | undefined = undefined;
    const rawSchedule = payload.scheduleText ?? payload.schedule_text;
    if (rawSchedule !== undefined) {
      if (rawSchedule === null) {
        scheduleText = null;
      } else if (typeof rawSchedule === 'string') {
        const trimmed = rawSchedule.trim();
        if (trimmed.length > MAX_POWER_SCHEDULE_LENGTH) {
          return {
            ok: false,
            error: `Графік відключення не може бути довшим за ${MAX_POWER_SCHEDULE_LENGTH} символів.`,
          };
        }
        scheduleText = trimmed.length > 0 ? trimmed : null;
      } else {
        return { ok: false, error: 'Некоректний графік відключення.' };
      }
    }

    if (hasPower === null && scheduleText === undefined) {
      return { ok: false, error: 'Не вказано зміни для черги світла.' };
    }

    return { ok: true, action, city, queue, hasPower, scheduleText };
  }

  if (action === 'update_settings') {
    const rawSettings = payload.settings;
    if (!isRecord(rawSettings)) {
      return { ok: false, error: 'Некоректні налаштування застосунку.' };
    }
    const settings = {} as Record<(typeof ADMIN_SETTING_KEYS)[number], string>;
    for (const key of ADMIN_SETTING_KEYS) {
      const value = rawSettings[key];
      if (value === undefined) {
        settings[key] = '';
        continue;
      }
      if (typeof value !== 'string') {
        return { ok: false, error: 'Значення налаштувань мають бути текстом.' };
      }
      if (value.length > 500) {
        return { ok: false, error: 'Значення налаштування не може бути довшим за 500 символів.' };
      }
      settings[key] = value.trim();
    }
    return {
      ok: true,
      action,
      settings: settings as AppSettings,
    };
  }

  if (action === 'delete_report') {
    const id = parsePositiveId(payload.id ?? payload.reportId);
    if (id === null) return { ok: false, error: 'Некоректний ідентифікатор відгуку.' };
    return { ok: true, action, id };
  }

  if (action === 'delete_event') {
    const id = parsePositiveId(payload.id ?? payload.eventId);
    if (id === null) return { ok: false, error: 'Некоректний ідентифікатор події.' };
    return { ok: true, action, id };
  }

  if (action === 'update_bridge') {
    const rawBridgeId = payload.bridgeId ?? payload.bridge_id;
    const bridgeId = typeof rawBridgeId === 'string' ? rawBridgeId.trim() : '';
    if (!bridgeId) {
      return { ok: false, error: 'Не вказано міст.' };
    }

    let indicator: AdminBridgeIndicator | null = null;
    let status: AdminBridgeStatus | null = null;
    const rawIndicator = payload.indicator;
    const rawStatus = payload.status;

    const isKnownIndicator = (value: unknown): value is AdminBridgeIndicator =>
      typeof value === 'string' &&
      (ADMIN_BRIDGE_INDICATORS as readonly string[]).includes(value);

    const isAllowedStatus = (
      key: AdminBridgeIndicator,
      value: unknown,
    ): value is AdminBridgeStatus => {
      if (typeof value !== 'string') return false;
      const allowsNone = key === 'metro' || key === 'pedestrian';
      const allowedStatuses: readonly string[] = allowsNone
        ? [...ADMIN_BRIDGE_STATUSES, 'none']
        : ADMIN_BRIDGE_STATUSES;
      return allowedStatuses.includes(value);
    };

    if (rawIndicator !== undefined || rawStatus !== undefined) {
      if (!isKnownIndicator(rawIndicator)) {
        return { ok: false, error: 'Невідомий індикатор мосту.' };
      }
      indicator = rawIndicator;

      if (!isAllowedStatus(indicator, rawStatus)) {
        return { ok: false, error: 'Некоректний статус мосту.' };
      }
      status = rawStatus;
    }

    const indicators: Partial<Record<AdminBridgeIndicator, AdminBridgeStatus>> = {};
    const rawIndicators = payload.indicators ?? payload.statuses;
    if (rawIndicators !== undefined) {
      if (!isRecord(rawIndicators)) {
        return { ok: false, error: 'Некоректні статуси мосту.' };
      }
      for (const [key, value] of Object.entries(rawIndicators)) {
        if (!isKnownIndicator(key)) {
          return { ok: false, error: 'Невідомий індикатор мосту.' };
        }
        if (!isAllowedStatus(key, value)) {
          return { ok: false, error: 'Некоректний статус мосту.' };
        }
        indicators[key] = value;
      }
    }

    let comment: string | null | undefined = undefined;
    if (payload.comment !== undefined) {
      if (payload.comment === null) {
        comment = null;
      } else if (typeof payload.comment === 'string') {
        const trimmed = payload.comment.trim();
        if (trimmed.length > 200) {
          return { ok: false, error: 'Коментар не може бути довшим за 200 символів.' };
        }
        comment = trimmed.length > 0 ? trimmed : null;
      } else {
        return { ok: false, error: 'Некоректний коментар.' };
      }
    }

    if (!indicator && Object.keys(indicators).length === 0 && comment === undefined) {
      return { ok: false, error: 'Не вказано зміни для мосту.' };
    }

    return { ok: true, action, bridgeId, indicator, status, indicators, comment };
  }

  const rawRoadId = payload.roadId ?? payload.road_id;
  const roadId = typeof rawRoadId === 'string' ? rawRoadId.trim() : '';
  if (!roadId) {
    return { ok: false, error: 'Не вказано ділянку траси.' };
  }

  const ratingValue = parseFiniteNumber(payload.rating);
  if (ratingValue === null || ratingValue < 1 || ratingValue > 5) {
    return { ok: false, error: 'Рейтинг має бути від 1.0 до 5.0.' };
  }
  const rating = Math.round(ratingValue * 100) / 100;

  const reportsCountValue = parseFiniteNumber(
    payload.reportsCount ?? payload.reports_count,
  );
  if (
    reportsCountValue === null ||
    !Number.isSafeInteger(reportsCountValue) ||
    reportsCountValue < 0
  ) {
    return { ok: false, error: 'Кількість оцінок має бути цілим невід’ємним числом.' };
  }

  return {
    ok: true,
    action,
    roadId,
    rating,
    reportsCount: reportsCountValue,
  };
}

/**
 * Пошук ділянок трас за індексом (ref), назвою, регіоном або id.
 * Усі слова запиту мають зустрічатися; регістр не враховується.
 */
export function searchRoadSegments<T extends AdminRoadSegment>(
  segments: readonly T[],
  query: string,
  limit = 60,
): T[] {
  const normalizedQuery = query.trim().toLowerCase();
  if (!normalizedQuery || limit <= 0) return [];

  const tokens = normalizedQuery.split(/\s+/).filter(Boolean);
  const max = Math.max(0, Math.floor(limit));
  const results: T[] = [];

  for (const segment of segments) {
    const haystack = `${segment.id} ${segment.ref} ${segment.name} ${segment.region}`.toLowerCase();
    if (tokens.every((token) => haystack.includes(token))) {
      results.push(segment);
      if (results.length >= max) break;
    }
  }

  return results;
}

/**
 * Формує каталог ділянок для редактора: базові дані з roads.geojson
 * перекриваються актуальними оцінками з road_ratings.
 */
export function buildRoadSegmentCatalog(
  features: readonly RoadCatalogFeature[],
  ratings: Record<string, RoadRatingOverride | undefined>,
): AdminRoadSegment[] {
  const segments: AdminRoadSegment[] = [];
  const seen = new Set<string>();

  for (const feature of features) {
    const props = feature.properties;
    if (!props) continue;

    const id = typeof props.id === 'string' ? props.id.trim() : '';
    if (!id || seen.has(id)) continue;
    seen.add(id);

    const ref = typeof props.ref === 'string' ? props.ref.trim() : '';
    const name = typeof props.name === 'string' ? props.name.trim() : '';
    const region = typeof props.region === 'string' ? props.region.trim() : '';
    const roadClass = typeof props.roadClass === 'string' ? props.roadClass.trim() : '';
    const baseRating = clampRating(Number(props.rating));
    const override = ratings[id];
    const overrideRating = override ? Number(override.rating) : Number.NaN;
    const overrideCount = override ? Number(override.reportsCount) : Number.NaN;
    const hasOverride = Number.isFinite(overrideRating) && Number.isFinite(overrideCount);

    segments.push({
      id,
      ref,
      name,
      region,
      roadClass,
      rating: hasOverride ? clampRating(overrideRating) : baseRating,
      reportsCount: hasOverride ? toNonNegativeInt(overrideCount) : 0,
      hasOverride,
    });
  }

  return segments;
}
