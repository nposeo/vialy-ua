import { findRoadInCatalog } from '@/lib/roadsCatalog';
import { supabase, supabaseStatus } from '@/lib/supabase';

export interface RoadPreview {
  id: string;
  ref: string;
  name: string;
  region: string;
  rating: number;
  reportsCount: number;
}

/** Короткий таймаут, щоб метадані й OG-картинка не чекали на повільну мережу. */
const RATINGS_TIMEOUT_MS = 2_500;

interface RatingRow {
  rating?: unknown;
  reports_count?: unknown;
}

function clampRating(value: number): number {
  if (!Number.isFinite(value)) return 0;
  return Math.min(5, Math.max(0, value));
}

/**
 * Повертає дані ділянки для прев'ю: актуальний рейтинг і кількість оцінок
 * із Supabase (таблиця road_ratings), а якщо база недоступна або запису
 * немає — демонстраційні значення з public/roads.geojson.
 */
export async function getRoadPreview(
  roadId: string | null | undefined,
): Promise<RoadPreview | null> {
  const feature = await findRoadInCatalog(roadId);
  if (!feature) return null;

  const { properties } = feature;
  let rating = properties.rating;
  let reportsCount = properties.ratingsCount;

  if (supabaseStatus.configured && supabase) {
    try {
      const { data, error } = await supabase
        .from('road_ratings')
        .select('rating, reports_count')
        .eq('road_id', properties.id)
        .abortSignal(AbortSignal.timeout(RATINGS_TIMEOUT_MS))
        .maybeSingle();

      if (!error && data) {
        const row = data as RatingRow;
        const remoteRating = Number(row.rating);
        const remoteCount = Number(row.reports_count);
        if (Number.isFinite(remoteRating) && remoteRating > 0) {
          rating = clampRating(remoteRating);
        }
        if (Number.isFinite(remoteCount) && remoteCount >= 0) {
          reportsCount = Math.floor(remoteCount);
        }
      }
    } catch {
      // Мережа або база недоступна — лишаємо демонстраційні дані з roads.geojson.
    }
  }

  return {
    id: properties.id,
    ref: properties.ref,
    name: properties.name,
    region: properties.region,
    rating,
    reportsCount,
  };
}
