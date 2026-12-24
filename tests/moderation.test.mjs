import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  getFlaggedEventIds,
  getFlaggedReportIds,
  hasFlaggedEvent,
  hasFlaggedReport,
  markEventFlagged,
  markReportFlagged,
  REPORTS_HIDE_THRESHOLD,
} from '../src/utils/moderation.ts';

function installFakeWindow() {
  const store = new Map();
  globalThis.window = {
    localStorage: {
      getItem(key) {
        return store.has(key) ? store.get(key) : null;
      },
      setItem(key, value) {
        store.set(key, String(value));
      },
      removeItem(key) {
        store.delete(key);
      },
      clear() {
        store.clear();
      },
    },
  };
  return store;
}

test('moderation: після 3 скарг запис приховується', () => {
  assert.equal(REPORTS_HIDE_THRESHOLD, 3);
});

test('moderation: скарги на відгуки зберігаються в localStorage і не повторюються', () => {
  installFakeWindow();

  assert.equal(hasFlaggedReport(42), false);
  markReportFlagged(42);
  assert.equal(hasFlaggedReport(42), true);
  assert.deepEqual(Array.from(getFlaggedReportIds()), [42]);

  markReportFlagged(42);
  assert.deepEqual(Array.from(getFlaggedReportIds()), [42]);
});

test('moderation: скарги на події зберігаються окремо від відгуків', () => {
  installFakeWindow();

  markEventFlagged(7);
  assert.equal(hasFlaggedEvent(7), true);
  assert.equal(hasFlaggedReport(7), false);
  assert.deepEqual(Array.from(getFlaggedEventIds()), [7]);
});

test('moderation: пошкоджений localStorage не ламає перевірку', () => {
  const store = installFakeWindow();
  store.set('vialy:flagged-reports', '{not-json');
  assert.equal(hasFlaggedReport(1), false);
  markReportFlagged(1);
  assert.equal(hasFlaggedReport(1), true);
});
