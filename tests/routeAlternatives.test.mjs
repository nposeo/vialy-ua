import test from 'node:test';
import assert from 'node:assert/strict';
import { bearing, distance, midpoint, point } from '@turf/turf';

import {
  EXTENDED_ROUTE_MIN_DISTANCE_KM,
  dedupeAndSortRoutes,
  generateExtendedViaWaypoints,
  getAlternativeRoutes,
  getCycledAltIndex,
  getShortestRoute,
  isDuplicateRoute,
} from '../src/lib/routeAlternatives.ts';

test('routeAlternatives: дублікати визначаються за різницею distance і duration < 3%', () => {
  const base = { distance: 10000, duration: 600 };
  assert.equal(isDuplicateRoute(base, { distance: 10100, duration: 610 }), true);
  // Різниця distance < 3%, але duration >= 3% — це різні маршрути.
  assert.equal(isDuplicateRoute(base, { distance: 10100, duration: 630 }), false);
  // Різниця distance >= 3%, але duration < 3% — теж різні маршрути.
  assert.equal(isDuplicateRoute(base, { distance: 10400, duration: 610 }), false);
});

test('routeAlternatives: dedupeAndSortRoutes видаляє дублікати й сортує за distance', () => {
  const routes = [
    { id: 'c', distance: 12000, duration: 900 },
    { id: 'a', distance: 10000, duration: 600 },
    { id: 'dup-a', distance: 10100, duration: 610 },
    { id: 'b', distance: 11000, duration: 605 },
    { id: 'dup-b', distance: 11050, duration: 620 },
  ];

  assert.deepEqual(
    dedupeAndSortRoutes(routes).map((route) => route.id),
    ['a', 'b', 'c'],
  );
});

test('routeAlternatives: getAlternativeRoutes виключає найкоротший і сортує решту', () => {
  const routes = [
    { id: 'long', distance: 13000, duration: 900 },
    { id: 'short', distance: 10000, duration: 600 },
    { id: 'mid', distance: 11500, duration: 750 },
  ];

  assert.equal(getShortestRoute(routes)?.id, 'short');
  assert.deepEqual(
    getAlternativeRoutes(routes).map((route) => route.id),
    ['mid', 'long'],
  );
  assert.deepEqual(getAlternativeRoutes([]), []);
  assert.deepEqual(getAlternativeRoutes([{ id: 'only', distance: 5000, duration: 300 }]), []);
});

test('routeAlternatives: getCycledAltIndex зациклює варіанти по колу', () => {
  assert.equal(getCycledAltIndex(0, 3), 1);
  assert.equal(getCycledAltIndex(2, 3), 0);
  assert.equal(getCycledAltIndex(0, 1), 0);
  assert.equal(getCycledAltIndex(0, 0), 0);
});

test('routeAlternatives: generateExtendedViaWaypoints не генерує точки для коротких маршрутів', () => {
  assert.equal(EXTENDED_ROUTE_MIN_DISTANCE_KM, 40);
  const waypoints = generateExtendedViaWaypoints(
    { lng: 30, lat: 50 },
    { lng: 30.1, lat: 50 },
  );
  assert.deepEqual(waypoints, []);
});

test('routeAlternatives: generateExtendedViaWaypoints створює дві точки на 25–35 км вліво/вправо', () => {
  const origin = { lng: 30, lat: 50 };
  const destination = { lng: 32, lat: 50 };
  const waypoints = generateExtendedViaWaypoints(origin, destination);
  assert.equal(waypoints.length, 2);

  const start = point([origin.lng, origin.lat]);
  const end = point([destination.lng, destination.lat]);
  const center = midpoint(start, end);
  const routeBearing = bearing(start, end);

  for (const waypoint of waypoints) {
    const distanceKm = distance(center, point([waypoint.lng, waypoint.lat]), {
      units: 'kilometers',
    });
    assert.ok(distanceKm >= 25 && distanceKm <= 35, `offset=${distanceKm}`);
  }

  const firstBearing = bearing(center, point([waypoints[0].lng, waypoints[0].lat]));
  const secondBearing = bearing(center, point([waypoints[1].lng, waypoints[1].lat]));
  const normalize = (deg) => ((deg % 360) + 360) % 360;
  assert.ok(Math.abs(normalize(firstBearing - routeBearing) - 90) < 2);
  assert.ok(Math.abs(normalize(secondBearing - routeBearing) - 270) < 2);
});
