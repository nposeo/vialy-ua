/**
 * Клієнтський захист від повторних скарг через localStorage
 * (аналогічно до підтверджень «Актуально»).
 */

/** Після стількох скарг запис автоматично ховається. */
export const REPORTS_HIDE_THRESHOLD = 3;

const FLAGGED_REPORTS_STORAGE_KEY = 'vialy:flagged-reports';
const FLAGGED_EVENTS_STORAGE_KEY = 'vialy:flagged-events';
const FLAGGED_CHAT_STORAGE_KEY = 'vialy:flagged-chat';

function readFlaggedIds(storageKey: string): Set<number> {
  if (typeof window === 'undefined') return new Set();

  try {
    const raw = window.localStorage.getItem(storageKey);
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

function markFlaggedId(storageKey: string, id: number): void {
  if (typeof window === 'undefined') return;

  try {
    const ids = readFlaggedIds(storageKey);
    ids.add(id);
    window.localStorage.setItem(storageKey, JSON.stringify(Array.from(ids)));
  } catch {
    // Сховище недоступне — сервер і далі рахує скарги, а стан оновиться в UI.
  }
}

export function getFlaggedReportIds(): ReadonlySet<number> {
  return readFlaggedIds(FLAGGED_REPORTS_STORAGE_KEY);
}

export function hasFlaggedReport(reportId: number): boolean {
  return readFlaggedIds(FLAGGED_REPORTS_STORAGE_KEY).has(reportId);
}

export function markReportFlagged(reportId: number): void {
  markFlaggedId(FLAGGED_REPORTS_STORAGE_KEY, reportId);
}

export function getFlaggedEventIds(): ReadonlySet<number> {
  return readFlaggedIds(FLAGGED_EVENTS_STORAGE_KEY);
}

export function hasFlaggedEvent(eventId: number): boolean {
  return readFlaggedIds(FLAGGED_EVENTS_STORAGE_KEY).has(eventId);
}

export function markEventFlagged(eventId: number): void {
  markFlaggedId(FLAGGED_EVENTS_STORAGE_KEY, eventId);
}

export function getFlaggedChatIds(): ReadonlySet<number> {
  return readFlaggedIds(FLAGGED_CHAT_STORAGE_KEY);
}

export function hasFlaggedChatMessage(messageId: number): boolean {
  return readFlaggedIds(FLAGGED_CHAT_STORAGE_KEY).has(messageId);
}

export function markChatMessageFlagged(messageId: number): void {
  markFlaggedId(FLAGGED_CHAT_STORAGE_KEY, messageId);
}
