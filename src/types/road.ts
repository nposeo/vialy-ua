import type { Feature, LineString } from 'geojson';
import type { RouteCamera } from '@/types/camera';
import type { RoadEvent } from '@/types/event';
import type { RoutePoi } from '@/types/poi';

/** Координата у форматі GeoJSON: [довгота, широта]. */
export type LngLatTuple = [number, number];

/**
 * Категорія української траси: магістральна (M), національна (H), регіональна (P),
 * територіальна (T), районна без номера (S, secondary) та міжсільська (L, tertiary).
 */
export type RoadClass = 'M' | 'H' | 'P' | 'T' | 'S' | 'L';

export interface RoadProperties {
  /** Унікальний ідентифікатор ділянки (використовується для вибору та оновлення). */
  id: string;
  /** Офіційний номер траси, наприклад «М-03». */
  ref: string;
  /** Категорія траси на основі першої літери номера (М, Н, Р, Т). */
  roadClass?: RoadClass;
  /** Повна назва траси, наприклад «Київ — Житомир — Рівне — Львів — Ужгород». */
  name: string;
  /** Короткий напрямок для картки, наприклад «Київ — Ужгород». */
  region: string;
  /** Середній рейтинг покриття від 1.0 до 5.0. */
  rating: number;
  /** Кількість оцінок водіїв. */
  ratingsCount: number;
}

export type RoadFeature = Feature<LineString, RoadProperties> & { id: string };

/** Колекція оцінених ділянок доріг із файлу /roads.geojson. */
export interface RoadsData {
  type: 'FeatureCollection';
  features: RoadFeature[];
}

/** Визначає категорію траси з першої літери номера (у т.ч. латинської). */
export function getRoadClassFromRef(ref: string): RoadClass | null {
  const first = ref.trim().charAt(0).toUpperCase();
  switch (first) {
    case 'М':
    case 'M':
      return 'M';
    case 'Н':
    case 'H':
      return 'H';
    case 'Р':
    case 'P':
      return 'P';
    case 'Т':
    case 'T':
      return 'T';
    default:
      return null;
  }
}

export type RatingTier = 'good' | 'fair' | 'poor';

export const RATING_COLORS: Record<RatingTier, string> = {
  good: '#22c55e',
  fair: '#eab308',
  poor: '#ef4444',
};

/** Визначає категорію покриття за рейтингом. */
export function getRatingTier(rating: number): RatingTier {
  if (rating >= 4) return 'good';
  if (rating >= 2.5) return 'fair';
  return 'poor';
}

export function getRatingColor(rating: number): string {
  return RATING_COLORS[getRatingTier(rating)];
}

export function getRatingLabel(rating: number): string {
  switch (getRatingTier(rating)) {
    case 'good':
      return 'Хороший асфальт';
    case 'fair':
      return 'Задовільний стан';
    case 'poor':
      return 'Критичний стан';
  }
}

export interface MatchedRoad {
  id: string;
  ref: string;
  rating: number;
}

/** Теги швидкого відгуку про стан ділянки. */
export const REPORT_TAGS = [
  'Ями',
  'Колія',
  'Ремонт дороги',
  'Гарний асфальт',
  'Слизько',
] as const;

/** Тег автоматичного звіту режиму «Детектор ям» (етап 11). */
export const AUTO_DETECTOR_TAG = 'Ями (авто-детектор)' as const;

/** Тег пакетної оцінки цілого відрізка дороги (етап 15). */
export const PAINT_REPORT_TAG = 'Оцінка відрізка' as const;

/** Усі теги, які можуть зберігатися у road_reports (ручні + авто + відрізок). */
export const ALL_REPORT_TAGS = [...REPORT_TAGS, AUTO_DETECTOR_TAG, PAINT_REPORT_TAG] as const;

export type ReportTag = (typeof ALL_REPORT_TAGS)[number];

/** Максимальна довжина текстового коментаря до відгуку. */
export const MAX_REPORT_COMMENT_LENGTH = 200;

/** Актуальна оцінка ділянки з таблиці road_ratings. */
export interface RoadRatingRecord {
  roadId: string;
  rating: number;
  reportsCount: number;
}

/** Відгук водія з таблиці road_reports. */
export interface RoadReport {
  id: number;
  roadId: string;
  rating: number;
  tags: ReportTag[];
  comment: string | null;
  createdAt: string;
  /** Анонімний ідентифікатор пристрою автора (null для старих відгуків). */
  deviceId: string | null;
  /** Позивний автора (або «Анонімний водій»). */
  authorNickname: string | null;
  /** Скільки водіїв підтвердили актуальність відгуку. */
  helpfulVotes: number;
  /** Кількість відгуків автора — для визначення його рангу. */
  authorReportsCount: number;
}


export interface RouteMetrics {
  /** Середній рейтинг покриття на оцінених ділянках маршруту (0, якщо оцінок немає). */
  avgRating: number;
  /** «Штрафний» час у секундах: погані ділянки множаться на 5, середні — на 2. */
  penaltyDuration: number;
  /** Довжина маршруту, що припадає на оцінені ділянки, км. */
  ratedDistanceKm: number;
  /** Загальна довжина маршруту, км. */
  totalDistanceKm: number;
  /** Частка маршруту з відомими оцінками (0..1). */
  coverage: number;
  /** Оцінені траси, які перетинає маршрут. */
  matchedRoads: MatchedRoad[];
}

/** Перекритий міст, через який проходить маршрут (етап 17). */
export interface RouteClosedBridge {
  id: string;
  name: string;
}

export interface RouteAlternative {
  id: string;
  geometry: LineString;
  /** Час OSRM у дорозі без штрафу за перекриті мости, секунди. */
  baseDuration: number;
  /**
   * Час показу та вибору маршруту, секунди: OSRM + 10 годин штрафу,
   * якщо маршрут проходить через перекритий міст.
   */
  duration: number;
  /** Довжина маршруту за OSRM, метри. */
  distance: number;
  /** Камери автофіксації в радіусі 50 м від лінії маршруту, у порядку від старту до фінішу. */
  cameras: RouteCamera[];
  /** Активні живі події в радіусі 100 м від лінії маршруту (етап 7). */
  events: RoadEvent[];
  /** АЗС і шиномонтажі в радіусі 250 м від лінії маршруту (етап 12). */
  pois: RoutePoi[];
  /** Перекриті мости в радіусі 120 м від лінії маршруту (етап 17). */
  closedBridges: RouteClosedBridge[];
  metrics: RouteMetrics;
}

export type RouteMode = 'fast' | 'comfort' | 'foot';

/** Профіль маршрутизації для запиту до /api/route. */
export type RouteProfile = 'driving' | 'foot';

/** Профіль для конкретного режиму побудови маршруту. */
export function getRouteProfile(mode: RouteMode): RouteProfile {
  return mode === 'foot' ? 'foot' : 'driving';
}

export interface MapPoint {
  lng: number;
  lat: number;
}

export interface GeocodingResult extends MapPoint {
  id: string;
  /** Повна адреса для поля вводу. */
  label: string;
  /** Основна назва (місто, село, вулиця). */
  name: string;
  /** Другорядна частина адреси: регіон, країна. */
  details: string;
  city?: string;
  region?: string;
  country?: string;
}
