/** Ідентифікатори рангів водія за кількістю оцінених ділянок. */
export type DriverRankId = 'novice' | 'navigator' | 'road_master' | 'legend';

export interface DriverRank {
  id: DriverRankId;
  /** Повна українська назва з емодзі, наприклад «🚗 Новачок». */
  label: string;
  /** Мінімальна кількість відгуків для отримання рангу. */
  minReports: number;
}

/** Анонімний профіль водія з таблиці driver_profiles. */
export interface DriverProfile {
  deviceId: string;
  nickname: string;
  /** Загальна кількість балів за весь час. */
  points: number;
  /** Бали за поточний тиждень (скидаються щопонеділка). */
  weeklyPoints: number;
  /** Кількість надісланих оцінок ділянок. */
  reportsCount: number;
  /** Скільки разів інші водії підтвердили «Актуально» відгуки цього водія. */
  helpfulVotes: number;
}

/** Один рядок таблиці лідерів тижня. */
export interface LeaderboardEntry {
  place: number;
  nickname: string;
  weeklyPoints: number;
  reportsCount: number;
  helpfulVotes: number;
  totalPoints: number;
  /** Чи це поточний користувач (за device_id). */
  isMe: boolean;
}
