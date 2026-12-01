import { describe, expect, it } from 'bun:test';

import { SuperAgentWorktreeCleanup } from '#/features/superAgent/execution/superAgentService';
import type {
  SuperAgentWorktreeCleanupRequest,
  SuperAgentWorktreeCleanupResult,
  SuperAgentWorktreeRef,
  SuperAgentWorktreeService,
} from '#/features/superAgent/execution/worktree';

class FakeWorktrees implements SuperAgentWorktreeService {
  readonly requests: SuperAgentWorktreeCleanupRequest[] = [];
  results: readonly SuperAgentWorktreeCleanupResult[] | Error = [];

  ensure(): Promise<SuperAgentWorktreeRef> {
    return Promise.reject(new Error('ensure is not part of cleanup'));
  }

  cleanup(request: SuperAgentWorktreeCleanupRequest): Promise<SuperAgentWorktreeCleanupResult> {
    return this.cleanupWorktrees([request]).then(
      (results) => results[0] as SuperAgentWorktreeCleanupResult,
    );
  }

  cleanupWorktrees(
    requests: readonly SuperAgentWorktreeCleanupRequest[],
  ): Promise<readonly SuperAgentWorktreeCleanupResult[]> {
    this.requests.push(...requests);
    if (this.results instanceof Error) return Promise.reject(this.results);
    return Promise.resolve(this.results);
  }
}

function cleanupOf(worktrees: SuperAgentWorktreeService): SuperAgentWorktreeCleanup {
  return new SuperAgentWorktreeCleanup({ worktrees, repoRoot: '/repo', stateDir: '/state' });
}

describe('SuperAgentWorktreeCleanup', () => {
  it('offers ended tickets to the worktree service and counts removals', async () => {
    const worktrees = new FakeWorktrees();
    worktrees.results = [
      { path: '/state/worktrees/a', branch: 'agent/a', removed: true, reason: 'removed' },
      { path: '/state/worktrees/b', branch: 'agent/b', removed: false, reason: 'dirty' },
    ];

    const report = await cleanupOf(worktrees).cleanupEndedTickets([
      { ticketId: 'ticket_1', title: 'Fix the parser', endedAt: 5 },
      { ticketId: 'ticket_2', title: 'Bump docs', endedAt: 6 },
    ]);

    expect(report).toEqual({ offered: 2, removed: 1, kept: 1, failed: 0 });
    expect(worktrees.requests).toEqual([
      {
        repoRoot: '/repo',
        stateDir: '/state',
        ticketId: 'ticket_1',
        title: 'Fix the parser',
        ended: true,
      },
      {
        repoRoot: '/repo',
        stateDir: '/state',
        ticketId: 'ticket_2',
        title: 'Bump docs',
        ended: true,
      },
    ]);
  });

  it('keeps a dirty worktree and reports it as kept', async () => {
    const worktrees = new FakeWorktrees();
    worktrees.results = [
      { path: '/state/worktrees/a', branch: 'agent/a', removed: false, reason: 'dirty' },
    ];

    const report = await cleanupOf(worktrees).cleanupEndedTickets([
      { ticketId: 'ticket_1', title: 'Fix the parser', endedAt: 5 },
    ]);

    expect(report).toEqual({ offered: 1, removed: 0, kept: 1, failed: 0 });
    expect(worktrees.requests[0]?.ended).toBe(true);
  });

  it('records a per-ticket git failure without throwing', async () => {
    const worktrees = new FakeWorktrees();
    worktrees.results = [
      {
        path: '/state/worktrees/a',
        branch: 'agent/a',
        removed: false,
        reason: 'failed',
        detail: 'git status failed',
      },
    ];

    const report = await cleanupOf(worktrees).cleanupEndedTickets([
      { ticketId: 'ticket_1', title: 'Fix the parser', endedAt: 5 },
    ]);

    expect(report).toEqual({
      offered: 1,
      removed: 0,
      kept: 1,
      failed: 1,
      detail: 'git status failed',
    });
  });

  it('records a batch failure without throwing', async () => {
    const worktrees = new FakeWorktrees();
    worktrees.results = new Error('spawn git ENOENT');

    const report = await cleanupOf(worktrees).cleanupEndedTickets([
      { ticketId: 'ticket_1', title: 'Fix the parser', endedAt: 5 },
      { ticketId: 'ticket_2', title: 'Bump docs', endedAt: 6 },
    ]);

    expect(report.offered).toBe(2);
    expect(report.failed).toBe(2);
    expect(report.detail).toContain('spawn git ENOENT');
  });

  it('does not touch the worktree service without ended tickets', async () => {
    const worktrees = new FakeWorktrees();

    const report = await cleanupOf(worktrees).cleanupEndedTickets([]);

    expect(report).toEqual({ offered: 0, removed: 0, kept: 0, failed: 0 });
    expect(worktrees.requests).toHaveLength(0);
  });
});
