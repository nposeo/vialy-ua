'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import { supabaseStatus } from '@/lib/supabase';
import { fetchRecentReports } from '@/services/ratingsService';
import type { RoadReport } from '@/types/road';

const REPORTS_LIMIT = 3;

export interface RoadReportsState {
  reports: RoadReport[];
  isLoading: boolean;
  error: string | null;
  /** Повторне завантаження з індикатором (обробник події, не ефект). */
  refresh: () => void;
  /** Додає щойно збережений відгук на початок списку без повторного запиту. */
  prependReport: (report: RoadReport) => void;
}

/**
 * Завантажує останні відгуки ділянки з Supabase та керує станами
 * завантаження/помилки. Запити скасовуються за номером, тому повільна
 * відповідь для попередньої ділянки не перезапише актуальний список.
 */
export function useRoadReports(roadId: string): RoadReportsState {
  const [reports, setReports] = useState<RoadReport[]>([]);
  const [isLoading, setIsLoading] = useState(supabaseStatus.configured);
  const [error, setError] = useState<string | null>(null);
  const requestRef = useRef(0);

  const request = useCallback(() => {
    if (!supabaseStatus.configured) return;

    const requestId = requestRef.current + 1;
    requestRef.current = requestId;

    fetchRecentReports(roadId)
      .then((latest) => {
        if (requestRef.current !== requestId) return;
        setReports(latest);
        setError(null);
      })
      .catch((cause: unknown) => {
        if (requestRef.current !== requestId) return;
        setError(
          cause instanceof Error ? cause.message : 'Не вдалося завантажити останні відгуки.',
        );
      })
      .finally(() => {
        if (requestRef.current === requestId) setIsLoading(false);
      });
  }, [roadId]);

  useEffect(() => {
    request();
  }, [request]);

  const refresh = useCallback(() => {
    if (!supabaseStatus.configured || isLoading) return;
    setIsLoading(true);
    setError(null);
    request();
  }, [isLoading, request]);

  const prependReport = useCallback((report: RoadReport) => {
    setReports((previous) =>
      [report, ...previous.filter((item) => item.id !== report.id)].slice(0, REPORTS_LIMIT),
    );
    setError(null);
  }, []);

  return { reports, isLoading, error, refresh, prependReport };
}
