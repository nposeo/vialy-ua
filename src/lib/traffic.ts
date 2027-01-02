import type { Feature, FeatureCollection, LineString } from 'geojson';
import { isRoadEventActive, type RoadEvent } from '../types/event.ts';
import type { RoadClass, RoadFeature } from '../types/road.ts';
import {
  TRAFFIC_COLORS,
  TRAFFIC_REPORT_TTL_MINUTES,
  isTrafficLevel,
  isTrafficReportActive,
  type TrafficLevel,
  type TrafficReport,
} from '../types/traffic.ts';

export { TRAFFIC_COLORS, TRAFFIC_REPORT_TTL_MINUTES };

/** Назва шару в тайлах TomTom Orbis Traffic Flow API v2. */
export const TOMTOM_TRAFFIC_SOURCE_LAYER = 'Traffic flow';
export const TOMTOM_TRAFFIC_BASE_URL =
  'https://api.tomtom.com/maps/orbis/traffic/flow/vector/tile';

/** Радіус пошуку дороги під подією/позначкою водія, метри. */
export const TRAFFIC_EVENT_RADIUS_METERS = 300;
export const TRAFFIC_REPORT_RADIUS_METERS = 300;

/** Дороги, які показуємо зеленими у локальному режимі навіть без подій. */
export const TRAFFIC_BASELINE_ROAD_CLASSES: readonly RoadClass[] = ['M', 'H', 'P'];

const TRAFFIC_LEVEL_RANK: Record<TrafficLevel, number> = {
  free: 0,
  slow: 1,
  jam: 2,
};

const MAX_TRAFFIC_ROAD_ID_LENGTH = 64;

/**
 * Значення з тега `relative_speed` (0..1) у тайлах TomTom Orbis Traffic Flow.
 * Нижче 0.4 — затор, 0.4–0.7 — тягнучка, вище 0.7 — вільний рух.
 */
export const TOMTOM_SLOW_SPEED_THRESHOLD = 0.4;
export const TOMTOM_FREE_SPEED_THRESHOLD = 0.7;

export interface TrafficReportRow {
  id?: unknown;
  level?: unknown;
  lat?: unknown;
  lng?: unknown;
  roadId?: unknown;
  road_id?: unknown;
  createdAt?: unknown;
  created_at?: unknown;
  expiresAt?: unknown;
  expires_at?: unknown;
  deviceId?: unknown;
  device_id?: unknown;
}

function readStringField(value: unknown): string {
  return typeof value === 'string' ? value.trim() : '';
}

/**
 * Нормалізує рядок таблиці public.traffic_reports (snake_case) або
 * JSON-відповідь клієнтського сервісу (camelCase) у TrafficReport.
 */
export function mapTrafficReport(row: TrafficReportRow | null | undefined): TrafficReport | null {
  if (!row || typeof row !== 'object' || Array.isArray(row)) return null;
  if (!isTrafficLevel(row.level)) return null;

  const id = Number(row.id);
  const lat = Number(row.lat);
  const lng = Number(row.lng);
  if (!Number.isFinite(id) || !Number.isFinite(lat) || !Number.isFinite(lng)) return null;
  if (lat < 40 || lat > 56 || lng < 18 || lng > 45) return null;

  const createdAt = readStringField(row.createdAt) || readStringField(row.created_at);
  const expiresAt = readStringField(row.expiresAt) || readStringField(row.expires_at);
  if (!createdAt || !expiresAt) return null;
  if (!Number.isFinite(new Date(createdAt).getTime())) return null;
  if (!Number.isFinite(new Date(expiresAt).getTime())) return null;

  const roadId = readStringField(row.roadId) || readStringField(row.road_id) || null;
  const deviceId = readStringField(row.deviceId) || readStringField(row.device_id) || null;

  return {
    id,
    level: row.level,
    lat,
    lng,
    roadId,
    createdAt,
    expiresAt,
    deviceId,
  };
}

/** Псевдонім для серверного API-маршруту /api/traffic. */
export const mapTrafficReportRow = mapTrafficReport;

export interface TrafficCreatePayload {
  level: TrafficLevel;
  lat: number;
  lng: number;
  roadId: string | null;
}

export type TrafficCreateParseResult =
  | { ok: true; value: TrafficCreatePayload }
  | { ok: false; error: string; status: number };

/** Перевіряє тіло POST /api/traffic. */
export function parseTrafficCreateBody(body: unknown): TrafficCreateParseResult {
  if (!body || typeof body !== 'object' || Array.isArray(body)) {
    return { ok: false, error: 'Некоректний формат запиту.', status: 400 };
  }

  const record = body as Record<string, unknown>;
  if (!isTrafficLevel(record.level)) {
    return { ok: false, error: 'Невідомий рівень трафіку.', status: 400 };
  }

  const lat = Number(record.lat);
  const lng = Number(record.lng);
  if (
    !Number.isFinite(lat) ||
    !Number.isFinite(lng) ||
    lat < 40 ||
    lat > 56 ||
    lng < 18 ||
    lng > 45
  ) {
    return { ok: false, error: 'Некоректні координати позначки трафіку.', status: 400 };
  }

  const rawRoadId =
    typeof record.roadId === 'string'
      ? record.roadId
      : typeof record.road_id === 'string'
        ? record.road_id
        : '';
  const trimmedRoadId = rawRoadId.trim();
  const roadId = trimmedRoadId
    ? trimmedRoadId.slice(0, MAX_TRAFFIC_ROAD_ID_LENGTH)
    : null;

  return { ok: true, value: { level: record.level, lat, lng, roadId } };
}

/**
 * URL шаблону векторних тайлів TomTom Orbis Traffic Flow (API v2).
 * Повертає null, якщо ключ не задано — тоді карта працює з локальним шаром.
 */
export function buildTomTomTrafficTileUrl(apiKey: string): string | null {
  const key = apiKey.trim();
  if (!key) return null;
  return `${TOMTOM_TRAFFIC_BASE_URL}/{z}/{x}/{y}?apiVersion=2&key=${encodeURIComponent(key)}`;
}

/** Рівень трафіку, який випливає з активної події на дорозі. */
export function getRoadEventTrafficLevel(type: RoadEvent['type']): TrafficLevel | null {
  if (type === 'accident') return 'jam';
  if (type === 'repair') return 'slow';
  return null;
}

export interface NearestRoadMatch {
  road: RoadFeature;
  roadId: string;
  distanceMeters: number;
}

/**
 * Знаходить найближчу дорогу з roads.geojson у межах maxDistanceMeters.
 * Відстань рахується до найближчої точки сегмента полілінії (локальна
 * рівнокутна проєкція — достатньо точно для радіусів у кілька сотень метрів).
 */
export function findNearestRoad(
  roads: readonly RoadFeature[] | null | undefined,
  lat: number,
  lng: number,
  maxDistanceMeters: number = TRAFFIC_EVENT_RADIUS_METERS,
): NearestRoadMatch | null {
  if (!roads || roads.length === 0) return null;
  if (!Number.isFinite(lat) || !Number.isFinite(lng)) return null;
  if (!Number.isFinite(maxDistanceMeters) || maxDistanceMeters <= 0) return null;

  const metersPerDegLat = 111_320;
  const metersPerDegLng = 111_320 * Math.max(0.01, Math.abs(Math.cos((lat * Math.PI) / 180)));
  const maxDLat = maxDistanceMeters / metersPerDegLat;
  const maxDLng = maxDistanceMeters / metersPerDegLng;
  let best: NearestRoadMatch | null = null;
  let bestDistanceSq = maxDistanceMeters * maxDistanceMeters;

  for (const road of roads) {
    const coordinates = road?.geometry?.coordinates;
    if (!Array.isArray(coordinates) || coordinates.length < 2) continue;
    const roadId =
      typeof road.properties?.id === 'string' && road.properties.id.trim()
        ? road.properties.id
        : typeof road.id === 'string'
          ? road.id
          : '';
    if (!roadId) continue;

    for (let index = 0; index < coordinates.length - 1; index += 1) {
      const a = coordinates[index];
      const b = coordinates[index + 1];
      if (!a || !b) continue;
      const aLng = Number(a[0]);
      const aLat = Number(a[1]);
      const bLng = Number(b[0]);
      const bLat = Number(b[1]);
      if (
        !Number.isFinite(aLng) ||
        !Number.isFinite(aLat) ||
        !Number.isFinite(bLng) ||
        !Number.isFinite(bLat)
      ) {
        continue;
      }

      if (
        Math.max(aLng, bLng) < lng - maxDLng ||
        Math.min(aLng, bLng) > lng + maxDLng ||
        Math.max(aLat, bLat) < lat - maxDLat ||
        Math.min(aLat, bLat) > lat + maxDLat
      ) {
        continue;
      }

      const ax = (aLng - lng) * metersPerDegLng;
      const ay = (aLat - lat) * metersPerDegLat;
      const bx = (bLng - lng) * metersPerDegLng;
      const by = (bLat - lat) * metersPerDegLat;
      const dx = bx - ax;
      const dy = by - ay;
      const lengthSq = dx * dx + dy * dy;
      const rawT = lengthSq > 0 ? -(ax * dx + ay * dy) / lengthSq : 0;
      const t = Math.max(0, Math.min(1, rawT));
      const px = ax + t * dx;
      const py = ay + t * dy;
      const distanceSq = px * px + py * py;

      if (distanceSq <= bestDistanceSq) {
        bestDistanceSq = distanceSq;
        best = { road, roadId, distanceMeters: Math.sqrt(distanceSq) };
      }
    }
  }

  return best;
}

export type LocalTrafficSource = 'baseline' | 'event' | 'report';

export interface LocalTrafficFeatureProperties {
  id: string;
  level: TrafficLevel;
  roadClass: RoadClass | '';
  source: LocalTrafficSource;
}

export type LocalTrafficCollection = FeatureCollection<
  LineString,
  LocalTrafficFeatureProperties
>;

export interface BuildLocalTrafficOptions {
  /** Показувати головні дороги (M/H/P) зеленими навіть без подій і позначок. */
  includeBaseline?: boolean;
  /** Враховувати активні ДТП/ремонти з road_events. */
  includeEvents?: boolean;
  nowMs?: number;
}

interface TrafficSignal {
  level: TrafficLevel;
  atMs: number;
  source: 'event' | 'report';
}

function parseTimestamp(value: string): number {
  const ms = new Date(value).getTime();
  return Number.isFinite(ms) ? ms : 0;
}

/** Свіжіша подія/позначка перекриває старішу; за однакового часу перемагає важчий рівень. */
function isDominantSignal(candidate: TrafficSignal, existing: TrafficSignal): boolean {
  if (candidate.atMs !== existing.atMs) return candidate.atMs > existing.atMs;
  return TRAFFIC_LEVEL_RANK[candidate.level] > TRAFFIC_LEVEL_RANK[existing.level];
}

/**
 * Будує локальний шар трафіку з roads.geojson, активних подій (ДТП/ремонти)
 * та позначок водіїв. У режимі TomTom (includeBaseline=false, includeEvents=false)
 * повертає лише позначки водіїв, щоб накласти їх поверх тайлів.
 */
export function buildLocalTrafficData(
  roads: readonly RoadFeature[] | null | undefined,
  events: readonly RoadEvent[] = [],
  reports: readonly TrafficReport[] = [],
  options: BuildLocalTrafficOptions = {},
): LocalTrafficCollection {
  const features: Feature<LineString, LocalTrafficFeatureProperties>[] = [];
  if (!roads || roads.length === 0) {
    return { type: 'FeatureCollection', features };
  }

  const includeBaseline = options.includeBaseline ?? true;
  const includeEvents = options.includeEvents ?? true;
  const nowMs = options.nowMs ?? Date.now();

  const roadById = new Map<string, RoadFeature>();
  for (const road of roads) {
    const id = road?.properties?.id;
    if (typeof id === 'string' && id) roadById.set(id, road);
  }

  const signals = new Map<string, TrafficSignal>();
  const applySignal = (roadId: string, signal: TrafficSignal): void => {
    if (!roadId) return;
    const existing = signals.get(roadId);
    if (!existing || isDominantSignal(signal, existing)) {
      signals.set(roadId, signal);
    }
  };

  if (includeEvents) {
    for (const event of events) {
      const level = getRoadEventTrafficLevel(event.type);
      if (!level) continue;
      if (!isRoadEventActive(event, nowMs)) continue;

      const match = findNearestRoad(roads, event.lat, event.lng, TRAFFIC_EVENT_RADIUS_METERS);
      if (!match) continue;
      applySignal(match.roadId, {
        level,
        atMs: parseTimestamp(event.createdAt),
        source: 'event',
      });
    }
  }

  for (const report of reports) {
    if (!isTrafficReportActive(report, nowMs)) continue;

    let roadId: string | null =
      report.roadId && roadById.has(report.roadId) ? report.roadId : null;
    if (!roadId) {
      const match = findNearestRoad(roads, report.lat, report.lng, TRAFFIC_REPORT_RADIUS_METERS);
      roadId = match?.roadId ?? null;
    }
    if (!roadId) continue;

    applySignal(roadId, {
      level: report.level,
      atMs: parseTimestamp(report.createdAt),
      source: 'report',
    });
  }

  const baselineClasses = new Set<RoadClass>(TRAFFIC_BASELINE_ROAD_CLASSES);
  for (const road of roads) {
    const id = road?.properties?.id;
    if (typeof id !== 'string' || !id) continue;

    const signal = signals.get(id);
    const roadClass = road.properties.roadClass;
    const isBaselineRoad =
      includeBaseline && roadClass !== undefined && baselineClasses.has(roadClass);
    if (!signal && !isBaselineRoad) continue;

    const coordinates = road.geometry?.coordinates;
    if (!Array.isArray(coordinates) || coordinates.length < 2) continue;

    features.push({
      type: 'Feature',
      id,
      properties: {
        id,
        level: signal?.level ?? 'free',
        roadClass: roadClass ?? '',
        source: signal?.source ?? 'baseline',
      },
      geometry: road.geometry,
    });
  }

  return { type: 'FeatureCollection', features };
}
