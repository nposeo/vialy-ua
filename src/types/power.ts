/** Типи та довідники для інтерактивного віджета черг відключення світла. */

export const POWER_CITIES = [
  'dnipro',
  'kyiv',
  'zaporizhzhia',
  'kharkiv',
  'ivano-frankivsk',
] as const;
export type PowerCity = (typeof POWER_CITIES)[number];

export const POWER_CITY_LABELS: Record<PowerCity, string> = {
  dnipro: 'Дніпро',
  kyiv: 'Київ',
  zaporizhzhia: 'Запоріжжя',
  kharkiv: 'Харків',
  'ivano-frankivsk': 'Івано-Франківськ',
};

export const POWER_QUEUE_CODES = [
  '1.1',
  '1.2',
  '2.1',
  '2.2',
  '3.1',
  '3.2',
  '4.1',
  '4.2',
  '5.1',
  '5.2',
  '6.1',
  '6.2',
] as const;
export type PowerQueueCode = (typeof POWER_QUEUE_CODES)[number];

export interface PowerQueue {
  city: PowerCity;
  queue: PowerQueueCode;
  hasPower: boolean;
  scheduleText: string | null;
  updatedAt: string;
}

export function isPowerCity(value: unknown): value is PowerCity {
  return (
    typeof value === 'string' &&
    (POWER_CITIES as readonly string[]).includes(value)
  );
}

export function isPowerQueueCode(value: unknown): value is PowerQueueCode {
  return (
    typeof value === 'string' &&
    (POWER_QUEUE_CODES as readonly string[]).includes(value)
  );
}

export function getPowerQueueLabel(queue: string): string {
  return `Черга ${queue}`;
}
