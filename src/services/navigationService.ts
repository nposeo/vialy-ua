/**
 * Сервіс навігації (етап 13): прогрес водія по активному маршруту,
 * прив'язка до дороги, попередження про камери/небезпеки, звук і Wake Lock.
 *
 * Чисті функції не залежать від React і браузера, тому легко тестуються в Node.
 */

import { bearing, length, lineSliceAlong, lineString, nearestPointOnLine, point } from '@turf/turf';
import type { Feature, LineString } from 'geojson';
import type { RoadFeature, RouteAlternative } from '../types/road';
import type { RoadEventType } from '../types/event';

/** У межах цієї відстані (м) іконка авто візуально притягується до лінії маршруту. */
export const NAV_SNAP_RADIUS_METERS = 30;
/** За скільки метрів до камери/небезпеки показувати попередження. */
export const NAV_ALERT_DISTANCE_METERS = 600;
/** Далеке голосове попередження про камеру (метри). */
export const CAMERA_FAR_ALERT_DISTANCE_METERS = 500;
/** Ближнє звукове попередження про камеру (метри). */
export const CAMERA_NEAR_ALERT_DISTANCE_METERS = 100;
/** Коротка фраза на 100 м до камери. */
export const CAMERA_NEAR_VOICE_MESSAGE = 'Камера, 100 метрів';
/** Зум у режимі навігатора (дорога йде вгору екрана). */
export const NAV_COURSE_ZOOM = 15.5;
/** Нахил карти в режимі навігатора. */
export const NAV_COURSE_PITCH = 50;
/** Тривалість плавного центрування карти при русі. */
export const NAV_FOLLOW_DURATION_MS = 800;
/** Скільки мілісекунд показувати плашку попередження. */
export const NAV_ALERT_VISIBLE_MS = 7000;

/** Типи живих подій, про які попереджаємо в режимі навігації. */
export const NAV_ALERT_EVENT_TYPES: readonly RoadEventType[] = [
  'pothole',
  'repair',
  'accident',
  'ice',
];

/** Стани віджета геопозиції: off — лише показ позиції, follow — слідкування, course_up — навігатор. */
export type NavigationMode = 'off' | 'follow' | 'course_up';

export interface DriverFix {
  lon: number;
  lat: number;
  /** Похибка GPS у метрах. */
  accuracy: number;
  /** Курс у градусах (0..360), null якщо недоступний. */
  heading: number | null;
  /** Швидкість у м/с, null якщо недоступна. */
  speed: number | null;
  /** Час отримання фіксації, мс. */
  timestamp: number;
}

export interface RouteProgress {
  /** Повна довжина маршруту, км. */
  totalKm: number;
  /** Пройдено від старту маршруту, км. */
  progressKm: number;
  /** Залишилось до фінішу, км. */
  remainingKm: number;
  /** Орієнтовний залишок часу, хвилини. */
  remainingMinutes: number;
  /** Відстань від водія до лінії маршруту, метри. */
  distanceToRouteMeters: number;
  /** Точка на лінії маршруту, найближча до водія. */
  snapped: [number, number];
  /** Чи водій у межах 30 м від маршруту (тоді маркер притягується до лінії). */
  isSnapped: boolean;
  /** Напрямок маршруту в точці прив'язки, градуси. */
  routeHeading: number;
}

export interface RouteHazard {
  key: string;
  kind: 'camera' | 'event';
  id: string;
  /** Кілометр від старту маршруту. */
  km: number;
  speedLimit?: number | null;
  eventType?: RoadEventType;
}

export interface NavigationAlert extends RouteHazard {
  distanceMeters: number;
  message: string;
}

/** Етап попередження про камеру: за 500 м — голос, за 100 м — 4 бипи + голос. */
export type CameraAlertStage = 'far' | 'near';

export interface CameraStageAlert extends RouteHazard {
  stage: CameraAlertStage;
  distanceMeters: number;
  /** Унікальний ключ етапу камери для журналу спрацювань. */
  alertKey: string;
  message: string;
  voiceText: string;
}

export interface ScreenWakeLockSentinelLike {
  released?: boolean;
  release: () => Promise<void>;
  addEventListener?: (type: 'release', listener: () => void) => void;
}

/** Нормалізує курс у діапазон [0, 360). */
export function normalizeHeading(value: number): number {
  if (!Number.isFinite(value)) return 0;
  return ((value % 360) + 360) % 360;
}

/** Найкоротша різниця кутів у діапазоні (-180, 180]. */
export function shortestHeadingDelta(from: number, to: number): number {
  const delta = normalizeHeading(to) - normalizeHeading(from);
  if (delta > 180) return delta - 360;
  if (delta <= -180) return delta + 360;
  return delta;
}

/** Плавна інтерполяція курсу між двома значеннями без стрибків через 360°. */
export function interpolateHeading(from: number, to: number, t: number): number {
  const clamped = Math.min(1, Math.max(0, t));
  return normalizeHeading(from + shortestHeadingDelta(from, to) * clamped);
}

/** Прогрес водія по маршруту через @turf/turf `nearestPointOnLine`. */
export function computeRouteProgress(
  route: Pick<RouteAlternative, 'geometry' | 'duration'>,
  fix: Pick<DriverFix, 'lon' | 'lat'>,
): RouteProgress | null {
  const coordinates = route.geometry?.coordinates;
  if (
    !Array.isArray(coordinates) ||
    coordinates.length < 2 ||
    !Number.isFinite(fix.lon) ||
    !Number.isFinite(fix.lat)
  ) {
    return null;
  }

  const routeCoordinates = coordinates as [number, number][];
  const routeLine = lineString(routeCoordinates) as Feature<LineString>;
  const totalKm = length(routeLine, { units: 'kilometers' });
  if (!Number.isFinite(totalKm) || totalKm <= 0) return null;

  const snapped = nearestPointOnLine(routeLine, point([fix.lon, fix.lat]), {
    units: 'kilometers',
  });
  const props = snapped.properties as
    | { location?: number; dist?: number; segmentIndex?: number }
    | undefined;
  const locatedKm = Number(props?.location);
  const progressKm = Math.min(
    totalKm,
    Math.max(0, Number.isFinite(locatedKm) ? locatedKm : 0),
  );
  const distKm = Number(props?.dist);
  const distanceToRouteMeters = Math.max(
    0,
    Number.isFinite(distKm) ? distKm * 1000 : Number.POSITIVE_INFINITY,
  );
  const snappedCoordinates = snapped.geometry.coordinates as [number, number];
  const segmentIndex = Number(props?.segmentIndex);
  const routeHeading = getRouteSegmentHeading(routeCoordinates, segmentIndex);

  const remainingKm = Math.max(0, totalKm - progressKm);
  const durationSeconds = Number.isFinite(route.duration) ? Math.max(0, route.duration) : 0;
  const remainingSeconds = durationSeconds * (remainingKm / totalKm);

  return {
    totalKm,
    progressKm,
    remainingKm,
    remainingMinutes: Math.round(remainingSeconds / 60),
    distanceToRouteMeters,
    snapped: [snappedCoordinates[0], snappedCoordinates[1]],
    isSnapped: distanceToRouteMeters <= NAV_SNAP_RADIUS_METERS,
    routeHeading,
  };
}

function getRouteSegmentHeading(
  coordinates: [number, number][],
  segmentIndex: number,
): number {
  const index = Number.isFinite(segmentIndex)
    ? Math.min(coordinates.length - 2, Math.max(0, Math.trunc(segmentIndex)))
    : 0;
  const from = point(coordinates[index]);
  const to = point(coordinates[Math.min(coordinates.length - 1, index + 1)]);
  const angle = bearing(from, to);
  return Number.isFinite(angle) ? normalizeHeading(angle) : 0;
}

/** Куди малювати іконку авто: на лінію маршруту, якщо водій у межах 30 м. */
export function getDriverDisplayPosition(
  progress: RouteProgress | null,
  fix: Pick<DriverFix, 'lon' | 'lat'>,
): { lon: number; lat: number } {
  if (progress?.isSnapped) {
    return { lon: progress.snapped[0], lat: progress.snapped[1] };
  }
  return { lon: fix.lon, lat: fix.lat };
}

/** Курс стрілки: GPS-курс, інакше напрямок маршруту в точці прив'язки. */
export function resolveDriverHeading(
  fix: Pick<DriverFix, 'heading' | 'speed'>,
  progress: RouteProgress | null,
  fallback = 0,
): number {
  if (
    fix.heading !== null &&
    typeof fix.heading === 'number' &&
    Number.isFinite(fix.heading) &&
    fix.heading >= 0
  ) {
    return normalizeHeading(fix.heading);
  }
  if (progress?.isSnapped) return progress.routeHeading;
  return normalizeHeading(fallback);
}

/**
 * Збирає камери та живі події на маршруті з їхнім кілометражем від старту.
 * Для подій кілометр обчислюється через `nearestPointOnLine`.
 */
export function collectRouteHazards(
  route: Pick<RouteAlternative, 'geometry' | 'cameras' | 'events'>,
): RouteHazard[] {
  const hazards: RouteHazard[] = [];

  for (const camera of route.cameras ?? []) {
    hazards.push({
      key: `camera:${camera.id}`,
      kind: 'camera',
      id: camera.id,
      km: camera.km,
      speedLimit: camera.speedLimit,
    });
  }

  const coordinates = route.geometry?.coordinates;
  if (!Array.isArray(coordinates) || coordinates.length < 2) return hazards;

  const routeLine = lineString(coordinates as [number, number][]);
  for (const event of route.events ?? []) {
    if (!NAV_ALERT_EVENT_TYPES.includes(event.type)) continue;
    if (!Number.isFinite(event.lng) || !Number.isFinite(event.lat)) continue;

    const snapped = nearestPointOnLine(routeLine, point([event.lng, event.lat]), {
      units: 'kilometers',
    });
    const km = Number(snapped.properties?.location);
    if (!Number.isFinite(km)) continue;

    hazards.push({
      key: `event:${event.id}`,
      kind: 'event',
      id: String(event.id),
      km,
      eventType: event.type,
    });
  }

  hazards.sort((a, b) => a.km - b.km);
  return hazards;
}

function formatAlertDistance(meters: number): string {
  const rounded = Math.max(10, Math.round(meters / 10) * 10);
  return `${rounded} м`;
}

/** «📸 Через 450 м камера (обмеження 50 км/год)». */
export function buildCameraAlertMessage(
  speedLimit: number | null | undefined,
  distanceMeters: number,
): string {
  const prefix = `📸 Через ${formatAlertDistance(distanceMeters)} `;
  if (
    typeof speedLimit === 'number' &&
    Number.isFinite(speedLimit) &&
    speedLimit > 0
  ) {
    return `${prefix}камера (обмеження ${Math.round(speedLimit)} км/год)`;
  }
  return `${prefix}камера автофіксації`;
}

/** Голосовий текст попередження за 500 м до камери. */
export function buildCameraVoiceMessage(speedLimit: number | null | undefined): string {
  if (
    typeof speedLimit === 'number' &&
    Number.isFinite(speedLimit) &&
    speedLimit > 0
  ) {
    return `Увага, попереду камера, ліміт швидкості ${Math.round(speedLimit)} кілометрів`;
  }
  return 'Увага, попереду камера';
}

export function getCameraAlertKey(id: string, stage: CameraAlertStage): string {
  return `camera:${id}:${stage}`;
}

/**
 * Дворівневі попередження про камери: за 500 м — голосове, за 100 м — короткий
 * звуковий сигнал і фраза. Кожен етап для конкретної камери спрацьовує один раз
 * (журнал `alertedKeys` містить ключі `camera:<id>:far` / `camera:<id>:near`).
 * Якщо GPS одразу показав відстань ≤ 100 м, пропускаємо далекий етап і
 * озвучуємо лише ближній.
 */
export function collectCameraStageAlerts(
  hazards: readonly RouteHazard[],
  progressKm: number,
  alertedKeys: ReadonlySet<string>,
): CameraStageAlert[] {
  const pending: CameraStageAlert[] = [];

  for (const hazard of hazards) {
    if (hazard.kind !== 'camera') continue;
    const distanceMeters = (hazard.km - progressKm) * 1000;
    if (!Number.isFinite(distanceMeters) || distanceMeters < 0) continue;

    const farKey = getCameraAlertKey(hazard.id, 'far');
    const nearKey = getCameraAlertKey(hazard.id, 'near');

    if (distanceMeters <= CAMERA_NEAR_ALERT_DISTANCE_METERS) {
      if (alertedKeys.has(nearKey)) continue;
      pending.push({
        ...hazard,
        alertKey: nearKey,
        stage: 'near',
        distanceMeters,
        message: buildCameraAlertMessage(hazard.speedLimit, distanceMeters),
        voiceText: CAMERA_NEAR_VOICE_MESSAGE,
      });
    } else if (
      distanceMeters <= CAMERA_FAR_ALERT_DISTANCE_METERS &&
      !alertedKeys.has(farKey) &&
      !alertedKeys.has(nearKey)
    ) {
      pending.push({
        ...hazard,
        alertKey: farKey,
        stage: 'far',
        distanceMeters,
        message: buildCameraAlertMessage(hazard.speedLimit, distanceMeters),
        voiceText: buildCameraVoiceMessage(hazard.speedLimit),
      });
    }
  }

  pending.sort((a, b) => a.distanceMeters - b.distanceMeters);
  return pending;
}

const NAV_EVENT_ALERT_META: Record<RoadEventType, { emoji: string; suffix: string }> = {
  pothole: { emoji: '🛞', suffix: ' небезпечна яма!' },
  repair: { emoji: '🚧', suffix: ': Ремонт' },
  accident: { emoji: '💥', suffix: ': ДТП' },
  ice: { emoji: '❄️', suffix: ': Ожеледиця' },
  police: { emoji: '🚔', suffix: ': Мобільний пост' },
};

/** «🛞 Через 300 м небезпечна яма!», «🚧 Через 300 м: Ремонт». */
export function buildEventAlertMessage(
  type: RoadEventType,
  distanceMeters: number,
): string {
  const meta = NAV_EVENT_ALERT_META[type] ?? {
    emoji: '⚠️',
    suffix: ': небезпека на дорозі',
  };
  return `${meta.emoji} Через ${formatAlertDistance(distanceMeters)}${meta.suffix}`;
}

/**
 * Повертає ще не показані попередження в межах 600 м попереду водія,
 * відсортовані від найближчого.
 */
export function collectPendingNavigationAlerts(
  hazards: readonly RouteHazard[],
  progressKm: number,
  alertedKeys: ReadonlySet<string>,
): NavigationAlert[] {
  const pending: NavigationAlert[] = [];

  for (const hazard of hazards) {
    if (alertedKeys.has(hazard.key)) continue;
    const distanceMeters = (hazard.km - progressKm) * 1000;
    if (
      !Number.isFinite(distanceMeters) ||
      distanceMeters < 0 ||
      distanceMeters > NAV_ALERT_DISTANCE_METERS
    ) {
      continue;
    }

    const message =
      hazard.kind === 'camera'
        ? buildCameraAlertMessage(hazard.speedLimit, distanceMeters)
        : buildEventAlertMessage(hazard.eventType ?? 'pothole', distanceMeters);

    pending.push({ ...hazard, distanceMeters, message });
  }

  pending.sort((a, b) => a.distanceMeters - b.distanceMeters);
  return pending;
}

/** «Залишилося 123,4 км • ~2 год 5 хв». */
export function formatNavRemaining(
  remainingKm: number,
  remainingMinutes: number,
): string {
  const safeKm = Number.isFinite(remainingKm) ? Math.max(0, remainingKm) : 0;
  const distance =
    safeKm < 1
      ? `${Math.round((safeKm * 1000) / 10) * 10} м`
      : `${(Math.round(safeKm * 10) / 10).toFixed(1).replace('.', ',')} км`;

  const totalMinutes = Number.isFinite(remainingMinutes)
    ? Math.max(0, Math.round(remainingMinutes))
    : 0;
  let time: string;
  if (totalMinutes >= 60) {
    const hours = Math.floor(totalMinutes / 60);
    const minutes = totalMinutes % 60;
    time = minutes > 0 ? `${hours} год ${minutes} хв` : `${hours} год`;
  } else {
    time = `${totalMinutes} хв`;
  }

  return `Залишилося ${distance} • ~${time}`;
}

/* ============================================================================
 * Етап 14: кольоровий маршрут за якістю покриття та «стирання» пройденого шляху
 * ========================================================================== */

/** Кольори сегментів активного маршруту за категорією якості покриття. */
export const ROUTE_QUALITY_COLORS: Record<RouteQualityTier, string> = {
  good: '#22c55e',
  fair: '#eab308',
  poor: '#ef4444',
  unknown: '#2563eb',
};

/** Пройдена частина маршруту під час навігації: приглушений сірий. */
export const ROUTE_PASSED_COLOR = '#64748b';
export const ROUTE_PASSED_OPACITY = 0.4;

/** Пороги категорій покриття: >= 4.0 — добре, 2.5–3.9 — задовільно, < 2.5 — погано. */
export const ROUTE_GOOD_RATING_MIN = 4;
export const ROUTE_FAIR_RATING_MIN = 2.5;

/** Крок дискретизації маршруту для пошуку оцінки траси під ним, км. */
export const ROUTE_QUALITY_SAMPLE_KM = 0.1;
/** Верхня межа кількості точок аналізу, щоб довгі маршрути не гальмували карту. */
export const ROUTE_QUALITY_MAX_SAMPLES = 1500;
/** Допуск пошуку оціненої траси під точкою маршруту, км (~60 м). */
export const ROUTE_QUALITY_TOLERANCE_KM = 0.06;

/** Розмір клітинки просторового індексу трас для визначення кольору маршруту, градуси. */
const ROUTE_QUALITY_GRID_DEG = 0.02;
const DEG_TO_RAD = Math.PI / 180;
const EARTH_RADIUS_KM = 6371.0088;
const KM_PER_DEG_LAT = 110.574;
const KM_PER_DEG_LON_EQUATOR = 111.320;

export type RouteQualityTier = 'good' | 'fair' | 'poor' | 'unknown';

/** Сегмент маршруту з однаковою категорією якості покриття. */
export interface RouteQualitySegment {
  startKm: number;
  endKm: number;
  /** Середній рейтинг трас під сегментом або null, якщо даних немає. */
  rating: number | null;
  tier: RouteQualityTier;
  color: string;
  geometry: LineString;
}

export interface RouteDisplayProperties {
  color: string;
  opacity: number;
  passed: boolean;
  tier: RouteQualityTier | 'passed';
}

export type RouteDisplayFeature = Feature<LineString, RouteDisplayProperties>;

export interface RouteDisplayCollection {
  type: 'FeatureCollection';
  features: RouteDisplayFeature[];
}

interface QualityRoadSegment {
  aLon: number;
  aLat: number;
  bLon: number;
  bLat: number;
  rating: number;
}

/** Просторовий індекс сегментів оцінених трас для швидкого пошуку під маршрутом. */
export interface RoadQualityIndex {
  cellSize: number;
  cells: Map<string, QualityRoadSegment[]>;
}

/** Категорія покриття для рейтингу (null/NaN — невідомо). */
export function getRouteQualityTier(rating: number | null | undefined): RouteQualityTier {
  if (typeof rating !== 'number' || !Number.isFinite(rating)) return 'unknown';
  if (rating >= ROUTE_GOOD_RATING_MIN) return 'good';
  if (rating >= ROUTE_FAIR_RATING_MIN) return 'fair';
  return 'poor';
}

/** Колір сегмента маршруту за рейтингом траси під ним. */
export function getRouteQualityColor(rating: number | null | undefined): string {
  return ROUTE_QUALITY_COLORS[getRouteQualityTier(rating)];
}

function isValidCoordinate(value: unknown): value is [number, number] {
  return (
    Array.isArray(value) &&
    value.length >= 2 &&
    Number.isFinite(Number(value[0])) &&
    Number.isFinite(Number(value[1]))
  );
}

/** Будує просторовий індекс оцінених ділянок `/roads.geojson` для фарбування маршруту. */
export function buildRoadQualityIndex(
  roads: readonly RoadFeature[] | null | undefined,
): RoadQualityIndex {
  const cells = new Map<string, QualityRoadSegment[]>();
  const cellSize = ROUTE_QUALITY_GRID_DEG;
  if (!roads || roads.length === 0) return { cellSize, cells };

  for (const road of roads) {
    const coordinates = road?.geometry?.coordinates;
    const rating = Number(road?.properties?.rating);
    if (!Array.isArray(coordinates) || coordinates.length < 2) continue;
    if (!Number.isFinite(rating)) continue;

    for (let i = 0; i < coordinates.length - 1; i += 1) {
      const a = coordinates[i];
      const b = coordinates[i + 1];
      if (!isValidCoordinate(a) || !isValidCoordinate(b)) continue;

      const segment: QualityRoadSegment = {
        aLon: a[0],
        aLat: a[1],
        bLon: b[0],
        bLat: b[1],
        rating,
      };
      const minCx = Math.floor(Math.min(a[0], b[0]) / cellSize);
      const maxCx = Math.floor(Math.max(a[0], b[0]) / cellSize);
      const minCy = Math.floor(Math.min(a[1], b[1]) / cellSize);
      const maxCy = Math.floor(Math.max(a[1], b[1]) / cellSize);

      for (let cx = minCx; cx <= maxCx; cx += 1) {
        for (let cy = minCy; cy <= maxCy; cy += 1) {
          const key = `${cx}:${cy}`;
          const bucket = cells.get(key);
          if (bucket) {
            bucket.push(segment);
          } else {
            cells.set(key, [segment]);
          }
        }
      }
    }
  }

  return { cellSize, cells };
}

function findNearestRoadRating(
  index: RoadQualityIndex,
  lon: number,
  lat: number,
): number | null {
  if (index.cells.size === 0) return null;

  const { cellSize, cells } = index;
  const cx = Math.floor(lon / cellSize);
  const cy = Math.floor(lat / cellSize);
  const lonScale = Math.max(0.05, Math.cos(lat * DEG_TO_RAD));
  const kx = KM_PER_DEG_LON_EQUATOR * lonScale;
  const ky = KM_PER_DEG_LAT;

  let bestDistSq = ROUTE_QUALITY_TOLERANCE_KM * ROUTE_QUALITY_TOLERANCE_KM;
  let bestRating: number | null = null;

  for (let dx = -1; dx <= 1; dx += 1) {
    for (let dy = -1; dy <= 1; dy += 1) {
      const bucket = cells.get(`${cx + dx}:${cy + dy}`);
      if (!bucket) continue;

      for (const segment of bucket) {
        const ax = (segment.aLon - lon) * kx;
        const ay = (segment.aLat - lat) * ky;
        const bx = (segment.bLon - lon) * kx;
        const by = (segment.bLat - lat) * ky;
        const abx = bx - ax;
        const aby = by - ay;
        const lenSq = abx * abx + aby * aby;
        let t = lenSq > 1e-12 ? -(ax * abx + ay * aby) / lenSq : 0;
        t = Math.max(0, Math.min(1, t));
        const px = ax + abx * t;
        const py = ay + aby * t;
        const distSq = px * px + py * py;

        if (distSq <= bestDistSq) {
          bestDistSq = distSq;
          bestRating = segment.rating;
        }
      }
    }
  }

  return bestRating;
}

function haversineKm(a: [number, number], b: [number, number]): number {
  const dLat = (b[1] - a[1]) * DEG_TO_RAD;
  const dLon = (b[0] - a[0]) * DEG_TO_RAD;
  const lat1 = a[1] * DEG_TO_RAD;
  const lat2 = b[1] * DEG_TO_RAD;
  const h =
    Math.sin(dLat / 2) ** 2 + Math.cos(lat1) * Math.cos(lat2) * Math.sin(dLon / 2) ** 2;
  return 2 * EARTH_RADIUS_KM * Math.asin(Math.sqrt(Math.min(1, Math.max(0, h))));
}

function computeRouteCumulativeKm(coordinates: readonly [number, number][]): number[] {
  const cumulative = [0];
  for (let i = 0; i < coordinates.length - 1; i += 1) {
    cumulative.push(cumulative[i] + haversineKm(coordinates[i], coordinates[i + 1]));
  }
  return cumulative;
}

function interpolateLinePoint(
  coordinates: readonly [number, number][],
  cumulative: readonly number[],
  km: number,
): [number, number] {
  const total = cumulative[cumulative.length - 1] ?? 0;
  const target = Math.max(0, Math.min(total, km));
  let lo = 0;
  let hi = coordinates.length - 1;
  while (lo < hi - 1) {
    const mid = (lo + hi) >> 1;
    if (cumulative[mid] <= target) lo = mid;
    else hi = mid;
  }
  const span = cumulative[hi] - cumulative[lo];
  const t = span > 1e-12 ? (target - cumulative[lo]) / span : 0;
  return [
    coordinates[lo][0] + (coordinates[hi][0] - coordinates[lo][0]) * t,
    coordinates[lo][1] + (coordinates[hi][1] - coordinates[lo][1]) * t,
  ];
}

function sliceCoordinatesByKm(
  coordinates: readonly [number, number][],
  cumulative: readonly number[],
  fromKm: number,
  toKm: number,
): [number, number][] | null {
  const total = cumulative[cumulative.length - 1] ?? 0;
  const from = Math.max(0, Math.min(total, fromKm));
  const to = Math.max(from, Math.min(total, toKm));
  if (to - from < 1e-9) return null;

  const result: [number, number][] = [interpolateLinePoint(coordinates, cumulative, from)];
  for (let i = 1; i < coordinates.length - 1; i += 1) {
    if (cumulative[i] > from + 1e-9 && cumulative[i] < to - 1e-9) {
      result.push([coordinates[i][0], coordinates[i][1]]);
    }
  }
  const endPoint = interpolateLinePoint(coordinates, cumulative, to);
  const last = result[result.length - 1];
  if (Math.abs(last[0] - endPoint[0]) > 1e-12 || Math.abs(last[1] - endPoint[1]) > 1e-12) {
    result.push(endPoint);
  }
  return result.length >= 2 ? result : null;
}

/**
 * Розбиває геометрію активного маршруту на сегменти за рейтингом трас під ним.
 * Відсутність даних про покриття позначається нейтральним синім кольором.
 */
export function buildRouteQualitySegments(
  route: Pick<RouteAlternative, 'geometry'>,
  roads?: readonly RoadFeature[] | null,
  index?: RoadQualityIndex,
): RouteQualitySegment[] {
  const rawCoordinates = route?.geometry?.coordinates;
  if (!Array.isArray(rawCoordinates) || rawCoordinates.length < 2) return [];

  const coordinates: [number, number][] = [];
  for (const item of rawCoordinates) {
    if (!isValidCoordinate(item)) return [];
    coordinates.push([item[0], item[1]]);
  }

  const routeLine = lineString(coordinates) as Feature<LineString>;
  const totalKm = length(routeLine, { units: 'kilometers' });
  if (!Number.isFinite(totalKm) || totalKm <= 0) return [];

  const cumulative = computeRouteCumulativeKm(coordinates);
  const geometricKm = cumulative[cumulative.length - 1] ?? 0;
  if (geometricKm > 0) {
    const scale = totalKm / geometricKm;
    for (let i = 0; i < cumulative.length; i += 1) cumulative[i] *= scale;
  }

  const roadIndex = index ?? buildRoadQualityIndex(roads);
  const sampleCount = Math.max(
    1,
    Math.min(ROUTE_QUALITY_MAX_SAMPLES, Math.ceil(totalKm / ROUTE_QUALITY_SAMPLE_KM)),
  );
  const sliceKm = totalKm / sampleCount;

  const segments: RouteQualitySegment[] = [];
  let runStartKm = 0;
  let runTier: RouteQualityTier = 'unknown';
  let ratingSum = 0;
  let ratedSamples = 0;

  const pushRun = (endKm: number): void => {
    const geometryCoordinates = sliceCoordinatesByKm(coordinates, cumulative, runStartKm, endKm);
    if (geometryCoordinates) {
      const rating =
        runTier !== 'unknown' && ratedSamples > 0
          ? Math.round((ratingSum / ratedSamples) * 100) / 100
          : null;
      segments.push({
        startKm: runStartKm,
        endKm,
        rating,
        tier: runTier,
        color: ROUTE_QUALITY_COLORS[runTier],
        geometry: { type: 'LineString', coordinates: geometryCoordinates },
      });
    }
  };

  for (let i = 0; i < sampleCount; i += 1) {
    const targetKm = (i + 0.5) * sliceKm;
    const [lon, lat] = interpolateLinePoint(coordinates, cumulative, targetKm);
    const rating = findNearestRoadRating(roadIndex, lon, lat);
    const tier = getRouteQualityTier(rating);

    if (i === 0) {
      runTier = tier;
    } else if (tier !== runTier) {
      pushRun(i * sliceKm);
      runStartKm = i * sliceKm;
      runTier = tier;
      ratingSum = 0;
      ratedSamples = 0;
    }

    if (rating !== null) {
      ratingSum += rating;
      ratedSamples += 1;
    }
  }
  pushRun(totalKm);

  return segments;
}

function makeRouteDisplayFeature(
  geometry: LineString,
  color: string,
  opacity: number,
  passed: boolean,
  tier: RouteDisplayProperties['tier'],
): RouteDisplayFeature {
  return {
    type: 'Feature',
    properties: { color, opacity, passed, tier },
    geometry,
  };
}

function sliceRouteLine(
  routeLine: Feature<LineString>,
  coordinates: readonly [number, number][],
  cumulative: readonly number[],
  fromKm: number,
  toKm: number,
): LineString | null {
  if (!(toKm > fromKm)) return null;
  try {
    const sliced = lineSliceAlong(routeLine, fromKm, toKm, { units: 'kilometers' });
    const geometry = sliced?.geometry as { type?: string; coordinates?: unknown } | undefined;
    if (
      geometry?.type === 'LineString' &&
      Array.isArray(geometry.coordinates) &&
      geometry.coordinates.length >= 2
    ) {
      return {
        type: 'LineString',
        coordinates: geometry.coordinates as [number, number][],
      };
    }
  } catch {
    // Нижче використовуємо власну нарізку координат як запасний варіант.
  }
  const fallback = sliceCoordinatesByKm(coordinates, cumulative, fromKm, toKm);
  return fallback ? { type: 'LineString', coordinates: fallback } : null;
}

/**
 * Готує GeoJSON для шару активного маршруту. Якщо передано `progressKm`,
 * пройдена частина стає приглушено-сірою (`#64748b`, opacity 0.4),
 * а попереду лишаються яскраві кольори якості покриття.
 */
export function splitRouteSegmentsAtProgress(
  route: Pick<RouteAlternative, 'geometry'>,
  segments: readonly RouteQualitySegment[],
  progressKm?: number | null,
): RouteDisplayCollection {
  const features: RouteDisplayFeature[] = [];
  if (segments.length === 0) return { type: 'FeatureCollection', features };

  const rawCoordinates = route?.geometry?.coordinates;
  if (!Array.isArray(rawCoordinates) || rawCoordinates.length < 2) {
    return { type: 'FeatureCollection', features };
  }

  const coordinates: [number, number][] = [];
  for (const item of rawCoordinates) {
    if (!isValidCoordinate(item)) return { type: 'FeatureCollection', features };
    coordinates.push([item[0], item[1]]);
  }

  const routeLine = lineString(coordinates) as Feature<LineString>;
  const totalKm = length(routeLine, { units: 'kilometers' });
  if (!Number.isFinite(totalKm) || totalKm <= 0) {
    return { type: 'FeatureCollection', features };
  }

  const cumulative = computeRouteCumulativeKm(coordinates);
  const geometricKm = cumulative[cumulative.length - 1] ?? 0;
  if (geometricKm > 0) {
    const scale = totalKm / geometricKm;
    for (let i = 0; i < cumulative.length; i += 1) cumulative[i] *= scale;
  }

  const hasProgress = typeof progressKm === 'number' && Number.isFinite(progressKm);
  const progress = hasProgress
    ? Math.min(totalKm, Math.max(0, progressKm as number))
    : null;

  for (const segment of segments) {
    if (!(segment.endKm > segment.startKm)) continue;

    if (progress === null || progress <= segment.startKm) {
      features.push(
        makeRouteDisplayFeature(segment.geometry, segment.color, 1, false, segment.tier),
      );
      continue;
    }

    if (progress >= segment.endKm) {
      features.push(
        makeRouteDisplayFeature(
          segment.geometry,
          ROUTE_PASSED_COLOR,
          ROUTE_PASSED_OPACITY,
          true,
          'passed',
        ),
      );
      continue;
    }

    const passedGeometry = sliceRouteLine(
      routeLine,
      coordinates,
      cumulative,
      segment.startKm,
      progress,
    );
    if (passedGeometry) {
      features.push(
        makeRouteDisplayFeature(
          passedGeometry,
          ROUTE_PASSED_COLOR,
          ROUTE_PASSED_OPACITY,
          true,
          'passed',
        ),
      );
    }

    const aheadGeometry = sliceRouteLine(
      routeLine,
      coordinates,
      cumulative,
      progress,
      segment.endKm,
    );
    if (aheadGeometry) {
      features.push(
        makeRouteDisplayFeature(aheadGeometry, segment.color, 1, false, segment.tier),
      );
    }
  }

  return { type: 'FeatureCollection', features };
}

function getAudioContextCtor(): typeof AudioContext | null {
  if (typeof window === 'undefined') return null;
  const scope = window as Window & {
    AudioContext?: typeof AudioContext;
    webkitAudioContext?: typeof AudioContext;
  };
  return scope.AudioContext ?? scope.webkitAudioContext ?? null;
}

let sharedAudioContext: AudioContext | null = null;

function ensureAudioContext(): AudioContext | null {
  try {
    if (!sharedAudioContext) {
      const AudioCtor = getAudioContextCtor();
      if (!AudioCtor) return null;
      sharedAudioContext = new AudioCtor();
    }
    if (sharedAudioContext.state === 'suspended') {
      void sharedAudioContext.resume().catch(() => undefined);
    }
    return sharedAudioContext;
  } catch {
    return null;
  }
}

/**
 * «Розблоковує» звук під час кліку користувача: браузери дозволяють
 * запускати Web Audio лише після жесту, інакше сигнал у GPS-колбеку може
 * лишитися беззвучним.
 */
export function primeNavigationAudio(): void {
  try {
    const ctx = ensureAudioContext();
    if (!ctx) return;
    const gain = ctx.createGain();
    gain.gain.setValueAtTime(0.0001, ctx.currentTime);
    gain.connect(ctx.destination);
    gain.disconnect();
  } catch {
    // Звук необов'язковий.
  }
}

/** Голосове повідомлення українською через вбудований `speechSynthesis`. */
export function speakNavigationMessage(text: string): void {
  if (typeof window === 'undefined' || !('speechSynthesis' in window)) return;
  if (typeof SpeechSynthesisUtterance === 'undefined') return;
  const trimmed = text.trim();
  if (!trimmed) return;
  try {
    const synth = window.speechSynthesis;
    const utterance = new SpeechSynthesisUtterance(trimmed);
    utterance.lang = 'uk-UA';
    const voices = synth.getVoices();
    const ukVoice =
      voices.find((voice) => /^uk([-_]|$)/i.test(voice.lang)) ??
      voices.find((voice) => /^ru([-_]|$)/i.test(voice.lang)) ??
      null;
    if (ukVoice) utterance.voice = ukVoice;
    utterance.rate = 1;
    utterance.pitch = 1;
    utterance.volume = 1;
    // Перериваємо попередню фразу, щоб попередження не накопичувались у черзі.
    synth.cancel();
    synth.speak(utterance);
  } catch {
    // Озвучка необов'язкова: якщо браузер її блокує, просто ігноруємо.
  }
}

/** Розблоковує синтез мови під час жесту користувача (викликати разом із primeNavigationAudio). */
export function primeNavigationSpeech(): void {
  if (typeof window === 'undefined' || !('speechSynthesis' in window)) return;
  try {
    window.speechSynthesis.getVoices();
  } catch {
    // Необов'язково.
  }
}

/** Чотири короткі швидкі бипи «ту-ту-ту-ту» за 100 м до камери (Web Audio API). */
export function playCameraNearBeeps(): void {
  try {
    const ctx = ensureAudioContext();
    if (!ctx) return;

    const start = ctx.currentTime;
    for (let index = 0; index < 4; index += 1) {
      const at = start + index * 0.16;
      const oscillator = ctx.createOscillator();
      const gain = ctx.createGain();
      oscillator.type = 'square';
      oscillator.frequency.setValueAtTime(1040, at);
      gain.gain.setValueAtTime(0.0001, at);
      gain.gain.exponentialRampToValueAtTime(0.22, at + 0.012);
      gain.gain.exponentialRampToValueAtTime(0.0001, at + 0.085);
      oscillator.connect(gain);
      gain.connect(ctx.destination);
      oscillator.start(at);
      oscillator.stop(at + 0.1);
    }
  } catch {
    // Звук — необов'язкова частина: якщо браузер блокує аудіо, просто ігноруємо.
  }
}

/** Короткий звуковий сигнал через Web Audio API (без зовнішніх файлів). */
export function playNavigationBeep(kind: 'camera' | 'event' = 'camera'): void {
  try {
    const ctx = ensureAudioContext();
    if (!ctx) return;

    const now = ctx.currentTime;
    const baseFrequency = kind === 'camera' ? 920 : 700;
    const oscillator = ctx.createOscillator();
    const gain = ctx.createGain();
    oscillator.type = 'sine';
    oscillator.frequency.setValueAtTime(baseFrequency, now);
    oscillator.frequency.setValueAtTime(baseFrequency * 0.75, now + 0.14);
    gain.gain.setValueAtTime(0.0001, now);
    gain.gain.exponentialRampToValueAtTime(0.18, now + 0.02);
    gain.gain.exponentialRampToValueAtTime(0.0001, now + 0.3);
    oscillator.connect(gain);
    gain.connect(ctx.destination);
    oscillator.start(now);
    oscillator.stop(now + 0.32);
  } catch {
    // Звук — необов'язкова частина: якщо браузер блокує аудіо, просто ігноруємо.
  }
}

/** Запитує Wake Lock, щоб екран не гас під час руху. Повертає null, якщо недоступно. */
export async function acquireScreenWakeLock(): Promise<ScreenWakeLockSentinelLike | null> {
  if (typeof navigator === 'undefined') return null;
  const wakeLock = (
    navigator as Navigator & {
      wakeLock?: {
        request: (type: 'screen') => Promise<ScreenWakeLockSentinelLike>;
      };
    }
  ).wakeLock;
  if (!wakeLock) return null;

  try {
    return await wakeLock.request('screen');
  } catch {
    return null;
  }
}
