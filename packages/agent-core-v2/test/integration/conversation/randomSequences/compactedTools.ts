import type { ModelRequest } from '@moonshot-ai/testkit/model';

import type { ContextMessage } from '#/agent/contextMemory/types';
import {
  COMPACTION_TOOL_RESULT_STUB,
  planCompactionCut,
  type CompactionCut,
} from '#/features/compaction/fullCompactionService';

export interface CompactedTools {
  readonly lane: string;
  readonly results: ReadonlyMap<string, string>;
}

export function capturedTools(
  history: readonly ContextMessage[],
  lane: string,
  cut: CompactionCut = planCompactionCut(history),
): CompactedTools | undefined {
  if (cut.toolStubs.length === 0) return undefined;
  const { anchorIndex, compactedCount } = cut;
  const anchor = history[anchorIndex];
  if (anchor?.role !== 'assistant' || !anchor.toolCalls.length) return undefined;
  const results = new Map<string, string>();
  for (const message of history.slice(anchorIndex + 1, compactedCount)) {
    if (message.role !== 'tool') continue;
    const call = anchor.toolCalls.find(item => item.id === message.toolCallId);
    if (!call) continue;
    const text = message.content.flatMap(part => part.type === 'text' ? [part.text] : []).join('');
    results.set(call.rawId ?? call.id, text);
  }
  return results.size === 0 ? undefined : { lane, results };
}

type Request = Pick<ModelRequest, 'index' | 'lane' | 'protocol'> & {
  readonly view: { readonly messages: readonly Pick<ModelRequest['view']['messages'][number], 'role' | 'text' | 'calls' | 'callId'>[] };
};

export function toolResultProblems(requests: readonly Request[], captures: ReadonlyMap<number, CompactedTools>, turn: number, callId: string, expected: string): string[] {
  const lane = `turn ${turn}`;
  for (const request of requests) {
    const { messages } = request.view;
    const result = messages.find(message => message.role === 'tool' && message.callId === callId);
    if (!result) continue;
    if (request.lane !== 'compaction') {
      if (request.lane !== lane) return [`tool result ${callId} reached ${request.lane} instead of ${lane}`];
      return result.text.includes(expected) ? [] : [`expected tool result ${callId} to contain ${JSON.stringify(expected)}, got ${JSON.stringify(result.text)}`];
    }
    const capture = captures.get(request.index);
    const before = capture?.results.get(callId);
    if (capture?.lane !== lane || !before?.includes(expected)) return [`missing expected pre-compaction result for ${callId} in ${lane}`];
    const anchor = messages.findLast(message => message.role === 'assistant');
    const stub = request.protocol === 'google' ? JSON.stringify({ output: COMPACTION_TOOL_RESULT_STUB }) : COMPACTION_TOOL_RESULT_STUB;
    if (result.text !== stub || !anchor?.calls.some(call => call.id === callId)) return [`incorrect compaction pairing for ${callId}`];
    const resumed = requests.find(next => next.index > request.index && next.lane !== 'compaction');
    if (resumed?.lane !== lane) return [`after compacting ${callId} expected ${lane}, got ${resumed?.lane ?? 'no continuation'}`];
    return [];
  }
  return [`no tool result for ${callId} in ${lane}`];
}
