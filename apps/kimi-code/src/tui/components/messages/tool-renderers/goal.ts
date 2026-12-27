import type { Component } from '@moonshot-ai/pi-tui';
import { themeColor } from '@moonshot-ai/pi-tui/dom';

import { t } from '#/tui/i18n';
import { currentTheme } from '#/tui/theme';
import type { ToolCallBlockData, ToolResultBlockData } from '#/tui/types';
import { formatTokenCount } from '#/utils/usage/usage-format';

import { formatGoalElapsed, goalStatusName, pluralizeGoalCount } from '../goal-format';
import { renderTruncated } from './truncated';
import { styledToolSpan, ToolTextComponent, type ResultRenderer } from './types';

type GoalToolName = 'CreateGoal' | 'GetGoal' | 'SetGoalBudget' | 'UpdateGoal';

interface GoalSnapshotView {
  readonly objective: string;
  readonly status: string;
  readonly turnsUsed: number;
  readonly tokensUsed: number;
  readonly wallClockMs: number;
  readonly terminalReason?: string | undefined;
}

const GOAL_TOOLS = new Set<string>([
  'CreateGoal',
  'GetGoal',
  'SetGoalBudget',
  'UpdateGoal',
]);

export function isGoalToolName(toolName: string): toolName is GoalToolName {
  return GOAL_TOOLS.has(toolName);
}

export const goalSummary: ResultRenderer = (toolCall, result, ctx) => {
  if (result.is_error) return renderTruncated(toolCall, result, ctx);

  switch (toolCall.name) {
    case 'CreateGoal':
    case 'GetGoal':
      return renderGoalSnapshot(toolCall, result, ctx);
    case 'SetGoalBudget':
    case 'UpdateGoal':
      return [];
    default:
      return renderTruncated(toolCall, result, ctx);
  }
};

export function buildGoalToolHeader(options: {
  readonly toolCall: ToolCallBlockData;
  readonly result: ToolResultBlockData | undefined;
  readonly bullet: string;
  readonly chip: string;
}): string | undefined {
  const { toolCall, result, bullet, chip } = options;
  if (!isGoalToolName(toolCall.name)) return undefined;

  const tone = result?.is_error === true ? 'error' : 'primary';
  const label = currentTheme.boldFg(tone, goalToolLabel(toolCall.name, result, toolCall.args));
  const arg =
    toolCall.name === 'UpdateGoal'
      ? undefined
      : formatGoalToolArgument(toolCall.name, toolCall.args);
  const argText =
    arg === undefined
      ? ''
      : currentTheme.dimFg('textDim', t({ en: ` (${arg})`, zh: `（${arg}）` }));
  return `${bullet}${label}${argText}${chip}`;
}

function formatGoalBudgetArg(args: Record<string, unknown>): string | undefined {
  const value = args['value'];
  const unit = args['unit'];
  if (typeof value !== 'number' || !Number.isFinite(value) || typeof unit !== 'string') {
    return undefined;
  }
  if (unit.length === 0) return undefined;
  const normalized = unit === 'turns' || unit === 'tokens'
    ? Math.max(1, Math.round(value))
    : value;
  return `${String(normalized)} ${budgetUnitName(unit, normalized)}`;
}

function budgetUnitName(unit: string, count: number): string {
  const singular = unit.endsWith('s') ? unit.slice(0, -1) : unit;
  const en = count === 1 ? singular : unit;
  switch (unit) {
    case 'turns':
      return t({ en, zh: '轮' });
    case 'milliseconds':
      return t({ en, zh: '毫秒' });
    case 'seconds':
      return t({ en, zh: '秒' });
    case 'minutes':
      return t({ en, zh: '分钟' });
    case 'hours':
      return t({ en, zh: '小时' });
    default:
      return en;
  }
}

export function goalStatusChip(output: string): string {
  const goal = parseGoalValue(output);
  if (goal === undefined) return '';
  if (goal === null) return t({ en: 'no goal', zh: '没有目标' });
  return goalStatusName(stringField(goal, 'status') ?? '');
}

function renderGoalSnapshot(
  toolCall: ToolCallBlockData,
  result: ToolResultBlockData,
  _ctx: Parameters<ResultRenderer>[2],
): Component[] {
  const goal = parseGoalToolOutput(result.output);
  if (goal === undefined) return renderTruncated(toolCall, result, _ctx);

  const muted = (s: string) => currentTheme.dimFg('textDim', s);
  const value = (s: string) => currentTheme.fg('text', s);
  const mutedLine = (indent: number, text: string, ansiPrefixInside: boolean): ToolTextComponent =>
    new ToolTextComponent(
      ansiPrefixInside ? muted(`${' '.repeat(indent)}${text}`) : `${' '.repeat(indent)}${muted(text)}`,
      0,
      0,
      {
        paddingLeft: indent,
        build: () => [styledToolSpan(text, { color: themeColor('textDim'), dim: true })],
      },
    );
  if (goal === null)
    return [mutedLine(2, t({ en: 'No current goal.', zh: '当前没有目标。' }), true)];

  const status = goalStatusName(goal.status);
  const objective = truncateOneLine(goal.objective, 96);
  const headline = t({ en: `Goal ${status}: ${objective}`, zh: `目标（${status}）：${objective}` });
  const out: Component[] = [
    new ToolTextComponent(`  ${value(headline)}`, 0, 0, {
      paddingLeft: 2,
      build: () => [styledToolSpan(headline, { color: themeColor('text') })],
    }),
    mutedLine(4, formatGoalStats(goal), false),
  ];
  if (goal.terminalReason !== undefined && goal.terminalReason.length > 0) {
    out.push(mutedLine(4, goal.terminalReason, false));
  }
  return out;
}

function goalToolLabel(
  toolName: GoalToolName,
  result: ToolResultBlockData | undefined,
  args: Record<string, unknown>,
): string {
  const failed = result?.is_error === true;
  const finished = result !== undefined;
  switch (toolName) {
    case 'CreateGoal':
      return failed
        ? t({ en: 'Could not start goal', zh: '无法开始目标' })
        : finished
          ? t({ en: 'Started goal', zh: '已开始目标' })
          : t({ en: 'Starting goal', zh: '正在开始目标' });
    case 'GetGoal':
      return failed
        ? t({ en: 'Could not check goal', zh: '无法查看目标' })
        : finished
          ? t({ en: 'Checked goal', zh: '已查看目标' })
          : t({ en: 'Checking goal', zh: '正在查看目标' });
    case 'SetGoalBudget':
      return failed
        ? t({ en: 'Could not set goal budget', zh: '无法设置目标预算' })
        : finished
          ? t({ en: 'Set goal budget', zh: '已设置目标预算' })
          : t({ en: 'Setting goal budget', zh: '正在设置目标预算' });
    case 'UpdateGoal': {
      const reported = stringArg(args, 'status');
      if (reported === undefined) {
        return failed
          ? t({ en: 'Could not report goal status', zh: '无法更新目标状态' })
          : finished
            ? t({ en: 'Reported goal status', zh: '已更新目标状态' })
            : t({ en: 'Reporting goal status', zh: '正在更新目标状态' });
      }
      const status = goalStatusName(reported);
      return failed
        ? t({ en: `Could not report goal ${status}`, zh: `无法将目标标为「${status}」` })
        : finished
          ? t({ en: `Reported goal ${status}`, zh: `已将目标标为「${status}」` })
          : t({ en: `Reporting goal ${status}`, zh: `正在将目标标为「${status}」` });
    }
  }
}

function formatGoalToolArgument(
  toolName: GoalToolName,
  args: Record<string, unknown>,
): string | undefined {
  switch (toolName) {
    case 'CreateGoal': {
      const objective = stringArg(args, 'objective');
      return objective === undefined ? undefined : truncateOneLine(objective, 60);
    }
    case 'SetGoalBudget':
      return formatGoalBudgetArg(args);
    case 'UpdateGoal':
      return stringArg(args, 'status');
    case 'GetGoal':
      return undefined;
  }
}

export function parseGoalToolOutput(output: string): GoalSnapshotView | null | undefined {
  const goal = parseGoalValue(output);
  if (goal === undefined || goal === null) return goal;
  const objective = stringField(goal, 'objective');
  const status = stringField(goal, 'status');
  if (objective === undefined || status === undefined) return undefined;
  return {
    objective,
    status,
    turnsUsed: numberField(goal, 'turnsUsed'),
    tokensUsed: numberField(goal, 'tokensUsed'),
    wallClockMs: numberField(goal, 'wallClockMs'),
    terminalReason: stringField(goal, 'terminalReason'),
  };
}

function parseGoalValue(output: string): Record<string, unknown> | null | undefined {
  let parsed: unknown;
  try {
    parsed = JSON.parse(output);
  } catch {
    return undefined;
  }
  if (!isRecord(parsed) || !('goal' in parsed)) return undefined;
  const goal = parsed['goal'];
  if (goal === null) return null;
  if (!isRecord(goal)) return undefined;
  return goal;
}

function formatGoalStats(goal: GoalSnapshotView): string {
  return [
    t({ en: pluralizeGoalCount(goal.turnsUsed, 'turn'), zh: `${goal.turnsUsed} 轮` }),
    `${formatTokenCount(goal.tokensUsed)} tokens`,
    formatGoalElapsed(goal.wallClockMs),
  ].join(' · ');
}

function truncateOneLine(text: string, max: number): string {
  const firstLine = text.replaceAll(/\s+/g, ' ').trim();
  if (firstLine.length <= max) return firstLine;
  return `${firstLine.slice(0, Math.max(0, max - 1))}…`;
}

function stringArg(args: Record<string, unknown>, key: string): string | undefined {
  const value = args[key];
  return typeof value === 'string' && value.length > 0 ? value : undefined;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function stringField(record: Record<string, unknown>, key: string): string | undefined {
  const value = record[key];
  return typeof value === 'string' ? value : undefined;
}

function numberField(record: Record<string, unknown>, key: string): number {
  const value = record[key];
  return typeof value === 'number' && Number.isFinite(value) ? value : 0;
}
