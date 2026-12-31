'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import {
  AlertCircle,
  CheckCircle2,
  ExternalLink,
  Loader2,
  Mail,
  Phone,
  Send,
  Wallet,
  X,
} from 'lucide-react';
import { isSupabaseAuthBrowserConfigured } from '@/lib/supabaseAuthBrowser';
import {
  isSmsUnavailableError,
  isValidOtpCode,
  isValidPassword,
  normalizeEmail,
  normalizeUkrainianPhone,
  sanitizeNextPath,
} from '@/lib/authValidation';
import {
  extractAuthResult,
  fetchAuthProfile,
  pollTelegramDeepLink,
  startTelegramDeepLink,
  verifyPhantomAuth,
  type AuthProfileResult,
  type LinkedAccounts,
} from '@/services/authService';
import {
  PHANTOM_DOWNLOAD_URL,
  buildPhantomBrowseDeepLink,
  detectPhantomProvider,
  signInWithPhantomWallet,
} from '@/services/phantomWallet';

interface AuthModalProps {
  open: boolean;
  onClose: () => void;
  deviceId: string;
  nextPath?: string;
  onAuthenticated: (result: {
    profile?: AuthProfileResult['profile'];
    deviceId?: string;
    linked?: LinkedAccounts;
    mode?: 'login' | 'linked';
  }) => void;
}

type EmailMode = 'magic' | 'password' | 'signup';
const OAUTH_DEVICE_COOKIE = 'vialy_oauth_device_id';

function mapAuthError(raw: string | undefined | null, fallback: string): string {
  const message = (raw ?? '').trim();
  if (!message) return fallback;
  if (/provider is not enabled|unsupported provider|validation failed|not enabled/i.test(message)) {
    return 'Цей спосіб входу поки не налаштовано. Спробуйте Email, телефон або Telegram.';
  }
  if (/invalid login credentials/i.test(message)) {
    return 'Невірний email або пароль.';
  }
  if (/email not confirmed/i.test(message)) {
    return 'Підтвердіть email за посиланням у листі.';
  }
  if (/rate limit|too many/i.test(message)) {
    return 'Забагато спроб. Спробуйте трохи пізніше.';
  }
  if (/invalid email/i.test(message)) {
    return 'Введіть коректну email-адресу.';
  }
  if (/password/i.test(message) && /6|short|least/i.test(message)) {
    return 'Пароль має містити щонайменше 6 символів.';
  }
  return fallback;
}

function setOAuthDeviceCookie(deviceId: string): void {
  try {
    const secure = window.location.protocol === 'https:' ? '; Secure' : '';
    document.cookie = `${OAUTH_DEVICE_COOKIE}=${encodeURIComponent(deviceId)}; Path=/; Max-Age=600; SameSite=Lax${secure}`;
  } catch {
    // Cookie недоступна — device_id усе одно піде через /auth/callback?device_id=...
  }
}

export default function AuthModal({
  open,
  onClose,
  deviceId,
  nextPath = '/',
  onAuthenticated,
}: AuthModalProps) {
  const [tab, setTab] = useState<'email' | 'phone'>('email');
  const [email, setEmail] = useState('');
  const [emailMode, setEmailMode] = useState<EmailMode>('magic');
  const [password, setPassword] = useState('');
  const [phone, setPhone] = useState('');
  const [otp, setOtp] = useState('');
  const [phoneStep, setPhoneStep] = useState<'phone' | 'otp'>('phone');
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  const [telegramPending, setTelegramPending] = useState(false);
  const [telegramLink, setTelegramLink] = useState<string | null>(null);

  const [phantomHint, setPhantomHint] = useState(false);

  const closeButtonRef = useRef<HTMLButtonElement | null>(null);

  useEffect(() => {
    if (!open) return;
    closeButtonRef.current?.focus();
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [open, onClose]);

  const finishWithAuthProfile = useCallback(async () => {
    const response = await fetchAuthProfile(deviceId);
    const result = extractAuthResult(response);
    if (!result) {
      throw new Error(response.error ?? 'Не вдалося завершити вхід. Спробуйте ще раз.');
    }
    onAuthenticated({
      profile: result.profile,
      deviceId: result.deviceId,
      linked: result.linked,
      mode: 'login',
    });
  }, [deviceId, onAuthenticated]);

  const handleOAuth = useCallback(
    async (provider: 'google' | 'apple') => {
      setError(null);
      setNotice(null);
      if (!isSupabaseAuthBrowserConfigured()) {
        setError('Вхід тимчасово недоступний: Supabase Auth не налаштовано.');
        return;
      }
      setBusy(provider);
      try {
        setOAuthDeviceCookie(deviceId);
        const { getSupabaseAuthBrowser } = await import('@/lib/supabaseAuthBrowser');
        const client = getSupabaseAuthBrowser();
        const safeNext = sanitizeNextPath(nextPath);
        const redirectTo = `${window.location.origin}/auth/callback?next=${encodeURIComponent(safeNext)}`;
        const { error: oauthError } = await client.auth.signInWithOAuth({
          provider,
          options: { redirectTo },
        });
        if (oauthError) {
          setError(
            mapAuthError(
              oauthError.message,
              provider === 'google'
                ? 'Не вдалося розпочати вхід через Google.'
                : 'Не вдалося розпочати вхід через Apple.',
            ),
          );
          setBusy(null);
        }
        // У разі успіху браузер переходить на сторінку провайдера.
      } catch {
        setError('Не вдалося розпочати вхід. Перевірте з’єднання та спробуйте ще раз.');
        setBusy(null);
      }
    },
    [deviceId, nextPath],
  );

  const handleEmailSubmit = useCallback(async () => {
    setError(null);
    setNotice(null);
    const normalized = normalizeEmail(email);
    if (!normalized) {
      setError('Введіть коректну email-адресу, наприклад driver@ukr.net.');
      return;
    }
    if ((emailMode === 'password' || emailMode === 'signup') && !isValidPassword(password)) {
      setError('Пароль має містити щонайменше 6 символів.');
      return;
    }
    if (!isSupabaseAuthBrowserConfigured()) {
      setError('Вхід тимчасово недоступний: Supabase Auth не налаштовано.');
      return;
    }

    setBusy('email');
    try {
      setOAuthDeviceCookie(deviceId);
      const { getSupabaseAuthBrowser } = await import('@/lib/supabaseAuthBrowser');
      const client = getSupabaseAuthBrowser();
      const safeNext = sanitizeNextPath(nextPath);
      const emailRedirectTo = `${window.location.origin}/auth/callback?next=${encodeURIComponent(safeNext)}`;

      if (emailMode === 'magic') {
        const { error: otpError } = await client.auth.signInWithOtp({
          email: normalized,
          options: { emailRedirectTo, shouldCreateUser: true },
        });
        if (otpError) {
          setError(mapAuthError(otpError.message, 'Не вдалося надіслати лист. Спробуйте ще раз.'));
        } else {
          setNotice(`Ми надіслали магічне посилання на ${normalized}. Перевірте пошту та перейдіть за ним.`);
        }
        return;
      }

      if (emailMode === 'signup') {
        const { data, error: signUpError } = await client.auth.signUp({
          email: normalized,
          password,
          options: { emailRedirectTo },
        });
        if (signUpError) {
          setError(mapAuthError(signUpError.message, 'Не вдалося створити акаунт. Спробуйте ще раз.'));
        } else if (data.session) {
          await finishWithAuthProfile();
        } else {
          setNotice(`Ми надіслали лист для підтвердження на ${normalized}. Перевірте пошту.`);
        }
        return;
      }

      const { error: signInError } = await client.auth.signInWithPassword({
        email: normalized,
        password,
      });
      if (signInError) {
        setError(mapAuthError(signInError.message, 'Не вдалося увійти. Перевірте дані та спробуйте ще раз.'));
        return;
      }
      await finishWithAuthProfile();
    } catch (caught) {
      setError(
        caught instanceof Error
          ? caught.message
          : 'Не вдалося виконати вхід. Перевірте з’єднання та спробуйте ще раз.',
      );
    } finally {
      setBusy(null);
    }
  }, [deviceId, email, emailMode, finishWithAuthProfile, nextPath, password]);

  const handleSendPhoneCode = useCallback(async () => {
    setError(null);
    setNotice(null);
    const normalized = normalizeUkrainianPhone(phone);
    if (!normalized) {
      setError('Введіть український номер у форматі +380 XX XXX XX XX.');
      return;
    }
    if (!isSupabaseAuthBrowserConfigured()) {
      setError('Вхід тимчасово недоступний: Supabase Auth не налаштовано.');
      return;
    }
    setBusy('phone');
    try {
      const { getSupabaseAuthBrowser } = await import('@/lib/supabaseAuthBrowser');
      const client = getSupabaseAuthBrowser();
      const { error: otpError } = await client.auth.signInWithOtp({ phone: normalized });
      if (otpError) {
        if (isSmsUnavailableError(otpError.message) || /sms|phone/i.test(otpError.message)) {
          setError(
            'SMS-підтвердження зараз недоступне. Скористайтеся безкоштовним входом через Telegram-бота або Email.',
          );
        } else {
          setError(mapAuthError(otpError.message, 'Не вдалося надіслати SMS-код. Спробуйте ще раз.'));
        }
        return;
      }
      setPhoneStep('otp');
      setOtp('');
      setNotice(`Код підтвердження надіслано на ${normalized}.`);
    } catch {
      setError('Не вдалося надіслати код. Перевірте з’єднання та спробуйте ще раз.');
    } finally {
      setBusy(null);
    }
  }, [phone]);

  const handleVerifyPhoneCode = useCallback(async () => {
    setError(null);
    setNotice(null);
    const normalized = normalizeUkrainianPhone(phone);
    if (!normalized) {
      setError('Введіть український номер у форматі +380 XX XXX XX XX.');
      return;
    }
    if (!isValidOtpCode(otp)) {
      setError('Введіть 6-значний код із SMS.');
      return;
    }
    setBusy('otp');
    try {
      const { getSupabaseAuthBrowser } = await import('@/lib/supabaseAuthBrowser');
      const client = getSupabaseAuthBrowser();
      const { error: verifyError } = await client.auth.verifyOtp({
        phone: normalized,
        token: otp.trim(),
        type: 'sms',
      });
      if (verifyError) {
        setError(mapAuthError(verifyError.message, 'Невірний або прострочений код. Спробуйте ще раз.'));
        return;
      }
      await finishWithAuthProfile();
    } catch (caught) {
      setError(
        caught instanceof Error
          ? caught.message
          : 'Не вдалося підтвердити код. Спробуйте ще раз.',
      );
    } finally {
      setBusy(null);
    }
  }, [finishWithAuthProfile, otp, phone]);

  const handleTelegramStart = useCallback(async () => {
    setError(null);
    setNotice(null);
    setBusy('telegram');
    const response = await startTelegramDeepLink(deviceId, false);
    if (!response.ok || !response.deepLink) {
      setError(response.error ?? 'Не вдалося підготувати вхід через Telegram.');
      setBusy(null);
      return;
    }
    setTelegramLink(response.deepLink);
    setTelegramPending(true);
    setBusy(null);
    try {
      window.open(response.deepLink, '_blank', 'noopener,noreferrer');
    } catch {
      // Відкриття вкладки заблоковано — користувач скористається кнопкою-посиланням.
    }
  }, [deviceId]);

  useEffect(() => {
    if (!open || !telegramPending) return;
    let cancelled = false;
    let failures = 0;

    const tick = async () => {
      const result = await pollTelegramDeepLink(deviceId);
      if (cancelled) return;
      if (result.status === 'completed' && result.profile && result.deviceId && result.linked) {
        setTelegramPending(false);
        onAuthenticated({
          profile: result.profile,
          deviceId: result.deviceId,
          linked: result.linked,
          mode: result.mode ?? 'login',
        });
        return;
      }
      if (result.status === 'expired') {
        setTelegramPending(false);
        setTelegramLink(null);
        setError('Час на підтвердження вийшов. Спробуйте увійти через Telegram ще раз.');
        return;
      }
      if (result.status === 'error') {
        failures += 1;
        if (failures >= 4) {
          setTelegramPending(false);
          setError(result.error ?? 'Не вдалося перевірити статус входу. Спробуйте ще раз.');
        }
      } else {
        failures = 0;
      }
    };

    const initial = window.setTimeout(() => {
      void tick();
    }, 1500);
    const interval = window.setInterval(() => {
      void tick();
    }, 2500);

    return () => {
      cancelled = true;
      window.clearTimeout(initial);
      window.clearInterval(interval);
    };
  }, [deviceId, onAuthenticated, open, telegramPending]);

  const handlePhantom = useCallback(async () => {
    setError(null);
    setNotice(null);
    setPhantomHint(false);
    const provider = detectPhantomProvider();
    if (!provider) {
      setPhantomHint(true);
      return;
    }
    setBusy('phantom');
    try {
      const payload = await signInWithPhantomWallet();
      const verification = await verifyPhantomAuth({ ...payload, deviceId });
      if (!verification.ok || !verification.result) {
        setError(verification.error ?? 'Не вдалося підтвердити підпис Phantom.');
        return;
      }
      onAuthenticated({
        profile: verification.result.profile,
        deviceId: verification.result.deviceId,
        linked: verification.result.linked,
        mode: verification.result.mode,
      });
    } catch (caught) {
      setError(
        caught instanceof Error
          ? caught.message
          : 'Не вдалося увійти через Phantom. Спробуйте ще раз.',
      );
    } finally {
      setBusy(null);
    }
  }, [deviceId, onAuthenticated]);

  if (!open) return null;

  const isBusy = busy !== null;

  return (
    <div
      className="fixed inset-0 z-[70] flex items-end justify-center bg-slate-950/55 p-0 backdrop-blur-sm sm:items-center sm:p-4"
      role="dialog"
      aria-modal="true"
      aria-labelledby="auth-modal-title"
      onMouseDown={(event) => {
        if (event.target === event.currentTarget) onClose();
      }}
    >
      <div className="max-h-[94vh] w-full overflow-y-auto rounded-t-3xl bg-white shadow-2xl ring-1 ring-slate-200 sm:max-w-md sm:rounded-3xl">
        <div className="sticky top-0 z-10 flex items-start justify-between gap-3 border-b border-slate-100 bg-white/95 px-5 pb-4 pt-5 backdrop-blur">
          <div>
            <h2 id="auth-modal-title" className="text-lg font-extrabold tracking-tight text-slate-900">
              Вхід у Vialy UA
            </h2>
            <p className="mt-1 text-xs leading-relaxed text-slate-500">
              Збережіть бали, ранг і прогрес та увійдіть з іншого пристрою. Карта працює й без входу.
            </p>
          </div>
          <button
            ref={closeButtonRef}
            type="button"
            onClick={onClose}
            aria-label="Закрити вікно входу"
            className="flex h-9 w-9 shrink-0 items-center justify-center rounded-full text-slate-500 transition hover:bg-slate-100 hover:text-slate-800 focus:outline-none focus-visible:ring-2 focus-visible:ring-blue-400"
          >
            <X className="h-5 w-5" aria-hidden="true" />
          </button>
        </div>

        <div className="space-y-4 px-5 pb-6 pt-4">
          {!isSupabaseAuthBrowserConfigured() && (
            <div className="flex items-start gap-2 rounded-xl border border-amber-200 bg-amber-50 px-3 py-2.5 text-xs text-amber-800">
              <AlertCircle className="mt-0.5 h-4 w-4 shrink-0" aria-hidden="true" />
              <span>Вхід тимчасово недоступний: Supabase Auth не налаштовано. Оцінювати дороги можна й анонімно.</span>
            </div>
          )}

          {error && (
            <div
              role="alert"
              className="flex items-start gap-2 rounded-xl border border-red-200 bg-red-50 px-3 py-2.5 text-xs font-medium text-red-700"
            >
              <AlertCircle className="mt-0.5 h-4 w-4 shrink-0" aria-hidden="true" />
              <span>{error}</span>
            </div>
          )}

          {notice && (
            <div
              role="status"
              className="flex items-start gap-2 rounded-xl border border-emerald-200 bg-emerald-50 px-3 py-2.5 text-xs font-medium text-emerald-700"
            >
              <CheckCircle2 className="mt-0.5 h-4 w-4 shrink-0" aria-hidden="true" />
              <span>{notice}</span>
            </div>
          )}

          <div className="grid grid-cols-2 gap-2.5">
            <button
              type="button"
              onClick={() => void handleOAuth('google')}
              disabled={isBusy}
              className="flex h-11 items-center justify-center gap-2 rounded-xl border border-slate-200 bg-white px-3 text-sm font-semibold text-slate-800 shadow-sm transition hover:border-slate-300 hover:bg-slate-50 focus:outline-none focus-visible:ring-2 focus-visible:ring-blue-400 disabled:cursor-not-allowed disabled:opacity-60"
            >
              {busy === 'google' ? (
                <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" />
              ) : (
                <span className="text-base font-black text-[#4285F4]" aria-hidden="true">G</span>
              )}
              Продовжити з Google
            </button>
            <button
              type="button"
              onClick={() => void handleOAuth('apple')}
              disabled={isBusy}
              className="flex h-11 items-center justify-center gap-2 rounded-xl border border-slate-900 bg-slate-900 px-3 text-sm font-semibold text-white shadow-sm transition hover:bg-slate-800 focus:outline-none focus-visible:ring-2 focus-visible:ring-blue-400 disabled:cursor-not-allowed disabled:opacity-60"
            >
              {busy === 'apple' ? (
                <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" />
              ) : (
                <span className="text-base font-black" aria-hidden="true"></span>
              )}
              Продовжити з Apple
            </button>
          </div>

          <div className="relative flex items-center gap-3">
            <span className="h-px flex-1 bg-slate-200" />
            <span className="text-[11px] font-semibold uppercase tracking-wider text-slate-400">або</span>
            <span className="h-px flex-1 bg-slate-200" />
          </div>

          <div className="grid grid-cols-2 gap-1 rounded-xl bg-slate-100 p-1">
            <button
              type="button"
              onClick={() => {
                setTab('email');
                setError(null);
                setNotice(null);
              }}
              className={`flex h-10 items-center justify-center gap-1.5 rounded-lg text-sm font-semibold transition ${
                tab === 'email' ? 'bg-white text-slate-900 shadow-sm' : 'text-slate-500 hover:text-slate-700'
              }`}
            >
              <Mail className="h-4 w-4" aria-hidden="true" />
              Email
            </button>
            <button
              type="button"
              onClick={() => {
                setTab('phone');
                setError(null);
                setNotice(null);
              }}
              className={`flex h-10 items-center justify-center gap-1.5 rounded-lg text-sm font-semibold transition ${
                tab === 'phone' ? 'bg-white text-slate-900 shadow-sm' : 'text-slate-500 hover:text-slate-700'
              }`}
            >
              <Phone className="h-4 w-4" aria-hidden="true" />
              Номер телефону
            </button>
          </div>

          {tab === 'email' ? (
            <div className="space-y-3">
              <div className="flex gap-1.5 text-[11px] font-semibold">
                {(
                  [
                    ['magic', 'Магічне посилання'],
                    ['password', 'Пароль'],
                    ['signup', 'Реєстрація'],
                  ] as const
                ).map(([mode, label]) => (
                  <button
                    key={mode}
                    type="button"
                    onClick={() => {
                      setEmailMode(mode);
                      setError(null);
                      setNotice(null);
                    }}
                    className={`rounded-full px-2.5 py-1 transition ${
                      emailMode === mode
                        ? 'bg-blue-600 text-white'
                        : 'bg-slate-100 text-slate-600 hover:bg-slate-200'
                    }`}
                  >
                    {label}
                  </button>
                ))}
              </div>
              <input
                type="email"
                inputMode="email"
                autoComplete="email"
                value={email}
                onChange={(event) => setEmail(event.target.value)}
                placeholder="driver@ukr.net"
                aria-label="Email"
                className="h-11 w-full rounded-xl border border-slate-200 bg-slate-50 px-3.5 text-sm text-slate-900 outline-none transition focus:border-blue-400 focus:bg-white focus:ring-2 focus:ring-blue-100"
              />
              {emailMode !== 'magic' && (
                <input
                  type="password"
                  autoComplete={emailMode === 'signup' ? 'new-password' : 'current-password'}
                  value={password}
                  onChange={(event) => setPassword(event.target.value)}
                  placeholder="Пароль (мінімум 6 символів)"
                  aria-label="Пароль"
                  className="h-11 w-full rounded-xl border border-slate-200 bg-slate-50 px-3.5 text-sm text-slate-900 outline-none transition focus:border-blue-400 focus:bg-white focus:ring-2 focus:ring-blue-100"
                />
              )}
              <button
                type="button"
                onClick={() => void handleEmailSubmit()}
                disabled={isBusy}
                className="flex h-11 w-full items-center justify-center gap-2 rounded-xl bg-blue-600 px-4 text-sm font-bold text-white shadow-sm transition hover:bg-blue-700 focus:outline-none focus-visible:ring-2 focus-visible:ring-blue-400 disabled:cursor-not-allowed disabled:opacity-60"
              >
                {busy === 'email' && <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" />}
                {emailMode === 'magic'
                  ? 'Надіслати магічне посилання'
                  : emailMode === 'signup'
                    ? 'Створити акаунт'
                    : 'Увійти з паролем'}
              </button>
            </div>
          ) : (
            <div className="space-y-3">
              <input
                type="tel"
                inputMode="tel"
                autoComplete="tel"
                value={phone}
                onChange={(event) => {
                  setPhone(event.target.value);
                  if (phoneStep === 'otp') setPhoneStep('phone');
                }}
                placeholder="+380 XX XXX XX XX"
                aria-label="Номер телефону"
                className="h-11 w-full rounded-xl border border-slate-200 bg-slate-50 px-3.5 text-sm text-slate-900 outline-none transition focus:border-blue-400 focus:bg-white focus:ring-2 focus:ring-blue-100"
              />
              {phoneStep === 'phone' ? (
                <button
                  type="button"
                  onClick={() => void handleSendPhoneCode()}
                  disabled={isBusy}
                  className="flex h-11 w-full items-center justify-center gap-2 rounded-xl bg-blue-600 px-4 text-sm font-bold text-white shadow-sm transition hover:bg-blue-700 focus:outline-none focus-visible:ring-2 focus-visible:ring-blue-400 disabled:cursor-not-allowed disabled:opacity-60"
                >
                  {busy === 'phone' && <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" />}
                  Отримати SMS-код
                </button>
              ) : (
                <>
                  <input
                    type="text"
                    inputMode="numeric"
                    autoComplete="one-time-code"
                    maxLength={6}
                    value={otp}
                    onChange={(event) => setOtp(event.target.value.replace(/\D/g, '').slice(0, 6))}
                    placeholder="6-значний код"
                    aria-label="Код із SMS"
                    className="h-11 w-full rounded-xl border border-slate-200 bg-slate-50 px-3.5 text-center text-base font-bold tracking-[0.35em] text-slate-900 outline-none transition focus:border-blue-400 focus:bg-white focus:ring-2 focus:ring-blue-100"
                  />
                  <button
                    type="button"
                    onClick={() => void handleVerifyPhoneCode()}
                    disabled={isBusy}
                    className="flex h-11 w-full items-center justify-center gap-2 rounded-xl bg-blue-600 px-4 text-sm font-bold text-white shadow-sm transition hover:bg-blue-700 focus:outline-none focus-visible:ring-2 focus-visible:ring-blue-400 disabled:cursor-not-allowed disabled:opacity-60"
                  >
                    {busy === 'otp' && <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" />}
                    Підтвердити код
                  </button>
                  <button
                    type="button"
                    onClick={() => setPhoneStep('phone')}
                    className="w-full text-center text-xs font-semibold text-slate-500 transition hover:text-slate-700"
                  >
                    Змінити номер або надіслати код ще раз
                  </button>
                </>
              )}
            </div>
          )}

          <p className="rounded-xl bg-slate-50 px-3 py-2 text-[11px] leading-relaxed text-slate-500">
            Якщо SMS-провайдер не підключено, скористайтеся безкоштовним входом через Telegram-бота або Email.
          </p>

          <div className="space-y-2.5">
            <button
              type="button"
              onClick={() => void handleTelegramStart()}
              disabled={isBusy}
              className="flex h-11 w-full items-center justify-center gap-2 rounded-xl border border-sky-200 bg-sky-50 px-4 text-sm font-bold text-sky-800 shadow-sm transition hover:border-sky-300 hover:bg-sky-100 focus:outline-none focus-visible:ring-2 focus-visible:ring-sky-400 disabled:cursor-not-allowed disabled:opacity-60"
            >
              {busy === 'telegram' ? (
                <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" />
              ) : (
                <Send className="h-4 w-4" aria-hidden="true" />
              )}
              ✈️ Увійти через Telegram
            </button>

            {telegramPending && (
              <div className="rounded-xl border border-sky-200 bg-sky-50/70 px-3 py-2.5 text-xs text-sky-900">
                <div className="flex items-center gap-2 font-semibold">
                  <Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden="true" />
                  Очікуємо підтвердження в Telegram…
                </div>
                <p className="mt-1 leading-relaxed text-sky-800">
                  Відкрийте бота, натисніть «📱 Підтвердити номер телефону» — вхід завершиться автоматично.
                </p>
                {telegramLink && (
                  <a
                    href={telegramLink}
                    target="_blank"
                    rel="noreferrer"
                    className="mt-2 inline-flex items-center gap-1 font-bold text-sky-700 underline decoration-sky-300 underline-offset-2 hover:text-sky-900"
                  >
                    Відкрити Telegram-бота <ExternalLink className="h-3 w-3" aria-hidden="true" />
                  </a>
                )}
              </div>
            )}

            <button
              type="button"
              onClick={() => void handlePhantom()}
              disabled={isBusy}
              className="flex h-11 w-full items-center justify-center gap-2 rounded-xl border border-violet-200 bg-violet-50 px-4 text-sm font-bold text-violet-800 shadow-sm transition hover:border-violet-300 hover:bg-violet-100 focus:outline-none focus-visible:ring-2 focus-visible:ring-violet-400 disabled:cursor-not-allowed disabled:opacity-60"
            >
              {busy === 'phantom' ? (
                <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" />
              ) : (
                <Wallet className="h-4 w-4" aria-hidden="true" />
              )}
              👻 Підключити Phantom
            </button>

            {phantomHint && (
              <div className="rounded-xl border border-violet-200 bg-violet-50/70 px-3 py-2.5 text-xs text-violet-900">
                <p className="font-semibold">Phantom не знайдено в цьому браузері.</p>
                <p className="mt-1 leading-relaxed text-violet-800">
                  Встановіть розширення Phantom або відкрийте Vialy UA у застосунку Phantom на телефоні.
                </p>
                <div className="mt-2 flex flex-wrap gap-2">
                  <a
                    href={PHANTOM_DOWNLOAD_URL}
                    target="_blank"
                    rel="noreferrer"
                    className="inline-flex items-center gap-1 rounded-lg bg-violet-700 px-2.5 py-1.5 font-bold text-white transition hover:bg-violet-800"
                  >
                    Встановити Phantom <ExternalLink className="h-3 w-3" aria-hidden="true" />
                  </a>
                  <button
                    type="button"
                    onClick={() => {
                      window.location.href = buildPhantomBrowseDeepLink(window.location.href);
                    }}
                    className="inline-flex items-center gap-1 rounded-lg border border-violet-300 bg-white px-2.5 py-1.5 font-bold text-violet-800 transition hover:bg-violet-100"
                  >
                    Відкрити в застосунку <ExternalLink className="h-3 w-3" aria-hidden="true" />
                  </button>
                </div>
              </div>
            )}
          </div>

          <p className="text-center text-[11px] leading-relaxed text-slate-400">
            Вхід не обов’язковий: ви можете оцінювати дороги анонімно, а пізніше перенести бали в акаунт.
          </p>
        </div>
      </div>
    </div>
  );
}
