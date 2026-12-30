import { Suspense } from 'react';
import type { Metadata } from 'next';
import Link from 'next/link';
import { notFound } from 'next/navigation';
import { connection } from 'next/server';
import { Bell, ChevronRight, MapPin, Star } from 'lucide-react';
import RatingStars from '@/components/RatingStars';
import { SeoFooter, SeoHeader } from '@/components/SeoHeader';
import { findRoadsByRef } from '@/lib/roadsCatalog';
import { resolveRequestSiteUrl, resolveSiteUrl } from '@/lib/siteUrl';
import {
  TELEGRAM_SUBSCRIBE_BUTTON_LABEL,
  buildTelegramSubscriptionUrl,
} from '@/lib/telegram';
import {
  getRoadDetail,
  normalizeRoadRef,
  type RoadDetail,
  type RoadReportItem,
} from '@/services/roadSeoService';
import { getRatingColor } from '@/types/road';

interface RoadPageProps {
  params: Promise<{ ref: string }>;
}

// Сторінка траси має віддавати 404 для невідомих номерів і повний SEO-HTML,
// тому дозволяємо блокуюче динамічне рендерення замість статичної оболонки.
export const instant = false;

const REPORT_DATE_FORMATTER = new Intl.DateTimeFormat('uk-UA', {
  day: 'numeric',
  month: 'long',
  year: 'numeric',
  hour: '2-digit',
  minute: '2-digit',
  timeZone: 'Europe/Kyiv',
});

function pluralize(count: number, forms: readonly [string, string, string]): string {
  const mod10 = count % 10;
  const mod100 = count % 100;
  if (mod10 === 1 && mod100 !== 11) return forms[0];
  if (mod10 >= 2 && mod10 <= 4 && (mod100 < 12 || mod100 > 14)) return forms[1];
  return forms[2];
}

function formatReportDate(value: string): string {
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return value;
  try {
    return REPORT_DATE_FORMATTER.format(date);
  } catch {
    return date.toLocaleDateString('uk-UA');
  }
}

function getPageTitle(road: RoadDetail): string {
  return `Стан траси ${road.ref} (${road.name}) сьогодні — Оцінка ${road.rating.toFixed(1)}/5, ями та відгуки | Vialy UA`;
}

function getPageDescription(road: RoadDetail): string {
  return `Актуальний стан покриття траси ${road.ref} за відгуками водіїв (${road.reportsCount} оцінок). Перевірте ділянки з ямами, камери автофіксації та побудуйте маршрут в об’їзд.`;
}

export async function generateMetadata({ params }: RoadPageProps): Promise<Metadata> {
  const { ref: rawRef } = await params;
  const normalizedRef = normalizeRoadRef(rawRef);
  const baseUrl = await resolveRequestSiteUrl();

  if (!normalizedRef) {
    return { title: 'Трасу не знайдено | Vialy UA', robots: { index: false, follow: false } };
  }

  const road = await getRoadDetail(normalizedRef);
  if (!road) {
    return { title: 'Трасу не знайдено | Vialy UA', robots: { index: false, follow: false } };
  }

  const title = getPageTitle(road);
  const description = getPageDescription(road);
  const ogImage = `/api/og?road=${encodeURIComponent(road.segments[0]?.id ?? road.ref)}`;
  const ogAlt = `Стан траси ${road.ref} — оцінка ${road.rating.toFixed(1)}/5`;

  return {
    ...(baseUrl ? { metadataBase: baseUrl } : {}),
    title,
    description,
    alternates: { canonical: `/roads/${encodeURIComponent(road.ref)}` },
    openGraph: {
      title,
      description,
      type: 'website',
      locale: 'uk_UA',
      siteName: 'Vialy UA',
      url: `/roads/${encodeURIComponent(road.ref)}`,
      images: [
        {
          url: ogImage,
          width: 1200,
          height: 630,
          type: 'image/png',
          alt: ogAlt,
        },
      ],
    },
    twitter: {
      card: 'summary_large_image',
      title,
      description,
      images: [ogImage],
    },
  };
}

function ReportCard({ report }: { report: RoadReportItem }) {
  return (
    <article className="flex h-full flex-col rounded-2xl border border-slate-800 bg-slate-900/60 p-4">
      <div className="flex items-start justify-between gap-3">
        <div className="min-w-0">
          <p className="truncate text-sm font-bold text-slate-100">{report.authorNickname}</p>
          <p className="mt-0.5 text-[11px] font-semibold text-amber-300/90">
            {report.authorRankLabel}
          </p>
        </div>
        <RatingStars rating={report.rating} className="shrink-0" />
      </div>

      {report.tags.length > 0 && (
        <div className="mt-3 flex flex-wrap gap-1.5">
          {report.tags.map((tag) => (
            <span
              key={tag}
              className="rounded-full border border-slate-700 bg-slate-800/80 px-2.5 py-1 text-[11px] font-semibold text-slate-300"
            >
              {tag}
            </span>
          ))}
        </div>
      )}

      {report.comment ? (
        <p className="mt-3 flex-1 whitespace-pre-line break-words rounded-xl bg-slate-950/60 px-3 py-2.5 text-sm leading-relaxed text-slate-200">
          {report.comment}
        </p>
      ) : (
        <p className="mt-3 flex-1 text-sm italic text-slate-500">Без текстового коментаря</p>
      )}

      <div className="mt-3 flex flex-wrap items-center justify-between gap-2 border-t border-slate-800 pt-3 text-[11px] text-slate-400">
        <span className="inline-flex min-w-0 items-center gap-1">
          <MapPin className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
          <span className="truncate">{report.segmentName}</span>
        </span>
        <span className="shrink-0">{formatReportDate(report.createdAt)}</span>
      </div>

      {report.helpfulVotes > 0 && (
        <p className="mt-2 text-[11px] font-semibold text-emerald-300/90">
          👍 Актуально: {report.helpfulVotes}
        </p>
      )}
    </article>
  );
}

function DetailSkeleton() {
  return (
    <div aria-hidden="true" className="space-y-6">
      <div className="h-64 animate-pulse rounded-3xl border border-slate-800 bg-slate-900/60" />
      <div className="h-10 w-64 animate-pulse rounded-xl bg-slate-900/70" />
      <div className="space-y-3">
        {[0, 1, 2, 3].map((item) => (
          <div
            key={item}
            className="h-24 animate-pulse rounded-2xl border border-slate-800 bg-slate-900/50"
          />
        ))}
      </div>
    </div>
  );
}

async function RoadDetailContent({ roadRef }: { roadRef: string }) {
  await connection();
  const road = await getRoadDetail(roadRef);
  if (!road) notFound();

  const baseUrl = (await resolveRequestSiteUrl()) ?? resolveSiteUrl();
  const pageUrl = new URL(`/roads/${encodeURIComponent(road.ref)}`, baseUrl).toString();
  const title = getPageTitle(road);
  const description = getPageDescription(road);
  const audienceRatingValue = Number(road.rating.toFixed(2));
  const ratingCount = road.reportsCount > 0 ? road.reportsCount : Math.max(1, road.segmentCount);
  const scoreColor = getRatingColor(road.rating);

  const jsonLd = {
    '@context': 'https://schema.org',
    '@graph': [
      {
        '@type': 'WebPage',
        '@id': `${pageUrl}#webpage`,
        url: pageUrl,
        name: title,
        description,
        inLanguage: 'uk-UA',
        isPartOf: {
          '@type': 'WebSite',
          name: 'Vialy UA',
          url: baseUrl.origin,
        },
        breadcrumb: { '@id': `${pageUrl}#breadcrumbs` },
      },
      {
        '@type': 'BreadcrumbList',
        '@id': `${pageUrl}#breadcrumbs`,
        itemListElement: [
          { '@type': 'ListItem', position: 1, name: 'Головна (Карта)', item: `${baseUrl.origin}/` },
          { '@type': 'ListItem', position: 2, name: 'Всі траси', item: `${baseUrl.origin}/roads` },
          { '@type': 'ListItem', position: 3, name: `Траса ${road.ref}`, item: pageUrl },
        ],
      },
      {
        '@type': 'Product',
        name: `Стан траси ${road.ref} — ${road.name}`,
        description,
        brand: { '@type': 'Brand', name: 'Vialy UA' },
        aggregateRating: {
          '@type': 'AggregateRating',
          ratingValue: audienceRatingValue,
          bestRating: 5,
          worstRating: 1,
          ratingCount,
          reviewCount: ratingCount,
        },
        offers: {
          '@type': 'Offer',
          url: pageUrl,
          price: '0',
          priceCurrency: 'UAH',
          availability: 'https://schema.org/InStock',
        },
      },
    ],
  };

  const jsonLdMarkup = JSON.stringify(jsonLd).replace(/</g, '\\u003c');

  return (
    <>
      <script type="application/ld+json" dangerouslySetInnerHTML={{ __html: jsonLdMarkup }} />

      <nav aria-label="Хлібні крихти" className="mb-5">
        <ol className="flex flex-wrap items-center gap-1.5 text-xs font-medium text-slate-400">
          <li>
            <Link href="/" className="transition hover:text-sky-300">
              Головна (Карта)
            </Link>
          </li>
          <li aria-hidden="true">→</li>
          <li>
            <Link href="/roads" className="transition hover:text-sky-300">
              Всі траси
            </Link>
          </li>
          <li aria-hidden="true">→</li>
          <li aria-current="page" className="text-slate-200">
            Траса {road.ref}
          </li>
        </ol>
      </nav>

      <section className="relative min-w-0 overflow-hidden rounded-3xl border border-slate-800 bg-slate-900/70 p-5 shadow-[0_30px_90px_-40px_rgba(2,6,23,1)] sm:p-8">
        <div
          aria-hidden="true"
          className="pointer-events-none absolute -right-24 -top-24 h-72 w-72 rounded-full bg-sky-500/15 blur-3xl"
        />
        <div
          aria-hidden="true"
          className="pointer-events-none absolute -bottom-32 -left-16 h-64 w-64 rounded-full bg-amber-500/10 blur-3xl"
        />

        <div className="relative grid gap-7 lg:grid-cols-[minmax(0,1.15fr)_minmax(0,0.85fr)] lg:items-center">
          <div className="min-w-0">
            <div className="flex flex-wrap items-center gap-2">
              <span className="inline-flex items-center rounded-lg border border-sky-400/30 bg-sky-500/10 px-2.5 py-1 font-mono text-sm font-extrabold text-sky-300">
                {road.ref}
              </span>
              <span className="rounded-full border border-slate-700 bg-slate-950/50 px-3 py-1 text-[11px] font-bold uppercase tracking-[0.12em] text-slate-400">
                {road.categoryLabel}
              </span>
            </div>

            <h1 className="mt-4 break-words text-2xl font-extrabold leading-tight tracking-tight text-white sm:text-4xl">
              Стан траси {road.ref} — {road.name}
            </h1>

            <div className="mt-5 flex flex-wrap items-center gap-x-5 gap-y-3">
              <div className="flex items-end gap-2">
                <span
                  className="text-5xl font-black leading-none tracking-tight sm:text-6xl"
                  style={{ color: scoreColor }}
                >
                  {road.rating.toFixed(1)}
                </span>
                <span className="pb-1.5 text-sm font-semibold text-slate-400">/ 5</span>
              </div>
              <div className="flex flex-col gap-1.5">
                <RatingStars rating={road.rating} showValue={false} className="text-base" />
                <span className="text-xs font-bold" style={{ color: scoreColor }}>
                  {road.statusLabel}
                </span>
              </div>
            </div>

            <p className="mt-4 max-w-2xl text-sm leading-relaxed text-slate-400">
              Середній рейтинг покриття траси {road.ref} сформовано за оцінками водіїв і
              демонстраційними даними ділянок. Оновлюйте оцінки, щоб інші водії бачили реальний
              стан дороги.
            </p>

            <dl className="mt-6 grid grid-cols-3 gap-2.5 sm:max-w-md">
              <div className="rounded-xl border border-slate-800 bg-slate-950/50 p-3">
                <dt className="text-[10px] font-bold uppercase tracking-wider text-slate-500">
                  Оцінок
                </dt>
                <dd className="mt-1 text-xl font-extrabold text-white">{road.reportsCount}</dd>
              </div>
              <div className="rounded-xl border border-slate-800 bg-slate-950/50 p-3">
                <dt className="text-[10px] font-bold uppercase tracking-wider text-slate-500">
                  Ділянок
                </dt>
                <dd className="mt-1 text-xl font-extrabold text-white">{road.segmentCount}</dd>
              </div>
              <div className="rounded-xl border border-slate-800 bg-slate-950/50 p-3">
                <dt className="text-[10px] font-bold uppercase tracking-wider text-slate-500">
                  Критичних
                </dt>
                <dd
                  className="mt-1 text-xl font-extrabold"
                  style={{
                    color: road.criticalSegmentsCount > 0 ? '#f87171' : '#4ade80',
                  }}
                >
                  {road.criticalSegmentsCount}
                </dd>
              </div>
            </dl>
          </div>

          <div className="rounded-2xl border border-sky-400/25 bg-linear-to-br from-sky-500/15 to-blue-600/10 p-4 sm:p-5">
            <div className="flex h-11 w-11 items-center justify-center rounded-xl bg-sky-500 text-white shadow-lg shadow-sky-500/25">
              <Star className="h-5 w-5" aria-hidden="true" />
            </div>
            <p className="mt-3 text-base font-extrabold text-white">
              Подивіться трасу {road.ref} на карті
            </p>
            <p className="mt-1.5 text-sm leading-relaxed text-slate-300">
              Карта покаже всі ділянки траси, їхній колір рейтингу, камери автофіксації та дасть
              змогу побудувати маршрут в об’їзд проблемних місць.
            </p>
            <Link
              href={`/?ref=${encodeURIComponent(road.ref)}`}
              className="mt-4 inline-flex min-h-12 w-full items-center justify-center gap-2 rounded-xl bg-sky-500 px-4 py-3 text-sm font-extrabold text-white shadow-lg shadow-sky-500/20 transition hover:bg-sky-400 focus:outline-none focus-visible:ring-2 focus-visible:ring-sky-300 active:scale-[0.99]"
            >
              <span aria-hidden="true">🗺️</span>
              Відкрити трасу {road.ref} на інтерактивній карті
            </Link>
            {(() => {
              const telegramUrl = buildTelegramSubscriptionUrl(
                road.ref,
                process.env.NEXT_PUBLIC_TELEGRAM_BOT_USERNAME,
              );
              if (!telegramUrl) return null;
              return (
                <a
                  href={telegramUrl}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="mt-2.5 inline-flex min-h-11 w-full items-center justify-center gap-2 rounded-xl bg-sky-500 px-4 py-2.5 text-xs font-extrabold text-white shadow-lg shadow-sky-500/20 transition hover:bg-sky-400 focus:outline-none focus-visible:ring-2 focus-visible:ring-sky-300 active:scale-[0.99]"
                >
                  <Bell className="h-4 w-4" aria-hidden="true" />
                  {TELEGRAM_SUBSCRIBE_BUTTON_LABEL}
                </a>
              );
            })()}
            <Link
              href="/roads"
              className="mt-2.5 inline-flex min-h-10 w-full items-center justify-center gap-1.5 rounded-xl border border-slate-700 bg-slate-950/40 px-4 py-2 text-xs font-bold text-slate-300 transition hover:border-slate-500 hover:text-white focus:outline-none focus-visible:ring-2 focus-visible:ring-sky-400"
            >
              ← Повернутися до всіх трас
            </Link>
          </div>
        </div>
      </section>

      <section aria-labelledby="road-segments-title" className="mt-10 min-w-0">
        <div className="mb-4 flex flex-wrap items-end justify-between gap-2">
          <div>
            <h2
              id="road-segments-title"
              className="break-words text-xl font-extrabold tracking-tight text-white sm:text-2xl"
            >
              Ділянки траси {road.ref}
            </h2>
            <p className="mt-1 break-words text-sm text-slate-400">
              Усього {road.segmentCount}{' '}
              {pluralize(road.segmentCount, ['ділянка', 'ділянки', 'ділянок'])}. Натисніть
              «Оцінити ділянку», щоб відкрити її картку на карті.
            </p>
          </div>
        </div>

        <ol className="space-y-3">
          {road.segments.map((segment, index) => (
            <li
              key={segment.id}
              id={`segment-${segment.id}`}
              className="grid grid-cols-1 gap-3 rounded-2xl border border-slate-800 bg-slate-900/50 p-4 transition hover:border-slate-700 sm:grid-cols-[minmax(0,1fr)_auto] sm:items-center"
            >
              <div className="flex min-w-0 items-start gap-3">
                <span className="mt-0.5 flex h-8 w-8 shrink-0 items-center justify-center rounded-lg border border-slate-700 bg-slate-950/60 text-xs font-extrabold text-slate-400">
                  {index + 1}
                </span>
                <div className="min-w-0">
                  <p className="break-words text-sm font-bold leading-snug text-slate-100 sm:text-base">
                    {segment.name}
                  </p>
                  <div className="mt-1.5 flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-slate-400">
                    <span className="font-mono text-[11px] text-slate-500">{segment.id}</span>
                    <RatingStars rating={segment.rating} />
                    <span>
                      {segment.reportsCount}{' '}
                      {pluralize(segment.reportsCount, ['відгук', 'відгуки', 'відгуків'])}
                    </span>
                  </div>
                </div>
              </div>

              <Link
                href={`/?road=${encodeURIComponent(segment.id)}`}
                aria-label={`Оцінити ділянку ${segment.name} (${segment.id})`}
                className="inline-flex min-h-10 items-center justify-center gap-1.5 rounded-xl border border-sky-400/30 bg-sky-500/10 px-4 py-2 text-xs font-extrabold text-sky-300 transition hover:border-sky-400/60 hover:bg-sky-500/20 hover:text-sky-200 focus:outline-none focus-visible:ring-2 focus-visible:ring-sky-400"
              >
                Оцінити ділянку
                <ChevronRight className="h-3.5 w-3.5" aria-hidden="true" />
              </Link>
            </li>
          ))}
        </ol>
      </section>

      <section aria-labelledby="road-reports-title" className="mt-10 min-w-0">
        <div className="mb-4">
          <h2
            id="road-reports-title"
            className="break-words text-xl font-extrabold tracking-tight text-white sm:text-2xl"
          >
            Останні відгуки водіїв про трасу {road.ref}
          </h2>
          <p className="mt-1 break-words text-sm text-slate-400">
            Свіжі оцінки стану покриття, ями, колія та коментарі з усіх ділянок траси.
          </p>
        </div>

        {road.reports.length > 0 ? (
          <div className="grid min-w-0 gap-3 md:grid-cols-2">
            {road.reports.map((report) => (
              <ReportCard key={`${report.roadId}-${report.id}`} report={report} />
            ))}
          </div>
        ) : (
          <div className="rounded-2xl border border-dashed border-slate-700 bg-slate-900/40 px-5 py-9 text-center">
            <p className="text-2xl" aria-hidden="true">
              📝
            </p>
            <p className="mt-2 text-base font-extrabold text-white">
              Відгуків про трасу {road.ref} ще немає
            </p>
            <p className="mx-auto mt-2 max-w-lg text-sm leading-relaxed text-slate-400">
              Першою оцінкою ділянки допоможіть іншим водіям дізнатися реальний стан покриття.
            </p>
            <Link
              href={`/?road=${encodeURIComponent(road.segments[0]?.id ?? road.ref)}`}
              className="mt-4 inline-flex min-h-10 items-center justify-center rounded-full bg-sky-500 px-4 py-2 text-sm font-bold text-white transition hover:bg-sky-400 focus:outline-none focus-visible:ring-2 focus-visible:ring-sky-300"
            >
              Оцінити першу ділянку
            </Link>
          </div>
        )}
      </section>
    </>
  );
}

export default async function RoadDetailPage({ params }: RoadPageProps) {
  const { ref: rawRef } = await params;
  const normalizedRef = normalizeRoadRef(rawRef);
  const features = normalizedRef ? await findRoadsByRef(normalizedRef) : [];
  if (features.length === 0) notFound();

  return (
    <div className="min-h-screen w-full max-w-full overflow-x-hidden bg-slate-950 px-4 text-slate-100">
      <SeoHeader active="roads" />

      <main className="mx-auto w-full max-w-6xl min-w-0 py-6 sm:py-10">
        <Suspense fallback={<DetailSkeleton />}>
          <RoadDetailContent roadRef={normalizedRef} />
        </Suspense>
      </main>

      <SeoFooter />
    </div>
  );
}
