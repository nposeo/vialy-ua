import { randomUUID } from 'node:crypto';
import { NextResponse, type NextRequest } from 'next/server';
import {
  buildClientHash,
  getClientIp,
  isHoneypotTriggered,
  normalizeDeviceId,
} from '@/lib/antiSpam';
import {
  getChatNickname,
  isMissingChatTable,
  isRegisteredChatProfile,
  mapChatMessageRow,
  parseChatSendPayload,
  type ChatMessageRow,
  type ChatProfileRow,
} from '@/lib/chat';
import { getSupabaseAdmin } from '@/lib/supabaseAdmin';
import {
  CHAT_MAX_MESSAGES_PER_HOUR,
  CHAT_MESSAGE_LIMIT,
  CHAT_MIN_INTERVAL_SECONDS,
  isChatFilter,
  type ChatFilter,
  type ChatMessage,
} from '@/types/chat';

const NO_STORE_HEADERS = { 'Cache-Control': 'no-store' } as const;
const DB_TIMEOUT_MS = 12_000;
const HOUR_MS = 60 * 60 * 1000;

function jsonResponse(body: unknown, status = 200): NextResponse {
  return NextResponse.json(body, { status, headers: NO_STORE_HEADERS });
}

function errorResponse(error: string, status: number): NextResponse {
  return jsonResponse({ error }, status);
}

async function loadProfilesMap(
  deviceIds: readonly string[],
): Promise<Map<string, ChatProfileRow>> {
  const map = new Map<string, ChatProfileRow>();
  if (deviceIds.length === 0) return map;

  try {
    const admin = getSupabaseAdmin();
    const { data, error } = await admin
      .from('driver_profiles')
      .select('device_id, nickname, reports_count')
      .in('device_id', deviceIds)
      .abortSignal(AbortSignal.timeout(DB_TIMEOUT_MS));
    if (error) {
      console.error('Не вдалося завантажити профілі для чату:', error.message);
      return map;
    }
    for (const row of (data ?? []) as ChatProfileRow[]) {
      if (typeof row.device_id === 'string' && row.device_id.trim()) {
        map.set(row.device_id.trim(), row);
      }
    }
  } catch (error) {
    console.error('Не вдалося завантажити профілі для чату:', error);
  }
  return map;
}

/**
 * GET /api/chat?tag=all|dnipro|kyiv|zaporizhzhia|highways&limit=50
 * Повертає останні не приховані повідомлення чату водіїв.
 */
export async function GET(request: NextRequest) {
  const url = new URL(request.url);
  const rawTag = url.searchParams.get('tag') ?? 'all';
  if (!isChatFilter(rawTag)) {
    return errorResponse('Невідомий фільтр чату.', 400);
  }
  const filter: ChatFilter = rawTag;

  const rawLimit = Number(url.searchParams.get('limit') ?? CHAT_MESSAGE_LIMIT);
  const limit =
    Number.isFinite(rawLimit) && rawLimit > 0
      ? Math.min(CHAT_MESSAGE_LIMIT, Math.floor(rawLimit))
      : CHAT_MESSAGE_LIMIT;

  try {
    const admin = getSupabaseAdmin();
    let query = admin
      .from('chat_messages')
      .select('*')
      .eq('is_hidden', false)
      .order('created_at', { ascending: false })
      .limit(limit);
    if (filter !== 'all') {
      query = query.eq('tag', filter);
    }

    const { data, error } = await query.abortSignal(AbortSignal.timeout(DB_TIMEOUT_MS));
    if (error) {
      if (isMissingChatTable(error)) {
        return jsonResponse({ messages: [], migrationRequired: true });
      }
      throw error;
    }

    const rows = (data ?? []) as ChatMessageRow[];
    const deviceIds = Array.from(
      new Set(
        rows
          .map((row) => (typeof row.device_id === 'string' ? row.device_id.trim() : ''))
          .filter(Boolean),
      ),
    );
    const profiles = await loadProfilesMap(deviceIds);

    const messages = rows
      .map((row) => {
        const deviceId = typeof row.device_id === 'string' ? row.device_id.trim() : '';
        return mapChatMessageRow(row, profiles.get(deviceId));
      })
      .filter((message): message is ChatMessage => message !== null)
      // У стрічці чату старіші повідомлення зверху, новіші — знизу.
      .reverse();

    return jsonResponse({ messages });
  } catch (error) {
    console.error('Не вдалося завантажити чат водіїв:', error);
    return errorResponse('Не вдалося завантажити чат. Спробуйте ще раз.', 500);
  }
}

/**
 * POST /api/chat — надсилання повідомлення лише зареєстрованими водіями
 * (профіль у driver_profiles має прив'язку auth_user_id / email / phone /
 * telegram_id / phantom_wallet).
 * Ліміти: 1 повідомлення / 15 секунд і 15 повідомлень / годину на device+IP.
 */
export async function POST(request: NextRequest) {
  let body: unknown;
  try {
    body = await request.json();
  } catch {
    return errorResponse('Некоректний формат запиту.', 400);
  }

  if (
    body &&
    typeof body === 'object' &&
    !Array.isArray(body) &&
    isHoneypotTriggered(body as Record<string, unknown>)
  ) {
    return jsonResponse({ ok: true });
  }

  const parsed = parseChatSendPayload(body);
  if (!parsed.ok) {
    return errorResponse(parsed.error, 400);
  }

  const deviceId = normalizeDeviceId(parsed.deviceId);
  if (!deviceId) {
    return errorResponse('Некоректний ідентифікатор пристрою.', 400);
  }

  try {
    const admin = getSupabaseAdmin();

    // 1. Бан пристрою.
    const { data: banRow, error: banError } = await admin
      .from('chat_bans')
      .select('device_id')
      .eq('device_id', deviceId)
      .abortSignal(AbortSignal.timeout(DB_TIMEOUT_MS))
      .maybeSingle();
    if (banError) {
      if (isMissingChatTable(banError)) {
        return errorResponse(
          'Таблиця чату ще не створена. Застосуйте міграцію 20270103_chat.sql.',
          503,
        );
      }
      throw banError;
    }
    if (banRow) {
      return errorResponse('Ваш пристрій заблоковано для чату. Зверніться до адміністратора.', 403);
    }

    // 2. Rate limiting через spam_logs (15 секунд між повідомленнями, 15/годину).
    const clientHash = buildClientHash(getClientIp(request.headers), deviceId);
    const now = Date.now();
    const sinceHourIso = new Date(now - HOUR_MS).toISOString();
    const { data: logRows, error: logError } = await admin
      .from('spam_logs')
      .select('created_at')
      .eq('client_hash', clientHash)
      .eq('action_type', 'chat_message')
      .gte('created_at', sinceHourIso)
      .order('created_at', { ascending: false })
      .limit(CHAT_MAX_MESSAGES_PER_HOUR + 5)
      .abortSignal(AbortSignal.timeout(DB_TIMEOUT_MS));
    if (logError) {
      throw logError;
    }

    const timestamps = ((logRows ?? []) as Array<{ created_at?: unknown }>)
      .map((row) => (typeof row.created_at === 'string' ? Date.parse(row.created_at) : NaN))
      .filter((value) => Number.isFinite(value));

    if (timestamps.length > 0) {
      const latest = Math.max(...timestamps);
      const elapsed = now - latest;
      if (elapsed < CHAT_MIN_INTERVAL_SECONDS * 1000) {
        const retryAfterSeconds = Math.max(
          1,
          Math.ceil((CHAT_MIN_INTERVAL_SECONDS * 1000 - elapsed) / 1000),
        );
        return jsonResponse(
          {
            error: `Зачекайте ${retryAfterSeconds} с перед наступним повідомленням.`,
            retryAfterSeconds,
          },
          429,
        );
      }
    }
    if (timestamps.length >= CHAT_MAX_MESSAGES_PER_HOUR) {
      return errorResponse(
        `Не більше ${CHAT_MAX_MESSAGES_PER_HOUR} повідомлень на годину. Спробуйте пізніше.`,
        429,
      );
    }

    // 3. Перевірка реєстрації та позивного з driver_profiles.
    // Читати чат можуть усі, писати — лише профілі з прив'язкою акаунта.
    const { data: profileData, error: profileError } = await admin
      .from('driver_profiles')
      .select(
        'device_id, nickname, reports_count, auth_user_id, email, phone, telegram_id, phantom_wallet',
      )
      .eq('device_id', deviceId)
      .abortSignal(AbortSignal.timeout(DB_TIMEOUT_MS))
      .maybeSingle();
    if (profileError) {
      console.error('Не вдалося прочитати профіль для чату:', profileError.message);
      return errorResponse('Не вдалося перевірити профіль водія. Спробуйте ще раз.', 500);
    }
    const profile = (profileData as ChatProfileRow | null) ?? null;
    if (!isRegisteredChatProfile(profile)) {
      return errorResponse(
        'Щоб писати в чат водіїв, увійдіть в акаунт або зареєструйтеся.',
        403,
      );
    }

    const nickname = getChatNickname(profile);

    // 4. Збереження повідомлення.
    const { data: inserted, error: insertError } = await admin
      .from('chat_messages')
      .insert({
        device_id: deviceId,
        nickname,
        tag: parsed.tag,
        message: parsed.message,
      })
      .select('*')
      .abortSignal(AbortSignal.timeout(DB_TIMEOUT_MS))
      .maybeSingle();
    if (insertError) {
      if (isMissingChatTable(insertError)) {
        return errorResponse(
          'Таблиця чату ще не створена. Застосуйте міграцію 20270103_chat.sql.',
          503,
        );
      }
      throw insertError;
    }

    const message = mapChatMessageRow(inserted as ChatMessageRow | null, profile);
    if (!message) {
      return errorResponse('Не вдалося прочитати збережене повідомлення.', 500);
    }

    // 5. Фіксуємо успішну спробу в spam_logs для наступних лімітів.
    const { error: spamInsertError } = await admin
      .from('spam_logs')
      .insert({
        id: randomUUID(),
        client_hash: clientHash,
        action_type: 'chat_message',
        created_at: new Date().toISOString(),
      })
      .abortSignal(AbortSignal.timeout(DB_TIMEOUT_MS));
    if (spamInsertError) {
      console.error('Не вдалося записати ліміт чату в spam_logs:', spamInsertError.message);
    }

    return jsonResponse({ ok: true, message }, 201);
  } catch (error) {
    console.error('Не вдалося надіслати повідомлення чату:', error);
    return errorResponse('Не вдалося надіслати повідомлення. Спробуйте ще раз.', 500);
  }
}
