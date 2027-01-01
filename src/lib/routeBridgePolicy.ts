/**
 * Політика обходу перекритих мостів у маршрутизації.
 * Чисті функції без залежностей від React/браузера — легко тестуються в Node.
 */
import { point, pointToLineDistance } from '@turf/turf';
import type { Feature, LineString } from 'geojson';
import type { Bridge } from '@/types/bridge';
import type { RouteClosedBridge } from '@/types/road';

/** Радіус (км), у межах якого перекритий міст вважається таким, що на маршруті (120 м). */
export const BRIDGE_MATCH_RADIUS_KM = 0.12;
/** Штраф до часу маршруту, що проходить через перекритий міст (10 годин). */
export const CLOSED_BRIDGE_DURATION_PENALTY_SECONDS = 10 * 60 * 60;

/** Міст перекритий, якщо закритий хоча б один напрямок руху. */
export function isClosedBridge(bridge: Bridge): boolean {
  return bridge.rightBank === 'closed' || bridge.leftBank === 'closed';
}

/**
 * Знаходить перекриті мости в радіусі 120 м від лінії маршруту.
 * Точна відстань перевіряється через @turf/turf `pointToLineDistance`.
 */
export function findClosedBridgesOnRoute(
  routeLine: Feature<LineString>,
  bridges: readonly Bridge[],
): RouteClosedBridge[] {
  if (bridges.length === 0) return [];

  const matches: RouteClosedBridge[] = [];
  for (const bridge of bridges) {
    if (!isClosedBridge(bridge)) continue;
    const bridgePoint = point([bridge.lng, bridge.lat]);
    const distanceKm = pointToLineDistance(bridgePoint, routeLine, { units: 'kilometers' });
    if (distanceKm <= BRIDGE_MATCH_RADIUS_KM) {
      matches.push({ id: bridge.id, name: bridge.name });
    }
  }
  return matches;
}

/**
 * Знаходить мости, закриті для пішоходів, у радіусі 120 м від лінії пішого маршруту.
 */
export function findClosedPedestrianBridgesOnRoute(
  routeLine: Feature<LineString>,
  bridges: readonly Bridge[],
): RouteClosedBridge[] {
  if (bridges.length === 0) return [];

  const matches: RouteClosedBridge[] = [];
  for (const bridge of bridges) {
    if (bridge.pedestrian !== 'closed') continue;
    const bridgePoint = point([bridge.lng, bridge.lat]);
    const distanceKm = pointToLineDistance(bridgePoint, routeLine, { units: 'kilometers' });
    if (distanceKm <= BRIDGE_MATCH_RADIUS_KM) {
      matches.push({ id: bridge.id, name: bridge.name });
    }
  }
  return matches;
}

/** Додатковий час (секунди) для маршруту, що проходить через перекритий міст. */
export function getRouteDurationPenaltySeconds(
  closedBridges: readonly RouteClosedBridge[],
): number {
  return closedBridges.length > 0 ? CLOSED_BRIDGE_DURATION_PENALTY_SECONDS : 0;
}

function toRadians(value: number): number {
  return (value * Math.PI) / 180;
}

function haversineKm(a: { lat: number; lng: number }, b: { lat: number; lng: number }): number {
  const dLat = toRadians(b.lat - a.lat);
  const dLng = toRadians(b.lng - a.lng);
  const lat1 = toRadians(a.lat);
  const lat2 = toRadians(b.lat);
  const sinLat = Math.sin(dLat / 2);
  const sinLng = Math.sin(dLng / 2);
  const h = sinLat * sinLat + Math.cos(lat1) * Math.cos(lat2) * sinLng * sinLng;
  return 2 * 6371.0088 * Math.asin(Math.min(1, Math.sqrt(h)));
}

/** Найближчий відкритий міст у тому ж місті, що й закритий міст. */
export function findNearestOpenBridge(
  closedBridge: Bridge,
  bridges: readonly Bridge[],
): Bridge | null {
  let nearest: Bridge | null = null;
  let nearestKm = Infinity;

  for (const candidate of bridges) {
    if (candidate.city !== closedBridge.city) continue;
    if (isClosedBridge(candidate)) continue;
    const distanceKm = haversineKm(closedBridge, candidate);
    if (distanceKm < nearestKm) {
      nearest = candidate;
      nearestKm = distanceKm;
    }
  }

  return nearest;
}

/**
 * Якщо всі базові альтернативи проходять через перекритий міст,
 * повертає найближчий відкритий міст у тому ж місті для повторного запиту OSRM.
 * Якщо хоча б одна альтернатива йде в обхід — об’їзд через waypoint не потрібен.
 */
export function findDetourBridgeForClosedRoutes(
  closedBridgesPerRoute: readonly (readonly RouteClosedBridge[])[],
  bridges: readonly Bridge[],
): Bridge | null {
  if (closedBridgesPerRoute.length === 0) return null;
  if (!closedBridgesPerRoute.every((closedBridges) => closedBridges.length > 0)) return null;

  const closedIds = new Set<string>();
  for (const closedBridges of closedBridgesPerRoute) {
    for (const closedBridge of closedBridges) closedIds.add(closedBridge.id);
  }

  for (const closedId of closedIds) {
    const closedBridge = bridges.find((bridge) => bridge.id === closedId);
    if (!closedBridge || !isClosedBridge(closedBridge)) continue;
    const openBridge = findNearestOpenBridge(closedBridge, bridges);
    if (openBridge) return openBridge;
  }

  return null;
}
