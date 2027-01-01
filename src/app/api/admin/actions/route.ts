import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { NextResponse, type NextRequest } from 'next/server';
import { ADMIN_SESSION_COOKIE, isValidAdminSession } from '@/lib/adminAuth';
import {
  ADMIN_BRIDGE_SOURCE_NAME,
  BRIDGE_INDICATOR_COLUMNS,
  mapBridgeRow,
  type BridgeRow,
} from '@/lib/bridges';
import {
  aggregateReportRatings,
  buildRoadSegmentCatalog,
  filterActiveEvents,
  mapAdminChatMessageRow,
  mapAdminDriverUserRow,
  mapAdminEventRow,
  mapAdminReportRow,
  parseAdminActionPayload,
  sortChatForModeration,
  sortReportsForModeration,
  type AdminChatMessage,
  type AdminDriverUser,
  type AdminDriverUserRow,
  type AdminEvent,
  type AdminEventRow,
  type AdminReport,
  type AdminReportRow,
  type RoadCatalogFeature,
  type RoadLookup,
  type RoadRatingOverride,
} from '@/lib/adminModeration';
import {
  isMissingChatTable,
  type ChatMessageRow,
  type ChatProfileRow,
} from '@/lib/chat';
import {
  APP_SETTING_KEYS,
  DEFAULT_APP_SETTINGS,
  normalizeAppSettings,
  parseAppSettingsRows,
  type AppSettings,
} from '@/lib/appSettings';
import {
  isMissingPowerQueuesTable,
  mapPowerQueueRow,
  type PowerQueueRow,
} from '@/lib/powerQueues';
import { getSupabaseAdmin } from '@/lib/supabaseAdmin';
import type { PowerQueue } from '@/types/power';

const NO_STORE_HEADERS = { 'Cache-Control': 'no-store' } as const;

interface RoadsGeoCache {
  features: RoadCatalogFeature[];
  lookup: RoadLookup;
  ids: Set<string>;
}

let roadsGeoPromise: Promise<RoadsGeoCache> | null = null;

async function loadRoadsGeo(): Promise<RoadsGeoCache> {
  if (!roadsGeoPromise) {
    roadsGeoPromise = readFile(path.join(process.cwd(), 'public', 'roads.geojson'), 'utf8')
      .then((text) => {
        const parsed = JSON.parse(text) as { features?: unknown };
        const features = Array.isArray(parsed.features)
          ? (parsed.features as RoadCatalogFeature[])
          : [];
        const lookup: RoadLookup = {};
        const ids = new Set<string>();

        for (const feature of features) {
          const props = feature.properties;
          if (!props || typeof props.id !== 'string') continue;
          const id = props.id.trim();
          if (!id) continue;
          ids.add(id);
          lookup[id] = {
            ref: typeof props.ref === 'string' ? props.ref.trim() : '',
            name: typeof props.name === 'string' ? props.name.trim() : '',
          };
        }

        return { features, lookup, ids };
      })
      .catch((error: unknown) => {
        roadsGeoPromise = null;
        throw error;
      });
  }

  return roadsGeoPromise;
}

function jsonError(message: string, status: number): NextResponse {
  return NextResponse.json({ error: message }, { status, headers: NO_STORE_HEADERS });
}

function isAuthorized(request: NextRequest): boolean {
  return isValidAdminSession(request.cookies.get(ADMIN_SESSION_COOKIE)?.value);
}

function isMissingHiddenColumn(error: { code?: string; message?: string }): boolean {
  if (error.code === '42703' || error.code === 'PGRST204') return true;
  return (error.message ?? '').toLowerCase().includes('is_hidden');
}

function isMissingSettingsTable(error: { code?: string; message?: string }): boolean {
  if (error.code === '42P01' || error.code === 'PGRST205') return true;
  const message = (error.message ?? '').toLowerCase();
  return (
    message.includes('app_settings') &&
    (message.includes('does not exist') || message.includes('relation'))
  );
}

/**
 * GET /api/admin/actions — дані для дашборда: останні 50 відгуків,
 * активні події та каталог ділянок із поточними оцінками.
 * Доступ лише з валідною cookie admin_session=true.
 */
export async function GET(request: NextRequest) {
  if (!isAuthorized(request)) {
    return jsonError('Потрібна авторизація адміністратора.', 401);
  }

  try {
    const admin = getSupabaseAdmin();
    const geo = await loadRoadsGeo();

    const [
      reportsResult,
      eventsResult,
      ratingsResult,
      bridgesResult,
      settingsResult,
      powerQueuesResult,
      chatMessagesResult,
      chatBansResult,
      usersResult,
    ] = await Promise.all([
      admin
        .from('road_reports')
        .select(
          'id, road_id, rating, comment, created_at, author_nickname, reports_flag, is_hidden, helpful_votes',
        )
        .order('created_at', { ascending: false })
        .limit(50),
      admin.from('road_events').select('*').order('created_at', { ascending: false }),
      admin.from('road_ratings').select('road_id, rating, reports_count'),
      admin.from('bridges').select('*').order('city').order('name'),
      admin.from('app_settings').select('key, value'),
      admin.from('power_queues').select('*').order('city').order('queue'),
      admin.from('chat_messages').select('*').order('created_at', { ascending: false }).limit(100),
      admin.from('chat_bans').select('device_id, created_at'),
      admin.from('driver_profiles').select('*').order('points', { ascending: false }).limit(1000),
    ]);

    if (reportsResult.error) throw reportsResult.error;
    if (eventsResult.error) throw eventsResult.error;
    if (ratingsResult.error) throw ratingsResult.error;

    let settings: AppSettings = { ...DEFAULT_APP_SETTINGS };
    if (settingsResult.error) {
      if (!isMissingSettingsTable(settingsResult.error)) {
        throw settingsResult.error;
      }
    } else {
      settings = parseAppSettingsRows(settingsResult.data);
    }

    let bridgeRows: BridgeRow[] = [];
    if (bridgesResult.error) {
      const code = (bridgesResult.error as { code?: string }).code;
      if (code === '42P01' || code === 'PGRST205') {
        // Міграція етапу 17 ще не застосована — адмін-панель працює без мостів.
        bridgeRows = [];
      } else {
        throw bridgesResult.error;
      }
    } else {
      bridgeRows = (bridgesResult.data ?? []) as BridgeRow[];
    }

    const bridges = bridgeRows
      .map((row) => mapBridgeRow(row))
      .filter((bridge): bridge is NonNullable<typeof bridge> => bridge !== null);

    let powerQueueRows: PowerQueueRow[] = [];
    if (powerQueuesResult.error) {
      if (!isMissingPowerQueuesTable(powerQueuesResult.error)) {
        throw powerQueuesResult.error;
      }
    } else {
      powerQueueRows = (powerQueuesResult.data ?? []) as PowerQueueRow[];
    }

    const powerQueues = powerQueueRows
      .map((row) => mapPowerQueueRow(row))
      .filter((queue): queue is PowerQueue => queue !== null);

    const reports = sortReportsForModeration(
      ((reportsResult.data ?? []) as AdminReportRow[])
        .map((row) => mapAdminReportRow(row, geo.lookup))
        .filter((report): report is AdminReport => report !== null),
    );

    const nowMs = Date.now();
    const events = filterActiveEvents(
      ((eventsResult.data ?? []) as AdminEventRow[])
        .map((row) => mapAdminEventRow(row))
        .filter((event): event is AdminEvent => event !== null),
      nowMs,
    );

    const ratingOverrides: Record<string, RoadRatingOverride> = {};
    for (const row of (ratingsResult.data ?? []) as Array<{
      road_id?: unknown;
      rating?: unknown;
      reports_count?: unknown;
    }>) {
      const roadId = typeof row.road_id === 'string' ? row.road_id.trim() : '';
      const rating = Number(row.rating);
      const reportsCount = Number(row.reports_count);
      if (!roadId || !Number.isFinite(rating) || !Number.isFinite(reportsCount)) continue;
      ratingOverrides[roadId] = {
        rating,
        reportsCount: Math.max(0, Math.floor(reportsCount)),
      };
    }

    const roads = buildRoadSegmentCatalog(geo.features, ratingOverrides);

    let chatMessageRows: ChatMessageRow[] = [];
    if (chatMessagesResult.error) {
      if (!isMissingChatTable(chatMessagesResult.error)) {
        throw chatMessagesResult.error;
      }
    } else {
      chatMessageRows = (chatMessagesResult.data ?? []) as ChatMessageRow[];
    }

    const bannedDevices = new Set<string>();
    if (chatBansResult.error) {
      if (!isMissingChatTable(chatBansResult.error)) {
        throw chatBansResult.error;
      }
    } else {
      for (const row of (chatBansResult.data ?? []) as Array<{ device_id?: unknown }>) {
        if (typeof row.device_id === 'string' && row.device_id.trim()) {
          bannedDevices.add(row.device_id.trim().toLowerCase());
        }
      }
    }

    const chatDeviceIds = Array.from(
      new Set(
        chatMessageRows
          .map((row) => (typeof row.device_id === 'string' ? row.device_id.trim() : ''))
          .filter(Boolean),
      ),
    );
    const chatProfiles = new Map<string, ChatProfileRow>();
    if (chatDeviceIds.length > 0) {
      const { data: profileRows, error: profileError } = await admin
        .from('driver_profiles')
        .select('device_id, nickname, reports_count')
        .in('device_id', chatDeviceIds);
      if (!profileError) {
        for (const row of (profileRows ?? []) as ChatProfileRow[]) {
          if (typeof row.device_id === 'string' && row.device_id.trim()) {
            chatProfiles.set(row.device_id.trim(), row);
          }
        }
      }
    }

    const chatMessages = sortChatForModeration(
      chatMessageRows
        .map((row) => {
          const deviceId = typeof row.device_id === 'string' ? row.device_id.trim() : '';
          return mapAdminChatMessageRow(
            row,
            chatProfiles.get(deviceId),
            bannedDevices.has(deviceId.toLowerCase()),
          );
        })
        .filter((message): message is AdminChatMessage => message !== null),
    );

    let userRows: AdminDriverUserRow[] = [];
    if (usersResult.error) {
      const code = (usersResult.error as { code?: string }).code;
      if (code !== '42P01' && code !== 'PGRST205') {
        throw usersResult.error;
      }
    } else {
      userRows = (usersResult.data ?? []) as AdminDriverUserRow[];
    }

    const users = userRows
      .map((row) => {
        const deviceId = typeof row.device_id === 'string' ? row.device_id.trim().toLowerCase() : '';
        return mapAdminDriverUserRow(row, bannedDevices.has(deviceId));
      })
      .filter((user): user is AdminDriverUser => user !== null);

    return NextResponse.json(
      { reports, events, roads, bridges, settings, powerQueues, chatMessages, users },
      { headers: NO_STORE_HEADERS },
    );
  } catch (error) {
    console.error('Не вдалося завантажити дані адмін-панелі:', error);
    return jsonError(
      'Не вдалося завантажити дані адмін-панелі. Перевірте налаштування сервера та спробуйте ще раз.',
      500,
    );
  }
}

/**
 * POST /api/admin/actions — дії модератора:
 *  - delete_report: видалити відгук і перерахувати рейтинг ділянки;
 *  - delete_event: прибрати подію з карти;
 *  - update_road: вручну змінити рейтинг і кількість оцінок ділянки.
 */
export async function POST(request: NextRequest) {
  if (!isAuthorized(request)) {
    return jsonError('Потрібна авторизація адміністратора.', 401);
  }

  let payload: unknown;
  try {
    payload = await request.json();
  } catch {
    return jsonError('Некоректний JSON-запит.', 400);
  }

  const parsed = parseAdminActionPayload(payload);
  if (!parsed.ok) {
    return jsonError(parsed.error, 400);
  }

  try {
    const admin = getSupabaseAdmin();

    if (parsed.action === 'delete_report') {
      const { data: existing, error: findError } = await admin
        .from('road_reports')
        .select('id, road_id')
        .eq('id', parsed.id)
        .maybeSingle();

      if (findError) throw findError;
      if (!existing) {
        return jsonError('Відгук не знайдено.', 404);
      }

      const roadId = String((existing as { road_id?: unknown }).road_id ?? '').trim();

      const { error: deleteError } = await admin
        .from('road_reports')
        .delete()
        .eq('id', parsed.id);
      if (deleteError) throw deleteError;

      let remainingResult = await admin
        .from('road_reports')
        .select('rating')
        .eq('road_id', roadId)
        .eq('is_hidden', false);

      if (remainingResult.error && isMissingHiddenColumn(remainingResult.error)) {
        remainingResult = await admin
          .from('road_reports')
          .select('rating')
          .eq('road_id', roadId);
      }
      if (remainingResult.error) throw remainingResult.error;

      const aggregate = aggregateReportRatings(
        ((remainingResult.data ?? []) as Array<{ rating?: unknown }>).map((row) =>
          Number(row.rating),
        ),
      );

      const { error: upsertError } = await admin.from('road_ratings').upsert(
        {
          road_id: roadId,
          rating: aggregate.rating,
          reports_count: aggregate.reportsCount,
          updated_at: new Date().toISOString(),
        },
        { onConflict: 'road_id' },
      );
      if (upsertError) throw upsertError;

      return NextResponse.json(
        {
          ok: true,
          action: 'delete_report',
          id: parsed.id,
          roadId,
          rating: aggregate.rating,
          reportsCount: aggregate.reportsCount,
        },
        { headers: NO_STORE_HEADERS },
      );
    }

    if (parsed.action === 'delete_event') {
      const { data: deleted, error: deleteError } = await admin
        .from('road_events')
        .delete()
        .eq('id', parsed.id)
        .select('id');

      if (deleteError) throw deleteError;
      if (!deleted || deleted.length === 0) {
        return jsonError('Подію не знайдено.', 404);
      }

      return NextResponse.json(
        { ok: true, action: 'delete_event', id: parsed.id },
        { headers: NO_STORE_HEADERS },
      );
    }

    if (parsed.action === 'update_settings') {
      const nowIso = new Date().toISOString();
      const normalizedSettings = normalizeAppSettings(parsed.settings);
      const rows = APP_SETTING_KEYS.map((key) => ({
        key,
        value: normalizedSettings[key],
        updated_at: nowIso,
      }));
      const { error: upsertError } = await admin
        .from('app_settings')
        .upsert(rows, { onConflict: 'key' });
      if (upsertError) {
        if (isMissingSettingsTable(upsertError)) {
          return jsonError(
            'Таблиця налаштувань ще не створена. Застосуйте міграцію 20261231_app_settings.sql.',
            503,
          );
        }
        throw upsertError;
      }

      return NextResponse.json(
        { ok: true, action: 'update_settings', settings: normalizedSettings },
        { headers: NO_STORE_HEADERS },
      );
    }

    if (parsed.action === 'update_bridge') {
      const update: Record<string, unknown> = {
        updated_at: new Date().toISOString(),
        source_name: ADMIN_BRIDGE_SOURCE_NAME,
      };
      for (const [indicator, status] of Object.entries(parsed.indicators)) {
        if (!status) continue;
        const column = BRIDGE_INDICATOR_COLUMNS[indicator as keyof typeof BRIDGE_INDICATOR_COLUMNS];
        if (column) update[column] = status;
      }
      if (parsed.indicator && parsed.status) {
        const column = BRIDGE_INDICATOR_COLUMNS[parsed.indicator];
        update[column] = parsed.status;
      }
      if (parsed.comment !== undefined) {
        update.comment = parsed.comment;
      }

      const { data, error } = await admin
        .from('bridges')
        .update(update)
        .eq('id', parsed.bridgeId)
        .select('*')
        .maybeSingle();
      if (error) throw error;
      if (!data) {
        return jsonError('Міст не знайдено.', 404);
      }

      const bridge = mapBridgeRow(data as BridgeRow);
      if (!bridge) {
        return jsonError('Не вдалося прочитати оновлений стан мосту.', 500);
      }

      return NextResponse.json(
        { ok: true, action: 'update_bridge', bridge },
        { headers: NO_STORE_HEADERS },
      );
    }

    if (parsed.action === 'delete_chat_message') {
      const { data: existing, error: findError } = await admin
        .from('chat_messages')
        .select('id')
        .eq('id', parsed.id)
        .maybeSingle();
      if (findError) {
        if (isMissingChatTable(findError)) {
          return jsonError(
            'Таблиця чату ще не створена. Застосуйте міграцію 20270103_chat.sql.',
            503,
          );
        }
        throw findError;
      }
      if (!existing) {
        return jsonError('Повідомлення чату не знайдено.', 404);
      }

      const { error: deleteError } = await admin
        .from('chat_messages')
        .delete()
        .eq('id', parsed.id);
      if (deleteError) throw deleteError;

      return NextResponse.json(
        { ok: true, action: 'delete_chat_message', id: parsed.id },
        { headers: NO_STORE_HEADERS },
      );
    }

    if (parsed.action === 'delete_driver') {
      const { data: existing, error: findError } = await admin
        .from('driver_profiles')
        .select('device_id')
        .eq('device_id', parsed.deviceId)
        .maybeSingle();
      if (findError) throw findError;
      if (!existing) {
        return jsonError('Користувача не знайдено.', 404);
      }

      const { error: deleteError } = await admin
        .from('driver_profiles')
        .delete()
        .eq('device_id', parsed.deviceId);
      if (deleteError) throw deleteError;

      // Прибираємо можливий бан і приховуємо повідомлення чату видаленого водія.
      const { error: unbanError } = await admin
        .from('chat_bans')
        .delete()
        .eq('device_id', parsed.deviceId);
      if (unbanError && !isMissingChatTable(unbanError)) {
        console.error('Не вдалося прибрати бан користувача:', unbanError.message);
      }
      const { error: hideError } = await admin
        .from('chat_messages')
        .update({ is_hidden: true })
        .eq('device_id', parsed.deviceId);
      if (hideError && !isMissingChatTable(hideError)) {
        console.error('Не вдалося приховати повідомлення користувача:', hideError.message);
      }

      return NextResponse.json(
        { ok: true, action: 'delete_driver', deviceId: parsed.deviceId },
        { headers: NO_STORE_HEADERS },
      );
    }

    if (parsed.action === 'ban_chat_device' || parsed.action === 'ban_driver') {
      const { error: banError } = await admin.from('chat_bans').upsert(
        {
          device_id: parsed.deviceId,
          reason: 'Порушення правил чату (рішення модератора)',
          created_at: new Date().toISOString(),
        },
        { onConflict: 'device_id' },
      );
      if (banError) {
        if (isMissingChatTable(banError)) {
          return jsonError(
            'Таблиця чату ще не створена. Застосуйте міграцію 20270103_chat.sql.',
            503,
          );
        }
        throw banError;
      }

      // Ховаємо всі повідомлення заблокованого пристрою.
      const { error: hideError } = await admin
        .from('chat_messages')
        .update({ is_hidden: true })
        .eq('device_id', parsed.deviceId);
      if (hideError) {
        if (isMissingChatTable(hideError)) {
          return jsonError(
            'Таблиця чату ще не створена. Застосуйте міграцію 20270103_chat.sql.',
            503,
          );
        }
        throw hideError;
      }

      return NextResponse.json(
        { ok: true, action: parsed.action, deviceId: parsed.deviceId },
        { headers: NO_STORE_HEADERS },
      );
    }

    if (parsed.action === 'update_power_queue') {
      const { data: existingRow, error: findError } = await admin
        .from('power_queues')
        .select('*')
        .eq('city', parsed.city)
        .eq('queue', parsed.queue)
        .maybeSingle();
      if (findError) {
        if (isMissingPowerQueuesTable(findError)) {
          return jsonError(
            'Таблиця черг світла ще не створена. Застосуйте міграцію 20270102_power_queues.sql.',
            503,
          );
        }
        throw findError;
      }

      const existing = mapPowerQueueRow(existingRow as PowerQueueRow | null);
      const nextHasPower = parsed.hasPower ?? existing?.hasPower ?? true;
      const nextScheduleText =
        parsed.scheduleText !== undefined
          ? parsed.scheduleText
          : existing?.scheduleText ?? null;

      const { data, error } = await admin
        .from('power_queues')
        .upsert(
          {
            city: parsed.city,
            queue: parsed.queue,
            has_power: nextHasPower,
            schedule_text: nextScheduleText,
            updated_at: new Date().toISOString(),
          },
          { onConflict: 'city,queue' },
        )
        .select('*')
        .maybeSingle();
      if (error) {
        if (isMissingPowerQueuesTable(error)) {
          return jsonError(
            'Таблиця черг світла ще не створена. Застосуйте міграцію 20270102_power_queues.sql.',
            503,
          );
        }
        throw error;
      }

      const queue = mapPowerQueueRow(data as PowerQueueRow | null);
      if (!queue) {
        return jsonError('Не вдалося прочитати оновлений стан черги світла.', 500);
      }

      return NextResponse.json(
        { ok: true, action: 'update_power_queue', powerQueue: queue },
        { headers: NO_STORE_HEADERS },
      );
    }

    const geo = await loadRoadsGeo();
    if (!geo.ids.has(parsed.roadId)) {
      return jsonError('Ділянку траси не знайдено у roads.geojson.', 404);
    }

    const { error: upsertError } = await admin.from('road_ratings').upsert(
      {
        road_id: parsed.roadId,
        rating: parsed.rating,
        reports_count: parsed.reportsCount,
        updated_at: new Date().toISOString(),
      },
      { onConflict: 'road_id' },
    );
    if (upsertError) throw upsertError;

    return NextResponse.json(
      {
        ok: true,
        action: 'update_road',
        roadId: parsed.roadId,
        rating: parsed.rating,
        reportsCount: parsed.reportsCount,
      },
      { headers: NO_STORE_HEADERS },
    );
  } catch (error) {
    console.error('Не вдалося виконати дію адмін-панелі:', error);
    return jsonError(
      'Не вдалося виконати дію. Перевірте налаштування сервера та спробуйте ще раз.',
      500,
    );
  }
}
