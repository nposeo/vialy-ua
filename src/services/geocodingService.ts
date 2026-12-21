import type { GeocodingResult } from '@/types/road';

const PHOTON_ENDPOINT = 'https://photon.komoot.io/api/';
/** Приблизні межі України: пошук не пропонує адреси з інших країн. */
const UKRAINE_BBOX = '22.0,44.3,40.3,52.5';
const MIN_QUERY_LENGTH = 3;
const MAX_RESULTS = 6;

interface PhotonProperties {
  osm_id?: number;
  osm_type?: string;
  name?: string;
  street?: string;
  housenumber?: string;
  postcode?: string;
  city?: string;
  district?: string;
  county?: string;
  state?: string;
  country?: string;
  countrycode?: string;
  type?: string;
}

interface PhotonFeature {
  type: 'Feature';
  geometry: { type: 'Point'; coordinates: [number, number] };
  properties: PhotonProperties;
}

interface PhotonResponse {
  type: 'FeatureCollection';
  features: PhotonFeature[];
}

function uniqueNonEmpty(parts: Array<string | undefined>): string[] {
  const seen = new Set<string>();
  const result: string[] = [];

  for (const part of parts) {
    const value = part?.trim();
    if (!value) continue;
    const key = value.toLocaleLowerCase('uk-UA');
    if (seen.has(key)) continue;
    seen.add(key);
    result.push(value);
  }

  return result;
}

function mapPhotonFeature(feature: PhotonFeature, index: number): GeocodingResult | null {
  const coordinates = feature.geometry?.coordinates;
  if (!Array.isArray(coordinates) || coordinates.length < 2) return null;

  const [lng, lat] = coordinates;
  if (!Number.isFinite(lng) || !Number.isFinite(lat)) return null;

  const props = feature.properties ?? {};
  const streetLine = [props.street, props.housenumber].filter(Boolean).join(' ');
  const name = props.name?.trim() || streetLine || props.city?.trim() || 'Без назви';
  const details = uniqueNonEmpty([props.city, props.state, props.country]).join(', ');

  return {
    id: `${props.osm_type ?? 'osm'}-${props.osm_id ?? `${lat}-${lng}-${index}`}`,
    lng,
    lat,
    name,
    details: details || 'Україна',
    label: uniqueNonEmpty([name, details || 'Україна']).join(', '),
    city: props.city,
    region: props.state ?? props.county,
    country: props.country,
  };
}

/**
 * Один запит до Photon API (komoot) з фільтром за межами України.
 * Підтримує скасування через AbortSignal.
 */
export async function searchAddresses(
  query: string,
  signal?: AbortSignal,
): Promise<GeocodingResult[]> {
  const trimmed = query.trim();
  if (trimmed.length < MIN_QUERY_LENGTH) return [];

  // Photon підтримує лише default/de/en/fr. lang=default повертає локальні
  // (українські) назви навіть тоді, коли браузер надсилає Accept-Language: en.
  const params = new URLSearchParams({
    q: trimmed,
    limit: String(MAX_RESULTS),
    bbox: UKRAINE_BBOX,
    lang: 'default',
  });

  const response = await fetch(`${PHOTON_ENDPOINT}?${params.toString()}`, {
    method: 'GET',
    headers: { Accept: 'application/json' },
    signal,
  });

  if (!response.ok) {
    throw new Error(`Сервіс пошуку адрес тимчасово недоступний (код ${response.status})`);
  }

  const data = (await response.json()) as PhotonResponse;
  if (!data || !Array.isArray(data.features)) return [];

  const seen = new Set<string>();
  const results: GeocodingResult[] = [];

  data.features.forEach((feature, index) => {
    const mapped = mapPhotonFeature(feature, index);
    if (!mapped) return;

    const key = `${mapped.label}@${mapped.lat.toFixed(4)},${mapped.lng.toFixed(4)}`;
    if (seen.has(key)) return;
    seen.add(key);
    results.push(mapped);
  });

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
