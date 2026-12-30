'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import { Check, Copy, ExternalLink, Heart, Shield, X } from 'lucide-react';
import { safeExternalUrl, type AppSettings } from '@/lib/appSettings';

interface SupportModalProps {
  open: boolean;
  settings: AppSettings;
  onClose: () => void;
}

async function copyToClipboard(value: string): Promise<boolean> {
  try {
    if (navigator.clipboard?.writeText) {
      await navigator.clipboard.writeText(value);
      return true;
    }
  } catch {
    // Далі пробуємо застарілий спосіб через тимчасовий textarea.
  }
  try {
    const textarea = document.createElement('textarea');
    textarea.value = value;
    textarea.setAttribute('readonly', '');
    textarea.style.position = 'fixed';
    textarea.style.opacity = '0';
    document.body.appendChild(textarea);
    textarea.select();
    const ok = document.execCommand('copy');
    document.body.removeChild(textarea);
    return ok;
  } catch {
    return false;
  }
}

/** Модальне вікно підтримки: підтримка проєкту та збір для ЗСУ. */
export default function SupportModal({ open, settings, onClose }: SupportModalProps) {
  const [usExpanded, setUsExpanded] = useState(false);
  const [copiedField, setCopiedField] = useState<'wallet' | 'card' | null>(null);
  const copiedTimerRef = useRef<number | null>(null);

  const handleClose = useCallback(() => {
    setUsExpanded(false);
    setCopiedField(null);
    onClose();
  }, [onClose]);

  useEffect(() => {
    if (!open) return;
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') handleClose();
    };
    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [open, handleClose]);

  useEffect(() => {
    return () => {
      if (copiedTimerRef.current !== null) window.clearTimeout(copiedTimerRef.current);
    };
  }, []);

  if (!open) return null;

  const wallet = settings.support_crypto_wallet.trim();
  const card = settings.support_us_card.trim();
  const usBankUrl = safeExternalUrl(settings.support_us_bank_url);
  const militaryUrl = safeExternalUrl(settings.support_military_bank_url);
  const hasUsDetails = Boolean(wallet || card || usBankUrl);

  async function handleCopy(field: 'wallet' | 'card', value: string) {
    const ok = await copyToClipboard(value);
    if (!ok) return;
    setCopiedField(field);
    if (copiedTimerRef.current !== null) window.clearTimeout(copiedTimerRef.current);
    copiedTimerRef.current = window.setTimeout(() => {
      copiedTimerRef.current = null;
      setCopiedField(null);
    }, 1800);
  }

  return (
    <div
      className="fixed inset-0 z-[70] flex items-center justify-center bg-slate-950/65 p-3 backdrop-blur-sm"
      onClick={(event) => {
        if (event.target === event.currentTarget) handleClose();
      }}
    >
      <div
        role="dialog"
        aria-modal="true"
        aria-labelledby="support-modal-title"
        className="flex max-h-[90dvh] w-full max-w-lg flex-col overflow-hidden rounded-2xl border border-slate-200 bg-white shadow-2xl"
      >
        <div className="flex items-start justify-between gap-3 border-b border-slate-200 px-4 py-3.5">
          <div className="min-w-0">
            <h2
              id="support-modal-title"
              className="flex items-center gap-1.5 text-base font-extrabold text-slate-900"
            >
              <Heart className="h-5 w-5 shrink-0 text-rose-500" aria-hidden="true" />
              <span>Підтримати Vialy UA</span>
            </h2>
            <p className="mt-0.5 text-[11px] font-medium text-slate-500">
              Проєкт розвивається завдяки водіям — оберіть зручний спосіб допомоги
            </p>
          </div>
          <button
            type="button"
            onClick={handleClose}
            aria-label="Закрити вікно підтримки"
            title="Закрити"
            className="flex h-9 w-9 shrink-0 items-center justify-center rounded-full border border-slate-200 bg-white text-slate-500 transition hover:border-slate-300 hover:bg-slate-50 hover:text-slate-800 focus:outline-none focus-visible:ring-2 focus-visible:ring-sky-400"
          >
            <X className="h-4 w-4" aria-hidden="true" />
          </button>
        </div>

        <div className="min-h-0 flex-1 space-y-3 overflow-y-auto overscroll-contain px-4 py-4">
          <button
            type="button"
            onClick={() => setUsExpanded((value) => !value)}
            aria-expanded={usExpanded}
            className="flex w-full items-center gap-3 rounded-2xl border-2 border-amber-200 bg-amber-50/80 p-4 text-left transition hover:border-amber-300 hover:bg-amber-50 focus:outline-none focus-visible:ring-4 focus-visible:ring-amber-200"
          >
            <span className="flex h-11 w-11 shrink-0 items-center justify-center rounded-full bg-amber-400/90 text-xl shadow-sm" aria-hidden="true">
              💛
            </span>
            <span className="min-w-0 flex-1">
              <span className="block text-sm font-extrabold text-slate-900">
                Підтримати проєкт (Support Us)
              </span>
              <span className="mt-0.5 block text-xs text-slate-600">
                Криптогаманець, картка або банка Monobank
              </span>
            </span>
            <span className="shrink-0 text-xs font-bold text-amber-700" aria-hidden="true">
              {usExpanded ? '▲' : '▼'}
            </span>
          </button>

          {usExpanded && (
            <div className="space-y-2.5 rounded-2xl border border-slate-200 bg-slate-50/70 p-3">
              {!hasUsDetails && (
                <p className="rounded-xl border border-dashed border-slate-300 bg-white px-3 py-4 text-center text-xs text-slate-500">
                  Реквізити для підтримки проєкту ще не додані. Загляньте пізніше або
                  підтримайте збір для ЗСУ нижче.
                </p>
              )}

              {wallet && (
                <div className="rounded-xl border border-slate-200 bg-white p-3">
                  <p className="text-[11px] font-bold uppercase tracking-wider text-slate-500">
                    Криптогаманець (USDT / SOL / TON)
                  </p>
                  <p className="mt-1 break-all font-mono text-xs font-semibold text-slate-800">
                    {wallet}
                  </p>
                  <button
                    type="button"
                    onClick={() => void handleCopy('wallet', wallet)}
                    className="mt-2 inline-flex h-9 w-full items-center justify-center gap-1.5 rounded-lg border border-slate-300 bg-white px-3 text-xs font-bold text-slate-700 transition hover:border-sky-300 hover:bg-sky-50 hover:text-sky-700 focus:outline-none focus-visible:ring-2 focus-visible:ring-sky-400"
                  >
                    {copiedField === 'wallet' ? (
                      <>
                        <Check className="h-3.5 w-3.5" aria-hidden="true" />
                        Скопійовано
                      </>
                    ) : (
                      <>
                        <Copy className="h-3.5 w-3.5" aria-hidden="true" />
                        Скопіювати адресу
                      </>
                    )}
                  </button>
                </div>
              )}

              {card && (
                <div className="rounded-xl border border-slate-200 bg-white p-3">
                  <p className="text-[11px] font-bold uppercase tracking-wider text-slate-500">
                    Номер картки
                  </p>
                  <p className="mt-1 font-mono text-sm font-extrabold tracking-wide text-slate-800">
                    {card}
                  </p>
                  <button
                    type="button"
                    onClick={() => void handleCopy('card', card)}
                    className="mt-2 inline-flex h-9 w-full items-center justify-center gap-1.5 rounded-lg border border-slate-300 bg-white px-3 text-xs font-bold text-slate-700 transition hover:border-sky-300 hover:bg-sky-50 hover:text-sky-700 focus:outline-none focus-visible:ring-2 focus-visible:ring-sky-400"
                  >
                    {copiedField === 'card' ? (
                      <>
                        <Check className="h-3.5 w-3.5" aria-hidden="true" />
                        Скопійовано
                      </>
                    ) : (
                      <>
                        <Copy className="h-3.5 w-3.5" aria-hidden="true" />
                        Скопіювати номер картки
                      </>
                    )}
                  </button>
                </div>
              )}

              {usBankUrl && (
                <a
                  href={usBankUrl}
                  target="_blank"
                  rel="noreferrer"
                  className="inline-flex h-11 w-full items-center justify-center gap-2 rounded-xl bg-amber-500 px-4 text-sm font-extrabold text-white shadow-[0_12px_28px_-12px_rgba(245,158,11,0.9)] transition hover:bg-amber-600 focus:outline-none focus-visible:ring-4 focus-visible:ring-amber-300/70"
                >
                  <ExternalLink className="h-4 w-4" aria-hidden="true" />
                  Відкрити банку Monobank
                </a>
              )}
            </div>
          )}

          {militaryUrl ? (
            <a
              href={militaryUrl}
              target="_blank"
              rel="noreferrer"
              className="flex w-full items-center gap-3 rounded-2xl border-2 border-sky-200 bg-sky-50/80 p-4 text-left transition hover:border-sky-300 hover:bg-sky-50 focus:outline-none focus-visible:ring-4 focus-visible:ring-sky-200"
            >
              <span className="flex h-11 w-11 shrink-0 items-center justify-center rounded-full bg-sky-500/15 text-xl shadow-sm" aria-hidden="true">
                🇺🇦
              </span>
              <span className="min-w-0 flex-1">
                <span className="block text-sm font-extrabold text-slate-900">
                  Підтримати ЗСУ / Фронт (Support Military)
                </span>
                <span className="mt-0.5 block text-xs text-slate-600">
                  Перейти до актуального збору Monobank
                </span>
              </span>
              <ExternalLink className="h-4 w-4 shrink-0 text-sky-700" aria-hidden="true" />
            </a>
          ) : (
            <div className="flex w-full items-center gap-3 rounded-2xl border-2 border-dashed border-slate-200 bg-slate-50 p-4">
              <span className="flex h-11 w-11 shrink-0 items-center justify-center rounded-full bg-sky-500/10 text-xl" aria-hidden="true">
                🇺🇦
              </span>
              <span className="min-w-0 flex-1">
                <span className="block text-sm font-extrabold text-slate-700">
                  Підтримати ЗСУ / Фронт (Support Military)
                </span>
                <span className="mt-0.5 block text-xs text-slate-500">
                  Посилання на збір ще не додане адміністратором
                </span>
              </span>
              <Shield className="h-4 w-4 shrink-0 text-slate-400" aria-hidden="true" />
            </div>
          )}

          <p className="text-center text-[11px] leading-relaxed text-slate-500">
            Дякуємо за підтримку! Кошти спрямовуються на розвиток карти доріг,
            сервери та нові корисні функції для водіїв.
          </p>
        </div>
      </div>
    </div>
  );
}
