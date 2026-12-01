import { describe, expect, it } from 'bun:test';

import { SuperAgentRuntime } from '#/features/superAgent/engine/runtime';

import {
  FakeClock,
  FakeIds,
  FakeSessions,
  FakeStore,
  SOURCE,
  WORKSPACE,
  makeAssessment,
  makePolicy,
  makeTrigger,
  rule,
  startEngine,
} from './fakes';

describe('superagent engine router candidate capability', () => {
  it('grants routing only to the router session the candidate was delivered to', async () => {
    const harness = await startEngine({ policy: makePolicy({ rules: [rule('r1')] }) });
    const intake = await harness.engine.intake(makeTrigger({ addressed: false }));
    const evaluationId = intake.evaluationId as string;
    const router = harness.sessions.routerSession();

    expect(harness.engine.canRouteEvaluation(router, evaluationId)).toBe(false);
    expect(harness.engine.canRouteEvaluation('router-other', evaluationId)).toBe(false);

    await harness.engine.drainEffects(harness.clock.now());

    expect(harness.sessions.submittedOf('assess')).toHaveLength(1);
    expect(harness.engine.canRouteEvaluation(router, evaluationId)).toBe(true);
    expect(harness.engine.canRouteEvaluation('router-other', evaluationId)).toBe(false);
    expect(harness.engine.canRouteEvaluation(router, 'evaluation_invented')).toBe(false);
  });

  it('grants nothing when the assess turn was never delivered', async () => {
    const harness = await startEngine({ policy: makePolicy({ rules: [rule('r1')] }) });
    const intake = await harness.engine.intake(makeTrigger({ addressed: false }));
    const evaluationId = intake.evaluationId as string;
    const router = harness.sessions.routerSession();
    harness.sessions.submitError = new Error('router is unavailable');

    const drained = await harness.engine.drainEffects(harness.clock.now());

    expect(drained.retried).toBe(1);
    expect(harness.sessions.submittedOf('assess')).toHaveLength(0);
    expect(harness.engine.canRouteEvaluation(router, evaluationId)).toBe(false);
  });

  it('keeps a decided candidate rejected by the engine while it stays routable', async () => {
    const harness = await startEngine({ policy: makePolicy({ rules: [rule('r1')] }) });
    const intake = await harness.engine.intake(makeTrigger({ addressed: false }));
    const evaluationId = intake.evaluationId as string;
    await harness.engine.drainEffects(harness.clock.now());
    const router = harness.sessions.routerSession();

    const decided = await harness.engine.submitAssessment(
      evaluationId,
      makeAssessment({ rules: ['r1'] }),
    );
    expect(decided.status).toBe('decided');
    expect(harness.engine.canRouteEvaluation(router, evaluationId)).toBe(true);

    const again = await harness.engine.submitAssessment(
      evaluationId,
      makeAssessment({ rules: ['r1'] }),
    );
    expect(again).toEqual({ status: 'ignored', evaluationId, reason: 'already-decided' });
  });

  it('exposes the capability through the runtime facade', async () => {
    const sessions = new FakeSessions();
    const runtime = new SuperAgentRuntime({
      workspaceId: WORKSPACE,
      store: new FakeStore(),
      sessions,
      kinds: [],
      sources: [{ id: SOURCE, kind: 'fake', config: {} }],
      clock: new FakeClock(),
      ids: new FakeIds(),
      policy: makePolicy({ rules: [rule('r1')] }),
      pollIntervalMs: 60_000,
      drainIntervalMs: 60_000,
    });
    await runtime.start();
    try {
      const intake = await runtime.intake(makeTrigger({ addressed: false }));
      const evaluationId = intake.evaluationId as string;
      const router = sessions.routerSession();
      expect(runtime.canRouteEvaluation(router, evaluationId)).toBe(false);

      await runtime.drain();

      expect(runtime.canRouteEvaluation(router, evaluationId)).toBe(true);
    } finally {
      await runtime.stop();
    }
  });
});
