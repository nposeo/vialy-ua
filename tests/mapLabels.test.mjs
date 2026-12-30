import test from 'node:test';
import assert from 'node:assert/strict';

import {
  UKRAINIAN_BASE_LABEL_TEXT_FIELD,
  applyUkrainianBaseLabels,
  shouldLocalizeBaseSymbolLayer,
} from '../src/lib/mapLabels.ts';

test('mapLabels: вираз українського підпису не використовує англійські поля', () => {
  assert.deepEqual(UKRAINIAN_BASE_LABEL_TEXT_FIELD, [
    'coalesce',
    ['get', 'name:uk'],
    ['get', 'name:ru'],
    ['get', 'name'],
  ]);
  const serialized = JSON.stringify(UKRAINIAN_BASE_LABEL_TEXT_FIELD);
  assert.ok(!serialized.includes('name:en'));
  assert.ok(!serialized.includes('name:latin'));
});

test('mapLabels: applyUkrainianBaseLabels оновлює лише symbol-шари з text-field назв', () => {
  const layers = [
    {
      id: 'place_city',
      type: 'symbol',
      layout: { 'text-field': ['coalesce', ['get', 'name:en'], ['get', 'name']] },
    },
    {
      id: 'roadname_major',
      type: 'symbol',
      layout: { 'text-field': ['get', 'name'] },
    },
    {
      id: 'housenumber',
      type: 'symbol',
      layout: { 'text-field': ['get', 'addr_housenumber'] },
    },
    {
      id: 'roads-line',
      type: 'line',
      layout: {},
    },
    {
      id: 'own-cluster-count',
      type: 'symbol',
      layout: { 'text-field': ['get', 'point_count_abbreviated'] },
    },
  ];
  const calls = [];
  const fakeMap = {
    getStyle: () => ({ layers }),
    setLayoutProperty: (layerId, name, value) => {
      calls.push({ layerId, name, value });
    },
  };

  const updated = applyUkrainianBaseLabels(fakeMap);
  assert.equal(updated, 2);
  assert.deepEqual(
    calls.map((call) => call.layerId),
    ['place_city', 'roadname_major'],
  );
  for (const call of calls) {
    assert.equal(call.name, 'text-field');
    assert.deepEqual(call.value, UKRAINIAN_BASE_LABEL_TEXT_FIELD);
  }
  assert.equal(shouldLocalizeBaseSymbolLayer(layers[2]), false);
  assert.equal(shouldLocalizeBaseSymbolLayer(layers[3]), false);
});
