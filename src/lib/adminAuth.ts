import { createHash, timingSafeEqual } from 'node:crypto';

export const ADMIN_SESSION_COOKIE = 'admin_session';
export const ADMIN_SESSION_VALUE = 'true';
/** Термін життя cookie адміністратора — 7 днів. */
export const ADMIN_SESSION_MAX_AGE_SECONDS = 7 * 24 * 60 * 60;

/** Перевіряє значення cookie admin_session. */
export function isValidAdminSession(value: string | null | undefined): boolean {
  return value === ADMIN_SESSION_VALUE;
}

/**
 * Порівнює введений пароль із ADMIN_PASSWORD у сталій часовій складності.
 * Хешування SHA-256 вирівнює довжину, тому timingSafeEqual не кидає помилку
 * й не витікає довжину пароля через час відповіді.
 */
export function verifyAdminPassword(input: unknown, expected: string | undefined): boolean {
  if (
    typeof input !== 'string' ||
    typeof expected !== 'string' ||
    input.length === 0 ||
    expected.length === 0
  ) {
    return false;
  }

  const inputHash = createHash('sha256').update(input, 'utf8').digest();
  const expectedHash = createHash('sha256').update(expected, 'utf8').digest();
  return timingSafeEqual(inputHash, expectedHash);
}
