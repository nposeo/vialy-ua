import type { RouteAlternative } from '@/types/road';

/** Налаштування та розрахунок пального для картки маршруту (етап 7). */

export const FUEL_STORAGE_KEY = 'vialy:fuel-settings';

export type FuelType = 'a95' | 'diesel' | 'gas';

export interface FuelSettings {
  /** Обраний тип пального. */
  fuel: FuelType;
  /** Редаговані ціни за літр для кожного типу пального, грн. */
  prices: Record<FuelType, number>;
  /** Середній розхід на 100 км, літри. */
  consumption: number;
}

export interface FuelOption {
  id: FuelType;
  label: string;
  defaultPrice: number;
}

export const FUEL_OPTIONS: readonly FuelOption[] = [
  { id: 'a95', label: 'А-95', defaultPrice: 56.5 },
  { id: 'diesel', label: 'Дизель', defaultPrice: 53.5 },
  { id: 'gas', label: 'Газ', defaultPrice: 35 },
];

export const DEFAULT_FUEL_CONSUMPTION = 8.0;
export const MIN_FUEL_PRICE = 0.01;
export const MAX_FUEL_PRICE = 999.99;
export const MIN_FUEL_CONSUMPTION = 0.1;
export const MAX_FUEL_CONSUMPTION = 99.9;

function createDefaultFuelSettings(): FuelSettings {
  return {
    fuel: 'a95',
    prices: {
      a95: 56.5,
      diesel: 53.5,
      gas: 35,
    },
    consumption: DEFAULT_FUEL_CONSUMPTION,
  };
}

export { createDefaultFuelSettings };

const DEFAULT_FUEL_SETTINGS: FuelSettings = createDefaultFuelSettings();
let cachedFuelSettings: FuelSettings | null = null;
const fuelListeners = new Set<() => void>();

function isFuelType(value: unknown): value is FuelType {
  return value === 'a95' || value === 'diesel' || value === 'gas';
}

function clampNumber(value: unknown, min: number, max: number, fallback: number): number {
  const parsed = typeof value === 'number' ? value : Number(value);
  if (!Number.isFinite(parsed)) return fallback;
  return Math.min(max, Math.max(min, parsed));
}

function normalizeFuelSettings(raw: unknown): FuelSettings {
  const defaults = createDefaultFuelSettings();
  if (!raw || typeof raw !== 'object') return defaults;

  const candidate = raw as {
    fuel?: unknown;
    prices?: Partial<Record<FuelType, unknown>> | null;
    consumption?: unknown;
  };

  const prices = { ...defaults.prices };
  if (candidate.prices && typeof candidate.prices === 'object') {
    for (const option of FUEL_OPTIONS) {
      prices[option.id] = clampNumber(
        candidate.prices[option.id],
        MIN_FUEL_PRICE,
        MAX_FUEL_PRICE,
        option.defaultPrice,
      );
    }
  }

  return {
    fuel: isFuelType(candidate.fuel) ? candidate.fuel : defaults.fuel,
    prices,
    consumption: clampNumber(
      candidate.consumption,
      MIN_FUEL_CONSUMPTION,
      MAX_FUEL_CONSUMPTION,
      defaults.consumption,
    ),
  };
}

/** Читає налаштування пального з localStorage (у разі помилки — значення за замовчуванням). */
export function loadFuelSettings(): FuelSettings {
  if (typeof window === 'undefined') return createDefaultFuelSettings();

  try {
    const raw = window.localStorage.getItem(FUEL_STORAGE_KEY);
    if (!raw) return createDefaultFuelSettings();
    return normalizeFuelSettings(JSON.parse(raw) as unknown);
  } catch {
    return createDefaultFuelSettings();
  }
}

export const getFuelSettingsServerSnapshot = (): FuelSettings => DEFAULT_FUEL_SETTINGS;

/** Повертає актуальний знімок налаштувань пального (стабільний між змінами). */
export function getFuelSettingsSnapshot(): FuelSettings {
  if (cachedFuelSettings === null) cachedFuelSettings = loadFuelSettings();
  return cachedFuelSettings;
}

/** Підписка на зміни налаштувань пального в цій вкладці та інших вкладках. */
export function subscribeFuelSettings(listener: () => void): () => void {
  fuelListeners.add(listener);

  function handleStorage(event: StorageEvent): void {
    if (event.key !== FUEL_STORAGE_KEY) return;
    cachedFuelSettings = loadFuelSettings();
    listener();
  }

  window.addEventListener('storage', handleStorage);
  return () => {
    fuelListeners.delete(listener);
    window.removeEventListener('storage', handleStorage);
  };
}

/** Зберігає налаштування пального в localStorage і повідомляє підписників. */
export function saveFuelSettings(settings: FuelSettings): void {
  const normalized = normalizeFuelSettings(settings);
  cachedFuelSettings = normalized;
  if (typeof window !== 'undefined') {
    try {
      window.localStorage.setItem(FUEL_STORAGE_KEY, JSON.stringify(normalized));
    } catch {
      // Сховище недоступне (приватний режим) — налаштування живуть до перезавантаження.
    }
  }
  for (const listener of fuelListeners) listener();
}

export function getSelectedFuelOption(settings: FuelSettings): FuelOption {
  return FUEL_OPTIONS.find((option) => option.id === settings.fuel) ?? FUEL_OPTIONS[0];
}

export function calculateFuelLiters(distanceKm: number, settings: FuelSettings): number {
  if (!Number.isFinite(distanceKm) || distanceKm <= 0) return 0;
  const liters = (distanceKm / 100) * settings.consumption;
  return Number.isFinite(liters) ? liters : 0;
}

export function calculateFuelCost(distanceKm: number, settings: FuelSettings): number {
  const price = settings.prices[settings.fuel];
  const cost = calculateFuelLiters(distanceKm, settings) * price;
  return Number.isFinite(cost) && cost > 0 ? cost : 0;
}

/** Довжина маршруту в кілометрах (геометрія Turf, із запасним значенням OSRM). */
export function getRouteDistanceKm(route: RouteAlternative): number {
  const turfKm = route.metrics?.totalDistanceKm;
  if (typeof turfKm === 'number' && Number.isFinite(turfKm) && turfKm > 0) return turfKm;
  const osrmKm = route.distance / 1000;
  return Number.isFinite(osrmKm) && osrmKm > 0 ? osrmKm : 0;
}

/** Групує цілу суму пробілами: 2170 → «2 170». */
export function formatHryvniaAmount(value: number): string {
  if (!Number.isFinite(value)) return '0';
  return Math.round(Math.abs(value))
    .toString()
    .replace(/\B(?=(\d{3})+(?!\d))/g, ' ');
}

/** «~2 170 грн». */
export function formatFuelCost(cost: number): string {
  return `~${formatHryvniaAmount(cost)} грн`;
}

/** «+140 грн» / «-85 грн». */
export function formatFuelCostDiff(diff: number): string {
  const sign = diff >= 0 ? '+' : '-';
  return `${sign}${formatHryvniaAmount(diff)} грн`;
}
