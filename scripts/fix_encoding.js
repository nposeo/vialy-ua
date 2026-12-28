#!/usr/bin/env node
/* eslint-disable @typescript-eslint/no-require-imports -- локальний CLI-скрипт працює на Node.js CommonJS */
/**
 * Виправляє Mojibake (UTF-8 байти, прочитані як latin1/windows-1252) у вже
 * згенерованих файлах доріг і населених пунктів без повторного завантаження
 * shapefile-архіву.
 *
 * Запуск: node scripts/fix_encoding.js
 */
const fs = require('node:fs');
const path = require('node:path');

const PROJECT_ROOT = path.resolve(__dirname, '..');
const PUBLIC_DIR = path.join(PROJECT_ROOT, 'public');
const LOCAL_ROADS_DIR = path.join(PUBLIC_DIR, 'local_roads');
const LOCAL_INDEX_PATH = path.join(PUBLIC_DIR, 'local_roads_index.json');

const CYRILLIC_RE = /[а-яА-ЯіІїЇєЄґҐёЁ]/;
const MOJIBAKE_LEAD_RE = /[ÐÑ]/;
const REPLACEMENT_CHAR = '\ufffd';

let cp1252Reverse = null;

/** Зворотна таблиця windows-1252: символ → байт (0–255). */
function getCp1252Reverse() {
  if (cp1252Reverse) return cp1252Reverse;
  const reverse = new Map();
  const decoder = new TextDecoder('windows-1252');
  for (let byte = 0; byte < 256; byte += 1) {
    const char = decoder.decode(Uint8Array.of(byte));
    if (char && !reverse.has(char)) reverse.set(char, byte);
  }
  cp1252Reverse = reverse;
  return reverse;
}

function isDecodedOk(value) {
  return (
    typeof value === 'string' &&
    value.length > 0 &&
    !value.includes(REPLACEMENT_CHAR) &&
    CYRILLIC_RE.test(value)
  );
}

function cp1252Byte(char, reverse) {
  const mapped = reverse.get(char);
  if (mapped !== undefined) return mapped;
  const codePoint = char.codePointAt(0);
  if (codePoint !== undefined && codePoint <= 0xff) return codePoint;
  return null;
}

/**
 * Виправляє змішані рядки, де нормальна кирилиця межує з Mojibake-фрагментом
 * (наприклад, «Ділянка біля с. ÐŸÑ€Ð¾Ð»Ñ–ÑÐºÐ¸»): перекодовує лише суміжні
 * windows-1252-сумісні фрагменти, не торкаючись уже коректних символів.
 */
function repairMojibakeRuns(str) {
  const reverse = getCp1252Reverse();
  const chars = Array.from(str);
  let result = '';
  let changed = false;
  let index = 0;

  while (index < chars.length) {
    const bytes = [];
    let end = index;
    while (end < chars.length) {
      const byte = cp1252Byte(chars[end], reverse);
      if (byte === null) break;
      bytes.push(byte);
      end += 1;
    }

    if (end > index) {
      const run = chars.slice(index, end).join('');
      if (MOJIBAKE_LEAD_RE.test(run)) {
        const decoded = Buffer.from(bytes).toString('utf8');
        if (isDecodedOk(decoded)) {
          result += decoded;
          changed = true;
          index = end;
          continue;
        }
      }
      result += run;
      index = end;
      continue;
    }

    result += chars[index];
    index += 1;
  }

  return changed ? result : str;
}

/**
 * Виправляє Mojibake у рядку. Спочатку пробуємо пряме перетворення latin1→utf8
 * (як для «чистих» latin1-артефактів), а якщо рядок змішаний або містить
 * windows-1252-символи (Ÿ, €, – тощо) — перекодовуємо окремі Mojibake-фрагменти.
 */
function fixMojibake(str) {
  if (typeof str !== 'string' || !MOJIBAKE_LEAD_RE.test(str)) return str;

  const direct = Buffer.from(str, 'latin1').toString('utf8');
  if (isDecodedOk(direct)) return direct;

  const repaired = repairMojibakeRuns(str);
  if (repaired !== str && isDecodedOk(repaired)) return repaired;

  return str;
}

/** Рекурсивно виправляє всі рядкові значення в JSON-структурі. */
function fixJsonStrings(value, stats) {
  if (typeof value === 'string') {
    const fixed = fixMojibake(value);
    if (fixed !== value) stats.replaced += 1;
    return fixed;
  }
  if (Array.isArray(value)) {
    for (let index = 0; index < value.length; index += 1) {
      value[index] = fixJsonStrings(value[index], stats);
    }
    return value;
  }
  if (value && typeof value === 'object') {
    for (const key of Object.keys(value)) {
      value[key] = fixJsonStrings(value[key], stats);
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
  const files = listTargetFiles();
  if (files.length === 0) {
    console.error('Не знайдено файлів для виправлення в public/.');
    process.exitCode = 1;
    return;
  }

  // Запам'ятовуємо оригінальні назви L-ділянок для наочних прикладів.
  let originalLocalNames = new Map();
  if (fs.existsSync(LOCAL_INDEX_PATH)) {
    try {
      const original = JSON.parse(fs.readFileSync(LOCAL_INDEX_PATH, 'utf8'));
      if (Array.isArray(original)) {
        originalLocalNames = new Map(
          original
            .filter((entry) => entry && typeof entry.id === 'string' && typeof entry.name === 'string')
            .map((entry) => [entry.id, entry.name]),
        );
      }
    } catch {
      // Якщо файл пошкоджений, основна обробка нижче повідомить про помилку.
    }
  }

  const stats = { replaced: 0 };
  let changedFiles = 0;
  let totalBytes = 0;
  const examples = [];

  for (const filePath of files) {
    const relative = path.relative(PROJECT_ROOT, filePath).replace(/\\/g, '/');
    const before = stats.replaced;
    let result;
    try {
      const raw = fs.readFileSync(filePath, 'utf8');
      const data = JSON.parse(raw);
      const fixed = fixJsonStrings(data, stats);
      const serialized = JSON.stringify(fixed);
      if (stats.replaced > before) {
        fs.writeFileSync(filePath, serialized, 'utf8');
      }
      result = {
        changed: stats.replaced - before,
        size: Buffer.byteLength(serialized, 'utf8'),
        fixed,
      };
    } catch (error) {
      console.error(`Помилка обробки ${relative}:`, error);
      process.exitCode = 1;
      continue;
    }

    totalBytes += result.size;
    if (result.changed > 0) changedFiles += 1;

    if (filePath === LOCAL_INDEX_PATH && result.changed > 0 && Array.isArray(result.fixed)) {
      for (const entry of result.fixed) {
        if (examples.length >= 5) break;
        if (!entry || typeof entry.id !== 'string' || typeof entry.name !== 'string') continue;
        const originalName = originalLocalNames.get(entry.id);
        if (!originalName || originalName === entry.name) continue;
        if (!MOJIBAKE_LEAD_RE.test(originalName)) continue;
        examples.push({ id: entry.id, before: originalName, after: entry.name });
      }
    }

    console.log(
      `${relative}: виправлено рядків ${result.changed.toLocaleString('uk-UA')}, ` +
        `${(result.size / 1024).toFixed(1)} КБ`,
    );
  }

  console.log('\n=== Підсумок виправлення кодування ===');
  console.log(`Файлів оброблено: ${files.length}, змінено: ${changedFiles}`);
  console.log(`Усього виправлено рядків: ${stats.replaced.toLocaleString('uk-UA')}`);
  console.log(`Загальний розмір: ${(totalBytes / (1024 * 1024)).toFixed(2)} МБ`);

  if (examples.length > 0) {
    console.log('\nПриклади виправлених назв із public/local_roads_index.json:');
    for (const example of examples.slice(0, 5)) {
      console.log(`  ${example.id}: ${example.before} → ${example.after}`);
    }
  }

  console.log(`Готово за ${((Date.now() - startedAt) / 1000).toFixed(1)} с.`);
}

if (require.main === module) {
  main();
}

module.exports = { fixMojibake, repairMojibakeRuns, fixJsonStrings };
