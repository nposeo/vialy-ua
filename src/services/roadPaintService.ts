/**
 * Етап 15: режим «Оцінити відрізок» — спільна логіка для карти, UI, API та тестів.
 *
 * Чисті функції не залежать від React і браузерних API: їх використовують
 * MapCanvas, серверний маршрут /api/reports/batch та node-тести.
 */

import {
  bbox,
  booleanIntersects,
  lineString,
  point,
  pointToLineDistance,
  simplify,
} from '@turf/turf';
import type { Feature, LineString } from 'geojson';
import type { DriverProfile } from '../types/gamification';
import type { LngLatTuple, MapPoint, RoadFeature } from '../types/road';

/** Радіус пошуку ділянок уздовж маршруту «точка А → точка Б», метри. */
export const PAINT_ROUTE_CORRIDOR_METERS = 40;
/** Максимум ділянок в одній пакетній оцінці (обмеження для API і БД). */
export const MAX_PAINT_ROAD_IDS = 50;
/** Допуск спрощення лінії маршруту перед пошуком ділянок (градуси, ~30 м). */
export const PAINT_ROUTE_SIMPLIFY_TOLERANCE = 0.0003;
/** Бонусні бали за кожну оцінену ділянку відрізка. */
export const PAINT_POINTS_PER_SEGMENT = 5;
/** Верхня межа бонусу за один пакет, щоб не фармити бали. */
export const PAINT_MAX_BONUS_POINTS = 50;

export const PAINT_SELECTION_MODES = ['route', 'brush'] as const;
export type PaintSelectionMode = (typeof PAINT_SELECTION_MODES)[number];

export type PaintStatusId = 'good' | 'fair' | 'poor';

export interface PaintStatusOption {
  id: PaintStatusId;
  /** Підпис кнопки статусу в панелі режиму. */
  label: string;
  /** Значення, яке зберігається в road_ratings / road_reports. */
  rating: number;
  color: string;
  emoji: string;
}

export const PAINT_STATUSES: readonly PaintStatusOption[] = [
  {
    id: 'good',
    label: 'Гарна дорога',
    rating: 4.5,
    color: '#22c55e',
    emoji: '🟢',
  },
  {
    id: 'fair',
    label: 'Є ями / Середня',
    rating: 3.0,
    color: '#eab308',
    emoji: '🟡',
  },
  {
    id: 'poor',
    label: 'Розбита / Ями',
    rating: 1.5,
    color: '#ef4444',
    emoji: '🔴',
  },
] as const;

export const DEFAULT_PAINT_STATUS_ID: PaintStatusId = 'good';

const PAINT_RATING_TOLERANCE = 0.001;
const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value);
}

function toNonNegativeInt(value: unknown): number {
  const parsed = Number(value);
  return Number.isFinite(parsed) && parsed > 0 ? Math.floor(parsed) : 0;
}

function clampRating(value: number): number {
  if (!Number.isFinite(value)) return 0;
  return Math.min(5, Math.max(0, value));
}

export function getPaintStatus(id: PaintStatusId): PaintStatusOption {
  return PAINT_STATUSES.find((status) => status.id === id) ?? PAINT_STATUSES[0];
}

export function isPaintRating(value: unknown): value is number {
  return (
    typeof value === 'number' &&
    Number.isFinite(value) &&
    PAINT_STATUSES.some((status) => Math.abs(status.rating - value) <= PAINT_RATING_TOLERANCE)
  );
}

/** Повертає статус за рейтингом (4.5 / 3.0 / 1.5) або null для інших значень. */
export function getPaintStatusByRating(rating: number): PaintStatusOption | null {
  if (!Number.isFinite(rating)) return null;
  return (
    PAINT_STATUSES.find(
      (status) => Math.abs(status.rating - rating) <= PAINT_RATING_TOLERANCE,
    ) ?? null
  );
}

/** Бонус гейміфікації за пакетну оцінку: 5 балів за ділянку, не більше 50. */
export function calculatePaintBonusPoints(segmentsCount: number): number {
  const count = Number.isFinite(segmentsCount) ? Math.max(0, Math.floor(segmentsCount)) : 0;
  return Math.min(count * PAINT_POINTS_PER_SEGMENT, PAINT_MAX_BONUS_POINTS);
}

export interface PaintHintInput {
  selectionMode: PaintSelectionMode;
  selectedCount: number;
  hasStartPoint: boolean;
  isRouting: boolean;
}

/** Підказка поточного кроку в нижній панелі режиму «Закрасити ділянку». */
export function getPaintHint(input: PaintHintInput): string {
  const { selectionMode, selectedCount, hasStartPoint, isRouting } = input;

  if (selectionMode === 'brush') {
    return selectedCount > 0
      ? `Зафарбовано ділянок: ${selectedCount}. Ведіть далі або натисніть «Зберегти».`
      : 'Затисніть палець або мишку й ведіть уздовж дороги';
  }

  if (isRouting) {
    return 'Будуємо маршрут і шукаємо ділянки вздовж нього…';
  }

  if (hasStartPoint) {
    return 'Тепер тисніть на кінець ділянки';
  }

  if (selectedCount > 0) {
    return `Виділено ділянок: ${selectedCount}. Натисніть «Зберегти» або тисніть нову точку А.`;
  }

  return 'Тисніть на початок ділянки на дорозі';
}

export function formatPaintSaveLabel(selectedCount: number): string {
  return `Зберегти для ${selectedCount} ділянок`;
}

export function formatPaintSuccessNotice(segmentsCount: number): string {
  return `✅ Дякуємо! Оновлено стан ${segmentsCount} ділянок дороги`;
}

function normalizeRouteLine(
  route: LineString | readonly LngLatTuple[],
): Feature<LineString> | null {
  const rawCoordinates: readonly LngLatTuple[] = Array.isArray(route)
    ? route
    : 'coordinates' in route
      ? route.coordinates
      : [];
  if (!Array.isArray(rawCoordinates) || rawCoordinates.length < 2) return null;

  const coordinates: LngLatTuple[] = [];
  for (const pair of rawCoordinates) {
    if (!Array.isArray(pair) || pair.length < 2) return null;
    const lng = Number(pair[0]);
    const lat = Number(pair[1]);
    if (
      !Number.isFinite(lng) ||
      !Number.isFinite(lat) ||
      lng < -180 ||
      lng > 180 ||
      lat < -90 ||
      lat > 90
    ) {
      return null;
    }
    coordinates.push([lng, lat]);
  }

  if (coordinates.length < 2) return null;
  return lineString(coordinates);
}

/** Рівномірно проріджує довгу геометрію маршруту, щоб не гальмувати UI. */
function sampleCoordinates(coordinates: readonly LngLatTuple[], maxPoints = 600): LngLatTuple[] {
  if (coordinates.length <= maxPoints) return [...coordinates];
  const step = Math.ceil(coordinates.length / maxPoints);
  const sampled: LngLatTuple[] = [];
  for (let index = 0; index < coordinates.length; index += step) {
    sampled.push(coordinates[index]);
  }
  const last = coordinates[coordinates.length - 1];
  if (sampled[sampled.length - 1] !== last) sampled.push(last);
  return sampled;
}

function isCoordinateNearLine(
  coordinate: LngLatTuple,
  line: Feature<LineString>,
  maxMeters: number,
): boolean {
  const distance = pointToLineDistance(point(coordinate), line, { units: 'meters' });
  return Number.isFinite(distance) && distance <= maxMeters;
}

/**
 * Знаходить унікальні id ділянок roads.geojson, які перетинають маршрут
 * або лежать у коридорі до 40 м від нього (включно з дорогами без номера).
 */
export function findPaintSegmentsAlongRoute(
  route: LineString | readonly LngLatTuple[],
  roads: readonly RoadFeature[],
  maxMeters: number = PAINT_ROUTE_CORRIDOR_METERS,
): string[] {
  let routeLine = normalizeRouteLine(route);
  if (!routeLine || !Number.isFinite(maxMeters) || maxMeters < 0) return [];

  // Спрощуємо лінію маршруту (turf.simplify), щоб не гальмувати пошук на довгих перегонах.
  if (routeLine.geometry.coordinates.length > 2) {
    try {
      const simplified = simplify(routeLine, {
        tolerance: PAINT_ROUTE_SIMPLIFY_TOLERANCE,
        highQuality: false,
      });
      const simplifiedLine = normalizeRouteLine(simplified.geometry);
      if (simplifiedLine) routeLine = simplifiedLine;
    } catch {
      // Якщо спрощення не вдалося, працюємо з вихідною геометрією.
    }
  }

  const routeCoords = routeLine.geometry.coordinates as LngLatTuple[];
  const sampledRouteCoords = sampleCoordinates(routeCoords);
  const [minLng, minLat, maxLng, maxLat] = bbox(routeLine);
  const midLat = (minLat + maxLat) / 2;
  const latPadding = maxMeters / 110_000 + 0.0005;
  const lngPadding =
    maxMeters / (111_000 * Math.max(0.2, Math.cos((midLat * Math.PI) / 180))) + 0.0005;
  const corridorMinLng = minLng - lngPadding;
  const corridorMaxLng = maxLng + lngPadding;
  const corridorMinLat = minLat - latPadding;
  const corridorMaxLat = maxLat + latPadding;

  const selected: string[] = [];
  const seen = new Set<string>();

  for (const road of roads) {
    const id = typeof road?.properties?.id === 'string' ? road.properties.id.trim() : '';
    const rawCoordinates = road?.geometry?.coordinates;
    if (!id || id.length > 64 || seen.has(id)) continue;
    if (!Array.isArray(rawCoordinates) || rawCoordinates.length < 2) continue;

    let roadMinLng = Infinity;
    let roadMaxLng = -Infinity;
    let roadMinLat = Infinity;
    let roadMaxLat = -Infinity;
    const roadCoords: LngLatTuple[] = [];
    let valid = true;

    for (const pair of rawCoordinates) {
      if (!Array.isArray(pair) || pair.length < 2) {
        valid = false;
        break;
      }
      const lng = Number(pair[0]);
      const lat = Number(pair[1]);
      if (!Number.isFinite(lng) || !Number.isFinite(lat)) {
        valid = false;
        break;
      }
      roadMinLng = Math.min(roadMinLng, lng);
      roadMaxLng = Math.max(roadMaxLng, lng);
      roadMinLat = Math.min(roadMinLat, lat);
      roadMaxLat = Math.max(roadMaxLat, lat);
      roadCoords.push([lng, lat]);
    }
    if (!valid) continue;

    if (
      roadMaxLng < corridorMinLng ||
      roadMinLng > corridorMaxLng ||
      roadMaxLat < corridorMinLat ||
      roadMinLat > corridorMaxLat
    ) {
      continue;
    }

    try {
      // Перетин ловить дороги, що проходять навскіс без близьких вершин.
      if (booleanIntersects(routeLine, road)) {
        seen.add(id);
        selected.push(id);
        continue;
      }

      // Мінімальна відстань між двома ламаними досягається на вершині хоча б
      // однієї з них (або на перетині), тому перевіряємо вершини в обидва боки.
      const roadNearRoute = roadCoords.some((coordinate) =>
        isCoordinateNearLine(coordinate, routeLine, maxMeters),
      );
      if (roadNearRoute) {
        seen.add(id);
        selected.push(id);
        continue;
      }

      const routeNearRoad = sampledRouteCoords.some((coordinate) =>
        isCoordinateNearLine(coordinate, road, maxMeters),
      );
      if (routeNearRoad) {
        seen.add(id);
        selected.push(id);
      }
    } catch {
      // Некоректна геометрія окремої ділянки не повинна зривати весь вибір.
    }
  }

  return selected;
}

/** Витягує унікальні id доріг із результату map.queryRenderedFeatures. */
export function collectPaintIdsFromFeatures(features: readonly unknown[]): string[] {
  const ids: string[] = [];
  const seen = new Set<string>();

  for (const raw of features) {
    if (!isRecord(raw)) continue;
    const properties = isRecord(raw.properties) ? raw.properties : null;
    const value = properties?.id ?? raw.id;
    if (typeof value !== 'string') continue;
    const id = value.trim();
    if (!id || id.length > 64 || seen.has(id)) continue;
    seen.add(id);
    ids.push(id);
  }

  return ids;
}

/** Розбирає відповідь OSRM-проксі /api/route у GeoJSON LineString. */
export function parsePaintRouteGeometryResponse(data: unknown): LineString | null {
  if (!isRecord(data) || !Array.isArray(data.routes) || data.routes.length === 0) {
    return null;
  }

  const firstRoute = data.routes[0];
  if (!isRecord(firstRoute) || !isRecord(firstRoute.geometry)) return null;
  const geometry = firstRoute.geometry;
  if (geometry.type !== 'LineString' || !Array.isArray(geometry.coordinates)) return null;

  const line = normalizeRouteLine({
    type: 'LineString',
    coordinates: geometry.coordinates as LngLatTuple[],
  });
  return line ? line.geometry : null;
}

export interface ParsedPaintBatchPayload {
  roadIds: string[];
  rating: number;
  deviceId: string;
}

export type ParsePaintBatchResult =
  | { ok: true; payload: ParsedPaintBatchPayload }
  | { ok: false; error: string };

/** Серверна валідація тіла POST /api/reports/batch. */
export function parsePaintBatchPayload(body: unknown): ParsePaintBatchResult {
  if (!isRecord(body)) {
    return { ok: false, error: 'Некоректний формат запиту.' };
  }

  if (!Array.isArray(body.roadIds) || body.roadIds.length === 0) {
    return { ok: false, error: 'Виділіть хоча б одну ділянку дороги.' };
  }
  if (body.roadIds.length > MAX_PAINT_ROAD_IDS) {
    return {
      ok: false,
      error: `Забагато ділянок в одній оцінці (максимум ${MAX_PAINT_ROAD_IDS}).`,
    };
  }

  const roadIds: string[] = [];
  const seen = new Set<string>();
  for (const rawId of body.roadIds) {
    const roadId = typeof rawId === 'string' ? rawId.trim() : '';
    if (!roadId || roadId.length > 64) {
      return { ok: false, error: 'Некоректний ідентифікатор ділянки.' };
    }
    if (!seen.has(roadId)) {
      seen.add(roadId);
      roadIds.push(roadId);
    }
  }

  const rating = Number(body.rating);
  const status = getPaintStatusByRating(rating);
  if (!status) {
    return { ok: false, error: 'Некоректна оцінка відрізка.' };
  }

  const rawDeviceId = body.deviceId !== undefined ? body.deviceId : body.device_id;
  const deviceId =
    typeof rawDeviceId === 'string' ? rawDeviceId.trim().toLowerCase() : '';
  if (!UUID_PATTERN.test(deviceId)) {
    return { ok: false, error: 'Некоректний ідентифікатор пристрою.' };
  }

  return {
    ok: true,
    payload: {
      roadIds,
      rating: status.rating,
      deviceId,
    },
  };
}

export interface SubmittedPaintSegment {
  roadId: string;
  rating: number;
  reportsCount: number;
  reportId: number | null;
}

export interface SubmitRoadPaintResult {
  segments: SubmittedPaintSegment[];
  driver: DriverProfile | null;
  pointsAwarded: number;
}

function mapDriverProfileRow(row: unknown, fallbackDeviceId: string): DriverProfile | null {
  if (!isRecord(row)) return null;
  return {
    deviceId:
      typeof row.device_id === 'string' && row.device_id.trim()
        ? row.device_id.trim()
        : fallbackDeviceId,
    nickname:
      typeof row.nickname === 'string' && row.nickname.trim()
        ? row.nickname.trim()
        : 'Анонімний водій',
    points: toNonNegativeInt(row.points),
    weeklyPoints: toNonNegativeInt(row.weekly_points),
    reportsCount: toNonNegativeInt(row.reports_count),
    helpfulVotes: toNonNegativeInt(row.helpful_votes),
  };
}

/** Розбирає відповідь RPC submit_road_paint у клієнтський результат. */
export function parseSubmitRoadPaintResult(
  data: unknown,
  deviceId: string,
): SubmitRoadPaintResult {
  const row = Array.isArray(data) ? data[0] : data;
  const invalid = (): never => {
    throw new Error('База даних повернула некоректну відповідь. Спробуйте ще раз.');
  };

  if (!isRecord(row) || !Array.isArray(row.segments) || row.segments.length === 0) {
    return invalid();
  }

  const segments: SubmittedPaintSegment[] = [];
  for (const rawSegment of row.segments) {
    if (!isRecord(rawSegment)) return invalid();
    const roadId =
      typeof rawSegment.roadId === 'string' ? rawSegment.roadId.trim() : '';
    const rating = Number(rawSegment.rating);
    if (!roadId || roadId.length > 64 || !Number.isFinite(rating)) return invalid();
    const reportIdRaw = Number(rawSegment.reportId);
    segments.push({
      roadId,
      rating: clampRating(rating),
      reportsCount: toNonNegativeInt(rawSegment.reportsCount),
      reportId:
        Number.isFinite(reportIdRaw) && reportIdRaw > 0 ? Math.floor(reportIdRaw) : null,
    });
  }

  return {
    segments,
    driver: mapDriverProfileRow(row.driver, deviceId),
    pointsAwarded: toNonNegativeInt(row.points_awarded),
  };
}

export interface SubmitRoadPaintInput {
  roadIds: readonly string[];
  rating: number;
  deviceId: string;
  websiteUrl?: string;
}

const REQUEST_TIMEOUT_MS = 15_000;

function isAbortError(error: unknown): boolean {
  return error instanceof DOMException && error.name === 'AbortError';
}

/** Запитує точну геометрію дороги між точками А і Б через проксі /api/route. */
export async function fetchPaintRouteGeometry(
  start: MapPoint,
  end: MapPoint,
): Promise<LineString> {
  const params = new URLSearchParams({
    lon1: String(start.lng),
    lat1: String(start.lat),
    lon2: String(end.lng),
    lat2: String(end.lat),
  });

  let response: Response;
  try {
    response = await fetch(`/api/route?${params.toString()}`, {
      signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
    });
  } catch (error) {
    if (isAbortError(error)) {
      throw new Error('Сервіс маршрутизації не відповів. Спробуйте ще раз.');
    }
    throw new Error('Не вдалося побудувати маршрут. Перевірте з’єднання та спробуйте ще раз.');
  }

  const payload: unknown = await response.json().catch(() => null);
  if (!response.ok) {
    const message =
      isRecord(payload) && typeof payload.message === 'string' && payload.message.trim()
        ? payload.message
        : 'Не вдалося побудувати маршрут. Спробуйте ще раз.';
    throw new Error(message);
  }

  const geometry = parsePaintRouteGeometryResponse(payload);
  if (!geometry) {
    throw new Error('Сервіс маршрутизації повернув некоректну відповідь. Спробуйте ще раз.');
  }
  return geometry;
}

/** Надсилає пакетну оцінку виділених ділянок на /api/reports/batch. */
export async function submitRoadPaint(
  input: SubmitRoadPaintInput,
): Promise<SubmitRoadPaintResult> {
  let response: Response;
  try {
    response = await fetch('/api/reports/batch', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        roadIds: Array.from(new Set(input.roadIds)),
        rating: getPaintStatusByRating(input.rating)?.rating ?? input.rating,
        deviceId: input.deviceId,
        website_url: input.websiteUrl ?? '',
      }),
      signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
    });
  } catch (error) {
    if (isAbortError(error)) {
      throw new Error('Сервер не відповів. Спробуйте зберегти оцінку ще раз.');
    }
    throw new Error('Не вдалося зберегти оцінку. Перевірте з’єднання та спробуйте ще раз.');
  }

  const payload: unknown = await response.json().catch(() => null);
  if (!response.ok) {
    const message =
      isRecord(payload) && typeof payload.error === 'string' && payload.error.trim()
        ? payload.error
        : 'Не вдалося зберегти оцінку. Спробуйте ще раз.';
    throw new Error(message);
  }

  return parseSubmitRoadPaintResult(payload, input.deviceId);
}
