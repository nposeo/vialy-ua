import test from 'node:test';
import assert from 'node:assert/strict';

import {
  LOCAL_ROADS_DEBOUNCE_MS,
  LOCAL_ROADS_MIN_ZOOM,
  LOCAL_ROADS_PREFETCH_RADIUS,
  ROADS_FETCH_RETRIES,
  ROADS_FETCH_RETRY_DELAY_MS,
  fetchJsonWithRetry,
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

test('roadsLoader: fetchJsonWithRetry робить 3 повторні спроби з паузою 1.5 с', async () => {
  assert.equal(ROADS_FETCH_RETRIES, 3);
  assert.equal(ROADS_FETCH_RETRY_DELAY_MS, 1500);

  const sleeps = [];
  let calls = 0;
  const data = await fetchJsonWithRetry('/roads.geojson', {
    fetchImpl: async () => {
      calls += 1;
      if (calls < 3) throw new Error('network down');
      return { ok: true, status: 200, json: async () => ({ type: 'FeatureCollection', features: [] }) };
    },
    sleep: async (ms) => {
      sleeps.push(ms);
    },
  });
  assert.deepEqual(data, { type: 'FeatureCollection', features: [] });
  assert.equal(calls, 3);
  assert.deepEqual(sleeps, [1500, 1500]);

  const failSleeps = [];
  let failCalls = 0;
  await assert.rejects(
    () =>
      fetchJsonWithRetry('/roads.geojson', {
        fetchImpl: async () => {
          failCalls += 1;
          return { ok: false, status: 503, json: async () => null };
        },
        sleep: async (ms) => {
          failSleeps.push(ms);
        },
      }),
    /503/,
  );
  assert.equal(failCalls, 1 + ROADS_FETCH_RETRIES, 'початкова спроба + 3 повторні');
  assert.deepEqual(failSleeps, [1500, 1500, 1500]);
});
