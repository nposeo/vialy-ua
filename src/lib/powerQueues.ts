import {
  isPowerCity,
  isPowerQueueCode,
  POWER_CITIES,
  type PowerCity,
  type PowerQueue,
  type PowerQueueCode,
} from '../types/power.ts';

export const MAX_POWER_SCHEDULE_LENGTH = 120;

/** Рядок таблиці public.power_queues (з допуском альтернативних назв колонок). */
export interface PowerQueueRow {
  city?: unknown;
  queue?: unknown;
  queue_number?: unknown;
  queue_code?: unknown;
  queue_name?: unknown;
  has_power?: unknown;
  schedule_text?: unknown;
  updated_at?: unknown;
}

function normalizeQueueCode(value: unknown): string {
  if (typeof value === 'number' && Number.isFinite(value)) return String(value);
  if (typeof value !== 'string') return '';
  return value.trim().replace(/^черга\s*/i, '');
}

/** Нормалізує рядок power_queues; повертає null для невідомого міста чи черги. */
export function mapPowerQueueRow(
  row: PowerQueueRow | null | undefined,
): PowerQueue | null {
  if (!row || typeof row !== 'object') return null;

  const rawCity =
    typeof row.city === 'string' ? row.city.trim().toLowerCase() : row.city;
  if (!isPowerCity(rawCity)) return null;

  const queue = normalizeQueueCode(
    row.queue ?? row.queue_number ?? row.queue_code ?? row.queue_name,
  );
  if (!isPowerQueueCode(queue)) return null;

  const hasPower =
    row.has_power === true ||
    row.has_power === 'true' ||
    row.has_power === 1 ||
    row.has_power === '1';

  const rawSchedule = row.schedule_text;
  const scheduleText =
    typeof rawSchedule === 'string' && rawSchedule.trim()
      ? rawSchedule.trim().slice(0, MAX_POWER_SCHEDULE_LENGTH)
      : null;

  return {
    city: rawCity,
    queue,
    hasPower,
    scheduleText,
    updatedAt: typeof row.updated_at === 'string' ? row.updated_at : '',
  };
}

export function isMissingPowerQueuesTable(error: {
  code?: string;
  message?: string;
}): boolean {
  if (error.code === '42P01' || error.code === 'PGRST205') return true;
  const message = (error.message ?? '').toLowerCase();
  return (
    message.includes('power_queues') &&
    (message.includes('does not exist') || message.includes('relation'))
  );
}

/** Ключ черги для React/localStorage: «city:queue». */
export function getPowerQueueKey(city: PowerCity, queue: PowerQueueCode): string {
  return `${city}:${queue}`;
}

/** Нормалізує місто з довільного значення (напр. «Київ» або «kyiv»). */
export function normalizePowerCity(value: unknown): PowerCity | null {
  if (typeof value !== 'string') return null;
  const trimmed = value.trim().toLowerCase();
  if ((POWER_CITIES as readonly string[]).includes(trimmed)) {
    return trimmed as PowerCity;
  }
  const byLabel: Record<string, PowerCity> = {
    дніпро: 'dnipro',
    київ: 'kyiv',
    запоріжжя: 'zaporizhzhia',
    харків: 'kharkiv',
    'івано-франківськ': 'ivano-frankivsk',
  };
  return byLabel[trimmed] ?? null;
}

/** Нормалізує код черги («Черга 1.1» → «1.1») та перевіряє, що він відомий. */
export function isPowerQueueCodeInput(value: unknown): PowerQueueCode | null {
  const code = normalizeQueueCode(value);
  return isPowerQueueCode(code) ? code : null;
}
