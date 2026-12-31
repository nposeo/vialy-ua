'use client';

import { createBrowserClient } from '@supabase/ssr';
import type { SupabaseClient } from '@supabase/supabase-js';

let cachedClient: SupabaseClient | null = null;

function readConfig(): { url: string; anonKey: string } | null {
  const url = (process.env.NEXT_PUBLIC_SUPABASE_URL ?? '').trim();
  const anonKey = (process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY ?? '').trim();
  if (!url || !anonKey) return null;
  try {
    const parsed = new URL(url);
    if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') return null;
    return { url: parsed.origin, anonKey };
  } catch {
    return null;
  }
}

export function isSupabaseAuthBrowserConfigured(): boolean {
  return readConfig() !== null;
}

/** Браузерний клієнт Supabase Auth із cookie-сесією (спільний для всіх компонентів). */
export function getSupabaseAuthBrowser(): SupabaseClient {
  if (cachedClient) return cachedClient;
  const config = readConfig();
  if (!config) {
    throw new Error('Supabase Auth не налаштовано в браузері.');
  }
  cachedClient = createBrowserClient(config.url, config.anonKey);
  return cachedClient;
}
