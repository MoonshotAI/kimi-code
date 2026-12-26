import { t } from '#/tui/i18n';

export function formatRelativeTime(ts: number | null | undefined): string {
  if (ts === null || ts === undefined || !Number.isFinite(ts) || ts <= 0) return '';
  const diffSec = Math.floor(Math.max(0, Date.now() - ts) / 1000);
  if (diffSec < 60) return t({ en: 'just now', zh: '刚刚' });
  const minutes = Math.floor(diffSec / 60);
  if (minutes < 60) return t({ en: `${String(minutes)}m ago`, zh: `${String(minutes)} 分钟前` });
  const hours = Math.floor(minutes / 60);
  if (hours < 24) return t({ en: `${String(hours)}h ago`, zh: `${String(hours)} 小时前` });
  const days = Math.floor(hours / 24);
  return t({ en: `${String(days)}d ago`, zh: `${String(days)} 天前` });
}
