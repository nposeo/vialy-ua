'use client';

import { useCallback, useEffect, useRef } from 'react';
import type {
  ExpressionSpecification,
  FilterSpecification,
  GeoJSONSource,
  LayerSpecification,
  Map as MapLibreMap,
  Marker,
  Popup,
} from 'maplibre-gl';
import type { CamerasData } from '@/types/camera';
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
  highlightedCameraIds: ReadonlySet<string>;
  routes: RouteAlternative[];
  selectedRouteId: string | null;
  selectedRoadId: string | null;
  /** Ділянка, до якої карта має плавно перелетіти (з параметра ?road={id}). */
  focusRoadId: string | null;
  origin: MapPoint | null;
  destination: MapPoint | null;
  onRoadsLoaded: (data: RoadsData) => void;
  onRoadsError: (message: string) => void;
  onCamerasLoaded: (data: unknown) => void;
  onRoadSelect: (road: RoadFeature) => void;
  onBackgroundClick: () => void;
}

const ROADS_SOURCE = 'roads';
const ROUTES_SOURCE = 'routes';
const CAMERAS_SOURCE = 'cameras';
const ROUTE_CAMERAS_SOURCE = 'route-cameras';

const ROADS_GLOW_LAYER = 'roads-selected-glow';
const ROADS_LINE_LAYERS = {
  M: 'roads-line-m',
  H: 'roads-line-h',
  P: 'roads-line-p',
  T: 'roads-line-t',
} as const;
const ROADS_MAJOR_LABEL_LAYER = 'roads-label-major';
const ROADS_REGIONAL_LABEL_LAYER = 'roads-label-regional';
const ROADS_LOCAL_LABEL_LAYER = 'roads-label-local';
const ROUTES_INACTIVE_LAYER = 'routes-inactive';
const ROUTES_CASING_LAYER = 'routes-selected-casing';
const ROUTES_ACTIVE_LAYER = 'routes-selected';
const CAMERAS_CLUSTER_LAYER = 'cameras-clusters';
const CAMERAS_CLUSTER_COUNT_LAYER = 'cameras-cluster-count';
const CAMERAS_POINTS_LAYER = 'cameras-points';
const ROUTE_CAMERAS_HALO_LAYER = 'route-cameras-halo';
const ROUTE_CAMERAS_LAYER = 'route-cameras';

/** Зуми появи категорій доріг: M/H — завжди, P — з 7.5, T — з 9.5. */
const ZOOM_P_MIN = 7.5;
const ZOOM_T_MIN = 9.5;

/** Усі шари ліній доріг (використовуються для кліків, курсора й підсвічування). */
const ROAD_LINE_LAYER_IDS = [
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
  ROUTE_CAMERAS_HALO_LAYER,
  ROUTE_CAMERAS_LAYER,
] as const;

const CAMERA_ICON_ID = 'vialy-camera';
const CAMERA_ICON_ACTIVE_ID = 'vialy-camera-active';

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
const ROAD_COLOR_EXPRESSION = [
  'case',
  ['>=', ['get', 'rating'], 4],
  COLOR_ROAD_GOOD,
  ['>=', ['get', 'rating'], 2.5],
  COLOR_ROAD_FAIR,
  COLOR_ROAD_POOR,
] as unknown as ExpressionSpecification;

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

function zoomInterpolate(stops: ReadonlyArray<readonly [number, number]>): ExpressionSpecification {
  const expression: unknown[] = ['interpolate', ['linear'], ['zoom']];
  for (const [zoom, value] of stops) expression.push(zoom, value);
  return expression as unknown as ExpressionSpecification;
}

function roadClassFilter(roadClass: keyof typeof ROADS_LINE_LAYERS): FilterSpecification {
  return ['==', ['get', 'roadClass'], roadClass] as unknown as FilterSpecification;
}

interface RoadLineLayerStyle {
  id: string;
  roadClass: keyof typeof ROADS_LINE_LAYERS;
  minzoom?: number;
  widthStops: ReadonlyArray<readonly [number, number]>;
  opacityStops?: ReadonlyArray<readonly [number, number]>;
}

/**
 * Лінії доріг за категоріями: на загальному масштабі видно лише магістралі
 * M/H, далі плавно з'являються регіональні P, а з наближенням — територіальні T.
 */
const ROAD_LINE_STYLES: ReadonlyArray<RoadLineLayerStyle> = [
  {
    id: ROADS_LINE_LAYERS.T,
    roadClass: 'T',
    minzoom: ZOOM_T_MIN,
    widthStops: [
      [ZOOM_T_MIN, 0.4],
      [10.3, 3.2],
      [11, 4],
      [14, 5.5],
      [17, 6],
    ],
    opacityStops: [
      [ZOOM_T_MIN, 0],
      [10.2, 0.95],
    ],
  },
  {
    id: ROADS_LINE_LAYERS.P,
    roadClass: 'P',
    minzoom: ZOOM_P_MIN,
    widthStops: [
      [ZOOM_P_MIN, 0.4],
      [8.2, 2.4],
      [9, 3],
      [12, 4.2],
      [16, 5],
    ],
    opacityStops: [
      [ZOOM_P_MIN, 0],
      [8.1, 0.95],
    ],
  },
  {
    id: ROADS_LINE_LAYERS.H,
    roadClass: 'H',
    widthStops: [
      [5, 3],
      [7, 3.5],
      [9, 4],
      [12, 5],
      [16, 6],
    ],
  },
  {
    id: ROADS_LINE_LAYERS.M,
    roadClass: 'M',
    widthStops: [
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
    filter: roadClassFilter('T'),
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
    filter: roadClassFilter('P'),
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
      'any',
      ['==', ['get', 'roadClass'], 'M'],
      ['==', ['get', 'roadClass'], 'H'],
    ] as unknown as FilterSpecification,
    minzoom: 5.5,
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

  map.addSource(ROADS_SOURCE, { type: 'geojson', data: EMPTY_DATA });
  map.addSource(ROUTES_SOURCE, { type: 'geojson', data: EMPTY_DATA });
  map.addSource(CAMERAS_SOURCE, {
    type: 'geojson',
    data: EMPTY_DATA,
    cluster: true,
    clusterMaxZoom: 12,
    clusterRadius: 48,
  });
  map.addSource(ROUTE_CAMERAS_SOURCE, { type: 'geojson', data: EMPTY_DATA });

  const roadLayers: LayerSpecification[] = [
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
      filter: roadClassFilter(style.roadClass),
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

  const layers: LayerSpecification[] = [
    ...roadLayers,
    {
      id: ROUTES_INACTIVE_LAYER,
      type: 'line',
      source: ROUTES_SOURCE,
      filter: ['!=', ['get', 'selected'], true],
      layout: { 'line-cap': 'round', 'line-join': 'round' },
      paint: {
        'line-color': '#94a3b8',
        'line-width': 4,
        'line-opacity': 0.4,
      },
    },
    {
      id: ROUTES_CASING_LAYER,
      type: 'line',
      source: ROUTES_SOURCE,
      filter: ['==', ['get', 'selected'], true],
      layout: { 'line-cap': 'round', 'line-join': 'round' },
      paint: {
        'line-color': '#ffffff',
        'line-width': 9,
        'line-opacity': 0.95,
        'line-blur': 0.5,
      },
    },
    {
      id: ROUTES_ACTIVE_LAYER,
      type: 'line',
      source: ROUTES_SOURCE,
      filter: ['==', ['get', 'selected'], true],
      layout: { 'line-cap': 'round', 'line-join': 'round' },
      paint: {
        'line-color': '#2563eb',
        'line-width': 5.5,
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
      id: ROUTE_CAMERAS_HALO_LAYER,
      type: 'circle',
      source: ROUTE_CAMERAS_SOURCE,
      paint: {
        'circle-radius': 19,
        'circle-color': '#e11d48',
        'circle-opacity': 0.22,
        'circle-stroke-width': 2,
        'circle-stroke-color': '#e11d48',
        'circle-stroke-opacity': 0.55,
      },
    },
    {
      id: ROUTE_CAMERAS_LAYER,
      type: 'symbol',
      source: ROUTE_CAMERAS_SOURCE,
      layout: {
        'icon-image': CAMERA_ICON_ACTIVE_ID,
        'icon-size': 0.95,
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
    .map((feature) => ({
      type: 'Feature',
      id: feature.id,
      properties: feature.properties,
      geometry: feature.geometry,
    }));

  void source.setData({ type: 'FeatureCollection', features } as unknown as SourceData);
}

function applyCameraVisibility(map: MapLibreMap, visible: boolean): void {
  for (const layerId of CAMERA_LAYERS) {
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

function createMarkerElement(kind: 'origin' | 'destination'): HTMLDivElement {
  const element = document.createElement('div');
  element.className = `vialy-marker vialy-marker--${kind}`;
  element.setAttribute('aria-hidden', 'true');
  return element;
}

export default function MapCanvas({
  roads,
  cameras,
  showCameras,
  highlightedCameraIds,
  routes,
  selectedRouteId,
  selectedRoadId,
  focusRoadId,
  origin,
  destination,
  onRoadsLoaded,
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
  const popupRef = useRef<Popup | null>(null);
  const lastFocusedRoadIdRef = useRef<string | null>(null);
  const markersRef = useRef<{ origin: Marker | null; destination: Marker | null }>({
    origin: null,
    destination: null,
  });

  /** Актуальні пропси для обробників картки, які створюються один раз. */
  const latestRef = useRef({
    roads,
    cameras,
    showCameras,
    highlightedCameraIds,
    routes,
    selectedRouteId,
    selectedRoadId,
    focusRoadId,
    origin,
    destination,
    onRoadsLoaded,
    onRoadsError,
    onCamerasLoaded,
    onRoadSelect,
    onBackgroundClick,
  });

  useEffect(() => {
    latestRef.current = {
      roads,
      cameras,
      showCameras,
      highlightedCameraIds,
      routes,
      selectedRouteId,
      selectedRoadId,
      focusRoadId,
      origin,
      destination,
      onRoadsLoaded,
      onRoadsError,
      onCamerasLoaded,
      onRoadSelect,
      onBackgroundClick,
    };
  });

  const closeCameraPopup = useCallback(() => {
    popupRef.current?.remove();
    popupRef.current = null;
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

    fetch('/roads.geojson', { cache: 'no-store' })
      .then(async (response) => {
        if (!response.ok) throw new Error(`HTTP ${response.status}`);
        return (await response.json()) as unknown;
      })
      .then((data) => {
        if (cancelled) return;
        latestRef.current.onRoadsLoaded(data as RoadsData);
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

      map.addControl(
        new maplibre.NavigationControl({ showCompass: false, visualizePitch: false }),
        'bottom-right',
      );
      map.addControl(new maplibre.AttributionControl({ compact: true }));

      map.on('load', () => {
        if (disposed) return;

        addBaseLayers(map);
        layersReadyRef.current = true;

        const current = latestRef.current;
        applyRoadsData(map, current.roads);
        applyRoutesData(map, current.routes, current.selectedRouteId);
        applyRoadSelection(map, current.selectedRoadId);
        applyCamerasData(map, current.cameras);
        applyHighlightedCameras(map, current.cameras, current.highlightedCameraIds);
        applyCameraVisibility(map, current.showCameras);
        syncMarkers();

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
          }
        }
      });

      // Клік по будь-якій видимій трасі (або її підпису): знаходимо актуальний
      // запис у стані застосунку та відкриваємо картку ділянки.
      for (const layerId of ROAD_CLICK_LAYER_IDS) {
        map.on('click', layerId, (event) => {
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
        showCameraPopup(event.features?.[0], [event.lngLat.lng, event.lngLat.lat]);
      });

      map.on('click', ROUTE_CAMERAS_LAYER, (event) => {
        showCameraPopup(event.features?.[0], [event.lngLat.lng, event.lngLat.lat]);
      });

      // Клік по порожньому місцю карти закриває картку ділянки.
      map.on('click', (event) => {
        if (!layersReadyRef.current) return;
        const roadHits = map.queryRenderedFeatures(event.point, {
          layers: [...ROAD_CLICK_LAYER_IDS],
        });
        if (roadHits.length > 0) return;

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
      lastFocusedRoadIdRef.current = null;

      const markers = markersRef.current;
      markers.origin?.remove();
      markers.destination?.remove();
      markersRef.current = { origin: null, destination: null };

      mapRef.current?.remove();
      mapRef.current = null;
      maplibreRef.current = null;
      if (process.env.NODE_ENV !== 'production') {
        delete (window as Window & { __vialyMap?: MapLibreMap }).__vialyMap;
      }
    };
  }, [syncMarkers, closeCameraPopup]);

  // Оновлення даних доріг (наприклад, після нового відгуку) — колір перераховує вираз шару.
  useEffect(() => {
    const map = mapRef.current;
    if (!map || !layersReadyRef.current || !roads) return;
    applyRoadsData(map, roads);
  }, [roads]);

  // Оновлення маршрутів та підсвічування обраного.
  useEffect(() => {
    const map = mapRef.current;
    if (!map || !layersReadyRef.current) return;
    applyRoutesData(map, routes, selectedRouteId);
  }, [routes, selectedRouteId]);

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

  useEffect(() => {
    syncMarkers();
  }, [origin, destination, syncMarkers]);

  // Переліт до ділянки з посилання ?road={id}, щойно відомі і геометрія, і карта.
  useEffect(() => {
    const map = mapRef.current;
    if (!map || !layersReadyRef.current || !focusRoadId || !roads) return;
    if (lastFocusedRoadIdRef.current === focusRoadId) return;

    const road = roads.features.find((feature) => feature.properties.id === focusRoadId);
    if (!road) return;

    lastFocusedRoadIdRef.current = focusRoadId;
    flyToRoad(map, road);
  }, [focusRoadId, roads]);

  // Підганяємо камеру під новий обраний маршрут. Перерахування метрик
  // (наприклад, після нового відгуку) не повинно рухати карту.
  useEffect(() => {
    const map = mapRef.current;
    if (!map || !layersReadyRef.current || !selectedRouteId) return;

    const selected = latestRef.current.routes.find((route) => route.id === selectedRouteId);
    if (selected) fitMapToRoute(map, selected);
  }, [selectedRouteId]);

  return (
    <div
      ref={containerRef}
      className="absolute inset-0 h-full w-full"
      role="application"
      aria-label="Інтерактивна карта якості автомобільних доріг України"
    />
  );
}
