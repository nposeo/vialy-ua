'use client';

import { ChevronDown, User } from 'lucide-react';
import type { LinkedAccounts } from '@/services/authService';
import { getDriverRank } from '@/services/gamificationService';
import type { DriverProfile } from '@/types/gamification';

interface AuthAccountButtonProps {
  authenticated: boolean;
  profile: DriverProfile | null;
  linked: LinkedAccounts | null;
  onOpenAuth: () => void;
  onOpenProfile: () => void;
}

/** Кнопка акаунта у правому стеку інструментів: «👤 Увійти» або аватар + позивний + ранг. */
export default function AuthAccountButton({
  authenticated,
  profile,
  linked,
  onOpenAuth,
  onOpenProfile,
}: AuthAccountButtonProps) {
  if (authenticated && profile) {
    const rank = getDriverRank(profile.reportsCount);
    const avatarUrl = linked?.avatarUrl ?? '';
    return (
      <button
        type="button"
        onClick={onOpenProfile}
        aria-label={`Особистий кабінет: ${profile.nickname}, ${rank.label}`}
        title="Особистий кабінет"
        className="flex h-10 items-center gap-2 rounded-full border border-blue-200 bg-white/95 pl-1.5 pr-2.5 text-left shadow-[0_10px_24px_-10px_rgba(15,23,42,0.4)] backdrop-blur-md transition hover:border-blue-300 hover:bg-blue-50 focus:outline-none focus-visible:ring-2 focus-visible:ring-blue-400 active:scale-95"
      >
        {avatarUrl ? (
          // eslint-disable-next-line @next/next/no-img-element
          <img
            src={avatarUrl}
            alt=""
            referrerPolicy="no-referrer"
            className="h-7 w-7 shrink-0 rounded-full object-cover ring-2 ring-blue-100"
          />
        ) : (
          <span className="flex h-7 w-7 shrink-0 items-center justify-center rounded-full bg-gradient-to-br from-blue-500 to-sky-400 text-xs font-black text-white">
            {profile.nickname.trim().slice(0, 1).toUpperCase() || 'В'}
          </span>
        )}
        <span className="hidden min-w-0 flex-col leading-tight sm:flex">
          <span className="max-w-[96px] truncate text-xs font-bold text-slate-900">
            {profile.nickname}
          </span>
          <span className="max-w-[96px] truncate text-[10px] font-semibold text-blue-700">
            {rank.label}
          </span>
        </span>
        <ChevronDown className="h-3.5 w-3.5 shrink-0 text-slate-400" aria-hidden="true" />
      </button>
    );
  }

  return (
    <button
      type="button"
      onClick={onOpenAuth}
      aria-label="Увійти в акаунт водія"
      title="Увійти, щоб зберегти бали та ранг"
      className="flex h-10 items-center gap-1.5 rounded-full border border-slate-200 bg-white/95 px-3 text-xs font-bold text-slate-700 shadow-[0_10px_24px_-10px_rgba(15,23,42,0.4)] backdrop-blur-md transition hover:border-blue-300 hover:bg-blue-50 hover:text-blue-800 focus:outline-none focus-visible:ring-2 focus-visible:ring-blue-400 active:scale-95"
    >
      <User className="h-4 w-4" aria-hidden="true" />
      👤 Увійти
    </button>
  );
}
