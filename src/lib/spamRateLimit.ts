import { randomUUID } from 'node:crypto';
import { RATE_LIMIT_WINDOW_MINUTES } from '@/lib/antiSpam';
import { getSupabaseClient } from '@/lib/supabase';

const REQUEST_TIMEOUT_MS = 8000;

export interface SpamSlotResult {
  allowed: boolean;
  remaining: number;
}

interface PostgrestLikeError {
  code?: string;
  message?: string;
}

function extractJsonObject(data: unknown): Record<string, unknown> | null {
  if (Array.isArray(data)) {
    const first = data[0];
    return first && typeof first === 'object' ? (first as Record<string, unknown>) : null;
  }
  return data && typeof data === 'object' ? (data as Record<string, unknown>) : null;
}

function isMissingRpcFunction(error: PostgrestLikeError | null): boolean {
  if (!error) return false;
  if (error.code === 'PGRST202') return true;
  const message = error.message ?? '';
  return (
    message.includes('Could not find the function') ||
    message.includes('does not exist')
  );
}

/**
 * Резервний шлях до застосування SQL-міграції: live-таблиця spam_logs уже
 * доступна anon. Після міграції доступ закритий і використовується лише RPC.
 */
async function consumeSpamSlotDirect(
  clientHash: string,
  actionType: string,
  limit: number,
  windowMinutes: number,
): Promise<SpamSlotResult> {
  const client = getSupabaseClient();
  const since = new Date(Date.now() - windowMinutes * 60_000).toISOString();

  const { count, error: countError } = await client
    .from('spam_logs')
    .select('id', { count: 'exact', head: true })
    .eq('client_hash', clientHash)
    .eq('action_type', actionType)
    .gte('created_at', since)
    .abortSignal(AbortSignal.timeout(REQUEST_TIMEOUT_MS));

  if (countError) {
    throw new Error('Не вдалося перевірити обмеження запитів.');
  }

  const current = count ?? 0;
  if (current >= limit) {
    return { allowed: false, remaining: 0 };
  }

  const { error: insertError } = await client
    .from('spam_logs')
    .insert({
      id: randomUUID(),
      client_hash: clientHash,
      action_type: actionType,
      created_at: new Date().toISOString(),
    })
    .abortSignal(AbortSignal.timeout(REQUEST_TIMEOUT_MS));

  if (insertError) {
    throw new Error('Не вдалося перевірити обмеження запитів.');
  }

  return { allowed: true, remaining: Math.max(0, limit - current - 1) };
}

/**
 * Атомарно перевіряє ліміт дій для client_hash і записує спробу в spam_logs.
 * Використовує security definer RPC consume_spam_slot.
 */
export async function consumeSpamSlot(
  clientHash: string,
  actionType: string,
  limit: number,
  windowMinutes: number = RATE_LIMIT_WINDOW_MINUTES,
): Promise<SpamSlotResult> {
  const client = getSupabaseClient();

  const { data, error } = await client
    .rpc('consume_spam_slot', {
      p_client_hash: clientHash,
      p_action_type: actionType,
      p_limit: limit,
      p_window_minutes: windowMinutes,
    })
    .abortSignal(AbortSignal.timeout(REQUEST_TIMEOUT_MS));

  if (!error) {
    const row = extractJsonObject(data);
    if (!row || typeof row.allowed !== 'boolean') {
      throw new Error('Некоректна відповідь перевірки обмежень запитів.');
    }
    return {
      allowed: row.allowed,
      remaining: typeof row.remaining === 'number' ? row.remaining : 0,
    };
  }

  if (!isMissingRpcFunction(error)) {
    throw new Error('Не вдалося перевірити обмеження запитів.');
  }

  return consumeSpamSlotDirect(clientHash, actionType, limit, windowMinutes);
}
