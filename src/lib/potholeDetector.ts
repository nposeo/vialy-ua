/**
 * Чисті хелпери режиму «Детектор ям» (етап 11).
 *
 * Тут немає залежностей від React чи браузерного API: сенсорний хук,
 * серверний API та юніт-тести використовують спільну логіку.
 */

import { nearestPointOnLine, pointToLineDistance } from '@turf/turf';
import type { RoadFeature } from '../types/road';

/** Мінімальна швидкість, за якої удар вважається дорожнім (10 м/с ≈ 36 км/год). */
export const SPEED_GATE_MPS = 10;
/** Анти-дребезг: не фіксуємо новий удар протягом 3 секунд після попереднього. */
export const IMPACT_COOLDOWN_MS = 3000;
/** Радіус прив'язки точки удару/треку до лінії дороги. */
export const ROAD_MATCH_RADIUS_METERS = 100;
/** Тег автоматичного відгуку детектора. */
export const AUTO_DETECTOR_TAG = 'Ями (авто-детектор)';
/** Бонус водію за публікацію звіту поїздки. */
export const DRIVE_SESSION_BONUS_POINTS = 30;
/** Максимум маркерів найсильніших вибоїн за одну поїздку. */
export const MAX_POTHOLE_MARKERS = 5;
/** Мінімальна відстань між GPS-точками треку, щоб рахувати її як рух. */
const MIN_TRACK_STEP_METERS = 2;

export const DETECTOR_SENSITIVITY_LEVELS = ['low', 'medium', 'high'] as const;
export type DetectorSensitivity = (typeof DETECTOR_SENSITIVITY_LEVELS)[number];

export type ImpactSeverity = 'low' | 'medium' | 'high';

export interface DetectorSensitivityMeta {
  label: string;
  /** Нижня межа середньої тряски (попередження). */
  mediumThreshold: number;
  /** Нижня межа сильного удару (фіксуємо яму). */
  highThreshold: number;
}

export const SENSITIVITY_META: Record<DetectorSensitivity, DetectorSensitivityMeta> = {
  low: { label: 'Низька', mediumThreshold: 16, highThreshold: 32 },
  medium: { label: 'Середня', mediumThreshold: 10, highThreshold: 22 },
  high: { label: 'Висока', mediumThreshold: 6, highThreshold: 16 },
};

export const IMPACT_SEVERITY_LABELS: Record<ImpactSeverity, string> = {
  low: 'Низька',
  medium: 'Середня',
  high: 'Висока',
};

export function isDetectorSensitivity(value: unknown): value is DetectorSensitivity {
  return (
    typeof value === 'string' &&
    (DETECTOR_SENSITIVITY_LEVELS as readonly string[]).includes(value)
  );
}

export interface AccelerationVector {
  x: number;
  y: number;
  z: number;
}

function isFiniteVector(value: unknown): value is AccelerationVector {
  if (!value || typeof value !== 'object') return false;
  const vector = value as Partial<AccelerationVector>;
  return (
    typeof vector.x === 'number' &&
    typeof vector.y === 'number' &&
    typeof vector.z === 'number' &&
    Number.isFinite(vector.x) &&
    Number.isFinite(vector.y) &&
    Number.isFinite(vector.z)
  );
}

function hasSignal(vector: AccelerationVector): boolean {
  return Math.abs(vector.x) + Math.abs(vector.y) + Math.abs(vector.z) > 0.0001;
}

/**
 * High-pass фільтр для accelerationIncludingGravity: оцінює повільну
 * складову гравітації (експоненційне згладжування) й віднімає її,
 * залишаючи лінійне прискорення удару.
 */
export class GravityHighPassFilter {
  private gravity: AccelerationVector | null = null;
  private readonly alpha: number;

  constructor(alpha = 0.9) {
    this.alpha = alpha;
  }

  reset(): void {
    this.gravity = null;
  }

  update(vector: AccelerationVector): AccelerationVector {
    if (!this.gravity) {
      this.gravity = { ...vector };
    } else {
      this.gravity = {
        x: this.alpha * this.gravity.x + (1 - this.alpha) * vector.x,
        y: this.alpha * this.gravity.y + (1 - this.alpha) * vector.y,
        z: this.alpha * this.gravity.z + (1 - this.alpha) * vector.z,
      };
    }

    return {
      x: vector.x - this.gravity.x,
      y: vector.y - this.gravity.y,
      z: vector.z - this.gravity.z,
    };
  }

  /**
   * Обчислює магнітуду лінійного прискорення: спершу event.acceleration
   * (без гравітації), а якщо він недоступний — high-pass по
   * event.accelerationIncludingGravity.
   */
  magnitudeFromDeviceMotion(
    acceleration: unknown,
    accelerationIncludingGravity: unknown,
  ): number {
    if (isFiniteVector(acceleration) && hasSignal(acceleration)) {
      return Math.hypot(acceleration.x, acceleration.y, acceleration.z);
    }

    if (isFiniteVector(accelerationIncludingGravity)) {
      const linear = this.update(accelerationIncludingGravity);
      return Math.hypot(linear.x, linear.y, linear.z);
    }

    return 0;
  }
}

/** Класифікує магнітуду удару за обраною чутливістю. */
export function classifyImpact(
  magnitude: number,
  sensitivity: DetectorSensitivity = 'medium',
): ImpactSeverity {
  if (!Number.isFinite(magnitude) || magnitude <= 0) return 'low';

  const meta = SENSITIVITY_META[sensitivity] ?? SENSITIVITY_META.medium;
  if (magnitude >= meta.highThreshold) return 'high';
  if (magnitude >= meta.mediumThreshold) return 'medium';
  return 'low';
}

export interface GeoPoint {
  lat: number;
  lng: number;
}

export interface PotholeImpact {
  lat: number;
  /** Довгота (назва поля з ТЗ: lon). */
  lon: number;
  /** Магнітуда лінійного прискорення удару, м/с². */
  intensity: number;
  severity: 'high';
  timestamp: number;
  /** Швидкість під час удару, м/с. */
  speed: number;
}

export interface EvaluateImpactInput {
  magnitude: number;
  speedMps: number;
  nowMs: number;
  lastImpactAtMs: number;
  sensitivity: DetectorSensitivity;
  handTestMode?: boolean;
  position?: GeoPoint | null;
}

export type ImpactRejectReason = 'low' | 'cooldown' | 'speed' | 'no_location';

export interface ImpactEvaluation {
  severity: ImpactSeverity;
  /** Чи подію прийнято (для попередження або фіксації). */
  accepted: boolean;
  shouldWarn: boolean;
  shouldRecord: boolean;
  reason: ImpactRejectReason | null;
  impact: PotholeImpact | null;
}

function isValidPosition(position: GeoPoint | null | undefined): position is GeoPoint {
  return (
    Boolean(position) &&
    Number.isFinite(position?.lat) &&
    Number.isFinite(position?.lng) &&
    position!.lat >= 40 &&
    position!.lat <= 56 &&
    position!.lng >= 18 &&
    position!.lng <= 45
  );
}

/**
 * Вирішує, що робити з обчисленою магнітудою: ігнорувати, попередити
 * (середня тряска) або зафіксувати сильну яму. Враховує cooldown,
 * швидкісний фільтр > 10 м/с і режим «Тест в руках».
 */
export function evaluateImpact(input: EvaluateImpactInput): ImpactEvaluation {
  const severity = classifyImpact(input.magnitude, input.sensitivity);

  if (severity === 'low') {
    return {
      severity,
      accepted: false,
      shouldWarn: false,
      shouldRecord: false,
      reason: 'low',
      impact: null,
    };
  }

  const inCooldown =
    input.lastImpactAtMs > 0 &&
    input.nowMs >= input.lastImpactAtMs &&
    input.nowMs - input.lastImpactAtMs < IMPACT_COOLDOWN_MS;
  if (inCooldown) {
    return {
      severity,
      accepted: false,
      shouldWarn: false,
      shouldRecord: false,
      reason: 'cooldown',
      impact: null,
    };
  }

  const speedOk =
    Boolean(input.handTestMode) ||
    (Number.isFinite(input.speedMps) && input.speedMps > SPEED_GATE_MPS);
  if (!speedOk) {
    return {
      severity,
      accepted: false,
      shouldWarn: false,
      shouldRecord: false,
      reason: 'speed',
      impact: null,
    };
  }

  if (severity === 'medium') {
    return {
      severity,
      accepted: true,
      shouldWarn: true,
      shouldRecord: false,
      reason: null,
      impact: null,
    };
  }

  if (!isValidPosition(input.position)) {
    return {
      severity,
      accepted: false,
      shouldWarn: false,
      shouldRecord: false,
      reason: 'no_location',
      impact: null,
    };
  }

  return {
    severity,
    accepted: true,
    shouldWarn: true,
    shouldRecord: true,
    reason: null,
    impact: {
      lat: input.position.lat,
      lon: input.position.lng,
      intensity: input.magnitude,
      severity: 'high',
      timestamp: input.nowMs,
      speed: input.speedMps,
    },
  };
}

export function haversineMeters(a: GeoPoint, b: GeoPoint): number {
  const earthRadius = 6_371_000;
  const toRad = (degrees: number) => (degrees * Math.PI) / 180;
  const dLat = toRad(b.lat - a.lat);
  const dLng = toRad(b.lng - a.lng);
  const lat1 = toRad(a.lat);
  const lat2 = toRad(b.lat);

  const h =
    Math.sin(dLat / 2) ** 2 + Math.cos(lat1) * Math.cos(lat2) * Math.sin(dLng / 2) ** 2;
  return 2 * earthRadius * Math.asin(Math.min(1, Math.sqrt(h)));
}

export interface TrackPoint {
  lat: number;
  lng: number;
  timestamp: number;
  speed?: number;
}

/** Сумарна довжина GPS-треку в км (дрібний дрейф < 2 м між точками ігнорується). */
export function computeTrackDistanceKm(track: readonly TrackPoint[]): number {
  if (track.length < 2) return 0;

  let meters = 0;
  let anchor: GeoPoint = track[0];
  for (let index = 1; index < track.length; index += 1) {
    const point = track[index];
    const distance = haversineMeters(anchor, point);
    if (distance >= MIN_TRACK_STEP_METERS) {
      meters += distance;
      anchor = point;
    }
  }

  return Math.round((meters / 1000) * 100) / 100;
}

/** Резервна оцінка швидкості за двома GPS-точками, якщо coords.speed порожній. */
export function estimateSpeedMps(
  previous: { point: GeoPoint; timestamp: number } | null,
  next: { point: GeoPoint; timestamp: number },
): number {
  if (!previous) return 0;
  const dtSeconds = (next.timestamp - previous.timestamp) / 1000;
  if (!Number.isFinite(dtSeconds) || dtSeconds <= 0 || dtSeconds > 30) return 0;
  return haversineMeters(previous.point, next.point) / dtSeconds;
}

/** Рекомендована оцінка ділянки: 0 ям — 5.0, 1–2 ями — 3.0, 3+ ям — 1.5. */
export function recommendedRatingForImpacts(impactsCount: number): number {
  const count = Number.isFinite(impactsCount) ? Math.max(0, Math.floor(impactsCount)) : 0;
  if (count === 0) return 5;
  if (count <= 2) return 3;
  return 1.5;
}

interface IndexedRoad {
  feature: RoadFeature;
  minLat: number;
  maxLat: number;
  minLng: number;
  maxLng: number;
}

function buildRoadIndex(roads: readonly RoadFeature[]): IndexedRoad[] {
  const indexed: IndexedRoad[] = [];

  for (const feature of roads) {
    const coordinates = feature?.geometry?.coordinates;
    const id = feature?.properties?.id;
    if (!id || !Array.isArray(coordinates) || coordinates.length < 2) continue;

    let minLat = Infinity;
    let maxLat = -Infinity;
    let minLng = Infinity;
    let maxLng = -Infinity;
    let valid = true;

    for (const pair of coordinates) {
      if (!Array.isArray(pair) || pair.length < 2) {
        valid = false;
        break;
      }
      const lng = Number(pair[0]);
      const lat = Number(pair[1]);
      if (!Number.isFinite(lat) || !Number.isFinite(lng)) {
        valid = false;
        break;
      }
      minLat = Math.min(minLat, lat);
      maxLat = Math.max(maxLat, lat);
      minLng = Math.min(minLng, lng);
      maxLng = Math.max(maxLng, lng);
    }

    if (valid) {
      indexed.push({ feature, minLat, maxLat, minLng, maxLng });
    }
  }

  return indexed;
}

export interface NearestRoadMatch {
  feature: RoadFeature;
  distanceMeters: number;
}

function findNearestRoadIndexed(
  point: GeoPoint,
  indexed: readonly IndexedRoad[],
  radiusMeters: number,
): NearestRoadMatch | null {
  if (!Number.isFinite(point.lat) || !Number.isFinite(point.lng)) return null;

  const latPadding = radiusMeters / 110_000 + 0.0005;
  const lngPadding =
    radiusMeters / (111_000 * Math.max(0.2, Math.cos((point.lat * Math.PI) / 180))) + 0.0005;
  const pointFeature = {
    type: 'Feature' as const,
    properties: {},
    geometry: { type: 'Point' as const, coordinates: [point.lng, point.lat] },
  };

  let best: NearestRoadMatch | null = null;
  for (const road of indexed) {
    if (
      point.lat < road.minLat - latPadding ||
      point.lat > road.maxLat + latPadding ||
      point.lng < road.minLng - lngPadding ||
      point.lng > road.maxLng + lngPadding
    ) {
      continue;
    }

    let distance: number;
    try {
      distance = pointToLineDistance(pointFeature, road.feature, { units: 'meters' });
    } catch {
      continue;
    }

    if (
      Number.isFinite(distance) &&
      distance <= radiusMeters &&
      (!best || distance < best.distanceMeters)
    ) {
      best = { feature: road.feature, distanceMeters: distance };
    }
  }

  return best;
}

/** Знаходить найближчу ділянку roads.geojson у межах радіусу (100 м). */
export function findNearestRoad(
  point: GeoPoint,
  roads: readonly RoadFeature[],
  radiusMeters: number = ROAD_MATCH_RADIUS_METERS,
): NearestRoadMatch | null {
  return findNearestRoadIndexed(point, buildRoadIndex(roads), radiusMeters);
}

/**
 * Притягує точку до найближчої ділянки roads.geojson у межах maxMeters.
 * Використовується для симуляції удару на ПК, коли GPS відсутній,
 * а центр карти може лежати поза лінією дороги.
 */
export function snapToNearestRoad(
  point: GeoPoint,
  roads: readonly RoadFeature[],
  maxMeters: number = 5000,
): GeoPoint | null {
  const match = findNearestRoad(point, roads, maxMeters);
  if (!match) return null;

  try {
    const snapped = nearestPointOnLine(
      match.feature,
      {
        type: 'Feature',
        properties: {},
        geometry: { type: 'Point', coordinates: [point.lng, point.lat] },
      },
      { units: 'meters' },
    );
    const coordinates = snapped.geometry?.coordinates;
    if (
      Array.isArray(coordinates) &&
      Number.isFinite(coordinates[0]) &&
      Number.isFinite(coordinates[1])
    ) {
      return { lat: Number(coordinates[1]), lng: Number(coordinates[0]) };
    }
  } catch {
    // Якщо геометрія некоректна — повертаємо null, виклик вирішить, що робити.
  }

  return null;
}

export interface DriveRoadGroup {
  roadId: string;
  ref: string;
  name: string;
  region: string;
  impactsCount: number;
  impacts: PotholeImpact[];
  maxMagnitude: number;
  recommendedRating: number;
}

export interface DriveSummary {
  distanceKm: number;
  totalStrongImpacts: number;
  groups: DriveRoadGroup[];
}

/**
 * Групує сильні удари по пройдених сегментах roads.geojson (радіус 100 м).
 * Пройденими вважаються ділянки, до яких прив'язався GPS-трек або удар.
 */
export function buildDriveSummary(
  impacts: readonly PotholeImpact[],
  trackPoints: readonly TrackPoint[],
  roads: readonly RoadFeature[],
  radiusMeters: number = ROAD_MATCH_RADIUS_METERS,
): DriveSummary {
  const indexed = buildRoadIndex(roads);
  const groups = new Map<
    string,
    { feature: RoadFeature; impacts: PotholeImpact[] }
  >();

  const ensureGroup = (feature: RoadFeature) => {
    const id = feature.properties.id;
    let group = groups.get(id);
    if (!group) {
      group = { feature, impacts: [] };
      groups.set(id, group);
    }
    return group;
  };

  for (const point of trackPoints) {
    const match = findNearestRoadIndexed(point, indexed, radiusMeters);
    if (match) ensureGroup(match.feature);
  }

  for (const impact of impacts) {
    const match = findNearestRoadIndexed(
      { lat: impact.lat, lng: impact.lon },
      indexed,
      radiusMeters,
    );
    if (match) ensureGroup(match.feature).impacts.push(impact);
  }

  const list: DriveRoadGroup[] = Array.from(groups.values()).map(({ feature, impacts: list }) => {
    const sorted = [...list].sort((a, b) => b.intensity - a.intensity);
    const props = feature.properties;
    return {
      roadId: props.id,
      ref: props.ref,
      name: props.name,
      region: props.region,
      impactsCount: sorted.length,
      impacts: sorted,
      maxMagnitude: sorted[0]?.intensity ?? 0,
      recommendedRating: recommendedRatingForImpacts(sorted.length),
    };
  });

  list.sort((a, b) => {
    if (b.impactsCount !== a.impactsCount) return b.impactsCount - a.impactsCount;
    if (b.maxMagnitude !== a.maxMagnitude) return b.maxMagnitude - a.maxMagnitude;
    return `${a.ref}:${a.roadId}`.localeCompare(`${b.ref}:${b.roadId}`, 'uk');
  });

  return {
    distanceKm: computeTrackDistanceKm(trackPoints),
    totalStrongImpacts: impacts.length,
    groups: list,
  };
}

export interface PotholeMarker {
  lat: number;
  lng: number;
  magnitude: number;
  speed: number;
  timestamp: number;
  comment: string;
}

export function formatPotholeMarkerComment(magnitude: number, speedMps: number): string {
  const speedKmh = Math.max(0, Math.round(speedMps * 3.6));
  const magnitudeText = (Number.isFinite(magnitude) ? magnitude : 0).toFixed(1);
  const comment = `Авто-детектор: сильна яма (${magnitudeText} м/с², ${speedKmh} км/год)`;
  return comment.slice(0, 100);
}

/**
 * Відбирає найсильніші вибоїни для маркерів road_events: без дублів
 * у радіусі 40 м і не більше maxMarkers.
 */
export function pickPotholeMarkers(
  impacts: readonly PotholeImpact[],
  maxMarkers: number = MAX_POTHOLE_MARKERS,
  dedupeMeters = 40,
): PotholeMarker[] {
  const sorted = [...impacts].sort((a, b) => {
    if (b.intensity !== a.intensity) return b.intensity - a.intensity;
    return a.timestamp - b.timestamp;
  });

  const markers: PotholeMarker[] = [];
  for (const impact of sorted) {
    if (markers.length >= maxMarkers) break;
    const duplicate = markers.some(
      (marker) => haversineMeters(marker, { lat: impact.lat, lng: impact.lon }) < dedupeMeters,
    );
    if (duplicate) continue;

    markers.push({
      lat: impact.lat,
      lng: impact.lon,
      magnitude: impact.intensity,
      speed: impact.speed,
      timestamp: impact.timestamp,
      comment: formatPotholeMarkerComment(impact.intensity, impact.speed),
    });
  }

  return markers;
}

/** Плюралізація для підсумкових рядків: 1 сильна яма, 2 сильні ями, 5 сильних ям. */
export function formatImpactCount(count: number): string {
  const value = Number.isFinite(count) ? Math.max(0, Math.floor(count)) : 0;
  const mod10 = value % 10;
  const mod100 = value % 100;
  if (mod10 === 1 && mod100 !== 11) return `${value} сильна яма`;
  if (mod10 >= 2 && mod10 <= 4 && (mod100 < 12 || mod100 > 14)) {
    return `${value} сильні ями`;
  }
  return `${value} сильних ям`;
}

/** Підсумковий рядок для ділянки траси на екрані завершення поїздки. */
export function formatDriveRoadSummary(group: DriveRoadGroup): string {
  return `Траса ${group.ref} (${group.name}): зафіксовано ${formatImpactCount(
    group.impactsCount,
  )}. Рекомендована оцінка: ${group.recommendedRating.toFixed(1)} ⭐`;
}

export interface DriveSessionSegmentPayload {
  roadId: string;
  rating: number;
  impactsCount: number;
}

export interface ParsedDriveSessionPayload {
  sessionId: string;
  distanceKm: number;
  segments: DriveSessionSegmentPayload[];
  markers: PotholeMarker[];
  impactsTotal: number;
}

export type ParseDriveSessionResult =
  | { ok: true; payload: ParsedDriveSessionPayload }
  | { ok: false; error: string };

const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value);
}

/**
 * Серверна валідація пакетного звіту детектора. Рекомендована оцінка
 * перевіряється за кількістю ям, а текст маркера формується на сервері.
 */
export function parseDriveSessionPayload(body: unknown): ParseDriveSessionResult {
  if (!isRecord(body)) {
    return { ok: false, error: 'Некоректний формат звіту поїздки.' };
  }

  const sessionId = typeof body.sessionId === 'string' ? body.sessionId.trim().toLowerCase() : '';
  if (!UUID_PATTERN.test(sessionId)) {
    return { ok: false, error: 'Некоректний ідентифікатор поїздки.' };
  }

  const distanceKm = Number(body.distanceKm);
  if (!Number.isFinite(distanceKm) || distanceKm < 0 || distanceKm > 5000) {
    return { ok: false, error: 'Некоректна відстань поїздки.' };
  }

  if (!Array.isArray(body.segments) || body.segments.length === 0) {
    return { ok: false, error: 'Звіт не містить пройдених ділянок трас.' };
  }
  if (body.segments.length > 100) {
    return { ok: false, error: 'Забагато ділянок трас у звіті.' };
  }

  const segments: DriveSessionSegmentPayload[] = [];
  const seenRoads = new Set<string>();
  let impactsTotal = 0;

  for (const rawSegment of body.segments) {
    if (!isRecord(rawSegment)) {
      return { ok: false, error: 'Некоректні дані ділянки траси.' };
    }
    const roadId = typeof rawSegment.roadId === 'string' ? rawSegment.roadId.trim() : '';
    if (!roadId || roadId.length > 64) {
      return { ok: false, error: 'Некоректний ідентифікатор ділянки траси.' };
    }
    if (seenRoads.has(roadId)) {
      return { ok: false, error: 'Ділянка траси повторюється у звіті.' };
    }

    const impactsCount = Number(rawSegment.impactsCount);
    if (!Number.isInteger(impactsCount) || impactsCount < 0 || impactsCount > 500) {
      return { ok: false, error: 'Некоректна кількість ям на ділянці.' };
    }

    const expectedRating = recommendedRatingForImpacts(impactsCount);
    const rawRating = Number(rawSegment.rating);
    if (!Number.isFinite(rawRating) || Math.abs(rawRating - expectedRating) > 0.001) {
      return {
        ok: false,
        error: 'Оцінка ділянки не відповідає кількості зафіксованих ям.',
      };
    }

    seenRoads.add(roadId);
    impactsTotal += impactsCount;
    segments.push({ roadId, rating: expectedRating, impactsCount });
  }

  const rawMarkers = Array.isArray(body.markers) ? body.markers : [];
  if (rawMarkers.length > MAX_POTHOLE_MARKERS) {
    return { ok: false, error: 'Забагато маркерів вибоїн у звіті.' };
  }

  const markers: PotholeMarker[] = [];
  for (const rawMarker of rawMarkers) {
    if (!isRecord(rawMarker)) {
      return { ok: false, error: 'Некоректні дані маркера вибоїни.' };
    }
    const lat = Number(rawMarker.lat);
    const lng = Number(rawMarker.lng);
    if (
      !Number.isFinite(lat) ||
      !Number.isFinite(lng) ||
      lat < 40 ||
      lat > 56 ||
      lng < 18 ||
      lng > 45
    ) {
      return { ok: false, error: 'Некоректні координати маркера вибоїни.' };
    }

    const magnitude = Number(rawMarker.magnitude);
    const speed = Number(rawMarker.speed);
    if (
      !Number.isFinite(magnitude) ||
      magnitude < 0 ||
      magnitude > 300 ||
      !Number.isFinite(speed) ||
      speed < 0 ||
      speed > 120
    ) {
      return { ok: false, error: 'Некоректні параметри удару.' };
    }

    const timestamp = Number(rawMarker.timestamp);
    markers.push({
      lat,
      lng,
      magnitude,
      speed,
      timestamp: Number.isFinite(timestamp) && timestamp > 0 ? timestamp : Date.now(),
      comment: formatPotholeMarkerComment(magnitude, speed),
    });
  }

  return {
    ok: true,
    payload: {
      sessionId,
      distanceKm: Math.round(distanceKm * 100) / 100,
      segments,
      markers,
      impactsTotal,
    },
  };
}
