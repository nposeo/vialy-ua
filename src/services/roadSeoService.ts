import { cache } from 'react';
import { findRoadsByRef, getRoadsCatalog } from '@/lib/roadsCatalog';
import { supabase, supabaseStatus } from '@/lib/supabase';
import { getDriverRank } from '@/services/gamificationService';
import {
  ALL_REPORT_TAGS,
  getRatingTier,
  getRoadClassFromRef,
  type ReportTag,
  type RoadClass,
  type RoadFeature,
} from '@/types/road';

export type RoadCategoryKey = 'M' | 'H' | 'PT';

export interface RoadCategoryMeta {
  key: RoadCategoryKey;
  title: string;
  shortTitle: string;
  description: string;
  classes: readonly RoadClass[];
}

export const ROAD_CATEGORY_GROUPS: readonly RoadCategoryMeta[] = [
  {
    key: 'M',
    title: 'Міжнародні траси (М)',
    shortTitle: 'Міжнародні',
    description: 'Магістральні автошляхи, що з’єднують Україну з сусідніми країнами.',
    classes: ['M'],
  },
  {
    key: 'H',
    title: 'Національні траси (Н)',
    shortTitle: 'Національні',
    description: 'Головні дороги між областями та великими містами України.',
    classes: ['H'],
  },
  {
    key: 'PT',
    title: 'Регіональні та територіальні дороги (Р, Т)',
    shortTitle: 'Регіональні й територіальні',
    description: 'Дороги обласного й районного значення, що сполучають міста та села.',
    classes: ['P', 'T'],
  },
];

const REMOTE_TIMEOUT_MS = 3_500;
const LATEST_REPORTS_LIMIT = 12;
const RPC_REPORTS_LIMIT = 50;

const REF_FIRST_LETTER_MAP: Record<string, string> = {
  M: 'М',
  H: 'Н',
  P: 'Р',
  T: 'Т',
};

function clampRating(value: number): number {
  if (!Number.isFinite(value)) return 0;
  return Math.min(5, Math.max(0, value));
}

function toNonNegativeInt(value: unknown): number {
  const parsed = Number(value);
  return Number.isFinite(parsed) && parsed > 0 ? Math.floor(parsed) : 0;
}

function isReportTag(value: string): value is ReportTag {
  return (ALL_REPORT_TAGS as readonly string[]).includes(value);
}

/**
 * Нормалізує номер траси з URL: декодує кирилицю, прибирає пробіли,upper-case
 * та підтримує латинські M/H/P/T як синоніми українських М/Н/Р/Т.
 */
export function normalizeRoadRef(raw: string): string {
  let value = raw;
  try {
    value = decodeURIComponent(raw);
  } catch {
    // params уже декодовані Next.js — залишаємо як є.
  }
  value = value.trim().toUpperCase();
  if (!value) return '';
  const first = value.charAt(0);
  const mapped = REF_FIRST_LETTER_MAP[first];
  return mapped ? `${mapped}${value.slice(1)}` : value;
}

function getRefClassOrder(roadClass: RoadClass): number {
  switch (roadClass) {
    case 'M':
      return 0;
    case 'H':
      return 1;
    case 'P':
      return 2;
    case 'T':
      return 3;
    case 'S':
      return 4;
    case 'L':
      return 5;
  }
}

function compareRoadRefs(a: string, b: string): number {
  const classA = getRoadClassFromRef(a) ?? 'T';
  const classB = getRoadClassFromRef(b) ?? 'T';
  const classDiff = getRefClassOrder(classA) - getRefClassOrder(classB);
  if (classDiff !== 0) return classDiff;

  const partsA = a.split('-');
  const partsB = b.split('-');
  const length = Math.max(partsA.length, partsB.length);
  for (let index = 0; index < length; index += 1) {
    const partA = partsA[index] ?? '';
    const partB = partsB[index] ?? '';
    if (partA === partB) continue;

    const numericA = /^\d+$/.test(partA) ? Number(partA) : null;
    const numericB = /^\d+$/.test(partB) ? Number(partB) : null;
    if (numericA !== null && numericB !== null && numericA !== numericB) {
      return numericA - numericB;
    }
    return partA.localeCompare(partB, 'uk');
  }
  return 0;
}

function compareFeatures(a: RoadFeature, b: RoadFeature): number {
  return a.properties.id.localeCompare(b.properties.id, 'uk', { numeric: true });
}

export function getCategoryLabel(roadClass: RoadClass): string {
  switch (roadClass) {
    case 'M':
      return 'Міжнародна траса';
    case 'H':
      return 'Національна траса';
    case 'P':
      return 'Регіональна дорога';
    case 'T':
      return 'Територіальна дорога';
    case 'S':
      return 'Районна дорога';
    case 'L':
      return 'Межсельська дорога';
  }
}

function pickRoadName(features: RoadFeature[]): string {
  const counts = new Map<string, number>();
  for (const feature of features) {
    const name = feature.properties.name.trim();
    if (!name) continue;
    counts.set(name, (counts.get(name) ?? 0) + 1);
  }

  let bestName = '';
  let bestCount = -1;
  for (const [name, count] of counts) {
    if (count > bestCount) {
      bestName = name;
      bestCount = count;
    }
  }
  return bestName || 'Автошлях України';
}

function getCoverageStatus(
  averageRating: number,
  criticalSegmentsCount: number,
): string {
  if (criticalSegmentsCount > 0) return 'Є ділянки з критичними ямами';
  switch (getRatingTier(averageRating)) {
    case 'good':
      return 'Переважно гарний асфальт';
    case 'fair':
      return 'Переважно задовільний стан';
    case 'poor':
      return 'Критичний стан — потрібен ремонт';
  }
}

interface RemoteRating {
  rating: number;
  reportsCount: number;
}

interface RemoteRatingRow {
  road_id: string | null;
  rating: number | string | null;
  reports_count: number | string | null;
}

async function loadRemoteRatings(): Promise<Map<string, RemoteRating>> {
  const ratings = new Map<string, RemoteRating>();
  if (!supabaseStatus.configured || !supabase) return ratings;

  try {
    const { data, error } = await supabase
      .from('road_ratings')
      .select('road_id, rating, reports_count')
      .abortSignal(AbortSignal.timeout(REMOTE_TIMEOUT_MS));

    if (error || !data) return ratings;

    for (const raw of data as RemoteRatingRow[]) {
      const roadId = typeof raw.road_id === 'string' ? raw.road_id.trim() : '';
      const rating = Number(raw.rating);
      const count = Number(raw.reports_count);
      if (!roadId || !Number.isFinite(rating) || rating <= 0) continue;
      ratings.set(roadId, {
        rating: clampRating(rating),
        reportsCount: Number.isFinite(count) && count > 0 ? Math.floor(count) : 0,
      });
    }
  } catch {
    // База або мережа недоступна — використовуємо демонстраційні оцінки з roads.geojson.
  }

  return ratings;
}

export interface RoadSegmentSummary {
  id: string;
  ref: string;
  name: string;
  rating: number;
  reportsCount: number;
}

export interface RoadSummary {
  ref: string;
  name: string;
  roadClass: RoadClass;
  categoryLabel: string;
  rating: number;
  reportsCount: number;
  segmentCount: number;
  criticalSegmentsCount: number;
  statusLabel: string;
}

export interface RoadReportItem {
  id: number;
  roadId: string;
  segmentName: string;
  rating: number;
  tags: ReportTag[];
  comment: string | null;
  createdAt: string;
  authorNickname: string;
  authorRankLabel: string;
  helpfulVotes: number;
}

export interface RoadDetail extends RoadSummary {
  segments: RoadSegmentSummary[];
  reports: RoadReportItem[];
}

export interface RoadCategoryGroup extends RoadCategoryMeta {
  roads: RoadSummary[];
}

/** Місцевий сегмент без номера (S/L) для вкладки «Місцеві дороги» в каталозі. */
export interface LocalRoadSegment {
  id: string;
  name: string;
  roadClass: RoadClass;
  categoryLabel: string;
  rating: number;
  reportsCount: number;
}

/** Будь-яка ділянка з public/roads.geojson (номерна або місцева) для повного каталогу. */
export interface CatalogRoadSegment {
  id: string;
  /** Номер траси для номерних ділянок або порожній рядок для місцевих. */
  ref: string;
  /** Номер траси, до якої належить ділянка, або порожній рядок. */
  roadRef: string;
  name: string;
  roadClass: RoadClass;
  categoryLabel: string;
  rating: number;
  reportsCount: number;
}

export interface RoadCatalogData {
  groups: RoadCategoryGroup[];
  totalRoads: number;
  totalSegments: number;
  totalLocalSegments: number;
  localSegments: LocalRoadSegment[];
  /** Усі 11 629 ділянок (номерні + місцеві) для пагінації та наскрізного пошуку. */
  segments: CatalogRoadSegment[];
  totalReportsCount: number;
}

interface BuiltRoad {
  summary: RoadSummary;
  segments: RoadSegmentSummary[];
}

function buildRoad(ref: string, features: RoadFeature[], remote: Map<string, RemoteRating>): BuiltRoad {
  const ordered = [...features].sort(compareFeatures);
  const segments: RoadSegmentSummary[] = ordered.map((feature) => {
    const { properties } = feature;
    const remoteRating = remote.get(properties.id);
    const rating = remoteRating ? remoteRating.rating : clampRating(properties.rating);
    const reportsCount = remoteRating
      ? remoteRating.reportsCount
      : toNonNegativeInt(properties.ratingsCount);
    return {
      id: properties.id,
      ref: properties.ref,
      name: properties.name,
      rating,
      reportsCount,
    };
  });

  const totalReports = segments.reduce((sum, segment) => sum + segment.reportsCount, 0);
  const weightedRating =
    totalReports > 0
      ? segments.reduce((sum, segment) => sum + segment.rating * segment.reportsCount, 0) /
        totalReports
      : segments.reduce((sum, segment) => sum + segment.rating, 0) / Math.max(1, segments.length);
  const rating = Math.round(clampRating(weightedRating) * 100) / 100;
  const criticalSegmentsCount = segments.filter((segment) => segment.rating < 2.5).length;
  const roadClass =
    ordered[0]?.properties.roadClass ?? getRoadClassFromRef(ref) ?? 'T';

  return {
    summary: {
      ref,
      name: pickRoadName(ordered),
      roadClass,
      categoryLabel: getCategoryLabel(roadClass),
      rating,
      reportsCount: totalReports,
      segmentCount: segments.length,
      criticalSegmentsCount,
      statusLabel: getCoverageStatus(rating, criticalSegmentsCount),
    },
    segments,
  };
}

/** Повний каталог усіх унікальних трас України, згрупований за категоріями. */
export async function getRoadCatalog(): Promise<RoadCatalogData> {
  const [features, remote] = await Promise.all([getRoadsCatalog(), loadRemoteRatings()]);

  const grouped = new Map<string, RoadFeature[]>();
  const localSegments: LocalRoadSegment[] = [];
  const segments: CatalogRoadSegment[] = [];
  let localReportsCount = 0;

  for (const feature of features) {
    const { properties } = feature;
    const ref = properties.ref.trim();
    const remoteRating = remote.get(properties.id);
    const roadClass = ref
      ? (properties.roadClass ?? getRoadClassFromRef(ref) ?? 'T')
      : (properties.roadClass ?? 'L');
    const rating = clampRating(remoteRating ? remoteRating.rating : properties.rating);
    const reportsCount = remoteRating
      ? toNonNegativeInt(remoteRating.reportsCount)
      : toNonNegativeInt(properties.ratingsCount);
    const categoryLabel = getCategoryLabel(roadClass);

    segments.push({
      id: properties.id,
      ref,
      roadRef: ref,
      name: properties.name,
      roadClass,
      categoryLabel,
      rating,
      reportsCount,
    });

    if (!ref) {
      localReportsCount += reportsCount;
      localSegments.push({
        id: properties.id,
        name: properties.name,
        roadClass,
        categoryLabel,
        rating,
        reportsCount,
      });
      continue;
    }
    const list = grouped.get(ref);
    if (list) list.push(feature);
    else grouped.set(ref, [feature]);
  }

  const summaries: RoadSummary[] = [];
  let numberedReportsCount = 0;

  for (const [ref, roadFeatures] of grouped) {
    const built = buildRoad(ref, roadFeatures, remote);
    summaries.push(built.summary);
    numberedReportsCount += built.summary.reportsCount;
  }

  summaries.sort((a, b) => compareRoadRefs(a.ref, b.ref));
  localSegments.sort((a, b) => a.name.localeCompare(b.name, 'uk', { numeric: true }));
  // Номерні ділянки — за номером траси та id, місцеві — за назвою населеного пункту.
  segments.sort((a, b) => {
    if (a.roadRef && !b.roadRef) return -1;
    if (!a.roadRef && b.roadRef) return 1;
    if (a.roadRef) {
      const refDiff = compareRoadRefs(a.roadRef, b.roadRef);
      if (refDiff !== 0) return refDiff;
      return a.id.localeCompare(b.id, 'uk', { numeric: true });
    }
    const nameDiff = a.name.localeCompare(b.name, 'uk', { numeric: true });
    if (nameDiff !== 0) return nameDiff;
    return a.id.localeCompare(b.id, 'uk', { numeric: true });
  });

  const groups: RoadCategoryGroup[] = ROAD_CATEGORY_GROUPS.map((meta) => ({
    ...meta,
    roads: summaries.filter((road) => meta.classes.includes(road.roadClass)),
  }));

  return {
    groups,
    totalRoads: summaries.length,
    totalSegments: features.length,
    totalLocalSegments: localSegments.length,
    localSegments,
    segments,
    totalReportsCount: numberedReportsCount + localReportsCount,
  };
}

interface LatestReportRow {
  id: number | string;
  road_id: string;
  rating: number | string;
  tags: string[] | null;
  comment: string | null;
  created_at: string;
  author_nickname: string | null;
  helpful_votes: number | string | null;
}

interface EnrichedReportRow {
  id: number | string;
  author_nickname?: string | null;
  helpful_votes?: number | string | null;
  author_reports_count?: number | string | null;
}

async function fetchLatestRoadReports(
  segments: RoadSegmentSummary[],
): Promise<RoadReportItem[]> {
  if (!supabaseStatus.configured || !supabase || segments.length === 0) return [];

  const client = supabase;
  const roadIds = segments.map((segment) => segment.id);
  const segmentNames = new Map(segments.map((segment) => [segment.id, segment.name]));

  let rows: LatestReportRow[] = [];
  try {
    const { data, error } = await client
      .from('road_reports')
      .select(
        'id, road_id, rating, tags, comment, created_at, author_nickname, helpful_votes',
      )
      .in('road_id', roadIds)
      .eq('is_hidden', false)
      .order('created_at', { ascending: false })
      .order('id', { ascending: false })
      .limit(LATEST_REPORTS_LIMIT)
      .abortSignal(AbortSignal.timeout(REMOTE_TIMEOUT_MS));

    if (error || !data) return [];
    rows = data as LatestReportRow[];
  } catch {
    return [];
  }

  if (rows.length === 0) return [];

  // Довантажуємо позивний, ранг і підтвердження через наявний RPC лише для
  // тих ділянок, які реально трапляються серед останніх відгуків траси.
  const uniqueRoadIds = Array.from(new Set(rows.map((row) => row.road_id)));
  const enriched = new Map<number, EnrichedReportRow>();
  const results = await Promise.allSettled(
    uniqueRoadIds.map(async (roadId) => {
      const { data, error } = await client
        .rpc('get_recent_road_reports', {
          p_road_id: roadId,
          p_limit: RPC_REPORTS_LIMIT,
        })
        .abortSignal(AbortSignal.timeout(REMOTE_TIMEOUT_MS));
      if (error || !data) return [] as EnrichedReportRow[];
      return data as EnrichedReportRow[];
    }),
  );
  for (const result of results) {
    if (result.status !== 'fulfilled') continue;
    for (const item of result.value) {
      const id = Number(item.id);
      if (Number.isFinite(id)) enriched.set(id, item);
    }
  }

  return rows.map((row) => {
    const id = Number(row.id);
    const extra = enriched.get(id);
    const authorReportsCount = toNonNegativeInt(extra?.author_reports_count);
    const nickname =
      (typeof extra?.author_nickname === 'string' && extra.author_nickname.trim()) ||
      (typeof row.author_nickname === 'string' && row.author_nickname.trim()) ||
      'Анонімний водій';

    return {
      id: Number.isFinite(id) ? id : 0,
      roadId: row.road_id,
      segmentName: segmentNames.get(row.road_id) ?? 'Ділянка дороги',
      rating: clampRating(Number(row.rating)),
      tags: Array.isArray(row.tags) ? row.tags.filter(isReportTag) : [],
      comment: row.comment?.trim() || null,
      createdAt: row.created_at,
      authorNickname: nickname,
      authorRankLabel: getDriverRank(authorReportsCount).label,
      helpfulVotes: toNonNegativeInt(extra?.helpful_votes ?? row.helpful_votes),
    };
  });
}

/** Детальні дані траси за номером: ділянки, рейтинг і останні відгуки. */
async function loadRoadDetail(refInput: string): Promise<RoadDetail | null> {
  const ref = normalizeRoadRef(refInput);
  if (!ref) return null;

  const features = await findRoadsByRef(ref);
  if (features.length === 0) return null;

  const remote = await loadRemoteRatings();
  const built = buildRoad(ref, features, remote);
  const reports = await fetchLatestRoadReports(built.segments);

  return {
    ...built.summary,
    segments: built.segments,
    reports,
  };
}

/** Кешуємо в межах одного запиту, щоб generateMetadata і сторінка не дублювали SQL. */
export const getRoadDetail = cache(loadRoadDetail);
