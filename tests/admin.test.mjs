import test from 'node:test';
import assert from 'node:assert/strict';

import {
  ADMIN_SESSION_COOKIE,
  ADMIN_SESSION_MAX_AGE_SECONDS,
  ADMIN_SESSION_VALUE,
  isValidAdminSession,
  verifyAdminPassword,
} from '../src/lib/adminAuth.ts';
import {
  aggregateReportRatings,
  buildRoadSegmentCatalog,
  filterActiveEvents,
  mapAdminEventRow,
  mapAdminReportRow,
  parseAdminActionPayload,
  searchRoadSegments,
  sortReportsForModeration,
} from '../src/lib/adminModeration.ts';

test('adminAuth: cookie сесії адміністратора діє 7 днів', () => {
  assert.equal(ADMIN_SESSION_COOKIE, 'admin_session');
  assert.equal(ADMIN_SESSION_VALUE, 'true');
  assert.equal(ADMIN_SESSION_MAX_AGE_SECONDS, 7 * 24 * 60 * 60);
});

test('adminAuth: валідною є лише cookie admin_session=true', () => {
  assert.equal(isValidAdminSession('true'), true);
  assert.equal(isValidAdminSession('false'), false);
  assert.equal(isValidAdminSession('true '), false);
  assert.equal(isValidAdminSession(''), false);
  assert.equal(isValidAdminSession(undefined), false);
  assert.equal(isValidAdminSession(null), false);
});

test('adminAuth: пароль порівнюється з ADMIN_PASSWORD без витоку довжини', () => {
  assert.equal(verifyAdminPassword('s3cret-pass', 's3cret-pass'), true);
  assert.equal(verifyAdminPassword('s3cret-pass', 's3cret-pas'), false);
  assert.equal(verifyAdminPassword('S3cret-pass', 's3cret-pass'), false);
  assert.equal(verifyAdminPassword('', 's3cret-pass'), false);
  assert.equal(verifyAdminPassword('', ''), false);
  assert.equal(verifyAdminPassword('any', undefined), false);
  assert.equal(verifyAdminPassword(123, '123'), false);
  assert.equal(verifyAdminPassword(null, 's3cret-pass'), false);
});

test('adminModeration: середній рейтинг округлюється до 2 знаків, порожній список дає 0', () => {
  assert.deepEqual(aggregateReportRatings([]), { rating: 0, reportsCount: 0 });
  assert.deepEqual(aggregateReportRatings([5]), { rating: 5, reportsCount: 1 });
  assert.deepEqual(aggregateReportRatings([5, 4, 4]), { rating: 4.33, reportsCount: 3 });
  assert.deepEqual(aggregateReportRatings([1, 2]), { rating: 1.5, reportsCount: 2 });
  assert.deepEqual(aggregateReportRatings([5, Number.NaN, 3]), { rating: 4, reportsCount: 2 });
});

test('adminModeration: відгуки зі скаргами сортуються на початок', () => {
  const reports = [
    { id: 1, reportsFlag: 0, createdAt: '2026-12-24T10:00:00.000Z' },
    { id: 2, reportsFlag: 1, createdAt: '2026-12-24T08:00:00.000Z' },
    { id: 3, reportsFlag: 0, createdAt: '2026-12-24T12:00:00.000Z' },
    { id: 4, reportsFlag: 3, createdAt: '2026-12-24T09:00:00.000Z' },
  ];

  assert.deepEqual(
    sortReportsForModeration(reports).map((report) => report.id),
    [4, 2, 3, 1],
  );
});

test('adminModeration: активними є лише не приховані, не прострочені події з confirmations >= 0', () => {
  const now = Date.parse('2026-12-24T12:00:00.000Z');
  const events = [
    { id: 1, isHidden: false, confirmations: 0, expiresAt: '2026-12-24T13:00:00.000Z' },
    { id: 2, isHidden: true, confirmations: 2, expiresAt: '2026-12-24T13:00:00.000Z' },
    { id: 3, isHidden: false, confirmations: -1, expiresAt: '2026-12-24T13:00:00.000Z' },
    { id: 4, isHidden: false, confirmations: 1, expiresAt: '2026-12-24T11:59:59.000Z' },
    { id: 5, isHidden: false, confirmations: 1, expiresAt: '2026-12-24T12:00:00.000Z' },
    { id: 6, isHidden: false, confirmations: 1, expiresAt: '2026-12-24T14:00:00.000Z' },
  ];

  assert.deepEqual(
    filterActiveEvents(events, now).map((event) => event.id),
    [1, 6],
  );
});

test('adminModeration: parseAdminActionPayload приймає три дії та camelCase/snake_case', () => {
  assert.deepEqual(parseAdminActionPayload({ action: 'delete_report', id: 12 }), {
    ok: true,
    action: 'delete_report',
    id: 12,
  });
  assert.deepEqual(parseAdminActionPayload({ action: 'delete_report', id: '15' }), {
    ok: true,
    action: 'delete_report',
    id: 15,
  });
  assert.deepEqual(parseAdminActionPayload({ action: 'delete_event', id: 4 }), {
    ok: true,
    action: 'delete_event',
    id: 4,
  });
  assert.deepEqual(
    parseAdminActionPayload({
      action: 'update_road',
      roadId: ' h-08-53 ',
      rating: 4.567,
      reportsCount: 12,
    }),
    {
      ok: true,
      action: 'update_road',
      roadId: 'h-08-53',
      rating: 4.57,
      reportsCount: 12,
    },
  );
  assert.deepEqual(
    parseAdminActionPayload({
      type: 'update_road',
      road_id: 'h-08-53',
      rating: '3.5',
      reports_count: '7',
    }),
    {
      ok: true,
      action: 'update_road',
      roadId: 'h-08-53',
      rating: 3.5,
      reportsCount: 7,
    },
  );
});

test('adminModeration: parseAdminActionPayload відхиляє некоректні дії українською', () => {
  assert.deepEqual(parseAdminActionPayload(null), {
    ok: false,
    error: 'Некоректний запит.',
  });
  assert.equal(parseAdminActionPayload({ action: 'drop_table', id: 1 }).ok, false);

  for (const id of [0, -2, 1.5, 'abc', null, undefined]) {
    const parsed = parseAdminActionPayload({ action: 'delete_report', id });
    assert.equal(parsed.ok, false);
    assert.match(parsed.error, /ідентифікатор/i);
  }

  const missingRoad = parseAdminActionPayload({ action: 'update_road', rating: 4, reportsCount: 1 });
  assert.equal(missingRoad.ok, false);
  assert.match(missingRoad.error, /ділянку траси/i);

  for (const rating of [0.9, 5.1, Number.NaN, 'abc', '']) {
    const parsed = parseAdminActionPayload({
      action: 'update_road',
      roadId: 'h-08-53',
      rating,
      reportsCount: 1,
    });
    assert.equal(parsed.ok, false);
    assert.match(parsed.error, /Рейтинг має бути від 1\.0 до 5\.0/);
  }

  for (const reportsCount of [-1, 1.5, 'abc', '', null, undefined]) {
    const parsed = parseAdminActionPayload({
      action: 'update_road',
      roadId: 'h-08-53',
      rating: 4,
      reportsCount,
    });
    assert.equal(parsed.ok, false);
    assert.match(parsed.error, /Кількість оцінок/);
  }

  const okBoundary = parseAdminActionPayload({
    action: 'update_road',
    roadId: 'h-08-53',
    rating: 1,
    reportsCount: 0,
  });
  assert.equal(okBoundary.ok, true);

  const okMax = parseAdminActionPayload({
    action: 'update_road',
    roadId: 'h-08-53',
    rating: 5,
    reportsCount: 10,
  });
  assert.equal(okMax.ok, true);
});

test('adminModeration: пошук ділянок працює за індексом, назвою та id без урахування регістру', () => {
  const segments = [
    {
      id: 'h-08-53',
      ref: 'Н-08',
      name: 'Запорізьке шосе',
      region: 'Запоріжжя',
      roadClass: 'H',
      rating: 4.2,
      reportsCount: 0,
      hasOverride: false,
    },
    {
      id: 'm-05-1',
      ref: 'М-05',
      name: 'Київ — Одеса',
      region: 'Україна',
      roadClass: 'M',
      rating: 3.6,
      reportsCount: 0,
      hasOverride: false,
    },
    {
      id: 'm-05-2',
      ref: 'М-05',
      name: 'Київ — Одеса (ділянка 2)',
      region: 'Україна',
      roadClass: 'M',
      rating: 3.8,
      reportsCount: 0,
      hasOverride: false,
    },
  ];

  assert.deepEqual(searchRoadSegments(segments, 'н-08', 10).map((s) => s.id), ['h-08-53']);
  assert.deepEqual(searchRoadSegments(segments, '  шосе ', 10).map((s) => s.id), ['h-08-53']);
  assert.deepEqual(searchRoadSegments(segments, 'КИЇВ', 10).map((s) => s.id), ['m-05-1', 'm-05-2']);
  assert.deepEqual(searchRoadSegments(segments, 'м-05', 1).map((s) => s.id), ['m-05-1']);
  assert.deepEqual(searchRoadSegments(segments, 'h-08-53', 10).map((s) => s.id), ['h-08-53']);
  assert.deepEqual(searchRoadSegments(segments, '   ', 10), []);
  assert.deepEqual(searchRoadSegments(segments, 'невідомо', 10), []);
});

test('adminModeration: каталог ділянок накладає ручні оцінки з road_ratings на roads.geojson', () => {
  const features = [
    { properties: { id: 'h-08-53', ref: 'Н-08', name: 'Запорізьке шосе', region: 'Запоріжжя', roadClass: 'H', rating: 3.6 } },
    { properties: { id: 'm-05-1', ref: 'М-05', name: 'Київ — Одеса', region: 'Україна', roadClass: 'M', rating: 4.1 } },
  ];
  const ratings = {
    'h-08-53': { rating: 4.8, reportsCount: 25 },
  };

  assert.deepEqual(buildRoadSegmentCatalog(features, ratings), [
    {
      id: 'h-08-53',
      ref: 'Н-08',
      name: 'Запорізьке шосе',
      region: 'Запоріжжя',
      roadClass: 'H',
      rating: 4.8,
      reportsCount: 25,
      hasOverride: true,
    },
    {
      id: 'm-05-1',
      ref: 'М-05',
      name: 'Київ — Одеса',
      region: 'Україна',
      roadClass: 'M',
      rating: 4.1,
      reportsCount: 0,
      hasOverride: false,
    },
  ]);
});

test('adminModeration: mapAdminReportRow нормалізує відгук і підставляє індекс траси', () => {
  const lookup = {
    'h-08-53': { ref: 'Н-08', name: 'Запорізьке шосе' },
  };

  assert.deepEqual(
    mapAdminReportRow(
      {
        id: '7',
        road_id: 'h-08-53',
        rating: '4',
        comment: '  Добре  ',
        created_at: '2026-12-24T10:00:00.000Z',
        author_nickname: '',
        reports_flag: '2',
        is_hidden: false,
        helpful_votes: '1',
      },
      lookup,
    ),
    {
      id: 7,
      roadId: 'h-08-53',
      roadRef: 'Н-08',
      roadName: 'Запорізьке шосе',
      rating: 4,
      comment: 'Добре',
      createdAt: '2026-12-24T10:00:00.000Z',
      authorNickname: 'Анонімний водій',
      reportsFlag: 2,
      isHidden: false,
      helpfulVotes: 1,
    },
  );

  const unknown = mapAdminReportRow(
    {
      id: 8,
      road_id: 'unknown-road',
      rating: 1,
      comment: null,
      created_at: '2026-12-24T11:00:00.000Z',
      author_nickname: 'Тест',
      reports_flag: 0,
      is_hidden: true,
      helpful_votes: 0,
    },
    lookup,
  );
  assert.equal(unknown?.roadRef, null);
  assert.equal(unknown?.roadName, null);
  assert.equal(unknown?.comment, null);
  assert.equal(unknown?.authorNickname, 'Тест');
  assert.equal(unknown?.isHidden, true);
});

test('adminModeration: mapAdminEventRow нормалізує подію та відсікає невідомий тип', () => {
  assert.deepEqual(
    mapAdminEventRow({
      id: '10',
      type: 'repair',
      comment: '  Ремонт  ',
      lat: '50.45',
      lng: '30.52',
      confirmations: '2',
      created_at: '2026-12-24T10:00:00.000Z',
      expires_at: '2026-12-24T14:00:00.000Z',
      reports_flag: '1',
      is_hidden: false,
    }),
    {
      id: 10,
      type: 'repair',
      comment: 'Ремонт',
      lat: 50.45,
      lng: 30.52,
      confirmations: 2,
      createdAt: '2026-12-24T10:00:00.000Z',
      expiresAt: '2026-12-24T14:00:00.000Z',
      reportsFlag: 1,
      isHidden: false,
    },
  );

  assert.equal(mapAdminEventRow({ id: 1, type: 'unknown' }), null);
  assert.equal(mapAdminEventRow(null), null);
});
