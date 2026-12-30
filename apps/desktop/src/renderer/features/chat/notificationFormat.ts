import {
  cleanNotificationRest,
  compactNotificationOutputPath,
  isStockNotificationTitle,
  splitNotificationWallTime,
  stockNotificationDisplay,
} from '../../core/client';
import type { TaskNotification } from '../../core/client/types';
import type { Translator } from '../../core/contracts';

export interface NotificationDetailRow {
  key: string;
  label: string;
  value: string;
  mono?: boolean;
}

export function notificationWallTimeMs(n: TaskNotification): number | undefined {
  const stock = stockNotificationDisplay(n);
  if (stock?.wallTimeMs !== undefined) return stock.wallTimeMs;
  return splitNotificationWallTime(n.body).wallTimeMs;
}

export function notificationCustomTitle(n: TaskNotification): string {
  return isStockNotificationTitle(n.title) ? '' : n.title.trim();
}

export function notificationSubjectText(n: TaskNotification): string {
  const stock = stockNotificationDisplay(n);
  if (stock !== undefined) return stock.description;
  const title = notificationCustomTitle(n);
  const { content } = splitNotificationWallTime(n.body);
  const firstLine = (content.split(/\r?\n/)[0] ?? '').trim();
  if (title !== '' && firstLine !== '' && title !== firstLine) return `${title} · ${firstLine}`;
  return title || firstLine;
}

export function notificationFullDescriptionText(n: TaskNotification): string {
  const stock = stockNotificationDisplay(n);
  if (stock !== undefined) {
    const rest = cleanNotificationRest(stock.rest);
    return [stock.description, rest].filter((part) => part !== undefined && part !== '').join('\n');
  }
  const title = notificationCustomTitle(n);
  const { content } = splitNotificationWallTime(n.body);
  const trimmed = content.trim();
  if (title !== '' && trimmed !== '' && title !== trimmed) return `${title}\n${trimmed}`;
  return title || trimmed;
}

export function formatNotificationBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / 1024 / 1024).toFixed(1)} MB`;
}

export function notificationPreviewCaption(n: TaskNotification, t: Translator): string {
  const p = n.outputPreview;
  if (!p) return '';
  const parts: string[] = [];
  if (p.truncated === true) parts.push(t('conversation.notification.outputTruncated'));
  if (p.bytes !== undefined) parts.push(formatNotificationBytes(p.bytes));
  return parts.join(' · ');
}

export function notificationHasPreview(n: TaskNotification, t: Translator): boolean {
  return n.outputPreview !== undefined && (n.outputPreview.text !== '' || notificationPreviewCaption(n, t) !== '');
}

export function notificationDetailRows(n: TaskNotification, t: Translator): NotificationDetailRow[] {
  const rows: NotificationDetailRow[] = [];
  const stock = stockNotificationDisplay(n);
  const fullDesc = notificationFullDescriptionText(n);
  if (
    fullDesc !== '' &&
    (stock === undefined || fullDesc.includes('\n') || fullDesc.length > 48 || (!n.outputFile && !notificationHasPreview(n, t)))
  ) {
    rows.push({ key: 'description', label: t('tools.waitfor.field.description'), value: fullDesc });
  }
  if (stock?.reason !== undefined && stock.reason !== '') {
    rows.push({ key: 'reason', label: t('tools.bgTask.field.reason'), value: stock.reason });
  }
  if (n.sourceId !== '') {
    rows.push({ key: 'sourceId', label: t('conversation.notification.taskIdLabel'), value: n.sourceId, mono: true });
  }
  const wallMs = notificationWallTimeMs(n);
  if (wallMs !== undefined) {
    rows.push({
      key: 'elapsed',
      label: t('tools.browser.detail.facts.elapsed'),
      value: `${(wallMs / 1000).toFixed(2)}s`,
      mono: true,
    });
  }
  if (n.createdAt) {
    rows.push({
      key: 'createdAt',
      label: t('conversation.notification.timeLabel'),
      value: n.createdAt,
      mono: true,
    });
  }
  if (n.outputFile?.path) {
    const size = n.outputFile.bytes !== undefined ? ` (${formatNotificationBytes(n.outputFile.bytes)})` : '';
    rows.push({
      key: 'outputPath',
      label: t('tools.bgTask.field.output_path'),
      value: `${n.outputFile.path}${size}`,
      mono: true,
    });
  }
  return rows;
}

export function notificationDetailPanelMeta(n: TaskNotification): string {
  if (!n.outputFile) return '';
  const parts = [compactNotificationOutputPath(n.outputFile.path)];
  if (n.outputFile.bytes !== undefined) parts.push(formatNotificationBytes(n.outputFile.bytes));
  return parts.join(' · ');
}
