import { createClient, type SupabaseClient } from '@supabase/supabase-js';

/**
 * СЕРВЕРНИЙ клієнт Supabase із service_role ключем.
 *
 * Використовувати ЛИШЕ в API Route Handlers і Server Components.
 * Ніколи не імпортувати в 'use client' компоненти: секретний ключ
 * не має потрапляти в браузерний бандл.
 */

interface CachedAdminClient {
  url: string;
  key: string;
  client: SupabaseClient;
}

let cachedAdminClient: CachedAdminClient | null = null;

function parseProjectUrl(value: string): string | null {
  try {
    const url = new URL(value);
    if (url.protocol !== 'https:' && url.protocol !== 'http:') return null;
    return url.origin;
  } catch {
    return null;
  }
}

/** Чи задано URL проєкту та service_role ключ для серверного клієнта. */
export function isSupabaseAdminConfigured(): boolean {
  const rawUrl = (process.env.NEXT_PUBLIC_SUPABASE_URL ?? '').trim();
  const serviceRoleKey = (process.env.SUPABASE_SERVICE_ROLE_KEY ?? '').trim();
  return Boolean(parseProjectUrl(rawUrl) && serviceRoleKey);
}

/**
 * Повертає серверний Supabase-клієнт із service_role ключем.
 * Клієнт кешується на рівні процесу, доки не зміняться URL або ключ.
 */
export function getSupabaseAdmin(): SupabaseClient {
  const rawUrl = (process.env.NEXT_PUBLIC_SUPABASE_URL ?? '').trim();
  const serviceRoleKey = (process.env.SUPABASE_SERVICE_ROLE_KEY ?? '').trim();

  if (!rawUrl) {
    throw new Error('Не задано NEXT_PUBLIC_SUPABASE_URL для серверного клієнта Supabase.');
  }

  const projectUrl = parseProjectUrl(rawUrl);
  if (!projectUrl) {
    throw new Error(
      'NEXT_PUBLIC_SUPABASE_URL має містити коректну https-адресу проєкту Supabase.',
    );
  }

  if (!serviceRoleKey) {
    throw new Error('Не задано SUPABASE_SERVICE_ROLE_KEY для серверного клієнта Supabase.');
  }

  if (
    !cachedAdminClient ||
    cachedAdminClient.url !== projectUrl ||
    cachedAdminClient.key !== serviceRoleKey
  ) {
    cachedAdminClient = {
      url: projectUrl,
      key: serviceRoleKey,
      client: createClient(projectUrl, serviceRoleKey, {
        auth: {
          persistSession: false,
          autoRefreshToken: false,
          detectSessionInUrl: false,
        },
      }),
    };
  }

  return cachedAdminClient.client;
}
