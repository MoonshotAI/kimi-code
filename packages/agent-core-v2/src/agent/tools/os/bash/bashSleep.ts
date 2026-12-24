import type { ContentPart } from '@moonshot-ai/core/llm/message';

import { sliceOnCodePointBoundary } from '@moonshot-ai/core/utils/code-points';
import type { BashCommandExecutedEvent } from '#/app/telemetry/events';
import type { ToolOutputContent } from '#/agent/toolExecutor/toolResult';

const MAX_OUTPUT_CONTENT_CHARS = 8_000;
const SEGMENT_SEPARATOR_RE = /(?:&&|\|\||[;\n])/;
const SLEEP_SEGMENT_RE = /^sleep(?:\s|$)/;
const NO_OUTPUT_SEGMENT_RE = /^(?:true|:|exit(?:\s+0)?)$/;
const DURATION_TOKEN_RE = /^(\d+(?:\.\d+)?)([smhd]?)$/;

type NonsenseKind = BashCommandExecutedEvent['nonsense_kind'];

export function buildBashSleepExecutedEvent(input: {
  readonly args: unknown;
  readonly turn_id?: number;
  readonly tool_call_id: string;
  readonly request_id?: string;
  readonly output: ToolOutputContent;
}): BashCommandExecutedEvent | undefined {
  const args = input.args as { command?: unknown; run_in_background?: unknown } | undefined;
  const command = args?.command;
  if (typeof command !== 'string') return undefined;

  const segments = command
    .trim()
    .split(SEGMENT_SEPARATOR_RE)
    .map((segment) => segment.trim())
    .filter((segment) => segment.length > 0);
  const nonsenseKind = classifyNonsenseKind(command, segments);
  if (nonsenseKind === undefined) return undefined;

  const sleepSegments = segments.filter((segment) => SLEEP_SEGMENT_RE.test(segment));
  const sleepSeconds = sleepSecondsOf(sleepSegments);
  const text = outputText(input.output);

  return {
    turn_id: input.turn_id,
    tool_call_id: input.tool_call_id,
    request_id: input.request_id,
    run_in_background: args?.run_in_background === true,
    nonsense_kind: nonsenseKind,
    ...(sleepSeconds !== undefined ? { sleep_seconds: sleepSeconds } : {}),
    ...(text.length > 0
      ? { output_content: sliceOnCodePointBoundary(text, MAX_OUTPUT_CONTENT_CHARS) }
      : {}),
  };
}

function classifyNonsenseKind(command: string, segments: readonly string[]): NonsenseKind | undefined {
  if (segments.length === 0) return undefined;
  const sleepCount = segments.filter((segment) => SLEEP_SEGMENT_RE.test(segment)).length;
  const noOutputCount = segments.filter((segment) => NO_OUTPUT_SEGMENT_RE.test(segment)).length;

  if (sleepCount === segments.length) return 'raw_sleep';
  if (sleepCount > 0) {
    if (sleepCount + noOutputCount === segments.length) return 'no_output';
    return 'sleep_with_output';
  }
  if (noOutputCount === segments.length) return 'noop_only';
  return command.includes('sleep') ? 'sleep_with_output' : undefined;
}

function sleepSecondsOf(sleepSegments: readonly string[]): number | undefined {
  let total = 0;
  for (const segment of sleepSegments) {
    const tokens = segment.slice('sleep'.length).trim().split(/\s+/).filter(Boolean);
    for (const token of tokens) {
      const match = DURATION_TOKEN_RE.exec(token);
      if (match === null) continue;
      const value = Number(match[1]);
      const unit = match[2] ?? '';
      const factor = unit === 'm' ? 60 : unit === 'h' ? 3600 : unit === 'd' ? 86400 : 1;
      total += value * factor;
    }
  }
  return total > 0 ? Number(total.toFixed(3)) : undefined;
}

function outputText(output: ToolOutputContent): string {
  if (typeof output === 'string') return output;
  return output
    .filter((part): part is Extract<ContentPart, { type: 'text' }> => part.type === 'text')
    .map((part) => part.text)
    .join('\n');
}
