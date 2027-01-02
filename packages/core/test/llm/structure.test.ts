import { describe, expect, it } from 'vitest';

import { openAIProtocol } from '#/llm/builtin/protocol/openai/index';
import {
  createAssistantMessage,
  createToolMessage,
  createUserMessage,
  renderToolResultForModel,
  type Message,
  type ToolCall,
} from '#/llm/message';
import {
  createStructureRecovery,
  createStructureResolver,
} from '#/llm/policy/structure';
import {
  cleanMessages,
  projectMessages,
  projectMessagesStrict,
} from '#/llm/protocol/rules/structure';
import type { LlmErrorMessage, LlmNoticeInput } from '#/llm/response';
import { createRequester } from '#/llm/requester';

import { TEST_MODEL } from './harness';

const INTERRUPTED_TEXT =
  'Tool result is not available in the current context. Do not assume the tool completed successfully.';

function call(id: string, name = 'Lookup'): ToolCall {
  return { type: 'function', id, name, arguments: '{}' };
}

function roles(messages: readonly Message[]): string[] {
  return messages.map((message) => message.role === 'tool' ? `tool:${message.toolCallId}` : message.role);
}

function requestWith(messages: readonly Message[]) {
  return createRequester().request({
    model: TEST_MODEL,
    protocol: { name: 'openai', base: openAIProtocol },
    content: { messages },
  });
}

const control = (appliedRecoveries: { strategy: string; action: string }[] = []) => ({
  signal: new AbortController().signal,
  appliedRecoveries,
  report: () => {},
});

describe('projectMessages with core message attributes', () => {
  it('skips partial assistant exchanges without stranding their results', () => {
    const history = [
      createUserMessage('go'),
      createAssistantMessage([], [call('c1')], { partial: true }),
      createToolMessage('c1', 'orphan of partial'),
      createAssistantMessage([{ type: 'text', text: 'recovered' }], []),
    ];
    const notices: LlmNoticeInput[] = [];
    const projected = projectMessages(history, { report: (notice) => notices.push(notice) });

    expect(roles(projected)).toEqual(['user', 'assistant']);
    expect(notices.map((notice) => notice.code)).toEqual(['orphan_tool_result_dropped']);
  });

  it('renders tool note, error status, and wall time from attributes and strips rendered fields', () => {
    const history = [
      createUserMessage('go'),
      createAssistantMessage([], [call('c1', 'Bash')]),
      createToolMessage('c1', 'done', {
        source: 'tool',
        note: '<system>Output truncated.</system>',
        durationMs: 1500,
      }),
      createAssistantMessage([], [call('c2', 'Read')]),
      createToolMessage('c2', '', { source: 'tool', isError: true, durationMs: 2500 }),
    ];

    const projected = projectMessages(history, {
      renderWallTime: (name) => name === 'Bash',
    });

    expect(projected[2]).toEqual({
      role: 'tool',
      toolCallId: 'c1',
      content: [
        { type: 'text', text: 'Wall time: 1.500 seconds\ndone' },
        { type: 'text', text: '<system>Output truncated.</system>' },
      ],
      attributes: { source: 'tool' },
    });
    expect(projected[4]).toEqual({
      role: 'tool',
      toolCallId: 'c2',
      content: [
        { type: 'text', text: '<system>ERROR: Tool execution failed. Tool output is empty.</system>' },
      ],
      attributes: { source: 'tool' },
    });
  });

  it('keeps raw tool content untouched when its trailing text matches the note', () => {
    const note = '<system>The change is applied.</system>';
    const stored = createToolMessage('c1', [{ type: 'text', text: `Wrote 8 bytes\n${note}` }], { note });
    const projected = projectMessages([
      createAssistantMessage([], [call('c1', 'Write')]),
      stored,
    ]);
    expect(projected[1]?.content).toEqual([
      { type: 'text', text: `Wrote 8 bytes\n${note}` },
      { type: 'text', text: note },
    ]);
    expect(stored.content).toEqual([{ type: 'text', text: `Wrote 8 bytes\n${note}` }]);
  });

  it('preserves meta and passthrough on single-text tool results and blank text signed by passthrough', () => {
    const passthrough = { 'openai#https://api.example.test/v1#m': { extra: true } };
    const projected = projectMessages([
      createUserMessage([
        { type: 'text', text: '   ', passthrough },
        { type: 'text', text: 'go' },
      ]),
      createAssistantMessage([], [call('c1')]),
      createToolMessage('c1', [{ type: 'text', text: 'ok', meta: { tag: 'keep' }, passthrough }]),
    ]);

    expect(projected[0]?.content).toHaveLength(2);
    expect(projected[2]?.content).toEqual([
      { type: 'text', text: 'ok', meta: { tag: 'keep' }, passthrough },
    ]);
  });

  it('synthesizes unanswered calls, drops orphans, and pulls reordered results next to their call', () => {
    const notices: LlmNoticeInput[] = [];
    const projected = projectMessages(
      [
        createUserMessage('go'),
        createAssistantMessage([], [call('c1'), call('c2')]),
        createUserMessage('<system-reminder>note</system-reminder>'),
        createToolMessage('c2', 'two'),
        createToolMessage('ghost', 'orphan'),
        createUserMessage('next'),
        createAssistantMessage([], [call('c3')]),
        createUserMessage('after interrupt'),
      ],
      { report: (notice) => notices.push(notice) },
    );

    expect(roles(projected)).toEqual([
      'user',
      'assistant',
      'tool:c1',
      'tool:c2',
      'user',
      'user',
      'assistant',
      'tool:c3',
      'user',
    ]);
    expect(projected[2]?.content).toEqual([{ type: 'text', text: INTERRUPTED_TEXT }]);
    expect(projected[3]?.content).toEqual([{ type: 'text', text: 'two' }]);
    expect(notices.map((notice) => [notice.code, notice.data])).toEqual([
      ['tool_result_reordered', { toolCallId: 'c2' }],
      ['orphan_tool_result_dropped', { toolCallId: 'ghost' }],
      ['tool_result_synthesized', { toolCallId: 'c1', trailing: false }],
      ['tool_result_synthesized', { toolCallId: 'c3', trailing: false }],
    ]);
  });
});

describe('projectMessagesStrict', () => {
  it('dedupes duplicate calls, reattaches late results, merges assistants, and drops leading non-user messages', () => {
    const notices: LlmNoticeInput[] = [];
    const projected = projectMessagesStrict(
      [
        createAssistantMessage([{ type: 'text', text: 'stale' }], []),
        createUserMessage('go'),
        createAssistantMessage([{ type: 'text', text: 'first' }], [call('dup')]),
        createAssistantMessage([{ type: 'text', text: 'second' }], [call('dup')]),
        createToolMessage('dup', 'late result'),
        createToolMessage('dup', 'duplicate result'),
        createUserMessage('next'),
      ],
      { report: (notice) => notices.push(notice) },
    );

    expect(roles(projected)).toEqual(['user', 'assistant', 'tool:dup', 'assistant', 'user']);
    expect(projected[1]).toMatchObject({
      role: 'assistant',
      content: [{ type: 'text', text: 'first' }],
      toolCalls: [call('dup')],
    });
    expect(projected[2]?.content).toEqual([{ type: 'text', text: 'late result' }]);
    expect(projected[3]).toMatchObject({
      role: 'assistant',
      content: [{ type: 'text', text: 'second' }],
      toolCalls: [],
    });
    expect(notices.map((notice) => notice.code).toSorted()).toEqual([
      'duplicate_tool_call_dropped',
      'leading_non_user_dropped',
      'orphan_tool_result_dropped',
      'tool_result_synthesized',
    ]);
  });
});

describe('core structure policy', () => {
  it('does not report public llm.notice events unless an explicit report sink is provided', async () => {
    const publicNotices: LlmNoticeInput[] = [];
    const repairs: (readonly LlmNoticeInput[])[] = [];
    const resolver = createStructureResolver({ onRepair: (notices) => repairs.push(notices) });
    const request = requestWith([
      createUserMessage('go'),
      createAssistantMessage([], [call('c1')]),
      createUserMessage('interrupted'),
    ]);

    const resolved = await resolver.resolve(request, {
      ...control(),
      report: (notice) => publicNotices.push(notice),
    });

    expect(roles(resolved.content.messages)).toEqual(['user', 'assistant', 'tool:c1', 'user']);
    expect(publicNotices).toEqual([]);
    expect(repairs).toHaveLength(1);
    expect(repairs[0]?.map((notice) => notice.code)).toEqual(['tool_result_synthesized']);

    await resolver.resolve(
      requestWith([createUserMessage('clean')]),
      { ...control(), report: (notice) => publicNotices.push(notice) },
    );
    expect(repairs).toEqual([repairs[0], []]);
  });

  it('recovers request_structure errors with a strict rewrite and skips re-projecting the recovered attempt', async () => {
    const repairs: (readonly LlmNoticeInput[])[] = [];
    const recovery = createStructureRecovery({ onRepair: (notices) => repairs.push(notices) });
    const resolver = createStructureResolver({ onRepair: (notices) => repairs.push(notices) });
    const request = requestWith([
      createAssistantMessage([{ type: 'text', text: 'leading' }], []),
      createUserMessage('go'),
      createAssistantMessage([], [call('dup')]),
      createAssistantMessage([], [call('dup')]),
    ]);
    const structureError: LlmErrorMessage = {
      kind: 'request_structure',
      message: 'bad structure',
      requestId: null,
      retryAfterMs: null,
      headers: null,
      retryable: false,
    };

    expect(await recovery.propose({
      error: { kind: 'provider', message: 'boom', retryable: true },
      request,
      appliedRecoveries: [],
    })).toBeUndefined();

    const proposal = await recovery.propose({ error: structureError, request, appliedRecoveries: [] });
    expect(proposal).toMatchObject({ strategy: 'structure', action: 'strict' });
    const rewritten = proposal?.rewrite?.(request);
    expect(rewritten?.content.messages.map((message: Message) => message.role)).toEqual([
      'user',
      'assistant',
      'tool',
    ]);
    expect(repairs).toHaveLength(1);

    expect(await recovery.propose({
      error: structureError,
      request,
      appliedRecoveries: [{ strategy: 'structure', action: 'strict' }],
    })).toBeUndefined();

    const resolved = await resolver.resolve(
      rewritten ?? request,
      control([{ strategy: 'structure', action: 'strict' }]),
    );
    expect(resolved).toBe(rewritten);
    expect(repairs).toHaveLength(1);
  });
});

describe('cleanMessages passthrough handling', () => {
  it('drops passthrough-signed blank text when passthroughKey is null and preserves it only for the matching key', () => {
    const key = 'openai#https://api.example.test/v1#m';
    const other = 'openai#https://other.example.test/v1#m';
    const blank = { type: 'text' as const, text: '   ', passthrough: { [key]: { extra: 1 } } };
    const notices: LlmNoticeInput[] = [];
    const report = (notice: LlmNoticeInput) => notices.push(notice);

    expect(cleanMessages([createUserMessage([blank])], report, true, null)).toEqual([]);
    expect(cleanMessages([createUserMessage([blank])], report, true, key)).toHaveLength(1);
    expect(cleanMessages([createUserMessage([blank])], report, true, other)).toEqual([]);
  });
});

describe('renderToolResultForModel', () => {
  it.each([
    [{ output: '' }, '<system>Tool output is empty.</system>'],
    [{ output: 'Tool output is empty.' }, '<system>Tool output is empty.</system>'],
    [{ output: '', isError: true }, '<system>ERROR: Tool execution failed. Tool output is empty.</system>'],
    [{ output: 'denied', isError: true }, '<system>ERROR: Tool execution failed.</system>\ndenied'],
    [{ output: 'done', durationMs: 42 }, 'Wall time: 0.042 seconds\ndone'],
  ])('renders %j as a single status text part', (input, expected) => {
    expect(renderToolResultForModel(input)).toEqual([{ type: 'text', text: expected }]);
  });
});
