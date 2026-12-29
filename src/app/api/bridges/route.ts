import { NextResponse } from 'next/server';
import { mapBridgeRow, type BridgeRow } from '@/lib/bridges';
import { getSupabaseClient, supabaseStatus } from '@/lib/supabase';
import { getSupabaseAdmin, isSupabaseAdminConfigured } from '@/lib/supabaseAdmin';

const NO_STORE_HEADERS = { 'Cache-Control': 'no-store' } as const;

function isMissingTableError(error: { code?: string; message?: string }): boolean {
  if (error.code === '42P01' || error.code === 'PGRST205') return true;
  const message = (error.message ?? '').toLowerCase();
  return message.includes('relation') && message.includes('bridges') && message.includes('does not exist');
}

/**
 * GET /api/bridges — публічний список мостів із таблиці public.bridges.
 * Читає через server-side Supabase (service_role, якщо налаштовано, інакше anon),
 * тому карта й адмін-панель не залежать від браузерного клієнта та RLS.
 */
export async function GET() {
  try {
    const client = isSupabaseAdminConfigured()
      ? getSupabaseAdmin()
      : supabaseStatus.configured
        ? getSupabaseClient()
        : null;

    if (!client) {
      return NextResponse.json(
        { error: 'Supabase не налаштовано на сервері.' },
        { status: 503, headers: NO_STORE_HEADERS },
      );
    }

    const { data, error } = await client
      .from('bridges')
      .select('*')
      .order('city', { ascending: true })
      .order('name', { ascending: true });

    if (error) {
      if (isMissingTableError(error)) {
        return NextResponse.json({ bridges: [] }, { headers: NO_STORE_HEADERS });
      }
      throw error;
    }

    const bridges = ((data ?? []) as BridgeRow[])
      .map((row) => mapBridgeRow(row))
      .filter((bridge): bridge is NonNullable<typeof bridge> => bridge !== null);

    return NextResponse.json({ bridges }, { headers: NO_STORE_HEADERS });
  } catch (error) {
    console.error('Не вдалося завантажити мости:', error);
    return NextResponse.json(
      { error: 'Не вдалося завантажити стан мостів. Спробуйте ще раз.' },
      { status: 500, headers: NO_STORE_HEADERS },
    );
  }
}
