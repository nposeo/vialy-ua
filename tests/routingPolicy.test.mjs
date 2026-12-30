import test from 'node:test';
import assert from 'node:assert/strict';
import { lineString } from '@turf/turf';

import {
  BRIDGE_MATCH_RADIUS_KM,
  CLOSED_BRIDGE_DURATION_PENALTY_SECONDS,
  findClosedBridgesOnRoute,
  findDetourBridgeForClosedRoutes,
  findNearestOpenBridge,
  getRouteDurationPenaltySeconds,
} from '../src/lib/routeBridgePolicy.ts';

function makeBridge(overrides) {
  return {
    id: 'bridge-1',
    city: 'kyiv',
    name: 'Тестовий міст',
    lat: 50,
    lng: 30.05,
    rightBank: 'open',
    leftBank: 'open',
    publicTransport: 'open',
    metro: 'none',
    pedestrian: 'open',
    comment: null,
    updatedAt: '2026-12-30T00:00:00.000Z',
    sourceName: null,
    ...overrides,
  };
}

// Горизонтальна лінія ~7 км на схід уздовж 50° пн. ш.
const ROUTE_LINE = lineString([
  [30.0, 50.0],
  [30.1, 50.0],
]);

test('routingPolicy: радіус перекритого мосту 120 м і штраф +10 годин', () => {
  assert.equal(BRIDGE_MATCH_RADIUS_KM, 0.12);
  assert.equal(CLOSED_BRIDGE_DURATION_PENALTY_SECONDS, 10 * 60 * 60);
  assert.equal(getRouteDurationPenaltySeconds([]), 0);
  assert.equal(getRouteDurationPenaltySeconds([{ id: 'a', name: 'Міст' }]), 36000);
});

test('routingPolicy: findClosedBridgesOnRoute бере мости в радіусі 120 м і лише закриті', () => {
  const nearClosed = makeBridge({
    id: 'near-closed',
    name: 'Близький закритий',
    lng: 30.05,
    // ~0.0008° широти ≈ 89 м — у межах 120 м
    lat: 50.0008,
    rightBank: 'closed',
  });
  const farClosed = makeBridge({
    id: 'far-closed',
    name: 'Далекий закритий',
    lng: 30.05,
    // ~0.0015° широти ≈ 167 м — поза межами 120 м
    lat: 50.0015,
    leftBank: 'closed',
  });
  const nearOpen = makeBridge({
    id: 'near-open',
    name: 'Відкритий поруч',
    lng: 30.05,
    lat: 50.0005,
  });

  const matches = findClosedBridgesOnRoute(ROUTE_LINE, [nearClosed, farClosed, nearOpen]);
  assert.deepEqual(matches, [{ id: 'near-closed', name: 'Близький закритий' }]);
});

test('routingPolicy: findNearestOpenBridge шукає лише відкритий міст того самого міста', () => {
  const closed = makeBridge({ id: 'closed', city: 'kyiv', lat: 50, lng: 30.5, rightBank: 'closed' });
  const fartherInKyiv = makeBridge({
    id: 'kyiv-open-far',
    city: 'kyiv',
    lat: 50.2,
    lng: 30.5,
  });
  const nearestInKyiv = makeBridge({
    id: 'kyiv-open-near',
    city: 'kyiv',
    lat: 50.05,
    lng: 30.5,
  });
  const closerInDnipro = makeBridge({
    id: 'dnipro-open',
    city: 'dnipro',
    lat: 50.001,
    lng: 30.5,
  });
  const anotherClosed = makeBridge({
    id: 'kyiv-closed-2',
    city: 'kyiv',
    lat: 50.01,
    lng: 30.5,
    leftBank: 'closed',
  });

  const nearest = findNearestOpenBridge(closed, [
    closed,
    fartherInKyiv,
    anotherClosed,
    closerInDnipro,
    nearestInKyiv,
  ]);
  assert.equal(nearest?.id, 'kyiv-open-near');

  assert.equal(
    findNearestOpenBridge(closed, [closed, anotherClosed]),
    null,
    'якщо відкритих мостів немає — null',
  );
});

test('routingPolicy: findDetourBridgeForClosedRoutes спрацьовує лише коли ВСІ альтернативи закриті', () => {
  const closed = makeBridge({ id: 'closed', city: 'kyiv', lat: 50, lng: 30.5, leftBank: 'closed' });
  const open = makeBridge({ id: 'open', city: 'kyiv', lat: 50.05, lng: 30.5 });
  const bridges = [closed, open];

  assert.equal(
    findDetourBridgeForClosedRoutes(
      [[{ id: 'open', name: 'Відкритий' }]],
      bridges,
    ),
    null,
    'якщо є альтернатива в обхід — waypoint не потрібен',
  );
  assert.equal(
    findDetourBridgeForClosedRoutes(
      [
        [{ id: 'closed', name: 'Закритий' }],
        [{ id: 'closed', name: 'Закритий' }],
      ],
      bridges,
    )?.id,
    'open',
    'усі альтернативи через закритий міст — шукаємо відкритий міст того ж міста',
  );
  assert.equal(
    findDetourBridgeForClosedRoutes(
      [[{ id: 'closed', name: 'Закритий' }]],
      [closed],
    ),
    null,
    'немає відкритого мосту — null',
  );
});
