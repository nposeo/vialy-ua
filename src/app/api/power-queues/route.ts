import { NextResponse } from 'next/server';
import {
  isMissingPowerQueuesTable,
  mapPowerQueueRow,
  type PowerQueueRow,
} from '@/lib/powerQueues';
import { getSupabaseClient, supabaseStatus } from '@/lib/supabase';
import { getSupabaseAdmin, isSupabaseAdminConfigured } from '@/lib/supabaseAdmin';
import type { PowerQueue } from '@/types/power';

const NO_STORE_HEADERS = { 'Cache-Control': 'no-store' } as const;

/**
 * GET /api/power-queues — публічний стан черг відключення світла
 * із таблиці public.power_queues.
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
      .from('power_queues')
      .select('*')
      .order('city', { ascending: true })
      .order('queue', { ascending: true });

    if (error) {
      if (isMissingPowerQueuesTable(error)) {
        return NextResponse.json(
          { queues: [], migrationRequired: true },
          { headers: NO_STORE_HEADERS },
        );
      }
      throw error;
    }

    const queues = ((data ?? []) as PowerQueueRow[])
      .map((row) => mapPowerQueueRow(row))
      .filter((queue): queue is PowerQueue => queue !== null);

    return NextResponse.json({ queues }, { headers: NO_STORE_HEADERS });
  } catch (error) {
    console.error('Не вдалося завантажити черги світла:', error);
    return NextResponse.json(
      { error: 'Не вдалося завантажити графік відключення світла. Спробуйте ще раз.' },
      { status: 500, headers: NO_STORE_HEADERS },
    );
  }
}
