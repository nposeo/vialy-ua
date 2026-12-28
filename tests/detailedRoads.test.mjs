import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import path from 'node:path';

const projectRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const roads = JSON.parse(readFileSync(path.join(projectRoot, 'public', 'roads.geojson'), 'utf8'));

const EXPECTED_RATING = { M: 4.2, H: 3.6, P: 2.8, T: 2.8, S: 2.8, L: 2.8 };

test('detailedRoads: основний файл містить номерні M/H/P/T і обласні S', () => {
  const classes = new Set(roads.features.map((f) => f.properties.roadClass));
  for (const cls of ['M', 'H', 'P', 'T', 'S']) {
    assert.ok(classes.has(cls), `немає класу ${cls}`);
  }
  const secondary = roads.features.filter((f) => f.properties.roadClass === 'S');
  assert.ok(secondary.length > 0);
  for (const feature of secondary) {
    assert.equal(feature.properties.ref, '');
    assert.match(
      feature.properties.name,
      /^(?:Ділянка біля (?:м\.|с\.) |Ділянка місцевої дороги \(прикордонна зона\))/,
    );
  }
});

test('detailedRoads: збережені 682 номерні траси М/Н/Р/Т', () => {
  const numbered = roads.features.filter((f) => ['M', 'H', 'P', 'T'].includes(f.properties.roadClass));
  assert.ok(numbered.length >= 5311, `номерних сегментів замало: ${numbered.length}`);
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

test('detailedRoads: id унікальні, геометрії валідні, рейтинги за класом', () => {
  const ids = new Set();
  for (const feature of roads.features) {
    const { id, roadClass } = feature.properties;
    assert.ok(id && !ids.has(id), `дубль id ${id}`);
    ids.add(id);
    assert.equal(feature.geometry.type, 'LineString');
    assert.ok(feature.geometry.coordinates.length >= 2);
    if (roadClass === 'S') assert.match(id, /^s-\d+$/);
    assert.equal(feature.properties.rating, EXPECTED_RATING[roadClass]);
  }
});
