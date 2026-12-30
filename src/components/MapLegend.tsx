'use client';

import { AlertTriangle, Camera, Info, RefreshCw } from 'lucide-react';
import { RATING_COLORS } from '@/types/road';

interface MapLegendProps {
  /** Показувати пояснення кольорів маршрутів (коли маршрут побудовано). */
  showRoutes?: boolean;
  /** Чи показані камери автофіксації на карті. */
  showCameras?: boolean;
  /** Перемикач видимості шару камер. */
  onToggleCameras?: (show: boolean) => void;
  /** Чи показаний шар повітряних тривог. */
  showAlerts?: boolean;
  /** Перемикач видимості шару тривог. */
  onToggleAlerts?: (show: boolean) => void;
  /** Відкрити вікно фідбеку в Telegram. */
  onOpenFeedback?: () => void;
  /** Відкрити вікно підтримки проєкту. */
  onOpenSupport?: () => void;
  /** Відкрити вікно графіків відключення світла. */
  onOpenPowerOutages?: () => void;
  /** Повідомлення про недоступність оцінок із Supabase (демонстраційний режим). */
  ratingsWarning?: string | null;
  /** Повторна спроба завантажити оцінки з бази. */
  onRetryRatings?: () => void;
  className?: string;
}

const ROAD_LEGEND = [
  {
    color: RATING_COLORS.good,
    label: 'Добре',
    range: '4.0 – 5.0',
    title: 'Хороший асфальт',
  },
  {
    color: RATING_COLORS.fair,
    label: 'Задовільно',
    range: '2.5 – 3.9',
    title: 'Дрібні ями',
  },
  {
    color: RATING_COLORS.poor,
    label: 'Критично',
    range: '< 2.5',
    title: 'Бездоріжжя',
  },
] as const;

/** Легенда кольорів покриття у кутку екрана. */
export default function MapLegend({
  showRoutes = false,
  showCameras = true,
  onToggleCameras,
  showAlerts = false,
  onToggleAlerts,
  onOpenFeedback,
  onOpenSupport,
  onOpenPowerOutages,
  ratingsWarning = null,
  onRetryRatings,
  className = '',
}: MapLegendProps) {
  return (
    <div
      className={`vialy-legend pointer-events-auto w-[212px] rounded-2xl border border-slate-200/80 bg-white/95 p-3 shadow-[0_12px_35px_-10px_rgba(15,23,42,0.28)] backdrop-blur-md ${className}`}
      aria-label="Легенда карти"
    >
      <div className="mb-2 flex items-center gap-1.5 text-[10px] font-bold uppercase tracking-[0.14em] text-slate-500">
        <Info className="h-3.5 w-3.5" aria-hidden="true" />
        Стан покриття
      </div>

      <ul className="space-y-1.5">
        {ROAD_LEGEND.map((item) => (
          <li key={item.label} className="flex items-center gap-2.5" title={item.title}>
            <span
              className="h-1.5 w-7 shrink-0 rounded-full"
              style={{ backgroundColor: item.color }}
              aria-hidden="true"
            />
            <span className="flex flex-1 items-baseline justify-between gap-2">
              <span className="text-xs font-semibold text-slate-800">{item.label}</span>
              <span className="text-[10px] font-medium tabular-nums text-slate-500">
                {item.range}
              </span>
            </span>
          </li>
        ))}
      </ul>

      {showRoutes && (
        <div className="vialy-legend-routes mt-2.5 space-y-1.5 border-t border-slate-200 pt-2.5">
          <div className="flex items-center gap-2.5 text-[11px] font-medium text-slate-700">
            <span className="h-1 w-7 shrink-0 rounded-full bg-blue-600" aria-hidden="true" />
            Обраний маршрут
          </div>
          <div className="flex items-center gap-2.5 text-[11px] font-medium text-slate-500">
            <span className="h-1 w-7 shrink-0 rounded-full bg-slate-400 opacity-50" aria-hidden="true" />
            Альтернативний маршрут
          </div>
        </div>
      )}

      {onToggleCameras && (
        <div className="vialy-legend-cameras mt-2.5 border-t border-slate-200 pt-2.5">
          <label className="flex cursor-pointer items-center gap-2 text-xs font-semibold text-slate-800">
            <input
              type="checkbox"
              checked={showCameras}
              onChange={(event) => onToggleCameras(event.target.checked)}
              className="h-4 w-4 shrink-0 cursor-pointer accent-blue-600 focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-blue-400"
            />
            <Camera className="h-3.5 w-3.5 shrink-0 text-amber-600" aria-hidden="true" />
            <span>Показувати камери</span>
          </label>

          {showCameras && (
            <div className="vialy-legend-camera-items mt-2 space-y-1.5">
              <div className="flex items-center gap-2.5 text-[11px] font-medium text-slate-700">
                <span className="vialy-legend-camera-icon" aria-hidden="true" />
                Камера автофіксації
              </div>
              {showRoutes && (
                <div className="flex items-center gap-2.5 text-[11px] font-medium text-slate-700">
                  <span
                    className="vialy-legend-camera-icon vialy-legend-camera-icon--active"
                    aria-hidden="true"
                  />
                  Камера на маршруті
                </div>
              )}
            </div>
          )}
        </div>
      )}

      {onToggleAlerts && (
        <div className="vialy-legend-alerts mt-2.5 border-t border-slate-200 pt-2.5">
          <label className="flex cursor-pointer items-center gap-2 text-xs font-semibold text-slate-800">
            <input
              type="checkbox"
              checked={showAlerts}
              onChange={(event) => onToggleAlerts(event.target.checked)}
              className="h-4 w-4 shrink-0 cursor-pointer accent-red-600 focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-red-400"
            />
            <span aria-hidden="true">🚨</span>
            <span>Карта тривог</span>
          </label>
          {showAlerts && (
            <div className="mt-2 flex items-center gap-2.5 text-[11px] font-medium text-slate-700">
              <span
                className="h-3.5 w-5 shrink-0 rounded-sm border border-red-500 bg-red-500/25"
                aria-hidden="true"
              />
              Активна повітряна тривога
            </div>
          )}
        </div>
      )}

      {(onOpenFeedback || onOpenSupport || onOpenPowerOutages) && (
        <div className="vialy-legend-tools mt-2.5 grid grid-cols-3 gap-1.5 border-t border-slate-200 pt-2.5">
          {onOpenFeedback && (
            <button
              type="button"
              onClick={onOpenFeedback}
              aria-label="Залишити побажання або пропозицію"
              title="Фідбек: залишити побажання"
              className="flex h-8 items-center justify-center rounded-lg border border-sky-200 bg-sky-50 text-sm font-extrabold text-sky-700 transition hover:border-sky-300 hover:bg-sky-100 focus:outline-none focus-visible:ring-2 focus-visible:ring-sky-400"
            >
              ?
            </button>
          )}
          {onOpenSupport && (
            <button
              type="button"
              onClick={onOpenSupport}
              aria-label="Підтримати проєкт або ЗСУ"
              title="Підтримка проєкту / ЗСУ"
              className="flex h-8 items-center justify-center rounded-lg border border-amber-200 bg-amber-50 text-sm font-extrabold text-amber-700 transition hover:border-amber-300 hover:bg-amber-100 focus:outline-none focus-visible:ring-2 focus-visible:ring-amber-400"
            >
              $
            </button>
          )}
          {onOpenPowerOutages && (
            <button
              type="button"
              onClick={onOpenPowerOutages}
              aria-label="Графіки відключення світла"
              title="⚡ Графіки відключення світла"
              className="flex h-8 items-center justify-center rounded-lg border border-yellow-200 bg-yellow-50 text-sm font-extrabold text-yellow-700 transition hover:border-yellow-300 hover:bg-yellow-100 focus:outline-none focus-visible:ring-2 focus-visible:ring-yellow-400"
            >
              ⚡
            </button>
          )}
        </div>
      )}

      {ratingsWarning && (
        <div className="vialy-legend-ratings mt-2.5 border-t border-slate-200 pt-2.5" title={ratingsWarning}>
          <div className="flex items-center gap-1.5 text-[10px] font-bold uppercase tracking-[0.1em] text-amber-700">
            <AlertTriangle className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
            Демо-оцінки
          </div>
          <p className="mt-1 text-[10px] leading-snug text-slate-500">
            База даних недоступна — показано дані з roads.geojson.
          </p>
          {onRetryRatings && (
            <button
              type="button"
              onClick={onRetryRatings}
              className="mt-1.5 inline-flex items-center gap-1 rounded-md px-1.5 py-0.5 text-[10px] font-semibold text-amber-700 transition hover:bg-amber-50"
            >
              <RefreshCw className="h-3 w-3" aria-hidden="true" />
              Повторити
            </button>
          )}
        </div>
      )}
    </div>
  );
}
