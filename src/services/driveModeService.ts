import {
  DRIVE_SESSION_BONUS_POINTS,
  type DriveSessionSegmentPayload,
  type PotholeMarker,
} from '@/lib/potholeDetector';
import { mapRoadEventRow, type RoadEventRow } from '@/services/eventsService';
import {
  mapDriverProfileRow,
  type DriverProfileRow,
} from '@/services/gamificationService';
import type { RoadEvent } from '@/types/event';
import type { DriverProfile } from '@/types/gamification';

const REQUEST_TIMEOUT_MS = 20_000;

export interface PublishDriveSessionInput {
  sessionId: string;
  distanceKm: number;
  impactsTotal: number;
  segments: DriveSessionSegmentPayload[];
  markers: PotholeMarker[];
  deviceId: string;
  /** Час початку поїздки (мс) — перевірка time-to-submit на сервері. */
  formOpenedAt: number;
  websiteUrl?: string;
}

export interface PublishedDriveSegment {
  roadId: string;
  rating: number;
  reportsCount: number;
  impactsCount: number;
  reportId: number | null;
}

export interface PublishDriveSessionResult {
  segments: PublishedDriveSegment[];
  markers: RoadEvent[];
  driver: DriverProfile | null;
  pointsAwarded: number;
  alreadyProcessed: boolean;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value);
}

function toNonNegativeInt(value: unknown): number {
  const parsed = Number(value);
  return Number.isFinite(parsed) && parsed > 0 ? Math.floor(parsed) : 0;
}

function toFiniteNumber(value: unknown): number | null {
  const parsed = Number(value);
  return Number.isFinite(parsed) ? parsed : null;
}

/**
 * Публікує пакетний звіт поїздки одним запитом через /api/reports:
 * оцінки по всіх пройдених ділянках, маркери вибоїн і бонус +30 балів.
 */
export async function publishDriveSession(
  input: PublishDriveSessionInput,
): Promise<PublishDriveSessionResult> {
  let response: Response;
  try {
    response = await fetch('/api/reports', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        kind: 'drive-session',
        sessionId: input.sessionId,
        distanceKm: input.distanceKm,
        impactsTotal: input.impactsTotal,
        segments: input.segments,
        markers: input.markers,
        deviceId: input.deviceId,
        formOpenedAt: input.formOpenedAt,
        website_url: input.websiteUrl ?? '',
      }),
      signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
    });
  } catch {
    throw new Error(
      'Не вдалося опублікувати звіт поїздки. Перевірте з’єднання та спробуйте ще раз.',
    );
  }

  const payload: unknown = await response.json().catch(() => null);

  if (!response.ok) {
    const message =
      isRecord(payload) && typeof payload.error === 'string' && payload.error.trim()
        ? payload.error
        : 'Не вдалося опублікувати звіт поїздки. Спробуйте ще раз.';
    throw new Error(message);
  }

  if (!isRecord(payload) || !Array.isArray(payload.segments)) {
    throw new Error('База даних повернула некоректну відповідь. Спробуйте ще раз.');
  }

  const segments: PublishedDriveSegment[] = [];
  for (const raw of payload.segments) {
    if (!isRecord(raw)) continue;
    const roadId = typeof raw.roadId === 'string' ? raw.roadId.trim() : '';
    const rating = toFiniteNumber(raw.rating);
    if (!roadId || rating === null) continue;
    segments.push({
      roadId,
      rating: Math.min(5, Math.max(0, rating)),
      reportsCount: toNonNegativeInt(raw.reportsCount),
      impactsCount: toNonNegativeInt(raw.impactsCount),
      reportId: toFiniteNumber(raw.reportId),
    });
  }

  const markers = (Array.isArray(payload.markers) ? payload.markers : [])
    .map((row) =>
      isRecord(row) ? mapRoadEventRow(row as unknown as RoadEventRow) : null,
    )
    .filter((event): event is RoadEvent => event !== null);

  const driver = isRecord(payload.driver)
    ? mapDriverProfileRow(payload.driver as unknown as DriverProfileRow, input.deviceId)
    : null;

  const alreadyProcessed = Boolean(payload.alreadyProcessed);
  return {
    segments,
    markers,
    driver,
    pointsAwarded: alreadyProcessed
      ? 0
      : toNonNegativeInt(payload.pointsAwarded) || DRIVE_SESSION_BONUS_POINTS,
    alreadyProcessed,
  };
}
