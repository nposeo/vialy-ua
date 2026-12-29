import { getSupabaseClient, supabaseStatus } from '@/lib/supabase';
import { mapBridgeRow, type BridgeRow } from '@/lib/bridges';
import type {
  Bridge,
  BridgeIndicatorKey,
  BridgeStatus,
} from '@/types/bridge';

const REQUEST_TIMEOUT_MS = 12_000;

function mapBridgeRows(rows: unknown): Bridge[] {
  if (!Array.isArray(rows)) return [];
  return (rows as BridgeRow[])
    .map((row) => mapBridgeRow(row))
    .filter((bridge): bridge is Bridge => bridge !== null);
}

async function fetchBridgesFromApi(): Promise<Bridge[]> {
  const response = await fetch('/api/bridges', {
    cache: 'no-store',
    signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
  });
  const payload: unknown = await response.json().catch(() => null);
  if (!response.ok) {
    throw new Error('Не вдалося завантажити стан мостів. Спробуйте ще раз.');
  }
  if (
    !payload ||
    typeof payload !== 'object' ||
    !Array.isArray((payload as { bridges?: unknown }).bridges)
  ) {
    throw new Error('Сервер повернув некоректний список мостів.');
  }
  return mapBridgeRows((payload as { bridges: unknown }).bridges);
}

async function fetchBridgesDirect(): Promise<Bridge[]> {
  const client = getSupabaseClient();
  const { data, error } = await client
    .from('bridges')
    .select('*')
    .order('city', { ascending: true })
    .order('name', { ascending: true })
    .abortSignal(AbortSignal.timeout(REQUEST_TIMEOUT_MS));

  if (error) {
    throw new Error('Не вдалося завантажити стан мостів. Спробуйте ще раз.');
  }
  return mapBridgeRows(data);
}

/** Завантажує всі мости з таблиці public.bridges. */
export async function fetchBridges(): Promise<Bridge[]> {
  try {
    return await fetchBridgesFromApi();
  } catch (apiError) {
    // Якщо серверний API тимчасово недоступний, пробуємо публічний клієнт Supabase.
    if (supabaseStatus.configured) {
      try {
        return await fetchBridgesDirect();
      } catch {
        // нижче повертаємо помилку API
      }
    }
    throw apiError;
  }
}

export interface ReportBridgeChangeInput {
  bridgeId: string;
  indicator: BridgeIndicatorKey;
  status: BridgeStatus;
  comment?: string;
  deviceId?: string | null;
  formOpenedAt?: number;
  websiteUrl?: string;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value);
}

/**
 * Швидкий репорт водія про зміну стану моста через /api/bridges/report.
 * Повертає оновлений міст із бази.
 */
export async function reportBridgeChange(input: ReportBridgeChangeInput): Promise<Bridge> {
  let response: Response;
  try {
    response = await fetch('/api/bridges/report', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        bridgeId: input.bridgeId,
        indicator: input.indicator,
        status: input.status,
        comment: input.comment ?? '',
        deviceId: input.deviceId ?? null,
        formOpenedAt: input.formOpenedAt,
        website_url: input.websiteUrl ?? '',
      }),
      signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
    });
  } catch {
    throw new Error('Не вдалося надіслати повідомлення. Перевірте з’єднання та спробуйте ще раз.');
  }

  const payload: unknown = await response.json().catch(() => null);

  if (!response.ok) {
    const message =
      isRecord(payload) && typeof payload.error === 'string' && payload.error.trim()
        ? payload.error
        : 'Не вдалося оновити стан мосту. Спробуйте ще раз.';
    throw new Error(message);
  }

  const bridge =
    isRecord(payload) && isRecord(payload.bridge)
      ? mapBridgeRow(payload.bridge as BridgeRow)
      : null;
  if (!bridge) {
    throw new Error('База даних повернула некоректну відповідь. Спробуйте ще раз.');
  }

  return bridge;
}
