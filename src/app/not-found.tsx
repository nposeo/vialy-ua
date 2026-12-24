import Link from 'next/link';
import { SeoFooter, SeoHeader } from '@/components/SeoHeader';

export default function NotFound() {
  return (
    <div className="min-h-screen bg-slate-950 text-slate-100">
      <SeoHeader />
      <main className="mx-auto flex max-w-3xl flex-col items-center px-4 py-24 text-center sm:px-6">
        <p className="font-mono text-6xl font-black text-sky-400">404</p>
        <h1 className="mt-4 text-2xl font-extrabold tracking-tight text-white sm:text-3xl">
          Такої траси або сторінки не знайдено
        </h1>
        <p className="mt-3 max-w-lg text-sm leading-relaxed text-slate-400">
          Перевірте номер траси або перегляньте повний каталог автошляхів України — там зібрані
          всі міжнародні, національні, регіональні та територіальні дороги.
        </p>
        <div className="mt-7 flex flex-wrap items-center justify-center gap-3">
          <Link
            href="/roads"
            className="inline-flex min-h-11 items-center justify-center rounded-full bg-sky-500 px-5 py-2.5 text-sm font-bold text-white transition hover:bg-sky-400 focus:outline-none focus-visible:ring-2 focus-visible:ring-sky-300"
          >
            📋 Всі траси України
          </Link>
          <Link
            href="/"
            className="inline-flex min-h-11 items-center justify-center rounded-full border border-slate-700 bg-slate-900 px-5 py-2.5 text-sm font-bold text-slate-200 transition hover:border-slate-500 hover:text-white focus:outline-none focus-visible:ring-2 focus-visible:ring-sky-400"
          >
            Відкрити карту
          </Link>
        </div>
      </main>
      <SeoFooter />
    </div>
  );
}
