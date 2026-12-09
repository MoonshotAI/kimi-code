import { describe, expect, it } from 'bun:test';

import {
  collectNotifyBatchForSession,
  CoordinatorRoundBudget,
  compactSpaceContext,
  goalStatusForVerdict,
  isCoordinatorRoundCountedCall,
  normalizeVerdict,
  normalizeVerdictEvidence,
  renderBoundedSpaceContext,
  renderBoundedWorkingState,
  renderVerdictSummary,
  spaceContextNeedsTidy,
} from '#/features/superAgent/index';
import type { Effect, Space, Ticket, WorkingStateEntry } from '#/features/superAgent/core/model';
import { ticketStage } from '#/features/superAgent/core/stage';
import { renderTicket } from '#/features/superAgent/tools/shared';

import { startEngine } from '../engine/fakes';

describe('bunny verdict primitives', () => {
  it('maps outcomes to goal statuses and bounds evidence entries', () => {
    expect(goalStatusForVerdict('pass')).toBe('met');
    expect(goalStatusForVerdict('fail')).toBe('not_met');
    expect(goalStatusForVerdict('partial')).toBe('inconclusive');

    const normalized = normalizeVerdictEvidence([
      { kind: 'command', ref: '  bun test  ', detail: '  all pass  ' },
      { kind: 'file', ref: '   ' },
      { kind: 'other', ref: 'x'.repeat(600) },
    ]);
    expect(normalized).toHaveLength(2);
    expect(normalized[0]).toEqual({ kind: 'command', ref: 'bun test', detail: 'all pass' });
    expect(normalized[1]?.ref.length).toBe(500);

    const verdict = normalizeVerdict({
      outcome: 'pass',
      evidence: normalized,
      source: 'coordinator',
      at: 1_000,
      summary: '  Verified cleanly  ',
    });
    expect(renderVerdictSummary(verdict)).toContain('verdict: pass (goal met, by coordinator, 2 evidence item(s))');
    expect(renderVerdictSummary(verdict)).toContain('- [command] bun test: all pass');
  });
});

describe('bunny space tidy and bounded working state', () => {
  it('compacts overgrown space context while preserving header and newest entries', () => {
    const rawLines = ['# Space Goal Header', ...Array.from({ length: 40 }, (_, i) => `entry-${String(i)}: ${'x'.repeat(120)}`)];
    const oversized = rawLines.join('\n');
    expect(spaceContextNeedsTidy(oversized, 1_000)).toBe(true);

    const compacted = compactSpaceContext(oversized, 1_000);
    expect(compacted.text.length).toBeLessThanOrEqual(1_000);
    expect(compacted.trimmedLines).toBeGreaterThan(0);
    expect(compacted.text).toContain('# Space Goal Header');
    expect(compacted.text).toContain('earlier line(s) archived');
    expect(compacted.text).toContain('entry-39:');

    const space: Space = {
      id: 'space-1',
      name: 'perf',
      goal: 'Cut token usage',
      context: oversized,
      createdAt: 1,
      updatedAt: 2,
    };
    const rendered = renderBoundedSpaceContext(space, 600);
    expect(rendered).toContain('space: perf');
    expect(rendered).toContain('space goal: Cut token usage');
    expect(rendered).toContain('entry-39:');
  });

  it('prioritizes ticket and space constraints over older global notes within working-state budget', () => {
    const entries: WorkingStateEntry[] = [
      {
        id: 'ws-global-old',
        kind: 'open_question',
        scope: { kind: 'global' },
        text: `old global note ${'g'.repeat(140)}`,
        status: 'active',
        createdAt: 10,
        updatedAt: 10,
      },
      {
        id: 'ws-space-constraint',
        kind: 'constraint',
        scope: { kind: 'space', spaceId: 'sp-1' },
        text: 'Never mutate public exports',
        status: 'active',
        createdAt: 20,
        updatedAt: 20,
      },
      {
        id: 'ws-ticket-correction',
        kind: 'correction',
        scope: { kind: 'ticket', ticketId: 't-1' },
        text: 'Use bun test isolate flag',
        status: 'active',
        createdAt: 30,
        updatedAt: 30,
      },
    ];

    const rendered = renderBoundedWorkingState(entries, 120);
    expect(rendered).toContain('Use bun test isolate flag');
    expect(rendered).toContain('Never mutate public exports');
    expect(rendered).not.toContain('old global note');
  });
});

describe('bunny coordinator round budget', () => {
  it('treats coordination writes as free, merges parallel reads per step, reminds at 3 and blocks at 6', () => {
    expect(isCoordinatorRoundCountedCall('SuperAgentDispatch')).toBe(false);
    expect(isCoordinatorRoundCountedCall('SuperAgentSpace', { action: 'create' })).toBe(false);
    expect(isCoordinatorRoundCountedCall('SuperAgentSpace', { action: 'list' })).toBe(true);
    expect(isCoordinatorRoundCountedCall('SuperAgentRead')).toBe(true);

    const budget = new CoordinatorRoundBudget({
      remindAtRound: 3,
      blockAtRound: 6,
      blockEnabled: true,
    });

    const parallelA = budget.beforeCall({ turnId: 1, step: 10, toolName: 'SuperAgentRead' });
    const parallelB = budget.beforeCall({ turnId: 1, step: 10, toolName: 'SuperAgentSpace', args: { action: 'list' } });
    expect(parallelA.round).toBe(1);
    expect(parallelB.round).toBe(1);

    const freeWrite = budget.beforeCall({ turnId: 1, step: 11, toolName: 'SuperAgentDispatch' });
    expect(freeWrite.counted).toBe(false);
    expect(freeWrite.round).toBe(1);
    expect(budget.snapshot(1).firstDispatchRound).toBe(1);

    expect(budget.beforeCall({ turnId: 1, step: 12, toolName: 'SuperAgentRead' }).round).toBe(2);
    const r3 = budget.beforeCall({ turnId: 1, step: 13, toolName: 'SuperAgentRead' });
    expect(r3.round).toBe(3);
    expect(r3.reminder).toContain('Coordination round 3/6');

    expect(budget.beforeCall({ turnId: 1, step: 14, toolName: 'SuperAgentRead' }).round).toBe(4);
    expect(budget.beforeCall({ turnId: 1, step: 15, toolName: 'SuperAgentRead' }).round).toBe(5);
    expect(budget.beforeCall({ turnId: 1, step: 16, toolName: 'SuperAgentRead' }).round).toBe(6);

    const blocked = budget.beforeCall({ turnId: 1, step: 17, toolName: 'SuperAgentRead' });
    expect(blocked.decision).toBe('block');
    expect(blocked.blockReason).toContain('Coordinator read/poll budget (6 rounds) exceeded');
  });
});

describe('bunny notify batch coalescing and engine verdict integration', () => {
  it('coalesces multiple due notify effects targeting the same coordinator session', async () => {
    const { engine, sessions, store, clock } = await startEngine({
      reviewReady: true,
      maxWorkers: 5,
    });

    const d1 = await engine.dispatch({
      title: 'Fix parser edge case',
      scope: 'packages/core',
      instruction: 'Fix parser and verify',
      actor: { source: 'operator', id: 'user-1' },
      sessionId: 'coord-session',
    });
    const d2 = await engine.dispatch({
      title: 'Speed up retriever',
      scope: 'packages/agent-core-v2',
      instruction: 'Benchmark and test',
      actor: { source: 'operator', id: 'user-1' },
      sessionId: 'coord-session',
    });
    expect(d1.status).toBe('dispatched');
    expect(d2.status).toBe('dispatched');
    const t1 = dispatchedTicketId(d1);
    const t2 = dispatchedTicketId(d2);

    await engine.drainEffects(clock.now());
    sessions.busy.add('coord-session');

    await engine.reportAssignment(t1, {
      state: 'ready',
      summary: 'Parser fix complete',
      evidence: [{ kind: 'command', ref: 'bun test args.test.ts', detail: '14 pass' }],
    });
    await engine.reportAssignment(t2, {
      state: 'ready',
      summary: 'Retriever optimized',
      evidence: [{ kind: 'file', ref: 'toolRetriever.ts#L66' }],
    });

    await engine.drainEffects(clock.now());
    expect(sessions.notifications).toHaveLength(0);

    clock.advance(60_000);
    sessions.busy.delete('coord-session');
    await engine.drainEffects(clock.now());

    expect(sessions.notifications).toHaveLength(1);
    const mergedText = requireText(sessions.notifications[0]?.text);
    expect(mergedText).toContain('Super Agent batch notice (2 updates):');
    expect(mergedText).toContain(t1);
    expect(mergedText).toContain(t2);
    expect(mergedText).toContain('[command] bun test args.test.ts: 14 pass');
    expect(mergedText).toContain('[file] toolRetriever.ts#L66');

    const remainingNotify = Object.values(store.current().effects).filter(
      (effect) => effect.kind === 'notify',
    );
    expect(remainingNotify).toHaveLength(0);

    const accepted = await engine.acceptTicket(t1, 'Reviewed diff and tests', {
      outcome: 'pass',
    });
    expect(accepted).toEqual({ accepted: true, ticketId: t1 });

    const ticket = requireTicket(store.current().tickets[t1]);
    expect(ticket.ended?.verdict?.outcome).toBe('pass');
    expect(ticket.ended?.verdict?.evidence).toEqual([
      { kind: 'command', ref: 'bun test args.test.ts', detail: '14 pass' },
    ]);
    const rendered = renderTicket(t1, { ticket, stage: ticketStage(ticket) });
    expect(rendered).toContain('verdict: pass (goal met, by coordinator, 1 evidence item(s))');
  });

  it('keeps single-ticket notify formatting unmodified and dedupes duplicate pending wakes', () => {
    const ticket = { id: 'T-1' } as Ticket;
    const anchor: Effect = {
      id: 'e-1',
      kind: 'notify',
      key: 'ticket:T-1',
      payload: { ticketId: 'T-1', sessionId: 'coord-1', text: 'Ticket T-1 ready' },
      attempts: 0,
      dueAt: 100,
    };
    const duplicate: Effect = {
      id: 'e-2',
      kind: 'notify',
      key: 'ticket:T-1-dup',
      payload: { ticketId: 'T-1', sessionId: 'coord-1', text: 'Ticket T-1 ready' },
      attempts: 0,
      dueAt: 110,
    };
    const single = collectNotifyBatchForSession(
      { 'e-1': anchor, 'e-2': duplicate },
      { 'T-1': ticket },
      anchor,
      200,
    );
    expect(single).toEqual({
      sessionId: 'coord-1',
      effectIds: ['e-1', 'e-2'],
      ticketIds: ['T-1'],
      text: 'Ticket T-1 ready',
    });
  });
});

function dispatchedTicketId(result: { readonly status: string; readonly ticketId?: string }): string {
  if (result.status !== 'dispatched' || result.ticketId === undefined) {
    throw new Error('expected dispatched ticket');
  }
  return result.ticketId;
}

function requireTicket(ticket: Ticket | undefined): Ticket {
  if (ticket === undefined) throw new Error('expected ticket');
  return ticket;
}

function requireText(text: string | undefined): string {
  if (text === undefined) throw new Error('expected text');
  return text;
}
