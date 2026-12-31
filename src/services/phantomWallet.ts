'use client';

import { requestPhantomNonce } from '@/services/authService';

export interface PhantomProvider {
  isPhantom?: boolean;
  publicKey?: { toString(): string } | null;
  connect(options?: { onlyIfTrusted?: boolean }): Promise<{ publicKey?: { toString(): string } } | void>;
  signMessage(
    message: Uint8Array,
    display?: string,
  ): Promise<{ signature?: Uint8Array; publicKey?: { toString(): string } } | Uint8Array>;
  disconnect?(): Promise<void>;
}

interface PhantomWindow {
  phantom?: { solana?: PhantomProvider };
  solana?: PhantomProvider;
}

/** Повертає провайдер Phantom, якщо розширення/застосунок встановлено. */
export function detectPhantomProvider(): PhantomProvider | null {
  if (typeof window === 'undefined') return null;
  const w = window as unknown as PhantomWindow;
  const provider = w.phantom?.solana ?? w.solana;
  return provider && provider.isPhantom ? provider : null;
}

export function isMobileUserAgent(): boolean {
  if (typeof navigator === 'undefined') return false;
  return /Android|iPhone|iPad|iPod|Mobile/i.test(navigator.userAgent);
}

/** Диплінк у застосунок Phantom (відкрити сайт у вбудованому браузері гаманця). */
export function buildPhantomBrowseDeepLink(url: string): string {
  const ref = typeof window !== 'undefined' ? window.location.origin : '';
  return `https://phantom.app/ul/browse/${encodeURIComponent(url)}?ref=${encodeURIComponent(ref)}`;
}

export const PHANTOM_DOWNLOAD_URL = 'https://phantom.app/download';

export interface PhantomSignedPayload {
  publicKey: string;
  signature: number[];
  message: string;
}

/** Підключає Phantom і підписує повідомлення входу Vialy UA. */
export async function signInWithPhantomWallet(): Promise<PhantomSignedPayload> {
  const provider = detectPhantomProvider();
  if (!provider) {
    throw new Error(
      'Phantom не знайдено. Встановіть розширення або відкрийте сайт у застосунку Phantom.',
    );
  }

  try {
    const connected = await provider.connect();
    const publicKey =
      (connected && 'publicKey' in connected && connected.publicKey?.toString()) ||
      provider.publicKey?.toString() ||
      '';
    if (!publicKey) {
      throw new Error('Phantom не повернув публічний ключ гаманця.');
    }

    const nonce = await requestPhantomNonce();
    if (!nonce.ok || !nonce.message) {
      throw new Error(nonce.error ?? 'Не вдалося отримати код входу.');
    }

    const encoded = new TextEncoder().encode(nonce.message);
    const signed = await provider.signMessage(encoded, 'utf8');
    const signatureBytes = signed instanceof Uint8Array ? signed : signed?.signature;
    if (!signatureBytes || signatureBytes.length === 0) {
      throw new Error('Phantom не повернув підпис повідомлення.');
    }

    return {
      publicKey,
      signature: Array.from(signatureBytes),
      message: nonce.message,
    };
  } catch (error) {
    if (error instanceof Error) {
      if (/user rejected|rejected the request/i.test(error.message)) {
        throw new Error('Ви скасували підключення Phantom.');
      }
      throw error;
    }
    throw new Error('Не вдалося підключити Phantom. Спробуйте ще раз.');
  }
}
