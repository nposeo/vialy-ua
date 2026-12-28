#!/usr/bin/env node
/* eslint-disable @typescript-eslint/no-require-imports -- локальний CLI-скрипт працює на Node.js CommonJS */
/**
 * Об'єднує повну базову мережу трас України (М/Н/Р/Т, 682 унікальні номери,
 * 5311 сегментів з оригінальними id) з новими місцевими дорогами S/L (6318 сегментів)
 * в один автономний public/roads.geojson.
 *
 * Вхід:  public/ukraine_base_roads.geojson (вивантажений з історії Git)
 *        public/roads.geojson (поточний файл із місцевими S/L)
 * Вихід: public/roads.geojson (перезаписується), тимчасовий базовий файл видаляється
 *
 * Запуск: node scripts/merge_roads.js
 */
const fs = require('node:fs');
const path = require('node:path');
const turf = require('@turf/turf');

const PROJECT_ROOT = path.resolve(__dirname, '..');
const BASE_PATH = path.join(PROJECT_ROOT, 'public', 'ukraine_base_roads.geojson');
const CURRENT_PATH = path.join(PROJECT_ROOT, 'public', 'roads.geojson');
const OUTPUT_PATH = CURRENT_PATH;

const LOCAL_SIMPLIFY_TOLERANCE = 0.0008;
const NUMBERED_CLASSES = new Set(['M', 'H', 'P', 'T']);
const LOCAL_CLASSES = new Set(['S', 'L']);

function roundCoord(coord) {
  return [Math.round(coord[0] * 1e5) / 1e5, Math.round(coord[1] * 1e5) / 1e5];
}

function cleanCoords(coords) {
  const result = [];
  for (const coord of coords ?? []) {
    if (!Array.isArray(coord) || coord.length < 2) continue;
    const lng = Number(coord[0]);
    const lat = Number(coord[1]);
    if (!Number.isFinite(lng) || !Number.isFinite(lat)) continue;
    const rounded = roundCoord([lng, lat]);
    const last = result[result.length - 1];
    if (last && last[0] === rounded[0] && last[1] === rounded[1]) continue;
    result.push(rounded);
  }
  return result;
}

function simplifyLocalFeature(feature) {
  const geometry = feature?.geometry;
  if (
    geometry?.type !== 'LineString' ||
    !Array.isArray(geometry.coordinates) ||
    geometry.coordinates.length < 2
  ) {
    return null;
  }

  const coords = cleanCoords(geometry.coordinates);
  if (coords.length < 2) return null;

  let simplifiedCoords;
  try {
    const simplified = turf.simplify(turf.lineString(coords), {
      tolerance: LOCAL_SIMPLIFY_TOLERANCE,
      highQuality: true,
      mutate: false,
    });
    simplifiedCoords = cleanCoords(simplified?.geometry?.coordinates ?? []);
  } catch {
    simplifiedCoords = coords;
  }
  if (simplifiedCoords.length < 2) simplifiedCoords = coords;

  return {
    ...feature,
    type: 'Feature',
    geometry: { type: 'LineString', coordinates: simplifiedCoords },
  };
}

function readFeatureCollection(filePath, label) {
  if (!fs.existsSync(filePath)) {
    throw new Error(`Не знайдено ${label}: ${filePath}`);
  }
  const parsed = JSON.parse(fs.readFileSync(filePath, 'utf8'));
  if (parsed?.type !== 'FeatureCollection' || !Array.isArray(parsed.features)) {
    throw new Error(`${label} не є GeoJSON FeatureCollection`);
  }
  return parsed;
}

function main() {
  const startedAt = Date.now();

  const base = readFeatureCollection(BASE_PATH, 'базову мережу');
  const current = readFeatureCollection(CURRENT_PATH, 'поточний roads.geojson');

  // 1. Усі пронумеровані траси М/Н/Р/Т з базової мережі — без змін,
  //    з оригінальними id, щоб зберегти оцінки в Supabase.
  const numbered = [];
  const baseRefs = new Set();
  for (const feature of base.features) {
    const props = feature?.properties ?? {};
    const roadClass = typeof props.roadClass === 'string' ? props.roadClass.toUpperCase() : '';
    if (!NUMBERED_CLASSES.has(roadClass)) continue;
    if (feature?.geometry?.type !== 'LineString') continue;
    if (!Array.isArray(feature.geometry.coordinates) || feature.geometry.coordinates.length < 2) {
      continue;
    }
    numbered.push(feature);
    if (typeof props.ref === 'string' && props.ref.trim()) baseRefs.add(props.ref.trim());
  }

  // 2. Нові місцеві та міжсільські ділянки S/L без номера з поточного файлу,
  //    зі спрощенням геометрії (tolerance 0.0008).
  const local = [];
  let localSkipped = 0;
  for (const feature of current.features) {
    const props = feature?.properties ?? {};
    const roadClass = typeof props.roadClass === 'string' ? props.roadClass.toUpperCase() : '';
    if (!LOCAL_CLASSES.has(roadClass)) continue;
    const simplified = simplifyLocalFeature(feature);
    if (!simplified) {
      localSkipped += 1;
      continue;
    }
    local.push(simplified);
  }

  // Гарантуємо строго унікальні id: перший сегмент зберігає оригінальний id
  // (щоб не втратити оцінки в Supabase), а можливий дублікат отримує суфікс -2, -3...
  const takenIds = new Set();
  const features = [];
  let renamedDuplicates = 0;
  for (let index = 0; index < numbered.length + local.length; index += 1) {
    const feature = index < numbered.length ? numbered[index] : local[index - numbered.length];
    const originalId = String(feature?.properties?.id ?? feature?.id ?? '').trim();
    let id = originalId || `road-${index + 1}`;
    if (takenIds.has(id)) {
      let suffix = 2;
      while (takenIds.has(`${id}-${suffix}`)) suffix += 1;
      id = `${id}-${suffix}`;
      renamedDuplicates += 1;
    }
    takenIds.add(id);
    if (id === originalId) {
      features.push(feature);
    } else {
      features.push({
        ...feature,
        id,
        properties: { ...(feature.properties ?? {}), id },
      });
    }
  }

  if (features.length !== numbered.length + local.length) {
    throw new Error(
      `Втрачено сегменти під час об'єднання: очікувалось ${numbered.length + local.length}, ` +
        `отримано ${features.length}`,
    );
  }

  const collection = { type: 'FeatureCollection', features };
  const serialized = JSON.stringify(collection);
  fs.writeFileSync(OUTPUT_PATH, serialized, 'utf8');
  fs.rmSync(BASE_PATH, { force: true });

  const byClass = {};
  for (const feature of features) {
    const cls = feature.properties?.roadClass ?? '?';
    byClass[cls] = (byClass[cls] ?? 0) + 1;
  }
  const sizeMb = Buffer.byteLength(serialized, 'utf8') / (1024 * 1024);

  console.log(
    `База: ${numbered.length} пронумерованих сегментів (${baseRefs.size} унікальних трас М/Н/Р/Т)`,
  );
  console.log(
    `Місцеві: ${local.length} сегментів S/L` +
      (localSkipped > 0 ? ` (пропущено без геометрії: ${localSkipped})` : '') +
      (renamedDuplicates > 0 ? ` (перейменовано дублів id: ${renamedDuplicates})` : ''),
  );
  console.log(
    `Разом: ${features.length} сегментів — ` +
      Object.entries(byClass)
        .map(([cls, count]) => `${cls}: ${count}`)
        .join(', '),
  );
  console.log(
    `Готово: ${baseRefs.size.toLocaleString('uk-UA')} унікальних трас, ` +
      `${features.length.toLocaleString('uk-UA')} сегментів, ${sizeMb.toFixed(2)} МБ → ${OUTPUT_PATH} ` +
      `за ${((Date.now() - startedAt) / 1000).toFixed(1)} с`,
  );
}

try {
  main();
} catch (error) {
  console.error('Помилка об\'єднання мережі доріг:', error);
  process.exitCode = 1;
}
