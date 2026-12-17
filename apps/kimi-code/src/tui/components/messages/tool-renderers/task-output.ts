import { Text, type Component } from '@moonshot-ai/pi-tui';

import { currentTheme } from '#/tui/theme';
import type { ToolCallBlockData, ToolResultBlockData } from '#/tui/types';

import { formatGoalElapsed, truncateOneLine } from '../goal-format';
import { renderTruncated } from './truncated';
import type { ResultRenderer } from './types';

const DESCRIPTION_MAX = 72;
const RUNNING_SAMPLES = 3;

export type TaskWaitStatus = 'completed' | 'snapshot' | 'timed_out' | 'interrupted' | 'no_tasks';

export interface TaskWaitResultView {
  readonly status: TaskWaitStatus;
  readonly waitedMs: number;
  readonly taskId?: string;
  readonly taskStatus?: string;
  readonly taskDescription?: string;
  readonly newOutputBytes?: number;
  readonly extraCount: number;
  readonly runningCount: number;
  readonly runningSamples: readonly string[];
}

export function renderTaskWaitSummary(
  parse: (output: string) => TaskWaitResultView | undefined,
  toolCall: ToolCallBlockData,
  result: ToolResultBlockData,
  ctx: Parameters<ResultRenderer>[2],
): Component[] {
  if (result.is_error) return renderTruncated(toolCall, result, ctx);
  const view = parse(result.output);
  if (view === undefined) return renderTruncated(toolCall, result, ctx);

  const out: Component[] = [];
  for (const line of glanceLines(view)) {
    out.push(new Text(`  ${currentTheme.dim(line)}`, 0, 0));
  }
  if (ctx.expanded && result.output.length > 0) {
    out.push(new Text(currentTheme.dim(result.output), 4, 0));
  }
  return out;
}

export const taskOutputSummary: ResultRenderer = (toolCall, result, ctx) =>
  renderTaskWaitSummary(parseTaskOutputView, toolCall, result, ctx);

export function buildTaskWaitHeader(options: {
  readonly toolCall: ToolCallBlockData;
  readonly result: ToolResultBlockData | undefined;
  readonly bullet: string;
  readonly chip: string;
  readonly status: TaskWaitStatus | undefined;
  readonly isSnapshot: boolean;
  readonly errorLabel: string;
}): string {
  const { toolCall, result, bullet, chip, status, isSnapshot, errorLabel } = options;
  const taskId = typeof toolCall.args['task_id'] === 'string' ? toolCall.args['task_id'] : undefined;
  const argText =
    taskId === undefined ? '' : currentTheme.dimFg('textDim', ` (${taskId})`);

  if (result === undefined) {
    const label = isSnapshot
      ? 'Reading background task output'
      : taskId === undefined
        ? 'Waiting for any background task'
        : 'Waiting for background task';
    return `${bullet}${currentTheme.boldFg('primary', label)}${argText}`;
  }
  if (result.is_error === true) {
    return `${bullet}${currentTheme.boldFg('error', errorLabel)}${argText}`;
  }

  if (status === 'timed_out') {
    return `${bullet}${currentTheme.boldFg('warning', 'Wait timed out')}${argText}${chip}`;
  }
  if (status === 'no_tasks') {
    return `${bullet}${currentTheme.boldFg('primary', 'No background tasks running')}${chip}`;
  }
  if (status === 'interrupted') {
    return `${bullet}${currentTheme.boldFg('primary', 'Wait interrupted by new input')}${argText}${chip}`;
  }
  if (status === 'snapshot') {
    return `${bullet}${currentTheme.boldFg('primary', 'Background task snapshot')}${argText}${chip}`;
  }
  if (isSnapshot) {
    return `${bullet}${currentTheme.boldFg('primary', 'Background task output')}${argText}${chip}`;
  }
  const label = taskId === undefined ? 'Waited for a background task' : 'Waited for background task';
  return `${bullet}${currentTheme.boldFg('primary', label)}${argText}${chip}`;
}

export function buildTaskOutputHeader(options: {
  readonly toolCall: ToolCallBlockData;
  readonly result: ToolResultBlockData | undefined;
  readonly bullet: string;
  readonly chip: string;
}): string | undefined {
  const { toolCall, result } = options;
  if (toolCall.name !== 'TaskOutput') return undefined;
  return buildTaskWaitHeader({
    ...options,
    status: result === undefined || result.is_error === true ? undefined : parseTaskOutputView(result.output)?.status,
    isSnapshot: toolCall.args['timeout'] === 0 || toolCall.args['timeout'] === undefined,
    errorLabel: 'Could not read background task output',
  });
}

export function taskWaitElapsedChip(
  result: ToolResultBlockData,
  view: TaskWaitResultView | undefined,
): string {
  if (result.is_error === true) return '';
  if (view === undefined || view.status === 'no_tasks') return '';
  return formatGoalElapsed(view.waitedMs);
}

export const taskOutputChip = (toolCall: ToolCallBlockData, result: ToolResultBlockData): string => {
  const isSnapshot = toolCall.args['timeout'] === 0 || toolCall.args['timeout'] === undefined;
  if (isSnapshot) return '';
  return taskWaitElapsedChip(result, parseTaskOutputView(result.output));
};

function glanceLines(view: TaskWaitResultView): string[] {
  switch (view.status) {
    case 'no_tasks':
      return [];
    case 'timed_out':
    case 'interrupted': {
      const lines: string[] = [];
      if (view.newOutputBytes !== undefined && view.newOutputBytes > 0) {
        lines.push(`+${String(view.newOutputBytes)} bytes new output`);
      }
      if (view.runningCount === 0) return lines;
      const summary = `${pluralizeTasks(view.runningCount)} still running`;
      if (view.runningSamples.length === 0) return [...lines, summary];
      const remaining = view.runningCount - view.runningSamples.length;
      const tail = remaining > 0 ? `, +${String(remaining)} more` : '';
      return [...lines, `${summary}: ${view.runningSamples.join(', ')}${tail}`];
    }
    case 'snapshot': {
      const taskId = view.taskId ?? 'task';
      const status = view.taskStatus ?? 'running';
      const description =
        view.taskDescription === undefined
          ? ''
          : ` · ${truncateOneLine(view.taskDescription, DESCRIPTION_MAX)}`;
      const lines = [`${taskId} ${status}${description}`];
      if (view.newOutputBytes !== undefined && view.newOutputBytes > 0) {
        lines.push(`+${String(view.newOutputBytes)} bytes new output`);
      }
      if (view.runningCount > 0) lines.push(`${pluralizeTasks(view.runningCount)} still running`);
      return lines;
    }
    case 'completed': {
      const taskId = view.taskId ?? 'task';
      const status = view.taskStatus ?? 'completed';
      const marker = status === 'completed' ? '✓' : '✗';
      const description =
        view.taskDescription === undefined
          ? ''
          : ` · ${truncateOneLine(view.taskDescription, DESCRIPTION_MAX)}`;
      const lines = [`${marker} ${taskId} ${status}${description}`];
      const parts: string[] = [];
      if (view.newOutputBytes !== undefined && view.newOutputBytes > 0) {
        parts.push(`+${String(view.newOutputBytes)} bytes new output`);
      }
      if (view.extraCount > 0) parts.push(`+${String(view.extraCount)} more finished during wait`);
      if (view.runningCount > 0) parts.push(`${pluralizeTasks(view.runningCount)} still running`);
      if (parts.length > 0) lines.push(parts.join(' · '));
      return lines;
    }
  }
}

function pluralizeTasks(count: number): string {
  return `${String(count)} background task${count === 1 ? '' : 's'}`;
}

export function parseTaskWaitSections(output: string, status: TaskWaitStatus): TaskWaitResultView {
  const waitedMs = Number(field(output, 'waited_ms') ?? 0);
  const taskSection = section(output, 'finished') ?? section(output, 'task');
  const duringWait = section(output, 'completed_during_wait');
  const stillRunning = section(output, 'still_running');
  const newOutputMatch = /^\[new_output\] \(bytes (\d+)\.\.(\d+), new since last check\)/m.exec(output);
  const runningCount = stillRunning === undefined ? 0 : countField(stillRunning, 'active_background_tasks');
  return {
    status,
    waitedMs: Number.isFinite(waitedMs) ? waitedMs : 0,
    taskId: field(output, 'task_id'),
    taskStatus: taskSection === undefined ? undefined : field(taskSection, 'status'),
    taskDescription: taskSection === undefined ? undefined : field(taskSection, 'description'),
    newOutputBytes:
      newOutputMatch === null ? 0 : Number(newOutputMatch[2]) - Number(newOutputMatch[1]),
    extraCount: duringWait === undefined ? 0 : countOccurrences(duringWait, /^task_id: /gm),
    runningCount,
    runningSamples:
      stillRunning === undefined ? [] : sampleDescriptions(stillRunning, runningCount),
  };
}

export function parseTaskOutputView(output: string): TaskWaitResultView | undefined {
  const status = field(output, 'output_status');
  if (status === undefined) {
    const legacyHeader = output.split('[output]', 1)[0] ?? '';
    const taskId = field(legacyHeader, 'task_id');
    if (taskId === undefined) return undefined;
    return {
      status: 'snapshot',
      waitedMs: 0,
      taskId,
      taskStatus: field(legacyHeader, 'status'),
      taskDescription: field(legacyHeader, 'description'),
      newOutputBytes: 0,
      extraCount: 0,
      runningCount: 0,
      runningSamples: [],
    };
  }
  if (
    status !== 'completed' &&
    status !== 'snapshot' &&
    status !== 'timed_out' &&
    status !== 'interrupted' &&
    status !== 'no_tasks'
  ) {
    return undefined;
  }
  return parseTaskWaitSections(output, status);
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

export function parseWaitForOutput(output: string): TaskWaitResultView | undefined {
  const status = field(output, 'wait_status');
  if (
    status !== 'completed' &&
    status !== 'timed_out' &&
    status !== 'interrupted' &&
    status !== 'no_tasks'
  ) {
    return undefined;
  }
  return parseTaskWaitSections(output, status);
}
