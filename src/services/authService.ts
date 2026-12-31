import type { DriverProfile } from '@/types/gamification';

export interface LinkedAccounts {
  authUserId: string | null;
  email: string | null;
  phone: string | null;
  telegramId: number | null;
  telegramUsername: string | null;
  phantomWallet: string | null;
  avatarUrl: string | null;
}

export interface AuthProfileResult {
  profile: DriverProfile;
  deviceId: string;
  linked: LinkedAccounts;
}

export interface AuthProfileResponse {
  ok: boolean;
  authenticated: boolean;
  userId?: string;
  error?: string;
  profile?: DriverProfile;
  deviceId?: string;
  linked?: LinkedAccounts;
}

const REQUEST_TIMEOUT_MS = 15_000;

async function readJson(response: Response): Promise<Record<string, unknown>> {
  try {
    const data: unknown = await response.json();
    return data && typeof data === 'object' && !Array.isArray(data)
      ? (data as Record<string, unknown>)
      : {};
  } catch {
    return {};
  }
}

async function postJson(
  url: string,
  body: Record<string, unknown>,
): Promise<{ ok: boolean; status: number; data: Record<string, unknown> }> {
  const response = await fetch(url, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    credentials: 'same-origin',
    cache: 'no-store',
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
  });
  const data = await readJson(response);
  return { ok: response.ok, status: response.status, data };
}

/** Завантажує профіль залогованого водія й синхронізує локальний device_id. */
export async function fetchAuthProfile(deviceId: string | null): Promise<AuthProfileResponse> {
  const query = deviceId ? `?device_id=${encodeURIComponent(deviceId)}` : '';
  const response = await fetch(`/api/auth/profile${query}`, {
    method: 'GET',
    credentials: 'same-origin',
    cache: 'no-store',
    signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
  });
  const data = await readJson(response);
  return data as unknown as AuthProfileResponse;
}

/** Завершує сесію Supabase Auth (cookie). */
export async function logoutAuth(): Promise<void> {
  try {
    await fetch('/api/auth/logout', {
      method: 'POST',
      credentials: 'same-origin',
      cache: 'no-store',
      signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
    });
  } catch {
    // Мережева помилка не має блокувати вихід на клієнті — cookie-сесія все одно скинеться.
  }
}

export interface TelegramDeepLinkStart {
  ok: boolean;
  requestId?: string;
  deepLink?: string;
  botUsername?: string;
  expiresInSec?: number;
  error?: string;
}

export async function startTelegramDeepLink(
  deviceId: string,
  link = false,
): Promise<TelegramDeepLinkStart> {
  try {
    const { ok, data } = await postJson('/api/auth/telegram', {
      action: 'start',
      deviceId,
      link,
    });
    if (!ok) {
      return {
        ok: false,
        error: typeof data.error === 'string' ? data.error : 'Не вдалося підключити Telegram.',
      };
    }
    return {
      ok: true,
      requestId: typeof data.requestId === 'string' ? data.requestId : undefined,
      deepLink: typeof data.deepLink === 'string' ? data.deepLink : undefined,
      botUsername: typeof data.botUsername === 'string' ? data.botUsername : undefined,
      expiresInSec: typeof data.expiresInSec === 'number' ? data.expiresInSec : undefined,
    };
  } catch {
    return { ok: false, error: 'Немає з’єднання з сервером. Спробуйте ще раз.' };
  }
}

export interface TelegramPollResult {
  ok: boolean;
  status: 'none' | 'pending' | 'completed' | 'expired' | 'error';
  mode?: 'login' | 'linked';
  error?: string;
  profile?: DriverProfile;
  deviceId?: string;
  linked?: LinkedAccounts;
}

export async function pollTelegramDeepLink(deviceId: string): Promise<TelegramPollResult> {
  try {
    const response = await fetch(
      `/api/auth/telegram?device_id=${encodeURIComponent(deviceId)}`,
      {
        method: 'GET',
        credentials: 'same-origin',
        cache: 'no-store',
        signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
      },
    );
    const data = await readJson(response);
    const status = data.status;
    const known =
      status === 'none' || status === 'pending' || status === 'completed' || status === 'expired';
    return {
      ok: response.ok,
      status: known ? status : 'error',
      mode: data.mode === 'login' || data.mode === 'linked' ? data.mode : undefined,
      error: typeof data.error === 'string' ? data.error : undefined,
      profile: data.profile as DriverProfile | undefined,
      deviceId: typeof data.deviceId === 'string' ? data.deviceId : undefined,
      linked: data.linked as LinkedAccounts | undefined,
    };
  } catch {
    return { ok: false, status: 'error', error: 'Немає з’єднання з сервером.' };
  }
}

export interface PhantomNonceResponse {
  ok: boolean;
  nonce?: string;
  message?: string;
  error?: string;
}

export async function requestPhantomNonce(): Promise<PhantomNonceResponse> {
  try {
    const { ok, data } = await postJson('/api/auth/phantom', { action: 'nonce' });
    if (!ok) {
      return {
        ok: false,
        error: typeof data.error === 'string' ? data.error : 'Не вдалося почати вхід через Phantom.',
      };
    }
    return {
      ok: true,
      nonce: typeof data.nonce === 'string' ? data.nonce : undefined,
      message: typeof data.message === 'string' ? data.message : undefined,
    };
  } catch {
    return { ok: false, error: 'Немає з’єднання з сервером. Спробуйте ще раз.' };
  }
}

export interface PhantomAuthResult extends AuthProfileResult {
  mode: 'login' | 'linked';
}

export async function verifyPhantomAuth(input: {
  publicKey: string;
  signature: number[];
  message: string;
  deviceId: string;
}): Promise<{ ok: boolean; error?: string; result?: PhantomAuthResult }> {
  try {
    const { ok, data } = await postJson('/api/auth/phantom', {
      action: 'verify',
      publicKey: input.publicKey,
      signature: input.signature,
      message: input.message,
      deviceId: input.deviceId,
    });
    if (!ok || !data.profile || !data.deviceId || !data.linked) {
      return {
        ok: false,
        error:
          typeof data.error === 'string'
            ? data.error
            : 'Не вдалося підтвердити підпис Phantom.',
      };
    }
    return {
      ok: true,
      result: {
        mode: data.mode === 'linked' ? 'linked' : 'login',
        profile: data.profile as DriverProfile,
        deviceId: data.deviceId as string,
        linked: data.linked as LinkedAccounts,
      },
    };
  } catch {
    return { ok: false, error: 'Немає з’єднання з сервером. Спробуйте ще раз.' };
  }
}

/** Витягує зв’язані акаунти з відповіді /api/auth/profile. */
export function extractAuthResult(response: AuthProfileResponse): AuthProfileResult | null {
  if (!response.authenticated || !response.profile || !response.deviceId || !response.linked) {
    return null;
  }
  return {
    profile: response.profile,
    deviceId: response.deviceId,
    linked: response.linked,
  };
}
