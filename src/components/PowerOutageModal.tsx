'use client';

import { useEffect } from 'react';
import { ExternalLink, Lightbulb, X, Zap } from 'lucide-react';

interface PowerOutageModalProps {
  open: boolean;
  onClose: () => void;
}

const POWER_LINKS = [
  {
    title: 'ДТЕК Київські електромережі',
    subtitle: 'Графіки відключень для Києва та Київської області',
    url: 'https://www.dtek-krem.com.ua/ua/shutdowns',
  },
  {
    title: 'ДТЕК Дніпровські електромережі',
    subtitle: 'Графіки відключень для Дніпра та Дніпропетровщини',
    url: 'https://www.dtek-dnem.com.ua/ua/shutdowns',
  },
  {
    title: 'ДТЕК Одеські електромережі',
    subtitle: 'Графіки відключень для Одеси та Одеської області',
    url: 'https://www.dtek-oem.com.ua/ua/shutdowns',
  },
  {
    title: 'Yasno',
    subtitle: 'Офіційні графіки та перевірка черги для клієнтів Yasno',
    url: 'https://yasno.com.ua',
  },
  {
    title: 'Укренерго',
    subtitle: 'Ситуація в енергосистемі України та графіки обмежень',
    url: 'https://ua.energy/',
  },
] as const;

/** Довідкове вікно з офіційними графіками відключення світла та порадами для водіїв. */
export default function PowerOutageModal({ open, onClose }: PowerOutageModalProps) {
  useEffect(() => {
    if (!open) return;
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [open, onClose]);

  if (!open) return null;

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
        aria-labelledby="power-modal-title"
        className="flex max-h-[calc(100dvh-1.5rem)] w-full max-w-lg flex-col overflow-hidden rounded-2xl border border-slate-200 bg-white shadow-2xl"
      >
        <div className="flex items-start justify-between gap-3 border-b border-slate-200 px-4 py-3.5">
          <div className="min-w-0">
            <h2
              id="power-modal-title"
              className="flex items-center gap-1.5 text-base font-extrabold text-slate-900"
            >
              <Zap className="h-5 w-5 shrink-0 text-amber-500" aria-hidden="true" />
              <span>Графіки відключення світла</span>
            </h2>
            <p className="mt-0.5 text-[11px] font-medium text-slate-500">
              Швидкі офіційні посилання для електрокарів, світлофорів і АЗС
            </p>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Закрити вікно графіків світла"
            title="Закрити"
            className="flex h-9 w-9 shrink-0 items-center justify-center rounded-full border border-slate-200 bg-white text-slate-500 transition hover:border-slate-300 hover:bg-slate-50 hover:text-slate-800 focus:outline-none focus-visible:ring-2 focus-visible:ring-sky-400"
          >
            <X className="h-4 w-4" aria-hidden="true" />
          </button>
        </div>

        <div className="min-h-0 flex-1 space-y-3 overflow-y-auto overscroll-contain px-4 py-4">
          <ul className="space-y-2">
            {POWER_LINKS.map((link) => (
              <li key={link.url}>
                <a
                  href={link.url}
                  target="_blank"
                  rel="noreferrer"
                  className="flex w-full items-center gap-3 rounded-xl border border-amber-200 bg-amber-50/60 p-3 text-left transition hover:border-amber-300 hover:bg-amber-50 focus:outline-none focus-visible:ring-2 focus-visible:ring-amber-400"
                >
                  <span className="min-w-0 flex-1">
                    <span className="block text-sm font-extrabold text-slate-900">
                      {link.title}
                    </span>
                    <span className="mt-0.5 block break-words text-[11px] leading-snug text-slate-600">
                      {link.subtitle}
                    </span>
                  </span>
                  <ExternalLink className="h-4 w-4 shrink-0 text-amber-700" aria-hidden="true" />
                </a>
              </li>
            ))}
          </ul>

          <div className="rounded-xl border border-sky-200 bg-sky-50/70 p-3.5">
            <p className="flex items-center gap-1.5 text-xs font-extrabold uppercase tracking-wider text-sky-800">
              <Lightbulb className="h-4 w-4 shrink-0" aria-hidden="true" />
              Водіям на замітку
            </p>
            <ul className="mt-2 space-y-1.5 text-xs leading-relaxed text-slate-700">
              <li>
                • Якщо світлофор не горить, перехрестя вважається нерегульованим —
                знижуйте швидкість і поступайтеся транспорту справа.
              </li>
              <li>
                • На АЗС під час відключення світла пальне можуть відпускати повільніше
                або лише за наявності генератора — уточнюйте на місці.
              </li>
              <li>
                • Електрокарам варто планувати зарядку за графіком і мати запас ходу
                до сусідньої ділянки зі світлом.
              </li>
              <li>
                • Перевіряйте актуальну чергу саме у свого оператора розподілу
                (ДТЕК, Yasno тощо) — графіки можуть змінюватися щодня.
              </li>
            </ul>
          </div>

          <p className="text-center text-[11px] leading-relaxed text-slate-500">
            Посилання ведуть на офіційні ресурси енергетичних компаній і відкриваються
            в новій вкладці.
          </p>
        </div>
      </div>
    </div>
  );
}
