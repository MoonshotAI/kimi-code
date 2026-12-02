import { t } from '#/i18n';

export function formatRelativeTime(ts: number | null | undefined, nowMs = Date.now()): string {
  if (ts === null || ts === undefined || !Number.isFinite(ts) || ts <= 0) return '';
  const diffSec = Math.floor(Math.max(0, nowMs - ts) / 1000);
  if (diffSec < 60) return t('tui.dialogs.sessionPicker.justNow');
  const minutes = Math.floor(diffSec / 60);
  if (minutes < 60) {
    return t('tui.dialogs.sessionPicker.minutesAgo', { minutes: String(minutes) });
  }
  const hours = Math.floor(minutes / 60);
  if (hours < 24) return t('tui.dialogs.sessionPicker.hoursAgo', { hours: String(hours) });
  const days = Math.floor(hours / 24);
  return t('tui.dialogs.sessionPicker.daysAgo', { days: String(days) });
}
