import { NextResponse } from 'next/server';
import { findRoadsByRef } from '@/lib/roadsCatalog';
import { normalizeUkrainianPhone } from '@/lib/authValidation';
import {
  buildTelegramAlreadySubscribedMessage,
  buildTelegramAuthContactKeyboard,
  buildTelegramAuthPhonePromptMessage,
  buildTelegramAuthSuccessMessage,
  buildTelegramRoadNotFoundMessage,
  buildTelegramSubscribedMessage,
  buildTelegramSubscriptionsEmptyMessage,
  buildTelegramSubscriptionsListMessage,
  buildTelegramUnknownInputMessage,
  buildTelegramUnsubscribeKeyboard,
  buildTelegramUnsubscribedMessage,
  buildTelegramWelcomeMessage,
  decodeTelegramAuthStart,
  decodeTelegramStartRoadRef,
  normalizeTelegramRoadRef,
  normalizeTelegramUsername,
} from '@/lib/telegram';
import { getSupabaseAdmin, isSupabaseAdminConfigured } from '@/lib/supabaseAdmin';
import {
  answerTelegramCallbackQuery,
  sendTelegramMessage,
} from '@/services/telegramService';

const NO_STORE_HEADERS = { 'Cache-Control': 'no-store' } as const;

interface TelegramUser {
  id?: number;
  is_bot?: boolean;
  first_name?: string;
  username?: string;
}

interface TelegramChat {
  id: number;
  type?: string;
}

interface TelegramContact {
  phone_number?: string;
  first_name?: string;
  user_id?: number;
}

interface TelegramMessage {
  message_id?: number;
  chat?: TelegramChat;
  from?: TelegramUser;
  text?: string;
  contact?: TelegramContact;
}

interface TelegramCallbackQuery {
  id: string;
  from?: TelegramUser;
  message?: TelegramMessage;
  data?: string;
}

interface TelegramUpdate {
  update_id?: number;
  message?: TelegramMessage;
  callback_query?: TelegramCallbackQuery;
}

interface SubscriptionRow {
  road_ref?: string | null;
}

function jsonResponse(body: unknown, status = 200): NextResponse {
  return NextResponse.json(body, { status, headers: NO_STORE_HEADERS });
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value);
}

function parseCommand(text: string): { command: string; args: string } | null {
  const match = text.trim().match(/^\/([a-zA-Z0-9_]+)(?:@\S+)?(?:\s+([\s\S]*))?$/);
  if (!match) return null;
  return {
    command: match[1].toLowerCase(),
    args: (match[2] ?? '').trim(),
  };
}

function extractStartRoadRef(args: string): string {
  return decodeTelegramStartRoadRef(args);
}

async function resolveRoad(ref: string): Promise<{ ref: string; name: string } | null> {
  const features = await findRoadsByRef(ref);
  if (features.length === 0) return null;
  const named = features.find(
    (feature) => typeof feature.properties.name === 'string' && feature.properties.name.trim(),
  );
  return {
    ref: featureRef(features[0].properties.ref) || ref,
    name: named?.properties.name?.trim() || ref,
  };
}

function featureRef(value: unknown): string {
  return typeof value === 'string' ? normalizeTelegramRoadRef(value) : '';
}

function requireAdmin() {
  if (!isSupabaseAdminConfigured()) {
    throw new Error('Supabase Admin не налаштовано.');
  }
  return getSupabaseAdmin();
}

async function hasSubscription(chatId: number, roadRef: string): Promise<boolean> {
  const admin = requireAdmin();
  const { data, error } = await admin
    .from('telegram_subscriptions')
    .select('road_ref')
    .eq('chat_id', chatId)
    .eq('road_ref', roadRef)
    .limit(1);

  if (error) throw new Error(error.message);
  return Array.isArray(data) && data.length > 0;
}

async function saveSubscription(chatId: number, roadRef: string): Promise<void> {
  const admin = requireAdmin();
  const { error } = await admin.from('telegram_subscriptions').upsert(
    { chat_id: chatId, road_ref: roadRef },
    { onConflict: 'chat_id,road_ref', ignoreDuplicates: true },
  );
  if (error) throw new Error(error.message);
}

async function removeSubscription(chatId: number, roadRef: string): Promise<boolean> {
  const admin = requireAdmin();
  const { error } = await admin
    .from('telegram_subscriptions')
    .delete()
    .eq('chat_id', chatId)
    .eq('road_ref', roadRef);
  if (error) throw new Error(error.message);
  return true;
}

async function listSubscriptionRefs(chatId: number): Promise<string[]> {
  const admin = requireAdmin();
  const { data, error } = await admin
    .from('telegram_subscriptions')
    .select('road_ref')
    .eq('chat_id', chatId)
    .order('created_at', { ascending: true });

  if (error) throw new Error(error.message);
  const rows = (data ?? []) as SubscriptionRow[];
  const refs = rows.map((row) => normalizeTelegramRoadRef(row.road_ref));
  return Array.from(new Set(refs.filter((ref) => ref.length > 0)));
}

async function sendUnavailable(chatId: number): Promise<void> {
  await sendTelegramMessage(
    chatId,
    '😔 Бот тимчасово недоступний. Спробуйте пізніше.',
  );
}

interface TelegramAuthRequest {
  id: string;
  device_id: string;
  status: string;
  expires_at?: string | null;
}

async function handleAuthStart(
  chatId: number,
  deviceId: string,
  from: TelegramUser | undefined,
): Promise<void> {
  if (!from?.id) {
    await sendTelegramMessage(chatId, '😔 Не вдалося визначити ваш Telegram-акаунт.');
    return;
  }
  try {
    const admin = requireAdmin();
    const { data, error } = await admin
      .from('telegram_auth_requests')
      .select('id, device_id, status, expires_at')
      .eq('device_id', deviceId)
      .eq('status', 'pending')
      .order('created_at', { ascending: false })
      .limit(1)
      .maybeSingle();
    if (error) throw new Error(error.message);

    const request = data as TelegramAuthRequest | null;
    if (!request || (request.expires_at && Date.parse(request.expires_at) < Date.now())) {
      await sendTelegramMessage(
        chatId,
        '⚠️ Посилання для входу недійсне або застаріле. Поверніться на сайт Vialy UA і спробуйте ще раз.',
      );
      return;
    }

    const { error: updateError } = await admin
      .from('telegram_auth_requests')
      .update({
        telegram_id: from.id,
        telegram_username: normalizeTelegramUsername(from.username ?? '') || null,
        telegram_first_name: from.first_name?.trim() || null,
      })
      .eq('id', request.id)
      .eq('status', 'pending');
    if (updateError) throw new Error(updateError.message);

    await sendTelegramMessage(
      chatId,
      buildTelegramAuthPhonePromptMessage(),
      buildTelegramAuthContactKeyboard(),
    );
  } catch (error) {
    console.error('Telegram auth start failed:', error);
    await sendUnavailable(chatId);
  }
}

async function handleAuthContact(message: TelegramMessage): Promise<void> {
  const chatId = message.chat?.id;
  const from = message.from;
  const contact = message.contact;
  if (!chatId || !from?.id || !contact) return;

  if (!contact.user_id || contact.user_id !== from.id) {
    await sendTelegramMessage(
      chatId,
      '⚠️ Будь ласка, підтвердіть власний номер телефону кнопкою нижче.',
      buildTelegramAuthContactKeyboard(),
    );
    return;
  }

  const phone = normalizeUkrainianPhone(contact.phone_number);
  if (!phone) {
    await sendTelegramMessage(
      chatId,
      '⚠️ Не вдалося розпізнати український номер. Підтвердіть номер, що починається з +380.',
      buildTelegramAuthContactKeyboard(),
    );
    return;
  }

  try {
    const admin = requireAdmin();
    const { data, error } = await admin
      .from('telegram_auth_requests')
      .select('id, device_id, status, expires_at')
      .eq('telegram_id', from.id)
      .eq('status', 'pending')
      .order('created_at', { ascending: false })
      .limit(1)
      .maybeSingle();
    if (error) throw new Error(error.message);

    const request = data as TelegramAuthRequest | null;
    if (!request || (request.expires_at && Date.parse(request.expires_at) < Date.now())) {
      await sendTelegramMessage(
        chatId,
        '⚠️ Немає активного запиту входу. Відкрийте сайт Vialy UA і натисніть «Увійти через Telegram» ще раз.',
        { remove_keyboard: true },
      );
      return;
    }

    const { error: updateError } = await admin
      .from('telegram_auth_requests')
      .update({
        status: 'completed',
        phone,
        telegram_id: from.id,
        telegram_username: normalizeTelegramUsername(from.username ?? '') || null,
        telegram_first_name: from.first_name?.trim() || null,
        completed_at: new Date().toISOString(),
      })
      .eq('id', request.id)
      .eq('status', 'pending');
    if (updateError) throw new Error(updateError.message);

    await sendTelegramMessage(chatId, buildTelegramAuthSuccessMessage(phone), {
      remove_keyboard: true,
    });
  } catch (error) {
    console.error('Telegram auth contact failed:', error);
    await sendUnavailable(chatId);
  }
}

async function handleStart(
  chatId: number,
  args: string,
  from: TelegramUser | undefined,
): Promise<void> {
  const authDeviceId = decodeTelegramAuthStart(args);
  if (authDeviceId) {
    await handleAuthStart(chatId, authDeviceId, from);
    return;
  }

  const roadRef = extractStartRoadRef(args);
  if (!roadRef) {
    await sendTelegramMessage(chatId, buildTelegramWelcomeMessage());
    return;
  }

  let road: { ref: string; name: string } | null = null;
  try {
    road = await resolveRoad(roadRef);
  } catch (error) {
    console.error('Telegram /start: не вдалося перевірити трасу:', error);
    await sendUnavailable(chatId);
    return;
  }

  if (!road) {
    await sendTelegramMessage(
      chatId,
      `${buildTelegramWelcomeMessage()}\n\n${buildTelegramRoadNotFoundMessage(roadRef)}`,
    );
    return;
  }

  try {
    await saveSubscription(chatId, road.ref);
    await sendTelegramMessage(chatId, buildTelegramSubscribedMessage(road.ref));
  } catch (error) {
    console.error('Telegram /start: не вдалося зберегти підписку:', error);
    await sendUnavailable(chatId);
  }
}

async function handleTextRoadSubscription(chatId: number, text: string): Promise<void> {
  const roadRef = normalizeTelegramRoadRef(text);
  if (!roadRef) {
    await sendTelegramMessage(chatId, buildTelegramUnknownInputMessage());
    return;
  }

  try {
    const road = await resolveRoad(roadRef);
    if (!road) {
      await sendTelegramMessage(chatId, buildTelegramRoadNotFoundMessage(roadRef));
      return;
    }

    if (await hasSubscription(chatId, road.ref)) {
      await sendTelegramMessage(
        chatId,
        buildTelegramAlreadySubscribedMessage(road.ref),
        buildTelegramUnsubscribeKeyboard([road.ref]),
      );
      return;
    }

    await saveSubscription(chatId, road.ref);
    await sendTelegramMessage(chatId, buildTelegramSubscribedMessage(road.ref));
  } catch (error) {
    console.error('Telegram: помилка підписки на трасу:', error);
    await sendUnavailable(chatId);
  }
}

async function handleList(chatId: number): Promise<void> {
  try {
    const refs = await listSubscriptionRefs(chatId);
    if (refs.length === 0) {
      await sendTelegramMessage(chatId, buildTelegramSubscriptionsEmptyMessage());
      return;
    }

    const roads = await Promise.all(
      refs.map(async (ref) => {
        try {
          const road = await resolveRoad(ref);
          return { ref, name: road?.name ?? null };
        } catch {
          return { ref, name: null };
        }
      }),
    );

    await sendTelegramMessage(
      chatId,
      buildTelegramSubscriptionsListMessage(roads),
      buildTelegramUnsubscribeKeyboard(refs),
    );
  } catch (error) {
    console.error('Telegram /list: помилка завантаження підписок:', error);
    await sendUnavailable(chatId);
  }
}

async function handleUnsubscribeCallback(
  callbackQuery: TelegramCallbackQuery,
): Promise<void> {
  const chatId = callbackQuery.message?.chat?.id;
  const data = typeof callbackQuery.data === 'string' ? callbackQuery.data : '';
  const rawRef = data.startsWith('unsubscribe:') ? data.slice('unsubscribe:'.length) : '';
  const roadRef = normalizeTelegramRoadRef(rawRef);

  if (!chatId || !roadRef) {
    await answerTelegramCallbackQuery(callbackQuery.id, 'Не вдалося розпізнати трасу.');
    return;
  }

  try {
    await removeSubscription(chatId, roadRef);
    await answerTelegramCallbackQuery(callbackQuery.id, `Відписано від ${roadRef}`);
    await sendTelegramMessage(chatId, buildTelegramUnsubscribedMessage(roadRef));
  } catch (error) {
    console.error('Telegram callback unsubscribe failed:', error);
    await answerTelegramCallbackQuery(callbackQuery.id, 'Помилка. Спробуйте пізніше.');
  }
}

async function processUpdate(update: TelegramUpdate): Promise<void> {
  if (update.callback_query) {
    await handleUnsubscribeCallback(update.callback_query);
    return;
  }

  const message = update.message;
  const chatId = message?.chat?.id;
  if (!chatId) return;

  if (message?.contact) {
    await handleAuthContact(message);
    return;
  }

  const text = typeof message?.text === 'string' ? message.text.trim() : '';
  if (!text) return;

  const parsedCommand = parseCommand(text);
  if (parsedCommand) {
    switch (parsedCommand.command) {
      case 'start':
        await handleStart(chatId, parsedCommand.args, message?.from);
        return;
      case 'list':
        await handleList(chatId);
        return;
      case 'help':
        await sendTelegramMessage(chatId, buildTelegramWelcomeMessage());
        return;
      default:
        await sendTelegramMessage(
          chatId,
          'Невідома команда. Надішліть номер траси (наприклад, <b>Н-08</b>) або /list.',
        );
        return;
    }
  }

  await handleTextRoadSubscription(chatId, text);
}

/**
 * POST /api/telegram/webhook — приймає оновлення Telegram Bot API.
 * Підтримує /start (з deep-link road_{ref}), текстовий номер траси,
 * /list і inline-кнопки відписки.
 */
export async function POST(request: Request): Promise<Response> {
  const secret = (process.env.TELEGRAM_WEBHOOK_SECRET ?? '').trim();
  if (secret) {
    const provided = request.headers.get('x-telegram-bot-api-secret-token') ?? '';
    if (provided !== secret) {
      return jsonResponse({ ok: false, error: 'Заборонено.' }, 401);
    }
  }

  let payload: unknown;
  try {
    payload = await request.json();
  } catch {
    return jsonResponse({ ok: false, error: 'Некоректний формат оновлення.' }, 400);
  }

  if (!isRecord(payload)) {
    return jsonResponse({ ok: false, error: 'Некоректний формат оновлення.' }, 400);
  }

  try {
    await processUpdate(payload as TelegramUpdate);
  } catch (error) {
    // Завжди повертаємо 200, щоб Telegram не повторював те саме оновлення.
    console.error('Telegram webhook processing failed:', error);
  }

  return jsonResponse({ ok: true });
}
