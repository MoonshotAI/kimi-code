import type { ToolCall } from '#/llm/message';
import { formatToolArgumentsIssue } from '#/tool/args';

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

export function normalizeCompletedToolCall(call: ToolCall): ToolCall {
  const raw = call.arguments;
  if (raw === null || raw.trim() === '') return call;
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw) as unknown;
  } catch (error) {
    const reason = error instanceof Error ? error.message : String(error);
    return {
      ...call,
      arguments: '{}',
      argumentsError: formatToolArgumentsIssue(`Tool arguments are not valid JSON: ${reason}`, raw),
    };
  }
  if (isPlainObject(parsed)) return call;
  return {
    ...call,
    arguments: '{}',
    argumentsError: formatToolArgumentsIssue('Tool arguments must be a JSON object.', raw),
  };
}
