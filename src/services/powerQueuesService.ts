import { mapPowerQueueRow, type PowerQueueRow } from '@/lib/powerQueues';
import type { PowerQueue } from '@/types/power';

const POWER_QUEUES_ENDPOINT = '/api/power-queues';
const REQUEST_TIMEOUT_MS = 12_000;

/** Завантажує стан черг відключення світла через серверний API /api/power-queues. */
export async function fetchPowerQueues(): Promise<PowerQueue[]> {
  let response: Response;
  try {
    response = await fetch(POWER_QUEUES_ENDPOINT, {
      cache: 'no-store',
      signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
    });
  } catch {
    throw new Error('Не вдалося завантажити графік відключення світла. Перевірте з’єднання.');
  }

  const payload: unknown = await response.json().catch(() => null);
  if (!response.ok) {
    const message =
      payload &&
      typeof payload === 'object' &&
      typeof (payload as { error?: unknown }).error === 'string'
        ? (payload as { error: string }).error
        : 'Не вдалося завантажити графік відключення світла. Спробуйте ще раз.';
    throw new Error(message);
  }

  if (
    !payload ||
    typeof payload !== 'object' ||
    !Array.isArray((payload as { queues?: unknown }).queues)
  ) {
    throw new Error('Сервер повернув некоректний список черг світла.');
  }

  return ((payload as { queues: unknown[] }).queues as PowerQueueRow[])
    .map((row) => mapPowerQueueRow(row))
    .filter((queue): queue is PowerQueue => queue !== null);
}
