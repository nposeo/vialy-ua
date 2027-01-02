'use client';

import { AlertTriangle, Info, RefreshCw } from 'lucide-react';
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
  /** Чи показаний шар заторів і трафіку. */
  showTraffic?: boolean;
  /** Перемикач видимості шару трафіку. */
  onToggleTraffic?: (show: boolean) => void;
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
  showTraffic = false,
  onToggleTraffic,
  ratingsWarning = null,
  onRetryRatings,
  className = '',
}: MapLegendProps) {
  return (
    <div
      className={`vialy-legend pointer-events-auto w-auto max-w-[200px] rounded-2xl border border-slate-200/80 bg-white/95 px-2.5 py-2 shadow-[0_12px_35px_-10px_rgba(15,23,42,0.28)] backdrop-blur-md ${className}`}
      aria-label="Легенда карти"
    >
      <div className="mb-1.5 flex items-center gap-1 text-[9px] font-bold uppercase tracking-[0.12em] text-slate-500">
        <Info className="h-3 w-3" aria-hidden="true" />
        Стан покриття
      </div>

      <ul className="space-y-1">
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
          <div className="flex items-center gap-2 text-[10px] font-medium leading-tight text-slate-700">
            <span className="h-1 w-5 shrink-0 rounded-full bg-blue-600" aria-hidden="true" />
            Обраний маршрут
          </div>
          <div className="flex items-center gap-2 text-[10px] font-medium leading-tight text-slate-500">
            <span className="h-1 w-5 shrink-0 rounded-full bg-slate-400 opacity-50" aria-hidden="true" />
            Альтернативний маршрут
          </div>
        </div>
      )}

      {(onToggleCameras || onToggleAlerts || onToggleTraffic) && (
        <div className="mt-1.5 space-y-1 border-t border-slate-200 pt-1.5">
          {onToggleCameras && (
            <label className="vialy-legend-cameras flex cursor-pointer items-center gap-1.5 text-[11px] font-semibold leading-tight text-slate-800">
              <input
                type="checkbox"
                checked={showCameras}
                onChange={(event) => onToggleCameras(event.target.checked)}
                className="h-3.5 w-3.5 shrink-0 cursor-pointer accent-blue-600 focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-blue-400"
              />
              <span aria-hidden="true">📷</span>
              <span>Показувати камери</span>
            </label>
          )}

          {onToggleAlerts && (
            <label className="vialy-legend-alerts flex cursor-pointer items-center gap-1.5 text-[11px] font-semibold leading-tight text-slate-800">
              <input
                type="checkbox"
                checked={showAlerts}
                onChange={(event) => onToggleAlerts(event.target.checked)}
                className="h-3.5 w-3.5 shrink-0 cursor-pointer accent-red-600 focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-red-400"
              />
              <span aria-hidden="true">🚨</span>
              <span>Карта тривог</span>
            </label>
          )}

          {onToggleTraffic && (
            <label className="vialy-legend-traffic flex cursor-pointer items-center gap-1.5 text-[11px] font-semibold leading-tight text-slate-800">
              <input
                type="checkbox"
                checked={showTraffic}
                onChange={(event) => onToggleTraffic(event.target.checked)}
                className="h-3.5 w-3.5 shrink-0 cursor-pointer accent-sky-600 focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-sky-400"
              />
              <span aria-hidden="true">🚦</span>
              <span>Затори та трафік</span>
            </label>
          )}
        </div>
      )}

      {showTraffic && onToggleTraffic && (
        <div className="vialy-legend-traffic-scale mt-1.5 border-t border-slate-200 pt-1.5">
          <div className="flex flex-wrap items-center gap-x-2 gap-y-1 text-[10px] font-medium text-slate-600">
            <span className="flex items-center gap-1">
              <span className="h-1.5 w-3 rounded-full bg-emerald-500" aria-hidden="true" />
              Вільно
            </span>
            <span className="flex items-center gap-1">
              <span className="h-1.5 w-3 rounded-full bg-amber-500" aria-hidden="true" />
              Тягнучка
            </span>
            <span className="flex items-center gap-1">
              <span className="h-1.5 w-3 rounded-full bg-red-500" aria-hidden="true" />
              Затор
            </span>
          </div>
          <p className="mt-1 text-[10px] leading-snug text-slate-500">
            Стрілки показують напрямок руху. Позначити рівень можна кнопкою 🚦.
          </p>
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
