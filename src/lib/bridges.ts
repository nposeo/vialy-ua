import type {
  Bridge,
  BridgeCity,
  BridgeIndicatorKey,
  BridgeIndicatorStatus,
  BridgeStatus,
} from '@/types/bridge';

const BRIDGE_CITY_LABELS: Record<BridgeCity, string> = {
  kyiv: 'Київ',
  dnipro: 'Дніпро',
  zaporizhzhia: 'Запоріжжя',
};

const BRIDGE_INDICATOR_KEYS: readonly BridgeIndicatorKey[] = [
  'right_bank',
  'left_bank',
  'public_transport',
  'metro',
  'pedestrian',
];

function isBridgeCityLocal(value: unknown): value is BridgeCity {
  return value === 'kyiv' || value === 'dnipro' || value === 'zaporizhzhia';
}

function isBridgeIndicatorKeyLocal(value: unknown): value is BridgeIndicatorKey {
  return (
    typeof value === 'string' &&
    (BRIDGE_INDICATOR_KEYS as readonly string[]).includes(value)
  );
}

function isBridgeStatusLocal(value: unknown): value is BridgeStatus {
  return value === 'open' || value === 'restricted' || value === 'closed';
}

function isBridgeIndicatorStatusLocal(value: unknown): value is BridgeIndicatorStatus {
  return value === 'none' || isBridgeStatusLocal(value);
}

export const MOSTYKYIV_SOURCE_NAME = 'Мости Києва (@mostykyiv)';
export const ADMIN_BRIDGE_SOURCE_NAME = 'Адмін-панель';
export const DRIVER_BRIDGE_SOURCE_NAME = 'Повідомлення водіїв';

export const MAX_BRIDGE_COMMENT_LENGTH = 200;

/** Відповідність індикатора до колонки таблиці public.bridges. */
export const BRIDGE_INDICATOR_COLUMNS: Record<BridgeIndicatorKey, string> = {
  right_bank: 'right_bank',
  left_bank: 'left_bank',
  public_transport: 'public_transport',
  metro: 'metro',
  pedestrian: 'pedestrian',
};

/**
 * Довідник мостів для початкового наповнення таблиці bridges.
 * Координати — середини мостових переходів (для перевірки маршруту в радіусі 100 м).
 */
export const BRIDGE_CATALOG: readonly Bridge[] = [
  {
    id: 'kyiv-pivnichnyi',
    city: 'kyiv',
    name: 'Північний міст',
    lat: 50.49068,
    lng: 30.53591,
    rightBank: 'open',
    leftBank: 'open',
    publicTransport: 'open',
    metro: 'none',
    pedestrian: 'open',
    comment: null,
    updatedAt: '',
    sourceName: null,
  },
  {
    id: 'kyiv-podilskyi',
    city: 'kyiv',
    name: 'Подільсько-Воскресенський мостовий перехід',
    lat: 50.47287,
    lng: 30.53473,
    rightBank: 'open',
    leftBank: 'open',
    publicTransport: 'open',
    metro: 'none',
    pedestrian: 'open',
    comment: null,
    updatedAt: '',
    sourceName: null,
  },
  {
    id: 'kyiv-metro',
    city: 'kyiv',
    name: 'Міст Метро',
    lat: 50.44284,
    lng: 30.56573,
    rightBank: 'open',
    leftBank: 'open',
    publicTransport: 'open',
    metro: 'open',
    pedestrian: 'none',
    comment: null,
    updatedAt: '',
    sourceName: null,
  },
  {
    id: 'kyiv-paton',
    city: 'kyiv',
    name: 'Міст Патона',
    lat: 50.42728,
    lng: 30.58203,
    rightBank: 'open',
    leftBank: 'open',
    publicTransport: 'open',
    metro: 'none',
    pedestrian: 'open',
    comment: null,
    updatedAt: '',
    sourceName: null,
  },
  {
    id: 'kyiv-darnytskyi',
    city: 'kyiv',
    name: 'Дарницький міст',
    lat: 50.4158,
    lng: 30.58577,
    rightBank: 'open',
    leftBank: 'open',
    publicTransport: 'open',
    metro: 'none',
    pedestrian: 'open',
    comment: null,
    updatedAt: '',
    sourceName: null,
  },
  {
    id: 'kyiv-pivdennyi',
    city: 'kyiv',
    name: 'Південний міст',
    lat: 50.39503,
    lng: 30.58694,
    rightBank: 'open',
    leftBank: 'open',
    publicTransport: 'open',
    metro: 'open',
    pedestrian: 'open',
    comment: null,
    updatedAt: '',
    sourceName: null,
  },
  {
    id: 'dnipro-tsentralnyi',
    city: 'dnipro',
    name: 'Центральний міст',
    lat: 48.47605,
    lng: 35.05596,
    rightBank: 'open',
    leftBank: 'open',
    publicTransport: 'open',
    metro: 'none',
    pedestrian: 'open',
    comment: null,
    updatedAt: '',
    sourceName: null,
  },
  {
    id: 'dnipro-amurskyi',
    city: 'dnipro',
    name: 'Амурський міст (Старий)',
    lat: 48.48674,
    lng: 35.02756,
    rightBank: 'open',
    leftBank: 'open',
    publicTransport: 'open',
    metro: 'none',
    pedestrian: 'open',
    comment: null,
    updatedAt: '',
    sourceName: null,
  },
  {
    id: 'dnipro-merefo-khersonskyi',
    city: 'dnipro',
    name: 'Мерефо-Херсонський міст',
    lat: 48.46625,
    lng: 35.08266,
    rightBank: 'open',
    leftBank: 'open',
    publicTransport: 'open',
    metro: 'none',
    pedestrian: 'open',
    comment: null,
    updatedAt: '',
    sourceName: null,
  },
  {
    id: 'dnipro-kaydatskyi',
    city: 'dnipro',
    name: 'Кайдацький міст',
    lat: 48.49854,
    lng: 34.96795,
    rightBank: 'open',
    leftBank: 'open',
    publicTransport: 'open',
    metro: 'none',
    pedestrian: 'open',
    comment: null,
    updatedAt: '',
    sourceName: null,
  },
  {
    id: 'dnipro-pivdennyi',
    city: 'dnipro',
    name: 'Південний міст',
    lat: 48.41031,
    lng: 35.09595,
    rightBank: 'open',
    leftBank: 'open',
    publicTransport: 'open',
    metro: 'none',
    pedestrian: 'open',
    comment: null,
    updatedAt: '',
    sourceName: null,
  },
  {
    id: 'dnipro-ust-samarskyi',
    city: 'dnipro',
    name: 'Усть-Самарський міст',
    lat: 48.45114,
    lng: 35.12418,
    rightBank: 'open',
    leftBank: 'open',
    publicTransport: 'open',
    metro: 'none',
    pedestrian: 'open',
    comment: null,
    updatedAt: '',
    sourceName: null,
  },
];

export interface BridgeRow {
  id?: unknown;
  city?: unknown;
  name?: unknown;
  lat?: unknown;
  lng?: unknown;
  right_bank?: unknown;
  left_bank?: unknown;
  public_transport?: unknown;
  metro?: unknown;
  pedestrian?: unknown;
  comment?: unknown;
  updated_at?: unknown;
  source_name?: unknown;
  rightBank?: unknown;
  leftBank?: unknown;
  publicTransport?: unknown;
  updatedAt?: unknown;
  sourceName?: unknown;
}

function pick(row: BridgeRow, snake: keyof BridgeRow, camel?: keyof BridgeRow): unknown {
  if (row[snake] !== undefined) return row[snake];
  return camel ? row[camel] : undefined;
}

function normalizeBridgeStatus(value: unknown, fallback: BridgeStatus): BridgeStatus {
  return isBridgeStatusLocal(value) ? value : fallback;
}

function normalizeOptionalStatus(
  value: unknown,
  fallback: BridgeIndicatorStatus,
): BridgeIndicatorStatus {
  return isBridgeIndicatorStatusLocal(value) ? value : fallback;
}

/** Перетворює рядок таблиці bridges у клієнтську модель Bridge. */
export function mapBridgeRow(row: BridgeRow | null | undefined): Bridge | null {
  if (!row || typeof row !== 'object') return null;

  const id = typeof row.id === 'string' ? row.id.trim() : '';
  const name = typeof row.name === 'string' ? row.name.trim() : '';
  if (!id || !name) return null;
  if (!isBridgeCityLocal(row.city)) return null;

  const lat = Number(row.lat);
  const lng = Number(row.lng);
  if (!Number.isFinite(lat) || !Number.isFinite(lng)) return null;

  const commentValue = pick(row, 'comment');
  const comment =
    typeof commentValue === 'string' && commentValue.trim()
      ? commentValue.trim().slice(0, MAX_BRIDGE_COMMENT_LENGTH)
      : null;

  const updatedAtValue = pick(row, 'updated_at', 'updatedAt');
  const sourceValue = pick(row, 'source_name', 'sourceName');
  const city = row.city as BridgeCity;

  return {
    id,
    city,
    name,
    lat,
    lng,
    rightBank: normalizeBridgeStatus(pick(row, 'right_bank', 'rightBank'), 'open'),
    leftBank: normalizeBridgeStatus(pick(row, 'left_bank', 'leftBank'), 'open'),
    publicTransport: normalizeBridgeStatus(
      pick(row, 'public_transport', 'publicTransport'),
      'open',
    ),
    metro: normalizeOptionalStatus(pick(row, 'metro'), 'none'),
    pedestrian: normalizeOptionalStatus(pick(row, 'pedestrian'), 'open'),
    comment,
    updatedAt: typeof updatedAtValue === 'string' ? updatedAtValue : '',
    sourceName:
      typeof sourceValue === 'string' && sourceValue.trim() ? sourceValue.trim() : null,
  };
}

/** Серіалізує Bridge у рядок для upsert у таблицю bridges. */
export function toBridgeRow(bridge: Bridge): Record<string, unknown> {
  return {
    id: bridge.id,
    city: bridge.city,
    name: bridge.name,
    lat: bridge.lat,
    lng: bridge.lng,
    right_bank: bridge.rightBank,
    left_bank: bridge.leftBank,
    public_transport: bridge.publicTransport,
    metro: bridge.metro,
    pedestrian: bridge.pedestrian,
    comment: bridge.comment,
    updated_at: bridge.updatedAt,
    source_name: bridge.sourceName,
  };
}

export function getBridgeCatalogEntry(id: string): Bridge | null {
  return BRIDGE_CATALOG.find((bridge) => bridge.id === id) ?? null;
}

export interface ParsedBridgeUpdate {
  bridgeId: string;
  city: BridgeCity;
  rightBank?: BridgeStatus;
  leftBank?: BridgeStatus;
  publicTransport?: BridgeStatus;
  metro?: BridgeIndicatorStatus;
  pedestrian?: BridgeIndicatorStatus;
  comment?: string | null;
}

const KYIV_BRIDGE_ALIASES: ReadonlyArray<{ id: string; pattern: RegExp }> = [
  { id: 'kyiv-pivnichnyi', pattern: /^північн/i },
  { id: 'kyiv-podilskyi', pattern: /^подільськ/i },
  { id: 'kyiv-metro', pattern: /^метро(?![а-яіїєґa-z])/i },
  { id: 'kyiv-paton', pattern: /^патона(?![а-яіїєґa-z])/i },
  { id: 'kyiv-darnytskyi', pattern: /^дарницьк/i },
  { id: 'kyiv-pivdennyi', pattern: /^південн/i },
];

function detectKyivBridgeId(line: string): string | null {
  const full = line.trim();
  if (!full) return null;

  // Заголовок блоку мосту завжди має кольоровий кружечок статусу або починається з «Міст …».
  const hasStatusCircle = /[🟢🟡🔴]/u.test(full);
  const withoutLeading = full.replace(/^[^\p{L}\p{N}]+/u, '').trim();
  const startsWithMist = /^міст\s+/i.test(withoutLeading);
  if (!hasStatusCircle && !startsWithMist) return null;

  const normalized = withoutLeading.replace(/^міст\s+/i, '').trim();
  for (const alias of KYIV_BRIDGE_ALIASES) {
    if (alias.pattern.test(normalized)) return alias.id;
  }
  return null;
}

function statusFromHeader(header: string): BridgeStatus | undefined {
  if (header.includes('🔴')) return 'closed';
  if (header.includes('🟡')) return 'restricted';
  if (header.includes('🟢')) return 'open';

  const lower = header.toLowerCase();
  if (/зачин|закрит|перекрит/.test(lower)) return 'closed';
  if (/обмеж|частков/.test(lower)) return 'restricted';
  if (/відчин|відкрит/.test(lower)) return 'open';
  return undefined;
}

function statusFromText(text: string): BridgeStatus | undefined {
  const lower = text.toLowerCase();
  if (/не\s+курсує|не\s+працює|зупинен|призупинен|зачин|закрит|перекрит/.test(lower)) {
    return 'closed';
  }
  if (/обмеж|частков/.test(lower)) return 'restricted';
  if (/курсує|працює|відчин|відкрит/.test(lower)) return 'open';
  return undefined;
}

interface BridgeBlock {
  bridgeId: string;
  lines: string[];
}

function parseBridgeBlock(block: BridgeBlock): ParsedBridgeUpdate {
  const update: ParsedBridgeUpdate = {
    bridgeId: block.bridgeId,
    city: 'kyiv',
  };
  const header = block.lines[0] ?? '';
  const headerLower = header.toLowerCase();

  const mentionsDirection = (value: string) => ({
    right: /правий\s+берег|на\s+правий|правий\s+бік/.test(value),
    left: /лівий\s+берег|на\s+лівий|лівий\s+бік/.test(value),
  });

  const baseStatus = statusFromHeader(header);
  const headerDirection = mentionsDirection(headerLower);
  const headerHasDirection = headerDirection.right || headerDirection.left;
  if (baseStatus) {
    if (headerDirection.right && !headerDirection.left) {
      update.rightBank = baseStatus;
    } else if (headerDirection.left && !headerDirection.right) {
      update.leftBank = baseStatus;
    }
  }

  const reasons: string[] = [];
  let explicitPublicTransport = false;
  let hasDirectionLines = false;

  for (const rawLine of block.lines) {
    const line = rawLine.trim();
    if (!line) continue;
    const lower = line.toLowerCase();

    const reasonMatch = line.match(/^причина\s*[:\-–—]\s*(.+)$/i);
    if (reasonMatch && reasonMatch[1].trim()) {
      reasons.push(`Причина: ${reasonMatch[1].trim()}`);
    }

    const lineStatus = statusFromText(line);
    const mentionsMetro = lower.includes('метро');
    const mentionsTransport =
      /(громадськ\w*\s+транспорт|транспорт|автобус|тролейбус|трамвай|маршрутк)/.test(
        lower,
      );
    const mentionsPedestrian = /(пішохід|піший|пішох)/.test(lower);
    const lineDirection = mentionsDirection(lower);

    if (
      lineStatus &&
      (lineDirection.right || lineDirection.left) &&
      !mentionsMetro &&
      !mentionsTransport &&
      !mentionsPedestrian
    ) {
      hasDirectionLines = true;
      if (lineDirection.right) update.rightBank = lineStatus;
      if (lineDirection.left) update.leftBank = lineStatus;
      continue;
    }

    if (mentionsMetro && lineStatus) {
      update.metro = lineStatus;
    }
    if (mentionsTransport && !mentionsMetro && lineStatus) {
      update.publicTransport = lineStatus;
      explicitPublicTransport = true;
    }
    if (mentionsPedestrian && lineStatus) {
      update.pedestrian = lineStatus;
    }
  }

  // Якщо в блоці немає напрямкових рядків (правий/лівий берег), загальний
  // статус із заголовка застосовується до обох напрямків.
  if (baseStatus && !headerHasDirection && !hasDirectionLines) {
    update.rightBank = baseStatus;
    update.leftBank = baseStatus;
  }

  // Загальний статус мосту поширюємо на транспорт, якщо в повідомленні немає
  // окремого рядка про громадський транспорт.
  if (!explicitPublicTransport && (baseStatus === 'open' || baseStatus === 'closed')) {
    update.publicTransport = baseStatus;
  }

  if (reasons.length > 0) {
    update.comment = reasons.join('; ');
  }

  return update;
}

/** Парсить текст одного повідомлення @mostykyiv у часткові оновлення мостів. */
export function parseMostykyivText(text: string): ParsedBridgeUpdate[] {
  if (typeof text !== 'string' || !text.trim()) return [];

  const lines = text.replace(/\r\n?/g, '\n').split('\n');
  const blocks: BridgeBlock[] = [];
  let current: BridgeBlock | null = null;

  for (const rawLine of lines) {
    const line = rawLine.trim();
    const bridgeId = detectKyivBridgeId(line);
    if (bridgeId) {
      if (current) blocks.push(current);
      current = { bridgeId, lines: [line] };
    } else if (current) {
      current.lines.push(line);
    }
  }
  if (current) blocks.push(current);

  const merged = new Map<string, ParsedBridgeUpdate>();
  for (const block of blocks) {
    const parsed = parseBridgeBlock(block);
    const previous = merged.get(parsed.bridgeId);
    if (!previous) {
      merged.set(parsed.bridgeId, parsed);
      continue;
    }
    merged.set(parsed.bridgeId, {
      ...previous,
      ...Object.fromEntries(
        Object.entries(parsed).filter(([, value]) => value !== undefined),
      ),
    });
  }

  return Array.from(merged.values());
}

function decodeHtmlEntities(value: string): string {
  return value
    .replace(/&#x([0-9a-f]+);/gi, (_, hex: string) => {
      const code = Number.parseInt(hex, 16);
      return Number.isFinite(code) ? String.fromCodePoint(code) : '';
    })
    .replace(/&#(\d+);/g, (_, dec: string) => {
      const code = Number.parseInt(dec, 10);
      return Number.isFinite(code) ? String.fromCodePoint(code) : '';
    })
    .replace(/&nbsp;/gi, ' ')
    .replace(/&quot;/gi, '"')
    .replace(/&#39;|&apos;/gi, "'")
    .replace(/&lt;/gi, '<')
    .replace(/&gt;/gi, '>')
    .replace(/&amp;/gi, '&');
}

function htmlToPlainText(html: string): string {
  return decodeHtmlEntities(
    html
      .replace(/<br\s*\/?>/gi, '\n')
      .replace(/<\/(p|div|li)>/gi, '\n')
      .replace(/<[^>]+>/g, ''),
  )
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

/** Витягує тексти повідомлень із публічної HTML-сторінки t.me/s/<channel>. */
export function extractTelegramMessageTexts(html: string): string[] {
  if (typeof html !== 'string' || !html) return [];
  const texts: string[] = [];
  const pattern =
    /<div[^>]*class="[^"]*tgme_widget_message_text[^"]*"[^>]*>([\s\S]*?)<\/div>/gi;
  let match: RegExpExecArray | null;
  while ((match = pattern.exec(html)) !== null) {
    const text = htmlToPlainText(match[1]);
    if (text) texts.push(text);
  }
  return texts;
}

export interface ParsedMostykyivHtml {
  /** Текст останнього релевантного повідомлення каналу. */
  messageText: string | null;
  updates: ParsedBridgeUpdate[];
}

/**
 * Знаходить останнє повідомлення @mostykyiv, у якому є статус хоча б одного
 * київського мосту, і повертає часткові оновлення статусів.
 */
export function parseMostykyivHtml(html: string): ParsedMostykyivHtml {
  const texts = extractTelegramMessageTexts(html);
  for (let index = texts.length - 1; index >= 0; index -= 1) {
    const text = texts[index];
    const updates = parseMostykyivText(text);
    if (updates.length > 0) {
      return { messageText: text, updates };
    }
  }
  return { messageText: null, updates: [] };
}

/** Накладає часткове оновлення парсера на поточний стан мосту. */
export function mergeBridgeUpdate(
  bridge: Bridge,
  update: ParsedBridgeUpdate,
  nowIso: string,
  sourceName: string = MOSTYKYIV_SOURCE_NAME,
): Bridge {
  return {
    ...bridge,
    rightBank: update.rightBank ?? bridge.rightBank,
    leftBank: update.leftBank ?? bridge.leftBank,
    publicTransport: update.publicTransport ?? bridge.publicTransport,
    metro: update.metro ?? bridge.metro,
    pedestrian: update.pedestrian ?? bridge.pedestrian,
    comment: update.comment !== undefined ? update.comment : bridge.comment,
    updatedAt: nowIso,
    sourceName,
  };
}

export type ParsedBridgeReport =
  | {
      ok: true;
      bridgeId: string;
      indicator: BridgeIndicatorKey;
      status: BridgeStatus;
      comment: string;
    }
  | { ok: false; error: string };

function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value);
}

/** Перевіряє тіло швидкого репорту водія POST /api/bridges/report. */
export function parseBridgeReportPayload(payload: unknown): ParsedBridgeReport {
  if (!isRecord(payload)) {
    return { ok: false, error: 'Некоректний формат запиту.' };
  }

  const bridgeId = typeof payload.bridgeId === 'string' ? payload.bridgeId.trim() : '';
  if (!bridgeId) {
    return { ok: false, error: 'Не вказано міст.' };
  }

  if (!isBridgeIndicatorKeyLocal(payload.indicator)) {
    return { ok: false, error: 'Невідомий індикатор мосту.' };
  }

  if (!isBridgeStatusLocal(payload.status)) {
    return { ok: false, error: 'Некоректний статус мосту.' };
  }

  const rawComment = typeof payload.comment === 'string' ? payload.comment.trim() : '';
  if (rawComment.length > MAX_BRIDGE_COMMENT_LENGTH) {
    return {
      ok: false,
      error: `Коментар не може бути довшим за ${MAX_BRIDGE_COMMENT_LENGTH} символів.`,
    };
  }

  return {
    ok: true,
    bridgeId,
    indicator: payload.indicator,
    status: payload.status,
    comment: rawComment,
  };
}

/** Повертає назву міста для відображення. */
export function getBridgeCityLabel(city: BridgeCity): string {
  return BRIDGE_CITY_LABELS[city];
}

/** Упевнено визначає колонку статусу для SQL-оновлення. */
export function getBridgeIndicatorColumn(indicator: BridgeIndicatorKey): string {
  return BRIDGE_INDICATOR_COLUMNS[indicator];
}

/** Інтервал автоматичної синхронізації мостів Києва з @mostykyiv (5 хвилин). */
export const BRIDGE_SYNC_INTERVAL_MS = 5 * 60 * 1000;

/**
 * Чи застаріли дані київських мостів: беремо найсвіжіший `updated_at` серед
 * мостів Києва; якщо його немає або минуло більше за 5 хвилин — час синхронізувати.
 */
export function isBridgesSyncStale(
  bridges: readonly Bridge[],
  nowMs: number = Date.now(),
): boolean {
  let freshest = Number.NEGATIVE_INFINITY;
  for (const bridge of bridges) {
    if (bridge.city !== 'kyiv') continue;
    const ts = Date.parse(bridge.updatedAt);
    if (Number.isFinite(ts) && ts > freshest) freshest = ts;
  }
  if (!Number.isFinite(freshest)) return true;
  return nowMs - freshest > BRIDGE_SYNC_INTERVAL_MS;
}

export type { Bridge, BridgeCity, BridgeIndicatorKey, BridgeIndicatorStatus, BridgeStatus };
