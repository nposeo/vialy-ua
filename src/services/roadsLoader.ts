/**
 * Завантаження L-доріг чанками 1°×1° (public/local_roads/) з передзавантаженням
 * сусідніх квадратів навколо видимої області карти.
 */
import type { RoadsData } from '@/types/road';

/** Локальні L-дороги підвантажуються чанками 1°×1° починаючи з цього зуму. */
export const LOCAL_ROADS_MIN_ZOOM = 10;
/** Скільки сусідніх квадратів 1°×1° довантажувати навколо видимих. */
export const LOCAL_ROADS_PREFETCH_RADIUS = 1;
/** Дебаунс після moveend (мс), щоб не смикати мережу під час зуму/перетягування. */
export const LOCAL_ROADS_DEBOUNCE_MS = 300;
export const LOCAL_ROADS_CHUNK_BASE = '/local_roads/chunk_';
export const LOCAL_ROADS_INDEX_URL = '/local_roads_index.json';

/** Запобіжник від надмірної кількості чанків на дуже широкому екрані. */
const MAX_LOCAL_ROADS_CHUNKS = 121;

export interface MapBoundsLike {
  getWest(): number;
  getSouth(): number;
  getEast(): number;
  getNorth(): number;
}

export function localChunkUrl(key: string): string {
  return `${LOCAL_ROADS_CHUNK_BASE}${key}.json`;
}

/**
 * Ключі чанків 1°×1°, які перетинають прямокутник карти, плюс сусідні квадрати
 * в радіусі `radius` (за замовчуванням 1 — видимі + один сусідній шар).
 */
export function localChunkKeysForBounds(
  bounds: MapBoundsLike,
  radius: number = LOCAL_ROADS_PREFETCH_RADIUS,
): string[] {
  const visibleWest = Math.max(-180, Math.min(179, Math.floor(bounds.getWest())));
  const visibleEast = Math.max(-180, Math.min(179, Math.floor(bounds.getEast())));
  const visibleSouth = Math.max(-90, Math.min(89, Math.floor(bounds.getSouth())));
  const visibleNorth = Math.max(-90, Math.min(89, Math.floor(bounds.getNorth())));

  if (visibleEast < visibleWest || visibleNorth < visibleSouth) return [];

  const safeRadius = Math.max(0, Math.floor(radius));
  const west = Math.max(-180, visibleWest - safeRadius);
  const east = Math.min(179, visibleEast + safeRadius);
  const south = Math.max(-90, visibleSouth - safeRadius);
  const north = Math.min(89, visibleNorth + safeRadius);

  if ((east - west + 1) * (north - south + 1) > MAX_LOCAL_ROADS_CHUNKS) {
    if (safeRadius > 0) return localChunkKeysForBounds(bounds, 0);
    return [];
  }

  const keys: string[] = [];
  for (let lat = south; lat <= north; lat += 1) {
    for (let lng = west; lng <= east; lng += 1) {
      keys.push(`${lat}_${lng}`);
    }
  }
  return keys;
}

export function normalizeLocalRoadsChunk(data: unknown): RoadsData | null {
  if (!data || typeof data !== 'object') return null;
  const collection = data as { type?: unknown; features?: unknown };
  if (collection.type !== 'FeatureCollection' || !Array.isArray(collection.features)) {
    return null;
  }
  return data as RoadsData;
}

/**
 * Кешує завантажені чанки в межах одного екземпляра карти: повторні `moveend`
 * не роблять повторних запитів, а паралельні виклики для того самого ключа
 * використовують один in-flight Promise.
 */
export class LocalRoadsLoader {
  private readonly loaded = new Set<string>();
  private readonly pending = new Map<string, Promise<RoadsData | null>>();

  isLoaded(key: string): boolean {
    return this.loaded.has(key);
  }

  isPending(key: string): boolean {
    return this.pending.has(key);
  }

  load(key: string): Promise<RoadsData | null> {
    if (this.loaded.has(key)) return Promise.resolve(null);
    const inflight = this.pending.get(key);
    if (inflight) return inflight;

    const request = fetch(localChunkUrl(key))
      .then(async (response) => {
        if (!response.ok) return null;
        return (await response.json()) as unknown;
      })
      .then((data) => {
        const normalized = normalizeLocalRoadsChunk(data);
        if (normalized) this.loaded.add(key);
        return normalized;
      })
      .catch((error: unknown) => {
        console.warn(`Не вдалося завантажити локальні дороги ${key}`, error);
        return null;
      })
      .finally(() => {
        this.pending.delete(key);
      });

    this.pending.set(key, request);
    return request;
  }
}

let localRoadIndexPromise: Promise<Map<string, [number, number]>> | null = null;

/** Легкий індекс L-ділянок (id → координати середини) для переходів ?road=l-… */
export function loadLocalRoadIndex(): Promise<Map<string, [number, number]>> {
  if (!localRoadIndexPromise) {
    localRoadIndexPromise = fetch(LOCAL_ROADS_INDEX_URL)
      .then(async (response) => {
        if (!response.ok) throw new Error(`HTTP ${response.status}`);
        return (await response.json()) as unknown;
      })
      .then((data) => {
        const index = new Map<string, [number, number]>();
        if (!Array.isArray(data)) return index;
        for (const raw of data) {
          if (!raw || typeof raw !== 'object') continue;
          const entry = raw as { id?: unknown; coords?: unknown };
          if (typeof entry.id !== 'string' || !Array.isArray(entry.coords)) continue;
          const lng = Number(entry.coords[0]);
          const lat = Number(entry.coords[1]);
          if (!Number.isFinite(lng) || !Number.isFinite(lat)) continue;
          index.set(entry.id, [lng, lat]);
        }
        return index;
      })
      .catch((error: unknown) => {
        console.warn('Не вдалося завантажити /local_roads_index.json', error);
        localRoadIndexPromise = null;
        return new Map<string, [number, number]>();
      });
  }
  return localRoadIndexPromise;
}
