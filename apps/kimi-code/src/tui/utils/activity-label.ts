import { t } from '#/tui/i18n';
import { formatDuration } from '#/tui/utils/transcript-items';
import type { Instant, TurnFacts } from '#/tui/utils/turn-timeline';

export function workingLabel(turn: TurnFacts | undefined, now: Instant): string {
  return turn?.kind === 'live'
    ? t({
        en: `Working for ${formatDuration(now - turn.start)}`,
        zh: `已工作 ${formatDuration(now - turn.start)}`,
      })
    : t({ en: 'Working…', zh: '工作中…' });
}

export function workedSummary(turn: TurnFacts | undefined): string {
  if (turn?.kind !== 'ended' || turn.outcome !== 'completed') return '';
  const doneAt = new Date(turn.endedAtMs).toLocaleTimeString('en-US', {
    hour: 'numeric',
    minute: '2-digit',
    hour12: true,
  });
  const doneAt24h = new Date(turn.endedAtMs).toLocaleTimeString('zh-CN', {
    hour: '2-digit',
    minute: '2-digit',
    hourCycle: 'h23',
  });
  return t({
    en: `Worked for ${formatDuration(turn.end - turn.start)} · done ${doneAt}`,
    zh: `用时 ${formatDuration(turn.end - turn.start)} · ${doneAt24h} 完成`,
  });
}
