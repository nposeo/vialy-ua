'use client';

import { useEffect, useMemo, useState } from 'react';
import Link from 'next/link';
import { ChevronLeft, ChevronRight, MapPin, Search, X } from 'lucide-react';
import RatingStars from '@/components/RatingStars';
import type {
  CatalogRoadSegment,
  RoadCategoryGroup,
  RoadCategoryKey,
  RoadSummary,
} from '@/services/roadSeoService';

interface RoadsCatalogClientProps {
  groups: RoadCategoryGroup[];
  totalRoads: number;
  totalSegments: number;
  totalLocalSegments: number;
  /** Кількість основних ділянок (M/H/P/T/S) у public/roads_index.json. */
  mainIndexCount?: number;
  /** Кількість L-ділянок у легкому public/local_roads_index.json. */
  localIndexCount?: number;
  segmentRatings?: Record<string, { rating: number; reportsCount: number }>;
}

type MainRoadIndexEntry = {
  id: string;
  ref: string;
  name: string;
  roadClass: string;
};

type LocalRoadIndexEntry = {
  id: string;
  name: string;
  coords?: [number, number];
};

const SEGMENT_CLASS_LABELS: Record<string, string> = {
  M: 'Міжнародна траса',
  H: 'Національна траса',
  P: 'Регіональна дорога',
  T: 'Територіальна дорога',
  S: 'Районна дорога',
  L: 'Межсельська дорога',
};

const SEGMENT_DEFAULT_RATINGS: Record<string, number> = {
  M: 4.2,
  H: 3.6,
  P: 3.0,
  T: 3.0,
  S: 2.8,
  L: 2.8,
};

type FilterKey = 'all' | RoadCategoryKey | 'local' | 'segments';

const PAGE_SIZE = 50;

const LATIN_REF_FIRST_LETTER: Record<string, string> = {
  m: 'м',
  h: 'н',
  p: 'р',
  t: 'т',
};

function pluralize(count: number, forms: readonly [string, string, string]): string {
  const mod10 = count % 10;
  const mod100 = count % 100;
  if (mod10 === 1 && mod100 !== 11) return forms[0];
  if (mod10 >= 2 && mod10 <= 4 && (mod100 < 12 || mod100 > 14)) return forms[1];
  return forms[2];
}

/** Нормалізує запит: lower-case + латинські M/H/P/T на початку номера → М/Н/Р/Т. */
function normalizeQuery(value: string): string {
  return value
    .trim()
    .toLowerCase()
    .replace(/^([mhpt])(?=[-\s\d])/, (letter) => LATIN_REF_FIRST_LETTER[letter] ?? letter);
}

function matchesQuery(road: RoadSummary, query: string): boolean {
  if (!query) return true;
  const haystack =
    `${road.ref} ${road.name} ${road.categoryLabel} ${road.statusLabel}`.toLowerCase();
  return haystack.includes(query);
}

function matchesSegmentQuery(segment: CatalogRoadSegment, query: string): boolean {
  if (!query) return true;
  const haystack =
    `${segment.id} ${segment.ref} ${segment.roadRef} ${segment.name} ${segment.categoryLabel} ${segment.roadClass}`.toLowerCase();
  return haystack.includes(query);
}

export default function RoadsCatalogClient({
  groups,
  totalRoads,
  totalSegments,
  totalLocalSegments,
  mainIndexCount = 0,
  localIndexCount = 0,
  segmentRatings = {},
}: RoadsCatalogClientProps) {
  const [query, setQuery] = useState('');
  const [filter, setFilter] = useState<FilterKey>('all');
  const [page, setPage] = useState(0);
  const [indexSegments, setIndexSegments] = useState<CatalogRoadSegment[] | null>(null);

  const normalizedQuery = normalizeQuery(query);
  const isSegmentTab = filter === 'local' || filter === 'segments';

  // Легкі індекси ділянок (основний ~1 МБ + L ~5 МБ) підвантажуються лише коли
  // реально потрібні: на вкладках місцевих/усіх ділянок або під час пошуку.
  const shouldLoadIndex =
    filter === 'local' || filter === 'segments' || normalizedQuery.length > 0;
  const indexLoading = shouldLoadIndex && indexSegments === null;

  useEffect(() => {
    if (!shouldLoadIndex || indexSegments !== null) return;
    let cancelled = false;
    const loadJson = (url: string): Promise<unknown> =>
      fetch(url)
        .then(async (response) => (response.ok ? await response.json() : []))
        .catch((error: unknown) => {
          console.warn(`Не вдалося завантажити ${url}`, error);
          return [];
        });

    Promise.all([loadJson('/roads_index.json'), loadJson('/local_roads_index.json')]).then(
      ([mainData, localData]) => {
        if (cancelled) return;
        const entries: CatalogRoadSegment[] = [];
        const toSegment = (
          id: string,
          ref: string,
          name: string,
          roadClass: string,
        ): CatalogRoadSegment => {
          const remote = segmentRatings[id];
          return {
            id,
            ref,
            roadRef: ref,
            name,
            roadClass: roadClass as CatalogRoadSegment['roadClass'],
            categoryLabel: SEGMENT_CLASS_LABELS[roadClass] ?? 'Дорога',
            rating: remote ? remote.rating : (SEGMENT_DEFAULT_RATINGS[roadClass] ?? 2.8),
            reportsCount: remote ? remote.reportsCount : 0,
          };
        };

        if (Array.isArray(mainData)) {
          for (const raw of mainData) {
            if (!raw || typeof raw !== 'object') continue;
            const entry = raw as Partial<MainRoadIndexEntry>;
            if (
              typeof entry.id !== 'string' ||
              typeof entry.name !== 'string' ||
              typeof entry.roadClass !== 'string'
            ) {
              continue;
            }
            entries.push(
              toSegment(
                entry.id,
                typeof entry.ref === 'string' ? entry.ref.trim() : '',
                entry.name,
                entry.roadClass,
              ),
            );
          }
        }
        if (Array.isArray(localData)) {
          for (const raw of localData) {
            if (!raw || typeof raw !== 'object') continue;
            const entry = raw as Partial<LocalRoadIndexEntry>;
            if (typeof entry.id !== 'string' || typeof entry.name !== 'string') continue;
            entries.push(toSegment(entry.id, '', entry.name, 'L'));
          }
        }
        setIndexSegments(entries);
      },
    );

    return () => {
      cancelled = true;
    };
  }, [shouldLoadIndex, indexSegments, segmentRatings]);

  // Номерні ділянки — за номером траси (порядок із roads_index.json), місцеві
  // S/L — за назвою населеного пункту.
  const allSegments = useMemo(() => {
    if (!indexSegments) return [];
    const numbered = indexSegments.filter((segment) => segment.roadRef);
    const local = indexSegments
      .filter((segment) => !segment.roadRef)
      .sort(
        (a, b) =>
          a.name.localeCompare(b.name, 'uk', { numeric: true }) ||
          a.id.localeCompare(b.id, 'uk', { numeric: true }),
      );
    return [...numbered, ...local];
  }, [indexSegments]);

  const localSegments = useMemo(
    () => allSegments.filter((segment) => !segment.roadRef),
    [allSegments],
  );

  const filteredGroups = useMemo(
    () =>
      groups.map((group) => ({
        ...group,
        roads: isSegmentTab
          ? []
          : group.roads.filter((road) => {
              if (filter !== 'all' && group.key !== filter) return false;
              return matchesQuery(road, normalizedQuery);
            }),
      })),
    [groups, filter, normalizedQuery, isSegmentTab],
  );

  const matchedRoadsCount = useMemo(
    () => filteredGroups.reduce((sum, group) => sum + group.roads.length, 0),
    [filteredGroups],
  );

  // Наскрізний пошук по всьому масиву ділянок країни: на вкладках місцевих —
  // лише S/L (включно з L із local_roads_index.json), на вкладці «Усі ділянки»
  // та під час пошуку з інших вкладок — усі.
  const segmentMatches = useMemo(() => {
    let source: CatalogRoadSegment[];
    if (filter === 'local') source = localSegments;
    else if (filter === 'segments') source = allSegments;
    else if (normalizedQuery) source = allSegments;
    else return [];

    if (!normalizedQuery) return source;
    return source.filter((segment) => matchesSegmentQuery(segment, normalizedQuery));
  }, [filter, localSegments, allSegments, normalizedQuery]);

  const visibleCount = matchedRoadsCount + segmentMatches.length;

  const maxPage = Math.max(0, Math.ceil(segmentMatches.length / PAGE_SIZE) - 1);
  const currentPage = Math.min(page, maxPage);
  const pagedSegments = useMemo(
    () => segmentMatches.slice(currentPage * PAGE_SIZE, currentPage * PAGE_SIZE + PAGE_SIZE),
    [segmentMatches, currentPage],
  );
  const rangeFrom = segmentMatches.length === 0 ? 0 : currentPage * PAGE_SIZE + 1;
  const rangeTo = Math.min(segmentMatches.length, (currentPage + 1) * PAGE_SIZE);

  const tabs: Array<{ key: FilterKey; label: string; count: number }> = [
    { key: 'all', label: 'Усі траси', count: totalRoads },
    ...groups.map((group) => ({
      key: group.key as FilterKey,
      label: group.shortTitle,
      count: group.roads.length,
    })),
    { key: 'local', label: 'Місцеві дороги', count: totalLocalSegments },
    { key: 'segments', label: 'Усі ділянки', count: totalSegments },
  ];

  const handleQueryChange = (value: string) => {
    setQuery(value);
    setPage(0);
  };

  const handleFilterChange = (nextFilter: FilterKey) => {
    setFilter(nextFilter);
    setPage(0);
  };

  const resetFilters = () => {
    setQuery('');
    setFilter('all');
    setPage(0);
  };

  const nothingFound = visibleCount === 0 && !indexLoading;

  const segmentSectionTitle =
    filter === 'local'
      ? 'Місцеві та міжсільські дороги (S, L)'
      : filter === 'segments'
        ? 'Усі ділянки доріг України (M, H, P, T, S, L)'
        : `Знайдені ділянки серед усіх ${totalSegments.toLocaleString('uk-UA')}`;

  const segmentSectionDescription =
    filter === 'local'
      ? `Ділянки районних (S) і міжсільських (L) доріг без номера — по ~2.5 км, із назвою за найближчим населеним пунктом. Усього ${totalLocalSegments.toLocaleString('uk-UA')} місцевих ділянок (${localIndexCount.toLocaleString('uk-UA')} L підвантажуються з легкого індексу). Натисніть «Показати на карті», щоб відкрити й оцінити саме цей відрізок.`
      : filter === 'segments'
        ? `Повний перелік усіх ${totalSegments.toLocaleString('uk-UA')} ділянок країни — номерні траси та обласні (S) з roads_index.json (${mainIndexCount.toLocaleString('uk-UA')}) плюс місцеві (L) з local_roads_index.json. На сторінці показано ${PAGE_SIZE} записів, решта доступна через пагінацію та пошук.`
        : `Пошук виконано по всьому масиву з ${totalSegments.toLocaleString('uk-UA')} ділянок (номерні, обласні та місцеві L через local_roads_index.json), а не лише по поточній сторінці.`;

  return (
    <div>
      <div className="rounded-2xl border border-slate-800 bg-slate-900/70 p-4 shadow-[0_24px_70px_-30px_rgba(2,6,23,0.9)] sm:p-5">
        <label htmlFor="roads-search" className="mb-2 block text-xs font-bold uppercase tracking-[0.14em] text-slate-400">
          Пошук траси
        </label>
        <div className="relative">
          <Search
            className="pointer-events-none absolute left-3.5 top-1/2 h-4 w-4 -translate-y-1/2 text-slate-500"
            aria-hidden="true"
          />
          <input
            id="roads-search"
            type="search"
            value={query}
            onChange={(event) => handleQueryChange(event.target.value)}
            placeholder="Номер або назва, напр. М-05, Н-08, Новоолександрівка"
            autoComplete="off"
            className="h-12 w-full rounded-xl border border-slate-700 bg-slate-950/80 pl-10 pr-11 text-sm font-medium text-slate-100 placeholder:text-slate-500 focus:border-sky-500 focus:outline-none focus:ring-2 focus:ring-sky-500/30"
          />
          {query && (
            <button
              type="button"
              onClick={() => handleQueryChange('')}
              aria-label="Очистити пошук"
              className="absolute right-2.5 top-1/2 flex h-8 w-8 -translate-y-1/2 items-center justify-center rounded-lg text-slate-400 transition hover:bg-slate-800 hover:text-white focus:outline-none focus-visible:ring-2 focus-visible:ring-sky-400"
            >
              <X className="h-4 w-4" aria-hidden="true" />
            </button>
          )}
        </div>

        <div className="mt-4 flex flex-wrap gap-2" role="group" aria-label="Фільтр за категорією трас">
          {tabs.map((tab) => {
            const active = filter === tab.key;
            return (
              <button
                key={tab.key}
                type="button"
                onClick={() => handleFilterChange(tab.key)}
                aria-pressed={active}
                className={`inline-flex min-h-9 items-center gap-2 rounded-full border px-3.5 py-1.5 text-xs font-bold transition focus:outline-none focus-visible:ring-2 focus-visible:ring-sky-400 ${
                  active
                    ? 'border-sky-400/60 bg-sky-500/20 text-sky-200'
                    : 'border-slate-700 bg-slate-950/50 text-slate-300 hover:border-slate-500 hover:text-white'
                }`}
              >
                <span>{tab.label}</span>
                <span
                  className={`rounded-full px-1.5 py-0.5 text-[10px] font-extrabold ${
                    active ? 'bg-sky-500 text-white' : 'bg-slate-800 text-slate-400'
                  }`}
                >
                  {tab.count.toLocaleString('uk-UA')}
                </span>
              </button>
            );
          })}
        </div>

        <p className="mt-3 text-xs text-slate-400" aria-live="polite">
          {filter === 'local'
            ? `Знайдено ${segmentMatches.length.toLocaleString('uk-UA')} ${pluralize(
                segmentMatches.length,
                ['місцеву ділянку', 'місцеві ділянки', 'місцевих ділянок'],
              )}`
            : filter === 'segments'
              ? `Знайдено ${segmentMatches.length.toLocaleString('uk-UA')} ${pluralize(
                  segmentMatches.length,
                  ['ділянку', 'ділянки', 'ділянок'],
                )}`
              : normalizedQuery
                ? `Знайдено ${visibleCount.toLocaleString('uk-UA')} ${pluralize(
                    visibleCount,
                    ['результат', 'результати', 'результатів'],
                  )}`
                : `Знайдено ${visibleCount.toLocaleString('uk-UA')} ${pluralize(
                    visibleCount,
                    ['трасу', 'траси', 'трас'],
                  )}`}
          {normalizedQuery ? ` за запитом «${query.trim()}»` : ''}.
          {indexLoading ? ' Завантаження покажчика ділянок…' : ''}
        </p>
      </div>

      {nothingFound ? (
        <div className="mt-8 rounded-2xl border border-dashed border-slate-700 bg-slate-900/40 px-5 py-12 text-center">
          <p className="text-2xl" aria-hidden="true">
            🔎
          </p>
          <h2 className="mt-3 text-lg font-extrabold text-white">Трасу не знайдено</h2>
          <p className="mx-auto mt-2 max-w-md text-sm leading-relaxed text-slate-400">
            Спробуйте ввести інший номер (наприклад, М-05 або Н-08), назву села чи міста
            (наприклад, Новоолександрівка) або змінити категорію.
          </p>
          <button
            type="button"
            onClick={resetFilters}
            className="mt-5 inline-flex min-h-10 items-center justify-center rounded-full bg-sky-500 px-4 py-2 text-sm font-bold text-white transition hover:bg-sky-400 focus:outline-none focus-visible:ring-2 focus-visible:ring-sky-300"
          >
            Скинути фільтри
          </button>
        </div>
      ) : (
        <div className="mt-8 space-y-10">
          {!isSegmentTab &&
            filteredGroups.map((group) => {
              if (group.roads.length === 0) return null;
              return (
                <section key={group.key} aria-labelledby={`category-${group.key}`}>
                  <div className="mb-4 flex flex-wrap items-end justify-between gap-2">
                    <div>
                      <h2
                        id={`category-${group.key}`}
                        className="text-xl font-extrabold tracking-tight text-white sm:text-2xl"
                      >
                        {group.title}
                      </h2>
                      <p className="mt-1 max-w-2xl text-sm leading-relaxed text-slate-400">
                        {group.description}
                      </p>
                    </div>
                    <span className="rounded-full border border-slate-700 bg-slate-900 px-3 py-1 text-xs font-bold text-slate-300">
                      {group.roads.length}{' '}
                      {pluralize(group.roads.length, ['траса', 'траси', 'трас'])}
                    </span>
                  </div>

                  <div className="overflow-hidden rounded-2xl border border-slate-800 bg-slate-900/50">
                    <div className="hidden grid-cols-[112px_minmax(0,1fr)_190px_120px_36px] items-center gap-3 border-b border-slate-800 bg-slate-900/80 px-4 py-2.5 text-[11px] font-bold uppercase tracking-[0.12em] text-slate-500 md:grid">
                      <span>Індекс</span>
                      <span>Назва траси</span>
                      <span>Рейтинг і стан</span>
                      <span>Відгуки</span>
                      <span className="sr-only">Детальніше</span>
                    </div>

                    <ul className="divide-y divide-slate-800/80">
                      {group.roads.map((road) => (
                        <li key={road.ref}>
                          <Link
                            href={`/roads/${encodeURIComponent(road.ref)}`}
                            className="group grid grid-cols-1 gap-2.5 px-4 py-4 transition hover:bg-slate-800/45 focus:bg-slate-800/45 focus:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-sky-400 md:grid-cols-[112px_minmax(0,1fr)_190px_120px_36px] md:items-center md:gap-3"
                          >
                            <span className="inline-flex w-fit items-center rounded-lg border border-sky-400/30 bg-sky-500/10 px-2.5 py-1 font-mono text-sm font-extrabold text-sky-300">
                              {road.ref}
                            </span>

                            <span className="min-w-0">
                              <span className="block truncate text-sm font-bold text-slate-100 transition group-hover:text-white">
                                {road.name}
                              </span>
                              <span className="mt-0.5 block text-xs text-slate-400">
                                {road.categoryLabel} · {road.segmentCount}{' '}
                                {pluralize(road.segmentCount, ['ділянка', 'ділянки', 'ділянок'])}
                              </span>
                            </span>

                            <span className="flex flex-col gap-1">
                              <RatingStars rating={road.rating} />
                              <span className="text-[11px] leading-snug text-slate-400">
                                {road.statusLabel}
                              </span>
                            </span>

                            <span className="text-xs text-slate-400">
                              <span className="font-bold text-slate-200">{road.reportsCount}</span>{' '}
                              {pluralize(road.reportsCount, ['відгук', 'відгуки', 'відгуків'])}
                            </span>

                            <ChevronRight
                              className="hidden h-4 w-4 text-slate-500 transition group-hover:translate-x-0.5 group-hover:text-sky-300 md:block"
                              aria-hidden="true"
                            />
                          </Link>
                        </li>
                      ))}
                    </ul>
                  </div>
                </section>
              );
            })}

          {segmentMatches.length > 0 && (
            <section aria-labelledby="category-segments">
              <div className="mb-4 flex flex-wrap items-end justify-between gap-2">
                <div>
                  <h2
                    id="category-segments"
                    className="text-xl font-extrabold tracking-tight text-white sm:text-2xl"
                  >
                    {segmentSectionTitle}
                  </h2>
                  <p className="mt-1 max-w-2xl text-sm leading-relaxed text-slate-400">
                    {segmentSectionDescription}
                  </p>
                </div>
                <span className="rounded-full border border-slate-700 bg-slate-900 px-3 py-1 text-xs font-bold text-slate-300">
                  {segmentMatches.length.toLocaleString('uk-UA')}{' '}
                  {pluralize(segmentMatches.length, ['ділянка', 'ділянки', 'ділянок'])}
                </span>
              </div>

              <ul className="overflow-hidden rounded-2xl border border-slate-800 bg-slate-900/50">
                <li className="hidden grid-cols-[112px_minmax(0,1fr)_170px_110px_170px] items-center gap-3 border-b border-slate-800 bg-slate-900/80 px-4 py-2.5 text-[11px] font-bold uppercase tracking-[0.12em] text-slate-500 md:grid">
                  <span>Номер</span>
                  <span>Ділянка</span>
                  <span>Рейтинг</span>
                  <span>Відгуки</span>
                  <span className="text-right">Карта</span>
                </li>
                {pagedSegments.map((segment) => (
                  <li
                    key={segment.id}
                    className="grid grid-cols-1 gap-3 border-b border-slate-800/80 px-4 py-4 last:border-b-0 md:grid-cols-[112px_minmax(0,1fr)_170px_110px_170px] md:items-center md:gap-3"
                  >
                    <div className="min-w-0">
                      {segment.roadRef ? (
                        <Link
                          href={`/roads/${encodeURIComponent(segment.roadRef)}`}
                          className="inline-flex w-fit items-center rounded-lg border border-sky-400/30 bg-sky-500/10 px-2.5 py-1 font-mono text-sm font-extrabold text-sky-300 transition hover:border-sky-400/60 hover:bg-sky-500/20"
                        >
                          {segment.roadRef}
                        </Link>
                      ) : (
                        <span className="inline-flex w-fit items-center rounded-lg border border-slate-700 bg-slate-950/50 px-2.5 py-1 text-[11px] font-bold text-slate-400">
                          Без номера
                        </span>
                      )}
                    </div>

                    <div className="min-w-0">
                      <p className="text-sm font-bold leading-snug text-slate-100">
                        {segment.name}
                      </p>
                      <p className="mt-1 flex flex-wrap items-center gap-x-2 gap-y-1 text-xs text-slate-400">
                        <span className="rounded-full border border-slate-700 bg-slate-950/50 px-2 py-0.5 text-[10px] font-bold uppercase tracking-wide text-slate-400">
                          {segment.categoryLabel}
                        </span>
                        <span className="font-mono text-[11px] text-slate-500">{segment.id}</span>
                      </p>
                    </div>

                    <div className="flex items-center gap-2">
                      <RatingStars rating={segment.rating} />
                      <span className="text-xs font-bold text-slate-300">
                        {segment.rating.toFixed(1)}
                      </span>
                    </div>

                    <span className="text-xs text-slate-400">
                      <span className="font-bold text-slate-200">{segment.reportsCount}</span>{' '}
                      {pluralize(segment.reportsCount, ['відгук', 'відгуки', 'відгуків'])}
                    </span>

                    <Link
                      href={`/?road=${encodeURIComponent(segment.id)}`}
                      className="inline-flex min-h-10 items-center justify-center gap-1.5 rounded-xl border border-sky-400/30 bg-sky-500/10 px-3.5 py-2 text-xs font-extrabold text-sky-300 transition hover:border-sky-400/60 hover:bg-sky-500/20 hover:text-sky-200 focus:outline-none focus-visible:ring-2 focus-visible:ring-sky-400 md:justify-self-end"
                    >
                      <MapPin className="h-3.5 w-3.5" aria-hidden="true" />
                      Показати на карті
                    </Link>
                  </li>
                ))}
              </ul>

              {segmentMatches.length > PAGE_SIZE && (
                <div className="mt-4 flex flex-wrap items-center justify-between gap-3">
                  <p className="text-xs text-slate-400" aria-live="polite">
                    Показано {rangeFrom.toLocaleString('uk-UA')}–
                    {rangeTo.toLocaleString('uk-UA')} з{' '}
                    {segmentMatches.length.toLocaleString('uk-UA')}
                  </p>
                  <div className="flex items-center gap-2">
                    <button
                      type="button"
                      onClick={() => setPage(Math.max(0, currentPage - 1))}
                      disabled={currentPage === 0}
                      className="inline-flex min-h-9 items-center gap-1.5 rounded-full border border-slate-700 bg-slate-950/50 px-3.5 py-1.5 text-xs font-bold text-slate-300 transition hover:border-slate-500 hover:text-white focus:outline-none focus-visible:ring-2 focus-visible:ring-sky-400 disabled:cursor-not-allowed disabled:opacity-40"
                    >
                      <ChevronLeft className="h-3.5 w-3.5" aria-hidden="true" />
                      Назад
                    </button>
                    <span className="text-xs font-bold text-slate-300">
                      {currentPage + 1} / {maxPage + 1}
                    </span>
                    <button
                      type="button"
                      onClick={() => setPage(Math.min(maxPage, currentPage + 1))}
                      disabled={currentPage >= maxPage}
                      className="inline-flex min-h-9 items-center gap-1.5 rounded-full border border-slate-700 bg-slate-950/50 px-3.5 py-1.5 text-xs font-bold text-slate-300 transition hover:border-slate-500 hover:text-white focus:outline-none focus-visible:ring-2 focus-visible:ring-sky-400 disabled:cursor-not-allowed disabled:opacity-40"
                    >
                      Далі
                      <ChevronRight className="h-3.5 w-3.5" aria-hidden="true" />
                    </button>
                  </div>
                </div>
              )}
            </section>
          )}
        </div>
      )}
    </div>
  );
}
