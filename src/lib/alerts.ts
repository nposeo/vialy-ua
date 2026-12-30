/** Карта повітряних тривог: чисті хелпери для парсингу відкритого API. */

export const ALERTS_UPSTREAM_URL = 'https://ubilling.net.ua/aerialalerts/';
export const ALERTS_CACHE_TTL_SECONDS = 30;

export interface RegionAlertState {
  active: boolean;
  changedAt: string | null;
}

export interface AlertsSnapshot {
  source: string;
  updatedAt: string;
  activeRegions: string[];
  regions: Record<string, RegionAlertState>;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value);
}

/**
 * Перетворює відповідь ubilling.net.ua/aerialalerts/ у компактний знімок:
 * `states[region].alertnow` → активні регіони та їхній час зміни.
 */
export function parseUbillingAlerts(payload: unknown): AlertsSnapshot {
  const root = isRecord(payload) ? payload : {};
  const states = isRecord(root.states) ? root.states : {};
  const regions: Record<string, RegionAlertState> = {};
  const activeRegions: string[] = [];

  for (const [rawName, rawState] of Object.entries(states)) {
    const name = rawName.trim();
    if (!name) continue;
    const state = isRecord(rawState) ? rawState : {};
    const active = state.alertnow === true;
    const changed = typeof state.changed === 'string' && state.changed.trim() ? state.changed.trim() : null;
    regions[name] = { active, changedAt: changed };
    if (active) activeRegions.push(name);
  }

  return {
    source: typeof root.source === 'string' && root.source.trim() ? root.source.trim() : 'ubilling.net.ua',
    updatedAt:
      typeof root.cachedat === 'string' && root.cachedat.trim()
        ? root.cachedat.trim()
        : new Date().toISOString(),
    activeRegions,
    regions,
  };
}
