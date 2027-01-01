'use client';

import Link from 'next/link';
import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
  type ChangeEvent,
  type CSSProperties,
  type KeyboardEvent,
  type ReactNode,
} from 'react';
import {
  AlertCircle,
  ArrowDownUp,
  ChevronDown,
  ChevronUp,
  Circle,
  Clock,
  Flag,
  Footprints,
  Loader2,
  MapPin,
  MousePointerClick,
  RefreshCw,
  RotateCcw,
  Ruler,
  Search,
  Star,
  X,
} from 'lucide-react';
import BridgeIcon from '@/components/BridgeIcon';
import FuelCalculator from '@/components/FuelCalculator';
import {
  POI_TYPE_META,
  formatPoiKmShort,
  formatPoiMarkerLabel,
} from '@/lib/pois';
import { DebouncedGeocoder } from '@/services/geocodingService';
import { formatDistance, formatDuration, pickBestRoute } from '@/services/routingService';
import {
  calculateFuelCost,
  formatFuelCost,
  getFuelSettingsServerSnapshot,
  getFuelSettingsSnapshot,
  getRouteDistanceKm,
  saveFuelSettings,
  subscribeFuelSettings,
  type FuelSettings,
} from '@/lib/fuelCalculator';
import {
  getRatingColor,
  getRatingLabel,
  type GeocodingResult,
  type RouteAlternative,
  type RouteMode,
} from '@/types/road';
import { formatRouteEventsWarning } from '@/types/event';
import {
  formatClosedBridgesRouteWarning,
  formatClosedPedestrianBridgesRouteWarning,
} from '@/types/bridge';
import type { PoiType, RoutePoi } from '@/types/poi';

interface SearchPanelProps {
  origin: GeocodingResult | null;
  destination: GeocodingResult | null;
  originQuery: string;
  destinationQuery: string;
  onOriginQueryChange: (query: string) => void;
  onDestinationQueryChange: (query: string) => void;
  onOriginChange: (point: GeocodingResult | null) => void;
  onDestinationChange: (point: GeocodingResult | null) => void;
  onSwap: () => void;
  onReset: () => void;
  onRetry: () => void;
  mode: RouteMode;
  onModeChange: (mode: RouteMode) => void;
  routes: RouteAlternative[];
  selectedRoute: RouteAlternative | null;
  /** Усі інші унікальні варіанти за distance, без найкоротшого (етап 21). */
  alternativeRoutes: RouteAlternative[];
  isAlternativeMode: boolean;
  altIndex: number;
  shortestRoute: RouteAlternative | null;
  onAlternativeClick: () => void;
  isRouting: boolean;
  routingError: string | null;
  /** Відкриває модальне вікно «Топ водіїв тижня» (кнопка з кубком у шапці на мобільних). */
  onOpenLeaderboard?: () => void;
  /** Відкриває модальне вікно «Мости» зі списком мостів Києва, Дніпра та Запоріжжя. */
  onOpenBridges?: () => void;
  /** Кількість перекритих мостів для червоного індикатора на кнопці. */
  closedBridgesCount?: number;
  /** Центрує карту на POI, вибраному зі списку «по дорозі». */
  onShowPoiOnMap: (poi: RoutePoi) => void;
  /** Запускає інерційну навігацію без GPS по обраному маршруту. */
  onStartDeadReckoning?: () => void;
  /** Актуальна GPS-точка водія для швидкого вибору «🎯 Моє місцезнаходження». */
  myLocation?: GeocodingResult | null;
  /** Повертає «Моє місцезнаходження» в поле «Звідки» одним кліком. */
  onUseMyLocation?: () => void;
  /** Викликається при фокусі на полі «Звідки»; true — поле вже оброблено (очищено). */
  onOriginFocus?: () => boolean;
  /** Чи згорнута панель пошуку (контролюється батьківським компонентом). */
  isCollapsed: boolean;
  /** Повідомляє батьківському компоненту про згортання/розгортання панелі. */
  onCollapsedChange: (collapsed: boolean) => void;
}

interface AddressFieldProps {
  id: string;
  label: string;
  placeholder: string;
  accent: 'origin' | 'destination';
  query: string;
  selected: GeocodingResult | null;
  onQueryChange: (query: string) => void;
  onSelect: (point: GeocodingResult | null) => void;
  /** Обробка фокусу (напр. миттєве очищення «Моє місцезнаходження»). */
  onFieldFocus?: () => boolean;
  /** Швидка дія під полем (для «Звідки» — «🎯 Моє місцезнаходження»). */
  quickAction?: { label: string; onClick: () => void } | null;
}

const MIN_QUERY_LENGTH = 3;

function AddressField({
  id,
  label,
  placeholder,
  accent,
  query,
  selected,
  onQueryChange,
  onSelect,
  onFieldFocus,
  quickAction,
}: AddressFieldProps) {
  const [results, setResults] = useState<GeocodingResult[]>([]);
  const [isOpen, setIsOpen] = useState(false);
  const [isLoading, setIsLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [activeIndex, setActiveIndex] = useState(-1);

  const containerRef = useRef<HTMLDivElement | null>(null);
  const inputRef = useRef<HTMLInputElement | null>(null);
  const geocoderRef = useRef<DebouncedGeocoder | null>(null);
  const requestIdRef = useRef(0);

  // Дебаунс-геокодер живе стільки ж, скільки й поле вводу.
  useEffect(() => {
    const geocoder = new DebouncedGeocoder(350);
    geocoderRef.current = geocoder;
    return () => {
      requestIdRef.current += 1;
      geocoder.cancel();
      geocoderRef.current = null;
    };
  }, []);

  // Клік поза полем закриває список підказок.
  useEffect(() => {
    function handlePointerDown(event: PointerEvent): void {
      if (!containerRef.current?.contains(event.target as Node)) {
        setIsOpen(false);
      }
    }
    document.addEventListener('pointerdown', handlePointerDown);
    return () => document.removeEventListener('pointerdown', handlePointerDown);
  }, []);

  function runSearch(rawQuery: string): void {
    const trimmed = rawQuery.trim();
    const requestId = ++requestIdRef.current;
    const geocoder = geocoderRef.current;
    if (!geocoder) return;

    if (trimmed.length < MIN_QUERY_LENGTH) {
      geocoder.cancel();
      setResults([]);
      setIsLoading(false);
      setError(null);
      setIsOpen(false);
      setActiveIndex(-1);
      return;
    }

    setIsOpen(true);
    setIsLoading(true);
    setError(null);
    setActiveIndex(-1);

    geocoder
      .search(trimmed)
      .then((items) => {
        if (requestId !== requestIdRef.current) return;
        setResults(items);
        setIsLoading(false);
      })
      .catch((reason: unknown) => {
        if (requestId !== requestIdRef.current) return;
        const isAbort = reason instanceof DOMException && reason.name === 'AbortError';
        if (!isAbort) {
          setResults([]);
          setError('Не вдалося виконати пошук. Перевірте з’єднання з інтернетом.');
        }
        setIsLoading(false);
      });
  }

  function handleChange(event: ChangeEvent<HTMLInputElement>): void {
    const nextQuery = event.target.value;
    onQueryChange(nextQuery);
    if (selected) onSelect(null);
    runSearch(nextQuery);
  }

  function handleClear(): void {
    requestIdRef.current += 1;
    geocoderRef.current?.cancel();
    onQueryChange('');
    if (selected) onSelect(null);
    setResults([]);
    setError(null);
    setIsLoading(false);
    setIsOpen(false);
    setActiveIndex(-1);
    inputRef.current?.focus();
  }

  function handleSelect(item: GeocodingResult): void {
    requestIdRef.current += 1;
    geocoderRef.current?.cancel();
    onQueryChange(item.label);
    onSelect(item);
    setResults([]);
    setError(null);
    setIsLoading(false);
    setIsOpen(false);
    setActiveIndex(-1);
  }

  function handleFocus(): void {
    if (onFieldFocus?.()) {
      setResults([]);
      setIsOpen(false);
      setIsLoading(false);
      setActiveIndex(-1);
      return;
    }
    const trimmed = query.trim();
    const isSelectedLabel = Boolean(selected && trimmed === selected.label);
    if (trimmed.length < MIN_QUERY_LENGTH || isSelectedLabel) return;

    setIsOpen(true);
    if (results.length === 0 && !isLoading && !error) {
      runSearch(trimmed);
    }
  }

  function handleKeyDown(event: KeyboardEvent<HTMLInputElement>): void {
    if (event.key === 'ArrowDown') {
      event.preventDefault();
      if (!isOpen) {
        setIsOpen(true);
        return;
      }
      if (results.length > 0) {
        setActiveIndex((index) => (index + 1) % results.length);
      }
    } else if (event.key === 'ArrowUp') {
      event.preventDefault();
      if (results.length > 0) {
        setActiveIndex((index) => (index <= 0 ? results.length - 1 : index - 1));
      }
    } else if (event.key === 'Enter') {
      if (isOpen && activeIndex >= 0 && results[activeIndex]) {
        event.preventDefault();
        handleSelect(results[activeIndex]);
      }
    } else if (event.key === 'Escape') {
      setIsOpen(false);
    }
  }

  const trimmedQuery = query.trim();
  const showDropdown =
    isOpen &&
    trimmedQuery.length >= MIN_QUERY_LENGTH &&
    !(selected && trimmedQuery === selected.label);

  const accentDotClass = accent === 'origin' ? 'bg-emerald-500' : 'bg-blue-600';
  const AccentIcon = accent === 'origin' ? Circle : Flag;

  return (
    <div ref={containerRef} className="relative">
      <label htmlFor={id} className="sr-only">
        {label}
      </label>
      <div className="flex items-center gap-2.5 rounded-xl border border-slate-200 bg-white px-3 py-2 transition focus-within:border-blue-500 focus-within:ring-2 focus-within:ring-blue-100">
        <span
          className={`flex h-6 w-6 shrink-0 items-center justify-center rounded-full ${accent === 'origin' ? 'bg-emerald-50 text-emerald-600' : 'bg-blue-50 text-blue-600'}`}
          aria-hidden="true"
        >
          <AccentIcon className="h-3.5 w-3.5" fill={accent === 'origin' ? 'currentColor' : 'none'} strokeWidth={2.4} />
        </span>
        <div className="min-w-0 flex-1">
          <div className="text-[10px] font-semibold uppercase tracking-[0.12em] text-slate-400">
            {label}
          </div>
          <input
            ref={inputRef}
            id={id}
            type="text"
            value={query}
            onChange={handleChange}
            onKeyDown={handleKeyDown}
            onFocus={handleFocus}
            placeholder={placeholder}
            autoComplete="off"
            spellCheck={false}
            role="combobox"
            aria-expanded={showDropdown}
            aria-controls={`${id}-listbox`}
            aria-autocomplete="list"
            className="w-full bg-transparent text-sm font-medium text-slate-900 outline-none placeholder:font-normal placeholder:text-slate-400"
          />
        </div>
        {isLoading ? (
          <Loader2 className="h-4 w-4 shrink-0 animate-spin text-blue-500" aria-label="Пошук…" />
        ) : query.length > 0 ? (
          <button
            type="button"
            onClick={handleClear}
            aria-label={`Очистити поле «${label}»`}
            className="flex h-6 w-6 shrink-0 items-center justify-center rounded-md text-slate-400 transition hover:bg-slate-100 hover:text-slate-600"
          >
            <X className="h-3.5 w-3.5" />
          </button>
        ) : (
          <span className={`h-1.5 w-1.5 shrink-0 rounded-full ${accentDotClass}`} aria-hidden="true" />
        )}
      </div>

      {quickAction && trimmedQuery.length === 0 && (
        <button
          type="button"
          onMouseDown={(event) => event.preventDefault()}
          onClick={() => {
            quickAction.onClick();
            setResults([]);
            setError(null);
            setIsOpen(false);
            setActiveIndex(-1);
          }}
          className="mt-1.5 flex w-full items-center gap-2 rounded-lg border border-dashed border-emerald-300 bg-emerald-50/70 px-3 py-2 text-left text-xs font-bold text-emerald-800 transition hover:border-emerald-400 hover:bg-emerald-50 focus:outline-none focus-visible:ring-2 focus-visible:ring-emerald-400"
        >
          <span aria-hidden="true">🎯</span>
          <span>{quickAction.label}</span>
        </button>
      )}

      {showDropdown && (
        <div className="absolute left-0 right-0 top-[calc(100%+4px)] z-50 max-h-[280px] overflow-y-auto overscroll-contain rounded-xl border border-slate-200 bg-white shadow-xl shadow-slate-900/10">
          {error ? (
            <div role="alert" className="flex items-start gap-2 px-3 py-3 text-xs text-red-600">
              <AlertCircle className="mt-0.5 h-4 w-4 shrink-0" />
              <span>{error}</span>
            </div>
          ) : isLoading && results.length === 0 ? (
            <div className="space-y-2.5 px-3 py-3" aria-label="Завантаження результатів">
              {[0, 1, 2].map((row) => (
                <div key={row} className="flex items-center gap-2.5">
                  <span className="h-7 w-7 animate-pulse rounded-full bg-slate-100" />
                  <span className="flex-1 space-y-1.5">
                    <span className="block h-2.5 w-2/3 animate-pulse rounded-full bg-slate-100" />
                    <span className="block h-2 w-1/2 animate-pulse rounded-full bg-slate-100" />
                  </span>
                </div>
              ))}
            </div>
          ) : results.length === 0 ? (
            <div className="px-3 py-3.5 text-xs text-slate-500">
              Нічого не знайдено. Спробуйте вказати місто або область.
            </div>
          ) : (
            <ul
              id={`${id}-listbox`}
              role="listbox"
              aria-label={`Підказки адрес для поля «${label}»`}
              className="rounded-xl p-1"
            >
              {results.map((item, index) => (
                <li key={`${item.id}-${index}`} role="option" aria-selected={index === activeIndex}>
                  <button
                    type="button"
                    tabIndex={-1}
                    onMouseDown={(event) => event.preventDefault()}
                    onClick={() => handleSelect(item)}
                    onMouseEnter={() => setActiveIndex(index)}
                    className={`flex w-full items-start gap-2 rounded-lg px-3 py-2 text-left transition ${
                      index === activeIndex ? 'bg-blue-50' : 'hover:bg-slate-50'
                    }`}
                  >
                    <MapPin className="mt-0.5 h-4 w-4 shrink-0 text-slate-400" aria-hidden="true" />
                    <span className="min-w-0 flex-1">
                      <span className="block truncate text-[13px] font-semibold leading-tight text-slate-900">
                        {item.name}
                      </span>
                      <span className="mt-0.5 block truncate text-[11px] leading-tight text-slate-500">
                        {item.details}
                      </span>
                    </span>
                  </button>
                </li>
              ))}
            </ul>
          )}
        </div>
      )}
    </div>
  );
}

function StatBlock({
  icon,
  label,
  value,
  valueStyle,
}: {
  icon: ReactNode;
  label: string;
  value: string;
  valueStyle?: CSSProperties;
}) {
  return (
    <div className="min-w-0 rounded-lg bg-white px-2.5 py-2 ring-1 ring-slate-200/70">
      <div className="flex items-center gap-1 text-[10px] font-semibold uppercase tracking-wider text-slate-400">
        <span className="[&>svg]:h-3 [&>svg]:w-3" aria-hidden="true">
          {icon}
        </span>
        {label}
      </div>
      <div className="mt-1 truncate text-sm font-bold tracking-tight text-slate-900" style={valueStyle}>
        {value}
      </div>
    </div>
  );
}

/** «1 камера», «2 камери», «5 камер» — узгодження іменника з числівником. */
function formatCamerasCount(count: number): string {
  const mod10 = count % 10;
  const mod100 = count % 100;
  if (mod10 === 1 && mod100 !== 11) return `${count} камера`;
  if (mod10 >= 2 && mod10 <= 4 && (mod100 < 12 || mod100 > 14)) return `${count} камери`;
  return `${count} камер`;
}

/** Кілометраж камери від старту: «850 м», «4,2 км», «46 км». */
function formatRouteKm(km: number): string {
  if (!Number.isFinite(km) || km < 0) return '—';
  if (km < 1) return `${Math.round(km * 1000)} м`;
  if (km < 10) return `${km.toFixed(1).replace('.', ',')} км`;
  return `${Math.round(km)} км`;
}

const POI_FILTER_OPTIONS: ReadonlyArray<{ value: 'all' | PoiType; label: string }> = [
  { value: 'all', label: 'Всі' },
  { value: 'fuel', label: '⛽ АЗС' },
  { value: 'tyres', label: '🛞 Шиномонтаж' },
];

function RouteSummary({
  route,
  mode,
  totalRoutes,
  onReset,
  fastRoute,
  fuelSettings,
  onFuelSettingsChange,
  onShowPoiOnMap,
  onStartDeadReckoning,
  isAlternativeMode,
  altIndex,
  alternativeCount,
  shortestRoute,
}: {
  route: RouteAlternative;
  mode: RouteMode;
  totalRoutes: number;
  onReset: () => void;
  /** Найшвидший маршрут для порівняння вартості пального в режимі «Комфорт». */
  fastRoute: RouteAlternative | null;
  fuelSettings: FuelSettings;
  onFuelSettingsChange: (settings: FuelSettings) => void;
  onShowPoiOnMap: (poi: RoutePoi) => void;
  onStartDeadReckoning?: () => void;
  isAlternativeMode: boolean;
  altIndex: number;
  alternativeCount: number;
  shortestRoute: RouteAlternative | null;
}) {
  const [camerasOpen, setCamerasOpen] = useState(false);
  const [poisOpen, setPoisOpen] = useState(false);
  const [poiFilter, setPoiFilter] = useState<'all' | PoiType>('all');
  const isFootMode = mode === 'foot';
  const { metrics } = route;
  const routeCameras = route.cameras ?? [];
  const routeEvents = route.events ?? [];
  const routePois = route.pois ?? [];
  const filteredPois =
    poiFilter === 'all' ? routePois : routePois.filter((poi) => poi.type === poiFilter);
  const eventsWarning = formatRouteEventsWarning(routeEvents);
  const closedBridgesWarning = isFootMode
    ? formatClosedPedestrianBridgesRouteWarning(route.closedBridges ?? [])
    : formatClosedBridgesRouteWarning(route.closedBridges ?? []);
  const distanceKm = getRouteDistanceKm(route);
  const fastDistanceKm = fastRoute ? getRouteDistanceKm(fastRoute) : null;
  const fuelCost = isFootMode ? 0 : calculateFuelCost(distanceKm, fuelSettings);
  const modeBadge = isFootMode
    ? { label: '🚶 Пішки', className: 'bg-teal-100 text-teal-700' }
    : mode === 'fast'
      ? { label: '⚡ Швидкий', className: 'bg-blue-100 text-blue-700' }
      : { label: '🛣️ Комфорт', className: 'bg-emerald-100 text-emerald-700' };
  const hasRating = metrics.ratedDistanceKm > 0;
  const ratingColor = hasRating ? getRatingColor(metrics.avgRating) : '#94a3b8';
  const coveragePercent = Math.round(metrics.coverage * 100);
  const matchedRefs = Array.from(new Set(metrics.matchedRoads.map((road) => road.ref)));
  const refsPreview = matchedRefs.slice(0, 4).join(', ');
  const hiddenRefsCount = Math.max(0, matchedRefs.length - 4);
  const displayAltIndex =
    alternativeCount > 0 ? Math.min(Math.max(altIndex, 0), alternativeCount - 1) : 0;
  const diffFromShortestKm = shortestRoute
    ? Math.max(0, (route.distance - shortestRoute.distance) / 1000)
    : 0;
  const diffFromShortestLabel =
    diffFromShortestKm >= 100
      ? diffFromShortestKm.toFixed(0)
      : diffFromShortestKm.toFixed(1).replace('.', ',');

  return (
    <div className="mt-3 rounded-xl border border-slate-200 bg-slate-50/80 p-3">
      <div className="flex items-center justify-between gap-2">
        <span className="text-[11px] font-semibold uppercase tracking-[0.12em] text-slate-500">
          Обраний маршрут
        </span>
        {isAlternativeMode ? (
          <span className="inline-flex items-center gap-1 rounded-full bg-amber-100 px-2 py-0.5 text-[11px] font-semibold text-amber-800">
            🅰️ Альтернативний
          </span>
        ) : (
          <span
            className={`inline-flex items-center gap-1 rounded-full px-2 py-0.5 text-[11px] font-semibold ${modeBadge.className}`}
          >
            {modeBadge.label}
          </span>
        )}
      </div>

      {isAlternativeMode && (
        <div className="mt-2 rounded-lg border border-amber-300 bg-amber-50 px-2.5 py-2 text-[11px] font-semibold leading-snug text-amber-900">
          {`🅰️ Альтернативний варіант ${displayAltIndex + 1} з ${alternativeCount}${
            shortestRoute ? ` (+${diffFromShortestLabel} км від найкоротшого)` : ''
          }`}
        </div>
      )}

      <div className="mt-2.5 grid grid-cols-3 gap-2">
        <StatBlock icon={<Clock />} label="Час" value={formatDuration(route.duration)} />
        <StatBlock icon={<Ruler />} label="Відстань" value={formatDistance(route.distance)} />
        <StatBlock
          icon={<Star />}
          label="Якість"
          value={hasRating ? `${metrics.avgRating.toFixed(1)} / 5` : '—'}
          valueStyle={hasRating ? { color: ratingColor } : undefined}
        />
      </div>

      <p className="mt-2 flex flex-wrap items-center gap-x-1.5 text-[11px] font-medium text-slate-600">
        <span>{formatDuration(route.duration)}</span>
        <span aria-hidden="true">•</span>
        <span>{formatDistance(route.distance)}</span>
        <span aria-hidden="true">•</span>
        <span className="font-bold text-emerald-700">{formatFuelCost(fuelCost)}</span>
      </p>

      {onStartDeadReckoning && (
        <button
          type="button"
          onClick={onStartDeadReckoning}
          className="mt-2.5 flex min-h-12 w-full items-center justify-center gap-2 rounded-xl border border-amber-300 bg-linear-to-r from-amber-400 to-orange-400 px-3 py-2.5 text-center text-sm font-extrabold leading-tight text-slate-950 shadow-[0_10px_24px_-10px_rgba(217,119,6,0.8)] transition hover:from-amber-300 hover:to-orange-300 focus:outline-none focus-visible:ring-2 focus-visible:ring-amber-500 active:scale-[0.99]"
        >
          <span aria-hidden="true" className="text-base leading-none">
            🧭
          </span>
          <span>Їхати без GPS (РЭБ / Інерція)</span>
        </button>
      )}

      {closedBridgesWarning && (
        <div
          role="alert"
          className="mt-2 rounded-lg border-2 border-red-300 bg-red-50 px-2.5 py-2 text-[11px] font-extrabold leading-snug text-red-700"
        >
          {closedBridgesWarning}
        </div>
      )}

      {eventsWarning && (
        <div
          role="alert"
          className="mt-2 rounded-lg border border-amber-200 bg-amber-50 px-2.5 py-2 text-[11px] font-semibold leading-snug text-amber-800"
        >
          {eventsWarning}
        </div>
      )}

      <div className="mt-2.5 flex flex-wrap items-center gap-x-3 gap-y-1 text-[11px] text-slate-500">
        <span className="inline-flex items-center gap-1.5">
          <span
            className="h-2 w-2 rounded-full"
            style={{ backgroundColor: ratingColor }}
            aria-hidden="true"
          />
          {hasRating ? getRatingLabel(metrics.avgRating) : 'Немає даних про покриття'}
        </span>
        <span aria-hidden="true">·</span>
        <span>Оцінено {coveragePercent}% маршруту</span>
      </div>

      {matchedRefs.length > 0 && (
        <p className="mt-1 text-[11px] text-slate-500">
          Траси на шляху: <span className="font-semibold text-slate-700">{refsPreview}</span>
          {hiddenRefsCount > 0 ? ` +${hiddenRefsCount}` : ''}
        </p>
      )}

      {!isFootMode && (
        <FuelCalculator
          distanceKm={distanceKm}
          fastDistanceKm={fastDistanceKm}
          mode={mode}
          settings={fuelSettings}
          onSettingsChange={onFuelSettingsChange}
        />
      )}

      {routeCameras.length > 0 && (
        <div className="mt-2.5 border-t border-slate-200/80 pt-2.5">
          <button
            type="button"
            onClick={() => setCamerasOpen((open) => !open)}
            aria-expanded={camerasOpen}
            aria-controls={`route-cameras-${route.id}`}
            className="flex w-full items-center justify-between gap-2 rounded-lg text-left text-xs font-semibold text-slate-800 transition hover:text-amber-700 focus:outline-none focus-visible:ring-2 focus-visible:ring-amber-400"
          >
            <span className="min-w-0">
              📸 {formatCamerasCount(routeCameras.length)} автофіксації на маршруті
            </span>
            <ChevronDown
              className={`h-4 w-4 shrink-0 text-slate-400 transition-transform ${
                camerasOpen ? 'rotate-180' : ''
              }`}
              aria-hidden="true"
            />
          </button>

          {camerasOpen && (
            <ol
              id={`route-cameras-${route.id}`}
              aria-label="Камери автофіксації на маршруті за порядком"
              className="vialy-route-cameras mt-2 max-h-44 space-y-1.5 overflow-y-auto pr-1"
            >
              {routeCameras.map((camera, index) => (
                <li
                  key={`${camera.id}-${index}`}
                  className="flex items-start gap-2 rounded-lg bg-white px-2.5 py-1.5 ring-1 ring-slate-200/70"
                >
                  <span className="mt-0.5 min-w-11 shrink-0 rounded-md bg-amber-50 px-1.5 py-0.5 text-center text-[10px] font-bold tabular-nums text-amber-700">
                    {formatRouteKm(camera.km)}
                  </span>
                  <span className="min-w-0 flex-1">
                    <span className="block text-[11px] font-semibold leading-snug text-slate-800">
                      {camera.address}
                    </span>
                    <span className="mt-0.5 block text-[10px] leading-snug text-slate-500">
                      {camera.speedLimit !== null
                        ? `Обмеження: ${camera.speedLimit} км/год`
                        : 'Обмеження не вказано'}
                      {' · '}
                      {camera.direction}
                    </span>
                  </span>
                </li>
              ))}
            </ol>
          )}
        </div>
      )}

      {routeCameras.length === 0 && (
        <p className="mt-2.5 border-t border-slate-200/80 pt-2.5 text-[11px] text-slate-500">
          📸 Камер автофіксації на маршруті немає
        </p>
      )}

      <div className="mt-2.5 border-t border-slate-200/80 pt-2.5">
        <button
          type="button"
          onClick={() => setPoisOpen((open) => !open)}
          aria-expanded={poisOpen}
          aria-controls={`route-pois-${route.id}`}
          className="flex w-full items-center justify-between gap-2 rounded-lg text-left text-xs font-semibold text-slate-800 transition hover:text-sky-700 focus:outline-none focus-visible:ring-2 focus-visible:ring-sky-400"
        >
          <span className="min-w-0">
            ⛽ АЗС та шиномонтажі по дорозі (знайдено: {routePois.length})
          </span>
          <ChevronDown
            className={`h-4 w-4 shrink-0 text-slate-400 transition-transform ${
              poisOpen ? 'rotate-180' : ''
            }`}
            aria-hidden="true"
          />
        </button>

        {poisOpen && (
          <div id={`route-pois-${route.id}`}>
            <div
              role="group"
              aria-label="Фільтр об’єктів по дорозі"
              className="mt-2 flex flex-wrap gap-1.5"
            >
              {POI_FILTER_OPTIONS.map((option) => {
                const isActive = poiFilter === option.value;
                return (
                  <button
                    key={option.value}
                    type="button"
                    aria-pressed={isActive}
                    onClick={() => setPoiFilter(option.value)}
                    className={`rounded-full border px-2.5 py-1 text-[11px] font-semibold transition focus:outline-none focus-visible:ring-2 focus-visible:ring-sky-400 ${
                      isActive
                        ? 'border-sky-300 bg-sky-50 text-sky-800'
                        : 'border-slate-200 bg-white text-slate-500 hover:border-slate-300 hover:text-slate-700'
                    }`}
                  >
                    {option.label}
                  </button>
                );
              })}
            </div>

            {filteredPois.length === 0 ? (
              <p className="mt-2 text-[11px] text-slate-500">
                {routePois.length === 0
                  ? 'На маршруті не знайдено АЗС або шиномонтажів.'
                  : 'У цій категорії нічого не знайдено.'}
              </p>
            ) : (
              <ol
                aria-label="АЗС і шиномонтажі на маршруті за порядком"
                className="vialy-route-pois mt-2 max-h-56 space-y-1.5 overflow-y-auto pr-1"
              >
                {filteredPois.map((poi, index) => (
                  <li
                    key={`${poi.id}-${index}`}
                    className="flex items-center gap-2 rounded-lg bg-white px-2.5 py-1.5 ring-1 ring-slate-200/70"
                  >
                    <span className="min-w-11 shrink-0 rounded-md bg-sky-50 px-1.5 py-0.5 text-center text-[10px] font-bold tabular-nums text-sky-700">
                      {formatPoiKmShort(poi.km)}
                    </span>
                    <span className="min-w-0 flex-1">
                      <span className="block truncate text-[11px] font-semibold leading-snug text-slate-800">
                        {POI_TYPE_META[poi.type].icon} {poi.name}
                      </span>
                      <span className="block text-[10px] leading-snug text-slate-500">
                        {POI_TYPE_META[poi.type].label}
                      </span>
                    </span>
                    <button
                      type="button"
                      onClick={() => onShowPoiOnMap(poi)}
                      aria-label={`Показати на карті: ${formatPoiMarkerLabel(poi)}`}
                      className="inline-flex shrink-0 items-center gap-1 whitespace-nowrap rounded-lg border border-sky-200 bg-sky-50 px-2 py-1 text-[10px] font-semibold text-sky-700 transition hover:border-sky-300 hover:bg-sky-100 focus:outline-none focus-visible:ring-2 focus-visible:ring-sky-400"
                    >
                      <MapPin className="h-3 w-3" aria-hidden="true" />
                      Показати на карті
                    </button>
                  </li>
                ))}
              </ol>
            )}
          </div>
        )}
      </div>

      <div className="mt-2.5 flex items-center justify-between gap-2 border-t border-slate-200/80 pt-2.5">
        <span className="text-[11px] text-slate-500">
          {totalRoutes > 1
            ? `На карті обраний маршрут і ще ${totalRoutes - 1} ${
                totalRoutes - 1 === 1 ? 'альтернативний' : 'альтернативних'
              } сірим`
            : 'Альтернативних маршрутів немає'}
        </span>
        <button
          type="button"
          onClick={onReset}
          className="inline-flex shrink-0 items-center gap-1 rounded-lg px-1.5 py-1 text-[11px] font-semibold text-slate-500 transition hover:bg-slate-200/70 hover:text-slate-800"
        >
          <RotateCcw className="h-3 w-3" aria-hidden="true" />
          Скинути
        </button>
      </div>
    </div>
  );
}

const MODE_OPTIONS: Array<{ value: RouteMode; label: string; hint: string }> = [
  { value: 'fast', label: '⚡ Швидкий', hint: 'Найшвидший маршрут за часом OSRM' },
  { value: 'comfort', label: '🛣️ Комфорт', hint: 'В обхід розбитих і критичних ділянок' },
  {
    value: 'foot',
    label: 'Пішки',
    hint: 'Піший маршрут: час розраховано для середньої швидкості 5 км/год',
  },
];

export default function SearchPanel({
  origin,
  destination,
  originQuery,
  destinationQuery,
  onOriginQueryChange,
  onDestinationQueryChange,
  onOriginChange,
  onDestinationChange,
  onSwap,
  onReset,
  onRetry,
  mode,
  onModeChange,
  routes,
  selectedRoute,
  alternativeRoutes,
  isAlternativeMode,
  altIndex,
  shortestRoute,
  onAlternativeClick,
  isRouting,
  routingError,
  onOpenLeaderboard,
  onOpenBridges,
  closedBridgesCount = 0,
  onShowPoiOnMap,
  onStartDeadReckoning,
  myLocation,
  onUseMyLocation,
  onOriginFocus,
  isCollapsed,
  onCollapsedChange,
}: SearchPanelProps) {
  const activeMode = MODE_OPTIONS.find((option) => option.value === mode) ?? MODE_OPTIONS[0];

  // Пальне: налаштування з localStorage; під час гідрації використовуємо
  // дефолтний знімок, а після монтування useSyncExternalStore віддає збережений.
  const fuelSettings = useSyncExternalStore(
    subscribeFuelSettings,
    getFuelSettingsSnapshot,
    getFuelSettingsServerSnapshot,
  );

  const handleFuelSettingsChange = useCallback((next: FuelSettings) => {
    saveFuelSettings(next);
  }, []);

  const fastRoute = useMemo(() => pickBestRoute(routes, 'fast'), [routes]);

  const handleExpand = useCallback(
    (focusDestination: boolean) => {
      onCollapsedChange(false);
      if (!focusDestination) return;
      window.setTimeout(() => {
        const input = document.getElementById('destination-input') as HTMLInputElement | null;
        input?.focus();
      }, 0);
    },
    [onCollapsedChange],
  );

  const handleCollapse = useCallback(() => {
    onCollapsedChange(true);
  }, [onCollapsedChange]);

  const collapsedDestination = destinationQuery.trim()
    ? destinationQuery.trim()
    : destination?.label?.trim() ?? '';

  if (isCollapsed) {
    return (
      <section
        aria-label="Пошук маршруту"
        className="pointer-events-auto absolute left-3 right-3 top-3 z-20 md:left-5 md:right-auto md:top-5 md:w-[400px]"
      >
        <div className="vialy-search-panel--compact flex items-center gap-2 rounded-2xl border border-slate-200/80 bg-white/95 p-2 shadow-[0_18px_50px_-12px_rgba(15,23,42,0.28)] backdrop-blur-xl transition-shadow duration-200">
          <img
            src="/logo.png"
            alt="Vialy UA"
            className="w-9 h-9 object-contain shrink-0"
          />
          <button
            type="button"
            onClick={() => handleExpand(true)}
            aria-label="Куди їдемо? Відкрити пошук маршруту"
            title="Куди їдемо?"
            className="flex min-w-0 flex-1 items-center gap-2 rounded-xl border border-slate-200 bg-white px-3 py-2 text-left transition hover:border-blue-300 hover:bg-blue-50/40 focus:outline-none focus-visible:ring-2 focus-visible:ring-blue-400"
          >
            <Search className="h-4 w-4 shrink-0 text-slate-400" aria-hidden="true" />
            <span
              className={`truncate text-sm ${
                collapsedDestination
                  ? 'font-semibold text-slate-900'
                  : 'font-normal text-slate-400'
              }`}
            >
              {collapsedDestination || 'Куди їдемо?'}
            </span>
          </button>
          <Link
            href="/roads"
            aria-label="Список трас України"
            title="📋 Список трас України — каталог усіх трас"
            className="flex h-9 w-9 shrink-0 items-center justify-center rounded-full border border-sky-200 bg-sky-50 text-base leading-none shadow-sm transition hover:border-sky-300 hover:bg-sky-100 focus:outline-none focus-visible:ring-2 focus-visible:ring-sky-400"
          >
            <span aria-hidden="true">📋</span>
          </Link>
          {onOpenLeaderboard && (
            <button
              type="button"
              onClick={onOpenLeaderboard}
              aria-label="Відкрити топ водіїв тижня"
              title="Топ водіїв тижня"
              className="flex h-9 w-9 shrink-0 items-center justify-center rounded-full border border-amber-200 bg-amber-50 text-lg leading-none shadow-sm transition hover:border-amber-300 hover:bg-amber-100 focus:outline-none focus-visible:ring-2 focus-visible:ring-amber-400"
            >
              <span aria-hidden="true">🏆</span>
            </button>
          )}
          {onOpenBridges && (
            <button
              type="button"
              onClick={onOpenBridges}
              aria-label={
                (closedBridgesCount ?? 0) > 0
                  ? `Моніторинг мостів: ${closedBridgesCount} закрито. Відкрити список мостів`
                  : 'Моніторинг мостів. Відкрити список мостів'
              }
              title="Мости"
              className={`vialy-bridges-button relative flex h-9 w-9 shrink-0 items-center justify-center rounded-full border leading-none shadow-sm transition focus:outline-none focus-visible:ring-2 focus-visible:ring-sky-400 ${
                (closedBridgesCount ?? 0) > 0
                  ? 'border-red-300 bg-red-50 text-red-700 hover:border-red-400 hover:bg-red-100'
                  : 'border-sky-200 bg-sky-50 text-sky-700 hover:border-sky-300 hover:bg-sky-100'
              }`}
            >
              <BridgeIcon className="h-[18px] w-[18px]" />
              {(closedBridgesCount ?? 0) > 0 && (
                <span className="absolute -right-1 -top-1 inline-flex min-w-4 items-center justify-center rounded-full bg-red-600 px-1 text-[9px] font-extrabold leading-4 text-white">
                  {closedBridgesCount}
                </span>
              )}
            </button>
          )}
          <button
            type="button"
            onClick={() => handleExpand(false)}
            aria-expanded={false}
            aria-controls="search-panel-body"
            aria-label="Розгорнути панель маршруту"
            title="Розгорнути пошук"
            className="flex h-9 w-9 shrink-0 items-center justify-center rounded-full border border-slate-200 bg-white text-slate-500 shadow-sm transition hover:border-blue-300 hover:bg-blue-50 hover:text-blue-700 focus:outline-none focus-visible:ring-2 focus-visible:ring-blue-400"
          >
            <ChevronDown className="h-4 w-4" aria-hidden="true" />
          </button>
        </div>
      </section>
    );
  }

  return (
    <section
      aria-label="Пошук маршруту"
      className="pointer-events-auto absolute left-3 right-3 top-3 z-20 md:left-5 md:right-auto md:top-5 md:w-[400px]"
    >
      <div className="vialy-search-panel overflow-visible rounded-2xl border border-slate-200/80 bg-white/95 p-4 shadow-[0_18px_50px_-12px_rgba(15,23,42,0.28)] backdrop-blur-xl">
        <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-2.5">
            <img
              src="/logo.png"
              alt="Vialy UA"
              className="w-9 h-9 object-contain shrink-0"
            />
            <div>
              <h1 className="text-base font-extrabold leading-tight tracking-tight text-slate-900">
                Vialy <span className="text-blue-600">UA</span>
              </h1>
              <p className="text-[11px] font-medium text-slate-500">
                Карта якості доріг України
              </p>
            </div>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <Link
              href="/roads"
              aria-label="Список трас України"
              title="📋 Список трас України — каталог усіх трас"
              className="inline-flex h-9 shrink-0 items-center justify-center gap-1.5 rounded-full border border-sky-200 bg-sky-50 px-2.5 text-xs font-bold text-sky-700 shadow-sm transition hover:border-sky-300 hover:bg-sky-100 focus:outline-none focus-visible:ring-2 focus-visible:ring-sky-400 sm:px-3"
            >
              <span aria-hidden="true">📋</span>
              <span className="hidden sm:inline">Список трас</span>
            </Link>
            {onOpenLeaderboard && (
              <button
                type="button"
                onClick={onOpenLeaderboard}
                aria-label="Відкрити топ водіїв тижня"
                title="Топ водіїв тижня"
                className="flex h-9 w-9 items-center justify-center rounded-full border border-amber-200 bg-amber-50 text-lg leading-none shadow-sm transition hover:border-amber-300 hover:bg-amber-100 focus:outline-none focus-visible:ring-2 focus-visible:ring-amber-400"
              >
                <span aria-hidden="true">🏆</span>
              </button>
            )}
            {onOpenBridges && (
              <button
                type="button"
                onClick={onOpenBridges}
                aria-label={
                  (closedBridgesCount ?? 0) > 0
                    ? `Моніторинг мостів: ${closedBridgesCount} закрито. Відкрити список мостів`
                    : 'Моніторинг мостів. Відкрити список мостів'
                }
                title="Моніторинг статусу мостів (Київ, Дніпро, Запоріжжя)"
                className={`vialy-bridges-button inline-flex h-9 shrink-0 items-center justify-center gap-1.5 rounded-full border px-2.5 text-xs font-bold shadow-sm transition focus:outline-none focus-visible:ring-2 focus-visible:ring-sky-400 sm:px-3 ${
                  (closedBridgesCount ?? 0) > 0
                    ? 'border-red-300 bg-red-50 text-red-700 hover:border-red-400 hover:bg-red-100'
                    : 'border-sky-200 bg-sky-50 text-sky-700 hover:border-sky-300 hover:bg-sky-100'
                }`}
              >
                <BridgeIcon className="h-[18px] w-[18px] shrink-0" />
                <span className="hidden sm:inline">
                  Мости
                  {(closedBridgesCount ?? 0) > 0 ? ` (${closedBridgesCount})` : ''}
                </span>
              </button>
            )}
            <button
              type="button"
              onClick={handleCollapse}
              aria-expanded={true}
              aria-controls="search-panel-body"
              aria-label="Згорнути панель маршруту"
              title="Згорнути панель, щоб побачити маршрут на карті"
              className="flex h-9 w-9 shrink-0 items-center justify-center rounded-full border border-slate-200 bg-white text-slate-500 shadow-sm transition hover:border-blue-300 hover:bg-blue-50 hover:text-blue-700 focus:outline-none focus-visible:ring-2 focus-visible:ring-blue-400"
            >
              <ChevronUp className="h-4 w-4" aria-hidden="true" />
            </button>
          </div>
        </div>

        <div id="search-panel-body" className="vialy-search-body">
          <div className="flex items-stretch gap-2">
            <div className="min-w-0 flex-1 space-y-2">
              <AddressField
                id="origin-input"
                label="Звідки"
                placeholder="Місто або адреса, напр. Київ"
                accent="origin"
                query={originQuery}
                selected={origin}
                onQueryChange={onOriginQueryChange}
                onSelect={onOriginChange}
                onFieldFocus={onOriginFocus}
                quickAction={
                  myLocation && onUseMyLocation
                    ? { label: 'Моє місцезнаходження', onClick: onUseMyLocation }
                    : null
                }
              />
              <AddressField
                id="destination-input"
                label="Куди"
                placeholder="Місто або адреса, напр. Львів"
                accent="destination"
                query={destinationQuery}
                selected={destination}
                onQueryChange={onDestinationQueryChange}
                onSelect={onDestinationChange}
              />
            </div>
            <button
              type="button"
              onClick={onSwap}
              disabled={
                !origin &&
                !destination &&
                originQuery.length === 0 &&
                destinationQuery.length === 0
              }
              aria-label="Поміняти місцями «Звідки» та «Куди»"
              title="Поміняти місцями"
              className="flex w-10 shrink-0 items-center justify-center self-center rounded-full border border-slate-200 bg-white text-slate-500 shadow-sm transition hover:border-blue-300 hover:bg-blue-50 hover:text-blue-600 focus:outline-none focus-visible:ring-2 focus-visible:ring-blue-400 disabled:cursor-not-allowed disabled:opacity-40"
            >
              <ArrowDownUp className="h-4 w-4" aria-hidden="true" />
            </button>
          </div>

          <div className="mt-3">
            <div
              role="group"
              aria-label="Режим побудови маршруту"
              className="flex items-stretch gap-1 rounded-xl bg-slate-100 p-1"
            >
              {MODE_OPTIONS.map((option) => {
                const isActive = !isAlternativeMode && option.value === mode;
                return (
                  <button
                    key={option.value}
                    type="button"
                    aria-pressed={isActive}
                    onClick={() => onModeChange(option.value)}
                    title={option.hint}
                    className={`min-w-0 flex-1 rounded-lg px-1.5 py-2 text-xs font-semibold transition focus:outline-none focus-visible:ring-2 focus-visible:ring-blue-400 sm:text-sm ${
                      isActive
                        ? 'bg-white text-slate-900 shadow-sm ring-1 ring-slate-200'
                        : 'text-slate-500 hover:text-slate-700'
                    }`}
                  >
                    {option.value === 'foot' ? (
                      <span className="inline-flex items-center justify-center gap-1">
                        <Footprints className="h-4 w-4 shrink-0" aria-hidden="true" />
                        <span>{option.label}</span>
                      </span>
                    ) : (
                      option.label
                    )}
                  </button>
                );
              })}
              <button
                type="button"
                aria-pressed={isAlternativeMode}
                aria-label={
                  alternativeRoutes.length > 0
                    ? 'Альтернативний маршрут: показати наступний варіант'
                    : 'Альтернативні маршрути відсутні'
                }
                title={
                  alternativeRoutes.length > 0
                    ? '🅰️ Альтернативний маршрут — натисніть, щоб перебрати наступний'
                    : 'Альтернативних маршрутів немає'
                }
                onClick={onAlternativeClick}
                disabled={alternativeRoutes.length === 0}
                className={`inline-flex shrink-0 items-center justify-center gap-1 rounded-lg border px-2 py-2 text-sm font-bold transition focus:outline-none focus-visible:ring-2 focus-visible:ring-amber-400 active:scale-95 disabled:cursor-not-allowed disabled:opacity-40 ${
                  isAlternativeMode
                    ? 'border-amber-500 bg-amber-500 text-white shadow-sm'
                    : 'border-transparent bg-white/60 text-slate-600 hover:bg-white hover:text-amber-700'
                }`}
              >
                <span
                  aria-hidden="true"
                  className={`flex h-5 w-5 items-center justify-center rounded-md text-[11px] font-extrabold leading-none ${
                    isAlternativeMode
                      ? 'bg-white/20 text-white'
                      : 'bg-amber-100 text-amber-700'
                  }`}
                >
                  А
                </span>
                {isAlternativeMode && alternativeRoutes.length > 0 && (
                  <span className="text-[11px] font-semibold tabular-nums">
                    {Math.min(altIndex, alternativeRoutes.length - 1) + 1}/
                    {alternativeRoutes.length}
                  </span>
                )}
              </button>
            </div>
            <p className="mt-1.5 px-1 text-[11px] text-slate-500">
              {isAlternativeMode
                ? 'Альтернативний варіант: натискайте «А», щоб показати наступний маршрут'
                : activeMode.hint}
            </p>
          </div>

          {isRouting && (
            <div
              role="status"
              className="mt-3 flex items-center gap-2 rounded-xl border border-blue-100 bg-blue-50 px-3 py-2.5 text-xs font-medium text-blue-700"
            >
              <Loader2 className="h-4 w-4 shrink-0 animate-spin" aria-hidden="true" />
              Будуємо маршрут і аналізуємо покриття…
            </div>
          )}

          {routingError && !isRouting && (
            <div
              role="alert"
              className="mt-3 flex items-start gap-2 rounded-xl border border-red-200 bg-red-50 px-3 py-2.5 text-xs text-red-700"
            >
              <AlertCircle className="mt-0.5 h-4 w-4 shrink-0" aria-hidden="true" />
              <div className="min-w-0 flex-1">
                <p className="font-medium">{routingError}</p>
                <button
                  type="button"
                  onClick={onRetry}
                  className="mt-1.5 inline-flex items-center gap-1.5 rounded-lg bg-white px-2 py-1 text-[11px] font-semibold text-red-700 ring-1 ring-red-200 transition hover:bg-red-100"
                >
                  <RefreshCw className="h-3 w-3" aria-hidden="true" />
                  Спробувати ще раз
                </button>
              </div>
            </div>
          )}

          {selectedRoute && !isRouting && !routingError && (
            <RouteSummary
              route={selectedRoute}
              mode={mode}
              totalRoutes={routes.length}
              onReset={onReset}
              fastRoute={fastRoute}
              fuelSettings={fuelSettings}
              onFuelSettingsChange={handleFuelSettingsChange}
              onShowPoiOnMap={onShowPoiOnMap}
              onStartDeadReckoning={onStartDeadReckoning}
              isAlternativeMode={isAlternativeMode}
              altIndex={altIndex}
              alternativeCount={alternativeRoutes.length}
              shortestRoute={shortestRoute}
            />
          )}

          <p className="vialy-panel-hint mt-3 hidden items-center gap-1.5 text-[11px] text-slate-400 md:flex">
            <MousePointerClick className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
            Натисніть на дорогу, щоб переглянути оцінки та залишити відгук.
          </p>
        </div>
      </div>
    </section>
  );
}
