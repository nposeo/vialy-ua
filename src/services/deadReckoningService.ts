/**
 * Сервіс інерційної навігації без GPS (етап 19):
 * - антиспуфінг-фільтр GPS-фіксацій (відсікання стрибків > 220 км/год і відходів > 500 м);
 * - детектор втрати GPS (5 с) і відновлення після 3 валідних точок у радіусі 150 м;
 * - просування стрілки авто по геометрії маршруту через @turf/along;
 * - віртуальна швидкість із підстроюванням акселерометром.
 *
 * Чисті функції не залежать від React і браузера, тому тестуються в Node.
 */

import { along, bearing, length, lineString, nearestPointOnLine, point } from '@turf/turf';
import type { Feature, LineString } from 'geojson';
import type { RouteAlternative } from '../types/road';
import type { DriverFix, RouteProgress } from './navigationService';

/** Максимально допустимий відхід від лінії маршруту, коли водій уже їхав по ньому (метри). */
export const ANTI_SPOOF_MAX_ROUTE_DISTANCE_METERS = 500;
/** Максимальна мгновенна швидкість між сусідніми валідними точками GPS (км/год). */
export const ANTI_SPOOF_SPEED_LIMIT_KMH = 220;
/** Через скільки мілісекунд без валідного GPS вмикається інерційний режим. */
export const GPS_LOSS_TIMEOUT_MS = 5000;
/** Період просування стрілки в інерційному режимі (мс). */
export const DEAD_RECKONING_TICK_MS = 500;
/** Скільки валідних точок поспіль у радіусі 150 м потрібно для виходу з режиму без GPS. */
export const DEAD_RECKONING_RECOVERY_POINTS = 3;
/** Радіус валідної точки GPS для відновлення звичайного ведення (метри). */
export const DEAD_RECKONING_RECOVERY_RADIUS_METERS = 150;
/** Дефолтна трасова швидкість, якщо GPS не дав швидкості (км/год). */
export const DEAD_RECKONING_DEFAULT_HIGHWAY_KMH = 80;
/** Дефолтна міська швидкість, якщо GPS не дав швидкості (км/год). */
export const DEAD_RECKONING_DEFAULT_CITY_KMH = 50;
/** Мінімальна швидкість, нижче якої беремо дефолтну трасову/міську (км/год). */
export const DEAD_RECKONING_MIN_SPEED_KMH = 10;
/** Крок ручного підстроювання швидкості (км/год). */
export const DEAD_RECKONING_SPEED_STEP_KMH = 10;
/** Межі віртуальної швидкості (км/год). */
export const DEAD_RECKONING_SPEED_MIN_KMH = 10;
export const DEAD_RECKONING_SPEED_MAX_KMH = 200;
/** Середня швидкість маршруту, вище якої вважаємо його трасовим (км/год). */
const HIGHWAY_AVG_SPEED_THRESHOLD_KMH = 65;

const DEG_TO_RAD = Math.PI / 180;
const EARTH_RADIUS_KM = 6371.0088;

export type AntiSpoofReason = 'off-route' | 'speed-jump';

export interface AntiSpoofCheckInput {
  fix: Pick<DriverFix, 'lon' | 'lat' | 'timestamp'>;
  previousValidFix: Pick<DriverFix, 'lon' | 'lat' | 'timestamp'> | null;
  distanceToRouteMeters: number;
  /** Чи попередня валідна точка була в межах 500 м від маршруту. */
  wasFollowingRoute: boolean;
}

export interface AntiSpoofCheckResult {
  rejected: boolean;
  reason: AntiSpoofReason | null;
  /** Мгновенна швидкість від попередньої валідної точки, км/год. */
  speedKmh: number | null;
}

export interface MotionVectorLike {
  x?: number | null;
  y?: number | null;
  z?: number | null;
}

export interface DeviceMotionLike {
  acceleration?: MotionVectorLike | null;
  accelerationIncludingGravity?: MotionVectorLike | null;
}

export interface AdvanceDeadReckoningInput {
  route: Pick<RouteAlternative, 'geometry'>;
  currentKm: number;
  speedKmh: number;
  deltaMs: number;
}

export interface AdvanceDeadReckoningResult {
  km: number;
  totalKm: number;
  finished: boolean;
  lon: number;
  lat: number;
  heading: number;
}

function clamp(value: number, min: number, max: number): number {
  if (!Number.isFinite(value)) return min;
  return Math.min(max, Math.max(min, value));
}

function normalizeHeading(value: number): number {
  if (!Number.isFinite(value)) return 0;
  return ((value % 360) + 360) % 360;
}

function isValidCoordinate(value: unknown): value is [number, number] {
  return (
    Array.isArray(value) &&
    value.length >= 2 &&
    Number.isFinite(Number(value[0])) &&
    Number.isFinite(Number(value[1]))
  );
}

function getRouteLine(route: Pick<RouteAlternative, 'geometry'>): Feature<LineString> | null {
  const coordinates = route?.geometry?.coordinates;
  if (!Array.isArray(coordinates) || coordinates.length < 2) return null;
  if (!coordinates.every(isValidCoordinate)) return null;
  try {
    return lineString(coordinates as [number, number][]) as Feature<LineString>;
  } catch {
    return null;
  }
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

/** Мгновенна швидкість переходу між двома точками GPS (км/год). */
export function computeInstantSpeedKmh(
  previous: Pick<DriverFix, 'lon' | 'lat' | 'timestamp'>,
  next: Pick<DriverFix, 'lon' | 'lat' | 'timestamp'>,
): number | null {
  if (
    !Number.isFinite(previous.lon) ||
    !Number.isFinite(previous.lat) ||
    !Number.isFinite(next.lon) ||
    !Number.isFinite(next.lat) ||
    !Number.isFinite(previous.timestamp) ||
    !Number.isFinite(next.timestamp)
  ) {
    return null;
  }
  const dtMs = next.timestamp - previous.timestamp;
  if (dtMs <= 0) return null;

  const distanceKm = haversineKm([previous.lon, previous.lat], [next.lon, next.lat]);
  // Мінімальний інтервал 0,25 с, щоб шум двох майже одночасних фіксацій не давав
  // штучних тисяч км/год і не відкидав реальний рух.
  const dtHours = Math.max(dtMs / 1000, 0.25) / 3600;
  const speedKmh = distanceKm / dtHours;
  return Number.isFinite(speedKmh) ? speedKmh : null;
}

/**
 * Антиспуфінг-фільтр: відкидає фіксацію, якщо вона є стрибком швидкості
 * понад 220 км/год або відходом далі 500 м від маршруту після руху по ньому.
 */
export function checkGpsSpoofing(input: AntiSpoofCheckInput): AntiSpoofCheckResult {
  const speedKmh = input.previousValidFix
    ? computeInstantSpeedKmh(input.previousValidFix, input.fix)
    : null;

  if (speedKmh !== null && speedKmh > ANTI_SPOOF_SPEED_LIMIT_KMH) {
    return { rejected: true, reason: 'speed-jump', speedKmh };
  }

  if (
    input.wasFollowingRoute &&
    Number.isFinite(input.distanceToRouteMeters) &&
    input.distanceToRouteMeters > ANTI_SPOOF_MAX_ROUTE_DISTANCE_METERS
  ) {
    return { rejected: true, reason: 'off-route', speedKmh };
  }

  return { rejected: false, reason: null, speedKmh };
}

/** Оновлює лічильник поспіль валідних точок GPS у радіусі 150 м від маршруту. */
export function updateRecoveryStreak(streak: number, distanceToRouteMeters: number): number {
  const current = Number.isFinite(streak) ? Math.max(0, Math.trunc(streak)) : 0;
  if (
    Number.isFinite(distanceToRouteMeters) &&
    distanceToRouteMeters >= 0 &&
    distanceToRouteMeters <= DEAD_RECKONING_RECOVERY_RADIUS_METERS
  ) {
    return current + 1;
  }
  return 0;
}

/** Чи достатньо валідних точок GPS для плавного виходу з режиму без GPS. */
export function shouldExitDeadReckoning(streak: number): boolean {
  return streak >= DEAD_RECKONING_RECOVERY_POINTS;
}

/** Обмежує віртуальну швидкість безпечним діапазоном км/год. */
export function clampVirtualSpeedKmh(value: number, fallback = DEAD_RECKONING_DEFAULT_HIGHWAY_KMH): number {
  const base = Number.isFinite(value) ? value : fallback;
  return Math.round(clamp(base, DEAD_RECKONING_SPEED_MIN_KMH, DEAD_RECKONING_SPEED_MAX_KMH));
}

/** Ручне підстроювання швидкості кнопками «-10» / «+10». */
export function adjustVirtualSpeedKmh(currentKmh: number, deltaKmh: number): number {
  const base = Number.isFinite(currentKmh)
    ? currentKmh
    : DEAD_RECKONING_DEFAULT_HIGHWAY_KMH;
  return clampVirtualSpeedKmh(base + (Number.isFinite(deltaKmh) ? deltaKmh : 0));
}

/**
 * Дефолтна крейсерська швидкість за характеристиками маршруту:
 * траса (80 км/год) або місто (50 км/год).
 */
export function getDefaultCruiseSpeedKmh(route: {
  distance?: number;
  duration?: number;
  baseDuration?: number;
}): number {
  const distanceMeters = Number(route?.distance);
  const rawDuration = Number(route?.baseDuration);
  const fallbackDuration = Number(route?.duration);
  const durationSeconds =
    Number.isFinite(rawDuration) && rawDuration > 0
      ? rawDuration
      : Number.isFinite(fallbackDuration)
        ? fallbackDuration
        : 0;

  if (!Number.isFinite(distanceMeters) || distanceMeters <= 0 || durationSeconds <= 0) {
    return DEAD_RECKONING_DEFAULT_CITY_KMH;
  }

  const averageKmh = (distanceMeters / 1000) / (durationSeconds / 3600);
  return averageKmh >= HIGHWAY_AVG_SPEED_THRESHOLD_KMH
    ? DEAD_RECKONING_DEFAULT_HIGHWAY_KMH
    : DEAD_RECKONING_DEFAULT_CITY_KMH;
}

/**
 * Вибирає початкову віртуальну швидкість: остання валідна швидкість GPS,
 * а якщо вона < 10 км/год або відсутня — дефолтна трасова/міська.
 */
export function selectVirtualSpeedKmh(
  lastSpeedKmh: number | null | undefined,
  cruiseKmh: number,
): { speedKmh: number; usedDefault: boolean } {
  const cruise = clampVirtualSpeedKmh(
    Number.isFinite(cruiseKmh) ? cruiseKmh : DEAD_RECKONING_DEFAULT_HIGHWAY_KMH,
  );
  if (
    typeof lastSpeedKmh === 'number' &&
    Number.isFinite(lastSpeedKmh) &&
    lastSpeedKmh >= DEAD_RECKONING_MIN_SPEED_KMH
  ) {
    return { speedKmh: clampVirtualSpeedKmh(lastSpeedKmh, cruise), usedDefault: false };
  }
  return { speedKmh: cruise, usedDefault: true };
}

/**
 * Коригує віртуальну швидкість за даними акселерометра:
 * явне гальмування знижує швидкість, розгін плавно повертає до крейсерської.
 */
export function applyDeviceMotionToSpeedKmh(
  currentKmh: number,
  cruiseKmh: number,
  motion: DeviceMotionLike | null | undefined,
): number {
  const current = clampVirtualSpeedKmh(currentKmh);
  const cruise = clampVirtualSpeedKmh(cruiseKmh);
  if (!motion) return current;

  const acc = motion.acceleration;
  if (acc) {
    const components = [acc.x, acc.y, acc.z].map((value) =>
      typeof value === 'number' && Number.isFinite(value) ? value : 0,
    );
    let dominant = 0;
    for (const component of components) {
      if (Math.abs(component) > Math.abs(dominant)) dominant = component;
    }
    const magnitude = Math.abs(dominant);

    // Різке гальмування: прискорення вздовж осі руху протилежне руху.
    if (dominant <= -2 && magnitude >= 2) {
      const reduction = Math.min(20, Math.max(5, (magnitude - 1) * 5));
      return clampVirtualSpeedKmh(current - reduction, cruise);
    }
    // Розгін: плавно підтягуємо швидкість до крейсерської.
    if (dominant >= 1.5) {
      return clampVirtualSpeedKmh(current + (cruise - current) * 0.3, cruise);
    }
    if (magnitude < 0.2) return current;
  }

  // Запасний варіант для браузерів без linear acceleration: сильний імпульс
  // (різке гальмування/удар) проявляється як відхилення модуля від 9.81 м/с².
  const gravityAcc = motion.accelerationIncludingGravity;
  if (!acc && gravityAcc) {
    const gx = typeof gravityAcc.x === 'number' && Number.isFinite(gravityAcc.x) ? gravityAcc.x : 0;
    const gy = typeof gravityAcc.y === 'number' && Number.isFinite(gravityAcc.y) ? gravityAcc.y : 0;
    const gz = typeof gravityAcc.z === 'number' && Number.isFinite(gravityAcc.z) ? gravityAcc.z : 0;
    const magnitude = Math.hypot(gx, gy, gz);
    if (magnitude > 13.5) {
      const reduction = Math.min(10, (magnitude - 11.5) * 3);
      return clampVirtualSpeedKmh(current - reduction, cruise);
    }
  }

  return current;
}

/** Повна довжина маршруту, км (null для некоректної геометрії). */
export function getRouteTotalKm(route: Pick<RouteAlternative, 'geometry'>): number | null {
  const line = getRouteLine(route);
  if (!line) return null;
  const totalKm = length(line, { units: 'kilometers' });
  return Number.isFinite(totalKm) && totalKm > 0 ? totalKm : null;
}

/**
 * Точка на маршруті на заданому кілометрі через @turf/along із курсом руху.
 */
function getPointOnRouteAtKm(
  line: Feature<LineString>,
  totalKm: number,
  km: number,
): { lon: number; lat: number; heading: number } | null {
  const targetKm = clamp(km, 0, totalKm);
  try {
    const target = along(line, targetKm, { units: 'kilometers' });
    const coords = target?.geometry?.coordinates;
    if (!isValidCoordinate(coords)) return null;
    const [lon, lat] = [Number(coords[0]), Number(coords[1])];
    if (!Number.isFinite(lon) || !Number.isFinite(lat)) return null;

    // Курс рахуємо за коротким відрізком далі по маршруту (а на фініші — перед ним).
    let fromKm = targetKm;
    let toKm = Math.min(totalKm, targetKm + 0.01);
    if (toKm - fromKm < 1e-6) {
      fromKm = Math.max(0, totalKm - 0.01);
      toKm = totalKm;
    }
    let heading = 0;
    if (toKm > fromKm) {
      const a = along(line, fromKm, { units: 'kilometers' });
      const b = along(line, toKm, { units: 'kilometers' });
      const aCoords = a?.geometry?.coordinates;
      const bCoords = b?.geometry?.coordinates;
      if (isValidCoordinate(aCoords) && isValidCoordinate(bCoords)) {
        const aPoint: [number, number] = [Number(aCoords[0]), Number(aCoords[1])];
        const bPoint: [number, number] = [Number(bCoords[0]), Number(bCoords[1])];
        if (
          haversineKm(aPoint, bPoint) > 1e-9 &&
          Number.isFinite(aPoint[0]) &&
          Number.isFinite(aPoint[1]) &&
          Number.isFinite(bPoint[0]) &&
          Number.isFinite(bPoint[1])
        ) {
          heading = normalizeHeading(
            bearing(point(aPoint), point(bPoint)),
          );
        }
      }
    }

    return { lon, lat, heading };
  } catch {
    return null;
  }
}

/**
 * Прогрес водія по маршруту на заданому кілометрі (без GPS, строго по нитці).
 */
export function buildDeadReckoningProgress(
  route: Pick<RouteAlternative, 'geometry'> & { duration?: number },
  km: number,
): RouteProgress | null {
  const line = getRouteLine(route);
  if (!line) return null;
  const totalKm = length(line, { units: 'kilometers' });
  if (!Number.isFinite(totalKm) || totalKm <= 0) return null;

  const targetKm = clamp(Number.isFinite(km) ? km : 0, 0, totalKm);
  const pointOnRoute = getPointOnRouteAtKm(line, totalKm, targetKm);
  if (!pointOnRoute) return null;

  const remainingKm = Math.max(0, totalKm - targetKm);
  const durationSeconds =
    typeof route.duration === 'number' && Number.isFinite(route.duration)
      ? Math.max(0, route.duration)
      : 0;
  const remainingSeconds = durationSeconds * (remainingKm / totalKm);

  return {
    totalKm,
    progressKm: targetKm,
    remainingKm,
    remainingMinutes: Math.round(remainingSeconds / 60),
    distanceToRouteMeters: 0,
    snapped: [pointOnRoute.lon, pointOnRoute.lat],
    isSnapped: true,
    routeHeading: pointOnRoute.heading,
  };
}

/** Синтетична GPS-фіксація для стрілки авто в інерційному режимі. */
export function buildDeadReckoningFix(
  route: Pick<RouteAlternative, 'geometry'> & { duration?: number },
  km: number,
  speedKmh: number,
  accuracy = 15,
  timestamp = Date.now(),
): DriverFix | null {
  const progress = buildDeadReckoningProgress(route, km);
  if (!progress) return null;
  const safeSpeed = Number.isFinite(speedKmh) ? Math.max(0, speedKmh) : 0;
  return {
    lon: progress.snapped[0],
    lat: progress.snapped[1],
    accuracy: Number.isFinite(accuracy) && accuracy >= 0 ? accuracy : 15,
    heading: progress.routeHeading,
    speed: safeSpeed / 3.6,
    timestamp,
  };
}

/**
 * Просуває позицію по маршруту на `(speedKmh / 3600) * (deltaMs / 1000)` км
 * через @turf/along. Ніколи не рухає назад і не виходить за фініш.
 */
export function advanceDeadReckoning(
  input: AdvanceDeadReckoningInput,
): AdvanceDeadReckoningResult | null {
  const line = getRouteLine(input.route);
  if (!line) return null;
  const totalKm = length(line, { units: 'kilometers' });
  if (!Number.isFinite(totalKm) || totalKm <= 0) return null;

  const currentKm = clamp(
    Number.isFinite(input.currentKm) ? input.currentKm : 0,
    0,
    totalKm,
  );
  const speedKmh = Number.isFinite(input.speedKmh) ? Math.max(0, input.speedKmh) : 0;
  const deltaMs = Number.isFinite(input.deltaMs) ? Math.max(0, input.deltaMs) : 0;
  const distanceKm = (speedKmh / 3600) * (deltaMs / 1000);
  const nextKm = Math.min(totalKm, currentKm + distanceKm);

  const progress = buildDeadReckoningProgress(input.route, nextKm);
  if (!progress) return null;

  return {
    km: progress.progressKm,
    totalKm,
    finished: progress.remainingKm <= 1e-9,
    lon: progress.snapped[0],
    lat: progress.snapped[1],
    heading: progress.routeHeading,
  };
}

/** Найближча точка маршруту до довільної координати (для кнопки «📍 Я тут»). */
export function findNearestRouteKm(
  route: Pick<RouteAlternative, 'geometry'>,
  lon: number,
  lat: number,
): { km: number; distanceToRouteMeters: number } | null {
  if (!Number.isFinite(lon) || !Number.isFinite(lat)) return null;
  const line = getRouteLine(route);
  if (!line) return null;
  const totalKm = length(line, { units: 'kilometers' });
  if (!Number.isFinite(totalKm) || totalKm <= 0) return null;

  try {
    const snapped = nearestPointOnLine(line, point([lon, lat]), { units: 'kilometers' });
    const props = snapped.properties as { location?: number; dist?: number } | undefined;
    const locatedKm = Number(props?.location);
    const distKm = Number(props?.dist);
    if (!Number.isFinite(locatedKm)) return null;
    return {
      km: clamp(locatedKm, 0, totalKm),
      distanceToRouteMeters: Number.isFinite(distKm) ? Math.max(0, distKm * 1000) : 0,
    };
  } catch {
    return null;
  }
}
