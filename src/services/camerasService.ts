import type { CameraFeature, CamerasData } from '@/types/camera';

const COMPASS_DIRECTIONS_UK = [
  'північ',
  'північний схід',
  'схід',
  'південний схід',
  'південь',
  'південний захід',
  'захід',
  'північний захід',
] as const;

/**
 * Перетворює сире значення напрямку контролю на зрозумілий український підпис.
 * Підтримує:
 *  - числовий азимут у градусах (у т.ч. рядком): «85» → «на схід (85°)»;
 *  - OSM-значення `forward` / `backward` / `both`;
 *  - довільний текст (напр. «Київ → Одеса») — повертається як є.
 */
export function formatCameraDirection(raw: unknown): string {
  if (typeof raw === 'number' && Number.isFinite(raw)) {
    return formatAzimuth(raw);
  }

  if (typeof raw !== 'string') return 'не вказано';

  const value = raw.trim();
  if (!value) return 'не вказано';

  const lower = value.toLowerCase();
  if (lower === 'forward') return 'у прямому напрямку';
  if (lower === 'backward') return 'у зворотному напрямку';
  if (lower === 'both') return 'в обох напрямках';

  const numeric = Number(value.replace(',', '.'));
  if (Number.isFinite(numeric)) return formatAzimuth(numeric);

  return value;
}

function formatAzimuth(degrees: number): string {
  const normalized = ((degrees % 360) + 360) % 360;
  const sector = Math.round(normalized / 45) % 8;
  return `на ${COMPASS_DIRECTIONS_UK[sector]} (${Math.round(normalized)}°)`;
}

function parseSpeedLimit(raw: unknown): number | null {
  if (typeof raw === 'number' && Number.isFinite(raw) && raw > 0) {
    return Math.round(raw);
  }

  if (typeof raw === 'string') {
    const match = raw.match(/\d+(?:[.,]\d+)?/);
    if (match) {
      const parsed = Number(match[0].replace(',', '.'));
      if (Number.isFinite(parsed) && parsed > 0) return Math.round(parsed);
    }
  }

  return null;
}

function pickText(...values: unknown[]): string | null {
  for (const value of values) {
    if (typeof value === 'string' && value.trim()) return value.trim();
  }
  return null;
}

/**
 * Перевіряє та нормалізує GeoJSON камер.
 * Підтримує як власний формат застосунку (`address`, `speedLimit`, `direction`),
 * так і OSM-експорт (`name:uk`/`name`, `maxspeed`, `direction`).
 * Повертає null лише якщо файл не є FeatureCollection.
 */
export function normalizeCameras(data: unknown): CamerasData | null {
  if (!data || typeof data !== 'object') return null;

  const collection = data as { type?: unknown; features?: unknown };
  if (collection.type !== 'FeatureCollection' || !Array.isArray(collection.features)) {
    return null;
  }

  const features: CameraFeature[] = [];
  const seenIds = new Set<string>();

  collection.features.forEach((raw: unknown, index: number) => {
    if (!raw || typeof raw !== 'object') return;

    const candidate = raw as {
      id?: string | number;
      geometry?: { type?: string; coordinates?: unknown };
      properties?: Record<string, unknown> | null;
    };
    const geometry = candidate.geometry;

    if (
      geometry?.type !== 'Point' ||
      !Array.isArray(geometry.coordinates) ||
      geometry.coordinates.length < 2
    ) {
      return;
    }

    const lon = Number(geometry.coordinates[0]);
    const lat = Number(geometry.coordinates[1]);
    if (!Number.isFinite(lon) || !Number.isFinite(lat)) return;

    const props = candidate.properties ?? {};
    const baseId = String(candidate.id ?? props.id ?? `camera-${index}`);
    const id = seenIds.has(baseId) ? `${baseId}-${index}` : baseId;
    seenIds.add(id);

    const address =
      pickText(props.address, props['name:uk'], props.name, props.ref) ??
      'Камера автофіксації';

    features.push({
      type: 'Feature',
      id,
      geometry: { type: 'Point', coordinates: [lon, lat] },
      properties: {
        id,
        address,
        speedLimit: parseSpeedLimit(props.speedLimit ?? props.maxspeed),
        direction: formatCameraDirection(props.direction),
      },
    });
  });

  return { type: 'FeatureCollection', features };
}
