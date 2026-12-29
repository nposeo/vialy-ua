import { after, NextResponse } from 'next/server';
import {
  isBridgesSyncStale,
  mapBridgeRow,
  type BridgeRow,
} from '@/lib/bridges';
import { syncBridgesFromTelegram } from '@/lib/bridgesSync';
import { getSupabaseClient, supabaseStatus } from '@/lib/supabase';
import { getSupabaseAdmin, isSupabaseAdminConfigured } from '@/lib/supabaseAdmin';
import type { Bridge } from '@/types/bridge';

const NO_STORE_HEADERS = { 'Cache-Control': 'no-store' } as const;

/** Не запускати ліниву синхронізацію частіше, ніж раз на хвилину в межах інстансу. */
const LAZY_SYNC_COOLDOWN_MS = 60_000;
let lastLazySyncAt = 0;

function isMissingTableError(error: { code?: string; message?: string }): boolean {
  if (error.code === '42P01' || error.code === 'PGRST205') return true;
  const message = (error.message ?? '').toLowerCase();
  return message.includes('relation') && message.includes('bridges') && message.includes('does not exist');
}

/**
 * Лінива синхронізація: якщо дані київських мостів старші за 5 хвилин,
 * запускаємо парсинг @mostykyiv у фоні (через `after`, не затримуючи відповідь).
 * Так база оновлюється, коли на сайті є відвідувачі, без частих Vercel Cron.
 */
function scheduleLazyBridgeSync(bridges: readonly Bridge[]): void {
  if (!isSupabaseAdminConfigured()) return;
  if (!isBridgesSyncStale(bridges)) return;

  const now = Date.now();
  if (now - lastLazySyncAt < LAZY_SYNC_COOLDOWN_MS) return;
  lastLazySyncAt = now;

  after(async () => {
    try {
      const result = await syncBridgesFromTelegram();
      if (result.updated > 0) {
        console.log(`Лінива синхронізація мостів: оновлено ${result.updated} запис(ів).`);
      }
    } catch (error) {
      console.error('Лінива синхронізація мостів не вдалася:', error);
    }
  });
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
      .filter((bridge): bridge is Bridge => bridge !== null);

    scheduleLazyBridgeSync(bridges);

    return NextResponse.json({ bridges }, { headers: NO_STORE_HEADERS });
  } catch (error) {
    console.error('Не вдалося завантажити мости:', error);
    return NextResponse.json(
      { error: 'Не вдалося завантажити стан мостів. Спробуйте ще раз.' },
      { status: 500, headers: NO_STORE_HEADERS },
    );
  }
}
