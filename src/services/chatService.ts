import type { ChatFilter, ChatMessage, ChatTag } from '@/types/chat';

const CHAT_ENDPOINT = '/api/chat';
const CHAT_FLAG_ENDPOINT = '/api/chat/flag';
const REQUEST_TIMEOUT_MS = 12_000;

function readErrorMessage(
  payload: unknown,
  fallback: string,
): string {
  if (
    payload &&
    typeof payload === 'object' &&
    typeof (payload as { error?: unknown }).error === 'string' &&
    (payload as { error: string }).error.trim()
  ) {
    return (payload as { error: string }).error;
  }
  return fallback;
}

function isChatMessage(value: unknown): value is ChatMessage {
  if (!value || typeof value !== 'object') return false;
  const record = value as Record<string, unknown>;
  return (
    typeof record.id === 'number' &&
    typeof record.deviceId === 'string' &&
    typeof record.nickname === 'string' &&
    typeof record.tag === 'string' &&
    typeof record.message === 'string'
  );
}

/** Завантажує останні повідомлення чату (до 50) за вибраним фільтром. */
export async function fetchChatMessages(filter: ChatFilter = 'all'): Promise<ChatMessage[]> {
  let response: Response;
  try {
    response = await fetch(
      `${CHAT_ENDPOINT}?tag=${encodeURIComponent(filter)}&limit=50`,
      {
        cache: 'no-store',
        signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
      },
    );
  } catch {
    throw new Error('Не вдалося завантажити чат. Перевірте з’єднання.');
  }

  const payload: unknown = await response.json().catch(() => null);
  if (!response.ok) {
    throw new Error(
      readErrorMessage(payload, 'Не вдалося завантажити чат. Спробуйте ще раз.'),
    );
  }

  if (
    !payload ||
    typeof payload !== 'object' ||
    !Array.isArray((payload as { messages?: unknown }).messages)
  ) {
    throw new Error('Сервер повернув некоректний список повідомлень.');
  }

  return ((payload as { messages: unknown[] }).messages).filter(isChatMessage);
}

export interface SendChatMessageInput {
  deviceId: string;
  tag: ChatTag;
  message: string;
}

/** Надсилає нове повідомлення в живий чат. */
export async function sendChatMessage(input: SendChatMessageInput): Promise<ChatMessage> {
  let response: Response;
  try {
    response = await fetch(CHAT_ENDPOINT, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(input),
      signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
    });
  } catch {
    throw new Error('Не вдалося надіслати повідомлення. Перевірте з’єднання.');
  }

  const payload: unknown = await response.json().catch(() => null);
  if (!response.ok) {
    throw new Error(
      readErrorMessage(payload, 'Не вдалося надіслати повідомлення. Спробуйте ще раз.'),
    );
  }

  const message =
    payload && typeof payload === 'object'
      ? (payload as { message?: unknown }).message
      : null;
  if (!isChatMessage(message)) {
    throw new Error('Сервер повернув некоректне повідомлення.');
  }
  return message;
}

export interface FlagChatMessageResult {
  reportsFlag: number;
  hidden: boolean;
}

/** Скарга на повідомлення чату; після 3 скарг воно приховується. */
export async function flagChatMessage(messageId: number): Promise<FlagChatMessageResult> {
  let response: Response;
  try {
    response = await fetch(CHAT_FLAG_ENDPOINT, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ id: messageId }),
      signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
    });
  } catch {
    throw new Error('Не вдалося надіслати скаргу. Перевірте з’єднання.');
  }

  const payload: unknown = await response.json().catch(() => null);
  if (!response.ok) {
    throw new Error(
      readErrorMessage(payload, 'Не вдалося надіслати скаргу. Спробуйте ще раз.'),
    );
  }

  const record =
    payload && typeof payload === 'object'
      ? (payload as { reportsFlag?: unknown; hidden?: unknown })
      : {};
  return {
    reportsFlag:
      typeof record.reportsFlag === 'number' && Number.isFinite(record.reportsFlag)
        ? record.reportsFlag
        : 0,
    hidden: record.hidden === true,
  };
}
