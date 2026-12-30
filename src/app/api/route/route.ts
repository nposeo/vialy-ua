const OSRM_ENDPOINT = 'https://router.project-osrm.org/route/v1/driving';
const USER_AGENT = 'VialyUA-App/1.0';
const UPSTREAM_TIMEOUT_MS = 12000;

function parseCoordinate(value: string | null): number | null {
  if (value === null || value.trim() === '') return null;
  const parsed = Number(value);
  if (!Number.isFinite(parsed)) return null;
  return parsed;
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

  const viaCoordinates =
    hasViaLon && viaLon !== null && viaLat !== null ? `${viaLon},${viaLat};` : '';
  const coordinates = `${lon1},${lat1};${viaCoordinates}${lon2},${lat2}`;
  const params = new URLSearchParams({
    overview: 'full',
    geometries: 'geojson',
    alternatives: 'true',
    steps: 'false',
  });

  try {
    const response = await fetch(`${OSRM_ENDPOINT}/${coordinates}?${params.toString()}`, {
      method: 'GET',
      headers: {
        Accept: 'application/json',
        'User-Agent': USER_AGENT,
      },
      cache: 'no-store',
      signal: AbortSignal.timeout(UPSTREAM_TIMEOUT_MS),
    });

    if (!response.ok) {
      return Response.json(
        {
          code: 'UpstreamError',
          message: `Сервіс маршрутизації тимчасово недоступний (код ${response.status})`,
        },
        { status: 502, headers: { 'Cache-Control': 'no-store' } },
      );
    }

    const data = (await response.json()) as unknown;
    return Response.json(data, {
      headers: { 'Cache-Control': 'public, max-age=30, s-maxage=300, stale-while-revalidate=120' },
    });
  } catch (error) {
    console.error('Сервіс маршрутизації OSRM недоступний', error);
    return Response.json(
      { code: 'UpstreamError', message: 'Сервіс маршрутизації тимчасово недоступний' },
      { status: 502, headers: { 'Cache-Control': 'no-store' } },
    );
  }
}
