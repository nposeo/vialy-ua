import Link from 'next/link';
import { Map, Route as RouteIcon } from 'lucide-react';

interface SeoHeaderProps {
  active?: 'map' | 'roads';
}

export function SeoHeader({ active = 'roads' }: SeoHeaderProps) {
  return (
    <header className="sticky top-0 z-40 border-b border-slate-800/80 bg-slate-950/85 backdrop-blur-xl">
      <div className="mx-auto flex h-16 max-w-6xl items-center justify-between gap-3 px-4 sm:px-6">
        <Link
          href="/"
          className="group flex min-w-0 items-center gap-2.5 rounded-xl focus:outline-none focus-visible:ring-2 focus-visible:ring-sky-400"
          aria-label="Vialy UA — на головну карту"
        >
          <span className="flex h-9 w-9 shrink-0 items-center justify-center rounded-xl bg-linear-to-br from-sky-500 to-blue-600 text-white shadow-lg shadow-sky-500/25 transition group-hover:scale-105">
            <RouteIcon className="h-5 w-5" aria-hidden="true" />
          </span>
          <span className="min-w-0 leading-tight">
            <span className="block text-sm font-extrabold tracking-tight text-white sm:text-base">
              Vialy <span className="text-sky-400">UA</span>
            </span>
            <span className="hidden text-[11px] font-medium text-slate-400 sm:block">
              Карта якості доріг України
            </span>
          </span>
        </Link>

        <nav aria-label="Основна навігація" className="flex items-center gap-1.5 sm:gap-2">
          <Link
            href="/"
            aria-current={active === 'map' ? 'page' : undefined}
            className={`inline-flex h-9 items-center gap-1.5 rounded-full px-3 text-xs font-bold transition focus:outline-none focus-visible:ring-2 focus-visible:ring-sky-400 sm:px-4 sm:text-sm ${
              active === 'map'
                ? 'bg-sky-500 text-white'
                : 'border border-slate-700/80 bg-slate-900/70 text-slate-300 hover:border-slate-600 hover:text-white'
            }`}
          >
            <Map className="h-4 w-4" aria-hidden="true" />
            <span className="hidden sm:inline">Карта</span>
            <span className="sm:hidden">Мапа</span>
          </Link>
          <Link
            href="/roads"
            aria-current={active === 'roads' ? 'page' : undefined}
            className={`inline-flex h-9 items-center gap-1.5 rounded-full px-3 text-xs font-bold transition focus:outline-none focus-visible:ring-2 focus-visible:ring-sky-400 sm:px-4 sm:text-sm ${
              active === 'roads'
                ? 'bg-sky-500 text-white'
                : 'border border-slate-700/80 bg-slate-900/70 text-slate-300 hover:border-slate-600 hover:text-white'
            }`}
          >
            <span aria-hidden="true">📋</span>
            <span>Всі траси</span>
          </Link>
        </nav>
      </div>
    </header>
  );
}

export function SeoFooter() {
  return (
    <footer className="mt-16 border-t border-slate-800/80 bg-slate-950/70">
      <div className="mx-auto flex max-w-6xl flex-col gap-4 px-4 py-8 text-xs text-slate-400 sm:flex-row sm:items-center sm:justify-between sm:px-6">
        <div>
          <p className="font-bold text-slate-200">Vialy UA — карта якості доріг України</p>
          <p className="mt-1 max-w-xl leading-relaxed">
            Оцінки водіїв, живі події на трасах і розумний маршрутизатор режимів «Швидкий» та
            «Комфорт».
          </p>
        </div>
        <nav aria-label="Навігація у підвалі" className="flex flex-wrap gap-x-5 gap-y-2">
          <Link href="/" className="transition hover:text-sky-300">
            Інтерактивна карта
          </Link>
          <Link href="/roads" className="transition hover:text-sky-300">
            Каталог трас
          </Link>
          <Link href="/sitemap.xml" className="transition hover:text-sky-300">
            Sitemap
          </Link>
        </nav>
      </div>
    </footer>
  );
}
