import test from 'node:test';
import assert from 'node:assert/strict';

import {
  ANTI_SPOOF_MAX_ROUTE_DISTANCE_METERS,
  ANTI_SPOOF_SPEED_LIMIT_KMH,
  DEAD_RECKONING_DEFAULT_CITY_KMH,
  DEAD_RECKONING_DEFAULT_HIGHWAY_KMH,
  DEAD_RECKONING_RECOVERY_POINTS,
  DEAD_RECKONING_RECOVERY_RADIUS_METERS,
  DEAD_RECKONING_SPEED_MAX_KMH,
  DEAD_RECKONING_SPEED_MIN_KMH,
  DEAD_RECKONING_TICK_MS,
  GPS_LOSS_TIMEOUT_MS,
  adjustVirtualSpeedKmh,
  advanceDeadReckoning,
  applyDeviceMotionToSpeedKmh,
  buildDeadReckoningFix,
  buildDeadReckoningProgress,
  checkGpsSpoofing,
  computeInstantSpeedKmh,
  findNearestRouteKm,
  getDefaultCruiseSpeedKmh,
  selectVirtualSpeedKmh,
  shouldExitDeadReckoning,
  updateRecoveryStreak,
} from '../src/services/deadReckoningService.ts';

// Пряма ділянка ~14.3 км на схід уздовж 50° пн. ш. (30.0 → 30.2).
const ROUTE = {
  id: 'route-dr',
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
};

test('deadReckoning: константи етапу 19 відповідають вимогам', () => {
  assert.equal(ANTI_SPOOF_MAX_ROUTE_DISTANCE_METERS, 500);
  assert.equal(ANTI_SPOOF_SPEED_LIMIT_KMH, 220);
  assert.equal(GPS_LOSS_TIMEOUT_MS, 5000);
  assert.equal(DEAD_RECKONING_TICK_MS, 500);
  assert.equal(DEAD_RECKONING_RECOVERY_POINTS, 3);
  assert.equal(DEAD_RECKONING_RECOVERY_RADIUS_METERS, 150);
  assert.equal(DEAD_RECKONING_DEFAULT_HIGHWAY_KMH, 80);
  assert.equal(DEAD_RECKONING_DEFAULT_CITY_KMH, 50);
});

test('deadReckoning: крейсерська швидкість за замовчуванням — траса 80 або місто 50', () => {
  assert.equal(getDefaultCruiseSpeedKmh({ distance: 100000, duration: 3600 }), 80);
  assert.equal(getDefaultCruiseSpeedKmh({ distance: 14300, duration: 1200 }), 50);
  assert.equal(getDefaultCruiseSpeedKmh({ distance: 0, duration: 0 }), 50);
});

test('deadReckoning: миттєва швидкість між точками GPS рахується у км/год', () => {
  const speed = computeInstantSpeedKmh(
    { lon: 30.05, lat: 50, timestamp: 0 },
    { lon: 30.0505, lat: 50, timestamp: 3000 },
  );
  assert.ok(speed !== null && speed > 30 && speed < 60, `speed=${speed}`);
  assert.equal(
    computeInstantSpeedKmh(
      { lon: 30.05, lat: 50, timestamp: 1000 },
      { lon: 30.05, lat: 50, timestamp: 1000 },
    ),
    null,
  );
});

test('deadReckoning: антиспуфінг відкидає стрибок швидкості понад 220 км/год', () => {
  const verdict = checkGpsSpoofing({
    fix: { lon: 30.06, lat: 50, timestamp: 2000 },
    previousValidFix: { lon: 30.05, lat: 50, timestamp: 0 },
    distanceToRouteMeters: 10,
    wasFollowingRoute: true,
  });
  assert.equal(verdict.rejected, true);
  assert.equal(verdict.reason, 'speed-jump');
  assert.ok(verdict.speedKmh > 220);
});

test('deadReckoning: антиспуфінг відкидає точку далі 500 м від маршруту, якщо водій уже їхав по ньому', () => {
  const offRoute = checkGpsSpoofing({
    fix: { lon: 30.0505, lat: 50, timestamp: 3000 },
    previousValidFix: { lon: 30.05, lat: 50, timestamp: 0 },
    distanceToRouteMeters: 620,
    wasFollowingRoute: true,
  });
  assert.equal(offRoute.rejected, true);
  assert.equal(offRoute.reason, 'off-route');

  const beforeRoute = checkGpsSpoofing({
    fix: { lon: 30.0505, lat: 50, timestamp: 3000 },
    previousValidFix: { lon: 30.05, lat: 50, timestamp: 0 },
    distanceToRouteMeters: 620,
    wasFollowingRoute: false,
  });
  assert.equal(beforeRoute.rejected, false);

  const nearRoute = checkGpsSpoofing({
    fix: { lon: 30.0505, lat: 50, timestamp: 3000 },
    previousValidFix: { lon: 30.05, lat: 50, timestamp: 0 },
    distanceToRouteMeters: 400,
    wasFollowingRoute: true,
  });
  assert.equal(nearRoute.rejected, false);
});

test('deadReckoning: вихід із режиму без GPS після 3 валідних точок у радіусі 150 м', () => {
  let streak = 0;
  streak = updateRecoveryStreak(streak, 100);
  assert.equal(streak, 1);
  assert.equal(shouldExitDeadReckoning(streak), false);
  streak = updateRecoveryStreak(streak, 120);
  assert.equal(streak, 2);
  streak = updateRecoveryStreak(streak, 150);
  assert.equal(streak, 3);
  assert.equal(shouldExitDeadReckoning(streak), true);

  assert.equal(updateRecoveryStreak(2, 151), 0);
  assert.equal(updateRecoveryStreak(2, 500), 0);
});

test('deadReckoning: вибір віртуальної швидкості — спадок GPS або дефолт 80/50', () => {
  assert.deepEqual(selectVirtualSpeedKmh(4, 80), { speedKmh: 80, usedDefault: true });
  assert.deepEqual(selectVirtualSpeedKmh(null, 50), { speedKmh: 50, usedDefault: true });
  assert.deepEqual(selectVirtualSpeedKmh(65, 80), { speedKmh: 65, usedDefault: false });
  assert.equal(selectVirtualSpeedKmh(500, 80).speedKmh, DEAD_RECKONING_SPEED_MAX_KMH);
});

test('deadReckoning: ручне підстроювання швидкості ±10 км/год з обмеженнями', () => {
  assert.equal(adjustVirtualSpeedKmh(80, -10), 70);
  assert.equal(adjustVirtualSpeedKmh(80, 10), 90);
  assert.equal(adjustVirtualSpeedKmh(15, -10), DEAD_RECKONING_SPEED_MIN_KMH);
  assert.equal(adjustVirtualSpeedKmh(195, 10), DEAD_RECKONING_SPEED_MAX_KMH);
});

test('deadReckoning: акселерометр знижує швидкість при гальмуванні й повертає до крейсерської при розгоні', () => {
  const braking = applyDeviceMotionToSpeedKmh(80, 80, {
    acceleration: { x: 0, y: -4, z: 0 },
  });
  assert.ok(braking < 80, `braking=${braking}`);
  assert.ok(braking >= DEAD_RECKONING_SPEED_MIN_KMH);

  const accelerating = applyDeviceMotionToSpeedKmh(40, 80, {
    acceleration: { x: 0, y: 3, z: 0 },
  });
  assert.ok(accelerating > 40 && accelerating <= 80, `accelerating=${accelerating}`);

  assert.equal(applyDeviceMotionToSpeedKmh(60, 80, null), 60);
  assert.equal(
    applyDeviceMotionToSpeedKmh(DEAD_RECKONING_SPEED_MIN_KMH, 80, {
      acceleration: { x: 0, y: -9, z: 0 },
    }),
    DEAD_RECKONING_SPEED_MIN_KMH,
  );
});

test('deadReckoning: @turf/along просуває точку строго вперед на (швидкість / 3600) * 0.5 км', () => {
  const next = advanceDeadReckoning({
    route: ROUTE,
    currentKm: 1,
    speedKmh: 80,
    deltaMs: 500,
  });
  assert.ok(next, 'очікуємо точку на маршруті');
  assert.ok(Math.abs(next.km - (1 + (80 / 3600) * 0.5)) < 1e-9, `km=${next.km}`);
  assert.equal(next.finished, false);
  assert.ok(next.lon > 30.0 && next.lon < 30.1);
  assert.ok(Math.abs(next.lat - 50) < 1e-4);
  assert.ok(Math.abs(next.heading - 90) < 1, `heading=${next.heading}`);
});

test('deadReckoning: просування зупиняється на фініші й не виходить за межі маршруту', () => {
  const total = buildDeadReckoningProgress(ROUTE, 0)?.totalKm;
  assert.ok(total !== undefined && total > 14 && total < 15);
  const done = advanceDeadReckoning({
    route: ROUTE,
    currentKm: total - 0.001,
    speedKmh: 80,
    deltaMs: 500,
  });
  assert.ok(done);
  assert.equal(done.finished, true);
  assert.ok(Math.abs(done.km - total) < 1e-9);
});

test('deadReckoning: прогрес і фіксація на маршруті для стрілки та HUD', () => {
  const progress = buildDeadReckoningProgress(ROUTE, 7.15);
  assert.ok(progress);
  assert.equal(progress.isSnapped, true);
  assert.equal(progress.distanceToRouteMeters, 0);
  assert.ok(Math.abs(progress.progressKm - 7.15) < 1e-9);
  assert.ok(Math.abs(progress.remainingKm - (progress.totalKm - 7.15)) < 1e-9);
  assert.ok(Math.abs(progress.remainingMinutes - 10) <= 1);
  assert.ok(Math.abs(progress.snapped[0] - 30.1) < 0.01);
  assert.ok(Math.abs(progress.routeHeading - 90) < 1);

  const fix = buildDeadReckoningFix(ROUTE, 7.15, 80, 12, 123456);
  assert.ok(fix);
  assert.equal(fix.accuracy, 12);
  assert.equal(fix.timestamp, 123456);
  assert.ok(Math.abs((fix.speed ?? 0) - 80 / 3.6) < 1e-6);
  assert.ok(Math.abs((fix.heading ?? 0) - 90) < 1);
});

test('deadReckoning: «Я тут» знаходить найближчий кілометр маршруту від центру карти', () => {
  const nearest = findNearestRouteKm(ROUTE, 30.1, 50.001);
  assert.ok(nearest);
  assert.ok(nearest.km > 6.9 && nearest.km < 7.4, `km=${nearest.km}`);
  assert.ok(nearest.distanceToRouteMeters > 100 && nearest.distanceToRouteMeters < 120);
});

test('deadReckoning: некоректна геометрія не ламає сервіс', () => {
  const broken = { geometry: { type: 'LineString', coordinates: [] }, duration: 100 };
  assert.equal(buildDeadReckoningProgress(broken, 1), null);
  assert.equal(buildDeadReckoningFix(broken, 1, 80), null);
  assert.equal(
    advanceDeadReckoning({ route: broken, currentKm: 0, speedKmh: 80, deltaMs: 500 }),
    null,
  );
  assert.equal(findNearestRouteKm(broken, 30, 50), null);
});
