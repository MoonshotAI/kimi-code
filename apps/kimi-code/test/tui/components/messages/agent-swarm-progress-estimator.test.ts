import { describe, expect, it } from 'vitest';

import { AgentSwarmProgressEstimator } from '#/tui/components/messages/agent-swarm-progress-estimator';

describe('progress of a running agent in a swarm', () => {
  it('stays at the work already done on a short bar, even when finished agents took much longer', () => {
    const estimator = new AgentSwarmProgressEstimator({ catchupTimeMs: 1000, maxCatchupTicksPerSecond: 100 });
    const work = (memberKey: string, count: number, from = 0): void => {
      estimator.markStarted(memberKey, 0);
      for (let index = from; index < from + count; index += 1) {
        estimator.recordToolCall({ memberKey, toolCallId: `call-${String(index)}`, nowMs: 1000 * (index + 1) });
      }
    };
    const running = (capacityTicks: number, nowMs: number) =>
      estimator.estimate({ memberKey: 'running', phase: 'running', capacityTicks, nowMs });
    work('finished', 40);
    estimator.markCompleted('finished', 60_000);
    work('running', 3);

    expect(running(400, 20_000)).toMatchObject({ rawTicks: 4, displayTicks: 4, boosted: false });
    const ahead = running(400, 21_000).displayTicks;
    expect(ahead).toBeGreaterThan(4);
    expect(estimator.hasPendingCatchup()).toBe(true);

    const short = running(6, 22_000);
    expect(short).toMatchObject({ rawTicks: 4, displayTicks: ahead, boosted: false });
    expect(short.targetTicks).toBeUndefined();
    expect(short.estimatedTotalToolCalls).toBeGreaterThan(6);
    expect(estimator.hasPendingCatchup()).toBe(false);
    expect(running(6, 30_000).displayTicks).toBe(ahead);
  });
});
