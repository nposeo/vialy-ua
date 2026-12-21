'use client';

import { useEffect } from 'react';

/**
 * Реєструє Service Worker після завантаження сторінки.
 * Компонент нічого не рендерить і потрібен лише для клієнтського ефекту.
 */
export default function ServiceWorkerRegistrar() {
  useEffect(() => {
    if (typeof window === 'undefined' || !('serviceWorker' in navigator)) return;

    const register = () => {
      navigator.serviceWorker.register('/sw.js', { scope: '/' }).catch((error: unknown) => {
        console.error('Не вдалося зареєструвати Service Worker', error);
      });
    };

    if (document.readyState === 'complete') {
      register();
      return;
    }

    window.addEventListener('load', register, { once: true });
    return () => window.removeEventListener('load', register);
  }, []);

  return null;
}
