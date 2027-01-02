import { createHash } from 'node:crypto';

/** Мінімальний час заповнення форми, щоб відсіяти ботів (мс). */
export const MIN_FORM_FILL_MS = 1500;
/** Вікно обмеження частоти запитів (хвилини). */
export const RATE_LIMIT_WINDOW_MINUTES = 60;
/** Максимум оцінок з одного клієнта за вікно. */
export const REPORT_RATE_LIMIT = 5;
/** Максимум опублікованих живих подій з одного клієнта за вікно. */
export const EVENT_RATE_LIMIT = 3;
/** Максимум звітів режиму «Детектор ям» з одного клієнта за вікно. */
export const DRIVE_SESSION_RATE_LIMIT = 5;
/** Максимум пакетних оцінок відрізка дороги з одного клієнта за вікно. */
export const ROAD_PAINT_RATE_LIMIT = 6;
/** Максимум позначок трафіку з одного клієнта за вікно. */
export const TRAFFIC_RATE_LIMIT = 12;

const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export type FormTimingResult = { ok: true } | { ok: false; error: string };

function isFilledHoneypotValue(value: unknown): boolean {
  if (typeof value === 'string') return value.trim().length > 0;
  return value !== undefined && value !== null && value !== false;
}

/** Honeypot: приховане поле website_url або confirm_email, заповнене ботом. */
export function isHoneypotTriggered(payload: Record<string, unknown>): boolean {
  return isFilledHoneypotValue(payload.website_url) || isFilledHoneypotValue(payload.confirm_email);
}

/** Перевіряє, що форму заповнювали щонайменше MIN_FORM_FILL_MS мілісекунд. */
export function validateFormTiming(
  formOpenedAt: unknown,
  now: number = Date.now(),
  minMs: number = MIN_FORM_FILL_MS,
): FormTimingResult {
  if (typeof formOpenedAt !== 'number' || !Number.isFinite(formOpenedAt) || formOpenedAt <= 0) {
    return {
      ok: false,
      error: 'Некоректний час відкриття форми. Оновіть сторінку та спробуйте ще раз.',
    };
  }

  if (now - formOpenedAt < minMs) {
    return { ok: false, error: 'Форму заповнено надто швидко. Спробуйте ще раз.' };
  }

  return { ok: true };
}

/** IP клієнта з x-forwarded-for (перший запис), x-real-ip або cf-connecting-ip. */
export function getClientIp(headers: Headers): string {
  const forwarded = headers.get('x-forwarded-for');
  if (forwarded) {
    const first = forwarded.split(',')[0]?.trim();
    if (first) return first;
  }

  const realIp = headers.get('x-real-ip')?.trim();
  if (realIp) return realIp;

  const cloudflareIp = headers.get('cf-connecting-ip')?.trim();
  if (cloudflareIp) return cloudflareIp;

  return 'unknown';
}

/** Нормалізує device_id, повертаючи null для некоректних значень. */
export function normalizeDeviceId(value: unknown): string | null {
  if (typeof value !== 'string') return null;
  const normalized = value.trim().toLowerCase();
  return UUID_PATTERN.test(normalized) ? normalized : null;
}

/** Стабільний client_hash для spam_logs з IP та device_id. */
export function buildClientHash(ip: string, deviceId: string | null): string {
  const normalizedIp = ip.trim().toLowerCase() || 'unknown';
  const devicePart = deviceId ? `device:${deviceId.toLowerCase()}` : 'device:anonymous';
  return createHash('sha256').update(`vialy:${normalizedIp}|${devicePart}`).digest('hex');
}
