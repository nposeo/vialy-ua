import type { Feature, Point } from 'geojson';

/** Тип об’єкта інфраструктури: АЗС або шиномонтаж/СТО. */
export type PoiType = 'fuel' | 'tyres';

/** Властивості нормалізованого POI з public/pois.geojson. */
export interface PoiProperties {
  id: string;
  type: PoiType;
  name: string;
}

export type PoiFeature = Feature<Point, PoiProperties> & { id: string };

/** Колекція АЗС і шиномонтажів із файлу /pois.geojson. */
export interface PoisData {
  type: 'FeatureCollection';
  features: PoiFeature[];
}

/** POI, що лежить на активному маршруті, із кілометром від старту. */
export interface RoutePoi {
  id: string;
  type: PoiType;
  name: string;
  lon: number;
  lat: number;
  /** Відстань від старту маршруту вздовж його лінії, км. */
  km: number;
}
