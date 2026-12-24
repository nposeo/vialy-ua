'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import { AlertTriangle, ChevronDown, ChevronUp, Loader2, MapPin, X } from 'lucide-react';
import { supabaseStatus } from '@/lib/supabase';
import { validateCommentSpam } from '@/utils/spamFilter';
import {
  MAX_ROAD_EVENT_COMMENT_LENGTH,
  ROAD_EVENT_TYPES,
  ROAD_EVENT_TYPE_META,
  type RoadEventType,
} from '@/types/event';
import type { MapPoint } from '@/types/road';

interface AddEventModalProps {
  /** Актуальний центр карти (для режиму без GPS). */
  mapCenter: MapPoint | null;
  /** Публікує подію в Supabase і нараховує +15 балів водію. */
  onPublish: (input: {
    type: RoadEventType;
    lat: number;
    lng: number;
    comment: string;
    formOpenedAt: number;
    websiteUrl?: string;
  }) => Promise<{ pointsAwarded: number }>;
}

type LocationMode = 'locating' | 'gps' | 'center';

export default function AddEventModal({ mapCenter, onPublish }: AddEventModalProps) {
  const [isOpen, setIsOpen] = useState(false);
  const [selectedType, setSelectedType] = useState<RoadEventType | null>(null);
  const [comment, setComment] = useState('');
  const [websiteUrl, setWebsiteUrl] = useState('');
  const [locationMode, setLocationMode] = useState<LocationMode>('locating');
  const [gpsCoords, setGpsCoords] = useState<MapPoint | null>(null);
  const [locationMessage, setLocationMessage] = useState<string | null>(null);
  const [isPublishing, setIsPublishing] = useState(false);
  const [isMinimized, setIsMinimized] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [successPoints, setSuccessPoints] = useState<number | null>(null);
  const closeTimerRef = useRef<number | null>(null);
  const publishingRef = useRef(false);
  const locateRequestRef = useRef(0);
  const formOpenedAtRef = useRef<number>(0);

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

  // Визначаємо координати при відкритті: GPS, а якщо недоступний — центр карти.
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
    setSelectedType(null);
    setComment('');
    setWebsiteUrl('');
    formOpenedAtRef.current = Date.now();
    setError(null);
    setSuccessPoints(null);
    setIsPublishing(false);
    setIsMinimized(false);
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

  // Escape закриває вікно (крім моменту публікації).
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
      'Точку взято з центру екрана. Можна переміщати карту — публікація використає актуальний центр.',
    );
  }, []);

  const activePoint = locationMode === 'gps' && gpsCoords ? gpsCoords : mapCenter;
  const configurationError = supabaseStatus.configured
    ? null
    : (supabaseStatus.message ??
      'Створення подій недоступне: підключення до Supabase не налаштовано.');

  const handlePublish = useCallback(async () => {
    if (isPublishing) return;
    if (!selectedType) {
      setError('Виберіть тип події.');
      return;
    }
    if (configurationError) {
      setError(configurationError);
      return;
    }
    const point = locationMode === 'gps' && gpsCoords ? gpsCoords : mapCenter;
    if (!point) {
      setError('Не вдалося визначити точку на карті. Спробуйте ще раз.');
      return;
    }

    const safeComment = comment.trim().slice(0, MAX_ROAD_EVENT_COMMENT_LENGTH);
    const spamCheck = validateCommentSpam(safeComment, MAX_ROAD_EVENT_COMMENT_LENGTH);
    if (!spamCheck.ok) {
      setError(spamCheck.error ?? 'Коментар містить заборонений вміст.');
      return;
    }

    publishingRef.current = true;
    setIsPublishing(true);
    setError(null);
    let succeeded = false;
    try {
      const result = await onPublish({
        type: selectedType,
        lat: point.lat,
        lng: point.lng,
        comment: safeComment,
        formOpenedAt: formOpenedAtRef.current,
        websiteUrl,
      });
      succeeded = true;
      setWebsiteUrl('');
      formOpenedAtRef.current = Date.now();
      setSuccessPoints(result.pointsAwarded);
      clearCloseTimer();
      closeTimerRef.current = window.setTimeout(() => {
        publishingRef.current = false;
        setIsOpen(false);
      }, 1600);
    } catch (cause: unknown) {
      setError(
        cause instanceof Error
          ? cause.message
          : 'Не вдалося опублікувати подію. Перевірте з’єднання та спробуйте ще раз.',
      );
    } finally {
      setIsPublishing(false);
      if (!succeeded) publishingRef.current = false;
    }
  }, [
    clearCloseTimer,
    comment,
    configurationError,
    gpsCoords,
    isPublishing,
    locationMode,
    mapCenter,
    onPublish,
    selectedType,
    websiteUrl,
  ]);

  const isCenterMode = isOpen && locationMode === 'center';
  const coordsLabel = activePoint
    ? `${activePoint.lat.toFixed(5)}, ${activePoint.lng.toFixed(5)}`
    : null;

  return (
    <>
      {!isOpen && (
        <button
          type="button"
          onClick={handleOpen}
          aria-label="Додати подію на дорозі"
          className="vialy-add-event-button pointer-events-auto absolute bottom-28 right-4 z-[15] inline-flex min-h-12 items-center gap-1.5 rounded-full border border-amber-300 bg-linear-to-r from-amber-500 to-orange-500 px-4 py-2.5 text-sm font-extrabold text-white shadow-[0_14px_35px_-10px_rgba(234,88,12,0.65)] transition hover:from-amber-600 hover:to-orange-600 focus:outline-none focus-visible:ring-4 focus-visible:ring-amber-300/70 active:scale-95 md:bottom-28 md:right-5"
        >
          <span aria-hidden="true" className="text-base leading-none">
            ⚠️
          </span>
          <span>+ Подія</span>
        </button>
      )}

      {isOpen && (
        <>
          {!isCenterMode && (
            <div
              className="vialy-event-backdrop fixed inset-0 z-40 bg-slate-900/25 backdrop-blur-[1px]"
              onClick={handleClose}
              aria-hidden="true"
            />
          )}

          <div
            className="vialy-event-sheet vialy-event-sheet--bottom pointer-events-none fixed inset-x-0 bottom-3 z-50 flex justify-center px-3"
          >
            <div
              role="dialog"
              aria-modal={isCenterMode ? undefined : true}
              aria-labelledby="add-event-title"
              className={`vialy-event-modal pointer-events-auto w-full max-w-md overflow-y-auto overscroll-contain rounded-2xl border border-slate-200 bg-white shadow-[0_24px_70px_-18px_rgba(15,23,42,0.55)] ${
                isMinimized
                  ? ''
                  : isCenterMode
                    ? 'max-h-[38dvh]'
                    : 'max-h-[88dvh]'
              }`}
            >
              {successPoints !== null ? (
                <div className="px-5 py-7 text-center">
                  <div className="text-4xl" aria-hidden="true">
                    🎉
                  </div>
                  <h2 id="add-event-title" className="mt-2 text-lg font-extrabold text-slate-900">
                    Подію опубліковано!
                  </h2>
                  <p className="mt-1 text-sm text-slate-600">
                    Вона буде видима водіям на карті 4 години.
                  </p>
                  <p className="mt-3 inline-flex items-center gap-1.5 rounded-full bg-amber-50 px-3 py-1.5 text-sm font-bold text-amber-700 ring-1 ring-amber-200">
                    +{successPoints} балів водію
                  </p>
                </div>
              ) : (
                <div className="p-4">
                  <div className="flex items-start justify-between gap-3">
                    <div className="min-w-0">
                      <h2
                        id="add-event-title"
                        className="flex items-center gap-1.5 text-base font-extrabold leading-tight text-slate-900"
                      >
                        <AlertTriangle className="h-4 w-4 shrink-0 text-amber-500" aria-hidden="true" />
                        Подія на дорозі
                      </h2>
                      <p className="mt-0.5 text-[11px] leading-snug text-slate-500">
                        {isMinimized
                          ? 'Вікно згорнуто — перетягніть карту, щоб вибрати точку.'
                          : 'Попередьте водіїв на 4 години. Публікація додає +15 балів.'}
                      </p>
                    </div>
                    <div className="flex shrink-0 items-center gap-1">
                      {isCenterMode && (
                        <button
                          type="button"
                          onClick={() => setIsMinimized((minimized) => !minimized)}
                          disabled={isPublishing}
                          aria-expanded={!isMinimized}
                          aria-controls="add-event-form"
                          aria-label={
                            isMinimized
                              ? 'Розгорнути вікно події'
                              : 'Згорнути вікно, щоб рухати карту'
                          }
                          title={
                            isMinimized
                              ? 'Розгорнути вікно події'
                              : 'Згорнути, щоб рухати карту'
                          }
                          className="flex h-9 w-9 items-center justify-center rounded-full text-slate-500 transition hover:bg-slate-100 hover:text-slate-800 focus:outline-none focus-visible:ring-2 focus-visible:ring-blue-400 disabled:opacity-40"
                        >
                          {isMinimized ? (
                            <ChevronUp className="h-4 w-4" aria-hidden="true" />
                          ) : (
                            <ChevronDown className="h-4 w-4" aria-hidden="true" />
                          )}
                        </button>
                      )}
                      <button
                        type="button"
                        onClick={handleClose}
                        disabled={isPublishing}
                        aria-label="Закрити вікно події"
                        className="flex h-9 w-9 shrink-0 items-center justify-center rounded-full text-slate-400 transition hover:bg-slate-100 hover:text-slate-700 focus:outline-none focus-visible:ring-2 focus-visible:ring-blue-400 disabled:opacity-40"
                      >
                        <X className="h-4 w-4" aria-hidden="true" />
                      </button>
                    </div>
                  </div>

                  {isMinimized && (
                    <p className="mt-2 rounded-lg bg-slate-50 px-2.5 py-2 text-[11px] font-semibold leading-snug text-slate-600">
                      {coordsLabel
                        ? `Обрана точка: ${coordsLabel}. Натисніть ⌃, щоб продовжити.`
                        : 'Натисніть ⌃, щоб продовжити заповнення.'}
                    </p>
                  )}

                  {!isMinimized && (
                    <div id="add-event-form">
                  <div style={{ display: 'none' }} aria-hidden="true">
                    <label htmlFor="add-event-website-url">Ваш веб-сайт</label>
                    <input
                      id="add-event-website-url"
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
                        <Loader2 className="mt-0.5 h-4 w-4 shrink-0 animate-spin text-blue-600" aria-hidden="true" />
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
                        {locationMode === 'gps' && !locationMessage && (
                          <p className="mt-1 text-[11px] leading-snug text-slate-500">
                            Можна змінити точку на центр екрана.
                          </p>
                        )}
                      </div>
                    </div>
                    <button
                      type="button"
                      onClick={handleUseCenter}
                      aria-pressed={locationMode === 'center'}
                      className={`mt-2 inline-flex min-h-9 w-full items-center justify-center gap-1.5 rounded-lg px-3 py-1.5 text-xs font-semibold transition focus:outline-none focus-visible:ring-2 focus-visible:ring-blue-400 ${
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
                      Що сталося?
                    </legend>
                    <div className="mt-1.5 grid grid-cols-2 gap-1.5">
                      {ROAD_EVENT_TYPES.map((type) => {
                        const meta = ROAD_EVENT_TYPE_META[type];
                        const isSelected = selectedType === type;
                        return (
                          <button
                            key={type}
                            type="button"
                            aria-pressed={isSelected}
                            title={meta.description}
                            onClick={() => {
                              setSelectedType(type);
                              setError(null);
                            }}
                            className={`flex min-h-[50px] items-center gap-2 rounded-xl border px-2.5 py-2 text-left transition focus:outline-none focus-visible:ring-2 focus-visible:ring-blue-400 ${
                              type === 'police' ? 'col-span-2' : ''
                            } ${
                              isSelected
                                ? 'border-blue-500 bg-blue-50 text-blue-900 ring-2 ring-blue-200'
                                : 'border-slate-200 bg-white text-slate-800 hover:border-slate-300 hover:bg-slate-50'
                            }`}
                          >
                            <span className="text-xl leading-none" aria-hidden="true">
                              {meta.emoji}
                            </span>
                            <span className="min-w-0 text-xs font-semibold leading-snug">
                              {meta.label}
                            </span>
                          </button>
                        );
                      })}
                    </div>
                  </fieldset>

                  <div className="mt-3">
                    <div className="flex items-center justify-between gap-2">
                      <label
                        htmlFor="add-event-comment"
                        className="text-[11px] font-bold uppercase tracking-[0.1em] text-slate-500"
                      >
                        Коментар (необов’язково)
                      </label>
                      <span className="text-[10px] font-medium tabular-nums text-slate-400">
                        {comment.length}/{MAX_ROAD_EVENT_COMMENT_LENGTH}
                      </span>
                    </div>
                    <textarea
                      id="add-event-comment"
                      value={comment}
                      onChange={(event) =>
                        setComment(event.target.value.slice(0, MAX_ROAD_EVENT_COMMENT_LENGTH))
                      }
                      maxLength={MAX_ROAD_EVENT_COMMENT_LENGTH}
                      rows={2}
                      placeholder="Напр.: об’їзд праворуч, яма на середині смуги…"
                      className="mt-1 w-full resize-none rounded-xl border border-slate-200 bg-white px-3 py-2 text-sm text-slate-900 outline-none transition placeholder:text-slate-400 focus:border-blue-500 focus:ring-2 focus:ring-blue-100"
                    />
                  </div>

                  {(error || configurationError) && (
                    <div
                      role="alert"
                      className="mt-3 flex items-start gap-2 rounded-xl border border-red-200 bg-red-50 px-3 py-2 text-[11px] font-medium leading-snug text-red-700"
                    >
                      <AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0" aria-hidden="true" />
                      <span>{error ?? configurationError}</span>
                    </div>
                  )}

                  <button
                    type="button"
                    onClick={() => void handlePublish()}
                    disabled={
                      !selectedType ||
                      isPublishing ||
                      locationMode === 'locating' ||
                      !activePoint ||
                      Boolean(configurationError)
                    }
                    className="mt-3 flex min-h-12 w-full items-center justify-center gap-2 rounded-xl bg-linear-to-r from-amber-500 to-orange-500 px-4 py-3 text-sm font-extrabold text-white shadow-lg shadow-orange-500/25 transition hover:from-amber-600 hover:to-orange-600 focus:outline-none focus-visible:ring-4 focus-visible:ring-amber-300/60 disabled:cursor-not-allowed disabled:from-slate-300 disabled:to-slate-300 disabled:text-slate-500 disabled:shadow-none"
                  >
                    {isPublishing ? (
                      <>
                        <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" />
                        Публікуємо…
                      </>
                    ) : (
                      'Опублікувати на 4 год'
                    )}
                  </button>
                  <p className="mt-1.5 text-center text-[10px] text-slate-400">
                    +15 балів до рейтингу водія • подія зникне через 4 години
                  </p>
                    </div>
                  )}
                </div>
              )}
            </div>
          </div>

          {isCenterMode && (
            <div
              className="pointer-events-none fixed left-1/2 top-1/2 z-40 -translate-x-1/2 -translate-y-1/2"
              aria-hidden="true"
            >
              <div className="flex h-10 w-10 items-center justify-center rounded-full border-2 border-rose-500 bg-white/80 shadow-[0_0_0_6px_rgba(244,63,94,0.18)] backdrop-blur-sm">
                <span className="h-2.5 w-2.5 rounded-full bg-rose-500" />
              </div>
            </div>
          )}
        </>
      )}
    </>
  );
}
