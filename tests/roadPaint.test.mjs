import test from 'node:test';
import assert from 'node:assert/strict';

import {
  DEFAULT_PAINT_STATUS_ID,
  MAX_PAINT_ROAD_IDS,
  PAINT_MAX_BONUS_POINTS,
  PAINT_POINTS_PER_SEGMENT,
  PAINT_ROUTE_CORRIDOR_METERS,
  PAINT_STATUSES,
  calculatePaintBonusPoints,
  collectPaintIdsFromFeatures,
  findPaintSegmentsAlongRoute,
  formatPaintSaveLabel,
  formatPaintSuccessNotice,
  getPaintHint,
  getPaintStatus,
  getPaintStatusByRating,
  isPaintRating,
  parsePaintBatchPayload,
  parsePaintRouteGeometryResponse,
  parseSubmitRoadPaintResult,
} from '../src/services/roadPaintService.ts';

function makeRoad(id, coordinates, overrides = {}) {
  return {
    type: 'Feature',
    id,
    properties: {
      id,
      ref: 'Т-01-01',
      name: 'Тестова дорога',
      region: 'Україна',
      rating: 3,
      ratingsCount: 0,
      ...overrides,
    },
    geometry: { type: 'LineString', coordinates },
  };
}

const ROUTE = {
  type: 'LineString',
  coordinates: [
    [30.0, 50.0],
    [30.02, 50.0],
  ],
};

test('roadPaint: статуси оцінки відрізка відповідають ТЗ', () => {
  assert.equal(PAINT_STATUSES.length, 3);
  assert.equal(DEFAULT_PAINT_STATUS_ID, 'good');
  assert.deepEqual(
    PAINT_STATUSES.map((status) => [status.label, status.rating, status.color]),
    [
      ['Гарна дорога', 4.5, '#22c55e'],
      ['Є ями / Середня', 3, '#eab308'],
      ['Розбита / Ями', 1.5, '#ef4444'],
    ],
  );
  assert.equal(getPaintStatus('fair').rating, 3);
  assert.equal(isPaintRating(4.5), true);
  assert.equal(isPaintRating(3), true);
  assert.equal(isPaintRating(1.5), true);
  assert.equal(isPaintRating(4), false);
  assert.equal(isPaintRating(0), false);
  assert.equal(getPaintStatusByRating(1.5)?.id, 'poor');
  assert.equal(getPaintStatusByRating(5), null);
});

test('roadPaint: українські підказки кроків і тексти кнопок', () => {
  assert.equal(MAX_PAINT_ROAD_IDS, 50);
  assert.equal(
    getPaintHint({ selectionMode: 'route', selectedCount: 0, hasStartPoint: false, isRouting: false }),
    'Тисніть на початок ділянки на дорозі',
  );
  assert.equal(
    getPaintHint({ selectionMode: 'route', selectedCount: 0, hasStartPoint: true, isRouting: false }),
    'Тепер тисніть на кінець ділянки',
  );
  assert.match(
    getPaintHint({ selectionMode: 'route', selectedCount: 0, hasStartPoint: false, isRouting: true }),
    /Будуємо маршрут/,
  );
  assert.match(
    getPaintHint({ selectionMode: 'route', selectedCount: 3, hasStartPoint: false, isRouting: false }),
    /3/,
  );
  assert.equal(
    getPaintHint({ selectionMode: 'brush', selectedCount: 0, hasStartPoint: false, isRouting: false }),
    'Затисніть палець або мишку й ведіть уздовж дороги',
  );
  assert.match(
    getPaintHint({ selectionMode: 'brush', selectedCount: 2, hasStartPoint: false, isRouting: false }),
    /2/,
  );
  assert.equal(formatPaintSaveLabel(1), 'Зберегти для 1 ділянок');
  assert.equal(formatPaintSaveLabel(12), 'Зберегти для 12 ділянок');
  assert.equal(
    formatPaintSuccessNotice(4),
    '✅ Дякуємо! Оновлено стан 4 ділянок дороги',
  );
});

test('roadPaint: бонусні бали обмежені максимумом за пакет', () => {
  assert.equal(PAINT_ROUTE_CORRIDOR_METERS, 40);
  assert.equal(PAINT_POINTS_PER_SEGMENT, 5);
  assert.equal(PAINT_MAX_BONUS_POINTS, 50);
  assert.equal(calculatePaintBonusPoints(0), 0);
  assert.equal(calculatePaintBonusPoints(1), 5);
  assert.equal(calculatePaintBonusPoints(10), 50);
  assert.equal(calculatePaintBonusPoints(100), 50);
});

test('roadPaint: пошук сегментів, що перетинаються або ближче 40 м до маршруту', () => {
  const roads = [
    makeRoad('parallel-near', [
      [30.003, 50.00022],
      [30.01, 50.00022],
    ]),
    makeRoad('crossing', [
      [30.005, 49.999],
      [30.005, 50.001],
    ]),
    makeRoad('on-route', [
      [30.001, 50.0],
      [30.004, 50.0],
    ]),
    makeRoad('parallel-far', [
      [30.003, 50.0005],
      [30.01, 50.0005],
    ]),
    makeRoad('unrelated', [
      [31.0, 49.0],
      [31.1, 49.0],
    ]),
  ];

  assert.deepEqual(findPaintSegmentsAlongRoute(ROUTE, roads), [
    'parallel-near',
    'crossing',
    'on-route',
  ]);
  assert.deepEqual(findPaintSegmentsAlongRoute(ROUTE, roads, 10), [
    'crossing',
    'on-route',
  ]);
  assert.deepEqual(findPaintSegmentsAlongRoute(ROUTE, []), []);
});

test('roadPaint: довга дорога поруч із коротким маршрутом теж знаходиться', () => {
  // Дорога проходить за 25 м від маршруту, але її власні вершини далеко від маршруту.
  const longRoad = makeRoad('long-parallel', [
    [29.9, 50.00022],
    [30.1, 50.00022],
  ]);
  assert.deepEqual(findPaintSegmentsAlongRoute(ROUTE, [longRoad]), ['long-parallel']);
});

test('roadPaint: унікальні id із queryRenderedFeatures', () => {
  const ids = collectPaintIdsFromFeatures([
    { id: 'a', properties: { id: 'a' } },
    { id: 'b', properties: { id: ' b ' } },
    { id: 'a', properties: { id: 'a' } },
    { properties: { id: '' } },
    { id: 123, properties: null },
    { properties: { id: 'c'.repeat(65) } },
    null,
  ]);
  assert.deepEqual(ids, ['a', 'b']);
});

test('roadPaint: розбір відповіді /api/route для геометрії маршруту', () => {
  const geometry = parsePaintRouteGeometryResponse({
    code: 'Ok',
    routes: [
      {
        geometry: {
          type: 'LineString',
          coordinates: [
            [30.52, 50.45],
            [30.53, 50.46],
          ],
        },
      },
    ],
  });
  assert.deepEqual(geometry, {
    type: 'LineString',
    coordinates: [
      [30.52, 50.45],
      [30.53, 50.46],
    ],
  });
  assert.equal(parsePaintRouteGeometryResponse(null), null);
  assert.equal(parsePaintRouteGeometryResponse({ routes: [] }), null);
  assert.equal(
    parsePaintRouteGeometryResponse({ routes: [{ geometry: { type: 'Point', coordinates: [1, 2] } }] }),
    null,
  );
});

test('roadPaint: серверна валідація пакетного запиту оцінки відрізка', () => {
  const deviceId = 'A1B2C3D4-E5F6-4789-8ABC-DEF012345678';
  const valid = {
    roadIds: [' m-03-1 ', 'm-03-2', 'm-03-1'],
    rating: 4.5,
    device_id: deviceId,
  };

  const parsed = parsePaintBatchPayload(valid);
  assert.equal(parsed.ok, true);
  if (parsed.ok) {
    assert.deepEqual(parsed.payload, {
      roadIds: ['m-03-1', 'm-03-2'],
      rating: 4.5,
      deviceId: deviceId.toLowerCase(),
    });
  }

  const camel = parsePaintBatchPayload({ ...valid, deviceId });
  assert.equal(camel.ok, true);

  const snakeRating = parsePaintBatchPayload({ ...valid, rating: 3.0 });
  assert.equal(snakeRating.ok, true);

  const cases = [
    [null, /формат/i],
    [{ ...valid, roadIds: [] }, /ділянк/i],
    [{ ...valid, roadIds: 'm-03-1' }, /ділянк/i],
    [
      {
        ...valid,
        roadIds: Array.from({ length: MAX_PAINT_ROAD_IDS + 1 }, (_, index) => `road-${index}`),
      },
      /багато/i,
    ],
    [{ ...valid, roadIds: [''] }, /ідентифікатор ділянки/i],
    [{ ...valid, rating: 4 }, /оцінка/i],
    [{ ...valid, rating: 5 }, /оцінка/i],
    [{ ...valid, deviceId: 'not-uuid', device_id: undefined }, /пристрою/i],
    [{ ...valid, deviceId: undefined, device_id: undefined }, /пристрою/i],
  ];

  for (const [payload, pattern] of cases) {
    const result = parsePaintBatchPayload(payload);
    assert.equal(result.ok, false);
    if (!result.ok) assert.match(result.error, pattern);
  }
});

test('roadPaint: розбір відповіді RPC submit_road_paint', () => {
  const deviceId = 'a1b2c3d4-e5f6-4789-8abc-def012345678';
  const result = parseSubmitRoadPaintResult(
    [
      {
        segments: [
          { roadId: 'm-03-1', rating: '4.50', reportsCount: 2, reportId: 10 },
          { roadId: 'm-03-2', rating: 4.5, reportsCount: '1' },
        ],
        driver: {
          device_id: deviceId,
          nickname: 'Тестовий водій',
          points: '15',
          weekly_points: 15,
          reports_count: 2,
          helpful_votes: 0,
        },
        points_awarded: 10,
      },
    ],
    deviceId,
  );

  assert.deepEqual(result.segments, [
    { roadId: 'm-03-1', rating: 4.5, reportsCount: 2, reportId: 10 },
    { roadId: 'm-03-2', rating: 4.5, reportsCount: 1, reportId: null },
  ]);
  assert.equal(result.pointsAwarded, 10);
  assert.equal(result.driver?.points, 15);
  assert.equal(result.driver?.nickname, 'Тестовий водій');

  assert.throws(() => parseSubmitRoadPaintResult(null, deviceId), /некоректну відповідь/i);
  assert.throws(
    () => parseSubmitRoadPaintResult({ segments: [], driver: null, points_awarded: 0 }, deviceId),
    /некоректну відповідь/i,
  );
});
