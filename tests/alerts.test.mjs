import test from 'node:test';
import assert from 'node:assert/strict';

import { parseUbillingAlerts, ALERTS_CACHE_TTL_SECONDS } from '../src/lib/alerts.ts';

test('alerts: TTL кешу 30 секунд', () => {
  assert.equal(ALERTS_CACHE_TTL_SECONDS, 30);
});

test('alerts: parseUbillingAlerts формує активні регіони та мапу станів', () => {
  const snapshot = parseUbillingAlerts({
    source: 'Vadym Klymenko API',
    cachedat: '2026-12-31 01:21:54',
    states: {
      'Вінницька область': { alertnow: false, changed: '2026-12-30 10:00:00' },
      'Дніпропетровська область': { alertnow: true, changed: '2026-12-31 01:00:00' },
      'м. Київ': { alertnow: true },
      'Дивний регіон': null,
    },
  });

  assert.equal(snapshot.source, 'Vadym Klymenko API');
  assert.equal(snapshot.updatedAt, '2026-12-31 01:21:54');
  assert.deepEqual(snapshot.activeRegions, ['Дніпропетровська область', 'м. Київ']);
  assert.deepEqual(snapshot.regions['Вінницька область'], {
    active: false,
    changedAt: '2026-12-30 10:00:00',
  });
  assert.deepEqual(snapshot.regions['Дніпропетровська область'], {
    active: true,
    changedAt: '2026-12-31 01:00:00',
  });
  assert.deepEqual(snapshot.regions['м. Київ'], { active: true, changedAt: null });
  assert.deepEqual(snapshot.regions['Дивний регіон'], { active: false, changedAt: null });
});

test('alerts: parseUbillingAlerts безпечний до порожньої/некоректної відповіді', () => {
  const snapshot = parseUbillingAlerts(null);
  assert.equal(snapshot.source, 'ubilling.net.ua');
  assert.deepEqual(snapshot.activeRegions, []);
  assert.deepEqual(snapshot.regions, {});
  assert.equal(typeof snapshot.updatedAt, 'string');
  assert.ok(snapshot.updatedAt.length > 0);

  const empty = parseUbillingAlerts({ states: { '  ': { alertnow: true } } });
  assert.deepEqual(empty.activeRegions, []);
});
