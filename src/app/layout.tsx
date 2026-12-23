import type { Metadata, Viewport } from 'next';
import type { ReactNode } from 'react';
import 'maplibre-gl/dist/maplibre-gl.css';
import './globals.css';

function resolveMetadataBase(): URL {
  const explicit = (process.env.NEXT_PUBLIC_SITE_URL ?? '').trim();
  if (explicit) {
    try {
      return new URL(explicit);
    } catch {
      // Некоректна адреса — використаємо наступний варіант.
    }
  }
  // Продакшн-домен Vercel (без захисного preview-URL деплойменту).
  const vercelProduction = (process.env.VERCEL_PROJECT_PRODUCTION_URL ?? '').trim();
  if (vercelProduction) return new URL(`https://${vercelProduction}`);
  const vercel = (process.env.VERCEL_URL ?? '').trim();
  if (vercel) return new URL(`https://${vercel}`);
  // У продакшені без змінних оточення не віддаємо localhost у og:image.
  return new URL(process.env.NODE_ENV === 'production' ? 'https://vercel.app' : 'http://localhost:3000');
}

export const metadata: Metadata = {
  metadataBase: resolveMetadataBase(),
  title: 'Vialy UA — карта якості доріг України та розумний маршрутизатор',
  description:
    'Інтерактивна карта стану покриття автомобільних доріг України: оцінки водіїв, режими «Швидкий» і «Комфорт» та маршрути в обхід розбитих ділянок.',
  applicationName: 'Vialy UA',
  keywords: ['дороги України', 'якість доріг', 'карта доріг', 'маршрут', 'Vialy UA'],
  appleWebApp: {
    capable: true,
    title: 'Vialy UA',
    statusBarStyle: 'black-translucent',
  },
  // Next.js виводить стандартний mobile-web-app-capable; дублюємо Apple-варіант
  // для сумісності зі старішими версіями iOS Safari.
  other: {
    'apple-mobile-web-app-capable': 'yes',
  },
  icons: {
    icon: [
      { url: '/icons/icon-192x192.png', sizes: '192x192', type: 'image/png' },
      { url: '/icons/icon-512x512.png', sizes: '512x512', type: 'image/png' },
    ],
    apple: [{ url: '/icons/icon-192x192.png', sizes: '192x192', type: 'image/png' }],
  },
};

export const viewport: Viewport = {
  width: 'device-width',
  initialScale: 1,
  viewportFit: 'cover',
  themeColor: '#0f172a',
  colorScheme: 'light',
};

export default function RootLayout({ children }: { children: ReactNode }) {
  return (
    <html lang="uk" className="h-full antialiased">
      <body className="min-h-full overflow-hidden bg-slate-100 text-slate-900">{children}</body>
    </html>
  );
}
