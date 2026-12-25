/**
 * Сервіс навігації (етап 13): прогрес водія по активному маршруту,
 * прив'язка до дороги, попередження про камери/небезпеки, звук і Wake Lock.
 *
 * Чисті функції не залежать від React і браузера, тому легко тестуються в Node.
 */

import { bearing, length, lineString, nearestPointOnLine, point } from '@turf/turf';
import type { Feature, LineString } from 'geojson';
import type { RouteAlternative } from '../types/road';
import type { RoadEventType } from '../types/event';

/** У межах цієї відстані (м) іконка авто візуально притягується до лінії маршруту. */
export const NAV_SNAP_RADIUS_METERS = 30;
/** За скільки метрів до камери/небезпеки показувати попередження. */
export const NAV_ALERT_DISTANCE_METERS = 600;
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
