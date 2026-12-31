/**
 * Спільні українські тексти, нормалізація номерів трас і Telegram-посилання.
 * Модуль не залежить від серверних API, тому його можна використовувати
 * і в клієнтських компонентах, і в Node-тестах.
 */

export const TELEGRAM_SUBSCRIBE_BUTTON_LABEL = 'Підписатися на трасу в Telegram';

const UUID_ONLY_PATTERN =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

const REF_LATIN_TO_CYRILLIC: Record<string, string> = {
  M: 'М',
  H: 'Н',
  P: 'Р',
  T: 'Т',
};

const REF_CYRILLIC_TO_LATIN: Record<string, string> = {
  М: 'M',
  Н: 'H',
  Р: 'P',
  Т: 'T',
};

/** Негативні теги, які разом із середньою оцінкою (3) свідчать про погіршення. */
const NEGATIVE_REPORT_TAGS = new Set<string>([
  'Ями',
  'Колія',
  'Ожеледиця',
  'Ремонт дороги',
  'Слизько',
  'Ями (авто-детектор)',
]);

/** Нормалізує номер траси: латиниця → кирилиця, верхній регістр, єдині дефіси. */
export function normalizeTelegramRoadRef(raw: unknown): string {
  if (typeof raw !== 'string') return '';
  let value = raw.trim();
  if (!value) return '';

  try {
    value = decodeURIComponent(value);
  } catch {
    // Значення вже декодоване або містить некоректний %-запис — лишаємо як є.
  }

  value = value
    .replace(/[\u2010-\u2015\u2212]/g, '-')
    .replace(/\s+/g, '')
    .toUpperCase();

  value = value.replace(/[A-Z]/g, (letter) => REF_LATIN_TO_CYRILLIC[letter] ?? letter);
  value = value.replace(/-+/g, '-').replace(/^-+|-+$/g, '');
  value = value.replace(/^([МНРТ])(?=\d)/u, '$1-');
  return value;
}

/** Екранує спецсимволи HTML для parse_mode: 'HTML' у Telegram. */
export function escapeTelegramHtml(value: string): string {
  return value.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
}

export function normalizeTelegramUsername(raw: unknown): string {
  if (typeof raw !== 'string') return '';
  return raw.trim().replace(/^@+/, '');
}

/**
 * Кодує номер траси для параметра Telegram ?start=...: Telegram приймає
 * лише [A-Za-z0-9_-], тому кирилицю переводимо в латиницю, а дефіси — в «_».
 * Наприклад: М-05 → M_05, Н-08 → H_08, Т-04-01 → T_04_01.
 */
export function encodeTelegramStartRoadRef(roadRef: string): string {
  const ref = normalizeTelegramRoadRef(roadRef);
  if (!ref) return '';
  return ref
    .replace(/[МНРТ]/gu, (letter) => REF_CYRILLIC_TO_LATIN[letter] ?? letter)
    .replace(/-/g, '_')
    .replace(/[^A-Za-z0-9_]/g, '');
}

/**
 * Декодує payload параметра ?start=... у нормалізований український номер
 * траси. Підтримує як новий ASCII-формат (road_M_05), так і старі/закодовані
 * варіанти (road_Н-31, road_M-05, decodeURIComponent).
 */
export function decodeTelegramStartRoadRef(raw: unknown): string {
  if (typeof raw !== 'string') return '';
  let value = raw.trim();
  if (!value) return '';

  try {
    value = decodeURIComponent(value);
  } catch {
    // Некоректний %-запис — пробуємо обробити як є.
  }

  const match = value.match(/^road[_-](.+)$/i);
  value = match ? match[1] : value;
  // У ?start= дефіси замінені на підкреслення (M_05, T_04_01).
  value = value.replace(/_/g, '-');
  return normalizeTelegramRoadRef(value);
}

/**
 * Deep-link на бота з автоматичною підпискою на трасу.
 * Повертає порожній рядок, якщо не задано ref або username бота.
 */
export function buildTelegramSubscriptionUrl(
  roadRef: string,
  username: string | null | undefined,
): string {
  const startRef = encodeTelegramStartRoadRef(roadRef);
  const bot = normalizeTelegramUsername(username);
  if (!startRef || !bot) return '';
  return `https://t.me/${encodeURIComponent(bot)}?start=road_${startRef}`;
}

/**
 * Чи потрібно сповіщати підписників траси про погіршення стану:
 * низька оцінка (<= 2) або середня (3) разом із негативним тегом.
 * Висока оцінка (4–5) не сповіщає навіть із випадково вибраним тегом.
 */
export function shouldNotifyRoadDegradation(
  rating: number,
  tags: readonly string[],
): boolean {
  if (!Number.isFinite(rating)) return false;
  if (rating <= 2) return true;
  if (rating === 3) return tags.some((tag) => NEGATIVE_REPORT_TAGS.has(tag));
  return false;
}

export function buildTelegramSubscribedMessage(roadRef: string): string {
  const ref = escapeTelegramHtml(normalizeTelegramRoadRef(roadRef) || roadRef);
  return `✅ Ви підписалися на сповіщення по трасі <b>${ref}</b>! Я повідомлю, якщо там з'являться нові ями, ожеледиця, ремонт чи ДТП.`;
}

export function buildTelegramAlreadySubscribedMessage(roadRef: string): string {
  const ref = escapeTelegramHtml(normalizeTelegramRoadRef(roadRef) || roadRef);
  return `ℹ️ Ви вже підписані на трасу <b>${ref}</b>.`;
}

export function buildTelegramUnsubscribedMessage(roadRef: string): string {
  const ref = escapeTelegramHtml(normalizeTelegramRoadRef(roadRef) || roadRef);
  return `❌ Ви відписалися від траси <b>${ref}</b>.`;
}

export function buildTelegramRoadNotFoundMessage(roadRef: string): string {
  const ref = escapeTelegramHtml(normalizeTelegramRoadRef(roadRef) || roadRef);
  return `❌ Трасу <b>${ref}</b> не знайдено. Перевірте номер, наприклад <b>Н-08</b> або <b>М-05</b>.`;
}

export function buildTelegramWelcomeMessage(): string {
  return [
    '👋 Вітаю! Я бот Vialy UA — допомагаю стежити за станом доріг України.',
    '',
    'Я вмію:',
    '• повідомляти про нові ями, ожеледицю, ремонт і ДТП на вибраних трасах;',
    '• надсилати сповіщення, коли водії ставлять низьку оцінку ділянці.',
    '',
    'Надішліть номер траси (наприклад, <b>Н-08</b> або <b>М-05</b>), щоб підписатися.',
    '/list — переглянути ваші підписки.',
  ].join('\n');
}

export function buildTelegramSubscriptionsEmptyMessage(): string {
  return 'У вас поки немає активних підписок. Надішліть номер траси, наприклад <b>Н-08</b> або <b>М-05</b>, щоб підписатися.';
}

export function buildTelegramUnknownInputMessage(): string {
  return 'Не вдалося розпізнати номер траси. Надішліть номер у форматі <b>Н-08</b> або <b>М-05</b>, або команду /list.';
}

export function buildTelegramUnsubscribeKeyboard(roadRefs: readonly string[]): {
  inline_keyboard: Array<Array<{ text: string; callback_data: string }>>;
} {
  return {
    inline_keyboard: roadRefs
      .map((ref) => normalizeTelegramRoadRef(ref))
      .filter((ref): ref is string => Boolean(ref))
      .map((ref) => [
        {
          text: `❌ Відписатися від ${ref}`,
          callback_data: `unsubscribe:${ref}`,
        },
      ]),
  };
}

export function buildTelegramSubscriptionsListMessage(
  subscriptions: ReadonlyArray<{ ref: string; name?: string | null }>,
): string {
  const lines = ['📋 <b>Ваші підписки:</b>', ''];
  for (const item of subscriptions) {
    const ref = escapeTelegramHtml(normalizeTelegramRoadRef(item.ref) || item.ref);
    const name = typeof item.name === 'string' && item.name.trim()
      ? ` — ${escapeTelegramHtml(item.name.trim())}`
      : '';
    lines.push(`• <b>${ref}</b>${name}`);
  }
  lines.push('', 'Натисніть кнопку нижче, щоб відписатися від траси.');
  return lines.join('\n');
}

export function buildTelegramRoadDegradationMessage(input: {
  roadRef: string;
  roadName: string;
  score: number;
  tags: readonly string[];
  link: string;
}): string {
  const ref = escapeTelegramHtml(normalizeTelegramRoadRef(input.roadRef) || input.roadRef);
  const name = escapeTelegramHtml(input.roadName.trim() || ref);
  const tags = input.tags.length
    ? input.tags.map((tag) => escapeTelegramHtml(tag)).join(', ')
    : 'без тегів';
  const link = escapeTelegramHtml(input.link);
  return `⚠️ <b>Погіршення стану на трасі ${ref}</b> (${name})! Водій поставив оцінку ${input.score}/5. Теги: ${tags}. Деталі на карті: ${link}`;
}

export function buildTelegramRoadEventMessage(input: {
  roadRef: string;
  eventLabel: string;
  comment: string | null;
  link: string;
}): string {
  const ref = escapeTelegramHtml(normalizeTelegramRoadRef(input.roadRef) || input.roadRef);
  const label = escapeTelegramHtml(input.eventLabel);
  const comment = input.comment && input.comment.trim()
    ? escapeTelegramHtml(input.comment.trim())
    : 'без коментаря';
  const link = escapeTelegramHtml(input.link);
  return `🚨 <b>Нова подія на трасі ${ref}:</b> ${label}. Коментар: ${comment}. Дивитись на карті: ${link}`;
}

/** Кодує device_id для Telegram deep-link входу: auth_<uuid>. */
export function encodeTelegramAuthStart(deviceId: string): string {
  if (typeof deviceId !== 'string') return '';
  const value = deviceId.trim().toLowerCase();
  if (!UUID_ONLY_PATTERN.test(value)) return '';
  return `auth_${value}`;
}

/** Декодує payload auth_<uuid> із /start; повертає нижній регістр UUID або null. */
export function decodeTelegramAuthStart(raw: unknown): string | null {
  if (typeof raw !== 'string') return null;
  const value = raw.trim();
  if (!value.toLowerCase().startsWith('auth_')) return null;
  const deviceId = value.slice('auth_'.length).trim().toLowerCase();
  return UUID_ONLY_PATTERN.test(deviceId) ? deviceId : null;
}

/** Deep-link на бота для підтвердження входу з конкретного пристрою. */
export function buildTelegramAuthDeepLink(
  deviceId: string,
  username: string | null | undefined,
): string {
  const start = encodeTelegramAuthStart(deviceId);
  const bot = normalizeTelegramUsername(username);
  if (!start || !bot) return '';
  return `https://t.me/${encodeURIComponent(bot)}?start=${start}`;
}

/** Reply-клавіатура з кнопкою підтвердження номера телефону. */
export function buildTelegramAuthContactKeyboard(): {
  keyboard: Array<Array<{ text: string; request_contact: boolean }>>;
  resize_keyboard: boolean;
  one_time_keyboard: boolean;
} {
  return {
    keyboard: [[{ text: '📱 Підтвердити номер телефону', request_contact: true }]],
    resize_keyboard: true,
    one_time_keyboard: true,
  };
}

export function buildTelegramAuthPhonePromptMessage(): string {
  return [
    '🔐 <b>Вхід у Vialy UA</b>',
    '',
    'Щоб завершити вхід, підтвердіть свій номер телефону кнопкою нижче.',
    'Номер використовується лише для прив’язки до профілю водія.',
  ].join('\n');
}

export function buildTelegramAuthSuccessMessage(phone: string): string {
  const digits = (phone ?? '').replace(/\D/g, '');
  const formatted =
    digits.length === 12 && digits.startsWith('380')
      ? `+${digits.slice(0, 3)} ${digits.slice(3, 5)} ${digits.slice(5, 8)} ${digits.slice(8, 10)} ${digits.slice(10, 12)}`
      : (phone ?? '').trim();
  return `✅ <b>Номер підтверджено:</b> ${escapeTelegramHtml(formatted)}\n\nПоверніться на сайт Vialy UA — вхід завершиться автоматично.`;
}
