import { describe, expect, it } from 'bun:test';

import type { Message, UserMessage } from '@moonshot-ai/core/llm/message';
import { AgentPromptProjection } from '#/agent/loop/promptProjection';
import { AgentTurnProjection } from '#/agent/loop/turnProjection';

const dispatcher = {
  _serviceBrand: undefined,
  dispatch: () => Promise.resolve(),
  flush: () => Promise.resolve(),
} as never;

function createTurnProjection(prompts: AgentPromptProjection): AgentTurnProjection {
  return new AgentTurnProjection({
    attribution: { finishModelSteps: () => undefined },
    dispatcher,
    events: { subscribe: () => ({ dispose: () => {} }) },
    scopeContext: { agentId: 'main' },
    telemetry: { setContext: () => {}, getContext: () => ({}), track2: () => {} },
    plugins: { enabledPluginIds: () => [] },
    states: { get: () => undefined, set: () => {} },
    logger: { warn: () => {} },
    prompts,
    hooks: {
      onWillBeginStep: { run: async () => {} },
      onDidFinishStep: { run: async () => {} },
    },
    errorHandlers: [],
    maxSteps: () => undefined,
    cache: () => undefined,
    cacheBreak: { observe: () => undefined },
    cancel: () => true,
    recordStreamPart: () => {},
  } as never);
}

const loop = { state: { messages: [] } } as never;

function toolEntry(toolCallId: string, text: string): Message {
  return { role: 'tool', content: [{ type: 'text', text }], toolCallId } as Message;
}

function append(projection: AgentTurnProjection, turnId: number, message: Message, source: string): void {
  projection.project(
    { type: 'message.appended', turnId, step: 1, source, message } as never,
    loop,
  );
}

function endTool(
  projection: AgentTurnProjection,
  toolCallId: string,
  message: Message,
  result: { readonly output: string; readonly note?: string; readonly durationMs?: number },
): void {
  projection.project(
    {
      type: 'tool.ended',
      toolCallId,
      outcome: { type: 'succeeded', message },
      detached: false,
      result,
    } as never,
    loop,
  );
}

function internals(projection: AgentTurnProjection): {
  openTurnEntries: Map<number, unknown>;
  publishedPromptTurns: Set<number>;
  toolNotes: Map<string, string>;
  toolDurations: Map<string, number>;
} {
  return projection as unknown as {
    openTurnEntries: Map<number, unknown>;
    publishedPromptTurns: Set<number>;
    toolNotes: Map<string, string>;
    toolDurations: Map<string, number>;
  };
}

describe('loop projection retention', () => {
  it('keeps the live tool projection identical after the turn bookkeeping is released', () => {
    const prompts = new AgentPromptProjection(dispatcher, 'main', () => 0);
    const projection = createTurnProjection(prompts);
    const tool = toolEntry('call_1', 'out');

    append(projection, 1, tool, 'tool');
    endTool(projection, 'call_1', tool, { output: 'out', note: 'note-1', durationMs: 42 });

    const before = projection.history([tool]);
    expect(before[0]).toMatchObject({ role: 'tool', note: 'note-1', durationMs: 42 });

    projection.project({ type: 'turn.ended', turnId: 1, outcome: { type: 'done' } } as never, loop);

    const after = projection.history([tool]);
    expect(after).toEqual(before);
    expect(internals(projection).openTurnEntries.size).toBe(0);
    expect(internals(projection).publishedPromptTurns.size).toBe(0);
  });

  it('keeps the failed-turn projection stable once the turn has ended', () => {
    const prompts = new AgentPromptProjection(dispatcher, 'main', () => 0);
    const projection = createTurnProjection(prompts);
    const assistant = {
      role: 'assistant',
      content: [{ type: 'text', text: 'calling' }],
      toolCalls: [{ type: 'function', id: 'call_2', name: 'Lookup', arguments: '{}' }],
    } as unknown as Message;

    append(projection, 2, assistant, 'llm');
    const failed = projection.history([assistant]);
    expect(failed[0]?.role === 'assistant' ? failed[0].toolCalls : []).toHaveLength(1);

    projection.project(
      { type: 'turn.ended', turnId: 2, outcome: { type: 'failed', error: new Error('boom') } } as never,
      loop,
    );

    const after = projection.history([assistant]);
    expect(after[0]?.role === 'assistant' ? after[0].toolCalls : undefined).toEqual([]);
    expect(internals(projection).openTurnEntries.size).toBe(0);
  });

  it('bounds the id-keyed tool metadata while live entries keep projecting', () => {
    const prompts = new AgentPromptProjection(dispatcher, 'main', () => 0);
    const projection = createTurnProjection(prompts);
    const tool = toolEntry('call_1', 'out');

    append(projection, 1, tool, 'tool');
    endTool(projection, 'call_1', tool, { output: 'out', note: 'note-1', durationMs: 42 });

    for (let index = 0; index < 2000; index++) {
      const id = `call_${index}`;
      endTool(projection, id, toolEntry(id, 'x'), {
        output: 'x',
        note: `note_${index}`,
        durationMs: index,
      });
    }

    expect(internals(projection).toolNotes.size).toBe(1024);
    expect(internals(projection).toolDurations.size).toBe(1024);

    const live = projection.history([tool]);
    expect(live[0]).toMatchObject({ note: 'note-1', durationMs: 42 });

    const recent = projection.history([toolEntry('call_1999', 'x')]);
    expect(recent[0]).toMatchObject({ note: 'note_1999', durationMs: 1999 });
  });
});

describe('prompt projection retention', () => {
  it('releases the entry of a turn that ended', () => {
    const prompts = new AgentPromptProjection(dispatcher, 'main', () => 0);
    const entry = { role: 'user', content: [{ type: 'text', text: 'hi' }] } as UserMessage;

    prompts.appended({ type: 'message.appended', turnId: 7, step: 0, source: 'normal', message: entry } as never);
    expect(prompts.entryForTurn(7)).toBe(entry);

    prompts.releaseTurn(7);
    expect(prompts.entryForTurn(7)).toBeUndefined();
  });

  it('bounds retained prompt waiters and keeps the recent handles intact', () => {
    const prompts = new AgentPromptProjection(dispatcher, 'main', () => 0);
    let firstId = '';
    let lastId = '';

    for (let index = 0; index < 600; index++) {
      const { id } = prompts.admit(
        { role: 'user', content: [{ type: 'text', text: `prompt ${index}` }] } as UserMessage,
        false,
      );
      if (index === 0) firstId = id;
      lastId = id;
      prompts.cancel(id);
    }

    const waiters = (prompts as unknown as { waiters: Map<string, unknown> }).waiters;
    expect(waiters.size).toBeLessThanOrEqual(512);
    expect(prompts.handle(firstId)).toBeUndefined();

    const handle = prompts.handle(lastId);
    expect(handle).toBeDefined();
    expect(handle?.state).toBe('cancelled');
    expect(handle?.message.content).toEqual([{ type: 'text', text: 'prompt 599' }]);
  });
});
