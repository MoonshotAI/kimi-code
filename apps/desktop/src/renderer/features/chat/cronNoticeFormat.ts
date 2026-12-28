import type { CronTurnData } from '../../core/client/types';
import type { Translator } from '../../core/contracts';
import { cronScheduleText } from '../../core/lib';

export function formatCronStatusDetail(t: Translator, cron: CronTurnData | undefined): string {
  if (!cron) return '';
  const parts: string[] = [];
  if (cron.recurring === false) parts.push(t('conversation.cron.oneShot'));
  if (typeof cron.coalescedCount === 'number' && cron.coalescedCount > 1) {
    parts.push(t('conversation.cron.coalesced', { n: cron.coalescedCount }));
  }
  if (cron.missedCount !== undefined) {
    parts.push(t('conversation.cron.missedCount', { n: cron.missedCount }));
  }
  if (cron.stale === true) parts.push(t('conversation.cron.finalDelivery'));
  return parts.join(' · ');
}

export function formatCronHeadLabel(t: Translator, cron: CronTurnData | undefined): string {
  const missed = cron?.missedCount !== undefined;
  const parts = [missed ? t('conversation.cron.missed') : t('conversation.cron.fired')];
  if (cron?.cron && cron.recurring !== false) {
    const sched = cronScheduleText(t, cron.cron);
    if (sched) parts.push(sched);
  }
  const detail = formatCronStatusDetail(t, cron);
  if (detail) parts.push(detail);
  return parts.join(' · ');
}
