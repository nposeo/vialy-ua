#!/usr/bin/env node
/* eslint-disable @typescript-eslint/no-require-imports -- локальний CLI-скрипт працює на Node.js CommonJS */
/**
 * Детальна мережа доріг України: магістральні/регіональні траси (М/Н/Р/Т)
 * та районні й міжсільські дороги (secondary/tertiary) без номерів.
 *
 * Вхід:  raw_roads.geojson, raw_places.geojson (у корені проєкту)
 * Вихід: public/roads.geojson
 *
 * Швидка прив'язка назв: кожен сегмент ~1.5 км отримує назву
 * «Ділянка біля с. Назва» або «М-03 (Назва • біля м. Назва)»
 * за найближчим населеним пунктом із просторовою сіткою 0.1°.
 *
 * Запуск: node scripts/build_detailed_roads.js
 */
const fs = require('node:fs');
const path = require('node:path');
const turf = require('@turf/turf');

const PROJECT_ROOT = path.resolve(__dirname, '..');
const ROADS_INPUT = path.join(PROJECT_ROOT, 'raw_roads.geojson');
const PLACES_INPUT = path.join(PROJECT_ROOT, 'raw_places.geojson');
const OUTPUT_PATH = path.join(PROJECT_ROOT, 'public', 'roads.geojson');

/** Толерантність спрощення геометрії (градуси, ~55 м). */
const SIMPLIFY_TOLERANCE = 0.0005;
/** Довжина одного сегмента, км. */
const CHUNK_KM = 1.5;
/** Мінімальна довжина сегмента, щоб не плодити мікро-уламки на розв'язках. */
const MIN_SEGMENT_KM = 0.2;
/** Крок просторової сітки населених пунктів (градуси). */
const GRID_STEP = 0.1;

const DEFAULT_RATING = { M: 4.2, H: 3.6, P: 3.0, T: 3.0, S: 2.8, L: 2.8 };
const CLASS_TO_CYRILLIC = { M: 'М', H: 'Н', P: 'Р', T: 'Т' };
const PLACE_TYPES = new Set(['city', 'town', 'village', 'hamlet']);
const PLACE_PREFIX = {
  city: 'м.',
  town: 'м.',
  village: 'с.',
  hamlet: 'с.',
};

const EARTH_RADIUS_KM = 6371.0088;
const DEG_TO_RAD = Math.PI / 180;

function haversineKm(a, b) {
  const dLat = (b[1] - a[1]) * DEG_TO_RAD;
  const dLon = (b[0] - a[0]) * DEG_TO_RAD;
  const lat1 = a[1] * DEG_TO_RAD;
  const lat2 = b[1] * DEG_TO_RAD;
  const h =
    Math.sin(dLat / 2) ** 2 + Math.cos(lat1) * Math.cos(lat2) * Math.sin(dLon / 2) ** 2;
  return 2 * EARTH_RADIUS_KM * Math.asin(Math.min(1, Math.sqrt(h)));
}

/** Перетворює латинські літери індексу на кирилицю: M-05 → М-05. */
function normalizeRefToken(token) {
  const cleaned = token.trim().toUpperCase().replace(/\s+/g, '');
  const match = cleaned.match(/^([MHPТMНРT]|М|Н|Р|Т)[-–—]?(.+)$/u);
  if (!match) return null;

  const rawLetter = match[1];
  const letterMap = {
    M: 'M',
    М: 'M',
    H: 'H',
    Н: 'H',
    P: 'P',
    Р: 'P',
    T: 'T',
    Т: 'T',
  };
  const roadClass = letterMap[rawLetter];
  if (!roadClass) return null;

  const rest = match[2].replace(/^[-–—]+/, '');
  if (!/^[0-9]/.test(rest)) return null;
  if (!/^[0-9A-Za-zА-Яа-яІіЇїЄєҐґ-]+$/u.test(rest)) return null;

  const ref = `${CLASS_TO_CYRILLIC[roadClass]}-${rest}`;
  return { ref, roadClass };
}

/** Витягує перший український індекс із ref (у т.ч. складеного «М-17;О-221702»). */
function extractUkrainianRef(rawRef) {
  if (typeof rawRef !== 'string') return null;
  const tokens = rawRef
    .split(/[;,]|\s+\/\s+/)
    .map((part) => part.trim())
    .filter(Boolean);
  for (const token of tokens) {
    const normalized = normalizeRefToken(token);
    if (normalized) return normalized;
  }
  return null;
}

function transliterateRef(ref) {
  return ref
    .replace(/М/g, 'M')
    .replace(/Н/g, 'H')
    .replace(/Р/g, 'P')
    .replace(/Т/g, 'T')
    .toLowerCase()
    .replace(/[^a-z0-9-]+/g, '-')
    .replace(/-+/g, '-')
    .replace(/^-|-$/g, '');
}

function roundCoord(coord) {
  return [Math.round(coord[0] * 1e5) / 1e5, Math.round(coord[1] * 1e5) / 1e5];
}

function dedupeCoords(coords) {
  const result = [];
  for (const coord of coords) {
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

/** Будує просторовий індекс населених пунктів із кроком сітки 0.1°. */
function buildPlacesIndex(placesCollection) {
  const places = [];
  const grid = new Map();

  for (const feature of placesCollection.features ?? []) {
    const geometry = feature?.geometry;
    if (geometry?.type !== 'Point' || !Array.isArray(geometry.coordinates)) continue;

    const props = feature.properties ?? {};
    const type = typeof props.place === 'string' ? props.place : '';
    if (!PLACE_TYPES.has(type)) continue;

    const rawName = [props['name:uk'], props.name]
      .map((value) => (typeof value === 'string' ? value.trim() : ''))
      .find(Boolean);
    if (!rawName) continue;

    const lng = Number(geometry.coordinates[0]);
    const lat = Number(geometry.coordinates[1]);
    if (!Number.isFinite(lng) || !Number.isFinite(lat)) continue;

    const place = {
      label: `${PLACE_PREFIX[type]} ${rawName}`,
      lng,
      lat,
    };
    const index = places.length;
    places.push(place);

    const key = `${Math.floor(lng / GRID_STEP)}:${Math.floor(lat / GRID_STEP)}`;
    const bucket = grid.get(key);
    if (bucket) bucket.push(index);
    else grid.set(key, [index]);
  }

  function nearestPlace(lng, lat) {
    if (places.length === 0) return null;
    const cellX = Math.floor(lng / GRID_STEP);
    const cellY = Math.floor(lat / GRID_STEP);
    let bestIndex = -1;
    let bestDistance = Infinity;

    // Розширюємо кільця навколо клітинки, поки не знайдемо кандидатів,
    // і зупиняємось, коли вже не можемо покращити відстань.
    for (let radius = 0; radius <= 6; radius += 1) {
      for (let dx = -radius; dx <= radius; dx += 1) {
        for (let dy = -radius; dy <= radius; dy += 1) {
          if (Math.max(Math.abs(dx), Math.abs(dy)) !== radius) continue;
          const bucket = grid.get(`${cellX + dx}:${cellY + dy}`);
          if (!bucket) continue;
          for (const idx of bucket) {
            const candidate = places[idx];
            const distance = haversineKm([lng, lat], [candidate.lng, candidate.lat]);
            if (distance < bestDistance) {
              bestDistance = distance;
              bestIndex = idx;
            }
          }
        }
      }
      // Діагональ клітинки сітки — максимальна відстань до наступного кільця.
      if (bestIndex >= 0 && radius * GRID_STEP * 111 <= bestDistance) break;
    }

    if (bestIndex >= 0) return places[bestIndex].label;

    // Резервний повний перебір, якщо поблизу нічого не знайшлося.
    let fallbackIndex = 0;
    let fallbackDistance = Infinity;
    for (let idx = 0; idx < places.length; idx += 1) {
      const candidate = places[idx];
      const distance = haversineKm([lng, lat], [candidate.lng, candidate.lat]);
      if (distance < fallbackDistance) {
        fallbackDistance = distance;
        fallbackIndex = idx;
      }
    }
    return places[fallbackIndex].label;
  }

  return { places, nearestPlace };
}

function pickNearestPlaceForLine(line, nearestPlace) {
  const lengthKm = turf.length(line, { units: 'kilometers' });
  if (!Number.isFinite(lengthKm) || lengthKm <= 0) return null;
  const midpoint = turf.along(line, lengthKm / 2, { units: 'kilometers' });
  const coords = midpoint?.geometry?.coordinates;
  if (!Array.isArray(coords) || coords.length < 2) return null;
  return nearestPlace(Number(coords[0]), Number(coords[1]));
}

function main() {
  const startedAt = Date.now();
  if (!fs.existsSync(ROADS_INPUT)) {
    throw new Error(`Не знайдено ${ROADS_INPUT}`);
  }
  if (!fs.existsSync(PLACES_INPUT)) {
    throw new Error(`Не знайдено ${PLACES_INPUT}`);
  }

  console.log(`Читаю населені пункти: ${PLACES_INPUT}...`);
  const placesCollection = JSON.parse(fs.readFileSync(PLACES_INPUT, 'utf8'));
  const { places, nearestPlace } = buildPlacesIndex(placesCollection);
  console.log(`Індекс населених пунктів: ${places.length} (city/town/village/hamlet)`);

  console.log(`Читаю дороги: ${ROADS_INPUT}...`);
  const roadsCollection = JSON.parse(fs.readFileSync(ROADS_INPUT, 'utf8'));
  if (roadsCollection?.type !== 'FeatureCollection' || !Array.isArray(roadsCollection.features)) {
    throw new Error('raw_roads.geojson не є GeoJSON FeatureCollection');
  }

  const counters = new Map();
  const features = [];
  const byClass = {};
  const counts = {
    input: roadsCollection.features.length,
    skippedGeometry: 0,
    skippedOther: 0,
    skippedShort: 0,
    numbered: 0,
    local: 0,
  };

  for (const feature of roadsCollection.features) {
    const geometry = feature?.geometry;
    if (
      geometry?.type !== 'LineString' ||
      !Array.isArray(geometry.coordinates) ||
      geometry.coordinates.length < 2
    ) {
      counts.skippedGeometry += 1;
      continue;
    }

    const props = feature.properties ?? {};
    const highway = typeof props.highway === 'string' ? props.highway : '';
    const normalized = extractUkrainianRef(props.ref);
    const isLocalTarget =
      !normalized && (highway === 'secondary' || highway === 'tertiary');

    if (!normalized && !isLocalTarget) {
      counts.skippedOther += 1;
      continue;
    }

    const roadClass = normalized
      ? normalized.roadClass
      : highway === 'secondary'
        ? 'S'
        : 'L';
    const ref = normalized ? normalized.ref : '';
    const roadName =
      [props['name:uk'], props.name]
        .map((value) => (typeof value === 'string' ? value.trim() : ''))
        .find(Boolean) ?? '';

    const cleanedCoords = dedupeCoords(geometry.coordinates);
    if (cleanedCoords.length < 2) {
      counts.skippedGeometry += 1;
      continue;
    }

    // 1. Спрощуємо геометрію, щоб файл залишався легким.
    let simplified;
    try {
      simplified = turf.simplify(turf.lineString(cleanedCoords), {
        tolerance: SIMPLIFY_TOLERANCE,
        highQuality: true,
        mutate: false,
      });
    } catch {
      simplified = turf.lineString(cleanedCoords);
    }
    const simplifiedCoords = dedupeCoords(simplified?.geometry?.coordinates ?? []);
    if (simplifiedCoords.length < 2) {
      counts.skippedGeometry += 1;
      continue;
    }
    const simplifiedLine = turf.lineString(simplifiedCoords);

    // 2. Ріжемо на рівні шматки по 1.5 км (якщо дорога довша за 1.5 км).
    const totalKm = turf.length(simplifiedLine, { units: 'kilometers' });
    let chunks;
    if (totalKm > CHUNK_KM) {
      const collection = turf.lineChunk(simplifiedLine, CHUNK_KM, {
        units: 'kilometers',
        strip: true,
      });
      chunks = collection.features.map((chunk) => chunk.geometry.coordinates);
    } else {
      chunks = [simplifiedLine.geometry.coordinates];
    }

    const classPrefix = normalized
      ? transliterateRef(ref)
      : roadClass === 'S'
        ? 's'
        : 'l';

    for (const rawChunkCoords of chunks) {
      const chunkCoords = dedupeCoords(rawChunkCoords);
      if (chunkCoords.length < 2) continue;

      const chunkLine = turf.lineString(chunkCoords);
      const chunkKm = turf.length(chunkLine, { units: 'kilometers' });
      if (!Number.isFinite(chunkKm) || chunkKm < MIN_SEGMENT_KM) {
        counts.skippedShort += 1;
        continue;
      }

      const placeLabel = pickNearestPlaceForLine(chunkLine, nearestPlace);
      const nearPlace = placeLabel ?? 'населеного пункту';

      let name;
      if (normalized) {
        name = roadName
          ? `${ref} (${roadName} • біля ${nearPlace})`
          : `${ref} (біля ${nearPlace})`;
      } else {
        name = `Ділянка біля ${nearPlace}`;
      }

      const nextIndex = (counters.get(classPrefix) ?? 0) + 1;
      counters.set(classPrefix, nextIndex);
      const id = `${classPrefix}-${nextIndex}`;

      features.push({
        type: 'Feature',
        id,
        properties: {
          id,
          ref,
          name,
          region: 'Україна',
          roadClass,
          rating: DEFAULT_RATING[roadClass],
          ratingsCount: 0,
          reportsCount: 0,
        },
        geometry: { type: 'LineString', coordinates: chunkCoords },
      });

      byClass[roadClass] = (byClass[roadClass] ?? 0) + 1;
      if (normalized) counts.numbered += 1;
      else counts.local += 1;
    }
  }

  const collection = { type: 'FeatureCollection', features };
  const serialized = JSON.stringify(collection);
  fs.mkdirSync(path.dirname(OUTPUT_PATH), { recursive: true });
  fs.writeFileSync(OUTPUT_PATH, serialized, 'utf8');

  const sizeMb = Buffer.byteLength(serialized, 'utf8') / (1024 * 1024);
  console.log(
    `Формат: вхід ${counts.input}, пропущено (не цільові: ${counts.skippedOther}, ` +
      `без геометрії: ${counts.skippedGeometry}, короткі <${MIN_SEGMENT_KM} км: ${counts.skippedShort})`,
  );
  console.log(
    `Створено: ${features.length} сегментів (з номером: ${counts.numbered}, місцевих: ${counts.local}) — ` +
      Object.entries(byClass)
        .map(([cls, count]) => `${cls}: ${count}`)
        .join(', '),
  );
  console.log(
    `Готово: ${sizeMb.toFixed(2)} МБ → ${OUTPUT_PATH} за ${((Date.now() - startedAt) / 1000).toFixed(1)} с`,
  );
}

try {
  main();
} catch (error) {
  console.error('Помилка побудови детальної мережі доріг:', error);
  process.exitCode = 1;
}
