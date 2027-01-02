/** Рівні трафіку для автоматичного шару заторів. */

export const TRAFFIC_LEVELS = ['free', 'slow', 'jam'] as const;

export type TrafficLevel = (typeof TRAFFIC_LEVELS)[number];

export const TRAFFIC_COLORS: Record<TrafficLevel, string> = {
  free: '#22c55e',
  slow: '#eab308',
  jam: '#ef4444',
};

export interface TrafficLevelMeta {
  emoji: string;
  label: string;
  description: string;
}

export const TRAFFIC_LEVEL_META: Record<TrafficLevel, TrafficLevelMeta> = {
  free: {
    emoji: '🟢',
    label: 'Вільно',
    description: 'Рух без затримок',
  },
  slow: {
    emoji: '🟡',
    label: 'Тягнучка',
    description: 'Повільний рух або невеликий затор',
  },
  jam: {
    emoji: '🔴',
    label: 'Затор',
    description: 'Щільний затор, рух майже стоїть',
  },
};

export function isTrafficLevel(value: unknown): value is TrafficLevel {
  return typeof value === 'string' && (TRAFFIC_LEVELS as readonly string[]).includes(value);
}
