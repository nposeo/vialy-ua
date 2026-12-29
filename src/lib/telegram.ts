/**
 * Спільні українські тексти, нормалізація номерів трас і Telegram-посилання.
 * Модуль не залежить від серверних API, тому його можна використовувати
 * і в клієнтських компонентах, і в Node-тестах.
 */

export const TELEGRAM_SUBSCRIBE_BUTTON_LABEL = 'Підписатися на трасу в Telegram';

const REF_LATIN_TO_CYRILLIC: Record<string, string> = {
  M: 'М',
  H: 'Н',
  P: 'Р',
  T: 'Т',
};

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
 * Deep-link на бота з автоматичною підпискою на трасу.
 * Повертає порожній рядок, якщо не задано ref або username бота.
 */
export function buildTelegramSubscriptionUrl(
  roadRef: string,
  username: string | null | undefined,
): string {
  const ref = normalizeTelegramRoadRef(roadRef);
  const bot = normalizeTelegramUsername(username);
  if (!ref || !bot) return '';
  return `https://t.me/${encodeURIComponent(bot)}?start=road_${encodeURIComponent(ref)}`;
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
