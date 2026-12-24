'use client';

import { useMemo, useState } from 'react';
import Link from 'next/link';
import { ChevronRight, Search, X } from 'lucide-react';
import RatingStars from '@/components/RatingStars';
import type {
  RoadCategoryGroup,
  RoadCategoryKey,
  RoadSummary,
} from '@/services/roadSeoService';

interface RoadsCatalogClientProps {
  groups: RoadCategoryGroup[];
  totalRoads: number;
}

type FilterKey = 'all' | RoadCategoryKey;

function pluralize(count: number, forms: readonly [string, string, string]): string {
  const mod10 = count % 10;
  const mod100 = count % 100;
  if (mod10 === 1 && mod100 !== 11) return forms[0];
  if (mod10 >= 2 && mod10 <= 4 && (mod100 < 12 || mod100 > 14)) return forms[1];
  return forms[2];
}

function matchesQuery(road: RoadSummary, query: string): boolean {
  if (!query) return true;
  const haystack = `${road.ref} ${road.name} ${road.categoryLabel} ${road.statusLabel}`.toLowerCase();
  return haystack.includes(query);
}

export default function RoadsCatalogClient({
  groups,
  totalRoads,
}: RoadsCatalogClientProps) {
  const [query, setQuery] = useState('');
  const [filter, setFilter] = useState<FilterKey>('all');

  const normalizedQuery = query.trim().toLowerCase();

  const filteredGroups = useMemo(
    () =>
      groups.map((group) => ({
        ...group,
        roads: group.roads.filter((road) => {
          if (filter !== 'all' && group.key !== filter) return false;
          return matchesQuery(road, normalizedQuery);
        }),
      })),
    [groups, filter, normalizedQuery],
  );

  const visibleCount = useMemo(
    () => filteredGroups.reduce((sum, group) => sum + group.roads.length, 0),
    [filteredGroups],
  );

  const tabs: Array<{ key: FilterKey; label: string; count: number }> = [
    { key: 'all', label: 'Усі траси', count: totalRoads },
    ...groups.map((group) => ({
      key: group.key as FilterKey,
      label: group.shortTitle,
      count: group.roads.length,
    })),
  ];

  const resetFilters = () => {
    setQuery('');
    setFilter('all');
  };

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
            onChange={(event) => setQuery(event.target.value)}
            placeholder="Номер або назва, напр. М-05, Н-08, Київська"
            autoComplete="off"
            className="h-12 w-full rounded-xl border border-slate-700 bg-slate-950/80 pl-10 pr-11 text-sm font-medium text-slate-100 placeholder:text-slate-500 focus:border-sky-500 focus:outline-none focus:ring-2 focus:ring-sky-500/30"
          />
          {query && (
            <button
              type="button"
              onClick={() => setQuery('')}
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
                onClick={() => setFilter(tab.key)}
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
                  {tab.count}
                </span>
              </button>
            );
          })}
        </div>

        <p className="mt-3 text-xs text-slate-400" aria-live="polite">
          Знайдено {visibleCount} {pluralize(visibleCount, ['трасу', 'траси', 'трас'])}
          {normalizedQuery ? ` за запитом «${query.trim()}»` : ''}.
        </p>
      </div>

      {visibleCount === 0 ? (
        <div className="mt-8 rounded-2xl border border-dashed border-slate-700 bg-slate-900/40 px-5 py-12 text-center">
          <p className="text-2xl" aria-hidden="true">
            🔎
          </p>
          <h2 className="mt-3 text-lg font-extrabold text-white">Трасу не знайдено</h2>
          <p className="mx-auto mt-2 max-w-md text-sm leading-relaxed text-slate-400">
            Спробуйте ввести інший номер (наприклад, М-05 або Н-08) чи змінити категорію.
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
          {filteredGroups.map((group) => {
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
        </div>
      )}
    </div>
  );
}
