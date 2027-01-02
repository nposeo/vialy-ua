'use client';

import { useEffect, useMemo, useState, type FormEvent } from 'react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import BridgeIcon from '@/components/BridgeIcon';
import {
  APP_SETTING_FIELDS,
  DEFAULT_APP_SETTINGS,
  normalizeAppSettings,
  type AppSettings,
  type AppSettingKey,
} from '@/lib/appSettings';
import {
  isRegisteredDriverUser,
  searchRoadSegments,
  sortChatForModeration,
  sortReportsForModeration,
  type AdminChatMessage,
  type AdminDriverUser,
  type AdminEvent,
  type AdminReport,
  type AdminRoadSegment,
} from '@/lib/adminModeration';
import { mapBridgeRow, type BridgeRow } from '@/lib/bridges';
import { getDriverRank } from '@/services/gamificationService';
import {
  getPowerQueueKey,
  mapPowerQueueRow,
  type PowerQueueRow,
} from '@/lib/powerQueues';
import { ROAD_EVENT_TYPE_META } from '@/types/event';
import { CHAT_FILTERS, CHAT_FILTER_LABELS, CHAT_TAG_LABELS, type ChatFilter } from '@/types/chat';
import {
  POWER_CITIES,
  POWER_CITY_LABELS,
  getPowerQueueLabel,
  type PowerCity,
  type PowerQueue,
} from '@/types/power';
import {
  BRIDGE_CITIES,
  BRIDGE_CITY_LABELS,
  BRIDGE_INDICATOR_META,
  BRIDGE_INDICATOR_ORDER,
  getBridgeSeverity,
  getBridgeSeverityLabel,
  isBridgeClosed,
  type Bridge,
  type BridgeCity,
  type BridgeIndicatorKey,
  type BridgeIndicatorStatus,
} from '@/types/bridge';
import { getRatingColor, getRatingLabel } from '@/types/road';

type TabId =
  | 'reports'
  | 'events'
  | 'roads'
  | 'bridges'
  | 'power'
  | 'chat'
  | 'users'
  | 'settings';

interface AdminData {
  reports: AdminReport[];
  events: AdminEvent[];
  roads: AdminRoadSegment[];
  bridges: Bridge[];
  powerQueues: PowerQueue[];
  chatMessages: AdminChatMessage[];
  users: AdminDriverUser[];
  settings: AppSettings;
}

interface BridgeDraft {
  rightBank: BridgeIndicatorStatus;
  leftBank: BridgeIndicatorStatus;
  publicTransport: BridgeIndicatorStatus;
  metro: BridgeIndicatorStatus;
  pedestrian: BridgeIndicatorStatus;
  comment: string;
}

function toBridgeDraft(bridge: Bridge): BridgeDraft {
  return {
    rightBank: bridge.rightBank,
    leftBank: bridge.leftBank,
    publicTransport: bridge.publicTransport,
    metro: bridge.metro,
    pedestrian: bridge.pedestrian,
    comment: bridge.comment ?? '',
  };
}

interface ActionPayload {
  ok?: boolean;
  error?: string;
  roadId?: string;
  rating?: number;
  reportsCount?: number;
  bridge?: unknown;
  powerQueue?: unknown;
  chatMessage?: unknown;
  deviceId?: string;
  settings?: unknown;
}

const ADMIN_RATING_SYNC_KEY = 'vialy:admin-road-rating';
const SEARCH_RESULTS_LIMIT = 80;

const DATE_TIME_FORMATTER = new Intl.DateTimeFormat('uk-UA', {
  day: '2-digit',
  month: '2-digit',
  year: 'numeric',
  hour: '2-digit',
  minute: '2-digit',
});

const RATING_FORMATTER = new Intl.NumberFormat('uk-UA', {
  minimumFractionDigits: 1,
  maximumFractionDigits: 2,
});

function formatDateTime(iso: string): string {
  const date = new Date(iso);
  return Number.isNaN(date.getTime()) ? '—' : DATE_TIME_FORMATTER.format(date);
}

function formatRatingValue(value: number): string {
  return RATING_FORMATTER.format(value);
}

function formatRatingInput(value: number): string {
  return Number.isInteger(value) ? value.toFixed(1) : String(Math.round(value * 100) / 100);
}

function renderStars(rating: number): string {
  const rounded = Math.min(5, Math.max(0, Math.round(rating)));
  return `${'★'.repeat(rounded)}${'☆'.repeat(5 - rounded)}`;
}

function publishRoadRatingUpdate(roadId: string, rating: number, reportsCount: number): void {
  try {
    window.localStorage.setItem(
      ADMIN_RATING_SYNC_KEY,
      JSON.stringify({ roadId, rating, reportsCount, updatedAt: Date.now() }),
    );
  } catch {
    // localStorage може бути недоступним у приватному режимі — карта оновиться при наступному завантаженні.
  }
}

export default function AdminDashboard() {
  const router = useRouter();
  const [data, setData] = useState<AdminData | null>(null);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [sessionExpired, setSessionExpired] = useState(false);
  const [reloadToken, setReloadToken] = useState(0);

  const [activeTab, setActiveTab] = useState<TabId>('reports');
  const [busyKey, setBusyKey] = useState<string | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);
  const [actionMessage, setActionMessage] = useState<string | null>(null);
  const [loggingOut, setLoggingOut] = useState(false);

  const [query, setQuery] = useState('');
  const [selectedRoadId, setSelectedRoadId] = useState<string | null>(null);
  const [ratingInput, setRatingInput] = useState('4.0');
  const [reportsCountInput, setReportsCountInput] = useState('0');
  const [bridgeDrafts, setBridgeDrafts] = useState<Record<string, BridgeDraft>>({});
  const [bridgeCityFilter, setBridgeCityFilter] = useState<'all' | BridgeCity>('all');
  const [syncingBridges, setSyncingBridges] = useState(false);
  const [powerDrafts, setPowerDrafts] = useState<Record<string, string>>({});
  const [powerCityFilter, setPowerCityFilter] = useState<'all' | PowerCity>('all');
  const [chatFilter, setChatFilter] = useState<ChatFilter>('all');
  const [userFilter, setUserFilter] = useState<'registered' | 'anonymous' | 'all'>(
    'registered',
  );
  const [settingsDraft, setSettingsDraft] = useState<AppSettings>(() => ({
    ...DEFAULT_APP_SETTINGS,
  }));

  useEffect(() => {
    let cancelled = false;

    async function loadDashboard() {
      try {
        const response = await fetch('/api/admin/actions', { cache: 'no-store' });
        const payload = (await response.json().catch(() => null)) as
          | {
              reports?: unknown;
              events?: unknown;
              roads?: unknown;
              bridges?: unknown;
              powerQueues?: unknown;
              chatMessages?: unknown;
              users?: unknown;
              settings?: unknown;
              error?: string;
            }
          | null;

        if (cancelled) return;

        if (response.status === 401) {
          setSessionExpired(true);
          setLoadError('Сесія адміністратора завершилася. Увійдіть ще раз.');
          return;
        }

        if (
          !response.ok ||
          !payload ||
          !Array.isArray(payload.reports) ||
          !Array.isArray(payload.events) ||
          !Array.isArray(payload.roads)
        ) {
          const message =
            payload && typeof payload.error === 'string' && payload.error.trim()
              ? payload.error
              : 'Не вдалося завантажити дані адмін-панелі. Спробуйте ще раз.';
          setLoadError(message);
          return;
        }

        setSessionExpired(false);
        setLoadError(null);
        const bridgeRows = Array.isArray(payload.bridges)
          ? (payload.bridges as BridgeRow[])
          : [];
        const powerQueueRows = Array.isArray(payload.powerQueues)
          ? (payload.powerQueues as PowerQueueRow[])
          : [];
        const loadedSettings = normalizeAppSettings(payload.settings);
        const chatMessages = Array.isArray(payload.chatMessages)
          ? sortChatForModeration(payload.chatMessages as AdminChatMessage[])
          : [];
        const users = Array.isArray(payload.users)
          ? (payload.users as AdminDriverUser[])
          : [];
        setBridgeDrafts({});
        setPowerDrafts({});
        setSettingsDraft(loadedSettings);
        setData({
          reports: sortReportsForModeration(payload.reports as AdminReport[]),
          events: payload.events as AdminEvent[],
          roads: payload.roads as AdminRoadSegment[],
          bridges: bridgeRows
            .map((row) => mapBridgeRow(row))
            .filter((bridge): bridge is Bridge => bridge !== null),
          powerQueues: powerQueueRows
            .map((row) => mapPowerQueueRow(row))
            .filter((queue): queue is PowerQueue => queue !== null),
          chatMessages,
          users,
          settings: loadedSettings,
        });
      } catch {
        if (cancelled) return;
        setLoadError('Не вдалося завантажити дані адмін-панелі. Перевірте з’єднання та спробуйте ще раз.');
      } finally {
        if (!cancelled) setLoading(false);
      }
    }

    void loadDashboard();
    return () => {
      cancelled = true;
    };
  }, [reloadToken]);

  const selectedRoad = useMemo(
    () => data?.roads.find((road) => road.id === selectedRoadId) ?? null,
    [data, selectedRoadId],
  );

  const searchResults = useMemo(
    () => (data ? searchRoadSegments(data.roads, query, SEARCH_RESULTS_LIMIT) : []),
    [data, query],
  );

  const flaggedReportsCount = useMemo(
    () => (data ? data.reports.filter((report) => report.reportsFlag > 0).length : 0),
    [data],
  );

  const parsedRating = Number.parseFloat(ratingInput.replace(',', '.'));
  const previewRating = Number.isFinite(parsedRating)
    ? Math.min(5, Math.max(1, parsedRating))
    : (selectedRoad?.rating ?? 3);
  const previewColor = getRatingColor(previewRating);
  const previewLabel = getRatingLabel(previewRating);

  function retryLoad() {
    setLoading(true);
    setLoadError(null);
    setSessionExpired(false);
    setReloadToken((token) => token + 1);
  }

  async function handleLogout() {
    if (loggingOut) return;
    setLoggingOut(true);
    setActionError(null);
    try {
      const response = await fetch('/api/admin/logout', { method: 'POST' });
      if (!response.ok) throw new Error('logout failed');
      router.refresh();
    } catch {
      setActionError('Не вдалося вийти. Перевірте з’єднання та спробуйте ще раз.');
    } finally {
      setLoggingOut(false);
    }
  }

  async function performAction(
    key: string,
    body: Record<string, unknown>,
    onSuccess: (payload: ActionPayload) => void,
  ) {
    if (busyKey) return;
    setBusyKey(key);
    setActionError(null);
    setActionMessage(null);

    try {
      const response = await fetch('/api/admin/actions', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(body),
      });
      const payload = (await response.json().catch(() => null)) as ActionPayload | null;

      if (!response.ok) {
        if (response.status === 401) {
          setSessionExpired(true);
          setLoadError('Сесія адміністратора завершилася. Увійдіть ще раз.');
          return;
        }
        const message =
          payload && typeof payload.error === 'string' && payload.error.trim()
            ? payload.error
            : 'Не вдалося виконати дію. Спробуйте ще раз.';
        throw new Error(message);
      }

      onSuccess(payload ?? {});
    } catch (error) {
      setActionError(
        error instanceof Error
          ? error.message
          : 'Не вдалося виконати дію. Перевірте з’єднання та спробуйте ще раз.',
      );
    } finally {
      setBusyKey(null);
    }
  }

  function applyRoadUpdate(roadId: string, rating: number, reportsCount: number) {
    setData((previous) => {
      if (!previous) return previous;
      return {
        ...previous,
        roads: previous.roads.map((road) =>
          road.id === roadId
            ? { ...road, rating, reportsCount, hasOverride: true }
            : road,
        ),
      };
    });

    if (selectedRoadId === roadId) {
      setRatingInput(formatRatingInput(rating));
      setReportsCountInput(String(reportsCount));
    }
  }

  function handleDeleteReport(report: AdminReport) {
    void performAction(
      `report:${report.id}`,
      { action: 'delete_report', id: report.id },
      (payload) => {
        const rating = Number(payload.rating);
        const reportsCount = Number(payload.reportsCount);
        const roadId = typeof payload.roadId === 'string' ? payload.roadId : report.roadId;

        setData((previous) => {
          if (!previous) return previous;
          const nextReports = previous.reports.filter((item) => item.id !== report.id);
          const nextRoads =
            Number.isFinite(rating) && Number.isFinite(reportsCount)
              ? previous.roads.map((road) =>
                  road.id === roadId
                    ? { ...road, rating, reportsCount, hasOverride: true }
                    : road,
                )
              : previous.roads;
          return { ...previous, reports: nextReports, roads: nextRoads };
        });

        if (
          selectedRoadId === roadId &&
          Number.isFinite(rating) &&
          Number.isFinite(reportsCount)
        ) {
          setRatingInput(formatRatingInput(rating));
          setReportsCountInput(String(reportsCount));
        }

        setActionMessage(
          'Відгук видалено. Рейтинг ділянки перераховано й оновлено в базі.',
        );
      },
    );
  }

  function handleDeleteEvent(event: AdminEvent) {
    void performAction(
      `event:${event.id}`,
      { action: 'delete_event', id: event.id },
      () => {
        setData((previous) => {
          if (!previous) return previous;
          return {
            ...previous,
            events: previous.events.filter((item) => item.id !== event.id),
          };
        });
        setActionMessage('Подію прибрано з карти.');
      },
    );
  }

  function applyBridgeUpdate(updated: Bridge) {
    setBridgeDrafts((previous) => ({
      ...previous,
      [updated.id]: toBridgeDraft(updated),
    }));
    setData((previous) => {
      if (!previous) return previous;
      return {
        ...previous,
        bridges: previous.bridges.map((bridge) =>
          bridge.id === updated.id ? updated : bridge,
        ),
      };
    });
  }

  function handleBridgeDraftChange(
    bridge: Bridge,
    indicator: BridgeIndicatorKey,
    status: BridgeIndicatorStatus,
  ) {
    const field = BRIDGE_INDICATOR_META[indicator].field;
    setBridgeDrafts((previous) => {
      const current = previous[bridge.id] ?? toBridgeDraft(bridge);
      return {
        ...previous,
        [bridge.id]: { ...current, [field]: status },
      };
    });
    setActionError(null);
    setActionMessage(null);
  }

  function handleBridgeCommentDraftChange(bridge: Bridge, comment: string) {
    setBridgeDrafts((previous) => {
      const current = previous[bridge.id] ?? toBridgeDraft(bridge);
      return {
        ...previous,
        [bridge.id]: { ...current, comment },
      };
    });
    setActionError(null);
    setActionMessage(null);
  }

  function handleSaveBridge(bridge: Bridge, event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const draft = bridgeDrafts[bridge.id] ?? toBridgeDraft(bridge);

    void performAction(
      `bridge:${bridge.id}`,
      {
        action: 'update_bridge',
        bridgeId: bridge.id,
        indicators: {
          right_bank: draft.rightBank,
          left_bank: draft.leftBank,
          public_transport: draft.publicTransport,
          metro: draft.metro,
          pedestrian: draft.pedestrian,
        },
        comment: draft.comment.trim(),
      },
      (payload) => {
        const updated = mapBridgeRow(payload.bridge as BridgeRow | undefined);
        if (updated) {
          applyBridgeUpdate(updated);
          setActionMessage(
            `Стан мосту «${updated.name}» збережено. Карта вже використовує нові дані.`,
          );
        } else {
          setActionMessage(`Стан мосту «${bridge.name}» оновлено.`);
          retryLoad();
        }
      },
    );
  }

  function applyPowerQueueUpdate(updated: PowerQueue) {
    const key = getPowerQueueKey(updated.city, updated.queue);
    setPowerDrafts((previous) => {
      const next = { ...previous };
      delete next[key];
      return next;
    });
    setData((previous) => {
      if (!previous) return previous;
      const exists = previous.powerQueues.some(
        (queue) => queue.city === updated.city && queue.queue === updated.queue,
      );
      return {
        ...previous,
        powerQueues: exists
          ? previous.powerQueues.map((queue) =>
              queue.city === updated.city && queue.queue === updated.queue
                ? updated
                : queue,
            )
          : [...previous.powerQueues, updated],
      };
    });
  }

  function handlePowerScheduleDraftChange(queue: PowerQueue, value: string) {
    const key = getPowerQueueKey(queue.city, queue.queue);
    setPowerDrafts((previous) => ({ ...previous, [key]: value }));
    setActionError(null);
    setActionMessage(null);
  }

  function handleTogglePowerQueue(queue: PowerQueue) {
    const key = getPowerQueueKey(queue.city, queue.queue);
    const scheduleText = (powerDrafts[key] ?? queue.scheduleText ?? '').trim();
    void performAction(
      `power:${key}`,
      {
        action: 'update_power_queue',
        city: queue.city,
        queue: queue.queue,
        hasPower: !queue.hasPower,
        scheduleText,
      },
      (payload) => {
        const updated = mapPowerQueueRow(payload.powerQueue as PowerQueueRow | undefined);
        if (updated) {
          applyPowerQueueUpdate(updated);
          setActionMessage(
            `${getPowerQueueLabel(updated.queue)} (${POWER_CITY_LABELS[updated.city]}): ${
              updated.hasPower ? 'світло є' : 'світла немає'
            }.`,
          );
        } else {
          setActionMessage(
            `${getPowerQueueLabel(queue.queue)} (${POWER_CITY_LABELS[queue.city]}) оновлено.`,
          );
          retryLoad();
        }
      },
    );
  }

  function handleSavePowerSchedule(queue: PowerQueue, event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const key = getPowerQueueKey(queue.city, queue.queue);
    const scheduleText = (powerDrafts[key] ?? queue.scheduleText ?? '').trim();
    void performAction(
      `power:${key}`,
      {
        action: 'update_power_queue',
        city: queue.city,
        queue: queue.queue,
        hasPower: queue.hasPower,
        scheduleText,
      },
      (payload) => {
        const updated = mapPowerQueueRow(payload.powerQueue as PowerQueueRow | undefined);
        if (updated) {
          applyPowerQueueUpdate(updated);
          setActionMessage(
            `Графік для ${getPowerQueueLabel(updated.queue)} (${POWER_CITY_LABELS[updated.city]}) збережено.`,
          );
        } else {
          setActionMessage(
            `Графік для ${getPowerQueueLabel(queue.queue)} (${POWER_CITY_LABELS[queue.city]}) оновлено.`,
          );
          retryLoad();
        }
      },
    );
  }

  function handleDeleteChatMessage(message: AdminChatMessage) {
    void performAction(
      `chat-delete:${message.id}`,
      { action: 'delete_chat_message', id: message.id },
      () => {
        setData((previous) => {
          if (!previous) return previous;
          return {
            ...previous,
            chatMessages: previous.chatMessages.filter((item) => item.id !== message.id),
          };
        });
        setActionMessage('Повідомлення чату видалено.');
      },
    );
  }

  function handleBanChatDevice(message: AdminChatMessage) {
    void performAction(
      `chat-ban:${message.deviceId}`,
      { action: 'ban_chat_device', deviceId: message.deviceId },
      (payload) => {
        const deviceId = (
          typeof payload.deviceId === 'string' && payload.deviceId.trim()
            ? payload.deviceId
            : message.deviceId
        ).toLowerCase();
        setData((previous) => {
          if (!previous) return previous;
          return {
            ...previous,
            chatMessages: previous.chatMessages.map((item) =>
              item.deviceId.toLowerCase() === deviceId
                ? { ...item, isBanned: true, isHidden: true }
                : item,
            ),
          };
        });
        setActionMessage(
          `Пристрій водія «${message.nickname}» заблоковано для чату, його повідомлення приховано.`,
        );
      },
    );
  }

  function handleBanDriver(user: AdminDriverUser) {
    void performAction(
      `user-ban:${user.deviceId}`,
      { action: 'ban_driver', deviceId: user.deviceId },
      (payload) => {
        const deviceId = (
          typeof payload.deviceId === 'string' && payload.deviceId.trim()
            ? payload.deviceId
            : user.deviceId
        ).toLowerCase();
        setData((previous) => {
          if (!previous) return previous;
          return {
            ...previous,
            users: previous.users.map((item) =>
              item.deviceId.toLowerCase() === deviceId ? { ...item, isBanned: true } : item,
            ),
            chatMessages: previous.chatMessages.map((item) =>
              item.deviceId.toLowerCase() === deviceId
                ? { ...item, isBanned: true, isHidden: true }
                : item,
            ),
          };
        });
        setActionMessage(
          `Користувача «${user.nickname}» заблоковано: чат і повідомлення недоступні.`,
        );
      },
    );
  }

  function handleDeleteDriver(user: AdminDriverUser) {
    if (
      typeof window !== 'undefined' &&
      !window.confirm(
        `Видалити профіль «${user.nickname}» назавжди? Бали та історія оцінок водія буде втрачено.`,
      )
    ) {
      return;
    }
    void performAction(
      `user-delete:${user.deviceId}`,
      { action: 'delete_driver', deviceId: user.deviceId },
      () => {
        setData((previous) => {
          if (!previous) return previous;
          return {
            ...previous,
            users: previous.users.filter((item) => item.deviceId !== user.deviceId),
            chatMessages: previous.chatMessages.map((item) =>
              item.deviceId === user.deviceId ? { ...item, isHidden: true } : item,
            ),
          };
        });
        setActionMessage(`Профіль «${user.nickname}» видалено з бази.`);
      },
    );
  }

  async function handleSyncBridges() {
    if (syncingBridges || busyKey) return;
    setSyncingBridges(true);
    setActionError(null);
    setActionMessage(null);

    try {
      const response = await fetch('/api/bridges/sync', { method: 'POST' });
      const payload = (await response.json().catch(() => null)) as
        | { updated?: unknown; source?: unknown; error?: string }
        | null;

      if (response.status === 401) {
        setSessionExpired(true);
        setLoadError('Сесія адміністратора завершилася. Увійдіть ще раз.');
        return;
      }

      if (!response.ok) {
        const message =
          payload && typeof payload.error === 'string' && payload.error.trim()
            ? payload.error
            : 'Не вдалося синхронізувати мости з @mostykyiv.';
        throw new Error(message);
      }

      const updated = Number(payload?.updated);
      setActionMessage(
        Number.isFinite(updated) && updated > 0
          ? `Синхронізовано мости з @mostykyiv: оновлено ${updated}.`
          : 'Синхронізація @mostykyiv завершена: нових статусів немає.',
      );
      retryLoad();
    } catch (error) {
      setActionError(
        error instanceof Error
          ? error.message
          : 'Не вдалося синхронізувати мости з @mostykyiv. Спробуйте ще раз.',
      );
    } finally {
      setSyncingBridges(false);
    }
  }

  function handleSettingsDraftChange(key: AppSettingKey, value: string) {
    setSettingsDraft((previous) => ({ ...previous, [key]: value }));
    setActionError(null);
    setActionMessage(null);
  }

  function handleSaveSettings(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    void performAction(
      'settings',
      { action: 'update_settings', settings: settingsDraft },
      (payload) => {
        const saved = normalizeAppSettings(payload.settings ?? settingsDraft);
        setSettingsDraft(saved);
        setData((previous) => (previous ? { ...previous, settings: saved } : previous));
        setActionMessage(
          'Налаштування збережено. Кнопки фідбеку й підтримки на карті вже використовують нові дані.',
        );
      },
    );
  }

  function handleSelectRoad(road: AdminRoadSegment) {
    setSelectedRoadId(road.id);
    setRatingInput(formatRatingInput(road.rating));
    setReportsCountInput(String(road.reportsCount));
    setActionError(null);
    setActionMessage(null);
  }

  function handleSaveRoad(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!selectedRoad) return;

    const rating = Number(ratingInput.replace(',', '.'));
    if (!Number.isFinite(rating) || rating < 1 || rating > 5) {
      setActionMessage(null);
      setActionError('Рейтинг має бути від 1.0 до 5.0.');
      return;
    }

    const reportsCount = Number(reportsCountInput);
    if (!Number.isInteger(reportsCount) || reportsCount < 0) {
      setActionMessage(null);
      setActionError('Кількість оцінок має бути цілим невід’ємним числом.');
      return;
    }

    const roadId = selectedRoad.id;
    void performAction(
      `road:${roadId}`,
      { action: 'update_road', roadId, rating, reportsCount },
      (payload) => {
        const savedRating =
          typeof payload.rating === 'number' && Number.isFinite(payload.rating)
            ? payload.rating
            : Math.round(rating * 100) / 100;
        const savedCount =
          typeof payload.reportsCount === 'number' && Number.isFinite(payload.reportsCount)
            ? payload.reportsCount
            : reportsCount;

        applyRoadUpdate(roadId, savedRating, savedCount);
        publishRoadRatingUpdate(roadId, savedRating, savedCount);
        setActionMessage(
          `Оцінку ділянки ${roadId} збережено. Карта вже використовує нове значення рейтингу.`,
        );
      },
    );
  }

  if (loading && !data) {
    return (
      <section className="space-y-4" aria-busy="true">
        <div className="h-28 animate-pulse rounded-2xl border border-slate-800 bg-slate-900/60" />
        <div className="h-12 animate-pulse rounded-2xl border border-slate-800 bg-slate-900/60" />
        <div className="h-72 animate-pulse rounded-2xl border border-slate-800 bg-slate-900/50" />
        <p className="text-center text-sm text-slate-400">Завантаження адмін-панелі…</p>
      </section>
    );
  }

  if (loadError && !data) {
    return (
      <section className="rounded-2xl border border-rose-500/40 bg-rose-500/10 p-6 text-center">
        <p role="alert" className="text-sm font-medium text-rose-100">
          {loadError}
        </p>
        <div className="mt-4 flex flex-wrap justify-center gap-2">
          {sessionExpired ? (
            <button
              type="button"
              onClick={() => router.refresh()}
              className="inline-flex h-10 items-center justify-center rounded-xl bg-sky-500 px-4 text-sm font-bold text-white transition hover:bg-sky-400"
            >
              Увійти знову
            </button>
          ) : (
            <button
              type="button"
              onClick={retryLoad}
              className="inline-flex h-10 items-center justify-center rounded-xl bg-sky-500 px-4 text-sm font-bold text-white transition hover:bg-sky-400"
            >
              Спробувати ще раз
            </button>
          )}
        </div>
      </section>
    );
  }

  const dashboard = data ?? {
    reports: [],
    events: [],
    roads: [],
    bridges: [],
    powerQueues: [],
    chatMessages: [],
    users: [],
    settings: DEFAULT_APP_SETTINGS,
  };
  const closedBridgesCount = dashboard.bridges.filter(isBridgeClosed).length;
  const registeredUsers = dashboard.users.filter(isRegisteredDriverUser);
  const anonymousUsers = dashboard.users.filter((user) => !isRegisteredDriverUser(user));
  const filteredUsers =
    userFilter === 'registered'
      ? registeredUsers
      : userFilter === 'anonymous'
        ? anonymousUsers
        : dashboard.users;
  const tabs: Array<{ id: TabId; label: string; count: number; hideCount?: boolean }> = [
    {
      id: 'reports',
      label: '💬 Останні відгуки та скарги',
      count: dashboard.reports.length,
    },
    {
      id: 'events',
      label: '⚠️ Активні події на трасах',
      count: dashboard.events.length,
    },
    {
      id: 'roads',
      label: '🛣️ Редактор ділянок трас',
      count: dashboard.roads.length,
    },
    {
      id: 'bridges',
      label: `Мости (${dashboard.bridges.length})`,
      count: dashboard.bridges.length,
      hideCount: true,
    },
    {
      id: 'power',
      label: '⚡ Світло (Черги)',
      count: dashboard.powerQueues.length,
      hideCount: true,
    },
    {
      id: 'chat',
      label: '💬 Чат (Модерація)',
      count: dashboard.chatMessages.length,
    },
    {
      id: 'users',
      label: '👥 Користувачі',
      count: dashboard.users.length,
    },
    {
      id: 'settings',
      label: '⚙️ Налаштування та донати',
      count: 5,
      hideCount: true,
    },
  ];
  const filteredBridges = dashboard.bridges.filter(
    (bridge) => bridgeCityFilter === 'all' || bridge.city === bridgeCityFilter,
  );
  const filteredPowerQueues = dashboard.powerQueues.filter(
    (queue) => powerCityFilter === 'all' || queue.city === powerCityFilter,
  );
  const filteredChatMessages = dashboard.chatMessages.filter(
    (message) => chatFilter === 'all' || message.tag === chatFilter,
  );

  return (
    <div className="space-y-5">
      <section className="flex flex-col gap-4 rounded-2xl border border-slate-800 bg-slate-900/70 p-5 shadow-xl shadow-black/20 sm:flex-row sm:items-center sm:justify-between sm:p-6">
        <div className="min-w-0">
          <span className="inline-flex items-center gap-1.5 rounded-full border border-sky-400/30 bg-sky-500/10 px-3 py-1 text-[11px] font-bold uppercase tracking-[0.14em] text-sky-300">
            🔐 Адмін-панель
          </span>
          <h1 className="mt-2 text-2xl font-extrabold tracking-tight text-white sm:text-3xl">
            Модерація Vialy UA
          </h1>
          <p className="mt-1.5 max-w-2xl text-sm leading-relaxed text-slate-400">
            Керуйте відгуками водіїв, прибирайте події з карти та вручну коригуйте
            рейтинг будь-якої ділянки траси.
          </p>
        </div>
        <div className="flex shrink-0 flex-wrap gap-2">
          <button
            type="button"
            onClick={retryLoad}
            disabled={loading || busyKey !== null}
            className="inline-flex h-10 items-center justify-center gap-1.5 rounded-xl border border-slate-700 bg-slate-950/60 px-4 text-sm font-bold text-slate-200 transition hover:border-slate-500 hover:text-white disabled:cursor-not-allowed disabled:opacity-60"
          >
            {loading ? 'Оновлення…' : '↻ Оновити дані'}
          </button>
          <button
            type="button"
            onClick={() => void handleLogout()}
            disabled={loggingOut}
            className="inline-flex h-10 items-center justify-center rounded-xl border border-rose-500/40 bg-rose-500/10 px-4 text-sm font-bold text-rose-200 transition hover:bg-rose-500/20 disabled:cursor-not-allowed disabled:opacity-60"
          >
            {loggingOut ? 'Вихід…' : 'Вийти'}
          </button>
        </div>
      </section>

      <div
        role="tablist"
        aria-label="Розділи адмін-панелі"
        className="grid gap-2 sm:grid-cols-2 lg:grid-cols-3"
      >
        {tabs.map((tab) => {
          const selected = activeTab === tab.id;
          return (
            <button
              key={tab.id}
              id={`admin-tab-${tab.id}`}
              type="button"
              role="tab"
              aria-selected={selected}
              aria-controls={`admin-panel-${tab.id}`}
              onClick={() => {
                setActiveTab(tab.id);
                setActionError(null);
                setActionMessage(null);
              }}
              className={`flex min-h-12 items-center justify-between gap-2 rounded-xl border px-3.5 py-2.5 text-left text-xs font-bold transition focus:outline-none focus-visible:ring-2 focus-visible:ring-sky-400 sm:text-sm ${
                selected
                  ? 'border-sky-400/60 bg-sky-500/15 text-white'
                  : 'border-slate-800 bg-slate-900/60 text-slate-300 hover:border-slate-600 hover:text-white'
              }`}
            >
              <span className="min-w-0">{tab.label}</span>
              {!tab.hideCount && (
                <span
                  className={`inline-flex min-w-6 shrink-0 items-center justify-center rounded-full px-1.5 py-0.5 text-[11px] font-extrabold ${
                    selected ? 'bg-sky-400 text-slate-950' : 'bg-slate-800 text-slate-300'
                  }`}
                >
                  {tab.count}
                </span>
              )}
            </button>
          );
        })}
      </div>

      {actionError ? (
        <p
          role="alert"
          className="rounded-xl border border-rose-500/40 bg-rose-500/10 px-4 py-3 text-sm text-rose-200"
        >
          {actionError}
        </p>
      ) : null}
      {actionMessage ? (
        <p
          role="status"
          className="rounded-xl border border-emerald-500/40 bg-emerald-500/10 px-4 py-3 text-sm text-emerald-200"
        >
          {actionMessage}
        </p>
      ) : null}

      {activeTab === 'reports' ? (
        <section
          id="admin-panel-reports"
          role="tabpanel"
          aria-labelledby="admin-tab-reports"
          className="space-y-3"
        >
          <div className="flex flex-wrap items-baseline justify-between gap-2">
            <h2 className="text-lg font-extrabold text-white">
              Останні відгуки та скарги
            </h2>
            <p className="text-xs text-slate-400">
              Показано останні {dashboard.reports.length} відгуків
              {flaggedReportsCount > 0
                ? ` · зі скаргами: ${flaggedReportsCount} (підняті вгору)`
                : ' · скарг немає'}
            </p>
          </div>

          {dashboard.reports.length === 0 ? (
            <div className="rounded-2xl border border-dashed border-slate-700 bg-slate-900/40 p-8 text-center text-sm text-slate-400">
              Відгуків водіїв поки немає.
            </div>
          ) : (
            <ul className="space-y-3">
              {dashboard.reports.map((report) => {
                const flagged = report.reportsFlag > 0;
                const deleting = busyKey === `report:${report.id}`;
                return (
                  <li
                    key={report.id}
                    data-flagged={flagged ? 'true' : 'false'}
                    className={`rounded-2xl border p-4 transition ${
                      flagged
                        ? 'border-rose-500/50 bg-rose-500/10'
                        : 'border-slate-800 bg-slate-900/60'
                    }`}
                  >
                    <div className="flex flex-col gap-3 sm:flex-row sm:items-start sm:justify-between">
                      <div className="min-w-0 flex-1 space-y-2">
                        <div className="flex flex-wrap items-center gap-2 text-[11px] text-slate-400">
                          <span className="font-semibold text-slate-300">
                            {formatDateTime(report.createdAt)}
                          </span>
                          <span aria-hidden="true">·</span>
                          <span className="font-mono text-slate-400">
                            #{report.id}
                          </span>
                          {flagged ? (
                            <span className="rounded-full border border-rose-400/40 bg-rose-500/20 px-2 py-0.5 font-bold text-rose-200">
                              🚩 Скарг: {report.reportsFlag}
                            </span>
                          ) : null}
                          {report.isHidden ? (
                            <span className="rounded-full border border-slate-600 bg-slate-800 px-2 py-0.5 font-bold text-slate-300">
                              Приховано
                            </span>
                          ) : null}
                        </div>

                        <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-sm">
                          <span className="rounded-lg border border-slate-700 bg-slate-950/60 px-2 py-0.5 text-xs font-extrabold text-sky-300">
                            {report.roadRef ?? report.roadId}
                          </span>
                          {report.roadRef && report.roadRef !== report.roadId ? (
                            <span className="font-mono text-[11px] text-slate-500">
                              {report.roadId}
                            </span>
                          ) : null}
                          {report.roadName ? (
                            <span className="text-xs text-slate-400">{report.roadName}</span>
                          ) : null}
                        </div>

                        <div className="flex flex-wrap items-center gap-x-4 gap-y-1 text-sm">
                          <span className="font-semibold text-slate-200">
                            Автор: <span className="text-white">{report.authorNickname}</span>
                          </span>
                          <span className="inline-flex items-center gap-1.5 text-amber-300">
                            <span aria-hidden="true">{renderStars(report.rating)}</span>
                            <span className="text-xs font-bold text-slate-300">
                              {formatRatingValue(report.rating)} / 5
                            </span>
                          </span>
                        </div>

                        <p className="whitespace-pre-wrap break-words rounded-xl border border-slate-800 bg-slate-950/50 px-3 py-2 text-sm leading-relaxed text-slate-200">
                          {report.comment ?? (
                            <span className="italic text-slate-500">Без коментаря</span>
                          )}
                        </p>
                      </div>

                      <button
                        type="button"
                        onClick={() => handleDeleteReport(report)}
                        disabled={busyKey !== null}
                        className="inline-flex h-9 shrink-0 items-center justify-center rounded-xl bg-rose-600 px-3.5 text-xs font-bold text-white transition hover:bg-rose-500 focus:outline-none focus-visible:ring-2 focus-visible:ring-rose-300 disabled:cursor-not-allowed disabled:opacity-60 sm:text-sm"
                      >
                        {deleting ? 'Видалення…' : '🗑️ Видалити'}
                      </button>
                    </div>
                  </li>
                );
              })}
            </ul>
          )}
        </section>
      ) : null}

      {activeTab === 'events' ? (
        <section
          id="admin-panel-events"
          role="tabpanel"
          aria-labelledby="admin-tab-events"
          className="space-y-3"
        >
          <div className="flex flex-wrap items-baseline justify-between gap-2">
            <h2 className="text-lg font-extrabold text-white">Активні події на трасах</h2>
            <p className="text-xs text-slate-400">
              {dashboard.events.length > 0
                ? `Зараз на карті: ${dashboard.events.length}`
                : 'Активних маркерів немає'}
            </p>
          </div>

          {dashboard.events.length === 0 ? (
            <div className="rounded-2xl border border-dashed border-slate-700 bg-slate-900/40 p-8 text-center text-sm text-slate-400">
              Активних подій на дорогах зараз немає.
            </div>
          ) : (
            <ul className="grid gap-3 lg:grid-cols-2">
              {dashboard.events.map((event) => {
                const meta = ROAD_EVENT_TYPE_META[event.type];
                const removing = busyKey === `event:${event.id}`;
                const flagged = event.reportsFlag > 0;
                return (
                  <li
                    key={event.id}
                    className={`rounded-2xl border p-4 ${
                      flagged
                        ? 'border-rose-500/40 bg-rose-500/10'
                        : 'border-slate-800 bg-slate-900/60'
                    }`}
                  >
                    <div className="flex items-start justify-between gap-3">
                      <div className="flex min-w-0 items-start gap-3">
                        <span
                          className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl border border-slate-700 bg-slate-950/70 text-lg"
                          aria-hidden="true"
                        >
                          {meta.emoji}
                        </span>
                        <div className="min-w-0">
                          <p className="text-sm font-extrabold text-white">{meta.label}</p>
                          <p className="mt-0.5 text-[11px] font-mono text-slate-500">
                            Подія #{event.id}
                          </p>
                        </div>
                      </div>
                      {flagged ? (
                        <span className="shrink-0 rounded-full border border-rose-400/40 bg-rose-500/20 px-2 py-0.5 text-[11px] font-bold text-rose-200">
                          🚩 Скарг: {event.reportsFlag}
                        </span>
                      ) : null}
                    </div>

                    <p className="mt-3 whitespace-pre-wrap break-words rounded-xl border border-slate-800 bg-slate-950/50 px-3 py-2 text-sm text-slate-200">
                      {event.comment ?? (
                        <span className="italic text-slate-500">Без коментаря</span>
                      )}
                    </p>

                    <dl className="mt-3 grid grid-cols-2 gap-x-3 gap-y-1.5 text-xs text-slate-400">
                      <div>
                        <dt className="text-slate-500">Підтверджень</dt>
                        <dd className="font-bold text-slate-200">{event.confirmations}</dd>
                      </div>
                      <div>
                        <dt className="text-slate-500">Координати</dt>
                        <dd className="font-mono text-slate-200">
                          {event.lat.toFixed(5)}, {event.lng.toFixed(5)}
                        </dd>
                      </div>
                      <div>
                        <dt className="text-slate-500">Додано</dt>
                        <dd className="text-slate-300">{formatDateTime(event.createdAt)}</dd>
                      </div>
                      <div>
                        <dt className="text-slate-500">Діє до</dt>
                        <dd className="text-slate-300">{formatDateTime(event.expiresAt)}</dd>
                      </div>
                    </dl>

                    <button
                      type="button"
                      onClick={() => handleDeleteEvent(event)}
                      disabled={busyKey !== null}
                      className="mt-4 inline-flex h-9 w-full items-center justify-center rounded-xl bg-rose-600 px-3.5 text-xs font-bold text-white transition hover:bg-rose-500 focus:outline-none focus-visible:ring-2 focus-visible:ring-rose-300 disabled:cursor-not-allowed disabled:opacity-60 sm:w-auto sm:text-sm"
                    >
                      {removing ? 'Прибирання…' : 'Прибрати з карти'}
                    </button>
                  </li>
                );
              })}
            </ul>
          )}
        </section>
      ) : null}

      {activeTab === 'roads' ? (
        <section
          id="admin-panel-roads"
          role="tabpanel"
          aria-labelledby="admin-tab-roads"
          className="space-y-4"
        >
          <div className="rounded-2xl border border-slate-800 bg-slate-900/60 p-4">
            <label
              htmlFor="admin-road-search"
              className="mb-1.5 block text-xs font-bold uppercase tracking-wider text-slate-400"
            >
              Пошук ділянки траси
            </label>
            <div className="relative">
              <span
                aria-hidden="true"
                className="pointer-events-none absolute left-3.5 top-1/2 -translate-y-1/2 text-slate-500"
              >
                🔎
              </span>
              <input
                id="admin-road-search"
                type="search"
                value={query}
                onChange={(event) => setQuery(event.target.value)}
                placeholder="Наприклад: Н-08, Н-31, М-05 або назва траси"
                autoComplete="off"
                className="h-11 w-full rounded-xl border border-slate-700 bg-slate-950/80 pl-10 pr-3.5 text-sm text-slate-100 placeholder:text-slate-600 focus:border-sky-400 focus:outline-none focus:ring-2 focus:ring-sky-400/30"
              />
            </div>
            <p className="mt-2 text-xs text-slate-500">
              Пошук працює за номером траси (М, Н, Р, Т), назвою, регіоном або
              ідентифікатором ділянки з roads.geojson.
            </p>
          </div>

          <div className="grid gap-4 lg:grid-cols-[minmax(0,1fr)_minmax(320px,420px)]">
            <div className="min-w-0 rounded-2xl border border-slate-800 bg-slate-900/60 p-4">
              <div className="mb-3 flex flex-wrap items-baseline justify-between gap-2">
                <h2 className="text-base font-extrabold text-white">Результати пошуку</h2>
                <p className="text-xs text-slate-400">
                  {query.trim() === ''
                    ? 'Введіть запит, щоб знайти ділянку'
                    : searchResults.length === 0
                      ? 'Нічого не знайдено'
                      : `Знайдено: ${searchResults.length}${
                          searchResults.length >= SEARCH_RESULTS_LIMIT
                            ? ` (перші ${SEARCH_RESULTS_LIMIT})`
                            : ''
                        }`}
                </p>
              </div>

              {query.trim() === '' ? (
                <p className="rounded-xl border border-dashed border-slate-700 bg-slate-950/40 px-4 py-8 text-center text-sm text-slate-400">
                  Спробуйте ввести індекс траси, наприклад <strong>Н-08</strong>,{' '}
                  <strong>Н-31</strong> або <strong>М-05</strong>, чи частину назви.
                </p>
              ) : searchResults.length === 0 ? (
                <p className="rounded-xl border border-dashed border-slate-700 bg-slate-950/40 px-4 py-8 text-center text-sm text-slate-400">
                  За запитом «{query.trim()}» ділянок не знайдено. Перевірте написання
                  або спробуйте інший індекс чи назву.
                </p>
              ) : (
                <ul className="max-h-[32rem] space-y-2 overflow-y-auto pr-1">
                  {searchResults.map((road) => {
                    const selected = road.id === selectedRoadId;
                    return (
                      <li key={road.id}>
                        <button
                          type="button"
                          onClick={() => handleSelectRoad(road)}
                          aria-pressed={selected}
                          className={`w-full rounded-xl border p-3 text-left transition focus:outline-none focus-visible:ring-2 focus-visible:ring-sky-400 ${
                            selected
                              ? 'border-sky-400/70 bg-sky-500/15'
                              : 'border-slate-800 bg-slate-950/50 hover:border-slate-600 hover:bg-slate-900'
                          }`}
                        >
                          <div className="flex flex-wrap items-center justify-between gap-2">
                            <div className="flex min-w-0 flex-wrap items-center gap-2">
                              <span className="rounded-lg border border-slate-700 bg-slate-900 px-2 py-0.5 text-xs font-extrabold text-sky-300">
                                {road.ref || 'Без індексу'}
                              </span>
                              <span className="font-mono text-[11px] text-slate-500">
                                {road.id}
                              </span>
                              {road.roadClass ? (
                                <span className="rounded border border-slate-700 px-1.5 py-0.5 text-[10px] font-bold text-slate-400">
                                  {road.roadClass}
                                </span>
                              ) : null}
                              {road.hasOverride ? (
                                <span className="rounded-full border border-amber-400/30 bg-amber-500/10 px-2 py-0.5 text-[10px] font-bold text-amber-300">
                                  ручна оцінка
                                </span>
                              ) : null}
                            </div>
                            <span className="inline-flex shrink-0 items-center gap-1.5 text-xs font-bold text-slate-200">
                              <span
                                aria-hidden="true"
                                className="h-2.5 w-2.5 rounded-full"
                                style={{ backgroundColor: getRatingColor(road.rating) }}
                              />
                              {formatRatingValue(road.rating)} / 5
                            </span>
                          </div>
                          <p className="mt-1.5 text-sm font-bold text-white">
                            {road.name || 'Назва не вказана'}
                          </p>
                          <p className="mt-0.5 text-xs text-slate-400">
                            {road.region || 'Регіон не вказано'} · Оцінок:{' '}
                            {road.reportsCount}
                          </p>
                        </button>
                      </li>
                    );
                  })}
                </ul>
              )}
            </div>

            <div className="min-w-0 rounded-2xl border border-slate-800 bg-slate-900/60 p-4">
              <h2 className="text-base font-extrabold text-white">Редактор ділянки</h2>

              {!selectedRoad ? (
                <p className="mt-3 rounded-xl border border-dashed border-slate-700 bg-slate-950/40 px-4 py-8 text-center text-sm text-slate-400">
                  Оберіть ділянку зі списку ліворуч, щоб змінити її рейтинг і
                  кількість оцінок.
                </p>
              ) : (
                <form onSubmit={handleSaveRoad} className="mt-3 space-y-4" noValidate>
                  <div className="rounded-xl border border-slate-800 bg-slate-950/50 p-3">
                    <div className="flex flex-wrap items-center gap-2">
                      <span className="rounded-lg border border-slate-700 bg-slate-900 px-2 py-0.5 text-xs font-extrabold text-sky-300">
                        {selectedRoad.ref || 'Без індексу'}
                      </span>
                      <span className="font-mono text-[11px] text-slate-500">
                        {selectedRoad.id}
                      </span>
                    </div>
                    <p className="mt-1.5 text-sm font-bold text-white">
                      {selectedRoad.name || 'Назва не вказана'}
                    </p>
                    <p className="mt-0.5 text-xs text-slate-400">
                      {selectedRoad.region || 'Регіон не вказано'} · Поточний рейтинг:{' '}
                      {formatRatingValue(selectedRoad.rating)} / 5 · Оцінок:{' '}
                      {selectedRoad.reportsCount}
                    </p>
                  </div>

                  <div>
                    <div className="flex items-center justify-between gap-2">
                      <label
                        htmlFor="admin-road-rating"
                        className="text-xs font-bold uppercase tracking-wider text-slate-400"
                      >
                        Рейтинг ділянки (1.0–5.0)
                      </label>
                      <output
                        htmlFor="admin-road-rating admin-road-rating-range"
                        className="text-xs font-extrabold text-slate-200"
                      >
                        {formatRatingValue(previewRating)}
                      </output>
                    </div>
                    <div className="mt-2 grid grid-cols-[minmax(0,1fr)_92px] items-center gap-3">
                      <input
                        id="admin-road-rating-range"
                        type="range"
                        min={1}
                        max={5}
                        step={0.1}
                        value={previewRating}
                        onChange={(event) => setRatingInput(event.target.value)}
                        disabled={busyKey !== null}
                        aria-label="Повзунок рейтингу ділянки"
                        className="h-2 w-full cursor-pointer accent-sky-400 disabled:cursor-not-allowed disabled:opacity-60"
                      />
                      <input
                        id="admin-road-rating"
                        type="number"
                        inputMode="decimal"
                        min={1}
                        max={5}
                        step={0.1}
                        value={ratingInput}
                        onChange={(event) => setRatingInput(event.target.value)}
                        disabled={busyKey !== null}
                        aria-label="Рейтинг ділянки"
                        className="h-10 w-full rounded-xl border border-slate-700 bg-slate-950/80 px-3 text-sm font-bold text-slate-100 focus:border-sky-400 focus:outline-none focus:ring-2 focus:ring-sky-400/30 disabled:opacity-60"
                      />
                    </div>
                  </div>

                  <div>
                    <label
                      htmlFor="admin-reports-count"
                      className="mb-1.5 block text-xs font-bold uppercase tracking-wider text-slate-400"
                    >
                      Кількість оцінок
                    </label>
                    <input
                      id="admin-reports-count"
                      type="number"
                      inputMode="numeric"
                      min={0}
                      step={1}
                      value={reportsCountInput}
                      onChange={(event) => setReportsCountInput(event.target.value)}
                      disabled={busyKey !== null}
                      className="h-10 w-full rounded-xl border border-slate-700 bg-slate-950/80 px-3 text-sm text-slate-100 focus:border-sky-400 focus:outline-none focus:ring-2 focus:ring-sky-400/30 disabled:opacity-60"
                    />
                  </div>

                  <div className="flex items-center gap-3 rounded-xl border border-slate-800 bg-slate-950/50 p-3">
                    <span
                      aria-hidden="true"
                      className="h-9 w-9 shrink-0 rounded-full border border-white/20"
                      style={{ backgroundColor: previewColor }}
                    />
                    <div className="min-w-0">
                      <p className="text-xs font-bold text-slate-200">
                        Колір на карті: {previewLabel}
                      </p>
                      <p className="text-[11px] text-slate-400">
                        Порогові значення: зелений ≥ 4.0, жовтий 2.5–3.9, червоний &lt; 2.5.
                      </p>
                    </div>
                  </div>

                  <div className="flex flex-wrap gap-2">
                    <button
                      type="submit"
                      disabled={busyKey !== null}
                      className="inline-flex h-10 flex-1 items-center justify-center rounded-xl bg-sky-500 px-4 text-sm font-bold text-white transition hover:bg-sky-400 focus:outline-none focus-visible:ring-2 focus-visible:ring-sky-300 disabled:cursor-not-allowed disabled:opacity-60"
                    >
                      {busyKey === `road:${selectedRoad.id}`
                        ? 'Збереження…'
                        : 'Зберегти оцінку'}
                    </button>
                    <Link
                      href={`/?road=${encodeURIComponent(selectedRoad.id)}`}
                      target="_blank"
                      rel="noreferrer"
                      className="inline-flex h-10 items-center justify-center rounded-xl border border-slate-700 bg-slate-950/60 px-3.5 text-xs font-bold text-slate-200 transition hover:border-slate-500 hover:text-white"
                    >
                      Показати на карті ↗
                    </Link>
                  </div>
                  <p className="text-[11px] leading-relaxed text-slate-500">
                    Після збереження оцінка одразу записується в road_ratings. Відкрита
                    карта в іншій вкладці перефарбує ділянку автоматично.
                  </p>
                </form>
              )}
            </div>
          </div>
        </section>
      ) : null}

      {activeTab === 'bridges' ? (
        <section
          id="admin-panel-bridges"
          role="tabpanel"
          aria-labelledby="admin-tab-bridges"
          className="space-y-4"
        >
          <div className="flex flex-wrap items-start justify-between gap-3 rounded-2xl border border-slate-800 bg-slate-900/60 p-4">
            <div className="min-w-0">
              <h2 className="flex items-center gap-1.5 text-base font-extrabold text-white">
                <BridgeIcon className="h-4 w-4 shrink-0 text-sky-400" />
                <span>Мости ({dashboard.bridges.length})</span>
              </h2>
              <p className="mt-1 text-xs leading-relaxed text-slate-400">
                Оберіть статуси всіх 5 індикаторів, за потреби додайте коментар і
                натисніть «Зберегти статус мосту» — зміни через /api/admin/actions
                (supabaseAdmin) миттєво з’являться на карті. Дані Києва також
                оновлюються з каналу @mostykyiv.
              </p>
              <p className="mt-1.5 text-xs text-slate-400">
                Усього мостів: <span className="font-bold text-slate-200">{dashboard.bridges.length}</span>
                {' · '}
                <span className={closedBridgesCount > 0 ? 'font-bold text-red-300' : 'font-bold text-emerald-300'}>
                  перекрито: {closedBridgesCount}
                </span>
              </p>
            </div>
            <button
              type="button"
              onClick={() => void handleSyncBridges()}
              disabled={syncingBridges || busyKey !== null}
              className="inline-flex h-10 shrink-0 items-center justify-center gap-1.5 rounded-xl border border-sky-400/40 bg-sky-500/10 px-3.5 text-xs font-bold text-sky-200 transition hover:bg-sky-500/20 focus:outline-none focus-visible:ring-2 focus-visible:ring-sky-400 disabled:cursor-not-allowed disabled:opacity-60"
            >
              {syncingBridges ? 'Синхронізація…' : '↻ Синхронізувати @mostykyiv'}
            </button>
          </div>

          <div
            role="tablist"
            aria-label="Фільтр мостів за містом"
            className="flex flex-wrap gap-2"
          >
            {(
              [
                { value: 'all', label: 'Усі міста' },
                ...BRIDGE_CITIES.map((city) => ({
                  value: city,
                  label: BRIDGE_CITY_LABELS[city],
                })),
              ] as Array<{ value: 'all' | BridgeCity; label: string }>
            ).map((item) => {
              const active = bridgeCityFilter === item.value;
              const count =
                item.value === 'all'
                  ? dashboard.bridges.length
                  : dashboard.bridges.filter((bridge) => bridge.city === item.value).length;
              return (
                <button
                  key={item.value}
                  type="button"
                  role="tab"
                  aria-selected={active}
                  onClick={() => setBridgeCityFilter(item.value)}
                  className={`inline-flex h-9 items-center gap-1.5 rounded-full border px-3.5 text-xs font-bold transition focus:outline-none focus-visible:ring-2 focus-visible:ring-sky-400 ${
                    active
                      ? 'border-sky-400 bg-sky-500/20 text-white'
                      : 'border-slate-700 bg-slate-900/60 text-slate-300 hover:border-slate-500 hover:text-white'
                  }`}
                >
                  <span>{item.label}</span>
                  <span className="rounded-full bg-slate-800 px-1.5 text-[10px] font-extrabold text-slate-300">
                    {count}
                  </span>
                </button>
              );
            })}
          </div>

          {dashboard.bridges.length === 0 ? (
            <div className="rounded-2xl border border-dashed border-slate-700 bg-slate-900/40 p-8 text-center text-sm text-slate-400">
              Мостів ще немає в базі. Застосуйте міграцію{' '}
              <span className="font-mono text-slate-300">20261230_bridges.sql</span> у
              Supabase.
            </div>
          ) : filteredBridges.length === 0 ? (
            <div className="rounded-2xl border border-dashed border-slate-700 bg-slate-900/40 p-8 text-center text-sm text-slate-400">
              Для вибраного міста мостів немає.
            </div>
          ) : (
            <ul className="grid gap-3 xl:grid-cols-2">
              {filteredBridges.map((bridge) => {
                const draft = bridgeDrafts[bridge.id] ?? toBridgeDraft(bridge);
                const draftBridge: Bridge = {
                  ...bridge,
                  rightBank: draft.rightBank === 'none' ? 'open' : draft.rightBank,
                  leftBank: draft.leftBank === 'none' ? 'open' : draft.leftBank,
                  publicTransport:
                    draft.publicTransport === 'none' ? 'open' : draft.publicTransport,
                  metro: draft.metro,
                  pedestrian: draft.pedestrian,
                };
                const severity = getBridgeSeverity(draftBridge);
                const severityClass =
                  severity === 'closed'
                    ? 'border-red-500/50 bg-red-500/10'
                    : severity === 'restricted'
                      ? 'border-amber-500/40 bg-amber-500/10'
                      : 'border-slate-800 bg-slate-900/60';
                const saving = busyKey === `bridge:${bridge.id}`;
                const hasDraftChanges =
                  draft.rightBank !== bridge.rightBank ||
                  draft.leftBank !== bridge.leftBank ||
                  draft.publicTransport !== bridge.publicTransport ||
                  draft.metro !== bridge.metro ||
                  draft.pedestrian !== bridge.pedestrian ||
                  draft.comment.trim() !== (bridge.comment ?? '').trim();
                return (
                  <li
                    key={bridge.id}
                    className={`rounded-2xl border p-4 ${severityClass}`}
                  >
                    <div className="flex flex-wrap items-start justify-between gap-2">
                      <div className="min-w-0">
                        <p className="text-sm font-extrabold text-white">
                          {bridge.name}
                        </p>
                        <p className="mt-0.5 font-mono text-[10px] text-slate-500">
                          {bridge.id} · {bridge.lat.toFixed(4)}, {bridge.lng.toFixed(4)} ·{' '}
                          {BRIDGE_CITY_LABELS[bridge.city]}
                        </p>
                      </div>
                      <span
                        className={`inline-flex shrink-0 items-center gap-1 rounded-full border px-2 py-0.5 text-[10px] font-bold ${
                          severity === 'closed'
                            ? 'border-red-400/40 bg-red-500/20 text-red-200'
                            : severity === 'restricted'
                              ? 'border-amber-400/40 bg-amber-500/20 text-amber-200'
                              : 'border-emerald-400/40 bg-emerald-500/20 text-emerald-200'
                        }`}
                      >
                        {getBridgeSeverityLabel(severity)}
                      </span>
                    </div>

                    <form onSubmit={(event) => handleSaveBridge(bridge, event)}>
                      <div className="mt-3 space-y-2.5">
                        {BRIDGE_INDICATOR_ORDER.map((key) => {
                          const meta = BRIDGE_INDICATOR_META[key];
                          const value = draft[meta.field];
                          return (
                            <div key={key}>
                              <p className="mb-1 flex items-center gap-1.5 text-[11px] font-bold text-slate-300">
                                <span aria-hidden="true">{meta.icon}</span>
                                <span>{meta.label}</span>
                              </p>
                              <div
                                role="group"
                                aria-label={`${bridge.name}: ${meta.label}`}
                                className={`grid gap-1 ${meta.allowsNone ? 'grid-cols-4' : 'grid-cols-3'}`}
                              >
                                {meta.options.map((option) => {
                                  const active = value === option.value;
                                  return (
                                    <button
                                      key={option.value}
                                      type="button"
                                      aria-pressed={active}
                                      disabled={busyKey !== null}
                                      onClick={() =>
                                        handleBridgeDraftChange(
                                          bridge,
                                          key,
                                          option.value,
                                        )
                                      }
                                      title={option.adminLabel}
                                      className={`inline-flex min-h-8 items-center justify-center gap-1 rounded-lg border px-1.5 py-1 text-[10px] font-bold transition focus:outline-none focus-visible:ring-2 focus-visible:ring-sky-400 disabled:cursor-not-allowed disabled:opacity-50 ${
                                        active
                                          ? 'border-sky-400 bg-sky-500/20 text-white'
                                          : 'border-slate-700 bg-slate-950/50 text-slate-400 hover:border-slate-500 hover:text-slate-200'
                                      }`}
                                    >
                                      <span aria-hidden="true">{option.emoji}</span>
                                      <span className="truncate">{option.label}</span>
                                    </button>
                                  );
                                })}
                              </div>
                            </div>
                          );
                        })}
                      </div>

                      <div className="mt-3 border-t border-slate-700/60 pt-3">
                        <label
                          htmlFor={`bridge-comment-${bridge.id}`}
                          className="mb-1 block text-[11px] font-bold uppercase tracking-wider text-slate-400"
                        >
                          Коментар / причина
                        </label>
                        <textarea
                          id={`bridge-comment-${bridge.id}`}
                          rows={2}
                          maxLength={200}
                          value={draft.comment}
                          onChange={(event) =>
                            handleBridgeCommentDraftChange(bridge, event.target.value)
                          }
                          placeholder="Напр. «Перекрито через ремонт»"
                          disabled={busyKey !== null}
                          className="w-full resize-none rounded-lg border border-slate-700 bg-slate-950/80 px-2.5 py-2 text-xs text-slate-100 placeholder:text-slate-600 focus:border-sky-400 focus:outline-none focus:ring-2 focus:ring-sky-400/30 disabled:opacity-60"
                        />
                        <div className="mt-2 flex flex-wrap items-center justify-between gap-2">
                          <p className="text-[10px] text-slate-500">
                            Оновлено: {formatDateTime(bridge.updatedAt)}
                            {bridge.sourceName ? ` · ${bridge.sourceName}` : ''}
                          </p>
                          <button
                            type="submit"
                            disabled={busyKey !== null}
                            className="inline-flex h-9 shrink-0 items-center justify-center gap-1.5 rounded-lg bg-sky-500 px-3.5 text-xs font-bold text-white transition hover:bg-sky-400 focus:outline-none focus-visible:ring-2 focus-visible:ring-sky-300 disabled:cursor-not-allowed disabled:opacity-60"
                          >
                            {saving
                              ? 'Збереження…'
                              : hasDraftChanges
                                ? 'Зберегти статус мосту •'
                                : 'Зберегти статус мосту'}
                          </button>
                        </div>
                      </div>
                    </form>
                  </li>
                );
              })}
            </ul>
          )}
        </section>
      ) : null}

      {activeTab === 'power' ? (
        <section
          id="admin-panel-power"
          role="tabpanel"
          aria-labelledby="admin-tab-power"
          className="space-y-4"
        >
          <div className="rounded-2xl border border-slate-800 bg-slate-900/60 p-4">
            <h2 className="flex items-center gap-1.5 text-base font-extrabold text-white">
              <span aria-hidden="true">⚡</span>
              <span>Світло (Черги)</span>
            </h2>
            <p className="mt-1 text-xs leading-relaxed text-slate-400">
              Тумблер одразу перемикає <span className="font-mono text-slate-300">has_power</span>{' '}
              для вибраної черги й миттєво оновлює віджет на карті. Години відключення
              зберігаються в <span className="font-mono text-slate-300">schedule_text</span>.
            </p>
            <p className="mt-1.5 text-xs text-slate-400">
              Усього черг: <span className="font-bold text-slate-200">{dashboard.powerQueues.length}</span>
              {' · '}
              <span className="font-bold text-amber-300">
                зі світлом: {dashboard.powerQueues.filter((queue) => queue.hasPower).length}
              </span>
              {' · '}
              <span className="font-bold text-slate-300">
                без світла: {dashboard.powerQueues.filter((queue) => !queue.hasPower).length}
              </span>
            </p>
          </div>

          <div
            role="tablist"
            aria-label="Фільтр черг світла за містом"
            className="flex flex-wrap gap-2"
          >
            {(
              [
                { value: 'all', label: 'Усі міста' },
                ...POWER_CITIES.map((item) => ({
                  value: item,
                  label: POWER_CITY_LABELS[item],
                })),
              ] as Array<{ value: 'all' | PowerCity; label: string }>
            ).map((item) => {
              const active = powerCityFilter === item.value;
              const count =
                item.value === 'all'
                  ? dashboard.powerQueues.length
                  : dashboard.powerQueues.filter((queue) => queue.city === item.value).length;
              return (
                <button
                  key={item.value}
                  type="button"
                  role="tab"
                  aria-selected={active}
                  onClick={() => setPowerCityFilter(item.value)}
                  className={`inline-flex h-9 items-center gap-1.5 rounded-full border px-3.5 text-xs font-bold transition focus:outline-none focus-visible:ring-2 focus-visible:ring-amber-400 ${
                    active
                      ? 'border-amber-400 bg-amber-500/20 text-white'
                      : 'border-slate-700 bg-slate-900/60 text-slate-300 hover:border-slate-500 hover:text-white'
                  }`}
                >
                  <span>{item.label}</span>
                  <span className="rounded-full bg-slate-800 px-1.5 text-[10px] font-extrabold text-slate-300">
                    {count}
                  </span>
                </button>
              );
            })}
          </div>

          {dashboard.powerQueues.length === 0 ? (
            <div className="rounded-2xl border border-dashed border-slate-700 bg-slate-900/40 p-8 text-center text-sm text-slate-400">
              Черг світла ще немає в базі. Застосуйте міграцію{' '}
              <span className="font-mono text-slate-300">20270102_power_queues.sql</span> у
              Supabase.
            </div>
          ) : filteredPowerQueues.length === 0 ? (
            <div className="rounded-2xl border border-dashed border-slate-700 bg-slate-900/40 p-8 text-center text-sm text-slate-400">
              Для вибраного міста черг немає.
            </div>
          ) : (
            <ul className="grid gap-3 sm:grid-cols-2 xl:grid-cols-3">
              {filteredPowerQueues.map((queue) => {
                const key = getPowerQueueKey(queue.city, queue.queue);
                const scheduleValue = powerDrafts[key] ?? queue.scheduleText ?? '';
                const busy = busyKey === `power:${key}`;
                const hasChanges =
                  scheduleValue.trim() !== (queue.scheduleText ?? '').trim();
                return (
                  <li
                    key={key}
                    className={`rounded-2xl border p-4 ${
                      queue.hasPower
                        ? 'border-amber-400/40 bg-amber-500/10'
                        : 'border-slate-700 bg-slate-950/60'
                    }`}
                  >
                    <div className="flex items-start justify-between gap-2">
                      <div className="min-w-0">
                        <p className="text-sm font-extrabold text-white">
                          {getPowerQueueLabel(queue.queue)}
                        </p>
                        <p className="mt-0.5 text-[11px] font-medium text-slate-400">
                          {POWER_CITY_LABELS[queue.city]}
                        </p>
                      </div>
                      <button
                        type="button"
                        role="switch"
                        aria-checked={queue.hasPower}
                        aria-label={`${getPowerQueueLabel(queue.queue)}, ${POWER_CITY_LABELS[queue.city]}: перемкнути світло`}
                        disabled={busyKey !== null}
                        onClick={() => handleTogglePowerQueue(queue)}
                        className={`inline-flex h-9 shrink-0 items-center gap-1.5 rounded-full border px-2.5 text-[11px] font-extrabold transition focus:outline-none focus-visible:ring-2 focus-visible:ring-amber-400 disabled:cursor-not-allowed disabled:opacity-60 ${
                          queue.hasPower
                            ? 'border-amber-300 bg-amber-400 text-slate-950 hover:bg-amber-300'
                            : 'border-slate-600 bg-slate-800 text-slate-300 hover:border-slate-500 hover:bg-slate-700'
                        }`}
                      >
                        <span aria-hidden="true" className={queue.hasPower ? '' : 'opacity-50 grayscale'}>
                          ⚡
                        </span>
                        <span>{queue.hasPower ? 'Світло є' : 'Немає світла'}</span>
                      </button>
                    </div>

                    <form
                      onSubmit={(event) => handleSavePowerSchedule(queue, event)}
                      className="mt-3 border-t border-slate-700/60 pt-3"
                    >
                      <label
                        htmlFor={`power-schedule-${key}`}
                        className="mb-1 block text-[11px] font-bold uppercase tracking-wider text-slate-400"
                      >
                        Години відключення / примітка
                      </label>
                      <input
                        id={`power-schedule-${key}`}
                        type="text"
                        maxLength={120}
                        value={scheduleValue}
                        onChange={(event) =>
                          handlePowerScheduleDraftChange(queue, event.target.value)
                        }
                        placeholder="Напр. 08:00–11:00, 17:00–20:00"
                        disabled={busyKey !== null}
                        className="h-10 w-full rounded-lg border border-slate-700 bg-slate-950/80 px-2.5 text-xs text-slate-100 placeholder:text-slate-600 focus:border-amber-400 focus:outline-none focus:ring-2 focus:ring-amber-400/30 disabled:opacity-60"
                      />
                      <div className="mt-2 flex flex-wrap items-center justify-between gap-2">
                        <p className="text-[10px] text-slate-500">
                          Оновлено: {formatDateTime(queue.updatedAt)}
                        </p>
                        <button
                          type="submit"
                          disabled={busyKey !== null || !hasChanges}
                          className="inline-flex h-9 shrink-0 items-center justify-center rounded-lg bg-sky-500 px-3.5 text-xs font-bold text-white transition hover:bg-sky-400 focus:outline-none focus-visible:ring-2 focus-visible:ring-sky-300 disabled:cursor-not-allowed disabled:opacity-50"
                        >
                          {busy ? 'Збереження…' : 'Зберегти графік'}
                        </button>
                      </div>
                    </form>
                  </li>
                );
              })}
            </ul>
          )}
        </section>
      ) : null}

      {activeTab === 'chat' ? (
        <section
          id="admin-panel-chat"
          role="tabpanel"
          aria-labelledby="admin-tab-chat"
          className="space-y-4"
        >
          <div className="rounded-2xl border border-slate-800 bg-slate-900/60 p-4">
            <h2 className="flex items-center gap-1.5 text-base font-extrabold text-white">
              <span aria-hidden="true">💬</span>
              <span>Чат водіїв (Модерація)</span>
            </h2>
            <p className="mt-1 text-xs leading-relaxed text-slate-400">
              Останні повідомлення живого чату. Видалення прибирає повідомлення з ленти
              назавжди, бан блокує пристрій (
              <span className="font-mono text-slate-300">device_id</span>) для нових
              повідомлень і приховує всі його повідомлення.
            </p>
            <p className="mt-1.5 text-xs text-slate-400">
              Усього показано:{' '}
              <span className="font-bold text-slate-200">{dashboard.chatMessages.length}</span>
              {' · '}
              <span className="font-bold text-rose-300">
                прихованих: {dashboard.chatMessages.filter((item) => item.isHidden).length}
              </span>
              {' · '}
              <span className="font-bold text-amber-300">
                зі скаргами: {dashboard.chatMessages.filter((item) => item.reportsFlag > 0).length}
              </span>
            </p>
          </div>

          <div
            role="tablist"
            aria-label="Фільтр повідомлень чату за регіоном"
            className="flex flex-wrap gap-2"
          >
            {CHAT_FILTERS.map((item) => {
              const active = chatFilter === item;
              const count =
                item === 'all'
                  ? dashboard.chatMessages.length
                  : dashboard.chatMessages.filter((message) => message.tag === item).length;
              return (
                <button
                  key={item}
                  type="button"
                  role="tab"
                  aria-selected={active}
                  onClick={() => setChatFilter(item)}
                  className={`inline-flex h-9 items-center gap-1.5 rounded-full border px-3.5 text-xs font-bold transition focus:outline-none focus-visible:ring-2 focus-visible:ring-sky-400 ${
                    active
                      ? 'border-sky-400 bg-sky-500/20 text-white'
                      : 'border-slate-700 bg-slate-900/60 text-slate-300 hover:border-slate-500 hover:text-white'
                  }`}
                >
                  <span>{CHAT_FILTER_LABELS[item]}</span>
                  <span className="rounded-full bg-slate-800 px-1.5 text-[10px] font-extrabold text-slate-300">
                    {count}
                  </span>
                </button>
              );
            })}
          </div>

          {dashboard.chatMessages.length === 0 ? (
            <div className="rounded-2xl border border-dashed border-slate-700 bg-slate-900/40 p-8 text-center text-sm text-slate-400">
              Повідомлень у чаті ще немає або таблиця{' '}
              <span className="font-mono text-slate-300">chat_messages</span> не створена.
              Застосуйте міграцію{' '}
              <span className="font-mono text-slate-300">20270103_chat.sql</span> у Supabase.
            </div>
          ) : filteredChatMessages.length === 0 ? (
            <div className="rounded-2xl border border-dashed border-slate-700 bg-slate-900/40 p-8 text-center text-sm text-slate-400">
              Для вибраного регіону повідомлень немає.
            </div>
          ) : (
            <ul className="grid gap-3 lg:grid-cols-2">
              {filteredChatMessages.map((message) => {
                const deleting = busyKey === `chat-delete:${message.id}`;
                const banning = busyKey === `chat-ban:${message.deviceId}`;
                const flagged = message.reportsFlag > 0;
                return (
                  <li
                    key={message.id}
                    className={`rounded-2xl border p-4 ${
                      message.isHidden
                        ? 'border-rose-500/40 bg-rose-500/10'
                        : flagged
                          ? 'border-amber-500/40 bg-amber-500/5'
                          : 'border-slate-800 bg-slate-900/60'
                    }`}
                  >
                    <div className="flex flex-wrap items-start justify-between gap-2">
                      <div className="min-w-0">
                        <p className="text-sm font-extrabold text-white">
                          {message.nickname}
                        </p>
                        <p className="mt-0.5 break-all font-mono text-[10px] text-slate-500">
                          {message.deviceId}
                        </p>
                      </div>
                      <div className="flex shrink-0 flex-wrap items-center gap-1.5">
                        <span className="rounded-full border border-sky-400/30 bg-sky-500/10 px-2 py-0.5 text-[11px] font-bold text-sky-200">
                          {CHAT_TAG_LABELS[message.tag]}
                        </span>
                        {flagged ? (
                          <span className="rounded-full border border-rose-400/40 bg-rose-500/20 px-2 py-0.5 text-[11px] font-bold text-rose-200">
                            🚩 {message.reportsFlag}
                          </span>
                        ) : null}
                        {message.isHidden ? (
                          <span className="rounded-full border border-slate-600 bg-slate-800 px-2 py-0.5 text-[11px] font-bold text-slate-300">
                            приховано
                          </span>
                        ) : null}
                        {message.isBanned ? (
                          <span className="rounded-full border border-rose-400/40 bg-rose-600/30 px-2 py-0.5 text-[11px] font-bold text-rose-100">
                            🔨 забанено
                          </span>
                        ) : null}
                      </div>
                    </div>

                    <p className="mt-3 whitespace-pre-wrap break-words rounded-xl border border-slate-800 bg-slate-950/50 px-3 py-2 text-sm text-slate-200">
                      {message.message}
                    </p>

                    <p className="mt-2 text-[11px] text-slate-500">
                      Додано: {formatDateTime(message.createdAt)}
                    </p>

                    <div className="mt-3 flex flex-wrap gap-2">
                      <button
                        type="button"
                        onClick={() => handleDeleteChatMessage(message)}
                        disabled={busyKey !== null}
                        className="inline-flex h-9 items-center justify-center rounded-xl bg-rose-600 px-3.5 text-xs font-bold text-white transition hover:bg-rose-500 focus:outline-none focus-visible:ring-2 focus-visible:ring-rose-300 disabled:cursor-not-allowed disabled:opacity-60"
                      >
                        {deleting ? 'Видалення…' : 'Видалити'}
                      </button>
                      <button
                        type="button"
                        onClick={() => handleBanChatDevice(message)}
                        disabled={busyKey !== null || message.isBanned}
                        className="inline-flex h-9 items-center justify-center rounded-xl border border-rose-500/40 bg-rose-500/10 px-3.5 text-xs font-bold text-rose-200 transition hover:bg-rose-500/20 focus:outline-none focus-visible:ring-2 focus-visible:ring-rose-300 disabled:cursor-not-allowed disabled:opacity-50"
                      >
                        {message.isBanned
                          ? 'Пристрій заблоковано'
                          : banning
                            ? 'Блокування…'
                            : 'Забанити спамера'}
                      </button>
                    </div>
                  </li>
                );
              })}
            </ul>
          )}
        </section>
      ) : null}

      {activeTab === 'users' ? (
        <section
          id="admin-panel-users"
          role="tabpanel"
          aria-labelledby="admin-tab-users"
          className="space-y-4"
        >
          <div className="rounded-2xl border border-slate-800 bg-slate-900/60 p-4">
            <h2 className="flex items-center gap-1.5 text-base font-extrabold text-white">
              <span aria-hidden="true">👥</span>
              <span>Користувачі</span>
            </h2>
            <p className="mt-1 text-xs leading-relaxed text-slate-400">
              Водії з таблиці{' '}
              <span className="font-mono text-slate-300">driver_profiles</span>, відсортовані
              за балами. Зареєстровані — профілі з прив’язкою акаунта (auth, email, телефон,
              Telegram або Phantom). Блокування забороняє повідомлення в чаті, видалення
              прибирає профіль із бази назавжди.
            </p>
            <div className="mt-3 flex flex-wrap gap-1.5" role="group" aria-label="Фільтр користувачів">
              <button
                type="button"
                aria-pressed={userFilter === 'registered'}
                onClick={() => setUserFilter('registered')}
                className={`inline-flex items-center gap-1.5 rounded-full border px-3 py-1.5 text-xs font-bold transition ${
                  userFilter === 'registered'
                    ? 'border-sky-400 bg-sky-500/20 text-sky-100'
                    : 'border-slate-700 bg-slate-950/50 text-slate-400 hover:border-slate-500 hover:text-slate-200'
                }`}
              >
                Зареєстровані
                <span className="rounded-full bg-slate-950/60 px-1.5 py-0.5 text-[10px] tabular-nums">
                  {registeredUsers.length}
                </span>
              </button>
              <button
                type="button"
                aria-pressed={userFilter === 'anonymous'}
                onClick={() => setUserFilter('anonymous')}
                className={`inline-flex items-center gap-1.5 rounded-full border px-3 py-1.5 text-xs font-bold transition ${
                  userFilter === 'anonymous'
                    ? 'border-sky-400 bg-sky-500/20 text-sky-100'
                    : 'border-slate-700 bg-slate-950/50 text-slate-400 hover:border-slate-500 hover:text-slate-200'
                }`}
              >
                Анонімні гості
                <span className="rounded-full bg-slate-950/60 px-1.5 py-0.5 text-[10px] tabular-nums">
                  {anonymousUsers.length}
                </span>
              </button>
              <button
                type="button"
                aria-pressed={userFilter === 'all'}
                onClick={() => setUserFilter('all')}
                className={`inline-flex items-center gap-1.5 rounded-full border px-3 py-1.5 text-xs font-bold transition ${
                  userFilter === 'all'
                    ? 'border-sky-400 bg-sky-500/20 text-sky-100'
                    : 'border-slate-700 bg-slate-950/50 text-slate-400 hover:border-slate-500 hover:text-slate-200'
                }`}
              >
                Усі
                <span className="rounded-full bg-slate-950/60 px-1.5 py-0.5 text-[10px] tabular-nums">
                  {dashboard.users.length}
                </span>
              </button>
            </div>
            <div className="mt-3 grid grid-cols-2 gap-2 sm:grid-cols-4">
              <div className="rounded-xl border border-slate-800 bg-slate-950/50 px-3 py-2">
                <p className="text-[10px] font-bold uppercase tracking-wider text-slate-500">
                  Усього водіїв
                </p>
                <p className="mt-0.5 text-lg font-extrabold text-white">
                  {dashboard.users.length}
                </p>
              </div>
              <div className="rounded-xl border border-slate-800 bg-slate-950/50 px-3 py-2">
                <p className="text-[10px] font-bold uppercase tracking-wider text-slate-500">
                  Email
                </p>
                <p className="mt-0.5 text-lg font-extrabold text-sky-300">
                  {dashboard.users.filter((user) => Boolean(user.email)).length}
                </p>
              </div>
              <div className="rounded-xl border border-slate-800 bg-slate-950/50 px-3 py-2">
                <p className="text-[10px] font-bold uppercase tracking-wider text-slate-500">
                  Telegram
                </p>
                <p className="mt-0.5 text-lg font-extrabold text-cyan-300">
                  {dashboard.users.filter((user) => Boolean(user.telegramUsername)).length}
                </p>
              </div>
              <div className="rounded-xl border border-slate-800 bg-slate-950/50 px-3 py-2">
                <p className="text-[10px] font-bold uppercase tracking-wider text-slate-500">
                  Phantom
                </p>
                <p className="mt-0.5 text-lg font-extrabold text-violet-300">
                  {dashboard.users.filter((user) => Boolean(user.phantomWallet)).length}
                </p>
              </div>
            </div>
          </div>

          {dashboard.users.length === 0 ? (
            <div className="rounded-2xl border border-dashed border-slate-700 bg-slate-900/40 p-8 text-center text-sm text-slate-400">
              Користувачів ще немає в базі.
            </div>
          ) : filteredUsers.length === 0 ? (
            <div className="rounded-2xl border border-dashed border-slate-700 bg-slate-900/40 p-8 text-center text-sm text-slate-400">
              {userFilter === 'registered'
                ? 'Зареєстрованих користувачів ще немає.'
                : 'Анонімних гостей немає.'}
            </div>
          ) : (
            <ul className="grid gap-3 lg:grid-cols-2">
              {filteredUsers.map((user) => {
                const banning = busyKey === `user-ban:${user.deviceId}`;
                const deleting = busyKey === `user-delete:${user.deviceId}`;
                const rank = getDriverRank(user.reportsCount);
                const walletShort = user.phantomWallet
                  ? `${user.phantomWallet.slice(0, 4)}…${user.phantomWallet.slice(-4)}`
                  : null;
                const hasLinks = isRegisteredDriverUser(user);
                return (
                  <li
                    key={user.deviceId}
                    className={`rounded-2xl border p-4 ${
                      user.isBanned
                        ? 'border-rose-500/40 bg-rose-500/10'
                        : 'border-slate-800 bg-slate-900/60'
                    }`}
                  >
                    <div className="flex flex-wrap items-start justify-between gap-2">
                      <div className="min-w-0">
                        <p className="text-sm font-extrabold text-white">{user.nickname}</p>
                        <p className="mt-0.5 text-[11px] font-semibold text-amber-300">
                          {rank.label}
                        </p>
                        <p className="mt-0.5 break-all font-mono text-[10px] text-slate-500">
                          {user.deviceId}
                        </p>
                      </div>
                      {user.isBanned ? (
                        <span className="shrink-0 rounded-full border border-rose-400/40 bg-rose-600/30 px-2 py-0.5 text-[11px] font-bold text-rose-100">
                          🔨 заблоковано
                        </span>
                      ) : null}
                    </div>

                    <dl className="mt-3 grid grid-cols-3 gap-2 text-xs">
                      <div className="rounded-lg border border-slate-800 bg-slate-950/50 px-2 py-1.5">
                        <dt className="text-[10px] text-slate-500">Бали</dt>
                        <dd className="font-extrabold text-sky-300">{user.points}</dd>
                      </div>
                      <div className="rounded-lg border border-slate-800 bg-slate-950/50 px-2 py-1.5">
                        <dt className="text-[10px] text-slate-500">Оцінок</dt>
                        <dd className="font-extrabold text-slate-200">{user.reportsCount}</dd>
                      </div>
                      <div className="rounded-lg border border-slate-800 bg-slate-950/50 px-2 py-1.5">
                        <dt className="text-[10px] text-slate-500">Тиждень</dt>
                        <dd className="font-extrabold text-emerald-300">{user.weeklyPoints}</dd>
                      </div>
                    </dl>

                    <div className="mt-3 flex flex-wrap gap-1.5">
                      {user.authUserId ? (
                        <span
                          title={user.authUserId}
                          className="rounded-full border border-emerald-400/30 bg-emerald-500/10 px-2 py-0.5 text-[11px] font-bold text-emerald-200"
                        >
                          🔐 Акаунт
                        </span>
                      ) : null}
                      {user.email ? (
                        <span className="max-w-full truncate rounded-full border border-sky-400/30 bg-sky-500/10 px-2 py-0.5 text-[11px] font-bold text-sky-200">
                          📧 {user.email}
                        </span>
                      ) : null}
                      {user.phone ? (
                        <span className="rounded-full border border-sky-400/30 bg-sky-500/10 px-2 py-0.5 text-[11px] font-bold text-sky-200">
                          📱 {user.phone}
                        </span>
                      ) : null}
                      {user.telegramUsername ? (
                        <span className="rounded-full border border-cyan-400/30 bg-cyan-500/10 px-2 py-0.5 text-[11px] font-bold text-cyan-200">
                          Telegram @{user.telegramUsername.replace(/^@/, '')}
                        </span>
                      ) : user.telegramId ? (
                        <span className="rounded-full border border-cyan-400/30 bg-cyan-500/10 px-2 py-0.5 text-[11px] font-bold text-cyan-200">
                          Telegram ID {user.telegramId}
                        </span>
                      ) : null}
                      {walletShort ? (
                        <span
                          title={user.phantomWallet ?? undefined}
                          className="rounded-full border border-violet-400/30 bg-violet-500/10 px-2 py-0.5 font-mono text-[11px] font-bold text-violet-200"
                        >
                          Phantom {walletShort}
                        </span>
                      ) : null}
                      {!hasLinks ? (
                        <span className="rounded-full border border-slate-700 bg-slate-950/50 px-2 py-0.5 text-[11px] font-bold text-slate-400">
                          Анонімний (без прив’язки)
                        </span>
                      ) : null}
                    </div>

                    <p className="mt-2 text-[11px] text-slate-500">
                      Створено: {formatDateTime(user.createdAt)}
                    </p>

                    <div className="mt-3 flex flex-wrap gap-2">
                      <button
                        type="button"
                        onClick={() => handleBanDriver(user)}
                        disabled={busyKey !== null || user.isBanned}
                        className="inline-flex h-9 items-center justify-center rounded-xl border border-rose-500/40 bg-rose-500/10 px-3.5 text-xs font-bold text-rose-200 transition hover:bg-rose-500/20 focus:outline-none focus-visible:ring-2 focus-visible:ring-rose-300 disabled:cursor-not-allowed disabled:opacity-50"
                      >
                        {user.isBanned
                          ? 'Заблоковано'
                          : banning
                            ? 'Блокування…'
                            : 'Заблокувати'}
                      </button>
                      <button
                        type="button"
                        onClick={() => handleDeleteDriver(user)}
                        disabled={busyKey !== null}
                        className="inline-flex h-9 items-center justify-center rounded-xl bg-rose-600 px-3.5 text-xs font-bold text-white transition hover:bg-rose-500 focus:outline-none focus-visible:ring-2 focus-visible:ring-rose-300 disabled:cursor-not-allowed disabled:opacity-60"
                      >
                        {deleting ? 'Видалення…' : 'Видалити'}
                      </button>
                    </div>
                  </li>
                );
              })}
            </ul>
          )}
        </section>
      ) : null}

      {activeTab === 'settings' ? (
        <section
          id="admin-panel-settings"
          role="tabpanel"
          aria-labelledby="admin-tab-settings"
          className="space-y-4"
        >
          <div className="rounded-2xl border border-slate-800 bg-slate-900/60 p-4">
            <h2 className="text-base font-extrabold text-white">
              ⚙️ Налаштування та донати
            </h2>
            <p className="mt-1 text-xs leading-relaxed text-slate-400">
              Ці поля керують кнопками «?» (фідбек у Telegram) і «$» (підтримка проєкту
              та ЗСУ) на головній карті. Порожні реквізити приховуються в модальному вікні.
            </p>
          </div>

          <form
            onSubmit={handleSaveSettings}
            className="space-y-4 rounded-2xl border border-slate-800 bg-slate-900/60 p-4 sm:p-5"
            noValidate
          >
            {APP_SETTING_FIELDS.map((field) => {
              const inputId = `admin-setting-${field.key}`;
              const value = settingsDraft[field.key];
              const commonClass =
                'w-full rounded-xl border border-slate-700 bg-slate-950/80 px-3.5 py-2.5 text-sm text-slate-100 placeholder:text-slate-600 focus:border-sky-400 focus:outline-none focus:ring-2 focus:ring-sky-400/30 disabled:opacity-60';
              return (
                <div key={field.key}>
                  <label
                    htmlFor={inputId}
                    className="mb-1.5 block text-xs font-bold uppercase tracking-wider text-slate-300"
                  >
                    {field.label}
                  </label>
                  {field.multiline ? (
                    <textarea
                      id={inputId}
                      rows={2}
                      maxLength={500}
                      value={value}
                      onChange={(event) =>
                        handleSettingsDraftChange(field.key, event.target.value)
                      }
                      placeholder={field.placeholder}
                      disabled={busyKey !== null}
                      className={`${commonClass} resize-y font-mono`}
                    />
                  ) : (
                    <input
                      id={inputId}
                      type={field.inputMode === 'url' ? 'url' : 'text'}
                      inputMode={field.inputMode === 'url' ? 'url' : 'text'}
                      maxLength={500}
                      value={value}
                      onChange={(event) =>
                        handleSettingsDraftChange(field.key, event.target.value)
                      }
                      placeholder={field.placeholder}
                      disabled={busyKey !== null}
                      className={`${commonClass} ${
                        field.inputMode === 'url' || field.key === 'feedback_tg_username'
                          ? 'font-mono'
                          : 'tabular-nums'
                      }`}
                    />
                  )}
                  <p className="mt-1.5 text-[11px] leading-relaxed text-slate-500">
                    {field.description}
                  </p>
                </div>
              );
            })}

            <div className="flex flex-wrap items-center justify-between gap-3 border-t border-slate-800 pt-4">
              <p className="text-[11px] leading-relaxed text-slate-500">
                Зберігається в таблиці <span className="font-mono text-slate-300">app_settings</span>{' '}
                (міграція 20261231_app_settings.sql).
              </p>
              <button
                type="submit"
                disabled={busyKey !== null}
                className="inline-flex h-10 shrink-0 items-center justify-center rounded-xl bg-sky-500 px-4 text-sm font-bold text-white transition hover:bg-sky-400 focus:outline-none focus-visible:ring-2 focus-visible:ring-sky-300 disabled:cursor-not-allowed disabled:opacity-60"
              >
                {busyKey === 'settings' ? 'Збереження…' : 'Зберегти налаштування'}
              </button>
            </div>
          </form>
        </section>
      ) : null}
    </div>
  );
}
