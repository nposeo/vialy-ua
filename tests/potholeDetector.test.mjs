import test from 'node:test';
import assert from 'node:assert/strict';

import {
  AUTO_DETECTOR_TAG,
  DRIVE_SESSION_BONUS_POINTS,
  GravityHighPassFilter,
  IMPACT_COOLDOWN_MS,
  MAX_POTHOLE_MARKERS,
  SPEED_GATE_MPS,
  buildDriveSummary,
  classifyImpact,
  computeTrackDistanceKm,
  estimateSpeedMps,
  evaluateImpact,
  findNearestRoad,
  formatDriveRoadSummary,
  formatImpactCount,
  formatPotholeMarkerComment,
  haversineMeters,
  isDetectorSensitivity,
  parseDriveSessionPayload,
  pickPotholeMarkers,
  recommendedRatingForImpacts,
  snapToNearestRoad,
} from '../src/lib/potholeDetector.ts';

function makeRoad({ id, ref, name = 'Тестова траса', region = 'Україна', coords }) {
  return {
    type: 'Feature',
    id,
    properties: {
      id,
      ref,
      name,
      region,
      rating: 3,
      ratingsCount: 0,
    },
    geometry: {
      type: 'LineString',
      coordinates: coords,
    },
  };
}

const ROAD_A = makeRoad({
  id: 'h-08-53',
  ref: 'Н-08',
  name: 'Дніпро — Запоріжжя',
  coords: [
    [35.0, 48.0],
    [35.02, 48.0],
  ],
});
const ROAD_B = makeRoad({
  id: 'm-05-1',
  ref: 'М-05',
  name: 'Київ — Одеса',
  coords: [
    [30.0, 50.0],
    [30.02, 50.0],
  ],
});
const NEAR_ROAD_A = { lat: 48.0004, lng: 35.005 }; // ~45 м від лінії
const FAR_POINT = { lat: 49.5, lng: 31.5 };

function severeImpact(lat, lon, intensity, timestamp = 1000) {
  return { lat, lon, intensity, severity: 'high', timestamp, speed: 15 };
}

test('potholeDetector: константи та тег авто-детектора відповідають ТЗ', () => {
  assert.equal(SPEED_GATE_MPS, 10);
  assert.equal(IMPACT_COOLDOWN_MS, 3000);
  assert.equal(AUTO_DETECTOR_TAG, 'Ями (авто-детектор)');
  assert.equal(DRIVE_SESSION_BONUS_POINTS, 30);
  assert.equal(MAX_POTHOLE_MARKERS, 5);
  assert.equal(isDetectorSensitivity('low'), true);
  assert.equal(isDetectorSensitivity('ultra'), false);
});

test('potholeDetector: гравітація відсіюється через event.acceleration або high-pass', () => {
  const filter = new GravityHighPassFilter(0.9);

  // event.acceleration уже без гравітації — магнітуда 3-4-0 = 5
  assert.equal(
    filter.magnitudeFromDeviceMotion({ x: 3, y: 4, z: 0 }, { x: 3, y: 4, z: 9.81 }),
    5,
  );

  // Стабільна гравітація 9.81 на осі Z не дає хибного удару
  for (let i = 0; i < 20; i += 1) {
    const magnitude = filter.magnitudeFromDeviceMotion(null, { x: 0, y: 0, z: 9.81 });
    assert.ok(magnitude < 0.05, `очікували ~0, отримали ${magnitude}`);
  }

  // Різкий імпульс на тлі гравітації дає помітну лінійну магнітуду
  const spike = filter.magnitudeFromDeviceMotion(null, { x: 0, y: 0, z: 24 });
  assert.ok(spike > 10, `очікували імпульс > 10, отримали ${spike}`);

  filter.reset();
  assert.equal(filter.magnitudeFromDeviceMotion(null, null), 0);
  assert.equal(filter.magnitudeFromDeviceMotion({ x: 0, y: 0, z: 0 }, null), 0);
});

test('potholeDetector: класифікація сили удару залежить від чутливості', () => {
  assert.equal(classifyImpact(4, 'medium'), 'low');
  assert.equal(classifyImpact(10, 'medium'), 'medium');
  assert.equal(classifyImpact(21.99, 'medium'), 'medium');
  assert.equal(classifyImpact(22, 'medium'), 'high');
  assert.equal(classifyImpact(16, 'high'), 'high');
  assert.equal(classifyImpact(15.9, 'high'), 'medium');
  assert.equal(classifyImpact(31.9, 'low'), 'medium');
  assert.equal(classifyImpact(32, 'low'), 'high');
  assert.equal(classifyImpact(Number.NaN, 'medium'), 'low');
});

test('potholeDetector: швидкісний фільтр > 10 м/с, режим рук і cooldown 3 с', () => {
  const base = {
    magnitude: 30,
    sensitivity: 'medium',
    nowMs: 100_000,
    lastImpactAtMs: 0,
    position: { lat: 50.45, lng: 30.52 },
  };

  const slow = evaluateImpact({ ...base, speedMps: 10 });
  assert.equal(slow.accepted, false);
  assert.equal(slow.reason, 'speed');
  assert.equal(slow.shouldRecord, false);

  const fast = evaluateImpact({ ...base, speedMps: 10.01 });
  assert.equal(fast.accepted, true);
  assert.equal(fast.shouldRecord, true);
  assert.equal(fast.shouldWarn, true);
  assert.deepEqual(fast.impact, {
    lat: 50.45,
    lon: 30.52,
    intensity: 30,
    severity: 'high',
    timestamp: 100_000,
    speed: 10.01,
  });

  const inHands = evaluateImpact({ ...base, speedMps: 0, handTestMode: true, magnitude: 12 });
  assert.equal(inHands.severity, 'medium');
  assert.equal(inHands.accepted, true);
  assert.equal(inHands.shouldWarn, true);
  assert.equal(inHands.shouldRecord, false);
  assert.equal(inHands.impact, null);

  const cooledDown = evaluateImpact({
    ...base,
    speedMps: 15,
    lastImpactAtMs: 100_000 - (IMPACT_COOLDOWN_MS - 1),
  });
  assert.equal(cooledDown.accepted, false);
  assert.equal(cooledDown.reason, 'cooldown');

  const afterCooldown = evaluateImpact({
    ...base,
    speedMps: 15,
    lastImpactAtMs: 100_000 - IMPACT_COOLDOWN_MS,
  });
  assert.equal(afterCooldown.accepted, true);

  // Середня тряска без координат не потрібна для попередження, сильна — потребує точки
  const noLocation = evaluateImpact({ ...base, speedMps: 15, position: null });
  assert.equal(noLocation.accepted, false);
  assert.equal(noLocation.reason, 'no_location');

  const mediumNoLocation = evaluateImpact({
    ...base,
    speedMps: 15,
    magnitude: 12,
    position: null,
  });
  assert.equal(mediumNoLocation.accepted, true);
  assert.equal(mediumNoLocation.shouldWarn, true);

  const low = evaluateImpact({ ...base, speedMps: 15, magnitude: 3 });
  assert.equal(low.accepted, false);
  assert.equal(low.reason, 'low');
});

test('potholeDetector: відстань треку, резервна швидкість і рекомендація оцінки', () => {
  const a = { lat: 50.0, lng: 30.0 };
  const b = { lat: 50.01, lng: 30.0 };
  const distance = haversineMeters(a, b);
  assert.ok(distance > 1100 && distance < 1120, `1111 м, отримали ${distance}`);

  assert.equal(
    computeTrackDistanceKm([
      { ...a, timestamp: 0 },
      { lat: 50.0001, lng: 30.0, timestamp: 1000 }, // ~11 м — дрейф ігнорується
      { ...b, timestamp: 2000 },
    ]),
    1.11,
  );
  assert.equal(computeTrackDistanceKm([{ ...a, timestamp: 0 }]), 0);

  const mps = estimateSpeedMps(
    { point: a, timestamp: 0 },
    { point: { lat: 50.0001, lng: 30.0 }, timestamp: 1000 },
  );
  assert.ok(mps > 10 && mps < 12, `~11.1 м/с, отримали ${mps}`);
  assert.equal(estimateSpeedMps(null, { point: a, timestamp: 0 }), 0);
  assert.equal(estimateSpeedMps({ point: a, timestamp: 1000 }, { point: b, timestamp: 1000 }), 0);

  assert.equal(recommendedRatingForImpacts(0), 5);
  assert.equal(recommendedRatingForImpacts(1), 3);
  assert.equal(recommendedRatingForImpacts(2), 3);
  assert.equal(recommendedRatingForImpacts(3), 1.5);
  assert.equal(recommendedRatingForImpacts(8), 1.5);
  assert.equal(recommendedRatingForImpacts(-2), 5);
});

test('potholeDetector: пошук і групування ударів по трасах у радіусі 100 м', () => {
  const nearest = findNearestRoad(NEAR_ROAD_A, [ROAD_A, ROAD_B]);
  assert.equal(nearest?.feature.properties.id, 'h-08-53');
  assert.ok(nearest.distanceMeters > 0 && nearest.distanceMeters <= 100);
  assert.equal(findNearestRoad(FAR_POINT, [ROAD_A, ROAD_B]), null);

  const snapped = snapToNearestRoad({ lat: 48.01, lng: 35.005 }, [ROAD_A, ROAD_B], 5000);
  assert.ok(snapped);
  assert.ok(Math.abs(snapped.lat - 48.0) < 0.001);
  assert.ok(Math.abs(snapped.lng - 35.005) < 0.001);
  assert.equal(snapToNearestRoad(FAR_POINT, [ROAD_A, ROAD_B], 5000), null);

  const impacts = [
    severeImpact(NEAR_ROAD_A.lat, NEAR_ROAD_A.lng, 30, 1000),
    severeImpact(NEAR_ROAD_A.lat, NEAR_ROAD_A.lng + 0.0005, 24, 2000),
    severeImpact(NEAR_ROAD_A.lat, NEAR_ROAD_A.lng + 0.001, 28, 3000),
    severeImpact(FAR_POINT.lat, FAR_POINT.lng, 40, 4000),
  ];
  const track = [
    { lat: 48.0002, lng: 35.001, timestamp: 0 },
    { lat: 50.0002, lng: 30.001, timestamp: 1000 },
    { lat: 50.005, lng: 30.001, timestamp: 2000 },
  ];

  const summary = buildDriveSummary(impacts, track, [ROAD_A, ROAD_B]);
  assert.equal(summary.totalStrongImpacts, 4);
  assert.equal(summary.groups.length, 2);

  const groupA = summary.groups.find((group) => group.roadId === 'h-08-53');
  assert.ok(groupA);
  assert.equal(groupA.impactsCount, 3);
  assert.equal(groupA.recommendedRating, 1.5);
  assert.equal(groupA.maxMagnitude, 30);
  assert.deepEqual(
    groupA.impacts.map((impact) => impact.intensity),
    [30, 28, 24],
  );

  const groupB = summary.groups.find((group) => group.roadId === 'm-05-1');
  assert.ok(groupB);
  assert.equal(groupB.impactsCount, 0);
  assert.equal(groupB.recommendedRating, 5);
  assert.equal(groupB.maxMagnitude, 0);

  // Удар без треку теж прив'язує ділянку
  const oneImpact = buildDriveSummary(
    [severeImpact(NEAR_ROAD_A.lat, NEAR_ROAD_A.lng, 25)],
    [],
    [ROAD_A],
  );
  assert.equal(oneImpact.groups.length, 1);
  assert.equal(oneImpact.groups[0].recommendedRating, 3);
  assert.equal(oneImpact.distanceKm, 0);
});

test('potholeDetector: підсумкові рядки українською та маркери найсильніших ям', () => {
  assert.equal(formatImpactCount(1), '1 сильна яма');
  assert.equal(formatImpactCount(2), '2 сильні ями');
  assert.equal(formatImpactCount(5), '5 сильних ям');
  assert.equal(formatImpactCount(11), '11 сильних ям');
  assert.equal(formatImpactCount(22), '22 сильні ями');

  const summary = buildDriveSummary(
    [severeImpact(NEAR_ROAD_A.lat, NEAR_ROAD_A.lng, 26)],
    [{ lat: 48.0002, lng: 35.001, timestamp: 0 }],
    [ROAD_A],
  );
  assert.equal(
    formatDriveRoadSummary(summary.groups[0]),
    'Траса Н-08 (Дніпро — Запоріжжя): зафіксовано 1 сильна яма. Рекомендована оцінка: 3.0 ⭐',
  );

  const comment = formatPotholeMarkerComment(24.46, 15.0);
  assert.equal(comment, 'Авто-детектор: сильна яма (24.5 м/с², 54 км/год)');
  assert.ok(comment.length <= 100);

  const impacts = [
    severeImpact(50.0, 30.0, 20, 1),
    severeImpact(50.0, 30.0, 35, 2), // найсильніша
    severeImpact(50.0001, 30.0, 30, 3), // дубль у межах 40 м
    severeImpact(50.01, 30.0, 25, 4),
    severeImpact(50.02, 30.0, 24, 5),
    severeImpact(50.03, 30.0, 23, 6),
    severeImpact(50.04, 30.0, 22, 7),
  ];
  const markers = pickPotholeMarkers(impacts);
  assert.equal(markers.length, 5);
  assert.equal(markers[0].magnitude, 35);
  assert.equal(markers[0].comment, 'Авто-детектор: сильна яма (35.0 м/с², 54 км/год)');
  assert.ok(!markers.some((marker) => marker.timestamp === 3));
  assert.deepEqual(
    markers.map((marker) => marker.timestamp),
    [2, 4, 5, 6, 7],
  );
});

test('potholeDetector: серверна валідація пакетного звіту', () => {
  const valid = {
    sessionId: 'A1B2C3D4-E5F6-4789-8ABC-DEF012345678',
    distanceKm: 12.345,
    segments: [
      { roadId: 'h-08-53', rating: 1.5, impactsCount: 4 },
      { roadId: 'm-05-1', rating: 5, impactsCount: 0 },
    ],
    markers: [
      { lat: 48.0004, lng: 35.005, magnitude: 30, speed: 15, timestamp: 1000, comment: 'ігнор' },
    ],
  };

  const parsed = parseDriveSessionPayload(valid);
  assert.equal(parsed.ok, true);
  if (parsed.ok) {
    assert.equal(parsed.payload.sessionId, 'a1b2c3d4-e5f6-4789-8abc-def012345678');
    assert.equal(parsed.payload.distanceKm, 12.35);
    assert.equal(parsed.payload.impactsTotal, 4);
    assert.deepEqual(parsed.payload.segments, [
      { roadId: 'h-08-53', rating: 1.5, impactsCount: 4 },
      { roadId: 'm-05-1', rating: 5, impactsCount: 0 },
    ]);
    assert.equal(parsed.payload.markers.length, 1);
    assert.equal(
      parsed.payload.markers[0].comment,
      formatPotholeMarkerComment(30, 15),
    );
  }

  const cases = [
    [null, /формат/i],
    [{ ...valid, sessionId: 'not-uuid' }, /ідентифікатор поїздки/i],
    [{ ...valid, distanceKm: -1 }, /відстань/i],
    [{ ...valid, segments: [] }, /ділянок/i],
    [{ ...valid, segments: [{ roadId: '', rating: 5, impactsCount: 0 }] }, /ділянки/i],
    [{ ...valid, segments: [{ roadId: 'm-05-1', rating: 3, impactsCount: 0 }] }, /Оцінка/i],
    [
      {
        ...valid,
        segments: [
          { roadId: 'a', rating: 5, impactsCount: 0 },
          { roadId: 'a', rating: 5, impactsCount: 0 },
        ],
      },
      /повторюється/i,
    ],
    [{ ...valid, markers: Array(6).fill(valid.markers[0]) }, /маркерів/i],
    [
      { ...valid, markers: [{ ...valid.markers[0], lat: 20 }] },
      /координати/i,
    ],
    [
      { ...valid, markers: [{ ...valid.markers[0], speed: -1 }] },
      /параметри удару/i,
    ],
  ];

  for (const [payload, pattern] of cases) {
    const result = parseDriveSessionPayload(payload);
    assert.equal(result.ok, false);
    if (!result.ok) assert.match(result.error, pattern);
  }
});
