import { createUserMessage } from '@moonshot-ai/core/llm/message';
import { createLoop, type LoopEmitted } from '@moonshot-ai/core/loop/index';
import { ToolExecutor } from '@moonshot-ai/core/tool/tool-executor';
import { deferred } from '@moonshot-ai/testkit/fixtures';
import { batch, call, createFakeModel, say } from '@moonshot-ai/testkit/model';
import { describe, expect, it, test as base } from 'vitest';

import { IEventBus } from '#/app/event/eventBus';
import { isLoopEvent } from '#/agent/loop/loopBusEvent';
import { IAgentLoopService } from '#/agent/loop/loop';
import type { WireRecord } from '#/wire/record';
import { decode1xRecords, decodeLoopState1x } from '#/wire/v1x/index';
import { projectTurnUndo } from '#/wire/v1x/undo1x';
import {
  permissionModeServices,
  testkitAgentFixtures,
  testkitRequester,
  type TestkitAgentFixtures,
} from '../../harness';

const parityTest = base.extend<TestkitAgentFixtures>(testkitAgentFixtures(permissionModeServices('yolo')));
const text = (value: string) => [{ type: 'text' as const, text: value }];
const isTurnRecord = (record: WireRecord): boolean =>
  record.type === 'turn.prompt' || record.type === 'turn.ended' || record.type === 'context.append_message';

function liveEventsOf(ctx: TestkitAgentFixtures['agent']) {
  const events: LoopEmitted[] = [];
  const subscription = ctx.get(IEventBus).subscribe((event) => {
    if (!isLoopEvent(event)) return;
    const { agentId: _agentId, time: _time, ...loopEvent } = event;
    events.push(loopEvent as LoopEmitted);
  });
  return { events, dispose: () => subscription.dispose() };
}

function undoAnchorsOf(wire: readonly WireRecord[]): Array<[number, string | undefined]> {
  return projectTurnUndo(wire.map((record, index) => ({ record, line: index + 1 }))).anchors
    .map((anchor) => [anchor.turnId, anchor.promptId]);
}

function messageTextsOf(wire: readonly WireRecord[]): string[] {
  return decodeLoopState1x(decode1xRecords(wire)).input.messages.map((message) =>
    message.content.map((part) => (part.type === 'text' ? part.text : '')).join(''),
  );
}

describe('Live three-level lifecycle closure -> unchanged 1.x wire persistence parity', () => {
  parityTest('startup ESC closes Live frames, writes zero turn records, and keeps cold-reopen nextTurnId aligned via explicit turnId', async ({ agent: ctx, model }) => {
    const loop = ctx.get(IAgentLoopService);
    const live = liveEventsOf(ctx);
    const entered = deferred();
    const release = deferred();
    let holdFirst = true;
    const hook = loop.addLoopHook({
      id: 'parity-startup-esc',
      point: 'turn.starting',
      hook: async ({ turnId }) => {
        if (!holdFirst || turnId !== 0) return;
        holdFirst = false;
        entered.resolve();
        await release.promise;
      },
    });
    try {
      model.script(say('Second answer.'));
      void ctx.rpc.prompt({ input: text('draft-secret-esc'), promptId: 'p0' });
      await entered.promise;
      expect(loop.cancel()).toBe(true);
      release.resolve();
      await loop.settled();

      const turnZeroLive = live.events.filter((event) => 'turnId' in event && event.turnId === 0);
      expect(turnZeroLive.map((event) => event.type)).toEqual(['turn.starting', 'turn.started', 'turn.ended']);
      expect(turnZeroLive[2]).toMatchObject({ type: 'turn.ended', outcome: { type: 'aborted' } });
      expect(model.requests('main')).toHaveLength(0);

      const afterEsc = await ctx.persistedWireRecords();
      expect(afterEsc.filter(isTurnRecord)).toEqual([]);

      const ended1 = ctx.untilTurnEnd();
      void ctx.rpc.prompt({ input: text('second prompt'), promptId: 'p1' });
      await ended1;
      await loop.settled();

      const wire = await ctx.persistedWireRecords();
      expect(wire.find((record) => record.type === 'turn.prompt' && record['promptId'] === 'p1'))
        .toMatchObject({ turnId: 1 });
      expect(JSON.stringify(wire)).not.toContain('draft-secret-esc');

      const decoded = decode1xRecords(wire);
      const liveNextTurnId = loop.loop.state.nextTurnId;
      expect(decoded.nextTurnId).toBe(liveNextTurnId);
      expect(decodeLoopState1x(decoded).input.nextTurnId).toBe(liveNextTurnId);
      expect(decoded.frames.filter((frame) => frame.event.type === 'turn.ended' && frame.event.turnId === 0)).toEqual([]);
      expect(messageTextsOf(wire)).toEqual(['second prompt', 'Second answer.']);
      expect(undoAnchorsOf(wire)).toEqual([[1, 'p1']]);
    } finally {
      release.resolve();
      hook.dispose();
      live.dispose();
    }
  });

  parityTest('turn.starting hook block emits an empty blocked Live message, persists only the main-shaped turn.ended without secrets, and reopens cleanly', async ({ agent: ctx, model }) => {
    const loop = ctx.get(IAgentLoopService);
    const live = liveEventsOf(ctx);
    let blockFirst = true;
    const hook = loop.addLoopHook({
      id: 'parity-turn-block',
      point: 'turn.starting',
      hook: ({ turnId }) => {
        if (!blockFirst || turnId !== 0) return;
        blockFirst = false;
        return { type: 'blocked' as const, cause: { by: 'guard' as const, reason: 'blocked' as const, message: 'policy denied' } };
      },
    });
    try {
      model.script(say('Clean answer.'));
      const ended0 = ctx.untilTurnEnd();
      void ctx.rpc.prompt({ input: text('TOP_SECRET_PAYLOAD'), promptId: 'p_block' });
      await ended0;
      await loop.settled();

      const turnZeroLive = live.events.filter((event) => 'turnId' in event && event.turnId === 0);
      expect(turnZeroLive.map((event) => event.type)).toEqual(['turn.starting', 'turn.started', 'message.appended', 'turn.ended']);
      expect(turnZeroLive[1]).toMatchObject({ type: 'turn.started', startBlocked: true });
      expect(turnZeroLive[2]).toMatchObject({ type: 'message.appended', blocked: true, message: { role: 'user', content: [] } });
      expect(turnZeroLive[3]).toMatchObject({ type: 'turn.ended', outcome: { type: 'blocked' } });
      expect(model.requests('main')).toHaveLength(0);

      const afterBlock = await ctx.persistedWireRecords();
      const turnRecords = afterBlock.filter(isTurnRecord);
      expect(turnRecords).toHaveLength(1);
      expect(turnRecords[0]).toMatchObject({ type: 'turn.ended', turnId: 0, reason: 'blocked', promptIds: ['p_block'] });
      expect(JSON.stringify(afterBlock)).not.toContain('TOP_SECRET_PAYLOAD');

      const ended1 = ctx.untilTurnEnd();
      void ctx.rpc.prompt({ input: text('clean prompt'), promptId: 'p1' });
      await ended1;
      await loop.settled();

      const wire = await ctx.persistedWireRecords();
      const decoded = decode1xRecords(wire);
      expect(decodeLoopState1x(decoded).input.nextTurnId).toBe(loop.loop.state.nextTurnId);
      expect(decoded.frames.filter((frame) => frame.event.type === 'message.appended' && frame.event.turnId === 0)).toEqual([]);
      expect(messageTextsOf(wire)).toEqual(['clean prompt', 'Clean answer.']);
      expect(undoAnchorsOf(wire)).toEqual([[1, 'p1']]);
    } finally {
      hook.dispose();
      live.dispose();
    }
  });

  parityTest('message.appending atomic-zone ESC closes Live without step.started or model requests and keeps reopen free of half input', async ({ agent: ctx, model }) => {
    const loop = ctx.get(IAgentLoopService);
    const live = liveEventsOf(ctx);
    const entered = deferred();
    const release = deferred();
    let holdFirst = true;
    const hook = loop.addLoopHook({
      id: 'parity-append-esc',
      point: 'message.appending',
      hook: async ({ turnId, item }) => {
        if (!holdFirst || turnId !== 0 || item.kind !== 'normal') return;
        holdFirst = false;
        entered.resolve();
        await release.promise;
      },
    });
    try {
      void ctx.rpc.prompt({ input: text('atomic-half-input'), promptId: 'p0' });
      await entered.promise;
      expect(loop.cancel()).toBe(true);
      release.resolve();
      await loop.settled();

      expect(model.requests('main')).toHaveLength(0);
      const turnZeroTypes = live.events.filter((event) => 'turnId' in event && event.turnId === 0).map((event) => event.type);
      expect(turnZeroTypes[0]).toBe('turn.starting');
      expect(turnZeroTypes.at(-1)).toBe('turn.ended');
      expect(turnZeroTypes).not.toContain('step.started');

      const wire = await ctx.persistedWireRecords();
      expect(decodeLoopState1x(decode1xRecords(wire)).input.nextTurnId).toBe(loop.loop.state.nextTurnId);
      expect(messageTextsOf(wire)).not.toContain('atomic-half-input');
    } finally {
      release.resolve();
      hook.dispose();
      live.dispose();
    }
  });

  it('parallel execution-phase ESC keeps a pre-ESC failed sibling failed and closes the running sibling as aborted', async () => {
    const model = createFakeModel();
    model.script(batch(
      call('slow_tool', {}, { id: 'call_slow' }),
      call('fail_tool', {}, { id: 'call_fail' }),
    ));
    const failEnded = deferred();
    const slowStarted = deferred();
    const events: LoopEmitted[] = [];
    const failTool = {
      name: 'fail_tool',
      description: 'fails before ESC',
      parameters: { type: 'object' },
      execute: async () => {
        throw new Error('pre-esc failure');
      },
    };
    const slowTool = {
      name: 'slow_tool',
      description: 'waits until ESC',
      parameters: { type: 'object' },
      execute: async (ctx: { readonly signal?: AbortSignal }) => {
        slowStarted.resolve();
        await new Promise<void>((resolve) => {
          if (ctx.signal?.aborted) {
            resolve();
            return;
          }
          ctx.signal?.addEventListener('abort', () => resolve(), { once: true });
        });
        return { content: [{ type: 'text' as const, text: 'late' }] };
      },
    };
    const executor = new ToolExecutor([failTool, slowTool]);
    const loop = createLoop({
      requester: testkitRequester(model),
      executor,
      input: { profile: { tools: [failTool, slowTool] } },
    });
    loop.subscribe((event) => {
      events.push(event);
      if (event.type === 'tool.ended' && event.toolCallId === 'call_fail') failEnded.resolve();
    });
    try {
      loop.submit(createUserMessage('run parallel tools'));
      await Promise.all([slowStarted.promise, failEnded.promise]);
      loop.abort();
      await loop.waitForIdle();

      const toolEnds = events
        .filter((event): event is Extract<LoopEmitted, { type: 'tool.ended' }> => event.type === 'tool.ended')
        .map((event) => [event.toolCallId, event.outcome.type]);
      expect(toolEnds).toContainEqual(['call_fail', 'failed']);
      expect(toolEnds).toContainEqual(['call_slow', 'aborted']);
      expect(events.findLast((event) => event.type === 'turn.ended')).toMatchObject({ outcome: { type: 'aborted' } });
      model.verify();
    } finally {
      await loop.close();
      await model.close();
    }
  });
});
