import type { Feature, Point } from 'geojson';

/** Нормалізовані властивості камери автофіксації швидкості. */
export interface CameraProperties {
  /** Унікальний ідентифікатор камери. */
  id: string;
  /** Адреса або прив’язка до кілометрового стовпа, напр. «42 км траси М-05 Київ — Одеса». */
  address: string;
  /** Дозволена швидкість, км/год, або null, якщо невідома. */
  speedLimit: number | null;
  /** Напрямок контролю українською: «на схід (85°)», «у прямому напрямку» тощо. */
  direction: string;
}

export type CameraFeature = Feature<Point, CameraProperties> & { id: string };

/** Колекція камер із файлу /cameras.geojson. */
export interface CamerasData {
  type: 'FeatureCollection';
  features: CameraFeature[];
}

/** Камера, що потрапила на активний маршрут. */
export interface RouteCamera {
  id: string;
  address: string;
  speedLimit: number | null;
  direction: string;
  /** Відстань від старту маршруту вздовж його лінії, км. */
  km: number;
}
