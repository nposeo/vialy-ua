'use client';

import { useEffect, useRef, useState, type FormEvent } from 'react';
import { AlertTriangle, CheckCircle2, Loader2, Send, X } from 'lucide-react';
import BridgeIcon from '@/components/BridgeIcon';
import { reportBridgeChange } from '@/services/bridgesService';
import {
  BRIDGE_CITY_LABELS,
  BRIDGE_INDICATOR_META,
  BRIDGE_INDICATOR_ORDER,
  formatClosedBridgesRouteWarning,
  getBridgeIndicatorTooltip,
  getBridgeIndicatorValue,
  getBridgeSeverity,
  getBridgeSeverityLabel,
  getBridgeStatusEmoji,
  getBridgeStatusLabel,
  type Bridge,
  type BridgeIndicatorKey,
  type BridgeSeverity,
  type BridgeStatus,
} from '@/types/bridge';
import { MAX_BRIDGE_COMMENT_LENGTH } from '@/lib/bridges';

interface BridgeDrawerProps {
  bridge: Bridge;
  deviceId: string | null;
  onClose: () => void;
  /** Викликається після успішного оновлення стану мосту. */
  onUpdated?: (bridge: Bridge) => void;
}

const UPDATED_AT_FORMATTER = new Intl.DateTimeFormat('uk-UA', {
  day: 'numeric',
  month: 'short',
  hour: '2-digit',
  minute: '2-digit',
});

function formatUpdatedAt(value: string): string {
  if (!value) return '—';
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return '—';
  return UPDATED_AT_FORMATTER.format(date);
}

const SEVERITY_STYLES: Record<BridgeSeverity, { badge: string; dot: string }> = {
  open: {
    badge: 'border-emerald-200 bg-emerald-50 text-emerald-800',
    dot: 'bg-emerald-500',
  },
  restricted: {
    badge: 'border-amber-200 bg-amber-50 text-amber-800',
    dot: 'bg-amber-500',
  },
  closed: {
    badge: 'border-red-200 bg-red-50 text-red-700',
    dot: 'bg-red-500',
  },
};

export default function BridgeDrawer({
  bridge,
  deviceId,
  onClose,
  onUpdated,
}: BridgeDrawerProps) {
  const [reportOpen, setReportOpen] = useState(false);
  const [selectedIndicator, setSelectedIndicator] = useState<BridgeIndicatorKey>('right_bank');
  const [selectedStatus, setSelectedStatus] = useState<BridgeStatus>('closed');
  const [comment, setComment] = useState('');
  const [websiteUrl, setWebsiteUrl] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [success, setSuccess] = useState<string | null>(null);
  const [tooltip, setTooltip] = useState<{ text: string } | null>(null);
  const formOpenedAtRef = useRef<number>(0);

  // Фіксуємо час відкриття форми репорту для перевірки time-to-submit на сервері.
  useEffect(() => {
    if (reportOpen) formOpenedAtRef.current = Date.now();
  }, [reportOpen]);

  // Підказка про індикатор автоматично зникає через 3 секунди.
  useEffect(() => {
    if (!tooltip) return;
    const timer = window.setTimeout(() => setTooltip(null), 3000);
    return () => window.clearTimeout(timer);
  }, [tooltip]);

  const severity = getBridgeSeverity(bridge);
  const styles = SEVERITY_STYLES[severity];
  const warning = formatClosedBridgesRouteWarning(
    severity === 'closed' ? [{ id: bridge.id, name: bridge.name }] : [],
  );
  const meta = BRIDGE_INDICATOR_META[selectedIndicator];
  const statusOptions = meta.options.filter((option) => option.value !== 'none');

  const openReport = (indicator: BridgeIndicatorKey) => {
    setSelectedIndicator(indicator);
    setSelectedStatus('closed');
    setError(null);
    setSuccess(null);
    setReportOpen(true);
  };

  const handleIndicatorSelect = (indicator: BridgeIndicatorKey) => {
    const indicatorValue = getBridgeIndicatorValue(bridge, indicator);
    setTooltip({ text: getBridgeIndicatorTooltip(indicator, indicatorValue) });
    if (reportOpen && selectedIndicator === indicator) {
      setReportOpen(false);
      return;
    }
    openReport(indicator);
  };

  const handleSubmit = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (submitting) return;

    setSubmitting(true);
    setError(null);
    setSuccess(null);

    try {
      const updated = await reportBridgeChange({
        bridgeId: bridge.id,
        indicator: selectedIndicator,
        status: selectedStatus,
        comment: comment.trim(),
        deviceId,
        formOpenedAt: formOpenedAtRef.current,
        websiteUrl,
      });
      onUpdated?.(updated);
      setSuccess('Дякуємо! Стан мосту оновлено.');
      setComment('');
      setReportOpen(false);
    } catch (cause) {
      setError(
        cause instanceof Error
          ? cause.message
          : 'Не вдалося надіслати повідомлення. Спробуйте ще раз.',
      );
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <aside
      role="dialog"
      aria-label={`Стан мосту: ${bridge.name}`}
      className="vialy-drawer fixed inset-x-0 bottom-0 z-30 flex max-h-[75vh] w-full max-w-full flex-col overflow-hidden rounded-t-3xl border border-slate-200 bg-white shadow-[0_-12px_50px_-12px_rgba(15,23,42,0.35)] md:inset-x-auto md:bottom-5 md:right-5 md:top-5 md:max-h-none md:w-[380px] md:rounded-2xl md:shadow-[0_18px_60px_-12px_rgba(15,23,42,0.35)]"
    >
      <div className="flex items-start justify-between gap-2.5 border-b border-slate-200 px-3 pb-3 pt-3.5">
        <div className="min-w-0 flex-1">
          <span className="inline-flex max-w-full items-center gap-1.5 rounded-full border border-sky-200 bg-sky-50 px-2 py-0.5 text-[10px] font-bold uppercase tracking-[0.12em] text-sky-700">
            <BridgeIcon className="h-3.5 w-3.5 shrink-0" />
            <span className="truncate">Моніторинг мостів</span>
          </span>
          <h2 className="mt-1.5 break-words text-base font-extrabold leading-tight text-slate-900">
            {bridge.name}
          </h2>
          <div className="mt-1.5 flex flex-wrap items-center gap-1.5">
            <span
              className={`inline-flex items-center gap-1.5 rounded-full border px-2.5 py-0.5 text-[11px] font-bold ${styles.badge}`}
            >
              <span className={`h-2 w-2 rounded-full ${styles.dot}`} aria-hidden="true" />
              {getBridgeSeverityLabel(severity)}
            </span>
            <span className="text-[11px] font-medium text-slate-500">
              {BRIDGE_CITY_LABELS[bridge.city]}
            </span>
          </div>
        </div>
        <button
          type="button"
          onClick={onClose}
          aria-label="Закрити картку мосту"
          title="Закрити"
          className="flex h-9 w-9 shrink-0 items-center justify-center rounded-full border border-slate-200 bg-white text-slate-500 transition hover:border-slate-300 hover:bg-slate-50 hover:text-slate-800 focus:outline-none focus-visible:ring-2 focus-visible:ring-blue-400"
        >
          <X className="h-4 w-4" aria-hidden="true" />
        </button>
      </div>

      <div className="min-h-0 flex-1 overflow-y-auto overscroll-contain px-3 py-3">
        {warning && (
          <div
            role="alert"
            className="mb-3 rounded-xl border border-red-200 bg-red-50 px-3 py-2 text-xs font-bold leading-snug text-red-700"
          >
            {warning}
          </div>
        )}

        <p className="text-[11px] font-semibold uppercase tracking-[0.12em] text-slate-400">
          Індикатори стану
        </p>
        <ul className="mt-2 space-y-2">
          {BRIDGE_INDICATOR_ORDER.map((key) => {
            const value = getBridgeIndicatorValue(bridge, key);
            const indicatorMeta = BRIDGE_INDICATOR_META[key];
            const isSelectedForReport = reportOpen && selectedIndicator === key;
            const tone =
              value === 'open'
                ? 'border-emerald-200 bg-emerald-50/70'
                : value === 'restricted'
                  ? 'border-amber-200 bg-amber-50/70'
                  : value === 'closed'
                    ? 'border-red-200 bg-red-50/70'
                    : 'border-slate-200 bg-slate-50';
            return (
              <li key={key}>
                <button
                  type="button"
                  onClick={() => handleIndicatorSelect(key)}
                  aria-pressed={isSelectedForReport}
                  title="Натисніть, щоб повідомити про зміну цього індикатора"
                  className={`flex w-full items-center justify-between gap-1.5 rounded-xl border px-2.5 py-2 text-left transition focus:outline-none focus-visible:ring-2 focus-visible:ring-sky-400 ${tone} ${
                    isSelectedForReport
                      ? 'ring-2 ring-sky-400 ring-offset-1'
                      : 'hover:border-sky-300 hover:bg-white'
                  }`}
                >
                  <span className="flex min-w-0 flex-1 items-center gap-1.5">
                    <span className="shrink-0 text-sm leading-none" aria-hidden="true">
                      {indicatorMeta.icon}
                    </span>
                    <span className="min-w-0 flex-1 truncate text-xs font-bold text-slate-800">
                      {indicatorMeta.label}
                    </span>
                  </span>
                  <span className="inline-flex shrink-0 items-center gap-1 whitespace-nowrap text-xs font-bold text-slate-800">
                    <span aria-hidden="true">{getBridgeStatusEmoji(key, value)}</span>
                    <span>{getBridgeStatusLabel(key, value)}</span>
                  </span>
                </button>
              </li>
            );
          })}
        </ul>

        {reportOpen && (
          <form
            onSubmit={handleSubmit}
            className="mt-3 rounded-xl border border-sky-200 bg-sky-50/60 p-3"
            noValidate
          >
            <p className="text-xs font-extrabold text-slate-900">
              Повідомити про зміну: {meta.icon} {meta.label}
            </p>

            <div
              role="group"
              aria-label="Новий стан індикатора"
              className="mt-2 grid grid-cols-3 gap-1.5"
            >
              {statusOptions.map((option) => {
                const active = selectedStatus === option.value;
                return (
                  <button
                    key={option.value}
                    type="button"
                    aria-pressed={active}
                    onClick={() => setSelectedStatus(option.value as BridgeStatus)}
                    disabled={submitting}
                    className={`flex flex-col items-center justify-center gap-0.5 rounded-lg border px-1.5 py-2 text-[11px] font-bold transition focus:outline-none focus-visible:ring-2 focus-visible:ring-sky-400 disabled:cursor-not-allowed disabled:opacity-60 ${
                      active
                        ? 'border-sky-500 bg-white text-slate-900 shadow-sm'
                        : 'border-slate-200 bg-white/70 text-slate-600 hover:border-sky-300 hover:text-slate-900'
                    }`}
                  >
                    <span aria-hidden="true">{option.emoji}</span>
                    <span>{option.label}</span>
                  </button>
                );
              })}
            </div>

            <label
              htmlFor="bridge-report-comment"
              className="mt-2.5 block text-[11px] font-bold uppercase tracking-wider text-slate-500"
            >
              Коментар (необов’язково)
            </label>
            <textarea
              id="bridge-report-comment"
              value={comment}
              onChange={(event) => setComment(event.target.value)}
              maxLength={MAX_BRIDGE_COMMENT_LENGTH}
              rows={2}
              placeholder="Напр. «Перекрито через ремонт»"
              className="mt-1 w-full resize-none rounded-lg border border-slate-200 bg-white px-2.5 py-2 text-xs text-slate-800 placeholder:text-slate-400 focus:border-sky-400 focus:outline-none focus:ring-2 focus:ring-sky-200"
            />

            <div className="hidden" aria-hidden="true">
              <label htmlFor="bridge-report-website">Website</label>
              <input
                id="bridge-report-website"
                type="text"
                tabIndex={-1}
                autoComplete="off"
                value={websiteUrl}
                onChange={(event) => setWebsiteUrl(event.target.value)}
              />
            </div>

            <div className="mt-2.5 flex gap-2">
              <button
                type="submit"
                disabled={submitting}
                className="inline-flex flex-1 items-center justify-center gap-1.5 rounded-lg bg-sky-600 px-3 py-2 text-xs font-bold text-white transition hover:bg-sky-700 focus:outline-none focus-visible:ring-2 focus-visible:ring-sky-300 disabled:cursor-not-allowed disabled:opacity-60"
              >
                {submitting ? (
                  <Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden="true" />
                ) : (
                  <Send className="h-3.5 w-3.5" aria-hidden="true" />
                )}
                {submitting ? 'Надсилаємо…' : 'Надіслати'}
              </button>
              <button
                type="button"
                onClick={() => setReportOpen(false)}
                disabled={submitting}
                className="rounded-lg border border-slate-200 bg-white px-3 py-2 text-xs font-bold text-slate-600 transition hover:bg-slate-50 focus:outline-none focus-visible:ring-2 focus-visible:ring-slate-300 disabled:cursor-not-allowed disabled:opacity-60"
              >
                Скасувати
              </button>
            </div>
          </form>
        )}

        {error && (
          <p
            role="alert"
            className="mt-3 flex items-start gap-1.5 rounded-xl border border-red-200 bg-red-50 px-3 py-2 text-xs font-semibold text-red-700"
          >
            <AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0" aria-hidden="true" />
            <span>{error}</span>
          </p>
        )}

        {success && (
          <p
            role="status"
            className="mt-3 flex items-start gap-1.5 rounded-xl border border-emerald-200 bg-emerald-50 px-3 py-2 text-xs font-semibold text-emerald-700"
          >
            <CheckCircle2 className="mt-0.5 h-3.5 w-3.5 shrink-0" aria-hidden="true" />
            <span>{success}</span>
          </p>
        )}

        <div className="mt-3 rounded-xl border border-slate-200 bg-slate-50 px-3 py-2.5">
          <p className="text-[11px] font-bold uppercase tracking-wider text-slate-400">
            Причина / коментар
          </p>
          <p className="mt-1 whitespace-pre-wrap break-words text-xs leading-relaxed text-slate-700">
            {bridge.comment ? (
              bridge.comment
            ) : (
              <span className="italic text-slate-400">Причину не вказано</span>
            )}
          </p>
          <p className="mt-2 text-[11px] text-slate-500">
            Оновлено: <span className="font-semibold text-slate-700">{formatUpdatedAt(bridge.updatedAt)}</span>
            {bridge.sourceName ? (
              <>
                {' · '}
                <span className="font-semibold text-slate-700">{bridge.sourceName}</span>
              </>
            ) : null}
          </p>
        </div>
      </div>

      {tooltip && (
        <div
          role="status"
          aria-live="polite"
          className="pointer-events-none fixed left-1/2 top-20 z-[90] w-[calc(100%-2rem)] max-w-sm -translate-x-1/2 rounded-xl bg-slate-900 px-4 py-2.5 text-center text-xs font-semibold leading-snug text-white shadow-2xl ring-1 ring-white/10"
        >
          {tooltip.text}
        </div>
      )}

      <div className="border-t border-slate-200 px-3 pt-3 pb-safe">
        <button
          type="button"
          onClick={() => {
            if (reportOpen) {
              setReportOpen(false);
            } else {
              openReport('right_bank');
            }
          }}
          disabled={submitting}
          className="inline-flex h-11 w-full items-center justify-center gap-2 rounded-xl bg-linear-to-r from-sky-600 to-blue-600 px-4 text-sm font-bold text-white shadow-[0_12px_28px_-12px_rgba(37,99,235,0.75)] transition hover:from-sky-700 hover:to-blue-700 focus:outline-none focus-visible:ring-2 focus-visible:ring-sky-300 disabled:cursor-not-allowed disabled:opacity-60"
        >
          <span aria-hidden="true">📣</span>
          {reportOpen ? 'Закрити форму' : 'Повідомити про зміну'}
        </button>
      </div>
    </aside>
  );
}
