import { t, type LocalizedText } from '#/tui/i18n';

const GOAL_STATUS_NAMES: Readonly<Record<string, LocalizedText | undefined>> = {
  active: { en: 'active', zh: '进行中' },
  paused: { en: 'paused', zh: '已暂停' },
  blocked: { en: 'blocked', zh: '已阻塞' },
  complete: { en: 'complete', zh: '已完成' },
};

export function goalStatusName(status: string): string {
  const name = GOAL_STATUS_NAMES[status];
  return name === undefined ? status : t(name);
}

export function formatGoalElapsed(ms: number): string {
  const totalSeconds = Math.round(ms / 1000);
  if (totalSeconds < 60) return `${String(totalSeconds)}s`;
  const minutes = Math.floor(totalSeconds / 60);
  const seconds = totalSeconds % 60;
  if (minutes < 60) return `${String(minutes)}m ${seconds.toString().padStart(2, '0')}s`;
  const hours = Math.floor(minutes / 60);
  return `${String(hours)}h ${(minutes % 60).toString().padStart(2, '0')}m`;
}

export function pluralizeGoalCount(n: number, singular: string, plural?: string): string {
  return `${String(n)} ${n === 1 ? singular : (plural ?? `${singular}s`)}`;
}
