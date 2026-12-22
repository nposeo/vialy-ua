import type { GeocodingResult } from '@/types/road';

const PHOTON_ENDPOINT = 'https://photon.komoot.io/api/';
const NOMINATIM_ENDPOINT = 'https://nominatim.openstreetmap.org/search';
const USER_AGENT = 'VialyUA-App/1.0';
const MIN_QUERY_LENGTH = 3;
const MAX_RESULTS = 5;
/** Зміщення пошуку до центру України, щоб Photon віддавав релевантні місцеві результати. */
const UKRAINE_BIAS_LAT = '48.37';
const UKRAINE_BIAS_LON = '31.16';
const UPSTREAM_TIMEOUT_MS = 8000;

const RESPONSE_HEADERS = {
  'Cache-Control': 'public, max-age=60, s-maxage=600, stale-while-revalidate=300',
};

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
  geometry?: { type: 'Point'; coordinates?: [number, number] };
  properties?: PhotonProperties;
}

interface PhotonResponse {
  features?: PhotonFeature[];
}

interface NominatimAddress {
  city?: string;
  town?: string;
  village?: string;
  municipality?: string;
  state?: string;
  region?: string;
  country?: string;
}

interface NominatimItem {
  place_id?: number;
  lat?: string;
  lon?: string;
  name?: string;
  display_name?: string;
  address?: NominatimAddress;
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

function mapNominatimItem(item: NominatimItem, index: number): GeocodingResult | null {
  const lng = Number(item.lon);
  const lat = Number(item.lat);
  if (!Number.isFinite(lng) || !Number.isFinite(lat)) return null;

  const displayParts = (item.display_name ?? '')
    .split(',')
    .map((part) => part.trim())
    .filter(Boolean);

  const address = item.address ?? {};
  const city = address.city ?? address.town ?? address.village ?? address.municipality;
  const region = address.state ?? address.region;
  const country = address.country;

  const name = item.name?.trim() || displayParts[0] || city?.trim() || 'Без назви';
  const details =
    uniqueNonEmpty([city, region, country]).join(', ') ||
    displayParts.slice(1).join(', ') ||
    'Україна';

  return {
    id: `nominatim-${item.place_id ?? `${lat}-${lng}-${index}`}`,
    lng,
    lat,
    name,
    details,
    label: uniqueNonEmpty([name, details]).join(', '),
    city,
    region,
    country,
  };
}

function dedupe(results: Array<GeocodingResult | null>): GeocodingResult[] {
  const seen = new Set<string>();
  const unique: GeocodingResult[] = [];

  for (const mapped of results) {
    if (!mapped) continue;
    const key = `${mapped.label}@${mapped.lat.toFixed(4)},${mapped.lng.toFixed(4)}`;
    if (seen.has(key)) continue;
    seen.add(key);
    unique.push(mapped);
  }

  return unique;
}

async function fetchPhoton(query: string): Promise<GeocodingResult[]> {
  const params = new URLSearchParams({
    q: query,
    lat: UKRAINE_BIAS_LAT,
    lon: UKRAINE_BIAS_LON,
    limit: String(MAX_RESULTS),
  });

  const response = await fetch(`${PHOTON_ENDPOINT}?${params.toString()}`, {
    method: 'GET',
    headers: {
      Accept: 'application/json',
      'User-Agent': USER_AGENT,
    },
    cache: 'no-store',
    signal: AbortSignal.timeout(UPSTREAM_TIMEOUT_MS),
  });

  if (!response.ok) {
    throw new Error(`Photon повернув код ${response.status}`);
  }

  const data = (await response.json()) as PhotonResponse;
  if (!data || !Array.isArray(data.features)) {
    throw new Error('Некоректна відповідь Photon');
  }

  return dedupe(data.features.map((feature, index) => mapPhotonFeature(feature, index)));
}

async function fetchNominatim(query: string): Promise<GeocodingResult[]> {
  const params = new URLSearchParams({
    q: query,
    format: 'json',
    countrycodes: 'ua',
    limit: String(MAX_RESULTS),
    'accept-language': 'uk',
    addressdetails: '1',
  });

  const response = await fetch(`${NOMINATIM_ENDPOINT}?${params.toString()}`, {
    method: 'GET',
    headers: {
      Accept: 'application/json',
      'User-Agent': USER_AGENT,
    },
    cache: 'no-store',
    signal: AbortSignal.timeout(UPSTREAM_TIMEOUT_MS),
  });

  if (!response.ok) {
    throw new Error(`Nominatim повернув код ${response.status}`);
  }

  const data = (await response.json()) as unknown;
  if (!Array.isArray(data)) {
    throw new Error('Некоректна відповідь Nominatim');
  }

  return dedupe((data as NominatimItem[]).map((item, index) => mapNominatimItem(item, index)));
}

export async function GET(request: Request): Promise<Response> {
  const { searchParams } = new URL(request.url);
  const query = (searchParams.get('q') ?? '').trim();

  if (query.length < MIN_QUERY_LENGTH) {
    return Response.json([], { headers: RESPONSE_HEADERS });
  }

  try {
    const results = await fetchPhoton(query);
    if (results.length > 0) {
      return Response.json(results, { headers: RESPONSE_HEADERS });
    }
  } catch (error) {
    console.warn('Пошук Photon недоступний, використовуємо Nominatim', error);
  }

  try {
    const fallbackResults = await fetchNominatim(query);
    return Response.json(fallbackResults, { headers: RESPONSE_HEADERS });
  } catch (error) {
    console.error('Пошук адрес недоступний (Photon і Nominatim)', error);
    return Response.json(
      { error: 'Сервіс пошуку адрес тимчасово недоступний' },
      { status: 502, headers: { 'Cache-Control': 'no-store' } },
    );
  }
}
