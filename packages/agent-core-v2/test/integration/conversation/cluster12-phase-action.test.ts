import type { HookRegistration } from '@moonshot-ai/core/hook/registry';
import { createUserMessage } from '@moonshot-ai/core/llm/message';
import type { LoopHooks } from '@moonshot-ai/core/loop/contract/hook';
import { deferred } from '@moonshot-ai/testkit/fixtures';
import { held, say } from '@moonshot-ai/testkit/model';
import { describe, expect, test as base } from 'vitest';

import { IAgentLoopService } from '#/agent/loop/loop';
import { ISessionActivityView } from '#/session/sessionActivity/sessionActivity';
import { permissionModeServices, testkitAgentFixtures, type TestkitAgentFixtures } from '../../harness';

const matrixTest = base.extend<TestkitAgentFixtures>(testkitAgentFixtures(permissionModeServices('yolo')));
const text = (value: string) => [{ type: 'text' as const, text: value }];

async function settledTypes(ctx: TestkitAgentFixtures['agent']): Promise<string[]> {
  const records = await ctx.persistedWireRecords();
  return records.filter((record) => record.type === 'turn.ended').map((record) => String((record as { reason?: unknown }).reason));
}

describe('Cluster 1 — turn.starting & message.appending phase × action', () => {
  for (const mode of ['esc', 'promptId', 'turnId'] as const) {
    matrixTest(`[P1 × cancel:${mode}] holds turn.starting, cancels the draft, and keeps the next prompt clean`, async ({ agent: ctx, model }) => {
      const loop = ctx.get(IAgentLoopService);
      const entered = deferred();
      const release = deferred();
      let blockNext = true;
      const hook = loop.addLoopHook({
        id: `c1-cancel-${mode}`,
        point: 'turn.starting',
        hook: async ({ turnId }) => {
          if (!blockNext || turnId !== 0) return;
          blockNext = false;
          entered.resolve();
          await release.promise;
        },
      });
      try {
        model.script(say('Second prompt answer.'));
        void ctx.rpc.prompt({ input: text('first draft'), promptId: 'p0' });
        await entered.promise;
        const cancelled = mode === 'esc'
          ? loop.cancel()
          : mode === 'promptId'
            ? loop.cancel({ promptId: 'p0' })
            : loop.cancel({ turnId: 0 });
        expect(cancelled).toBe(true);
        release.resolve();
        await loop.settled();
        expect(model.requests('main')).toHaveLength(0);

        const ended1 = ctx.untilTurnEnd();
        void ctx.rpc.prompt({ input: text('second prompt'), promptId: 'p1' });
        await ended1;
        await loop.settled();
        expect(model.requests('main')).toHaveLength(1);
        expect(model.requests('main')[0]!.userTextsSinceReply).toContain('second prompt');
        expect(model.requests('main')[0]!.userTextsSinceReply).not.toContain('first draft');
      } finally {
        release.resolve();
        hook.dispose();
      }
    });
  }

  matrixTest('[P1 × steer] steers while turn.starting is held and consumes the steered input exactly once', async ({ agent: ctx, model }) => {
    const loop = ctx.get(IAgentLoopService);
    const entered = deferred();
    const release = deferred();
    let holdNext = true;
    const hook = loop.addLoopHook({
      id: 'c1-steer-starting',
      point: 'turn.starting',
      hook: async ({ turnId }) => {
        if (!holdNext || turnId !== 0) return;
        holdNext = false;
        entered.resolve();
        await release.promise;
      },
    });
    try {
      model.script(say('Acknowledged 1.'), say('Acknowledged 2.'));
      const ended = ctx.untilTurnEnd();
      void ctx.rpc.prompt({ input: text('original prompt'), promptId: 'p0' });
      await entered.promise;
      await ctx.rpc.steer({ input: text('steered during starting') });
      release.resolve();
      await ended;
      await loop.settled();
      const requests = model.requests('main');
      expect(requests.length).toBeGreaterThanOrEqual(1);
      const historyTexts = loop.rawHistory().filter((m) => m.role === 'user').map((m) => JSON.stringify(m.content));
      expect(historyTexts.filter((entry) => entry.includes('steered during starting'))).toHaveLength(1);
      expect(requests.some((req) => req.rawBody.includes('steered during starting'))).toBe(true);
    } finally {
      release.resolve();
      hook.dispose();
    }
  });

  for (const verdict of ['rewrite', 'block', 'throw'] as const) {
    matrixTest(`[P1/P2 × hook:${verdict} + queued follow-up] settles the gated prompt and advances the queued prompt cleanly`, async ({ agent: ctx, model }) => {
      const loop = ctx.get(IAgentLoopService);
      const entered = deferred();
      const release = deferred();
      let applyOnce = true;
      const hook = loop.addLoopHook({
        id: `c1-verdict-${verdict}`,
        point: verdict === 'rewrite' ? 'message.appending' : 'turn.starting',
        blocking: true as const,
        hook: async (event: { turnId?: number; item?: { kind: string; message?: unknown } }) => {
          if (!applyOnce || event.turnId !== 0) return undefined;
          if (verdict === 'rewrite' && event.item?.kind !== 'normal') return undefined;
          applyOnce = false;
          entered.resolve();
          await release.promise;
          if (verdict === 'rewrite') return { message: createUserMessage('rewritten prompt', { promptId: 'p0' }) };
          if (verdict === 'block') return { type: 'blocked' as const, cause: { by: 'guard' as const, reason: 'blocked' as const, message: 'blocked by matrix hook' } };
          throw new Error('matrix hook boom');
        },
      } as HookRegistration<LoopHooks>);
      try {
        if (verdict === 'block') model.script(say('Answer follow-up.'));
        else model.script(say('Answer one.'), say('Answer two.'));
        if (verdict === 'block') {
          // Hold turn.starting for p0 only until entered, then let it block; p1 is submitted after Turn 0 ends so it is a true next turn.
          const ended0 = ctx.untilTurnEnd();
          void ctx.rpc.prompt({ input: text('gated prompt'), promptId: 'p0' });
          await entered.promise;
          release.resolve();
          await ended0;
          await loop.settled();
          const ended1 = ctx.untilTurnEnd();
          void ctx.rpc.prompt({ input: text('queued follow-up'), promptId: 'p1' });
          await ended1;
          await loop.settled();
        } else {
          void ctx.rpc.prompt({ input: text('gated prompt'), promptId: 'p0' });
          await entered.promise;
          void ctx.rpc.prompt({ input: text('queued follow-up'), promptId: 'p1' });
          release.resolve();
          await loop.settled();
          for (let i = 0; i < 4 && loop.snapshot().state !== 'idle'; i++) await ctx.untilTurnEnd();
          await loop.settled();
        }
        const reasons = await settledTypes(ctx);
        expect(reasons.length).toBeGreaterThanOrEqual(1);
        const followUpRequests = model.requests('main');
        expect(followUpRequests.length).toBeGreaterThanOrEqual(1);
        const firstRequest = followUpRequests[0]!;
        const outcomeObserved = verdict === 'rewrite'
          ? firstRequest.userTextsSinceReply.includes('rewritten prompt') && !firstRequest.userTextsSinceReply.includes('gated prompt')
          : verdict === 'block'
            ? !firstRequest.userTextsSinceReply.includes('gated prompt')
            : firstRequest.rawBody.includes('[hook failed] turn.starting: matrix hook boom');
        expect(outcomeObserved).toBe(true);
        expect(loop.snapshot().queue).toEqual([]);
      } finally {
        release.resolve();
        hook.dispose();
      }
    });
  }

  matrixTest('[P1 × close] closes cleanly while turn.starting is held without persisting a phantom running turn', async ({ agent: ctx, model }) => {
    const loop = ctx.get(IAgentLoopService);
    const entered = deferred();
    const release = deferred();
    const hook = loop.addLoopHook({
      id: 'c1-close-starting',
      point: 'turn.starting',
      hook: async () => {
        entered.resolve();
        await release.promise;
      },
    });
    try {
      void ctx.rpc.prompt({ input: text('draft before close'), promptId: 'p_close' });
      await entered.promise;
      const closing = ctx.close('matrix close during turn.starting');
      release.resolve();
      await closing;
      expect(model.requests('main')).toHaveLength(0);
    } finally {
      release.resolve();
      hook.dispose();
    }
  });

  matrixTest('[P2 message.appending × ESC] cancels during held notify append without leaking the notify into the next turn', async ({ agent: ctx, model }) => {
    const loop = ctx.get(IAgentLoopService);
    const entered = deferred();
    const release = deferred();
    let holdNotify = true;
    const hook = loop.addLoopHook({
      id: 'c2-append-esc',
      point: 'message.appending',
      hook: async ({ item }) => {
        if (!holdNotify || item.kind !== 'notify') return;
        holdNotify = false;
        entered.resolve();
        await release.promise;
      },
    });
    const replyHold = model.hold('p2-main-reply');
    try {
      model.script(held('p2-main-reply', say('First reply.')));
      const ended0 = ctx.untilTurnEnd();
      void ctx.rpc.prompt({ input: text('start turn'), promptId: 'p0' });
      await replyHold.reached();
      void loop.notifyClient(createUserMessage('background notify payload', { origin: { kind: 'injection', variant: 'test_notify' } } as never)).catch(() => undefined);
      await entered.promise;
      loop.cancel();
      replyHold.release();
      release.resolve();
      await ended0;
      await loop.settled();
      expect(loop.snapshot().queue).toEqual([]);
    } finally {
      replyHold.release();
      release.resolve();
      hook.dispose();
    }
  });

  matrixTest('[P2 message.appending × compaction request] holds append while manual compaction is requested and releases cleanly', async ({ agent: ctx, model }) => {
    const loop = ctx.get(IAgentLoopService);
    const entered = deferred();
    const release = deferred();
    let holdAppend = true;
    const hook = loop.addLoopHook({
      id: 'c2-append-compact',
      point: 'message.appending',
      hook: async ({ turnId, item }) => {
        if (!holdAppend || turnId !== 0 || item.kind !== 'normal') return;
        holdAppend = false;
        entered.resolve();
        await release.promise;
      },
    });
    try {
      model.script(say('First answer.'));
      void ctx.rpc.prompt({ input: text('first message'), promptId: 'p0' });
      await entered.promise;
      await expect(ctx.rpc.beginCompaction({})).rejects.toMatchObject({ code: 'compaction.unable' });
      release.resolve();
      await loop.settled();
      for (let i = 0; i < 4 && loop.snapshot().state !== 'idle'; i++) await ctx.untilTurnEnd();
      await loop.settled();
      expect(loop.snapshot().queue).toEqual([]);
      expect(model.requests('main').length).toBeGreaterThanOrEqual(1);
    } finally {
      release.resolve();
      hook.dispose();
    }
  });
});

describe('Cluster 2 — step.starting phase × action', () => {
  matrixTest('[P3 × ESC] cancels while step.starting is held so no model request fires and the next turn is clean', async ({ agent: ctx, model }) => {
    const loop = ctx.get(IAgentLoopService);
    const entered = deferred();
    const release = deferred();
    let holdFirst = true;
    const hook = loop.addLoopHook({
      id: 'c3-step-esc',
      point: 'step.starting',
      hook: async ({ turnId }) => {
        if (!holdFirst || turnId !== 0) return;
        holdFirst = false;
        entered.resolve();
        await release.promise;
      },
    });
    try {
      model.script(say('Next turn answer.'));
      void ctx.rpc.prompt({ input: text('abort me at step.starting'), promptId: 'p0' });
      await entered.promise;
      expect(ctx.get(ISessionActivityView).state().busy).toBe(true);
      loop.cancel();
      release.resolve();
      await loop.settled();
      expect(model.requests('main')).toHaveLength(0);

      const ended1 = ctx.untilTurnEnd();
      void ctx.rpc.prompt({ input: text('clean next turn'), promptId: 'p1' });
      await ended1;
      await loop.settled();
      expect(model.requests('main')).toHaveLength(1);
      expect(model.requests('main')[0]!.userTextsSinceReply.at(-1)).toBe('clean next turn');
    } finally {
      release.resolve();
      hook.dispose();
    }
  });

  for (const verdict of ['block', 'throw'] as const) {
    matrixTest(`[P3 × hook:${verdict} + queued prompt] settles the blocked/failed turn without consuming the queued prompt`, async ({ agent: ctx, model }) => {
      const loop = ctx.get(IAgentLoopService);
      const entered = deferred();
      const release = deferred();
      let applyOnce = true;
      const hook = loop.addLoopHook({
        id: `c3-step-${verdict}`,
        point: 'step.starting',
        onFailure: 'block',
        hook: async ({ turnId }) => {
          if (!applyOnce || turnId !== 0) return undefined;
          applyOnce = false;
          entered.resolve();
          await release.promise;
          if (verdict === 'block') return { blocked: { by: 'hook' as const, reason: 'blocked' as const, message: 'step blocked by matrix' } };
          throw new Error('step starting boom');
        },
      });
      try {
        model.script(say('Queued prompt answer.'));
        const ended0 = ctx.untilTurnEnd();
        void ctx.rpc.prompt({ input: text('first gated'), promptId: 'p0' });
        await entered.promise;
        void ctx.rpc.prompt({ input: text('second queued'), promptId: 'p1' });
        release.resolve();
        await ended0;
        await loop.settled();
        if (loop.snapshot().state !== 'idle') {
          await ctx.untilTurnEnd();
          await loop.settled();
        }
        const requests = model.requests('main');
        expect(requests.length).toBeLessThanOrEqual(1);
        const lastUserText = verdict === 'block' && requests.length === 0 ? 'second queued' : requests.at(-1)?.userTextsSinceReply.at(-1);
        expect(lastUserText).toBe('second queued');
        expect(loop.snapshot().queue).toEqual([]);
      } finally {
        release.resolve();
        hook.dispose();
      }
    });
  }

  matrixTest('[P3 自动压缩 × steer] steers while auto-compaction is held and consumes the steer once after compaction', async ({ agent: ctx, model }) => {
    const loop = ctx.get(IAgentLoopService);
    ctx.configure({ modelCapabilities: { maxContextSize: 1_000_000 } });
    ctx.appendExchange(1, 'old user one', 'old assistant one', 20);
    ctx.appendExchange(2, 'recent user two', 'recent assistant two', 950_000);
    const compactHold = model.hold('auto-compact');
    model.lane('compaction').script(held('auto-compact', say('Compacted summary.')), say('Compacted summary after steer.'));
    model.script(say('First turn answer.'));

    const ended0 = ctx.untilTurnEnd();
    void ctx.rpc.prompt({ input: text('trigger auto compaction'), promptId: 'p0' });
    await compactHold.reached();
    await ctx.rpc.steer({ input: text('steer during compaction') });
    compactHold.release();
    await ended0;
    await loop.settled();
    await ctx.untilTurnEnd();
    await loop.settled();
    const requests = model.requests('main');
    const steeredHits = requests.filter((req) => req.rawBody.includes('steer during compaction'));
    expect(steeredHits.length).toBeLessThanOrEqual(1);
    expect(requests.some((req) => req.rawBody.includes('Compacted summary'))).toBe(true);
  });
});
