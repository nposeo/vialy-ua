'use client';

import { useEffect } from 'react';
import type { FeatureCollection, Geometry } from 'geojson';

interface AlertsLayerProps {
  /** Чи увімкнений шар повітряних тривог. */
  enabled: boolean;
  /** GeoJSON областей України (properties.name — назва області). */
  onRegionsChange: (regions: FeatureCollection<Geometry, { name?: string }> | null) => void;
  /** Назви областей, де зараз активна повітряна тривога. */
  onActiveRegionsChange: (regions: string[]) => void;
}

const ALERTS_POLL_INTERVAL_MS = 30_000;

/**
 * Завантажувач шару повітряних тривог: ліниво підтягує GeoJSON областей
 * та періодично оновлює перелік активних регіонів із серверного проксі /api/alerts.
 * Сама відмальовка виконується в MapCanvas поверх базової карти.
 */
export default function AlertsLayer({
  enabled,
  onRegionsChange,
  onActiveRegionsChange,
}: AlertsLayerProps) {
  useEffect(() => {
    if (!enabled) return;

    let active = true;
    let regionsLoaded = false;

    const loadRegions = () => {
      if (regionsLoaded) return;
      regionsLoaded = true;
      fetch('/ua_oblasts.geojson')
        .then((response) => (response.ok ? response.json() : null))
        .then((payload: unknown) => {
          if (!active || !payload || typeof payload !== 'object') return;
          const candidate = payload as { type?: unknown; features?: unknown };
          if (candidate.type === 'FeatureCollection' && Array.isArray(candidate.features)) {
            onRegionsChange(payload as FeatureCollection<Geometry, { name?: string }>);
          }
        })
        .catch(() => {
          regionsLoaded = false;
        });
    };

    const refreshAlerts = () => {
      fetch('/api/alerts', { cache: 'no-store' })
        .then((response) => (response.ok ? response.json() : null))
        .then((payload: unknown) => {
          if (!active || !payload || typeof payload !== 'object') return;
          const regions = (payload as { activeRegions?: unknown }).activeRegions;
          if (Array.isArray(regions)) {
            onActiveRegionsChange(
              regions.filter((item): item is string => typeof item === 'string'),
            );
          }
        })
        .catch(() => {
          // Тривоги — додатковий шар: без мережі карта працює як звичайно.
        });
    };

    loadRegions();
    refreshAlerts();
    const timer = window.setInterval(refreshAlerts, ALERTS_POLL_INTERVAL_MS);

    return () => {
      active = false;
      window.clearInterval(timer);
    };
  }, [enabled, onRegionsChange, onActiveRegionsChange]);

  return null;
}
