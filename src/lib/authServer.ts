import type { User } from '@supabase/supabase-js';
import { mapDriverProfileRow } from '@/services/gamificationService';
import type { DriverProfile } from '@/types/gamification';
import { createSupabaseAuthServerClient } from '@/lib/supabaseAuthServer';
import { getSupabaseAdmin } from '@/lib/supabaseAdmin';

export interface LinkedAccounts {
  authUserId: string | null;
  email: string | null;
  phone: string | null;
  telegramId: number | null;
  telegramUsername: string | null;
  phantomWallet: string | null;
  avatarUrl: string | null;
}

export interface SyncedAuthProfile {
  profile: DriverProfile;
  deviceId: string;
  linked: LinkedAccounts;
}

const EMPTY_LINKED: LinkedAccounts = {
  authUserId: null,
  email: null,
  phone: null,
  telegramId: null,
  telegramUsername: null,
  phantomWallet: null,
  avatarUrl: null,
};

function asRecord(value: unknown): Record<string, unknown> | null {
  return value && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
}

function asString(value: unknown): string | null {
  return typeof value === 'string' && value.trim() ? value.trim() : null;
}

function asNumber(value: unknown): number | null {
  const parsed = Number(value);
  return Number.isFinite(parsed) && parsed > 0 ? Math.floor(parsed) : null;
}

/** Повертає поточного користувача Supabase Auth із cookie-сесії (або null). */
export async function getAuthenticatedUser(): Promise<User | null> {
  try {
    const client = await createSupabaseAuthServerClient();
    const { data, error } = await client.auth.getUser();
    if (error) return null;
    return data.user ?? null;
  } catch {
    return null;
  }
}

export function extractAuthUserProfile(user: User): {
  email: string | null;
  phone: string | null;
  avatarUrl: string | null;
  nickname: string | null;
} {
  const metadata = asRecord(user.user_metadata) ?? {};
  const email = asString(user.email);
  const phone = asString(user.phone);
  const avatarUrl =
    asString(metadata.avatar_url) ??
    asString(metadata.picture) ??
    asString(metadata.photo_url);
  const nickname =
    asString(metadata.full_name) ??
    asString(metadata.name) ??
    asString(metadata.user_name) ??
    asString(metadata.username) ??
    (email ? email.split('@')[0] : null);
  return { email, phone, avatarUrl, nickname };
}

/** Викликає SQL-функцію синхронізації/злиття профілю через service_role. */
export async function syncDriverAuthProfile(input: {
  authUserId: string;
  deviceId: string;
  email?: string | null;
  phone?: string | null;
  telegramId?: number | null;
  telegramUsername?: string | null;
  phantomWallet?: string | null;
  avatarUrl?: string | null;
  nickname?: string | null;
}): Promise<SyncedAuthProfile> {
  const admin = getSupabaseAdmin();
  const { data, error } = await admin.rpc('sync_driver_auth_profile', {
    p_auth_user_id: input.authUserId,
    p_device_id: input.deviceId,
    p_email: input.email ?? null,
    p_phone: input.phone ?? null,
    p_telegram_id: input.telegramId ?? null,
    p_telegram_username: input.telegramUsername ?? null,
    p_phantom_wallet: input.phantomWallet ?? null,
    p_avatar_url: input.avatarUrl ?? null,
    p_nickname: input.nickname ?? null,
  });

  if (error) {
    const message = error.message || 'Не вдалося синхронізувати профіль водія.';
    if (/вже прив.?язано/i.test(message)) throw new Error(message);
    throw new Error('Не вдалося зберегти профіль водія. Спробуйте ще раз.');
  }

  const payload = asRecord(Array.isArray(data) ? data[0] : data);
  const profileRow = asRecord(payload?.profile);
  const linkedRow = asRecord(payload?.linked);
  const deviceId = asString(payload?.device_id) ?? input.deviceId;
  const profile = mapDriverProfileRow(
    profileRow
      ? {
          device_id: asString(profileRow.device_id) ?? deviceId,
          nickname: asString(profileRow.nickname),
          points: profileRow.points as number | null,
          weekly_points: profileRow.weekly_points as number | null,
          reports_count: profileRow.reports_count as number | null,
          helpful_votes: profileRow.helpful_votes as number | null,
        }
      : null,
    deviceId,
  );

  if (!profile) {
    throw new Error('База даних повернула некоректний профіль водія.');
  }

  const linked: LinkedAccounts = linkedRow
    ? {
        authUserId: asString(linkedRow.auth_user_id),
        email: asString(linkedRow.email),
        phone: asString(linkedRow.phone),
        telegramId: asNumber(linkedRow.telegram_id),
        telegramUsername: asString(linkedRow.telegram_username),
        phantomWallet: asString(linkedRow.phantom_wallet),
        avatarUrl: asString(linkedRow.avatar_url),
      }
    : { ...EMPTY_LINKED, authUserId: input.authUserId };

  return { profile: { ...profile, deviceId }, deviceId, linked };
}

/** Повертає профіль за auth_user_id (service_role) або null. */
export async function findDriverProfileByAuthUserId(
  authUserId: string,
): Promise<{ deviceId: string } | null> {
  const admin = getSupabaseAdmin();
  const { data, error } = await admin
    .from('driver_profiles')
    .select('device_id')
    .eq('auth_user_id', authUserId)
    .maybeSingle();
  if (error || !data) return null;
  const deviceId = asString((data as Record<string, unknown>).device_id);
  return deviceId ? { deviceId } : null;
}

/**
 * Створює/знаходить синтетичного Supabase Auth користувача для Telegram/Phantom
 * і встановлює справжню cookie-сесію через verifyOtp(token_hash).
 */
export async function establishSyntheticSession(
  syntheticEmail: string,
): Promise<{ user: User }> {
  const admin = getSupabaseAdmin();
  const { data: linkData, error: linkError } = await admin.auth.admin.generateLink({
    type: 'magiclink',
    email: syntheticEmail,
  });
  const hashedToken = linkData?.properties?.hashed_token;
  if (linkError || !hashedToken) {
    throw new Error(
      'Не вдалося створити сесію входу. Перевірте налаштування Supabase Auth.',
    );
  }

  const client = await createSupabaseAuthServerClient();
  const { data: verifyData, error: verifyError } = await client.auth.verifyOtp({
    token_hash: hashedToken,
    type: 'magiclink',
  });
  if (verifyError || !verifyData.user) {
    throw new Error('Не вдалося підтвердити сесію входу. Спробуйте ще раз.');
  }
  return { user: verifyData.user };
}
