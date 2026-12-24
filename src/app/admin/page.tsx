import { Suspense } from 'react';
import type { Metadata } from 'next';
import Link from 'next/link';
import { cookies } from 'next/headers';
import AdminDashboard from '@/components/AdminDashboard';
import AdminLogin from '@/components/AdminLogin';
import { ADMIN_SESSION_COOKIE, isValidAdminSession } from '@/lib/adminAuth';

export const metadata: Metadata = {
  title: 'Адмін-панель — Vialy UA',
  description: 'Службова панель модерації Vialy UA: відгуки, події та рейтинги ділянок.',
  robots: {
    index: false,
    follow: false,
  },
};

function AdminLoading() {
  return (
    <div className="mx-auto w-full max-w-7xl px-4 py-6 sm:px-6 sm:py-8">
      <div className="mb-6 h-10 w-56 animate-pulse rounded-xl bg-slate-900" />
      <div className="h-64 animate-pulse rounded-2xl border border-slate-800 bg-slate-900/60" />
      <p className="mt-4 text-center text-sm text-slate-400">Завантаження адмін-панелі…</p>
    </div>
  );
}

async function AdminGate() {
  const cookieStore = await cookies();
  const authorized = isValidAdminSession(cookieStore.get(ADMIN_SESSION_COOKIE)?.value);

  return (
    <div className="mx-auto w-full max-w-7xl px-4 py-6 sm:px-6 sm:py-8">
      <header className="mb-5 flex flex-wrap items-center justify-between gap-3">
        <Link
          href="/"
          className="group inline-flex items-center gap-2.5 rounded-xl focus:outline-none focus-visible:ring-2 focus-visible:ring-sky-400"
        >
          <span className="flex h-9 w-9 items-center justify-center rounded-xl bg-linear-to-br from-sky-500 to-blue-600 text-base font-black text-white shadow-lg shadow-sky-500/25">
            V
          </span>
          <span className="leading-tight">
            <span className="block text-sm font-extrabold tracking-tight text-white sm:text-base">
              Vialy <span className="text-sky-400">UA</span>
            </span>
            <span className="block text-[11px] font-semibold uppercase tracking-[0.12em] text-slate-400">
              Адмін-панель
            </span>
          </span>
        </Link>

        <Link
          href="/"
          className="inline-flex h-9 items-center gap-1.5 rounded-full border border-slate-700 bg-slate-900/70 px-3.5 text-xs font-bold text-slate-300 transition hover:border-slate-500 hover:text-white focus:outline-none focus-visible:ring-2 focus-visible:ring-sky-400"
        >
          ← Повернутися на карту
        </Link>
      </header>

      {authorized ? <AdminDashboard /> : <AdminLogin />}
    </div>
  );
}

export default function AdminPage() {
  return (
    <main className="min-h-screen bg-slate-950 text-slate-100">
      <Suspense fallback={<AdminLoading />}>
        <AdminGate />
      </Suspense>
    </main>
  );
}
