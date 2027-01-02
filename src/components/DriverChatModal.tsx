'use client';

import { useCallback, useEffect, useMemo, useRef, useState, type FormEvent } from 'react';
import { Flag, Loader2, MessageSquare, RefreshCw, Send, X } from 'lucide-react';
import { getDriverRank } from '@/services/gamificationService';
import {
  fetchChatMessages,
  flagChatMessage,
  sendChatMessage,
} from '@/services/chatService';
import {
  getFlaggedChatIds,
  markChatMessageFlagged,
} from '@/utils/moderation';
import {
  CHAT_FILTER_LABELS,
  CHAT_FILTERS,
  CHAT_TAGS,
  CHAT_TAG_LABELS,
  MAX_CHAT_MESSAGE_LENGTH,
  isChatTag,
  type ChatFilter,
  type ChatMessage,
  type ChatTag,
} from '@/types/chat';

interface DriverChatModalProps {
  open: boolean;
  deviceId: string | null;
  /** Чи увійшов водій в акаунт (писати в чат можуть лише зареєстровані). */
  authenticated: boolean;
  /** Відкрити модалку входу/реєстрації. */
  onOpenAuth: () => void;
  onClose: () => void;
}

const REFRESH_INTERVAL_MS = 10_000;

const TIME_FORMATTER = new Intl.DateTimeFormat('uk-UA', {
  hour: '2-digit',
  minute: '2-digit',
});

const DATE_TIME_FORMATTER = new Intl.DateTimeFormat('uk-UA', {
  day: '2-digit',
  month: '2-digit',
  hour: '2-digit',
  minute: '2-digit',
});

function isSameDay(a: Date, b: Date): boolean {
  return (
    a.getFullYear() === b.getFullYear() &&
    a.getMonth() === b.getMonth() &&
    a.getDate() === b.getDate()
  );
}

function formatChatTime(iso: string): string {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return '';
  return isSameDay(date, new Date())
    ? TIME_FORMATTER.format(date)
    : DATE_TIME_FORMATTER.format(date);
}

export default function DriverChatModal({
  open,
  deviceId,
  authenticated,
  onOpenAuth,
  onClose,
}: DriverChatModalProps) {
  const [filter, setFilter] = useState<ChatFilter>('all');
  const [messages, setMessages] = useState<ChatMessage[]>([]);
  const [loading, setLoading] = useState(false);
  const [refreshing, setRefreshing] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [refreshToken, setRefreshToken] = useState(0);

  const [tag, setTag] = useState<ChatTag>('dnipro');
  const [draft, setDraft] = useState('');
  const [sending, setSending] = useState(false);
  const [sendError, setSendError] = useState<string | null>(null);
  const [sendNotice, setSendNotice] = useState<string | null>(null);
  const [flaggingId, setFlaggingId] = useState<number | null>(null);
  const [flaggedIds, setFlaggedIds] = useState<ReadonlySet<number>>(() =>
    getFlaggedChatIds(),
  );

  const listRef = useRef<HTMLDivElement | null>(null);

  const ownDeviceId = useMemo(() => (deviceId ? deviceId.trim().toLowerCase() : ''), [deviceId]);

  // Автооновлення ленти кожні 10 секунд, поки вікно відкрите.
  useEffect(() => {
    if (!open) return;
    let active = true;
    let firstLoad = true;

    async function load() {
      if (firstLoad) {
        setLoading(true);
      } else {
        setRefreshing(true);
      }
      try {
        const loaded = await fetchChatMessages(filter);
        if (!active) return;
        setMessages(loaded);
        setError(null);
      } catch (loadError) {
        if (!active) return;
        if (firstLoad) {
          setError(
            loadError instanceof Error && loadError.message
              ? loadError.message
              : 'Не вдалося завантажити чат. Спробуйте ще раз.',
          );
        }
      } finally {
        if (active) {
          if (firstLoad) setLoading(false);
          setRefreshing(false);
        }
      }
      firstLoad = false;
    }

    void load();
    const timer = window.setInterval(() => void load(), REFRESH_INTERVAL_MS);
    return () => {
      active = false;
      window.clearInterval(timer);
    };
  }, [open, filter, refreshToken]);

  // Прокрутка ленти донизу після завантаження/відправки.
  useEffect(() => {
    const node = listRef.current;
    if (node) node.scrollTop = node.scrollHeight;
  }, [messages.length, open]);

  // Скидання повідомлень при зміні фільтра.
  const handleSelectFilter = useCallback((next: ChatFilter) => {
    setFilter(next);
    setError(null);
    setMessages([]);
    if (isChatTag(next)) setTag(next);
  }, []);

  const handleFlag = useCallback(
    async (message: ChatMessage) => {
      if (flaggingId !== null) return;
      if (flaggedIds.has(message.id)) return;
      setFlaggingId(message.id);
      setSendError(null);
      try {
        const result = await flagChatMessage(message.id);
        markChatMessageFlagged(message.id);
        setFlaggedIds(getFlaggedChatIds());
        if (result.hidden) {
          setMessages((previous) => previous.filter((item) => item.id !== message.id));
          setSendNotice('Повідомлення приховано після скарг водіїв.');
        } else {
          setMessages((previous) =>
            previous.map((item) =>
              item.id === message.id ? { ...item, reportsFlag: result.reportsFlag } : item,
            ),
          );
          setSendNotice('Дякуємо за скаргу. Модератор перевірить повідомлення.');
        }
      } catch (flagError) {
        setSendError(
          flagError instanceof Error && flagError.message
            ? flagError.message
            : 'Не вдалося надіслати скаргу. Спробуйте ще раз.',
        );
      } finally {
        setFlaggingId(null);
      }
    },
    [flaggingId, flaggedIds],
  );

  async function handleSend(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (sending) return;

    const text = draft.trim();
    setSendError(null);
    setSendNotice(null);

    if (!deviceId) {
      setSendError('Не вдалося визначити пристрій. Оновіть сторінку та спробуйте ще раз.');
      return;
    }
    if (!text) {
      setSendError('Напишіть повідомлення перед надсиланням.');
      return;
    }
    if (text.length > MAX_CHAT_MESSAGE_LENGTH) {
      setSendError(`Повідомлення не може бути довшим за ${MAX_CHAT_MESSAGE_LENGTH} символів.`);
      return;
    }

    setSending(true);
    try {
      const created = await sendChatMessage({ deviceId, tag, message: text });
      setDraft('');
      if (filter === 'all' || filter === tag) {
        setMessages((previous) => [...previous, created].slice(-50));
      }
      setSendNotice('Повідомлення опубліковано в чаті.');
    } catch (sendFailure) {
      setSendError(
        sendFailure instanceof Error && sendFailure.message
          ? sendFailure.message
          : 'Не вдалося надіслати повідомлення. Спробуйте ще раз.',
      );
    } finally {
      setSending(false);
    }
  }

  const remaining = MAX_CHAT_MESSAGE_LENGTH - draft.length;

  if (!open) return null;

  return (
    <div
      className="fixed inset-0 z-[70] flex items-center justify-center bg-slate-950/65 p-3 backdrop-blur-sm"
      onClick={(event) => {
        if (event.target === event.currentTarget) onClose();
      }}
    >
      <div
        role="dialog"
        aria-modal="true"
        aria-labelledby="driver-chat-title"
        className="flex max-h-[calc(100dvh-1.5rem)] w-full max-w-lg flex-col overflow-hidden rounded-2xl border border-slate-200 bg-white shadow-2xl"
      >
        <div className="flex items-start justify-between gap-3 border-b border-slate-200 px-4 py-3.5">
          <div className="min-w-0">
            <h2
              id="driver-chat-title"
              className="flex items-center gap-1.5 text-base font-extrabold text-slate-900"
            >
              <MessageSquare className="h-5 w-5 shrink-0 text-sky-600" aria-hidden="true" />
              <span>💬 Чат водіїв України</span>
            </h2>
            <p className="mt-0.5 flex items-center gap-1.5 text-[11px] font-medium text-slate-500">
              <span
                className="inline-block h-2 w-2 rounded-full bg-emerald-500"
                aria-hidden="true"
              />
              Живе спілкування водіїв · оновлюється кожні 10 с
            </p>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Закрити чат водіїв"
            title="Закрити"
            className="flex h-9 w-9 shrink-0 items-center justify-center rounded-full border border-slate-200 bg-white text-slate-500 transition hover:border-slate-300 hover:bg-slate-50 hover:text-slate-800 focus:outline-none focus-visible:ring-2 focus-visible:ring-sky-400"
          >
            <X className="h-4 w-4" aria-hidden="true" />
          </button>
        </div>

        <div
          role="tablist"
          aria-label="Фільтр чату за регіоном"
          className="flex gap-1.5 overflow-x-auto border-b border-slate-200 px-4 py-2.5"
        >
          {CHAT_FILTERS.map((item) => {
            const active = filter === item;
            return (
              <button
                key={item}
                type="button"
                role="tab"
                aria-selected={active}
                onClick={() => handleSelectFilter(item)}
                className={`shrink-0 rounded-full border px-3 py-1.5 text-xs font-bold transition focus:outline-none focus-visible:ring-2 focus-visible:ring-sky-400 ${
                  active
                    ? 'border-sky-500 bg-sky-600 text-white'
                    : 'border-slate-200 bg-white text-slate-600 hover:border-sky-300 hover:bg-sky-50'
                }`}
              >
                {CHAT_FILTER_LABELS[item]}
              </button>
            );
          })}
        </div>

        <div className="min-h-0 flex-1 overflow-y-auto overscroll-contain bg-slate-50 px-4 py-3">
          {error && (
            <div
              role="alert"
              className="mb-3 flex flex-wrap items-center justify-between gap-2 rounded-xl border border-red-200 bg-red-50 px-3 py-2.5 text-xs font-semibold text-red-700"
            >
              <span className="min-w-0 flex-1">{error}</span>
              <button
                type="button"
                onClick={() => setRefreshToken((token) => token + 1)}
                className="inline-flex shrink-0 items-center gap-1 rounded-lg bg-white px-2 py-1 text-[11px] font-bold text-red-700 ring-1 ring-red-200 transition hover:bg-red-100"
              >
                <RefreshCw className="h-3 w-3" aria-hidden="true" />
                Спробувати
              </button>
            </div>
          )}

          {loading && messages.length === 0 ? (
            <div className="flex items-center justify-center gap-2 py-10 text-xs font-medium text-slate-500">
              <Loader2 className="h-4 w-4 animate-spin text-sky-600" aria-hidden="true" />
              Завантажуємо повідомлення…
            </div>
          ) : messages.length === 0 ? (
            <p className="rounded-xl border border-dashed border-slate-300 bg-white px-3 py-8 text-center text-xs font-medium leading-relaxed text-slate-500">
              Повідомлень поки немає. Будьте першим — напишіть, що зараз на дорозі.
            </p>
          ) : (
            <div ref={listRef} className="space-y-2.5">
              {messages.map((message) => {
                const isOwn = ownDeviceId !== '' && message.deviceId.toLowerCase() === ownDeviceId;
                const rank = getDriverRank(message.reportsCount);
                const flagged = flaggedIds.has(message.id);
                return (
                  <article
                    key={message.id}
                    className={`rounded-xl border px-3 py-2.5 shadow-sm ${
                      isOwn
                        ? 'border-sky-200 bg-sky-50'
                        : 'border-slate-200 bg-white'
                    }`}
                  >
                    <div className="flex items-start justify-between gap-2">
                      <div className="min-w-0">
                        <div className="flex flex-wrap items-center gap-1.5">
                          <span className="truncate text-xs font-extrabold text-slate-900">
                            {message.nickname}
                            {isOwn ? ' (ви)' : ''}
                          </span>
                          <span className="rounded-full border border-slate-200 bg-slate-50 px-1.5 py-0.5 text-[10px] font-bold text-slate-600">
                            {CHAT_TAG_LABELS[message.tag]}
                          </span>
                          <span className="text-[10px] font-medium text-slate-400">
                            {formatChatTime(message.createdAt)}
                          </span>
                        </div>
                        <p className="mt-0.5 text-[10px] font-semibold text-amber-700">
                          {rank.label}
                        </p>
                      </div>
                      {!isOwn && (
                        <button
                          type="button"
                          onClick={() => void handleFlag(message)}
                          disabled={flagged || flaggingId !== null}
                          aria-label={
                            flagged
                              ? 'Ви вже скаржилися на це повідомлення'
                              : 'Поскаржитися на повідомлення'
                          }
                          title={
                            flagged
                              ? 'Скаргу вже надіслано'
                              : `Поскаржитися (${message.reportsFlag}/3)`
                          }
                          className={`inline-flex h-7 shrink-0 items-center gap-1 rounded-lg border px-1.5 text-[10px] font-bold transition focus:outline-none focus-visible:ring-2 focus-visible:ring-rose-400 disabled:cursor-not-allowed disabled:opacity-50 ${
                            flagged
                              ? 'border-rose-200 bg-rose-50 text-rose-600'
                              : 'border-slate-200 bg-white text-slate-500 hover:border-rose-300 hover:bg-rose-50 hover:text-rose-600'
                          }`}
                        >
                          <Flag className="h-3 w-3" aria-hidden="true" />
                          <span>🚩</span>
                        </button>
                      )}
                    </div>
                    <p className="mt-1.5 whitespace-pre-wrap break-words text-sm leading-relaxed text-slate-800">
                      {message.message}
                    </p>
                  </article>
                );
              })}
            </div>
          )}
        </div>

        {!authenticated ? (
          <div className="border-t border-slate-200 bg-white px-4 py-3">
            <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-sky-200 bg-sky-50 px-3 py-2.5">
              <p className="min-w-0 flex-1 text-xs font-semibold leading-snug text-sky-900">
                Щоб писати в чат водіїв, увійдіть в акаунт
              </p>
              <button
                type="button"
                onClick={onOpenAuth}
                className="inline-flex h-9 shrink-0 items-center justify-center rounded-xl bg-sky-600 px-3 text-xs font-bold text-white transition hover:bg-sky-500 focus:outline-none focus-visible:ring-2 focus-visible:ring-sky-300"
              >
                👤 Увійти або зареєструватися
              </button>
            </div>
            <p className="mt-2 text-[10px] leading-relaxed text-slate-400">
              Читати повідомлення можуть усі водії. Заборонені посилання, реклама,
              телефони й мат. 3 скарги приховують повідомлення.
            </p>
          </div>
        ) : (
        <form
          onSubmit={handleSend}
          className="space-y-2 border-t border-slate-200 bg-white px-4 py-3"
        >
          {(sendError || sendNotice) && (
            <p
              role={sendError ? 'alert' : 'status'}
              className={`rounded-lg px-2.5 py-1.5 text-[11px] font-semibold ${
                sendError
                  ? 'border border-red-200 bg-red-50 text-red-700'
                  : 'border border-emerald-200 bg-emerald-50 text-emerald-700'
              }`}
            >
              {sendError ?? sendNotice}
            </p>
          )}

          <div className="flex flex-wrap items-center gap-2">
            <label
              htmlFor="driver-chat-tag"
              className="text-[11px] font-bold uppercase tracking-wider text-slate-500"
            >
              Регіон
            </label>
            <select
              id="driver-chat-tag"
              value={tag}
              onChange={(event) => {
                const value = event.target.value;
                if (isChatTag(value)) setTag(value);
              }}
              disabled={sending}
              className="h-9 rounded-lg border border-slate-200 bg-white px-2.5 text-xs font-bold text-slate-700 focus:border-sky-400 focus:outline-none focus:ring-2 focus:ring-sky-400/30 disabled:opacity-60"
            >
              {CHAT_TAGS.map((item) => (
                <option key={item} value={item}>
                  {CHAT_TAG_LABELS[item]}
                </option>
              ))}
            </select>
            <span className="ml-auto text-[11px] font-medium text-slate-400">
              Оновлення: {refreshing ? '…' : 'авто'}
            </span>
          </div>

          <div className="flex items-end gap-2">
            <textarea
              id="driver-chat-message"
              aria-label="Текст повідомлення"
              rows={2}
              maxLength={MAX_CHAT_MESSAGE_LENGTH}
              value={draft}
              onChange={(event) => {
                setDraft(event.target.value);
                setSendError(null);
                setSendNotice(null);
              }}
              placeholder="Напишіть водіям: стан дороги, об’їзд, ситуація…"
              disabled={sending}
              className="min-h-[44px] flex-1 resize-none rounded-xl border border-slate-200 bg-slate-50 px-3 py-2 text-sm text-slate-800 placeholder:text-slate-400 focus:border-sky-400 focus:bg-white focus:outline-none focus:ring-2 focus:ring-sky-400/30 disabled:opacity-60"
            />
            <button
              type="submit"
              disabled={sending || !draft.trim()}
              aria-label="Надіслати повідомлення"
              className="inline-flex h-11 shrink-0 items-center justify-center gap-1.5 rounded-xl bg-sky-600 px-3.5 text-sm font-bold text-white transition hover:bg-sky-500 focus:outline-none focus-visible:ring-2 focus-visible:ring-sky-300 disabled:cursor-not-allowed disabled:opacity-50"
            >
              {sending ? (
                <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" />
              ) : (
                <Send className="h-4 w-4" aria-hidden="true" />
              )}
              <span className="hidden sm:inline">Надіслати</span>
            </button>
          </div>
          <p className="text-right text-[10px] font-medium text-slate-400">
            {draft.length}/{MAX_CHAT_MESSAGE_LENGTH}
            {remaining < 40 ? ' · ліміт символів' : ''}
          </p>
          <p className="text-[10px] leading-relaxed text-slate-400">
            Ви пишете як зареєстрований водій зі своїм позивним. Заборонені посилання,
            реклама, телефони й мат. 3 скарги приховують повідомлення.
          </p>
        </form>
        )}
      </div>
    </div>
  );
}
