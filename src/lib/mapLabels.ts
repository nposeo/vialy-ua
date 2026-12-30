/**
 * Українізація підписів базового стилю карти (CARTO Positron).
 * Базовий стиль віддає перевагу `name:en`, тому на карті з’являлися англійські назви.
 * Для шарів-підписів встановлюємо українську назву з fallback на російську та локальну.
 */

/** Вираз MapLibre для підпису: українська → російська → локальна назва (без name:en/name:latin). */
export const UKRAINIAN_BASE_LABEL_TEXT_FIELD = [
  'coalesce',
  ['get', 'name:uk'],
  ['get', 'name:ru'],
  ['get', 'name'],
] as const;

interface BaseStyleLayerLike {
  id?: unknown;
  type?: unknown;
  layout?: unknown;
}

/** Чи це symbol-шар базового стилю з текстовим підписом назви. */
export function shouldLocalizeBaseSymbolLayer(layer: unknown): boolean {
  if (!layer || typeof layer !== 'object') return false;
  const candidate = layer as BaseStyleLayerLike;
  if (candidate.type !== 'symbol') return false;
  if (candidate.id === 'housenumber') return false;
  if (!candidate.layout || typeof candidate.layout !== 'object') return false;

  const textField = (candidate.layout as Record<string, unknown>)['text-field'];
  if (textField === undefined || textField === null) return false;

  // Оновлюємо лише шари назв (у Positron вони спираються на name / name:en),
  // щоб не затерти номери будинків і власні символи з text-field.
  const serialized = JSON.stringify(textField);
  return serialized.includes('"name') || serialized.includes('name:');
}

export interface BaseLabelMapLike {
  getStyle(): { layers?: readonly unknown[] } | null | undefined;
  setLayoutProperty(layerId: string, name: string, value: unknown): void;
}

/**
 * Проходить по всіх шарах базового стилю й замінює text-field symbol-шарів
 * на український вираз. Повертає кількість оновлених шарів.
 */
export function applyUkrainianBaseLabels(map: BaseLabelMapLike): number {
  const style = map.getStyle();
  const layers = style?.layers;
  if (!Array.isArray(layers)) return 0;

  let updated = 0;
  for (const layer of layers) {
    if (!shouldLocalizeBaseSymbolLayer(layer)) continue;
    const id = (layer as BaseStyleLayerLike).id;
    if (typeof id !== 'string' || id.length === 0) continue;

    try {
      map.setLayoutProperty(id, 'text-field', UKRAINIAN_BASE_LABEL_TEXT_FIELD);
      updated += 1;
    } catch {
      // Один проблемний шар не має зривати українізацію решти підписів.
    }
  }
  return updated;
}
