'use client';

import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { FeatureCollection, Geometry, LineString } from 'geojson';
import {
  AlertTriangle,
  CircleDollarSign,
  HelpCircle,
  Loader2,
  MessageSquare,
  Zap,
} from 'lucide-react';
import AddEventModal from '@/components/AddEventModal';
import AlertsLayer from '@/components/AlertsLayer';
import AuthAccountButton from '@/components/AuthAccountButton';
import AuthModal from '@/components/AuthModal';
import UserProfileModal from '@/components/UserProfileModal';
import BridgeDrawer from '@/components/BridgeDrawer';
import BridgesModal from '@/components/BridgesModal';
import DriveModeModal from '@/components/DriveModeModal';
import DriverChatModal from '@/components/DriverChatModal';
import FeedbackModal from '@/components/FeedbackModal';
import InstallPwaBanner from '@/components/InstallPwaBanner';
import LeaderboardModal from '@/components/LeaderboardModal';
import MapCanvas from '@/components/MapCanvas';
import MapLegend from '@/components/MapLegend';
import PaintRoadMode from '@/components/PaintRoadMode';
import PowerOutageModal from '@/components/PowerOutageModal';
import SupportModal from '@/components/SupportModal';
import TrafficReportModal from '@/components/TrafficReportModal';
import {
  DEFAULT_APP_SETTINGS,
  normalizeAppSettings,
  type AppSettings,
} from '@/lib/appSettings';
import RoadDrawer from '@/components/RoadDrawer';
import SearchPanel from '@/components/SearchPanel';
import ServiceWorkerRegistrar from '@/components/ServiceWorkerRegistrar';
import { supabaseStatus } from '@/lib/supabase';
import { fetchBridges } from '@/services/bridgesService';
import { normalizeCameras } from '@/services/camerasService';
import { countClosedBridges, type Bridge } from '@/types/bridge';
import {
  createRoadEvent,
  fetchActiveRoadEvents,
  flagRoadEvent,
  voteRoadEvent,
} from '@/services/eventsService';
import {
  getOrCreateDeviceId,
  getOrCreateDriverProfile,
  rotateDeviceId,
  setStoredDeviceId,
  updateDriverNickname,
} from '@/services/gamificationService';
import {
  fetchAuthProfile,
  logoutAuth,
  type AuthProfileResult,
  type LinkedAccounts,
} from '@/services/authService';
import { fetchRoadRatings, submitRoadReport } from '@/services/ratingsService';
import { createTrafficReport, fetchTrafficReports } from '@/services/trafficService';
import { findNearestRoad } from '@/lib/traffic';
import type { TrafficLevel, TrafficReport } from '@/types/traffic';
import type { PublishDriveSessionResult } from '@/services/driveModeService';
import type { DriverFix } from '@/services/navigationService';
import {
  DEFAULT_PAINT_STATUS_ID,
  MAX_PAINT_ROAD_IDS,
  fetchPaintRouteGeometry,
  findPaintSegmentsAlongRoute,
  formatPaintSuccessNotice,
  getPaintStatus,
  submitRoadPaint,
  type PaintSelectionMode,
  type PaintStatusId,
} from '@/services/roadPaintService';
import {
  buildRouteAlternatives,
  pickBestRoute,
  recalculateRouteMetrics,
} from '@/services/routingService';
import {
  getAlternativeRoutes,
  getCycledAltIndex,
  getShortestRoute,
} from '@/lib/routeAlternatives';
import type { CamerasData } from '@/types/camera';
import type { DriverProfile } from '@/types/gamification';
import type { RoutePoi } from '@/types/poi';
import {
  isRoadEventActive,
  type RoadEvent,
  type RoadEventType,
  type RoadEventVote,
} from '@/types/event';
import {
  getRoadClassFromRef,
  getRouteProfile,
  type GeocodingResult,
  type MapPoint,
  type RoadClass,
  type RoadFeature,
  type RoadProperties,
  type RoadRatingRecord,
  type RoadsData,
  type ReportTag,
  type RouteAlternative,
  type RouteMode,
} from '@/types/road';

const MY_LOCATION_ID = 'my-location';
const MY_LOCATION_LABEL = 'Моє місцезнаходження';

/** Формує віртуальний пункт «Моє місцезнаходження» з GPS-координат. */
function buildMyLocation(point: MapPoint | null): GeocodingResult | null {
  if (!point || !Number.isFinite(point.lng) || !Number.isFinite(point.lat)) return null;
  return {
    id: MY_LOCATION_ID,
    label: MY_LOCATION_LABEL,
    name: MY_LOCATION_LABEL,
    details: `${point.lat.toFixed(5)}, ${point.lng.toFixed(5)}`,
    lng: point.lng,
    lat: point.lat,
  };
}

const ROUTING_ERROR_MESSAGE =
  'Не вдалося побудувати маршрут. Перевірте з’єднання з інтернетом або спробуйте ще раз.';
const ROADS_FORMAT_ERROR = 'Файл /roads.geojson порожній або має некоректний формат';
const RATINGS_LOAD_ERROR =
  'Не вдалося завантажити оцінки з бази даних. Показано демонстраційні оцінки.';

type RatingsStatus = 'loading' | 'ready' | 'error';

/** Зчитує початкову ділянку з адреси (?road={id}) у браузері. */
function readRoadIdFromLocation(): string | null {
  if (typeof window === 'undefined') return null;
  const value = new URLSearchParams(window.location.search).get('road');
  const trimmed = value?.trim();
  return trimmed ? trimmed : null;
}

/** Зчитує номер траси для фокусу на всій трасі з адреси (?ref={ref}). */
function readRoadRefFromLocation(): string | null {
  if (typeof window === 'undefined') return null;
  const value = new URLSearchParams(window.location.search).get('ref');
  const trimmed = value?.trim();
  return trimmed ? trimmed : null;
}

/** Оновлює адресний рядок без перезавантаження та без додавання історії. */
function syncRoadUrl(roadId: string | null): void {
  if (typeof window === 'undefined') return;
  try {
    const url = new URL(window.location.href);
    if (roadId) {
      url.searchParams.set('road', roadId);
    } else {
      url.searchParams.delete('road');
    }
    window.history.replaceState(
      window.history.state,
      '',
      `${url.pathname}${url.search}${url.hash}`,
    );
  } catch {
    // Якщо history API недоступний, посиланням на ділянку просто не оновиться.
  }
}

/** Перевіряє та нормалізує GeoJSON перед використанням у застосунку. */
function normalizeRoads(data: unknown): RoadsData | null {
  if (!data || typeof data !== 'object') return null;

  const collection = data as { type?: unknown; features?: unknown };
  if (collection.type !== 'FeatureCollection' || !Array.isArray(collection.features)) {
    return null;
  }

  const features: RoadFeature[] = [];

  collection.features.forEach((raw: unknown, index: number) => {
    if (!raw || typeof raw !== 'object') return;

    const candidate = raw as {
      id?: string | number;
      geometry?: { type?: string; coordinates?: unknown };
      properties?: Partial<Record<keyof RoadProperties | 'reportsCount', unknown>> | null;
    };
    const geometry = candidate.geometry;

    if (
      geometry?.type !== 'LineString' ||
      !Array.isArray(geometry.coordinates) ||
      geometry.coordinates.length < 2
    ) {
      return;
    }

    const props = candidate.properties ?? {};
    const ratingRaw = Number(props.rating);
    const countRaw = Number(props.reportsCount ?? props.ratingsCount);
    const id = String(candidate.id ?? props.id ?? `road-${index}`);
    const ref = typeof props.ref === 'string' && props.ref.trim() ? props.ref.trim() : 'Без номера';
    const roadClassRaw = typeof props.roadClass === 'string' ? props.roadClass.toUpperCase() : '';
    const roadClass: RoadClass | undefined =
      roadClassRaw === 'M' ||
      roadClassRaw === 'H' ||
      roadClassRaw === 'P' ||
      roadClassRaw === 'T' ||
      roadClassRaw === 'S' ||
      roadClassRaw === 'L'
        ? roadClassRaw
        : (getRoadClassFromRef(ref) ?? undefined);

    features.push({
      type: 'Feature',
      id,
      geometry: geometry as unknown as RoadFeature['geometry'],
      properties: {
        id,
        ref,
        roadClass,
        name:
          typeof props.name === 'string' && props.name.trim() ? props.name.trim() : 'Ділянка дороги',
        region:
          typeof props.region === 'string' && props.region.trim() ? props.region.trim() : 'Україна',
        rating: Number.isFinite(ratingRaw) ? Math.min(5, Math.max(1, ratingRaw)) : 3,
        ratingsCount: Number.isFinite(countRaw) && countRaw > 0 ? Math.floor(countRaw) : 0,
      },
    });
  });

  if (features.length === 0) return null;
  return { type: 'FeatureCollection', features };
}

export default function HomeClient() {
  const [baseRoads, setBaseRoads] = useState<RoadsData | null>(null);
  // L-дороги (tertiary), підвантажені чанками 1°×1° при наближенні карти.
  const [localRoads, setLocalRoads] = useState<RoadFeature[]>([]);
  const knownLocalRoadIdsRef = useRef<Set<string>>(new Set());
  const [roadsError, setRoadsError] = useState<string | null>(null);

  const [remoteRatings, setRemoteRatings] = useState<ReadonlyMap<string, RoadRatingRecord>>(
    () => new Map(),
  );
  const [localRatings, setLocalRatings] = useState<ReadonlyMap<string, RoadRatingRecord>>(
    () => new Map(),
  );
  const [ratingsStatus, setRatingsStatus] = useState<RatingsStatus>(
    supabaseStatus.configured ? 'loading' : 'error',
  );
  const [ratingsError, setRatingsError] = useState<string | null>(
    supabaseStatus.configured ? null : (supabaseStatus.message ?? RATINGS_LOAD_ERROR),
  );
  const [ratingsRetryToken, setRatingsRetryToken] = useState(0);

  const [origin, setOrigin] = useState<GeocodingResult | null>(null);
  const [destination, setDestination] = useState<GeocodingResult | null>(null);
  const [originQuery, setOriginQuery] = useState('');
  const [destinationQuery, setDestinationQuery] = useState('');
  // Останні GPS-координати водія («Моє місцезнаходження») з MapCanvas (етап 14).
  const [driverLocation, setDriverLocation] = useState<MapPoint | null>(null);
  const driverLocationRef = useRef<MapPoint | null>(null);
  // Чи користувач уже редагував поле «Звідки» — після цього GPS не підставляє
  // «Моє місцезнаходження» повторно.
  const hasUserEditedOriginRef = useRef(false);

  const [mode, setMode] = useState<RouteMode>('fast');
  const [routes, setRoutes] = useState<RouteAlternative[]>([]);
  // Маршрут, який користувач явно обрав кліком по сірій альтернативі на карті.
  const [selectedRouteOverride, setSelectedRouteOverride] = useState<string | null>(null);
  // Етап 21: режим перебору альтернативних варіантів кнопкою «А».
  const [isAlternativeMode, setIsAlternativeMode] = useState(false);
  const [altIndex, setAltIndex] = useState(0);
  const [poiFocus, setPoiFocus] = useState<{ poi: RoutePoi; requestId: number } | null>(null);
  const poiFocusRequestRef = useRef(0);
  const [isRouting, setIsRouting] = useState(false);
  const [routingError, setRoutingError] = useState<string | null>(null);
  const [retryToken, setRetryToken] = useState(0);

  const [selectedRoadId, setSelectedRoadId] = useState<string | null>(readRoadIdFromLocation);
  const [focusRoadId, setFocusRoadId] = useState<string | null>(readRoadIdFromLocation);
  const [focusRoadRef, setFocusRoadRef] = useState<string | null>(readRoadRefFromLocation);
  const [installBannerVisible, setInstallBannerVisible] = useState(false);

  // Під час клієнтського переходу на головну (наприклад, кнопкою «Показати на карті»
  // з каталогу /roads) Next.js оновлює адресу вже після першого рендеру HomeClient,
  // тому початкові useState могли не побачити ?road=/?ref=. Доганяємо параметри тут.
  useEffect(() => {
    const urlRoadId = readRoadIdFromLocation();
    if (urlRoadId) {
      // eslint-disable-next-line react-hooks/set-state-in-effect -- синхронізація з URL після клієнтської навігації Next.js
      setSelectedRoadId((previous) => previous ?? urlRoadId);
      setFocusRoadId((previous) => previous ?? urlRoadId);
    }
    const urlRoadRef = readRoadRefFromLocation();
    if (urlRoadRef) {
      setFocusRoadRef((previous) => previous ?? urlRoadRef);
    }
  }, []);

  const [cameras, setCameras] = useState<CamerasData | null>(null);
  const [showCameras, setShowCameras] = useState(true);

  // Етап 18: налаштування застосунку, модалки фідбеку/підтримки й шар тривог.
  const [appSettings, setAppSettings] = useState<AppSettings>(() => ({
    ...DEFAULT_APP_SETTINGS,
  }));
  const [feedbackOpen, setFeedbackOpen] = useState(false);
  const [supportOpen, setSupportOpen] = useState(false);
  const [powerOutagesOpen, setPowerOutagesOpen] = useState(false);
  const [driverChatOpen, setDriverChatOpen] = useState(false);
  const [searchPanelCollapsed, setSearchPanelCollapsed] = useState(true);
  const [deadReckoningRequest, setDeadReckoningRequest] = useState(0);
  const handleStartDeadReckoningFromPanel = useCallback(() => {
    setSearchPanelCollapsed(true);
    setDeadReckoningRequest((request) => request + 1);
  }, []);
  const handleDeadReckoningChange = useCallback((active: boolean) => {
    // Етап 19: на старті «Їхати без GPS» згортаємо велику картку маршруту.
    if (active) setSearchPanelCollapsed(true);
  }, []);
  const [showAlerts, setShowAlerts] = useState(false);
  const [alertsRegions, setAlertsRegions] = useState<FeatureCollection<
    Geometry,
    { name?: string }
  > | null>(null);
  const [activeAlertRegions, setActiveAlertRegions] = useState<string[]>([]);

  // Етап 21: шар заторів/трафіку і позначки рівня трафіку водіїв.
  const [showTraffic, setShowTraffic] = useState(false);
  const [trafficReports, setTrafficReports] = useState<TrafficReport[]>([]);

  // Живі події на дорогах (етап 7) і центр карти для публікації без GPS.
  const [roadEvents, setRoadEvents] = useState<RoadEvent[]>([]);
  const [mapCenter, setMapCenter] = useState<MapPoint | null>(null);
  const roadEventsRef = useRef<RoadEvent[]>([]);
  useEffect(() => {
    roadEventsRef.current = roadEvents;
  }, [roadEvents]);

  // Етап 17: моніторинг статусу мостів (Київ, Дніпро, Запоріжжя) та картка/модалка мостів.
  const [bridges, setBridges] = useState<Bridge[]>([]);
  const bridgesRef = useRef<Bridge[]>([]);
  useEffect(() => {
    bridgesRef.current = bridges;
  }, [bridges]);
  const [bridgesModalOpen, setBridgesModalOpen] = useState(false);
  const [bridgesError, setBridgesError] = useState<string | null>(null);
  const [selectedBridgeId, setSelectedBridgeId] = useState<string | null>(null);
  const [focusedBridge, setFocusedBridge] = useState<{
    id: string;
    requestId: number;
  } | null>(null);
  const bridgeFocusRequestRef = useRef(0);

  // Гейміфікація: анонімний device_id у localStorage, профіль водія та модалка лідерів.
  // device_id читається лише в браузері й не впливає на серверну розмітку.
  const [deviceId, setDeviceId] = useState<string | null>(() =>
    typeof window === 'undefined' ? null : getOrCreateDeviceId(),
  );
  const [profile, setProfile] = useState<DriverProfile | null>(null);
  const [leaderboardOpen, setLeaderboardOpen] = useState(false);
  const [authLinked, setAuthLinked] = useState<LinkedAccounts | null>(null);
  const [authUserId, setAuthUserId] = useState<string | null>(null);
  const [authModalOpen, setAuthModalOpen] = useState(false);
  const [profileModalOpen, setProfileModalOpen] = useState(false);
  const authCheckTokenRef = useRef(0);

  // Етап 15: режим «Оцінити відрізок» (пакетна оцінка цілої ділянки дороги).
  const [paintActive, setPaintActive] = useState(false);
  const [paintSelectionMode, setPaintSelectionMode] =
    useState<PaintSelectionMode>('route');
  const [paintStatusId, setPaintStatusId] = useState<PaintStatusId>(DEFAULT_PAINT_STATUS_ID);
  const [paintSelectedIds, setPaintSelectedIds] = useState<string[]>([]);
  const [paintRoutePoint, setPaintRoutePoint] = useState<MapPoint | null>(null);
  const [paintRouteEnd, setPaintRouteEnd] = useState<MapPoint | null>(null);
  const [paintRouteGeometry, setPaintRouteGeometry] = useState<LineString | null>(null);
  const [paintIsRouting, setPaintIsRouting] = useState(false);
  const [paintIsSaving, setPaintIsSaving] = useState(false);
  const [paintError, setPaintError] = useState<string | null>(null);
  const [paintNotice, setPaintNotice] = useState<string | null>(null);
  const paintRequestTokenRef = useRef(0);
  const paintSelectedIdsRef = useRef<string[]>([]);
  const paintNoticeTimerRef = useRef<number | null>(null);
  const paintStatus = useMemo(() => getPaintStatus(paintStatusId), [paintStatusId]);

  // Актуальні оцінки з бази перекривають демонстраційні з roads.geojson,
  // а оцінки, надіслані в цій сесії, мають найвищий пріоритет.
  const roads = useMemo<RoadsData | null>(() => {
    if (!baseRoads) return null;
    const hasLocal = localRoads.length > 0;
    if (!hasLocal && remoteRatings.size === 0 && localRatings.size === 0) return baseRoads;

    let changed = hasLocal;
    const allFeatures = hasLocal
      ? [...baseRoads.features, ...localRoads]
      : baseRoads.features;
    const features = allFeatures.map((feature) => {
      const rating =
        localRatings.get(feature.properties.id) ?? remoteRatings.get(feature.properties.id);
      if (!rating) return feature;

      if (
        feature.properties.rating === rating.rating &&
        feature.properties.ratingsCount === rating.reportsCount
      ) {
        return feature;
      }

      changed = true;
      return {
        ...feature,
        properties: {
          ...feature.properties,
          rating: rating.rating,
          ratingsCount: rating.reportsCount,
        },
      };
    });

    return changed ? { ...baseRoads, features } : baseRoads;
  }, [baseRoads, localRoads, localRatings, remoteRatings]);

  const myLocation = useMemo(() => buildMyLocation(driverLocation), [driverLocation]);
  const effectiveOrigin = origin ?? myLocation;
  const hasMyLocation = myLocation !== null;

  const handleDriverFixChange = useCallback((fix: DriverFix | null) => {
    if (!fix || !Number.isFinite(fix.lon) || !Number.isFinite(fix.lat)) {
      driverLocationRef.current = null;
      setDriverLocation(null);
      return;
    }
    const next = { lng: fix.lon, lat: fix.lat };
    driverLocationRef.current = next;
    setDriverLocation(next);
    // «Моє місцезнаходження» підставляється в поле «Звідки» лише один раз,
    // поки користувач сам не почав редагувати поле.
    if (!hasUserEditedOriginRef.current) {
      setOriginQuery((previous) => {
        const trimmed = previous.trim();
        if (trimmed === '' || trimmed === MY_LOCATION_LABEL) return MY_LOCATION_LABEL;
        return previous;
      });
    }
  }, []);

  const roadsRef = useRef<RoadsData | null>(null);
  useEffect(() => {
    roadsRef.current = roads;
  }, [roads]);

  const routesRef = useRef<RouteAlternative[]>([]);
  useEffect(() => {
    routesRef.current = routes;
  }, [routes]);

  const camerasRef = useRef<CamerasData | null>(null);
  useEffect(() => {
    camerasRef.current = cameras;
  }, [cameras]);

  // Анонімний профіль водія: device_id генерується в localStorage при першому вході,
  // а бали й ранг підтягуються з Supabase (якщо база налаштована).
  useEffect(() => {
    if (!supabaseStatus.configured || !deviceId) return;

    let active = true;
    getOrCreateDriverProfile(deviceId)
      .then((loadedProfile) => {
        if (active) setProfile(loadedProfile);
      })
      .catch(() => {
        // Профіль довантажиться пізніше (у картці відгуку чи в рейтингу) — застосунок працює далі.
      });

    return () => {
      active = false;
    };
  }, [deviceId]);

  // Перевірка опціональної сесії водія: якщо користувач увійшов, профіль і бали
  // акаунта мають вищий пріоритет, а локальний device_id замінюється канонічним.
  useEffect(() => {
    if (!deviceId) return;
    let active = true;
    const token = ++authCheckTokenRef.current;

    fetchAuthProfile(deviceId)
      .then((response) => {
        if (!active || token !== authCheckTokenRef.current) return;
        if (response.authenticated && response.profile && response.deviceId && response.linked) {
          setAuthUserId(response.userId ?? response.linked.authUserId ?? 'authenticated');
          setAuthLinked(response.linked);
          setProfile(response.profile);
          if (response.deviceId !== deviceId) {
            const canonical = setStoredDeviceId(response.deviceId);
            if (canonical !== deviceId) setDeviceId(canonical);
          }
        } else {
          setAuthUserId(null);
          setAuthLinked(null);
        }
      })
      .catch(() => {
        // Мережева помилка не блокує анонімну роботу карти.
      });

    return () => {
      active = false;
    };
  }, [deviceId]);

  // Оцінки із Supabase завантажуються паралельно з геометрією трас у MapCanvas.
  useEffect(() => {
    if (!supabaseStatus.configured) return;

    let active = true;

    fetchRoadRatings()
      .then((ratings) => {
        if (!active) return;
        setRemoteRatings(ratings);
        setRatingsStatus('ready');
      })
      .catch((error: unknown) => {
        if (!active) return;
        setRatingsStatus('error');
        setRatingsError(error instanceof Error ? error.message : RATINGS_LOAD_ERROR);
      });

    return () => {
      active = false;
    };
  }, [ratingsRetryToken]);

  // Миттєве перефарбування ділянки на вже відкритій карті, коли адміністратор
  // зберігає нову оцінку в іншій вкладці (адмін-панель пише подію в localStorage).
  useEffect(() => {
    function handleStorage(event: StorageEvent) {
      if (event.key !== 'vialy:admin-road-rating' || !event.newValue) return;

      try {
        const payload = JSON.parse(event.newValue) as {
          roadId?: unknown;
          rating?: unknown;
          reportsCount?: unknown;
        };
        if (typeof payload.roadId !== 'string' || !payload.roadId.trim()) return;

        const rating = Number(payload.rating);
        if (!Number.isFinite(rating)) return;

        const count = Number(payload.reportsCount);
        const roadId = payload.roadId.trim();
        const safeRating = Math.min(5, Math.max(0, rating));
        const safeCount = Number.isFinite(count) && count > 0 ? Math.floor(count) : 0;

        setRemoteRatings((previous) => {
          const next = new Map(previous);
          next.set(roadId, { roadId, rating: safeRating, reportsCount: safeCount });
          return next;
        });
      } catch {
        // Некоректні дані синхронізації ігноруємо.
      }
    }

    window.addEventListener('storage', handleStorage);
    return () => window.removeEventListener('storage', handleStorage);
  }, []);

  // Живі події: завантажуємо активні (expires_at > now) і періодично оновлюємо,
  // щоб прострочені маркери зникали без перезавантаження сторінки.
  useEffect(() => {
    if (!supabaseStatus.configured) return;

    let active = true;

    const refresh = () => {
      fetchActiveRoadEvents()
        .then((events) => {
          if (active) setRoadEvents(events);
        })
        .catch(() => {
          // Події — додаткова інформація: якщо мережа відсутня, карта працює без них.
        });
    };

    refresh();
    const timer = window.setInterval(refresh, 60_000);

    return () => {
      active = false;
      window.clearInterval(timer);
    };
  }, []);

  // Трафік: активні позначки водіїв (діють 60 хв) через /api/traffic; періодично
  // оновлюємо, щоб прострочені позначки зникали без перезавантаження сторінки.
  useEffect(() => {
    let active = true;

    const refresh = () => {
      fetchTrafficReports()
        .then((reports) => {
          if (active) setTrafficReports(reports);
        })
        .catch(() => {
          // Позначки трафіку — додаткова інформація: без мережі карта працює й так.
        });
    };

    refresh();
    const timer = window.setInterval(refresh, 60_000);

    return () => {
      active = false;
      window.clearInterval(timer);
    };
  }, []);

  // Мости: завантажуємо стан через /api/bridges (серверний Supabase) і періодично
  // оновлюємо (Cron @mostykyiv пише зміни кожні 5 хвилин, тож клієнт підтягує свіжі
  // статуси без перезавантаження незалежно від браузерного клієнта Supabase).
  useEffect(() => {
    let active = true;

    const refresh = () => {
      fetchBridges()
        .then((loaded) => {
          if (!active) return;
          setBridges(loaded);
          setBridgesError(null);
        })
        .catch((error: unknown) => {
          if (!active) return;
          // Моніторинг мостів — додаткова інформація: карта працює й без нього,
          // але помилку показуємо в модалці, щоб не маскувати збій завантаження.
          setBridgesError(
            error instanceof Error && error.message
              ? error.message
              : 'Не вдалося завантажити стан мостів. Спробуйте ще раз.',
          );
        });
    };

    refresh();
    const timer = window.setInterval(refresh, 120_000);

    return () => {
      active = false;
      window.clearInterval(timer);
    };
  }, []);

  // Налаштування застосунку: фідбек у Telegram і реквізити підтримки.
  useEffect(() => {
    let active = true;
    fetch('/api/settings', { cache: 'no-store' })
      .then((response) => (response.ok ? response.json() : null))
      .then((payload: unknown) => {
        if (!active || !payload || typeof payload !== 'object') return;
        setAppSettings(normalizeAppSettings((payload as { settings?: unknown }).settings));
      })
      .catch(() => {
        // Мережа недоступна — лишаються дефолтні налаштування.
      });
    return () => {
      active = false;
    };
  }, []);

  // Прибираємо прострочені події зі стану, навіть якщо мережа недоступна.
  useEffect(() => {
    const timer = window.setInterval(() => {
      setRoadEvents((previous) => {
        const nowMs = Date.now();
        const next = previous.filter((event) => isRoadEventActive(event, nowMs));
        return next.length === previous.length ? previous : next;
      });
    }, 60_000);
    return () => window.clearInterval(timer);
  }, []);

  const handlePublishRoadEvent = useCallback(
    async (input: {
      type: RoadEventType;
      lat: number;
      lng: number;
      comment: string;
      formOpenedAt: number;
      websiteUrl?: string;
    }): Promise<{ pointsAwarded: number }> => {
      const currentDeviceId = deviceId ?? getOrCreateDeviceId();
      const result = await createRoadEvent({
        type: input.type,
        lat: input.lat,
        lng: input.lng,
        comment: input.comment,
        deviceId: currentDeviceId,
        formOpenedAt: input.formOpenedAt,
        websiteUrl: input.websiteUrl,
      });

      setRoadEvents((previous) => [
        result.event,
        ...previous.filter((event) => event.id !== result.event.id),
      ]);
      if (result.driver) setProfile(result.driver);

      return { pointsAwarded: result.pointsAwarded };
    },
    [deviceId],
  );

  const handlePublishTrafficReport = useCallback(
    async (input: {
      level: TrafficLevel;
      lat: number;
      lng: number;
      websiteUrl?: string;
    }): Promise<TrafficReport> => {
      const currentDeviceId = deviceId ?? getOrCreateDeviceId();
      const nearest =
        roads && roads.features.length > 0
          ? findNearestRoad(roads.features, input.lat, input.lng)
          : null;
      const report = await createTrafficReport({
        level: input.level,
        lat: input.lat,
        lng: input.lng,
        roadId: nearest?.roadId ?? null,
        deviceId: currentDeviceId,
        websiteUrl: input.websiteUrl,
      });

      setTrafficReports((previous) => [
        report,
        ...previous.filter((item) => item.id !== report.id),
      ]);
      // Після публікації одразу вмикаємо шар трафіку, щоб водій побачив позначку.
      setShowTraffic(true);

      return report;
    },
    [deviceId, roads],
  );

  const handleToggleTraffic = useCallback((show: boolean) => {
    setShowTraffic(show);
    if (!show) return;
    fetchTrafficReports()
      .then((reports) => setTrafficReports(reports))
      .catch(() => {
        // Якщо мережа відсутня, залишаємо вже завантажені позначки.
      });
  }, []);

  const handleVoteRoadEvent = useCallback(
    async (eventId: number, vote: RoadEventVote): Promise<RoadEvent | null> => {
      const currentDeviceId = deviceId ?? getOrCreateDeviceId();
      const result = await voteRoadEvent(eventId, vote, currentDeviceId);

      if (result.hidden || !result.event) {
        setRoadEvents((previous) => previous.filter((event) => event.id !== eventId));
        return null;
      }

      setRoadEvents((previous) =>
        previous.map((event) => (event.id === eventId ? result.event ?? event : event)),
      );
      return result.event;
    },
    [deviceId],
  );

  const handleFlagRoadEvent = useCallback(
    async (eventId: number): Promise<{ reportsFlag: number; hidden: boolean }> => {
      const result = await flagRoadEvent(eventId);
      if (result.hidden) {
        setRoadEvents((previous) => previous.filter((event) => event.id !== eventId));
      }
      return result;
    },
    [],
  );

  const hasRoads = roads !== null;
  // Маршрути будуємо лише після того, як стали відомі актуальні оцінки
  // (або якщо база недоступна — тоді використовуємо демонстраційні дані).
  const isDataReady = hasRoads && ratingsStatus !== 'loading';

  // Побудова маршрутів: перезапускається при зміні точок, готовності даних або повторі.
  // Оновлення рейтингу не запускає повторний запит до OSRM — метрики перераховуються нижче.
  useEffect(() => {
    // Старт маршруту: явно вибраний пункт або актуальне «Моє місцезнаходження».
    // Залежимо від hasMyLocation (буль), щоб щосекундні GPS-фіксації не перебудовували маршрут.
    const routeOrigin: GeocodingResult | null =
      origin ?? (hasMyLocation ? buildMyLocation(driverLocationRef.current) : null);
    if (!routeOrigin || !destination || !isDataReady) return;

    const currentRoads = roadsRef.current;
    if (!currentRoads || currentRoads.features.length === 0) return;

    const controller = new AbortController();
    let active = true;

    async function loadRoutes(): Promise<void> {
      setIsRouting(true);
      setRoutingError(null);
      try {
        const alternatives = await buildRouteAlternatives(
          routeOrigin as GeocodingResult,
          destination as GeocodingResult,
          currentRoads?.features ?? [],
          camerasRef.current?.features ?? [],
          roadEventsRef.current,
          bridgesRef.current,
          controller.signal,
          getRouteProfile(mode),
        );
        if (!active) return;
        setRoutes(alternatives);
        setSelectedRouteOverride(null);
        setIsAlternativeMode(false);
        setAltIndex(0);
      } catch (error: unknown) {
        if (!active) return;
        const isAbort = error instanceof DOMException && error.name === 'AbortError';
        setRoutes([]);
        setRoutingError(isAbort ? null : ROUTING_ERROR_MESSAGE);
      } finally {
        if (active) setIsRouting(false);
      }
    }

    void loadRoutes();

    return () => {
      active = false;
      controller.abort();
    };
  }, [origin, destination, hasMyLocation, isDataReady, retryToken, mode]);

  // Свіжі оцінки з бази (або щойно надісланий відгук) одразу впливають на
  // метрики вже побудованих маршрутів, зокрема на вибір режиму «Комфорт».
  useEffect(() => {
    if (!roads) return;

    const currentRoutes = routesRef.current;
    if (currentRoutes.length === 0) return;

    setRoutes(
      recalculateRouteMetrics(
        currentRoutes,
        roads.features,
        cameras?.features ?? [],
        roadEvents,
        bridges,
        undefined,
        getRouteProfile(mode),
      ),
    );
  }, [roads, cameras, roadEvents, bridges, mode]);

  const bestRoute = useMemo(() => pickBestRoute(routes, mode), [routes, mode]);
  const alternativeRoutes = useMemo(() => getAlternativeRoutes(routes), [routes]);
  const shortestRoute = useMemo(() => getShortestRoute(routes), [routes]);
  const selectedRoute = useMemo(() => {
    if (selectedRouteOverride) {
      return routes.find((route) => route.id === selectedRouteOverride) ?? bestRoute;
    }
    if (isAlternativeMode && alternativeRoutes.length > 0) {
      return alternativeRoutes[altIndex % alternativeRoutes.length] ?? bestRoute;
    }
    return bestRoute;
  }, [routes, selectedRouteOverride, bestRoute, isAlternativeMode, alternativeRoutes, altIndex]);
  const selectedRouteId = selectedRoute?.id ?? null;

  const handleRouteSelect = useCallback(
    (routeId: string) => {
      const alternativeIndex = alternativeRoutes.findIndex((route) => route.id === routeId);
      if (alternativeIndex >= 0) {
        setAltIndex(alternativeIndex);
        setIsAlternativeMode(true);
      } else {
        setIsAlternativeMode(false);
      }
      setSelectedRouteOverride(routeId);
    },
    [alternativeRoutes],
  );

  const handleAlternativeClick = useCallback(() => {
    if (alternativeRoutes.length === 0) return;
    const nextIndex = isAlternativeMode
      ? getCycledAltIndex(altIndex, alternativeRoutes.length)
      : 0;
    const normalized = ((nextIndex % alternativeRoutes.length) + alternativeRoutes.length)
      % alternativeRoutes.length;
    setAltIndex(normalized);
    setIsAlternativeMode(true);
    setSelectedRouteOverride(alternativeRoutes[normalized].id);
  }, [alternativeRoutes, isAlternativeMode, altIndex]);

  const handleModeChange = useCallback((nextMode: RouteMode) => {
    setMode(nextMode);
    // Зміна режиму знову обирає оптимальний маршрут («Швидкий», «Комфорт» або «Пішки»).
    setSelectedRouteOverride(null);
    setIsAlternativeMode(false);
    setAltIndex(0);
  }, []);

  // Камери, що лежать на активному маршруті, підсвічуються на карті.
  const highlightedCameraIds = useMemo<ReadonlySet<string>>(
    () => new Set(selectedRoute?.cameras.map((camera) => camera.id) ?? []),
    [selectedRoute],
  );

  const selectedRoad = useMemo(
    () => roads?.features.find((feature) => feature.properties.id === selectedRoadId) ?? null,
    [roads, selectedRoadId],
  );

  const selectedBridge = useMemo(
    () => bridges.find((bridge) => bridge.id === selectedBridgeId) ?? null,
    [bridges, selectedBridgeId],
  );

  const closedBridgesCount = useMemo(() => countClosedBridges(bridges), [bridges]);

  const handleRoadsLoaded = useCallback(
    (data: RoadsData) => {
      const normalized = normalizeRoads(data);
      if (!normalized) {
        setRoadsError(ROADS_FORMAT_ERROR);
        return;
      }
      setBaseRoads(normalized);
      setRoadsError(null);

      // Якщо в адресі вказано невідому ділянку — прибираємо параметр,
      // щоб посилання не залишалося зламаним. L-ділянки живуть у чанках
      // local_roads/ і підвантажуються окремо, тому їх не відкидаємо тут.
      if (
        selectedRoadId &&
        !/^l-\d+$/.test(selectedRoadId) &&
        !normalized.features.some((feature) => feature.properties.id === selectedRoadId) &&
        !knownLocalRoadIdsRef.current.has(selectedRoadId)
      ) {
        setSelectedRoadId(null);
        setFocusRoadId(null);
        syncRoadUrl(null);
      }
    },
    [selectedRoadId],
  );

  const handleLocalRoadsLoaded = useCallback((data: RoadsData) => {
    const normalized = normalizeRoads(data);
    if (!normalized) return;
    const fresh = normalized.features.filter(
      (feature) => !knownLocalRoadIdsRef.current.has(feature.properties.id),
    );
    if (fresh.length === 0) return;
    for (const feature of fresh) {
      knownLocalRoadIdsRef.current.add(feature.properties.id);
    }
    setLocalRoads((previous) => [...previous, ...fresh]);
  }, []);

  const handleRoadsError = useCallback((message: string) => {
    setRoadsError(message);
  }, []);

  const handleCamerasLoaded = useCallback((data: unknown) => {
    const normalized = normalizeCameras(data);
    if (!normalized) {
      console.error('Файл /cameras.geojson має некоректний формат');
      return;
    }
    setCameras(normalized);
  }, []);

  const clearRouteState = useCallback(() => {
    setRoutes([]);
    setSelectedRouteOverride(null);
    setIsAlternativeMode(false);
    setAltIndex(0);
    setPoiFocus(null);
    setRoutingError(null);
    setIsRouting(false);
  }, []);

  // Кнопка «Показати на карті» в блоці АЗС/шиномонтажів: новий requestId
  // гарантує повторне центрування навіть на той самий об’єкт.
  const handleShowPoiOnMap = useCallback((poi: RoutePoi) => {
    poiFocusRequestRef.current += 1;
    setPoiFocus({ poi, requestId: poiFocusRequestRef.current });
  }, []);

  const handleOriginChange = useCallback(
    (point: GeocodingResult | null) => {
      setOrigin(point);
      if (!point) clearRouteState();
    },
    [clearRouteState],
  );

  const handleDestinationChange = useCallback(
    (point: GeocodingResult | null) => {
      setDestination(point);
      if (!point) clearRouteState();
    },
    [clearRouteState],
  );

  const handleOriginQueryChange = useCallback((value: string) => {
    hasUserEditedOriginRef.current = true;
    setOriginQuery(value);
  }, []);

  // Фокус на «Звідки»: якщо там ще стоїть «Моє місцезнаходження», миттєво
  // очищаємо поле, щоб користувач не друкував усередині підставленого тексту.
  const handleOriginFocus = useCallback((): boolean => {
    if (originQuery.trim() !== MY_LOCATION_LABEL) return false;
    hasUserEditedOriginRef.current = true;
    setOriginQuery('');
    if (origin && origin.label === MY_LOCATION_LABEL) {
      setOrigin(null);
    }
    return true;
  }, [origin, originQuery]);

  const handleUseMyLocation = useCallback(() => {
    hasUserEditedOriginRef.current = true;
    setOrigin(null);
    setOriginQuery(driverLocationRef.current ? MY_LOCATION_LABEL : '');
    clearRouteState();
  }, [clearRouteState]);

  const handleSwap = useCallback(() => {
    const nextOrigin = destination;
    const nextDestination = effectiveOrigin;
    hasUserEditedOriginRef.current = true;
    setOriginQuery(destinationQuery || nextOrigin?.label || '');
    setDestinationQuery(originQuery || nextDestination?.label || '');
    setOrigin(nextOrigin);
    setDestination(nextDestination);
  }, [destination, destinationQuery, effectiveOrigin, originQuery]);

  const handleResetRoute = useCallback(() => {
    setOrigin(null);
    setDestination(null);
    hasUserEditedOriginRef.current = false;
    setOriginQuery(driverLocationRef.current ? MY_LOCATION_LABEL : '');
    setDestinationQuery('');
    setRetryToken(0);
    clearRouteState();
  }, [clearRouteState]);

  const handleRetry = useCallback(() => {
    setRetryToken((value) => value + 1);
  }, []);

  const handleRetryRatings = useCallback(() => {
    if (!supabaseStatus.configured) return;
    setRatingsStatus('loading');
    setRatingsError(null);
    setRatingsRetryToken((value) => value + 1);
  }, []);

  const handleRoadSelect = useCallback((road: RoadFeature) => {
    setSelectedRoadId(road.properties.id);
    syncRoadUrl(road.properties.id);
  }, []);

  const handleRoadClose = useCallback(() => {
    setSelectedRoadId(null);
    syncRoadUrl(null);
  }, []);

  const handleBackgroundClick = useCallback(() => {
    setSelectedRoadId(null);
    syncRoadUrl(null);
  }, []);

  const handleBridgeSelect = useCallback((bridge: Bridge) => {
    setSelectedRoadId(null);
    syncRoadUrl(null);
    setSelectedBridgeId(bridge.id);
  }, []);

  const handleBridgeClose = useCallback(() => {
    setSelectedBridgeId(null);
  }, []);

  const handleBridgeUpdated = useCallback((updated: Bridge) => {
    setBridges((previous) =>
      previous.map((bridge) => (bridge.id === updated.id ? updated : bridge)),
    );
  }, []);

  const handleOpenBridges = useCallback(() => {
    setBridgesModalOpen(true);
  }, []);

  const handleCloseBridges = useCallback(() => {
    setBridgesModalOpen(false);
  }, []);

  const handleShowBridgeOnMap = useCallback((bridge: Bridge) => {
    setBridgesModalOpen(false);
    setSelectedRoadId(null);
    syncRoadUrl(null);
    setSelectedBridgeId(bridge.id);
    bridgeFocusRequestRef.current += 1;
    setFocusedBridge({ id: bridge.id, requestId: bridgeFocusRequestRef.current });
  }, []);

  // Відгук зберігається в Supabase; після успіху оцінка одразу потрапляє
  // в локальний стан і перефарбовує лінію, а метрики маршрутів перераховуються.
  // Водночас нараховуються бали, і оновлений профіль одразу оновлює ранг у UI.
  const handleSubmitReport = useCallback(
    async (
      roadId: string,
      input: {
        rating: number;
        tags: ReportTag[];
        comment: string;
        formOpenedAt: number;
        websiteUrl?: string;
      },
    ) => {
      const currentDeviceId = deviceId ?? getOrCreateDeviceId();
      const result = await submitRoadReport({
        roadId,
        rating: input.rating,
        tags: input.tags,
        comment: input.comment,
        deviceId: currentDeviceId,
        formOpenedAt: input.formOpenedAt,
        websiteUrl: input.websiteUrl,
      });

      setLocalRatings((previous) => {
        const next = new Map(previous);
        next.set(roadId, {
          roadId,
          rating: result.rating,
          reportsCount: result.reportsCount,
        });
        return next;
      });

      if (result.driver) {
        setProfile(result.driver);
      }

      return result;
    },
    [deviceId],
  );

  // Після публікації звіту детектора ям одразу оновлюємо оцінки ділянок,
  // додаємо маркери вибоїн на карту й показуємо новий баланс водія.
  const handleDriveSessionPublished = useCallback((result: PublishDriveSessionResult) => {
    if (result.segments.length > 0) {
      setLocalRatings((previous) => {
        const next = new Map(previous);
        for (const segment of result.segments) {
          next.set(segment.roadId, {
            roadId: segment.roadId,
            rating: segment.rating,
            reportsCount: segment.reportsCount,
          });
        }
        return next;
      });
    }

    if (result.markers.length > 0) {
      const newIds = new Set(result.markers.map((event) => event.id));
      setRoadEvents((previous) => [
        ...result.markers,
        ...previous.filter((event) => !newIds.has(event.id)),
      ]);
    }

    if (result.driver) setProfile(result.driver);
  }, []);

  const handleSaveNickname = useCallback(
    async (nickname: string): Promise<DriverProfile> => {
      const currentDeviceId = deviceId ?? getOrCreateDeviceId();
      const updated = await updateDriverNickname(currentDeviceId, nickname);
      setProfile(updated);
      return updated;
    },
    [deviceId],
  );

  const handleProfileChange = useCallback((updated: DriverProfile) => {
    setProfile(updated);
  }, []);

  const applyAuthResult = useCallback(
    (result: {
      profile?: DriverProfile;
      deviceId?: string;
      linked?: LinkedAccounts | null;
    }) => {
      if (result.profile) setProfile(result.profile);
      if (result.linked) {
        setAuthLinked(result.linked);
        setAuthUserId(result.linked.authUserId ?? 'authenticated');
      }
      if (result.deviceId) {
        const canonical = setStoredDeviceId(result.deviceId);
        setDeviceId((previous) => (previous === canonical ? previous : canonical));
      }
    },
    [],
  );

  const handleAuthModalAuthenticated = useCallback(
    (result: {
      profile?: DriverProfile;
      deviceId?: string;
      linked?: LinkedAccounts;
      mode?: 'login' | 'linked';
    }) => {
      applyAuthResult(result);
      setAuthModalOpen(false);
    },
    [applyAuthResult],
  );

  const handleProfileSync = useCallback(
    (result: AuthProfileResult) => {
      applyAuthResult(result);
    },
    [applyAuthResult],
  );

  const handleLogout = useCallback(async () => {
    authCheckTokenRef.current += 1;
    await logoutAuth();
    const fresh = rotateDeviceId();
    setAuthUserId(null);
    setAuthLinked(null);
    setProfile(null);
    setProfileModalOpen(false);
    setDeviceId(fresh);
  }, []);

  const handleOpenLeaderboard = useCallback(() => {
    setLeaderboardOpen(true);
  }, []);

  const handleCloseLeaderboard = useCallback(() => {
    setLeaderboardOpen(false);
  }, []);

  // Етап 15: скидання виділення й скасування незавершеного запиту маршруту.
  const resetPaintSelection = useCallback(() => {
    paintRequestTokenRef.current += 1;
    paintSelectedIdsRef.current = [];
    setPaintSelectedIds([]);
    setPaintRoutePoint(null);
    setPaintRouteEnd(null);
    setPaintRouteGeometry(null);
    setPaintError(null);
    setPaintIsRouting(false);
  }, []);

  const handlePaintActivate = useCallback(() => {
    setPaintActive(true);
    setPaintSelectionMode('route');
    setSelectedRoadId(null);
    syncRoadUrl(null);
    setPaintError(null);
    resetPaintSelection();
  }, [resetPaintSelection]);

  const handlePaintCancel = useCallback(() => {
    paintRequestTokenRef.current += 1;
    paintSelectedIdsRef.current = [];
    setPaintActive(false);
    setPaintSelectedIds([]);
    setPaintRoutePoint(null);
    setPaintRouteEnd(null);
    setPaintRouteGeometry(null);
    setPaintError(null);
    setPaintIsRouting(false);
    setPaintIsSaving(false);
  }, []);

  const handlePaintSelectionModeChange = useCallback((nextMode: PaintSelectionMode) => {
    paintRequestTokenRef.current += 1;
    setPaintSelectionMode(nextMode);
    setPaintRoutePoint(null);
    setPaintRouteEnd(null);
    setPaintRouteGeometry(null);
    setPaintIsRouting(false);
    setPaintError(null);
  }, []);

  const handlePaintRoutePoint = useCallback(
    async (point: MapPoint) => {
      if (!paintActive || paintSelectionMode !== 'route' || paintIsRouting) return;

      if (!paintRoutePoint) {
        setPaintRoutePoint(point);
        setPaintError(null);
        return;
      }

      const start = paintRoutePoint;
      if (Math.abs(start.lat - point.lat) < 1e-6 && Math.abs(start.lng - point.lng) < 1e-6) {
        setPaintError('Початок і кінець ділянки збігаються. Виберіть іншу точку Б.');
        return;
      }

      const token = ++paintRequestTokenRef.current;
      setPaintIsRouting(true);
      setPaintError(null);
      setPaintRoutePoint(null);
      setPaintRouteEnd(point);

      try {
        const geometry = await fetchPaintRouteGeometry(start, point);
        if (token !== paintRequestTokenRef.current) return;

        setPaintRouteGeometry(geometry);
        const found = findPaintSegmentsAlongRoute(geometry, roads?.features ?? []);
        if (found.length === 0) {
          setPaintRouteEnd(null);
          setPaintError('Поруч із цим маршрутом не знайдено ділянок у базі. Спробуйте інші точки.');
          return;
        }
        const merged = Array.from(new Set([...paintSelectedIdsRef.current, ...found]));
        if (merged.length > MAX_PAINT_ROAD_IDS) {
          setPaintError(
            `Досягнуто максимум ${MAX_PAINT_ROAD_IDS} ділянок за одну оцінку. Збережіть виділене.`,
          );
        }
        setPaintSelectedIds(merged.slice(0, MAX_PAINT_ROAD_IDS));
      } catch (cause) {
        if (token !== paintRequestTokenRef.current) return;
        setPaintError(
          cause instanceof Error
            ? cause.message
            : 'Не вдалося побудувати маршрут. Спробуйте ще раз.',
        );
      } finally {
        if (token === paintRequestTokenRef.current) setPaintIsRouting(false);
      }
    },
    [paintActive, paintSelectionMode, paintIsRouting, paintRoutePoint, roads],
  );

  const handlePaintBrushPick = useCallback((roadIds: string[]) => {
    if (roadIds.length === 0) return;
    setPaintSelectedIds((previous) => {
      if (previous.length >= MAX_PAINT_ROAD_IDS) return previous;
      const next = new Set(previous);
      let changed = false;
      for (const id of roadIds) {
        if (next.size >= MAX_PAINT_ROAD_IDS) break;
        if (!next.has(id)) {
          next.add(id);
          changed = true;
        }
      }
      return changed ? Array.from(next) : previous;
    });
  }, []);

  const handlePaintSave = useCallback(async () => {
    if (paintSelectedIds.length === 0 || paintIsSaving) return;
    const currentDeviceId = deviceId ?? getOrCreateDeviceId();
    setPaintIsSaving(true);
    setPaintError(null);

    try {
      const result = await submitRoadPaint({
        roadIds: paintSelectedIds,
        rating: paintStatus.rating,
        deviceId: currentDeviceId,
      });

      if (result.segments.length > 0) {
        setLocalRatings((previous) => {
          const next = new Map(previous);
          for (const segment of result.segments) {
            next.set(segment.roadId, {
              roadId: segment.roadId,
              rating: segment.rating,
              reportsCount: segment.reportsCount,
            });
          }
          return next;
        });
      }
      if (result.driver) setProfile(result.driver);

      paintRequestTokenRef.current += 1;
      setPaintActive(false);
      paintSelectedIdsRef.current = [];
      setPaintSelectedIds([]);
      setPaintRoutePoint(null);
      setPaintRouteEnd(null);
      setPaintRouteGeometry(null);
      setPaintIsRouting(false);
      setPaintError(null);
      const savedSegments = result.segments.length;
      const notice = formatPaintSuccessNotice(savedSegments);
      setPaintNotice(
        result.pointsAwarded > 0
          ? `${notice} (+${result.pointsAwarded} балів)`
          : notice,
      );
      if (paintNoticeTimerRef.current !== null) {
        window.clearTimeout(paintNoticeTimerRef.current);
      }
      paintNoticeTimerRef.current = window.setTimeout(() => {
        paintNoticeTimerRef.current = null;
        setPaintNotice(null);
      }, 4500);
    } catch (cause) {
      setPaintError(
        cause instanceof Error
          ? cause.message
          : 'Не вдалося зберегти оцінку. Спробуйте ще раз.',
      );
    } finally {
      setPaintIsSaving(false);
    }
  }, [paintSelectedIds, paintIsSaving, paintStatus.rating, deviceId]);

  useEffect(() => {
    paintSelectedIdsRef.current = paintSelectedIds;
  }, [paintSelectedIds]);

  useEffect(() => {
    return () => {
      if (paintNoticeTimerRef.current !== null) {
        window.clearTimeout(paintNoticeTimerRef.current);
        paintNoticeTimerRef.current = null;
      }
    };
  }, []);

  return (
    <main
      className="fixed inset-0 w-full max-w-[100vw] overflow-x-hidden bg-slate-200"
      data-drawer-open={selectedRoad || selectedBridge ? 'true' : 'false'}
      data-install-banner={installBannerVisible ? 'true' : 'false'}
    >
      <MapCanvas
        roads={roads}
        cameras={cameras}
        showCameras={showCameras}
        showAlerts={showAlerts}
        showTraffic={showTraffic}
        trafficReports={trafficReports}
        alertsRegions={alertsRegions}
        activeAlertRegions={activeAlertRegions}
        highlightedCameraIds={highlightedCameraIds}
        routes={routes}
        selectedRouteId={selectedRouteId}
        onRouteSelect={handleRouteSelect}
        focusedPoi={poiFocus}
        selectedRoadId={selectedRoadId}
        focusRoadId={focusRoadId}
        focusRef={focusRoadRef}
        origin={effectiveOrigin}
        destination={destination}
        roadEvents={roadEvents}
        bridges={bridges}
        focusedBridge={focusedBridge}
        onBridgeSelect={handleBridgeSelect}
        onVoteRoadEvent={handleVoteRoadEvent}
        onFlagRoadEvent={handleFlagRoadEvent}
        onMapCenterChange={setMapCenter}
        onDriverFixChange={handleDriverFixChange}
        onDeadReckoningChange={handleDeadReckoningChange}
        deadReckoningRequest={deadReckoningRequest}
        searchPanelCollapsed={searchPanelCollapsed}
        paintActive={paintActive}
        paintSelectionMode={paintSelectionMode}
        paintColor={paintStatus.color}
        paintSelectedIds={paintSelectedIds}
        paintRouteGeometry={paintRouteGeometry}
        paintPointA={paintRoutePoint ?? null}
        paintPointB={paintRouteEnd}
        onPaintRoutePoint={(point) => {
          void handlePaintRoutePoint(point);
        }}
        onPaintBrushPick={handlePaintBrushPick}
        onRoadsLoaded={handleRoadsLoaded}
        onLocalRoadsLoaded={handleLocalRoadsLoaded}
        onRoadsError={handleRoadsError}
        onCamerasLoaded={handleCamerasLoaded}
        onRoadSelect={handleRoadSelect}
        onBackgroundClick={handleBackgroundClick}
      />

      <AlertsLayer
        enabled={showAlerts}
        onRegionsChange={setAlertsRegions}
        onActiveRegionsChange={setActiveAlertRegions}
      />

      {!paintActive && (
      <SearchPanel
        origin={effectiveOrigin}
        destination={destination}
        originQuery={originQuery}
        destinationQuery={destinationQuery}
        onOriginQueryChange={handleOriginQueryChange}
        onDestinationQueryChange={setDestinationQuery}
        onOriginChange={handleOriginChange}
        onDestinationChange={handleDestinationChange}
        onSwap={handleSwap}
        onReset={handleResetRoute}
        onRetry={handleRetry}
        mode={mode}
        onModeChange={handleModeChange}
        routes={routes}
        selectedRoute={selectedRoute}
        alternativeRoutes={alternativeRoutes}
        isAlternativeMode={isAlternativeMode}
        altIndex={altIndex}
        shortestRoute={shortestRoute}
        onAlternativeClick={handleAlternativeClick}
        isRouting={isRouting}
        routingError={routingError}
        onOpenLeaderboard={handleOpenLeaderboard}
        onOpenBridges={handleOpenBridges}
        closedBridgesCount={closedBridgesCount}
        onShowPoiOnMap={handleShowPoiOnMap}
        onStartDeadReckoning={handleStartDeadReckoningFromPanel}
        myLocation={myLocation}
        onUseMyLocation={handleUseMyLocation}
        onOriginFocus={handleOriginFocus}
        isCollapsed={searchPanelCollapsed}
        onCollapsedChange={setSearchPanelCollapsed}
      />
      )}

      {!paintActive && (
        <div
          className={`vialy-legend-wrap vialy-bottom-dock absolute left-3 z-10 md:left-6 ${
            selectedRoad ? 'hidden md:block' : ''
          }`}
        >
          <MapLegend
            showRoutes={routes.length > 0}
            showCameras={showCameras}
            onToggleCameras={setShowCameras}
            showAlerts={showAlerts}
            onToggleAlerts={setShowAlerts}
            showTraffic={showTraffic}
            onToggleTraffic={handleToggleTraffic}
            ratingsWarning={ratingsError}
            onRetryRatings={supabaseStatus.configured ? handleRetryRatings : undefined}
          />
        </div>
      )}

      {!roads && !roadsError && (
        <div
          role="status"
          className="pointer-events-none absolute left-1/2 top-5 z-10 hidden -translate-x-1/2 items-center gap-2 rounded-full border border-slate-200 bg-white/95 px-4 py-2 text-xs font-medium text-slate-600 shadow-lg backdrop-blur lg:flex"
        >
          <Loader2 className="h-3.5 w-3.5 animate-spin text-blue-600" aria-hidden="true" />
          Завантажуємо дороги України…
        </div>
      )}

      {roadsError && (
        <div
          role="alert"
          className="absolute left-1/2 top-3 z-40 flex w-[calc(100%-1.5rem)] max-w-md -translate-x-1/2 items-start gap-2 rounded-xl border border-red-200 bg-white px-3.5 py-2.5 text-xs font-medium text-red-700 shadow-xl md:top-5"
        >
          <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" aria-hidden="true" />
          <span>{roadsError}</span>
        </div>
      )}

      {selectedRoad && !paintActive && (
        <RoadDrawer
          key={selectedRoad.properties.id}
          road={selectedRoad}
          profile={profile}
          deviceId={deviceId}
          onClose={handleRoadClose}
          onSubmit={handleSubmitReport}
          onSaveNickname={handleSaveNickname}
          onOpenLeaderboard={handleOpenLeaderboard}
        />
      )}

      {selectedBridge && !paintActive && (
        <BridgeDrawer
          key={selectedBridge.id}
          bridge={selectedBridge}
          deviceId={deviceId}
          onClose={handleBridgeClose}
          onUpdated={handleBridgeUpdated}
        />
      )}

      {!paintActive && bridgesModalOpen && (
        <BridgesModal
          open
          bridges={bridges}
          errorMessage={bridgesError}
          initialCity={selectedBridge?.city ?? 'kyiv'}
          onClose={handleCloseBridges}
          onShowOnMap={handleShowBridgeOnMap}
        />
      )}

      {leaderboardOpen && (
        <LeaderboardModal
          deviceId={deviceId}
          profile={profile}
          onClose={handleCloseLeaderboard}
          onProfileChange={handleProfileChange}
        />
      )}

      {authModalOpen && deviceId && (
        <AuthModal
          open
          deviceId={deviceId}
          onClose={() => setAuthModalOpen(false)}
          onAuthenticated={handleAuthModalAuthenticated}
        />
      )}

      {profileModalOpen && (
        <UserProfileModal
          open
          profile={profile}
          deviceId={deviceId}
          linked={authLinked}
          onClose={() => setProfileModalOpen(false)}
          onProfileSync={handleProfileSync}
          onLogout={handleLogout}
        />
      )}

      <FeedbackModal
        open={feedbackOpen}
        tgUsername={appSettings.feedback_tg_username}
        onClose={() => setFeedbackOpen(false)}
      />
      <SupportModal
        open={supportOpen}
        settings={appSettings}
        onClose={() => setSupportOpen(false)}
      />
      <PowerOutageModal
        open={powerOutagesOpen}
        onClose={() => setPowerOutagesOpen(false)}
      />
      <DriverChatModal
        open={driverChatOpen}
        deviceId={deviceId}
        onClose={() => setDriverChatOpen(false)}
      />

      {/* Компактні круглі кнопки інструментів: праворуч зверху, під компактною
          панеллю пошуку на мобільних і в кутку на десктопі. Не перекривають
          легенду та плаваючі кнопки внизу. */}
      {!paintActive && (
        <div
          className="fixed right-3 top-[72px] z-[15] flex w-11 flex-col items-center gap-2 md:top-5"
          aria-label="Додаткові інструменти карти"
        >
          <div className="self-end">
            <AuthAccountButton
              authenticated={Boolean(authUserId)}
              profile={profile}
              linked={authLinked}
              onOpenAuth={() => setAuthModalOpen(true)}
              onOpenProfile={() => setProfileModalOpen(true)}
            />
          </div>
          <button
            type="button"
            onClick={() => setFeedbackOpen(true)}
            aria-label="Залишити побажання або пропозицію"
            title="Залишити побажання або пропозицію"
            className="flex h-11 w-11 shrink-0 items-center justify-center rounded-full border border-sky-200 bg-white/95 text-sky-700 shadow-[0_10px_24px_-10px_rgba(15,23,42,0.4)] backdrop-blur-md transition hover:border-sky-300 hover:bg-sky-50 focus:outline-none focus-visible:ring-2 focus-visible:ring-sky-400 active:scale-95"
          >
            <HelpCircle className="h-5 w-5" aria-hidden="true" />
          </button>
          <button
            type="button"
            onClick={() => setSupportOpen(true)}
            aria-label="Підтримати проєкт або ЗСУ"
            title="Підтримати проєкт або ЗСУ"
            className="flex h-11 w-11 shrink-0 items-center justify-center rounded-full border border-amber-200 bg-amber-50/95 text-amber-700 shadow-[0_10px_24px_-10px_rgba(15,23,42,0.4)] backdrop-blur-md transition hover:border-amber-300 hover:bg-amber-100 focus:outline-none focus-visible:ring-2 focus-visible:ring-amber-400 active:scale-95"
          >
            <CircleDollarSign className="h-5 w-5" aria-hidden="true" />
          </button>
          <button
            type="button"
            onClick={() => setPowerOutagesOpen(true)}
            aria-label="Графіки відключення світла"
            title="Графіки світла"
            className="flex h-11 w-11 shrink-0 items-center justify-center rounded-full border border-yellow-200 bg-yellow-50/95 text-yellow-700 shadow-[0_10px_24px_-10px_rgba(15,23,42,0.4)] backdrop-blur-md transition hover:border-yellow-300 hover:bg-yellow-100 focus:outline-none focus-visible:ring-2 focus-visible:ring-yellow-400 active:scale-95"
          >
            <Zap className="h-5 w-5" aria-hidden="true" />
          </button>
          <button
            type="button"
            onClick={() => setDriverChatOpen(true)}
            aria-label="Чат водіїв України"
            title="💬 Чат водіїв"
            className="relative flex h-11 w-11 shrink-0 items-center justify-center rounded-full border border-emerald-200 bg-emerald-50/95 text-emerald-700 shadow-[0_10px_24px_-10px_rgba(15,23,42,0.4)] backdrop-blur-md transition hover:border-emerald-300 hover:bg-emerald-100 focus:outline-none focus-visible:ring-2 focus-visible:ring-emerald-400 active:scale-95"
          >
            <MessageSquare className="h-5 w-5" aria-hidden="true" />
            <span
              aria-hidden="true"
              className="absolute right-0.5 top-0.5 h-2.5 w-2.5 rounded-full border-2 border-white bg-emerald-500"
            />
          </button>
        </div>
      )}

      {/* Плаваючі кнопки праворуч унизу: єдиний вертикальний стек без накладання. */}
      <div className="vialy-floating-actions vialy-bottom-dock fixed right-3 z-20 flex flex-col-reverse items-center gap-2.5">
        {!paintActive && (
          <AddEventModal mapCenter={mapCenter} onPublish={handlePublishRoadEvent} />
        )}
        {!paintActive && (
          <TrafficReportModal mapCenter={mapCenter} onPublish={handlePublishTrafficReport} />
        )}
        {!paintActive && (
          <DriveModeModal
            roads={roads?.features ?? []}
            mapCenter={mapCenter}
            deviceId={deviceId}
            onPublished={handleDriveSessionPublished}
          />
        )}
        <PaintRoadMode
          active={paintActive}
          onActivate={handlePaintActivate}
          onCancel={handlePaintCancel}
          selectionMode={paintSelectionMode}
          onSelectionModeChange={handlePaintSelectionModeChange}
          statusId={paintStatusId}
          onStatusChange={setPaintStatusId}
          selectedCount={paintSelectedIds.length}
          routePointCount={paintRoutePoint ? 1 : 0}
          isRouting={paintIsRouting}
          isSaving={paintIsSaving}
          error={paintError}
          onClear={resetPaintSelection}
          onSave={() => {
            void handlePaintSave();
          }}
        />
      </div>

      {paintNotice && (
        <div
          role="status"
          aria-live="polite"
          className="pointer-events-none absolute left-1/2 top-4 z-50 -translate-x-1/2 rounded-full border border-emerald-200 bg-white/95 px-4 py-2 text-xs font-bold text-emerald-700 shadow-[0_14px_34px_-12px_rgba(5,150,105,0.55)] backdrop-blur-md md:text-sm"
        >
          {paintNotice}
        </div>
      )}

      <InstallPwaBanner onVisibilityChange={setInstallBannerVisible} />
      <ServiceWorkerRegistrar />
    </main>
  );
}
