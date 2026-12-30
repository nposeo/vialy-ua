import test from 'node:test';
import assert from 'node:assert/strict';

import {
  LOCAL_ROADS_DEBOUNCE_MS,
  LOCAL_ROADS_MIN_ZOOM,
  LOCAL_ROADS_PREFETCH_RADIUS,
  localChunkKeysForBounds,
  localChunkUrl,
  normalizeLocalRoadsChunk,
} from '../src/services/roadsLoader.ts';

function makeBounds(west, south, east, north) {
  return {
    getWest: () => west,
    getSouth: () => south,
    getEast: () => east,
    getNorth: () => north,
  };
}

test('roadsLoader: константи передзавантаження й дебаунсу', () => {
  assert.equal(LOCAL_ROADS_MIN_ZOOM, 10);
  assert.equal(LOCAL_ROADS_PREFETCH_RADIUS, 1);
  assert.equal(LOCAL_ROADS_DEBOUNCE_MS, 300);
  assert.equal(localChunkUrl('50_30'), '/local_roads/chunk_50_30.json');
});

test('roadsLoader: localChunkKeysForBounds додає сусідні квадрати 1°×1°', () => {
  // Видима область усередині одного квадрата 50°×30°.
  const bounds = makeBounds(30.2, 50.2, 30.8, 50.8);
  const keys = localChunkKeysForBounds(bounds).sort();
  const expected = [];
  for (let lat = 49; lat <= 51; lat += 1) {
    for (let lng = 29; lng <= 31; lng += 1) expected.push(`${lat}_${lng}`);
  }
  assert.deepEqual(keys, expected.sort());
  assert.equal(keys.length, 9, 'видимий квадрат + 8 сусідніх');

  assert.deepEqual(localChunkKeysForBounds(bounds, 0), ['50_30']);
});

test('roadsLoader: localChunkKeysForBounds обрізає координати по краях світу', () => {
  const keys = localChunkKeysForBounds(makeBounds(179.2, 89.2, 179.8, 89.8));
  assert.ok(keys.includes('89_179'));
  assert.ok(!keys.some((key) => key.includes('90_')), 'широта не виходить за 90°');
  assert.ok(!keys.some((key) => key.endsWith('_180')), 'довгота не виходить за 180°');
});

test('roadsLoader: normalizeLocalRoadsChunk відкидає некоректні дані', () => {
  const valid = { type: 'FeatureCollection', features: [] };
  assert.equal(normalizeLocalRoadsChunk(valid), valid);
  assert.equal(normalizeLocalRoadsChunk(null), null);
  assert.equal(normalizeLocalRoadsChunk({ type: 'FeatureCollection' }), null);
  assert.equal(normalizeLocalRoadsChunk({ type: 'Feature', features: [] }), null);
});
