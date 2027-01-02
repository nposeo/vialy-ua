'use client';

import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type {
  ExpressionSpecification,
  FilterSpecification,
  GeoJSONSource,
  LayerSpecification,
  Map as MapLibreMap,
  Marker,
  Popup,
} from 'maplibre-gl';
import { circle } from '@turf/turf';
import type { FeatureCollection, Geometry, LineString } from 'geojson';
import { Crosshair, Navigation, Volume2, VolumeX, X } from 'lucide-react';
import type { CamerasData } from '@/types/camera';
import {
  getBridgeSeverity,
  getBridgeSeverityLabel,
  type Bridge,
} from '@/types/bridge';
import { POI_TYPE_META, formatPoiMarkerLabel } from '@/lib/pois';
import { applyUkrainianBaseLabels } from '@/lib/mapLabels';
import {
  TOMTOM_FREE_SPEED_THRESHOLD,
  TOMTOM_SLOW_SPEED_THRESHOLD,
  TOMTOM_TRAFFIC_SOURCE_LAYER,
  buildLocalTrafficData,
  buildTomTomTrafficTileUrl,
  type LocalTrafficCollection,
} from '@/lib/traffic';
import { TRAFFIC_COLORS } from '@/types/traffic';
import {
  LOCAL_ROADS_DEBOUNCE_MS,
  LOCAL_ROADS_MIN_ZOOM,
  LocalRoadsLoader,
  loadLocalRoadIndex,
  loadRoadsGeoJson,
  localChunkKeysForBounds,
} from '@/services/roadsLoader';
import type { RoutePoi } from '@/types/poi';
import { hasFlaggedEvent } from '@/utils/moderation';
import {
  NAV_ALERT_VISIBLE_MS,
  NAV_COURSE_PITCH,
  NAV_COURSE_ZOOM,
  NAV_FOLLOW_DURATION_MS,
  acquireScreenWakeLock,
  buildRouteQualitySegments,
  collectCameraStageAlerts,
  collectPendingNavigationAlerts,
  collectRouteHazards,
  computeRouteProgress,
  formatNavRemaining,
  getCameraAlertKey,
  getDriverDisplayPosition,
  interpolateHeading,
  normalizeHeading,
  playCameraNearBeeps,
  playNavigationBeep,
  primeNavigationAudio,
  primeNavigationSpeech,
  resolveDriverHeading,
  speakNavigationMessage,
  splitRouteSegmentsAtProgress,
  type CameraStageAlert,
  type DriverFix,
  type NavigationAlert,
  type NavigationMode,
  type RouteDisplayCollection,
  type RouteHazard,
  type RouteProgress,
  type RouteQualitySegment,
  type ScreenWakeLockSentinelLike,
} from '@/services/navigationService';
import {
  ANTI_SPOOF_MAX_ROUTE_DISTANCE_METERS,
  DEAD_RECKONING_SPEED_STEP_KMH,
  DEAD_RECKONING_TICK_MS,
  GPS_LOSS_TIMEOUT_MS,
  adjustVirtualSpeedKmh,
  advanceDeadReckoning,
  applyDeviceMotionToSpeedKmh,
  buildDeadReckoningFix,
  buildDeadReckoningProgress,
  checkGpsSpoofing,
  findNearestRouteKm,
  getDefaultCruiseSpeedKmh,
  getRouteTotalKm,
  selectVirtualSpeedKmh,
  shouldExitDeadReckoning,
  updateRecoveryStreak,
} from '@/services/deadReckoningService';
import {
  collectPaintIdsFromFeatures,
  type PaintSelectionMode,
} from '@/services/roadPaintService';
import {
  getRoadEventTypeMeta,
  isRoadEventActive,
  type RoadEvent,
  type RoadEventVote,
} from '@/types/event';
import {
  RATING_COLORS,
  type LngLatTuple,
  type MapPoint,
  type RoadFeature,
  type RoadProperties,
  type RoadsData,
  type RouteAlternative,
} from '@/types/road';

type MapLibreModule = typeof import('maplibre-gl');
type SourceData = Parameters<GeoJSONSource['setData']>[0];

interface MapCanvasProps {
  roads: RoadsData | null;
  cameras: CamerasData | null;
  showCameras: boolean;
  /** Етап 18: шар повітряних тривог. */
  showAlerts?: boolean;
  /** Етап 21: шар заторів і трафіку. */
  showTraffic?: boolean;
  /** GeoJSON областей України (properties.name — назва області). */
  alertsRegions?: FeatureCollection<Geometry, { name?: string }> | null;
  /** Назви областей, де зараз активна тривога. */
  activeAlertRegions?: readonly string[];
  highlightedCameraIds: ReadonlySet<string>;
  routes: RouteAlternative[];
  selectedRouteId: string | null;
  /** Клік по сірому альтернативному маршруту на карті — зробити його активним. */
  onRouteSelect?: (routeId: string) => void;
  /** POI, на який карта має навестись із панелі маршруту («Показати на карті»). */
  focusedPoi?: { poi: RoutePoi; requestId: number } | null;
  selectedRoadId: string | null;
  /** Ділянка, до якої карта має плавно перелетіти (з параметра ?road={id}). */
  focusRoadId: string | null;
  /** Номер траси, під яку карта має підігнати всі ділянки (з параметра ?ref={ref}). */
  focusRef: string | null;
  origin: MapPoint | null;
  destination: MapPoint | null;
  /** Активні живі події на дорогах (етап 7). */
  roadEvents: RoadEvent[];
  /** Мости з поточним станом індикаторів (етап 17). */
  bridges?: readonly Bridge[];
  /** Міст, до якого карта має плавно перелетіти (вибір із модалки «Мости»). */
  focusedBridge?: { id: string; requestId: number } | null;
  /** Клік по маркеру мосту на карті — відкриває картку мосту. */
  onBridgeSelect?: (bridge: Bridge) => void;
  /** Голос за подію: «Актуально» або «Вже чисто». Повертає оновлену подію або null, якщо її приховано. */
  onVoteRoadEvent: (eventId: number, vote: RoadEventVote) => Promise<RoadEvent | null>;
  /** Скарга на подію: збільшує reports_flag і після 3 скарг приховує подію. */
  onFlagRoadEvent: (eventId: number) => Promise<{ reportsFlag: number; hidden: boolean }>;
  /** Повідомляє батьківському компоненту актуальний центр карти (для вибору точки без GPS). */
  onMapCenterChange?: (center: MapPoint) => void;
  /** Повідомляє батьківському компоненту про нову GPS-фіксацію («Моє місцезнаходження»). */
  onDriverFixChange?: (fix: DriverFix | null) => void;
  /** Повідомляє про старт/зупинку інерційної навігації без GPS. */
  onDeadReckoningChange?: (active: boolean) => void;
  /** Лічильник запитів на запуск «Їхати без GPS» з картки маршруту. */
  deadReckoningRequest?: number;
  /** Чи згорнута панель пошуку (під час розгорнутої плашка без GPS ховається). */
  searchPanelCollapsed?: boolean;
  /** Етап 15: режим «Оцінити відрізок» активний. */
  paintActive?: boolean;
  paintSelectionMode?: PaintSelectionMode;
  /** Колір передпрогляду виділених ділянок. */
  paintColor?: string;
  paintSelectedIds?: readonly string[];
  /** Геометрія дороги між точками А і Б для передпрогляду. */
  paintRouteGeometry?: LineString | null;
  /** Маркери точок А і Б у режимі «Від точки до точки». */
  paintPointA?: MapPoint | null;
  paintPointB?: MapPoint | null;
  onPaintRoutePoint?: (point: MapPoint) => void;
  onPaintBrushPick?: (roadIds: string[]) => void;
  onRoadsLoaded: (data: RoadsData) => void;
  /** Підвантажені L-дороги для поточного вікна карти: додаються до основного стану доріг. */
  onLocalRoadsLoaded?: (data: RoadsData) => void;
  onRoadsError: (message: string) => void;
  onCamerasLoaded: (data: unknown) => void;
  onRoadSelect: (road: RoadFeature) => void;
  onBackgroundClick: () => void;
}

const ROADS_SOURCE = 'roads';
const ROUTES_SOURCE = 'routes';
const ROUTE_QUALITY_SOURCE = 'route-quality';
const CAMERAS_SOURCE = 'cameras';
const ROUTE_CAMERAS_SOURCE = 'route-cameras';
const ROUTE_POIS_SOURCE = 'route-pois';
const DRIVER_SOURCE = 'driver';
const PAINT_PREVIEW_SOURCE = 'paint-preview';
const PAINT_ROUTE_SOURCE = 'paint-route';
const ALERTS_SOURCE = 'alerts-regions';
const ALERTS_FILL_LAYER = 'alerts-regions-fill';
const ALERTS_LINE_LAYER = 'alerts-regions-line';
const ALERT_LAYERS = [ALERTS_FILL_LAYER, ALERTS_LINE_LAYER] as const;

const TRAFFIC_SOURCE = 'traffic-local';
const TRAFFIC_TOMTOM_SOURCE = 'traffic-tomtom';
const TRAFFIC_LINE_LAYER = 'traffic-local-line';
const TRAFFIC_ARROW_LAYER = 'traffic-local-arrows';
const TRAFFIC_TOMTOM_LINE_LAYER = 'traffic-tomtom-line';
const TRAFFIC_TOMTOM_ARROW_LAYER = 'traffic-tomtom-arrows';
const TRAFFIC_LAYERS = [
  TRAFFIC_TOMTOM_LINE_LAYER,
  TRAFFIC_TOMTOM_ARROW_LAYER,
  TRAFFIC_LINE_LAYER,
  TRAFFIC_ARROW_LAYER,
] as const;
const TRAFFIC_ARROW_ICON_ID = 'vialy-traffic-arrow';
const TOMTOM_TRAFFIC_TILE_URL = buildTomTomTrafficTileUrl(
  (process.env.NEXT_PUBLIC_TOMTOM_API_KEY ?? '').trim(),
);

const ROADS_GLOW_LAYER = 'roads-selected-glow';
const ROADS_LINE_LAYERS = {
  M: 'roads-line-m',
  H: 'roads-line-h',
  P: 'roads-line-p',
  T: 'roads-line-t',
  S: 'roads-line-s',
  L: 'roads-line-l',
} as const;
/** Fallback-шар для ділянок із порожнім/нестандартним roadClass. */
const ROADS_LINE_OTHER_LAYER = 'roads-line-other';
const ROADS_MAJOR_LABEL_LAYER = 'roads-label-major';
const ROADS_REGIONAL_LABEL_LAYER = 'roads-label-regional';
const ROADS_LOCAL_LABEL_LAYER = 'roads-label-local';
const ALTERNATIVE_ROUTES_LAYER = 'alternative-routes';
const ROUTE_PASSED_LAYER = 'route-passed';
const ROUTE_QUALITY_CASING_LAYER = 'route-quality-casing';
const ROUTE_MAIN_CORE_LAYER = 'route-main-core';
const PAINT_ROUTE_LAYER = 'paint-route-line';
const PAINT_PREVIEW_CASING_LAYER = 'paint-preview-casing';
const PAINT_PREVIEW_LINE_LAYER = 'paint-preview-line';
const CAMERAS_CLUSTER_LAYER = 'cameras-clusters';
const CAMERAS_CLUSTER_COUNT_LAYER = 'cameras-cluster-count';
const CAMERAS_POINTS_LAYER = 'cameras-points';
const ROUTE_CAMERAS_LAYER = 'route-cameras';
const ROUTE_POIS_LAYER = 'route-pois';
const DRIVER_ACCURACY_LAYER = 'driver-accuracy';
const DRIVER_PULSE_LAYER = 'driver-accuracy-pulse';
const DRIVER_LAYER = 'driver-arrow';

/** Шари POI на активному маршруті. */
const ROUTE_POI_LAYERS = [ROUTE_POIS_LAYER] as const;

/** Мінімальний зум, з якого показуємо іконки камер/POI на маршруті (з анти-колізією). */
const ROUTE_OVERLAY_MIN_ZOOM = 6;

/** Тривалість плавної анімації переміщення маркера авто між GPS-фіксаціями. */
const DRIVER_MOVE_DURATION_MS = 900;

/**
 * iOS 13+ вимагає явного дозволу на акселерометр (DeviceMotionEvent) під час жесту.
 * Викликаємо мовчки: якщо API немає або дозвіл відхилено, інерційний режим працює без нього.
 */
function requestDeviceMotionPermission(): void {
  if (typeof window === 'undefined' || !('DeviceMotionEvent' in window)) return;
  const ctor = window.DeviceMotionEvent as typeof DeviceMotionEvent & {
    requestPermission?: () => Promise<'granted' | 'denied'>;
  };
  if (typeof ctor.requestPermission === 'function') {
    void ctor.requestPermission().catch(() => undefined);
  }
}

/**
 * Зуми появи підписів трас: P/T — з 8, M/H — з 5.
 * Лінії доріг усіх класів (M/H/P/T/S/L + fallback) рендеряться за будь-якого зуму,
 * щоб жодна з 11 629 ділянок не відсікалася і була клікабельною на карті.
 */
const ZOOM_P_MIN = 8;
const ZOOM_T_MIN = 8;

/** Усі шари ліній доріг (використовуються для кліків, курсора й підсвічування). */
const ROAD_LINE_LAYER_IDS = [
  ROADS_LINE_LAYERS.L,
  ROADS_LINE_LAYERS.S,
  ROADS_LINE_OTHER_LAYER,
  ROADS_LINE_LAYERS.T,
  ROADS_LINE_LAYERS.P,
  ROADS_LINE_LAYERS.H,
  ROADS_LINE_LAYERS.M,
] as const;

/** Шари доріг і підписів, клік по яких відкриває картку ділянки. */
const ROAD_CLICK_LAYER_IDS = [
  ...ROAD_LINE_LAYER_IDS,
  ROADS_LOCAL_LABEL_LAYER,
  ROADS_REGIONAL_LABEL_LAYER,
  ROADS_MAJOR_LABEL_LAYER,
] as const;

/** Усі шари камер — для перемикання видимості та перевірки кліків. */
const CAMERA_LAYERS = [
  CAMERAS_CLUSTER_LAYER,
  CAMERAS_CLUSTER_COUNT_LAYER,
  CAMERAS_POINTS_LAYER,
  ROUTE_CAMERAS_LAYER,
] as const;

const CAMERA_ICON_ID = 'vialy-camera';
const CAMERA_ICON_ACTIVE_ID = 'vialy-camera-active';
const POI_FUEL_ICON_ID = 'vialy-poi-fuel';
const POI_TYRES_ICON_ID = 'vialy-poi-tyres';
const DRIVER_ICON_ID = 'vialy-driver-arrow';

const NO_SELECTION = '__none__';
const DEFAULT_MAP_STYLE = 'https://demotiles.maplibre.org/style.json';
/** Географічний центр України. */
const UKRAINE_CENTER: LngLatTuple = [31.0, 48.5];
const INITIAL_ZOOM = 6;

/** Українські підписи для вбудованих елементів керування MapLibre. */
const MAP_LOCALE: Record<string, string> = {
  'AttributionControl.ToggleAttribution': 'Показати або приховати атрибуцію',
  'AttributionControl.MapFeedback': 'Надіслати відгук про карту',
  'NavigationControl.ZoomIn': 'Збільшити масштаб',
  'NavigationControl.ZoomOut': 'Зменшити масштаб',
  'NavigationControl.ResetBearing': 'Скинути напрямок',
  'LogoControl.Title': 'Логотип MapLibre',
  'Map.Title': 'Карта',
  'Marker.Title': 'Маркер',
  'Popup.Close': 'Закрити',
};

const COLOR_ROAD_GOOD = RATING_COLORS.good;
const COLOR_ROAD_FAIR = RATING_COLORS.fair;
const COLOR_ROAD_POOR = RATING_COLORS.poor;

const EMPTY_DATA: SourceData = { type: 'FeatureCollection', features: [] };

/**
 * Колір лінії залежить від властивості rating:
 * >= 4.0 — зелений, 2.5–3.9 — жовтий, < 2.5 — червоний.
 */
const ROAD_UNRATED_COLOR = '#64748b';

const ROAD_COLOR_EXPRESSION = [
  'case',
  // Місцеві дороги без номера (S/L) до першої оцінки водія — нейтральний сірий.
  [
    'all',
    ['in', ['get', 'roadClass'], ['literal', ['S', 'L']]],
    ['==', ['get', 'ratingsCount'], 0],
  ],
  ROAD_UNRATED_COLOR,
  ['>=', ['get', 'rating'], 4],
  COLOR_ROAD_GOOD,
  ['>=', ['get', 'rating'], 2.5],
  COLOR_ROAD_FAIR,
  COLOR_ROAD_POOR,
] as unknown as ExpressionSpecification;

/** Колір локального шару трафіку за рівнем (free/slow/jam). */
const TRAFFIC_LOCAL_COLOR_EXPRESSION = [
  'match',
  ['get', 'level'],
  'jam',
  TRAFFIC_COLORS.jam,
  'slow',
  TRAFFIC_COLORS.slow,
  TRAFFIC_COLORS.free,
] as unknown as ExpressionSpecification;

/**
 * Колір векторних тайлів TomTom Traffic Flow:
 * relative_speed (Orbis v2) або traffic_level (legacy v4) < 0.4 — затор,
 * 0.4–0.7 — тягнучка, >= 0.7 — вільно; закриті ділянки (road_closure) — темно-червоні.
 */
const TRAFFIC_TOMTOM_COLOR_EXPRESSION = [
  'case',
  ['any', ['==', ['get', 'road_closure'], true], ['==', ['get', 'road_closure'], 1]],
  '#7f1d1d',
  [
    'step',
    ['coalesce', ['get', 'relative_speed'], ['get', 'traffic_level'], 1],
    TRAFFIC_COLORS.jam,
    TOMTOM_SLOW_SPEED_THRESHOLD,
    TRAFFIC_COLORS.slow,
    TOMTOM_FREE_SPEED_THRESHOLD,
    TRAFFIC_COLORS.free,
  ],
] as unknown as ExpressionSpecification;

const TRAFFIC_LINE_WIDTH_EXPRESSION = [
  'interpolate',
  ['linear'],
  ['zoom'],
  6,
  1.5,
  10,
  3,
  12,
  5,
  16,
  7,
] as unknown as ExpressionSpecification;

const TRAFFIC_ARROW_SIZE_EXPRESSION = [
  'interpolate',
  ['linear'],
  ['zoom'],
  6,
  0.35,
  10,
  0.45,
  12,
  0.55,
  16,
  0.7,
] as unknown as ExpressionSpecification;

/** Загальні layout-налаштування шару стрілок напрямку вздовж ліній трафіку. */
const TRAFFIC_ARROW_LAYOUT = {
  visibility: 'none',
  'symbol-placement': 'line',
  'symbol-spacing': 60,
  'icon-image': TRAFFIC_ARROW_ICON_ID,
  'icon-size': TRAFFIC_ARROW_SIZE_EXPRESSION,
  'icon-rotation-alignment': 'map',
  'icon-pitch-alignment': 'map',
  'icon-allow-overlap': true,
  'icon-ignore-placement': true,
} as const;

/**
 * Малює іконку камери автофіксації на offscreen-полотні (64×64, pixelRatio 2 → 32 px).
 * Активна (на маршруті) версія — більша, червона, з білою обводкою.
 */
function createCameraIcon(active: boolean): ImageData | null {
  const size = 64;
  const canvas = document.createElement('canvas');
  canvas.width = size;
  canvas.height = size;
  const ctx = canvas.getContext('2d');
  if (!ctx) return null;

  const cx = 32;
  const cy = 32;
  const radius = active ? 29 : 24;

  ctx.beginPath();
  ctx.arc(cx, cy, radius, 0, Math.PI * 2);
  ctx.fillStyle = active ? '#e11d48' : '#f59e0b';
  ctx.fill();
  ctx.lineWidth = active ? 5 : 3;
  ctx.strokeStyle = '#ffffff';
  ctx.stroke();

  // Корпус камери
  ctx.fillStyle = '#ffffff';
  ctx.beginPath();
  ctx.roundRect(cx - 14, cy - 7, 28, 18, 4);
  ctx.fill();
  // Верхній виступ (візир)
  ctx.beginPath();
  ctx.roundRect(cx - 6, cy - 12, 12, 7, 2);
  ctx.fill();
  // Об’єктив
  ctx.beginPath();
  ctx.arc(cx, cy + 2, 5.5, 0, Math.PI * 2);
  ctx.fillStyle = active ? '#e11d48' : '#d97706';
  ctx.fill();
  ctx.beginPath();
  ctx.arc(cx, cy + 2, 2, 0, Math.PI * 2);
  ctx.fillStyle = '#ffffff';
  ctx.fill();

  return ctx.getImageData(0, 0, size, size);
}

/**
 * Стрілка напрямку руху для шару трафіку (64×48, pixelRatio 2 → 32×24 px).
 * Вказує праворуч (+X), а `symbol-placement: 'line'` + `icon-rotation-alignment: 'map'`
 * повертають її вздовж напрямку лінії.
 */
function createTrafficArrowIcon(): ImageData | null {
  const width = 64;
  const height = 48;
  const canvas = document.createElement('canvas');
  canvas.width = width;
  canvas.height = height;
  const ctx = canvas.getContext('2d');
  if (!ctx) return null;

  ctx.beginPath();
  ctx.moveTo(16, 8);
  ctx.lineTo(52, 24);
  ctx.lineTo(16, 40);
  ctx.closePath();
  ctx.fillStyle = '#ffffff';
  ctx.fill();
  ctx.lineWidth = 4;
  ctx.lineJoin = 'round';
  ctx.strokeStyle = '#0f172a';
  ctx.stroke();

  return ctx.getImageData(0, 0, width, height);
}

/**
 * Малює іконку POI на offscreen-полотні (64×64, pixelRatio 2 → 32 px):
 * синє коло для АЗС, сіре — для шиномонтажу/СТО, всередині емодзі типу.
 */
function createPoiIcon(type: 'fuel' | 'tyres'): ImageData | null {
  const size = 64;
  const canvas = document.createElement('canvas');
  canvas.width = size;
  canvas.height = size;
  const ctx = canvas.getContext('2d');
  if (!ctx) return null;

  const cx = 32;
  const cy = 32;
  const radius = 27;
  const fill = type === 'fuel' ? '#0ea5e9' : '#64748b';
  const stroke = type === 'fuel' ? '#0369a1' : '#334155';

  ctx.beginPath();
  ctx.arc(cx, cy, radius, 0, Math.PI * 2);
  ctx.fillStyle = fill;
  ctx.fill();
  ctx.lineWidth = 4;
  ctx.strokeStyle = '#ffffff';
  ctx.stroke();

  ctx.beginPath();
  ctx.arc(cx, cy, radius - 1, 0, Math.PI * 2);
  ctx.lineWidth = 2;
  ctx.strokeStyle = stroke;
  ctx.stroke();

  ctx.font =
    '30px "Segoe UI Emoji", "Apple Color Emoji", "Noto Color Emoji", sans-serif';
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.fillText(POI_TYPE_META[type].icon, cx, cy + 2);

  return ctx.getImageData(0, 0, size, size);
}

/**
 * Стрілка-навігатор водія (96×96, pixelRatio 2 → 48 px). Стрілка вказує
 * на північ (0°), а шар `symbol` повертає її за курсом через `icon-rotate`.
 */
function createDriverIcon(): ImageData | null {
  const size = 96;
  const canvas = document.createElement('canvas');
  canvas.width = size;
  canvas.height = size;
  const ctx = canvas.getContext('2d');
  if (!ctx) return null;

  ctx.translate(size / 2, size / 2);

  ctx.beginPath();
  ctx.moveTo(0, -38);
  ctx.lineTo(30, 34);
  ctx.lineTo(0, 19);
  ctx.lineTo(-30, 34);
  ctx.closePath();
  ctx.shadowColor = 'rgba(15, 23, 42, 0.5)';
  ctx.shadowBlur = 8;
  ctx.shadowOffsetY = 3;
  ctx.fillStyle = '#2563eb';
  ctx.fill();
  ctx.shadowColor = 'transparent';
  ctx.shadowBlur = 0;
  ctx.shadowOffsetY = 0;
  ctx.lineWidth = 7;
  ctx.lineJoin = 'round';
  ctx.strokeStyle = '#ffffff';
  ctx.stroke();

  ctx.beginPath();
  ctx.moveTo(0, -25);
  ctx.lineTo(16, 17);
  ctx.lineTo(0, 8);
  ctx.lineTo(-16, 17);
  ctx.closePath();
  ctx.fillStyle = '#60a5fa';
  ctx.fill();

  return ctx.getImageData(0, 0, size, size);
}

function zoomInterpolate(stops: ReadonlyArray<readonly [number, number]>): ExpressionSpecification {
  const expression: unknown[] = ['interpolate', ['linear'], ['zoom']];
  for (const [zoom, value] of stops) expression.push(zoom, value);
  return expression as unknown as ExpressionSpecification;
}

function roadClassFilter(roadClass: keyof typeof ROADS_LINE_LAYERS): FilterSpecification {
  return ['==', ['get', 'roadClass'], roadClass] as unknown as FilterSpecification;
}

const KNOWN_ROAD_CLASSES = ['M', 'H', 'P', 'T', 'S', 'L'] as const;

/** Будь-який roadClass поза M/H/P/T/S/L (порожній, null або нестандартний). */
function otherRoadClassFilter(): FilterSpecification {
  return [
    'all',
    ...KNOWN_ROAD_CLASSES.map((roadClass) => ['!=', ['get', 'roadClass'], roadClass]),
  ] as unknown as FilterSpecification;
}

/** Підпис траси малюємо лише для сегментів із реальним номером (не для місцевих доріг). */
function hasRoadRefFilter(): FilterSpecification {
  return [
    'all',
    ['has', 'ref'],
    ['!=', ['get', 'ref'], ''],
    ['!=', ['get', 'ref'], 'Без номера'],
  ] as unknown as FilterSpecification;
}

interface RoadLineLayerStyle {
  id: string;
  filter: FilterSpecification;
  minzoom?: number;
  widthStops: ReadonlyArray<readonly [number, number]>;
  opacityStops?: ReadonlyArray<readonly [number, number]>;
}

/**
 * Лінії доріг за категоріями. Усі шари присутні на будь-якому зумі (без minzoom):
 * на загальному масштабі місцеві дороги тонкі й напівпрозорі, а з наближенням
 * стають яскравішими. Жоден сегмент не приховується фільтром за zoom.
 */
const ROAD_LINE_STYLES: ReadonlyArray<RoadLineLayerStyle> = [
  {
    id: ROADS_LINE_LAYERS.L,
    filter: roadClassFilter('L'),
    widthStops: [
      [4, 0.3],
      [7, 0.5],
      [10, 1.2],
      [11, 2.5],
      [14, 3.2],
      [17, 4],
    ],
    opacityStops: [
      [4, 0.18],
      [7, 0.3],
      [10, 0.55],
      [11, 0.8],
      [11.4, 0.95],
    ],
  },
  {
    id: ROADS_LINE_LAYERS.S,
    filter: roadClassFilter('S'),
    widthStops: [
      [4, 0.35],
      [7, 0.6],
      [9, 1.4],
      [10, 2.4],
      [14, 3.6],
      [17, 4.5],
    ],
    opacityStops: [
      [4, 0.2],
      [7, 0.35],
      [9, 0.6],
      [10, 0.8],
      [10.4, 0.95],
    ],
  },
  {
    id: ROADS_LINE_OTHER_LAYER,
    filter: otherRoadClassFilter(),
    widthStops: [
      [4, 0.35],
      [7, 0.6],
      [10, 2],
      [14, 3.2],
      [17, 4],
    ],
    opacityStops: [
      [4, 0.35],
      [7, 0.55],
      [10, 0.9],
    ],
  },
  {
    id: ROADS_LINE_LAYERS.T,
    filter: roadClassFilter('T'),
    widthStops: [
      [4, 0.35],
      [7, 0.8],
      [8, 1.6],
      [8.6, 2.4],
      [10.3, 3.2],
      [11, 4],
      [14, 5.5],
      [17, 6],
    ],
    opacityStops: [
      [4, 0.3],
      [7, 0.5],
      [8.3, 0.95],
    ],
  },
  {
    id: ROADS_LINE_LAYERS.P,
    filter: roadClassFilter('P'),
    widthStops: [
      [4, 0.35],
      [7, 0.8],
      [8.4, 2.4],
      [9, 3],
      [12, 4.2],
      [16, 5],
    ],
    opacityStops: [
      [4, 0.3],
      [7, 0.5],
      [8.3, 0.95],
    ],
  },
  {
    id: ROADS_LINE_LAYERS.H,
    filter: roadClassFilter('H'),
    widthStops: [
      [4, 2.6],
      [5, 3],
      [7, 3.5],
      [9, 4],
      [12, 5],
      [16, 6],
    ],
  },
  {
    id: ROADS_LINE_LAYERS.M,
    filter: roadClassFilter('M'),
    widthStops: [
      [4, 3],
      [5, 3.4],
      [7, 4],
      [9, 4.6],
      [12, 5.5],
      [16, 6.5],
    ],
  },
];

interface RoadLabelLayerStyle {
  id: string;
  filter: FilterSpecification;
  minzoom: number;
  symbolSpacing: number;
  sizeStops: ReadonlyArray<readonly [number, number]>;
  color: string;
}

const ROAD_LABEL_STYLES: ReadonlyArray<RoadLabelLayerStyle> = [
  {
    id: ROADS_LOCAL_LABEL_LAYER,
    filter: ['all', roadClassFilter('T'), hasRoadRefFilter()] as unknown as FilterSpecification,
    minzoom: ZOOM_T_MIN,
    symbolSpacing: 320,
    sizeStops: [
      [ZOOM_T_MIN, 10],
      [12, 11],
      [16, 13],
    ],
    color: '#334155',
  },
  {
    id: ROADS_REGIONAL_LABEL_LAYER,
    filter: ['all', roadClassFilter('P'), hasRoadRefFilter()] as unknown as FilterSpecification,
    minzoom: ZOOM_P_MIN,
    symbolSpacing: 380,
    sizeStops: [
      [ZOOM_P_MIN, 10.5],
      [10, 11.5],
      [16, 13.5],
    ],
    color: '#334155',
  },
  {
    id: ROADS_MAJOR_LABEL_LAYER,
    filter: [
      'all',
      [
        'any',
        ['==', ['get', 'roadClass'], 'M'],
        ['==', ['get', 'roadClass'], 'H'],
      ],
      hasRoadRefFilter(),
    ] as unknown as FilterSpecification,
    minzoom: 5,
    symbolSpacing: 440,
    sizeStops: [
      [5.5, 11],
      [9, 12.5],
      [12, 14],
      [16, 16],
    ],
    color: '#0f172a',
  },
];

/** Додає джерела та шари картки: дороги, виділення, маршрути, камери. */
function addBaseLayers(map: MapLibreMap): void {
  const cameraIcon = createCameraIcon(false);
  if (cameraIcon && !map.hasImage(CAMERA_ICON_ID)) {
    map.addImage(CAMERA_ICON_ID, cameraIcon, { pixelRatio: 2 });
  }
  const activeCameraIcon = createCameraIcon(true);
  if (activeCameraIcon && !map.hasImage(CAMERA_ICON_ACTIVE_ID)) {
    map.addImage(CAMERA_ICON_ACTIVE_ID, activeCameraIcon, { pixelRatio: 2 });
  }
  const fuelPoiIcon = createPoiIcon('fuel');
  if (fuelPoiIcon && !map.hasImage(POI_FUEL_ICON_ID)) {
    map.addImage(POI_FUEL_ICON_ID, fuelPoiIcon, { pixelRatio: 2 });
  }
  const tyresPoiIcon = createPoiIcon('tyres');
  if (tyresPoiIcon && !map.hasImage(POI_TYRES_ICON_ID)) {
    map.addImage(POI_TYRES_ICON_ID, tyresPoiIcon, { pixelRatio: 2 });
  }
  const driverIcon = createDriverIcon();
  if (driverIcon && !map.hasImage(DRIVER_ICON_ID)) {
    map.addImage(DRIVER_ICON_ID, driverIcon, { pixelRatio: 2 });
  }
  const trafficArrowIcon = createTrafficArrowIcon();
  if (trafficArrowIcon && !map.hasImage(TRAFFIC_ARROW_ICON_ID)) {
    map.addImage(TRAFFIC_ARROW_ICON_ID, trafficArrowIcon, { pixelRatio: 2 });
  }

  const routeOverlayIconSize = zoomInterpolate([
    [ROUTE_OVERLAY_MIN_ZOOM, 0.75],
    [11, 0.8],
    [13, 1],
  ]);
  // Ключові точки (АЗС і камери з відомим лімітом) видимі завжди, решта плавно
  // проявляється з zoom 10; колізії прибирає сам MapLibre (sort-key + allow-overlap: false).
  const routeOverlayIconOpacity = [
    'interpolate',
    ['linear'],
    ['zoom'],
    10,
    ['case', ['==', ['get', 'isKey'], true], 1, 0],
    11.5,
    1,
  ] as unknown as ExpressionSpecification;

  // tolerance: 0 вимикає спрощення ліній у тайлах GeoJSON-джерела: інакше короткі
  // місцеві ділянки (~1.5 км) на загальному масштабі згорталися й не рендерилися.
  map.addSource(ROADS_SOURCE, { type: 'geojson', data: EMPTY_DATA, tolerance: 0 });
  map.addSource(ROUTES_SOURCE, { type: 'geojson', data: EMPTY_DATA });
  map.addSource(ROUTE_QUALITY_SOURCE, { type: 'geojson', data: EMPTY_DATA });
  map.addSource(CAMERAS_SOURCE, {
    type: 'geojson',
    data: EMPTY_DATA,
    cluster: true,
    clusterMaxZoom: 12,
    clusterRadius: 48,
  });
  map.addSource(ROUTE_CAMERAS_SOURCE, { type: 'geojson', data: EMPTY_DATA });
  map.addSource(ROUTE_POIS_SOURCE, { type: 'geojson', data: EMPTY_DATA });
  map.addSource(DRIVER_SOURCE, { type: 'geojson', data: EMPTY_DATA });
  map.addSource(PAINT_PREVIEW_SOURCE, { type: 'geojson', data: EMPTY_DATA });
  map.addSource(PAINT_ROUTE_SOURCE, { type: 'geojson', data: EMPTY_DATA });
  map.addSource(ALERTS_SOURCE, { type: 'geojson', data: EMPTY_DATA });
  map.addSource(TRAFFIC_SOURCE, { type: 'geojson', data: EMPTY_DATA, tolerance: 0 });
  if (TOMTOM_TRAFFIC_TILE_URL) {
    map.addSource(TRAFFIC_TOMTOM_SOURCE, {
      type: 'vector',
      tiles: [TOMTOM_TRAFFIC_TILE_URL],
      minzoom: 0,
      maxzoom: 22,
      attribution: 'Трафік © TomTom',
    });
  }

  const roadLayers: LayerSpecification[] = [
    {
      id: ALERTS_FILL_LAYER,
      type: 'fill',
      source: ALERTS_SOURCE,
      filter: ['==', ['get', 'alert'], true],
      layout: { visibility: 'none' },
      paint: {
        'fill-color': '#ef4444',
        'fill-opacity': 0.22,
      },
    },
    {
      id: ALERTS_LINE_LAYER,
      type: 'line',
      source: ALERTS_SOURCE,
      filter: ['==', ['get', 'alert'], true],
      layout: { visibility: 'none', 'line-join': 'round' },
      paint: {
        'line-color': '#dc2626',
        'line-width': 1.5,
        'line-opacity': 0.7,
      },
    },
    {
      id: ROADS_GLOW_LAYER,
      type: 'line',
      source: ROADS_SOURCE,
      filter: ['==', ['get', 'id'], NO_SELECTION],
      layout: { 'line-cap': 'round', 'line-join': 'round' },
      paint: {
        'line-color': '#0ea5e9',
        'line-width': 14,
        'line-opacity': 0.45,
        'line-blur': 3,
      },
    },
    ...ROAD_LINE_STYLES.map<LayerSpecification>((style) => ({
      id: style.id,
      type: 'line',
      source: ROADS_SOURCE,
      filter: style.filter,
      ...(style.minzoom !== undefined ? { minzoom: style.minzoom } : {}),
      layout: { 'line-cap': 'round', 'line-join': 'round' },
      paint: {
        'line-color': ROAD_COLOR_EXPRESSION,
        'line-width': zoomInterpolate(style.widthStops),
        'line-opacity': style.opacityStops ? zoomInterpolate(style.opacityStops) : 0.95,
      },
    })),
    ...ROAD_LABEL_STYLES.map<LayerSpecification>((style) => ({
      id: style.id,
      type: 'symbol',
      source: ROADS_SOURCE,
      filter: style.filter,
      minzoom: style.minzoom,
      layout: {
        'symbol-placement': 'line',
        'text-field': ['get', 'ref'] as unknown as ExpressionSpecification,
        'text-font': ['Open Sans Bold'],
        'text-size': zoomInterpolate(style.sizeStops),
        'symbol-spacing': style.symbolSpacing,
        'text-rotation-alignment': 'map',
        'text-pitch-alignment': 'map',
        'text-max-angle': 30,
        'text-padding': 2,
        'symbol-avoid-edges': true,
      },
      paint: {
        'text-color': style.color,
        'text-halo-color': '#ffffff',
        'text-halo-width': 2,
        'text-halo-blur': 0.5,
      },
    })),
  ];

  // Шар трафіку лежить поверх доріг, але під маршрутами та подіями.
  // Локальний fallback (події на дорогах + базові траси) йде під реальними
  // тайлами TomTom Traffic Flow, які перекривають його там, де є покриття.
  const tomtomTrafficFilter = [
    'any',
    ['has', 'relative_speed'],
    ['has', 'traffic_level'],
  ] as unknown as FilterSpecification;
  const trafficLayers: LayerSpecification[] = [
    {
      id: TRAFFIC_LINE_LAYER,
      type: 'line',
      source: TRAFFIC_SOURCE,
      layout: { visibility: 'none', 'line-cap': 'round', 'line-join': 'round' },
      paint: {
        'line-color': TRAFFIC_LOCAL_COLOR_EXPRESSION,
        'line-width': TRAFFIC_LINE_WIDTH_EXPRESSION,
        'line-opacity': 0.9,
      },
    },
    {
      id: TRAFFIC_ARROW_LAYER,
      type: 'symbol',
      source: TRAFFIC_SOURCE,
      layout: { ...TRAFFIC_ARROW_LAYOUT },
      paint: { 'icon-opacity': 0.95 },
    },
  ];
  if (TOMTOM_TRAFFIC_TILE_URL) {
    trafficLayers.push(
      {
        id: TRAFFIC_TOMTOM_LINE_LAYER,
        type: 'line',
        source: TRAFFIC_TOMTOM_SOURCE,
        'source-layer': TOMTOM_TRAFFIC_SOURCE_LAYER,
        filter: tomtomTrafficFilter,
        layout: { visibility: 'none', 'line-cap': 'round', 'line-join': 'round' },
        paint: {
          'line-color': TRAFFIC_TOMTOM_COLOR_EXPRESSION,
          'line-width': TRAFFIC_LINE_WIDTH_EXPRESSION,
          'line-opacity': 0.85,
        },
      },
      {
        id: TRAFFIC_TOMTOM_ARROW_LAYER,
        type: 'symbol',
        source: TRAFFIC_TOMTOM_SOURCE,
        'source-layer': TOMTOM_TRAFFIC_SOURCE_LAYER,
        filter: tomtomTrafficFilter,
        layout: { ...TRAFFIC_ARROW_LAYOUT },
        paint: { 'icon-opacity': 0.95 },
      },
    );
  }

  const layers: LayerSpecification[] = [
    ...roadLayers,
    ...trafficLayers,
    {
      // Усі невибрані альтернативи сірим, строго під активним маршрутом.
      id: ALTERNATIVE_ROUTES_LAYER,
      type: 'line',
      source: ROUTES_SOURCE,
      filter: ['!=', ['get', 'selected'], true],
      layout: { 'line-cap': 'round', 'line-join': 'round' },
      paint: {
        'line-color': '#64748b',
        'line-width': 6,
        'line-opacity': 0.65,
      },
    },
    {
      // Пройдений шлях: лише один приглушений сірий шар, без яскравої кайми.
      id: ROUTE_PASSED_LAYER,
      type: 'line',
      source: ROUTE_QUALITY_SOURCE,
      filter: ['==', ['get', 'passed'], true],
      layout: { 'line-cap': 'round', 'line-join': 'round' },
      paint: {
        'line-color': '#64748b',
        'line-width': ['interpolate', ['linear'], ['zoom'], 6, 4, 12, 7, 16, 10],
        'line-opacity': 0.4,
      },
    },
    {
      // Кольорова кайма якості покриття по боках майбутнього маршруту (стиль Waze).
      id: ROUTE_QUALITY_CASING_LAYER,
      type: 'line',
      source: ROUTE_QUALITY_SOURCE,
      filter: ['==', ['get', 'passed'], false],
      layout: { 'line-cap': 'round', 'line-join': 'round' },
      paint: {
        'line-color': ['get', 'color'] as unknown as ExpressionSpecification,
        'line-width': ['interpolate', ['linear'], ['zoom'], 6, 8, 12, 14, 16, 18],
        'line-opacity': 1,
      },
    },
    {
      // Вузька голуба серцевина маршруту: крізь неї кайма просвічує з обох боків.
      id: ROUTE_MAIN_CORE_LAYER,
      type: 'line',
      source: ROUTE_QUALITY_SOURCE,
      filter: ['==', ['get', 'passed'], false],
      layout: { 'line-cap': 'round', 'line-join': 'round' },
      paint: {
        'line-color': '#0ea5e9',
        'line-width': ['interpolate', ['linear'], ['zoom'], 6, 4, 12, 7, 16, 10],
        'line-opacity': 1,
      },
    },
    {
      // Етап 15: тонка пунктирна лінія маршруту між точками А і Б.
      id: PAINT_ROUTE_LAYER,
      type: 'line',
      source: PAINT_ROUTE_SOURCE,
      layout: { 'line-cap': 'round', 'line-join': 'round' },
      paint: {
        'line-color': '#2563eb',
        'line-width': 3,
        'line-dasharray': [1.6, 1.4],
        'line-opacity': 0.85,
      },
    },
    {
      // Біла кайма передпрогляду, щоб колір статусу читався на будь-якій підкладці.
      id: PAINT_PREVIEW_CASING_LAYER,
      type: 'line',
      source: PAINT_PREVIEW_SOURCE,
      layout: { 'line-cap': 'round', 'line-join': 'round' },
      paint: {
        'line-color': '#ffffff',
        'line-width': 12,
        'line-opacity': 0.95,
      },
    },
    {
      id: PAINT_PREVIEW_LINE_LAYER,
      type: 'line',
      source: PAINT_PREVIEW_SOURCE,
      layout: { 'line-cap': 'round', 'line-join': 'round' },
      paint: {
        'line-color': ['get', 'color'] as unknown as ExpressionSpecification,
        'line-width': 8,
        'line-opacity': 1,
      },
    },
    {
      id: CAMERAS_CLUSTER_LAYER,
      type: 'circle',
      source: CAMERAS_SOURCE,
      filter: ['has', 'point_count'],
      paint: {
        'circle-color': '#f59e0b',
        'circle-radius': ['step', ['get', 'point_count'], 15, 10, 19, 50, 24, 200, 30],
        'circle-stroke-width': 3,
        'circle-stroke-color': '#ffffff',
        'circle-opacity': 0.96,
      },
    },
    {
      id: CAMERAS_CLUSTER_COUNT_LAYER,
      type: 'symbol',
      source: CAMERAS_SOURCE,
      filter: ['has', 'point_count'],
      layout: {
        'text-field': ['get', 'point_count_abbreviated'],
        'text-font': ['Open Sans Bold'],
        'text-size': 12,
        'text-allow-overlap': true,
      },
      paint: {
        'text-color': '#ffffff',
      },
    },
    {
      id: CAMERAS_POINTS_LAYER,
      type: 'symbol',
      source: CAMERAS_SOURCE,
      filter: ['!', ['has', 'point_count']],
      layout: {
        'icon-image': CAMERA_ICON_ID,
        'icon-size': 0.85,
      },
    },
    {
      id: ROUTE_CAMERAS_LAYER,
      type: 'symbol',
      source: ROUTE_CAMERAS_SOURCE,
      minzoom: ROUTE_OVERLAY_MIN_ZOOM,
      layout: {
        'icon-image': CAMERA_ICON_ACTIVE_ID,
        'icon-size': routeOverlayIconSize,
        'icon-allow-overlap': false,
        'icon-ignore-placement': false,
        'icon-padding': 4,
        'text-allow-overlap': false,
        'symbol-sort-key': ['get', 'priority'] as unknown as ExpressionSpecification,
      },
      paint: {
        'icon-opacity': routeOverlayIconOpacity,
      },
    },
    {
      id: ROUTE_POIS_LAYER,
      type: 'symbol',
      source: ROUTE_POIS_SOURCE,
      minzoom: ROUTE_OVERLAY_MIN_ZOOM,
      layout: {
        'icon-image': [
          'match',
          ['get', 'type'],
          'tyres',
          POI_TYRES_ICON_ID,
          POI_FUEL_ICON_ID,
        ] as unknown as ExpressionSpecification,
        'icon-size': routeOverlayIconSize,
        'icon-allow-overlap': false,
        'icon-ignore-placement': false,
        'icon-padding': 4,
        'text-allow-overlap': false,
        'symbol-sort-key': ['get', 'priority'] as unknown as ExpressionSpecification,
      },
      paint: {
        'icon-opacity': routeOverlayIconOpacity,
      },
    },
    {
      id: DRIVER_ACCURACY_LAYER,
      type: 'fill',
      source: DRIVER_SOURCE,
      filter: ['==', ['get', 'kind'], 'accuracy'],
      paint: {
        'fill-color': '#2563eb',
        'fill-opacity': 0.14,
      },
    },
    {
      id: DRIVER_PULSE_LAYER,
      type: 'line',
      source: DRIVER_SOURCE,
      filter: ['==', ['get', 'kind'], 'accuracy'],
      paint: {
        'line-color': '#3b82f6',
        'line-width': 2,
        'line-opacity': 0.55,
      },
    },
    {
      id: DRIVER_LAYER,
      type: 'symbol',
      source: DRIVER_SOURCE,
      filter: ['==', ['get', 'kind'], 'vehicle'],
      layout: {
        'icon-image': DRIVER_ICON_ID,
        'icon-size': 1,
        'icon-rotate': ['get', 'heading'] as unknown as ExpressionSpecification,
        'icon-rotation-alignment': 'map',
        'icon-pitch-alignment': 'map',
        'icon-allow-overlap': true,
        'icon-ignore-placement': true,
      },
    },
  ];

  for (const layer of layers) {
    map.addLayer(layer);
  }
}

function getGeoJsonSource(map: MapLibreMap, id: string): GeoJSONSource | null {
  const source = map.getSource(id);
  return source ? (source as GeoJSONSource) : null;
}

function applyRoadsData(map: MapLibreMap, roads: RoadsData | null): void {
  if (!roads) return;
  void getGeoJsonSource(map, ROADS_SOURCE)?.setData(roads as unknown as SourceData);
}

function buildRoutesData(
  routes: RouteAlternative[],
  selectedRouteId: string | null,
): SourceData {
  const data = {
    type: 'FeatureCollection',
    features: routes.map((route) => ({
      type: 'Feature',
      id: route.id,
      properties: {
        id: route.id,
        selected: route.id === selectedRouteId,
      },
      geometry: route.geometry,
    })),
  };
  return data as unknown as SourceData;
}

function applyRoutesData(
  map: MapLibreMap,
  routes: RouteAlternative[],
  selectedRouteId: string | null,
): void {
  void getGeoJsonSource(map, ROUTES_SOURCE)?.setData(
    buildRoutesData(routes, selectedRouteId),
  );
}

/** Оновлює кольорові сегменти активного маршруту (якість покриття + пройдений шлях). */
function applyRouteQualityData(map: MapLibreMap, data: RouteDisplayCollection): void {
  void getGeoJsonSource(map, ROUTE_QUALITY_SOURCE)?.setData(data as unknown as SourceData);
}

/** Етап 15: передпрогляд виділених ділянок і лінії маршруту А→Б. */
function applyPaintPreviewData(
  map: MapLibreMap,
  roads: ReadonlyArray<{
    id: string;
    color: string;
    coordinates: LngLatTuple[];
  }>,
  routeGeometry: LineString | null,
): void {
  const previewData = {
    type: 'FeatureCollection',
    features: roads.map((road) => ({
      type: 'Feature',
      id: road.id,
      properties: { id: road.id, color: road.color },
      geometry: { type: 'LineString', coordinates: road.coordinates },
    })),
  };
  void getGeoJsonSource(map, PAINT_PREVIEW_SOURCE)?.setData(
    previewData as unknown as SourceData,
  );

  const routeData = routeGeometry
    ? {
        type: 'FeatureCollection',
        features: [
          {
            type: 'Feature',
            properties: {},
            geometry: routeGeometry,
          },
        ],
      }
    : { type: 'FeatureCollection', features: [] };
  void getGeoJsonSource(map, PAINT_ROUTE_SOURCE)?.setData(routeData as unknown as SourceData);
}

/** Оновлює нативне GeoJSON-джерело POI лише для активного (обраного) маршруту. */
function applyRoutePoisData(
  map: MapLibreMap,
  routes: RouteAlternative[],
  selectedRouteId: string | null,
): void {
  const source = getGeoJsonSource(map, ROUTE_POIS_SOURCE);
  if (!source) return;

  const route = routes.find((item) => item.id === selectedRouteId);
  const pois = route?.pois ?? [];
  const features = pois.map((poi) => {
    // На низькому зумі пріоритетно показуємо АЗС; шиномонтажі проявляються з zoom 10.
    const isKey = poi.type === 'fuel';
    return {
      type: 'Feature',
      id: poi.id,
      properties: {
        id: poi.id,
        type: poi.type,
        name: poi.name,
        km: poi.km,
        isKey,
        priority: isKey ? 0 : 100,
      },
      geometry: {
        type: 'Point',
        coordinates: [poi.lon, poi.lat],
      },
    };
  });

  void source.setData({
    type: 'FeatureCollection',
    features,
  } as unknown as SourceData);
}

interface DriverAnimationState {
  raf: number | null;
  displayed: { lon: number; lat: number } | null;
  heading: number;
}

/** Формує GeoJSON для водія: полігон точності GPS + точка авто з курсом. */
function buildDriverSourceData(
  position: { lon: number; lat: number },
  heading: number,
  accuracyMeters: number,
): SourceData {
  const accuracyKm = Math.min(
    1,
    Math.max(0.005, (Number.isFinite(accuracyMeters) ? accuracyMeters : 20) / 1000),
  );
  const accuracyFeature = circle([position.lon, position.lat], accuracyKm, {
    steps: 32,
    units: 'kilometers',
  });
  accuracyFeature.properties = { kind: 'accuracy' };

  const vehicleFeature = {
    type: 'Feature',
    properties: { kind: 'vehicle', heading: normalizeHeading(heading) },
    geometry: {
      type: 'Point',
      coordinates: [position.lon, position.lat],
    },
  };

  return {
    type: 'FeatureCollection',
    features: [accuracyFeature, vehicleFeature],
  } as unknown as SourceData;
}

/** Оновлює нативне джерело водія в MapLibre. */
function applyDriverData(
  map: MapLibreMap,
  position: { lon: number; lat: number },
  heading: number,
  accuracyMeters: number,
): void {
  void getGeoJsonSource(map, DRIVER_SOURCE)?.setData(
    buildDriverSourceData(position, heading, accuracyMeters),
  );
}

/**
 * Плавно переміщує стрілку авто між попередньою та новою GPS-точкою
 * (easeOutCubic) і повертає її за курсом без стрибків через 360°.
 */
function animateDriverMarker(
  map: MapLibreMap,
  stateRef: { current: DriverAnimationState },
  target: { lon: number; lat: number },
  targetHeading: number,
  accuracyMeters: number,
): void {
  const state = stateRef.current;
  if (state.raf !== null) cancelAnimationFrame(state.raf);

  const from = state.displayed;
  const fromHeading = state.heading;
  const apply = (lon: number, lat: number, heading: number) => {
    state.displayed = { lon, lat };
    state.heading = heading;
    applyDriverData(map, { lon, lat }, heading, accuracyMeters);
  };

  if (!from) {
    state.raf = null;
    apply(target.lon, target.lat, targetHeading);
    return;
  }

  const startedAt = performance.now();
  const step = (now: number) => {
    const progress = Math.min(1, (now - startedAt) / DRIVER_MOVE_DURATION_MS);
    const eased = 1 - Math.pow(1 - progress, 3);
    const lon = from.lon + (target.lon - from.lon) * eased;
    const lat = from.lat + (target.lat - from.lat) * eased;
    const heading = interpolateHeading(fromHeading, targetHeading, eased);
    apply(lon, lat, heading);
    if (progress < 1) {
      state.raf = requestAnimationFrame(step);
    } else {
      state.raf = null;
    }
  };
  state.raf = requestAnimationFrame(step);
}

function applyRoadSelection(map: MapLibreMap, selectedRoadId: string | null): void {
  if (!map.getLayer(ROADS_GLOW_LAYER)) return;
  const filter = [
    '==',
    ['get', 'id'],
    selectedRoadId ?? NO_SELECTION,
  ] as unknown as FilterSpecification;
  map.setFilter(ROADS_GLOW_LAYER, filter);
}

function applyCamerasData(map: MapLibreMap, cameras: CamerasData | null): void {
  if (!cameras) return;
  void getGeoJsonSource(map, CAMERAS_SOURCE)?.setData(cameras as unknown as SourceData);
}

/** Окреме некластеризоване джерело лише для камер активного маршруту. */
function applyHighlightedCameras(
  map: MapLibreMap,
  cameras: CamerasData | null,
  highlightedIds: ReadonlySet<string>,
): void {
  const source = getGeoJsonSource(map, ROUTE_CAMERAS_SOURCE);
  if (!source) return;

  if (!cameras || highlightedIds.size === 0) {
    void source.setData(EMPTY_DATA);
    return;
  }

  const features = cameras.features
    .filter((feature) => highlightedIds.has(feature.properties.id))
    .map((feature) => {
      // Камери з відомим обмеженням швидкості — ключові на низькому зумі.
      const isKey = feature.properties.speedLimit !== null;
      return {
        type: 'Feature',
        id: feature.id,
        properties: {
          ...feature.properties,
          isKey,
          priority: isKey ? 0 : 100,
        },
        geometry: feature.geometry,
      };
    });

  void source.setData({ type: 'FeatureCollection', features } as unknown as SourceData);
}

function applyCameraVisibility(map: MapLibreMap, visible: boolean): void {
  for (const layerId of CAMERA_LAYERS) {
    if (map.getLayer(layerId)) {
      map.setLayoutProperty(layerId, 'visibility', visible ? 'visible' : 'none');
    }
  }
}

function applyAlertsData(
  map: MapLibreMap,
  regions: FeatureCollection<Geometry, { name?: string }> | null | undefined,
  activeRegions: readonly string[] | undefined,
): void {
  const source = getGeoJsonSource(map, ALERTS_SOURCE);
  if (!source) return;
  if (!regions || regions.features.length === 0) {
    void source.setData(EMPTY_DATA);
    return;
  }
  const active = new Set(activeRegions ?? []);
  const features = regions.features.map((feature) => ({
    ...feature,
    properties: {
      ...feature.properties,
      name: feature.properties?.name ?? '',
      alert: active.has(feature.properties?.name ?? ''),
    },
  }));
  void source.setData({ type: 'FeatureCollection', features } as unknown as SourceData);
}

function applyAlertsVisibility(map: MapLibreMap, visible: boolean): void {
  for (const layerId of ALERT_LAYERS) {
    if (map.getLayer(layerId)) {
      map.setLayoutProperty(layerId, 'visibility', visible ? 'visible' : 'none');
    }
  }
}

function applyLocalTrafficData(map: MapLibreMap, data: LocalTrafficCollection): void {
  void getGeoJsonSource(map, TRAFFIC_SOURCE)?.setData(data as unknown as SourceData);
}

function applyTrafficVisibility(map: MapLibreMap, visible: boolean): void {
  for (const layerId of TRAFFIC_LAYERS) {
    if (map.getLayer(layerId)) {
      map.setLayoutProperty(layerId, 'visibility', visible ? 'visible' : 'none');
    }
  }
}

interface CameraPopupPayload {
  address: string;
  speedLimit: number | null;
  direction: string;
}

interface CameraClickFeature {
  geometry?: { type?: string; coordinates?: unknown } | null;
  properties?: unknown;
}

function parseCameraPopupPayload(feature: CameraClickFeature | null | undefined): CameraPopupPayload | null {
  if (!feature?.properties || typeof feature.properties !== 'object') return null;

  const props = feature.properties as Record<string, unknown>;
  const address =
    typeof props.address === 'string' && props.address.trim()
      ? props.address.trim()
      : 'Камера автофіксації';
  const speedRaw = props.speedLimit;
  const speedLimit =
    typeof speedRaw === 'number' && Number.isFinite(speedRaw) && speedRaw > 0
      ? speedRaw
      : null;
  const direction =
    typeof props.direction === 'string' && props.direction.trim()
      ? props.direction.trim()
      : 'не вказано';

  return { address, speedLimit, direction };
}

function getPointCoordinates(
  feature: CameraClickFeature | null | undefined,
): LngLatTuple | null {
  const geometry = feature?.geometry;
  if (!geometry || geometry.type !== 'Point' || !Array.isArray(geometry.coordinates)) {
    return null;
  }
  const lng = Number(geometry.coordinates[0]);
  const lat = Number(geometry.coordinates[1]);
  return Number.isFinite(lng) && Number.isFinite(lat) ? [lng, lat] : null;
}

function createCameraPopupContent(payload: CameraPopupPayload): HTMLDivElement {
  const root = document.createElement('div');
  root.className = 'vialy-camera-popup';

  const badge = document.createElement('div');
  badge.className = 'vialy-camera-popup__badge';
  badge.textContent = 'Камера автофіксації';
  root.appendChild(badge);

  const title = document.createElement('div');
  title.className = 'vialy-camera-popup__title';
  title.textContent = payload.address;
  root.appendChild(title);

  const limit = document.createElement('div');
  limit.className = 'vialy-camera-popup__limit';
  limit.textContent =
    payload.speedLimit !== null
      ? `Обмеження: ${payload.speedLimit} км/год`
      : 'Обмеження швидкості не вказано';
  root.appendChild(limit);

  const direction = document.createElement('div');
  direction.className = 'vialy-camera-popup__direction';
  direction.textContent = `Напрямок: ${payload.direction}`;
  root.appendChild(direction);

  return root;
}

/** Маркер живої події: яскрава кругла кнопка з емодзі типу. */
function createEventMarkerElement(event: RoadEvent): HTMLButtonElement {
  const meta = getRoadEventTypeMeta(event.type);
  const element = document.createElement('button');
  element.type = 'button';
  element.className = `vialy-event-marker vialy-event-marker--${event.type}`;
  element.title = meta.label;
  element.setAttribute(
    'aria-label',
    `Подія на дорозі: ${meta.label}${event.comment ? ` — ${event.comment}` : ''}`,
  );

  const emoji = document.createElement('span');
  emoji.className = 'vialy-event-marker__emoji';
  emoji.setAttribute('aria-hidden', 'true');
  emoji.textContent = meta.emoji;
  element.appendChild(emoji);

  return element;
}

/** Мінімалістична SVG-іконка підвісного мосту для DOM-маркера MapLibre. */
function createBridgeMarkerIcon(): SVGSVGElement {
  const namespace = 'http://www.w3.org/2000/svg';
  const svg = document.createElementNS(namespace, 'svg');
  svg.setAttribute('viewBox', '0 0 24 24');
  svg.setAttribute('fill', 'none');
  svg.setAttribute('stroke', 'currentColor');
  svg.setAttribute('stroke-width', '1.8');
  svg.setAttribute('stroke-linecap', 'round');
  svg.setAttribute('stroke-linejoin', 'round');
  svg.setAttribute('aria-hidden', 'true');
  svg.setAttribute('class', 'vialy-bridge-marker__icon');

  const paths = [
    'M2 17h20',
    'M6.5 17V7',
    'M17.5 17V7',
    'M2 13 6.5 7c3 4 8 4 11 0L22 13',
    'M9.8 11.2V17',
    'M14.2 11.2V17',
  ];
  for (const d of paths) {
    const path = document.createElementNS(namespace, 'path');
    path.setAttribute('d', d);
    svg.appendChild(path);
  }
  return svg;
}

/** Маркер мосту: кругла біла бейдж-іконка з кольоровою обводкою стану. */
function createBridgeMarkerElement(bridge: Bridge): HTMLButtonElement {
  const severity = getBridgeSeverity(bridge);
  const severityLabel = getBridgeSeverityLabel(severity);
  const element = document.createElement('button');
  element.type = 'button';
  element.className = `vialy-bridge-marker vialy-bridge-marker--${severity}`;
  element.title = `${bridge.name} — ${severityLabel}`;
  element.setAttribute(
    'aria-label',
    `Міст ${bridge.name}: ${severityLabel}. Відкрити картку мосту`,
  );
  element.appendChild(createBridgeMarkerIcon());
  return element;
}

/** Мости показуємо лише при наближенні до міста, щоб значки не зливалися на zoom < 10. */
const BRIDGE_MARKERS_MIN_ZOOM = 10;

function applyBridgeMarkerVisibility(element: HTMLElement, visible: boolean): void {
  element.style.opacity = visible ? '1' : '0';
  element.style.pointerEvents = visible ? '' : 'none';
  element.tabIndex = visible ? 0 : -1;
  if (visible) {
    element.removeAttribute('aria-hidden');
  } else {
    element.setAttribute('aria-hidden', 'true');
  }
}

function getBridgeMarkerKey(bridge: Bridge): string {
  return [
    bridge.name,
    bridge.rightBank,
    bridge.leftBank,
    bridge.publicTransport,
    bridge.metro,
    bridge.pedestrian,
  ].join('|');
}

/** Вміст попапа POI: тип, назва мережі та кілометр від старту маршруту. */
function createPoiPopupContent(poi: RoutePoi): HTMLDivElement {
  const meta = POI_TYPE_META[poi.type];
  const root = document.createElement('div');
  root.className = 'vialy-poi-popup';

  const badge = document.createElement('div');
  badge.className = 'vialy-poi-popup__badge';
  badge.textContent = `${meta.icon} ${meta.label}`;
  root.appendChild(badge);

  const title = document.createElement('div');
  title.className = 'vialy-poi-popup__title';
  title.textContent = formatPoiMarkerLabel(poi);
  root.appendChild(title);

  return root;
}

function formatEventAddedAgo(createdAt: string): string {
  const createdMs = new Date(createdAt).getTime();
  if (!Number.isFinite(createdMs)) return 'щойно';
  const minutes = Math.max(0, Math.floor((Date.now() - createdMs) / 60_000));
  return minutes === 0 ? 'щойно' : `${minutes} хв тому`;
}

function formatEventRemaining(expiresAt: string): string {
  const expiresMs = new Date(expiresAt).getTime();
  if (!Number.isFinite(expiresMs)) return 'через невідомий час';
  const remainingMs = expiresMs - Date.now();
  if (remainingMs <= 0) return 'термін дії минув';
  const totalMinutes = Math.max(1, Math.ceil(remainingMs / 60_000));
  if (totalMinutes < 60) return `через ${totalMinutes} хв`;
  const hours = Math.floor(totalMinutes / 60);
  const minutes = totalMinutes % 60;
  return minutes > 0 ? `через ${hours} год ${minutes} хв` : `через ${hours} год`;
}

interface EventPopupRenderOptions {
  disabled: boolean;
  errorMessage: string | null;
  flagged: boolean;
  flagging: boolean;
  onVote: (vote: RoadEventVote) => void;
  onFlag: () => void;
}

function renderEventPopupContent(
  root: HTMLDivElement,
  event: RoadEvent,
  options: EventPopupRenderOptions,
): void {
  const meta = getRoadEventTypeMeta(event.type);
  root.replaceChildren();

  const header = document.createElement('div');
  header.className = 'vialy-event-popup__header';
  const emoji = document.createElement('span');
  emoji.className = 'vialy-event-popup__emoji';
  emoji.setAttribute('aria-hidden', 'true');
  emoji.textContent = meta.emoji;
  const title = document.createElement('span');
  title.className = 'vialy-event-popup__title';
  title.textContent = meta.label;
  header.append(emoji, title);
  root.appendChild(header);

  if (event.comment) {
    const comment = document.createElement('p');
    comment.className = 'vialy-event-popup__comment';
    comment.textContent = event.comment;
    root.appendChild(comment);
  }

  const added = document.createElement('p');
  added.className = 'vialy-event-popup__meta';
  added.textContent = `Додано ${formatEventAddedAgo(event.createdAt)}`;
  root.appendChild(added);

  const remaining = document.createElement('p');
  remaining.className = 'vialy-event-popup__meta';
  remaining.textContent = `Зникне ${formatEventRemaining(event.expiresAt)}`;
  root.appendChild(remaining);

  const confirmations = document.createElement('p');
  confirmations.className = 'vialy-event-popup__confirmations';
  confirmations.textContent = `Підтверджень: ${event.confirmations}`;
  root.appendChild(confirmations);

  const actions = document.createElement('div');
  actions.className = 'vialy-event-popup__actions';

  const confirmButton = document.createElement('button');
  confirmButton.type = 'button';
  confirmButton.className = 'vialy-event-popup__vote vialy-event-popup__vote--confirm';
  confirmButton.textContent = options.disabled ? '⏳ Актуально' : '👍 Актуально';
  confirmButton.disabled = options.disabled;
  confirmButton.addEventListener('click', () => options.onVote('confirm'));

  const cleanButton = document.createElement('button');
  cleanButton.type = 'button';
  cleanButton.className = 'vialy-event-popup__vote vialy-event-popup__vote--clean';
  cleanButton.textContent = options.disabled ? '⏳ Вже чисто' : '👎 Вже чисто';
  cleanButton.disabled = options.disabled;
  cleanButton.addEventListener('click', () => options.onVote('clean'));

  actions.append(confirmButton, cleanButton);
  root.appendChild(actions);

  const footer = document.createElement('div');
  footer.className = 'vialy-event-popup__footer';

  const flagButton = document.createElement('button');
  flagButton.type = 'button';
  flagButton.className = 'vialy-event-popup__flag';
  flagButton.textContent = options.flagged
    ? '🚩 Скаргу надіслано'
    : options.flagging
      ? '⏳ Надсилаємо скаргу…'
      : '🚩 Поскаржитись';
  flagButton.disabled = options.flagged || options.flagging || options.disabled;
  flagButton.setAttribute(
    'aria-label',
    options.flagged ? 'Ви вже поскаржилися на цю подію' : 'Поскаржитися на цю подію',
  );
  flagButton.addEventListener('click', () => options.onFlag());
  footer.appendChild(flagButton);
  root.appendChild(footer);

  if (options.errorMessage) {
    const error = document.createElement('p');
    error.className = 'vialy-event-popup__error';
    error.setAttribute('role', 'alert');
    error.textContent = options.errorMessage;
    root.appendChild(error);
  }
}

function getCoordinatesBounds(
  coordinates: ReadonlyArray<ReadonlyArray<number>>,
): [[number, number], [number, number]] | null {
  let minLng = Number.POSITIVE_INFINITY;
  let minLat = Number.POSITIVE_INFINITY;
  let maxLng = Number.NEGATIVE_INFINITY;
  let maxLat = Number.NEGATIVE_INFINITY;

  for (const position of coordinates) {
    const lng = position[0];
    const lat = position[1];
    if (typeof lng !== 'number' || typeof lat !== 'number') continue;
    if (lng < minLng) minLng = lng;
    if (lng > maxLng) maxLng = lng;
    if (lat < minLat) minLat = lat;
    if (lat > maxLat) maxLat = lat;
  }

  if (!Number.isFinite(minLng) || !Number.isFinite(minLat)) return null;
  return [
    [minLng, minLat],
    [maxLng, maxLat],
  ];
}

/** Підганяє камеру під обраний маршрут, враховуючи панелі поверх карти. */
function fitMapToRoute(map: MapLibreMap, route: RouteAlternative): void {
  const bounds = getCoordinatesBounds(route.geometry.coordinates);
  if (!bounds) return;

  const isDesktop = window.matchMedia('(min-width: 768px)').matches;
  const viewportHeight = window.innerHeight || 800;

  map.fitBounds(bounds, {
    padding: isDesktop
      ? { top: 80, bottom: 80, left: 460, right: 120 }
      : { top: Math.min(340, Math.round(viewportHeight * 0.42)), bottom: 72, left: 24, right: 24 },
    duration: 800,
    maxZoom: 13,
  });
}

/** Центр обмежувального прямокутника лінії — ціль для flyTo. */
function getGeometryCenter(
  coordinates: ReadonlyArray<ReadonlyArray<number>>,
): LngLatTuple | null {
  const bounds = getCoordinatesBounds(coordinates);
  if (!bounds) return null;
  return [(bounds[0][0] + bounds[1][0]) / 2, (bounds[0][1] + bounds[1][1]) / 2];
}

/** Плавно наближає карту до ділянки з урахуванням відкритої картки праворуч/знизу. */
function flyToRoad(map: MapLibreMap, road: RoadFeature): void {
  const center = getGeometryCenter(road.geometry.coordinates);
  if (!center) return;

  const isDesktop = window.matchMedia('(min-width: 768px)').matches;
  const viewportHeight = window.innerHeight || 800;

  map.flyTo({
    center,
    zoom: 10.5,
    duration: 1500,
    essential: true,
    padding: isDesktop
      ? { top: 0, bottom: 0, left: 0, right: 380 }
      : { top: 0, bottom: Math.min(420, Math.round(viewportHeight * 0.48)), left: 0, right: 0 },
  });
}

/** Підганяє камеру під усі ділянки траси з урахуванням панелей поверх карти. */
function fitMapToRoadRef(map: MapLibreMap, features: RoadFeature[]): void {
  const coordinates = features.flatMap((feature) => feature.geometry.coordinates);
  const bounds = getCoordinatesBounds(coordinates);
  if (!bounds) return;

  const isDesktop = window.matchMedia('(min-width: 768px)').matches;
  map.fitBounds(bounds, {
    padding: isDesktop
      ? { top: 80, bottom: 80, left: 460, right: 80 }
      : { top: 96, bottom: 110, left: 28, right: 28 },
    duration: 1200,
    maxZoom: 11,
  });
}

function createMarkerElement(kind: 'origin' | 'destination'): HTMLDivElement {
  const element = document.createElement('div');
  element.className = `vialy-marker vialy-marker--${kind}`;
  element.setAttribute('aria-hidden', 'true');
  return element;
}

/** Круглий маркер точки А / Б у режимі «Оцінити дорогу». */
function createPaintMarkerElement(kind: 'a' | 'b'): HTMLDivElement {
  const element = document.createElement('div');
  element.className = `vialy-paint-marker vialy-paint-marker--${kind}`;
  element.textContent = kind === 'a' ? 'А' : 'Б';
  element.setAttribute('aria-hidden', 'true');
  return element;
}

export default function MapCanvas({
  roads,
  cameras,
  showCameras,
  showAlerts = false,
  alertsRegions = null,
  activeAlertRegions = [],
  showTraffic = false,
  highlightedCameraIds,
  routes,
  selectedRouteId,
  onRouteSelect,
  focusedPoi = null,
  selectedRoadId,
  focusRoadId,
  focusRef,
  origin,
  destination,
  roadEvents,
  bridges = [],
  focusedBridge = null,
  onBridgeSelect,
  onVoteRoadEvent,
  onFlagRoadEvent,
  onMapCenterChange,
  onDriverFixChange,
  onDeadReckoningChange,
  deadReckoningRequest = 0,
  searchPanelCollapsed = true,
  paintActive = false,
  paintSelectionMode = 'route',
  paintColor = '#22c55e',
  paintSelectedIds = [],
  paintRouteGeometry = null,
  paintPointA = null,
  paintPointB = null,
  onPaintRoutePoint,
  onPaintBrushPick,
  onRoadsLoaded,
  onLocalRoadsLoaded,
  onRoadsError,
  onCamerasLoaded,
  onRoadSelect,
  onBackgroundClick,
}: MapCanvasProps) {
  const containerRef = useRef<HTMLDivElement | null>(null);
  const mapRef = useRef<MapLibreMap | null>(null);
  const maplibreRef = useRef<MapLibreModule | null>(null);
  const layersReadyRef = useRef(false);
  const fetchStartedRef = useRef(false);
  const camerasFetchStartedRef = useRef(false);
  /** Ліниво створений завантажувач L-чанків (кеш + in-flight запити). */
  const localRoadsLoaderRef = useRef<LocalRoadsLoader | null>(null);
  const popupRef = useRef<Popup | null>(null);
  const eventPopupRef = useRef<{ popup: Popup; eventId: number } | null>(null);
  const poiPopupRef = useRef<{ popup: Popup; poiId: string } | null>(null);
  const lastFocusedRoadIdRef = useRef<string | null>(null);
  const lastFocusedRefRef = useRef<string | null>(null);
  const markersRef = useRef<{ origin: Marker | null; destination: Marker | null }>({
    origin: null,
    destination: null,
  });
  const eventMarkersRef = useRef<Map<number, Marker>>(new Map());
  const bridgeMarkersRef = useRef<Map<string, { marker: Marker; key: string }>>(new Map());
  const paintMarkersRef = useRef<{ a: Marker | null; b: Marker | null }>({
    a: null,
    b: null,
  });

  // Геопозиція водія, режим ведення по карті та попередження (етап 13).
  const [gpsActive, setGpsActive] = useState(false);
  const [gpsFix, setGpsFix] = useState<DriverFix | null>(null);
  const [gpsError, setGpsError] = useState<string | null>(null);
  const [navMode, setNavMode] = useState<NavigationMode>('off');
  const [navAlert, setNavAlert] = useState<NavigationAlert | null>(null);
  const [soundEnabled, setSoundEnabled] = useState(true);

  // Етап 19: інерційна навігація без GPS (РЕБ / тунелі / заздалегідь спланована поїздка).
  const [isDeadReckoning, setIsDeadReckoning] = useState(false);
  const [drPaused, setDrPaused] = useState(false);
  const [virtualSpeedKmh, setVirtualSpeedKmh] = useState(80);
  const [drProgressKm, setDrProgressKm] = useState(0);
  const [drMapDetached, setDrMapDetached] = useState(false);

  const watchIdRef = useRef<number | null>(null);
  const gpsActiveRef = useRef(false);
  const gpsFixRef = useRef<DriverFix | null>(null);
  const navModeRef = useRef<NavigationMode>('off');
  const soundEnabledRef = useRef(true);
  const hazardsRef = useRef<RouteHazard[]>([]);
  const alertedHazardKeysRef = useRef<Set<string>>(new Set());
  const alertTimerRef = useRef<number | null>(null);
  const wakeLockRef = useRef<ScreenWakeLockSentinelLike | null>(null);
  const pulseRafRef = useRef<number | null>(null);
  const isDeadReckoningRef = useRef(false);
  const drManualRef = useRef(false);
  const drPausedRef = useRef(false);
  const virtualSpeedRef = useRef(80);
  const drCruiseSpeedRef = useRef(80);
  const drProgressRef = useRef(0);
  const drMapDetachedRef = useRef(false);
  const lastValidGpsFixRef = useRef<DriverFix | null>(null);
  const lastValidGpsAtRef = useRef(0);
  const lastValidGpsProgressKmRef = useRef<number | null>(null);
  const lastValidGpsSpeedKmhRef = useRef<number | null>(null);
  const wasFollowingRouteRef = useRef(false);
  const recoveryStreakRef = useRef(0);
  const lastMotionSpeedShownRef = useRef(80);
  const driverAnimRef = useRef<DriverAnimationState>({
    raf: null,
    displayed: null,
    heading: 0,
  });

  useEffect(() => {
    navModeRef.current = navMode;
  }, [navMode]);

  useEffect(() => {
    soundEnabledRef.current = soundEnabled;
  }, [soundEnabled]);

  const selectedRoute = useMemo(
    () => routes.find((route) => route.id === selectedRouteId) ?? null,
    [routes, selectedRouteId],
  );

  /** Інерційний прогрес по маршруту та синтетична фіксація для стрілки (етап 19). */
  const drProgress = useMemo<RouteProgress | null>(() => {
    if (!isDeadReckoning || !selectedRoute) return null;
    return buildDeadReckoningProgress(selectedRoute, drProgressKm);
  }, [isDeadReckoning, selectedRoute, drProgressKm]);

  const drFix = useMemo<DriverFix | null>(() => {
    if (!isDeadReckoning || !selectedRoute) return null;
    return buildDeadReckoningFix(selectedRoute, drProgressKm, virtualSpeedKmh, 15);
  }, [isDeadReckoning, selectedRoute, drProgressKm, virtualSpeedKmh]);

  /** Прогрес водія по активному маршруту (км, час, прив'язка до дороги). */
  const navProgress = useMemo<RouteProgress | null>(() => {
    if (drProgress) return drProgress;
    if (!selectedRoute || !gpsFix) return null;
    return computeRouteProgress(selectedRoute, gpsFix);
  }, [drProgress, selectedRoute, gpsFix]);

  /** Активна позиція для стрілки авто: інерційна або реальна GPS. */
  const displayFix = isDeadReckoning ? drFix : gpsFix;

  const routeHazards = useMemo<RouteHazard[]>(
    () => (selectedRoute ? collectRouteHazards(selectedRoute) : []),
    [selectedRoute],
  );

  // Кольорові сегменти активного маршруту за рейтингом трас під ним (етап 14).
  const routeQualitySegments = useMemo<RouteQualitySegment[]>(
    () =>
      selectedRoute
        ? buildRouteQualitySegments(selectedRoute, roads?.features ?? [])
        : [],
    [selectedRoute, roads],
  );

  // Під час ведення водія ділимо маршрут на пройдену (сіру) та майбутню (кольорову)
  // частини навколо позиції стрілки.
  const splitProgressKm =
    navMode !== 'off' && navProgress?.isSnapped ? navProgress.progressKm : null;
  const routeDisplayData = useMemo<RouteDisplayCollection>(
    () =>
      selectedRoute
        ? splitRouteSegmentsAtProgress(selectedRoute, routeQualitySegments, splitProgressKm)
        : { type: 'FeatureCollection', features: [] },
    [selectedRoute, routeQualitySegments, splitProgressKm],
  );

  // Етап 21: локальний автоматичний шар трафіку (головні дороги + активні ДТП/ремонти).
  // Працює як fallback під тайлами TomTom і показує події навіть поза їх покриттям.
  const localTrafficData = useMemo<LocalTrafficCollection>(() => {
    if (!showTraffic || !roads) {
      return { type: 'FeatureCollection', features: [] };
    }
    return buildLocalTrafficData(roads.features, roadEvents);
  }, [showTraffic, roads, roadEvents]);

  // Етап 15: передпрогляд виділених у режимі «Оцінити відрізок» ділянок.
  const paintPreviewSegments = useMemo<
    Array<{ id: string; color: string; coordinates: LngLatTuple[] }>
  >(() => {
    if (!paintActive || paintSelectedIds.length === 0 || !roads) return [];
    const wanted = new Set(paintSelectedIds);
    const segments: Array<{ id: string; color: string; coordinates: LngLatTuple[] }> = [];
    for (const feature of roads.features) {
      const id = feature.properties.id;
      if (!wanted.has(id)) continue;
      const coordinates = feature.geometry?.coordinates;
      if (!Array.isArray(coordinates) || coordinates.length < 2) continue;
      segments.push({
        id,
        color: paintColor,
        coordinates: coordinates as LngLatTuple[],
      });
    }
    return segments;
  }, [paintActive, paintSelectedIds, paintColor, roads]);

  // Останні дані передпрогляду для обробника load (він створюється один раз).
  const paintPreviewSegmentsRef = useRef(paintPreviewSegments);
  useEffect(() => {
    paintPreviewSegmentsRef.current = paintPreviewSegments;
  }, [paintPreviewSegments]);
  const paintRouteGeometryRef = useRef(paintRouteGeometry);
  useEffect(() => {
    paintRouteGeometryRef.current = paintRouteGeometry;
  }, [paintRouteGeometry]);
  const alertsRegionsRef = useRef(alertsRegions);
  useEffect(() => {
    alertsRegionsRef.current = alertsRegions;
  }, [alertsRegions]);
  const activeAlertRegionsRef = useRef(activeAlertRegions);
  useEffect(() => {
    activeAlertRegionsRef.current = activeAlertRegions;
  }, [activeAlertRegions]);

  useEffect(() => {
    hazardsRef.current = routeHazards;
  }, [routeHazards]);

  useEffect(() => {
    alertedHazardKeysRef.current = new Set();
    if (typeof window !== 'undefined' && 'speechSynthesis' in window) {
      try {
        window.speechSynthesis.cancel();
      } catch {
        // Необов'язково.
      }
    }
  }, [selectedRouteId]);

  /** Актуальні пропси для обробників картки, які створюються один раз. */
  const latestRef = useRef({
    roads,
    cameras,
    showCameras,
    showAlerts,
    showTraffic,
    highlightedCameraIds,
    routes,
    selectedRouteId,
    onRouteSelect,
    selectedRoadId,
    focusRoadId,
    focusRef,
    origin,
    destination,
    roadEvents,
    bridges,
    onBridgeSelect,
    onVoteRoadEvent,
    onFlagRoadEvent,
    onMapCenterChange,
    onDriverFixChange,
    paintActive,
    paintSelectionMode,
    paintPointA,
    paintPointB,
    onPaintRoutePoint,
    onPaintBrushPick,
    onRoadsLoaded,
    onLocalRoadsLoaded,
    onRoadsError,
    onCamerasLoaded,
    onRoadSelect,
    onBackgroundClick,
    routeDisplayData,
    localTrafficData,
  });

  useEffect(() => {
    latestRef.current = {
      roads,
      cameras,
      showCameras,
      showAlerts,
      showTraffic,
      highlightedCameraIds,
      routes,
      selectedRouteId,
      onRouteSelect,
      selectedRoadId,
      focusRoadId,
      focusRef,
      origin,
      destination,
      roadEvents,
      bridges,
      onBridgeSelect,
      onVoteRoadEvent,
      onFlagRoadEvent,
      onMapCenterChange,
      onDriverFixChange,
      paintActive,
      paintSelectionMode,
      paintPointA,
      paintPointB,
      onPaintRoutePoint,
      onPaintBrushPick,
      onRoadsLoaded,
      onLocalRoadsLoaded,
      onRoadsError,
      onCamerasLoaded,
      onRoadSelect,
      onBackgroundClick,
      routeDisplayData,
      localTrafficData,
    };
  });

  const closeCameraPopup = useCallback(() => {
    popupRef.current?.remove();
    popupRef.current = null;
    eventPopupRef.current = null;
    poiPopupRef.current = null;
  }, []);

  /** Показує та озвучує попередження про камери/події для позиції на маршруті. */
  const processNavigationAlerts = useCallback((progressKm: number) => {
    // Камери: окремі етапи за 500 м (голос) і за 100 м (4 бипи + голос).
    const cameraPending = collectCameraStageAlerts(
      hazardsRef.current,
      progressKm,
      alertedHazardKeysRef.current,
    );
    // Події на дорозі: попередження в межах 600 м, як і раніше.
    const eventPending = collectPendingNavigationAlerts(
      hazardsRef.current.filter((hazard) => hazard.kind === 'event'),
      progressKm,
      alertedHazardKeysRef.current,
    );
    if (cameraPending.length === 0 && eventPending.length === 0) return;

    const nearest: CameraStageAlert | NavigationAlert =
      cameraPending.length > 0 &&
      (eventPending.length === 0 ||
        cameraPending[0].distanceMeters <= eventPending[0].distanceMeters)
        ? cameraPending[0]
        : eventPending[0];

    const isCameraStage = 'stage' in nearest;
    if (isCameraStage) {
      const cameraAlert = nearest as CameraStageAlert;
      alertedHazardKeysRef.current.add(cameraAlert.alertKey);
      // Ближній етап поглинає далекий, щоб не було двох озвучек поспіль.
      if (cameraAlert.stage === 'near') {
        alertedHazardKeysRef.current.add(getCameraAlertKey(cameraAlert.id, 'far'));
      }
    } else {
      alertedHazardKeysRef.current.add(nearest.key);
    }

    const bannerAlert: NavigationAlert = nearest;
    setNavAlert(bannerAlert);
    if (alertTimerRef.current !== null) window.clearTimeout(alertTimerRef.current);
    alertTimerRef.current = window.setTimeout(() => {
      alertTimerRef.current = null;
      setNavAlert((currentAlert) =>
        currentAlert && currentAlert.key === nearest.key ? null : currentAlert,
      );
    }, NAV_ALERT_VISIBLE_MS);

    if (isCameraStage) {
      const cameraAlert = nearest as CameraStageAlert;
      if (soundEnabledRef.current) {
        if (cameraAlert.stage === 'far') {
          speakNavigationMessage(cameraAlert.voiceText);
        } else {
          playCameraNearBeeps();
          const voiceText = cameraAlert.voiceText;
          // Даємо 4 бипам відзвучати й одразу озвучуємо коротку фразу.
          window.setTimeout(() => {
            if (soundEnabledRef.current) speakNavigationMessage(voiceText);
          }, 560);
        }
      }
      if (typeof navigator.vibrate === 'function') {
        navigator.vibrate(cameraAlert.stage === 'far' ? 70 : [60, 50, 60, 50, 60, 50, 60]);
      }
    } else {
      if (soundEnabledRef.current) playNavigationBeep(nearest.kind);
      if (typeof navigator.vibrate === 'function') {
        navigator.vibrate(nearest.kind === 'camera' ? 80 : [80, 60, 80]);
      }
    }
  }, []);

  /** Вмикає інерційний режим без GPS (автоматично або кнопкою «Їхати без GPS»). */
  const enterDeadReckoning = useCallback(
    (options?: { manual?: boolean; initialProgressKm?: number | null }) => {
      if (isDeadReckoningRef.current) return;
      const current = latestRef.current;
      const route =
        current.routes.find((item) => item.id === current.selectedRouteId) ?? null;
      if (!route) return;
      const totalKm = getRouteTotalKm(route);
      if (totalKm === null) return;

      const cruise = getDefaultCruiseSpeedKmh(route);
      const rawStart =
        typeof options?.initialProgressKm === 'number' &&
        Number.isFinite(options.initialProgressKm)
          ? options.initialProgressKm
          : (lastValidGpsProgressKmRef.current ?? 0);
      const startKm = Math.min(totalKm, Math.max(0, rawStart));
      const selectedSpeed = selectVirtualSpeedKmh(lastValidGpsSpeedKmhRef.current, cruise);

      drCruiseSpeedRef.current = cruise;
      virtualSpeedRef.current = selectedSpeed.speedKmh;
      lastMotionSpeedShownRef.current = selectedSpeed.speedKmh;
      drProgressRef.current = startKm;
      drPausedRef.current = false;
      isDeadReckoningRef.current = true;
      drManualRef.current = options?.manual === true;
      recoveryStreakRef.current = 0;
      drMapDetachedRef.current = false;
      lastValidGpsAtRef.current = Date.now();
      setVirtualSpeedKmh(selectedSpeed.speedKmh);
      setDrProgressKm(startKm);
      setDrPaused(false);
      setDrMapDetached(false);
      setIsDeadReckoning(true);
      setGpsError(null);

      if (options?.manual && navModeRef.current === 'off') {
        navModeRef.current = 'course_up';
        setNavMode('course_up');
      }
      processNavigationAlerts(startKm);
    },
    [processNavigationAlerts],
  );

  /** Плавно повертає звичайне GPS-ведення після 3 валідних точок у радіусі 150 м. */
  const exitDeadReckoning = useCallback(
    (fix: DriverFix, progress: RouteProgress) => {
      isDeadReckoningRef.current = false;
      drManualRef.current = false;
      recoveryStreakRef.current = 0;
      drPausedRef.current = false;
      drMapDetachedRef.current = false;
      setIsDeadReckoning(false);
      setDrPaused(false);
      setDrMapDetached(false);
      gpsFixRef.current = fix;
      setGpsFix(fix);
      latestRef.current.onDriverFixChange?.(fix);
      lastValidGpsFixRef.current = fix;
      lastValidGpsAtRef.current = Date.now();
      lastValidGpsProgressKmRef.current = progress.progressKm;
      wasFollowingRouteRef.current =
        progress.distanceToRouteMeters <= ANTI_SPOOF_MAX_ROUTE_DISTANCE_METERS;
      if (fix.speed !== null && Number.isFinite(fix.speed)) {
        lastValidGpsSpeedKmhRef.current = fix.speed * 3.6;
      }
      processNavigationAlerts(progress.progressKm);
    },
    [processNavigationAlerts],
  );

  /** Вимикає інерційний режим без спроби відновити GPS (напр., водій вимкнув навігацію). */
  const cancelDeadReckoning = useCallback(() => {
    if (!isDeadReckoningRef.current) return;
    isDeadReckoningRef.current = false;
    drManualRef.current = false;
    recoveryStreakRef.current = 0;
    drPausedRef.current = false;
    drMapDetachedRef.current = false;
    setIsDeadReckoning(false);
    setDrPaused(false);
    setDrMapDetached(false);
  }, []);

  /** Обробляє нову GPS-фіксацію: фільтр спуфінгу, маркер, «Моє місцезнаходження» та попередження. */
  const applyGeolocationFix = useCallback(
    (position: GeolocationPosition) => {
      const coords = position.coords;
      const rawHeading = coords.heading;
      const rawSpeed = coords.speed;
      const fix: DriverFix = {
        lon: coords.longitude,
        lat: coords.latitude,
        accuracy:
          typeof coords.accuracy === 'number' && Number.isFinite(coords.accuracy)
            ? coords.accuracy
            : 20,
        heading:
          typeof rawHeading === 'number' && Number.isFinite(rawHeading) && rawHeading >= 0
            ? normalizeHeading(rawHeading)
            : null,
        speed:
          typeof rawSpeed === 'number' && Number.isFinite(rawSpeed) && rawSpeed >= 0
            ? rawSpeed
            : null,
        timestamp: position.timestamp,
      };

      setGpsError(null);
      const current = latestRef.current;
      const activeRoute =
        current.routes.find((route) => route.id === current.selectedRouteId) ?? null;
      const navActive = navModeRef.current !== 'off';

      // Поза навігацією або без активного маршруту — звичайне «Моє місцезнаходження».
      if (!navActive || !activeRoute) {
        gpsFixRef.current = fix;
        setGpsFix(fix);
        latestRef.current.onDriverFixChange?.(fix);
        lastValidGpsFixRef.current = fix;
        lastValidGpsAtRef.current = Date.now();
        lastValidGpsProgressKmRef.current = null;
        wasFollowingRouteRef.current = false;
        return;
      }

      const progress = computeRouteProgress(activeRoute, fix);
      if (!progress) return;

      // У режимі без GPS точки GPS лише рахуються для плавного виходу (3 поспіль ≤ 150 м).
      if (isDeadReckoningRef.current) {
        // Ручний режим «Їхати без GPS» не перериваємо через випадкові GPS-фіксації:
        // водій сам вирішує, коли повернутися до звичайного GPS.
        if (drManualRef.current) return;
        if (progress.distanceToRouteMeters > ANTI_SPOOF_MAX_ROUTE_DISTANCE_METERS) {
          recoveryStreakRef.current = 0;
          return;
        }
        recoveryStreakRef.current = updateRecoveryStreak(
          recoveryStreakRef.current,
          progress.distanceToRouteMeters,
        );
        lastValidGpsAtRef.current = Date.now();
        if (shouldExitDeadReckoning(recoveryStreakRef.current)) {
          exitDeadReckoning(fix, progress);
        }
        return;
      }

      const verdict = checkGpsSpoofing({
        fix,
        previousValidFix: lastValidGpsFixRef.current,
        distanceToRouteMeters: progress.distanceToRouteMeters,
        wasFollowingRoute: wasFollowingRouteRef.current,
      });
      if (verdict.rejected) {
        // Підміна РЕБ/спуфінг: координату відкидаємо й автоматично переходимо на інерцію.
        enterDeadReckoning({
          initialProgressKm: lastValidGpsProgressKmRef.current,
        });
        return;
      }

      gpsFixRef.current = fix;
      setGpsFix(fix);
      latestRef.current.onDriverFixChange?.(fix);
      lastValidGpsFixRef.current = fix;
      lastValidGpsAtRef.current = Date.now();
      lastValidGpsProgressKmRef.current = progress.progressKm;
      wasFollowingRouteRef.current =
        progress.distanceToRouteMeters <= ANTI_SPOOF_MAX_ROUTE_DISTANCE_METERS;
      const speedKmh =
        fix.speed !== null && Number.isFinite(fix.speed) ? fix.speed * 3.6 : verdict.speedKmh;
      if (typeof speedKmh === 'number' && Number.isFinite(speedKmh) && speedKmh >= 0) {
        lastValidGpsSpeedKmhRef.current = speedKmh;
      }
      processNavigationAlerts(progress.progressKm);
    },
    [enterDeadReckoning, exitDeadReckoning, processNavigationAlerts],
  );

  /**
   * Запускає GPS: `getCurrentPosition` для швидкої першої фіксації та
   * `watchPosition` для подальшого «м'якого» супроводу. У тихому режимі
   * (автозапуск при вході) відмова в дозволі не показує нав'язливого алерту.
   */
  const startGeolocation = useCallback(
    (options?: { silent?: boolean }) => {
      const silent = options?.silent === true;
      if (typeof navigator === 'undefined' || !('geolocation' in navigator)) {
        if (!silent) setGpsError('Браузер не підтримує геолокацію.');
        return;
      }
      if (watchIdRef.current !== null) return;

      setGpsActive(true);
      gpsActiveRef.current = true;
      if (!silent) setGpsError(null);

      const handlePosition = (position: GeolocationPosition): void => {
        applyGeolocationFix(position);
      };
      const handleError = (positionError: GeolocationPositionError): void => {
        if (watchIdRef.current !== null) {
          navigator.geolocation.clearWatch(watchIdRef.current);
          watchIdRef.current = null;
        }
        gpsActiveRef.current = false;
        setGpsActive(false);
        // Якщо водій уже в інерційному режимі без GPS, не вимикаємо навігацію.
        if (isDeadReckoningRef.current) return;
        navModeRef.current = 'off';
        setNavMode('off');
        if (silent) return;

        let message = 'Не вдалося визначити місцезнаходження.';
        if (positionError.code === 1) {
          message = 'Доступ до геолокації заборонено. Дозвольте доступ у налаштуваннях браузера.';
        } else if (positionError.code === 2) {
          message = 'Не вдалося визначити місцезнаходження. Перевірте GPS.';
        } else if (positionError.code === 3) {
          message = 'Час очікування GPS вичерпано.';
        }
        setGpsError(message);
      };

      try {
        navigator.geolocation.getCurrentPosition(
          (position) => {
            if (!gpsFixRef.current) applyGeolocationFix(position);
          },
          () => undefined,
          { enableHighAccuracy: true, maximumAge: 30000, timeout: 12000 },
        );
        watchIdRef.current = navigator.geolocation.watchPosition(
          handlePosition,
          handleError,
          { enableHighAccuracy: true, maximumAge: 2000, timeout: 20000 },
        );
      } catch {
        gpsActiveRef.current = false;
        setGpsActive(false);
        if (!silent) setGpsError('Не вдалося запустити геолокацію.');
      }
    },
    [applyGeolocationFix],
  );

  // Прибираємо GPS-спостереження й таймер попередження під час розмонтування.
  useEffect(() => {
    return () => {
      if (
        watchIdRef.current !== null &&
        typeof navigator !== 'undefined' &&
        'geolocation' in navigator
      ) {
        navigator.geolocation.clearWatch(watchIdRef.current);
        watchIdRef.current = null;
      }
      gpsActiveRef.current = false;
      if (alertTimerRef.current !== null) {
        window.clearTimeout(alertTimerRef.current);
        alertTimerRef.current = null;
      }
    };
  }, []);

  // Етап 14: автоматично визначаємо місцезнаходження при вході без натискання «🎯».
  // Камеру не рухаємо й не показуємо нав'язливих помилок, якщо дозвіл відхилено.
  useEffect(() => {
    if (typeof navigator === 'undefined' || !('geolocation' in navigator)) {
      return undefined;
    }
    const timer = window.setTimeout(() => {
      startGeolocation({ silent: true });
    }, 0);
    return () => window.clearTimeout(timer);
  }, [startGeolocation]);

  /**
   * Кнопка «Моє місцезнаходження»: перший клік вмикає GPS і слідкування,
   * далі — режим навігатора (курс угору, нахил 50°), далі — лише показ позиції.
   */
  const handleLocationClick = useCallback(() => {
    if (typeof navigator === 'undefined' || !('geolocation' in navigator)) {
      setGpsError('Браузер не підтримує геолокацію.');
      return;
    }

    if (soundEnabledRef.current) {
      primeNavigationAudio();
      primeNavigationSpeech();
    }
    requestDeviceMotionPermission();

    // Вихід із ручного/автоматичного режиму без GPS: повертаємось до звичайного GPS.
    if (isDeadReckoningRef.current) {
      cancelDeadReckoning();
      if (!gpsActiveRef.current || watchIdRef.current === null) {
        navModeRef.current = 'follow';
        setNavMode('follow');
        lastValidGpsAtRef.current = Date.now();
        startGeolocation();
      }
      return;
    }

    if (!gpsActiveRef.current || watchIdRef.current === null) {
      navModeRef.current = 'follow';
      setNavMode('follow');
      lastValidGpsAtRef.current = Date.now();
      startGeolocation();
      return;
    }

    if (navModeRef.current === 'off') {
      navModeRef.current = 'follow';
      setNavMode('follow');
      lastValidGpsAtRef.current = Date.now();
    } else if (navModeRef.current === 'follow') {
      navModeRef.current = 'course_up';
      setNavMode('course_up');
    } else {
      navModeRef.current = 'off';
      setNavMode('off');
    }
  }, [cancelDeadReckoning, startGeolocation]);

  /** Кнопка «🧭 Їхати без GPS»: запускає інерційну навігацію навіть без дозволу геолокації. */
  // Повідомляємо батьківському компоненту про стан інерційної навігації,
  // щоб SearchPanel автоматично згорнувся на старті «Їхати без GPS».
  useEffect(() => {
    onDeadReckoningChange?.(isDeadReckoning);
  }, [isDeadReckoning, onDeadReckoningChange]);

  const handleStartDeadReckoning = useCallback(() => {
    if (soundEnabledRef.current) {
      primeNavigationAudio();
      primeNavigationSpeech();
    }
    requestDeviceMotionPermission();
    const current = latestRef.current;
    const route =
      current.routes.find((item) => item.id === current.selectedRouteId) ?? null;
    if (!route) return;

    let startKm = lastValidGpsProgressKmRef.current;
    if (startKm === null && gpsFixRef.current) {
      const progress = computeRouteProgress(route, gpsFixRef.current);
      if (
        progress &&
        progress.distanceToRouteMeters <= ANTI_SPOOF_MAX_ROUTE_DISTANCE_METERS
      ) {
        startKm = progress.progressKm;
      }
    }
    enterDeadReckoning({ manual: true, initialProgressKm: startKm ?? 0 });
  }, [enterDeadReckoning]);

  const lastDeadReckoningRequestRef = useRef(0);
  useEffect(() => {
    if (!deadReckoningRequest) return;
    if (lastDeadReckoningRequestRef.current === deadReckoningRequest) return;
    lastDeadReckoningRequestRef.current = deadReckoningRequest;
    handleStartDeadReckoning();
  }, [deadReckoningRequest, handleStartDeadReckoning]);

  const handleToggleDeadReckoningPause = useCallback(() => {
    const next = !drPausedRef.current;
    drPausedRef.current = next;
    setDrPaused(next);
  }, []);

  const handleAdjustDeadReckoningSpeed = useCallback((deltaKmh: number) => {
    const next = adjustVirtualSpeedKmh(virtualSpeedRef.current, deltaKmh);
    virtualSpeedRef.current = next;
    drCruiseSpeedRef.current = next;
    lastMotionSpeedShownRef.current = next;
    setVirtualSpeedKmh(next);
  }, []);

  /** «📍 Я тут»: притягує стрілку до найближчої точки маршруту від центру екрана. */
  const handleImHereOnRoute = useCallback(() => {
    const current = latestRef.current;
    const route =
      current.routes.find((item) => item.id === current.selectedRouteId) ?? null;
    const map = mapRef.current;
    if (!route || !map) return;
    const center = map.getCenter();
    const nearest = findNearestRouteKm(route, center.lng, center.lat);
    if (!nearest) return;
    drProgressRef.current = nearest.km;
    setDrProgressKm(nearest.km);
    drMapDetachedRef.current = false;
    setDrMapDetached(false);
    processNavigationAlerts(nearest.km);
  }, [processNavigationAlerts]);

  // Етап 19: скидаємо стан антиспуфінгу й інерції при зміні активного маршруту.
  useEffect(() => {
    lastValidGpsProgressKmRef.current = null;
    wasFollowingRouteRef.current = false;
    recoveryStreakRef.current = 0;
    lastValidGpsAtRef.current = Date.now();
    cancelDeadReckoning();
  }, [selectedRouteId, cancelDeadReckoning]);

  // Вимкнення навігації (напр., кнопкою «Моє місцезнаходження») зупиняє інерційний рух.
  useEffect(() => {
    if (navMode === 'off') cancelDeadReckoning();
  }, [navMode, cancelDeadReckoning]);

  // Годинник інерційного режиму: кожні 500 мс просуває стрілку по маршруту через @turf/along.
  useEffect(() => {
    if (!isDeadReckoning || !selectedRoute || navMode === 'off') return undefined;
    const timer = window.setInterval(() => {
      if (drPausedRef.current) return;
      const current = latestRef.current;
      const route =
        current.routes.find((item) => item.id === current.selectedRouteId) ?? null;
      if (!route) return;
      const next = advanceDeadReckoning({
        route,
        currentKm: drProgressRef.current,
        speedKmh: virtualSpeedRef.current,
        deltaMs: DEAD_RECKONING_TICK_MS,
      });
      if (!next) return;
      if (next.km !== drProgressRef.current) {
        drProgressRef.current = next.km;
        setDrProgressKm(next.km);
        processNavigationAlerts(next.km);
      }
      if (next.finished && !drPausedRef.current) {
        drPausedRef.current = true;
        setDrPaused(true);
      }
    }, DEAD_RECKONING_TICK_MS);
    return () => window.clearInterval(timer);
  }, [isDeadReckoning, selectedRoute, navMode, processNavigationAlerts]);

  // Детектор глушіння/втрати GPS: якщо понад 5 с немає валідної фіксації — переходимо на інерцію.
  useEffect(() => {
    if (navMode === 'off' || !selectedRoute || isDeadReckoning) return undefined;
    const timer = window.setInterval(() => {
      if (isDeadReckoningRef.current || navModeRef.current === 'off') return;
      const lastValid = lastValidGpsAtRef.current;
      if (lastValid === 0) {
        lastValidGpsAtRef.current = Date.now();
        return;
      }
      if (Date.now() - lastValid > GPS_LOSS_TIMEOUT_MS) {
        enterDeadReckoning({ initialProgressKm: lastValidGpsProgressKmRef.current });
      }
    }, 500);
    return () => window.clearInterval(timer);
  }, [navMode, selectedRoute, isDeadReckoning, enterDeadReckoning]);

  // Акселерометр у режимі без GPS: гальмування знижує швидкість, розгін повертає до крейсерської.
  useEffect(() => {
    if (!isDeadReckoning || navMode === 'off') return undefined;
    if (typeof window === 'undefined' || !('DeviceMotionEvent' in window)) {
      return undefined;
    }
    const handleMotion = (event: DeviceMotionEvent) => {
      const next = applyDeviceMotionToSpeedKmh(
        virtualSpeedRef.current,
        drCruiseSpeedRef.current,
        event,
      );
      if (next === virtualSpeedRef.current) return;
      virtualSpeedRef.current = next;
      if (next !== lastMotionSpeedShownRef.current) {
        lastMotionSpeedShownRef.current = next;
        setVirtualSpeedKmh(next);
      }
    };
    window.addEventListener('devicemotion', handleMotion);
    return () => window.removeEventListener('devicemotion', handleMotion);
  }, [isDeadReckoning, navMode]);

  // Wake Lock: екран не гас, поки водій у режимі слідкування / навігатора / без GPS.
  const trackingActive = (gpsActive || isDeadReckoning) && navMode !== 'off';
  useEffect(() => {
    if (!trackingActive) return undefined;

    let cancelled = false;
    const acquire = async () => {
      if (cancelled || wakeLockRef.current) return;
      if (typeof document !== 'undefined' && document.visibilityState !== 'visible') {
        return;
      }
      const sentinel = await acquireScreenWakeLock();
      if (!sentinel) return;
      if (cancelled) {
        void sentinel.release().catch(() => undefined);
        return;
      }
      wakeLockRef.current = sentinel;
      sentinel.addEventListener?.('release', () => {
        if (wakeLockRef.current === sentinel) wakeLockRef.current = null;
      });
    };

    void acquire();
    const handleVisibilityChange = () => {
      if (document.visibilityState === 'visible') void acquire();
    };
    document.addEventListener('visibilitychange', handleVisibilityChange);

    return () => {
      cancelled = true;
      document.removeEventListener('visibilitychange', handleVisibilityChange);
      const sentinel = wakeLockRef.current;
      wakeLockRef.current = null;
      if (sentinel) void sentinel.release().catch(() => undefined);
    };
  }, [trackingActive]);

  const openPoiPopup = useCallback(
    (poi: RoutePoi) => {
      const map = mapRef.current;
      const maplibre = maplibreRef.current;
      if (!map || !maplibre) return;

      closeCameraPopup();
      const popup = new maplibre.Popup({
        closeButton: true,
        closeOnClick: true,
        offset: 16,
        maxWidth: '268px',
        className: 'vialy-poi-popup-wrap',
      })
        .setLngLat([poi.lon, poi.lat])
        .setDOMContent(createPoiPopupContent(poi))
        .addTo(map);

      popup.on('close', () => {
        if (popupRef.current === popup) popupRef.current = null;
        if (poiPopupRef.current?.popup === popup) poiPopupRef.current = null;
      });

      popupRef.current = popup;
      poiPopupRef.current = { popup, poiId: poi.id };
    },
    [closeCameraPopup],
  );

  const openEventPopup = useCallback(
    (event: RoadEvent) => {
      const map = mapRef.current;
      const maplibre = maplibreRef.current;
      if (!map || !maplibre) return;

      closeCameraPopup();

      let currentEvent = event;
      let voting = false;
      let flagging = false;
      let flagged = hasFlaggedEvent(event.id);
      const content = document.createElement('div');
      content.className = 'vialy-event-popup';

      const popup = new maplibre.Popup({
        closeButton: true,
        closeOnClick: true,
        offset: 18,
        maxWidth: '292px',
        className: 'vialy-event-popup-wrap',
      })
        .setLngLat([event.lng, event.lat])
        .setDOMContent(content);

      const render = (errorMessage?: string | null) => {
        renderEventPopupContent(content, currentEvent, {
          disabled: voting || flagging,
          errorMessage: errorMessage ?? null,
          flagged,
          flagging,
          onVote: (vote) => {
            if (voting || flagging) return;
            voting = true;
            render();
            void latestRef.current
              .onVoteRoadEvent(currentEvent.id, vote)
              .then((updated) => {
                voting = false;
                if (!updated) {
                  if (eventPopupRef.current?.popup === popup) closeCameraPopup();
                  return;
                }
                currentEvent = updated;
                if (eventPopupRef.current?.popup === popup) render();
              })
              .catch((cause: unknown) => {
                voting = false;
                const message =
                  cause instanceof Error
                    ? cause.message
                    : 'Не вдалося зберегти голос. Спробуйте ще раз.';
                if (eventPopupRef.current?.popup === popup) render(message);
              });
          },
          onFlag: () => {
            if (voting || flagging || flagged) return;
            flagging = true;
            render();
            void latestRef.current
              .onFlagRoadEvent(currentEvent.id)
              .then((result) => {
                flagging = false;
                flagged = true;
                if (result.hidden) {
                  if (eventPopupRef.current?.popup === popup) closeCameraPopup();
                  return;
                }
                if (eventPopupRef.current?.popup === popup) render();
              })
              .catch((cause: unknown) => {
                flagging = false;
                const message =
                  cause instanceof Error
                    ? cause.message
                    : 'Не вдалося надіслати скаргу. Спробуйте ще раз.';
                if (eventPopupRef.current?.popup === popup) render(message);
              });
          },
        });
      };

      render();
      popup.addTo(map);

      popup.on('close', () => {
        if (popupRef.current === popup) popupRef.current = null;
        if (eventPopupRef.current?.popup === popup) eventPopupRef.current = null;
      });

      popupRef.current = popup;
      eventPopupRef.current = { popup, eventId: event.id };
    },
    [closeCameraPopup],
  );

  const syncEventMarkers = useCallback(() => {
    const map = mapRef.current;
    const maplibre = maplibreRef.current;
    if (!map || !maplibre) return;

    const events = latestRef.current.roadEvents ?? [];
    const nowMs = Date.now();
    const activeEvents = events.filter((event) => isRoadEventActive(event, nowMs));
    const activeIds = new Set(activeEvents.map((event) => event.id));
    const markers = eventMarkersRef.current;

    for (const [eventId, marker] of Array.from(markers.entries())) {
      if (!activeIds.has(eventId)) {
        marker.remove();
        markers.delete(eventId);
        if (eventPopupRef.current?.eventId === eventId) closeCameraPopup();
      }
    }

    for (const event of activeEvents) {
      if (markers.has(event.id)) continue;

      const element = createEventMarkerElement(event);
      element.addEventListener('click', (clickEvent) => {
        clickEvent.preventDefault();
        clickEvent.stopPropagation();
        openEventPopup(event);
      });

      const marker = new maplibre.Marker({ element, anchor: 'center' })
        .setLngLat([event.lng, event.lat])
        .addTo(map);
      markers.set(event.id, marker);
    }
  }, [closeCameraPopup, openEventPopup]);

  const updateBridgeMarkerVisibility = useCallback(() => {
    const map = mapRef.current;
    if (!map) return;
    const visible = map.getZoom() >= BRIDGE_MARKERS_MIN_ZOOM;
    for (const entry of bridgeMarkersRef.current.values()) {
      applyBridgeMarkerVisibility(entry.marker.getElement(), visible);
    }
  }, []);

  const syncBridgeMarkers = useCallback(() => {
    const map = mapRef.current;
    const maplibre = maplibreRef.current;
    if (!map || !maplibre) return;

    const bridges = latestRef.current.bridges ?? [];
    const markers = bridgeMarkersRef.current;
    const byId = new Map(bridges.map((bridge) => [bridge.id, bridge]));
    const markersVisible = map.getZoom() >= BRIDGE_MARKERS_MIN_ZOOM;

    // Прибираємо маркери мостів, яких більше немає в даних, або чий стан змінився.
    for (const [bridgeId, entry] of Array.from(markers.entries())) {
      const bridge = byId.get(bridgeId);
      if (!bridge || entry.key !== getBridgeMarkerKey(bridge)) {
        entry.marker.remove();
        markers.delete(bridgeId);
      }
    }

    for (const bridge of bridges) {
      if (markers.has(bridge.id)) continue;

      const bridgeId = bridge.id;
      const element = createBridgeMarkerElement(bridge);
      applyBridgeMarkerVisibility(element, markersVisible);
      element.addEventListener('click', (clickEvent) => {
        clickEvent.preventDefault();
        clickEvent.stopPropagation();
        const latestBridge =
          (latestRef.current.bridges ?? []).find((item) => item.id === bridgeId) ?? bridge;
        latestRef.current.onBridgeSelect?.(latestBridge);
      });

      // MapLibre очікує [довгота, широта]: Київ/Дніпро мають lng 30.5…/35.0…, lat 50.4…/48.4….
      const marker = new maplibre.Marker({ element, anchor: 'center' })
        .setLngLat([bridge.lng, bridge.lat])
        .addTo(map);
      markers.set(bridge.id, { marker, key: getBridgeMarkerKey(bridge) });
    }

    updateBridgeMarkerVisibility();
  }, [updateBridgeMarkerVisibility]);

  const syncPaintMarkers = useCallback(() => {
    const map = mapRef.current;
    const maplibre = maplibreRef.current;
    if (!map || !maplibre) return;

    const current = latestRef.current;
    const markers = paintMarkersRef.current;
    const showMarkers = current.paintActive && current.paintSelectionMode === 'route';

    if (markers.a) {
      markers.a.remove();
      markers.a = null;
    }
    if (markers.b) {
      markers.b.remove();
      markers.b = null;
    }

    if (showMarkers && current.paintPointA) {
      markers.a = new maplibre.Marker({ element: createPaintMarkerElement('a') })
        .setLngLat([current.paintPointA.lng, current.paintPointA.lat])
        .addTo(map);
    }
    if (showMarkers && current.paintPointB) {
      markers.b = new maplibre.Marker({ element: createPaintMarkerElement('b') })
        .setLngLat([current.paintPointB.lng, current.paintPointB.lat])
        .addTo(map);
    }
  }, []);

  const syncMarkers = useCallback(() => {
    const map = mapRef.current;
    const maplibre = maplibreRef.current;
    if (!map || !maplibre) return;

    const current = latestRef.current;
    const markers = markersRef.current;

    if (markers.origin) {
      markers.origin.remove();
      markers.origin = null;
    }
    if (markers.destination) {
      markers.destination.remove();
      markers.destination = null;
    }

    if (current.origin) {
      markers.origin = new maplibre.Marker({ element: createMarkerElement('origin') })
        .setLngLat([current.origin.lng, current.origin.lat])
        .addTo(map);
    }
    if (current.destination) {
      markers.destination = new maplibre.Marker({
        element: createMarkerElement('destination'),
      })
        .setLngLat([current.destination.lng, current.destination.lat])
        .addTo(map);
    }
  }, []);

  // Завантаження /roads.geojson при ініціалізації карти. Дані зберігаються у стані
  // батьківського компонента, тому оновлення рейтингів одразу потрапляють на карту.
  useEffect(() => {
    if (latestRef.current.roads || fetchStartedRef.current) return;

    let cancelled = false;
    fetchStartedRef.current = true;

    // IndexedDB-кеш дає миттєвий повторний старт на LTE, а мережевий запит
    // повторюється до 3 разів із паузою 1.5 с (див. loadRoadsGeoJson).
    loadRoadsGeoJson()
      .then((data) => {
        if (cancelled) return;
        latestRef.current.onRoadsLoaded(data);
      })
      .catch((error: unknown) => {
        if (cancelled) return;
        fetchStartedRef.current = false;
        console.error('Не вдалося завантажити /roads.geojson', error);
        latestRef.current.onRoadsError(
          'Не вдалося завантажити дані про дороги (/roads.geojson). Оновіть сторінку.',
        );
      });

    return () => {
      cancelled = true;
      fetchStartedRef.current = false;
    };
  }, []);

  // Завантаження /cameras.geojson при ініціалізації карти. Нормалізовані дані
  // повертаються пропсом cameras, щоб їх бачили і карта, і розрахунок маршрутів.
  useEffect(() => {
    if (latestRef.current.cameras || camerasFetchStartedRef.current) return;

    let cancelled = false;
    camerasFetchStartedRef.current = true;

    fetch('/cameras.geojson', { cache: 'no-store' })
      .then(async (response) => {
        if (!response.ok) throw new Error(`HTTP ${response.status}`);
        return (await response.json()) as unknown;
      })
      .then((data) => {
        if (cancelled) return;
        latestRef.current.onCamerasLoaded(data);
      })
      .catch((error: unknown) => {
        if (cancelled) return;
        camerasFetchStartedRef.current = false;
        console.error('Не вдалося завантажити /cameras.geojson', error);
      });

    return () => {
      cancelled = true;
      camerasFetchStartedRef.current = false;
    };
  }, []);

  // Ініціалізація карти (клієнт): MapLibre завантажується динамічно, без SSR.
  useEffect(() => {
    const container = containerRef.current;
    if (!container) return;

    const driverAnimationState = driverAnimRef.current;
    let disposed = false;

    async function initMap(mapContainer: HTMLDivElement): Promise<void> {
      let maplibre: MapLibreModule;
      try {
        maplibre = await import('maplibre-gl');
      } catch (error) {
        console.error('Не вдалося завантажити MapLibre GL', error);
        latestRef.current.onRoadsError('Не вдалося ініціалізувати карту');
        return;
      }
      if (disposed) return;

      // MapLibre v6 шукає worker відносно власного модуля, що не працює після
      // бандлінгу Next.js. Вказуємо копію воркера з public/ (має збігатися з версією maplibre-gl).
      maplibre.setWorkerUrl('/maplibre-gl-worker.mjs');

      maplibreRef.current = maplibre;
      const map = new maplibre.Map({
        container: mapContainer,
        style: process.env.NEXT_PUBLIC_MAP_STYLE_URL?.trim() || DEFAULT_MAP_STYLE,
        center: UKRAINE_CENTER,
        zoom: INITIAL_ZOOM,
        minZoom: 4,
        maxZoom: 18,
        attributionControl: false,
        locale: MAP_LOCALE,
      });
      mapRef.current = map;

      // У режимі розробки карта доступна з консолі для налагодження (у продакшні — ні).
      if (process.env.NODE_ENV !== 'production') {
        (window as Window & { __vialyMap?: MapLibreMap }).__vialyMap = map;
      }

      // На смартфонах мапа масштабується жестом pinch-to-zoom, тому стандартний
      // контрол «+ / −» лишаємо тільки на широких екранах, де він не заважає.
      if (window.matchMedia('(min-width: 768px)').matches) {
        map.addControl(
          new maplibre.NavigationControl({ showCompass: false, visualizePitch: false }),
          'bottom-right',
        );
      }
      map.addControl(new maplibre.AttributionControl({ compact: true }));

      const notifyMapCenter = (): void => {
        const center = map.getCenter();
        latestRef.current.onMapCenterChange?.({ lng: center.lng, lat: center.lat });
      };
      map.on('moveend', notifyMapCenter);
      notifyMapCenter();

      // Маркери мостів ховаємо на загальному плані країни та плавно показуємо при zoom ≥ 10.
      map.on('zoom', updateBridgeMarkerVisibility);
      map.on('moveend', updateBridgeMarkerVisibility);
      updateBridgeMarkerVisibility();

      // Користувач сам потягнув карту — вимикаємо автослідкування, маркер авто лишається на місці.
      // В інерційному режимі дозволяємо підтягнути карту до орієнтира для кнопки «📍 Я тут».
      map.on('dragstart', () => {
        if (isDeadReckoningRef.current) {
          drMapDetachedRef.current = true;
          setDrMapDetached(true);
          return;
        }
        if (navModeRef.current !== 'off') {
          navModeRef.current = 'off';
          setNavMode('off');
        }
      });

      // Українізація підписів базового стилю (міста, вулиці, водойми) до того,
      // як поверх нього з’являться власні шари доріг і маршрутів.
      map.on('style.load', () => {
        if (disposed) return;
        applyUkrainianBaseLabels(map);
      });

      const getLocalRoadsLoader = (): LocalRoadsLoader => {
        if (!localRoadsLoaderRef.current) {
          localRoadsLoaderRef.current = new LocalRoadsLoader();
        }
        return localRoadsLoaderRef.current;
      };

      /**
       * Довантажує L-чанки 1°×1° для видимого вікна та сусідніх квадратів
       * (лише при zoom ≥ 10). Завантажувач кешує вже отримані чанки й не
       * дублює паралельні запити.
       */
      const syncLocalRoadChunks = (): void => {
        if (disposed || map.getZoom() < LOCAL_ROADS_MIN_ZOOM) return;
        const loader = getLocalRoadsLoader();
        const keys = localChunkKeysForBounds(map.getBounds());
        for (const key of keys) {
          if (loader.isLoaded(key) || loader.isPending(key)) continue;
          void loader.load(key).then((data) => {
            if (disposed || !data || data.features.length === 0) return;
            latestRef.current.onLocalRoadsLoaded?.(data);
          });
        }
      };

      // Дебаунс після moveend: під час зуму/перетягування мережу не смикаємо.
      let localRoadsTimer: number | null = null;
      const scheduleLocalRoadChunks = (): void => {
        if (disposed) return;
        if (localRoadsTimer !== null) window.clearTimeout(localRoadsTimer);
        localRoadsTimer = window.setTimeout(() => {
          localRoadsTimer = null;
          syncLocalRoadChunks();
        }, LOCAL_ROADS_DEBOUNCE_MS);
      };
      map.on('moveend', scheduleLocalRoadChunks);
      map.once('remove', () => {
        if (localRoadsTimer !== null) {
          window.clearTimeout(localRoadsTimer);
          localRoadsTimer = null;
        }
      });

      map.on('load', () => {
        if (disposed) return;

        // Страхувальний виклик, якщо style.load стався раніше за реєстрацію обробника.
        applyUkrainianBaseLabels(map);
        addBaseLayers(map);
        layersReadyRef.current = true;
        scheduleLocalRoadChunks();

        const current = latestRef.current;
        applyRoadsData(map, current.roads);
        applyRoutesData(map, current.routes, current.selectedRouteId);
        applyRoutePoisData(map, current.routes, current.selectedRouteId);
        applyRouteQualityData(map, current.routeDisplayData);
        applyPaintPreviewData(
          map,
          current.paintActive
            ? paintPreviewSegmentsRef.current
            : [],
          current.paintActive ? paintRouteGeometryRef.current : null,
        );
        applyRoadSelection(map, current.selectedRoadId);
        applyCamerasData(map, current.cameras);
        applyHighlightedCameras(map, current.cameras, current.highlightedCameraIds);
        applyCameraVisibility(map, current.showCameras);
        applyAlertsData(map, alertsRegionsRef.current, activeAlertRegionsRef.current);
        applyAlertsVisibility(map, current.showAlerts);
        applyLocalTrafficData(map, current.localTrafficData);
        applyTrafficVisibility(map, current.showTraffic);
        syncMarkers();
        syncEventMarkers();
        syncBridgeMarkers();
        syncPaintMarkers();
        notifyMapCenter();

        // Якщо GPS-фіксація вже прийшла до завантаження карти — одразу малюємо авто.
        const initialRoute =
          current.routes.find((route) => route.id === current.selectedRouteId) ?? null;
        let initialFix = gpsFixRef.current;
        let initialProgress =
          initialRoute && initialFix
            ? computeRouteProgress(initialRoute, initialFix)
            : null;
        if (isDeadReckoningRef.current && initialRoute) {
          const drInitialProgress = buildDeadReckoningProgress(
            initialRoute,
            drProgressRef.current,
          );
          const drInitialFix = buildDeadReckoningFix(
            initialRoute,
            drProgressRef.current,
            virtualSpeedRef.current,
            15,
          );
          if (drInitialProgress && drInitialFix) {
            initialFix = drInitialFix;
            initialProgress = drInitialProgress;
          }
        }
        if (initialFix) {
          const displayPosition = getDriverDisplayPosition(initialProgress, initialFix);
          const heading = resolveDriverHeading(initialFix, initialProgress);
          driverAnimRef.current.displayed = displayPosition;
          driverAnimRef.current.heading = heading;
          applyDriverData(map, displayPosition, heading, initialFix.accuracy);
        }

        // Пульсація контуру точності GPS (~20 fps, щоб не перевантажувати рендер карти).
        let pulseUpdatedAt = 0;
        const pulseLoop = (now: number) => {
          if (disposed) return;
          if (now - pulseUpdatedAt >= 50) {
            pulseUpdatedAt = now;
            const phase = (Math.sin(now / 450) + 1) / 2;
            if (map.getLayer(DRIVER_PULSE_LAYER)) {
              map.setPaintProperty(DRIVER_PULSE_LAYER, 'line-opacity', 0.18 + phase * 0.52);
            }
            if (map.getLayer(DRIVER_ACCURACY_LAYER)) {
              map.setPaintProperty(DRIVER_ACCURACY_LAYER, 'fill-opacity', 0.08 + (1 - phase) * 0.12);
            }
          }
          pulseRafRef.current = requestAnimationFrame(pulseLoop);
        };
        pulseRafRef.current = requestAnimationFrame(pulseLoop);

        const selectedRoute = current.routes.find(
          (route) => route.id === current.selectedRouteId,
        );
        if (selectedRoute) {
          fitMapToRoute(map, selectedRoute);
        } else if (current.focusRoadId) {
          const focusedRoad = current.roads?.features.find(
            (feature) => feature.properties.id === current.focusRoadId,
          );
          if (focusedRoad) {
            lastFocusedRoadIdRef.current = current.focusRoadId;
            flyToRoad(map, focusedRoad);
          } else if (/^l-\d+$/.test(current.focusRoadId)) {
            const roadId = current.focusRoadId;
            void loadLocalRoadIndex().then((index) => {
              if (disposed || !mapRef.current) return;
              if (lastFocusedRoadIdRef.current === roadId) return;
              const coords = index.get(roadId);
              if (!coords) return;
              lastFocusedRoadIdRef.current = roadId;
              map.easeTo({
                center: coords,
                zoom: Math.max(map.getZoom(), 13),
                duration: 900,
                essential: true,
              });
            });
          }
        } else if (current.focusRef) {
          const refSegments = current.roads?.features.filter(
            (feature) => feature.properties.ref === current.focusRef,
          );
          if (refSegments && refSegments.length > 0) {
            lastFocusedRefRef.current = current.focusRef;
            fitMapToRoadRef(map, refSegments);
          }
        }
      });

      // Етап 15: вибір точок А→Б у режимі «Оцінити відрізок».
      map.on('click', (event) => {
        const current = latestRef.current;
        if (!current.paintActive || current.paintSelectionMode !== 'route') return;
        current.onPaintRoutePoint?.({
          lng: event.lngLat.lng,
          lat: event.lngLat.lat,
        });
      });

      // Етап 15: режим «Провести пальцем» — під час затискання палець/мишка
      // малює поверх дороги, а панорамування карти тимчасово вимикається.
      const canvas = map.getCanvas();
      const canvasContainer = map.getCanvasContainer();
      let brushing = false;
      let lastBrushSampleAt = 0;

      const sampleBrush = (clientX: number, clientY: number, force: boolean): void => {
        const current = latestRef.current;
        if (!brushing || !current.paintActive || current.paintSelectionMode !== 'brush') {
          return;
        }
        const now = performance.now();
        if (!force && now - lastBrushSampleAt < 32) return;
        lastBrushSampleAt = now;

        const rect = canvas.getBoundingClientRect();
        const x = clientX - rect.left;
        const y = clientY - rect.top;
        const pad = 15;
        const hits = map.queryRenderedFeatures(
          [
            [x - pad, y - pad],
            [x + pad, y + pad],
          ],
          { layers: [...ROAD_LINE_LAYER_IDS] },
        );
        const roadIds = collectPaintIdsFromFeatures(hits);
        if (roadIds.length > 0) current.onPaintBrushPick?.(roadIds);
      };

      const startBrush = (clientX: number, clientY: number): void => {
        const current = latestRef.current;
        if (!current.paintActive || current.paintSelectionMode !== 'brush') return;
        if (brushing) return;
        brushing = true;
        map.dragPan.disable();
        sampleBrush(clientX, clientY, true);
      };

      const stopBrush = (): void => {
        if (!brushing) return;
        // Панорамування лишається вимкненим, поки активний підрежим кисті;
        // його повертає ефект під час виходу з режиму або перемикання способу.
        brushing = false;
      };

      const handleMouseDown = (event: MouseEvent): void => {
        if (event.button !== 0) return;
        startBrush(event.clientX, event.clientY);
      };
      const handleMouseMove = (event: MouseEvent): void => {
        if (brushing) sampleBrush(event.clientX, event.clientY, false);
      };
      const handleMouseUp = (): void => stopBrush();
      const handleTouchStart = (event: TouchEvent): void => {
        const touch = event.touches[0];
        if (!touch) return;
        const current = latestRef.current;
        if (!current.paintActive || current.paintSelectionMode !== 'brush') return;
        event.preventDefault();
        startBrush(touch.clientX, touch.clientY);
      };
      const handleTouchMove = (event: TouchEvent): void => {
        if (!brushing) return;
        event.preventDefault();
        const touch = event.touches[0];
        if (touch) sampleBrush(touch.clientX, touch.clientY, false);
      };
      const handleTouchEnd = (): void => stopBrush();
      const handleWindowBlur = (): void => stopBrush();

      canvas.addEventListener('mousedown', handleMouseDown);
      canvas.addEventListener('mousemove', handleMouseMove);
      window.addEventListener('mouseup', handleMouseUp);
      window.addEventListener('blur', handleWindowBlur);
      canvasContainer.addEventListener('touchstart', handleTouchStart, { passive: false });
      canvasContainer.addEventListener('touchmove', handleTouchMove, { passive: false });
      canvasContainer.addEventListener('touchend', handleTouchEnd);
      canvasContainer.addEventListener('touchcancel', handleTouchEnd);

      const removeBrushListeners = (): void => {
        brushing = false;
        map.dragPan.enable();
        canvas.removeEventListener('mousedown', handleMouseDown);
        canvas.removeEventListener('mousemove', handleMouseMove);
        window.removeEventListener('mouseup', handleMouseUp);
        window.removeEventListener('blur', handleWindowBlur);
        canvasContainer.removeEventListener('touchstart', handleTouchStart);
        canvasContainer.removeEventListener('touchmove', handleTouchMove);
        canvasContainer.removeEventListener('touchend', handleTouchEnd);
        canvasContainer.removeEventListener('touchcancel', handleTouchEnd);
      };
      map.once('remove', removeBrushListeners);

      // Клік по будь-якій видимій трасі (або її підпису): знаходимо актуальний
      // запис у стані застосунку та відкриваємо картку ділянки.
      for (const layerId of ROAD_CLICK_LAYER_IDS) {
        map.on('click', layerId, (event) => {
          if (latestRef.current.paintActive) return;
          const alternativeHits = map.queryRenderedFeatures(event.point, {
            layers: [ALTERNATIVE_ROUTES_LAYER],
          });
          if (alternativeHits.length > 0) return;
          const poiLayers = ROUTE_POI_LAYERS.filter((id) => map.getLayer(id));
          if (
            poiLayers.length > 0 &&
            map.queryRenderedFeatures(event.point, { layers: poiLayers }).length > 0
          ) {
            return;
          }
          const cameraLayers = CAMERA_LAYERS.filter((id) => map.getLayer(id));
          if (
            latestRef.current.showCameras &&
            cameraLayers.length > 0 &&
            map.queryRenderedFeatures(event.point, { layers: cameraLayers }).length > 0
          ) {
            return;
          }

          const hit = event.features?.[0];
          if (!hit) return;

          const properties = hit.properties as Partial<RoadProperties> | null | undefined;
          const roadId =
            properties?.id !== undefined && properties.id !== null
              ? String(properties.id)
              : hit.id !== undefined && hit.id !== null
                ? String(hit.id)
                : null;
          if (!roadId) return;

          const road = latestRef.current.roads?.features.find(
            (feature) => feature.properties.id === roadId,
          );
          if (road) latestRef.current.onRoadSelect(road);
        });

        map.on('mouseenter', layerId, () => {
          map.getCanvas().style.cursor = 'pointer';
        });
        map.on('mouseleave', layerId, () => {
          map.getCanvas().style.cursor = '';
        });
      }

      // Клік по кластеру камер — наближаємо карту до рівня, де кластер розпадається.
      map.on('click', CAMERAS_CLUSTER_LAYER, (event) => {
        if (latestRef.current.paintActive) return;
        const feature = event.features?.[0];
        const clusterId = feature?.properties?.cluster_id;
        if (clusterId === undefined || clusterId === null) return;
        const source = getGeoJsonSource(map, CAMERAS_SOURCE);
        const coordinates = getPointCoordinates(feature);
        if (!source || !coordinates) return;

        Promise.resolve(source.getClusterExpansionZoom(Number(clusterId)))
          .then((zoom) => {
            if (disposed) return;
            closeCameraPopup();
            map.easeTo({ center: coordinates, zoom, duration: 420 });
          })
          .catch(() => undefined);
      });

      const showCameraPopup = (feature: CameraClickFeature | null | undefined, fallback: LngLatTuple) => {
        const payload = parseCameraPopupPayload(feature);
        const maplibreModule = maplibreRef.current;
        if (!payload || !maplibreModule) return;

        closeCameraPopup();
        const popup = new maplibreModule.Popup({
          closeButton: true,
          closeOnClick: true,
          offset: 16,
          maxWidth: '268px',
          className: 'vialy-camera-popup-wrap',
        })
          .setLngLat(getPointCoordinates(feature) ?? fallback)
          .setDOMContent(createCameraPopupContent(payload))
          .addTo(map);

        popup.on('close', () => {
          if (popupRef.current === popup) popupRef.current = null;
        });
        popupRef.current = popup;
      };

      map.on('click', CAMERAS_POINTS_LAYER, (event) => {
        if (latestRef.current.paintActive) return;
        showCameraPopup(event.features?.[0], [event.lngLat.lng, event.lngLat.lat]);
      });

      map.on('click', ROUTE_CAMERAS_LAYER, (event) => {
        if (latestRef.current.paintActive) return;
        showCameraPopup(event.features?.[0], [event.lngLat.lng, event.lngLat.lat]);
      });

      // Клік по нативному маркеру POI відкриває попап із назвою та кілометром.
      map.on('click', ROUTE_POIS_LAYER, (event) => {
        if (latestRef.current.paintActive) return;
        const feature = event.features?.[0];
        const featureId = feature?.properties?.id ?? feature?.id;
        if (featureId === undefined || featureId === null) return;
        const current = latestRef.current;
        const route = current.routes.find((item) => item.id === current.selectedRouteId);
        const poi = route?.pois.find((item) => item.id === String(featureId));
        if (poi) openPoiPopup(poi);
      });

      // Клік по сірому альтернативному маршруту робить його активним.
      map.on('click', ALTERNATIVE_ROUTES_LAYER, (event) => {
        if (latestRef.current.paintActive) return;
        const hit = event.features?.[0];
        const routeId = hit?.properties?.id ?? hit?.id;
        if (routeId === undefined || routeId === null) return;
        latestRef.current.onRouteSelect?.(String(routeId));
      });
      map.on('mouseenter', ALTERNATIVE_ROUTES_LAYER, () => {
        map.getCanvas().style.cursor = 'pointer';
      });
      map.on('mouseleave', ALTERNATIVE_ROUTES_LAYER, () => {
        map.getCanvas().style.cursor = '';
      });

      // Клік по порожньому місцю карти закриває картку ділянки.
      map.on('click', (event) => {
        if (!layersReadyRef.current) return;
        if (latestRef.current.paintActive) return;
        const alternativeHits = map.queryRenderedFeatures(event.point, {
          layers: [ALTERNATIVE_ROUTES_LAYER],
        });
        if (alternativeHits.length > 0) return;
        const roadHits = map.queryRenderedFeatures(event.point, {
          layers: [...ROAD_CLICK_LAYER_IDS],
        });
        if (roadHits.length > 0) return;
        const poiLayers = ROUTE_POI_LAYERS.filter((id) => map.getLayer(id));
        if (
          poiLayers.length > 0 &&
          map.queryRenderedFeatures(event.point, { layers: poiLayers }).length > 0
        ) {
          return;
        }

        const cameraLayers = CAMERA_LAYERS.filter((layerId) => map.getLayer(layerId));
        if (
          latestRef.current.showCameras &&
          cameraLayers.length > 0 &&
          map.queryRenderedFeatures(event.point, { layers: cameraLayers }).length > 0
        ) {
          return;
        }

        latestRef.current.onBackgroundClick();
      });

      for (const layerId of [
        CAMERAS_CLUSTER_LAYER,
        CAMERAS_POINTS_LAYER,
        ROUTE_CAMERAS_LAYER,
        ...ROUTE_POI_LAYERS,
      ]) {
        map.on('mouseenter', layerId, () => {
          map.getCanvas().style.cursor = 'pointer';
        });
        map.on('mouseleave', layerId, () => {
          map.getCanvas().style.cursor = '';
        });
      }
    }

    void initMap(container);

    return () => {
      disposed = true;
      layersReadyRef.current = false;
      fetchStartedRef.current = false;
      camerasFetchStartedRef.current = false;

      popupRef.current?.remove();
      popupRef.current = null;
      eventPopupRef.current = null;
      poiPopupRef.current = null;
      lastFocusedRoadIdRef.current = null;
      lastFocusedRefRef.current = null;

      const markers = markersRef.current;
      markers.origin?.remove();
      markers.destination?.remove();
      markersRef.current = { origin: null, destination: null };

      const paintMarkers = paintMarkersRef.current;
      paintMarkers.a?.remove();
      paintMarkers.b?.remove();
      paintMarkersRef.current = { a: null, b: null };

      // eventMarkersRef — стабільна Map для маркерів подій (не вузол React).
      // eslint-disable-next-line react-hooks/exhaustive-deps
      const eventMarkers = eventMarkersRef.current;
      for (const marker of eventMarkers.values()) marker.remove();
      eventMarkers.clear();

      // bridgeMarkersRef — стабільна Map для маркерів мостів (не вузол React).
      // eslint-disable-next-line react-hooks/exhaustive-deps
      const bridgeMarkers = bridgeMarkersRef.current;
      for (const entry of bridgeMarkers.values()) entry.marker.remove();
      bridgeMarkers.clear();

      if (pulseRafRef.current !== null) {
        cancelAnimationFrame(pulseRafRef.current);
        pulseRafRef.current = null;
      }
      if (driverAnimationState.raf !== null) {
        cancelAnimationFrame(driverAnimationState.raf);
        driverAnimationState.raf = null;
      }
      driverAnimationState.displayed = null;

      mapRef.current?.remove();
      mapRef.current = null;
      maplibreRef.current = null;
      if (process.env.NODE_ENV !== 'production') {
        delete (window as Window & { __vialyMap?: MapLibreMap }).__vialyMap;
      }
    };
  }, [
    syncMarkers,
    syncEventMarkers,
    syncBridgeMarkers,
    updateBridgeMarkerVisibility,
    syncPaintMarkers,
    closeCameraPopup,
    openPoiPopup,
  ]);

  // Оновлення даних доріг (наприклад, після нового відгуку) — колір перераховує вираз шару.
  useEffect(() => {
    const map = mapRef.current;
    if (!map || !layersReadyRef.current || !roads) return;
    applyRoadsData(map, roads);
  }, [roads]);

  // Оновлення маршрутів і нативного шару POI для обраного маршруту.
  useEffect(() => {
    const map = mapRef.current;
    if (!map || !layersReadyRef.current) return;
    applyRoutesData(map, routes, selectedRouteId);
    applyRoutePoisData(map, routes, selectedRouteId);

    const activeRoute = routes.find((route) => route.id === selectedRouteId);
    const activePois = activeRoute?.pois ?? [];
    if (
      poiPopupRef.current &&
      !activePois.some((poi) => poi.id === poiPopupRef.current?.poiId)
    ) {
      closeCameraPopup();
    }
  }, [routes, selectedRouteId, closeCameraPopup]);

  // Кольорові сегменти маршруту за якістю покриття та пройдений шлях.
  useEffect(() => {
    const map = mapRef.current;
    if (!map || !layersReadyRef.current) return;
    applyRouteQualityData(map, routeDisplayData);
  }, [routeDisplayData]);

  // Етап 15: оновлення передпрогляду виділених ділянок і лінії маршруту А→Б.
  useEffect(() => {
    const map = mapRef.current;
    if (!map || !layersReadyRef.current) return;
    applyPaintPreviewData(
      map,
      paintActive ? paintPreviewSegments : [],
      paintActive ? paintRouteGeometry : null,
    );
  }, [paintActive, paintPreviewSegments, paintRouteGeometry]);

  // Етап 15: у підрежимі кисті панорамування вимкнене, а контейнер не скролиться
  // під час touchmove; після виходу з режиму dragPan і touch-action повертаються.
  useEffect(() => {
    const map = mapRef.current;
    if (!map) return;
    const isBrush = paintActive && paintSelectionMode === 'brush';
    if (isBrush) {
      map.dragPan.disable();
    } else {
      map.dragPan.enable();
    }
    const mapContainer = map.getCanvasContainer();
    if (mapContainer) {
      mapContainer.style.touchAction = isBrush ? 'none' : '';
    }
    const canvas = map.getCanvas();
    if (canvas) {
      canvas.style.cursor = paintActive ? 'crosshair' : '';
    }
  }, [paintActive, paintSelectionMode]);

  // Маркери точок А і Б у режимі «Від точки до точки».
  useEffect(() => {
    syncPaintMarkers();
  }, [paintActive, paintSelectionMode, paintPointA, paintPointB, syncPaintMarkers]);

  useEffect(() => {
    const map = mapRef.current;
    if (!map || !layersReadyRef.current) return;
    applyRoadSelection(map, selectedRoadId);
  }, [selectedRoadId]);

  // Оновлення камер (після завантаження /cameras.geojson або зміни файлу).
  useEffect(() => {
    const map = mapRef.current;
    if (!map || !layersReadyRef.current || !cameras) return;
    applyCamerasData(map, cameras);
    applyHighlightedCameras(map, cameras, latestRef.current.highlightedCameraIds);
  }, [cameras]);

  // Підсвічування камер, що лежать на обраному маршруті.
  useEffect(() => {
    const map = mapRef.current;
    if (!map || !layersReadyRef.current) return;
    applyHighlightedCameras(map, latestRef.current.cameras, highlightedCameraIds);
  }, [highlightedCameraIds]);

  // Перемикач «Показувати камери» в легенді.
  useEffect(() => {
    const map = mapRef.current;
    if (!map || !layersReadyRef.current) return;
    applyCameraVisibility(map, showCameras);
    if (!showCameras) closeCameraPopup();
  }, [showCameras, closeCameraPopup]);

  // Етап 18: шар повітряних тривог (оновлення даних і видимості).
  useEffect(() => {
    const map = mapRef.current;
    if (!map || !layersReadyRef.current) return;
    applyAlertsData(map, alertsRegions, activeAlertRegions);
  }, [alertsRegions, activeAlertRegions]);

  useEffect(() => {
    const map = mapRef.current;
    if (!map || !layersReadyRef.current) return;
    applyAlertsVisibility(map, showAlerts);
  }, [showAlerts]);

  // Етап 21: оновлення локального шару трафіку та його видимості.
  useEffect(() => {
    const map = mapRef.current;
    if (!map || !layersReadyRef.current) return;
    applyLocalTrafficData(map, localTrafficData);
  }, [localTrafficData]);

  useEffect(() => {
    const map = mapRef.current;
    if (!map || !layersReadyRef.current) return;
    applyTrafficVisibility(map, showTraffic);
  }, [showTraffic]);

  useEffect(() => {
    syncMarkers();
  }, [origin, destination, syncMarkers]);

  // Оновлення живих подій: додає/прибирає маркери та закриває попап зниклої події.
  useEffect(() => {
    syncEventMarkers();
  }, [roadEvents, syncEventMarkers]);

  // Маркери мостів: додає нові, прибирає зниклі та перемальовує ті, чий стан змінився.
  useEffect(() => {
    syncBridgeMarkers();
  }, [bridges, syncBridgeMarkers]);

  // Переліт до вибраного мосту з модалки «Мости».
  useEffect(() => {
    const map = mapRef.current;
    if (!map || !focusedBridge) return;
    const bridge = (bridges ?? []).find((item) => item.id === focusedBridge.id);
    if (!bridge) return;

    const fly = () => {
      map.easeTo({
        center: [bridge.lng, bridge.lat],
        zoom: Math.max(map.getZoom(), 13),
        duration: 700,
        essential: true,
      });
    };

    if (!layersReadyRef.current) {
      map.once('load', fly);
      return () => {
        map.off('load', fly);
      };
    }

    fly();
    return undefined;
  }, [focusedBridge, bridges]);

  // Центрування на POI з панелі маршруту («Показати на карті»).
  useEffect(() => {
    const map = mapRef.current;
    if (!map || !focusedPoi) return;

    const show = () => {
      const { poi } = focusedPoi;
      closeCameraPopup();
      map.easeTo({
        center: [poi.lon, poi.lat],
        zoom: Math.max(map.getZoom(), 13),
        duration: 500,
        essential: true,
      });
      openPoiPopup(poi);
    };

    if (!layersReadyRef.current) {
      map.once('load', show);
      return () => {
        map.off('load', show);
      };
    }

    show();
    return undefined;
  }, [focusedPoi, closeCameraPopup, openPoiPopup]);

  // Переліт до ділянки з посилання ?road={id}, щойно відомі і геометрія, і карта.
  useEffect(() => {
    const map = mapRef.current;
    if (!map || !layersReadyRef.current || !focusRoadId || !roads) return;
    if (lastFocusedRoadIdRef.current === focusRoadId) return;

    const road = roads.features.find((feature) => feature.properties.id === focusRoadId);
    if (road) {
      lastFocusedRoadIdRef.current = focusRoadId;
      flyToRoad(map, road);
      return undefined;
    }

    // L-ділянка ще не в чанку: летимо до її середини з легкого індексу,
    // а moveend на zoom ≥ 10 підвантажить потрібний чанк 1°×1°.
    if (!/^l-\d+$/.test(focusRoadId)) return undefined;
    let cancelled = false;
    void loadLocalRoadIndex().then((index) => {
      if (cancelled || !mapRef.current || lastFocusedRoadIdRef.current === focusRoadId) return;
      const coords = index.get(focusRoadId);
      if (!coords) return;
      lastFocusedRoadIdRef.current = focusRoadId;
      map.easeTo({
        center: coords,
        zoom: Math.max(map.getZoom(), 13),
        duration: 900,
        essential: true,
      });
    });
    return () => {
      cancelled = true;
    };
  }, [focusRoadId, roads]);

  // Підгонка карти під усі ділянки траси з посилання ?ref={ref}.
  useEffect(() => {
    const map = mapRef.current;
    if (!map || !layersReadyRef.current || !focusRef || !roads) return;
    if (lastFocusedRefRef.current === focusRef) return;

    const refSegments = roads.features.filter(
      (feature) => feature.properties.ref === focusRef,
    );
    if (refSegments.length === 0) return;

    lastFocusedRefRef.current = focusRef;
    fitMapToRoadRef(map, refSegments);
  }, [focusRef, roads]);

  // Рух маркера водія, прив'язка до маршруту та ведення карти (слідкування / навігатор / без GPS).
  useEffect(() => {
    const map = mapRef.current;
    if (!map || !layersReadyRef.current || !displayFix) return;

    const displayPosition = getDriverDisplayPosition(navProgress, displayFix);
    const heading = resolveDriverHeading(
      displayFix,
      navProgress,
      driverAnimRef.current.heading,
    );
    animateDriverMarker(map, driverAnimRef, displayPosition, heading, displayFix.accuracy);

    // В інерційному режимі водій може перетягнути карту до знайомого орієнтира,
    // тому автоцентрування вимикаємо, доки він не натисне «📍 Я тут».
    if (isDeadReckoning && drMapDetachedRef.current) return;

    if (navMode === 'follow') {
      map.easeTo({
        center: [displayPosition.lon, displayPosition.lat],
        duration: NAV_FOLLOW_DURATION_MS,
        essential: true,
      });
    } else if (navMode === 'course_up') {
      map.easeTo({
        center: [displayPosition.lon, displayPosition.lat],
        bearing: heading,
        pitch: NAV_COURSE_PITCH,
        zoom: Math.max(map.getZoom(), NAV_COURSE_ZOOM),
        duration: NAV_FOLLOW_DURATION_MS,
        essential: true,
      });
    }
  }, [displayFix, navProgress, navMode, isDeadReckoning, drMapDetached]);

  // Підганяємо камеру під новий обраний маршрут. Перерахування метрик
  // (наприклад, після нового відгуку) не повинно рухати карту.
  useEffect(() => {
    const map = mapRef.current;
    if (!map || !layersReadyRef.current || !selectedRouteId) return;

    const selected = latestRef.current.routes.find((route) => route.id === selectedRouteId);
    if (selected) fitMapToRoute(map, selected);
  }, [selectedRouteId]);

  const isTracking = (gpsActive || isDeadReckoning) && navMode !== 'off';
  const locationButtonAriaLabel = isDeadReckoning
    ? 'Режим без GPS: увімкнути звичайний GPS'
    : !gpsActive
      ? 'Моє місцезнаходження: показати позицію на карті'
      : navMode === 'off'
        ? 'Моє місцезнаходження: увімкнути слідкування'
        : navMode === 'follow'
          ? 'Слідкування за місцезнаходженням: увімкнути режим навігатора'
          : 'Режим навігатора: вимкнути слідкування';

  return (
    <div className="absolute inset-0">
      <div
        ref={containerRef}
        className={`absolute inset-0 h-full w-full ${
          paintActive && paintSelectionMode === 'brush' ? 'vialy-map-painting' : ''
        }`}
        style={
          paintActive && paintSelectionMode === 'brush'
            ? { touchAction: 'none' }
            : undefined
        }
        role="application"
        aria-label="Інтерактивна карта якості автомобільних доріг України"
      />

      <div
        className={`pointer-events-none absolute inset-x-0 z-40 flex flex-col items-center gap-2 px-3 md:top-4 ${
          isDeadReckoning ? 'top-[76px]' : 'top-3'
        }`}
      >
        {!paintActive && navMode !== 'off' && navAlert && (
          <div
            role="alert"
            aria-live="assertive"
            className="vialy-nav-alert pointer-events-auto flex w-full max-w-[min(92vw,560px)] items-start gap-2.5 rounded-2xl border-2 border-red-500 bg-red-600 px-4 py-3 text-white shadow-[0_18px_45px_-12px_rgba(185,28,28,0.8)]"
          >
            <span className="mt-0.5 shrink-0 text-lg leading-none" aria-hidden="true">
              ⚠️
            </span>
            <span className="flex-1 text-sm font-extrabold leading-snug sm:text-base">
              {navAlert.message}
            </span>
            <button
              type="button"
              onClick={() => setNavAlert(null)}
              aria-label="Закрити попередження"
              title="Закрити попередження"
              className="-mr-1 -mt-1 flex h-7 w-7 shrink-0 items-center justify-center rounded-full text-white/85 transition hover:bg-white/15 hover:text-white focus:outline-none focus-visible:ring-2 focus-visible:ring-white"
            >
              <X className="h-4 w-4" aria-hidden="true" />
            </button>
          </div>
        )}

        {!paintActive && isDeadReckoning && selectedRoute && searchPanelCollapsed && (
          <div
            role="status"
            aria-live="polite"
            className="vialy-dr-banner pointer-events-auto flex w-full max-w-[min(94vw,640px)] flex-col gap-2 rounded-2xl border border-amber-300 bg-white/95 px-3 py-2.5 text-slate-900 shadow-[0_18px_45px_-15px_rgba(15,23,42,0.45)] backdrop-blur-md"
          >
            <div className="flex flex-wrap items-center justify-center gap-x-1.5 gap-y-0.5 text-center text-xs font-extrabold leading-snug sm:text-sm">
              <span>📡 Навігація без GPS (по маршруту)</span>
              <span className="whitespace-nowrap text-amber-700">
                • ~{virtualSpeedKmh} км/год
              </span>
              {navProgress && (
                <span className="whitespace-nowrap text-slate-700">
                  • {formatNavRemaining(navProgress.remainingKm, navProgress.remainingMinutes)}
                </span>
              )}
              {drPaused && (
                <span className="rounded-full bg-amber-100 px-2 py-0.5 text-[10px] font-bold uppercase tracking-wide text-amber-800">
                  ⏸️ пауза
                </span>
              )}
            </div>
            <div className="grid grid-cols-2 gap-2">
              <button
                type="button"
                onClick={() => handleAdjustDeadReckoningSpeed(DEAD_RECKONING_SPEED_STEP_KMH)}
                aria-label={`Збільшити швидкість на ${DEAD_RECKONING_SPEED_STEP_KMH} км/год`}
                title="Збільшити швидкість"
                className="inline-flex min-h-11 items-center justify-center rounded-xl border border-slate-200 bg-white px-2 text-sm font-extrabold text-slate-800 transition hover:border-amber-300 hover:bg-amber-50 focus:outline-none focus-visible:ring-2 focus-visible:ring-amber-400 active:scale-[0.98]"
              >
                +{DEAD_RECKONING_SPEED_STEP_KMH} км/год
              </button>
              <button
                type="button"
                onClick={handleToggleDeadReckoningPause}
                aria-label={drPaused ? 'Продовжити рух по маршруту' : 'Зупинити рух по маршруту'}
                title={drPaused ? 'Продовжити рух' : 'Я стою — пауза'}
                className="inline-flex min-h-11 items-center justify-center gap-1.5 rounded-xl border border-amber-200 bg-amber-50 px-2 text-sm font-extrabold text-amber-900 transition hover:border-amber-300 hover:bg-amber-100 focus:outline-none focus-visible:ring-2 focus-visible:ring-amber-400 active:scale-[0.98]"
              >
                {drPaused ? '▶️ Їду' : '⏸️ Стою'}
              </button>
              <button
                type="button"
                onClick={() => handleAdjustDeadReckoningSpeed(-DEAD_RECKONING_SPEED_STEP_KMH)}
                aria-label={`Зменшити швидкість на ${DEAD_RECKONING_SPEED_STEP_KMH} км/год`}
                title="Зменшити швидкість"
                className="inline-flex min-h-11 items-center justify-center rounded-xl border border-slate-200 bg-white px-2 text-sm font-extrabold text-slate-800 transition hover:border-amber-300 hover:bg-amber-50 focus:outline-none focus-visible:ring-2 focus-visible:ring-amber-400 active:scale-[0.98]"
              >
                -{DEAD_RECKONING_SPEED_STEP_KMH} км/год
              </button>
              <button
                type="button"
                onClick={handleImHereOnRoute}
                aria-label="Я тут — притягнути стрілку до найближчої точки маршруту від центру екрана"
                title="Я тут — синхронізувати позицію з центром карти"
                className="inline-flex min-h-11 items-center justify-center gap-1.5 rounded-xl border border-sky-200 bg-sky-50 px-2 text-sm font-extrabold text-sky-800 transition hover:border-sky-300 hover:bg-sky-100 focus:outline-none focus-visible:ring-2 focus-visible:ring-sky-400 active:scale-[0.98]"
              >
                📍 Я тут
              </button>
            </div>
          </div>
        )}
      </div>

      {!paintActive && (
      <div className="vialy-map-actions-dock pointer-events-none fixed right-3 z-20 flex w-11 flex-col items-center gap-2.5">
        {gpsError && (
          <div
            role="alert"
            className="pointer-events-auto w-max max-w-[260px] self-end rounded-xl border border-red-200 bg-red-50/95 px-3 py-2 text-[11px] font-semibold leading-snug text-red-700 shadow-md backdrop-blur"
          >
            {gpsError}
          </div>
        )}

        {isTracking && selectedRoute && navProgress && !isDeadReckoning && (
          <div
            role="status"
            aria-live="polite"
            className="vialy-nav-progress pointer-events-auto flex w-max max-w-[260px] flex-col items-end gap-0.5 self-end rounded-2xl border border-blue-200/80 bg-white/95 px-3.5 py-2 text-right text-xs font-bold text-slate-800 shadow-[0_12px_30px_-10px_rgba(15,23,42,0.35)] backdrop-blur-md"
          >
            <span
              className={`inline-flex items-center gap-1.5 text-[11px] font-bold uppercase tracking-wide ${
                isDeadReckoning ? 'text-amber-700' : 'text-blue-600'
              }`}
            >
              <span aria-hidden="true">
                {isDeadReckoning ? '📡' : navMode === 'course_up' ? '🧭' : '🎯'}
              </span>
              {isDeadReckoning
                ? 'Без GPS (інерція)'
                : navMode === 'course_up'
                  ? 'Режим навігатора'
                  : 'Слідкування'}
            </span>
            <span>{formatNavRemaining(navProgress.remainingKm, navProgress.remainingMinutes)}</span>
          </div>
        )}

        {isTracking && !displayFix && !gpsError && !isDeadReckoning && (
          <div
            role="status"
            aria-live="polite"
            className="pointer-events-auto w-max max-w-[260px] self-end rounded-xl border border-blue-100 bg-white/95 px-3 py-2 text-[11px] font-semibold text-blue-700 shadow-md backdrop-blur"
          >
            Визначаємо місцезнаходження…
          </div>
        )}

        {selectedRoute && !isDeadReckoning && (
          <button
            type="button"
            onClick={handleStartDeadReckoning}
            aria-label="Їхати без GPS (інерційна навігація по маршруту)"
            title="Їхати без GPS (інерційна навігація по маршруту)"
            className="vialy-dr-start-button pointer-events-auto inline-flex h-11 shrink-0 items-center gap-2 self-end whitespace-nowrap rounded-full border border-amber-300 bg-white/95 px-3.5 text-xs font-bold text-amber-900 shadow-[0_12px_30px_-10px_rgba(15,23,42,0.45)] backdrop-blur-md transition hover:border-amber-400 hover:bg-amber-50 focus:outline-none focus-visible:ring-2 focus-visible:ring-amber-400"
          >
            <span aria-hidden="true" className="text-base leading-none">
              🧭
            </span>
            <span>Їхати без GPS</span>
          </button>
        )}

        <button
          type="button"
          onClick={() => {
            const next = !soundEnabledRef.current;
            soundEnabledRef.current = next;
            setSoundEnabled(next);
            if (next) {
              primeNavigationAudio();
              primeNavigationSpeech();
            }
          }}
          aria-label={
            soundEnabled
              ? 'Вимкнути звук попереджень'
              : 'Увімкнути звук попереджень'
          }
          aria-pressed={soundEnabled}
          title={
            soundEnabled
              ? 'Звук попереджень увімкнено — натисніть, щоб вимкнути'
              : 'Звук попереджень вимкнено — натисніть, щоб увімкнути'
          }
          className="vialy-nav-sound-button pointer-events-auto inline-flex h-11 w-11 shrink-0 items-center justify-center rounded-full border border-slate-200/90 bg-white/95 text-slate-700 shadow-[0_10px_24px_-10px_rgba(15,23,42,0.4)] backdrop-blur-md transition hover:border-blue-300 hover:bg-blue-50 hover:text-blue-700 focus:outline-none focus-visible:ring-2 focus-visible:ring-blue-400"
        >
          {soundEnabled ? (
            <Volume2 className="h-5 w-5" aria-hidden="true" />
          ) : (
            <VolumeX className="h-5 w-5" aria-hidden="true" />
          )}
        </button>

        <button
          type="button"
          onClick={handleLocationClick}
          aria-label={locationButtonAriaLabel}
          title={locationButtonAriaLabel}
          className={`vialy-location-button pointer-events-auto inline-flex h-11 w-11 shrink-0 items-center justify-center rounded-full border shadow-[0_12px_30px_-10px_rgba(15,23,42,0.45)] backdrop-blur-md transition focus:outline-none focus-visible:ring-2 focus-visible:ring-blue-400 ${
            navMode === 'course_up'
              ? 'border-sky-400/70 bg-linear-to-r from-blue-600 to-sky-500 text-white hover:from-blue-700 hover:to-sky-600'
              : navMode === 'follow'
                ? 'border-blue-500 bg-blue-600 text-white hover:bg-blue-700'
                : 'border-slate-200/90 bg-white/95 text-slate-800 hover:border-blue-300 hover:bg-blue-50'
          }`}
        >
          {navMode === 'off' ? (
            <Crosshair className="h-5 w-5 shrink-0" aria-hidden="true" />
          ) : (
            <Navigation className="h-5 w-5 shrink-0" aria-hidden="true" />
          )}
        </button>
      </div>
      )}
    </div>
  );
}
