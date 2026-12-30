import { createToolMessage, type ToolCall } from '@moonshot-ai/core/llm/message';
import { toolOutcomeMessage } from '@moonshot-ai/core/loop/tool/outcome';
import type { ToolResult } from '@moonshot-ai/core/tool/types';
import { describe, expect, it } from 'vitest';

import { projectMessages } from '@moonshot-ai/core/llm/protocol/rules/structure';
import { shouldRenderWallTime } from '#/agent/contextMemory/toolResultRender';
import type { ContextMessage } from '#/agent/contextMemory/types';
import { historyFromContextPreservingToolNotes } from '#/agent/loop/history';
import { toolResultDataToReturn, type AgentToolResultData } from '#/agent/toolExecutor/toolResult';

const NOTE = '<system>The change is applied; there is no need to Read the file back to check it.</system>';
const CALL_ID = 'call_1';
const toolCall = (name: string): ToolCall => ({ type: 'function', id: CALL_ID, name, arguments: '{}' });

function calling(name: string): ContextMessage {
  return { role: 'assistant', content: [], toolCalls: [toolCall(name)] };
}

function sentLive(name: string, result: AgentToolResultData, durationMs?: number): unknown {
  const returned = toolResultDataToReturn(result, name);
  const settled: ToolResult = {
    toolCallId: CALL_ID,
    content: returned.content,
    outcome: returned.outcome === 'failed'
      ? { type: 'failed', error: { outcome: 'failed', type: 'error', phase: 'execute', reason: returned.reason } }
      : { type: 'success' },
    ...(typeof result.note === 'string' ? { note: result.note } : {}),
    ...(durationMs === undefined ? {} : { durationMs }),
  };
  const message = toolOutcomeMessage(toolCall(name), settled);
  return projectMessages([calling(name), message], { renderWallTime: shouldRenderWallTime }).at(-1);
}

function sentAfterResume(name: string, result: AgentToolResultData, durationMs?: number): unknown {
  const output = result.output;
  const message: ContextMessage = {
    ...createToolMessage(CALL_ID, typeof output === 'string' ? output : [...output]),
    isError: result.isError,
    note: result.note,
    durationMs,
  };
  const [restored] = historyFromContextPreservingToolNotes([message]);
  return projectMessages([calling(name), restored!], { renderWallTime: shouldRenderWallTime }).at(-1);
}

describe('a tool result with a note', () => {
  it.each<[string, string, AgentToolResultData, number | undefined, unknown]>([
    [
      'a Write that succeeded',
      'Write',
      { output: 'Wrote 8 bytes to out.txt', note: NOTE },
      undefined,
      [{ type: 'text', text: 'Wrote 8 bytes to out.txt' }, { type: 'text', text: NOTE }],
    ],
    [
      'an Edit that succeeded',
      'Edit',
      { output: 'Replaced 1 occurrence in notes.txt', note: NOTE },
      undefined,
      [{ type: 'text', text: 'Replaced 1 occurrence in notes.txt' }, { type: 'text', text: NOTE }],
    ],
    [
      'a failed tool',
      'Write',
      { output: 'Permission denied: out.txt', isError: true, note: NOTE },
      undefined,
      [
        { type: 'text', text: '<system>ERROR: Tool execution failed.</system>' },
        { type: 'text', text: 'Permission denied: out.txt' },
        { type: 'text', text: NOTE },
      ],
    ],
    [
      'a tool that shows its wall time',
      'Bash',
      { output: 'done', note: '<system>Output truncated.</system>' },
      1500,
      [{ type: 'text', text: 'Wall time: 1.500 seconds\ndone' }, { type: 'text', text: '<system>Output truncated.</system>' }],
    ],
    [
      'TaskOutput does not prepend tool wall time',
      'TaskOutput',
      { output: 'task_elapsed: 6m 00s\nstatus: running' },
      360000,
      [{ type: 'text', text: 'task_elapsed: 6m 00s\nstatus: running' }],
    ],
    [
      'TaskStop does not prepend tool wall time',
      'TaskStop',
      { output: 'task_elapsed: 6m 21s\nstatus: killed' },
      31,
      [{ type: 'text', text: 'task_elapsed: 6m 21s\nstatus: killed' }],
    ],
    [
      'a tool whose output the executor reported as empty',
      'Write',
      { output: 'Tool output is empty.', note: NOTE },
      undefined,
      [{ type: 'text', text: 'Tool output is empty.' }, { type: 'text', text: NOTE }],
    ],
  ])('is sent the same after the session is restored as it was live: %s', (_label, name, result, durationMs, expectedContent) => {
    const live = sentLive(name, result, durationMs);
    const resumed = sentAfterResume(name, result, durationMs);
    expect(resumed).toMatchObject({ role: 'tool', toolCallId: CALL_ID, content: expectedContent });
    expect(live).toMatchObject({ role: 'tool', toolCallId: CALL_ID, content: expectedContent });
  });
});
