'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import { Download, Loader2, Share, X } from 'lucide-react';

const DISMISS_STORAGE_KEY = 'vialy:install-banner-dismissed-until';
const DISMISS_DURATION_MS = 7 * 24 * 60 * 60 * 1000;

interface BeforeInstallPromptEvent extends Event {
  prompt: () => Promise<void>;
  userChoice: Promise<{ outcome: 'accepted' | 'dismissed'; platform: string }>;
}

interface InstallPwaBannerProps {
  /** Повідомляє батьківському компоненту, чи видима плашка (для зсуву легенди й кнопок карти). */
  onVisibilityChange?: (visible: boolean) => void;
}

function isStandaloneMode(): boolean {
  const mediaStandalone = window.matchMedia('(display-mode: standalone)').matches;
  const iosStandalone =
    (window.navigator as Navigator & { standalone?: boolean }).standalone === true;
  return mediaStandalone || iosStandalone;
}

function detectIos(): boolean {
  const ua = window.navigator.userAgent;
  const isIphoneOrIpad = /iPad|iPhone|iPod/.test(ua);
  // iPadOS 13+ може представлятися як macOS, але має сенсорний екран.
  const isIpadOs = window.navigator.platform === 'MacIntel' && window.navigator.maxTouchPoints > 1;
  return isIphoneOrIpad || isIpadOs;
}

function isDismissed(): boolean {
  try {
    const raw = window.localStorage.getItem(DISMISS_STORAGE_KEY);
    if (!raw) return false;

    const until = Number(raw);
    if (Number.isFinite(until) && until > Date.now()) return true;

    window.localStorage.removeItem(DISMISS_STORAGE_KEY);
  } catch {
    // Приватний режим або заблокований localStorage — просто показуємо плашку.
  }
  return false;
}

function rememberDismiss(): void {
  try {
    window.localStorage.setItem(
      DISMISS_STORAGE_KEY,
      String(Date.now() + DISMISS_DURATION_MS),
    );
  } catch {
    // Якщо localStorage недоступний, плашка просто закриється до перезавантаження.
  }
}

/**
 * Плашка встановлення PWA:
 *  - Android / Chrome: нативне вікно через beforeinstallprompt;
 *  - iOS / Safari: підказка «Поділитися → На початковий екран»;
 *  - «Пізніше» ховає плашку на 7 днів, уже встановлений застосунок її не бачить.
 */
export default function InstallPwaBanner({ onVisibilityChange }: InstallPwaBannerProps) {
  const [visible, setVisible] = useState(false);
  const [isIos, setIsIos] = useState(false);
  const [deferredPrompt, setDeferredPrompt] = useState<BeforeInstallPromptEvent | null>(null);
  const [isInstalling, setIsInstalling] = useState(false);
  const bannerRef = useRef<HTMLElement | null>(null);

  useEffect(() => {
    if (isStandaloneMode() || isDismissed()) return;

    const ios = detectIos();
    let revealTimer: number | undefined;

    // Початкове визначення платформи відкладаємо на наступний тік, щоб не
    // викликати setState синхронно в ефекті (і не мати розбіжностей із SSR).
    if (ios) {
      revealTimer = window.setTimeout(() => {
        if (isStandaloneMode() || isDismissed()) return;
        setIsIos(true);
        setVisible(true);
      }, 0);
    }

    const handleBeforeInstallPrompt = (event: Event) => {
      const promptEvent = event as BeforeInstallPromptEvent;
      // Не даємо браузеру показати власну міні-плашку — покажемо свою.
      promptEvent.preventDefault();

      if (isStandaloneMode() || isDismissed()) return;
      setIsIos(false);
      setDeferredPrompt(promptEvent);
      setVisible(true);
    };

    const handleAppInstalled = () => {
      setVisible(false);
      setDeferredPrompt(null);
      setIsInstalling(false);
    };

    const displayModeMedia = window.matchMedia('(display-mode: standalone)');
    const handleDisplayModeChange = (event: MediaQueryListEvent) => {
      if (event.matches) {
        setVisible(false);
        setDeferredPrompt(null);
      }
    };

    window.addEventListener('beforeinstallprompt', handleBeforeInstallPrompt);
    window.addEventListener('appinstalled', handleAppInstalled);
    displayModeMedia.addEventListener('change', handleDisplayModeChange);

    return () => {
      if (revealTimer !== undefined) window.clearTimeout(revealTimer);
      window.removeEventListener('beforeinstallprompt', handleBeforeInstallPrompt);
      window.removeEventListener('appinstalled', handleAppInstalled);
      displayModeMedia.removeEventListener('change', handleDisplayModeChange);
    };
  }, []);

  // Повідомляємо батьківський компонент і вимірюємо висоту плашки,
  // щоб легенда та кнопки керування картою не опинилися під нею.
  useEffect(() => {
    onVisibilityChange?.(visible);

    const root = document.documentElement;
    if (!visible) {
      root.style.removeProperty('--vialy-install-banner-height');
      return () => onVisibilityChange?.(false);
    }

    const banner = bannerRef.current;
    const updateHeight = () => {
      if (!banner) return;
      const height = Math.ceil(banner.getBoundingClientRect().height);
      root.style.setProperty('--vialy-install-banner-height', `${height}px`);
    };

    updateHeight();

    const observer =
      typeof ResizeObserver !== 'undefined' ? new ResizeObserver(updateHeight) : null;
    if (banner && observer) observer.observe(banner);
    window.addEventListener('resize', updateHeight);

    return () => {
      observer?.disconnect();
      window.removeEventListener('resize', updateHeight);
      root.style.removeProperty('--vialy-install-banner-height');
      onVisibilityChange?.(false);
    };
  }, [visible, onVisibilityChange]);

  const handleDismiss = useCallback(() => {
    rememberDismiss();
    setVisible(false);
    setDeferredPrompt(null);
  }, []);

  const handleInstall = useCallback(async () => {
    if (!deferredPrompt || isInstalling) return;

    setIsInstalling(true);
    try {
      await deferredPrompt.prompt();
      await deferredPrompt.userChoice;
      // Подію beforeinstallprompt можна використати лише один раз; якщо водій
      // відмовився у нативному вікні, ховаємо плашку до наступного візиту.
      setDeferredPrompt(null);
      setVisible(false);
    } catch {
      setDeferredPrompt(null);
      setVisible(false);
    } finally {
      setIsInstalling(false);
    }
  }, [deferredPrompt, isInstalling]);

  if (!visible) return null;

  return (
    <aside
      ref={bannerRef}
      className="vialy-install-banner pointer-events-auto"
      aria-label="Встановлення додатка Vialy UA"
    >
      <div className="flex items-start gap-3 rounded-2xl border border-slate-200/80 bg-white/95 p-3 pr-2.5 shadow-[0_18px_50px_-12px_rgba(15,23,42,0.45)] backdrop-blur-xl">
        <span
          className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl bg-linear-to-br from-blue-600 to-sky-500 text-white shadow-md shadow-blue-500/25"
          aria-hidden="true"
        >
          {isIos ? <Share className="h-5 w-5" /> : <Download className="h-5 w-5" />}
        </span>

        <div className="min-w-0 flex-1">
          <p className="text-sm font-bold leading-tight tracking-tight text-slate-900">
            Встановіть Vialy UA
          </p>

          {isIos ? (
            <p className="mt-1 text-xs leading-relaxed text-slate-600">
              Щоб встановити: натисніть &quot;Поділитися&quot; ⬆️ та виберіть &quot;На початковий
              екран&quot;
            </p>
          ) : (
            <>
              <p className="mt-0.5 text-xs leading-relaxed text-slate-600">
                Карта доріг і маршрути — під рукою навіть за слабкого інтернету.
              </p>
              <button
                type="button"
                onClick={() => void handleInstall()}
                disabled={isInstalling}
                className="mt-2 inline-flex items-center justify-center gap-1.5 rounded-lg bg-blue-600 px-3 py-1.5 text-xs font-semibold text-white shadow-sm shadow-blue-600/20 transition hover:bg-blue-700 focus:outline-none focus-visible:ring-2 focus-visible:ring-blue-400 focus-visible:ring-offset-2 active:scale-[0.98] disabled:cursor-not-allowed disabled:bg-slate-300 disabled:text-slate-500 disabled:shadow-none"
              >
                {isInstalling ? (
                  <Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden="true" />
                ) : (
                  <Download className="h-3.5 w-3.5" aria-hidden="true" />
                )}
                {isInstalling ? 'Відкриваємо…' : 'Встановити додаток'}
              </button>
            </>
          )}
        </div>

        <button
          type="button"
          onClick={handleDismiss}
          aria-label="Пізніше"
          title="Пізніше"
          className="flex h-8 w-8 shrink-0 items-center justify-center rounded-full text-slate-400 transition hover:bg-slate-100 hover:text-slate-700 focus:outline-none focus-visible:ring-2 focus-visible:ring-blue-400"
        >
          <X className="h-4 w-4" aria-hidden="true" />
        </button>
      </div>
    </aside>
  );
}
