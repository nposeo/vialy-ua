'use client';

import { useCallback, useEffect, useMemo, useState } from 'react';
import { HelpCircle, Lightbulb, RefreshCw, X, Zap } from 'lucide-react';
import { fetchPowerQueues } from '@/services/powerQueuesService';
import {
  POWER_CITIES,
  POWER_CITY_LABELS,
  POWER_QUEUE_CODES,
  getPowerQueueLabel,
  type PowerCity,
  type PowerQueue,
  type PowerQueueCode,
} from '@/types/power';

interface PowerOutageModalProps {
  open: boolean;
  onClose: () => void;
}

const STORAGE_MY_QUEUES_KEY = 'vialy:power-my-queues';
const STORAGE_CITY_KEY = 'vialy:power-city';

type MyQueuesMap = Partial<Record<PowerCity, PowerQueueCode>>;

function readStoredCity(): PowerCity {
  if (typeof window === 'undefined') return 'dnipro';
  try {
    const stored = window.localStorage.getItem(STORAGE_CITY_KEY);
    if (stored && (POWER_CITIES as readonly string[]).includes(stored)) {
      return stored as PowerCity;
    }
  } catch {
    // localStorage може бути недоступним у приватному режимі.
  }
  return 'dnipro';
}

function readStoredMyQueues(): MyQueuesMap {
  if (typeof window === 'undefined') return {};
  try {
    const raw = window.localStorage.getItem(STORAGE_MY_QUEUES_KEY);
    if (!raw) return {};
    const parsed: unknown = JSON.parse(raw);
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return {};
    const result: MyQueuesMap = {};
    for (const [city, queue] of Object.entries(parsed as Record<string, unknown>)) {
      if (
        (POWER_CITIES as readonly string[]).includes(city) &&
        typeof queue === 'string' &&
        (POWER_QUEUE_CODES as readonly string[]).includes(queue)
      ) {
        result[city as PowerCity] = queue as PowerQueueCode;
      }
    }
    return result;
  } catch {
    return {};
  }
}

function QueueLightning({ hasPower }: { hasPower: boolean }) {
  return (
    <span className="relative inline-flex h-9 w-9 shrink-0 items-center justify-center">
      <span
        aria-hidden="true"
        className={
          hasPower
            ? 'text-2xl leading-none text-yellow-500 drop-shadow-[0_0_8px_rgba(250,204,21,0.85)]'
            : 'text-2xl leading-none text-slate-400 opacity-45 grayscale'
        }
      >
        ⚡
      </span>
      {!hasPower && (
        <span
          aria-hidden="true"
          className="pointer-events-none absolute left-1/2 top-1/2 h-8 w-0.5 -translate-x-1/2 -translate-y-1/2 rotate-45 rounded-full bg-slate-400/80"
        />
      )}
    </span>
  );
}

/** Інтерактивний віджет черг відключення світла (без зовнішніх посилань). */
export default function PowerOutageModal({ open, onClose }: PowerOutageModalProps) {
  const [queues, setQueues] = useState<PowerQueue[]>([]);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [refreshToken, setRefreshToken] = useState(0);
  const [city, setCity] = useState<PowerCity>('dnipro');
  const [myQueues, setMyQueues] = useState<MyQueuesMap>({});
  const [showHelp, setShowHelp] = useState(false);

  useEffect(() => {
    if (!open) return;
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [open, onClose]);

  // Підвантажуємо збережені місто та «мою чергу» при відкритті вікна.
  useEffect(() => {
    if (!open) return;
    // eslint-disable-next-line react-hooks/set-state-in-effect -- читання localStorage після відкриття модалки
    setCity(readStoredCity());
    setMyQueues(readStoredMyQueues());
    setShowHelp(false);
  }, [open]);

  // Завантаження черг із Supabase (через /api/power-queues) та періодичне оновлення.
  useEffect(() => {
    if (!open) return;
    let active = true;

    const load = async (showLoader: boolean) => {
      if (showLoader) {
        setLoading(true);
        setError(null);
      }
      try {
        const loaded = await fetchPowerQueues();
        if (!active) return;
        setQueues(loaded);
        setError(null);
      } catch (loadError) {
        if (!active) return;
        setError(
          loadError instanceof Error && loadError.message
            ? loadError.message
            : 'Не вдалося завантажити графік відключення світла. Спробуйте ще раз.',
        );
      } finally {
        if (active && showLoader) setLoading(false);
      }
    };

    void load(true);
    const timer = window.setInterval(() => void load(false), 60_000);
    return () => {
      active = false;
      window.clearInterval(timer);
    };
  }, [open, refreshToken]);

  const cityQueues = useMemo(() => {
    const map = new Map<PowerQueueCode, PowerQueue>();
    for (const queue of queues) {
      if (queue.city === city) map.set(queue.queue, queue);
    }
    return map;
  }, [queues, city]);

  const myQueue = myQueues[city] ?? null;

  const orderedCodes = useMemo<PowerQueueCode[]>(() => {
    if (!myQueue) return [...POWER_QUEUE_CODES];
    return [myQueue, ...POWER_QUEUE_CODES.filter((code) => code !== myQueue)];
  }, [myQueue]);

  const handleSelectCity = useCallback((nextCity: PowerCity) => {
    setCity(nextCity);
    try {
      window.localStorage.setItem(STORAGE_CITY_KEY, nextCity);
    } catch {
      // ignore
    }
  }, []);

  const handleSelectQueue = useCallback(
    (code: PowerQueueCode) => {
      setMyQueues((previous) => {
        const next: MyQueuesMap = { ...previous, [city]: code };
        try {
          window.localStorage.setItem(STORAGE_MY_QUEUES_KEY, JSON.stringify(next));
        } catch {
          // ignore
        }
        return next;
      });
    },
    [city],
  );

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
        aria-labelledby="power-modal-title"
        className="flex max-h-[calc(100dvh-1.5rem)] w-full max-w-lg flex-col overflow-hidden rounded-2xl border border-slate-200 bg-white shadow-2xl"
      >
        <div className="flex items-start justify-between gap-3 border-b border-slate-200 px-4 py-3.5">
          <div className="min-w-0">
            <h2
              id="power-modal-title"
              className="flex items-center gap-1.5 text-base font-extrabold text-slate-900"
            >
              <Zap className="h-5 w-5 shrink-0 text-amber-500" aria-hidden="true" />
              <span>Графіки відключення світла</span>
            </h2>
            <p className="mt-0.5 text-[11px] font-medium text-slate-500">
              Оберіть місто й натисніть на свою чергу — запам’ятаємо її на цьому пристрої
            </p>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Закрити вікно графіків світла"
            title="Закрити"
            className="flex h-9 w-9 shrink-0 items-center justify-center rounded-full border border-slate-200 bg-white text-slate-500 transition hover:border-slate-300 hover:bg-slate-50 hover:text-slate-800 focus:outline-none focus-visible:ring-2 focus-visible:ring-sky-400"
          >
            <X className="h-4 w-4" aria-hidden="true" />
          </button>
        </div>

        <div className="min-h-0 flex-1 space-y-3 overflow-y-auto overscroll-contain px-4 py-4">
          <div
            role="tablist"
            aria-label="Місто для графіка відключення світла"
            className="flex gap-1.5 overflow-x-auto pb-1"
          >
            {POWER_CITIES.map((item) => {
              const active = city === item;
              return (
                <button
                  key={item}
                  type="button"
                  role="tab"
                  aria-selected={active}
                  onClick={() => handleSelectCity(item)}
                  className={`shrink-0 rounded-full border px-3 py-1.5 text-xs font-bold transition focus:outline-none focus-visible:ring-2 focus-visible:ring-amber-400 ${
                    active
                      ? 'border-amber-400 bg-amber-100 text-amber-900'
                      : 'border-slate-200 bg-white text-slate-600 hover:border-amber-300 hover:bg-amber-50'
                  }`}
                >
                  {POWER_CITY_LABELS[item]}
                </button>
              );
            })}
          </div>

          {error && (
            <div
              role="alert"
              className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-red-200 bg-red-50 px-3 py-2.5 text-xs font-semibold text-red-700"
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

          <div className="grid grid-cols-2 gap-2 sm:grid-cols-3">
            {orderedCodes.map((code) => {
              const queue = cityQueues.get(code);
              const hasPower = queue ? queue.hasPower : null;
              const isMine = myQueue === code;
              const label = getPowerQueueLabel(code);
              return (
                <button
                  key={code}
                  type="button"
                  onClick={() => handleSelectQueue(code)}
                  aria-pressed={isMine}
                  title={
                    isMine
                      ? `${label} — ваша черга`
                      : `Натисніть, щоб запам’ятати ${label.toLowerCase()} як свою`
                  }
                  className={`relative flex min-h-[104px] flex-col items-center justify-center gap-1 rounded-xl border px-2 py-2.5 text-center transition focus:outline-none focus-visible:ring-2 focus-visible:ring-amber-400 active:scale-[0.98] ${
                    isMine
                      ? 'border-amber-400 bg-amber-50 ring-2 ring-amber-300'
                      : hasPower === true
                        ? 'border-amber-200 bg-linear-to-br from-amber-50 to-lime-50 hover:border-amber-300'
                        : hasPower === false
                          ? 'border-slate-200 bg-slate-50 hover:border-slate-300'
                          : 'border-dashed border-slate-200 bg-slate-50/60 hover:border-slate-300'
                  }`}
                >
                  {isMine && (
                    <span className="absolute -top-2 left-1/2 -translate-x-1/2 whitespace-nowrap rounded-full bg-amber-500 px-2 py-0.5 text-[9px] font-extrabold text-white shadow-sm">
                      ⭐ Моя черга
                    </span>
                  )}
                  <span className="text-[11px] font-extrabold text-slate-800">
                    {label}
                  </span>
                  {hasPower === null ? (
                    <>
                      <span className="text-lg leading-none text-slate-400" aria-hidden="true">
                        ?
                      </span>
                      <span className="text-[10px] font-semibold leading-tight text-slate-500">
                        Немає даних
                      </span>
                    </>
                  ) : (
                    <>
                      <QueueLightning hasPower={hasPower} />
                      <span
                        className={`text-[11px] font-extrabold leading-tight ${
                          hasPower ? 'text-emerald-700' : 'text-slate-500'
                        }`}
                      >
                        {hasPower ? 'Світло є' : 'Немає світла'}
                      </span>
                      {!hasPower && queue?.scheduleText && (
                        <span className="line-clamp-2 text-[10px] font-medium leading-tight text-slate-500">
                          {queue.scheduleText}
                        </span>
                      )}
                    </>
                  )}
                </button>
              );
            })}
          </div>

          {loading && queues.length === 0 && (
            <p className="text-center text-xs font-medium text-slate-500">
              Завантажуємо черги світла…
            </p>
          )}

          {!loading && !error && queues.length === 0 && (
            <p className="rounded-xl border border-dashed border-amber-300 bg-amber-50/70 px-3 py-2.5 text-center text-[11px] font-medium leading-relaxed text-amber-800">
              Дані про черги ще не додані в базу. Застосуйте міграцію{' '}
              <span className="font-mono">20270102_power_queues.sql</span> у Supabase.
            </p>
          )}

          <div className="rounded-xl border border-sky-200 bg-sky-50/70 p-3">
            <button
              type="button"
              onClick={() => setShowHelp((value) => !value)}
              aria-expanded={showHelp}
              className="flex w-full items-center justify-between gap-2 text-left text-xs font-extrabold text-sky-900 focus:outline-none focus-visible:ring-2 focus-visible:ring-sky-400 rounded-lg"
            >
              <span className="inline-flex min-w-0 items-start gap-1.5">
                <HelpCircle className="mt-0.5 h-4 w-4 shrink-0 text-sky-600" aria-hidden="true" />
                <span>Не знаєш свою чергу? Запитай сусіда або рідних</span>
              </span>
              <span className="shrink-0 text-[11px] font-bold text-sky-700">
                {showHelp ? 'Згорнути' : 'Як дізнатися?'}
              </span>
            </button>

            {showHelp && (
              <ol className="mt-2.5 space-y-2 text-xs leading-relaxed text-slate-700">
                <li className="flex gap-2">
                  <span className="flex h-5 w-5 shrink-0 items-center justify-center rounded-full bg-sky-600 text-[10px] font-extrabold text-white">
                    1
                  </span>
                  <span>
                    Запитайте сусіда або подивіться в будинковому чаті / на дошці оголошень —
                    там зазвичай пишуть номер черги для вашого будинку.
                  </span>
                </li>
                <li className="flex gap-2">
                  <span className="flex h-5 w-5 shrink-0 items-center justify-center rounded-full bg-sky-600 text-[10px] font-extrabold text-white">
                    2
                  </span>
                  <span>
                    Перевірте квитанцію за електроенергію або договір з оператором — номер
                    черги часто вказано поруч із особовим рахунком.
                  </span>
                </li>
                <li className="flex gap-2">
                  <span className="flex h-5 w-5 shrink-0 items-center justify-center rounded-full bg-sky-600 text-[10px] font-extrabold text-white">
                    3
                  </span>
                  <span>
                    Натисніть на свою чергу в сітці вище — ми запам’ятаємо її на цьому пристрої
                    й покажемо першою з позначкою «⭐ Моя черга».
                  </span>
                </li>
              </ol>
            )}
          </div>

          <div className="rounded-xl border border-amber-200 bg-amber-50/60 p-3">
            <p className="flex items-center gap-1.5 text-xs font-extrabold uppercase tracking-wider text-amber-800">
              <Lightbulb className="h-4 w-4 shrink-0" aria-hidden="true" />
              Водіям на замітку
            </p>
            <ul className="mt-1.5 space-y-1 text-[11px] leading-relaxed text-slate-700">
              <li>
                • Якщо світлофор не горить, перехрестя нерегульоване — знижуйте швидкість і
                поступайтеся транспорту справа.
              </li>
              <li>
                • На АЗС без світла пальне можуть відпускати повільніше — уточнюйте на місці.
              </li>
              <li>
                • Дані оновлює адміністратор Vialy UA; графік може змінюватися протягом дня.
              </li>
            </ul>
          </div>
        </div>
      </div>
    </div>
  );
}
