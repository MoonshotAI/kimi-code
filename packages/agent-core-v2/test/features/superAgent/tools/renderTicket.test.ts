import { describe, expect, it } from 'bun:test';

import type { Ticket } from '#/features/superAgent/core/model';
import { ticketStage } from '#/features/superAgent/core/stage';
import type { SuperAgentTicketView } from '#/features/superAgent/engine/ports';
import type { ISuperAgentService } from '#/features/superAgent/execution/superAgentService';
import { SuperAgentReadTool } from '#/features/superAgent/tools/read/readTool';
import { renderTicket } from '#/features/superAgent/tools/shared';
import type { ISessionMetadata } from '#/session/sessionMetadata/sessionMetadata';
import type { ExecutableToolContext, ExecutableToolResult, ToolExecution } from '#/tool/toolContract';

const EMPTY_CONTEXT = {
  turnId: 0,
  toolCallId: 'call-1',
  signal: new AbortController().signal,
} as ExecutableToolContext;

function run<T>(
  tool: { resolveExecution(input: T): ToolExecution },
  input: T,
): Promise<ExecutableToolResult> {
  const execution = tool.resolveExecution(input);
  if (!('execute' in execution) || execution.execute === undefined) {
    throw new Error('expected a runnable execution');
  }
  return execution.execute(EMPTY_CONTEXT);
}

function ticketOf(overrides: Partial<Ticket> = {}): Ticket {
  return {
    id: 'ticket_1',
    title: 'Fix the parser',
    scope: 'issue#1',
    mandate: {
      id: 'mandate_1',
      policyVersion: 'policy-1',
      scope: 'issue#1',
      strength: 'explicit',
      rules: ['r1'],
      actor: { source: 'inbox', id: 'alice' },
      source: 'inbox',
      basis: { via: 'operator' },
    },
    createdAt: 0,
    updatedAt: 0,
    subscriptions: ['issue#1'],
    assignment: {
      id: 'assignment_1',
      workerSessionId: 'superagent-worker-ticket_1',
      state: 'running',
    },
    ...overrides,
  };
}

function viewOf(ticket: Ticket, extra: Partial<SuperAgentTicketView> = {}): SuperAgentTicketView {
  return { ticket, stage: ticketStage(ticket), ...extra };
}

function metadataWith(custom: Readonly<Record<string, unknown>>): ISessionMetadata {
  return {
    read: () =>
      Promise.resolve({
        id: 'session-1',
        createdAt: 0,
        updatedAt: 0,
        archived: false,
        custom: { ...custom },
      }),
  } as unknown as ISessionMetadata;
}

describe('renderTicket', () => {
  it('shows the worktree path and the branch the worker commits on', () => {
    const text = renderTicket(
      'ticket_1',
      viewOf(ticketOf(), {
        worktree: { path: '/state/worktrees/fix-the-parser-ticket-1', branch: 'agent/fix-the-parser-ticket-1' },
      }),
    );

    expect(text).toContain('worktree: /state/worktrees/fix-the-parser-ticket-1');
    expect(text).toContain('branch: agent/fix-the-parser-ticket-1');
  });

  it('omits the worktree lines when the view has none', () => {
    const text = renderTicket('ticket_1', viewOf(ticketOf()));

    expect(text).not.toContain('worktree:');
    expect(text).not.toContain('branch:');
  });

  it('lists the report history the coordinator has not seen yet', () => {
    const text = renderTicket(
      'ticket_1',
      viewOf(
        ticketOf({
          latestReport: { state: 'ready', summary: 'fixed', at: 3_000 },
          reportHistory: [
            { state: 'progress', summary: 'reproduced the failure', at: 1_000 },
            { state: 'progress', summary: 'patched the parser', at: 2_000 },
            { state: 'ready', summary: 'fixed', at: 3_000 },
          ],
        }),
      ),
    );

    expect(text).toContain('reports: 3');
    expect(text).toContain('reproduced the failure');
    expect(text).toContain('patched the parser');
  });
});

describe('SuperAgentReadTool worktree diff', () => {
  it('reports what the worker changed in its worktree', async () => {
    const view = viewOf(ticketOf(), {
      worktree: { path: '/state/worktrees/fix-the-parser-ticket-1', branch: 'agent/fix-the-parser-ticket-1' },
    });
    const service = {
      ticket: (ticketId: string) => (ticketId === 'ticket_1' ? view : undefined),
      tickets: () => [view],
      policy: () => ({ version: 'policy-1', acceptMode: 'observe', rules: [], sources: {} }),
      status: () => ({ tickets: { open: 1, ended: 0, attention: 0, review: 0, working: 1, idle: 0 } }),
      worktreeDiff: () =>
        Promise.resolve({
          files: 2,
          insertions: 14,
          deletions: 3,
          untracked: 1,
          summary: 'src/parser.ts | 12 ++++++----\ntest/parser.test.ts | 5 +++++',
        }),
    } as unknown as ISuperAgentService;

    const tool = new SuperAgentReadTool(service, metadataWith({}));
    const result = await run(tool, { ticketId: 'ticket_1' });

    expect(result.isError).toBeUndefined();
    expect(result.output).toContain('worktree diff: 2 file(s), +14 -3, 1 untracked');
    expect(result.output).toContain('src/parser.ts | 12 ++++++----');
  });

  it('stays silent about the diff when the worktree cannot be read', async () => {
    const view = viewOf(ticketOf());
    const service = {
      ticket: () => view,
      tickets: () => [view],
      policy: () => ({ version: 'policy-1', acceptMode: 'observe', rules: [], sources: {} }),
      status: () => ({ tickets: { open: 1, ended: 0, attention: 0, review: 0, working: 1, idle: 0 } }),
      worktreeDiff: () => Promise.resolve(undefined),
    } as unknown as ISuperAgentService;

    const tool = new SuperAgentReadTool(service, metadataWith({}));
    const result = await run(tool, { ticketId: 'ticket_1' });

    expect(result.isError).toBeUndefined();
    expect(result.output).not.toContain('worktree diff:');
  });
});
