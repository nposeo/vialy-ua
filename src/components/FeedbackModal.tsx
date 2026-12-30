'use client';

import { useEffect } from 'react';
import { MessageCircleQuestion, Send, X } from 'lucide-react';
import {
  buildFeedbackTelegramUrl,
  formatTelegramHandle,
} from '@/lib/appSettings';

interface FeedbackModalProps {
  open: boolean;
  tgUsername: string;
  onClose: () => void;
}

/** Модальне вікно «Залишити побажання або пропозицію» з переходом у Telegram. */
export default function FeedbackModal({ open, tgUsername, onClose }: FeedbackModalProps) {
  useEffect(() => {
    if (!open) return;
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [open, onClose]);

  if (!open) return null;

  const telegramUrl = buildFeedbackTelegramUrl(tgUsername);
  const handle = formatTelegramHandle(tgUsername);

  return (
    <div
      className="fixed inset-0 z-[70] flex items-center justify-center bg-slate-950/65 p-3 backdrop-blur-sm"
      onClick={(event) => {
        if (event.target === event.currentTarget) onClose();
      }}
    >
      <div
        role="dialog"
        aria-modal="true"
        aria-labelledby="feedback-modal-title"
        className="flex max-h-[calc(100dvh-1.5rem)] w-full max-w-md flex-col overflow-hidden rounded-2xl border border-slate-200 bg-white shadow-2xl"
      >
        <div className="flex items-start justify-between gap-3 border-b border-slate-200 px-4 py-3.5">
          <div className="min-w-0">
            <h2
              id="feedback-modal-title"
              className="flex items-center gap-1.5 text-base font-extrabold text-slate-900"
            >
              <MessageCircleQuestion className="h-5 w-5 shrink-0 text-sky-600" aria-hidden="true" />
              <span>Залишити побажання або пропозицію</span>
            </h2>
            <p className="mt-0.5 text-[11px] font-medium text-slate-500">
              Ідеї, зауваження щодо доріг або нових функцій — пишіть напряму розробнику
            </p>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Закрити вікно фідбеку"
            title="Закрити"
            className="flex h-9 w-9 shrink-0 items-center justify-center rounded-full border border-slate-200 bg-white text-slate-500 transition hover:border-slate-300 hover:bg-slate-50 hover:text-slate-800 focus:outline-none focus-visible:ring-2 focus-visible:ring-sky-400"
          >
            <X className="h-4 w-4" aria-hidden="true" />
          </button>
        </div>

        <div className="space-y-3 px-4 py-4">
          <div className="rounded-xl border border-sky-200 bg-sky-50/70 p-3.5">
            <p className="text-sm font-bold text-slate-900">
              Прямий чат у Telegram
            </p>
            <p className="mt-1 text-xs leading-relaxed text-slate-600">
              Напишіть, що варто покращити на карті Vialy UA: неточні оцінки доріг,
              перекриття, нові шари, зручність навігації. Відповідаємо на кожне
              повідомлення.
            </p>
            <p className="mt-2.5 font-mono text-sm font-extrabold text-sky-700">{handle}</p>
          </div>

          <a
            href={telegramUrl}
            target="_blank"
            rel="noreferrer"
            className="inline-flex h-12 w-full items-center justify-center gap-2 rounded-xl bg-sky-600 px-4 text-sm font-extrabold text-white shadow-[0_14px_30px_-12px_rgba(2,132,199,0.8)] transition hover:bg-sky-700 focus:outline-none focus-visible:ring-4 focus-visible:ring-sky-300/70 active:scale-[0.99]"
          >
            <Send className="h-4 w-4" aria-hidden="true" />
            Написати в Telegram {handle}
          </a>

          <p className="text-center text-[11px] leading-relaxed text-slate-500">
            Відкриється офіційний застосунок або сайт Telegram. Якщо він не встановлений —
            у браузері.
          </p>
        </div>
      </div>
    </div>
  );
}
