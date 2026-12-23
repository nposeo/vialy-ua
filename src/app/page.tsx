import { Suspense } from 'react';
import type { Metadata } from 'next';
import { headers } from 'next/headers';
import { connection } from 'next/server';
import HomeClient from '@/components/HomeClient';
import { getRoadPreview } from '@/services/roadPreviewService';

const DEFAULT_TITLE = 'Vialy UA — карта якості доріг України та розумний маршрутизатор';
const DEFAULT_DESCRIPTION =
  'Інтерактивна карта стану покриття автомобільних доріг України: оцінки водіїв, режими «Швидкий» і «Комфорт» та маршрути в обхід розбитих ділянок.';
const DEFAULT_OG_ALT = 'Vialy UA — карта якості доріг України';

type PageProps = {
  searchParams: Promise<{ [key: string]: string | string[] | undefined }>;
};

function extractRoadId(value: string | string[] | undefined): string | null {
  if (typeof value === 'string') {
    const trimmed = value.trim();
    return trimmed.length > 0 ? trimmed : null;
  }
  if (Array.isArray(value)) {
    const first = value.find((item) => typeof item === 'string' && item.trim().length > 0);
    return first ? first.trim() : null;
  }
  return null;
}

/** Абсолютна адреса поточного запиту, щоб og:image завжди вказував на робочий домен. */
async function resolveRequestBaseUrl(): Promise<URL | null> {
  try {
    const requestHeaders = await headers();
    const hostHeader =
      requestHeaders.get('x-forwarded-host') ?? requestHeaders.get('host') ?? '';
    const host = hostHeader.split(',')[0]?.trim();
    if (!host) return null;

    const forwardedProto = requestHeaders.get('x-forwarded-proto')?.split(',')[0]?.trim();
    const isLocal = host.startsWith('localhost') || host.startsWith('127.0.0.1');
    const proto = forwardedProto || (isLocal ? 'http' : 'https');
    return new URL(`${proto}://${host}`);
  } catch {
    return null;
  }
}

function defaultMetadata(baseUrl?: URL | null): Metadata {
  return {
    ...(baseUrl ? { metadataBase: baseUrl } : {}),
    title: DEFAULT_TITLE,
    description: DEFAULT_DESCRIPTION,
    openGraph: {
      title: DEFAULT_TITLE,
      description: DEFAULT_DESCRIPTION,
      type: 'website',
      locale: 'uk_UA',
      siteName: 'Vialy UA',
      images: [
        {
          url: '/api/og',
          width: 1200,
          height: 630,
          type: 'image/png',
          alt: DEFAULT_OG_ALT,
        },
      ],
    },
    twitter: {
      card: 'summary_large_image',
      title: DEFAULT_TITLE,
      description: DEFAULT_DESCRIPTION,
      images: ['/api/og'],
    },
  };
}

export async function generateMetadata({ searchParams }: PageProps): Promise<Metadata> {
  const [params, baseUrl] = await Promise.all([searchParams, resolveRequestBaseUrl()]);
  const roadId = extractRoadId(params.road);

  if (!roadId) return defaultMetadata(baseUrl);

  const road = await getRoadPreview(roadId);
  if (!road) return defaultMetadata(baseUrl);

  const ratingText = road.rating.toFixed(1);
  const title = `Стан траси ${road.ref} (${road.name}) — Оцінка ${ratingText}/5 | Vialy UA`;
  const description = `Актуальний стан покриття за відгуками водіїв (${road.reportsCount} оцінок). Перевірте ями та камери перед поїздкою.`;
  const ogImage = `/api/og?road=${encodeURIComponent(road.id)}`;
  const ogAlt = `Стан траси ${road.ref} — оцінка ${ratingText}/5`;

  return {
    ...(baseUrl ? { metadataBase: baseUrl } : {}),
    title,
    description,
    openGraph: {
      title,
      description,
      type: 'website',
      locale: 'uk_UA',
      siteName: 'Vialy UA',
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

/**
 * Маркер динамічності для Cache Components: метадані вище читають searchParams,
 * тому сторінка має динамічний сегмент у Suspense-межі.
 */
async function DynamicMarker() {
  await connection();
  return null;
}

export default function Page() {
  return (
    <>
      <HomeClient />
      <Suspense fallback={null}>
        <DynamicMarker />
      </Suspense>
    </>
  );
}
