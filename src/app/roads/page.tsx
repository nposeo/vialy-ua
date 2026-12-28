import { Suspense } from 'react';
import type { Metadata } from 'next';
import Link from 'next/link';
import { connection } from 'next/server';
import RoadsCatalogClient from '@/components/RoadsCatalogClient';
import { SeoFooter, SeoHeader } from '@/components/SeoHeader';
import { resolveRequestSiteUrl } from '@/lib/siteUrl';
import { getRoadCatalog } from '@/services/roadSeoService';

const CATALOG_TITLE = 'Всі траси України — Стан та рейтинг доріг | Vialy UA';
const CATALOG_DESCRIPTION =
  'Каталог усіх трас України: міжнародні, національні, регіональні, територіальні та місцеві дороги. Актуальний стан покриття, середній рейтинг, відгуки водіїв і перехід до детальної сторінки кожної траси.';

export async function generateMetadata(): Promise<Metadata> {
  const baseUrl = await resolveRequestSiteUrl();
  return {
    ...(baseUrl ? { metadataBase: baseUrl } : {}),
    title: CATALOG_TITLE,
    description: CATALOG_DESCRIPTION,
    alternates: { canonical: '/roads' },
    openGraph: {
      title: CATALOG_TITLE,
      description: CATALOG_DESCRIPTION,
      type: 'website',
      locale: 'uk_UA',
      siteName: 'Vialy UA',
      url: '/roads',
    },
    twitter: {
      card: 'summary_large_image',
      title: CATALOG_TITLE,
      description: CATALOG_DESCRIPTION,
    },
  };
}

function CatalogSkeleton() {
  return (
    <div aria-hidden="true" className="space-y-8">
      <div className="grid gap-3 sm:grid-cols-3">
        {[0, 1, 2].map((item) => (
          <div
            key={item}
            className="h-24 animate-pulse rounded-2xl border border-slate-800 bg-slate-900/60"
          />
        ))}
      </div>
      <div className="h-36 animate-pulse rounded-2xl border border-slate-800 bg-slate-900/70" />
      <div className="h-72 animate-pulse rounded-2xl border border-slate-800 bg-slate-900/50" />
    </div>
  );
}

async function CatalogContent() {
  await connection();
  const catalog = await getRoadCatalog();

  return (
    <div>
      <div className="mb-8 grid gap-3 sm:grid-cols-3">
        <div className="rounded-2xl border border-slate-800 bg-slate-900/60 p-4">
          <p className="text-[11px] font-bold uppercase tracking-[0.14em] text-slate-500">
            Унікальних трас
          </p>
          <p className="mt-1.5 text-3xl font-extrabold tracking-tight text-white">
            {catalog.totalRoads}
          </p>
          <p className="mt-1 text-xs text-slate-400">М, Н, Р та Т в одному каталозі</p>
        </div>
        <div className="rounded-2xl border border-slate-800 bg-slate-900/60 p-4">
          <p className="text-[11px] font-bold uppercase tracking-[0.14em] text-slate-500">
            Ділянок у базі
          </p>
          <p className="mt-1.5 text-3xl font-extrabold tracking-tight text-white">
            {catalog.totalSegments.toLocaleString('uk-UA')}
          </p>
          <p className="mt-1 text-xs text-slate-400">
            включно з {catalog.totalLocalSegments.toLocaleString('uk-UA')} місцевими ділянками
          </p>
        </div>
        <div className="rounded-2xl border border-slate-800 bg-slate-900/60 p-4">
          <p className="text-[11px] font-bold uppercase tracking-[0.14em] text-slate-500">
            Оцінок водіїв
          </p>
          <p className="mt-1.5 text-3xl font-extrabold tracking-tight text-white">
            {catalog.totalReportsCount.toLocaleString('uk-UA')}
          </p>
          <p className="mt-1 text-xs text-slate-400">актуальні відгуки про стан доріг</p>
        </div>
      </div>

      <RoadsCatalogClient
        groups={catalog.groups}
        totalRoads={catalog.totalRoads}
        totalSegments={catalog.totalSegments}
        totalLocalSegments={catalog.totalLocalSegments}
        mainIndexCount={catalog.mainIndexCount}
        localIndexCount={catalog.localIndexCount}
        segmentRatings={catalog.segmentRatings}
      />
    </div>
  );
}

export default function RoadsCatalogPage() {
  return (
    <div className="min-h-screen bg-slate-950 text-slate-100">
      <SeoHeader active="roads" />

      <main className="mx-auto max-w-6xl px-4 py-8 sm:px-6 sm:py-12">
        <nav aria-label="Хлібні крихти" className="mb-5">
          <ol className="flex flex-wrap items-center gap-1.5 text-xs font-medium text-slate-400">
            <li>
              <Link href="/" className="transition hover:text-sky-300">
                Головна (Карта)
              </Link>
            </li>
            <li aria-hidden="true">→</li>
            <li aria-current="page" className="text-slate-200">
              Всі траси
            </li>
          </ol>
        </nav>

        <div className="mb-8 max-w-3xl">
          <span className="inline-flex items-center gap-1.5 rounded-full border border-sky-400/30 bg-sky-500/10 px-3 py-1 text-[11px] font-bold uppercase tracking-[0.14em] text-sky-300">
            Каталог автошляхів
          </span>
          <h1 className="mt-3 text-3xl font-extrabold tracking-tight text-white sm:text-4xl">
            Всі траси України — стан та рейтинг доріг
          </h1>
          <p className="mt-3 text-sm leading-relaxed text-slate-400 sm:text-base">
            Знайдіть потрібну трасу за номером або назвою, перегляньте середній рейтинг покриття
            та відкрийте детальну сторінку зі списком ділянок, відгуками водіїв і переходом на
            інтерактивну карту.
          </p>
        </div>

        <Suspense fallback={<CatalogSkeleton />}>
          <CatalogContent />
        </Suspense>
      </main>

      <SeoFooter />
    </div>
  );
}
