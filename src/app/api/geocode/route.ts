import type { GeocodingResult } from '@/types/road';

const PHOTON_ENDPOINT = 'https://photon.komoot.io/api/';
const NOMINATIM_ENDPOINT = 'https://nominatim.openstreetmap.org/search';
const USER_AGENT = 'VialyUA-App/1.0';
const MIN_QUERY_LENGTH = 3;
const MAX_RESULTS = 8;
/** Скільки кандидатів беремо з Photon/Nominatim перед сортуванням за релевантністю. */
const CANDIDATE_LIMIT = 20;

/** Обласні центри та найбільші міста України — завжди вище за однойменні села. */
const MAJOR_CITY_NAMES = new Set([
  'київ',
  'харків',
  'дніпро',
  'одеса',
  'донецьк',
  'запоріжжя',
  'львів',
  'кривий ріг',
  'миколаїв',
  'маріуполь',
  'луцьк',
  'вінниця',
  'макіївка',
  'севастополь',
  'сімферополь',
  'херсон',
  'полтава',
  'чернігів',
  'черкаси',
  'житомир',
  'суми',
  'хмельницький',
  'чернівці',
  'рівне',
  "кам'янське",
  'кропивницький',
  'івано-франківськ',
  'кременчук',
  'тернопіль',
  'ужгород',
  'біла церква',
  'краматорськ',
  'мелітополь',
  'керч',
  'нікополь',
  'бердянськ',
  "слов'янськ",
]);

const PLACE_KIND_SCORES: Record<string, number> = {
  city: 100,
  town: 85,
  municipality: 75,
  administrative: 45,
  county: 35,
  state: 30,
  province: 30,
  region: 30,
  locality: 40,
  village: 20,
  hamlet: 10,
  isolated_dwelling: 5,
  neighbourhood: 16,
  suburb: 18,
  quarter: 18,
  residential: 20,
  street: 22,
  road: 22,
  pedestrian: 22,
  house: 24,
  building: 24,
  address: 24,
};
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
  osm_key?: string;
  osm_value?: string;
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
  road?: string;
}

interface NominatimItem {
  place_id?: number;
  lat?: string;
  lon?: string;
  name?: string;
  display_name?: string;
  type?: string;
  class?: string;
  address?: NominatimAddress;
}

interface ScoredResult {
  result: GeocodingResult;
  score: number;
  order: number;
}

function normalizeName(value: string | undefined): string {
  return (value ?? '').trim().toLocaleLowerCase('uk-UA');
}

function getKindScore(kind: string | undefined): number {
  const normalized = (kind ?? '').trim().toLowerCase();
  if (!normalized) return 25;
  return PLACE_KIND_SCORES[normalized] ?? 25;
}

/** Рахує релевантність: великі міста й точні збіги назви — у пріоритеті. */
function scoreCandidate(
  query: string,
  name: string | undefined,
  kind: string | undefined,
  hasStreet: boolean,
): number {
  const normalizedQuery = normalizeName(query);
  const normalizedName = normalizeName(name);
  const kindNormalized = (kind ?? '').trim().toLowerCase();

  let score = getKindScore(kind) * 10;

  if (normalizedName) {
    if (normalizedName === normalizedQuery) {
      score += 400;
    } else if (normalizedName.startsWith(normalizedQuery)) {
      score += 250;
    } else if (normalizedName.includes(normalizedQuery)) {
      score += 100;
    }
  }

  if (MAJOR_CITY_NAMES.has(normalizedQuery) && normalizedName === normalizedQuery) {
    score += 300;
  }
  if (
    MAJOR_CITY_NAMES.has(normalizedName) &&
    (kindNormalized === 'city' || kindNormalized === 'town' || !kindNormalized)
  ) {
    score += 120;
  }

  if (kindNormalized === 'village' || kindNormalized === 'hamlet') {
    score -= 40;
  }
  if (hasStreet) {
    score += 15;
  }

  return score;
}

function sortScored(items: ScoredResult[]): GeocodingResult[] {
  return [...items]
    .sort((a, b) => {
      if (b.score !== a.score) return b.score - a.score;
      return a.order - b.order;
    })
    .slice(0, MAX_RESULTS)
    .map((item) => item.result);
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

function dedupeScored(items: ScoredResult[]): ScoredResult[] {
  const seen = new Set<string>();
  const unique: ScoredResult[] = [];
  for (const item of items) {
    const key = `${item.result.label}@${item.result.lat.toFixed(4)},${item.result.lng.toFixed(4)}`;
    if (seen.has(key)) continue;
    seen.add(key);
    unique.push(item);
  }
  return unique;
}

async function fetchPhoton(query: string): Promise<GeocodingResult[]> {
  const params = new URLSearchParams({
    q: query,
    lat: UKRAINE_BIAS_LAT,
    lon: UKRAINE_BIAS_LON,
    limit: String(CANDIDATE_LIMIT),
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

  const scored: ScoredResult[] = [];
  data.features.forEach((feature, index) => {
    const result = mapPhotonFeature(feature, index);
    if (!result) return;
    const props = feature.properties ?? {};
    const streetLine = [props.street, props.housenumber].filter(Boolean).join(' ');
    const name = props.name || streetLine || props.city;
    const kind = props.type || props.osm_value || (props.street ? 'street' : undefined);
    scored.push({
      result,
      score: scoreCandidate(query, name, kind, Boolean(props.street)),
      order: index,
    });
  });
  return sortScored(dedupeScored(scored));
}

async function fetchNominatim(query: string): Promise<GeocodingResult[]> {
  const params = new URLSearchParams({
    q: query,
    format: 'json',
    countrycodes: 'ua',
    limit: String(CANDIDATE_LIMIT),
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

  const scored: ScoredResult[] = [];
  (data as NominatimItem[]).forEach((item, index) => {
    const result = mapNominatimItem(item, index);
    if (!result) return;
    const address = item.address ?? {};
    const displayParts = (item.display_name ?? '')
      .split(',')
      .map((part) => part.trim())
      .filter(Boolean);
    const name = item.name || displayParts[0] || address.city || address.town || address.village;
    const kind =
      item.type ||
      (address.city ? 'city' : address.town ? 'town' : address.village ? 'village' : undefined);
    scored.push({
      result,
      score: scoreCandidate(query, name, kind, Boolean(address.road)),
      order: index,
    });
  });
  return sortScored(dedupeScored(scored));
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
