import type { Metadata, Viewport } from 'next';
import type { ReactNode } from 'react';
import { SpeedInsights } from '@vercel/speed-insights/next';
import 'maplibre-gl/dist/maplibre-gl.css';
import './globals.css';

export const metadata: Metadata = {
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
      <body className="min-h-full overflow-hidden bg-slate-100 text-slate-900">
        {children}
        <SpeedInsights />
      </body>
    </html>
  );
}
