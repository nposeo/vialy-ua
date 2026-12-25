#!/usr/bin/env node
/* eslint-disable @typescript-eslint/no-require-imports -- локальний CLI-скрипт працює на Node.js CommonJS */
/**
 * Стиснення OSM-вигрузки АЗС і шиномонтажів/СТО.
 *
 * Вхід:  raw_pois.geojson (у корені проєкту або в public/)
 * Вихід: public/pois.geojson (компактний GeoJSON лише з id, type, name і coords)
 *
 * Скрипт не використовує жодних зовнішніх бібліотек — лише вбудовані модулі Node.js.
 *
 * Запуск: node scripts/process_pois.js
 */
const fs = require('node:fs');
const path = require('node:path');

const PROJECT_ROOT = path.resolve(__dirname, '..');
const INPUT_CANDIDATES = [
  process.argv[2],
  path.join(PROJECT_ROOT, 'raw_pois.geojson'),
  path.join(PROJECT_ROOT, 'public', 'raw_pois.geojson'),
].filter(Boolean);
const OUTPUT_PATH = process.argv[3]
  ? path.resolve(process.argv[3])
  : path.join(PROJECT_ROOT, 'public', 'pois.geojson');

const DEFAULT_FUEL_NAME = 'АЗС';
const DEFAULT_TYRE_NAME = 'Шиномонтаж / СТО';
const MAX_NAME_LENGTH = 64;
const MAX_OUTPUT_BYTES = 1.5 * 1024 * 1024;

/** Географічні межі України: lon 22..40.5, lat 44..52.5. */
const UKRAINE_BOUNDS = {
  minLon: 22,
  maxLon: 40.5,
  minLat: 44,
  maxLat: 52.5,
};

/** Канонічні назви брендів, щоб не дублювати кириличні/латинські варіанти OSM. */
const BRAND_ALIASES = new Map([
  ['ukrnafta', 'Ukrnafta'],
  ['укрнафта', 'Ukrnafta'],
  ['upg', 'UPG'],
  ['wog', 'WOG'],
  ['вог', 'WOG'],
  ['okko', 'OKKO'],
  ['brsm-nafta', 'БРСМ-Нафта'],
  ['брсм-нафта', 'БРСМ-Нафта'],
  ['брсм', 'БРСМ-Нафта'],
  ['klo', 'KLO'],
  ['кло', 'KLO'],
  ['socar', 'SOCAR'],
  ['сокар', 'SOCAR'],
  ['shell', 'Shell'],
  ['atan', 'ATAN'],
  ['атан', 'ATAN'],
  ['vianor', 'Vianor'],
  ['віанор', 'Vianor'],
  ['шипшина', 'ШипШина'],
  ['pirelli', 'Pirelli'],
  ['tyreplus', 'Tyreplus'],
  ['tyre plus', 'Tyreplus'],
  ['goodyear', 'Goodyear'],
]);

/** Загальні описові назви шиномонтажів, які замінюємо єдиним підписом. */
const GENERIC_TYRE_NAME =
  /^(шиномонтаж|шиноремонт|шини|автошини|вулканізація|шинний центр|шинный центр|продаж шин|ремонт шин|балансування)(?:[\s,.;:—–-].*)?$/i;

function findInputPath() {
  for (const candidate of INPUT_CANDIDATES) {
    if (fs.existsSync(candidate)) return candidate;
  }
  throw new Error(
    `Не знайдено вхідний файл raw_pois.geojson. Перевірено: ${INPUT_CANDIDATES.join(', ')}`,
  );
}

function cleanText(value) {
  if (typeof value !== 'string') return '';
  return value
    .replace(/[\u0000-\u001f\u007f]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function canonicalBrand(raw) {
  const text = cleanText(raw);
  if (!text) return '';
  return BRAND_ALIASES.get(text.toLowerCase()) ?? text;
}

function normalizeName(name) {
  return name.slice(0, MAX_NAME_LENGTH).trim();
}

function pickName(props, type) {
  const brand = canonicalBrand(props.brand);
  if (type === 'fuel') {
    return (
      normalizeName(brand) ||
      normalizeName(canonicalBrand(props.name)) ||
      normalizeName(canonicalBrand(props['name:uk'])) ||
      normalizeName(canonicalBrand(props.operator)) ||
      DEFAULT_FUEL_NAME
    );
  }

  if (brand) return normalizeName(brand);

  const rawName = canonicalBrand(props['name:uk']) || canonicalBrand(props.name);
  if (!rawName) return DEFAULT_TYRE_NAME;
  return normalizeName(GENERIC_TYRE_NAME.test(rawName) ? DEFAULT_TYRE_NAME : rawName);
}

function classifyPoi(props) {
  if (props.amenity === 'fuel') return 'fuel';
  if (props.shop === 'tyres') return 'tyres';
  return null;
}

function roundCoord(value) {
  const numeric = Number(value);
  return Number.isFinite(numeric) ? Math.round(numeric * 1e6) / 1e6 : null;
}

/**
 * Нормалізує координати точки: виправляє переставлені lat/lon і відкидає
 * точки, що все одно виходять за межі України.
 */
function sanitizeCoordinates(rawLon, rawLat) {
  let lon = roundCoord(rawLon);
  let lat = roundCoord(rawLat);
  if (lon === null || lat === null) return null;

  let swapped = false;
  if (lon > 42 && lat < 41) {
    [lon, lat] = [lat, lon];
    swapped = true;
  }

  if (
    lon < UKRAINE_BOUNDS.minLon ||
    lon > UKRAINE_BOUNDS.maxLon ||
    lat < UKRAINE_BOUNDS.minLat ||
    lat > UKRAINE_BOUNDS.maxLat
  ) {
    return { outside: true, swapped };
  }

  return { lon, lat, swapped };
}

function main() {
  const inputPath = findInputPath();
  const startedAt = Date.now();
  console.log(`Читаю ${inputPath}...`);

  const raw = JSON.parse(fs.readFileSync(inputPath, 'utf8'));
  if (raw?.type !== 'FeatureCollection' || !Array.isArray(raw.features)) {
    throw new Error('Вхідний файл не є GeoJSON FeatureCollection');
  }

  const features = [];
  const seenIds = new Set();
  const byType = { fuel: 0, tyres: 0 };
  let skipped = 0;
  let swapped = 0;
  let outsideUkraine = 0;

  raw.features.forEach((feature, index) => {
    const props = feature?.properties ?? {};
    const type = classifyPoi(props);
    if (!type) {
      skipped += 1;
      return;
    }

    const geometry = feature?.geometry;
    if (
      geometry?.type !== 'Point' ||
      !Array.isArray(geometry.coordinates) ||
      geometry.coordinates.length < 2
    ) {
      skipped += 1;
      return;
    }

    const coords = sanitizeCoordinates(
      geometry.coordinates[0],
      geometry.coordinates[1],
    );
    if (!coords) {
      skipped += 1;
      return;
    }
    if (coords.swapped) swapped += 1;
    if (coords.outside) {
      outsideUkraine += 1;
      skipped += 1;
      return;
    }
    const { lon, lat } = coords;

    const baseId = cleanText(String(props['@id'] ?? feature.id ?? '')) || `poi-${index}`;
    let id = baseId;
    if (seenIds.has(id)) {
      let suffix = 2;
      while (seenIds.has(`${baseId}-${suffix}`)) suffix += 1;
      id = `${baseId}-${suffix}`;
    }
    seenIds.add(id);

    features.push({
      type: 'Feature',
      id,
      properties: {
        id,
        type,
        name: pickName(props, type),
      },
      geometry: {
        type: 'Point',
        coordinates: [lon, lat],
      },
    });
    byType[type] += 1;
  });

  if (features.length === 0) {
    throw new Error('Не знайдено жодної АЗС або шиномонтажу для збереження');
  }

  const collection = { type: 'FeatureCollection', features };
  const serialized = JSON.stringify(collection);
  const sizeBytes = Buffer.byteLength(serialized, 'utf8');

  fs.mkdirSync(path.dirname(OUTPUT_PATH), { recursive: true });
  fs.writeFileSync(OUTPUT_PATH, serialized, 'utf8');

  console.log(
    `Готово: ${features.length} об’єктів (АЗС: ${byType.fuel}, шиномонтаж/СТО: ${byType.tyres}), ` +
      `пропущено: ${skipped} (поза Україною: ${outsideUkraine}), ` +
      `виправлено переставлених координат: ${swapped}, ` +
      `${(sizeBytes / 1024).toFixed(0)} КБ → ${OUTPUT_PATH} ` +
      `за ${((Date.now() - startedAt) / 1000).toFixed(1)} с`,
  );

  if (sizeBytes > MAX_OUTPUT_BYTES) {
    console.warn(
      `Увага: файл перевищує цільові 1,5 МБ (${(sizeBytes / 1024 / 1024).toFixed(2)} МБ).`,
    );
  }
}

try {
  main();
} catch (error) {
  console.error('Помилка обробки POI:', error);
  process.exitCode = 1;
}
