import { createClient, type SupabaseClient } from '@supabase/supabase-js';

const rawUrl = (process.env.NEXT_PUBLIC_SUPABASE_URL ?? '').trim();
const rawKey = (process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY ?? '').trim();

export interface SupabaseStatus {
  /** Чи можна використовувати Supabase у браузері. */
  configured: boolean;
  /** Пояснення українською, чому інтеграція вимкнена (null, якщо все гаразд). */
  message: string | null;
}

/** Повертає нормалізований origin URL або null, якщо це не http(s)-адреса. */
function parseProjectUrl(value: string): string | null {
  try {
    const url = new URL(value);
    if (url.protocol !== 'https:' && url.protocol !== 'http:') return null;
    return url.origin;
  } catch {
    return null;
  }
}

/**
 * Секретні ключі Supabase (sb_secret_…, service_role JWT, персональні токени sbp_…)
 * не можна передавати в браузер. Такий ключ у NEXT_PUBLIC_* — це критична помилка.
 */
function isSecretKey(value: string): boolean {
  if (value.startsWith('sb_secret_') || value.startsWith('sbp_')) return true;

  const parts = value.split('.');
  if (parts.length !== 3) return false;

  try {
    const base64 = parts[1].replace(/-/g, '+').replace(/_/g, '/');
    const padded = base64 + '='.repeat((4 - (base64.length % 4)) % 4);
    const payload = JSON.parse(atob(padded)) as { role?: string };
    return payload.role === 'service_role';
  } catch {
    return false;
  }
}

function resolveStatus(): SupabaseStatus {
  if (!rawUrl && !rawKey) {
    return {
      configured: false,
      message:
        'Не задано NEXT_PUBLIC_SUPABASE_URL і NEXT_PUBLIC_SUPABASE_ANON_KEY. Показано демонстраційні оцінки.',
    };
  }

  if (!rawUrl) {
    return {
      configured: false,
      message: 'Не задано NEXT_PUBLIC_SUPABASE_URL. Показано демонстраційні оцінки.',
    };
  }

  const projectUrl = parseProjectUrl(rawUrl);
  if (!projectUrl) {
    return {
      configured: false,
      message:
        'NEXT_PUBLIC_SUPABASE_URL має містити адресу проєкту вигляду https://<project-ref>.supabase.co, а не ключ.',
    };
  }

  if (!rawKey) {
    return {
      configured: false,
      message: 'Не задано NEXT_PUBLIC_SUPABASE_ANON_KEY. Показано демонстраційні оцінки.',
    };
  }

  if (isSecretKey(rawKey)) {
    return {
      configured: false,
      message:
        'NEXT_PUBLIC_SUPABASE_ANON_KEY містить секретний ключ. У браузері можна використовувати лише публічний publishable/anon ключ.',
    };
  }

  return { configured: true, message: null };
}

export const supabaseStatus: SupabaseStatus = resolveStatus();

/**
 * Канонічна адреса проєкту (лише origin). Якщо в NEXT_PUBLIC_SUPABASE_URL
 * вставили повне посилання на кшталт https://<ref>.supabase.co/rest/v1/,
 * supabase-js все одно отримає origin і не продублює /rest/v1.
 */
const projectUrl = supabaseStatus.configured ? parseProjectUrl(rawUrl) : null;

/**
 * Єдиний клієнт Supabase для браузера.
 * Створюється лише за коректних публічних налаштувань; інакше дорівнює null,
 * а застосунок працює на демонстраційних оцінках із roads.geojson.
 */
export const supabase: SupabaseClient | null =
  projectUrl !== null
    ? createClient(projectUrl, rawKey, {
        auth: {
          persistSession: false,
          autoRefreshToken: false,
          detectSessionInUrl: false,
        },
      })
    : null;

/** Повертає клієнт або кидає зрозумілу українську помилку. */
export function getSupabaseClient(): SupabaseClient {
  if (!supabase) {
    throw new Error(
      supabaseStatus.message ?? 'Синхронізацію з Supabase не налаштовано.',
    );
  }
  return supabase;
}
