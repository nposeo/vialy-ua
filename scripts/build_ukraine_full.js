#!/usr/bin/env node
/* eslint-disable @typescript-eslint/no-require-imports -- локальний CLI-скрипт працює на Node.js CommonJS */
/**
 * Повна мережа доріг України з Geofabrik shapefile-вивантаження (temp_osm/).
 *
 * Джерела:
 *   temp_osm/gis_osm_places_free_1.shp + .dbf — міста/села для назв ділянок
 *   temp_osm/gis_osm_roads_free_1.shp + .dbf — дороги OSM
 *
 * Результат:
 *   public/roads.geojson                  — M/H/P/T (усі 682 траси) + обласні S
 *   public/roads_index.json               — легкий індекс M/H/P/T/S { id, ref, name, roadClass }
 *   public/local_roads/chunk_{lat}_{lon}.json — L (tertiary) у квадратах 1°×1°
 *   public/local_roads_index.json         — легкий індекс { id, name, coords } для L
 *
 * Перед перезаписом читається поточний public/roads.geojson: усі наявні
 * сегменти та їхні id зберігаються, щоб не втратити оцінки Supabase.
 * Після успішної генерації temp_osm/ видаляється.
 *
 * Запуск: node scripts/build_ukraine_full.js
 */
const fs = require('node:fs');
const path = require('node:path');
const shapefile = require('shapefile');
const turf = require('@turf/turf');

const PROJECT_ROOT = path.resolve(__dirname, '..');
const TEMP_DIR = path.join(PROJECT_ROOT, 'temp_osm');
const ROADS_SHP = path.join(TEMP_DIR, 'gis_osm_roads_free_1.shp');
const ROADS_DBF = path.join(TEMP_DIR, 'gis_osm_roads_free_1.dbf');
const PLACES_SHP = path.join(TEMP_DIR, 'gis_osm_places_free_1.shp');
const PLACES_DBF = path.join(TEMP_DIR, 'gis_osm_places_free_1.dbf');
const MAIN_OUTPUT = path.join(PROJECT_ROOT, 'public', 'roads.geojson');
const MAIN_INDEX_OUTPUT = path.join(PROJECT_ROOT, 'public', 'roads_index.json');
const CHUNKS_DIR = path.join(PROJECT_ROOT, 'public', 'local_roads');
const INDEX_OUTPUT = path.join(PROJECT_ROOT, 'public', 'local_roads_index.json');

const SIMPLIFY_TOLERANCE = 0.0008;
const CHUNK_KM = 2.5;
const MIN_SEGMENT_KM = 0.3;
const GRID_STEP = 0.1;
const TARGET_FCLASSES = new Set(['motorway', 'trunk', 'primary', 'secondary', 'tertiary']);
const PLACE_TYPES = new Set(['city', 'town', 'village', 'hamlet', 'national_capital']);
const PLACE_PREFIX = {
  city: 'м.',
  town: 'м.',
  village: 'с.',
  hamlet: 'с.',
  national_capital: 'м.',
};
const DEFAULT_RATING = { M: 4.2, H: 3.6, P: 3.0, T: 3.0, S: 2.8, L: 2.8 };
const CLASS_TO_CYRILLIC = { M: 'М', H: 'Н', P: 'Р', T: 'Т' };
const NUMBERED_CLASSES = new Set(['M', 'H', 'P', 'T']);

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

function lineLengthKm(coords) {
  let total = 0;
  for (let index = 1; index < coords.length; index += 1) {
    total += haversineKm(coords[index - 1], coords[index]);
  }
  return total;
}

/** Точка рівно посередині лінії за довжиною (для назви та прив'язки до чанку). */
function midpointAlongCoords(coords) {
  const total = lineLengthKm(coords);
  if (!Number.isFinite(total) || total <= 0) return coords[0];
  const half = total / 2;
  let passed = 0;
  for (let index = 1; index < coords.length; index += 1) {
    const a = coords[index - 1];
    const b = coords[index];
    const segment = haversineKm(a, b);
    if (passed + segment >= half && segment > 0) {
      const ratio = (half - passed) / segment;
      return [a[0] + (b[0] - a[0]) * ratio, a[1] + (b[1] - a[1]) * ratio];
    }
    passed += segment;
  }
  return coords[coords.length - 1];
}

function chunkKeyForPoint(lng, lat) {
  return `${Math.floor(lat)}_${Math.floor(lng)}`;
}

function chunkFileName(key) {
  return `chunk_${key}.json`;
}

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

/** Виправляє типове для shapefile читання DBF: UTF-8 байти, прочитані як latin1. */
function decodeDbfText(value) {
  if (typeof value !== 'string') return '';
  const cleaned = value.replace(/\0/g, '').trim();
  if (!cleaned) return '';
  if (!/[\u0080-\u00ff]/.test(cleaned)) return cleaned;
  const decoded = Buffer.from(cleaned, 'latin1').toString('utf8');
  return decoded.includes('\ufffd') ? cleaned : decoded;
}

function normalizeRefToken(token) {
  const cleaned = token.trim().toUpperCase().replace(/\s+/g, '');
  const match = cleaned.match(/^([MHPТMНРT]|М|Н|Р|Т)[-–—]?([0-9].*)$/u);
  if (!match) return null;

  const letterMap = { M: 'M', М: 'M', H: 'H', Н: 'H', P: 'P', Р: 'P', T: 'T', Т: 'T' };
  const roadClass = letterMap[match[1]];
  if (!roadClass) return null;

  let rest = match[2].replace(/^[-–—]+/, '');
  if (!/^[0-9A-Za-zА-Яа-яІіЇїЄєҐґ-]+$/u.test(rest)) return null;
  if (/^\d+$/.test(rest)) rest = rest.padStart(2, '0');

  return { ref: `${CLASS_TO_CYRILLIC[roadClass]}-${rest}`, roadClass };
}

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

function buildPlacesIndex(placeFeatures) {
  const places = [];
  const grid = new Map();

  for (const feature of placeFeatures) {
    const type = feature.fclass;
    if (!PLACE_TYPES.has(type)) continue;

    const rawName = decodeDbfText(feature.name);
    if (!rawName) continue;

    const lng = feature.lng;
    const lat = feature.lat;
    if (!Number.isFinite(lng) || !Number.isFinite(lat)) continue;

    const index = places.length;
    places.push({
      label: `${PLACE_PREFIX[type]} ${rawName}`,
      lng,
      lat,
    });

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

    for (let radius = 0; radius <= 8; radius += 1) {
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
      if (bestIndex >= 0 && radius * GRID_STEP * 111 <= bestDistance) break;
    }

    if (bestIndex >= 0) return places[bestIndex].label;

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

function readJsonFile(filePath, label) {
  if (!fs.existsSync(filePath)) throw new Error(`Не знайдено ${label}: ${filePath}`);
  const parsed = JSON.parse(fs.readFileSync(filePath, 'utf8'));
  if (parsed?.type !== 'FeatureCollection' || !Array.isArray(parsed.features)) {
    throw new Error(`${label} не є GeoJSON FeatureCollection`);
  }
  return parsed;
}

function maxNumericId(features, prefix) {
  let max = 0;
  const pattern = new RegExp(`^${prefix}-(\\d+)$`);
  for (const feature of features) {
    const id = String(feature?.properties?.id ?? feature?.id ?? '');
    const match = id.match(pattern);
    if (match) max = Math.max(max, Number(match[1]));
  }
  return max;
}

async function readPlaces() {
  for (const file of [PLACES_SHP, PLACES_DBF]) {
    if (!fs.existsSync(file)) throw new Error(`Не знайдено ${file}`);
  }
  const reader = await shapefile.open(PLACES_SHP, PLACES_DBF, { encoding: 'utf-8' });
  const rows = [];
  while (true) {
    const result = await reader.read();
    if (result.done) break;
    const feature = result.value;
    const coords = feature?.geometry?.coordinates;
    if (feature?.geometry?.type !== 'Point' || !Array.isArray(coords)) continue;
    const props = feature.properties ?? {};
    rows.push({
      fclass: props.fclass,
      name: props.name,
      lng: Number(coords[0]),
      lat: Number(coords[1]),
    });
  }
  return rows;
}

/**
 * Читає shapefile доріг і збирає лише нові S/L-дороги. Номерні M/H/P/T
 * (усі 682 траси) зберігаємо з поточного roads.geojson без змін, тому нові
 * дублікати з тими самими офіційними номерами пропускаємо.
 */
async function readRoadWays(existingRefs) {
  for (const file of [ROADS_SHP, ROADS_DBF]) {
    if (!fs.existsSync(file)) throw new Error(`Не знайдено ${file}`);
  }
  const reader = await shapefile.open(ROADS_SHP, ROADS_DBF, { encoding: 'utf-8' });
  const edgesS = [];
  const edgesL = [];
  const stats = {
    total: 0,
    skippedClass: 0,
    skippedNumbered: 0,
    skippedGeometry: 0,
    secondaryWays: 0,
    tertiaryWays: 0,
  };

  while (true) {
    const result = await reader.read();
    if (result.done) break;
    const feature = result.value;
    stats.total += 1;

    const props = feature?.properties ?? {};
    const fclass = typeof props.fclass === 'string' ? props.fclass : '';
    if (!TARGET_FCLASSES.has(fclass)) {
      stats.skippedClass += 1;
      continue;
    }

    const geometry = feature?.geometry;
    if (
      geometry?.type !== 'LineString' ||
      !Array.isArray(geometry.coordinates) ||
      geometry.coordinates.length < 2
    ) {
      stats.skippedGeometry += 1;
      continue;
    }

    const rawRef = decodeDbfText(props.ref);
    const normalized = extractUkrainianRef(rawRef);
    if (normalized && existingRefs.has(normalized.ref)) {
      // Уже є в основному файлі як одна з 682 номерних трас.
      stats.skippedNumbered += 1;
      continue;
    }

    if (fclass !== 'secondary' && fclass !== 'tertiary') {
      // motorway/trunk/primary без відомого номера не є S/L.
      stats.skippedNumbered += 1;
      continue;
    }

    const coords = cleanCoords(geometry.coordinates);
    if (coords.length < 2) {
      stats.skippedGeometry += 1;
      continue;
    }

    const edge = coords;
    if (fclass === 'secondary') {
      edgesS.push(edge);
      stats.secondaryWays += 1;
    } else {
      edgesL.push(edge);
      stats.tertiaryWays += 1;
    }
  }

  return { edgesS, edgesL, stats };
}

function endpointKey(coord) {
  return `${Math.round(coord[0] * 1e5)}:${Math.round(coord[1] * 1e5)}`;
}

/**
 * Склеює окремі OSM-way в довгі безперервні ланцюги за спільними кінцями,
 * щоб 2.5-кілометрові сегменти виходили рівномірними, а не по 200–800 м.
 * Кожне ребро використовується рівно один раз.
 */
function buildTrails(edges) {
  if (edges.length === 0) return [];
  const adjacency = new Map();
  const starts = new Array(edges.length);
  const ends = new Array(edges.length);
  const used = new Uint8Array(edges.length);

  function addAdjacency(key, edgeIndex) {
    const list = adjacency.get(key);
    if (list) list.push(edgeIndex);
    else adjacency.set(key, [edgeIndex]);
  }

  for (let index = 0; index < edges.length; index += 1) {
    const coords = edges[index];
    starts[index] = endpointKey(coords[0]);
    ends[index] = endpointKey(coords[coords.length - 1]);
    addAdjacency(starts[index], index);
    if (ends[index] !== starts[index]) addAdjacency(ends[index], index);
  }

  function takeUnusedAt(nodeKey) {
    const list = adjacency.get(nodeKey);
    if (!list) return -1;
    for (let i = list.length - 1; i >= 0; i -= 1) {
      const edgeIndex = list[i];
      if (!used[edgeIndex]) {
        list.splice(i, 1);
        used[edgeIndex] = 1;
        return edgeIndex;
      }
    }
    return -1;
  }

  const trails = [];
  for (let seed = 0; seed < edges.length; seed += 1) {
    if (used[seed]) continue;

    used[seed] = 1;
    const seedCoords = edges[seed];
    let trail = seedCoords.slice();
    let startNode = starts[seed];
    let endNode = ends[seed];

    // Продовжуємо вперед від кінця.
    while (true) {
      const nextIndex = takeUnusedAt(endNode);
      if (nextIndex < 0) break;
      const nextCoords =
        starts[nextIndex] === endNode ? edges[nextIndex] : edges[nextIndex].slice().reverse();
      trail = trail.concat(nextCoords.slice(1));
      endNode = starts[nextIndex] === endNode ? ends[nextIndex] : starts[nextIndex];
    }

    // І назад від початку, щоб ланцюг ріс в обидва боки.
    while (true) {
      const prevIndex = takeUnusedAt(startNode);
      if (prevIndex < 0) break;
      const prevCoords =
        ends[prevIndex] === startNode ? edges[prevIndex] : edges[prevIndex].slice().reverse();
      trail = prevCoords.slice(0, -1).concat(trail);
      startNode = ends[prevIndex] === startNode ? starts[prevIndex] : ends[prevIndex];
    }

    trails.push(trail);
  }

  return trails;
}

function makeSegmentFeature({ id, roadClass, coordinates, nearestPlace }) {
  const midpoint = midpointAlongCoords(coordinates);
  const placeLabel = nearestPlace(midpoint[0], midpoint[1]) ?? 'населеного пункту';
  return {
    type: 'Feature',
    id,
    properties: {
      id,
      ref: '',
      name: `Ділянка біля ${placeLabel}`,
      region: 'Україна',
      roadClass,
      rating: DEFAULT_RATING[roadClass],
      ratingsCount: 0,
      reportsCount: 0,
    },
    geometry: { type: 'LineString', coordinates },
    // Не серіалізується у файл: використовується лише для прив'язки до чанку.
    __midpoint: midpoint,
  };
}

function chunkTrail(trail) {
  let simplifiedCoords;
  try {
    const simplified = turf.simplify(turf.lineString(trail), {
      tolerance: SIMPLIFY_TOLERANCE,
      highQuality: true,
      mutate: false,
    });
    simplifiedCoords = cleanCoords(simplified?.geometry?.coordinates ?? []);
  } catch {
    simplifiedCoords = cleanCoords(trail);
  }
  if (simplifiedCoords.length < 2) simplifiedCoords = cleanCoords(trail);
  if (simplifiedCoords.length < 2) return [];

  const line = turf.lineString(simplifiedCoords);
  const totalKm = lineLengthKm(simplifiedCoords);
  let rawChunks;
  if (totalKm > CHUNK_KM) {
    const collection = turf.lineChunk(line, CHUNK_KM, { units: 'kilometers', strip: true });
    rawChunks = collection.features.map((chunk) => chunk.geometry.coordinates);
  } else {
    rawChunks = [simplifiedCoords];
  }

  const chunks = [];
  for (const rawCoords of rawChunks) {
    const coords = cleanCoords(rawCoords);
    if (coords.length < 2) continue;
    const lengthKm = lineLengthKm(coords);
    if (!Number.isFinite(lengthKm) || lengthKm < MIN_SEGMENT_KM) continue;
    chunks.push(coords);
  }
  return chunks;
}

function stripInternal(feature) {
  const clean = { ...feature };
  delete clean.__midpoint;
  return clean;
}

function compareIds(a, b) {
  const matchA = String(a.properties?.id ?? '').match(/^([a-z]+)-(\d+)$/);
  const matchB = String(b.properties?.id ?? '').match(/^([a-z]+)-(\d+)$/);
  if (matchA && matchB && matchA[1] === matchB[1]) {
    return Number(matchA[2]) - Number(matchB[2]);
  }
  return String(a.properties?.id ?? '').localeCompare(String(b.properties?.id ?? ''), 'uk', {
    numeric: true,
  });
}

async function main() {
  const startedAt = Date.now();
  const current = readJsonFile(MAIN_OUTPUT, 'поточний public/roads.geojson');

  // 1. Зберігаємо всі наявні сегменти: номерні M/H/P/T, обласні S і L.
  const existingNumbered = current.features.filter((feature) =>
    NUMBERED_CLASSES.has(String(feature?.properties?.roadClass ?? '').toUpperCase()),
  );
  const existingRefs = new Set(
    existingNumbered
      .map((feature) => String(feature?.properties?.ref ?? '').trim())
      .filter(Boolean),
  );
  if (existingRefs.size !== 682) {
    console.warn(
      `Увага: у поточному roads.geojson ${existingRefs.size} унікальних номерів M/H/P/T (очікувалось 682).`,
    );
  }

  const existingMain = current.features.filter((feature) => {
    const roadClass = String(feature?.properties?.roadClass ?? '').toUpperCase();
    return roadClass !== 'L';
  });
  const existingLocalL = current.features.filter(
    (feature) => String(feature?.properties?.roadClass ?? '').toUpperCase() === 'L',
  );

  // 2. Населені пункти для назв «Ділянка біля …» та просторовий індекс 0.1°.
  console.log('Читаю населені пункти з temp_osm/gis_osm_places_free_1...');
  const placeRows = await readPlaces();
  const { places, nearestPlace } = buildPlacesIndex(placeRows);
  console.log(
    `Індекс населених пунктів: ${places.length} (city/town/village/hamlet/national_capital із ${placeRows.length})`,
  );

  // 3. Читаємо дороги Geofabrik, лишаючи лише нові S/L.
  console.log('Читаю дороги з temp_osm/gis_osm_roads_free_1 (це може тривати 1–2 хв)...');
  const { edgesS, edgesL, stats: readStats } = await readRoadWays(existingRefs);
  console.log(
    `Прочитано записів: ${readStats.total.toLocaleString('uk-UA')}; ` +
      `нові S-way: ${edgesS.length.toLocaleString('uk-UA')}, L-way: ${edgesL.length.toLocaleString('uk-UA')}; ` +
      `пропущено (клас: ${readStats.skippedClass.toLocaleString('uk-UA')}, ` +
      `номерні/інші: ${readStats.skippedNumbered.toLocaleString('uk-UA')}, ` +
      `геометрія: ${readStats.skippedGeometry.toLocaleString('uk-UA')})`,
  );

  // 4. Склеюємо way у ланцюги та нарізаємо по 2.5 км, відкидаючи < 300 м.
  console.log('Склеюю OSM-way у ланцюги та нарізаю сегменти по 2.5 км...');
  const newSFeatures = [];
  let nextS = maxNumericId(current.features, 's');
  for (const trail of buildTrails(edgesS)) {
    for (const coords of chunkTrail(trail)) {
      nextS += 1;
      const feature = makeSegmentFeature({
        id: `s-${nextS}`,
        roadClass: 'S',
        coordinates: coords,
        nearestPlace,
      });
      newSFeatures.push(stripInternal(feature));
    }
  }

  const newLFeatures = [];
  let nextL = maxNumericId(current.features, 'l');
  for (const trail of buildTrails(edgesL)) {
    for (const coords of chunkTrail(trail)) {
      nextL += 1;
      const feature = makeSegmentFeature({
        id: `l-${nextL}`,
        roadClass: 'L',
        coordinates: coords,
        nearestPlace,
      });
      newLFeatures.push(feature);
    }
  }

  // 5. Основний roads.geojson: усі наявні M/H/P/T/S + нові обласні S.
  const mainFeatures = [...existingMain, ...newSFeatures];
  const mainCollection = { type: 'FeatureCollection', features: mainFeatures };
  const mainSerialized = JSON.stringify(mainCollection);
  fs.mkdirSync(path.dirname(MAIN_OUTPUT), { recursive: true });
  fs.writeFileSync(MAIN_OUTPUT, mainSerialized, 'utf8');

  // Легкий індекс основної мережі для каталогу /roads без передачі всіх
  // сегментів через серверний рендер і без завантаження 3.8 МБ GeoJSON.
  const mainIndexEntries = mainFeatures
    .map((feature) => ({
      id: feature.properties.id,
      ref: feature.properties.ref,
      name: feature.properties.name,
      roadClass: feature.properties.roadClass,
    }))
    .sort((a, b) => {
      if (a.ref && b.ref) {
        const classOrder = { M: 0, H: 1, P: 2, T: 3 };
        const classDiff = (classOrder[a.roadClass] ?? 4) - (classOrder[b.roadClass] ?? 4);
        if (classDiff !== 0) return classDiff;
        return a.ref.localeCompare(b.ref, 'uk', { numeric: true });
      }
      if (a.ref) return -1;
      if (b.ref) return 1;
      return (
        a.name.localeCompare(b.name, 'uk', { numeric: true }) ||
        a.id.localeCompare(b.id, 'uk', { numeric: true })
      );
    });
  const mainIndexSerialized = JSON.stringify(mainIndexEntries);
  fs.writeFileSync(MAIN_INDEX_OUTPUT, mainIndexSerialized, 'utf8');

  // 6. L-дороги: наявні + нові, розкладаємо по квадратах 1°×1° за серединою.
  const allLFeatures = [...existingLocalL, ...newLFeatures].sort(compareIds);
  const chunkMap = new Map();
  const indexEntries = [];

  for (const feature of allLFeatures) {
    const coords = feature?.geometry?.coordinates;
    if (!Array.isArray(coords) || coords.length < 2) continue;
    const midpoint = feature.__midpoint ?? midpointAlongCoords(coords);
    const key = chunkKeyForPoint(midpoint[0], midpoint[1]);
    const bucket = chunkMap.get(key);
    const cleanFeature = stripInternal(feature);
    if (bucket) bucket.push(cleanFeature);
    else chunkMap.set(key, [cleanFeature]);

    indexEntries.push({
      id: feature.properties.id,
      name: feature.properties.name,
      // Для пошуку й переходу на карту достатньо точності ~100 м.
      coords: [Math.round(midpoint[0] * 1e3) / 1e3, Math.round(midpoint[1] * 1e3) / 1e3],
    });
  }
  indexEntries.sort((a, b) => a.id.localeCompare(b.id, 'uk', { numeric: true }));

  fs.rmSync(CHUNKS_DIR, { recursive: true, force: true });
  fs.mkdirSync(CHUNKS_DIR, { recursive: true });
  let chunksBytes = 0;
  let minChunkBytes = Infinity;
  let maxChunkBytes = 0;
  for (const key of [...chunkMap.keys()].sort()) {
    const payload = JSON.stringify({
      type: 'FeatureCollection',
      features: chunkMap.get(key),
    });
    const bytes = Buffer.byteLength(payload, 'utf8');
    chunksBytes += bytes;
    minChunkBytes = Math.min(minChunkBytes, bytes);
    maxChunkBytes = Math.max(maxChunkBytes, bytes);
    fs.writeFileSync(path.join(CHUNKS_DIR, chunkFileName(key)), payload, 'utf8');
  }

  const indexSerialized = JSON.stringify(indexEntries);
  fs.writeFileSync(INDEX_OUTPUT, indexSerialized, 'utf8');

  // 7. Видаляємо тимчасові OSM-дані після успішного запису всіх файлів.
  if (process.env.KEEP_TEMP_OSM === '1') {
    console.log('KEEP_TEMP_OSM=1 — temp_osm/ залишено для налагодження.');
  } else {
    fs.rmSync(TEMP_DIR, { recursive: true, force: true });
    console.log('Видалено тимчасову теку temp_osm/.');
  }

  // 8. Повна статистика.
  const byClass = {};
  for (const feature of mainFeatures) {
    const cls = feature.properties?.roadClass ?? '?';
    byClass[cls] = (byClass[cls] ?? 0) + 1;
  }
  const toMb = (bytes) => (bytes / (1024 * 1024)).toFixed(2);
  const toKb = (bytes) => Math.round(bytes / 1024);
  const uniqueRefs = new Set(
    mainFeatures
      .filter((feature) => NUMBERED_CLASSES.has(feature.properties?.roadClass))
      .map((feature) => feature.properties.ref),
  );

  console.log('\n=== Підсумок генерації ===');
  console.log(`Унікальних номерних трас M/H/P/T: ${uniqueRefs.size}`);
  console.log(
    `Основний public/roads.geojson: ${mainFeatures.length.toLocaleString('uk-UA')} сегментів — ` +
      Object.entries(byClass)
        .map(([cls, count]) => `${cls}: ${count.toLocaleString('uk-UA')}`)
        .join(', '),
  );
  console.log(
    `  наявні збережено: ${existingMain.length.toLocaleString('uk-UA')}, нові S: ${newSFeatures.length.toLocaleString('uk-UA')}`,
  );
  console.log(`  розмір: ${toMb(Buffer.byteLength(mainSerialized, 'utf8'))} МБ`);
  console.log(
    `Індекс public/roads_index.json: ${mainIndexEntries.length.toLocaleString('uk-UA')} записів, ` +
      `${toMb(Buffer.byteLength(mainIndexSerialized, 'utf8'))} МБ`,
  );
  console.log(
    `L-дороги: ${allLFeatures.length.toLocaleString('uk-UA')} сегментів ` +
      `(наявні: ${existingLocalL.length.toLocaleString('uk-UA')}, нові: ${newLFeatures.length.toLocaleString('uk-UA')})`,
  );
  console.log(
    `Чанки public/local_roads: ${chunkMap.size} файлів, разом ${toMb(chunksBytes)} МБ ` +
      `(мін ${toKb(minChunkBytes)} КБ, середнє ${toKb(chunksBytes / chunkMap.size)} КБ, макс ${toKb(maxChunkBytes)} КБ)`,
  );
  console.log(
    `Індекс public/local_roads_index.json: ${indexEntries.length.toLocaleString('uk-UA')} записів, ` +
      `${toMb(Buffer.byteLength(indexSerialized, 'utf8'))} МБ`,
  );
  console.log(`Усього ділянок країни: ${(mainFeatures.length + allLFeatures.length).toLocaleString('uk-UA')}`);
  console.log(`Готово за ${((Date.now() - startedAt) / 1000).toFixed(1)} с.`);
}

if (require.main === module) {
  main().catch((error) => {
    console.error('Помилка побудови повної мережі доріг України:', error);
    process.exitCode = 1;
  });
}

module.exports = {
  SIMPLIFY_TOLERANCE,
  CHUNK_KM,
  MIN_SEGMENT_KM,
  chunkKeyForPoint,
  chunkFileName,
  extractUkrainianRef,
  buildTrails,
  decodeDbfText,
};
