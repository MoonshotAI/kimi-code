import type { GoalSnapshot } from '@moonshot-ai/kimi-code-sdk';

import { t } from '#/tui/i18n';
import { formatTokenCount } from '#/utils/usage/usage-format';

interface GoalCompletionStats {
  readonly terminalReason?: string | undefined;
  readonly turnsUsed: number;
  readonly tokensUsed: number;
  readonly wallClockMs: number;
}

export function buildGoalCompletionMessage(goal: GoalSnapshot): string {
  return buildGoalCompletionMessageFromStats(goal);
}

export function buildGoalCompletionMessageFromStats(goal: GoalCompletionStats): string {
  const head = goal.terminalReason
    ? t({
        en: `✓ Goal complete — ${goal.terminalReason}.`,
        zh: `✓ 目标已完成：${goal.terminalReason}。`,
      })
    : t({ en: '✓ Goal complete.', zh: '✓ 目标已完成。' });
  const turns = t({
    en: `${goal.turnsUsed} turn${goal.turnsUsed === 1 ? '' : 's'}`,
    zh: `${goal.turnsUsed} 轮`,
  });
  const stats = t({
    en: `Worked ${turns} over ${formatElapsed(goal.wallClockMs)}, using ${formatTokenCount(goal.tokensUsed)} tokens.`,
    zh: `用时 ${formatElapsed(goal.wallClockMs)}，运行 ${turns}，消耗 ${formatTokenCount(goal.tokensUsed)} tokens。`,
  });
  return `${head}\n${stats}`;
}

function formatElapsed(ms: number): string {
  const totalSeconds = Math.round(ms / 1000);
  if (totalSeconds < 60) return `${totalSeconds}s`;
  const minutes = Math.floor(totalSeconds / 60);
  const seconds = totalSeconds % 60;
  if (minutes < 60) return `${minutes}m${seconds.toString().padStart(2, '0')}s`;
  const hours = Math.floor(minutes / 60);
  return `${hours}h${(minutes % 60).toString().padStart(2, '0')}m`;
}
