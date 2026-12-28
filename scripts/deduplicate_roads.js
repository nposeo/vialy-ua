#!/usr/bin/env node
/* eslint-disable @typescript-eslint/no-require-imports -- локальний CLI-скрипт працює на Node.js CommonJS */
/**
 * Ревизія та очищення бази доріг України:
 *  1. Нормалізація ref трас (латиниця → кирилиця, єдині роздільники).
 *  2. Видалення дублів за id у roads.geojson, local_roads/*.json та індексах.
 *  3. Видалення геометричних дублів (накладань) за просторовою сіткою 0.05°
 *     з допуском 30 м за початком, кінцем і серединою лінії.
 *  4. Перегенерація public/roads_index.json і public/local_roads_index.json.
 *
 * Запуск: node scripts/deduplicate_roads.js
 */
const fs = require('node:fs');
const path = require('node:path');
const turf = require('@turf/turf');

const PROJECT_ROOT = path.resolve(__dirname, '..');
const PUBLIC_DIR = path.join(PROJECT_ROOT, 'public');
const MAIN_PATH = path.join(PUBLIC_DIR, 'roads.geojson');
const MAIN_INDEX_PATH = path.join(PUBLIC_DIR, 'roads_index.json');
const CHUNKS_DIR = path.join(PUBLIC_DIR, 'local_roads');
const LOCAL_INDEX_PATH = path.join(PUBLIC_DIR, 'local_roads_index.json');

const GRID_STEP_DEG = 0.05;
const TOLERANCE_METERS = 30;
const CLASS_ORDER = { M: 0, H: 1, P: 2, T: 3 };
const REF_LETTER_MAP = {
  M: 'М',
  H: 'Н',
  P: 'Р',
  T: 'Т',
  A: 'А',
  B: 'В',
  C: 'С',
  E: 'Е',
  I: 'І',
  K: 'К',
  O: 'О',
  X: 'Х',
};

function normalizeRef(raw) {
  if (typeof raw !== 'string') return '';
  let value = raw.trim();
  if (!value) return '';
  value = value.replace(/[\u2010-\u2015\u2212]/g, '-');
  value = value.replace(/\s+/g, '');
  value = value.toUpperCase();
  // Латинські літери в індексах трас → українська кирилиця.
  value = value.replace(/[A-Z]/g, (letter) => REF_LETTER_MAP[letter] ?? letter);
  value = value.replace(/-+/g, '-').replace(/^-|-$/g, '');
  // «Н08» / «Н 08» → «Н-08».
  value = value.replace(/^([МНРТ])(?=[0-9])/u, '$1-');
  return value;
}

function round3(value) {
  return Math.round(value * 1e3) / 1e3;
}

function computeGeometryInfo(feature) {
  const coords = feature?.geometry?.coordinates;
  if (!Array.isArray(coords) || coords.length < 2) return null;
  let mid;
  try {
    const lengthKm = turf.length(feature, { units: 'kilometers' });
    if (Number.isFinite(lengthKm) && lengthKm > 0) {
      mid = turf.along(feature, lengthKm / 2, { units: 'kilometers' }).geometry.coordinates;
    }
  } catch {
    // Для некоректної геометрії використаємо середню точку масиву.
  }
  if (!Array.isArray(mid) || !Number.isFinite(mid[0]) || !Number.isFinite(mid[1])) {
    mid = coords[Math.floor((coords.length - 1) / 2)];
  }
  if (!Array.isArray(mid) || !Number.isFinite(mid[0]) || !Number.isFinite(mid[1])) return null;
  return {
    start: coords[0],
    end: coords[coords.length - 1],
    mid,
    lngCell: Math.floor(mid[0] / GRID_STEP_DEG),
    latCell: Math.floor(mid[1] / GRID_STEP_DEG),
  };
}

function withinToleranceMeters(a, b) {
  if (!Array.isArray(a) || !Array.isArray(b)) return false;
  // Швидкий грубий префільтр: 0.001° ≈ 111 м, тобто понад 30 м.
  if (Math.abs(a[0] - b[0]) > 0.001 || Math.abs(a[1] - b[1]) > 0.001) return false;
  return turf.distance(a, b, { units: 'meters' }) <= TOLERANCE_METERS;
}

function geometriesMatch(a, b) {
  if (!withinToleranceMeters(a.mid, b.mid)) return false;
  if (
    withinToleranceMeters(a.start, b.start) &&
    withinToleranceMeters(a.end, b.end)
  ) {
    return true;
  }
  // Той самий відрізок у зворотному напрямку.
  return (
    withinToleranceMeters(a.start, b.end) &&
    withinToleranceMeters(a.end, b.start)
  );
}

function cellKey(latCell, lngCell) {
  return `${latCell}_${lngCell}`;
}

function addToGrid(grid, info, payload) {
  const key = cellKey(info.latCell, info.lngCell);
  const bucket = grid.get(key);
  if (bucket) bucket.push(payload);
  else grid.set(key, [payload]);
}

function findMatches(grid, info) {
  const matches = [];
  for (let dLat = -1; dLat <= 1; dLat += 1) {
    for (let dLng = -1; dLng <= 1; dLng += 1) {
      const bucket = grid.get(cellKey(info.latCell + dLat, info.lngCell + dLng));
      if (!bucket) continue;
      for (const entry of bucket) {
        if (geometriesMatch(info, entry.info)) matches.push(entry);
      }
    }
  }
  return matches;
}

function countDuplicateIds(entries) {
  const seen = new Set();
  let duplicates = 0;
  for (const entry of entries) {
    if (!entry || typeof entry.id !== 'string') continue;
    if (seen.has(entry.id)) duplicates += 1;
    else seen.add(entry.id);
  }
  return duplicates;
}

function sortMainIndex(entries) {
  return entries.sort((a, b) => {
    if (a.ref && b.ref) {
      const classDiff = (CLASS_ORDER[a.roadClass] ?? 4) - (CLASS_ORDER[b.roadClass] ?? 4);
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
}

function toMb(bytes) {
  return (bytes / (1024 * 1024)).toFixed(2);
}

function main() {
  const startedAt = Date.now();
  const mainRaw = fs.readFileSync(MAIN_PATH, 'utf8');
  const mainData = JSON.parse(mainRaw);
  if (!mainData || !Array.isArray(mainData.features)) {
    throw new Error('public/roads.geojson не містить FeatureCollection');
  }
  const originalMainCount = mainData.features.length;

  // ── 1. Основна мережа: нормалізація ref + дублі id ────────────────────
  const mainSeenIds = new Set();
  const mainIdDeduped = [];
  let idDuplicatesMain = 0;
  let refsNormalizedMain = 0;

  for (const feature of mainData.features) {
    if (!feature || !feature.properties) continue;
    const id = feature.properties.id;
    if (mainSeenIds.has(id)) {
      idDuplicatesMain += 1;
      continue;
    }
    mainSeenIds.add(id);
    const oldRef = typeof feature.properties.ref === 'string' ? feature.properties.ref : '';
    const newRef = normalizeRef(oldRef);
    if (newRef !== oldRef) {
      feature.properties.ref = newRef;
      refsNormalizedMain += 1;
    }
    mainIdDeduped.push(feature);
  }

  // ── 2. Геометричні дублі всередині public/roads.geojson ───────────────
  // Пріоритет у сегментів з офіційним ref; решта — у вихідному порядку.
  const mainItems = mainIdDeduped.map((feature, index) => ({
    feature,
    index,
    info: computeGeometryInfo(feature),
    hasRef: Boolean(normalizeRef(feature.properties.ref)),
  }));
  const mainCandidates = [...mainItems].sort(
    (a, b) => Number(b.hasRef) - Number(a.hasRef) || a.index - b.index,
  );

  const mainGrid = new Map();
  const keptMainIndexes = new Set();
  let mainGeometryDuplicates = 0;

  for (const item of mainCandidates) {
    if (!item.info) {
      keptMainIndexes.add(item.index);
      continue;
    }
    if (findMatches(mainGrid, item.info).length > 0) {
      mainGeometryDuplicates += 1;
      continue;
    }
    addToGrid(mainGrid, item.info, item);
    keptMainIndexes.add(item.index);
  }

  const mainFeatures = mainItems
    .filter((item) => keptMainIndexes.has(item.index))
    .map((item) => item.feature);

  mainData.features = mainFeatures;
  const mainSerialized = JSON.stringify(mainData);
  const mainChanged = mainSerialized !== mainRaw;
  if (mainChanged) fs.writeFileSync(MAIN_PATH, mainSerialized, 'utf8');

  // ── 3. Локальні чанки: id + геометричні дублі з основною мережею ──────
  const chunkFiles = fs.existsSync(CHUNKS_DIR)
    ? fs
        .readdirSync(CHUNKS_DIR)
        .filter((name) => name.endsWith('.json'))
        .sort()
    : [];
  const oldLocalIndexRaw = fs.existsSync(LOCAL_INDEX_PATH)
    ? fs.readFileSync(LOCAL_INDEX_PATH, 'utf8')
    : '[]';
  const oldLocalIndex = JSON.parse(oldLocalIndexRaw);
  const oldMainIndexRaw = fs.existsSync(MAIN_INDEX_PATH)
    ? fs.readFileSync(MAIN_INDEX_PATH, 'utf8')
    : '[]';
  const oldMainIndex = JSON.parse(oldMainIndexRaw);
  const indexIdDuplicates =
    (Array.isArray(oldLocalIndex) ? countDuplicateIds(oldLocalIndex) : 0) +
    (Array.isArray(oldMainIndex) ? countDuplicateIds(oldMainIndex) : 0);

  // Усі id основної мережі (навіть видалені як геометрічні дублі) вважаються
  // першими екземплярами — дубль із чанку з тим самим id відкидаємо.
  const seenChunkIds = new Set(mainSeenIds);
  const chunkGrid = new Map();
  const keptChunkRecords = [];
  let idDuplicatesChunks = 0;
  let refsNormalizedChunks = 0;
  let chunkMatchesMain = 0;
  let chunkInternalDuplicates = 0;
  let changedChunkFiles = 0;
  let chunksBytes = 0;

  for (const fileName of chunkFiles) {
    const filePath = path.join(CHUNKS_DIR, fileName);
    const raw = fs.readFileSync(filePath, 'utf8');
    const data = JSON.parse(raw);
    const sourceFeatures = Array.isArray(data.features) ? data.features : [];
    const keptFeatures = [];
    let refsChanged = false;

    for (const feature of sourceFeatures) {
      if (!feature || !feature.properties) continue;
      const oldRef = typeof feature.properties.ref === 'string' ? feature.properties.ref : '';
      const newRef = normalizeRef(oldRef);
      if (newRef !== oldRef) {
        feature.properties.ref = newRef;
        refsNormalizedChunks += 1;
        refsChanged = true;
      }
      const id = feature.properties.id;
      if (seenChunkIds.has(id)) {
        idDuplicatesChunks += 1;
        continue;
      }
      seenChunkIds.add(id);

      const info = computeGeometryInfo(feature);
      if (info) {
        const mainMatches = findMatches(mainGrid, info);
        if (mainMatches.length > 0) {
          chunkMatchesMain += 1;
          continue;
        }
        if (findMatches(chunkGrid, info).length > 0) {
          chunkInternalDuplicates += 1;
          continue;
        }
        addToGrid(chunkGrid, info, { feature, info });
        keptChunkRecords.push({ feature, info });
      } else {
        keptChunkRecords.push({ feature, info: null });
      }
      keptFeatures.push(feature);
    }

    data.features = keptFeatures;
    const serialized = JSON.stringify(data);
    chunksBytes += Buffer.byteLength(serialized, 'utf8');
    if (keptFeatures.length !== sourceFeatures.length || refsChanged || serialized !== raw) {
      fs.writeFileSync(filePath, serialized, 'utf8');
      changedChunkFiles += 1;
    }
  }

  const totalChunkFeatures = keptChunkRecords.length;
  const totalGeometryDuplicates =
    mainGeometryDuplicates + chunkMatchesMain + chunkInternalDuplicates;
  const totalIdDuplicates = idDuplicatesMain + idDuplicatesChunks;

  // ── 4. Синхронізація пошукових індексів ────────────────────────────────
  const mainIndexEntries = sortMainIndex(
    mainFeatures.map((feature) => ({
      id: feature.properties.id,
      ref: normalizeRef(feature.properties.ref),
      name: feature.properties.name,
      roadClass: feature.properties.roadClass,
    })),
  );
  const mainIndexSerialized = JSON.stringify(mainIndexEntries);
  if (mainIndexSerialized !== oldMainIndexRaw) {
    fs.writeFileSync(MAIN_INDEX_PATH, mainIndexSerialized, 'utf8');
  }

  const localIndexEntries = keptChunkRecords
    .map(({ feature, info }) => {
      const coords = feature?.geometry?.coordinates;
      const midpoint = info?.mid ?? coords?.[0] ?? [0, 0];
      return {
        id: feature.properties.id,
        name: feature.properties.name,
        coords: [round3(midpoint[0]), round3(midpoint[1])],
      };
    })
    .sort((a, b) => a.id.localeCompare(b.id, 'uk', { numeric: true }));
  const localIndexSerialized = JSON.stringify(localIndexEntries);
  if (localIndexSerialized !== oldLocalIndexRaw) {
    fs.writeFileSync(LOCAL_INDEX_PATH, localIndexSerialized, 'utf8');
  }

  // ── 5. Підсумкова статистика ───────────────────────────────────────────
  const uniqueRefs = new Set(
    mainFeatures
      .map((feature) => feature.properties.ref)
      .filter((ref) => typeof ref === 'string' && ref.length > 0),
  );
  const byClass = {};
  for (const feature of mainFeatures) {
    const cls = feature.properties.roadClass ?? '?';
    byClass[cls] = (byClass[cls] ?? 0) + 1;
  }

  console.log('=== Звіт дедуплікації та нормалізації доріг ===');
  console.log(`Нормалізовано ref: ${refsNormalizedMain + refsNormalizedChunks} (основна: ${refsNormalizedMain}, чанки: ${refsNormalizedChunks})`);
  console.log(
    `Дублів id видалено: ${totalIdDuplicates} (основна: ${idDuplicatesMain}, чанки: ${idDuplicatesChunks}); ` +
      `у старих індексах виявлено дублів id: ${indexIdDuplicates}`,
  );
  console.log(
    `Геометричних накладань видалено: ${totalGeometryDuplicates} ` +
      `(усередині roads.geojson: ${mainGeometryDuplicates}, ` +
      `L-чанки ↔ основна мережа: ${chunkMatchesMain}, ` +
      `усередині чанків: ${chunkInternalDuplicates})`,
  );
  console.log(
    `public/roads.geojson: ${mainFeatures.length} сегментів ` +
      `(було ${originalMainCount}) — ` +
      Object.entries(byClass)
        .map(([cls, count]) => `${cls}: ${count}`)
        .join(', '),
  );
  console.log(`  розмір public/roads.geojson: ${toMb(Buffer.byteLength(mainSerialized, 'utf8'))} МБ`);
  console.log(
    `L-чанки: ${totalChunkFeatures} сегментів у ${chunkFiles.length} файлах ` +
      `(оновлено файлів: ${changedChunkFiles}), ${toMb(chunksBytes)} МБ`,
  );
  console.log(`Унікальних трас із ref: ${uniqueRefs.size}`);
  console.log(
    `Чистих сегментів разом: ${mainFeatures.length + totalChunkFeatures} ` +
      `(основна ${mainFeatures.length} + локальні ${totalChunkFeatures})`,
  );
  console.log(
    `public/roads_index.json: ${mainIndexEntries.length} записів, ` +
      `${toMb(Buffer.byteLength(mainIndexSerialized, 'utf8'))} МБ`,
  );
  console.log(
    `public/local_roads_index.json: ${localIndexEntries.length} записів, ` +
      `${toMb(Buffer.byteLength(localIndexSerialized, 'utf8'))} МБ`,
  );
  console.log(`Готово за ${((Date.now() - startedAt) / 1000).toFixed(1)} с.`);
}

if (require.main === module) {
  try {
    main();
  } catch (error) {
    console.error('Помилка дедуплікації доріг:', error);
    process.exitCode = 1;
  }
}

module.exports = { normalizeRef };
