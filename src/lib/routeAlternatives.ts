/**
 * Спільна логіка розширених альтернатив маршруту: генерація via-точок,
 * дедуплікація, сортування та вибір варіантів для кнопки «А».
 * Чисті функції без залежностей від React/Next — легко тестуються в Node.
 */
import { bearing, destination, distance, midpoint, point } from '@turf/turf';

/** Мінімальна пряма відстань між стартом і фінішем для генерації via-точок, км. */
export const EXTENDED_ROUTE_MIN_DISTANCE_KM = 40;
/** Перпендикулярне зміщення середини маршруту вліво/вправо, км (у межах 25–35 км). */
export const EXTENDED_ROUTE_OFFSET_KM = 30;
/** Два маршрути вважаються дублікатами, якщо різниця distance і duration < 3%. */
export const ROUTE_DUPLICATE_THRESHOLD = 0.03;
/** Таймаут запиту через via-точку, мс. */
export const EXTENDED_ROUTE_TIMEOUT_MS = 3000;

export interface RouteTiming {
  distance: number;
  duration: number;
}

export interface LngLatPoint {
  lng: number;
  lat: number;
}

function relativeDifference(a: number, b: number): number {
  const scale = Math.max(Math.abs(a), Math.abs(b));
  if (scale === 0) return 0;
  return Math.abs(a - b) / scale;
}

/** Чи є два маршрути дублікатами (різниця distance і duration одночасно < threshold). */
export function isDuplicateRoute(
  a: RouteTiming,
  b: RouteTiming,
  threshold = ROUTE_DUPLICATE_THRESHOLD,
): boolean {
  return (
    relativeDifference(a.distance, b.distance) < threshold &&
    relativeDifference(a.duration, b.duration) < threshold
  );
}

/**
 * Об’єднує маршрути, прибирає дублікати (залишає коротший із групи)
 * і сортує строго за зростанням distance.
 */
export function dedupeAndSortRoutes<T extends RouteTiming>(
  routes: readonly T[],
  threshold = ROUTE_DUPLICATE_THRESHOLD,
): T[] {
  const sorted = [...routes].sort(
    (a, b) => a.distance - b.distance || a.duration - b.duration,
  );
  const unique: T[] = [];

  for (const route of sorted) {
    if (!unique.some((kept) => isDuplicateRoute(kept, route, threshold))) {
      unique.push(route);
    }
  }

  return unique;
}

/** Найкоротший (перший за distance) унікальний маршрут. */
export function getShortestRoute<T extends RouteTiming>(
  routes: readonly T[],
): T | null {
  const sorted = dedupeAndSortRoutes(routes);
  return sorted[0] ?? null;
}

/**
 * Усі інші унікальні варіанти, відсортовані за distance, без найкоротшого маршруту.
 */
export function getAlternativeRoutes<T extends RouteTiming>(
  routes: readonly T[],
): T[] {
  const sorted = dedupeAndSortRoutes(routes);
  return sorted.slice(1);
}

/** Наступний індекс альтернативи по колу. */
export function getCycledAltIndex(currentIndex: number, total: number): number {
  if (!Number.isFinite(total) || total <= 0) return 0;
  const current = Number.isFinite(currentIndex) ? Math.trunc(currentIndex) : 0;
  return (((current + 1) % total) + total) % total;
}

function normalizeBearing(deg: number): number {
  return ((deg % 360) + 360) % 360;
}

/**
 * Генерує дві додаткові via-точки для маршрутів довших за 40 км:
 * середину прямої старт–фініш, зміщену перпендикулярно на 30 км вліво/вправо.
 */
export function generateExtendedViaWaypoints(
  origin: LngLatPoint,
  destinationPoint: LngLatPoint,
  offsetKm = EXTENDED_ROUTE_OFFSET_KM,
): LngLatPoint[] {
  const start = point([origin.lng, origin.lat]);
  const end = point([destinationPoint.lng, destinationPoint.lat]);
  const directKm = distance(start, end, { units: 'kilometers' });

  if (!Number.isFinite(directKm) || directKm <= EXTENDED_ROUTE_MIN_DISTANCE_KM) {
    return [];
  }

  const center = midpoint(start, end);
  const routeBearing = bearing(start, end);
  const bearings = [routeBearing + 90, routeBearing - 90];

  return bearings.map((azimuth) => {
    const shifted = destination(center, offsetKm, normalizeBearing(azimuth), {
      units: 'kilometers',
    });
    const [lng, lat] = shifted.geometry.coordinates;
    return { lng, lat };
  });
}
