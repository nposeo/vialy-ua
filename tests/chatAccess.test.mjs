import test from 'node:test';
import assert from 'node:assert/strict';

import { isRegisteredChatProfile } from '../src/lib/chat.ts';
import {
  isRegisteredDriverUser,
  mapAdminDriverUserRow,
} from '../src/lib/adminModeration.ts';

const DEVICE_ID = '11111111-1111-4111-8111-111111111111';

test('chatAccess: писати в чат можуть лише профілі з прив’язкою акаунта', () => {
  assert.equal(isRegisteredChatProfile(null), false);
  assert.equal(isRegisteredChatProfile({}), false);
  assert.equal(
    isRegisteredChatProfile({ device_id: DEVICE_ID, nickname: 'Гість', auth_user_id: null }),
    false,
  );
  assert.equal(isRegisteredChatProfile({ auth_user_id: '   ' }), false);

  assert.equal(isRegisteredChatProfile({ auth_user_id: 'auth-1' }), true);
  assert.equal(isRegisteredChatProfile({ email: 'driver@example.com' }), true);
  assert.equal(isRegisteredChatProfile({ phone: '+380501234567' }), true);
  assert.equal(isRegisteredChatProfile({ telegram_id: 123456 }), true);
  assert.equal(isRegisteredChatProfile({ phantom_wallet: 'So11111111111111111111111111111111111111112' }), true);
});

test('chatAccess: адмінка відрізняє зареєстрованих водіїв від анонімних гостей', () => {
  const registered = mapAdminDriverUserRow(
    {
      device_id: DEVICE_ID,
      nickname: 'Водій',
      auth_user_id: '11111111-2222-4333-8444-555555555555',
      telegram_id: 987654,
    },
    false,
  );
  assert.ok(registered);
  assert.equal(registered.authUserId, '11111111-2222-4333-8444-555555555555');
  assert.equal(registered.telegramId, '987654');
  assert.equal(isRegisteredDriverUser(registered), true);

  const telegramOnly = mapAdminDriverUserRow(
    { device_id: DEVICE_ID, nickname: 'TG', telegram_id: 42 },
    false,
  );
  assert.equal(isRegisteredDriverUser(telegramOnly), true);

  const anonymous = mapAdminDriverUserRow(
    { device_id: DEVICE_ID, nickname: 'Анонім', email: '   ', telegram_id: null },
    false,
  );
  assert.equal(anonymous.authUserId, null);
  assert.equal(anonymous.email, null);
  assert.equal(anonymous.telegramId, null);
  assert.equal(isRegisteredDriverUser(anonymous), false);
});
