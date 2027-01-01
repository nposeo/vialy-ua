/** Типи та довідкові дані для моніторингу статусу мостів (етап 17). */

export const BRIDGE_CITIES = ['kyiv', 'dnipro', 'zaporizhzhia'] as const;
export type BridgeCity = (typeof BRIDGE_CITIES)[number];

export const BRIDGE_CITY_LABELS: Record<BridgeCity, string> = {
  kyiv: 'Київ',
  dnipro: 'Дніпро',
  zaporizhzhia: 'Запоріжжя',
};

/** Статус індикатора мосту. `none` означає, що індикатор не застосовується. */
export const BRIDGE_STATUSES = ['open', 'restricted', 'closed'] as const;
export type BridgeStatus = (typeof BRIDGE_STATUSES)[number];
export type BridgeSeverity = BridgeStatus;
export type BridgeIndicatorStatus = BridgeStatus | 'none';

export const BRIDGE_INDICATORS = [
  'right_bank',
  'left_bank',
  'public_transport',
  'metro',
  'pedestrian',
] as const;
export type BridgeIndicatorKey = (typeof BRIDGE_INDICATORS)[number];

export interface Bridge {
  id: string;
  city: BridgeCity;
  name: string;
  lat: number;
  lng: number;
  /** Статус руху на правий берег. */
  rightBank: BridgeStatus;
  /** Статус руху на лівий берег. */
  leftBank: BridgeStatus;
  /** Громадський транспорт: автобуси, тролейбуси, трамваї. */
  publicTransport: BridgeStatus;
  /** Метро; `none` — міст не має метро. */
  metro: BridgeIndicatorStatus;
  /** Піший прохід; `none` — пішого проходу немає. */
  pedestrian: BridgeIndicatorStatus;
  comment: string | null;
  updatedAt: string;
  sourceName: string | null;
}

export interface BridgeStatusOption {
  value: BridgeIndicatorStatus;
  emoji: string;
  label: string;
  /** Короткий опис для адмін-панелі / aria-label. */
  adminLabel: string;
}

export interface BridgeIndicatorMeta {
  key: BridgeIndicatorKey;
  icon: string;
  label: string;
  /** Поле об'єкта Bridge, що зберігає статус індикатора. */
  field: 'rightBank' | 'leftBank' | 'publicTransport' | 'metro' | 'pedestrian';
  /** Чи може індикатор мати статус `none` (не застосовується). */
  allowsNone: boolean;
  options: readonly BridgeStatusOption[];
}

const MOTOR_OPTIONS: readonly BridgeStatusOption[] = [
  { value: 'open', emoji: '🟢', label: 'Відчинено', adminLabel: 'Відчинено' },
  { value: 'restricted', emoji: '🟡', label: 'Обмежено', adminLabel: 'Обмежено' },
  { value: 'closed', emoji: '🔴', label: 'Зачинено', adminLabel: 'Зачинено' },
];

const TRANSIT_OPTIONS: readonly BridgeStatusOption[] = [
  { value: 'open', emoji: '🟢', label: 'Курсує', adminLabel: 'Курсує' },
  { value: 'restricted', emoji: '🟡', label: 'Обмежено', adminLabel: 'Обмежено' },
  { value: 'closed', emoji: '🔴', label: 'Не курсує', adminLabel: 'Не курсує' },
];

const NONE_OPTION: BridgeStatusOption = {
  value: 'none',
  emoji: '⚪',
  label: 'Немає',
  adminLabel: 'Не застосовується',
};

export const BRIDGE_INDICATOR_META: Record<BridgeIndicatorKey, BridgeIndicatorMeta> = {
  right_bank: {
    key: 'right_bank',
    icon: '➡️',
    label: 'На правий берег',
    field: 'rightBank',
    allowsNone: false,
    options: MOTOR_OPTIONS,
  },
  left_bank: {
    key: 'left_bank',
    icon: '⬅️',
    label: 'На лівий берег',
    field: 'leftBank',
    allowsNone: false,
    options: MOTOR_OPTIONS,
  },
  public_transport: {
    key: 'public_transport',
    icon: '🚌',
    label: 'Громадський транспорт',
    field: 'publicTransport',
    allowsNone: false,
    options: TRANSIT_OPTIONS,
  },
  metro: {
    key: 'metro',
    icon: '🚇',
    label: 'Метро',
    field: 'metro',
    allowsNone: true,
    options: [...TRANSIT_OPTIONS, NONE_OPTION],
  },
  pedestrian: {
    key: 'pedestrian',
    icon: '🚶',
    label: 'Піший прохід',
    field: 'pedestrian',
    allowsNone: true,
    options: [...MOTOR_OPTIONS, NONE_OPTION],
  },
};

/** Порядок індикаторів для відображення в картці мосту та модалці. */
export const BRIDGE_INDICATOR_ORDER: readonly BridgeIndicatorKey[] = [
  'right_bank',
  'left_bank',
  'public_transport',
  'metro',
  'pedestrian',
];

export function isBridgeCity(value: unknown): value is BridgeCity {
  return typeof value === 'string' && (BRIDGE_CITIES as readonly string[]).includes(value);
}

export function isBridgeStatus(value: unknown): value is BridgeStatus {
  return typeof value === 'string' && (BRIDGE_STATUSES as readonly string[]).includes(value);
}

export function isBridgeIndicatorKey(value: unknown): value is BridgeIndicatorKey {
  return (
    typeof value === 'string' &&
    (BRIDGE_INDICATORS as readonly string[]).includes(value)
  );
}

export function isBridgeIndicatorStatus(value: unknown): value is BridgeIndicatorStatus {
  return value === 'none' || isBridgeStatus(value);
}

export function getBridgeIndicatorValue(
  bridge: Bridge,
  key: BridgeIndicatorKey,
): BridgeIndicatorStatus {
  const field = BRIDGE_INDICATOR_META[key].field;
  return bridge[field];
}

export function getBridgeStatusOption(
  key: BridgeIndicatorKey,
  status: BridgeIndicatorStatus,
): BridgeStatusOption {
  const meta = BRIDGE_INDICATOR_META[key];
  return meta.options.find((option) => option.value === status) ?? meta.options[0];
}

export function getBridgeStatusEmoji(
  key: BridgeIndicatorKey,
  status: BridgeIndicatorStatus,
): string {
  if (status === 'open') return '🟢';
  if (status === 'restricted') return '🟡';
  if (status === 'closed') return '🔴';
  return '⚪';
}

export function getBridgeStatusLabel(
  key: BridgeIndicatorKey,
  status: BridgeIndicatorStatus,
): string {
  return getBridgeStatusOption(key, status).label;
}

/** Міст вважається перекритим, якщо хоча б один напрямок руху закрито. */
export function isBridgeClosed(bridge: Bridge): boolean {
  return bridge.rightBank === 'closed' || bridge.leftBank === 'closed';
}

/** Загальна «важкість» стану мосту для кольору маркера та бейджа. */
export function getBridgeSeverity(bridge: Bridge): BridgeSeverity {
  if (isBridgeClosed(bridge)) return 'closed';
  const values: BridgeIndicatorStatus[] = [
    bridge.rightBank,
    bridge.leftBank,
    bridge.publicTransport,
    bridge.metro,
    bridge.pedestrian,
  ];
  if (values.some((value) => value === 'restricted' || value === 'closed')) {
    return 'restricted';
  }
  return 'open';
}

export function getBridgeSeverityLabel(severity: BridgeStatus): string {
  if (severity === 'closed') return 'Зачинено';
  if (severity === 'restricted') return 'Обмежено';
  return 'Відкрито';
}

export function countClosedBridges(bridges: readonly Bridge[]): number {
  return bridges.filter(isBridgeClosed).length;
}

/**
 * Червоне попередження в картці маршруту, якщо маршрут проходить через
 * перекритий міст. Повертає null, якщо перекритих мостів немає.
 */
export function formatClosedBridgesRouteWarning(
  closedBridges: readonly { id: string; name: string }[],
): string | null {
  if (closedBridges.length === 0) return null;
  const names = Array.from(new Set(closedBridges.map((bridge) => bridge.name)));
  return `🚨 Увага! Маршрут проходить через перекритий міст (${names.join(', ')}). Оберіть інший переїзд!`;
}

/** Червоне попередження для пішого маршруту, якщо міст закритий для пішоходів. */
export function formatClosedPedestrianBridgesRouteWarning(
  closedBridges: readonly { id: string; name: string }[],
): string | null {
  if (closedBridges.length === 0) return null;
  const names = Array.from(new Set(closedBridges.map((bridge) => bridge.name)));
  return `🚨 Піший прохід через міст (${names.join(', ')}) зараз зачинено!`;
}

/** Коротка розшифровка стану індикатора мосту для вспливаючої підказки. */
export function getBridgeIndicatorTooltip(
  key: BridgeIndicatorKey,
  status: BridgeIndicatorStatus,
): string {
  switch (key) {
    case 'right_bank':
      if (status === 'open') return '➡️ Проїзд з лівого на правий берег дозволено';
      if (status === 'restricted') return '⚠️ Проїзд на правий берег обмежено';
      return '🚫 Проїзд з лівого на правий берег заборонено';
    case 'left_bank':
      if (status === 'open') return '⬅️ Проїзд з правого на лівий берег дозволено';
      if (status === 'restricted') return '⚠️ Проїзд на лівий берег обмежено';
      return '🚫 Проїзд з правого на лівий берег заборонено';
    case 'public_transport':
      if (status === 'open') return '🚌 Рух громадського транспорту дозволено';
      if (status === 'restricted') return '⚠️ Рух громадського транспорту обмежено';
      return '🚫 Громадський транспорт не курсує';
    case 'metro':
      if (status === 'open') return '🚇 Метро працює';
      if (status === 'closed') return '🚫 Метро через міст не курсує';
      if (status === 'restricted') return '⚠️ Рух метро обмежено';
      return 'ℹ️ На цьому мосту немає лінії метро';
    case 'pedestrian':
      if (status === 'open') return '🚶 Піший прохід дозволено';
      if (status === 'restricted') return '⚠️ Піший прохід обмежено';
      return '🚫 Піший прохід заборонено';
  }
}
