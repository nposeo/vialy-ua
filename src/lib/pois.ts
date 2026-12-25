import type { PoiType, RoutePoi } from '../types/poi';

/** Запас навколо bbox маршруту для швидкого попереднього відбору POI (градуси). */
export const POI_BBOX_PAD_DEG = 0.02;
/** Радіус, у межах якого POI вважається розташованим на маршруті, км (250 м). */
export const POI_ROUTE_RADIUS_KM = 0.25;
/** Географічні межі України для валідації координат POI. */
export const POI_UKRAINE_BOUNDS = {
  minLon: 22,
  maxLon: 40.5,
  minLat: 44,
  maxLat: 52.5,
} as const;

/**
 * Нормалізує координати POI: виправляє переставлені lat/lon і відкидає точки
 * поза межами України. Повертає `[lon, lat]` або null.
 */
export function normalizePoiCoordinates(
  lon: number,
  lat: number,
): [number, number] | null {
  if (!Number.isFinite(lon) || !Number.isFinite(lat)) return null;

  let lng = lon;
  let latitude = lat;
  if (lng > 42 && latitude < 41) {
    [lng, latitude] = [latitude, lng];
  }

  if (
    lng < POI_UKRAINE_BOUNDS.minLon ||
    lng > POI_UKRAINE_BOUNDS.maxLon ||
    latitude < POI_UKRAINE_BOUNDS.minLat ||
    latitude > POI_UKRAINE_BOUNDS.maxLat
  ) {
    return null;
  }

  return [lng, latitude];
}

export interface PoiTypeMeta {
  /** Українська назва типу для інтерфейсу. */
  label: string;
  /** Емодзі-іконка маркера. */
  icon: string;
}

export const POI_TYPE_META: Record<PoiType, PoiTypeMeta> = {
  fuel: { label: 'АЗС', icon: '⛽' },
  tyres: { label: 'Шиномонтаж', icon: '🛞' },
};

export function isPoiType(value: unknown): value is PoiType {
  return value === 'fuel' || value === 'tyres';
}

/** Короткий кілометраж POI від старту: «850 м», «4,2 км», «142 км». */
export function formatPoiKmShort(km: number): string {
  if (!Number.isFinite(km) || km < 0) return '—';
  if (km < 1) return `${Math.round(km * 1000)} м`;
  if (km < 10) return `${km.toFixed(1).replace('.', ',')} км`;
  return `${Math.round(km)} км`;
}

/** Підпис маркера/попапа: «⛽ WOG • 142 км маршруту». */
export function formatPoiMarkerLabel(poi: Pick<RoutePoi, 'type' | 'name' | 'km'>): string {
  const meta = POI_TYPE_META[poi.type];
  const kmLabel =
    !Number.isFinite(poi.km) || poi.km < 0
      ? '—'
      : `${formatPoiKmShort(poi.km)} маршруту`;
  return `${meta.icon} ${poi.name} • ${kmLabel}`;
}
