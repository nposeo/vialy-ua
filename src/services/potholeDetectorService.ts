'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import {
  ROAD_MATCH_RADIUS_METERS,
  SENSITIVITY_META,
  SPEED_GATE_MPS,
  GravityHighPassFilter,
  buildDriveSummary,
  computeTrackDistanceKm,
  estimateSpeedMps,
  evaluateImpact,
  haversineMeters,
  snapToNearestRoad,
  type DetectorSensitivity,
  type DriveSummary,
  type GeoPoint,
  type PotholeImpact,
  type TrackPoint,
} from '@/lib/potholeDetector';
import type { MapPoint, RoadFeature } from '@/types/road';

export interface UsePotholeDetectorOptions {
  roads: readonly RoadFeature[];
  mapCenter: MapPoint | null;
  sensitivity: DetectorSensitivity;
  handTestMode: boolean;
}

export interface DriveSessionOutcome {
  summary: DriveSummary;
  /** Усі сильні удари поїздки (для маркерів вибоїн). */
  impacts: PotholeImpact[];
  sessionId: string;
  startedAt: number;
  finishedAt: number;
}

export interface UsePotholeDetectorResult {
  isRunning: boolean;
  isStarting: boolean;
  error: string | null;
  sensorWarning: string | null;
  locationWarning: string | null;
  speedKmh: number;
  liveMagnitude: number;
  strongImpacts: PotholeImpact[];
  distanceKm: number;
  flashSeverity: 'medium' | 'high' | null;
  flashNonce: number;
  sensorDetected: boolean;
  wakeLockActive: boolean;
  start: () => Promise<boolean>;
  stop: () => DriveSessionOutcome;
  simulateImpact: (kind?: 'medium' | 'high') => void;
  clearError: () => void;
}

interface WakeLockSentinelLike {
  release: () => Promise<void>;
  released?: boolean;
}

interface MotionPermissionEvent {
  requestPermission?: () => Promise<'granted' | 'denied'>;
}

function getMotionEventCtor(): MotionPermissionEvent | null {
  if (typeof window === 'undefined') return null;
  const ctor = (window as unknown as { DeviceMotionEvent?: MotionPermissionEvent })
    .DeviceMotionEvent;
  return ctor ?? null;
}

function hasDeviceMotionSupport(): boolean {
  return typeof window !== 'undefined' && 'DeviceMotionEvent' in window;
}

/**
 * Запитує доступ до акселерометра. iOS Safari вимагає, щоб
 * `requestPermission()` викликався синхронно в обробнику жесту користувача
 * (до будь-якого `await`), тому тут навмисно немає async/await до виклику.
 */
function requestMotionPermission(): Promise<'granted' | 'denied' | 'unsupported'> {
  const ctor = getMotionEventCtor();
  if (!hasDeviceMotionSupport() || !ctor) return Promise.resolve('unsupported');

  if (typeof ctor.requestPermission === 'function') {
    let request: Promise<'granted' | 'denied'>;
    try {
      request = ctor.requestPermission();
    } catch {
      return Promise.resolve('denied');
    }
    return request.then(
      (result) => (result === 'granted' ? 'granted' : 'denied'),
      () => 'denied',
    );
  }

  return Promise.resolve('granted');
}

function createUuid(): string {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
    return crypto.randomUUID();
  }
  const bytes = new Uint8Array(16);
  if (typeof crypto !== 'undefined' && typeof crypto.getRandomValues === 'function') {
    crypto.getRandomValues(bytes);
  } else {
    for (let index = 0; index < bytes.length; index += 1) {
      bytes[index] = Math.floor(Math.random() * 256);
    }
  }
  bytes[6] = (bytes[6] & 0x0f) | 0x40;
  bytes[8] = (bytes[8] & 0x3f) | 0x80;
  const hex = Array.from(bytes, (value) => value.toString(16).padStart(2, '0')).join('');
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
}

function getAudioContextCtor(): typeof AudioContext | null {
  if (typeof window === 'undefined') return null;
  const scope = window as unknown as {
    AudioContext?: typeof AudioContext;
    webkitAudioContext?: typeof AudioContext;
  };
  return scope.AudioContext ?? scope.webkitAudioContext ?? null;
}

/**
 * Браузерний детектор ям: слухає DeviceMotion апаратним акселерометром
 * і GPS, фільтрує швидкість/гравітацію/дребезг, а на завершенні групує
 * сильні удари по ділянках roads.geojson.
 */
export function usePotholeDetector(options: UsePotholeDetectorOptions): UsePotholeDetectorResult {
  const { roads, mapCenter, sensitivity, handTestMode } = options;

  const [isRunning, setIsRunning] = useState(false);
  const [isStarting, setIsStarting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [sensorWarning, setSensorWarning] = useState<string | null>(null);
  const [locationWarning, setLocationWarning] = useState<string | null>(null);
  const [speedKmh, setSpeedKmh] = useState(0);
  const [liveMagnitude, setLiveMagnitude] = useState(0);
  const [strongImpacts, setStrongImpacts] = useState<PotholeImpact[]>([]);
  const [distanceKm, setDistanceKm] = useState(0);
  const [flashSeverity, setFlashSeverity] = useState<'medium' | 'high' | null>(null);
  const [flashNonce, setFlashNonce] = useState(0);
  const [sensorDetected, setSensorDetected] = useState(false);
  const [wakeLockActive, setWakeLockActive] = useState(false);

  const roadsRef = useRef(roads);
  const mapCenterRef = useRef(mapCenter);
  const sensitivityRef = useRef(sensitivity);
  const handTestModeRef = useRef(handTestMode);

  useEffect(() => {
    roadsRef.current = roads;
  }, [roads]);
  useEffect(() => {
    mapCenterRef.current = mapCenter;
  }, [mapCenter]);
  useEffect(() => {
    sensitivityRef.current = sensitivity;
  }, [sensitivity]);
  useEffect(() => {
    handTestModeRef.current = handTestMode;
  }, [handTestMode]);

  const runningRef = useRef(false);
  const filterRef = useRef(new GravityHighPassFilter(0.9));
  const impactsRef = useRef<PotholeImpact[]>([]);
  const trackRef = useRef<TrackPoint[]>([]);
  const positionRef = useRef<GeoPoint | null>(null);
  const speedRef = useRef(0);
  const lastGeoRef = useRef<{ point: GeoPoint; timestamp: number } | null>(null);
  const lastImpactAtRef = useRef(0);
  const lastLiveUiAtRef = useRef(0);
  const sensorDetectedRef = useRef(false);
  const startedAtRef = useRef(0);
  const sessionIdRef = useRef('');
  const watchIdRef = useRef<number | null>(null);
  const wakeLockRef = useRef<WakeLockSentinelLike | null>(null);
  const audioCtxRef = useRef<AudioContext | null>(null);
  const flashTimerRef = useRef<number | null>(null);
  const startTokenRef = useRef(0);

  const showFlash = useCallback((severity: 'medium' | 'high') => {
    setFlashSeverity(severity);
    setFlashNonce((value) => value + 1);
    if (flashTimerRef.current !== null) {
      window.clearTimeout(flashTimerRef.current);
    }
    flashTimerRef.current = window.setTimeout(
      () => {
        setFlashSeverity(null);
        flashTimerRef.current = null;
      },
      severity === 'high' ? 1500 : 900,
    );
  }, []);

  const playSevereBeep = useCallback(() => {
    const context = audioCtxRef.current;
    if (!context) return;
    try {
      if (context.state === 'suspended') void context.resume();
      const now = context.currentTime;
      const oscillator = context.createOscillator();
      const gain = context.createGain();
      oscillator.type = 'sine';
      oscillator.frequency.setValueAtTime(740, now);
      oscillator.frequency.setValueAtTime(520, now + 0.09);
      gain.gain.setValueAtTime(0.0001, now);
      gain.gain.exponentialRampToValueAtTime(0.11, now + 0.012);
      gain.gain.exponentialRampToValueAtTime(0.0001, now + 0.19);
      oscillator.connect(gain);
      gain.connect(context.destination);
      oscillator.start(now);
      oscillator.stop(now + 0.21);
    } catch {
      // Звук — необов'язкова підказка; якщо Web Audio недоступний, працюємо без нього.
    }
  }, []);

  const processMagnitude = useCallback(
    (
      magnitude: number,
      extra?: { bypassSpeed?: boolean; position?: GeoPoint | null },
    ) => {
      if (!runningRef.current) return;

      const nowMs = Date.now();
      const bypassSpeed = Boolean(extra?.bypassSpeed);
      const fallbackCenter = mapCenterRef.current
        ? { lat: mapCenterRef.current.lat, lng: mapCenterRef.current.lng }
        : null;
      const position =
        extra?.position ?? positionRef.current ?? (bypassSpeed || handTestModeRef.current ? fallbackCenter : null);
      const speedMps = bypassSpeed
        ? Math.max(speedRef.current, SPEED_GATE_MPS + 2)
        : speedRef.current;

      const evaluation = evaluateImpact({
        magnitude,
        speedMps,
        nowMs,
        lastImpactAtMs: lastImpactAtRef.current,
        sensitivity: sensitivityRef.current,
        handTestMode: handTestModeRef.current || bypassSpeed,
        position,
      });

      if (!evaluation.accepted) return;

      lastImpactAtRef.current = nowMs;

      if (typeof navigator !== 'undefined' && typeof navigator.vibrate === 'function') {
        try {
          navigator.vibrate(evaluation.severity === 'high' ? [120, 60, 120] : 60);
        } catch {
          // Вібрація не підтримується — не заважаємо фіксації.
        }
      }

      if (evaluation.severity === 'medium') {
        showFlash('medium');
        return;
      }

      if (evaluation.shouldRecord && evaluation.impact) {
        impactsRef.current = [...impactsRef.current, evaluation.impact];
        setStrongImpacts(impactsRef.current);
        showFlash('high');
        playSevereBeep();
      }
    },
    [playSevereBeep, showFlash],
  );

  const handleDeviceMotion = useCallback(
    (event: DeviceMotionEvent) => {
      if (!runningRef.current) return;

      const magnitude = filterRef.current.magnitudeFromDeviceMotion(
        event.acceleration,
        event.accelerationIncludingGravity,
      );
      const nowMs = Date.now();

      if (!sensorDetectedRef.current && magnitude > 0.15) {
        sensorDetectedRef.current = true;
        setSensorDetected(true);
      }

      if (nowMs - lastLiveUiAtRef.current >= 40) {
        lastLiveUiAtRef.current = nowMs;
        setLiveMagnitude(magnitude);
      }

      if (magnitude <= 0) return;
      processMagnitude(magnitude);
    },
    [processMagnitude],
  );

  const handlePosition = useCallback((position: GeolocationPosition) => {
    if (!runningRef.current) return;

    const lat = position.coords.latitude;
    const lng = position.coords.longitude;
    if (!Number.isFinite(lat) || !Number.isFinite(lng)) return;

    const point: GeoPoint = { lat, lng };
    const timestamp = Number.isFinite(position.timestamp) ? position.timestamp : Date.now();
    positionRef.current = point;

    const rawSpeed = position.coords.speed;
    let speedMps =
      typeof rawSpeed === 'number' && Number.isFinite(rawSpeed) && rawSpeed >= 0
        ? rawSpeed
        : estimateSpeedMps(lastGeoRef.current, { point, timestamp });

    if (!Number.isFinite(speedMps) || speedMps < 0) speedMps = 0;
    speedRef.current = speedMps;
    setSpeedKmh(Math.round(speedMps * 3.6));

    const track = trackRef.current;
    const lastPoint = track[track.length - 1];
    lastGeoRef.current = { point, timestamp };

    if (!lastPoint || haversineMeters(lastPoint, point) >= 2) {
      const nextTrack = [...track, { lat, lng, timestamp, speed: speedMps }];
      trackRef.current = nextTrack;
      setDistanceKm(computeTrackDistanceKm(nextTrack));
    }
  }, []);

  const acquireWakeLock = useCallback(async () => {
    if (typeof navigator === 'undefined') return;
    const wakeLock = (
      navigator as Navigator & {
        wakeLock?: { request: (type: 'screen') => Promise<WakeLockSentinelLike> };
      }
    ).wakeLock;
    if (!wakeLock) return;

    try {
      const sentinel = await wakeLock.request('screen');
      if (!runningRef.current) {
        void sentinel.release().catch(() => undefined);
        return;
      }
      const previous = wakeLockRef.current;
      if (previous && previous !== sentinel) {
        wakeLockRef.current = null;
        void previous.release().catch(() => undefined);
      }
      wakeLockRef.current = sentinel;
      setWakeLockActive(true);
    } catch {
      setWakeLockActive(false);
    }
  }, []);

  const handleVisibilityChange = useCallback(() => {
    if (
      runningRef.current &&
      typeof document !== 'undefined' &&
      document.visibilityState === 'visible'
    ) {
      void acquireWakeLock();
    }
  }, [acquireWakeLock]);

  const cleanupResources = useCallback(() => {
    // Інвалідуємо незавершений start(), щоб він не залишив ресурси після stop/unmount.
    startTokenRef.current += 1;
    runningRef.current = false;

    if (watchIdRef.current !== null && typeof navigator !== 'undefined' && navigator.geolocation) {
      navigator.geolocation.clearWatch(watchIdRef.current);
      watchIdRef.current = null;
    }

    if (typeof window !== 'undefined') {
      window.removeEventListener('devicemotion', handleDeviceMotion);
    }
    if (typeof document !== 'undefined') {
      document.removeEventListener('visibilitychange', handleVisibilityChange);
    }

    if (wakeLockRef.current) {
      const sentinel = wakeLockRef.current;
      wakeLockRef.current = null;
      void sentinel.release().catch(() => undefined);
    }
    setWakeLockActive(false);

    if (audioCtxRef.current) {
      const context = audioCtxRef.current;
      audioCtxRef.current = null;
      void context.close().catch(() => undefined);
    }

    if (flashTimerRef.current !== null) {
      if (typeof window !== 'undefined') {
        window.clearTimeout(flashTimerRef.current);
      }
      flashTimerRef.current = null;
    }
  }, [handleDeviceMotion, handleVisibilityChange]);

  const start = useCallback(async (): Promise<boolean> => {
    if (runningRef.current) return true;

    const token = ++startTokenRef.current;
    setIsStarting(true);
    setError(null);
    setSensorWarning(null);
    setLocationWarning(null);

    try {
      // requestMotionPermission() синхронно викликає deviceMotionEvent.requestPermission()
      // до першого await — це вимога iOS Safari.
      const permission = await requestMotionPermission();
      if (startTokenRef.current !== token) return false;
      if (permission === 'denied') {
        // На ПК або без дозволу детектор працює в режимі GPS + симуляції удару.
        setSensorWarning(
          'Доступ до акселерометра недоступний або заборонено. Удари не фіксуватимуться автоматично — увімкніть рух пристрою в налаштуваннях браузера.',
        );
      } else if (permission === 'unsupported') {
        setSensorWarning(
          'Браузер не підтримує акселерометр. Доступна лише симуляція удару та GPS-трек.',
        );
      }

      filterRef.current.reset();
      impactsRef.current = [];
      trackRef.current = [];
      positionRef.current = null;
      speedRef.current = 0;
      lastGeoRef.current = null;
      lastImpactAtRef.current = 0;
      lastLiveUiAtRef.current = 0;
      sensorDetectedRef.current = false;
      startedAtRef.current = Date.now();
      sessionIdRef.current = createUuid();

      setStrongImpacts([]);
      setSpeedKmh(0);
      setLiveMagnitude(0);
      setDistanceKm(0);
      setFlashSeverity(null);
      setSensorDetected(false);
      setWakeLockActive(false);

      const AudioCtor = getAudioContextCtor();
      if (AudioCtor) {
        try {
          audioCtxRef.current = new AudioCtor();
        } catch {
          audioCtxRef.current = null;
        }
      }

      runningRef.current = true;
      setIsRunning(true);

      if (typeof window !== 'undefined') {
        window.addEventListener('devicemotion', handleDeviceMotion);
      }
      if (typeof document !== 'undefined') {
        document.addEventListener('visibilitychange', handleVisibilityChange);
      }

      if (typeof navigator !== 'undefined' && 'geolocation' in navigator && navigator.geolocation) {
        try {
          watchIdRef.current = navigator.geolocation.watchPosition(
            handlePosition,
            (geoError) => {
              if (geoError.code === 1) {
                setLocationWarning(
                  'Немає доступу до GPS. Увімкніть геолокацію для прив’язки ям до трас.',
                );
              } else {
                setLocationWarning('GPS поки недоступний — очікуємо сигнал супутників.');
              }
            },
            { enableHighAccuracy: true, maximumAge: 1000, timeout: 15_000 },
          );
        } catch {
          setLocationWarning('Не вдалося запустити GPS. Перевірте дозволи геолокації.');
        }
      } else {
        setLocationWarning('Браузер не підтримує геолокацію.');
      }

      await acquireWakeLock();
      if (startTokenRef.current !== token) {
        // Поїздку зупинили або компонент розмонтували, поки чекали дозволи.
        cleanupResources();
        return false;
      }
      return true;
    } finally {
      setIsStarting(false);
    }
  }, [
    acquireWakeLock,
    cleanupResources,
    handleDeviceMotion,
    handlePosition,
    handleVisibilityChange,
  ]);

  const stop = useCallback((): DriveSessionOutcome => {
    const finishedAt = Date.now();
    const startedAt = startedAtRef.current || finishedAt;
    const sessionId = sessionIdRef.current;
    const impacts = [...impactsRef.current];
    const summary = buildDriveSummary(
      impacts,
      trackRef.current,
      roadsRef.current,
      ROAD_MATCH_RADIUS_METERS,
    );

    cleanupResources();
    setIsRunning(false);
    setLiveMagnitude(0);
    setSpeedKmh(0);
    setDistanceKm(0);
    setStrongImpacts([]);
    setFlashSeverity(null);
    setLocationWarning(null);
    setSensorWarning(null);

    return { summary, impacts, sessionId, startedAt, finishedAt };
  }, [cleanupResources]);

  const simulateImpact = useCallback(
    (kind: 'medium' | 'high' = 'high') => {
      if (!runningRef.current) return;
      const meta = SENSITIVITY_META[sensitivityRef.current] ?? SENSITIVITY_META.medium;
      const magnitude =
        kind === 'medium' ? meta.mediumThreshold + 2 : meta.highThreshold + 8;
      const fallbackCenter = mapCenterRef.current
        ? { lat: mapCenterRef.current.lat, lng: mapCenterRef.current.lng }
        : null;
      const fallbackPosition =
        !positionRef.current && fallbackCenter
          ? snapToNearestRoad(fallbackCenter, roadsRef.current, 5000)
          : null;
      processMagnitude(magnitude, {
        bypassSpeed: true,
        position: positionRef.current ?? fallbackPosition ?? fallbackCenter,
      });
    },
    [processMagnitude],
  );

  const clearError = useCallback(() => setError(null), []);

  useEffect(() => {
    return () => {
      // Прибираємо всі ресурси й на випадок розмонтування посеред запуску/поїздки.
      cleanupResources();
    };
  }, [cleanupResources]);

  return {
    isRunning,
    isStarting,
    error,
    sensorWarning,
    locationWarning,
    speedKmh,
    liveMagnitude,
    strongImpacts,
    distanceKm,
    flashSeverity,
    flashNonce,
    sensorDetected,
    wakeLockActive,
    start,
    stop,
    simulateImpact,
    clearError,
  };
}
