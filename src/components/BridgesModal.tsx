'use client';

import { useEffect, useMemo, useState } from 'react';
import { MapPin, X } from 'lucide-react';
import BridgeIcon from '@/components/BridgeIcon';
import {
  BRIDGE_CITIES,
  BRIDGE_CITY_LABELS,
  BRIDGE_INDICATOR_META,
  BRIDGE_INDICATOR_ORDER,
  getBridgeIndicatorTooltip,
  getBridgeIndicatorValue,
  getBridgeSeverity,
  getBridgeSeverityLabel,
  getBridgeStatusEmoji,
  getBridgeStatusLabel,
  isBridgeClosed,
  type Bridge,
  type BridgeCity,
  type BridgeSeverity,
} from '@/types/bridge';

interface BridgesModalProps {
  open: boolean;
  bridges: readonly Bridge[];
  /** Повідомлення про помилку завантаження мостів (якщо є). */
  errorMessage?: string | null;
  /** Місто, яке відкрити за замовчуванням (наприклад, місто вибраного мосту). */
  initialCity?: BridgeCity;
  onClose: () => void;
  /** Перехід до мосту на карті: закрити модалку, відкрити картку та навести камеру. */
  onShowOnMap: (bridge: Bridge) => void;
}

const SEVERITY_BADGE: Record<BridgeSeverity, string> = {
  open: 'border-emerald-200 bg-emerald-50 text-emerald-700',
  restricted: 'border-amber-200 bg-amber-50 text-amber-800',
  closed: 'border-red-200 bg-red-50 text-red-700',
};

const SEVERITY_DOT: Record<BridgeSeverity, string> = {
  open: 'bg-emerald-500',
  restricted: 'bg-amber-500',
  closed: 'bg-red-500',
};

export default function BridgesModal({
  open,
  bridges,
  errorMessage = null,
  initialCity = 'kyiv',
  onClose,
  onShowOnMap,
}: BridgesModalProps) {
  const [city, setCity] = useState<BridgeCity>(initialCity);
  const [tooltip, setTooltip] = useState<{ text: string } | null>(null);

  useEffect(() => {
    if (!open) return;
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [open, onClose]);

  // Підказка про індикатор автоматично зникає через 3 секунди.
  useEffect(() => {
    if (!open) {
      // eslint-disable-next-line react-hooks/set-state-in-effect -- очищення підказки після закриття модалки
      setTooltip(null);
    }
  }, [open]);

  useEffect(() => {
    if (!tooltip) return;
    const timer = window.setTimeout(() => setTooltip(null), 3000);
    return () => window.clearTimeout(timer);
  }, [tooltip]);

  const cityBridges = useMemo(
    () => bridges.filter((bridge) => bridge.city === city),
    [bridges, city],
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
        aria-labelledby="bridges-modal-title"
        className="flex max-h-[88dvh] w-full max-w-lg flex-col overflow-hidden rounded-2xl border border-slate-200 bg-white shadow-2xl"
      >
        <div className="flex items-start justify-between gap-3 border-b border-slate-200 px-3 py-3.5">
          <div className="min-w-0">
            <h2
              id="bridges-modal-title"
              className="flex items-center gap-1.5 text-base font-extrabold text-slate-900"
            >
              <BridgeIcon className="h-5 w-5 shrink-0 text-sky-600" />
              <span>Мости — доступність переїздів</span>
            </h2>
            <p className="mt-0.5 text-[11px] font-medium text-slate-500">
              Статус руху, транспорту, метро та пішого проходу в реальному часі
            </p>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Закрити список мостів"
            title="Закрити"
            className="flex h-9 w-9 shrink-0 items-center justify-center rounded-full border border-slate-200 bg-white text-slate-500 transition hover:border-slate-300 hover:bg-slate-50 hover:text-slate-800 focus:outline-none focus-visible:ring-2 focus-visible:ring-blue-400"
          >
            <X className="h-4 w-4" aria-hidden="true" />
          </button>
        </div>

        <div
          role="tablist"
          aria-label="Місто"
          className="grid grid-cols-3 gap-1 border-b border-slate-200 bg-slate-50 p-1.5"
        >
          {BRIDGE_CITIES.map((item) => {
            const active = city === item;
            const closedCount = bridges.filter(
              (bridge) => bridge.city === item && isBridgeClosed(bridge),
            ).length;
            return (
              <button
                key={item}
                type="button"
                role="tab"
                aria-selected={active}
                onClick={() => setCity(item)}
                className={`inline-flex items-center justify-center gap-1.5 rounded-xl px-3 py-2 text-xs font-bold transition focus:outline-none focus-visible:ring-2 focus-visible:ring-blue-400 sm:text-sm ${
                  active
                    ? 'bg-white text-slate-900 shadow-sm ring-1 ring-slate-200'
                    : 'text-slate-500 hover:text-slate-800'
                }`}
              >
                {BRIDGE_CITY_LABELS[item]}
                {closedCount > 0 && (
                  <span className="inline-flex min-w-5 items-center justify-center rounded-full bg-red-100 px-1.5 py-0.5 text-[10px] font-extrabold text-red-700">
                    {closedCount}
                  </span>
                )}
              </button>
            );
          })}
        </div>

        <div className="min-h-0 flex-1 overflow-y-auto overscroll-contain px-3 py-3">
          {errorMessage && (
            <p
              role="alert"
              className="mb-3 rounded-xl border border-red-200 bg-red-50 px-3 py-2 text-xs font-semibold text-red-700"
            >
              {errorMessage}
            </p>
          )}
          {cityBridges.length === 0 ? (
            <p className="rounded-xl border border-dashed border-slate-300 bg-slate-50 px-4 py-8 text-center text-sm text-slate-500">
              {errorMessage
                ? 'Дані про мости тимчасово недоступні.'
                : 'Для цього міста ще немає даних про мости.'}
            </p>
          ) : (
            <ul className="space-y-2.5">
              {cityBridges.map((bridge) => {
                const severity = getBridgeSeverity(bridge);
                return (
                  <li
                    key={bridge.id}
                    className="rounded-xl border border-slate-200 bg-white p-3 shadow-sm"
                  >
                    <div className="flex items-start justify-between gap-2">
                      <div className="min-w-0">
                        <p className="flex items-start gap-1.5 text-sm font-extrabold leading-snug text-slate-900">
                          <BridgeIcon className="mt-0.5 h-4 w-4 shrink-0 text-sky-600" />
                          <span className="min-w-0 break-words">{bridge.name}</span>
                        </p>
                        <span
                          className={`mt-1 inline-flex items-center gap-1.5 rounded-full border px-2 py-0.5 text-[10px] font-bold ${SEVERITY_BADGE[severity]}`}
                        >
                          <span
                            className={`h-2 w-2 rounded-full ${SEVERITY_DOT[severity]}`}
                            aria-hidden="true"
                          />
                          {getBridgeSeverityLabel(severity)}
                        </span>
                      </div>
                      <button
                        type="button"
                        onClick={() => {
                          setTooltip(null);
                          onShowOnMap(bridge);
                        }}
                        className="inline-flex shrink-0 items-center gap-1 whitespace-nowrap rounded-lg border border-sky-200 bg-sky-50 px-2.5 py-1.5 text-[11px] font-bold text-sky-700 transition hover:border-sky-300 hover:bg-sky-100 focus:outline-none focus-visible:ring-2 focus-visible:ring-sky-400"
                      >
                        <MapPin className="h-3 w-3" aria-hidden="true" />
                        На карті
                      </button>
                    </div>

                    <ul className="mt-2.5 grid grid-cols-5 gap-1.5">
                      {BRIDGE_INDICATOR_ORDER.map((key) => {
                        const value = getBridgeIndicatorValue(bridge, key);
                        const meta = BRIDGE_INDICATOR_META[key];
                        const isNone = value === 'none';
                        return (
                          <li key={key}>
                            <button
                              type="button"
                              onClick={() =>
                                setTooltip({
                                  text: getBridgeIndicatorTooltip(key, value),
                                })
                              }
                              title={`${meta.label}: ${getBridgeStatusLabel(key, value)}`}
                              aria-label={`${meta.label}: ${getBridgeStatusLabel(key, value)}`}
                              className={`flex w-full flex-col items-center gap-0.5 rounded-lg border px-1 py-1.5 text-center transition hover:border-sky-300 hover:bg-white focus:outline-none focus-visible:ring-2 focus-visible:ring-sky-400 active:scale-95 ${
                                isNone
                                  ? 'border-slate-100 bg-slate-50 opacity-50'
                                  : 'border-slate-200 bg-slate-50/70'
                              }`}
                            >
                              <span className="text-sm leading-none" aria-hidden="true">
                                {meta.icon}
                              </span>
                              <span className="text-xs leading-none" aria-hidden="true">
                                {getBridgeStatusEmoji(key, value)}
                              </span>
                              <span className="sr-only">
                                {meta.label}: {getBridgeStatusLabel(key, value)}
                              </span>
                            </button>
                          </li>
                        );
                      })}
                    </ul>
                  </li>
                );
              })}
            </ul>
          )}
        </div>

        <div className="border-t border-slate-200 bg-slate-50 px-3 py-2.5 text-[11px] leading-relaxed text-slate-500">
          <span aria-hidden="true">🟢</span> Відкрито / курсує ·{' '}
          <span aria-hidden="true">🟡</span> Обмежено ·{' '}
          <span aria-hidden="true">🔴</span> Зачинено / не курсує ·{' '}
          <span aria-hidden="true">➡️⬅️</span> напрямки руху ·{' '}
          <span aria-hidden="true">🚌🚇🚶</span> транспорт, метро, піший прохід.
          Дані Києва оновлюються з каналу @mostykyiv.
        </div>
      </div>

      {tooltip && (
        <div
          role="status"
          aria-live="polite"
          className="pointer-events-none fixed bottom-6 left-1/2 z-[90] w-[calc(100%-2rem)] max-w-sm -translate-x-1/2 rounded-xl bg-slate-900 px-4 py-2.5 text-center text-xs font-semibold leading-snug text-white shadow-2xl ring-1 ring-white/10"
        >
          {tooltip.text}
        </div>
      )}
    </div>
  );
}
