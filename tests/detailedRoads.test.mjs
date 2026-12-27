import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import path from 'node:path';

const projectRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const roads = JSON.parse(readFileSync(path.join(projectRoot, 'public', 'roads.geojson'), 'utf8'));

const EXPECTED_RATING = { M: 4.2, H: 3.6, P: 3.0, T: 3.0, S: 2.8, L: 2.8 };

test('detailedRoads: містить класи M/H/P/T/S/L і місцеві дороги без номера', () => {
  const classes = new Set(roads.features.map((f) => f.properties.roadClass));
  for (const cls of ['M', 'H', 'P', 'T', 'S', 'L']) {
    assert.ok(classes.has(cls), `немає класу ${cls}`);
  }
  const local = roads.features.filter((f) => f.properties.roadClass === 'S' || f.properties.roadClass === 'L');
  assert.ok(local.length > 1000);
  for (const feature of local) {
    assert.equal(feature.properties.ref, '');
    assert.match(feature.properties.name, /^Ділянка біля (м\.|с\.) /);
  }
});

test('detailedRoads: номерні траси мають ref, назву біля населеного пункту й стартові рейтинги', () => {
  const numbered = roads.features.filter((f) => ['M', 'H', 'P', 'T'].includes(f.properties.roadClass));
  assert.ok(numbered.length > 1000);
  for (const feature of numbered) {
    const { ref, name, roadClass } = feature.properties;
    assert.match(ref, /^[МНРТ]-/);
    assert.match(name, /^[МНРТ]-.*\((?:.+ • )?біля (?:м\.|с\.) .+\)$/);
    assert.equal(feature.properties.rating, EXPECTED_RATING[roadClass]);
    assert.equal(feature.properties.ratingsCount, 0);
    assert.equal(feature.properties.reportsCount, 0);
  }
});

test('detailedRoads: id унікальні, геометрії валідні, класи місцевих відповідають префіксу id', () => {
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
