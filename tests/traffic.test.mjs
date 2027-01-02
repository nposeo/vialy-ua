import test from 'node:test';
import assert from 'node:assert/strict';

import {
  TOMTOM_FREE_SPEED_THRESHOLD,
  TOMTOM_SLOW_SPEED_THRESHOLD,
  TOMTOM_TRAFFIC_SOURCE_LAYER,
  buildLocalTrafficData,
  buildTomTomTrafficTileUrl,
  findNearestRoad,
  getRoadEventTrafficLevel,
} from '../src/lib/traffic.ts';
import { TRAFFIC_LEVELS, isTrafficLevel } from '../src/types/traffic.ts';

const NOW = Date.UTC(2027, 0, 2, 12, 0, 0);
const iso = (offsetMs) => new Date(NOW + offsetMs).toISOString();

const ROADS = [
  {
    type: 'Feature',
    id: 'm1',
    properties: {
      id: 'm1',
      ref: 'М-03',
      name: 'Київ — Харків',
      region: 'Україна',
      roadClass: 'M',
      rating: 4.4,
      ratingsCount: 5,
      reportsCount: 0,
    },
    geometry: {
      type: 'LineString',
      coordinates: [
        [30.5, 50.45],
        [30.6, 50.45],
      ],
    },
  },
  {
    type: 'Feature',
    id: 's1',
    properties: {
      id: 's1',
      ref: '',
      name: 'Місцева вулиця',
      region: 'Україна',
      roadClass: 'S',
      rating: 3.1,
      ratingsCount: 0,
      reportsCount: 0,
    },
    geometry: {
      type: 'LineString',
      coordinates: [
        [30.5, 50.46],
        [30.6, 50.46],
      ],
    },
  },
];

function makeEvent(overrides = {}) {
  return {
    id: 1,
    type: 'accident',
    comment: null,
    lat: 50.45,
    lng: 30.55,
    confirmations: 0,
    createdAt: iso(-60_000),
    expiresAt: iso(3_600_000),
    deviceId: 'd1',
    ...overrides,
  };
}

test('traffic: типи рівнів і пороги швидкості TomTom', () => {
  assert.deepEqual([...TRAFFIC_LEVELS], ['free', 'slow', 'jam']);
  assert.equal(isTrafficLevel('jam'), true);
  assert.equal(isTrafficLevel('red'), false);
  assert.equal(isTrafficLevel(null), false);
  assert.equal(TOMTOM_SLOW_SPEED_THRESHOLD, 0.4);
  assert.equal(TOMTOM_FREE_SPEED_THRESHOLD, 0.7);
});

test('traffic: події accident/repair перетворюються на jam/slow, інші — null', () => {
  assert.equal(getRoadEventTrafficLevel('accident'), 'jam');
  assert.equal(getRoadEventTrafficLevel('repair'), 'slow');
  assert.equal(getRoadEventTrafficLevel('police'), null);
  assert.equal(getRoadEventTrafficLevel('ice'), null);
  assert.equal(getRoadEventTrafficLevel('pothole'), null);
});

test('traffic: findNearestRoad знаходить найближчу ділянку в межах радіуса', () => {
  const mid = findNearestRoad(ROADS, 50.45, 30.55, 300);
  assert.equal(mid?.roadId, 'm1');
  assert.ok(mid.distanceMeters < 5);

  const nearS = findNearestRoad(ROADS, 50.4602, 30.55, 300);
  assert.equal(nearS?.roadId, 's1');
  assert.ok(nearS.distanceMeters > 10 && nearS.distanceMeters < 40);

  assert.equal(findNearestRoad(ROADS, 50.47, 30.55, 300), null);
  assert.equal(findNearestRoad(ROADS, 50.45, 24, 300), null);
  assert.equal(findNearestRoad([], 50.45, 30.55, 300), null);
  assert.equal(findNearestRoad(ROADS, Number.NaN, 30.55, 300), null);
});

test('traffic: buildLocalTrafficData включає головні дороги як вільні та підсвічує ДТП/ремонт', () => {
  const baseline = buildLocalTrafficData(ROADS, [], { nowMs: NOW });
  assert.deepEqual(
    baseline.features.map((feature) => feature.properties.id),
    ['m1'],
  );
  assert.equal(baseline.features[0].properties.level, 'free');
  assert.equal(baseline.features[0].properties.source, 'baseline');

  const accidentOnS = buildLocalTrafficData(
    ROADS,
    [makeEvent({ type: 'accident', lat: 50.46, lng: 30.55 })],
    { nowMs: NOW },
  );
  const sFeature = accidentOnS.features.find((feature) => feature.properties.id === 's1');
  assert.equal(sFeature?.properties.level, 'jam');
  assert.equal(sFeature?.properties.source, 'event');

  const repairOnM = buildLocalTrafficData(
    ROADS,
    [makeEvent({ type: 'repair', lat: 50.45, lng: 30.55 })],
    { nowMs: NOW },
  );
  const mFeature = repairOnM.features.find((feature) => feature.properties.id === 'm1');
  assert.equal(mFeature?.properties.level, 'slow');

  const expired = buildLocalTrafficData(
    ROADS,
    [makeEvent({ lat: 50.46, lng: 30.55, expiresAt: iso(-1) })],
    { nowMs: NOW },
  );
  assert.equal(expired.features.some((feature) => feature.properties.id === 's1'), false);

  const ignoredType = buildLocalTrafficData(
    ROADS,
    [makeEvent({ type: 'police', lat: 50.46, lng: 30.55 })],
    { nowMs: NOW },
  );
  assert.equal(ignoredType.features.some((feature) => feature.properties.id === 's1'), false);
});

test('traffic: buildLocalTrafficData застосовує свіжішу подію та підтримує fallback-опції', () => {
  const newerWins = buildLocalTrafficData(
    ROADS,
    [
      makeEvent({ type: 'accident', lat: 50.46, lng: 30.55, createdAt: iso(-120_000) }),
      makeEvent({ type: 'repair', lat: 50.46, lng: 30.55, createdAt: iso(-10_000) }),
    ],
    { nowMs: NOW },
  );
  assert.equal(
    newerWins.features.find((feature) => feature.properties.id === 's1')?.properties.level,
    'slow',
  );

  const eventsOnly = buildLocalTrafficData(
    ROADS,
    [makeEvent({ lat: 50.46, lng: 30.55 })],
    { nowMs: NOW, includeBaseline: false, includeEvents: false },
  );
  assert.deepEqual(eventsOnly.features, []);
});

test('traffic: buildTomTomTrafficTileUrl формує Orbis Traffic Flow URL із ключем', () => {
  assert.equal(TOMTOM_TRAFFIC_SOURCE_LAYER, 'Traffic flow');
  assert.equal(buildTomTomTrafficTileUrl(''), null);
  assert.equal(buildTomTomTrafficTileUrl('   '), null);

  const url = buildTomTomTrafficTileUrl('abc+123');
  assert.equal(
    url,
    'https://api.tomtom.com/maps/orbis/traffic/flow/vector/tile/{z}/{x}/{y}?apiVersion=2&key=abc%2B123',
  );
});
