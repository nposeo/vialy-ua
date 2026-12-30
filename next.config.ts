import type { NextConfig } from "next";

/** Довгий кеш для статичних доріг: свіжість оновлюється у фоні (SWR). */
const ROADS_CACHE_CONTROL = "public, max-age=86400, stale-while-revalidate=604800";

const nextConfig: NextConfig = {
  cacheComponents: true,
  partialPrefetching: true,
  async headers() {
    return [
      {
        source: "/roads.geojson",
        headers: [{ key: "Cache-Control", value: ROADS_CACHE_CONTROL }],
      },
      {
        source: "/local_roads/:path*",
        headers: [{ key: "Cache-Control", value: ROADS_CACHE_CONTROL }],
      },
    ];
  },
  // Дозволяє відкривати dev-сервер також за адресою http://127.0.0.1:3000
  // (Next.js 16 за замовчуванням блокує cross-origin dev-ресурси).
  allowedDevOrigins: ["127.0.0.1"],
  turbopack: {
    rules: {
      "*.css": {
        loaders: ["@tailwindcss/turbopack"],
        as: "*.css",
      },
    },
  },
};

export default nextConfig;
