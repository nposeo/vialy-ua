/** Типи та довідники для живого чату водіїв. */

export const CHAT_TAGS = ['dnipro', 'kyiv', 'zaporizhzhia', 'highways'] as const;
export type ChatTag = (typeof CHAT_TAGS)[number];

export const CHAT_FILTERS = ['all', ...CHAT_TAGS] as const;
export type ChatFilter = (typeof CHAT_FILTERS)[number];

export const CHAT_TAG_LABELS: Record<ChatTag, string> = {
  dnipro: 'Дніпро',
  kyiv: 'Київ',
  zaporizhzhia: 'Запоріжжя',
  highways: 'Траси',
};

export const CHAT_FILTER_LABELS: Record<ChatFilter, string> = {
  all: 'Всі',
  dnipro: 'Дніпро',
  kyiv: 'Київ',
  zaporizhzhia: 'Запоріжжя',
  highways: 'Траси',
};

export const MAX_CHAT_MESSAGE_LENGTH = 300;
export const CHAT_MESSAGE_LIMIT = 50;
export const CHAT_MIN_INTERVAL_SECONDS = 15;
export const CHAT_MAX_MESSAGES_PER_HOUR = 15;
export const CHAT_FLAG_HIDE_THRESHOLD = 3;

export interface ChatMessage {
  id: number;
  deviceId: string;
  nickname: string;
  /** Кількість відгуків автора — для визначення рангу. */
  reportsCount: number;
  tag: ChatTag;
  message: string;
  createdAt: string;
  reportsFlag: number;
  isHidden: boolean;
}

export function isChatTag(value: unknown): value is ChatTag {
  return typeof value === 'string' && (CHAT_TAGS as readonly string[]).includes(value);
}

export function isChatFilter(value: unknown): value is ChatFilter {
  return typeof value === 'string' && (CHAT_FILTERS as readonly string[]).includes(value);
}

export function getChatTagLabel(tag: ChatTag): string {
  return CHAT_TAG_LABELS[tag];
}
