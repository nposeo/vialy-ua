import {
  MOSTYKYIV_SOURCE_NAME,
  getBridgeCatalogEntry,
  mapBridgeRow,
  mergeBridgeUpdate,
  parseMostykyivHtml,
  toBridgeRow,
  type BridgeRow,
} from '@/lib/bridges';
import { getSupabaseAdmin } from '@/lib/supabaseAdmin';

const MOSTYKYIV_URL = 'https://t.me/s/mostykyiv';
const FETCH_TIMEOUT_MS = 15_000;

export interface BridgeSyncResult {
  ok: true;
  updated: number;
  source: string;
  messageText: string | null;
  updatedIds: string[];
}

/**
 * Завантажує публічну сторінку каналу @mostykyiv, парсить останнє
 * повідомлення зі статусами мостів Києва та оновлює таблицю bridges.
 * Використовує service_role — викликати лише на сервері.
 */
export async function syncBridgesFromTelegram(): Promise<BridgeSyncResult> {
  const response = await fetch(MOSTYKYIV_URL, {
    headers: {
      'User-Agent': 'Mozilla/5.0 (compatible; VialyUA/1.0; +https://vialy.ua)',
      Accept: 'text/html,application/xhtml+xml',
      'Accept-Language': 'uk,en;q=0.8',
    },
    cache: 'no-store',
    signal: AbortSignal.timeout(FETCH_TIMEOUT_MS),
  });

  if (!response.ok) {
    throw new Error(`Telegram returned HTTP ${response.status}`);
  }

  const html = await response.text();
  const parsed = parseMostykyivHtml(html);

  if (parsed.updates.length === 0) {
    return {
      ok: true,
      updated: 0,
      source: MOSTYKYIV_SOURCE_NAME,
      messageText: parsed.messageText,
      updatedIds: [],
    };
  }

  const admin = getSupabaseAdmin();
  const ids = parsed.updates.map((update) => update.bridgeId);
  const { data: existingRows, error: selectError } = await admin
    .from('bridges')
    .select('*')
    .in('id', ids);

  if (selectError) throw selectError;

  const existingById = new Map<string, BridgeRow>();
  for (const row of (existingRows ?? []) as BridgeRow[]) {
    if (typeof row.id === 'string') existingById.set(row.id, row);
  }

  const nowIso = new Date().toISOString();
  const rowsToUpsert: Array<Record<string, unknown>> = [];
  const updatedIds: string[] = [];

  for (const update of parsed.updates) {
    const existingRow = existingById.get(update.bridgeId);
    const base = existingRow
      ? mapBridgeRow(existingRow)
      : getBridgeCatalogEntry(update.bridgeId);
    if (!base) continue;

    const merged = mergeBridgeUpdate(base, update, nowIso, MOSTYKYIV_SOURCE_NAME);
    rowsToUpsert.push(toBridgeRow(merged));
    updatedIds.push(merged.id);
  }

  if (rowsToUpsert.length > 0) {
    const { error: upsertError } = await admin
      .from('bridges')
      .upsert(rowsToUpsert, { onConflict: 'id' });
    if (upsertError) throw upsertError;
  }

  return {
    ok: true,
    updated: rowsToUpsert.length,
    source: MOSTYKYIV_SOURCE_NAME,
    messageText: parsed.messageText,
    updatedIds,
  };
}
