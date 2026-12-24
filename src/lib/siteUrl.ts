import { headers } from 'next/headers';

/**
 * Базова абсолютна адреса сайту для metadata, sitemap.xml і robots.txt.
 * Пріоритет: явний NEXT_PUBLIC_SITE_URL → продакшн-домен Vercel → VERCEL_URL →
 * локальний fallback (у продакшені без env не віддаємо localhost).
 */
export function resolveSiteUrl(): URL {
  const explicit = (process.env.NEXT_PUBLIC_SITE_URL ?? '').trim();
  if (explicit) {
    try {
      return new URL(explicit);
    } catch {
      // Некоректна адреса — використаємо наступний варіант.
    }
  }

  const vercelProduction = (process.env.VERCEL_PROJECT_PRODUCTION_URL ?? '').trim();
  if (vercelProduction) {
    try {
      return new URL(`https://${vercelProduction}`);
    } catch {
      // Некоректний домен — пробуємо VERCEL_URL.
    }
  }

  const vercel = (process.env.VERCEL_URL ?? '').trim();
  if (vercel) {
    try {
      return new URL(`https://${vercel}`);
    } catch {
      // Некоректний домен — локальний fallback.
    }
  }

  return new URL(
    process.env.NODE_ENV === 'production' ? 'https://vercel.app' : 'http://localhost:3000',
  );
}

/** Абсолютна адреса фактичного хоста запиту (для динамічних метаданих). */
export async function resolveRequestSiteUrl(): Promise<URL | null> {
  try {
    const requestHeaders = await headers();
    const hostHeader =
      requestHeaders.get('x-forwarded-host') ?? requestHeaders.get('host') ?? '';
    const host = hostHeader.split(',')[0]?.trim();
    if (!host) return null;

    const forwardedProto = requestHeaders.get('x-forwarded-proto')?.split(',')[0]?.trim();
    const isLocal = host.startsWith('localhost') || host.startsWith('127.0.0.1');
    const proto = forwardedProto || (isLocal ? 'http' : 'https');
    return new URL(`${proto}://${host}`);
  } catch {
    return null;
  }
}
