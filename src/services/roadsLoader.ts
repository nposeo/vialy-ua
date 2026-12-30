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

/** Основні дороги України (усі траси + оцінки). */
export const ROADS_GEOJSON_URL = '/roads.geojson?v=ukraine-full';
/** Кількість повторних спроб завантажити великий файл доріг на слабкому LTE. */
export const ROADS_FETCH_RETRIES = 3;
/** Пауза між повторними спробами, мс. */
export const ROADS_FETCH_RETRY_DELAY_MS = 1500;

const ROADS_DB_NAME = 'vialy-ua-roads';
const ROADS_DB_STORE = 'geo-json';
const ROADS_DB_VERSION = 1;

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

export interface FetchJsonRetryOptions {
  retries?: number;
  delayMs?: number;
  fetchImpl?: typeof fetch;
  sleep?: (ms: number) => Promise<void>;
}

function defaultSleep(ms: number): Promise<void> {
  return new Promise((resolve) => {
    setTimeout(resolve, ms);
  });
}

/**
 * Завантажує JSON із повторними спробами: за замовчуванням 3 повторні спроби
 * (разом із першою — 4 запити) з паузою 1.5 с після кожної невдачі.
 */
export async function fetchJsonWithRetry(
  url: string,
  options: FetchJsonRetryOptions = {},
): Promise<unknown> {
  const retries = Math.max(0, Math.floor(options.retries ?? ROADS_FETCH_RETRIES));
  const delayMs = Math.max(0, options.delayMs ?? ROADS_FETCH_RETRY_DELAY_MS);
  const fetchImpl = options.fetchImpl ?? fetch;
  const sleep = options.sleep ?? defaultSleep;

  let lastError: unknown = new Error('Невідома помилка завантаження');
  for (let attempt = 0; attempt <= retries; attempt += 1) {
    try {
      const response = await fetchImpl(url);
      if (!response.ok) {
        throw new Error(`HTTP ${response.status}`);
      }
      return await response.json();
    } catch (error: unknown) {
      lastError = error;
      if (attempt < retries) {
        await sleep(delayMs);
      }
    }
  }
  throw lastError;
}

function openRoadsDatabase(): Promise<IDBDatabase | null> {
  if (typeof indexedDB === 'undefined') return Promise.resolve(null);
  return new Promise((resolve) => {
    try {
      const request = indexedDB.open(ROADS_DB_NAME, ROADS_DB_VERSION);
      request.onupgradeneeded = () => {
        const database = request.result;
        if (!database.objectStoreNames.contains(ROADS_DB_STORE)) {
          database.createObjectStore(ROADS_DB_STORE);
        }
      };
      request.onsuccess = () => resolve(request.result);
      request.onerror = () => resolve(null);
      request.onblocked = () => resolve(null);
    } catch {
      resolve(null);
    }
  });
}

/** Читає закешовані /roads.geojson з IndexedDB (миттєвий старт на слабкому LTE). */
export async function readRoadsFromIndexedDb(url: string): Promise<RoadsData | null> {
  if (typeof indexedDB === 'undefined') return null;
  const database = await openRoadsDatabase();
  if (!database) return null;
  try {
    return await new Promise<RoadsData | null>((resolve) => {
      const transaction = database.transaction(ROADS_DB_STORE, 'readonly');
      const request = transaction.objectStore(ROADS_DB_STORE).get(url);
      request.onsuccess = () => resolve(normalizeLocalRoadsChunk(request.result));
      request.onerror = () => resolve(null);
      transaction.oncomplete = () => database.close();
      transaction.onerror = () => {
        database.close();
        resolve(null);
      };
      transaction.onabort = () => {
        database.close();
        resolve(null);
      };
    });
  } catch {
    database.close();
    return null;
  }
}

/** Зберігає /roads.geojson в IndexedDB; помилки кешу не впливають на роботу карти. */
export async function writeRoadsToIndexedDb(url: string, data: RoadsData): Promise<void> {
  if (typeof indexedDB === 'undefined') return;
  const database = await openRoadsDatabase();
  if (!database) return;
  try {
    await new Promise<void>((resolve) => {
      const transaction = database.transaction(ROADS_DB_STORE, 'readwrite');
      transaction.objectStore(ROADS_DB_STORE).put(data, url);
      transaction.oncomplete = () => {
        database.close();
        resolve();
      };
      transaction.onerror = () => {
        database.close();
        resolve();
      };
      transaction.onabort = () => {
        database.close();
        resolve();
      };
    });
  } catch {
    database.close();
  }
}

/**
 * Завантажує /roads.geojson з IndexedDB-кешу, а якщо його немає — по мережі
 * з 3 повторними спробами й одразу зберігає результат для наступних відкриттів.
 */
export async function loadRoadsGeoJson(
  url: string = ROADS_GEOJSON_URL,
): Promise<RoadsData> {
  const cached = await readRoadsFromIndexedDb(url);
  if (cached) return cached;

  const data = await fetchJsonWithRetry(url);
  const normalized = normalizeLocalRoadsChunk(data);
  if (!normalized) {
    throw new Error('Некоректний формат /roads.geojson');
  }
  // Зберігаємо у фоні, не затримуючи показ карти.
  void writeRoadsToIndexedDb(url, normalized);
  return normalized;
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
