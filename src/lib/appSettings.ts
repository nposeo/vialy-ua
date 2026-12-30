/** Налаштування застосунку (етап 18): фідбек і реквізити підтримки. */

export const APP_SETTING_KEYS = [
  'feedback_tg_username',
  'support_crypto_wallet',
  'support_us_bank_url',
  'support_us_card',
  'support_military_bank_url',
] as const;

export type AppSettingKey = (typeof APP_SETTING_KEYS)[number];
export type AppSettings = Record<AppSettingKey, string>;

export const DEFAULT_FEEDBACK_TG_USERNAME = 'MaksonXDefi';

export const DEFAULT_APP_SETTINGS: AppSettings = {
  feedback_tg_username: DEFAULT_FEEDBACK_TG_USERNAME,
  support_crypto_wallet: '',
  support_us_bank_url: '',
  support_us_card: '',
  support_military_bank_url: '',
};

export interface AppSettingFieldMeta {
  key: AppSettingKey;
  label: string;
  description: string;
  placeholder: string;
  inputMode: 'text' | 'url';
  multiline?: boolean;
}

export const APP_SETTING_FIELDS: readonly AppSettingFieldMeta[] = [
  {
    key: 'feedback_tg_username',
    label: 'Telegram-юзернейм для фідбеку (без @)',
    description:
      'Нікнейм або посилання t.me. Кнопка «?» на карті відкриє чат із цим акаунтом.',
    placeholder: 'MaksonXDefi',
    inputMode: 'text',
  },
  {
    key: 'support_crypto_wallet',
    label: 'Криптогаманець (USDT / SOL / TON)',
    description: 'Адреса гаманця для підтримки проєкту. Порожнє поле — блок не показується.',
    placeholder: 'Напр. T... / Solana-адреса / USDT-мережа',
    inputMode: 'text',
    multiline: true,
  },
  {
    key: 'support_us_bank_url',
    label: 'Посилання на банку Monobank (підтримка проєкту)',
    description: 'Пряме посилання на банку Monobank для підтримки Vialy UA.',
    placeholder: 'https://send.monobank.ua/jar/...',
    inputMode: 'url',
  },
  {
    key: 'support_us_card',
    label: 'Номер картки для підтримки проєкту',
    description: 'Номер картки, який водій зможе скопіювати в один клік.',
    placeholder: '0000 0000 0000 0000',
    inputMode: 'text',
  },
  {
    key: 'support_military_bank_url',
    label: 'Посилання на банку Monobank для ЗСУ (Support Military)',
    description: 'Посилання на актуальний збір для фронту (відкриється в новій вкладці).',
    placeholder: 'https://send.monobank.ua/jar/...',
    inputMode: 'url',
  },
];

function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value);
}

/** Нормалізує Telegram-нікнейм: прибирає @, t.me/ та зайві пробіли. */
export function normalizeTelegramUsername(value: unknown): string {
  if (typeof value !== 'string') return DEFAULT_FEEDBACK_TG_USERNAME;
  let raw = value.trim();
  raw = raw.replace(/^https?:\/\/(?:www\.)?t\.me\//i, '');
  raw = raw.replace(/^t\.me\//i, '');
  raw = raw.replace(/^@+/, '');
  raw = raw.split(/[/?#]/)[0]?.trim() ?? '';
  if (!/^[A-Za-z0-9_]{5,32}$/.test(raw)) return DEFAULT_FEEDBACK_TG_USERNAME;
  return raw;
}

function normalizeValue(key: AppSettingKey, value: unknown): string {
  if (typeof value !== 'string') return DEFAULT_APP_SETTINGS[key];
  const trimmed = value.trim().slice(0, 500);
  if (key === 'feedback_tg_username') return normalizeTelegramUsername(trimmed);
  return trimmed;
}

/** Збирає повний об'єкт налаштувань із часткових/сирих даних із безпечними дефолтами. */
export function normalizeAppSettings(input: unknown): AppSettings {
  const source = isRecord(input) ? input : {};
  const settings = { ...DEFAULT_APP_SETTINGS };
  for (const key of APP_SETTING_KEYS) {
    if (source[key] !== undefined) {
      settings[key] = normalizeValue(key, source[key]);
    }
  }
  return settings;
}

/** Нормалізує рядки таблиці app_settings (`{ key, value }[]`). */
export function parseAppSettingsRows(rows: unknown): AppSettings {
  const settings: AppSettings = { ...DEFAULT_APP_SETTINGS };
  if (!Array.isArray(rows)) return settings;
  for (const row of rows) {
    if (!isRecord(row)) continue;
    const key = row.key;
    if (typeof key !== 'string') continue;
    if (!(APP_SETTING_KEYS as readonly string[]).includes(key)) continue;
    settings[key as AppSettingKey] = normalizeValue(key as AppSettingKey, row.value);
  }
  return settings;
}

/** Повертає нікнейм із початковим «@» для показу користувачу. */
export function formatTelegramHandle(username: string): string {
  return `@${normalizeTelegramUsername(username)}`;
}

/** Пряме посилання на Telegram-чат для фідбеку. */
export function buildFeedbackTelegramUrl(username: string): string {
  return `https://t.me/${normalizeTelegramUsername(username)}`;
}

/** Безпечне http(s)-посилання для зовнішніх кнопок або null, якщо поле порожнє/некоректне. */
export function safeExternalUrl(value: string): string | null {
  const trimmed = value.trim();
  if (!trimmed) return null;
  if (!/^https?:\/\//i.test(trimmed)) return null;
  try {
    const url = new URL(trimmed);
    return url.protocol === 'https:' || url.protocol === 'http:' ? url.toString() : null;
  } catch {
    return null;
  }
}
