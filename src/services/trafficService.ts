import { mapTrafficReport } from '@/lib/traffic';
import {
  isTrafficReportActive,
  type TrafficLevel,
  type TrafficReport,
} from '@/types/traffic';

/** Захист від нескінченного спінера, якщо мережа «зависла». */
const REQUEST_TIMEOUT_MS = 12_000;

function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value);
}

function extractErrorMessage(payload: unknown, fallback: string): string {
  if (isRecord(payload) && typeof payload.error === 'string' && payload.error.trim()) {
    return payload.error;
  }
  return fallback;
}

export interface CreateTrafficReportInput {
  level: TrafficLevel;
  lat: number;
  lng: number;
  /** Ділянка roads.geojson, знайдена на клієнті (може бути null, тоді сервер/карта підбере найближчу). */
  roadId: string | null;
  deviceId: string;
  /** Приховане поле honeypot, яке заповнюють лише боти. */
  websiteUrl?: string;
}

/** Завантажує активні позначки трафіку водіїв через серверний маршрут /api/traffic. */
export async function fetchTrafficReports(): Promise<TrafficReport[]> {
  let response: Response;
  try {
    response = await fetch('/api/traffic', {
      cache: 'no-store',
      signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
    });
  } catch {
    throw new Error('Не вдалося завантажити позначки трафіку. Перевірте з’єднання.');
  }

  const payload: unknown = await response.json().catch(() => null);
  if (!response.ok) {
    throw new Error(
      extractErrorMessage(payload, 'Не вдалося завантажити позначки трафіку. Спробуйте ще раз.'),
    );
  }

  if (!isRecord(payload) || !Array.isArray(payload.reports)) return [];
  const nowMs = Date.now();
  return payload.reports
    .map((item) => mapTrafficReport(item as Record<string, unknown>))
    .filter(
      (report): report is TrafficReport =>
        report !== null && isTrafficReportActive(report, nowMs),
    );
}

/** Публікує позначку рівня трафіку водія через /api/traffic. */
export async function createTrafficReport(
  input: CreateTrafficReportInput,
): Promise<TrafficReport> {
  let response: Response;
  try {
    response = await fetch('/api/traffic', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        level: input.level,
        lat: input.lat,
        lng: input.lng,
        roadId: input.roadId,
        deviceId: input.deviceId,
        website_url: input.websiteUrl ?? '',
      }),
      signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
    });
  } catch {
    throw new Error(
      'Не вдалося зберегти позначку трафіку. Перевірте з’єднання та спробуйте ще раз.',
    );
  }

  const payload: unknown = await response.json().catch(() => null);
  if (!response.ok) {
    throw new Error(
      extractErrorMessage(payload, 'Не вдалося зберегти позначку трафіку. Спробуйте ще раз.'),
    );
  }

  const report =
    isRecord(payload) && isRecord(payload.report)
      ? mapTrafficReport(payload.report as Record<string, unknown>)
      : null;
  if (!report) {
    throw new Error('База даних повернула некоректну відповідь. Спробуйте ще раз.');
  }
  return report;
}
