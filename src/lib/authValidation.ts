/**
 * Чисті валідатори для входу водія (Етап 20).
 * Модуль не залежить від Next.js і браузерних API, тому його можна
 * використовувати і на сервері, і в клієнті, і в Node-тестах.
 */

const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const EMAIL_PATTERN = /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/;

export const NICKNAME_MIN_LENGTH = 2;
export const NICKNAME_MAX_LENGTH = 24;

/** Нормалізує український номер телефону до формату +380XXXXXXXXX. */
export function normalizeUkrainianPhone(raw: unknown): string | null {
  if (typeof raw !== 'string') return null;
  let digits = raw.replace(/\D/g, '');
  if (!digits) return null;

  if (digits.length === 12 && digits.startsWith('380')) {
    // уже у міжнародному форматі
  } else if (digits.length === 11 && digits.startsWith('80')) {
    digits = `3${digits}`;
  } else if (digits.length === 10 && digits.startsWith('0')) {
    digits = `38${digits}`;
  } else {
    return null;
  }

  if (!/^380\d{9}$/.test(digits)) return null;
  return `+${digits}`;
}

/** Форматує український номер для показу: +380 67 123 45 67. */
export function formatUkrainianPhone(raw: unknown): string {
  const normalized = normalizeUkrainianPhone(raw);
  if (!normalized) return typeof raw === 'string' ? raw.trim() : '';
  const digits = normalized.slice(1); // 380XXXXXXXXX
  return `+${digits.slice(0, 3)} ${digits.slice(3, 5)} ${digits.slice(5, 8)} ${digits.slice(8, 10)} ${digits.slice(10, 12)}`;
}

/** Нормалізує email до нижнього регістру; null, якщо адреса некоректна. */
export function normalizeEmail(raw: unknown): string | null {
  if (typeof raw !== 'string') return null;
  const value = raw.trim().toLowerCase();
  if (!value || value.length > 254 || !EMAIL_PATTERN.test(value)) return null;
  return value;
}

/** Перевіряє 6-значний OTP-код. */
export function isValidOtpCode(raw: unknown): boolean {
  if (typeof raw !== 'string') return false;
  return /^\d{6}$/.test(raw.trim());
}

/** Мінімальні вимоги до пароля Email-акаунта. */
export function isValidPassword(raw: unknown): boolean {
  return typeof raw === 'string' && raw.length >= 6 && raw.length <= 128;
}

export function isValidUuid(raw: unknown): boolean {
  return typeof raw === 'string' && UUID_PATTERN.test(raw.trim());
}

/** Синтетичні email для входу через Telegram/Phantom (не справжня пошта). */
export function isSyntheticAuthEmail(raw: unknown): boolean {
  return typeof raw === 'string' && raw.trim().toLowerCase().endsWith('@auth.vialy.ua');
}

/** Розпізнає типові помилки Supabase, коли SMS/телефонний провайдер недоступний. */
export function isSmsUnavailableError(raw: unknown): boolean {
  if (typeof raw !== 'string') return false;
  const value = raw.toLowerCase();
  if (!value) return false;
  const markers = [
    'unsupported phone',
    'phone signups',
    'phone provider',
    'sms provider',
    'sms sending',
    'sms is not',
    'twilio',
    'not configured',
    'not enabled',
    'phone login',
  ];
  return markers.some((marker) => value.includes(marker));
}

/** Дозволяє лише внутрішні відносні шляхи (захист від open redirect). */
export function sanitizeNextPath(raw: unknown): string {
  if (typeof raw !== 'string') return '/';
  const value = raw.trim();
  if (!value.startsWith('/')) return '/';
  if (value.startsWith('//') || value.startsWith('/\\')) return '/';
  if (/[\u0000-\u001f\u007f]/.test(value)) return '/';
  return value;
}

/** Додає ?auth=... до безпечного next-шляху. */
export function buildRedirectPathWithAuth(raw: unknown, status: string): string {
  const base = sanitizeNextPath(raw);
  const separator = base.includes('?') ? '&' : '?';
  return `${base}${separator}auth=${encodeURIComponent(status)}`;
}

/** Очищає кандидата в позивні з Telegram/OAuth; null, якщо коротше 2 символів. */
export function sanitizeNicknameCandidate(raw: unknown): string | null {
  if (typeof raw !== 'string') return null;
  const cleaned = raw
    .replace(/[\u0000-\u001f\u007f]/g, '')
    .replace(/\s+/g, ' ')
    .trim();
  if (cleaned.length < NICKNAME_MIN_LENGTH) return null;
  return cleaned.slice(0, NICKNAME_MAX_LENGTH).trim();
}
