import { createServerClient } from '@supabase/ssr';
import type { SupabaseClient } from '@supabase/supabase-js';
import { cookies } from 'next/headers';

function parseProjectUrl(value: string): string | null {
  try {
    const url = new URL(value);
    if (url.protocol !== 'https:' && url.protocol !== 'http:') return null;
    return url.origin;
  } catch {
    return null;
  }
}

export function isSupabaseAuthConfigured(): boolean {
  const rawUrl = (process.env.NEXT_PUBLIC_SUPABASE_URL ?? '').trim();
  const anonKey = (process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY ?? '').trim();
  return Boolean(parseProjectUrl(rawUrl) && anonKey);
}

function getSupabaseAuthConfig(): { url: string; anonKey: string } {
  const rawUrl = (process.env.NEXT_PUBLIC_SUPABASE_URL ?? '').trim();
  const anonKey = (process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY ?? '').trim();
  const url = parseProjectUrl(rawUrl);
  if (!url || !anonKey) {
    throw new Error('Supabase Auth не налаштовано: перевірте NEXT_PUBLIC_SUPABASE_URL і NEXT_PUBLIC_SUPABASE_ANON_KEY.');
  }
  return { url, anonKey };
}

/**
 * Серверний Supabase-клієнт для сесій водія (cookie-based PKCE).
 * Використовувати лише в Route Handlers / Server Components.
 */
export async function createSupabaseAuthServerClient(): Promise<SupabaseClient> {
  const { url, anonKey } = getSupabaseAuthConfig();
  const cookieStore = await cookies();

  return createServerClient(url, anonKey, {
    cookies: {
      getAll() {
        return cookieStore.getAll().map(({ name, value }) => ({ name, value }));
      },
      setAll(cookiesToSet) {
        try {
          for (const { name, value, options } of cookiesToSet) {
            cookieStore.set(name, value, options);
          }
        } catch {
          // У Server Components запис cookie заборонено — сесію оновить middleware/route.
        }
      },
    },
  });
}
