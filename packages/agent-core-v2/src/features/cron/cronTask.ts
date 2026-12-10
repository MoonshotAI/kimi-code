export interface CronTask {
  readonly id: string;
  readonly cron: string;
  readonly prompt: string;
  readonly createdAt: number;
  readonly recurring?: boolean;
  readonly lastFiredAt?: number;
  readonly tags?: Readonly<Record<string, string>>;
}

const STALE_THRESHOLD_MS = 7 * 24 * 60 * 60 * 1000;

export function cronStaleThresholdAt(task: CronTask, noStale: boolean): number | null {
  return noStale || task.recurring === false ? null : task.createdAt + STALE_THRESHOLD_MS;
}

export type CronTaskInit = Omit<CronTask, 'id' | 'createdAt'>;
