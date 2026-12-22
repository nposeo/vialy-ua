import { getSupabaseClient } from '@/lib/supabase';
import {
  mapDriverProfileRow,
  type DriverProfileRow,
} from '@/services/gamificationService';
import type { DriverProfile } from '@/types/gamification';
import {
  MAX_REPORT_COMMENT_LENGTH,
  REPORT_TAGS,
  type RoadRatingRecord,
  type RoadReport,
  type ReportTag,
} from '@/types/road';

const RECENT_REPORTS_LIMIT = 3;
/** Захист від нескінченного спінера, якщо мережа «зависла». */
const REQUEST_TIMEOUT_MS = 12_000;

interface RoadRatingRow {
  road_id: string | null;
  rating: number | string | null;
  reports_count: number | string | null;
}

interface RoadReportRow {
  id: number | string;
  road_id: string;
  rating: number | string;
  tags: string[] | null;
  comment: string | null;
  created_at: string;
  device_id?: string | null;
  author_nickname?: string | null;
  helpful_votes?: number | string | null;
  author_reports_count?: number | string | null;
}

interface SubmitRoadReportRow {
  rating: number | string | null;
  reports_count: number | string | null;
  report: RoadReportRow | null;
  driver?: DriverProfileRow | null;
  points_awarded?: number | string | null;
  is_pioneer?: boolean | null;
}

export interface SubmitReportInput {
  roadId: string;
  rating: number;
  tags: ReportTag[];
  comment: string;
  /** Анонімний UUID пристрою для нарахування балів (необов'язковий). */
  deviceId?: string | null;
}

export interface SubmitReportResult {
  rating: number;
  reportsCount: number;
  report: RoadReport | null;
  /** Оновлений профіль водія (null, якщо deviceId не передано). */
  driver: DriverProfile | null;
  /** Скільки балів нараховано за цей відгук. */
  pointsAwarded: number;
  /** Чи це перша оцінка ділянки (бонус першопрохідця +20). */
  isPioneer: boolean;
}

function toNonNegativeInt(value: unknown): number {
  const parsed = Number(value);
  return Number.isFinite(parsed) && parsed > 0 ? Math.floor(parsed) : 0;
}

function clampRating(value: number): number {
  if (!Number.isFinite(value)) return 0;
  return Math.min(5, Math.max(0, value));
}

function isReportTag(value: string): value is ReportTag {
  return (REPORT_TAGS as readonly string[]).includes(value);
}

function mapReportRow(row: RoadReportRow): RoadReport {
  return {
    id: Number(row.id),
    roadId: String(row.road_id),
    rating: clampRating(Number(row.rating)),
    tags: Array.isArray(row.tags) ? row.tags.filter(isReportTag) : [],
    comment: row.comment?.trim() || null,
    createdAt: row.created_at,
    deviceId:
      typeof row.device_id === 'string' && row.device_id.trim()
        ? row.device_id.trim()
        : null,
    authorNickname:
      typeof row.author_nickname === 'string' && row.author_nickname.trim()
        ? row.author_nickname.trim()
        : null,
    helpfulVotes: toNonNegativeInt(row.helpful_votes),
    authorReportsCount: toNonNegativeInt(row.author_reports_count),
  };
}

/**
 * Завантажує актуальні середні оцінки всіх ділянок із road_ratings.
 * Повертає Map за road_id для швидкого об'єднання з roads.geojson.
 */
export async function fetchRoadRatings(): Promise<Map<string, RoadRatingRecord>> {
  const client = getSupabaseClient();

  const { data, error } = await client
    .from('road_ratings')
    .select('road_id, rating, reports_count')
    .abortSignal(AbortSignal.timeout(REQUEST_TIMEOUT_MS));

  if (error) {
    throw new Error(
      'Не вдалося завантажити оцінки з бази даних. Перевірте налаштування Supabase та спробуйте ще раз.',
    );
  }

  const ratings = new Map<string, RoadRatingRecord>();

  for (const row of (data ?? []) as RoadRatingRow[]) {
    const roadId = typeof row.road_id === 'string' ? row.road_id.trim() : '';
    const rating = Number(row.rating);
    const count = Number(row.reports_count);
    if (!roadId || !Number.isFinite(rating)) continue;

    ratings.set(roadId, {
      roadId,
      rating: clampRating(rating),
      reportsCount: Number.isFinite(count) && count > 0 ? Math.floor(count) : 0,
    });
  }

  return ratings;
}

/**
 * Останні відгуки водіїв для конкретної ділянки (до 3 штук) разом із
 * позивним, рангом і лічильником «Актуально» автора.
 * Дані віддає security definer функція get_recent_road_reports.
 */
export async function fetchRecentReports(roadId: string): Promise<RoadReport[]> {
  const client = getSupabaseClient();

  const { data, error } = await client
    .rpc('get_recent_road_reports', {
      p_road_id: roadId,
      p_limit: RECENT_REPORTS_LIMIT,
    })
    .abortSignal(AbortSignal.timeout(REQUEST_TIMEOUT_MS));

  if (error) {
    throw new Error('Не вдалося завантажити останні відгуки. Спробуйте ще раз.');
  }

  return ((data ?? []) as RoadReportRow[]).map(mapReportRow);
}

/**
 * Зберігає новий відгук, атомарно перераховує середній рейтинг у базі
 * та нараховує бали водію за device_id (+10 за відгук, +20 — за першу
 * оцінку ділянки).
 *
 * Уся робота виконується у PostgreSQL-функції submit_road_report
 * (див. supabase/schema.sql): вставка в road_reports + upsert у road_ratings
 * за формулою (старий_рейтинг × стара_кількість + нова_оцінка) / (стара_кількість + 1)
 * + оновлення driver_profiles. Це виключає гонки між водіями.
 */
export async function submitRoadReport(input: SubmitReportInput): Promise<SubmitReportResult> {
  const client = getSupabaseClient();

  const safeRating = Math.min(5, Math.max(1, Math.round(input.rating)));
  const safeComment = input.comment.trim().slice(0, MAX_REPORT_COMMENT_LENGTH);
  const safeTags = Array.from(new Set(input.tags)).filter(isReportTag);

  const { data, error } = await client
    .rpc('submit_road_report', {
      p_road_id: input.roadId,
      p_rating: safeRating,
      p_tags: safeTags,
      p_comment: safeComment.length > 0 ? safeComment : null,
      p_device_id: input.deviceId ?? null,
    })
    .abortSignal(AbortSignal.timeout(REQUEST_TIMEOUT_MS));

  if (error) {
    throw new Error('Не вдалося зберегти відгук. Перевірте з’єднання та спробуйте ще раз.');
  }

  const row = Array.isArray(data) ? (data[0] as SubmitRoadReportRow | undefined) : undefined;
  const rating = Number(row?.rating);
  const reportsCount = Number(row?.reports_count);

  if (!row || !Number.isFinite(rating) || !Number.isFinite(reportsCount)) {
    throw new Error('База даних повернула некоректну відповідь. Спробуйте надіслати оцінку ще раз.');
  }

  const mappedReport = row.report ? mapReportRow(row.report) : null;
  const driver = mapDriverProfileRow(row.driver, input.deviceId ?? '');

  // У відповіді RPC немає author_reports_count для щойно створеного відгуку,
  // тому беремо актуальний ранг і позивний із оновленого профілю водія.
  const report =
    mappedReport && driver
      ? {
          ...mappedReport,
          authorNickname: driver.nickname,
          authorReportsCount: driver.reportsCount,
        }
      : mappedReport;

  return {
    rating: clampRating(rating),
    reportsCount: Math.max(0, Math.floor(reportsCount)),
    report,
    driver,
    pointsAwarded: toNonNegativeInt(row.points_awarded),
    isPioneer: Boolean(row.is_pioneer),
  };
}
