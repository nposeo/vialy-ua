'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import { AlertCircle, Loader2, RefreshCw, X } from 'lucide-react';
import { supabaseStatus } from '@/lib/supabase';
import {
  DEFAULT_NICKNAME,
  DRIVER_RANKS,
  fetchWeeklyLeaderboard,
  getDriverRank,
  getOrCreateDriverProfile,
  getNextDriverRank,
} from '@/services/gamificationService';
import type { DriverProfile, LeaderboardEntry } from '@/types/gamification';

interface LeaderboardModalProps {
  deviceId: string | null;
  profile: DriverProfile | null;
  onClose: () => void;
  /** Синхронізує свіжий профіль (наприклад, після скидання тижневих балів). */
  onProfileChange: (profile: DriverProfile) => void;
}

const PLACE_MEDALS = ['🥇', '🥈', '🥉'] as const;

function pluralize(count: number, one: string, few: string, many: string): string {
  const mod10 = count % 10;
  const mod100 = count % 100;
  if (mod10 === 1 && mod100 !== 11) return one;
  if (mod10 >= 2 && mod10 <= 4 && (mod100 < 12 || mod100 > 14)) return few;
  return many;
}

function Metric({
  label,
  value,
  accent = false,
}: {
  label: string;
  value: number;
  accent?: boolean;
}) {
  return (
    <div
      className={`rounded-xl bg-white px-2.5 py-2 ring-1 ${
        accent ? 'ring-blue-200' : 'ring-slate-200/80'
      }`}
    >
      <div className="text-[9px] font-semibold uppercase tracking-wider text-slate-400">
        {label}
      </div>
      <div
        className={`mt-0.5 text-lg font-extrabold leading-none tabular-nums ${
          accent ? 'text-blue-700' : 'text-slate-900'
        }`}
      >
        {value}
      </div>
    </div>
  );
}

/**
 * Модальне вікно «Топ водіїв тижня»: таблиця топ-10 за weekly_points
 * (позивний, ранг, кількість оцінених ділянок) та картка особистого прогресу.
 */
export default function LeaderboardModal({
  deviceId,
  profile,
  onClose,
  onProfileChange,
}: LeaderboardModalProps) {
  const [entries, setEntries] = useState<LeaderboardEntry[]>([]);
  const [isLoading, setIsLoading] = useState(supabaseStatus.configured);
  const [error, setError] = useState<string | null>(null);
  const [retryToken, setRetryToken] = useState(0);
  const closeButtonRef = useRef<HTMLButtonElement | null>(null);

  useEffect(() => {
    closeButtonRef.current?.focus();
  }, []);

  useEffect(() => {
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        event.preventDefault();
        onClose();
      }
    };

    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [onClose]);

  const handleRetry = useCallback(() => {
    setIsLoading(true);
    setError(null);
    setRetryToken((value) => value + 1);
  }, []);

  useEffect(() => {
    if (!supabaseStatus.configured) return;

    let active = true;

    Promise.all([
      fetchWeeklyLeaderboard(deviceId),
      deviceId ? getOrCreateDriverProfile(deviceId) : Promise.resolve(null),
    ])
      .then(([list, freshProfile]) => {
        if (!active) return;
        setEntries(list);
        if (freshProfile) onProfileChange(freshProfile);
      })
      .catch((cause: unknown) => {
        if (!active) return;
        setError(
          cause instanceof Error
            ? cause.message
            : 'Не вдалося завантажити рейтинг водіїв. Спробуйте ще раз.',
        );
      })
      .finally(() => {
        if (active) setIsLoading(false);
      });

    return () => {
      active = false;
    };
  }, [deviceId, retryToken, onProfileChange]);

  const reportsCount = profile?.reportsCount ?? 0;
  const rank = getDriverRank(reportsCount);
  const nextRank = getNextDriverRank(reportsCount);
  const reportsToNext = nextRank ? Math.max(0, nextRank.minReports - reportsCount) : 0;
  const rankSpan = nextRank ? nextRank.minReports - rank.minReports : 1;
  const progressPct = nextRank
    ? Math.min(100, Math.max(0, Math.round(((reportsCount - rank.minReports) / rankSpan) * 100)))
    : 100;
  const currentRankIndex = DRIVER_RANKS.findIndex((item) => item.id === rank.id);

  return (
    <div
      className="vialy-leaderboard-backdrop fixed inset-0 z-50 flex items-end justify-center bg-slate-900/50 backdrop-blur-sm sm:items-center sm:p-4"
      onMouseDown={(event) => {
        if (event.target === event.currentTarget) onClose();
      }}
    >
      <div
        role="dialog"
        aria-modal="true"
        aria-labelledby="leaderboard-title"
        className="vialy-leaderboard-modal flex max-h-[90dvh] w-full max-w-lg flex-col overflow-hidden rounded-t-3xl border border-slate-200 bg-white shadow-2xl sm:rounded-3xl"
      >
        <div className="relative overflow-hidden bg-linear-to-br from-amber-400 via-amber-500 to-orange-500 px-5 pb-5 pt-5 text-white">
          <div className="flex items-start justify-between gap-3">
            <div className="min-w-0">
              <h2
                id="leaderboard-title"
                className="flex items-center gap-2 text-lg font-extrabold leading-tight tracking-tight"
              >
                <span aria-hidden="true" className="text-2xl leading-none">
                  🏆
                </span>
                Топ водіїв тижня
              </h2>
              <p className="mt-1 text-xs font-medium text-amber-50">
                Найактивніші водії за оцінками ділянок цього тижня
              </p>
            </div>
            <button
              ref={closeButtonRef}
              type="button"
              onClick={onClose}
              aria-label="Закрити рейтинг водіїв"
              className="flex h-9 w-9 shrink-0 items-center justify-center rounded-full bg-white/20 text-white transition hover:bg-white/30 focus:outline-none focus-visible:ring-2 focus-visible:ring-white"
            >
              <X className="h-4 w-4" aria-hidden="true" />
            </button>
          </div>
        </div>

        <div className="flex-1 overflow-y-auto px-5 pb-[max(1.25rem,env(safe-area-inset-bottom))] pt-4">
          <section
            aria-labelledby="my-progress-title"
            className="rounded-2xl border border-blue-100 bg-blue-50/70 p-4"
          >
            <div className="flex items-center justify-between gap-2">
              <h3
                id="my-progress-title"
                className="text-[10px] font-bold uppercase tracking-[0.14em] text-blue-700"
              >
                Ваш прогрес
              </h3>
              <span className="rounded-full bg-white px-2 py-0.5 text-[10px] font-semibold text-blue-700 ring-1 ring-blue-200">
                {rank.label}
              </span>
            </div>
            <p className="mt-1.5 truncate text-base font-extrabold tracking-tight text-slate-900">
              {profile?.nickname ?? DEFAULT_NICKNAME}
            </p>
            <div className="mt-3 grid grid-cols-2 gap-2 sm:grid-cols-4">
              <Metric label="За тиждень" value={profile?.weeklyPoints ?? 0} accent />
              <Metric label="Усього балів" value={profile?.points ?? 0} />
              <Metric label="Ділянок" value={reportsCount} />
              <Metric label="Актуальних" value={profile?.helpfulVotes ?? 0} />
            </div>
            {nextRank ? (
              <div className="mt-3">
                <div className="flex items-center justify-between gap-2 text-[10px] font-medium text-blue-800">
                  <span>До рангу «{nextRank.label}»</span>
                  <span className="shrink-0">
                    ще {reportsToNext} {pluralize(reportsToNext, 'оцінка', 'оцінки', 'оцінок')}
                  </span>
                </div>
                <div className="mt-1 h-1.5 overflow-hidden rounded-full bg-blue-100">
                  <div
                    className="h-full rounded-full bg-blue-500 transition-[width] duration-500"
                    style={{ width: `${progressPct}%` }}
                  />
                </div>
              </div>
            ) : (
              <p className="mt-3 text-[10px] font-medium text-blue-800">
                Ви досягли найвищого рангу — {currentRankIndex >= 0 ? rank.label : 'легенда доріг'}!
              </p>
            )}
          </section>

          <section aria-labelledby="top-drivers-title" className="mt-4">
            <div className="flex items-center justify-between gap-2">
              <h3 id="top-drivers-title" className="text-sm font-bold text-slate-900">
                Топ-10 за тиждень
              </h3>
              {supabaseStatus.configured && (
                <button
                  type="button"
                  onClick={handleRetry}
                  disabled={isLoading}
                  aria-label="Оновити рейтинг водіїв"
                  className="flex h-7 w-7 items-center justify-center rounded-full border border-slate-200 bg-white text-slate-400 transition hover:bg-slate-50 hover:text-slate-600 disabled:cursor-not-allowed disabled:opacity-50"
                >
                  <RefreshCw
                    className={`h-3.5 w-3.5 ${isLoading ? 'animate-spin' : ''}`}
                    aria-hidden="true"
                  />
                </button>
              )}
            </div>

            {!supabaseStatus.configured ? (
              <p className="mt-2 rounded-xl border border-amber-200 bg-amber-50 px-3 py-2.5 text-xs leading-relaxed text-amber-800">
                Рейтинг водіїв недоступний:{' '}
                {supabaseStatus.message ?? 'не налаштовано підключення до Supabase.'}
              </p>
            ) : isLoading ? (
              <div
                role="status"
                className="mt-3 flex items-center justify-center gap-2 rounded-xl border border-slate-200 bg-slate-50 px-3 py-6 text-xs text-slate-500"
              >
                <Loader2 className="h-4 w-4 animate-spin text-blue-600" aria-hidden="true" />
                Завантажуємо рейтинг…
              </div>
            ) : error ? (
              <div className="mt-3 rounded-xl border border-red-200 bg-red-50 px-3 py-3 text-xs text-red-700">
                <p className="flex items-start gap-2">
                  <AlertCircle className="mt-0.5 h-4 w-4 shrink-0" aria-hidden="true" />
                  <span>{error}</span>
                </p>
                <button
                  type="button"
                  onClick={handleRetry}
                  className="mt-2 inline-flex items-center gap-1.5 rounded-lg bg-white px-2 py-1 text-[11px] font-semibold text-red-700 ring-1 ring-red-200 transition hover:bg-red-100"
                >
                  <RefreshCw className="h-3 w-3" aria-hidden="true" />
                  Спробувати ще раз
                </button>
              </div>
            ) : entries.length === 0 ? (
              <p className="mt-2 rounded-xl border border-slate-200 bg-slate-50 px-3 py-4 text-center text-xs leading-relaxed text-slate-500">
                Цього тижня ще немає балів. Оцініть ділянку — і ви очолите рейтинг!
              </p>
            ) : (
              <div className="mt-2 overflow-hidden rounded-xl border border-slate-200">
                <table className="w-full border-collapse text-left text-xs">
                  <thead className="bg-slate-50 text-[10px] font-bold uppercase tracking-wider text-slate-500">
                    <tr>
                      <th scope="col" className="w-10 px-3 py-2 text-center">
                        #
                      </th>
                      <th scope="col" className="px-2 py-2">
                        Водій
                      </th>
                      <th scope="col" className="w-16 px-2 py-2 text-center">
                        Ділянок
                      </th>
                      <th scope="col" className="w-14 px-3 py-2 text-right">
                        Балів
                      </th>
                    </tr>
                  </thead>
                  <tbody>
                    {entries.map((entry) => (
                      <tr
                        key={`${entry.place}-${entry.nickname}`}
                        className={`border-t border-slate-100 ${
                          entry.isMe ? 'bg-blue-50/80' : ''
                        }`}
                      >
                        <td className="px-3 py-2.5 text-center text-sm font-bold text-slate-700">
                          {entry.place <= 3 ? (
                            <span aria-label={`Місце ${entry.place}`}>
                              {PLACE_MEDALS[entry.place - 1]}
                            </span>
                          ) : (
                            entry.place
                          )}
                        </td>
                        <td className="px-2 py-2.5">
                          <div className="flex items-center gap-1.5">
                            <span className="truncate font-bold text-slate-900">
                              {entry.nickname}
                            </span>
                            {entry.isMe && (
                              <span className="shrink-0 rounded-full bg-blue-600 px-1.5 py-0.5 text-[9px] font-bold uppercase tracking-wide text-white">
                                Ви
                              </span>
                            )}
                          </div>
                          <span className="mt-0.5 block text-[10px] font-medium text-slate-500">
                            {getDriverRank(entry.reportsCount).label}
                          </span>
                        </td>
                        <td className="px-2 py-2.5 text-center font-semibold tabular-nums text-slate-700">
                          {entry.reportsCount}
                        </td>
                        <td className="px-3 py-2.5 text-right font-extrabold tabular-nums text-amber-600">
                          {entry.weeklyPoints}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </section>

          <p className="mt-3 text-[10px] leading-relaxed text-slate-400">
            Бали нараховуються за оцінки ділянок: +10 за відгук і +20 — за першу оцінку
            ділянки. Тиждень починається в понеділок.
          </p>
        </div>
      </div>
    </div>
  );
}
