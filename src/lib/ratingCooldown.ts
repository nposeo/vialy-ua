/** Часове обмеження на оцінювання однієї ділянки з одного браузера. */
export const RATING_COOLDOWN_MS = 60 * 60 * 1000;

const STORAGE_PREFIX = 'vialy:road-rating:';

function storageKey(roadId: string): string {
  return `${STORAGE_PREFIX}${roadId}`;
}

/**
 * Скільки мілісекунд залишилося до наступної можливості оцінити ділянку.
 * 0 — оцінювати можна. Якщо localStorage недоступний, обмеження не блокує форму.
 */
export function getRatingCooldownRemainingMs(roadId: string, now = Date.now()): number {
  if (typeof window === 'undefined') return 0;

  try {
    const raw = window.localStorage.getItem(storageKey(roadId));
    if (!raw) return 0;

    const lastRatedAt = Number(raw);
    if (!Number.isFinite(lastRatedAt)) return 0;

    const remaining = lastRatedAt + RATING_COOLDOWN_MS - now;
    return remaining > 0 ? remaining : 0;
  } catch {
    return 0;
  }
}

/** Запам'ятовує час останньої оцінки ділянки в цьому браузері. */
export function markRoadRated(roadId: string, now = Date.now()): void {
  if (typeof window === 'undefined') return;

  try {
    window.localStorage.setItem(storageKey(roadId), String(now));
  } catch {
    // Приватний режим або переповнене сховище — не блокуємо оцінювання.
  }
}

/** Форматує залишок очікування українською: «59 хв» або «1 год». */
export function formatCooldown(remainingMs: number): string {
  const totalMinutes = Math.max(1, Math.ceil(remainingMs / 60_000));
  if (totalMinutes < 60) return `${totalMinutes} хв`;

  const hours = Math.floor(totalMinutes / 60);
  const minutes = totalMinutes % 60;
  return minutes > 0 ? `${hours} год ${minutes} хв` : `${hours} год`;
}
