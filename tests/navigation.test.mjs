import test from 'node:test';
import assert from 'node:assert/strict';

import {
  NAV_ALERT_DISTANCE_METERS,
  NAV_COURSE_PITCH,
  NAV_COURSE_ZOOM,
  NAV_SNAP_RADIUS_METERS,
  acquireScreenWakeLock,
  buildCameraAlertMessage,
  buildEventAlertMessage,
  collectPendingNavigationAlerts,
  collectRouteHazards,
  computeRouteProgress,
  formatNavRemaining,
  getDriverDisplayPosition,
  interpolateHeading,
  normalizeHeading,
  playNavigationBeep,
  resolveDriverHeading,
  shortestHeadingDelta,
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
});
