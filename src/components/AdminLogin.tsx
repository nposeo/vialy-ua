'use client';

import { useState, type FormEvent } from 'react';
import { useRouter } from 'next/navigation';

export default function AdminLogin() {
  const router = useRouter();
  const [password, setPassword] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);

  async function handleSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (submitting) return;

    setError(null);
    if (!password) {
      setError('Введіть пароль.');
      return;
    }

    setSubmitting(true);
    try {
      const response = await fetch('/api/admin/auth', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ password }),
      });
      const payload = (await response.json().catch(() => null)) as
        | { ok?: boolean; error?: string }
        | null;

      if (!response.ok) {
        setError(
          payload && typeof payload.error === 'string' && payload.error.trim()
            ? payload.error
            : 'Не вдалося увійти. Спробуйте ще раз.',
        );
        return;
      }

      setPassword('');
      router.refresh();
    } catch {
      setError('Не вдалося увійти. Перевірте з’єднання та спробуйте ще раз.');
    } finally {
      setSubmitting(false);
    }
  }

  return (
    <section className="mx-auto flex w-full max-w-md flex-col justify-center py-8 sm:py-16">
      <div className="rounded-2xl border border-slate-800 bg-slate-900/70 p-6 shadow-2xl shadow-black/30 sm:p-8">
        <div className="mb-6">
          <span className="inline-flex items-center gap-1.5 rounded-full border border-amber-400/30 bg-amber-500/10 px-3 py-1 text-[11px] font-bold uppercase tracking-[0.14em] text-amber-300">
            🔒 Захищена зона
          </span>
          <h1 className="mt-3 text-2xl font-extrabold tracking-tight text-white">
            Вхід до адмін-панелі
          </h1>
          <p className="mt-2 text-sm leading-relaxed text-slate-400">
            Введіть пароль адміністратора, щоб модерувати відгуки, керувати подіями
            на карті та редагувати оцінки ділянок трас.
          </p>
        </div>

        <form onSubmit={handleSubmit} className="space-y-4" noValidate>
          <div>
            <label
              htmlFor="admin-password"
              className="mb-1.5 block text-xs font-bold uppercase tracking-wider text-slate-400"
            >
              Пароль
            </label>
            <input
              id="admin-password"
              name="password"
              type="password"
              value={password}
              onChange={(event) => setPassword(event.target.value)}
              autoComplete="current-password"
              autoFocus
              disabled={submitting}
              placeholder="Введіть пароль адміністратора"
              aria-invalid={error ? true : undefined}
              aria-describedby={error ? 'admin-login-error' : undefined}
              className="h-11 w-full rounded-xl border border-slate-700 bg-slate-950/80 px-3.5 text-sm text-slate-100 placeholder:text-slate-600 focus:border-sky-400 focus:outline-none focus:ring-2 focus:ring-sky-400/30 disabled:opacity-60"
            />
          </div>

          {error ? (
            <p
              id="admin-login-error"
              role="alert"
              className="rounded-xl border border-rose-500/40 bg-rose-500/10 px-3.5 py-2.5 text-sm text-rose-200"
            >
              {error}
            </p>
          ) : null}

          <button
            type="submit"
            disabled={submitting}
            className="inline-flex h-11 w-full items-center justify-center gap-2 rounded-xl bg-sky-500 px-4 text-sm font-bold text-white transition hover:bg-sky-400 focus:outline-none focus-visible:ring-2 focus-visible:ring-sky-300 disabled:cursor-not-allowed disabled:opacity-60"
          >
            {submitting ? 'Вхід…' : 'Увійти в адмін-панель'}
          </button>
        </form>
      </div>
    </section>
  );
}
