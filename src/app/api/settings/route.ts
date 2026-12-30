import { connection, NextResponse } from 'next/server';
import {
  DEFAULT_APP_SETTINGS,
  parseAppSettingsRows,
  type AppSettings,
} from '@/lib/appSettings';
import { getSupabaseClient, supabaseStatus } from '@/lib/supabase';
import { getSupabaseAdmin, isSupabaseAdminConfigured } from '@/lib/supabaseAdmin';

const NO_STORE_HEADERS = { 'Cache-Control': 'no-store' } as const;

function isMissingTableError(error: { code?: string; message?: string }): boolean {
  if (error.code === '42P01' || error.code === 'PGRST205') return true;
  const message = (error.message ?? '').toLowerCase();
  return (
    message.includes('app_settings') &&
    (message.includes('does not exist') || message.includes('relation'))
  );
}

/**
 * GET /api/settings — публічні налаштування застосунку (фідбек і реквізити підтримки).
 * Якщо таблиця ще не створена або Supabase не налаштований — повертаємо дефолти.
 */
export async function GET() {
  await connection();
  try {
    const client = isSupabaseAdminConfigured()
      ? getSupabaseAdmin()
      : supabaseStatus.configured
        ? getSupabaseClient()
        : null;

    if (!client) {
      return NextResponse.json<{ settings: AppSettings }>(
        { settings: DEFAULT_APP_SETTINGS },
        { headers: NO_STORE_HEADERS },
      );
    }

    const { data, error } = await client.from('app_settings').select('key, value');
    if (error) {
      if (isMissingTableError(error)) {
        return NextResponse.json<{ settings: AppSettings }>(
          { settings: DEFAULT_APP_SETTINGS },
          { headers: NO_STORE_HEADERS },
        );
      }
      throw error;
    }

    return NextResponse.json<{ settings: AppSettings }>(
      { settings: parseAppSettingsRows(data) },
      { headers: NO_STORE_HEADERS },
    );
  } catch (error) {
    console.error('Не вдалося завантажити налаштування застосунку:', error);
    return NextResponse.json<{ settings: AppSettings }>(
      { settings: DEFAULT_APP_SETTINGS },
      { headers: NO_STORE_HEADERS },
    );
  }
}
