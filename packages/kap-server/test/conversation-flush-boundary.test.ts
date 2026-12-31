import { createTestHome, until } from '@moonshot-ai/testkit/fixtures';
import { startKap } from '@moonshot-ai/testkit/kap';
import { say, startFakeModel } from '@moonshot-ai/testkit/model';
import { afterEach, describe, expect, it } from 'vitest';

import { ConversationFeed } from '../src/services/conversation/conversationFeed';
import { startServer } from '../src/start';

const feedProto = ConversationFeed.prototype as unknown as { flush(this: unknown): void };
const originalFlush = feedProto.flush;
let flushGateArmed = false;
let flushGateNotified: (() => void) | undefined;
const deferredFlushes: Array<() => void> = [];

feedProto.flush = function (this: unknown) {
  const ended = (this as { state?: { turns?: Array<{ status: string }> } }).state?.turns?.some((t) => t.status === 'ended') === true;
  if (flushGateArmed && ended) {
    deferredFlushes.push(() => originalFlush.call(this));
    const notify = flushGateNotified;
    flushGateNotified = undefined;
    notify?.();
    return;
  }
  return originalFlush.call(this);
};

function armFlushGate(): Promise<void> {
  flushGateArmed = true;
  return new Promise<void>((resolveGate) => { flushGateNotified = resolveGate; });
}

function releaseFlushGate(): void {
  flushGateArmed = false;
  flushGateNotified = undefined;
  for (const run of deferredFlushes.splice(0)) run();
}

describe('turn settlement boundary (turn.ended / PromptCompleted / ConversationFeed flush)', () => {
  afterEach(() => {
    releaseFlushGate();
  });

  it('settles a new client :wait call as idle inside the unflushed turn.ended window', async () => {
    const home = await createTestHome('c4a-wait');
    const model = await startFakeModel();
    const kap = await startKap({ startServer, model, home, config: { defaultPermissionMode: 'yolo', promptPrediction: { enabled: false } } });
    try {
      const { id } = await kap.createSession();
      model.script(say('turn1-ok'));
      const gated = armFlushGate();
      await kap.prompt(id, 'first');
      await gated;

      const waited = await kap.wait(id, 2_000);
      expect(waited.timed_out).toBe(false);
      expect(waited.session.activity).toBe('idle');
      expect(waited.session.last_turn_outcome).toBe('completed');
      releaseFlushGate();
      await kap.waitIdle(id);
      expect((await kap.turns(id)).map((t) => t['outcome'])).toEqual(['completed']);
    } finally {
      await kap.close();
      await model.close();
      await home.remove();
    }
  });

  it('converges both a mid-flush WebSocket attach and a disconnect+reconnect to REST turns without losing tail frames', async () => {
    for (const mode of ['mid_attach', 'reconnect'] as const) {
      const home = await createTestHome(`c4a-${mode}`);
      const model = await startFakeModel();
      const kap = await startKap({ startServer, model, home, config: { defaultPermissionMode: 'yolo', promptPrediction: { enabled: false } } });
      try {
        const { id } = await kap.createSession();
        if (mode === 'reconnect') {
          const early = await kap.connect();
          await early.subscribe(id);
          await early.close();
        }
        model.script(say('attach-ok'));
        const gated = armFlushGate();
        await kap.prompt(id, 'attach test');
        await gated;

        expect((await kap.turns(id)).map((t) => t['status'])).toEqual(['ended']);
        releaseFlushGate();

        const attached = await kap.connect();
        await attached.subscribe(id);
        await kap.waitIdle(id);
        const restTurns = await kap.turns(id);
        await until('ws converged', () => attached.turns(id).length === restTurns.length || undefined);
        expect(attached.turns(id)).toEqual(restTurns);
        expect(restTurns.at(-1)?.items.at(-1)).toMatchObject({ type: 'assistant_message', text: 'attach-ok' });
      } finally {
        releaseFlushGate();
        await kap.close();
        await model.close();
        await home.remove();
      }
    }
  });

  it('preserves turn order and settles both turns when the next prompt arrives before the previous flush', async () => {
    const home = await createTestHome('c4a-next');
    const model = await startFakeModel();
    const kap = await startKap({ startServer, model, home, config: { defaultPermissionMode: 'yolo', promptPrediction: { enabled: false } } });
    try {
      const { id } = await kap.createSession();
      model.script(say('one'), say('two'));
      const gated = armFlushGate();
      await kap.prompt(id, 'first');
      await gated;

      await kap.prompt(id, 'second');
      releaseFlushGate();
      await kap.waitIdle(id);
      const turns = await kap.turns(id);
      expect(turns.map((t) => t['outcome'])).toEqual(['completed', 'completed']);
      expect(turns.map((t) => t.items.at(-1)?.['text'])).toEqual(['one', 'two']);
    } finally {
      await kap.close();
      await model.close();
      await home.remove();
    }
  });

  it('removes an unflushed turn on immediate Undo and accepts the next prompt cleanly', async () => {
    const home = await createTestHome('c4a-undo');
    const model = await startFakeModel();
    const kap = await startKap({ startServer, model, home, config: { defaultPermissionMode: 'yolo', promptPrediction: { enabled: false } } });
    try {
      const { id } = await kap.createSession();
      model.script(say('to-be-undone'), say('after-undo'));
      const gated = armFlushGate();
      await kap.prompt(id, 'first');
      await gated;

      const [t1] = await kap.turns(id);
      expect(t1).toBeDefined();
      model.expectCacheBreak('undo first turn', { at: 'history' });
      const undone = await kap.undo(id, t1!.turn_id);
      expect(undone.removed_turn_ids).toHaveLength(1);
      releaseFlushGate();

      await kap.prompt(id, 'after undo');
      await kap.waitIdle(id);
      const turns = await kap.turns(id);
      expect(turns).toHaveLength(1);
      expect(turns[0]?.items.at(-1)).toMatchObject({ type: 'assistant_message', text: 'after-undo' });
    } finally {
      await kap.close();
      await model.close();
      await home.remove();
    }
  });
});
