import { getSupabaseClient } from '@/lib/supabase';
import { validateNicknameSpam } from '@/utils/spamFilter';
import type {
  DriverProfile,
  DriverRank,
  LeaderboardEntry,
} from '@/types/gamification';

/** Ключ localStorage з анонімним UUID пристрою. */
export const DEVICE_ID_STORAGE_KEY = 'vialy:device-id';
/** Ключ localStorage з ідентифікаторами відгуків, які вже підтверджено «Актуально». */
export const HELPFUL_VOTES_STORAGE_KEY = 'vialy:helpful-votes';

export const DEFAULT_NICKNAME = 'Анонімний водій';
export const NICKNAME_MIN_LENGTH = 2;
export const NICKNAME_MAX_LENGTH = 24;

/** Бали за звичайну оцінку ділянки. */
export const POINTS_FOR_REPORT = 10;
/** Бали за першу оцінку ділянки (бонус першопрохідця). */
export const POINTS_FOR_FIRST_REPORT = 20;
/** Бали за публікацію живої події на дорозі (етап 7). */
export const POINTS_FOR_ROAD_EVENT = 15;

export const LEADERBOARD_LIMIT = 10;

const REQUEST_TIMEOUT_MS = 12_000;
const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/**
 * Система рангів водія за кількістю надісланих оцінок:
 * 0–2 — Новачок, 3–9 — Штурман, 10–29 — Володар трас, 30+ — Легенда доріг.
 */
export const DRIVER_RANKS: readonly DriverRank[] = [
  { id: 'novice', label: '🚗 Новачок', minReports: 0 },
  { id: 'navigator', label: '🧭 Штурман', minReports: 3 },
  { id: 'road_master', label: '🛣️ Володар трас', minReports: 10 },
  { id: 'legend', label: '🏆 Легенда доріг', minReports: 30 },
];

/** Повертає ранг водія для заданої кількості відгуків. */
export function getDriverRank(reportsCount: number): DriverRank {
  const count = Number.isFinite(reportsCount) ? Math.max(0, Math.floor(reportsCount)) : 0;
  let rank = DRIVER_RANKS[0];
  for (const candidate of DRIVER_RANKS) {
    if (count >= candidate.minReports) rank = candidate;
  }
  return rank;
}

/** Наступний ранг після поточного (null, якщо досягнуто найвищого). */
export function getNextDriverRank(reportsCount: number): DriverRank | null {
  const count = Number.isFinite(reportsCount) ? Math.max(0, Math.floor(reportsCount)) : 0;
  return DRIVER_RANKS.find((rank) => rank.minReports > count) ?? null;
}

/** Генерує UUID v4 (crypto.randomUUID із запасним варіантом для старих браузерів). */
export function generateDeviceId(): string {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
    return crypto.randomUUID();
  }

  const bytes = new Uint8Array(16);
  if (typeof crypto !== 'undefined' && typeof crypto.getRandomValues === 'function') {
    crypto.getRandomValues(bytes);
  } else {
    for (let index = 0; index < bytes.length; index += 1) {
      bytes[index] = Math.floor(Math.random() * 256);
    }
  }

  // RFC 4122: версія 4 і варіант 10xx.
  bytes[6] = (bytes[6] & 0x0f) | 0x40;
  bytes[8] = (bytes[8] & 0x3f) | 0x80;

  const hex = Array.from(bytes, (byte) => byte.toString(16).padStart(2, '0')).join('');
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
}

let memoryDeviceId: string | null = null;

/**
 * Повертає анонімний device_id із localStorage, генеруючи й зберігаючи новий
 * UUID при першому вході. Якщо localStorage недоступний (приватний режим),
 * ідентифікатор стабільно живе в пам'яті до перезавантаження сторінки.
 */
export function getOrCreateDeviceId(): string {
  if (typeof window === 'undefined') {
    if (!memoryDeviceId) memoryDeviceId = generateDeviceId();
    return memoryDeviceId;
  }

  try {
    const stored = window.localStorage.getItem(DEVICE_ID_STORAGE_KEY);
    if (stored && UUID_PATTERN.test(stored)) {
      const normalized = stored.toLowerCase();
      memoryDeviceId = normalized;
      return normalized;
    }

    const fresh = generateDeviceId();
    window.localStorage.setItem(DEVICE_ID_STORAGE_KEY, fresh);
    memoryDeviceId = fresh;
    return fresh;
  } catch {
    if (!memoryDeviceId) memoryDeviceId = generateDeviceId();
    return memoryDeviceId;
  }
}

/**
 * Запам’ятовує канонічний device_id (наприклад, після злиття профілю з акаунтом).
 * Повертає нормалізований UUID.
 */
export function setStoredDeviceId(value: string): string {
  const normalized = value.trim().toLowerCase();
  if (!UUID_PATTERN.test(normalized)) return getOrCreateDeviceId();

  memoryDeviceId = normalized;
  if (typeof window !== 'undefined') {
    try {
      window.localStorage.setItem(DEVICE_ID_STORAGE_KEY, normalized);
    } catch {
      // Сховище недоступне — ідентифікатор працює з пам’яті.
    }
  }
  return normalized;
}

/**
 * Ротує анонімний device_id (після виходу з акаунта), щоб новий гостьовий
 * профіль не отримав доступу до балів акаунта. Скидає й локальні голоси.
 */
export function rotateDeviceId(): string {
  if (typeof window !== 'undefined') {
    try {
      window.localStorage.removeItem(HELPFUL_VOTES_STORAGE_KEY);
    } catch {
      // ignore
    }
  }
  return setStoredDeviceId(generateDeviceId());
}

function readHelpfulVotedIds(): Set<number> {
  if (typeof window === 'undefined') return new Set();

  try {
    const raw = window.localStorage.getItem(HELPFUL_VOTES_STORAGE_KEY);
    if (!raw) return new Set();

    const parsed: unknown = JSON.parse(raw);
    if (!Array.isArray(parsed)) return new Set();

    return new Set(
      parsed.filter(
        (value): value is number => typeof value === 'number' && Number.isFinite(value),
      ),
    );
  } catch {
    return new Set();
  }
}

/** Ідентифікатори відгуків, які цей пристрій уже підтвердив як «Актуально». */
export function getHelpfulVotedIds(): ReadonlySet<number> {
  return readHelpfulVotedIds();
}

export function hasVotedHelpful(reportId: number): boolean {
  return readHelpfulVotedIds().has(reportId);
}

/** Запам'ятовує голос у localStorage, щоб унеможливити повторне натискання. */
export function markHelpfulVoted(reportId: number): void {
  if (typeof window === 'undefined') return;

  try {
    const ids = readHelpfulVotedIds();
    ids.add(reportId);
    window.localStorage.setItem(HELPFUL_VOTES_STORAGE_KEY, JSON.stringify(Array.from(ids)));
  } catch {
    // Сховище недоступне — сервер усе одно захищає від повторного голосу.
  }
}

export type NicknameValidation =
  | { ok: true; value: string }
  | { ok: false; error: string };

/** Перевіряє та нормалізує позивний (2–24 символи, без керівних символів). */
export function validateNickname(raw: string): NicknameValidation {
  const value = raw
    .replace(/[\u0000-\u001f\u007f]/g, '')
    .replace(/\s+/g, ' ')
    .trim();

  if (value.length < NICKNAME_MIN_LENGTH) {
    return { ok: false, error: 'Позивний має містити від 2 до 24 символів.' };
  }

  if (value.length > NICKNAME_MAX_LENGTH) {
    return { ok: false, error: 'Позивний не може бути довшим за 24 символи.' };
  }

  const spam = validateNicknameSpam(value);
  if (!spam.ok) {
    return { ok: false, error: spam.error ?? 'Позивний містить заборонений вміст.' };
  }

  return { ok: true, value };
}

/** Рядок driver_profiles у відповіді Supabase RPC. */
export interface DriverProfileRow {
  device_id?: string | null;
  nickname?: string | null;
  points?: number | string | null;
  weekly_points?: number | string | null;
  reports_count?: number | string | null;
  helpful_votes?: number | string | null;
}

function toNonNegativeInt(value: unknown): number {
  const parsed = Number(value);
  return Number.isFinite(parsed) && parsed > 0 ? Math.floor(parsed) : 0;
}

/** Перетворює jsonb-профіль із бази у DriverProfile. */
export function mapDriverProfileRow(
  row: DriverProfileRow | null | undefined,
  fallbackDeviceId = '',
): DriverProfile | null {
  if (!row || typeof row !== 'object') return null;

  const nickname =
    typeof row.nickname === 'string' && row.nickname.trim() ? row.nickname.trim() : DEFAULT_NICKNAME;

  return {
    deviceId:
      typeof row.device_id === 'string' && row.device_id.trim()
        ? row.device_id.trim()
        : fallbackDeviceId,
    nickname,
    points: toNonNegativeInt(row.points),
    weeklyPoints: toNonNegativeInt(row.weekly_points),
    reportsCount: toNonNegativeInt(row.reports_count),
    helpfulVotes: toNonNegativeInt(row.helpful_votes),
  };
}

function extractJsonObject(data: unknown): DriverProfileRow | null {
  if (Array.isArray(data)) {
    return (data[0] as DriverProfileRow | undefined) ?? null;
  }
  return data && typeof data === 'object' ? (data as DriverProfileRow) : null;
}

/** Запити профілю в польоті: прибирає дублювання (StrictMode, модалка + сторінка). */
const inFlightProfileRequests = new Map<string, Promise<DriverProfile>>();

async function requestDriverProfile(deviceId: string): Promise<DriverProfile> {
  const client = getSupabaseClient();

  const { data, error } = await client
    .rpc('get_or_create_driver_profile', { p_device_id: deviceId })
    .abortSignal(AbortSignal.timeout(REQUEST_TIMEOUT_MS));

  if (error) {
    throw new Error('Не вдалося завантажити профіль водія. Спробуйте ще раз.');
  }

  const profile = mapDriverProfileRow(extractJsonObject(data), deviceId);
  if (!profile) {
    throw new Error('База даних повернула некоректний профіль водія. Спробуйте ще раз.');
  }

  return profile;
}

/** Завантажує профіль водія за device_id (створює запис у базі за потреби). */
export function getOrCreateDriverProfile(deviceId: string): Promise<DriverProfile> {
  const existing = inFlightProfileRequests.get(deviceId);
  if (existing) return existing;

  const request = requestDriverProfile(deviceId).finally(() => {
    if (inFlightProfileRequests.get(deviceId) === request) {
      inFlightProfileRequests.delete(deviceId);
    }
  });

  inFlightProfileRequests.set(deviceId, request);
  return request;
}

/** Зберігає позивний водія та повертає оновлений профіль. */
export async function updateDriverNickname(
  deviceId: string,
  nickname: string,
): Promise<DriverProfile> {
  const validation = validateNickname(nickname);
  if (!validation.ok) {
    throw new Error(validation.error);
  }

  const client = getSupabaseClient();

  const { data, error } = await client
    .rpc('update_driver_nickname', {
      p_device_id: deviceId,
      p_nickname: validation.value,
    })
    .abortSignal(AbortSignal.timeout(REQUEST_TIMEOUT_MS));

  if (error) {
    throw new Error('Не вдалося зберегти позивний. Перевірте з’єднання та спробуйте ще раз.');
  }

  const profile = mapDriverProfileRow(extractJsonObject(data), deviceId);
  if (!profile) {
    throw new Error('База даних повернула некоректний профіль водія. Спробуйте ще раз.');
  }

  return profile;
}

interface LeaderboardRow {
  place?: number | string | null;
  nickname?: string | null;
  weekly_points?: number | string | null;
  reports_count?: number | string | null;
  helpful_votes?: number | string | null;
  total_points?: number | string | null;
  is_me?: boolean | null;
}

/** Топ водіїв поточного тижня за weekly_points (до 10 записів). */
export async function fetchWeeklyLeaderboard(
  deviceId: string | null,
): Promise<LeaderboardEntry[]> {
  const client = getSupabaseClient();

  const { data, error } = await client
    .rpc('get_weekly_leaderboard', {
      p_device_id: deviceId,
      p_limit: LEADERBOARD_LIMIT,
    })
    .abortSignal(AbortSignal.timeout(REQUEST_TIMEOUT_MS));

  if (error) {
    throw new Error('Не вдалося завантажити рейтинг водіїв. Спробуйте ще раз.');
  }

  const rows = Array.isArray(data) ? (data as LeaderboardRow[]) : [];

  return rows
    .map((row, index): LeaderboardEntry => {
      const place = toNonNegativeInt(row.place);
      return {
        place: place > 0 ? place : index + 1,
        nickname:
          typeof row.nickname === 'string' && row.nickname.trim()
            ? row.nickname.trim()
            : DEFAULT_NICKNAME,
        weeklyPoints: toNonNegativeInt(row.weekly_points),
        reportsCount: toNonNegativeInt(row.reports_count),
        helpfulVotes: toNonNegativeInt(row.helpful_votes),
        totalPoints: toNonNegativeInt(row.total_points),
        isMe: Boolean(row.is_me),
      };
    })
    .filter((entry) => entry.weeklyPoints > 0);
}

export interface HelpfulVoteResult {
  helpfulVotes: number;
  alreadyVoted: boolean;
}

interface HelpfulVoteRow {
  helpful_votes?: number | string | null;
  already_voted?: boolean | null;
}

/**
 * Підтверджує актуальність відгуку. Сервер приймає лише один голос
 * від пристрою на відгук і забороняє голосувати за власний відгук.
 */
export async function markReportHelpful(
  reportId: number,
  deviceId: string,
): Promise<HelpfulVoteResult> {
  const client = getSupabaseClient();

  const { data, error } = await client
    .rpc('mark_report_helpful', {
      p_report_id: reportId,
      p_device_id: deviceId,
    })
    .abortSignal(AbortSignal.timeout(REQUEST_TIMEOUT_MS));

  if (error) {
    throw new Error('Не вдалося підтвердити актуальність. Спробуйте ще раз.');
  }

  const row = (Array.isArray(data) ? data[0] : data) as HelpfulVoteRow | null | undefined;

  return {
    helpfulVotes: toNonNegativeInt(row?.helpful_votes),
    alreadyVoted: Boolean(row?.already_voted),
  };
}
