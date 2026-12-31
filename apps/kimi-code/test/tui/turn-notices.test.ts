import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { startLiveTui, type LiveTui } from '../helpers/live-tui';

beforeEach(() => {
  vi.useFakeTimers();
});

afterEach(() => {
  vi.useRealTimers();
});

function finishTurn(live: LiveTui, turnId: number, continuation: 'none' | 'background' | 'turn' = 'none'): void {
  live.emit(
    { type: 'turn.started', turnId, origin: { kind: 'user' } },
    { type: 'turn.step.started', turnId, step: 1 },
    { type: 'assistant.delta', turnId, delta: 'Done.' },
    { type: 'turn.step.completed', turnId, step: 1, finishReason: 'completed' },
    { type: 'turn.ended', turnId, reason: 'completed', continuation },
  );
}

describe('desktop notification at the end of a turn', () => {
  it('fires again for the first turn of a new session', async () => {
    const live = await startLiveTui();
    finishTurn(live, 0);
    expect(live.notices()).toEqual(['Kimi Code task complete']);

    await live.tui.createNewSession();
    finishTurn(live, 0);

    expect(live.notices()).toEqual(['Kimi Code task complete', 'Kimi Code task complete']);
  });

  it('names the session and says when background tasks are still running', async () => {
    const live = await startLiveTui();
    live.emit({ type: 'session.meta.updated', title: 'Fix the parser' });

    finishTurn(live, 1, 'background');
    finishTurn(live, 2);

    expect(live.notices()).toEqual([
      'Kimi Code background tasks still running: Fix the parser',
      'Kimi Code task complete: Fix the parser',
    ]);
  });

  it('waits until the engine has no follow-up turn to run', async () => {
    const live = await startLiveTui();

    finishTurn(live, 1, 'turn');
    expect(live.notices()).toEqual([]);

    finishTurn(live, 2);
    expect(live.notices()).toEqual(['Kimi Code task complete']);
  });

  it('waits until a compaction that started during the turn is over', async () => {
    const live = await startLiveTui();
    live.emit(
      { type: 'turn.started', turnId: 1, origin: { kind: 'user' } },
      { type: 'compaction.started', trigger: 'auto' },
      { type: 'turn.ended', turnId: 1, reason: 'completed', continuation: 'background' },
    );
    expect(live.notices()).toEqual([]);

    live.emit({ type: 'compaction.completed', result: { summary: 's', compactedCount: 2, tokensBefore: 80, tokensAfter: 20 } });

    expect(live.notices()).toEqual(['Kimi Code background tasks still running']);
    expect(live.state.appState.streamingPhase).toBe('idle');
  });
});

describe('messages queued while the model is working', () => {
  const startTurn = (turnId: number) => ({ type: 'turn.started', turnId, origin: { kind: 'user' } }) as const;
  const endTurn = (turnId: number, continuation: 'none' | 'turn') =>
    ({ type: 'turn.ended', turnId, reason: 'completed', continuation }) as const;

  async function settle(): Promise<void> {
    await vi.advanceTimersByTimeAsync(10);
  }

  async function startWithQueue(...queued: string[]): Promise<LiveTui> {
    const live = await startLiveTui();
    live.tui.handleUserInput('first');
    await settle();
    live.emit(startTurn(1));
    for (const text of queued) live.tui.handleUserInput(text);
    await settle();
    expect(sent(live)).toEqual(['first']);
    return live;
  }

  const sent = (live: LiveTui): unknown[] => live.session.prompt.mock.calls.map(([input]) => input);

  function firstPromptId(live: LiveTui): string {
    const [options] = live.session.prompt.mock.calls.map((call) => call[1] as { readonly promptId: string });
    if (options === undefined) throw new Error('Nothing was sent yet.');
    return options.promptId;
  }

  it('go out one per finished turn, without a notification in between', async () => {
    const live = await startWithQueue('second', 'third');

    live.emit(endTurn(1, 'turn'));
    await settle();
    expect(sent(live)).toEqual(['first']);

    live.emit(startTurn(2), endTurn(2, 'none'));
    await settle();
    expect(sent(live)).toEqual(['first', 'second']);

    live.emit(endTurn(2, 'none'));
    await settle();
    expect(sent(live)).toEqual(['first', 'second']);

    live.emit(startTurn(3), endTurn(3, 'none'));
    await settle();
    expect(sent(live)).toEqual(['first', 'second', 'third']);
    expect(live.notices()).toEqual([]);

    live.emit(startTurn(4), endTurn(4, 'none'));
    await settle();
    expect(live.notices()).toEqual(['Kimi Code task complete']);
  });

  it('go out after the user stopped a message before its turn started', async () => {
    const live = await startLiveTui();
    live.tui.handleUserInput('first');
    await settle();
    live.tui.handleUserInput('second');
    await settle();
    const promptId = firstPromptId(live);

    live.emit({ type: 'prompt.aborted', promptId });
    await settle();

    expect(live.screen()).toContain('Interrupted by user');
    expect(sent(live)).toEqual(['first', 'second']);
  });

  it('leave the terminal idle when nothing else is waiting after such a stop', async () => {
    const live = await startLiveTui();
    live.tui.handleUserInput('first');
    await settle();
    const promptId = firstPromptId(live);

    live.emit({ type: 'prompt.aborted', promptId: 'from another window' });
    expect(live.state.appState.streamingPhase).toBe('waiting');

    live.emit({ type: 'prompt.aborted', promptId });
    expect(live.state.appState.streamingPhase).toBe('idle');
  });

  it('wait for a compaction that starts just as the turn ends', async () => {
    const live = await startWithQueue('second');

    live.emit(endTurn(1, 'none'), { type: 'compaction.started', trigger: 'auto' });
    await settle();
    expect(sent(live)).toEqual(['first']);
    expect(live.state.queuedMessages.map((message) => message.text)).toEqual(['second']);

    live.emit({ type: 'compaction.completed', result: { summary: 's', compactedCount: 2, tokensBefore: 80, tokensAfter: 20 } });
    await settle();
    expect(sent(live)).toEqual(['first', 'second']);
    expect(live.state.queuedMessages).toEqual([]);
  });
});

describe('a step that ends early', () => {
  async function interrupt(detail: Record<string, unknown>): Promise<string> {
    const live = await startLiveTui();
    live.emit(
      { type: 'turn.started', turnId: 1, origin: { kind: 'user' } },
      { type: 'turn.step.started', turnId: 1, step: 1 },
      { type: 'assistant.delta', turnId: 1, delta: 'Half an answer' },
      { type: 'turn.step.interrupted', turnId: 1, step: 1, ...detail },
    );
    return live.screen();
  }

  it.each([
    ['the user stopped it', { reason: 'aborted' }, 'Interrupted by user'],
    ['the engine stopped it for a reason', { reason: 'aborted', message: 'The budget is spent.' }, 'The budget is spent.'],
    ['the turn used all its steps', { reason: 'max_steps' }, 'reached per-turn step limit (max_steps)'],
    ['a hook blocked it', { reason: 'blocked' }, 'step interrupted (blocked)'],
  ])('keeps the partial answer and says why when %s', async (_case, detail, shown) => {
    const screen = await interrupt(detail);
    expect(screen).toContain('Half an answer');
    expect(screen).toContain(shown);
  });

  it.each(['error', 'steered'])('adds nothing itself for %s, which is reported elsewhere', async (reason) => {
    expect(await interrupt({ reason })).toMatch(/^ \S Half an answer$/);
  });
});

describe('a reply cut off by the output limit', () => {
  const start = [
    { type: 'turn.started', turnId: 1, origin: { kind: 'user' } },
    { type: 'turn.step.started', turnId: 1, step: 1 },
  ] as const;
  const cutOff = { type: 'turn.step.completed', turnId: 1, step: 1, finishReason: 'truncated', providerFinishReason: 'truncated' } as const;

  it('says the tool call never ran when its arguments were cut off', async () => {
    const live = await startLiveTui();
    live.emit(
      ...start,
      { type: 'tool.call.delta', turnId: 1, toolCallId: 'call_1', name: 'Write', argumentsPart: '{"path":"notes.md","content":"half' },
      cutOff,
    );

    expect(live.screen()).toContain('Model hit max_tokens — tool call was truncated before it could run.');
    expect(live.screen()).toContain('Truncated');
    expect(live.screen()).not.toContain('no tool call was emitted');
  });

  it('does not blame a tool call that already ran', async () => {
    const live = await startLiveTui();
    live.emit(
      ...start,
      { type: 'tool.call.started', turnId: 1, toolCallId: 'call_1', name: 'Read', args: { path: 'notes.md' } },
      { type: 'tool.result', turnId: 1, toolCallId: 'call_1', output: 'text' },
      { ...cutOff },
    );

    expect(live.screen()).toContain('Model hit max_tokens — no tool call was emitted.');
  });

  it('stays quiet when a truncated provider response already emitted executed tool calls', async () => {
    const live = await startLiveTui();
    live.emit(
      ...start,
      { type: 'tool.call.started', turnId: 1, toolCallId: 'call_1', name: 'Read', args: { path: 'notes.md' } },
      { type: 'tool.result', turnId: 1, toolCallId: 'call_1', output: 'text' },
      { type: 'turn.step.completed', turnId: 1, step: 1, finishReason: 'tool_calls', providerFinishReason: 'truncated' },
    );

    expect(live.screen()).not.toContain('max_tokens');
    expect(live.screen()).not.toContain('no tool call was emitted');
  });

  it('reports truncation when finishReason is truncated without providerFinishReason', async () => {
    const live = await startLiveTui();
    live.emit(
      ...start,
      { type: 'assistant.delta', turnId: 1, delta: 'A long' },
      { type: 'turn.step.completed', turnId: 1, step: 1, finishReason: 'truncated' },
    );

    expect(live.screen()).toContain('Model hit max_tokens — no tool call was emitted.');
  });

  it.each([
    ['an Anthropic protocol model', { protocol: 'anthropic', provider: 'custom' }, {}, true],
    ['a model from an Anthropic provider', { provider: 'claude' }, { claude: { type: 'anthropic' } }, true],
    ['a model from another provider', { provider: 'custom' }, { custom: { type: 'openai' } }, false],
  ])('explains how to raise the limit only when it can be set: %s', async (_case, model, providers, hinted) => {
    const live = await startLiveTui();
    Object.assign(live.state.appState, { model: 'k2', availableModels: { k2: model }, availableProviders: providers });

    live.emit(...start, { type: 'assistant.delta', turnId: 1, delta: 'A long' }, cutOff);

    expect(live.screen().includes('set `max_output_size` on the model alias')).toBe(hinted);
  });

  it('stays quiet when the reply finished normally', async () => {
    const live = await startLiveTui();
    finishTurn(live, 1);
    expect(live.screen()).not.toContain('max_tokens');
  });
});

describe('a reply blocked by the provider', () => {
  it.each([
    ['its own reason', { rawFinishReason: 'SAFETY' }, 'SAFETY'],
    ['no reason', {}, 'content_filter'],
  ])('is reported with %s', async (_case, detail, shown) => {
    const live = await startLiveTui();
    live.emit(
      { type: 'turn.started', turnId: 1, origin: { kind: 'user' } },
      { type: 'turn.step.started', turnId: 1, step: 1 },
      { type: 'turn.step.completed', turnId: 1, step: 1, finishReason: 'filtered', providerFinishReason: 'filtered', ...detail },
    );

    expect(live.screen()).toContain('Provider safety policy blocked the response.');
    expect(live.screen()).toContain(`The model output was filtered (${shown}).`);
    expect(live.screen()).not.toContain('max_tokens');
  });
});
