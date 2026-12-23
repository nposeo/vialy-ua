'use client';

import { useId, useState, type ChangeEvent } from 'react';
import { ChevronDown } from 'lucide-react';
import {
  FUEL_OPTIONS,
  MAX_FUEL_CONSUMPTION,
  MAX_FUEL_PRICE,
  MIN_FUEL_CONSUMPTION,
  MIN_FUEL_PRICE,
  calculateFuelCost,
  calculateFuelLiters,
  formatFuelCost,
  formatFuelCostDiff,
  type FuelSettings,
  type FuelType,
} from '@/lib/fuelCalculator';
import type { RouteMode } from '@/types/road';

interface FuelCalculatorProps {
  /** Довжина обраного маршруту, км. */
  distanceKm: number;
  /** Довжина найшвидшого маршруту для порівняння в режимі «Комфорт», км. */
  fastDistanceKm: number | null;
  mode: RouteMode;
  settings: FuelSettings;
  onSettingsChange: (settings: FuelSettings) => void;
}

function formatPriceInput(value: number): string {
  return Number.isFinite(value) ? value.toFixed(2).replace('.', ',') : '0,00';
}

function formatConsumptionInput(value: number): string {
  return Number.isFinite(value) ? value.toFixed(1).replace('.', ',') : '8,0';
}

function parseDecimalInput(raw: string): number {
  const normalized = raw.trim().replace(',', '.').replace(/\s+/g, '');
  if (!normalized) return Number.NaN;
  return Number(normalized);
}

/**
 * Згортуваний блок «⛽ Розрахунок пального» в картці побудованого маршруту:
 * тип пального (А-95 / Дизель / Газ), редагована ціна, розхід на 100 км,
 * вартість поїздки та порівняння «Комфорт» зі «Швидким».
 */
export default function FuelCalculator({
  distanceKm,
  fastDistanceKm,
  mode,
  settings,
  onSettingsChange,
}: FuelCalculatorProps) {
  const [expanded, setExpanded] = useState(false);
  const panelId = useId();
  // Поки поле у фокусі, показуємо сирий текст, який набирає користувач;
  // поза фокусом значення завжди відформатоване з актуальних налаштувань.
  const [priceDraft, setPriceDraft] = useState<string | null>(null);
  const [consumptionDraft, setConsumptionDraft] = useState<string | null>(null);

  const selectedPrice = settings.prices[settings.fuel];
  const cost = calculateFuelCost(distanceKm, settings);
  const liters = calculateFuelLiters(distanceKm, settings);
  const fastCost = fastDistanceKm !== null ? calculateFuelCost(fastDistanceKm, settings) : null;
  const diff = fastCost !== null ? cost - fastCost : 0;
  const hasVisibleDiff =
    mode === 'comfort' && fastCost !== null && Math.round(Math.abs(diff)) > 0;

  function handleFuelSelect(fuel: FuelType): void {
    if (fuel === settings.fuel) return;
    setPriceDraft(null);
    onSettingsChange({ ...settings, fuel });
  }

  function handlePriceFocus(): void {
    setPriceDraft(formatPriceInput(selectedPrice));
  }

  function handlePriceChange(event: ChangeEvent<HTMLInputElement>): void {
    const raw = event.target.value;
    setPriceDraft(raw);
    const parsed = parseDecimalInput(raw);
    if (!Number.isFinite(parsed) || parsed < MIN_FUEL_PRICE || parsed > MAX_FUEL_PRICE) return;
    const rounded = Math.round(parsed * 100) / 100;
    onSettingsChange({
      ...settings,
      prices: { ...settings.prices, [settings.fuel]: rounded },
    });
  }

  function handlePriceBlur(): void {
    setPriceDraft(null);
  }

  function handleConsumptionFocus(): void {
    setConsumptionDraft(formatConsumptionInput(settings.consumption));
  }

  function handleConsumptionChange(event: ChangeEvent<HTMLInputElement>): void {
    const raw = event.target.value;
    setConsumptionDraft(raw);
    const parsed = parseDecimalInput(raw);
    if (
      !Number.isFinite(parsed) ||
      parsed < MIN_FUEL_CONSUMPTION ||
      parsed > MAX_FUEL_CONSUMPTION
    ) {
      return;
    }
    const rounded = Math.round(parsed * 10) / 10;
    onSettingsChange({ ...settings, consumption: rounded });
  }

  function handleConsumptionBlur(): void {
    setConsumptionDraft(null);
  }

  return (
    <div className="mt-2.5 rounded-xl border border-emerald-200/80 bg-emerald-50/60">
      <button
        type="button"
        onClick={() => setExpanded((open) => !open)}
        aria-expanded={expanded}
        aria-controls={panelId}
        className="flex w-full items-center justify-between gap-2 rounded-xl px-2.5 py-2.5 text-left transition hover:bg-emerald-50 focus:outline-none focus-visible:ring-2 focus-visible:ring-emerald-400"
      >
        <span className="flex min-w-0 items-center gap-1.5 text-xs font-bold text-emerald-900">
          <span aria-hidden="true">⛽</span>
          <span className="truncate">Розрахунок пального</span>
        </span>
        <span className="flex shrink-0 items-center gap-1.5">
          <span className="rounded-full bg-white px-2 py-0.5 text-[11px] font-bold tabular-nums text-emerald-800 ring-1 ring-emerald-200">
            {formatFuelCost(cost)}
          </span>
          <ChevronDown
            className={`h-4 w-4 text-emerald-700 transition-transform ${expanded ? 'rotate-180' : ''}`}
            aria-hidden="true"
          />
        </span>
      </button>

      {hasVisibleDiff && (
        <p
          className={`mx-2.5 mb-2.5 rounded-lg px-2.5 py-2 text-[11px] font-semibold leading-snug ${
            diff > 0
              ? 'bg-amber-50 text-amber-800 ring-1 ring-amber-200'
              : 'bg-emerald-100/70 text-emerald-800 ring-1 ring-emerald-200'
          }`}
        >
          {diff > 0
            ? `Доплата за рівну дорогу: ${formatFuelCostDiff(diff)} (дешевше, ніж ремонт ходової)`
            : `Економія пального: ${formatFuelCostDiff(diff)}`}
        </p>
      )}

      {expanded && (
        <div id={panelId} className="border-t border-emerald-200/70 px-2.5 pb-3 pt-2.5">
          <div
            role="group"
            aria-label="Тип пального"
            className="grid grid-cols-3 gap-1 rounded-lg bg-white/70 p-1 ring-1 ring-emerald-200/70"
          >
            {FUEL_OPTIONS.map((option) => {
              const isActive = option.id === settings.fuel;
              return (
                <button
                  key={option.id}
                  type="button"
                  aria-pressed={isActive}
                  onClick={() => handleFuelSelect(option.id)}
                  className={`min-h-9 rounded-md px-2 py-1.5 text-xs font-bold transition focus:outline-none focus-visible:ring-2 focus-visible:ring-emerald-400 ${
                    isActive
                      ? 'bg-emerald-600 text-white shadow-sm'
                      : 'text-slate-600 hover:bg-white hover:text-slate-900'
                  }`}
                >
                  {option.label}
                </button>
              );
            })}
          </div>

          <div className="mt-2 grid grid-cols-2 gap-2">
            <label className="block">
              <span className="text-[10px] font-semibold uppercase tracking-wide text-slate-500">
                Ціна, грн/л
              </span>
              <input
                type="text"
                inputMode="decimal"
                value={priceDraft ?? formatPriceInput(selectedPrice)}
                onFocus={handlePriceFocus}
                onChange={handlePriceChange}
                onBlur={handlePriceBlur}
                aria-label="Ціна пального за літр у гривнях"
                className="mt-1 w-full rounded-lg border border-emerald-200 bg-white px-2.5 py-1.5 text-sm font-semibold tabular-nums text-slate-900 outline-none transition focus:border-emerald-500 focus:ring-2 focus:ring-emerald-100"
              />
            </label>
            <label className="block">
              <span className="text-[10px] font-semibold uppercase tracking-wide text-slate-500">
                Розхід, л/100 км
              </span>
              <input
                type="text"
                inputMode="decimal"
                value={consumptionDraft ?? formatConsumptionInput(settings.consumption)}
                onFocus={handleConsumptionFocus}
                onChange={handleConsumptionChange}
                onBlur={handleConsumptionBlur}
                aria-label="Середній розхід пального на 100 кілометрів"
                className="mt-1 w-full rounded-lg border border-emerald-200 bg-white px-2.5 py-1.5 text-sm font-semibold tabular-nums text-slate-900 outline-none transition focus:border-emerald-500 focus:ring-2 focus:ring-emerald-100"
              />
            </label>
          </div>

          <div className="mt-2 flex flex-wrap items-center justify-between gap-x-3 gap-y-1 rounded-lg bg-white/80 px-2.5 py-2 text-[11px] text-slate-600 ring-1 ring-emerald-100">
            <span>
              Витрата:{' '}
              <strong className="font-bold text-slate-800">
                {liters.toFixed(1).replace('.', ',')} л
              </strong>
            </span>
            <span>
              Вартість:{' '}
              <strong className="font-extrabold text-emerald-800">{formatFuelCost(cost)}</strong>
            </span>
          </div>
          <p className="mt-1.5 text-[10px] leading-snug text-slate-400">
            Налаштування зберігаються на цьому пристрої. Формула: (км / 100) × розхід × ціна.
          </p>
        </div>
      )}
    </div>
  );
}
