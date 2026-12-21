import { describe, expect, it } from 'vitest';

import { createUserMessage, extractText, type Message } from '#/llm/message';
import { createLoop } from '#/loop/index';
import { ToolExecutor } from '#/tool/tool-executor';
import { deferred, done, fullRequester } from './helpers';

describe('setContext quiescence guard and structural checkpoint fields', () => {
  it('applies setContext atomically in idle and emits keepFrom and fields verbatim', async () => {
    const loop = createLoop({
      requester: fullRequester(() => done('unused')),
      executor: new ToolExecutor([]),
      input: { messages: [createUserMessage('old-1'), createUserMessage('old-2')], historyRevision: 3 },
    });
    const settledEvents: Message[][] = [];
    const seenExtras: unknown[] = [];
    loop.subscribe((event) => {
      if (event.type !== 'context.settled') return;
      settledEvents.push(event.messages);
      seenExtras.push({ keepFrom: event.keepFrom, fields: event.fields, reason: event.reason });
    });
    const fields = { 'compaction.checkpoint': { summaryId: 'sum_1' } };
    const next = [createUserMessage('summary')];

    const ack = loop.setContext(next, 'compaction', { keepFrom: 1, fields });

    expect(ack?.type).toBe('context.settled');
    expect(settledEvents).toEqual([next]);
    expect(seenExtras).toEqual([{ keepFrom: 1, fields, reason: 'compaction' }]);
    expect(loop.state.messages).toEqual(next);
    expect(loop.historyRevision).toBe(4);
    await loop.close();
  });

  it('carries keepFrom and fields on context.rejected without mutating history', async () => {
    const initial = [createUserMessage('keep me')];
    const loop = createLoop({
      requester: fullRequester(() => done('unused')),
      executor: new ToolExecutor([]),
      input: {
        messages: initial,
        unfinished: { turnId: 0, trigger: 'normal', step: 1, stepUnfinished: true, appended: true },
      },
    });
    const fields = { checkpoint: { kept: 0 } };

    const ack = loop.setContext([createUserMessage('blocked replacement')], 'compaction', { keepFrom: 0, fields });

    expect(ack).toMatchObject({ type: 'context.rejected', keepFrom: 0, fields, reason: 'compaction' });
    expect(loop.state.messages).toEqual(initial);
    await loop.close();
  });

  it.each(['compaction', 'clear', 'context.clear', 'fork'])(
    'rejects reason=%s along with legacy reasons during requesting and allows setContext once idle',
    async (reason) => {
      const enteredRequest = deferred();
      const releaseModel = deferred();
      const next = [createUserMessage(`replaced during ${reason}`)];
      const loop = createLoop({
        requester: fullRequester(async () => {
          enteredRequest.resolve();
          await releaseModel.promise;
          return done('late model answer');
        }),
        executor: new ToolExecutor([]),
      });
      const rejectedEvents: { reason?: string; keepFrom?: number }[] = [];
      loop.subscribe((event) => {
        if (event.type === 'context.rejected') rejectedEvents.push({ reason: event.reason, keepFrom: event.keepFrom });
      });

      const running = loop.runTurn(createUserMessage('original question'));
      await enteredRequest.promise;
      const originalHistory = [...loop.state.messages];

      for (const r of ['compaction', 'clear', 'context.clear']) {
        const ack = loop.setContext([...next], r, { keepFrom: 0, fields: { tried: r } });
        expect(ack?.type).toBe('context.rejected');
      }
      expect(loop.setContext(next, reason)?.type).toBe('context.rejected');
      expect(loop.state.messages).toEqual(originalHistory);

      releaseModel.resolve();
      await running;
      await loop.waitForIdle();

      const accepted = loop.setContext(next, 'fork', { keepFrom: 0, fields: { idleAgain: true } });
      expect(accepted?.type).toBe('context.settled');
      expect(extractText(loop.state.messages[0]!)).toBe(`replaced during ${reason}`);
      expect(rejectedEvents).toHaveLength(4);
      await loop.close();
    },
  );

  it('allows setContext inside a step.starting hook at the step boundary and rejects invalid keepFrom/fields values', async () => {
    let stepStartingAck: string | undefined;
    const replacement = [createUserMessage('from step.starting')];
    const loop = createLoop({
      requester: fullRequester(() => done('reply')),
      executor: new ToolExecutor([]),
      hook: {
        'step.starting': () => {
          stepStartingAck = loop.setContext(replacement, 'compaction', { keepFrom: 0 })?.type;
          return undefined;
        },
      },
    });
    expect(() => loop.setContext([createUserMessage('bad')], undefined, { keepFrom: -1 })).toThrow(TypeError);
    expect(() => loop.setContext([createUserMessage('bad')], undefined, { keepFrom: 0.5 })).toThrow(TypeError);
    expect(() =>
      loop.setContext([createUserMessage('bad')], undefined, {
        fields: 123 as unknown as Readonly<Record<string, unknown>>,
      })).toThrow(TypeError);

    await loop.runTurn(createUserMessage('go'));
    expect(stepStartingAck).toBe('context.settled');
    expect(loop.state.messages.map((m) => extractText(m))).toContain('from step.starting');
    await loop.close();
  });
});
