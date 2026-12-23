#!/usr/bin/env node
/* eslint-disable @typescript-eslint/no-require-imports -- локальний CLI-скрипт працює на Node.js CommonJS */
/**
 * Підготовка та стиснення мережі автомобільних доріг України.
 *
 * Вхід:  raw_ua_roads.geojson (у корені проєкту або в public/)
 * Вихід: public/roads.geojson (компактний GeoJSON для MapLibre)
 *
 * Запуск: node scripts/process_roads.js
 */
const fs = require('node:fs');
const path = require('node:path');
const turf = require('@turf/turf');

const PROJECT_ROOT = path.resolve(__dirname, '..');
const INPUT_CANDIDATES = [
  process.argv[2],
  path.join(PROJECT_ROOT, 'raw_ua_roads.geojson'),
  path.join(PROJECT_ROOT, 'public', 'raw_ua_roads.geojson'),
].filter(Boolean);
const OUTPUT_PATH = process.argv[3]
  ? path.resolve(process.argv[3])
  : path.join(PROJECT_ROOT, 'public', 'roads.geojson');

/** Толерантність спрощення геометрії в градусах (~80 м). */
const SIMPLIFY_TOLERANCE = 0.0008;
/** Цільова довжина об'єднаного сегмента, км. */
const MIN_CHUNK_KM = 7;
const TARGET_CHUNK_KM = 10;
const MAX_CHUNK_KM = 15;
/** Надто короткі залишки не варті окремої фічі. */
const MIN_KEPT_KM = 0.8;

const DEFAULT_RATING = { M: 4.2, H: 3.6, P: 2.8, T: 2.8 };
const CLASS_TO_CYRILLIC = { M: 'М', H: 'Н', P: 'Р', T: 'Т' };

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
  for (let i = 1; i < coords.length; i += 1) total += haversineKm(coords[i - 1], coords[i]);
  return total;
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
  // Дозволяємо лише цифри, дефіси та латинські/кириличні літери в підіндексі.
  if (!/^[0-9A-Za-zА-Яа-яІіЇїЄєҐґ-]+$/u.test(rest)) return null;

  const ref = `${CLASS_TO_CYRILLIC[roadClass]}-${rest}`;
  return { ref, roadClass };
}

/** Витягує перший український індекс із ref (у т.ч. складеного «М-17;О-221702»). */
function extractUkrainianRef(rawRef) {
  if (typeof rawRef !== 'string') return null;
  const tokens = rawRef.split(/[;,]|\s+\/\s+/).map((part) => part.trim()).filter(Boolean);
  for (const token of tokens) {
    const normalized = normalizeRefToken(token);
    if (normalized) return normalized;
  }
  return null;
}

function roundCoord(coord) {
  return [Math.round(coord[0] * 1e5) / 1e5, Math.round(coord[1] * 1e5) / 1e5];
}

function endpointKey(coord) {
  return `${coord[0].toFixed(6)},${coord[1].toFixed(6)}`;
}

function mostFrequentName(entries) {
  const counts = new Map();
  for (const name of entries) {
    if (!name) continue;
    counts.set(name, (counts.get(name) ?? 0) + 1);
  }
  let best = '';
  let bestCount = 0;
  for (const [name, count] of counts) {
    if (count > bestCount) {
      best = name;
      bestCount = count;
    }
  }
  return best;
}

function unitVector(from, to) {
  const dx = to[0] - from[0];
  const dy = to[1] - from[1];
  const length = Math.hypot(dx, dy);
  if (length === 0) return [0, 0];
  return [dx / length, dy / length];
}

function segmentOutgoing(segment, nodeKey) {
  const coords = segment.coords;
  return segment.startKey === nodeKey
    ? unitVector(coords[0], coords[1])
    : unitVector(coords[coords.length - 1], coords[coords.length - 2]);
}

function orientFrom(segment, nodeKey) {
  return segment.startKey === nodeKey ? segment.coords : [...segment.coords].reverse();
}

/**
 * Склеює суміжні відрізки одного ref у довгі ланцюги: продовжуємо лінію
 * через вузли, обираючи найпряміше відгалуження (як на навігаційній карті).
 */
function buildChains(segments) {
  const nodes = new Map();
  segments.forEach((segment, index) => {
    const startKey = endpointKey(segment.coords[0]);
    const endKey = endpointKey(segment.coords[segment.coords.length - 1]);
    segment.startKey = startKey;
    segment.endKey = endKey;
    if (!nodes.has(startKey)) nodes.set(startKey, []);
    if (!nodes.has(endKey)) nodes.set(endKey, []);
    nodes.get(startKey).push({ index, end: 0 });
    nodes.get(endKey).push({ index, end: 1 });
  });

  // Спочатку починаємо з тупиків (ступінь 1), щоб ланцюги були максимально довгими.
  const orderedStarts = [];
  for (const links of nodes.values()) {
    if (links.length === 1) orderedStarts.push(links[0].index);
  }
  for (let i = 0; i < segments.length; i += 1) orderedStarts.push(i);

  const used = new Uint8Array(segments.length);
  const chains = [];

  function pickNext(nodeKey, incoming, excludeIndex) {
    const links = nodes.get(nodeKey) ?? [];
    let best = null;
    let bestScore = -Infinity;
    for (const link of links) {
      if (used[link.index] || link.index === excludeIndex) continue;
      const candidate = segments[link.index];
      const outgoing = segmentOutgoing(candidate, nodeKey);
      const score = incoming[0] * outgoing[0] + incoming[1] * outgoing[1];
      if (score > bestScore) {
        bestScore = score;
        best = link;
      }
    }
    return best;
  }

  function extendForward(startIndex, startKey) {
    const chainCoords = [];
    const chainNames = [];
    let currentKey = startKey;
    let incoming = null;
    let excludeIndex = -1;

    for (;;) {
      const link = pickNext(currentKey, incoming ?? [0, 0], excludeIndex);
      if (!link) break;

      const segment = segments[link.index];
      used[link.index] = 1;
      const oriented = orientFrom(segment, currentKey);
      if (chainCoords.length === 0) chainCoords.push(...oriented);
      else chainCoords.push(...oriented.slice(1));
      if (segment.name) chainNames.push(segment.name);

      incoming = unitVector(oriented[oriented.length - 2], oriented[oriented.length - 1]);
      currentKey = link.end === 0 ? segment.endKey : segment.startKey;
      excludeIndex = link.index;
      if (chainCoords.length > 0 && segment.startKey === segment.endKey) break;
    }

    return { coords: chainCoords, names: chainNames };
  }

  for (const startIndex of orderedStarts) {
    if (used[startIndex]) continue;
    const segment = segments[startIndex];

    // Починаємо з кінця, який є тупиком (якщо такий є), інакше — з початку.
    let startKey = segment.startKey;
    if (
      (nodes.get(segment.startKey)?.length ?? 0) > 1 &&
      (nodes.get(segment.endKey)?.length ?? 0) === 1
    ) {
      startKey = segment.endKey;
    }

    const chain = extendForward(startIndex, startKey);
    if (chain.coords.length >= 2) {
      chains.push({ coords: chain.coords, name: mostFrequentName(chain.names) });
    }
  }

  return chains;
}

/** Розбиває довгий ланцюг на сегменти 5–15 км (ціль ~10 км). */
function splitChainIntoChunks(chain) {
  const coords = chain.coords;
  if (coords.length < 2) return [];

  const chunks = [];
  let chunkStart = 0;
  let chunkKm = 0;

  for (let i = 1; i < coords.length; i += 1) {
    const step = haversineKm(coords[i - 1], coords[i]);
    if (chunkKm > 0 && chunkKm + step > MAX_CHUNK_KM) {
      if (chunkKm >= MIN_CHUNK_KM) {
        chunks.push({ coords: coords.slice(chunkStart, i), name: chain.name });
        chunkStart = i - 1;
        chunkKm = step;
        continue;
      }
    }
    chunkKm += step;
    if (chunkKm >= TARGET_CHUNK_KM) {
      chunks.push({ coords: coords.slice(chunkStart, i + 1), name: chain.name });
      chunkStart = i;
      chunkKm = 0;
    }
  }

  if (chunkStart < coords.length - 1) {
    const tail = coords.slice(chunkStart);
    const tailKm = lineLengthKm(tail);
    if (tailKm >= MIN_KEPT_KM) {
      const last = chunks[chunks.length - 1];
      if (
        last &&
        tailKm < MIN_CHUNK_KM &&
        lineLengthKm(last.coords) + tailKm <= MAX_CHUNK_KM
      ) {
        last.coords = [...last.coords, ...tail.slice(1)];
      } else {
        chunks.push({ coords: tail, name: chain.name });
      }
    }
  }

  return chunks;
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

function findInputPath() {
  for (const candidate of INPUT_CANDIDATES) {
    if (fs.existsSync(candidate)) return candidate;
  }
  throw new Error(
    `Не знайдено вхідний файл raw_ua_roads.geojson. Перевірено: ${INPUT_CANDIDATES.join(', ')}`,
  );
}

function main() {
  const inputPath = findInputPath();
  const startedAt = Date.now();
  console.log(`Читаю ${inputPath}...`);
  const raw = JSON.parse(fs.readFileSync(inputPath, 'utf8'));
  if (raw?.type !== 'FeatureCollection' || !Array.isArray(raw.features)) {
    throw new Error('Вхідний файл не є GeoJSON FeatureCollection');
  }

  const groups = new Map();
  let totalFeatures = 0;
  let skippedRef = 0;
  let skippedGeometry = 0;

  for (const feature of raw.features) {
    totalFeatures += 1;
    const coords = feature?.geometry?.coordinates;
    if (
      feature?.geometry?.type !== 'LineString' ||
      !Array.isArray(coords) ||
      coords.length < 2
    ) {
      skippedGeometry += 1;
      continue;
    }

    const normalized = extractUkrainianRef(feature.properties?.ref);
    if (!normalized) {
      skippedRef += 1;
      continue;
    }

    const cleanCoords = [];
    for (const coord of coords) {
      if (!Array.isArray(coord) || coord.length < 2) continue;
      const lng = Number(coord[0]);
      const lat = Number(coord[1]);
      if (!Number.isFinite(lng) || !Number.isFinite(lat)) continue;
      const last = cleanCoords[cleanCoords.length - 1];
      if (last && last[0] === lng && last[1] === lat) continue;
      cleanCoords.push([lng, lat]);
    }
    if (cleanCoords.length < 2) {
      skippedGeometry += 1;
      continue;
    }

    const props = feature.properties ?? {};
    const name =
      [props['name:uk'], props.name]
        .map((value) => (typeof value === 'string' ? value.trim() : ''))
        .find(Boolean) ?? '';

    const key = normalized.ref;
    if (!groups.has(key)) groups.set(key, { roadClass: normalized.roadClass, segments: [] });
    groups.get(key).segments.push({ coords: cleanCoords, name });
  }

  console.log(
    `Відфільтровано: ${totalFeatures} фіч → ${groups.size} унікальних трас ` +
      `(пропущено без індексу: ${skippedRef}, без геометрії: ${skippedGeometry})`,
  );

  const counters = new Map();
  const features = [];

  for (const [ref, group] of groups) {
    const chains = buildChains(group.segments);
    const chunks = chains.flatMap(splitChainIntoChunks);
    const baseId = transliterateRef(ref);

    for (const chunk of chunks) {
      const simplified = turf.simplify(turf.lineString(chunk.coords), {
        tolerance: SIMPLIFY_TOLERANCE,
        highQuality: true,
        mutate: false,
      });
      const simplifiedCoords = simplified.geometry.coordinates;
      if (!Array.isArray(simplifiedCoords) || simplifiedCoords.length < 2) continue;

      const coords = simplifiedCoords.map(roundCoord);
      // Прибираємо дублікати, що можуть з'явитися після округлення.
      const deduped = [];
      for (const coord of coords) {
        const last = deduped[deduped.length - 1];
        if (last && last[0] === coord[0] && last[1] === coord[1]) continue;
        deduped.push(coord);
      }
      if (deduped.length < 2) continue;

      const nextIndex = (counters.get(baseId) ?? 0) + 1;
      counters.set(baseId, nextIndex);
      const id = `${baseId}-${nextIndex}`;
      const roadClass = group.roadClass;
      const name = chunk.name || `Автошлях ${ref}`;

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
        geometry: { type: 'LineString', coordinates: deduped },
      });
    }
  }

  const collection = { type: 'FeatureCollection', features };
  const serialized = JSON.stringify(collection);
  fs.mkdirSync(path.dirname(OUTPUT_PATH), { recursive: true });
  fs.writeFileSync(OUTPUT_PATH, serialized, 'utf8');

  const byClass = {};
  for (const feature of features) {
    const cls = feature.properties.roadClass;
    byClass[cls] = (byClass[cls] ?? 0) + 1;
  }
  const sizeMb = Buffer.byteLength(serialized, 'utf8') / (1024 * 1024);
  console.log(
    `Готово: ${features.length} сегментів (${Object.entries(byClass)
      .map(([k, v]) => `${k}: ${v}`)
      .join(', ')}), ${sizeMb.toFixed(2)} МБ → ${OUTPUT_PATH} ` +
      `за ${((Date.now() - startedAt) / 1000).toFixed(1)} с`,
  );
}

try {
  main();
} catch (error) {
  console.error('Помилка обробки доріг:', error);
  process.exitCode = 1;
}
