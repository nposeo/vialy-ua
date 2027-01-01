import type { GeocodingResult } from '@/types/road';

const GEOCODE_ENDPOINT = '/api/geocode';
const MIN_QUERY_LENGTH = 3;
const MAX_RESULTS = 8;

/**
 * Шукає адреси через серверний проксі `/api/geocode` (Photon із резервним
 * Nominatim). Проксі потрібен, щоб уникнути CORS/User-Agent-обмежень
 * публічних API у продакшні. Підтримує скасування через AbortSignal.
 */
export async function searchAddresses(
  query: string,
  signal?: AbortSignal,
): Promise<GeocodingResult[]> {
  const trimmed = query.trim();
  if (trimmed.length < MIN_QUERY_LENGTH) return [];

  const params = new URLSearchParams({ q: trimmed, limit: String(MAX_RESULTS) });

  const response = await fetch(`${GEOCODE_ENDPOINT}?${params.toString()}`, {
    method: 'GET',
    headers: { Accept: 'application/json' },
    signal,
  });

  if (!response.ok) {
    throw new Error(`Сервіс пошуку адрес тимчасово недоступний (код ${response.status})`);
  }

  const data = (await response.json()) as unknown;
  if (!Array.isArray(data)) return [];

  const seen = new Set<string>();
  const results: GeocodingResult[] = [];

  for (const item of data as GeocodingResult[]) {
    if (
      !item ||
      typeof item.label !== 'string' ||
      typeof item.name !== 'string' ||
      !Number.isFinite(item.lat) ||
      !Number.isFinite(item.lng)
    ) {
      continue;
    }

    const key = `${item.label}@${item.lat.toFixed(4)},${item.lng.toFixed(4)}`;
    if (seen.has(key)) continue;
    seen.add(key);
    results.push(item);
  }

  return results;
}

function createAbortError(): Error {
  if (typeof DOMException !== 'undefined') {
    return new DOMException('Запит скасовано', 'AbortError');
  }
  const error = new Error('Запит скасовано');
  error.name = 'AbortError';
  return error;
}

/**
 * Геокодер із дебаунсом: новий виклик search() скасовує попередній
 * (і таймер очікування, і вже запущений HTTP-запит).
 */
export class DebouncedGeocoder {
  private timer: ReturnType<typeof setTimeout> | null = null;
  private controller: AbortController | null = null;
  private rejectPending: ((reason?: unknown) => void) | null = null;

  constructor(private readonly delayMs = 350) {}

  search(query: string): Promise<GeocodingResult[]> {
    this.cancel();

    return new Promise<GeocodingResult[]>((resolve, reject) => {
      this.rejectPending = reject;

      this.timer = setTimeout(async () => {
        this.timer = null;
        this.controller = new AbortController();
        try {
          const results = await searchAddresses(query, this.controller.signal);
          this.rejectPending = null;
          resolve(results);
        } catch (error) {
          this.rejectPending = null;
          reject(error);
        }
      }, this.delayMs);
    });
  }

  /** Скасовує відкладений або активний запит. */
  cancel(): void {
    if (this.timer !== null) {
      clearTimeout(this.timer);
      this.timer = null;
    }

    this.controller?.abort();
    this.controller = null;

    if (this.rejectPending) {
      const reject = this.rejectPending;
      this.rejectPending = null;
      reject(createAbortError());
    }
  }
}
