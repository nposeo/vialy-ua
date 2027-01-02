import test from 'node:test';
import assert from 'node:assert/strict';

import {
  TOMTOM_TRAFFIC_SOURCE_LAYER,
  buildLocalTrafficData,
  buildTomTomTrafficTileUrl,
  findNearestRoad,
  getRoadEventTrafficLevel,
  mapTrafficReport,
  mapTrafficReportRow,
  parseTrafficCreateBody,
} from '../src/lib/traffic.ts';
import {
  TRAFFIC_LEVELS,
  TRAFFIC_REPORT_TTL_MINUTES,
  isTrafficLevel,
  isTrafficReportActive,
} from '../src/types/traffic.ts';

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

function makeReport(overrides = {}) {
  return {
    id: 1,
    level: 'slow',
    lat: 50.46,
    lng: 30.55,
    roadId: 's1',
    createdAt: iso(-30_000),
    expiresAt: iso(3_600_000),
    deviceId: 'd1',
    ...overrides,
  };
}

test('traffic: типи рівнів, TTL і активність позначки', () => {
  assert.deepEqual([...TRAFFIC_LEVELS], ['free', 'slow', 'jam']);
  assert.equal(isTrafficLevel('jam'), true);
  assert.equal(isTrafficLevel('red'), false);
  assert.equal(isTrafficLevel(null), false);
  assert.equal(TRAFFIC_REPORT_TTL_MINUTES, 60);

  const report = makeReport();
  assert.equal(isTrafficReportActive(report, NOW), true);
  assert.equal(isTrafficReportActive(report, NOW + 3_600_000), false);
});

test('traffic: mapTrafficReportRow мапить рядок БД і відхиляє некоректні дані', () => {
  const mapped = mapTrafficReportRow({
    id: 7,
    level: 'jam',
    lat: 50.45,
    lng: 30.52,
    road_id: ' m1 ',
    created_at: iso(-60_000),
    expires_at: iso(3_600_000),
    device_id: ' device-1 ',
  });
  assert.deepEqual(mapped, {
    id: 7,
    level: 'jam',
    lat: 50.45,
    lng: 30.52,
    roadId: 'm1',
    createdAt: iso(-60_000),
    expiresAt: iso(3_600_000),
    deviceId: 'device-1',
  });

  const camel = mapTrafficReport({
    id: 8,
    level: 'free',
    lat: 50.45,
    lng: 30.52,
    roadId: null,
    createdAt: iso(-60_000),
    expiresAt: iso(3_600_000),
    deviceId: null,
  });
  assert.equal(camel?.level, 'free');
  assert.equal(camel?.roadId, null);

  const row = {
    id: 7,
    level: 'jam',
    lat: 50.45,
    lng: 30.52,
    road_id: 'm1',
    created_at: iso(-60_000),
    expires_at: iso(3_600_000),
    device_id: 'device-1',
  };
  assert.equal(mapTrafficReportRow({ ...row, level: 'purple' }), null);
  assert.equal(mapTrafficReportRow({ ...row, lat: 10, lng: 30 }), null);
  assert.equal(mapTrafficReportRow({ ...row, expires_at: '' }), null);
  assert.equal(mapTrafficReportRow(null), null);
});

test('traffic: parseTrafficCreateBody валідує рівень, координати й roadId', () => {
  const ok = parseTrafficCreateBody({
    level: 'slow',
    lat: '50.45',
    lng: '30.52',
    roadId: '  m1  ',
  });
  assert.deepEqual(ok, {
    ok: true,
    value: { level: 'slow', lat: 50.45, lng: 30.52, roadId: 'm1' },
  });

  const noRoad = parseTrafficCreateBody({ level: 'free', lat: 50.45, lng: 30.52 });
  assert.equal(noRoad.ok, true);
  assert.equal(noRoad.value.roadId, null);

  const snakeRoad = parseTrafficCreateBody({
    level: 'jam',
    lat: 50.45,
    lng: 30.52,
    road_id: 'h-12',
  });
  assert.equal(snakeRoad.ok, true);
  assert.equal(snakeRoad.value.roadId, 'h-12');

  const badLevel = parseTrafficCreateBody({ level: 'red', lat: 50.45, lng: 30.52 });
  assert.equal(badLevel.ok, false);
  assert.equal(badLevel.status, 400);

  const badCoords = parseTrafficCreateBody({ level: 'jam', lat: 10, lng: 30.52 });
  assert.equal(badCoords.ok, false);
  assert.equal(badCoords.status, 400);

  const notObject = parseTrafficCreateBody('jam');
  assert.equal(notObject.ok, false);
  assert.equal(notObject.status, 400);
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
  const baseline = buildLocalTrafficData(ROADS, [], [], { nowMs: NOW });
  assert.deepEqual(
    baseline.features.map((feature) => feature.properties.id),
    ['m1'],
  );
  assert.equal(baseline.features[0].properties.level, 'free');
  assert.equal(baseline.features[0].properties.source, 'baseline');

  const accidentOnS = buildLocalTrafficData(
    ROADS,
    [makeEvent({ type: 'accident', lat: 50.46, lng: 30.55 })],
    [],
    { nowMs: NOW },
  );
  const sFeature = accidentOnS.features.find((feature) => feature.properties.id === 's1');
  assert.equal(sFeature?.properties.level, 'jam');
  assert.equal(sFeature?.properties.source, 'event');

  const repairOnM = buildLocalTrafficData(
    ROADS,
    [makeEvent({ type: 'repair', lat: 50.45, lng: 30.55 })],
    [],
    { nowMs: NOW },
  );
  const mFeature = repairOnM.features.find((feature) => feature.properties.id === 'm1');
  assert.equal(mFeature?.properties.level, 'slow');

  const expired = buildLocalTrafficData(
    ROADS,
    [makeEvent({ lat: 50.46, lng: 30.55, expiresAt: iso(-1) })],
    [],
    { nowMs: NOW },
  );
  assert.equal(expired.features.some((feature) => feature.properties.id === 's1'), false);

  const ignoredType = buildLocalTrafficData(
    ROADS,
    [makeEvent({ type: 'police', lat: 50.46, lng: 30.55 })],
    [],
    { nowMs: NOW },
  );
  assert.equal(ignoredType.features.some((feature) => feature.properties.id === 's1'), false);
});

test('traffic: buildLocalTrafficData застосовує позначки водіїв і свіжіша перемагає', () => {
  const report = makeReport();
  const withReport = buildLocalTrafficData(ROADS, [], [report], { nowMs: NOW });
  const sFeature = withReport.features.find((feature) => feature.properties.id === 's1');
  assert.equal(sFeature?.properties.level, 'slow');
  assert.equal(sFeature?.properties.source, 'report');

  const newerFree = buildLocalTrafficData(
    ROADS,
    [makeEvent({ lat: 50.46, lng: 30.55, createdAt: iso(-120_000) })],
    [makeReport({ level: 'free', createdAt: iso(-10_000) })],
    { nowMs: NOW },
  );
  assert.equal(
    newerFree.features.find((feature) => feature.properties.id === 's1')?.properties.level,
    'free',
  );

  const olderReport = buildLocalTrafficData(
    ROADS,
    [makeEvent({ type: 'accident', lat: 50.46, lng: 30.55, createdAt: iso(-10_000) })],
    [makeReport({ level: 'free', createdAt: iso(-120_000) })],
    { nowMs: NOW },
  );
  assert.equal(
    olderReport.features.find((feature) => feature.properties.id === 's1')?.properties.level,
    'jam',
  );

  const expired = buildLocalTrafficData(
    ROADS,
    [],
    [makeReport({ expiresAt: iso(-1) })],
    { nowMs: NOW },
  );
  assert.equal(expired.features.some((feature) => feature.properties.id === 's1'), false);
});

test('traffic: buildLocalTrafficData без roadId шукає найближчу дорогу, reports-only режим для TomTom', () => {
  const nearest = buildLocalTrafficData(
    ROADS,
    [],
    [makeReport({ roadId: null, lat: 50.4601, lng: 30.55, level: 'jam' })],
    { nowMs: NOW, includeBaseline: false, includeEvents: false },
  );
  assert.deepEqual(
    nearest.features.map((feature) => [feature.properties.id, feature.properties.level]),
    [['s1', 'jam']],
  );

  const reportsOnly = buildLocalTrafficData(
    ROADS,
    [makeEvent({ lat: 50.46, lng: 30.55 })],
    [],
    { nowMs: NOW, includeBaseline: false, includeEvents: false },
  );
  assert.deepEqual(reportsOnly.features, []);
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
