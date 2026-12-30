import { connection, NextResponse } from 'next/server';
import {
  ALERTS_CACHE_TTL_SECONDS,
  ALERTS_UPSTREAM_URL,
  parseUbillingAlerts,
  type AlertsSnapshot,
} from '@/lib/alerts';

const CACHE_HEADERS = {
  'Cache-Control': `public, s-maxage=${ALERTS_CACHE_TTL_SECONDS}, stale-while-revalidate=60`,
} as const;

let cachedSnapshot: AlertsSnapshot | null = null;
let cachedAtMs = 0;
let inflight: Promise<AlertsSnapshot> | null = null;

async function fetchAlertsSnapshot(): Promise<AlertsSnapshot> {
  const response = await fetch(ALERTS_UPSTREAM_URL, {
    headers: { Accept: 'application/json', 'User-Agent': 'VialyUA/1.0' },
    signal: AbortSignal.timeout(10_000),
    next: { revalidate: ALERTS_CACHE_TTL_SECONDS },
  });
  if (!response.ok) {
    throw new Error(`HTTP ${response.status}`);
  }
  const payload: unknown = await response.json();
  return parseUbillingAlerts(payload);
}

/**
 * GET /api/alerts — проксі актуальних повітряних тривог по регіонах України.
 * Кешування: 30 секунд у пам'яті інстансу + HTTP Cache-Control для CDN.
 */
export async function GET() {
  await connection();
  const now = Date.now();
  if (cachedSnapshot && now - cachedAtMs < ALERTS_CACHE_TTL_SECONDS * 1000) {
    return NextResponse.json(
      { ...cachedSnapshot, cached: true },
      { headers: CACHE_HEADERS },
    );
  }

  try {
    if (!inflight) {
      inflight = fetchAlertsSnapshot().finally(() => {
        inflight = null;
      });
    }
    const snapshot = await inflight;
    cachedSnapshot = snapshot;
    cachedAtMs = Date.now();
    return NextResponse.json({ ...snapshot, cached: false }, { headers: CACHE_HEADERS });
  } catch (error) {
    console.error('Не вдалося отримати дані повітряних тривог:', error);
    if (cachedSnapshot) {
      return NextResponse.json(
        { ...cachedSnapshot, cached: true, stale: true },
        { headers: CACHE_HEADERS },
      );
    }
    return NextResponse.json(
      {
        error: 'Не вдалося завантажити дані про повітряні тривоги. Спробуйте пізніше.',
        source: 'ubilling.net.ua',
        updatedAt: new Date().toISOString(),
        activeRegions: [],
        regions: {},
      },
      { status: 502, headers: CACHE_HEADERS },
    );
  }
}
