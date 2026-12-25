'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import { AlertTriangle, Loader2, X } from 'lucide-react';
import {
  DETECTOR_SENSITIVITY_LEVELS,
  SENSITIVITY_META,
  formatDriveRoadSummary,
  pickPotholeMarkers,
  type DetectorSensitivity,
} from '@/lib/potholeDetector';
import { publishDriveSession, type PublishDriveSessionResult } from '@/services/driveModeService';
import { getOrCreateDeviceId } from '@/services/gamificationService';
import {
  usePotholeDetector,
  type DriveSessionOutcome,
} from '@/services/potholeDetectorService';
import type { MapPoint, RoadFeature } from '@/types/road';

interface DriveModeModalProps {
  roads: readonly RoadFeature[];
  mapCenter: MapPoint | null;
  deviceId: string | null;
  onPublished: (result: PublishDriveSessionResult) => void;
}

type DrivePhase = 'closed' | 'setup' | 'driving' | 'summary' | 'published';

const EMPTY_ROADS: readonly RoadFeature[] = [];

/** Чи підтримує браузер події акселерометра (на ПК зазвичай ні). */
function isDeviceMotionSupported(): boolean {
  return typeof window !== 'undefined' && 'DeviceMotionEvent' in window;
}

export default function DriveModeModal({
  roads,
  mapCenter,
  deviceId,
  onPublished,
}: DriveModeModalProps) {
  const [phase, setPhase] = useState<DrivePhase>('closed');
  const [sensitivity, setSensitivity] = useState<DetectorSensitivity>('medium');
  const [handTestMode, setHandTestMode] = useState(false);
  const [outcome, setOutcome] = useState<DriveSessionOutcome | null>(null);
  const [isPublishing, setIsPublishing] = useState(false);
  const [publishError, setPublishError] = useState<string | null>(null);
  const [publishedResult, setPublishedResult] = useState<PublishDriveSessionResult | null>(null);
  const [desktopHintTimerDone, setDesktopHintTimerDone] = useState(false);
  const publishingRef = useRef(false);

  const detector = usePotholeDetector({
    roads: roads ?? EMPTY_ROADS,
    mapCenter,
    sensitivity,
    handTestMode,
  });

  // На ПК без акселерометра показуємо підказку й кнопки симуляції удару.
  useEffect(() => {
    if (phase !== 'driving' || detector.sensorDetected || desktopHintTimerDone) return;

    const delay = isDeviceMotionSupported() ? 2500 : 0;
    const timer = window.setTimeout(() => setDesktopHintTimerDone(true), delay);
    return () => window.clearTimeout(timer);
  }, [phase, detector.sensorDetected, desktopHintTimerDone]);

  const desktopHintVisible =
    phase === 'driving' && !detector.sensorDetected && desktopHintTimerDone;

  const handleOpen = useCallback(() => {
    setOutcome(null);
    setPublishError(null);
    setPublishedResult(null);
    setIsPublishing(false);
    publishingRef.current = false;
    setDesktopHintTimerDone(false);
    detector.clearError();
    setPhase('setup');
  }, [detector]);

  const handleClose = useCallback(() => {
    if (phase === 'driving' || publishingRef.current) return;
    // Якщо закриваємо під час запуску — скасовуємо старт і прибираємо ресурси.
    if (detector.isStarting) detector.stop();
    detector.clearError();
    setOutcome(null);
    setPublishError(null);
    setPublishedResult(null);
    setPhase('closed');
  }, [detector, phase]);

  useEffect(() => {
    if (phase === 'closed' || phase === 'driving') return;

    function handleKeyDown(event: KeyboardEvent) {
      if (event.key === 'Escape') handleClose();
    }

    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [handleClose, phase]);

  const handleStart = useCallback(async () => {
    // Важливо: detector.start() викликається синхронно в обробнику кліку,
    // щоб iOS Safari дозволив requestPermission() до першого await.
    const started = await detector.start();
    if (started) {
      setOutcome(null);
      setPublishError(null);
      setPublishedResult(null);
      setDesktopHintTimerDone(false);
      setPhase('driving');
    }
  }, [detector]);

  const handleFinish = useCallback(() => {
    const result = detector.stop();
    setOutcome(result);
    setPublishError(null);
    setPhase('summary');
  }, [detector]);

  const handlePublish = useCallback(async () => {
    if (!outcome || publishingRef.current) return;
    const segments = outcome.summary.groups.map((group) => ({
      roadId: group.roadId,
      rating: group.recommendedRating,
      impactsCount: group.impactsCount,
    }));
    if (segments.length === 0) return;

    publishingRef.current = true;
    setIsPublishing(true);
    setPublishError(null);
    try {
      const currentDeviceId = deviceId ?? getOrCreateDeviceId();
      const result = await publishDriveSession({
        sessionId: outcome.sessionId,
        distanceKm: outcome.summary.distanceKm,
        impactsTotal: outcome.summary.totalStrongImpacts,
        segments,
        markers: pickPotholeMarkers(outcome.impacts),
        deviceId: currentDeviceId,
        formOpenedAt: outcome.startedAt,
      });

      setPublishedResult(result);
      onPublished(result);
      setPhase('published');
    } catch (error: unknown) {
      setPublishError(
        error instanceof Error && error.message
          ? error.message
          : 'Не вдалося опублікувати звіт поїздки. Спробуйте ще раз.',
      );
    } finally {
      publishingRef.current = false;
      setIsPublishing(false);
    }
  }, [deviceId, onPublished, outcome]);

  const sensitivityMeta = SENSITIVITY_META[sensitivity];
  const liveLevel = Math.min(
    100,
    Math.round((detector.liveMagnitude / sensitivityMeta.highThreshold) * 100),
  );
  const liveIsHigh = detector.liveMagnitude >= sensitivityMeta.highThreshold;
  const liveIsMedium =
    !liveIsHigh && detector.liveMagnitude >= sensitivityMeta.mediumThreshold;

  const publishedSegments = publishedResult?.segments.length ?? 0;
  const publishedMarkers = publishedResult?.markers.length ?? 0;

  return (
    <>
      {phase === 'closed' && (
        <button
          type="button"
          onClick={handleOpen}
          aria-label="Відкрити режим поїздки з детектором ям"
          className="vialy-drive-button pointer-events-auto absolute bottom-44 right-4 z-[15] inline-flex min-h-12 items-center gap-1.5 rounded-full border border-sky-300 bg-linear-to-r from-sky-600 to-indigo-600 px-4 py-2.5 text-sm font-extrabold text-white shadow-[0_14px_35px_-10px_rgba(37,99,235,0.7)] transition hover:from-sky-700 hover:to-indigo-700 focus:outline-none focus-visible:ring-4 focus-visible:ring-sky-300/70 active:scale-95 md:bottom-44 md:right-5"
        >
          <span aria-hidden="true" className="text-base leading-none">
            📡
          </span>
          <span>Режим поїздки</span>
        </button>
      )}

      {phase === 'setup' && (
        <div className="fixed inset-0 z-[70] flex items-center justify-center bg-slate-950/70 p-3 backdrop-blur-sm">
          <div
            role="dialog"
            aria-modal="true"
            aria-labelledby="drive-setup-title"
            className="vialy-event-modal max-h-[calc(100dvh-1.5rem)] w-full max-w-md overflow-y-auto rounded-2xl border border-slate-700 bg-slate-950 p-5 text-white shadow-[0_24px_70px_-18px_rgba(0,0,0,0.8)]"
          >
            <div className="flex items-start justify-between gap-3">
              <div>
                <h2 id="drive-setup-title" className="text-lg font-black">
                  📡 Режим поїздки
                </h2>
                <p className="mt-1 text-xs leading-relaxed text-slate-300">
                  Телефон у тримачі на лобовому склі фіксуватиме сильні ями за акселерометром
                  і GPS. Удари враховуються на швидкості понад 36 км/год.
                </p>
              </div>
              <button
                type="button"
                onClick={handleClose}
                aria-label="Закрити режим поїздки"
                className="inline-flex h-9 w-9 shrink-0 items-center justify-center rounded-full border border-slate-700 bg-slate-900 text-slate-300 transition hover:bg-slate-800 hover:text-white focus:outline-none focus-visible:ring-2 focus-visible:ring-sky-400"
              >
                <X className="h-4 w-4" aria-hidden="true" />
              </button>
            </div>

            <fieldset className="mt-5">
              <legend className="text-xs font-bold uppercase tracking-wide text-slate-400">
                Чутливість детектора
              </legend>
              <div className="mt-2 grid grid-cols-3 gap-2">
                {DETECTOR_SENSITIVITY_LEVELS.map((level) => {
                  const meta = SENSITIVITY_META[level];
                  const active = sensitivity === level;
                  return (
                    <button
                      key={level}
                      type="button"
                      onClick={() => setSensitivity(level)}
                      aria-pressed={active}
                      className={`min-h-12 rounded-xl border px-2 py-2 text-sm font-bold transition focus:outline-none focus-visible:ring-2 focus-visible:ring-sky-400 ${
                        active
                          ? 'border-sky-400 bg-sky-500/20 text-sky-200'
                          : 'border-slate-700 bg-slate-900 text-slate-300 hover:border-slate-500'
                      }`}
                    >
                      {meta.label}
                    </button>
                  );
                })}
              </div>
              <p className="mt-2 text-[11px] leading-relaxed text-slate-400">
                Попередження про тряску: від {sensitivityMeta.mediumThreshold} м/с², фіксація ями:
                від {sensitivityMeta.highThreshold} м/с². Анти-дребезг — 3 секунди між ударами.
              </p>
            </fieldset>

            <label className="mt-4 flex cursor-pointer items-start gap-3 rounded-xl border border-slate-700 bg-slate-900 p-3">
              <input
                type="checkbox"
                checked={handTestMode}
                onChange={(event) => setHandTestMode(event.target.checked)}
                className="mt-0.5 h-5 w-5 shrink-0 accent-sky-500"
              />
              <span>
                <span className="block text-sm font-bold text-white">Тест в руках</span>
                <span className="mt-0.5 block text-[11px] leading-relaxed text-slate-400">
                  Ігнорувати фільтр швидкості (понад 10 м/с), щоб перевірити детектор без авто.
                </span>
              </span>
            </label>

            {detector.error && (
              <div
                role="alert"
                className="mt-4 flex items-start gap-2 rounded-xl border border-red-500/50 bg-red-500/15 px-3 py-2.5 text-xs font-semibold text-red-200"
              >
                <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" aria-hidden="true" />
                <span>{detector.error}</span>
              </div>
            )}

            {!isDeviceMotionSupported() && (
              <p className="mt-4 rounded-xl border border-amber-500/40 bg-amber-500/10 px-3 py-2.5 text-[11px] leading-relaxed text-amber-200">
                На цьому пристрої акселерометр недоступний. Можна запустити режим і скористатися
                кнопкою симуляції удару.
              </p>
            )}

            <div className="mt-5 flex flex-col gap-2">
              <button
                type="button"
                onClick={handleStart}
                disabled={detector.isStarting}
                className="inline-flex min-h-12 w-full items-center justify-center gap-2 rounded-xl bg-linear-to-r from-sky-500 to-indigo-500 px-4 py-3 text-sm font-extrabold text-white transition hover:from-sky-600 hover:to-indigo-600 focus:outline-none focus-visible:ring-4 focus-visible:ring-sky-300/60 active:scale-[0.99] disabled:cursor-wait disabled:opacity-60"
              >
                {detector.isStarting ? (
                  <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" />
                ) : (
                  <span aria-hidden="true">▶️</span>
                )}
                Почати поїздку
              </button>
              <button
                type="button"
                onClick={handleClose}
                className="min-h-11 w-full rounded-xl border border-slate-700 bg-slate-900 px-4 py-2.5 text-sm font-bold text-slate-300 transition hover:bg-slate-800 hover:text-white focus:outline-none focus-visible:ring-2 focus-visible:ring-slate-500"
              >
                Скасувати
              </button>
            </div>
          </div>
        </div>
      )}

      {phase === 'driving' && (
        <div className="fixed inset-0 z-[70] flex flex-col bg-slate-950 text-white">
          {detector.flashSeverity && (
            <div
              key={detector.flashNonce}
              aria-hidden="true"
              className={`vialy-drive-flash pointer-events-none fixed inset-0 z-[80] border-[10px] ${
                detector.flashSeverity === 'high'
                  ? 'vialy-drive-flash--high border-red-500'
                  : 'vialy-drive-flash--medium border-amber-400'
              }`}
            />
          )}

          <div className="flex items-center justify-between gap-2 px-4 pt-[max(1rem,env(safe-area-inset-top))]">
            <div className="flex items-center gap-2">
              <span className="relative inline-flex h-3 w-3" aria-hidden="true">
                <span className="absolute inline-flex h-full w-full animate-ping rounded-full bg-emerald-400 opacity-75" />
                <span className="relative inline-flex h-3 w-3 rounded-full bg-emerald-400" />
              </span>
              <span className="text-sm font-black uppercase tracking-widest text-emerald-300">
                В дорозі
              </span>
            </div>
            <div className="flex items-center gap-2 text-[11px] font-semibold text-slate-400">
              <span>Чутливість: {sensitivityMeta.label}</span>
              {handTestMode && (
                <span className="rounded-full border border-sky-500/50 bg-sky-500/15 px-2 py-0.5 text-sky-200">
                  Тест в руках
                </span>
              )}
            </div>
          </div>

          <div className="flex flex-1 flex-col items-center justify-center gap-5 overflow-y-auto px-4 py-4">
            <div className="flex items-end gap-2">
              <span
                className="text-7xl font-black leading-none tabular-nums sm:text-8xl"
                aria-label={`Швидкість ${detector.speedKmh} кілометрів за годину`}
              >
                {detector.speedKmh}
              </span>
              <span className="pb-2 text-lg font-bold text-slate-400">км/год</span>
            </div>

            <div className="w-full max-w-md">
              <div className="mb-1.5 flex items-center justify-between text-[11px] font-bold uppercase tracking-wide text-slate-400">
                <span>Живий індикатор тряски</span>
                <span
                  className={
                    liveIsHigh
                      ? 'text-red-300'
                      : liveIsMedium
                        ? 'text-amber-300'
                        : 'text-emerald-300'
                  }
                >
                  {liveIsHigh
                    ? 'Сильний удар!'
                    : liveIsMedium
                      ? 'Тряска'
                      : 'Рівна дорога'}
                </span>
              </div>
              <div className="h-4 w-full overflow-hidden rounded-full border border-slate-700 bg-slate-900">
                <div
                  className={`h-full rounded-full transition-[width] duration-100 ${
                    liveIsHigh
                      ? 'bg-red-500'
                      : liveIsMedium
                        ? 'bg-amber-400'
                        : 'bg-emerald-400'
                  }`}
                  style={{ width: `${Math.max(2, liveLevel)}%` }}
                />
              </div>
              <div className="mt-1.5 flex justify-between text-[11px] font-semibold text-slate-500">
                <span>{detector.liveMagnitude.toFixed(1)} м/с²</span>
                <span>Поріг ями: {sensitivityMeta.highThreshold} м/с²</span>
              </div>
            </div>

            <div className="grid w-full max-w-md grid-cols-3 gap-2">
              <div className="rounded-xl border border-slate-800 bg-slate-900 px-2 py-3 text-center">
                <div className="text-2xl font-black tabular-nums text-red-300">
                  {detector.strongImpacts.length}
                </div>
                <div className="mt-0.5 text-[10px] font-bold uppercase tracking-wide text-slate-400">
                  Ям зафіксовано
                </div>
              </div>
              <div className="rounded-xl border border-slate-800 bg-slate-900 px-2 py-3 text-center">
                <div className="text-2xl font-black tabular-nums text-sky-300">
                  {detector.distanceKm.toFixed(1)}
                </div>
                <div className="mt-0.5 text-[10px] font-bold uppercase tracking-wide text-slate-400">
                  Км пройдено
                </div>
              </div>
              <div className="rounded-xl border border-slate-800 bg-slate-900 px-2 py-3 text-center">
                <div className="truncate text-sm font-black text-slate-200">
                  {detector.wakeLockActive
                    ? 'Екран активний'
                    : detector.sensorDetected
                      ? 'Датчик активний'
                      : 'Очікування датчика'}
                </div>
                <div className="mt-1 text-[10px] font-bold uppercase tracking-wide text-slate-400">
                  Стан
                </div>
              </div>
            </div>

            {detector.sensorWarning && (
              <p className="w-full max-w-md rounded-xl border border-slate-700 bg-slate-900 px-3 py-2 text-center text-[11px] font-semibold text-slate-300">
                {detector.sensorWarning}
              </p>
            )}

            {detector.locationWarning && (
              <p className="w-full max-w-md rounded-xl border border-amber-500/40 bg-amber-500/10 px-3 py-2 text-center text-[11px] font-semibold text-amber-200">
                {detector.locationWarning}
              </p>
            )}

            {desktopHintVisible && (
              <div className="w-full max-w-md rounded-xl border border-slate-700 bg-slate-900 p-3">
                <p className="text-center text-[11px] leading-relaxed text-slate-300">
                  Режим детектора ям працює на смартфонах. Відкрийте сайт з телефону в авто
                </p>
                <div className="mt-2.5 grid grid-cols-2 gap-2">
                  <button
                    type="button"
                    onClick={() => detector.simulateImpact('high')}
                    className="min-h-11 rounded-lg border border-red-400/60 bg-red-500/15 px-2 py-2 text-xs font-bold text-red-200 transition hover:bg-red-500/25 focus:outline-none focus-visible:ring-2 focus-visible:ring-red-400"
                  >
                    Симулювати сильну яму
                  </button>
                  <button
                    type="button"
                    onClick={() => detector.simulateImpact('medium')}
                    className="min-h-11 rounded-lg border border-amber-400/60 bg-amber-500/15 px-2 py-2 text-xs font-bold text-amber-200 transition hover:bg-amber-500/25 focus:outline-none focus-visible:ring-2 focus-visible:ring-amber-400"
                  >
                    Симулювати тряску
                  </button>
                </div>
              </div>
            )}
          </div>

          <div className="px-4 pb-[max(1rem,env(safe-area-inset-bottom))]">
            <button
              type="button"
              onClick={handleFinish}
              className="min-h-14 w-full rounded-2xl bg-red-600 px-4 py-3.5 text-base font-black text-white shadow-[0_14px_35px_-10px_rgba(220,38,38,0.8)] transition hover:bg-red-700 focus:outline-none focus-visible:ring-4 focus-visible:ring-red-300/60 active:scale-[0.99]"
            >
              Завершити поїздку
            </button>
          </div>
        </div>
      )}

      {phase === 'summary' && outcome && (
        <div className="fixed inset-0 z-[70] overflow-y-auto bg-slate-950/80 p-3 backdrop-blur-sm">
          <div
            role="dialog"
            aria-modal="true"
            aria-labelledby="drive-summary-title"
            className="vialy-event-modal mx-auto my-auto w-full max-w-md rounded-2xl border border-slate-700 bg-slate-950 p-5 text-white shadow-[0_24px_70px_-18px_rgba(0,0,0,0.85)]"
          >
            <div className="flex items-start justify-between gap-3">
              <div>
                <h2 id="drive-summary-title" className="text-lg font-black">
                  🏁 Поїздку завершено
                </h2>
                <p className="mt-1 text-xs text-slate-400">
                  Перевірте підсумок і опублікуйте його на карту одним натисканням.
                </p>
              </div>
              <button
                type="button"
                onClick={handleClose}
                aria-label="Закрити підсумок поїздки"
                className="inline-flex h-9 w-9 shrink-0 items-center justify-center rounded-full border border-slate-700 bg-slate-900 text-slate-300 transition hover:bg-slate-800 hover:text-white focus:outline-none focus-visible:ring-2 focus-visible:ring-sky-400"
              >
                <X className="h-4 w-4" aria-hidden="true" />
              </button>
            </div>

            <div className="mt-4 grid grid-cols-2 gap-2">
              <div className="rounded-xl border border-slate-800 bg-slate-900 px-3 py-3 text-center">
                <div className="text-3xl font-black tabular-nums text-sky-300">
                  {outcome.summary.distanceKm.toFixed(1)}
                </div>
                <div className="mt-0.5 text-[11px] font-bold uppercase tracking-wide text-slate-400">
                  Кілометрів пройдено
                </div>
              </div>
              <div className="rounded-xl border border-slate-800 bg-slate-900 px-3 py-3 text-center">
                <div className="text-3xl font-black tabular-nums text-red-300">
                  {outcome.summary.totalStrongImpacts}
                </div>
                <div className="mt-0.5 text-[11px] font-bold uppercase tracking-wide text-slate-400">
                  Сильних ям
                </div>
              </div>
            </div>

            {outcome.summary.groups.length > 0 ? (
              <ul className="mt-4 space-y-2">
                {outcome.summary.groups.map((group) => (
                  <li
                    key={group.roadId}
                    className="rounded-xl border border-slate-800 bg-slate-900 px-3 py-2.5 text-xs leading-relaxed text-slate-200"
                  >
                    {formatDriveRoadSummary(group)}
                  </li>
                ))}
              </ul>
            ) : (
              <p className="mt-4 rounded-xl border border-amber-500/40 bg-amber-500/10 px-3 py-2.5 text-xs leading-relaxed text-amber-200">
                Не вдалося прив’язати поїздку до ділянок з бази доріг. Переконайтеся, що GPS
                увімкнено під час руху трасою, і спробуйте ще раз.
              </p>
            )}

            {publishError && (
              <div
                role="alert"
                className="mt-4 flex items-start gap-2 rounded-xl border border-red-500/50 bg-red-500/15 px-3 py-2.5 text-xs font-semibold text-red-200"
              >
                <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" aria-hidden="true" />
                <span>{publishError}</span>
              </div>
            )}

            <div className="mt-5 flex flex-col gap-2">
              <button
                type="button"
                onClick={handlePublish}
                disabled={isPublishing || outcome.summary.groups.length === 0}
                className="inline-flex min-h-13 w-full items-center justify-center gap-2 rounded-xl bg-linear-to-r from-emerald-500 to-teal-500 px-4 py-3 text-sm font-extrabold text-white transition hover:from-emerald-600 hover:to-teal-600 focus:outline-none focus-visible:ring-4 focus-visible:ring-emerald-300/60 active:scale-[0.99] disabled:cursor-not-allowed disabled:opacity-50"
              >
                {isPublishing ? (
                  <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" />
                ) : (
                  <span aria-hidden="true">🚀</span>
                )}
                Опублікувати звіт в 1 клік
              </button>
              <button
                type="button"
                onClick={handleClose}
                disabled={isPublishing}
                className="min-h-11 w-full rounded-xl border border-slate-700 bg-slate-900 px-4 py-2.5 text-sm font-bold text-slate-300 transition hover:bg-slate-800 hover:text-white focus:outline-none focus-visible:ring-2 focus-visible:ring-slate-500 disabled:opacity-50"
              >
                Закрити без публікації
              </button>
            </div>
          </div>
        </div>
      )}

      {phase === 'published' && publishedResult && (
        <div className="fixed inset-0 z-[70] flex items-center justify-center bg-slate-950/80 p-3 backdrop-blur-sm">
          <div
            role="dialog"
            aria-modal="true"
            aria-labelledby="drive-published-title"
            className="vialy-event-modal w-full max-w-md rounded-2xl border border-emerald-500/40 bg-slate-950 p-5 text-white shadow-[0_24px_70px_-18px_rgba(0,0,0,0.85)]"
          >
            <h2 id="drive-published-title" className="text-lg font-black">
              ✅ Звіт опубліковано
            </h2>
            <p className="mt-1.5 text-xs leading-relaxed text-slate-300">
              Оцінки ділянок із тегом «Ями (авто-детектор)» та маркери найсильніших вибоїн уже на
              карті.
            </p>

            <div className="mt-4 grid grid-cols-2 gap-2">
              <div className="rounded-xl border border-emerald-500/30 bg-emerald-500/10 px-3 py-3 text-center">
                <div className="text-2xl font-black text-emerald-300">
                  {publishedResult.pointsAwarded > 0
                    ? `+${publishedResult.pointsAwarded}`
                    : '0'}
                </div>
                <div className="mt-0.5 text-[11px] font-bold uppercase tracking-wide text-emerald-200/80">
                  {publishedResult.pointsAwarded > 0
                    ? 'Балів водію'
                    : 'Бонус уже нараховано'}
                </div>
              </div>
              <div className="rounded-xl border border-slate-800 bg-slate-900 px-3 py-3 text-center">
                <div className="text-2xl font-black text-sky-300">{publishedSegments}</div>
                <div className="mt-0.5 text-[11px] font-bold uppercase tracking-wide text-slate-400">
                  Ділянок оцінено
                </div>
              </div>
            </div>

            <p className="mt-3 text-center text-[11px] font-semibold text-slate-400">
              Маркерів вибоїн додано на карту: {publishedMarkers}
            </p>

            <button
              type="button"
              onClick={handleClose}
              className="mt-5 min-h-12 w-full rounded-xl bg-linear-to-r from-emerald-500 to-teal-500 px-4 py-3 text-sm font-extrabold text-white transition hover:from-emerald-600 hover:to-teal-600 focus:outline-none focus-visible:ring-4 focus-visible:ring-emerald-300/60 active:scale-[0.99]"
            >
              Готово
            </button>
          </div>
        </div>
      )}
    </>
  );
}
