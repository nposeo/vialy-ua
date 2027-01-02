'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import { AlertTriangle, Loader2, MapPin, X } from 'lucide-react';
import {
  TRAFFIC_LEVELS,
  TRAFFIC_LEVEL_META,
  TRAFFIC_REPORT_TTL_MINUTES,
  type TrafficLevel,
  type TrafficReport,
} from '@/types/traffic';
import type { MapPoint } from '@/types/road';

interface TrafficReportModalProps {
  /** Актуальний центр карти (для режиму без GPS). */
  mapCenter: MapPoint | null;
  /** Публікує позначку рівня трафіку водія. */
  onPublish: (input: {
    level: TrafficLevel;
    lat: number;
    lng: number;
    websiteUrl?: string;
  }) => Promise<TrafficReport>;
}

type LocationMode = 'locating' | 'gps' | 'center';

const LEVEL_SELECTED_CLASSES: Record<TrafficLevel, string> = {
  free: 'border-emerald-500 bg-emerald-50 text-emerald-900 ring-2 ring-emerald-200',
  slow: 'border-amber-500 bg-amber-50 text-amber-900 ring-2 ring-amber-200',
  jam: 'border-red-500 bg-red-50 text-red-900 ring-2 ring-red-200',
};

export default function TrafficReportModal({
  mapCenter,
  onPublish,
}: TrafficReportModalProps) {
  const [isOpen, setIsOpen] = useState(false);
  const [selectedLevel, setSelectedLevel] = useState<TrafficLevel | null>(null);
  const [websiteUrl, setWebsiteUrl] = useState('');
  const [locationMode, setLocationMode] = useState<LocationMode>('locating');
  const [gpsCoords, setGpsCoords] = useState<MapPoint | null>(null);
  const [locationMessage, setLocationMessage] = useState<string | null>(null);
  const [isPublishing, setIsPublishing] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [isSuccess, setIsSuccess] = useState(false);
  const closeTimerRef = useRef<number | null>(null);
  const publishingRef = useRef(false);
  const locateRequestRef = useRef(0);

  const clearCloseTimer = useCallback(() => {
    if (closeTimerRef.current !== null) {
      window.clearTimeout(closeTimerRef.current);
      closeTimerRef.current = null;
    }
  }, []);

  useEffect(
    () => () => {
      clearCloseTimer();
      locateRequestRef.current += 1;
    },
    [clearCloseTimer],
  );

  const startLocating = useCallback(() => {
    const requestId = ++locateRequestRef.current;
    setGpsCoords(null);
    setLocationMessage(null);
    setLocationMode('locating');

    if (typeof navigator === 'undefined' || !('geolocation' in navigator)) {
      setLocationMode('center');
      setLocationMessage(
        'GPS недоступний у цьому браузері. Перетягніть карту до потрібного місця та натисніть «Поставити в центрі екрану».',
      );
      return;
    }

    navigator.geolocation.getCurrentPosition(
      (position) => {
        if (locateRequestRef.current !== requestId) return;
        const lat = position.coords.latitude;
        const lng = position.coords.longitude;
        if (!Number.isFinite(lat) || !Number.isFinite(lng)) {
          setLocationMode('center');
          setLocationMessage(
            'Не вдалося визначити координати GPS. Перетягніть карту та натисніть «Поставити в центрі екрану».',
          );
          return;
        }
        setGpsCoords({ lat, lng });
        setLocationMode('gps');
      },
      () => {
        if (locateRequestRef.current !== requestId) return;
        setLocationMode('center');
        setLocationMessage(
          'GPS недоступний або доступ заборонено. Перетягніть карту до потрібного місця та натисніть «Поставити в центрі екрану».',
        );
      },
      { enableHighAccuracy: true, timeout: 8000, maximumAge: 60000 },
    );
  }, []);

  const handleOpen = useCallback(() => {
    clearCloseTimer();
    setSelectedLevel(null);
    setWebsiteUrl('');
    setError(null);
    setIsSuccess(false);
    setIsPublishing(false);
    publishingRef.current = false;
    startLocating();
    setIsOpen(true);
  }, [clearCloseTimer, startLocating]);

  const handleClose = useCallback(() => {
    if (publishingRef.current) return;
    locateRequestRef.current += 1;
    clearCloseTimer();
    setIsOpen(false);
  }, [clearCloseTimer]);

  useEffect(() => {
    if (!isOpen) return;

    function handleKeyDown(event: KeyboardEvent): void {
      if (event.key === 'Escape') {
        event.preventDefault();
        handleClose();
      }
    }

    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [isOpen, handleClose]);

  const handleUseCenter = useCallback(() => {
    locateRequestRef.current += 1;
    setLocationMode('center');
    setLocationMessage(
      'Точку взято з центру екрана. Можна переміщати карту — позначка використає актуальний центр.',
    );
  }, []);

  const activePoint = locationMode === 'gps' && gpsCoords ? gpsCoords : mapCenter;
  const coordsLabel = activePoint
    ? `${activePoint.lat.toFixed(5)}, ${activePoint.lng.toFixed(5)}`
    : null;

  const handlePublish = useCallback(async () => {
    if (isPublishing) return;
    if (!selectedLevel) {
      setError('Виберіть рівень трафіку.');
      return;
    }
    const point = locationMode === 'gps' && gpsCoords ? gpsCoords : mapCenter;
    if (!point) {
      setError('Не вдалося визначити точку на карті. Спробуйте ще раз.');
      return;
    }

    publishingRef.current = true;
    setIsPublishing(true);
    setError(null);
    let succeeded = false;
    try {
      await onPublish({
        level: selectedLevel,
        lat: point.lat,
        lng: point.lng,
        websiteUrl,
      });
      succeeded = true;
      setWebsiteUrl('');
      setIsSuccess(true);
      clearCloseTimer();
      closeTimerRef.current = window.setTimeout(() => {
        publishingRef.current = false;
        setIsOpen(false);
      }, 1400);
    } catch (cause: unknown) {
      setError(
        cause instanceof Error
          ? cause.message
          : 'Не вдалося зберегти позначку трафіку. Спробуйте ще раз.',
      );
    } finally {
      setIsPublishing(false);
      if (!succeeded) publishingRef.current = false;
    }
  }, [
    clearCloseTimer,
    gpsCoords,
    isPublishing,
    locationMode,
    mapCenter,
    onPublish,
    selectedLevel,
    websiteUrl,
  ]);

  const isCenterMode = isOpen && locationMode === 'center';

  return (
    <>
      {!isOpen && (
        <button
          type="button"
          onClick={handleOpen}
          aria-label="Позначити рівень трафіку"
          title="🚦 Позначити рівень трафіку"
          className="vialy-traffic-button pointer-events-auto inline-flex h-11 w-11 shrink-0 items-center justify-center rounded-full border border-sky-300 bg-linear-to-r from-sky-500 to-cyan-500 text-xl leading-none text-white shadow-[0_14px_35px_-10px_rgba(2,132,199,0.65)] transition hover:from-sky-600 hover:to-cyan-600 focus:outline-none focus-visible:ring-4 focus-visible:ring-sky-300/70 active:scale-95"
        >
          <span aria-hidden="true">🚦</span>
        </button>
      )}

      {isOpen && (
        <>
          {!isCenterMode && (
            <div
              className="vialy-traffic-backdrop fixed inset-0 z-40 bg-slate-900/25 backdrop-blur-[1px]"
              onClick={handleClose}
              aria-hidden="true"
            />
          )}

          <div className="vialy-traffic-sheet pointer-events-none fixed inset-x-0 bottom-3 z-50 flex justify-center px-3">
            <div
              role="dialog"
              aria-modal={isCenterMode ? undefined : true}
              aria-labelledby="traffic-report-title"
              className="vialy-traffic-modal pointer-events-auto w-full max-w-sm overflow-y-auto overscroll-contain rounded-2xl border border-slate-200 bg-white shadow-[0_24px_70px_-18px_rgba(15,23,42,0.55)]"
            >
              {isSuccess ? (
                <div className="px-5 py-7 text-center">
                  <div className="text-4xl" aria-hidden="true">
                    🚦
                  </div>
                  <h2
                    id="traffic-report-title"
                    className="mt-2 text-lg font-extrabold text-slate-900"
                  >
                    Позначку додано!
                  </h2>
                  <p className="mt-1 text-sm text-slate-600">
                    Водії бачитимуть рівень трафіку {TRAFFIC_REPORT_TTL_MINUTES} хвилин.
                  </p>
                </div>
              ) : (
                <div className="p-4">
                  <div className="flex items-start justify-between gap-3">
                    <div className="min-w-0">
                      <h2
                        id="traffic-report-title"
                        className="flex items-center gap-1.5 text-base font-extrabold leading-tight text-slate-900"
                      >
                        <span aria-hidden="true">🚦</span>
                        Трафік на дорозі
                      </h2>
                      <p className="mt-0.5 text-[11px] leading-snug text-slate-500">
                        Позначте, що зараз на вашій ділянці. Позначка діє{' '}
                        {TRAFFIC_REPORT_TTL_MINUTES} хв.
                      </p>
                    </div>
                    <button
                      type="button"
                      onClick={handleClose}
                      disabled={isPublishing}
                      aria-label="Закрити вікно позначки трафіку"
                      className="flex h-9 w-9 shrink-0 items-center justify-center rounded-full text-slate-400 transition hover:bg-slate-100 hover:text-slate-700 focus:outline-none focus-visible:ring-2 focus-visible:ring-sky-400 disabled:opacity-40"
                    >
                      <X className="h-4 w-4" aria-hidden="true" />
                    </button>
                  </div>

                  <div style={{ display: 'none' }} aria-hidden="true">
                    <label htmlFor="traffic-website-url">Ваш веб-сайт</label>
                    <input
                      id="traffic-website-url"
                      name="website_url"
                      type="text"
                      value={websiteUrl}
                      onChange={(event) => setWebsiteUrl(event.target.value)}
                      tabIndex={-1}
                      autoComplete="off"
                    />
                  </div>

                  <div className="mt-3 rounded-xl border border-slate-200 bg-slate-50/90 p-3">
                    <div className="flex items-start gap-2">
                      {locationMode === 'locating' ? (
                        <Loader2
                          className="mt-0.5 h-4 w-4 shrink-0 animate-spin text-sky-600"
                          aria-hidden="true"
                        />
                      ) : (
                        <MapPin className="mt-0.5 h-4 w-4 shrink-0 text-rose-500" aria-hidden="true" />
                      )}
                      <div className="min-w-0 flex-1">
                        <p className="text-xs font-semibold text-slate-800">
                          {locationMode === 'locating'
                            ? 'Визначаємо ваше місцезнаходження…'
                            : locationMode === 'gps'
                              ? 'Ваше місцезнаходження (GPS)'
                              : 'Точка — центр екрана'}
                        </p>
                        {coordsLabel && (
                          <p className="mt-0.5 font-mono text-[11px] tabular-nums text-slate-500">
                            {coordsLabel}
                          </p>
                        )}
                        {locationMessage && (
                          <p className="mt-1 text-[11px] leading-snug text-slate-600">
                            {locationMessage}
                          </p>
                        )}
                      </div>
                    </div>
                    <button
                      type="button"
                      onClick={handleUseCenter}
                      aria-pressed={locationMode === 'center'}
                      className={`mt-2 inline-flex min-h-9 w-full items-center justify-center gap-1.5 rounded-lg px-3 py-1.5 text-xs font-semibold transition focus:outline-none focus-visible:ring-2 focus-visible:ring-sky-400 ${
                        locationMode === 'center'
                          ? 'bg-rose-600 text-white shadow-sm'
                          : 'bg-white text-slate-700 ring-1 ring-slate-200 hover:bg-slate-100'
                      }`}
                    >
                      📍 Поставити в центрі екрану
                    </button>
                  </div>

                  <fieldset className="mt-3">
                    <legend className="text-[11px] font-bold uppercase tracking-[0.1em] text-slate-500">
                      Що зараз на дорозі?
                    </legend>
                    <div className="mt-1.5 grid grid-cols-3 gap-2">
                      {TRAFFIC_LEVELS.map((level) => {
                        const meta = TRAFFIC_LEVEL_META[level];
                        const isSelected = selectedLevel === level;
                        return (
                          <button
                            key={level}
                            type="button"
                            aria-pressed={isSelected}
                            title={meta.description}
                            onClick={() => {
                              setSelectedLevel(level);
                              setError(null);
                            }}
                            className={`flex min-h-[88px] flex-col items-center justify-center gap-1 rounded-xl border-2 px-1.5 py-2 text-center transition focus:outline-none focus-visible:ring-2 focus-visible:ring-sky-400 ${
                              isSelected
                                ? LEVEL_SELECTED_CLASSES[level]
                                : 'border-slate-200 bg-white text-slate-800 hover:border-slate-300 hover:bg-slate-50'
                            }`}
                          >
                            <span className="text-2xl leading-none" aria-hidden="true">
                              {meta.emoji}
                            </span>
                            <span className="text-xs font-bold leading-tight">{meta.label}</span>
                            <span className="text-[10px] leading-tight text-slate-500">
                              {meta.description}
                            </span>
                          </button>
                        );
                      })}
                    </div>
                  </fieldset>

                  {error && (
                    <div
                      role="alert"
                      className="mt-3 flex items-start gap-2 rounded-xl border border-red-200 bg-red-50 px-3 py-2 text-[11px] font-medium leading-snug text-red-700"
                    >
                      <AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0" aria-hidden="true" />
                      <span>{error}</span>
                    </div>
                  )}

                  <button
                    type="button"
                    onClick={() => void handlePublish()}
                    disabled={
                      !selectedLevel ||
                      isPublishing ||
                      locationMode === 'locating' ||
                      !activePoint
                    }
                    className="mt-3 flex min-h-12 w-full items-center justify-center gap-2 rounded-xl bg-linear-to-r from-sky-500 to-cyan-500 px-4 py-3 text-sm font-extrabold text-white shadow-lg shadow-sky-500/25 transition hover:from-sky-600 hover:to-cyan-600 focus:outline-none focus-visible:ring-4 focus-visible:ring-sky-300/60 disabled:cursor-not-allowed disabled:from-slate-300 disabled:to-slate-300 disabled:text-slate-500 disabled:shadow-none"
                  >
                    {isPublishing ? (
                      <>
                        <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" />
                        Зберігаємо…
                      </>
                    ) : (
                      'Позначити на карті'
                    )}
                  </button>
                  <p className="mt-1.5 text-center text-[10px] text-slate-400">
                    Позначка зникне автоматично через {TRAFFIC_REPORT_TTL_MINUTES} хвилин
                  </p>
                </div>
              )}
            </div>
          </div>

          {isCenterMode && (
            <div
              className="pointer-events-none fixed left-1/2 top-1/2 z-40 -translate-x-1/2 -translate-y-1/2"
              aria-hidden="true"
            >
              <div className="flex h-10 w-10 items-center justify-center rounded-full border-2 border-sky-500 bg-white/80 shadow-[0_0_0_6px_rgba(14,165,233,0.18)] backdrop-blur-sm">
                <span className="h-2.5 w-2.5 rounded-full bg-sky-500" />
              </div>
            </div>
          )}
        </>
      )}
    </>
  );
}
