import {
  MAX_CHAT_MESSAGE_LENGTH,
  isChatTag,
  type ChatMessage,
  type ChatTag,
} from '../types/chat.ts';
import { validateCommentSpam } from '../utils/spamFilter.ts';

const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** Рядок таблиці public.chat_messages. */
export interface ChatMessageRow {
  id?: unknown;
  device_id?: unknown;
  nickname?: unknown;
  tag?: unknown;
  message?: unknown;
  reports_flag?: unknown;
  is_hidden?: unknown;
  created_at?: unknown;
}

/** Рядок таблиці public.driver_profiles (лише потрібні для чату поля). */
export interface ChatProfileRow {
  device_id?: unknown;
  nickname?: unknown;
  reports_count?: unknown;
  auth_user_id?: unknown;
  email?: unknown;
  phone?: unknown;
  telegram_id?: unknown;
  phantom_wallet?: unknown;
}

function hasProfileValue(value: unknown): boolean {
  if (typeof value === 'string') return value.trim().length > 0;
  if (typeof value === 'number') return Number.isFinite(value);
  return false;
}

/**
 * Чи прив'язаний профіль водія до зареєстрованого акаунта.
 * Писати в чат дозволено лише таким користувачам; читати — усім.
 */
export function isRegisteredChatProfile(profile: ChatProfileRow | null | undefined): boolean {
  if (!profile || typeof profile !== 'object') return false;
  return (
    hasProfileValue(profile.auth_user_id) ||
    hasProfileValue(profile.email) ||
    hasProfileValue(profile.phone) ||
    hasProfileValue(profile.telegram_id) ||
    hasProfileValue(profile.phantom_wallet)
  );
}

function toNonNegativeInt(value: unknown): number {
  const parsed = Number(value);
  return Number.isFinite(parsed) && parsed > 0 ? Math.floor(parsed) : 0;
}

/** Нормалізує UUID пристрою; повертає null для некоректних значень. */
export function normalizeChatDeviceId(value: unknown): string | null {
  if (typeof value !== 'string') return null;
  const normalized = value.trim().toLowerCase();
  return UUID_PATTERN.test(normalized) ? normalized : null;
}

export function isValidChatDeviceId(value: unknown): boolean {
  return normalizeChatDeviceId(value) !== null;
}

/** Перевіряє, чи таблиця chat_messages/chat_bans ще не створена в Supabase. */
export function isMissingChatTable(error: {
  code?: string;
  message?: string;
} | null | undefined): boolean {
  if (!error) return false;
  if (error.code === '42P01' || error.code === 'PGRST205') return true;
  const message = (error.message ?? '').toLowerCase();
  return (
    (message.includes('chat_messages') || message.includes('chat_bans')) &&
    (message.includes('does not exist') || message.includes('relation'))
  );
}

/**
 * Нормалізує рядок chat_messages і підставляє актуальний позивний/лічильник
 * відгуків із driver_profiles, якщо профіль знайдено.
 */
export function mapChatMessageRow(
  row: ChatMessageRow | null | undefined,
  profile?: ChatProfileRow | null,
): ChatMessage | null {
  if (!row || typeof row !== 'object') return null;

  const id = Number(row.id);
  if (!Number.isFinite(id) || id <= 0) return null;

  const deviceId = typeof row.device_id === 'string' ? row.device_id.trim() : '';
  if (!deviceId) return null;

  if (!isChatTag(row.tag)) return null;

  const message = typeof row.message === 'string' ? row.message.trim() : '';
  if (!message) return null;

  const profileNickname =
    profile && typeof profile.nickname === 'string' && profile.nickname.trim()
      ? profile.nickname.trim()
      : '';
  const rowNickname =
    typeof row.nickname === 'string' && row.nickname.trim() ? row.nickname.trim() : '';
  const nickname = profileNickname || rowNickname || 'Анонімний водій';

  return {
    id,
    deviceId,
    nickname,
    reportsCount: profile ? toNonNegativeInt(profile.reports_count) : 0,
    tag: row.tag,
    message: message.slice(0, MAX_CHAT_MESSAGE_LENGTH),
    createdAt: typeof row.created_at === 'string' ? row.created_at : '',
    reportsFlag: toNonNegativeInt(row.reports_flag),
    isHidden: row.is_hidden === true,
  };
}

export type ParsedChatSendPayload =
  | { ok: true; deviceId: string; tag: ChatTag; message: string }
  | { ok: false; error: string };

/** Валідує тіло POST /api/chat: device_id, тег, довжина та spamFilter. */
export function parseChatSendPayload(payload: unknown): ParsedChatSendPayload {
  if (!payload || typeof payload !== 'object' || Array.isArray(payload)) {
    return { ok: false, error: 'Некоректний формат запиту.' };
  }
  const record = payload as Record<string, unknown>;

  const deviceId = normalizeChatDeviceId(record.deviceId ?? record.device_id);
  if (!deviceId) {
    return { ok: false, error: 'Некоректний ідентифікатор пристрою.' };
  }

  const rawTag = record.tag ?? record.cityTag;
  if (!isChatTag(rawTag)) {
    return { ok: false, error: 'Оберіть регіон для повідомлення.' };
  }

  const rawMessage = record.message ?? record.text;
  if (typeof rawMessage !== 'string') {
    return { ok: false, error: 'Повідомлення не може бути порожнім.' };
  }

  const message = rawMessage
    .replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/g, '')
    .replace(/[ \t]+/g, ' ')
    .replace(/\n{3,}/g, '\n\n')
    .trim();

  if (!message) {
    return { ok: false, error: 'Повідомлення не може бути порожнім.' };
  }

  if (message.length > MAX_CHAT_MESSAGE_LENGTH) {
    return {
      ok: false,
      error: `Повідомлення не може бути довшим за ${MAX_CHAT_MESSAGE_LENGTH} символів.`,
    };
  }

  const spam = validateCommentSpam(message, MAX_CHAT_MESSAGE_LENGTH);
  if (!spam.ok) {
    return { ok: false, error: spam.error ?? 'Повідомлення містить заборонений вміст.' };
  }

  return { ok: true, deviceId, tag: rawTag, message };
}

/** Позивний водія для нового повідомлення чату. */
export function getChatNickname(profile: ChatProfileRow | null | undefined): string {
  return profile && typeof profile.nickname === 'string' && profile.nickname.trim()
    ? profile.nickname.trim().slice(0, 24)
    : 'Анонімний водій';
}

export function getChatReportsCount(profile: ChatProfileRow | null | undefined): number {
  return profile ? toNonNegativeInt(profile.reports_count) : 0;
}
