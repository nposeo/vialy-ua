import { getRatingColor } from '@/types/road';

interface RatingStarsProps {
  rating: number;
  showValue?: boolean;
  className?: string;
}

/** Зірочки рейтингу з кольоровою індикацією та доступною текстовою оцінкою. */
export default function RatingStars({
  rating,
  showValue = true,
  className = '',
}: RatingStarsProps) {
  const safeRating = Number.isFinite(rating) ? Math.min(5, Math.max(0, rating)) : 0;
  const filled = Math.round(safeRating);

  return (
    <span className={`inline-flex items-center gap-1.5 ${className}`}>
      <span
        aria-hidden="true"
        className="text-sm leading-none tracking-tight"
        style={{ color: getRatingColor(safeRating) }}
      >
        {'★'.repeat(filled)}
        <span className="text-slate-600">{'★'.repeat(Math.max(0, 5 - filled))}</span>
      </span>
      {showValue && (
        <span className="text-xs font-bold text-slate-200">{safeRating.toFixed(1)}</span>
      )}
      <span className="sr-only">Оцінка {safeRating.toFixed(1)} з 5</span>
    </span>
  );
}
