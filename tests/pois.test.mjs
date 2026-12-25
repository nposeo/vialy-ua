import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import {
  POI_TYPE_META,
  POI_UKRAINE_BOUNDS,
  formatPoiKmShort,
  formatPoiMarkerLabel,
  isPoiType,
  normalizePoiCoordinates,
} from '../src/lib/pois.ts';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const SCRIPT_PATH = path.resolve(__dirname, '..', 'scripts', 'process_pois.js');

test('isPoiType розпізнає лише fuel і tyres', () => {
  assert.equal(isPoiType('fuel'), true);
  assert.equal(isPoiType('tyres'), true);
  assert.equal(isPoiType('parking'), false);
  assert.equal(isPoiType(null), false);
  assert.equal(isPoiType(undefined), false);
});

test('normalizePoiCoordinates виправляє переставлені координати й відкидає точки поза Україною', () => {
  assert.equal(POI_UKRAINE_BOUNDS.minLon, 22);
  assert.equal(POI_UKRAINE_BOUNDS.maxLat, 52.5);
  assert.deepEqual(normalizePoiCoordinates(30.5234, 50.4501), [30.5234, 50.4501]);
  assert.deepEqual(normalizePoiCoordinates(50.4501, 30.5234), [30.5234, 50.4501]);
  assert.equal(normalizePoiCoordinates(10, 50), null);
  assert.equal(normalizePoiCoordinates(30, 60), null);
  assert.equal(normalizePoiCoordinates(30.5, 43.9), null);
  assert.equal(normalizePoiCoordinates(Number.NaN, 50), null);
});

test('formatPoiKmShort форматує метри й кілометри українською', () => {
  assert.equal(formatPoiKmShort(0), '0 м');
  assert.equal(formatPoiKmShort(0.25), '250 м');
  assert.equal(formatPoiKmShort(0.85), '850 м');
  assert.equal(formatPoiKmShort(4.2), '4,2 км');
  assert.equal(formatPoiKmShort(142.4), '142 км');
  assert.equal(formatPoiKmShort(Number.NaN), '—');
  assert.equal(formatPoiKmShort(-1), '—');
});

test('formatPoiMarkerLabel показує іконку, назву та км маршруту', () => {
  assert.equal(
    formatPoiMarkerLabel({ type: 'fuel', name: 'WOG', km: 142 }),
    '⛽ WOG • 142 км маршруту',
  );
  assert.equal(
    formatPoiMarkerLabel({ type: 'tyres', name: 'Шиномонтаж / СТО', km: 0.85 }),
    '🛞 Шиномонтаж / СТО • 850 м маршруту',
  );
  assert.equal(POI_TYPE_META.fuel.label, 'АЗС');
  assert.equal(POI_TYPE_META.tyres.label, 'Шиномонтаж');
});

test('process_pois.js стискає OSM-вигрузку до легкого GeoJSON', () => {
  const workDir = mkdtempSync(path.join(tmpdir(), 'vialy-pois-'));
  const inputPath = path.join(workDir, 'raw_pois.geojson');
  const outputPath = path.join(workDir, 'pois.geojson');

  const raw = {
    type: 'FeatureCollection',
    features: [
      {
        type: 'Feature',
        id: 'way/1',
        properties: {
          '@id': 'way/1',
          amenity: 'fuel',
          shop: 'convenience',
          brand: 'WOG',
          name: 'WOG',
        },
        geometry: { type: 'Point', coordinates: [30.5234, 50.4501] },
      },
      {
        type: 'Feature',
        id: 'way/2',
        properties: {
          '@id': 'way/2',
          amenity: 'fuel',
          'name:uk': 'Укрнафта',
          operator: 'Укрнафта',
        },
        geometry: { type: 'Point', coordinates: [31.2345678, 48.1234567] },
      },
      {
        type: 'Feature',
        id: 'way/3',
        properties: {
          '@id': 'way/3',
          shop: 'tyres',
          name: 'Шиномонтаж 24',
        },
        geometry: { type: 'Point', coordinates: [24.0316, 49.8397] },
      },
      {
        type: 'Feature',
        id: 'way/4',
        properties: {
          '@id': 'way/4',
          shop: 'tyres',
          brand: 'Vianor',
        },
        geometry: { type: 'Point', coordinates: [30.1, 50.2] },
      },
      {
        type: 'Feature',
        id: 'way/5',
        properties: { '@id': 'way/5', amenity: 'parking' },
        geometry: { type: 'Point', coordinates: [30.5, 50.5] },
      },
      {
        type: 'Feature',
        id: 'way/6',
        properties: { '@id': 'way/6', amenity: 'fuel', brand: 'OKKO' },
        geometry: { type: 'Point', coordinates: ['bad', 50.5] },
      },
    ],
  };

  try {
    writeFileSync(inputPath, JSON.stringify(raw), 'utf8');
    execFileSync(process.execPath, [SCRIPT_PATH, inputPath, outputPath], {
      encoding: 'utf8',
    });

    const result = JSON.parse(readFileSync(outputPath, 'utf8'));
    assert.equal(result.type, 'FeatureCollection');
    assert.equal(result.features.length, 4);

    const byId = new Map(result.features.map((feature) => [feature.id, feature]));
    assert.deepEqual(byId.get('way/1').properties, {
      id: 'way/1',
      type: 'fuel',
      name: 'WOG',
    });
    assert.deepEqual(byId.get('way/1').geometry.coordinates, [30.5234, 50.4501]);

    assert.equal(byId.get('way/2').properties.name, 'Ukrnafta');
    assert.deepEqual(byId.get('way/2').geometry.coordinates, [31.234568, 48.123457]);

    assert.equal(byId.get('way/3').properties.type, 'tyres');
    assert.equal(byId.get('way/3').properties.name, 'Шиномонтаж / СТО');
    assert.equal(byId.get('way/4').properties.name, 'Vianor');

    for (const feature of result.features) {
      assert.deepEqual(Object.keys(feature.properties).sort(), ['id', 'name', 'type']);
      assert.equal(feature.properties.id, feature.id);
      assert.equal(feature.geometry.type, 'Point');
      assert.equal(feature.geometry.coordinates.length, 2);
    }
  } finally {
    rmSync(workDir, { recursive: true, force: true });
  }
});

test('process_pois.js міняє місцями переставлені lat/lon і відкидає точки поза Україною', () => {
  const workDir = mkdtempSync(path.join(tmpdir(), 'vialy-pois-coords-'));
  const inputPath = path.join(workDir, 'raw_pois.geojson');
  const outputPath = path.join(workDir, 'pois.geojson');

  const raw = {
    type: 'FeatureCollection',
    features: [
      {
        type: 'Feature',
        id: 'way/10',
        properties: { '@id': 'way/10', amenity: 'fuel', brand: 'OKKO' },
        // Переставлені координати: lat 50.4501 потрапив у lon.
        geometry: { type: 'Point', coordinates: [50.4501, 30.5234] },
      },
      {
        type: 'Feature',
        id: 'way/11',
        properties: { '@id': 'way/11', amenity: 'fuel', brand: 'WOG' },
        // Поза межами України (Туреччина, lat < 44).
        geometry: { type: 'Point', coordinates: [28.9784, 41.0082] },
      },
    ],
  };

  try {
    writeFileSync(inputPath, JSON.stringify(raw), 'utf8');
    execFileSync(process.execPath, [SCRIPT_PATH, inputPath, outputPath], {
      encoding: 'utf8',
    });
    const result = JSON.parse(readFileSync(outputPath, 'utf8'));
    assert.equal(result.features.length, 1);
    assert.equal(result.features[0].id, 'way/10');
    assert.deepEqual(result.features[0].geometry.coordinates, [30.5234, 50.4501]);
  } finally {
    rmSync(workDir, { recursive: true, force: true });
  }
});

test('process_pois.js підтримує дублікати id, не гублячи об’єкти', () => {
  const workDir = mkdtempSync(path.join(tmpdir(), 'vialy-pois-dup-'));
  const inputPath = path.join(workDir, 'raw.geojson');
  const outputPath = path.join(workDir, 'pois.geojson');

  const raw = {
    type: 'FeatureCollection',
    features: [1, 2].map(() => ({
      type: 'Feature',
      id: 'node/42',
      properties: { '@id': 'node/42', amenity: 'fuel', brand: 'OKKO' },
      geometry: { type: 'Point', coordinates: [30.5, 50.5] },
    })),
  };

  try {
    writeFileSync(inputPath, JSON.stringify(raw), 'utf8');
    execFileSync(process.execPath, [SCRIPT_PATH, inputPath, outputPath], {
      encoding: 'utf8',
    });
    const result = JSON.parse(readFileSync(outputPath, 'utf8'));
    assert.equal(result.features.length, 2);
    assert.deepEqual(
      result.features.map((feature) => feature.id),
      ['node/42', 'node/42-2'],
    );
  } finally {
    rmSync(workDir, { recursive: true, force: true });
  }
});
