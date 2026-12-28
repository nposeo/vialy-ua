import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import path from 'node:path';

const projectRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const roads = JSON.parse(readFileSync(path.join(projectRoot, 'public', 'roads.geojson'), 'utf8'));

const EXPECTED_RATING = { M: 4.2, H: 3.6, P: 2.8, T: 2.8, S: 2.8, L: 2.8 };

test('detailedRoads: містить класи M/H/P/T/S/L і місцеві дороги без номера', () => {
  const classes = new Set(roads.features.map((f) => f.properties.roadClass));
  for (const cls of ['M', 'H', 'P', 'T', 'S', 'L']) {
    assert.ok(classes.has(cls), `немає класу ${cls}`);
  }
  const local = roads.features.filter((f) => f.properties.roadClass === 'S' || f.properties.roadClass === 'L');
  assert.equal(local.length, 6318);
  for (const feature of local) {
    assert.equal(feature.properties.ref, '');
    assert.match(feature.properties.name, /^Ділянка біля (м\.|с\.) /);
  }
});

test('detailedRoads: відновлені номерні траси М/Н/Р/Т (682 унікальні, 5311 сегментів)', () => {
  const numbered = roads.features.filter((f) => ['M', 'H', 'P', 'T'].includes(f.properties.roadClass));
  assert.equal(numbered.length, 5311);
  const refs = new Set(numbered.map((f) => f.properties.ref));
  assert.equal(refs.size, 682);
  const refsByClass = {};
  for (const feature of numbered) {
    const { ref, name, roadClass } = feature.properties;
    assert.match(ref, /^[МНРТ]-/);
    assert.ok(typeof name === 'string' && name.trim().length > 0);
    assert.ok(feature.properties.id && feature.properties.id.length > 0);
    assert.equal(feature.properties.rating, EXPECTED_RATING[roadClass]);
    (refsByClass[roadClass] ??= new Set()).add(ref);
  }
  assert.equal(refsByClass.M.size, 68);
  assert.equal(refsByClass.H.size, 42);
  assert.equal(refsByClass.P.size + refsByClass.T.size, 572);
});

test('detailedRoads: id унікальні, геометрії валідні, класи місцевих відповідають префіксу id', () => {
  assert.equal(roads.features.length, 11629);
  const ids = new Set();
  for (const feature of roads.features) {
    const { id, roadClass } = feature.properties;
    assert.ok(id && !ids.has(id), `дубль id ${id}`);
    ids.add(id);
    assert.equal(feature.geometry.type, 'LineString');
    assert.ok(feature.geometry.coordinates.length >= 2);
    if (roadClass === 'S') assert.match(id, /^s-\d+$/);
    if (roadClass === 'L') assert.match(id, /^l-\d+$/);
    assert.equal(feature.properties.rating, EXPECTED_RATING[roadClass]);
  }
});
