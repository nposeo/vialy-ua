import { defineConfig, globalIgnores } from "eslint/config";
import nextVitals from "eslint-config-next/core-web-vitals";
import nextTs from "eslint-config-next/typescript";

const eslintConfig = defineConfig([
  ...nextVitals,
  ...nextTs,
  // Override default ignores of eslint-config-next.
  globalIgnores([
    // Default ignores of eslint-config-next:
    ".next/**",
    "out/**",
    "build/**",
    "next-env.d.ts",
    // Вендорний воркер MapLibre, скопійований із node_modules у public/ без змін.
    "public/maplibre-gl-worker.mjs",
    // Статичний Service Worker (не проходить через бандлер Next.js).
    "public/sw.js",
    // Артефакти Playwright MCP.
    ".playwright-mcp/**",
  ]),
]);

export default eslintConfig;
