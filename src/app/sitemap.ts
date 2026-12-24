import type { MetadataRoute } from 'next';
import { getRoadsCatalog } from '@/lib/roadsCatalog';
import { resolveSiteUrl } from '@/lib/siteUrl';

export default async function sitemap(): Promise<MetadataRoute.Sitemap> {
  const baseUrl = resolveSiteUrl();
  const roads = await getRoadsCatalog();
  const now = new Date();

  const uniqueRefs = Array.from(
    new Set(
      roads
        .map((feature) => feature.properties.ref.trim())
        .filter((ref) => ref.length > 0),
    ),
  ).sort((a, b) => a.localeCompare(b, 'uk'));

  return [
    {
      url: new URL('/', baseUrl).toString(),
      lastModified: now,
      changeFrequency: 'daily',
      priority: 1,
    },
    {
      url: new URL('/roads', baseUrl).toString(),
      lastModified: now,
      changeFrequency: 'daily',
      priority: 0.9,
    },
    ...uniqueRefs.map((ref) => ({
      url: new URL(`/roads/${encodeURIComponent(ref)}`, baseUrl).toString(),
      lastModified: now,
      changeFrequency: 'daily' as const,
      priority: 0.8,
    })),
  ];
}
