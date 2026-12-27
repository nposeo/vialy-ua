'use client';

import {
  Check,
  Hand,
  Loader2,
  Paintbrush,
  Route as RouteIcon,
  Save,
  Trash2,
  X,
} from 'lucide-react';
import {
  PAINT_STATUSES,
  type PaintSelectionMode,
  type PaintStatusId,
} from '@/services/roadPaintService';

interface PaintRoadModeProps {
  active: boolean;
  onActivate: () => void;
  onCancel: () => void;
  selectionMode: PaintSelectionMode;
  onSelectionModeChange: (mode: PaintSelectionMode) => void;
  statusId: PaintStatusId;
  onStatusChange: (id: PaintStatusId) => void;
  selectedCount: number;
  routePointCount: number;
  isRouting: boolean;
  isSaving: boolean;
  error: string | null;
  onClear: () => void;
  onSave: () => void;
}

function getHint(
  selectionMode: PaintSelectionMode,
  selectedCount: number,
  routePointCount: number,
  isRouting: boolean,
): string {
  if (selectionMode === 'brush') {
    return selectedCount > 0
      ? `Зафарбовано ділянок: ${selectedCount}. Ведіть далі або натисніть «Зберегти».`
      : 'Затисніть палець або мишку й ведіть уздовж дороги';
  }

  if (isRouting) {
    return 'Будуємо маршрут і шукаємо ділянки вздовж нього…';
  }

  if (routePointCount === 1) {
    return 'Точка А вибрана. Тепер тисніть на кінець ділянки (точка Б).';
  }

  if (selectedCount > 0) {
    return `Виділено ділянок: ${selectedCount}. Натисніть «Зберегти» або тисніть нову точку А.`;
  }

  return 'Тисніть на початок ділянки, потім на кінець';
}

export default function PaintRoadMode({
  active,
  onActivate,
  onCancel,
  selectionMode,
  onSelectionModeChange,
  statusId,
  onStatusChange,
  selectedCount,
  routePointCount,
  isRouting,
  isSaving,
  error,
  onClear,
  onSave,
}: PaintRoadModeProps) {
  if (!active) {
    return (
      <button
        type="button"
        onClick={onActivate}
        aria-label="Оцінити відрізок дороги"
        title="Оцінити відрізок дороги"
        className="vialy-paint-button pointer-events-auto absolute right-4 bottom-[21.5rem] z-[15] inline-flex min-h-12 items-center gap-2 rounded-full border border-emerald-300 bg-linear-to-r from-emerald-600 to-teal-600 px-4 py-2.5 text-sm font-extrabold text-white shadow-[0_14px_35px_-10px_rgba(5,150,105,0.7)] transition hover:from-emerald-700 hover:to-teal-700 focus:outline-none focus-visible:ring-4 focus-visible:ring-emerald-300/70 active:scale-95 md:right-5 md:bottom-[21.75rem]"
      >
        <Paintbrush className="h-4 w-4 shrink-0" aria-hidden="true" />
        <span>Оцінити відрізок</span>
      </button>
    );
  }

  const hint = getHint(selectionMode, selectedCount, routePointCount, isRouting);

  return (
    <section
      role="dialog"
      aria-label="Оцінка відрізка дороги"
      className="vialy-paint-panel pointer-events-auto absolute bottom-3 left-3 right-3 z-40 mx-auto max-h-[calc(100dvh-1.5rem)] max-w-2xl overflow-y-auto rounded-2xl border border-slate-200/90 bg-white/95 p-3 shadow-[0_22px_55px_-18px_rgba(15,23,42,0.55)] backdrop-blur-md md:bottom-6 md:p-4"
    >
      <div className="flex items-center justify-between gap-2">
        <div className="flex min-w-0 items-center gap-2">
          <span className="inline-flex h-8 w-8 shrink-0 items-center justify-center rounded-full bg-emerald-100 text-emerald-700">
            <Paintbrush className="h-4 w-4" aria-hidden="true" />
          </span>
          <div className="min-w-0">
            <h2 className="truncate text-sm font-extrabold text-slate-900">
              Оцінити відрізок
            </h2>
            <p className="truncate text-[11px] font-medium text-slate-500">
              Оцініть якість цілого перегону в кілька дотиків
            </p>
          </div>
        </div>

        <button
          type="button"
          onClick={onCancel}
          disabled={isSaving}
          aria-label="Скасувати"
          title="Скасувати"
          className="inline-flex min-h-9 shrink-0 items-center gap-1.5 rounded-full border border-slate-200 bg-white px-3 text-xs font-bold text-slate-600 transition hover:border-red-200 hover:bg-red-50 hover:text-red-700 focus:outline-none focus-visible:ring-2 focus-visible:ring-red-300 disabled:cursor-not-allowed disabled:opacity-50"
        >
          <X className="h-4 w-4" aria-hidden="true" />
          <span>Скасувати</span>
        </button>
      </div>

      <div className="mt-3 grid grid-cols-2 gap-1.5 rounded-xl bg-slate-100 p-1">
        <button
          type="button"
          onClick={() => onSelectionModeChange('route')}
          aria-pressed={selectionMode === 'route'}
          className={`inline-flex min-h-10 items-center justify-center gap-1.5 rounded-lg px-2 text-xs font-bold transition focus:outline-none focus-visible:ring-2 focus-visible:ring-blue-400 ${
            selectionMode === 'route'
              ? 'bg-white text-blue-700 shadow-sm'
              : 'text-slate-600 hover:bg-white/60 hover:text-slate-900'
          }`}
        >
          <RouteIcon className="h-4 w-4 shrink-0" aria-hidden="true" />
          <span>Від точки до точки</span>
        </button>
        <button
          type="button"
          onClick={() => onSelectionModeChange('brush')}
          aria-pressed={selectionMode === 'brush'}
          className={`inline-flex min-h-10 items-center justify-center gap-1.5 rounded-lg px-2 text-xs font-bold transition focus:outline-none focus-visible:ring-2 focus-visible:ring-blue-400 ${
            selectionMode === 'brush'
              ? 'bg-white text-blue-700 shadow-sm'
              : 'text-slate-600 hover:bg-white/60 hover:text-slate-900'
          }`}
        >
          <Hand className="h-4 w-4 shrink-0" aria-hidden="true" />
          <span>Провести пальцем</span>
        </button>
      </div>

      <div className="mt-2.5" role="group" aria-label="Стан дороги">
        <div className="grid grid-cols-3 gap-1.5">
          {PAINT_STATUSES.map((status) => {
            const selected = statusId === status.id;
            return (
              <button
                key={status.id}
                type="button"
                onClick={() => onStatusChange(status.id)}
                aria-pressed={selected}
                className={`relative flex min-h-12 flex-col items-center justify-center gap-0.5 rounded-xl border-2 px-1.5 py-1.5 text-center text-[11px] font-bold leading-tight transition focus:outline-none focus-visible:ring-2 focus-visible:ring-blue-400 sm:text-xs ${
                  selected
                    ? 'text-slate-900'
                    : 'border-slate-200 bg-white text-slate-600 hover:border-slate-300 hover:bg-slate-50'
                }`}
                style={
                  selected
                    ? {
                        borderColor: status.color,
                        backgroundColor: `${status.color}1f`,
                        boxShadow: `0 0 0 1px ${status.color}`,
                      }
                    : undefined
                }
              >
                {selected && (
                  <span
                    className="absolute right-1 top-1 inline-flex h-4 w-4 items-center justify-center rounded-full text-white"
                    style={{ backgroundColor: status.color }}
                    aria-hidden="true"
                  >
                    <Check className="h-3 w-3" strokeWidth={3} />
                  </span>
                )}
                <span className="text-base leading-none" aria-hidden="true">
                  {status.emoji}
                </span>
                <span>{status.label}</span>
              </button>
            );
          })}
        </div>
      </div>

      <p
        className="mt-2.5 flex items-center gap-2 rounded-xl bg-slate-50 px-3 py-2 text-xs font-semibold leading-snug text-slate-600"
        aria-live="polite"
      >
        {isRouting && (
          <Loader2
            className="h-4 w-4 shrink-0 animate-spin text-blue-600"
            aria-hidden="true"
          />
        )}
        <span>{hint}</span>
      </p>

      {error && (
        <p
          role="alert"
          className="mt-2 rounded-xl border border-red-200 bg-red-50 px-3 py-2 text-xs font-semibold leading-snug text-red-700"
        >
          {error}
        </p>
      )}

      {selectedCount > 0 && (
        <div className="mt-3 flex items-center gap-2">
          <button
            type="button"
            onClick={onClear}
            disabled={isSaving || isRouting}
            aria-label="Очистити виділення"
            title="Очистити виділення"
            className="inline-flex min-h-11 shrink-0 items-center justify-center gap-1.5 rounded-xl border border-slate-200 bg-white px-3 text-xs font-bold text-slate-600 transition hover:border-slate-300 hover:bg-slate-50 focus:outline-none focus-visible:ring-2 focus-visible:ring-blue-400 disabled:cursor-not-allowed disabled:opacity-50"
          >
            <Trash2 className="h-4 w-4" aria-hidden="true" />
            <span className="hidden sm:inline">Очистити</span>
          </button>

          <button
            type="button"
            onClick={onSave}
            disabled={isSaving || isRouting}
            className="inline-flex min-h-11 flex-1 items-center justify-center gap-2 rounded-xl border border-blue-500 bg-linear-to-r from-blue-600 to-sky-500 px-3 text-sm font-extrabold text-white shadow-[0_12px_28px_-12px_rgba(37,99,235,0.8)] transition hover:from-blue-700 hover:to-sky-600 focus:outline-none focus-visible:ring-4 focus-visible:ring-blue-300/70 active:scale-[0.99] disabled:cursor-not-allowed disabled:opacity-60"
          >
            {isSaving ? (
              <Loader2 className="h-4 w-4 shrink-0 animate-spin" aria-hidden="true" />
            ) : (
              <Save className="h-4 w-4 shrink-0" aria-hidden="true" />
            )}
            <span>Зберегти оцінку для {selectedCount} ділянок</span>
          </button>
        </div>
      )}
    </section>
  );
}
