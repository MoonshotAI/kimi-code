import { DaemonApiError, type AppModel } from '@moonshot-ai/app-core/api';
import { effortLabel, isMacosDesktop } from '@moonshot-ai/app-core/lib';
import { workspacesStore } from '@moonshot-ai/app-client/stores';
import { shortenHomePath } from '../../worktree/sessionDirectoryDisplay';

export type Translate = (key: string, params?: Record<string, unknown>, plural?: number) => string;

const GB = 1024 ** 3;
const MB = 1024 ** 2;

export function sizeText(bytes: number | undefined): string {
  if (bytes === undefined) return '';
  if (bytes > 0 && bytes < 0.1 * GB) return `${Math.max(1, Math.round(bytes / MB))} MB`;
  return `${(bytes / GB).toFixed(1).replace('.0', '')} GB`;
}

export function countText(n: number): string {
  if (n >= 999_950) return `${(n / 1e6).toFixed(1)}M`;
  if (n >= 1e3) return `${(n / 1e3).toFixed(1)}K`;
  return String(n);
}

export function pathText(path: string): string {
  return shortenHomePath(path, workspacesStore().fsHome);
}

export function dateText(iso: string, locale: string): string {
  const date = new Date(iso);
  const sameYear = date.getFullYear() === new Date().getFullYear();
  return new Intl.DateTimeFormat(locale, {
    month: 'short',
    day: 'numeric',
    ...(sameYear ? {} : { year: 'numeric' }),
  }).format(date);
}

export function dayText(iso: string, locale: string, t: Translate): string {
  const day = new Date(iso);
  const today = new Date();
  day.setHours(0, 0, 0, 0);
  today.setHours(0, 0, 0, 0);
  const days = Math.round((today.getTime() - day.getTime()) / 86_400_000);
  if (days === 0) return t('projectSettings.day.today');
  if (days === 1) return t('projectSettings.day.yesterday');
  return dateText(iso, locale);
}

export function timeText(iso: string, locale: string): string {
  return new Intl.DateTimeFormat(locale, { hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }).format(new Date(iso));
}

export function errorText(error: unknown, t: Translate): string {
  if (error instanceof DaemonApiError && error.code === 40901) return t('projectSettings.errors.busy');
  return t('projectSettings.errors.save', { detail: error instanceof Error ? error.message : String(error) });
}

export function modelName(model: AppModel): string {
  return model.displayName || model.model;
}

export function levelText(t: Translate, level: string): string {
  return level === 'off' || level === 'on' ? t(`projectSettings.models.${level}`) : effortLabel(level);
}

export function revealLabelKey(): string {
  return isMacosDesktop ? 'projectWorktrees.reveal.finder' : 'projectWorktrees.reveal.folder';
}
