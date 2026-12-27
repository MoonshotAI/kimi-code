import { bash, batch, held, say, withUsage } from '@moonshot-ai/testkit/model';
import { afterEach, describe, expect, it } from 'vitest';

import { IAgentLoopService } from '#/agent/loop/loop';
import { isLoopRecord, loopProjection, type LoopRecord } from '@moonshot-ai/core/loop/record';
import { replay } from '@moonshot-ai/core/store/projection';
import { decode1xRecords } from '@moonshot-ai/agent-core-v2/wire/v1x';

import { openTestAgent, permissionModeServices, useTestkitModel, type TestAgentContext } from '../../harness';
import { assertDecodeParity } from './decode1x.test';

const model = useTestkitModel();
let session: TestAgentContext | undefined;

afterEach(async () => {
  await session?.dispose();
  session = undefined;
});

async function open(): Promise<TestAgentContext> {
  session = await openTestAgent(permissionModeServices('yolo'), { model: model() });
  await session.restorePersisted();
  return session;
}

describe('decode1x live harness parity', () => {
  it('matches live history and 1.x restore after multi-step parallel tools and steer', async () => {
    const ctx = await open();
    model().script(
      withUsage({ input: 50, output: 10 }, batch(
        bash("printf 'alpha'", { id: 'call_alpha' }),
        bash("printf 'beta'", { id: 'call_beta' }),
      )),
      held('steer-gate', say(['first-chunk ', 'dropped-chunk']), 1),
      withUsage({ input: 80, output: 8 }, say('steered final answer')),
    );
    await ctx.rpc.prompt({ input: [{ type: 'text', text: 'run both tools' }], promptId: 'p_tools' });
    await model().hold('steer-gate').reached();
    await ctx.rpc.steer({ input: [{ type: 'text', text: 'steer now' }] });
    await ctx.get(IAgentLoopService).settled();

    const persisted = await ctx.persistedWireRecords();
    assertDecodeParity(persisted);

    const decoded = decode1xRecords(persisted);
    const projected = replay(loopProjection(), decoded.frames.filter((frame): frame is typeof frame & { event: LoopRecord } => isLoopRecord(frame.event)));
    const live = (await ctx.rpc.getContext({})).history;
    expect(projected.messages.map((m) => [m.role, m.content])).toEqual(live.map((m) => [m.role, m.content]));
  });

  it('preserves exact wire semantics across cancel, manual compaction, and undo at EOF', async () => {
    const ctx = await open();
    model().script(
      withUsage({ input: 60, output: 10 }, say('first reply kept')),
      held('cancel-gate', say(['partial ', 'never-sent']), 1),
      withUsage({ input: 90, output: 12 }, say('second reply undone')),
    );
    model().lane('compaction').script(withUsage({ input: 120, output: 20 }, say('Compacted summary of first reply.')));

    await ctx.rpc.prompt({ input: [{ type: 'text', text: 'first question' }], promptId: 'p_first' });
    await ctx.untilTurnEnd();

    void ctx.rpc.prompt({ input: [{ type: 'text', text: 'cancel me' }], promptId: 'p_cancel' });
    await model().hold('cancel-gate').reached();
    await ctx.rpc.cancel({});
    await ctx.get(IAgentLoopService).settled();
    assertDecodeParity(await ctx.persistedWireRecords());

    model().expectCacheBreak('cancel salvages partial reply before compaction', { at: 'history' });
    await ctx.rpc.beginCompaction({ instruction: 'summarize first reply' });
    await ctx.get(IAgentLoopService).settled();
    assertDecodeParity(await ctx.persistedWireRecords());

    await ctx.rpc.prompt({ input: [{ type: 'text', text: 'after compaction' }], promptId: 'p_second' });
    await ctx.untilTurnEnd();
    assertDecodeParity(await ctx.persistedWireRecords());

    expect(await ctx.rpc.undoHistory({ count: 1 })).toBe(1);
    await ctx.get(IAgentLoopService).settled();
    await ctx.wire.flush();
    assertDecodeParity(await ctx.persistedWireRecords());
  });
});
