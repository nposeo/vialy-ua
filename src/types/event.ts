/** Типи живих подій на дорогах України (етап 7). */

export const ROAD_EVENT_TYPES = ['repair', 'ice', 'police', 'accident', 'pothole'] as const;

export type RoadEventType = (typeof ROAD_EVENT_TYPES)[number];

export type RoadEventVote = 'confirm' | 'clean';

/** Максимальна довжина необов'язкового коментаря до події. */
export const MAX_ROAD_EVENT_COMMENT_LENGTH = 100;

/** Скільки годин подія залишається активною після публікації. */
export const ROAD_EVENT_TTL_HOURS = 4;

/** На скільки годин продовжується подія після підтвердження «Актуально». */
export const ROAD_EVENT_CONFIRM_EXTRA_HOURS = 1;

/** Радіус, у межах якого активна подія вважається такою, що на маршруті, км (100 м). */
export const ROAD_EVENT_ROUTE_RADIUS_KM = 0.1;

export interface RoadEventTypeMeta {
  emoji: string;
  /** Повна назва типу для меню та попапа. */
  label: string;
  /** Коротка назва для попередження в картці маршруту. */
  shortLabel: string;
  description: string;
}

export const ROAD_EVENT_TYPE_META: Record<RoadEventType, RoadEventTypeMeta> = {
  repair: {
    emoji: '🚧',
    label: 'Ремонт / тягнучка',
    shortLabel: 'Ремонт',
    description: 'Дорожні роботи, вузька ділянка або рух ґрунтом',
  },
  ice: {
    emoji: '❄️',
    label: 'Ожеледиця / нечищена дорога',
    shortLabel: 'Ожеледиця',
    description: 'Слизьке покриття, сніг або нечищена дорога',
  },
  police: {
    emoji: '🚔',
    label: 'Мобільний пост',
    shortLabel: 'Мобільний пост',
    description: 'Перевірка швидкості або пост поліції',
  },
  accident: {
    emoji: '💥',
    label: 'ДТП / перекриття',
    shortLabel: 'ДТП',
    description: 'Дорожньо-транспортна пригода або перекриття руху',
  },
  pothole: {
    emoji: '🛞',
    label: 'Небезпечна яма',
    shortLabel: 'Небезпечна яма',
    description: 'Глибока яма або пошкодження покриття',
  },
};

export interface RoadEvent {
  id: number;
  type: RoadEventType;
  comment: string | null;
  lat: number;
  lng: number;
  /** Лічильник «👍 Актуально» мінус «👎 Вже чисто». */
  confirmations: number;
  createdAt: string;
  expiresAt: string;
  deviceId: string | null;
}

export function isRoadEventType(value: unknown): value is RoadEventType {
  return typeof value === 'string' && (ROAD_EVENT_TYPES as readonly string[]).includes(value);
}

export function getRoadEventTypeMeta(type: RoadEventType): RoadEventTypeMeta {
  return ROAD_EVENT_TYPE_META[type];
}

/** Подія активна, якщо не прострочена й має невід'ємний лічильник підтверджень. */
export function isRoadEventActive(event: RoadEvent, nowMs: number = Date.now()): boolean {
  const expiresMs = new Date(event.expiresAt).getTime();
  return event.confirmations >= 0 && Number.isFinite(expiresMs) && expiresMs > nowMs;
}

/** «⚠️ На маршруті 2 активні події: Ремонт, Ожеледиця» (null, якщо подій немає). */
export function formatRouteEventsWarning(events: readonly RoadEvent[]): string | null {
  if (events.length === 0) return null;

  const labels = Array.from(
    new Set(events.map((event) => ROAD_EVENT_TYPE_META[event.type].shortLabel)),
  );
  const count = events.length;
  const mod10 = count % 10;
  const mod100 = count % 100;
  let phrase = 'активних подій';
  if (mod10 === 1 && mod100 !== 11) phrase = 'активна подія';
  else if (mod10 >= 2 && mod10 <= 4 && (mod100 < 12 || mod100 > 14)) phrase = 'активні події';

  return `⚠️ На маршруті ${count} ${phrase}: ${labels.join(', ')}`;
}
