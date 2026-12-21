// Копіює воркер MapLibre GL у public/, щоб він був доступний за стабільним URL
// /maplibre-gl-worker.mjs (MapLibre v6 не знаходить власний воркер після бандлінгу Next.js).
// Запускається автоматично після npm install, щоб версія воркера збігалася з maplibre-gl.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const source = path.join(root, 'node_modules', 'maplibre-gl', 'dist', 'maplibre-gl-worker.mjs');
const target = path.join(root, 'public', 'maplibre-gl-worker.mjs');

if (!fs.existsSync(source)) {
  console.warn(
    '[copy-maplibre-worker] Не знайдено node_modules/maplibre-gl/dist/maplibre-gl-worker.mjs — пропускаємо.',
  );
  process.exit(0);
}

fs.mkdirSync(path.dirname(target), { recursive: true });
fs.copyFileSync(source, target);
console.log('[copy-maplibre-worker] public/maplibre-gl-worker.mjs оновлено.');
