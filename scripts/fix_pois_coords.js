#!/usr/bin/env node
/* eslint-disable @typescript-eslint/no-require-imports -- локальний CLI-скрипт працює на Node.js CommonJS */
/**
 * Одноразове виправлення координат у public/pois.geojson:
 *  - якщо lat/lon переставлені (lon > 42 і lat < 41) — міняє місцями;
 *  - точки, що виходять за межі України (lon 22..40.5, lat 44..52.5), видаляє.
 *
 * Запуск: node scripts/fix_pois_coords.js [шлях до pois.geojson]
 */
const fs = require('node:fs');
const path = require('node:path');

const PROJECT_ROOT = path.resolve(__dirname, '..');
const TARGET_PATH = path.resolve(
  process.argv[2] || path.join(PROJECT_ROOT, 'public', 'pois.geojson'),
);

const UKRAINE_BOUNDS = {
  minLon: 22,
  maxLon: 40.5,
  minLat: 44,
  maxLat: 52.5,
};

function roundCoord(value) {
  const numeric = Number(value);
  return Number.isFinite(numeric) ? Math.round(numeric * 1e6) / 1e6 : null;
}

function main() {
  const data = JSON.parse(fs.readFileSync(TARGET_PATH, 'utf8'));
  if (data?.type !== 'FeatureCollection' || !Array.isArray(data.features)) {
    throw new Error(`${TARGET_PATH} не є GeoJSON FeatureCollection`);
  }

  let total = 0;
  let swapped = 0;
  let removed = 0;
  const features = [];

  for (const feature of data.features) {
    const geometry = feature?.geometry;
    if (
      geometry?.type !== 'Point' ||
      !Array.isArray(geometry.coordinates) ||
      geometry.coordinates.length < 2
    ) {
      removed += 1;
      continue;
    }

    let lon = roundCoord(geometry.coordinates[0]);
    let lat = roundCoord(geometry.coordinates[1]);
    if (lon === null || lat === null) {
      removed += 1;
      continue;
    }

    if (lon > 42 && lat < 41) {
      [lon, lat] = [lat, lon];
      swapped += 1;
    }

    if (
      lon < UKRAINE_BOUNDS.minLon ||
      lon > UKRAINE_BOUNDS.maxLon ||
      lat < UKRAINE_BOUNDS.minLat ||
      lat > UKRAINE_BOUNDS.maxLat
    ) {
      removed += 1;
      continue;
    }

    feature.geometry.coordinates = [lon, lat];
    features.push(feature);
    total += 1;
  }

  data.features = features;
  fs.writeFileSync(TARGET_PATH, JSON.stringify(data), 'utf8');

  console.log(
    `Перевірено ${TARGET_PATH}: залишено ${total}, виправлено переставлених: ${swapped}, ` +
      `видалено поза Україною/невалідних: ${removed}`,
  );
}

try {
  main();
} catch (error) {
  console.error('Помилка виправлення координат POI:', error);
  process.exitCode = 1;
}
