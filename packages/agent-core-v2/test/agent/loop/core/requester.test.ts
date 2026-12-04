import { describe, expect, it } from 'vitest';

import { createUserMessage, extractText } from '@moonshot-ai/core/llm/message';
import { createLlmRequesterExecution } from '@moonshot-ai/core/llm/policy/policy';
import type { LlmRecovery } from '@moonshot-ai/core/llm/policy/recovery';
import type { LlmResolver } from '@moonshot-ai/core/llm/policy/resolver';
import type { LlmRetryable } from '@moonshot-ai/core/llm/policy/retry';
import type { LlmModelSpec, LlmRequest } from '@moonshot-ai/core/llm/request';
import { createRequester, type LlmDimension, type LlmRequester } from '@moonshot-ai/core/llm/requester';
import type { LoopEmitted } from '@moonshot-ai/core/loop/index';
import { call, httpError, say, type Step } from '@moonshot-ai/testkit/model';
import { testkitRequester, useTestkitModels } from '../../../harness';
import { createTestLoop as createLoop } from './factory';
import { executorFrom, successfulExecutor } from './executor';

const spec: LlmModelSpec = { provider: 'fake', name: 'fake-model' };

const newModel = useTestkitModels({ checkCalls: false });

function scriptedModel(...steps: readonly Step[]) {
  const model = newModel();
  model.script(...steps);
  return model;
}

const noopExecutor = successfulExecutor(['work']);

function listOf<T>(value: readonly T[] | (() => readonly T[]) | undefined): readonly T[] {
  return typeof value === 'function' ? value() : (value ?? []);
}

describe('loop.requester', () => {
  it('fills live history and policies on the turn requester', async () => {
    const seen: LlmRequest[] = [];
    const tools = [{ name: 'baseline', description: 'baseline tool', parameters: { type: 'object', properties: {} } }];
    const execution = createLlmRequesterExecution({
      observer: {
        start: () => ({
          attempt: (request) => {
            seen.push(request);
          },
        }),
      },
    });
    const requester = createRequester(execution)
      .with(testkitRequester(scriptedModel(say('reply'), say('reply'))))
      .with({ model: { spec } });
    const loop = createLoop({
      requester,
      executor: noopExecutor,
      input: { profile: { tools } },
    });
    expect('setTools' in loop).toBe(false);
    const resolver: LlmResolver = { id: 'probe', resolve: async (request) => request };
    const recovery: LlmRecovery = { propose: () => undefined };
    const retryable: LlmRetryable = () => true;
    const removeResolver = loop.policy.addResolver(resolver);
    const removeRecovery = loop.policy.addRecovery(recovery);
    const removeRetryable = loop.policy.addRetryable(retryable);
    expect((await loop.runTurn(createUserMessage('hello'))).type).toBe('done');
    expect(seen).toHaveLength(1);
    expect(seen[0]?.model.spec).toEqual(spec);
    expect(seen[0]?.profile?.tools).toEqual(tools);
    expect(seen[0]?.content.messages.map((message) => extractText(message))).toEqual(['hello']);
    expect(listOf(seen[0]?.policy?.resolvers)).toEqual([resolver]);
    expect(listOf(seen[0]?.policy?.recoveries)).toEqual([recovery]);
    expect(listOf(seen[0]?.policy?.retryables)).toEqual([retryable]);
    expect(typeof seen[0]?.content.usedTokens).toBe('number');
    removeResolver();
    removeRecovery();
    removeRetryable();
    expect(loop.policy.resolvers).toEqual([]);

    expect((await loop.runTurn(createUserMessage('again'))).type).toBe('done');
    expect(seen[1]?.content.messages.map((message) => extractText(message))).toEqual(['hello', 'reply', 'again']);
    expect(listOf(seen[1]?.policy?.resolvers)).toEqual([]);
    expect('setTools' in loop).toBe(false);
    expect(loop.state.profile.tools).toEqual(tools);
    await loop.close();
  });

  it('setRequester changes only the next turn requester, and with(requester) merges contents', async () => {
    const firstModel = scriptedModel(call('work', {}, { id: 'call-work', text: 'a' }), say('a'));
    const secondModel = scriptedModel(say('b'));
    const requestCounts = () => [firstModel.requests().length, secondModel.requests().length];
    const first = testkitRequester(firstModel).with({ model: { spec } });
    const second = testkitRequester(secondModel).with({
      model: { spec: { provider: 'fake', name: 'other-model' } },
    });
    const loop = createLoop({
      executor: executorFrom(['work'], async () => {
        loop.setRequester(second);
        return { content: [] };
      }),
    });
    loop.setRequester(first);
    expect((await loop.runTurn(createUserMessage('first'))).type).toBe('done');
    expect(requestCounts()).toEqual([2, 0]);
    expect(firstModel.request(1).view.messages.length).toBeGreaterThan(firstModel.request(0).view.messages.length);
    expect((await loop.runTurn(createUserMessage('second'))).type).toBe('done');
    expect(requestCounts()).toEqual([2, 1]);
    loop.setRequester(undefined);
    expect((await loop.runTurn(createUserMessage('third'))).type).toBe('failed');

    const other: LlmModelSpec = { provider: 'fake', name: 'other-model' };
    const source = createRequester().with({ model: { spec } }).with({ content: { messages: [], usedTokens: 5 } });
    const merged: LlmRequester<LlmDimension> = createRequester()
      .with({ model: { spec: other, sampling: { temperature: 1 } } })
      .with(source);
    const request = merged.request({});
    expect(request.model?.spec).toEqual(spec);
    expect(request.model?.sampling).toEqual({ temperature: 1 });
    expect(request.content).toEqual({ messages: [], usedTokens: 5 });
    const overridden: LlmRequester<LlmDimension> = merged.with({ model: { spec: other } });
    expect(overridden.request({}).model).toEqual({ spec: other, sampling: { temperature: 1 } });
    const fromInitialized = createRequester().with(first);
    expect(fromInitialized.request({ content: { messages: [], usedTokens: 0 } }).model.spec).toEqual(spec);
    const fromFacade: LlmRequester<LlmDimension> = createRequester().with(
      source.with({ profile: { systemPrompt: 'side' } }),
    );
    expect(fromFacade.request({}).profile?.systemPrompt).toBe('side');
    expect(fromFacade.request({}).content?.messages).toEqual([]);
    await loop.close();
  });

  it('stamps turn and step on llm retries and streamed tool argument deltas', async () => {
    const scripted = testkitRequester(scriptedModel(
      httpError(429, { message: 'rate limited', retryAfterMs: 1 }),
      call('work', { path: 'a.ts' }, { id: 'call-work', argumentChunks: 2 }),
      say('finished'),
    )).with({ policy: { retry: { maxAttemptsPerStep: 2 } } });
    const loop = createLoop({ requester: scripted, executor: noopExecutor });
    const events: LoopEmitted[] = [];
    loop.subscribe((event) => events.push(event));

    expect((await loop.runTurn(createUserMessage('run work'))).type).toBe('done');

    expect(events.filter((event) => event.type === 'llm.retry')).toMatchObject([
      { turnId: 0, step: 1, reason: 'backoff', failedAttempt: 1, nextAttempt: 2, maxAttempts: 2 },
    ]);
    const deltas = events.filter((event) => event.type === 'llm.delta.part');
    const stepOneDeltas = deltas.filter((event) => event.step === 1);
    expect(stepOneDeltas.length).toBeGreaterThanOrEqual(2);
    expect(stepOneDeltas.every((event) => event.turnId === 0)).toBe(true);
    expect(stepOneDeltas.some((event) => event.part.type === 'function')).toBe(true);
    expect(stepOneDeltas.some((event) => event.part.type === 'tool_call_part')).toBe(true);
    expect(deltas.filter((event) => event.step !== 1).map((event) => [event.turnId, event.step, event.part.type])).toEqual([
      [0, 2, 'text'],
    ]);
    expect(events.filter((event) => event.type === 'llm.requested').map((event) => [event.turnId, event.step])).toEqual([
      [0, 1],
      [0, 1],
      [0, 2],
    ]);
    expect(events.filter((event) => event.type === 'llm.ended').map((event) => [event.turnId, event.step, event.outcome.type])).toEqual([
      [0, 1, 'done'],
      [0, 2, 'done'],
    ]);
    expect(events.filter((event) => event.type === 'tool.ended')).toMatchObject([
      { turnId: 0, step: 1, toolCallId: 'call-work', outcome: { type: 'succeeded' } },
    ]);
    await loop.close();
  });
});
