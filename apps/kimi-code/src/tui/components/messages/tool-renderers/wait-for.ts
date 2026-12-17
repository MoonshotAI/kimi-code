import type { ToolCallBlockData, ToolResultBlockData } from '#/tui/types';

import {
  buildTaskWaitHeader,
  parseWaitForOutput,
  renderTaskWaitSummary,
  taskWaitElapsedChip,
} from './task-output';
import type { ResultRenderer } from './types';

export { parseWaitForOutput } from './task-output';

export const waitForSummary: ResultRenderer = (toolCall, result, ctx) =>
  renderTaskWaitSummary(parseWaitForOutput, toolCall, result, ctx);

export function buildWaitForHeader(options: {
  readonly toolCall: ToolCallBlockData;
  readonly result: ToolResultBlockData | undefined;
  readonly bullet: string;
  readonly chip: string;
}): string | undefined {
  const { toolCall, result } = options;
  if (toolCall.name !== 'WaitFor') return undefined;
  return buildTaskWaitHeader({
    ...options,
    status: result === undefined || result.is_error === true ? undefined : parseWaitForOutput(result.output)?.status,
    isSnapshot: false,
    errorLabel: 'Could not wait for background task',
  });
}

export const waitForChip = (_toolCall: ToolCallBlockData, result: ToolResultBlockData): string =>
  taskWaitElapsedChip(result, parseWaitForOutput(result.output));
