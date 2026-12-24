import { readFile } from 'node:fs/promises';
import path from 'node:path';
import type { RoadFeature, RoadsData } from '@/types/road';

let catalogPromise: Promise<RoadFeature[]> | null = null;

/**
 * Читає публічний каталог ділянок із public/roads.geojson для серверних
 * потреб: динамічних метаданих сторінки та OpenGraph-зображення.
 */
async function loadRoadsCatalog(): Promise<RoadFeature[]> {
  try {
    const filePath = path.join(process.cwd(), 'public', 'roads.geojson');
    const raw = await readFile(filePath, 'utf8');
    const data = JSON.parse(raw) as RoadsData;

    if (!data || data.type !== 'FeatureCollection' || !Array.isArray(data.features)) {
      return [];
    }

    return data.features.filter(
      (feature): feature is RoadFeature =>
        Boolean(feature) &&
        typeof feature.properties?.id === 'string' &&
        feature.properties.id.trim().length > 0 &&
        feature.geometry?.type === 'LineString' &&
        Array.isArray(feature.geometry.coordinates),
    );
  } catch (error) {
    console.error('Не вдалося прочитати public/roads.geojson для серверних метаданих', error);
    return [];
  }
}

export function getRoadsCatalog(): Promise<RoadFeature[]> {
  if (!catalogPromise) {
    catalogPromise = loadRoadsCatalog();
  }
  return catalogPromise;
}

export async function findRoadInCatalog(
  roadId: string | null | undefined,
): Promise<RoadFeature | null> {
  if (typeof roadId !== 'string') return null;
  const id = roadId.trim();
  if (!id) return null;

  const roads = await getRoadsCatalog();
  return roads.find((feature) => feature.properties.id === id) ?? null;
}

/** Усі ділянки конкретної траси (за офіційним номером, наприклад «М-05»). */
export async function findRoadsByRef(
  ref: string | null | undefined,
): Promise<RoadFeature[]> {
  if (typeof ref !== 'string') return [];
  const normalized = ref.trim();
  if (!normalized) return [];

  const roads = await getRoadsCatalog();
  return roads.filter((feature) => feature.properties.ref === normalized);
}
