import {
  dedupeAndSortRoutes,
  EXTENDED_ROUTE_TIMEOUT_MS,
  generateExtendedViaWaypoints,
} from '../../../lib/routeAlternatives.ts';

const OSRM_DRIVING_ENDPOINT = 'https://router.project-osrm.org/route/v1/driving';
const OSRM_FOOT_ENDPOINT = 'https://routing.openstreetmap.de/routed-foot/route/v1/foot';
const USER_AGENT = 'VialyUA-App/1.0';
const UPSTREAM_TIMEOUT_MS = 12000;
/** Середня швидкість пішохода для реалістичного часу пішого маршруту. */
const WALKING_SPEED_MPS = (5 * 1000) / 3600;

type RouteProfile = 'driving' | 'foot';

function getWalkingDurationSeconds(distanceMeters: number): number {
  return distanceMeters / WALKING_SPEED_MPS;
}

interface OsrmRoute {
  geometry: {
    type: 'LineString';
    coordinates: number[][];
  };
  duration: number;
  distance: number;
}

interface OsrmResponse {
  code: string;
  message?: string;
  routes?: OsrmRoute[];
}

class UpstreamHttpError extends Error {
  status: number;

  constructor(status: number) {
    super(`Сервіс маршрутизації тимчасово недоступний (код ${status})`);
    this.name = 'UpstreamHttpError';
    this.status = status;
  }
}

function parseCoordinate(value: string | null): number | null {
  if (value === null || value.trim() === '') return null;
  const parsed = Number(value);
  if (!Number.isFinite(parsed)) return null;
  return parsed;
}

function isValidRoute(route: unknown): route is OsrmRoute {
  if (!route || typeof route !== 'object') return false;
  const candidate = route as OsrmRoute;
  return (
    candidate.geometry?.type === 'LineString' &&
    Array.isArray(candidate.geometry.coordinates) &&
    candidate.geometry.coordinates.length >= 2 &&
    Number.isFinite(candidate.duration) &&
    Number.isFinite(candidate.distance)
  );
}

function extractValidRoutes(data: OsrmResponse | null | undefined): OsrmRoute[] {
  if (!data || data.code !== 'Ok' || !Array.isArray(data.routes)) return [];
  return data.routes.filter(isValidRoute);
}

async function requestOsrm(
  coordinates: string,
  timeoutMs: number,
  includeAlternatives: boolean,
  profile: RouteProfile = 'driving',
): Promise<OsrmResponse> {
  const params = new URLSearchParams({
    overview: 'full',
    geometries: 'geojson',
  });
  if (includeAlternatives) {
    params.set('alternatives', profile === 'foot' ? 'true' : '3');
    params.set('steps', 'false');
  }

  const endpoint =
    profile === 'foot' ? OSRM_FOOT_ENDPOINT : OSRM_DRIVING_ENDPOINT;
  const response = await fetch(`${endpoint}/${coordinates}?${params.toString()}`, {
    method: 'GET',
    headers: {
      Accept: 'application/json',
      'User-Agent': USER_AGENT,
    },
    cache: 'no-store',
    signal: AbortSignal.timeout(timeoutMs),
  });

  if (!response.ok) {
    throw new UpstreamHttpError(response.status);
  }

  return (await response.json()) as OsrmResponse;
}

/**
 * Запитує OSRM відповідно до профілю. Для пішого профілю за потреби
 * повторює запит до автомобільного сервера (час усе одно перерахуємо на 5 км/год).
 */
async function requestOsrmWithFallback(
  coordinates: string,
  timeoutMs: number,
  includeAlternatives: boolean,
  profile: RouteProfile,
): Promise<OsrmResponse> {
  try {
    return await requestOsrm(coordinates, timeoutMs, includeAlternatives, profile);
  } catch (error) {
    if (profile !== 'foot') throw error;
    return requestOsrm(coordinates, timeoutMs, includeAlternatives, 'driving');
  }
}

export async function GET(request: Request): Promise<Response> {
  const { searchParams } = new URL(request.url);
  const lon1 = parseCoordinate(searchParams.get('lon1'));
  const lat1 = parseCoordinate(searchParams.get('lat1'));
  const lon2 = parseCoordinate(searchParams.get('lon2'));
  const lat2 = parseCoordinate(searchParams.get('lat2'));

  const viaLonParam = searchParams.get('viaLon');
  const viaLatParam = searchParams.get('viaLat');
  const hasViaLon = viaLonParam !== null && viaLonParam.trim() !== '';
  const hasViaLat = viaLatParam !== null && viaLatParam.trim() !== '';
  const viaLon = hasViaLon ? parseCoordinate(viaLonParam) : null;
  const viaLat = hasViaLat ? parseCoordinate(viaLatParam) : null;
  const hasInvalidVia =
    hasViaLon !== hasViaLat ||
    (hasViaLon &&
      (viaLon === null ||
        viaLat === null ||
        Math.abs(viaLon) > 180 ||
        Math.abs(viaLat) > 90));

  if (
    lon1 === null ||
    lat1 === null ||
    lon2 === null ||
    lat2 === null ||
    Math.abs(lon1) > 180 ||
    Math.abs(lon2) > 180 ||
    Math.abs(lat1) > 90 ||
    Math.abs(lat2) > 90 ||
    hasInvalidVia
  ) {
    return Response.json(
      { code: 'InvalidQuery', message: 'Некоректні координати маршруту' },
      { status: 400, headers: { 'Cache-Control': 'no-store' } },
    );
  }

  const extendedParam = searchParams.get('extended')?.toLowerCase();
  const isExtended = extendedParam === 'true' || extendedParam === '1';
  const profileParam = searchParams.get('profile')?.toLowerCase();
  const profile: RouteProfile = profileParam === 'foot' ? 'foot' : 'driving';
  const isFoot = profile === 'foot';

  const viaCoordinates =
    hasViaLon && viaLon !== null && viaLat !== null ? `${viaLon},${viaLat};` : '';
  const coordinates = `${lon1},${lat1};${viaCoordinates}${lon2},${lat2}`;

  // Розширені альтернативи: для довгих маршрутів (>40 км) паралельно питаємо OSRM
  // через дві точки, зміщені перпендикулярно середини траси вліво/вправо.
  // Кожен via-запит має власний короткий таймаут і не ламає базову відповідь.
  const viaWaypoints =
    isExtended && !hasViaLon
      ? generateExtendedViaWaypoints(
          { lng: lon1, lat: lat1 },
          { lng: lon2, lat: lat2 },
        )
      : [];

  try {
    const basePromise = requestOsrmWithFallback(
      coordinates,
      UPSTREAM_TIMEOUT_MS,
      true,
      profile,
    );
    const viaPromises = viaWaypoints.map((via) =>
      requestOsrmWithFallback(
        `${lon1},${lat1};${via.lng},${via.lat};${lon2},${lat2}`,
        EXTENDED_ROUTE_TIMEOUT_MS,
        false,
        profile,
      ),
    );

    const [baseResult, ...viaResults] = await Promise.allSettled([
      basePromise,
      ...viaPromises,
    ]);

    if (baseResult.status === 'rejected') {
      throw baseResult.reason;
    }

    const baseData = baseResult.value;

    if (baseData.code !== 'Ok') {
      return Response.json(baseData, {
        headers: { 'Cache-Control': 'no-store' },
      });
    }

    const mergedRoutes = extractValidRoutes(baseData);
    for (const viaResult of viaResults) {
      if (viaResult.status !== 'fulfilled') continue;
      mergedRoutes.push(...extractValidRoutes(viaResult.value));
    }

    const normalizedRoutes = isFoot
      ? mergedRoutes.map((route) => ({
          ...route,
          // Для пішоходів завжди рахуємо реалістичний час зі швидкістю 5 км/год,
          // навіть якщо upstream повернув автомобільну швидкість.
          duration: getWalkingDurationSeconds(route.distance),
        }))
      : mergedRoutes;
    const routes = dedupeAndSortRoutes(normalizedRoutes);

    return Response.json(
      {
        ...baseData,
        code: 'Ok',
        routes,
      },
      {
        headers: { 'Cache-Control': 'public, max-age=30, s-maxage=300, stale-while-revalidate=120' },
      },
    );
  } catch (error) {
    if (error instanceof UpstreamHttpError) {
      return Response.json(
        {
          code: 'UpstreamError',
          message: error.message,
        },
        { status: 502, headers: { 'Cache-Control': 'no-store' } },
      );
    }
    console.error('Сервіс маршрутизації OSRM недоступний', error);
    return Response.json(
      { code: 'UpstreamError', message: 'Сервіс маршрутизації тимчасово недоступний' },
      { status: 502, headers: { 'Cache-Control': 'no-store' } },
    );
  }
}
