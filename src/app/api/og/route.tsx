import { ImageResponse } from 'next/og';
import { getRoadPreview, type RoadPreview } from '@/services/roadPreviewService';
import { getRatingTier } from '@/types/road';

const OG_WIDTH = 1200;
const OG_HEIGHT = 630;

const COLORS = {
  background: '#0f172a',
  surface: '#1e293b',
  border: '#334155',
  text: '#f8fafc',
  muted: '#cbd5e1',
  subtle: '#94a3b8',
  accent: '#38bdf8',
  good: '#22c55e',
  fair: '#eab308',
  poor: '#ef4444',
} as const;

const CACHE_HEADERS = {
  'Cache-Control': 'public, max-age=300, s-maxage=3600, stale-while-revalidate=600',
};

function pluralizeChecks(count: number): string {
  const mod10 = count % 10;
  const mod100 = count % 100;
  if (mod10 === 1 && mod100 !== 11) return 'перевірка';
  if (mod10 >= 2 && mod10 <= 4 && (mod100 < 12 || mod100 > 14)) return 'перевірки';
  return 'перевірок';
}

interface BadgeStyle {
  backgroundColor: string;
  color: string;
  text: string;
}

function getRatingBadge(road: RoadPreview): BadgeStyle {
  const tier = getRatingTier(road.rating);
  const ratingText = road.rating.toFixed(1);

  if (tier === 'good') {
    return {
      backgroundColor: COLORS.good,
      color: '#052e16',
      text: `${ratingText} / 5.0 ⭐`,
    };
  }
  if (tier === 'fair') {
    return {
      backgroundColor: COLORS.fair,
      color: '#422006',
      text: `${ratingText} / 5.0 ⚠️`,
    };
  }
  return {
    backgroundColor: COLORS.poor,
    color: '#ffffff',
    text: `${ratingText} / 5.0 🚨 ЯМИ`,
  };
}

function BrandHeader() {
  return (
    <div
      style={{
        display: 'flex',
        alignItems: 'center',
        justifyContent: 'space-between',
        width: '100%',
      }}
    >
      <div style={{ display: 'flex', alignItems: 'center' }}>
        <div
          style={{
            display: 'flex',
            width: 18,
            height: 18,
            borderRadius: 999,
            backgroundColor: COLORS.accent,
            marginRight: 14,
          }}
        />
        <div style={{ display: 'flex', fontSize: 30, fontWeight: 700, color: COLORS.text }}>
          Vialy UA • Карта якості доріг
        </div>
      </div>
      <div style={{ display: 'flex', fontSize: 22, color: COLORS.subtle }}>Україна</div>
    </div>
  );
}

function RoadOgCard({ road }: { road: RoadPreview }) {
  const badge = getRatingBadge(road);

  return (
    <div
      style={{
        width: '100%',
        height: '100%',
        display: 'flex',
        flexDirection: 'column',
        justifyContent: 'space-between',
        backgroundColor: COLORS.background,
        padding: '58px 72px',
        color: COLORS.text,
      }}
    >
      <BrandHeader />

      <div
        style={{
          display: 'flex',
          flexDirection: 'column',
          alignItems: 'center',
          justifyContent: 'center',
          flex: 1,
          textAlign: 'center',
        }}
      >
        <div
          style={{
            display: 'flex',
            fontSize: 44,
            fontWeight: 800,
            color: '#e2e8f0',
            backgroundColor: COLORS.surface,
            border: `2px solid ${COLORS.border}`,
            borderRadius: 16,
            padding: '6px 24px',
          }}
        >
          {road.ref}
        </div>

        <div
          style={{
            display: 'flex',
            fontSize: 48,
            fontWeight: 700,
            lineHeight: 1.15,
            marginTop: 22,
            maxWidth: 1000,
            color: COLORS.text,
          }}
        >
          {road.name}
        </div>

        <div
          style={{
            display: 'flex',
            marginTop: 34,
            padding: '16px 42px',
            borderRadius: 999,
            backgroundColor: badge.backgroundColor,
            color: badge.color,
            fontSize: 54,
            fontWeight: 800,
          }}
        >
          {badge.text}
        </div>
      </div>

      <div
        style={{
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'space-between',
          width: '100%',
        }}
      >
        <div style={{ display: 'flex', fontSize: 26, color: COLORS.muted }}>
          {road.reportsCount} {pluralizeChecks(road.reportsCount)} водіями
        </div>
        <div style={{ display: 'flex', fontSize: 26, color: COLORS.subtle }}>
          Перевірити маршрут та камери на сайті
        </div>
      </div>
    </div>
  );
}

function DefaultOgCard() {
  return (
    <div
      style={{
        width: '100%',
        height: '100%',
        display: 'flex',
        flexDirection: 'column',
        justifyContent: 'space-between',
        backgroundColor: COLORS.background,
        padding: '58px 72px',
        color: COLORS.text,
      }}
    >
      <BrandHeader />

      <div
        style={{
          display: 'flex',
          flexDirection: 'column',
          alignItems: 'center',
          justifyContent: 'center',
          flex: 1,
          textAlign: 'center',
        }}
      >
        <div style={{ display: 'flex', fontSize: 76, fontWeight: 800, color: COLORS.text }}>
          Карта якості доріг України
        </div>
        <div
          style={{
            display: 'flex',
            fontSize: 32,
            color: COLORS.muted,
            marginTop: 24,
            maxWidth: 960,
            lineHeight: 1.35,
          }}
        >
          Оцінки водіїв • Камери автофіксації • Маршрути «Швидкий» і «Комфорт»
        </div>
      </div>

      <div
        style={{
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'space-between',
          width: '100%',
        }}
      >
        <div style={{ display: 'flex', fontSize: 26, color: COLORS.muted }}>
          Перевірте стан покриття перед поїздкою
        </div>
        <div style={{ display: 'flex', fontSize: 26, color: COLORS.subtle }}>
          Перевірити маршрут та камери на сайті
        </div>
      </div>
    </div>
  );
}

export async function GET(request: Request): Promise<Response> {
  const { searchParams } = new URL(request.url);
  const roadId = searchParams.get('road');

  try {
    const road = roadId ? await getRoadPreview(roadId) : null;

    return new ImageResponse(road ? <RoadOgCard road={road} /> : <DefaultOgCard />, {
      width: OG_WIDTH,
      height: OG_HEIGHT,
      headers: CACHE_HEADERS,
    });
  } catch (error) {
    console.error('Не вдалося згенерувати OpenGraph-зображення', error);
    return new Response('Не вдалося згенерувати зображення', { status: 500 });
  }
}
