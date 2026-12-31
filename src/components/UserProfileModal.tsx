'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import {
  AlertCircle,
  CheckCircle2,
  ExternalLink,
  Loader2,
  LogOut,
  Mail,
  Phone,
  Send,
  ShieldCheck,
  Wallet,
  X,
} from 'lucide-react';
import {
  formatUkrainianPhone,
  isSyntheticAuthEmail,
} from '@/lib/authValidation';
import {
  pollTelegramDeepLink,
  startTelegramDeepLink,
  verifyPhantomAuth,
  type AuthProfileResult,
  type LinkedAccounts,
} from '@/services/authService';
import { getDriverRank, getNextDriverRank } from '@/services/gamificationService';
import {
  detectPhantomProvider,
  signInWithPhantomWallet,
} from '@/services/phantomWallet';
import type { DriverProfile } from '@/types/gamification';

interface UserProfileModalProps {
  open: boolean;
  onClose: () => void;
  profile: DriverProfile | null;
  deviceId: string | null;
  linked: LinkedAccounts | null;
  onProfileSync: (result: AuthProfileResult) => void;
  onLogout: () => void | Promise<void>;
}

function shortenWallet(wallet: string): string {
  if (wallet.length <= 12) return wallet;
  return `${wallet.slice(0, 5)}…${wallet.slice(-5)}`;
}

function pluralizeReports(count: number): string {
  const mod10 = count % 10;
  const mod100 = count % 100;
  if (mod10 === 1 && mod100 !== 11) return 'оцінена дорога';
  if (mod10 >= 2 && mod10 <= 4 && (mod100 < 12 || mod100 > 14)) return 'оцінені дороги';
  return 'оцінених доріг';
}

function AccountRow({
  icon,
  label,
  value,
  connected,
  action,
}: {
  icon: React.ReactNode;
  label: string;
  value: string;
  connected: boolean;
  action?: React.ReactNode;
}) {
  return (
    <div className="flex items-center justify-between gap-3 rounded-2xl border border-slate-100 bg-slate-50/70 px-3 py-2.5">
      <div className="flex min-w-0 items-center gap-2.5">
        <span
          className={`flex h-8 w-8 shrink-0 items-center justify-center rounded-xl ${
            connected ? 'bg-emerald-100 text-emerald-700' : 'bg-slate-200/70 text-slate-500'
          }`}
        >
          {icon}
        </span>
        <div className="min-w-0">
          <div className="text-[10px] font-semibold uppercase tracking-wider text-slate-400">
            {label}
          </div>
          <div className={`truncate text-sm font-semibold ${connected ? 'text-slate-900' : 'text-slate-500'}`}>
            {value}
          </div>
        </div>
      </div>
      <div className="shrink-0">{action ?? (
        <span
          className={`rounded-full px-2 py-1 text-[10px] font-bold ${
            connected ? 'bg-emerald-100 text-emerald-700' : 'bg-slate-200 text-slate-500'
          }`}
        >
          {connected ? 'Прив’язано' : 'Немає'}
        </span>
      )}</div>
    </div>
  );
}

export default function UserProfileModal({
  open,
  onClose,
  profile,
  deviceId,
  linked,
  onProfileSync,
  onLogout,
}: UserProfileModalProps) {
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [telegramPending, setTelegramPending] = useState(false);
  const [telegramLink, setTelegramLink] = useState<string | null>(null);
  const [phantomBusy, setPhantomBusy] = useState(false);
  const [logoutBusy, setLogoutBusy] = useState(false);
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

  useEffect(() => {
    if (!open || !telegramPending || !deviceId) return;
    let cancelled = false;
    let failures = 0;

    const tick = async () => {
      const result = await pollTelegramDeepLink(deviceId);
      if (cancelled) return;
      if (result.status === 'completed' && result.profile && result.deviceId && result.linked) {
        setTelegramPending(false);
        setTelegramLink(null);
        setNotice('Telegram успішно прив’язано до акаунта.');
        onProfileSync({
          profile: result.profile,
          deviceId: result.deviceId,
          linked: result.linked,
        });
        return;
      }
      if (result.status === 'expired') {
        setTelegramPending(false);
        setTelegramLink(null);
        setError('Час на підтвердження вийшов. Спробуйте прив’язати Telegram ще раз.');
        return;
      }
      if (result.status === 'error') {
        failures += 1;
        if (failures >= 4) {
          setTelegramPending(false);
          setError(result.error ?? 'Не вдалося перевірити статус прив’язки Telegram.');
        }
      } else {
        failures = 0;
      }
    };

    const initial = window.setTimeout(() => void tick(), 1500);
    const interval = window.setInterval(() => void tick(), 2500);
    return () => {
      cancelled = true;
      window.clearTimeout(initial);
      window.clearInterval(interval);
    };
  }, [deviceId, onProfileSync, open, telegramPending]);

  const handleLinkTelegram = useCallback(async () => {
    setError(null);
    setNotice(null);
    if (!deviceId) return;
    const response = await startTelegramDeepLink(deviceId, true);
    if (!response.ok || !response.deepLink) {
      setError(response.error ?? 'Не вдалося підготувати прив’язку Telegram.');
      return;
    }
    setTelegramLink(response.deepLink);
    setTelegramPending(true);
    try {
      window.open(response.deepLink, '_blank', 'noopener,noreferrer');
    } catch {
      // Користувач відкриє посилання кнопкою.
    }
  }, [deviceId]);

  const handleLinkPhantom = useCallback(async () => {
    setError(null);
    setNotice(null);
    if (!deviceId) return;
    if (!detectPhantomProvider()) {
      setError(
        'Phantom не знайдено. Встановіть розширення або відкрийте сайт у застосунку Phantom.',
      );
      return;
    }
    setPhantomBusy(true);
    try {
      const payload = await signInWithPhantomWallet();
      const verification = await verifyPhantomAuth({ ...payload, deviceId });
      if (!verification.ok || !verification.result) {
        setError(verification.error ?? 'Не вдалося підтвердити підпис Phantom.');
        return;
      }
      setNotice('Гаманець Phantom прив’язано до акаунта.');
      onProfileSync({
        profile: verification.result.profile,
        deviceId: verification.result.deviceId,
        linked: verification.result.linked,
      });
    } catch (caught) {
      setError(
        caught instanceof Error
          ? caught.message
          : 'Не вдалося прив’язати Phantom. Спробуйте ще раз.',
      );
    } finally {
      setPhantomBusy(false);
    }
  }, [deviceId, onProfileSync]);

  const handleLogoutClick = useCallback(async () => {
    setLogoutBusy(true);
    setError(null);
    try {
      await onLogout();
    } catch {
      setError('Не вдалося вийти з акаунта. Спробуйте ще раз.');
      setLogoutBusy(false);
    }
  }, [onLogout]);

  if (!open || !profile) return null;

  const rank = getDriverRank(profile.reportsCount);
  const nextRank = getNextDriverRank(profile.reportsCount);
  const emailDisplay = linked?.email && !isSyntheticAuthEmail(linked.email)
    ? linked.email
    : 'Не прив’язано';
  const phoneDisplay = linked?.phone
    ? formatUkrainianPhone(linked.phone)
    : 'Не підтверджено';
  const telegramConnected = Boolean(linked?.telegramId);
  const telegramDisplay = linked?.telegramId
    ? linked.telegramUsername
      ? `@${linked.telegramUsername}`
      : `ID ${linked.telegramId}`
    : 'Не прив’язано';
  const phantomConnected = Boolean(linked?.phantomWallet);
  const avatarUrl = linked?.avatarUrl ?? '';

  return (
    <div
      className="fixed inset-0 z-[70] flex items-end justify-center bg-slate-950/55 p-0 backdrop-blur-sm sm:items-center sm:p-4"
      role="dialog"
      aria-modal="true"
      aria-labelledby="profile-modal-title"
      onMouseDown={(event) => {
        if (event.target === event.currentTarget) onClose();
      }}
    >
      <div className="max-h-[94vh] w-full overflow-y-auto rounded-t-3xl bg-white shadow-2xl ring-1 ring-slate-200 sm:max-w-md sm:rounded-3xl">
        <div className="sticky top-0 z-10 flex items-start justify-between gap-3 border-b border-slate-100 bg-white/95 px-5 pb-4 pt-5 backdrop-blur">
          <div className="flex min-w-0 items-center gap-3">
            {avatarUrl ? (
              // eslint-disable-next-line @next/next/no-img-element
              <img
                src={avatarUrl}
                alt=""
                referrerPolicy="no-referrer"
                className="h-12 w-12 shrink-0 rounded-2xl object-cover ring-2 ring-blue-100"
              />
            ) : (
              <span className="flex h-12 w-12 shrink-0 items-center justify-center rounded-2xl bg-gradient-to-br from-blue-500 to-sky-400 text-lg font-black text-white shadow-sm">
                {profile.nickname.trim().slice(0, 1).toUpperCase() || 'В'}
              </span>
            )}
            <div className="min-w-0">
              <h2 id="profile-modal-title" className="truncate text-lg font-extrabold tracking-tight text-slate-900">
                {profile.nickname}
              </h2>
              <div className="mt-0.5 flex flex-wrap items-center gap-1.5 text-xs text-slate-500">
                <span className="font-semibold text-blue-700">{rank.label}</span>
                <span>·</span>
                <span>{profile.weeklyPoints} балів цього тижня</span>
              </div>
            </div>
          </div>
          <button
            ref={closeButtonRef}
            type="button"
            onClick={onClose}
            aria-label="Закрити особистий кабінет"
            className="flex h-9 w-9 shrink-0 items-center justify-center rounded-full text-slate-500 transition hover:bg-slate-100 hover:text-slate-800 focus:outline-none focus-visible:ring-2 focus-visible:ring-blue-400"
          >
            <X className="h-5 w-5" aria-hidden="true" />
          </button>
        </div>

        <div className="space-y-4 px-5 pb-6 pt-4">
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
            <div className="rounded-2xl border border-blue-100 bg-blue-50/70 px-3.5 py-3">
              <div className="text-[10px] font-bold uppercase tracking-wider text-blue-500">Бали</div>
              <div className="mt-1 text-2xl font-black leading-none tabular-nums text-blue-800">
                {profile.points}
              </div>
            </div>
            <div className="rounded-2xl border border-amber-100 bg-amber-50/70 px-3.5 py-3">
              <div className="text-[10px] font-bold uppercase tracking-wider text-amber-600">Ранг</div>
              <div className="mt-1 text-base font-extrabold leading-tight text-amber-900">
                {rank.label}
              </div>
            </div>
            <div className="rounded-2xl border border-slate-100 bg-slate-50/70 px-3.5 py-3">
              <div className="text-[10px] font-bold uppercase tracking-wider text-slate-400">
                Перевірені дороги
              </div>
              <div className="mt-1 text-2xl font-black leading-none tabular-nums text-slate-900">
                {profile.reportsCount}
              </div>
            </div>
            <div className="rounded-2xl border border-emerald-100 bg-emerald-50/70 px-3.5 py-3">
              <div className="text-[10px] font-bold uppercase tracking-wider text-emerald-600">
                Корисні голоси
              </div>
              <div className="mt-1 text-2xl font-black leading-none tabular-nums text-emerald-800">
                {profile.helpfulVotes}
              </div>
            </div>
          </div>

          {nextRank && (
            <p className="rounded-xl bg-slate-50 px-3 py-2 text-[11px] leading-relaxed text-slate-500">
              До наступного рангу <span className="font-semibold text-slate-700">{nextRank.label}</span>{' '}
              залишилося {Math.max(0, nextRank.minReports - profile.reportsCount)}{' '}
              {pluralizeReports(Math.max(0, nextRank.minReports - profile.reportsCount))}.
            </p>
          )}

          <div>
            <div className="mb-2 flex items-center gap-1.5 px-1 text-[11px] font-bold uppercase tracking-wider text-slate-400">
              <ShieldCheck className="h-3.5 w-3.5" aria-hidden="true" />
              Прив’язані акаунти
            </div>
            <div className="space-y-2">
              <AccountRow
                icon={<Mail className="h-4 w-4" aria-hidden="true" />}
                label="Email"
                value={emailDisplay}
                connected={Boolean(linked?.email && !isSyntheticAuthEmail(linked.email))}
              />
              <AccountRow
                icon={<Phone className="h-4 w-4" aria-hidden="true" />}
                label="Телефон"
                value={phoneDisplay}
                connected={Boolean(linked?.phone)}
              />
              <AccountRow
                icon={<Send className="h-4 w-4" aria-hidden="true" />}
                label="Telegram"
                value={telegramDisplay}
                connected={telegramConnected}
                action={
                  telegramConnected ? undefined : (
                    <button
                      type="button"
                      onClick={() => void handleLinkTelegram()}
                      disabled={telegramPending}
                      className="inline-flex items-center gap-1 rounded-lg border border-sky-200 bg-sky-50 px-2.5 py-1.5 text-[11px] font-bold text-sky-800 transition hover:bg-sky-100 disabled:opacity-60"
                    >
                      {telegramPending && <Loader2 className="h-3 w-3 animate-spin" aria-hidden="true" />}
                      Прив’язати
                    </button>
                  )
                }
              />
              <AccountRow
                icon={<Wallet className="h-4 w-4" aria-hidden="true" />}
                label="Phantom"
                value={phantomConnected && linked?.phantomWallet ? shortenWallet(linked.phantomWallet) : 'Не прив’язано'}
                connected={phantomConnected}
                action={
                  phantomConnected ? undefined : (
                    <button
                      type="button"
                      onClick={() => void handleLinkPhantom()}
                      disabled={phantomBusy}
                      className="inline-flex items-center gap-1 rounded-lg border border-violet-200 bg-violet-50 px-2.5 py-1.5 text-[11px] font-bold text-violet-800 transition hover:bg-violet-100 disabled:opacity-60"
                    >
                      {phantomBusy && <Loader2 className="h-3 w-3 animate-spin" aria-hidden="true" />}
                      Прив’язати
                    </button>
                  )
                }
              />
            </div>

            {telegramPending && (
              <div className="mt-2 rounded-xl border border-sky-200 bg-sky-50/70 px-3 py-2.5 text-xs text-sky-900">
                <div className="flex items-center gap-2 font-semibold">
                  <Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden="true" />
                  Очікуємо підтвердження в Telegram…
                </div>
                <p className="mt-1 leading-relaxed text-sky-800">
                  Відкрийте бота, натисніть «📱 Підтвердити номер телефону» — прив’язка завершиться автоматично.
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
          </div>

          <button
            type="button"
            onClick={() => void handleLogoutClick()}
            disabled={logoutBusy}
            className="flex h-11 w-full items-center justify-center gap-2 rounded-xl border border-red-200 bg-red-50 px-4 text-sm font-bold text-red-700 transition hover:border-red-300 hover:bg-red-100 focus:outline-none focus-visible:ring-2 focus-visible:ring-red-400 disabled:cursor-not-allowed disabled:opacity-60"
          >
            {logoutBusy ? (
              <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" />
            ) : (
              <LogOut className="h-4 w-4" aria-hidden="true" />
            )}
            Вийти з акаунту
          </button>

          <p className="text-center text-[11px] leading-relaxed text-slate-400">
            Після виходу на цьому пристрої створюється новий анонімний профіль. Бали акаунта залишаються збереженими.
          </p>
        </div>
      </div>
    </div>
  );
}
