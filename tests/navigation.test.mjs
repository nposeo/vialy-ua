import test from 'node:test';
import assert from 'node:assert/strict';

import {
  CAMERA_FAR_ALERT_DISTANCE_METERS,
  CAMERA_NEAR_ALERT_DISTANCE_METERS,
  CAMERA_NEAR_VOICE_MESSAGE,
  NAV_ALERT_DISTANCE_METERS,
  NAV_COURSE_PITCH,
  NAV_COURSE_ZOOM,
  NAV_SNAP_RADIUS_METERS,
  ROUTE_PASSED_COLOR,
  ROUTE_PASSED_OPACITY,
  acquireScreenWakeLock,
  buildCameraAlertMessage,
  buildCameraVoiceMessage,
  buildEventAlertMessage,
  buildRoadQualityIndex,
  buildRouteQualitySegments,
  collectCameraStageAlerts,
  collectPendingNavigationAlerts,
  collectRouteHazards,
  computeRouteProgress,
  formatNavRemaining,
  getDriverDisplayPosition,
  getRouteQualityColor,
  getRouteQualityTier,
  interpolateHeading,
  normalizeHeading,
  playCameraNearBeeps,
  playNavigationBeep,
  resolveDriverHeading,
  shortestHeadingDelta,
  speakNavigationMessage,
  splitRouteSegmentsAtProgress,
} from '../src/services/navigationService.ts';

// Пряма ділянка ~14 км на схід уздовж 50° пн. ш. (30.0 → 30.2).
const ROUTE = {
  id: 'route-test',
  geometry: {
    type: 'LineString',
    coordinates: [
      [30.0, 50.0],
      [30.1, 50.0],
      [30.2, 50.0],
    ],
  },
  duration: 1200,
  distance: 14300,
  cameras: [
    { id: 'cam-1', address: 'Тестова камера', speedLimit: 50, direction: 'на схід', km: 1 },
  ],
  events: [
    {
      id: 7,
      type: 'pothole',
      comment: null,
      lat: 50.00005,
      lng: 30.0143,
      confirmations: 1,
      createdAt: '2026-12-25T10:00:00.000Z',
      expiresAt: '2026-12-25T14:00:00.000Z',
      deviceId: null,
    },
    {
      id: 8,
      type: 'repair',
      comment: null,
      lat: 50.00005,
      lng: 30.0300,
      confirmations: 2,
      createdAt: '2026-12-25T10:00:00.000Z',
      expiresAt: '2026-12-25T14:00:00.000Z',
      deviceId: null,
    },
    {
      id: 9,
      type: 'police',
      comment: null,
      lat: 50.00005,
      lng: 30.0400,
      confirmations: 1,
      createdAt: '2026-12-25T10:00:00.000Z',
      expiresAt: '2026-12-25T14:00:00.000Z',
      deviceId: null,
    },
  ],
};

test('navigationService: константи відповідають ТЗ етапу 13', () => {
  assert.equal(NAV_SNAP_RADIUS_METERS, 30);
  assert.equal(NAV_ALERT_DISTANCE_METERS, 600);
  assert.equal(NAV_COURSE_ZOOM, 15.5);
  assert.equal(NAV_COURSE_PITCH, 50);
});

test('navigationService: computeRouteProgress рахує кілометри, час і прив’язку до маршруту', () => {
  const near = computeRouteProgress(ROUTE, { lon: 30.1, lat: 50.0001 });
  assert.ok(near, 'має повернути прогрес');
  assert.ok(Math.abs(near.totalKm - 14.3) < 0.3, `totalKm=${near.totalKm}`);
  assert.ok(Math.abs(near.progressKm - near.totalKm / 2) < 0.3);
  assert.ok(Math.abs(near.remainingKm - (near.totalKm - near.progressKm)) < 1e-9);
  assert.ok(Math.abs(near.remainingMinutes - 10) <= 1, `remainingMinutes=${near.remainingMinutes}`);
  assert.equal(near.isSnapped, true);
  assert.ok(near.distanceToRouteMeters < NAV_SNAP_RADIUS_METERS);
  assert.ok(Math.abs(near.snapped[1] - 50) < 1e-6);
  assert.ok(Math.abs(near.routeHeading - 90) < 1);

  const displayNear = getDriverDisplayPosition(near, { lon: 30.1, lat: 50.0001 });
  assert.ok(Math.abs(displayNear.lat - 50) < 1e-6, 'у межах 30 м іконка притягується до лінії');

  const far = computeRouteProgress(ROUTE, { lon: 30.1, lat: 50.003 });
  assert.ok(far);
  assert.equal(far.isSnapped, false);
  assert.ok(far.distanceToRouteMeters > NAV_SNAP_RADIUS_METERS);
  const displayFar = getDriverDisplayPosition(far, { lon: 30.1, lat: 50.003 });
  assert.ok(Math.abs(displayFar.lat - 50.003) < 1e-9, 'далеко від маршруту — лишається GPS-точка');
});

test('navigationService: computeRouteProgress стійкий до некоректних даних', () => {
  assert.equal(computeRouteProgress(ROUTE, { lon: Number.NaN, lat: 50 }), null);
  assert.equal(
    computeRouteProgress(
      { geometry: { type: 'LineString', coordinates: [] }, duration: 100 },
      { lon: 30, lat: 50 },
    ),
    null,
  );
});

test('navigationService: підсумковий курс нормалізується й плавно інтерполюється через 360°', () => {
  assert.equal(normalizeHeading(-90), 270);
  assert.equal(normalizeHeading(450), 90);
  assert.equal(shortestHeadingDelta(350, 10), 20);
  assert.equal(shortestHeadingDelta(10, 350), -20);
  assert.equal(interpolateHeading(350, 10, 0.5), 0);
  assert.equal(interpolateHeading(0, 90, 0.5), 45);

  const progress = computeRouteProgress(ROUTE, { lon: 30.1, lat: 50.0001 });
  assert.ok(Math.abs(resolveDriverHeading({ heading: 123.4, speed: 10 }, progress) - 123.4) < 1e-6);
  assert.ok(Math.abs(resolveDriverHeading({ heading: null, speed: 0 }, progress) - 90) < 1);
  assert.equal(resolveDriverHeading({ heading: null, speed: null }, null, 45), 45);
});

test('navigationService: collectRouteHazards збирає камери та події, ігноруючи пост поліції', () => {
  const hazards = collectRouteHazards(ROUTE);
  const keys = hazards.map((item) => item.key);
  assert.ok(keys.includes('camera:cam-1'));
  assert.ok(keys.includes('event:7'));
  assert.ok(keys.includes('event:8'));
  assert.ok(!keys.includes('event:9'), 'пост поліції не входить у перелік попереджень');
  assert.equal(hazards.find((item) => item.key === 'camera:cam-1')?.km, 1);
  assert.ok(Math.abs(hazards.find((item) => item.key === 'event:7')?.km - 1) < 0.05);
  assert.ok(Math.abs(hazards.find((item) => item.key === 'event:8')?.km - 2.14) < 0.05);
});

test('navigationService: попередження спрацьовують лише в межах 600 м і не повторюються', () => {
  const hazards = [
    { key: 'camera:cam-1', kind: 'camera', id: 'cam-1', km: 1, speedLimit: 50 },
    { key: 'event:7', kind: 'event', id: '7', km: 1.15, eventType: 'pothole' },
    { key: 'event:8', kind: 'event', id: '8', km: 1.9, eventType: 'repair' },
  ];

  assert.equal(collectPendingNavigationAlerts(hazards, 0.2, new Set()).length, 0);

  const pending = collectPendingNavigationAlerts(hazards, 0.55, new Set());
  assert.equal(pending.length, 2);
  assert.equal(pending[0].key, 'camera:cam-1');
  assert.equal(pending[0].message, '📸 Через 450 м камера (обмеження 50 км/год)');
  assert.equal(pending[1].key, 'event:7');
  assert.equal(pending[1].message, '🛞 Через 600 м небезпечна яма!');

  const repeated = collectPendingNavigationAlerts(hazards, 0.55, new Set(['camera:cam-1', 'event:7']));
  assert.equal(repeated.length, 0, 'повторне спрацювання на ту саму камеру/яму вимкнено');

  const repair = collectPendingNavigationAlerts(hazards, 1.35, new Set());
  assert.equal(repair.length, 1);
  assert.equal(repair[0].message, '🚧 Через 550 м: Ремонт');
});

test('navigationService: тексти попереджень українською', () => {
  assert.equal(buildCameraAlertMessage(50, 450), '📸 Через 450 м камера (обмеження 50 км/год)');
  assert.equal(buildCameraAlertMessage(null, 300), '📸 Через 300 м камера автофіксації');
  assert.equal(buildEventAlertMessage('pothole', 300), '🛞 Через 300 м небезпечна яма!');
  assert.equal(buildEventAlertMessage('repair', 300), '🚧 Через 300 м: Ремонт');
  assert.equal(buildEventAlertMessage('accident', 300), '💥 Через 300 м: ДТП');
  assert.equal(buildEventAlertMessage('ice', 300), '❄️ Через 300 м: Ожеледиця');
});

test('navigationService: formatNavRemaining форматує відстань і час українською', () => {
  assert.equal(formatNavRemaining(123.4, 125), 'Залишилося 123,4 км • ~2 год 5 хв');
  assert.equal(formatNavRemaining(0.85, 2), 'Залишилося 850 м • ~2 хв');
  assert.equal(formatNavRemaining(10, 0), 'Залишилося 10,0 км • ~0 хв');
  assert.equal(formatNavRemaining(5, 120), 'Залишилося 5,0 км • ~2 год');
  assert.equal(formatNavRemaining(Number.NaN, Number.NaN), 'Залишилося 0 м • ~0 хв');
});

test('navigationService: браузерні хелпери безпечні в Node (без navigator/audio)', async () => {
  assert.equal(await acquireScreenWakeLock(), null);
  assert.doesNotThrow(() => playNavigationBeep('event'));
  assert.doesNotThrow(() => playCameraNearBeeps());
  assert.doesNotThrow(() => speakNavigationMessage('Увага, попереду камера'));
});

test('navigationService: дворівневі попередження про камери за 500 м і 100 м', () => {
  assert.equal(CAMERA_FAR_ALERT_DISTANCE_METERS, 500);
  assert.equal(CAMERA_NEAR_ALERT_DISTANCE_METERS, 100);
  assert.equal(CAMERA_NEAR_VOICE_MESSAGE, 'Камера, 100 метрів');
  assert.equal(
    buildCameraVoiceMessage(50),
    'Увага, попереду камера, ліміт швидкості 50 кілометрів',
  );
  assert.equal(buildCameraVoiceMessage(null), 'Увага, попереду камера');

  const hazards = [
    { key: 'camera:cam-1', kind: 'camera', id: 'cam-1', km: 1, speedLimit: 50 },
    { key: 'event:7', kind: 'event', id: '7', km: 1.1, eventType: 'pothole' },
  ];
  const alerted = new Set();

  assert.equal(collectCameraStageAlerts(hazards, 0.4, alerted).length, 0, 'понад 500 м — тиша');

  const far = collectCameraStageAlerts(hazards, 0.55, alerted);
  assert.equal(far.length, 1);
  assert.equal(far[0].stage, 'far');
  assert.equal(far[0].alertKey, 'camera:cam-1:far');
  assert.equal(far[0].voiceText, 'Увага, попереду камера, ліміт швидкості 50 кілометрів');
  assert.equal(far[0].message, '📸 Через 450 м камера (обмеження 50 км/год)');

  alerted.add(far[0].alertKey);
  assert.equal(collectCameraStageAlerts(hazards, 0.6, alerted).length, 0, '500 м — лише 1 раз');

  const near = collectCameraStageAlerts(hazards, 0.93, alerted);
  assert.equal(near.length, 1);
  assert.equal(near[0].stage, 'near');
  assert.equal(near[0].alertKey, 'camera:cam-1:near');
  assert.equal(near[0].voiceText, 'Камера, 100 метрів');
  assert.equal(near[0].message, '📸 Через 70 м камера (обмеження 50 км/год)');

  alerted.add(near[0].alertKey);
  assert.equal(collectCameraStageAlerts(hazards, 0.98, alerted).length, 0, '100 м — лише 1 раз');
  assert.equal(
    collectCameraStageAlerts(hazards, 1.2, alerted).length,
    0,
    'позаду камери попереджень немає',
  );

  // Якщо GPS одразу показав < 100 м, озвучуємо лише ближній етап.
  const jumped = collectCameraStageAlerts(hazards, 0.95, new Set());
  assert.equal(jumped.length, 1);
  assert.equal(jumped[0].stage, 'near');
});

// Етап 14: маршрут ~21,4 км на схід (30.0 → 30.3) з трьома оціненими трасами.
const QUALITY_ROUTE = {
  geometry: {
    type: 'LineString',
    coordinates: [
      [30.0, 50.0],
      [30.1, 50.0],
      [30.2, 50.0],
      [30.3, 50.0],
    ],
  },
};
const QUALITY_ROADS = [
  {
    type: 'Feature',
    id: 'good-road',
    properties: { id: 'good-road', rating: 4.5 },
    geometry: { type: 'LineString', coordinates: [[30.0, 50.0], [30.1, 50.0]] },
  },
  {
    type: 'Feature',
    id: 'fair-road',
    properties: { id: 'fair-road', rating: 3.2 },
    geometry: { type: 'LineString', coordinates: [[30.1, 50.0], [30.2, 50.0]] },
  },
  {
    type: 'Feature',
    id: 'poor-road',
    properties: { id: 'poor-road', rating: 2.0 },
    geometry: { type: 'LineString', coordinates: [[30.2, 50.0], [30.3, 50.0]] },
  },
];

test('navigationService: кольори й категорії якості покриття за рейтингом (етап 14)', () => {
  assert.equal(getRouteQualityTier(4.0), 'good');
  assert.equal(getRouteQualityTier(5), 'good');
  assert.equal(getRouteQualityTier(3.9), 'fair');
  assert.equal(getRouteQualityTier(2.5), 'fair');
  assert.equal(getRouteQualityTier(2.49), 'poor');
  assert.equal(getRouteQualityTier(null), 'unknown');
  assert.equal(getRouteQualityTier(Number.NaN), 'unknown');
  assert.equal(getRouteQualityColor(4.2), '#22c55e');
  assert.equal(getRouteQualityColor(3.1), '#eab308');
  assert.equal(getRouteQualityColor(2.1), '#ef4444');
  assert.equal(getRouteQualityColor(null), '#2563eb');
  assert.equal(ROUTE_PASSED_COLOR, '#64748b');
  assert.equal(ROUTE_PASSED_OPACITY, 0.4);
});

test('navigationService: buildRouteQualitySegments фарбує маршрут за рейтингом трас під ним', () => {
  assert.deepEqual(buildRouteQualitySegments({ geometry: { type: 'LineString', coordinates: [] } }, QUALITY_ROADS), []);

  const index = buildRoadQualityIndex(QUALITY_ROADS);
  const segments = buildRouteQualitySegments(QUALITY_ROUTE, QUALITY_ROADS, index);
  assert.equal(segments.length, 3, `має бути 3 сегменти, отримано ${segments.length}`);
  assert.deepEqual(
    segments.map((segment) => segment.tier),
    ['good', 'fair', 'poor'],
  );
  assert.deepEqual(
    segments.map((segment) => segment.color),
    ['#22c55e', '#eab308', '#ef4444'],
  );

  const totalKm = segments[segments.length - 1].endKm;
  assert.ok(Math.abs(totalKm - 21.4) < 0.5, `totalKm=${totalKm}`);
  assert.ok(Math.abs(segments[0].startKm - 0) < 1e-9);
  for (let i = 1; i < segments.length; i += 1) {
    assert.ok(Math.abs(segments[i].startKm - segments[i - 1].endKm) < 1e-9);
    assert.ok(Math.abs(segments[i].startKm - (totalKm * i) / 3) < 0.35);
  }
  for (const segment of segments) {
    assert.equal(segment.geometry.type, 'LineString');
    assert.ok(segment.geometry.coordinates.length >= 2);
    assert.ok(typeof segment.rating === 'number' && segment.rating > 0);
  }
  assert.ok(Math.abs(segments[0].rating - 4.5) < 0.01);
  assert.ok(Math.abs(segments[1].rating - 3.2) < 0.01);
  assert.ok(Math.abs(segments[2].rating - 2.0) < 0.01);

  // Без даних про траси маршрут лишається нейтрально-синім одним сегментом.
  const unknown = buildRouteQualitySegments(QUALITY_ROUTE, []);
  assert.equal(unknown.length, 1);
  assert.equal(unknown[0].tier, 'unknown');
  assert.equal(unknown[0].color, '#2563eb');
  assert.equal(unknown[0].rating, null);
});

test('navigationService: splitRouteSegmentsAtProgress «стирає» пройдену частину маршруту', () => {
  const segments = buildRouteQualitySegments(QUALITY_ROUTE, QUALITY_ROADS);
  const totalKm = segments[segments.length - 1].endKm;
  const progressKm = totalKm / 3 + 2; // у жовтому сегменті

  const before = splitRouteSegmentsAtProgress(QUALITY_ROUTE, segments, null);
  assert.equal(before.features.length, 3);
  assert.ok(before.features.every((feature) => feature.properties.passed === false));
  assert.ok(before.features.every((feature) => feature.properties.opacity === 1));
  assert.deepEqual(
    before.features.map((feature) => feature.properties.color),
    ['#22c55e', '#eab308', '#ef4444'],
  );

  const split = splitRouteSegmentsAtProgress(QUALITY_ROUTE, segments, progressKm);
  const passed = split.features.filter((feature) => feature.properties.passed);
  const ahead = split.features.filter((feature) => !feature.properties.passed);
  assert.equal(passed.length, 2, 'пройдено: зелений сегмент + частина жовтого');
  assert.equal(ahead.length, 2, 'попереду: частина жовтого + червоний');
  for (const feature of passed) {
    assert.equal(feature.properties.color, ROUTE_PASSED_COLOR);
    assert.equal(feature.properties.opacity, ROUTE_PASSED_OPACITY);
    assert.equal(feature.properties.tier, 'passed');
    assert.ok(feature.geometry.coordinates.length >= 2);
  }
  assert.deepEqual(
    ahead.map((feature) => feature.properties.color),
    ['#eab308', '#ef4444'],
  );
  assert.ok(ahead.every((feature) => feature.properties.opacity === 1));

  // Межа між пройденою та майбутньою частинами проходить через точку на ~9,16 км.
  const expectedLon = 30 + 0.3 * ((totalKm / 3 + 2) / totalKm);
  const lastPassed = passed[passed.length - 1].geometry.coordinates;
  const firstAhead = ahead[0].geometry.coordinates;
  const passedEnd = lastPassed[lastPassed.length - 1];
  const aheadStart = firstAhead[0];
  assert.ok(Math.abs(passedEnd[0] - expectedLon) < 0.01, `passedEnd=${passedEnd[0]}`);
  assert.ok(Math.abs(aheadStart[0] - expectedLon) < 0.01, `aheadStart=${aheadStart[0]}`);

  // Прогрес на старті — ще нічого не пройдено; на фініші — усе сіре.
  const atStart = splitRouteSegmentsAtProgress(QUALITY_ROUTE, segments, 0);
  assert.equal(atStart.features.filter((feature) => feature.properties.passed).length, 0);
  const atFinish = splitRouteSegmentsAtProgress(QUALITY_ROUTE, segments, totalKm + 100);
  assert.equal(atFinish.features.length, 3);
  assert.ok(atFinish.features.every((feature) => feature.properties.passed === true));

  assert.deepEqual(splitRouteSegmentsAtProgress(QUALITY_ROUTE, [], 5).features, []);
});
