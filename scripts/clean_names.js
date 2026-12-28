#!/usr/bin/env node
/* eslint-disable @typescript-eslint/no-require-imports -- локальний CLI-скрипт працює на Node.js CommonJS */
/**
 * Очищає назви доріг і населених пунктів у згенерованих JSON/GeoJSON файлах:
 *  - виправляє «ІЖ» (0x80, другий байт літери «р» у UTF-8) на «р»;
 *  - прибирає залишки Mojibake польських/румунських символів;
 *  - замінює назви «Ділянка біля м./с. …» з суто латинським населеним пунктом
 *    (прикордонні села Польщі, Румунії, Угорщини тощо) на нейтральну українську.
 *
 * Запуск: node scripts/clean_names.js
 */
const fs = require('node:fs');
const path = require('node:path');

const PROJECT_ROOT = path.resolve(__dirname, '..');
const PUBLIC_DIR = path.join(PROJECT_ROOT, 'public');
const LOCAL_ROADS_DIR = path.join(PUBLIC_DIR, 'local_roads');
const LOCAL_INDEX_PATH = path.join(PUBLIC_DIR, 'local_roads_index.json');

const CYRILLIC_RE = /[А-Яа-яІіЇїЄєҐґЁё]/;
const BORDER_NAME = 'Ділянка місцевої дороги (прикордонна зона)';
const SETTLEMENT_NAME_RE = /^Ділянка біля (?:м|с|смт)\.\s+(.+)$/u;

/** Артефакти кодування → правильні символи (порядок важливий: довші комбінації першими). */
const ARTIFACT_REPLACEMENTS = [
  ['ІЖ', 'р'],
  ['Å‚', 'ł'],
  ['Ã³', 'ó'],
  ['Å›', 'ś'],
  ['È™', 'ș'],
  ['Å„', 'ń'],
  ['Å¼', 'ż'],
  ['Åš', 'Ś'],
];

function fixName(value) {
  if (typeof value !== 'string') return value;
  let result = value;
  for (const [broken, fixed] of ARTIFACT_REPLACEMENTS) {
    if (result.includes(broken)) result = result.split(broken).join(fixed);
  }
  const settlementMatch = result.match(SETTLEMENT_NAME_RE);
  if (settlementMatch && !CYRILLIC_RE.test(settlementMatch[1])) {
    return BORDER_NAME;
  }
  return result;
}

function cleanJsonStrings(value, stats, examples) {
  if (typeof value === 'string') {
    const fixed = fixName(value);
    if (fixed !== value) {
      stats.replaced += 1;
      if (examples.length < 20) examples.push({ before: value, after: fixed });
    }
    return fixed;
  }
  if (Array.isArray(value)) {
    for (let index = 0; index < value.length; index += 1) {
      value[index] = cleanJsonStrings(value[index], stats, examples);
    }
    return value;
  }
  if (value && typeof value === 'object') {
    for (const key of Object.keys(value)) {
      value[key] = cleanJsonStrings(value[key], stats, examples);
    }
    return value;
  }
  return value;
}

function listTargetFiles() {
  const files = [
    path.join(PUBLIC_DIR, 'roads.geojson'),
    path.join(PUBLIC_DIR, 'roads_index.json'),
    LOCAL_INDEX_PATH,
  ];
  if (fs.existsSync(LOCAL_ROADS_DIR)) {
    const chunkFiles = fs
      .readdirSync(LOCAL_ROADS_DIR)
      .filter((name) => name.endsWith('.json'))
      .sort()
      .map((name) => path.join(LOCAL_ROADS_DIR, name));
    files.push(...chunkFiles);
  }
  return files.filter((file) => fs.existsSync(file));
}

function main() {
  const startedAt = Date.now();

  // Наочна перевірка обов'язкових прикладів зі ТЗ.
  const demo = ['АвангаІЖд', 'ШиІЖоке', 'ЧеІЖкаси', 'ХеІЖсон'];
  console.log('Демонстрація виправлення «ІЖ» → «р»:');
  for (const sample of demo) {
    console.log(`  ${sample} → ${fixName(sample)}`);
  }
  console.log('');

  const files = listTargetFiles();
  if (files.length === 0) {
    console.error('Не знайдено файлів для очищення в public/.');
    process.exitCode = 1;
    return;
  }

  const stats = { replaced: 0 };
  const examples = [];
  let changedFiles = 0;
  let totalBytes = 0;
  let borderEntries = 0;

  for (const filePath of files) {
    const relative = path.relative(PROJECT_ROOT, filePath).replace(/\\/g, '/');
    const before = stats.replaced;
    const beforeExamplesCount = examples.length;
    let baseSize = 0;
    try {
      const raw = fs.readFileSync(filePath, 'utf8');
      baseSize = Buffer.byteLength(raw, 'utf8');
      const data = JSON.parse(raw);
      const cleaned = cleanJsonStrings(data, stats, examples);
      const serialized = JSON.stringify(cleaned);
      const changed = stats.replaced > before;
      if (changed) fs.writeFileSync(filePath, serialized, 'utf8');
      totalBytes += Buffer.byteLength(serialized, 'utf8');
      if (changed) changedFiles += 1;

      if (filePath === LOCAL_INDEX_PATH && changed) {
        borderEntries = Array.isArray(cleaned)
          ? cleaned.filter((entry) => entry && entry.name === BORDER_NAME).length
          : 0;
      }
      void baseSize;
      void beforeExamplesCount;
    } catch (error) {
      console.error(`Помилка обробки ${relative}:`, error);
      process.exitCode = 1;
      continue;
    }
    const changed = stats.replaced - before;
    if (changed > 0) {
      console.log(`${relative}: виправлено рядків ${changed.toLocaleString('uk-UA')}`);
    }
  }

  console.log('\n=== Підсумок очищення назв ===');
  console.log(`Файлів оброблено: ${files.length}, змінено: ${changedFiles}`);
  console.log(`Усього виправлено рядків: ${stats.replaced.toLocaleString('uk-UA')}`);
  console.log(`Загальний розмір: ${(totalBytes / (1024 * 1024)).toFixed(2)} МБ`);
  if (borderEntries > 0) {
    console.log(`Прикордонних назв у local_roads_index.json: ${borderEntries}`);
  }

  if (examples.length > 0) {
    console.log('\nПриклади виправлених назв:');
    const seen = new Set();
    let shown = 0;
    for (const example of examples) {
      if (shown >= 5) break;
      const key = `${example.before}→${example.after}`;
      if (seen.has(key)) continue;
      seen.add(key);
      console.log(`  ${example.before} → ${example.after}`);
      shown += 1;
    }
  }

  console.log(`Готово за ${((Date.now() - startedAt) / 1000).toFixed(1)} с.`);
}

if (require.main === module) {
  main();
}

module.exports = { fixName, cleanJsonStrings, BORDER_NAME, ARTIFACT_REPLACEMENTS };
