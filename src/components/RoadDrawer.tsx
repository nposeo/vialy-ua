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
  Bell,
  CheckCircle2,
  Loader2,
  MapPin,
  MessageSquare,
  PartyPopper,
  RefreshCw,
  Ruler,
  Share2,
  Star,
  ThumbsUp,
  Trophy,
  X,
} from 'lucide-react';
import { length } from '@turf/turf';
import { useRoadReports } from '@/hooks/useRoadReports';
import { formatCooldown, getRatingCooldownRemainingMs, markRoadRated } from '@/lib/ratingCooldown';
import { supabaseStatus } from '@/lib/supabase';
import {
  TELEGRAM_SUBSCRIBE_BUTTON_LABEL,
  buildTelegramSubscriptionUrl,
} from '@/lib/telegram';
import {
  DEFAULT_NICKNAME,
  NICKNAME_MAX_LENGTH,
  getDriverRank,
  getHelpfulVotedIds,
  markHelpfulVoted,
  markReportHelpful,
  validateNickname,
} from '@/services/gamificationService';
import { flagRoadReport, type SubmitReportResult } from '@/services/ratingsService';
import { formatDistance } from '@/services/routingService';
import { getFlaggedReportIds } from '@/utils/moderation';
import { validateCommentSpam } from '@/utils/spamFilter';
import type { DriverProfile } from '@/types/gamification';
import {
  MAX_REPORT_COMMENT_LENGTH,
  REPORT_TAGS,
  getRatingColor,
  getRatingLabel,
  type RoadFeature,
  type RoadReport,
  type ReportTag,
} from '@/types/road';

interface RoadDrawerProps {
  road: RoadFeature;
  /** Поточний анонімний профіль водія (null, поки не завантажено або в демо-режимі). */
  profile: DriverProfile | null;
  /** Анонімний UUID пристрою для голосів «Актуально». */
  deviceId: string | null;
  onClose: () => void;
  onSubmit: (
    roadId: string,
    input: {
      rating: number;
      tags: ReportTag[];
      comment: string;
      formOpenedAt: number;
      websiteUrl?: string;
    },
  ) => Promise<SubmitReportResult>;
  /** Зберігає позивний водія для таблиці лідерів. */
  onSaveNickname: (nickname: string) => Promise<DriverProfile>;
  /** Відкриває модальне вікно «Топ водіїв тижня». */
  onOpenLeaderboard?: () => void;
}

interface LastAward {
  pointsAwarded: number;
  isPioneer: boolean;
  totalPoints: number;
  rankLabel: string;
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
 * Синхронно копіює текст через прихований textarea. Викликається одразу в
 * обробнику кліку, доки діє жест користувача — це працює навіть там, де
 * асинхронний Clipboard API відхиляє запит.
 */
function copyTextareaSync(value: string): boolean {
  try {
    const textarea = document.createElement('textarea');
    textarea.value = value;
    textarea.setAttribute('readonly', '');
    textarea.style.position = 'fixed';
    textarea.style.top = '0';
    textarea.style.left = '0';
    textarea.style.opacity = '0';
    textarea.style.pointerEvents = 'none';
    document.body.appendChild(textarea);
    textarea.focus();
    textarea.select();
    textarea.setSelectionRange(0, value.length);
    const copied = document.execCommand('copy');
    document.body.removeChild(textarea);
    return copied;
  } catch {
    return false;
  }
}

/** Копіює текст у буфер: спершу синхронний спосіб, потім Clipboard API. */
async function copyTextToClipboard(value: string): Promise<boolean> {
  if (copyTextareaSync(value)) return true;

  try {
    if (navigator.clipboard?.writeText) {
      await navigator.clipboard.writeText(value);
      return true;
    }
  } catch {
    // Доступ до Clipboard API заборонено браузером або вбудованим webview.
  }

  return false;
}

/**
 * Картка обраної ділянки: поточний рейтинг, розширена форма відгуку
 * (зірки, теги, коментар) та останні відгуки водіїв із Supabase.
 * На смартфонах виїжджає знизу (Bottom Sheet), на десктопі — панель праворуч.
 */
export default function RoadDrawer({
  road,
  profile,
  deviceId,
  onClose,
  onSubmit,
  onSaveNickname,
  onOpenLeaderboard,
}: RoadDrawerProps) {
  const { properties, geometry } = road;
  const roadId = properties.id;
  const profileNickname = profile?.nickname ?? null;

  const [selectedStars, setSelectedStars] = useState(0);
  const [hoveredStars, setHoveredStars] = useState(0);
  const [selectedTags, setSelectedTags] = useState<ReportTag[]>([]);
  const [comment, setComment] = useState('');
  const [websiteUrl, setWebsiteUrl] = useState('');
  const [isSubmitting, setIsSubmitting] = useState(false);
  const [submitError, setSubmitError] = useState<string | null>(null);
  const [justSubmitted, setJustSubmitted] = useState(false);
  const [cooldownRemainingMs, setCooldownRemainingMs] = useState(0);
  const formOpenedAtRef = useRef<number>(0);

  // Фіксуємо час відкриття форми для перевірки time-to-submit на сервері.
  useEffect(() => {
    formOpenedAtRef.current = Date.now();
  }, [roadId]);

  // Гейміфікація: нагорода за відгук, позивний і голоси «Актуально».
  const [lastAward, setLastAward] = useState<LastAward | null>(null);
  // null — показуємо збережений позивний із профілю; рядок — чернетка користувача.
  const [nicknameDraft, setNicknameDraft] = useState<string | null>(null);
  const [nicknameSaving, setNicknameSaving] = useState(false);
  const [nicknameError, setNicknameError] = useState<string | null>(null);
  const [nicknameSaved, setNicknameSaved] = useState(false);
  const [votedIds, setVotedIds] = useState<ReadonlySet<number>>(() =>
    typeof window === 'undefined' ? new Set<number>() : new Set(getHelpfulVotedIds()),
  );
  const [votingReportId, setVotingReportId] = useState<number | null>(null);
  const [helpfulError, setHelpfulError] = useState<string | null>(null);
  const [flaggedReportIds, setFlaggedReportIds] = useState<ReadonlySet<number>>(() =>
    typeof window === 'undefined' ? new Set<number>() : new Set(getFlaggedReportIds()),
  );
  const [flaggingReportId, setFlaggingReportId] = useState<number | null>(null);
  const [flagError, setFlagError] = useState<string | null>(null);
  const [shareFeedback, setShareFeedback] = useState<
    | { kind: 'success'; message: string }
    | { kind: 'manual'; message: string; url: string }
    | null
  >(null);
  const awardRef = useRef<HTMLDivElement | null>(null);
  const shareInputRef = useRef<HTMLInputElement | null>(null);
  const shareTimerRef = useRef<number | null>(null);

  const savedNickname =
    profileNickname && profileNickname !== DEFAULT_NICKNAME ? profileNickname : '';
  const nicknameInput = nicknameDraft ?? savedNickname;

  const {
    reports,
    isLoading: reportsLoading,
    error: reportsError,
    refresh: refreshReports,
    prependReport,
    applyHelpfulVotes,
    removeReport,
  } = useRoadReports(roadId);

  const resetTimerRef = useRef<number | null>(null);

  useEffect(() => {
    return () => {
      if (resetTimerRef.current !== null) {
        window.clearTimeout(resetTimerRef.current);
      }
      if (shareTimerRef.current !== null) {
        window.clearTimeout(shareTimerRef.current);
      }
    };
  }, []);

  // Якщо браузер заблокував буфер обміну, одразу виділяємо посилання в полі,
  // щоб його можна було скопіювати вручну (Ctrl+C / «Копіювати»).
  useEffect(() => {
    if (shareFeedback?.kind !== 'manual') return;
    const input = shareInputRef.current;
    if (!input) return;
    input.focus();
    input.select();
  }, [shareFeedback]);

  // Показуємо плашку з нагородою в полі зору після успішної відправки.
  useEffect(() => {
    if (!lastAward) return;
    awardRef.current?.scrollIntoView({ block: 'nearest', behavior: 'smooth' });
  }, [lastAward]);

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
    setLastAward(null);
    setNicknameSaved(false);
    setNicknameError(null);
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

    const spamCheck = validateCommentSpam(comment, MAX_REPORT_COMMENT_LENGTH);
    if (!spamCheck.ok) {
      setSubmitError(spamCheck.error ?? 'Коментар містить заборонений вміст.');
      return;
    }

    setIsSubmitting(true);
    setSubmitError(null);

    try {
      const result = await onSubmit(roadId, {
        rating: selectedStars,
        tags: selectedTags,
        comment: comment.trim(),
        formOpenedAt: formOpenedAtRef.current,
        websiteUrl,
      });

      markRoadRated(roadId);
      formOpenedAtRef.current = Date.now();
      setCooldownRemainingMs(getRatingCooldownRemainingMs(roadId));
      setJustSubmitted(true);
      setSelectedStars(0);
      setHoveredStars(0);
      setSelectedTags([]);
      setComment('');
      setWebsiteUrl('');
      setNicknameSaved(false);
      setNicknameError(null);
      setLastAward({
        pointsAwarded: result.pointsAwarded,
        isPioneer: result.isPioneer,
        totalPoints: result.driver?.points ?? profile?.points ?? 0,
        rankLabel: getDriverRank(result.driver?.reportsCount ?? profile?.reportsCount ?? 0).label,
      });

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

  async function handleNicknameSubmit(event: FormEvent<HTMLFormElement>): Promise<void> {
    event.preventDefault();
    if (nicknameSaving) return;

    const validation = validateNickname(nicknameInput);
    if (!validation.ok) {
      setNicknameError(validation.error);
      setNicknameSaved(false);
      return;
    }

    setNicknameSaving(true);
    setNicknameError(null);
    setNicknameSaved(false);

    try {
      const updated = await onSaveNickname(validation.value);
      setNicknameDraft(updated.nickname);
      setNicknameSaved(true);
      // Підтягуємо свіжі відгуки, щоб у списку одразу оновився позивний автора.
      refreshReports();
    } catch (error: unknown) {
      setNicknameError(
        error instanceof Error ? error.message : 'Не вдалося зберегти позивний. Спробуйте ще раз.',
      );
    } finally {
      setNicknameSaving(false);
    }
  }

  function scheduleShareReset(): void {
    if (shareTimerRef.current !== null) {
      window.clearTimeout(shareTimerRef.current);
    }
    shareTimerRef.current = window.setTimeout(() => {
      setShareFeedback(null);
      shareTimerRef.current = null;
    }, 4000);
  }

  async function handleShare(): Promise<void> {
    const shareUrl = `${window.location.origin}/?road=${encodeURIComponent(roadId)}`;
    const title = `Стан траси ${properties.ref} (${properties.name}) | Vialy UA`;
    const text = `Оцінка ${properties.rating.toFixed(1)}/5 — ${properties.name}`;

    setShareFeedback(null);

    // navigator.share залишаємо для смартфонів і планшетів; на десктопі
    // надійніше одразу копіювати посилання в буфер обміну.
    const isMobileDevice =
      window.matchMedia('(pointer: coarse)').matches ||
      /Android|iPhone|iPad|iPod/i.test(navigator.userAgent);

    if (isMobileDevice && typeof navigator.share === 'function') {
      try {
        await navigator.share({ title, text, url: shareUrl });
        setShareFeedback({ kind: 'success', message: 'Посилання на ділянку надіслано!' });
        scheduleShareReset();
        return;
      } catch (error: unknown) {
        // Користувач закрив системне вікно «Поділитися» — нічого не показуємо.
        if (error instanceof DOMException && error.name === 'AbortError') return;
        // Інша помилка — пробуємо скопіювати посилання.
      }
    }

    const copied = await copyTextToClipboard(shareUrl);
    if (copied) {
      setShareFeedback({ kind: 'success', message: 'Посилання на ділянку скопійовано!' });
      scheduleShareReset();
      return;
    }

    // Буфер обміну недоступний (наприклад, у вбудованому webview) —
    // показуємо поле з уже виділеним посиланням для ручного копіювання.
    if (shareTimerRef.current !== null) {
      window.clearTimeout(shareTimerRef.current);
      shareTimerRef.current = null;
    }
    setShareFeedback({
      kind: 'manual',
      message: 'Браузер обмежив доступ до буфера обміну. Скопіюйте посилання вручну:',
      url: shareUrl,
    });
  }

  async function handleHelpfulVote(report: RoadReport): Promise<void> {
    if (!deviceId || !supabaseStatus.configured || votingReportId !== null) return;
    if (votedIds.has(report.id)) return;
    if (report.deviceId && report.deviceId === deviceId) return;

    setVotingReportId(report.id);
    setHelpfulError(null);

    try {
      const result = await markReportHelpful(report.id, deviceId);
      markHelpfulVoted(report.id);
      setVotedIds((previous) => {
        const next = new Set(previous);
        next.add(report.id);
        return next;
      });
      applyHelpfulVotes(report.id, result.helpfulVotes);
    } catch (error: unknown) {
      setHelpfulError(
        error instanceof Error
          ? error.message
          : 'Не вдалося підтвердити актуальність. Спробуйте ще раз.',
      );
    } finally {
      setVotingReportId(null);
    }
  }

  async function handleFlagReport(report: RoadReport): Promise<void> {
    if (flaggingReportId !== null || flaggedReportIds.has(report.id)) return;

    setFlaggingReportId(report.id);
    setFlagError(null);

    try {
      const result = await flagRoadReport(report.id);
      setFlaggedReportIds((previous) => {
        const next = new Set(previous);
        next.add(report.id);
        return next;
      });
      if (result.hidden) {
        removeReport(report.id);
      }
    } catch (error: unknown) {
      setFlagError(
        error instanceof Error
          ? error.message
          : 'Не вдалося надіслати скаргу. Спробуйте ще раз.',
      );
    } finally {
      setFlaggingReportId(null);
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

        <div className="mt-3">
          <button
            type="button"
            onClick={() => void handleShare()}
            className="inline-flex w-full items-center justify-center gap-2 rounded-xl border border-slate-200 bg-white px-3.5 py-2.5 text-xs font-semibold text-slate-700 transition hover:border-blue-300 hover:bg-blue-50 hover:text-blue-700 focus:outline-none focus-visible:ring-2 focus-visible:ring-blue-400"
          >
            <Share2 className="h-4 w-4" aria-hidden="true" />
            Поділитися ділянкою
          </button>
          {(() => {
            const telegramUrl = buildTelegramSubscriptionUrl(
              properties.ref,
              process.env.NEXT_PUBLIC_TELEGRAM_BOT_USERNAME,
            );
            if (!telegramUrl) return null;
            return (
              <a
                href={telegramUrl}
                target="_blank"
                rel="noopener noreferrer"
                className="mt-2 inline-flex w-full items-center justify-center gap-2 rounded-xl bg-sky-500 px-3.5 py-2.5 text-xs font-bold text-white shadow-sm shadow-sky-500/20 transition hover:bg-sky-400 focus:outline-none focus-visible:ring-2 focus-visible:ring-sky-300"
              >
                <Bell className="h-4 w-4" aria-hidden="true" />
                {TELEGRAM_SUBSCRIBE_BUTTON_LABEL}
              </a>
            );
          })()}
          <div aria-live="polite">
            {shareFeedback?.kind === 'success' && (
              <p
                role="status"
                className="mt-2 flex items-start gap-1.5 rounded-lg border border-emerald-200 bg-emerald-50 px-2.5 py-2 text-[11px] font-medium leading-relaxed text-emerald-700"
              >
                <CheckCircle2 className="mt-0.5 h-3.5 w-3.5 shrink-0" aria-hidden="true" />
                <span className="break-all">{shareFeedback.message}</span>
              </p>
            )}
            {shareFeedback?.kind === 'manual' && (
              <div
                role="status"
                className="mt-2 rounded-lg border border-amber-200 bg-amber-50 px-2.5 py-2 text-[11px] font-medium leading-relaxed text-amber-800"
              >
                <p className="flex items-start gap-1.5">
                  <AlertCircle className="mt-0.5 h-3.5 w-3.5 shrink-0" aria-hidden="true" />
                  <span>{shareFeedback.message}</span>
                </p>
                <input
                  ref={shareInputRef}
                  type="text"
                  readOnly
                  value={shareFeedback.url}
                  aria-label="Посилання на ділянку"
                  onFocus={(event) => event.currentTarget.select()}
                  className="mt-1.5 w-full rounded-md border border-amber-200 bg-white px-2 py-1.5 text-[11px] text-slate-800 outline-none focus:border-amber-400 focus:ring-2 focus:ring-amber-100"
                />
                <button
                  type="button"
                  onClick={() => void handleShare()}
                  className="mt-1.5 text-[11px] font-semibold text-amber-900 underline decoration-amber-300 underline-offset-2 transition hover:text-amber-950"
                >
                  Спробувати скопіювати ще раз
                </button>
              </div>
            )}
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
          <div style={{ display: 'none' }} aria-hidden="true">
            <label htmlFor="road-report-website-url">Ваш веб-сайт</label>
            <input
              id="road-report-website-url"
              name="website_url"
              type="text"
              value={websiteUrl}
              onChange={(event) => setWebsiteUrl(event.target.value)}
              tabIndex={-1}
              autoComplete="off"
            />
          </div>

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
            {justSubmitted && !lastAward && (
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

        {lastAward && (
          <div
            ref={awardRef}
            role="status"
            aria-live="polite"
            className="vialy-award mt-4 rounded-2xl border border-emerald-200 bg-emerald-50 p-4 text-emerald-800"
          >
            <p className="flex items-start gap-2 text-sm font-bold leading-snug">
              <PartyPopper className="mt-0.5 h-4 w-4 shrink-0" aria-hidden="true" />
              <span>
                Дякуємо! +{lastAward.pointsAwarded} балів. Ваш ранг: {lastAward.rankLabel}
              </span>
            </p>
            {lastAward.isPioneer && (
              <p className="mt-1.5 text-[11px] font-medium leading-relaxed text-emerald-700">
                Ви перший водій на цій ділянці — нараховано бонус першопрохідця!
              </p>
            )}
            <p className="mt-1 text-[11px] font-medium text-emerald-700">
              Разом балів: <span className="font-bold tabular-nums">{lastAward.totalPoints}</span>
            </p>

            <form onSubmit={handleNicknameSubmit} className="mt-3 border-t border-emerald-200/80 pt-3" noValidate>
              <label htmlFor="driver-nickname" className="block text-[11px] font-semibold text-emerald-900">
                Позивний для таблиці лідерів{' '}
                <span className="font-normal text-emerald-700">(необов’язково)</span>
              </label>
              <div className="mt-1.5 flex gap-2">
                <input
                  id="driver-nickname"
                  type="text"
                  value={nicknameInput}
                  onChange={(event) => {
                    setNicknameDraft(event.target.value.slice(0, NICKNAME_MAX_LENGTH));
                    setNicknameSaved(false);
                    setNicknameError(null);
                  }}
                  maxLength={NICKNAME_MAX_LENGTH}
                  autoComplete="nickname"
                  placeholder="Напр., Сокіл"
                  disabled={nicknameSaving}
                  className="min-w-0 flex-1 rounded-lg border border-emerald-200 bg-white px-2.5 py-1.5 text-xs font-medium text-slate-900 outline-none transition placeholder:text-slate-400 focus:border-emerald-500 focus:ring-2 focus:ring-emerald-100 disabled:opacity-60"
                />
                <button
                  type="submit"
                  disabled={nicknameSaving || nicknameInput.trim().length === 0}
                  className="inline-flex shrink-0 items-center gap-1.5 rounded-lg bg-emerald-600 px-3 py-1.5 text-xs font-semibold text-white transition hover:bg-emerald-700 focus:outline-none focus-visible:ring-2 focus-visible:ring-emerald-400 focus-visible:ring-offset-2 disabled:cursor-not-allowed disabled:bg-emerald-300"
                >
                  {nicknameSaving && <Loader2 className="h-3 w-3 animate-spin" aria-hidden="true" />}
                  Зберегти
                </button>
              </div>
              <p className="mt-1.5 text-[10px] leading-relaxed text-emerald-700/90">
                2–24 символи. Позивний потрапить у «Топ водіїв тижня».
              </p>
              {nicknameError && (
                <p role="alert" className="mt-1.5 text-[11px] font-medium text-red-700">
                  {nicknameError}
                </p>
              )}
              {nicknameSaved && (
                <p role="status" className="mt-1.5 text-[11px] font-semibold text-emerald-700">
                  Позивний збережено.
                </p>
              )}
            </form>

            {onOpenLeaderboard && (
              <button
                type="button"
                onClick={onOpenLeaderboard}
                className="mt-2.5 inline-flex items-center gap-1.5 text-[11px] font-semibold text-emerald-800 underline decoration-emerald-300 underline-offset-2 transition hover:text-emerald-900"
              >
                <Trophy className="h-3.5 w-3.5" aria-hidden="true" />
                Подивитися топ водіїв тижня
              </button>
            )}
          </div>
        )}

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
            <>
              <ul className="mt-3 space-y-2">
                {reports.map((report) => {
                  const authorRank = getDriverRank(report.authorReportsCount);
                  const authorName = report.authorNickname ?? DEFAULT_NICKNAME;
                  const isOwn = Boolean(deviceId && report.deviceId === deviceId);
                  const isVoted = votedIds.has(report.id);
                  const isVoting = votingReportId === report.id;
                  const isHelpfulDisabled =
                    isOwn || isVoted || isVoting || votingReportId !== null || !supabaseStatus.configured;
                  const isFlagged = flaggedReportIds.has(report.id);
                  const isFlagging = flaggingReportId === report.id;

                  return (
                    <li
                      key={report.id}
                      className="rounded-xl border border-slate-200 bg-slate-50/70 p-3"
                    >
                      <div className="flex items-center justify-between gap-2">
                        <div className="flex min-w-0 items-center gap-1.5">
                          <span className="truncate text-xs font-bold text-slate-800">
                            {authorName}
                          </span>
                          {isOwn && (
                            <span className="shrink-0 rounded-full bg-blue-50 px-1.5 py-0.5 text-[9px] font-bold uppercase tracking-wide text-blue-700 ring-1 ring-blue-200">
                              Ви
                            </span>
                          )}
                        </div>
                        <time className="shrink-0 text-[10px] text-slate-400" dateTime={report.createdAt}>
                          {formatReportDate(report.createdAt)}
                        </time>
                      </div>

                      <div className="mt-1.5 flex flex-wrap items-center gap-1.5">
                        <span className="rounded-full bg-white px-1.5 py-0.5 text-[10px] font-semibold text-slate-600 ring-1 ring-slate-200">
                          {authorRank.label}
                        </span>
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

                      <div className="mt-2.5 flex flex-wrap items-center justify-between gap-2">
                        <div className="flex items-center gap-1.5">
                          <button
                            type="button"
                            onClick={() => void handleHelpfulVote(report)}
                            disabled={isHelpfulDisabled}
                            aria-pressed={isVoted}
                            aria-label={
                              isOwn
                                ? 'Не можна підтверджувати актуальність власного відгуку'
                                : isVoted
                                  ? 'Ви вже підтвердили актуальність цього відгуку'
                                  : 'Позначити відгук актуальним'
                            }
                            title={
                              isOwn
                                ? 'Не можна підтверджувати власний відгук'
                                : isVoted
                                  ? 'Дякуємо за підтвердження!'
                                  : 'Відгук актуальний? Підтвердьте це'
                            }
                            className={`inline-flex items-center gap-1 rounded-full border px-2.5 py-1 text-[10px] font-semibold transition focus:outline-none focus-visible:ring-2 focus-visible:ring-blue-400 disabled:cursor-not-allowed ${
                              isVoted
                                ? 'border-emerald-200 bg-emerald-50 text-emerald-700'
                                : 'border-slate-200 bg-white text-slate-600 hover:border-blue-300 hover:bg-blue-50 hover:text-blue-700 disabled:opacity-50'
                            }`}
                          >
                            {isVoting ? (
                              <Loader2 className="h-3 w-3 animate-spin" aria-hidden="true" />
                            ) : (
                              <ThumbsUp
                                className={`h-3 w-3 ${isVoted ? 'fill-current' : ''}`}
                                aria-hidden="true"
                              />
                            )}
                            <span>Актуально</span>
                            {report.helpfulVotes > 0 && (
                              <span className="tabular-nums">· {report.helpfulVotes}</span>
                            )}
                          </button>
                          {isVoted && (
                            <span className="text-[10px] font-medium text-emerald-600">
                              Дякуємо!
                            </span>
                          )}
                        </div>
                        <button
                          type="button"
                          onClick={() => void handleFlagReport(report)}
                          disabled={isFlagged || isFlagging || flaggingReportId !== null}
                          aria-label={
                            isFlagged
                              ? 'Ви вже поскаржилися на цей відгук'
                              : 'Поскаржитися на цей відгук'
                          }
                          title={isFlagged ? 'Скаргу вже надіслано' : 'Поскаржитись на відгук'}
                          className={`inline-flex items-center gap-1 rounded-full border px-2.5 py-1 text-[10px] font-semibold transition focus:outline-none focus-visible:ring-2 focus-visible:ring-rose-400 disabled:cursor-not-allowed ${
                            isFlagged
                              ? 'border-slate-200 bg-slate-100 text-slate-400'
                              : 'border-rose-200 bg-white text-rose-600 hover:border-rose-300 hover:bg-rose-50 hover:text-rose-700 disabled:opacity-60'
                          }`}
                        >
                          {isFlagging ? (
                            <Loader2 className="h-3 w-3 animate-spin" aria-hidden="true" />
                          ) : (
                            <span aria-hidden="true">🚩</span>
                          )}
                          <span>{isFlagged ? 'Скаргу надіслано' : 'Поскаржитись'}</span>
                        </button>
                      </div>
                    </li>
                  );
                })}
              </ul>
              {helpfulError && (
                <p
                  role="alert"
                  className="mt-2 rounded-lg border border-red-200 bg-red-50 px-2.5 py-2 text-[11px] font-medium text-red-700"
                >
                  {helpfulError}
                </p>
              )}
              {flagError && (
                <p
                  role="alert"
                  className="mt-2 rounded-lg border border-red-200 bg-red-50 px-2.5 py-2 text-[11px] font-medium text-red-700"
                >
                  {flagError}
                </p>
              )}
            </>
          )}
        </section>
      </div>
    </aside>
  );
}
