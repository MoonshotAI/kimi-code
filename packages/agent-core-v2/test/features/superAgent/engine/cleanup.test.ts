import { describe, expect, it } from 'bun:test';

import type {
  SuperAgentCleanupPort,
  SuperAgentEndedTicket,
  SuperAgentWorktreeCleanupReport,
} from '#/features/superAgent/engine/ports';
import { SuperAgentRuntime } from '#/features/superAgent/engine/runtime';

import {
  FakeClock,
  FakeIds,
  FakeSessions,
  FakeStore,
  SOURCE,
  WORKSPACE,
  makePolicy,
  makeTrigger,
} from './fakes';

const EMPTY_REPORT: SuperAgentWorktreeCleanupReport = {
  offered: 0,
  removed: 0,
  kept: 0,
  failed: 0,
};

class FakeCleanup implements SuperAgentCleanupPort {
  readonly calls: (readonly SuperAgentEndedTicket[])[] = [];
  report: SuperAgentWorktreeCleanupReport | Error = EMPTY_REPORT;

  cleanupEndedTickets(
    tickets: readonly SuperAgentEndedTicket[],
  ): Promise<SuperAgentWorktreeCleanupReport> {
    this.calls.push(tickets.map((ticket) => ({ ...ticket })));
    if (this.report instanceof Error) return Promise.reject(this.report);
    return Promise.resolve(this.report);
  }

  offeredIds(): readonly string[] {
    return this.calls.flat().map((ticket) => ticket.ticketId);
  }
}

function runtimeWith(cleanup: SuperAgentCleanupPort): SuperAgentRuntime {
  return new SuperAgentRuntime({
    workspaceId: WORKSPACE,
    store: new FakeStore(),
    sessions: new FakeSessions(),
    kinds: [],
    sources: [{ id: SOURCE, kind: 'fake', config: {} }],
    clock: new FakeClock(),
    ids: new FakeIds(),
    policy: makePolicy(),
    cleanup,
    pollIntervalMs: 60_000,
    drainIntervalMs: 60_000,
    healthIntervalMs: 20,
  });
}

async function waitFor(check: () => boolean): Promise<void> {
  const deadline = Date.now() + 2_000;
  while (!check()) {
    if (Date.now() > deadline) throw new Error('timed out waiting for the health sweep');
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
}

async function settle(ms: number): Promise<void> {
  await new Promise((resolve) => setTimeout(resolve, ms));
}

describe('superagent runtime worktree cleanup', () => {
  it('offers an ended ticket to the cleanup port once', async () => {
    const cleanup = new FakeCleanup();
    cleanup.report = { offered: 1, removed: 1, kept: 0, failed: 0 };
    const runtime = runtimeWith(cleanup);
    await runtime.start();
    const ticketId = (await runtime.intake(makeTrigger())).ticketId as string;
    await runtime.drain();
    expect(cleanup.calls).toHaveLength(0);

    expect(await runtime.stopTicket(ticketId)).toBe(true);
    await waitFor(() => cleanup.offeredIds().includes(ticketId));

    const offered = cleanup.calls.flat().filter((ticket) => ticket.ticketId === ticketId);
    expect(offered).toHaveLength(1);
    expect(offered[0]?.title).toBe('please fix the parser');
    expect(offered[0]?.endedAt).toBe(1_000);

    await settle(80);
    expect(cleanup.offeredIds().filter((id) => id === ticketId)).toHaveLength(1);
    await runtime.stop();
  });

  it('leaves a running ticket out of the cleanup', async () => {
    const cleanup = new FakeCleanup();
    const runtime = runtimeWith(cleanup);
    await runtime.start();
    const ticketId = (await runtime.intake(makeTrigger())).ticketId as string;
    await runtime.drain();
    expect(runtime.getTicket(ticketId)?.ticket.assignment?.state).toBe('running');

    await settle(100);

    expect(cleanup.offeredIds()).not.toContain(ticketId);
    await runtime.stop();
  });

  it('records a cleanup failure and keeps the health sweep running', async () => {
    const cleanup = new FakeCleanup();
    cleanup.report = new Error('git is locked');
    const runtime = runtimeWith(cleanup);
    await runtime.start();
    const first = (await runtime.intake(makeTrigger({ externalId: 'e1', threadKey: 'issue#1' })))
      .ticketId as string;
    await runtime.drain();
    expect(await runtime.stopTicket(first)).toBe(true);

    await waitFor(() => cleanup.offeredIds().includes(first));
    await waitFor(() => runtime.status().lastError?.includes('worktree cleanup failed') === true);

    cleanup.report = { offered: 1, removed: 0, kept: 1, failed: 0 };
    const second = (await runtime.intake(makeTrigger({ externalId: 'e2', threadKey: 'issue#2' })))
      .ticketId as string;
    await runtime.drain();
    expect(await runtime.stopTicket(second)).toBe(true);

    await waitFor(() => cleanup.offeredIds().includes(second));
    expect(runtime.listTickets({ stage: 'ended' })).toHaveLength(2);
    expect(runtime.status().started).toBe(true);
    await runtime.stop();
  });

  it('retries a ticket whose cleanup reported a git failure', async () => {
    const cleanup = new FakeCleanup();
    cleanup.report = {
      offered: 1,
      removed: 0,
      kept: 1,
      failed: 1,
      detail: 'git status failed',
    };
    const runtime = runtimeWith(cleanup);
    await runtime.start();
    const ticketId = (await runtime.intake(makeTrigger())).ticketId as string;
    await runtime.drain();
    expect(await runtime.stopTicket(ticketId)).toBe(true);

    await waitFor(
      () => cleanup.offeredIds().filter((id) => id === ticketId).length >= 2,
    );
    expect(runtime.status().lastError).toBe('git status failed');
    await runtime.stop();
  });
});
