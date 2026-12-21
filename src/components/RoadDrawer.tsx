'use client';

import {
  useEffect,
  useMemo,
  useRef,
  useState,
  type ChangeEvent,
  type FormEvent,
  type KeyboardEvent,
} from 'react';
import {
  AlertCircle,
  CheckCircle2,
  Loader2,
  MapPin,
  MessageSquare,
  RefreshCw,
  Ruler,
  Star,
  ThumbsUp,
  X,
} from 'lucide-react';
import { length } from '@turf/turf';
import { useRoadReports } from '@/hooks/useRoadReports';
import { formatCooldown, getRatingCooldownRemainingMs, markRoadRated } from '@/lib/ratingCooldown';
import { supabaseStatus } from '@/lib/supabase';
import type { SubmitReportResult } from '@/services/ratingsService';
import { formatDistance } from '@/services/routingService';
import {
  MAX_REPORT_COMMENT_LENGTH,
  REPORT_TAGS,
  getRatingColor,
  getRatingLabel,
  type RoadFeature,
  type ReportTag,
} from '@/types/road';

interface RoadDrawerProps {
  road: RoadFeature;
  onClose: () => void;
  onSubmit: (
    roadId: string,
    input: { rating: number; tags: ReportTag[]; comment: string },
  ) => Promise<SubmitReportResult>;
}

const STARS = [1, 2, 3, 4, 5];

const REPORT_DATE_FORMATTER = new Intl.DateTimeFormat('uk-UA', {
  day: 'numeric',
  month: 'short',
  hour: '2-digit',
  minute: '2-digit',
});

function pluralize(count: number, one: string, few: string, many: string): string {
  const mod10 = count % 10;
  const mod100 = count % 100;
  if (mod10 === 1 && mod100 !== 11) return one;
  if (mod10 >= 2 && mod10 <= 4 && (mod100 < 12 || mod100 > 14)) return few;
  return many;
}

function formatReportDate(value: string): string {
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return '';
  return REPORT_DATE_FORMATTER.format(date);
}

/**
 * Картка обраної ділянки: поточний рейтинг, розширена форма відгуку
 * (зірки, теги, коментар) та останні відгуки водіїв із Supabase.
 * На смартфонах виїжджає знизу (Bottom Sheet), на десктопі — панель праворуч.
 */
export default function RoadDrawer({ road, onClose, onSubmit }: RoadDrawerProps) {
  const { properties, geometry } = road;
  const roadId = properties.id;

  const [selectedStars, setSelectedStars] = useState(0);
  const [hoveredStars, setHoveredStars] = useState(0);
  const [selectedTags, setSelectedTags] = useState<ReportTag[]>([]);
  const [comment, setComment] = useState('');
  const [isSubmitting, setIsSubmitting] = useState(false);
  const [submitError, setSubmitError] = useState<string | null>(null);
  const [justSubmitted, setJustSubmitted] = useState(false);
  const [cooldownRemainingMs, setCooldownRemainingMs] = useState(0);

  const {
    reports,
    isLoading: reportsLoading,
    error: reportsError,
    refresh: refreshReports,
    prependReport,
  } = useRoadReports(roadId);

  const resetTimerRef = useRef<number | null>(null);

  useEffect(() => {
    return () => {
      if (resetTimerRef.current !== null) {
        window.clearTimeout(resetTimerRef.current);
      }
    };
  }, []);

  // Обмеження «один відгук на ділянку раз на годину» з localStorage.
  useEffect(() => {
    const updateCooldown = () => {
      setCooldownRemainingMs(getRatingCooldownRemainingMs(roadId));
    };

    updateCooldown();
    const interval = window.setInterval(updateCooldown, 30_000);
    return () => window.clearInterval(interval);
  }, [roadId]);

  const lengthMeters = useMemo(() => {
    try {
      return length({ type: 'Feature', properties: {}, geometry }, { units: 'kilometers' }) * 1000;
    } catch {
      return 0;
    }
  }, [geometry]);

  const ratingColor = getRatingColor(properties.rating);
  const ratingLabel = getRatingLabel(properties.rating);
  const roundedRating = Math.round(properties.rating);
  const previewStars = hoveredStars || selectedStars;
  const ratingsWord = pluralize(properties.ratingsCount, 'оцінка', 'оцінки', 'оцінок');

  const isCooldown = cooldownRemainingMs > 0;
  const isSubmitDisabled =
    selectedStars === 0 || isSubmitting || isCooldown || !supabaseStatus.configured;

  function handleStarPick(star: number): void {
    setSelectedStars(star);
    setJustSubmitted(false);
    setSubmitError(null);
  }

  function handleStarKeyDown(event: KeyboardEvent<HTMLButtonElement>, star: number): void {
    if (event.key === 'ArrowRight' || event.key === 'ArrowUp') {
      event.preventDefault();
      handleStarPick(Math.min(5, star + 1));
    } else if (event.key === 'ArrowLeft' || event.key === 'ArrowDown') {
      event.preventDefault();
      handleStarPick(Math.max(1, star - 1));
    }
  }

  function toggleTag(tag: ReportTag): void {
    setSelectedTags((previous) =>
      previous.includes(tag) ? previous.filter((item) => item !== tag) : [...previous, tag],
    );
    setSubmitError(null);
  }

  function handleCommentChange(event: ChangeEvent<HTMLTextAreaElement>): void {
    setComment(event.target.value.slice(0, MAX_REPORT_COMMENT_LENGTH));
  }

  async function handleSubmit(event: FormEvent<HTMLFormElement>): Promise<void> {
    event.preventDefault();
    if (selectedStars === 0 || isSubmitting) return;

    const remaining = getRatingCooldownRemainingMs(roadId);
    if (remaining > 0) {
      setCooldownRemainingMs(remaining);
      return;
    }

    if (!supabaseStatus.configured) {
      setSubmitError(
        supabaseStatus.message ?? 'Збереження оцінок недоступне: Supabase не налаштовано.',
      );
      return;
    }

    setIsSubmitting(true);
    setSubmitError(null);

    try {
      const result = await onSubmit(roadId, {
        rating: selectedStars,
        tags: selectedTags,
        comment: comment.trim(),
      });

      markRoadRated(roadId);
      setCooldownRemainingMs(getRatingCooldownRemainingMs(roadId));
      setJustSubmitted(true);
      setSelectedStars(0);
      setHoveredStars(0);
      setSelectedTags([]);
      setComment('');

      const insertedReport = result.report;
      if (insertedReport) {
        prependReport(insertedReport);
      } else {
        refreshReports();
      }

      if (resetTimerRef.current !== null) {
        window.clearTimeout(resetTimerRef.current);
      }
      resetTimerRef.current = window.setTimeout(() => {
        setJustSubmitted(false);
        resetTimerRef.current = null;
      }, 6000);
    } catch (error: unknown) {
      setSubmitError(
        error instanceof Error ? error.message : 'Не вдалося надіслати оцінку. Спробуйте ще раз.',
      );
    } finally {
      setIsSubmitting(false);
    }
  }

  return (
    <aside
      role="dialog"
      aria-labelledby="road-drawer-title"
      className="vialy-drawer fixed inset-x-0 bottom-0 z-30 flex max-h-[84dvh] flex-col overflow-hidden rounded-t-3xl border border-slate-200 bg-white shadow-[0_-12px_50px_-12px_rgba(15,23,42,0.35)] md:inset-x-auto md:bottom-5 md:right-5 md:top-5 md:max-h-none md:w-[380px] md:rounded-2xl md:shadow-[0_18px_60px_-12px_rgba(15,23,42,0.35)]"
    >
      <div className="flex justify-center pt-2.5 md:hidden" aria-hidden="true">
        <span className="h-1.5 w-11 rounded-full bg-slate-300" />
      </div>

      <div className="flex items-start justify-between gap-3 px-5 pb-3 pt-3 md:pt-5">
        <div className="min-w-0">
          <div className="flex items-center gap-2">
            <span className="inline-flex items-center rounded-lg bg-slate-900 px-2.5 py-1 text-sm font-extrabold tracking-wide text-white">
              {properties.ref}
            </span>
            <span className="text-[11px] font-semibold uppercase tracking-[0.12em] text-slate-400">
              Ділянка дороги
            </span>
          </div>
          <h2
            id="road-drawer-title"
            className="mt-2 text-lg font-bold leading-snug tracking-tight text-slate-900"
          >
            {properties.name}
          </h2>
        </div>
        <button
          type="button"
          onClick={onClose}
          aria-label="Закрити картку ділянки"
          className="flex h-9 w-9 shrink-0 items-center justify-center rounded-full border border-slate-200 bg-white text-slate-500 transition hover:bg-slate-100 hover:text-slate-800 focus:outline-none focus-visible:ring-2 focus-visible:ring-blue-400"
        >
          <X className="h-4 w-4" aria-hidden="true" />
        </button>
      </div>

      <div className="flex-1 overflow-y-auto px-5 pb-[max(1.5rem,env(safe-area-inset-bottom))]">
        <div
          className="rounded-2xl border p-4"
          style={{ backgroundColor: `${ratingColor}0f`, borderColor: `${ratingColor}33` }}
        >
          <div className="flex flex-wrap items-end justify-between gap-3">
            <div>
              <div className="text-[11px] font-semibold uppercase tracking-[0.12em] text-slate-500">
                Поточний рейтинг
              </div>
              <div className="mt-1 flex items-baseline gap-1.5">
                <span className="text-4xl font-extrabold leading-none tracking-tight text-slate-900">
                  {properties.rating.toFixed(1)}
                </span>
                <span className="text-sm font-medium text-slate-400">/ 5.0</span>
              </div>
            </div>
            <span
              className="inline-flex items-center gap-1.5 rounded-full px-2.5 py-1 text-[11px] font-semibold text-white shadow-sm"
              style={{ backgroundColor: ratingColor }}
            >
              <span className="h-1.5 w-1.5 rounded-full bg-white/90" aria-hidden="true" />
              {ratingLabel}
            </span>
          </div>

          <div className="mt-3 flex items-center gap-2">
            <div className="flex items-center gap-0.5" aria-hidden="true">
              {STARS.map((star) => (
                <Star
                  key={star}
                  className="h-4 w-4"
                  style={{
                    color: ratingColor,
                    fill: star <= roundedRating ? ratingColor : 'transparent',
                  }}
                  strokeWidth={2}
                />
              ))}
            </div>
            <span className="text-xs font-medium text-slate-600">
              {properties.ratingsCount} {ratingsWord}
            </span>
          </div>

          <div className="mt-3 flex flex-wrap items-center gap-x-4 gap-y-1.5 border-t border-slate-900/5 pt-3 text-xs text-slate-600">
            <span className="inline-flex items-center gap-1.5">
              <Ruler className="h-3.5 w-3.5 text-slate-400" aria-hidden="true" />
              {lengthMeters > 0 ? formatDistance(lengthMeters) : 'Довжина невідома'}
            </span>
            <span className="inline-flex min-w-0 items-center gap-1.5">
              <MapPin className="h-3.5 w-3.5 shrink-0 text-slate-400" aria-hidden="true" />
              <span className="truncate">{properties.region}</span>
            </span>
          </div>
        </div>

        {!supabaseStatus.configured && (
          <div
            role="status"
            className="mt-4 rounded-xl border border-amber-200 bg-amber-50 px-3 py-2.5 text-[11px] leading-relaxed text-amber-800"
          >
            <div className="flex items-start gap-2">
              <AlertCircle className="mt-0.5 h-4 w-4 shrink-0" aria-hidden="true" />
              <div>
                <p className="font-semibold">Збереження оцінок вимкнено</p>
                <p className="mt-0.5">
                  {supabaseStatus.message ??
                    'Не налаштовано підключення до Supabase, тому показано демонстраційні дані.'}
                </p>
              </div>
            </div>
          </div>
        )}

        <form onSubmit={handleSubmit} className="mt-5" noValidate>
          <div className="flex flex-wrap items-baseline justify-between gap-x-3 gap-y-1">
            <h3 className="text-sm font-bold text-slate-900">Оцінити ділянку</h3>
            <span className="text-[11px] text-slate-400">1 — жахливо, 5 — ідеально</span>
          </div>

          <div
            role="radiogroup"
            aria-label="Оберіть оцінку від 1 до 5 зірок"
            className="mt-3 flex items-center justify-between gap-1 rounded-xl border border-slate-200 bg-slate-50 px-2.5 py-2"
            onMouseLeave={() => setHoveredStars(0)}
          >
            {STARS.map((star) => {
              const isActive = star <= previewStars;
              const isChecked = selectedStars === star;
              return (
                <button
                  key={star}
                  type="button"
                  role="radio"
                  aria-checked={isChecked}
                  aria-label={`${star} з 5 — ${getRatingLabel(star)}`}
                  onClick={() => handleStarPick(star)}
                  onMouseEnter={() => setHoveredStars(star)}
                  onFocus={() => setHoveredStars(star)}
                  onBlur={() => setHoveredStars(0)}
                  onKeyDown={(event) => handleStarKeyDown(event, star)}
                  disabled={isSubmitting}
                  className={`group flex h-11 w-11 items-center justify-center rounded-xl transition hover:bg-amber-50 focus:outline-none focus-visible:ring-2 focus-visible:ring-amber-400 disabled:cursor-not-allowed ${
                    isChecked ? 'bg-amber-50 ring-1 ring-amber-300' : ''
                  }`}
                >
                  <Star
                    className={`h-7 w-7 transition-transform group-hover:scale-110 ${
                      isActive ? 'text-amber-400' : 'text-slate-300'
                    }`}
                    fill={isActive ? 'currentColor' : 'none'}
                    strokeWidth={1.8}
                    aria-hidden="true"
                  />
                </button>
              );
            })}
          </div>
          <div className="mt-1.5 px-1 text-center text-[11px] font-medium text-slate-500" aria-live="polite">
            {previewStars > 0 ? getRatingLabel(previewStars) : 'Оберіть кількість зірок'}
          </div>

          <fieldset className="mt-4" disabled={isSubmitting}>
            <legend className="text-xs font-semibold text-slate-700">
              Що помітили?{' '}
              <span className="font-normal text-slate-400">(можна вибрати кілька)</span>
            </legend>
            <div className="mt-2 flex flex-wrap gap-1.5">
              {REPORT_TAGS.map((tag) => {
                const isActive = selectedTags.includes(tag);
                return (
                  <button
                    key={tag}
                    type="button"
                    aria-pressed={isActive}
                    onClick={() => toggleTag(tag)}
                    className={`rounded-full border px-2.5 py-1 text-[11px] font-semibold transition focus:outline-none focus-visible:ring-2 focus-visible:ring-blue-400 ${
                      isActive
                        ? 'border-blue-300 bg-blue-50 text-blue-700'
                        : 'border-slate-200 bg-white text-slate-600 hover:border-slate-300 hover:bg-slate-50'
                    }`}
                  >
                    {tag}
                  </button>
                );
              })}
            </div>
          </fieldset>

          <div className="mt-4">
            <div className="flex items-baseline justify-between gap-2">
              <label htmlFor="road-report-comment" className="text-xs font-semibold text-slate-700">
                Коментар <span className="font-normal text-slate-400">(необов’язково)</span>
              </label>
              <span
                className={`text-[10px] font-medium tabular-nums ${
                  comment.length >= MAX_REPORT_COMMENT_LENGTH ? 'text-amber-600' : 'text-slate-400'
                }`}
              >
                {comment.length}/{MAX_REPORT_COMMENT_LENGTH}
              </span>
            </div>
            <textarea
              id="road-report-comment"
              value={comment}
              onChange={handleCommentChange}
              maxLength={MAX_REPORT_COMMENT_LENGTH}
              rows={3}
              disabled={isSubmitting}
              placeholder="Коротко опишіть стан дороги…"
              className="mt-1.5 w-full resize-none rounded-xl border border-slate-200 bg-white px-3 py-2 text-sm text-slate-900 outline-none transition placeholder:text-slate-400 focus:border-blue-500 focus:ring-2 focus:ring-blue-100 disabled:bg-slate-50 disabled:text-slate-400"
            />
          </div>

          {isCooldown && (
            <p className="mt-3 rounded-lg border border-slate-200 bg-slate-50 px-3 py-2 text-[11px] font-medium leading-relaxed text-slate-600">
              Ви вже оцінювали цю ділянку. Наступна оцінка буде доступна через{' '}
              <span className="font-bold text-slate-800">{formatCooldown(cooldownRemainingMs)}</span>.
            </p>
          )}

          <button
            type="submit"
            disabled={isSubmitDisabled}
            className="mt-3 inline-flex w-full items-center justify-center gap-2 rounded-xl bg-blue-600 px-4 py-3 text-sm font-semibold text-white shadow-lg shadow-blue-600/20 transition hover:bg-blue-700 focus:outline-none focus-visible:ring-2 focus-visible:ring-blue-400 focus-visible:ring-offset-2 active:scale-[0.99] disabled:cursor-not-allowed disabled:bg-slate-200 disabled:text-slate-400 disabled:shadow-none"
          >
            {isSubmitting ? (
              <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" />
            ) : (
              <ThumbsUp className="h-4 w-4" aria-hidden="true" />
            )}
            {isSubmitting ? 'Надсилаємо…' : 'Надіслати'}
          </button>

          <div aria-live="polite">
            {justSubmitted && (
              <p
                role="status"
                className="mt-3 flex items-start gap-2 rounded-xl border border-emerald-200 bg-emerald-50 px-3 py-2.5 text-xs font-medium text-emerald-700"
              >
                <CheckCircle2 className="mt-0.5 h-4 w-4 shrink-0" aria-hidden="true" />
                <span>Дякуємо! Вашу оцінку збережено, рейтинг ділянки оновлено.</span>
              </p>
            )}
            {submitError && (
              <p
                role="alert"
                className="mt-3 flex items-start gap-2 rounded-xl border border-red-200 bg-red-50 px-3 py-2.5 text-xs font-medium leading-relaxed text-red-700"
              >
                <AlertCircle className="mt-0.5 h-4 w-4 shrink-0" aria-hidden="true" />
                <span>{submitError}</span>
              </p>
            )}
          </div>

          <p className="mt-3 text-[11px] leading-relaxed text-slate-400">
            Оцінка одразу перераховує середній рейтинг і змінює колір траси на карті.
          </p>
        </form>

        <section
          aria-labelledby="recent-reports-title"
          className="mt-6 border-t border-slate-200 pt-4"
        >
          <div className="flex items-center justify-between gap-2">
            <h3
              id="recent-reports-title"
              className="inline-flex items-center gap-1.5 text-sm font-bold text-slate-900"
            >
              <MessageSquare className="h-4 w-4 text-slate-400" aria-hidden="true" />
              Останні відгуки водіїв
            </h3>
            {supabaseStatus.configured && (
              <button
                type="button"
                onClick={refreshReports}
                disabled={reportsLoading}
                aria-label="Оновити останні відгуки"
                className="flex h-7 w-7 items-center justify-center rounded-full border border-slate-200 bg-white text-slate-400 transition hover:bg-slate-50 hover:text-slate-600 disabled:cursor-not-allowed disabled:opacity-50"
              >
                <RefreshCw
                  className={`h-3.5 w-3.5 ${reportsLoading ? 'animate-spin' : ''}`}
                  aria-hidden="true"
                />
              </button>
            )}
          </div>

          {!supabaseStatus.configured ? (
            <p className="mt-2 text-xs leading-relaxed text-slate-500">
              Відгуки з бази недоступні, доки не налаштовано Supabase.
            </p>
          ) : reportsLoading ? (
            <div className="mt-3 flex items-center gap-2 text-xs text-slate-500" role="status">
              <Loader2 className="h-3.5 w-3.5 animate-spin text-blue-600" aria-hidden="true" />
              Завантажуємо відгуки…
            </div>
          ) : reportsError ? (
            <div className="mt-3 rounded-xl border border-red-200 bg-red-50 px-3 py-2.5 text-xs text-red-700">
              <p className="flex items-start gap-2">
                <AlertCircle className="mt-0.5 h-4 w-4 shrink-0" aria-hidden="true" />
                <span>{reportsError}</span>
              </p>
              <button
                type="button"
                onClick={refreshReports}
                className="mt-2 inline-flex items-center gap-1.5 rounded-lg bg-white px-2 py-1 text-[11px] font-semibold text-red-700 ring-1 ring-red-200 transition hover:bg-red-100"
              >
                <RefreshCw className="h-3 w-3" aria-hidden="true" />
                Спробувати ще раз
              </button>
            </div>
          ) : reports.length === 0 ? (
            <p className="mt-2 text-xs leading-relaxed text-slate-500">
              Ще немає відгуків. Будьте першим водієм, хто оцінить цю ділянку.
            </p>
          ) : (
            <ul className="mt-3 space-y-2">
              {reports.map((report) => (
                <li
                  key={report.id}
                  className="rounded-xl border border-slate-200 bg-slate-50/70 p-3"
                >
                  <div className="flex items-center justify-between gap-2">
                    <div
                      className="flex items-center gap-0.5"
                      aria-label={`Оцінка ${report.rating} з 5`}
                    >
                      {STARS.map((star) => (
                        <Star
                          key={star}
                          className={`h-3 w-3 ${
                            star <= Math.round(report.rating)
                              ? 'text-amber-400'
                              : 'text-slate-300'
                          }`}
                          fill={star <= Math.round(report.rating) ? 'currentColor' : 'none'}
                          strokeWidth={1.8}
                          aria-hidden="true"
                        />
                      ))}
                    </div>
                    <time className="text-[10px] text-slate-400" dateTime={report.createdAt}>
                      {formatReportDate(report.createdAt)}
                    </time>
                  </div>

                  {report.tags.length > 0 && (
                    <div className="mt-1.5 flex flex-wrap gap-1">
                      {report.tags.map((tag) => (
                        <span
                          key={tag}
                          className="rounded-full bg-white px-2 py-0.5 text-[10px] font-medium text-slate-600 ring-1 ring-slate-200"
                        >
                          {tag}
                        </span>
                      ))}
                    </div>
                  )}

                  {report.comment ? (
                    <p className="mt-1.5 text-xs leading-relaxed text-slate-700">
                      {report.comment}
                    </p>
                  ) : (
                    <p className="mt-1.5 text-[11px] italic text-slate-400">Без коментаря</p>
                  )}
                </li>
              ))}
            </ul>
          )}
        </section>
      </div>
    </aside>
  );
}
