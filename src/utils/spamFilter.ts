/**
 * Фільтр спаму для коментарів відгуків, живих подій і позивних водіїв.
 * Чистий модуль без залежностей від браузера чи сервера, тому його
 * використовують і клієнтські форми, і серверні API-маршрути.
 */

export interface SpamCheckResult {
  ok: boolean;
  error: string | null;
}

export type SpamTextField = 'comment' | 'nickname';

const FIELD_LABEL: Record<SpamTextField, string> = {
  comment: 'Коментар',
  nickname: 'Позивний',
};

const ZERO_WIDTH_PATTERN = /[\u200b-\u200f\u202a-\u202e\u2060\ufeff]/g;

/** Посилання, домени, месенджери та згадки (@). */
const URL_OR_MENTION_PATTERNS: readonly RegExp[] = [
  /https?:\/\//i,
  /\bwww\./i,
  /\bt\.me\b/i,
  /\b(?:telegram|wa)\.me\b/i,
  /@/,
  /(?:^|[^a-zа-яїієґ0-9-])[a-zа-яїієґ0-9-]+\.(?:com|ua|net|org|ru|by|pl|info|biz|top|xyz|site|online|shop|me|io|tv|link|club|pro|app|gov|edu|co|cc|dev|tech|store|website|space|live|life|fun|click|download|stream|fit|bet|casino)(?![a-zа-яїієґ0-9])/i,
];

const PHONE_CANDIDATE_PATTERN = /\+?\d[\d\s().-]{8,}\d/g;

/** Нецензурна лексика (українська, російська та поширена англійська). */
const PROFANITY_PATTERN =
  /(?:^|[^а-яїієґa-z])(?:ху[йяеї]|п[іи]зд|їб|йоб|еб(?:ал|ат|ан|ун|ля|лад)|бля(?:д|т)|сук[аи](?![а-яїієґ])|мудак|мудил|гандон|гондон|залуп|долбо[её]б|охуе|ахуе|нахуй|похуй|хуесос|fuck|bitch|asshole)/iu;

/** Маркери спам-реклами й нав'язливих закликів. */
const SPAM_AD_PATTERN =
  /(?:^|[^а-яїієґa-z])(?:куп(?:ити|уй|уйте|лю)|зароби(?:ти)?|заробіток|безкоштовн|знижк|промокод|розіграш|кредит|мікропозик|позик|казино|букмекер|ставк|1xbet|pin-?up|favbet|підписуй|переходь|переходьте|телеграм|ватсап|whatsapp|viber|реклам)/iu;

/** П'ять і більше однакових не-пробільних символів підряд. */
const REPEATED_CHARS_PATTERN = /(\S)\1{4,}/u;

function normalize(raw: string): string {
  return raw.replace(ZERO_WIDTH_PATTERN, '').replace(/\r\n?/g, '\n').toLowerCase();
}

function fail(error: string): SpamCheckResult {
  return { ok: false, error };
}

function containsPhoneNumber(text: string): boolean {
  const candidates = text.match(PHONE_CANDIDATE_PATTERN) ?? [];
  for (const candidate of candidates) {
    const digits = candidate.replace(/\D/g, '');
    if (digits.length >= 10 && digits.length <= 15) return true;
  }
  return false;
}

/** Перевіряє текст на URL/домени/@, телефони, лайку/рекламу та повторювані символи. */
export function checkSpamText(raw: string, field: SpamTextField = 'comment'): SpamCheckResult {
  const text = normalize(raw);
  if (!text.trim()) return { ok: true, error: null };

  const label = FIELD_LABEL[field];

  if (URL_OR_MENTION_PATTERNS.some((pattern) => pattern.test(text))) {
    return fail(`${label} не може містити посилання, домени або нікнейми (@).`);
  }

  if (containsPhoneNumber(text)) {
    return fail(`${label} не може містити номери телефонів.`);
  }

  if (PROFANITY_PATTERN.test(text)) {
    return fail(`${label} містить заборонені слова або спам-рекламу.`);
  }

  if (SPAM_AD_PATTERN.test(text)) {
    return fail(`${label} містить заборонені слова або спам-рекламу.`);
  }

  if (REPEATED_CHARS_PATTERN.test(text)) {
    return fail(`${label} містить занадто багато повторюваних символів.`);
  }

  return { ok: true, error: null };
}

/** Перевіряє коментар: довжину та спам-фільтр. */
export function validateCommentSpam(raw: string, maxLength?: number): SpamCheckResult {
  const text = raw.trim();
  if (typeof maxLength === 'number' && text.length > maxLength) {
    return fail(`Коментар не може бути довшим за ${maxLength} символів.`);
  }
  return checkSpamText(text, 'comment');
}

/** Перевіряє позивний на спам-патерни (довжину перевіряє validateNickname). */
export function validateNicknameSpam(raw: string): SpamCheckResult {
  return checkSpamText(raw, 'nickname');
}
