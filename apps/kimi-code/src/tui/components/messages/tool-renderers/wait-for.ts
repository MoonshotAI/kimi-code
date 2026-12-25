import type { Component } from '@moonshot-ai/pi-tui';

import { t, type LocalizedText } from '#/tui/i18n';
import { currentTheme } from '#/tui/theme';
import type { ToolCallBlockData, ToolResultBlockData } from '#/tui/types';

import { formatGoalElapsed } from '../goal-format';
import { renderTruncated } from './truncated';
import { dimPaddedText, indentedDimText, type ResultRenderer } from './types';

const DESCRIPTION_MAX = 72;
const RUNNING_SAMPLES = 3;

const FINISHED_STATUS: Readonly<Record<string, LocalizedText>> = {
  completed: { en: 'completed', zh: '已完成' },
  failed: { en: 'failed', zh: '失败' },
  timed_out: { en: 'timed_out', zh: '超时' },
  killed: { en: 'killed', zh: '已停止' },
  lost: { en: 'lost', zh: '已丢失' },
};

type WaitForStatus = 'completed' | 'timed_out' | 'interrupted' | 'no_tasks';

interface WaitForResultView {
  readonly status: WaitForStatus;
  readonly waitedMs: number;
  readonly finishedTaskId?: string;
  readonly finishedStatus?: string;
  readonly finishedDescription?: string;
  readonly extraCount: number;
  readonly runningCount: number;
  readonly runningSamples: readonly string[];
}

export const waitForSummary: ResultRenderer = (toolCall, result, ctx) => {
  if (result.is_error) return renderTruncated(toolCall, result, ctx);
  const view = parseWaitForOutput(result.output);
  if (view === undefined) return renderTruncated(toolCall, result, ctx);

  const out: Component[] = [];
  for (const line of glanceLines(view)) {
    out.push(indentedDimText(2, line));
  }
  if (ctx.expanded && result.output.length > 0) {
    out.push(dimPaddedText(result.output, 4));
  }
  return out;
};

export function buildWaitForHeader(options: {
  readonly toolCall: ToolCallBlockData;
  readonly result: ToolResultBlockData | undefined;
  readonly bullet: string;
  readonly chip: string;
}): string | undefined {
  const { toolCall, result, bullet, chip } = options;
  if (toolCall.name !== 'WaitFor') return undefined;

  const taskId = typeof toolCall.args['task_id'] === 'string' ? toolCall.args['task_id'] : undefined;
  const argText =
    taskId === undefined ? '' : currentTheme.dimFg('textDim', ` (${taskId})`);

  if (result === undefined) {
    const label =
      taskId === undefined
        ? t({ en: 'Waiting for any background task', zh: '正在等待任一后台任务' })
        : t({ en: 'Waiting for background task', zh: '正在等待后台任务' });
    return `${bullet}${currentTheme.boldFg('primary', label)}${argText}`;
  }
  if (result.is_error === true) {
    return `${bullet}${currentTheme.boldFg('error', t({ en: 'Could not wait for background task', zh: '无法等待后台任务' }))}${argText}`;
  }

  const status = parseWaitForOutput(result.output)?.status;
  if (status === 'timed_out') {
    return `${bullet}${currentTheme.boldFg('warning', t({ en: 'Wait timed out', zh: '等待超时' }))}${argText}${chip}`;
  }
  if (status === 'no_tasks') {
    return `${bullet}${currentTheme.boldFg('primary', t({ en: 'No background tasks running', zh: '没有运行中的后台任务' }))}${chip}`;
  }
  if (status === 'interrupted') {
    return `${bullet}${currentTheme.boldFg('primary', t({ en: 'Wait interrupted by new input', zh: '有新输入，等待已中断' }))}${argText}${chip}`;
  }
  const label =
    taskId === undefined
      ? t({ en: 'Waited for a background task', zh: '已等到一个后台任务结束' })
      : t({ en: 'Waited for background task', zh: '已等到后台任务结束' });
  return `${bullet}${currentTheme.boldFg('primary', label)}${argText}${chip}`;
}

export const waitForChip = (_toolCall: ToolCallBlockData, result: ToolResultBlockData): string => {
  if (result.is_error === true) return '';
  const view = parseWaitForOutput(result.output);
  if (view === undefined || view.status === 'no_tasks') return '';
  return formatGoalElapsed(view.waitedMs);
};

function glanceLines(view: WaitForResultView): string[] {
  switch (view.status) {
    case 'no_tasks':
      return [];
    case 'timed_out':
    case 'interrupted': {
      if (view.runningCount === 0) return [];
      const summary = stillRunning(view.runningCount);
      if (view.runningSamples.length === 0) return [summary];
      const remaining = view.runningCount - view.runningSamples.length;
      return [
        t({
          en: `${summary}: ${view.runningSamples.join(', ')}${remaining > 0 ? `, +${String(remaining)} more` : ''}`,
          zh: `${summary}：${view.runningSamples.join('、')}${remaining > 0 ? `，还有 ${String(remaining)} 个` : ''}`,
        }),
      ];
    }
    case 'completed': {
      const taskId = view.finishedTaskId ?? t({ en: 'task', zh: '任务' });
      const status = view.finishedStatus ?? 'completed';
      const marker = status === 'completed' ? '✓' : '✗';
      const description =
        view.finishedDescription === undefined
          ? ''
          : ` · ${truncateOneLine(view.finishedDescription, DESCRIPTION_MAX)}`;
      const statusText = FINISHED_STATUS[status];
      const lines = [
        `${marker} ${taskId} ${statusText === undefined ? status : t(statusText)}${description}`,
      ];
      const parts: string[] = [];
      if (view.extraCount > 0) {
        parts.push(
          t({
            en: `+${String(view.extraCount)} more finished during wait`,
            zh: `等待期间另有 ${String(view.extraCount)} 个结束`,
          }),
        );
      }
      if (view.runningCount > 0) parts.push(stillRunning(view.runningCount));
      if (parts.length > 0) lines.push(parts.join(' · '));
      return lines;
    }
  }
}

function stillRunning(count: number): string {
  return t({
    en: `${String(count)} background task${count === 1 ? '' : 's'} still running`,
    zh: `${String(count)} 个后台任务仍在运行`,
  });
}

export function parseWaitForOutput(output: string): WaitForResultView | undefined {
  const status = field(output, 'wait_status');
  if (
    status !== 'completed' &&
    status !== 'timed_out' &&
    status !== 'interrupted' &&
    status !== 'no_tasks'
  ) {
    return undefined;
  }
  const waitedMs = Number(field(output, 'waited_ms') ?? 0);
  const finished = section(output, 'finished');
  const duringWait = section(output, 'completed_during_wait');
  const stillRunning = section(output, 'still_running');
  const runningCount = stillRunning === undefined ? 0 : countField(stillRunning, 'active_background_tasks');
  return {
    status,
    waitedMs: Number.isFinite(waitedMs) ? waitedMs : 0,
    finishedTaskId: field(output, 'task_id'),
    finishedStatus: finished === undefined ? undefined : field(finished, 'status'),
    finishedDescription: finished === undefined ? undefined : field(finished, 'description'),
    extraCount: duringWait === undefined ? 0 : countOccurrences(duringWait, /^task_id: /gm),
    runningCount,
    runningSamples:
      stillRunning === undefined ? [] : sampleDescriptions(stillRunning, runningCount),
  };
}

function field(text: string, name: string): string | undefined {
  const match = new RegExp(`^${name}: (.+)$`, 'm').exec(text);
  return match?.[1];
}

function countField(text: string, name: string): number {
  const value = Number(field(text, name) ?? 0);
  return Number.isFinite(value) ? value : 0;
}

function section(output: string, name: string): string | undefined {
  const match = new RegExp(`^\\[${name}\\]$`, 'm').exec(output);
  if (match === null) return undefined;
  const rest = output.slice(match.index + match[0].length);
  const next = /^\[/m.exec(rest);
  return (next === null ? rest : rest.slice(0, next.index)).trim();
}

function countOccurrences(text: string, pattern: RegExp): number {
  return text.match(pattern)?.length ?? 0;
}

function sampleDescriptions(stillRunning: string, runningCount: number): readonly string[] {
  const descriptions = [...stillRunning.matchAll(/^description: (.+)$/gm)].map((match) =>
    truncateOneLine(match[1] ?? '', 40),
  );
  return descriptions.slice(0, Math.min(RUNNING_SAMPLES, runningCount));
}

function truncateOneLine(text: string, max: number): string {
  const firstLine = text.replaceAll(/\s+/g, ' ').trim();
  if (firstLine.length <= max) return firstLine;
  return `${firstLine.slice(0, Math.max(0, max - 1))}…`;
}
