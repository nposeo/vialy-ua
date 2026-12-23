import { bbox, length, lineString, point, pointToLineDistance } from '@turf/turf';
import type { Feature, LineString, Point } from 'geojson';
import type { CameraFeature, RouteCamera } from '@/types/camera';
import {
  ROAD_EVENT_ROUTE_RADIUS_KM,
  isRoadEventActive,
  type RoadEvent,
} from '@/types/event';
import type {
  LngLatTuple,
  MapPoint,
  MatchedRoad,
  RoadFeature,
  RouteAlternative,
  RouteMode,
} from '@/types/road';

const ROUTE_ENDPOINT = '/api/route';
const MAX_ALTERNATIVES = 3;

/** Крок дискретизації маршруту для оцінки покриття, км. */
const MIN_SLICE_KM = 0.1;
/** Верхня межа кількості точок аналізу (щоб довгі маршрути не гальмували UI). */
const MAX_SAMPLES = 1500;
/** Наскільки близько маршрут має проходити до оціненої траси, щоб вважатися її частиною, км. */
const MATCH_TOLERANCE_KM = 0.04;
/** Радіус, у межах якого камера вважається розташованою на маршруті, км (50 метрів). */
const CAMERA_MATCH_RADIUS_KM = 0.05;
/** Запас навколо bbox маршруту для попереднього відбору камер (градуси, ~90–130 м). */
const CAMERA_BBOX_PAD_LAT_DEG = 0.0008;
const CAMERA_BBOX_PAD_LON_DEG = 0.0012;

/**
 * Розмір клітинки просторового індексу трас у градусах (~0.7–1.1 км).
 * Індекс будується один раз на запит і дозволяє перевіряти лише сусідні сегменти,
 * а не всі 10 000+ точок кожної траси.
 */
const GRID_CELL_DEG = 0.01;
/** Запас для швидкого відсіювання сегментів перед точною перевіркою (у градусах). */
const SEGMENT_PAD_DEG = 0.0008;

const DEG_TO_RAD = Math.PI / 180;
const EARTH_RADIUS_KM = 6371.0088;

interface OsrmRoute {
  geometry: { type: 'LineString'; coordinates: LngLatTuple[] };
  duration: number;
  distance: number;
}

interface OsrmResponse {
  code: string;
  message?: string;
  routes?: OsrmRoute[];
}

interface PreparedRoad {
  feature: RoadFeature;
  bounds: [number, number, number, number];
  coordinates: LngLatTuple[];
}

interface RoadSegmentRef {
  roadIndex: number;
  segmentIndex: number;
}

interface RoadIndex {
  roads: PreparedRoad[];
  cells: Map<string, RoadSegmentRef[]>;
}

/** Множина штрафного часу залежно від якості покриття. */
export function getPenaltyMultiplier(rating: number): number {
  if (rating < 2.5) return 5;
  if (rating < 4) return 2;
  return 1;
}

/**
 * Запитує OSRM до 3 альтернативних маршрутів.
 * Кидає Error, якщо маршрут побудувати неможливо.
 */
export async function fetchOsrmRoutes(
  origin: MapPoint,
  destination: MapPoint,
  signal?: AbortSignal,
): Promise<OsrmRoute[]> {
  // Запит іде через серверний проксі /api/route, щоб уникнути CORS/User-Agent
  // обмежень публічного OSRM у продакшні.
  const params = new URLSearchParams({
    lon1: origin.lng.toFixed(6),
    lat1: origin.lat.toFixed(6),
    lon2: destination.lng.toFixed(6),
    lat2: destination.lat.toFixed(6),
  });

  const response = await fetch(`${ROUTE_ENDPOINT}?${params.toString()}`, {
    method: 'GET',
    headers: { Accept: 'application/json' },
    signal,
  });

  if (!response.ok) {
    let upstreamMessage: string | undefined;
    try {
      const errorBody = (await response.json()) as { message?: string };
      upstreamMessage = errorBody?.message;
    } catch {
      // Відповідь не є JSON — використаємо стандартне повідомлення нижче.
    }
    throw new Error(
      upstreamMessage || `Сервіс маршрутизації тимчасово недоступний (код ${response.status})`,
    );
  }

  const data = (await response.json()) as OsrmResponse;

  if (data.code !== 'Ok') {
    throw new Error(data.message || 'Маршрут між цими точками не знайдено');
  }

  const rawRoutes = data.routes ?? [];
  const validRoutes = rawRoutes
    .filter(
      (route) =>
        route.geometry?.type === 'LineString' &&
        Array.isArray(route.geometry.coordinates) &&
        route.geometry.coordinates.length >= 2 &&
        Number.isFinite(route.duration) &&
        Number.isFinite(route.distance),
    )
    .slice(0, MAX_ALTERNATIVES);

  if (validRoutes.length === 0) {
    throw new Error('Маршрут між цими точками не знайдено');
  }

  return validRoutes;
}

function prepareRoads(roads: RoadFeature[]): PreparedRoad[] {
  const prepared: PreparedRoad[] = [];

  for (const feature of roads) {
    if (
      feature?.geometry?.type !== 'LineString' ||
      !Array.isArray(feature.geometry.coordinates) ||
      feature.geometry.coordinates.length < 2
    ) {
      continue;
    }

    prepared.push({
      feature,
      bounds: bbox(feature) as [number, number, number, number],
      coordinates: feature.geometry.coordinates as LngLatTuple[],
    });
  }

  return prepared;
}

/** Розкладає сегменти всіх трас у сітку клітинок, щоб шукати сусідів за O(1). */
function buildRoadIndex(roads: PreparedRoad[]): RoadIndex {
  const cells = new Map<string, RoadSegmentRef[]>();

  roads.forEach((road, roadIndex) => {
    const coords = road.coordinates;
    for (let segmentIndex = 0; segmentIndex < coords.length - 1; segmentIndex += 1) {
      const a = coords[segmentIndex];
      const b = coords[segmentIndex + 1];
      const minX = Math.floor(Math.min(a[0], b[0]) / GRID_CELL_DEG);
      const maxX = Math.floor(Math.max(a[0], b[0]) / GRID_CELL_DEG);
      const minY = Math.floor(Math.min(a[1], b[1]) / GRID_CELL_DEG);
      const maxY = Math.floor(Math.max(a[1], b[1]) / GRID_CELL_DEG);

      for (let ix = minX; ix <= maxX; ix += 1) {
        for (let iy = minY; iy <= maxY; iy += 1) {
          const key = `${ix}:${iy}`;
          const ref: RoadSegmentRef = { roadIndex, segmentIndex };
          const bucket = cells.get(key);
          if (bucket) bucket.push(ref);
          else cells.set(key, [ref]);
        }
      }
    }
  });

  return { roads, cells };
}

interface SegmentProjection {
  /** Квадрат відстані в локальній проєкції (у квадратних градусах). */
  distSq: number;
  /** Позиція найближчої точки на відрізку: 0 — початок, 1 — кінець. */
  t: number;
}

/** Проєкція точки на відрізок у локальній проєкції (у градусах із поправкою на широту). */
function planarProjectionToSegment(
  lon: number,
  lat: number,
  a: LngLatTuple,
  b: LngLatTuple,
): SegmentProjection {
  const cosLat = Math.cos(lat * DEG_TO_RAD);
  const ax = (a[0] - lon) * cosLat;
  const ay = a[1] - lat;
  const bx = (b[0] - lon) * cosLat;
  const by = b[1] - lat;
  const dx = bx - ax;
  const dy = by - ay;
  const lengthSq = dx * dx + dy * dy;
  let t = lengthSq > 0 ? -(ax * dx + ay * dy) / lengthSq : 0;
  t = Math.max(0, Math.min(1, t));
  const px = ax + t * dx;
  const py = ay + t * dy;
  return { distSq: px * px + py * py, t };
}

/** Квадрат відстані від точки до відрізка в локальній проєкції (у квадратних градусах). */
function planarDistanceSqToSegment(
  lon: number,
  lat: number,
  a: LngLatTuple,
  b: LngLatTuple,
): number {
  return planarProjectionToSegment(lon, lat, a, b).distSq;
}

/**
 * Знаходить оцінену трасу, на якій лежить точка маршруту.
 * Спочатку просторовий індекс обирає найближчий сегмент, а потім @turf/turf
 * (pointToLineDistance) перевіряє точну відстань до локального фрагмента траси.
 */
function findMatchedRoad(
  index: RoadIndex,
  lon: number,
  lat: number,
  samplePoint: Feature<Point>,
): PreparedRoad | null {
  const cellX = Math.floor(lon / GRID_CELL_DEG);
  const cellY = Math.floor(lat / GRID_CELL_DEG);
  const lonPad = SEGMENT_PAD_DEG / Math.max(0.2, Math.cos(lat * DEG_TO_RAD));

  const visited = new Set<number>();
  let bestRoad: PreparedRoad | null = null;
  let bestSegment = -1;
  let bestDistanceSq = Number.POSITIVE_INFINITY;

  for (let ix = cellX - 1; ix <= cellX + 1; ix += 1) {
    for (let iy = cellY - 1; iy <= cellY + 1; iy += 1) {
      const bucket = index.cells.get(`${ix}:${iy}`);
      if (!bucket) continue;

      for (const ref of bucket) {
        const key = ref.roadIndex * 1_000_000 + ref.segmentIndex;
        if (visited.has(key)) continue;
        visited.add(key);

        const road = index.roads[ref.roadIndex];
        const a = road.coordinates[ref.segmentIndex];
        const b = road.coordinates[ref.segmentIndex + 1];

        if (
          lat < Math.min(a[1], b[1]) - SEGMENT_PAD_DEG ||
          lat > Math.max(a[1], b[1]) + SEGMENT_PAD_DEG ||
          lon < Math.min(a[0], b[0]) - lonPad ||
          lon > Math.max(a[0], b[0]) + lonPad
        ) {
          continue;
        }

        const distanceSq = planarDistanceSqToSegment(lon, lat, a, b);
        if (distanceSq < bestDistanceSq) {
          bestDistanceSq = distanceSq;
          bestRoad = road;
          bestSegment = ref.segmentIndex;
        }
      }
    }
  }

  if (!bestRoad || bestSegment < 0) return null;

  // Точна перевірка через Turf на короткому фрагменті траси навколо знайденого сегмента.
  const coords = bestRoad.coordinates;
  const from = Math.max(0, bestSegment - 1);
  const to = Math.min(coords.length, bestSegment + 3);
  const fragment = lineString(coords.slice(from, to));
  const exactDistanceKm = pointToLineDistance(samplePoint, fragment, { units: 'kilometers' });

  return exactDistanceKm <= MATCH_TOLERANCE_KM ? bestRoad : null;
}

function haversineKm(a: LngLatTuple, b: LngLatTuple): number {
  const dLat = (b[1] - a[1]) * DEG_TO_RAD;
  const dLon = (b[0] - a[0]) * DEG_TO_RAD;
  const lat1 = a[1] * DEG_TO_RAD;
  const lat2 = b[1] * DEG_TO_RAD;
  const h =
    Math.sin(dLat / 2) ** 2 + Math.cos(lat1) * Math.cos(lat2) * Math.sin(dLon / 2) ** 2;
  return 2 * EARTH_RADIUS_KM * Math.asin(Math.min(1, Math.sqrt(h)));
}

function buildCumulativeKm(coordinates: LngLatTuple[]): number[] {
  const cumulative = new Array<number>(coordinates.length);
  cumulative[0] = 0;
  for (let i = 1; i < coordinates.length; i += 1) {
    cumulative[i] = cumulative[i - 1] + haversineKm(coordinates[i - 1], coordinates[i]);
  }
  return cumulative;
}

/** Інтерполює точку на лінії на заданій відстані від початку (км). */
function interpolatePoint(
  coordinates: LngLatTuple[],
  cumulative: number[],
  targetKm: number,
): LngLatTuple {
  let low = 0;
  let high = cumulative.length - 1;

  while (low + 1 < high) {
    const mid = (low + high) >> 1;
    if (cumulative[mid] <= targetKm) low = mid;
    else high = mid;
  }

  const segmentKm = cumulative[high] - cumulative[low];
  const t = segmentKm > 0 ? Math.min(1, Math.max(0, (targetKm - cumulative[low]) / segmentKm)) : 0;
  const a = coordinates[low];
  const b = coordinates[high];
  return [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t];
}

interface RouteGeometryIndex {
  coordinates: LngLatTuple[];
  cumulative: number[];
  /** Клітинки просторової сітки → індекси сегментів маршруту, що їх перетинають. */
  cells: Map<string, number[]>;
}

/** Розкладає сегменти маршруту в сітку клітинок, щоб шукати камери за O(1). */
function buildRouteGeometryIndex(
  coordinates: LngLatTuple[],
  cumulative: number[],
): RouteGeometryIndex {
  const cells = new Map<string, number[]>();

  for (let segmentIndex = 0; segmentIndex < coordinates.length - 1; segmentIndex += 1) {
    const a = coordinates[segmentIndex];
    const b = coordinates[segmentIndex + 1];
    const minX = Math.floor(Math.min(a[0], b[0]) / GRID_CELL_DEG);
    const maxX = Math.floor(Math.max(a[0], b[0]) / GRID_CELL_DEG);
    const minY = Math.floor(Math.min(a[1], b[1]) / GRID_CELL_DEG);
    const maxY = Math.floor(Math.max(a[1], b[1]) / GRID_CELL_DEG);

    for (let ix = minX; ix <= maxX; ix += 1) {
      for (let iy = minY; iy <= maxY; iy += 1) {
        const key = `${ix}:${iy}`;
        const bucket = cells.get(key);
        if (bucket) bucket.push(segmentIndex);
        else cells.set(key, [segmentIndex]);
      }
    }
  }

  return { coordinates, cumulative, cells };
}

/**
 * Знаходить камери автофіксації в радіусі 50 м від лінії маршруту.
 *
 * Щоб не гальмувати смартфон на довгих маршрутах:
 *  1) камери спершу відсіюються за bbox маршруту (з невеликим запасом);
 *  2) для кожної камери-кандидата переглядаються лише сегменти з 3×3 сусідніх
 *     клітинок просторової сітки маршруту;
 *  3) точна відстань перевіряється через @turf/turf `pointToLineDistance`
 *     на короткому фрагменті маршруту навколо знайденого сегмента.
 *
 * Результат відсортований за кілометражем від старту маршруту.
 */
function findCamerasOnRoute(
  index: RouteGeometryIndex,
  routeBounds: [number, number, number, number],
  cameras: CameraFeature[],
): RouteCamera[] {
  if (cameras.length === 0 || index.coordinates.length < 2) return [];

  const [minLon, minLat, maxLon, maxLat] = routeBounds;
  const { coordinates, cumulative, cells } = index;
  const lastSegment = coordinates.length - 2;
  const matches: RouteCamera[] = [];

  for (const camera of cameras) {
    const [lon, lat] = camera.geometry.coordinates;

    if (
      lon < minLon - CAMERA_BBOX_PAD_LON_DEG ||
      lon > maxLon + CAMERA_BBOX_PAD_LON_DEG ||
      lat < minLat - CAMERA_BBOX_PAD_LAT_DEG ||
      lat > maxLat + CAMERA_BBOX_PAD_LAT_DEG
    ) {
      continue;
    }

    const cellX = Math.floor(lon / GRID_CELL_DEG);
    const cellY = Math.floor(lat / GRID_CELL_DEG);
    let bestSegment = -1;
    let bestDistSq = Number.POSITIVE_INFINITY;
    let bestT = 0;

    // 50 м значно менше за розмір клітинки (~1 км), тому 3×3 клітинок достатньо.
    for (let ix = cellX - 1; ix <= cellX + 1; ix += 1) {
      for (let iy = cellY - 1; iy <= cellY + 1; iy += 1) {
        const bucket = cells.get(`${ix}:${iy}`);
        if (!bucket) continue;

        for (const segmentIndex of bucket) {
          if (segmentIndex < 0 || segmentIndex > lastSegment) continue;
          const a = coordinates[segmentIndex];
          const b = coordinates[segmentIndex + 1];
          const projection = planarProjectionToSegment(lon, lat, a, b);
          if (projection.distSq < bestDistSq) {
            bestDistSq = projection.distSq;
            bestSegment = segmentIndex;
            bestT = projection.t;
          }
        }
      }
    }

    if (bestSegment < 0) continue;

    // Точна перевірка Turf на локальному фрагменті (3 сегменти навколо найближчого).
    const from = Math.max(0, bestSegment - 1);
    const to = Math.min(coordinates.length - 1, bestSegment + 2);
    const fragment = lineString(coordinates.slice(from, to + 1));
    const cameraPoint: Feature<Point> = {
      type: 'Feature',
      properties: {},
      geometry: { type: 'Point', coordinates: [lon, lat] },
    };
    const exactDistanceKm = pointToLineDistance(cameraPoint, fragment, {
      units: 'kilometers',
    });
    if (exactDistanceKm > CAMERA_MATCH_RADIUS_KM) continue;

    const segmentKm = cumulative[bestSegment + 1] - cumulative[bestSegment];
    const km = cumulative[bestSegment] + segmentKm * bestT;
    const { id, address, speedLimit, direction } = camera.properties;

    matches.push({
      id,
      address,
      speedLimit,
      direction,
      km: Math.round(km * 10) / 10,
    });
  }

  matches.sort((a, b) => a.km - b.km);
  return matches;
}

/** Радіус, у межах якого подія на дорозі вважається такою, що на маршруті (100 м). */
const EVENT_MATCH_RADIUS_KM = ROAD_EVENT_ROUTE_RADIUS_KM;

/**
 * Знаходить активні живі події в радіусі 100 м від лінії маршруту.
 * Точна відстань перевіряється через @turf/turf `pointToLineDistance`.
 */
function findEventsOnRoute(
  routeLine: Feature<LineString>,
  events: readonly RoadEvent[],
): RoadEvent[] {
  if (events.length === 0) return [];

  const nowMs = Date.now();
  const matches: RoadEvent[] = [];

  for (const event of events) {
    if (!isRoadEventActive(event, nowMs)) continue;
    const eventPoint = point([event.lng, event.lat]);
    const distanceKm = pointToLineDistance(eventPoint, routeLine, { units: 'kilometers' });
    if (distanceKm <= EVENT_MATCH_RADIUS_KM) {
      matches.push(event);
    }
  }

  return matches;
}

/**
 * Оцінює один маршрут: дискретизує лінію точками з кроком ~100 м,
 * знаходить для кожної точки оцінену трасу (через просторовий індекс і @turf/turf)
 * і накопичує середній рейтинг та штрафний час. Також збирає камери автофіксації
 * в радіусі 50 м від лінії маршруту та активні події в радіусі 100 м.
 */
function evaluateRoute(
  route: OsrmRoute,
  index: RoadIndex,
  routeId: string,
  cameras: CameraFeature[],
  events: readonly RoadEvent[] = [],
): RouteAlternative {
  const coordinates = route.geometry.coordinates;
  const routeLine = lineString(coordinates);
  const totalDistanceKm = length(routeLine, { units: 'kilometers' });
  const eventsOnRoute = findEventsOnRoute(routeLine, events);
  const cumulative = buildCumulativeKm(coordinates);
  const geometricKm = cumulative[cumulative.length - 1];

  const camerasOnRoute =
    cameras.length > 0
      ? findCamerasOnRoute(
          buildRouteGeometryIndex(coordinates, cumulative),
          bbox(routeLine) as [number, number, number, number],
          cameras,
        )
      : [];

  const sampleCount = Math.max(1, Math.min(MAX_SAMPLES, Math.ceil(totalDistanceKm / MIN_SLICE_KM)));
  const sliceKm = totalDistanceKm / sampleCount;
  const sliceDuration = route.duration / sampleCount;
  const kmScale = geometricKm > 0 ? geometricKm / Math.max(totalDistanceKm, 1e-6) : 1;

  let weightedRating = 0;
  let ratedDistanceKm = 0;
  let penaltyDuration = 0;
  const matched = new Map<string, MatchedRoad>();

  for (let i = 0; i < sampleCount; i += 1) {
    const targetKm = Math.min(geometricKm, (i + 0.5) * sliceKm * kmScale);
    const [lon, lat] = interpolatePoint(coordinates, cumulative, targetKm);

    const samplePoint: Feature<Point> = {
      type: 'Feature',
      properties: {},
      geometry: { type: 'Point', coordinates: [lon, lat] },
    };

    const road = findMatchedRoad(index, lon, lat, samplePoint);

    if (road) {
      const { id, ref, rating } = road.feature.properties;
      weightedRating += rating * sliceKm;
      ratedDistanceKm += sliceKm;
      penaltyDuration += sliceDuration * getPenaltyMultiplier(rating);
      matched.set(id, { id, ref, rating });
    } else {
      // Невідоме покриття не штрафуємо, але й не враховуємо в середній оцінці.
      penaltyDuration += sliceDuration;
    }
  }

  return {
    id: routeId,
    geometry: {
      type: 'LineString',
      coordinates,
    },
    duration: route.duration,
    distance: route.distance,
    cameras: camerasOnRoute,
    events: eventsOnRoute,
    metrics: {
      avgRating:
        ratedDistanceKm > 0 ? Math.round((weightedRating / ratedDistanceKm) * 100) / 100 : 0,
      penaltyDuration,
      ratedDistanceKm,
      totalDistanceKm,
      coverage: totalDistanceKm > 0 ? ratedDistanceKm / totalDistanceKm : 0,
      matchedRoads: Array.from(matched.values()).sort((a, b) => b.rating - a.rating),
    },
  };
}

/**
 * Повний цикл: OSRM → оцінка перетинів із roads.geojson → камери на маршруті →
 * альтернативи з метриками.
 */
export async function buildRouteAlternatives(
  origin: MapPoint,
  destination: MapPoint,
  roads: RoadFeature[],
  cameras: CameraFeature[] = [],
  events: RoadEvent[] = [],
  signal?: AbortSignal,
): Promise<RouteAlternative[]> {
  const rawRoutes = await fetchOsrmRoutes(origin, destination, signal);

  if (signal?.aborted) {
    throw new DOMException('Запит скасовано', 'AbortError');
  }

  const preparedRoads = prepareRoads(roads);
  const index = buildRoadIndex(preparedRoads);

  return rawRoutes.map((route, routeIndex) =>
    evaluateRoute(route, index, `route-${routeIndex}`, cameras, events),
  );
}

/**
 * Перераховує метрики вже побудованих маршрутів за оновленими оцінками доріг,
 * не роблячи повторний запит до OSRM. Використовується після завантаження
 * рейтингів із Supabase та після кожного нового відгуку.
 */
export function recalculateRouteMetrics(
  routes: RouteAlternative[],
  roads: RoadFeature[],
  cameras: CameraFeature[] = [],
  events: RoadEvent[] = [],
): RouteAlternative[] {
  if (routes.length === 0) return routes;

  const preparedRoads = prepareRoads(roads);
  if (preparedRoads.length === 0) return routes;

  const index = buildRoadIndex(preparedRoads);

  return routes.map((route) =>
    evaluateRoute(
      {
        geometry: {
          type: 'LineString',
          coordinates: route.geometry.coordinates as LngLatTuple[],
        },
        duration: route.duration,
        distance: route.distance,
      },
      index,
      route.id,
      cameras,
      events,
    ),
  );
}

/**
 * Вибирає маршрут відповідно до режиму:
 * «Швидкий» — мінімальний реальний час, «Комфорт» — мінімальний штрафний час.
 */
export function pickBestRoute(
  routes: RouteAlternative[],
  mode: RouteMode,
): RouteAlternative | null {
  if (routes.length === 0) return null;

  return routes.reduce((best, route) => {
    const value = mode === 'fast' ? route.duration : route.metrics.penaltyDuration;
    const bestValue = mode === 'fast' ? best.duration : best.metrics.penaltyDuration;
    return value < bestValue ? route : best;
  });
}

/** Форматує тривалість у секундах українською: «45 хв», «2 год 15 хв». */
export function formatDuration(seconds: number): string {
  if (!Number.isFinite(seconds) || seconds < 0) return '—';

  const totalMinutes = Math.max(1, Math.round(seconds / 60));
  if (totalMinutes < 60) return `${totalMinutes} хв`;

  const hours = Math.floor(totalMinutes / 60);
  const minutes = totalMinutes % 60;

  if (hours >= 24) {
    const days = Math.floor(hours / 24);
    const restHours = hours % 24;
    return restHours > 0 ? `${days} дн ${restHours} год` : `${days} дн`;
  }

  return minutes > 0 ? `${hours} год ${minutes} хв` : `${hours} год`;
}

/** Форматує відстань у метрах українською: «850 м», «12,4 км», «612 км». */
export function formatDistance(meters: number): string {
  if (!Number.isFinite(meters) || meters < 0) return '—';
  if (meters < 1000) return `${Math.round(meters)} м`;

  const km = meters / 1000;
  if (km >= 100) return `${Math.round(km)} км`;
  return `${km.toFixed(1).replace('.', ',')} км`;
}
