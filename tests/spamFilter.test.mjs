import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  validateCommentSpam,
  validateNicknameSpam,
} from '../src/utils/spamFilter.ts';

test('spamFilter: звичайний український відгук дозволено', () => {
  const result = validateCommentSpam('Гарна дорога, але є кілька ям біля мосту. Дякую!');
  assert.equal(result.ok, true);
  assert.equal(result.error, null);
});

test('spamFilter: порожній коментар дозволено', () => {
  assert.equal(validateCommentSpam('   ').ok, true);
});

test('spamFilter: блокує URL, домени, t.me та @ у коментарях', () => {
  const blocked = [
    'Дивіться http://example.org',
    'https://spam.link/offer',
    'Купуйте на site.com',
    'Новини на portal.ua',
    'Пишіть у t.me/channel',
    'Мій нік @spammer',
    'www.promocod.ua',
  ];
  for (const text of blocked) {
    const result = validateCommentSpam(text);
    assert.equal(result.ok, false, `має блокувати: ${text}`);
    assert.match(result.error ?? '', /посилання|домени|нікнейми/i);
  }
});

test('spamFilter: блокує номери телефонів у коментарях', () => {
  const blocked = [
    'Телефонуйте +380 (67) 123-45-67',
    'Дзвінки 0671234567',
    'Мій номер 380671234567',
    '(044) 123-45-67',
  ];
  for (const text of blocked) {
    const result = validateCommentSpam(text);
    assert.equal(result.ok, false, `має блокувати: ${text}`);
    assert.match(result.error ?? '', /телефон/i);
  }
});

test('spamFilter: блокує нецензурну лексику та спам-рекламу', () => {
  const blocked = [
    'Тут повна хуйня на дорозі',
    'Пизда, а не покриття',
    'What the fuck',
    'Купуй дешеві кредити, знижка 50%',
    'Заробити гроші безкоштовно, переходь за посиланням',
    'Промокод на казино 1xbet',
  ];
  for (const text of blocked) {
    const result = validateCommentSpam(text);
    assert.equal(result.ok, false, `має блокувати: ${text}`);
    assert.match(result.error ?? '', /заборонені слова|спам-рекламу/i);
  }
});

test('spamFilter: блокує повторювані символи', () => {
  for (const text of ['аааааааа', '111111', 'норм!!!!!', 'Хахахааааааа']) {
    const result = validateCommentSpam(text);
    assert.equal(result.ok, false, `має блокувати: ${text}`);
    assert.match(result.error ?? '', /повторюваних/i);
  }
});

test('spamFilter: перевіряє максимальну довжину коментаря', () => {
  const long = 'я'.repeat(201);
  const result = validateCommentSpam(long, 200);
  assert.equal(result.ok, false);
  assert.match(result.error ?? '', /200/);
});

test('spamFilter: блокує спам та заборонені символи в позивних', () => {
  for (const nickname of ['@admin', 'site.com', '+380501234567', 'пиздец', 'ааааааа']) {
    const result = validateNicknameSpam(nickname);
    assert.equal(result.ok, false, `має блокувати позивний: ${nickname}`);
    assert.match(result.error ?? '', /позивний/i);
  }
  assert.equal(validateNicknameSpam('Сокіл').ok, true);
  assert.equal(validateNicknameSpam('Штурман_77').ok, true);
});
