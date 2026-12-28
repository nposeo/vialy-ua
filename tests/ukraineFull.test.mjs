import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync, existsSync, statSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import path from 'node:path';

const projectRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const publicDir = path.join(projectRoot, 'public');
const mainRoadsPath = path.join(publicDir, 'roads.geojson');
const chunksDir = path.join(publicDir, 'local_roads');
const indexPath = path.join(publicDir, 'local_roads_index.json');
const oldIds = JSON.parse(
  readFileSync(path.join(projectRoot, 'tests', 'fixtures', 'existing-road-ids.json'), 'utf8'),
);
const oldRefs = JSON.parse(
  readFileSync(path.join(projectRoot, 'tests', 'fixtures', 'existing-road-refs.json'), 'utf8'),
);

const roads = JSON.parse(readFileSync(mainRoadsPath, 'utf8'));

function readChunks() {
  assert.ok(existsSync(chunksDir), 'немає каталогу public/local_roads');
  const files = readdirSync(chunksDir).filter((name) => name.endsWith('.json'));
  assert.ok(files.length > 0, 'немає файлів чанків');
  const chunks = new Map();
  for (const file of files) {
    assert.match(file, /^chunk_-?\d+_-?\d+\.json$/, `некоректна назва чанку ${file}`);
    const data = JSON.parse(readFileSync(path.join(chunksDir, file), 'utf8'));
    assert.equal(data.type, 'FeatureCollection', `${file} не FeatureCollection`);
    assert.ok(Array.isArray(data.features), `${file} без features`);
    chunks.set(file, data.features);
  }
  return chunks;
}

test('ukraineFull: основний roads.geojson містить M/H/P/T/S без L і вкладається в ліміт', () => {
  const classes = new Set(roads.features.map((f) => f.properties.roadClass));
  for (const cls of ['M', 'H', 'P', 'T', 'S']) {
    assert.ok(classes.has(cls), `немає класу ${cls}`);
  }
  assert.ok(!classes.has('L'), 'L-дороги мають бути винесені в чанки');
  const sizeMb = statSync(mainRoadsPath).size / (1024 * 1024);
  assert.ok(sizeMb <= 6.6, `roads.geojson завеликий: ${sizeMb.toFixed(2)} МБ`);
});

test('ukraineFull: усі 682 номерні траси збережені, id унікальні', () => {
  const numbered = roads.features.filter((f) =>
    ['M', 'H', 'P', 'T'].includes(f.properties.roadClass),
  );
  const refs = new Set(numbered.map((f) => f.properties.ref));
  assert.equal(refs.size, 682);
  for (const ref of oldRefs) assert.ok(refs.has(ref), `втрачено трасу ${ref}`);
  for (const ref of refs) assert.ok(oldRefs.includes(ref), `зайва траса ${ref}`);

  const ids = new Set();
  for (const feature of roads.features) {
    assert.ok(feature.properties.id, 'порожній id');
    assert.ok(!ids.has(feature.properties.id), `дубль id ${feature.properties.id}`);
    ids.add(feature.properties.id);
    assert.equal(feature.geometry.type, 'LineString');
    assert.ok(feature.geometry.coordinates.length >= 2);
  }
});

test('ukraineFull: S покриває всю країну, назви за населеними пунктами', () => {
  const secondary = roads.features.filter((f) => f.properties.roadClass === 'S');
  assert.ok(secondary.length > 467, 'S-дороги не розширено на всю країну');
  for (const feature of secondary) {
    assert.equal(feature.properties.ref, '');
    assert.match(
      feature.properties.name,
      /^(?:Ділянка біля (?:м\.|с\.) |Ділянка місцевої дороги \(прикордонна зона\))/,
    );
  }
  let minLng = Infinity;
  let maxLng = -Infinity;
  let minLat = Infinity;
  let maxLat = -Infinity;
  for (const feature of secondary) {
    for (const [lng, lat] of feature.geometry.coordinates) {
      minLng = Math.min(minLng, lng);
      maxLng = Math.max(maxLng, lng);
      minLat = Math.min(minLat, lat);
      maxLat = Math.max(maxLat, lat);
    }
  }
  assert.ok(minLng < 24 && maxLng > 39, 'S-дороги не покривають захід і схід України');
  assert.ok(minLat < 46 && maxLat > 51, 'S-дороги не покривають південь і північ України');
});

test('ukraineFull: L-дороги розбиті на чанки 1°×1° і присутні в індексі', () => {
  assert.ok(existsSync(indexPath), 'немає public/local_roads_index.json');
  const index = JSON.parse(readFileSync(indexPath, 'utf8'));
  assert.ok(Array.isArray(index), 'індекс має бути масивом');
  assert.ok(index.length > 5851, 'індекс L-доріг не розширено');

  const chunks = readChunks();
  const features = [...chunks.values()].flat();
  const chunkIds = new Set();
  for (const feature of features) {
    assert.equal(feature.properties.roadClass, 'L');
    assert.equal(feature.properties.ref, '');
    assert.match(
      feature.properties.name,
      /^(?:Ділянка біля (?:м\.|с\.) |Ділянка місцевої дороги \(прикордонна зона\))/,
    );
    assert.ok(!chunkIds.has(feature.properties.id), `дубль L id ${feature.properties.id}`);
    chunkIds.add(feature.properties.id);
  }

  const indexIds = new Set();
  for (const entry of index) {
    assert.deepEqual(Object.keys(entry).sort(), ['coords', 'id', 'name'], 'зайві поля в індексі');
    assert.ok(entry.id && !indexIds.has(entry.id), `дубль id в індексі ${entry.id}`);
    indexIds.add(entry.id);
    assert.ok(typeof entry.name === 'string' && entry.name.length > 0);
    assert.ok(
      Array.isArray(entry.coords) &&
        entry.coords.length === 2 &&
        entry.coords.every((value) => Number.isFinite(value)),
      'некоректні coords в індексі',
    );
  }
  assert.equal(indexIds.size, chunkIds.size, 'індекс і чанки мають містити ті самі L-ділянки');
  for (const id of chunkIds) assert.ok(indexIds.has(id), `немає в індексі ${id}`);
});

test('ukraineFull: усі попередні id збережені (оцінки Supabase не втрачено)', () => {
  const chunks = readChunks();
  const allIds = new Set(roads.features.map((f) => f.properties.id));
  for (const features of chunks.values()) {
    for (const feature of features) allIds.add(feature.properties.id);
  }
  for (const id of oldIds) {
    assert.ok(allIds.has(id), `втрачено попередній id ${id}`);
  }
  const sample = roads.features.find((f) => f.properties.id === 'm-03-1');
  assert.ok(sample, 'немає еталонної ділянки m-03-1');
  assert.equal(sample.properties.ref, 'М-03');
  assert.equal(sample.properties.roadClass, 'M');
  assert.equal(sample.properties.rating, 4.2);
});

test('ukraineFull: roads_index.json легкий і відповідає основному файлу', () => {
  const mainIndexPath = path.join(publicDir, 'roads_index.json');
  assert.ok(existsSync(mainIndexPath), 'немає public/roads_index.json');
  const index = JSON.parse(readFileSync(mainIndexPath, 'utf8'));
  assert.ok(Array.isArray(index), 'roads_index.json має бути масивом');
  assert.equal(index.length, roads.features.length);
  const mainIds = new Set(roads.features.map((f) => f.properties.id));
  const indexIds = new Set();
  for (const entry of index) {
    assert.deepEqual(Object.keys(entry).sort(), ['id', 'name', 'ref', 'roadClass']);
    assert.ok(mainIds.has(entry.id), `зайвий id в roads_index.json: ${entry.id}`);
    indexIds.add(entry.id);
    assert.ok(['M', 'H', 'P', 'T', 'S'].includes(entry.roadClass));
  }
  assert.equal(indexIds.size, mainIds.size, 'roads_index.json не покриває всі основні ділянки');
});

test('ukraineFull: назви очищені від Mojibake та латинських прикордонних сіл', () => {
  const chunks = readChunks();
  const allNames = [
    ...roads.features.map((f) => f.properties.name),
    ...JSON.parse(readFileSync(indexPath, 'utf8')).map((e) => e.name),
    ...[...chunks.values()].flat().map((f) => f.properties.name),
  ];
  assert.ok(allNames.length > 0);
  const leadRe = /ІЖ|Å‚|Ã³|Å›|È™|Å„|Å¼|Åš/u;
  const borderNeutral = 'Ділянка місцевої дороги (прикордонна зона)';
  for (const name of allNames) {
    assert.ok(!leadRe.test(name), `залишок Mojibake в назві: ${name}`);
    const match = name.match(/^Ділянка біля (?:м|с|смт)\.\s+(.+)$/u);
    if (match) {
      assert.ok(
        /[А-Яа-яІіЇїЄєҐґЁё]/.test(match[1]),
        `латинська назва населеного пункту не замінена: ${name}`,
      );
    }
  }
  assert.ok(
    allNames.includes(borderNeutral),
    'прикордонні латинські назви мають бути замінені на нейтральну українську',
  );
});

test('ukraineFull: локальні чанки легкі та рівномірні', () => {
  const chunks = readChunks();
  const sizes = [...chunks.keys()].map((file) => statSync(path.join(chunksDir, file)).size);
  const maxKb = Math.max(...sizes) / 1024;
  const avgKb = sizes.reduce((sum, size) => sum + size, 0) / sizes.length / 1024;
  assert.ok(avgKb < 600, `середній чанк завеликий: ${avgKb.toFixed(0)} КБ`);
  assert.ok(maxKb < 1500, `найбільший чанк завеликий: ${maxKb.toFixed(0)} КБ`);
});
