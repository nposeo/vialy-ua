import test from 'node:test';
import assert from 'node:assert/strict';

import {
  ADMIN_BRIDGE_SOURCE_NAME,
  BRIDGE_CATALOG,
  BRIDGE_SYNC_INTERVAL_MS,
  MOSTYKYIV_SOURCE_NAME,
  extractTelegramMessageTexts,
  isBridgesSyncStale,
  mapBridgeRow,
  mergeBridgeUpdate,
  parseBridgeReportPayload,
  parseMostykyivHtml,
  parseMostykyivText,
  toBridgeRow,
} from '../src/lib/bridges.ts';
import {
  countClosedBridges,
  formatClosedBridgesRouteWarning,
  getBridgeIndicatorValue,
  getBridgeSeverity,
  getBridgeStatusEmoji,
  getBridgeStatusLabel,
  isBridgeClosed,
} from '../src/types/bridge.ts';
import { parseAdminActionPayload } from '../src/lib/adminModeration.ts';

const sampleHtml = `
<html><body>
<div class="tgme_widget_message_text js-message_text" dir="auto">🟢 <b>Міст Патона</b><br/>Причина: планові роботи</div>
<div class="tgme_widget_message_text js-message_text" dir="auto"><i class="emoji"><b>🟢</b></i> <b>Міст Метро</b><br/>Причина: повітряна тривога<br/><i class="emoji"><b>🚇</b></i> метро – не курсує</div>
<div class="tgme_widget_message_text js-message_text" dir="auto">🔴 <b>Північний міст</b><br/>Причина: ремонт<br/>🚌 громадський транспорт – не курсує<br/>🟡 <b>Міст Патона</b><br/>⬅️ На лівий берег – обмежено</div>
<div class="tgme_widget_message_text js-message_text" dir="auto">Просто новина без мостів</div>
</body></html>
`;

test('bridges: каталог містить 6 мостів Києва та мости Дніпра', () => {
  const kyiv = BRIDGE_CATALOG.filter((bridge) => bridge.city === 'kyiv');
  const dnipro = BRIDGE_CATALOG.filter((bridge) => bridge.city === 'dnipro');
  assert.equal(kyiv.length, 6);
  assert.ok(dnipro.length >= 4);
  assert.deepEqual(
    kyiv.map((bridge) => bridge.name),
    [
      'Північний міст',
      'Подільсько-Воскресенський мостовий перехід',
      'Міст Метро',
      'Міст Патона',
      'Дарницький міст',
      'Південний міст',
    ],
  );
});

test('bridges: extractTelegramMessageTexts витягує тексти й декодує HTML-сутності', () => {
  const html =
    '<div class="tgme_widget_message_text js-message_text">A &amp; B<br/>Рядок 2 &quot;цитата&quot;</div>' +
    '<div class="tgme_widget_message_text">Друге</div>';
  const texts = extractTelegramMessageTexts(html);
  assert.equal(texts.length, 2);
  assert.equal(texts[0], 'A & B\nРядок 2 "цитата"');
  assert.equal(texts[1], 'Друге');
});

test('bridges: parseMostykyivText парсить статус мосту, причину та метро', () => {
  const updates = parseMostykyivText(
    '🟢 Міст Метро\nПричина: повітряна тривога\n🚇 метро – не курсує',
  );
  assert.equal(updates.length, 1);
  const [update] = updates;
  assert.equal(update.bridgeId, 'kyiv-metro');
  assert.equal(update.rightBank, 'open');
  assert.equal(update.leftBank, 'open');
  assert.equal(update.metro, 'closed');
  assert.equal(update.publicTransport, 'open');
  assert.equal(update.comment, 'Причина: повітряна тривога');
  assert.equal(update.pedestrian, undefined);
});

test('bridges: parseMostykyivText розрізняє напрямки, транспорт і кілька мостів', () => {
  const updates = parseMostykyivText(
    '🔴 Північний міст\nПричина: ремонт\n🚌 громадський транспорт – не курсує\n🟡 Міст Патона\n⬅️ На лівий берег – обмежено',
  );
  assert.equal(updates.length, 2);

  const pivnichnyi = updates.find((item) => item.bridgeId === 'kyiv-pivnichnyi');
  assert.ok(pivnichnyi);
  assert.equal(pivnichnyi.rightBank, 'closed');
  assert.equal(pivnichnyi.leftBank, 'closed');
  assert.equal(pivnichnyi.publicTransport, 'closed');
  assert.equal(pivnichnyi.comment, 'Причина: ремонт');

  const paton = updates.find((item) => item.bridgeId === 'kyiv-paton');
  assert.ok(paton);
  assert.equal(paton.leftBank, 'restricted');
  assert.equal(paton.rightBank, undefined);
});

test('bridges: parseMostykyivHtml бере останнє релевантне повідомлення', () => {
  const parsed = parseMostykyivHtml(sampleHtml);
  assert.ok(parsed.messageText?.includes('Північний міст'));
  assert.equal(parsed.updates.length, 2);
  const ids = parsed.updates.map((item) => item.bridgeId).sort();
  assert.deepEqual(ids, ['kyiv-paton', 'kyiv-pivnichnyi']);
  assert.equal(parsed.updates.find((u) => u.bridgeId === 'kyiv-paton').leftBank, 'restricted');
});

test('bridges: parseMostykyivHtml повертає порожній результат без статусів', () => {
  const parsed = parseMostykyivHtml(
    '<div class="tgme_widget_message_text">Просто текст без мостів</div>',
  );
  assert.equal(parsed.messageText, null);
  assert.deepEqual(parsed.updates, []);
});

test('bridges: mergeBridgeUpdate зберігає незгадані поля та оновлює джерело', () => {
  const base = BRIDGE_CATALOG.find((bridge) => bridge.id === 'kyiv-metro');
  assert.ok(base);
  const merged = mergeBridgeUpdate(
    base,
    {
      bridgeId: 'kyiv-metro',
      city: 'kyiv',
      metro: 'closed',
      comment: 'Причина: тривога',
    },
    '2026-12-30T10:00:00.000Z',
  );
  assert.equal(merged.metro, 'closed');
  assert.equal(merged.rightBank, base.rightBank);
  assert.equal(merged.pedestrian, base.pedestrian);
  assert.equal(merged.comment, 'Причина: тривога');
  assert.equal(merged.updatedAt, '2026-12-30T10:00:00.000Z');
  assert.equal(merged.sourceName, MOSTYKYIV_SOURCE_NAME);

  const adminMerged = mergeBridgeUpdate(
    base,
    { bridgeId: 'kyiv-metro', city: 'kyiv', rightBank: 'closed' },
    '2026-12-30T11:00:00.000Z',
    ADMIN_BRIDGE_SOURCE_NAME,
  );
  assert.equal(adminMerged.sourceName, ADMIN_BRIDGE_SOURCE_NAME);
});

test('bridges: mapBridgeRow і toBridgeRow коректно працюють зі snake_case', () => {
  const row = {
    id: 'kyiv-paton',
    city: 'kyiv',
    name: 'Міст Патона',
    lat: 50.42728,
    lng: 30.58203,
    right_bank: 'open',
    left_bank: 'restricted',
    public_transport: 'open',
    metro: 'none',
    pedestrian: 'open',
    comment: '  Обмежено смугу  ',
    updated_at: '2026-12-30T10:00:00.000Z',
    source_name: 'Мости Києва (@mostykyiv)',
  };
  const bridge = mapBridgeRow(row);
  assert.ok(bridge);
  assert.equal(bridge.city, 'kyiv');
  assert.equal(bridge.leftBank, 'restricted');
  assert.equal(bridge.metro, 'none');
  assert.equal(bridge.comment, 'Обмежено смугу');
  assert.equal(bridge.sourceName, 'Мости Києва (@mostykyiv)');

  const serialized = toBridgeRow(bridge);
  assert.equal(serialized.right_bank, 'open');
  assert.equal(serialized.left_bank, 'restricted');
  assert.equal(serialized.updated_at, '2026-12-30T10:00:00.000Z');

  assert.equal(mapBridgeRow({ ...row, city: 'lviv' }), null);
  assert.equal(mapBridgeRow({ ...row, id: '' }), null);
  assert.equal(mapBridgeRow({ ...row, lat: 'not-a-number' }), null);
  assert.equal(mapBridgeRow(null), null);
});

test('bridges: mapBridgeRow підставляє безпечні значення для некоректних статусів', () => {
  const bridge = mapBridgeRow({
    id: 'x',
    city: 'dnipro',
    name: 'Тестовий міст',
    lat: 48.4,
    lng: 35.0,
    right_bank: 'weird',
    metro: 'open',
    pedestrian: 'bad',
  });
  assert.ok(bridge);
  assert.equal(bridge.rightBank, 'open');
  assert.equal(bridge.leftBank, 'open');
  assert.equal(bridge.publicTransport, 'open');
  assert.equal(bridge.metro, 'open');
  assert.equal(bridge.pedestrian, 'open');
});

test('bridges: статуси, важкість і підрахунок перекритих мостів', () => {
  const base = BRIDGE_CATALOG.find((bridge) => bridge.id === 'kyiv-pivnichnyi');
  assert.ok(base);
  assert.equal(isBridgeClosed(base), false);
  assert.equal(getBridgeSeverity(base), 'open');

  const restricted = { ...base, leftBank: 'restricted' };
  assert.equal(isBridgeClosed(restricted), false);
  assert.equal(getBridgeSeverity(restricted), 'restricted');

  const closed = { ...base, rightBank: 'closed', leftBank: 'open' };
  assert.equal(isBridgeClosed(closed), true);
  assert.equal(getBridgeSeverity(closed), 'closed');
  assert.equal(countClosedBridges([base, restricted, closed]), 1);

  assert.equal(getBridgeStatusEmoji('metro', 'closed'), '🔴');
  assert.equal(getBridgeStatusLabel('metro', 'closed'), 'Не курсує');
  assert.equal(getBridgeStatusLabel('right_bank', 'closed'), 'Зачинено');
  assert.equal(getBridgeStatusLabel('public_transport', 'open'), 'Курсує');
  assert.equal(getBridgeStatusLabel('metro', 'none'), 'Немає');
  assert.equal(getBridgeIndicatorValue(closed, 'right_bank'), 'closed');
});

test('bridges: formatClosedBridgesRouteWarning формує точне червоне попередження', () => {
  assert.equal(formatClosedBridgesRouteWarning([]), null);
  assert.equal(
    formatClosedBridgesRouteWarning([{ id: 'kyiv-metro', name: 'Міст Метро' }]),
    '🚨 Увага! Маршрут проходить через перекритий міст (Міст Метро). Оберіть інший переїзд!',
  );
  assert.equal(
    formatClosedBridgesRouteWarning([
      { id: 'kyiv-metro', name: 'Міст Метро' },
      { id: 'kyiv-metro', name: 'Міст Метро' },
      { id: 'kyiv-pivnichnyi', name: 'Північний міст' },
    ]),
    '🚨 Увага! Маршрут проходить через перекритий міст (Міст Метро, Північний міст). Оберіть інший переїзд!',
  );
});

test('bridges: parseBridgeReportPayload валідує швидкий репорт водія', () => {
  const valid = parseBridgeReportPayload({
    bridgeId: 'kyiv-paton',
    indicator: 'left_bank',
    status: 'closed',
    comment: '  Перекрито через ремонт  ',
  });
  assert.equal(valid.ok, true);
  if (valid.ok) {
    assert.equal(valid.bridgeId, 'kyiv-paton');
    assert.equal(valid.indicator, 'left_bank');
    assert.equal(valid.status, 'closed');
    assert.equal(valid.comment, 'Перекрито через ремонт');
  }

  assert.equal(parseBridgeReportPayload(null).ok, false);
  assert.equal(
    parseBridgeReportPayload({ bridgeId: '', indicator: 'metro', status: 'closed' }).ok,
    false,
  );
  assert.equal(
    parseBridgeReportPayload({ bridgeId: 'x', indicator: 'unknown', status: 'closed' }).ok,
    false,
  );
  assert.equal(
    parseBridgeReportPayload({ bridgeId: 'x', indicator: 'metro', status: 'none' }).ok,
    false,
  );
  assert.equal(
    parseBridgeReportPayload({
      bridgeId: 'x',
      indicator: 'metro',
      status: 'closed',
      comment: 'a'.repeat(201),
    }).ok,
    false,
  );
});

test('admin: parseAdminActionPayload приймає update_bridge (індикатор, статус, коментар)', () => {
  const indicatorUpdate = parseAdminActionPayload({
    action: 'update_bridge',
    bridgeId: 'dnipro-tsentralnyi',
    indicator: 'right_bank',
    status: 'closed',
  });
  assert.equal(indicatorUpdate.ok, true);
  if (indicatorUpdate.ok && indicatorUpdate.action === 'update_bridge') {
    assert.equal(indicatorUpdate.bridgeId, 'dnipro-tsentralnyi');
    assert.equal(indicatorUpdate.indicator, 'right_bank');
    assert.equal(indicatorUpdate.status, 'closed');
    assert.equal(indicatorUpdate.comment, undefined);
  }

  const commentUpdate = parseAdminActionPayload({
    action: 'update_bridge',
    bridge_id: 'dnipro-tsentralnyi',
    comment: '  Перекрито через ремонт ',
  });
  assert.equal(commentUpdate.ok, true);
  if (commentUpdate.ok && commentUpdate.action === 'update_bridge') {
    assert.equal(commentUpdate.indicator, null);
    assert.equal(commentUpdate.comment, 'Перекрито через ремонт');
  }

  const batchUpdate = parseAdminActionPayload({
    action: 'update_bridge',
    bridgeId: 'kyiv-pivdennyi',
    indicators: {
      right_bank: 'closed',
      left_bank: 'closed',
      public_transport: 'closed',
      metro: 'closed',
      pedestrian: 'open',
    },
    comment: '  Перекрито через ремонт  ',
  });
  assert.equal(batchUpdate.ok, true);
  if (batchUpdate.ok && batchUpdate.action === 'update_bridge') {
    assert.equal(batchUpdate.indicators.right_bank, 'closed');
    assert.equal(batchUpdate.indicators.left_bank, 'closed');
    assert.equal(batchUpdate.indicators.public_transport, 'closed');
    assert.equal(batchUpdate.indicators.metro, 'closed');
    assert.equal(batchUpdate.indicators.pedestrian, 'open');
    assert.equal(batchUpdate.comment, 'Перекрито через ремонт');
  }

  assert.equal(
    parseAdminActionPayload({
      action: 'update_bridge',
      bridgeId: 'x',
      indicators: { metro: 'none', pedestrian: 'none' },
    }).ok,
    true,
  );
  assert.equal(
    parseAdminActionPayload({
      action: 'update_bridge',
      bridgeId: 'x',
      indicators: { right_bank: 'none' },
    }).ok,
    false,
  );
  assert.equal(
    parseAdminActionPayload({
      action: 'update_bridge',
      bridgeId: 'x',
      indicators: { unknown: 'open' },
    }).ok,
    false,
  );
  assert.equal(
    parseAdminActionPayload({
      action: 'update_bridge',
      bridgeId: 'x',
      indicators: { metro: 'bad' },
    }).ok,
    false,
  );
  assert.equal(
    parseAdminActionPayload({
      action: 'update_bridge',
      bridgeId: 'x',
      indicators: {},
    }).ok,
    false,
  );

  const clearComment = parseAdminActionPayload({
    action: 'update_bridge',
    bridgeId: 'dnipro-tsentralnyi',
    comment: null,
  });
  assert.equal(clearComment.ok, true);
  if (clearComment.ok && clearComment.action === 'update_bridge') {
    assert.equal(clearComment.comment, null);
  }

  assert.equal(
    parseAdminActionPayload({ action: 'update_bridge', bridgeId: '' }).ok,
    false,
  );
  assert.equal(
    parseAdminActionPayload({
      action: 'update_bridge',
      bridgeId: 'x',
      indicator: 'metro',
      status: 'none',
    }).ok,
    true,
  );
  assert.equal(
    parseAdminActionPayload({
      action: 'update_bridge',
      bridgeId: 'x',
      indicator: 'right_bank',
      status: 'none',
    }).ok,
    false,
  );
  assert.equal(
    parseAdminActionPayload({ action: 'update_bridge', bridgeId: 'x' }).ok,
    false,
  );
  assert.equal(
    parseAdminActionPayload({
      action: 'update_bridge',
      bridgeId: 'x',
      indicator: 'metro',
      status: 'open',
      comment: 'a'.repeat(201),
    }).ok,
    false,
  );
});

test('bridges: isBridgesSyncStale перевіряє 5-хвилинну свіжість київських мостів', () => {
  const now = Date.parse('2026-12-30T12:00:00.000Z');
  const kyivFresh = {
    ...BRIDGE_CATALOG.find((bridge) => bridge.city === 'kyiv'),
    updatedAt: '2026-12-30T11:57:00.000Z',
  };
  const kyivStale = {
    ...BRIDGE_CATALOG.find((bridge) => bridge.city === 'kyiv'),
    updatedAt: '2026-12-30T11:54:59.000Z',
  };
  const dniproFresh = {
    ...BRIDGE_CATALOG.find((bridge) => bridge.city === 'dnipro'),
    updatedAt: '2026-12-30T11:59:30.000Z',
  };

  // Свіжий Київ — синхронізація не потрібна, навіть якщо Дніпро старий/свіжий.
  assert.equal(isBridgesSyncStale([kyivFresh, dniproFresh], now), false);
  // Найсвіжіший київський запис старіший за 5 хвилин — час синхронізувати.
  assert.equal(isBridgesSyncStale([kyivStale], now), true);
  // Немає київських мостів або некоректна дата — вважаємо застарілим.
  assert.equal(isBridgesSyncStale([dniproFresh], now), true);
  assert.equal(isBridgesSyncStale([], now), true);
  assert.equal(
    isBridgesSyncStale([{ ...kyivFresh, updatedAt: '' }], now),
    true,
  );
  // Рівно 5 хвилин — ще не застаріло (строго більше).
  assert.equal(
    isBridgesSyncStale(
      [{ ...kyivFresh, updatedAt: new Date(now - BRIDGE_SYNC_INTERVAL_MS).toISOString() }],
      now,
    ),
    false,
  );
});
