import { describe, expect, it } from 'bun:test';

import { makePolicy, makeTrigger, startEngine, type EngineHarness } from './fakes';

function ticketUpdatedAt(ticket: { readonly updatedAt: number } | undefined): number {
  return ticket?.updatedAt ?? -1;
}

function assertDispatched<T extends { readonly status: string }>(
  result: T,
): Extract<T, { readonly status: 'dispatched' }> {
  if (result.status !== 'dispatched') throw new Error('dispatch was refused');
  return result as Extract<T, { readonly status: 'dispatched' }>;
}

function assertDefined<T>(value: T | undefined, message: string): T {
  if (value === undefined) throw new Error(message);
  return value;
}

async function runningAssignment(): Promise<{
  readonly harness: EngineHarness;
  readonly ticketId: string;
  readonly assignmentId: string;
  readonly workerSessionId: string;
}> {
  const harness = await startEngine({ policy: makePolicy() });
  const ticketId = (await harness.engine.intake(makeTrigger())).ticketId as string;
  await harness.engine.drainEffects(harness.clock.now());
  const assignment = harness.engine.snapshot().tickets[ticketId]?.assignment;
  return {
    harness,
    ticketId,
    assignmentId: assignment?.id ?? '',
    workerSessionId: assignment?.workerSessionId ?? '',
  };
}

async function newerAssignment(
  harness: EngineHarness,
  ticketId: string,
  staleId: string,
): Promise<string> {
  await harness.engine.reportAssignment(ticketId, {
    state: 'ready',
    summary: 'PR #12 is open',
    pullRequest: { repo: 'acme/widgets', number: 12 },
  });
  const delivered = await harness.engine.intake(
    makeTrigger({ externalId: 'event-2', body: 'please also fix the lexer' }),
  );
  expect(delivered.outcome).toBe('delivered');
  await harness.engine.drainEffects(harness.clock.now());
  const current = harness.engine.snapshot().tickets[ticketId]?.assignment;
  expect(current?.id).not.toBe(staleId);
  expect(current?.state).toBe('running');
  return current?.id ?? '';
}

describe('superagent engine worker assignment capability', () => {
  it('records a report that carries the running assignment id', async () => {
    const { harness, ticketId, assignmentId } = await runningAssignment();

    const result = await harness.engine.reportAssignment(
      ticketId,
      { state: 'progress', summary: 'parser half fixed' },
      assignmentId,
    );

    expect(result.accepted).toBe(true);
    const ticket = harness.engine.snapshot().tickets[ticketId];
    expect(ticket?.latestReport?.summary).toBe('parser half fixed');
    expect(ticket?.assignment?.id).toBe(assignmentId);
    expect(ticket?.assignment?.state).toBe('running');
  });

  it('rejects a report that carries a stale assignment id', async () => {
    const { harness, ticketId, assignmentId } = await runningAssignment();
    const current = await newerAssignment(harness, ticketId, assignmentId);
    const before = harness.engine.snapshot().tickets[ticketId];

    const stale = await harness.engine.reportAssignment(
      ticketId,
      { state: 'progress', summary: 'late report' },
      assignmentId,
    );

    expect(stale).toEqual({ accepted: false, ticketId, reason: 'stale-assignment' });
    const ticket = harness.engine.snapshot().tickets[ticketId];
    expect(ticket?.latestReport).toBeUndefined();
    expect(ticket?.updatedAt).toBe(ticketUpdatedAt(before));
    expect(ticket?.assignment?.id).toBe(current);
    expect(ticket?.assignment?.state).toBe('running');
    expect(ticket?.ended).toBeUndefined();
  });

  it('applies the same check to the assignment id carried by the report input', async () => {
    const { harness, ticketId, assignmentId } = await runningAssignment();
    await newerAssignment(harness, ticketId, assignmentId);
    const before = harness.engine.snapshot().tickets[ticketId];

    const stale = await harness.engine.reportAssignment(ticketId, {
      state: 'progress',
      summary: 'late report',
      assignmentId,
    });

    expect(stale).toEqual({ accepted: false, ticketId, reason: 'stale-assignment' });
    const ticket = harness.engine.snapshot().tickets[ticketId];
    expect(ticket?.latestReport).toBeUndefined();
    expect(ticket?.updatedAt).toBe(ticketUpdatedAt(before));
  });

  it('rejects a reply and a handback from a stale assignment', async () => {
    const { harness, ticketId, assignmentId } = await runningAssignment();
    const current = await newerAssignment(harness, ticketId, assignmentId);

    await expect(
      harness.engine.replyTicket(ticketId, 'still here', 'acknowledgement', assignmentId),
    ).rejects.toThrow('assignment');
    await expect(
      harness.engine.closeTicket(
        ticketId,
        { outcome: 'dropped', reason: 'the request is outside the mandate' },
        assignmentId,
      ),
    ).rejects.toThrow('assignment');

    const ticket = harness.engine.snapshot().tickets[ticketId];
    expect(ticket?.ended).toBeUndefined();
    expect(ticket?.assignment?.id).toBe(current);
    expect(ticket?.assignment?.state).toBe('running');
  });

  it('accepts a reply and a handback from the current assignment', async () => {
    const { harness, ticketId, assignmentId } = await runningAssignment();

    expect(await harness.engine.replyTicket(ticketId, 'on it', 'acknowledgement', assignmentId)).toBe(
      true,
    );
    expect(
      await harness.engine.closeTicket(
        ticketId,
        { outcome: 'dropped', reason: 'the request is outside the mandate' },
        assignmentId,
      ),
    ).toBe(true);

    const ticket = harness.engine.snapshot().tickets[ticketId];
    expect(ticket?.ended?.outcome).toBe('dropped');
  });

  it('still accepts a report that carries no assignment id', async () => {
    const { harness, ticketId, assignmentId } = await runningAssignment();

    const result = await harness.engine.reportAssignment(ticketId, {
      state: 'progress',
      summary: 'legacy path',
    });

    expect(result.accepted).toBe(true);
    expect(harness.engine.snapshot().tickets[ticketId]?.assignment?.id).toBe(assignmentId);
  });
});

describe('superagent engine worker session capability', () => {
  it('accepts a report from the assignment worker session', async () => {
    const { harness, ticketId, assignmentId, workerSessionId } = await runningAssignment();

    const result = await harness.engine.reportAssignment(
      ticketId,
      { state: 'progress', summary: 'parser half fixed' },
      assignmentId,
      workerSessionId,
    );

    expect(result.accepted).toBe(true);
    expect(harness.engine.snapshot().tickets[ticketId]?.latestReport?.summary).toBe(
      'parser half fixed',
    );
  });

  it('rejects a report from another session that carries the valid assignment id', async () => {
    const { harness, ticketId, assignmentId, workerSessionId } = await runningAssignment();
    const before = harness.engine.snapshot().tickets[ticketId];

    const result = await harness.engine.reportAssignment(
      ticketId,
      { state: 'progress', summary: 'impersonation' },
      assignmentId,
      'worker-other',
    );

    expect(result).toEqual({ accepted: false, ticketId, reason: 'stale-assignment' });
    const ticket = harness.engine.snapshot().tickets[ticketId];
    expect(ticket?.latestReport).toBeUndefined();
    expect(ticket?.updatedAt).toBe(ticketUpdatedAt(before));
    expect(ticket?.assignment?.id).toBe(assignmentId);
    expect(ticket?.assignment?.workerSessionId).toBe(workerSessionId);
    expect(ticket?.assignment?.state).toBe('running');
  });

  it('applies the same check to the worker session id carried by the report input', async () => {
    const { harness, ticketId, assignmentId } = await runningAssignment();
    const before = harness.engine.snapshot().tickets[ticketId];

    const result = await harness.engine.reportAssignment(ticketId, {
      state: 'progress',
      summary: 'impersonation',
      workerSessionId: 'worker-other',
    });

    expect(result).toEqual({ accepted: false, ticketId, reason: 'stale-assignment' });
    expect(harness.engine.snapshot().tickets[ticketId]?.updatedAt).toBe(ticketUpdatedAt(before));
  });

  it('still rejects a stale assignment id when the caller names the worker session', async () => {
    const { harness, ticketId, assignmentId, workerSessionId } = await runningAssignment();
    const current = await newerAssignment(harness, ticketId, assignmentId);

    const result = await harness.engine.reportAssignment(
      ticketId,
      { state: 'progress', summary: 'late report' },
      assignmentId,
      workerSessionId,
    );

    expect(result).toEqual({ accepted: false, ticketId, reason: 'stale-assignment' });
    expect(harness.engine.snapshot().tickets[ticketId]?.assignment?.id).toBe(current);
  });

  it('rejects a reply and a handback from another session that carries the valid assignment id', async () => {
    const { harness, ticketId, assignmentId } = await runningAssignment();
    const before = harness.engine.snapshot().tickets[ticketId];

    await expect(
      harness.engine.replyTicket(
        ticketId,
        'still here',
        'acknowledgement',
        assignmentId,
        'worker-other',
      ),
    ).rejects.toThrow('worker session');
    await expect(
      harness.engine.closeTicket(
        ticketId,
        { outcome: 'dropped', reason: 'the request is outside the mandate' },
        assignmentId,
        'worker-other',
      ),
    ).rejects.toThrow('worker session');

    const ticket = harness.engine.snapshot().tickets[ticketId];
    expect(ticket?.ended).toBeUndefined();
    expect(ticket?.updatedAt).toBe(ticketUpdatedAt(before));
    expect(ticket?.assignment?.id).toBe(assignmentId);
    expect(ticket?.assignment?.state).toBe('running');
  });

  it('accepts a reply and a handback from the assignment worker session', async () => {
    const { harness, ticketId, assignmentId, workerSessionId } = await runningAssignment();

    expect(
      await harness.engine.replyTicket(
        ticketId,
        'on it',
        'acknowledgement',
        assignmentId,
        workerSessionId,
      ),
    ).toBe(true);
    expect(
      await harness.engine.closeTicket(
        ticketId,
        { outcome: 'dropped', reason: 'the request is outside the mandate' },
        assignmentId,
        workerSessionId,
      ),
    ).toBe(true);

    expect(harness.engine.snapshot().tickets[ticketId]?.ended?.outcome).toBe('dropped');
  });

  it('still accepts calls that omit the worker session id', async () => {
    const { harness, ticketId, assignmentId } = await runningAssignment();

    const result = await harness.engine.reportAssignment(
      ticketId,
      { state: 'progress', summary: 'legacy path' },
      assignmentId,
    );
    expect(result.accepted).toBe(true);
    expect(
      await harness.engine.replyTicket(ticketId, 'on it', 'acknowledgement', assignmentId),
    ).toBe(true);
  });
});

describe('superagent working state', () => {
  it('injects a matching entry into the worker assignment', async () => {
    const harness = await startEngine({ policy: makePolicy() });
    const entry = await harness.engine.rememberWorkingState({
      kind: 'constraint',
      scope: { kind: 'global' },
      text: 'Keep the public API stable.',
    });
    expect(entry).toBeDefined();

    const dispatched = assertDispatched(
      await harness.engine.dispatch({
        title: 'Fix the parser',
        scope: 'parser',
        instruction: 'fix it',
        actor: { source: 'operator', id: 'operator' },
        sessionId: 'coordinator',
      }),
    );
    void dispatched;
    await harness.engine.drainEffects(harness.clock.now());

    const launch = harness.sessions.submittedOf('launch')[0];
    expect(launch?.text).toContain('<working-state>');
    expect(launch?.text).toContain('Keep the public API stable.');
  });

  it('supersedes, expires and closes entries', async () => {
    const harness = await startEngine({ policy: makePolicy() });
    const first = assertDefined(
      await harness.engine.rememberWorkingState({
        kind: 'constraint',
        scope: { kind: 'global' },
        text: 'Use the old API.',
      }),
      'first entry was not recorded',
    );
    const second = assertDefined(
      await harness.engine.rememberWorkingState({
        kind: 'correction',
        scope: { kind: 'global' },
        text: 'Use the new API.',
        replaces: first.id,
      }),
      'second entry was not recorded',
    );

    expect(harness.engine.snapshot().workingState[first.id]?.status).toBe('superseded');
    expect(harness.engine.workingState().map((entry) => entry.id)).toEqual([second.id]);

    const expiring = assertDefined(
      await harness.engine.rememberWorkingState({
        kind: 'open_question',
        scope: { kind: 'global' },
        text: 'Which branch?',
        expiresAt: harness.clock.now() + 1_000,
      }),
      'expiring entry was not recorded',
    );
    void expiring;
    expect(harness.engine.workingState()).toHaveLength(2);
    harness.clock.advance(2_000);
    expect(harness.engine.workingState()).toHaveLength(1);

    expect(await harness.engine.closeWorkingState(second.id)).toBe(true);
    expect(harness.engine.workingState()).toHaveLength(0);
    expect(harness.engine.snapshot().workingState[second.id]?.status).toBe('closed');
  });
});

describe('superagent worker slots', () => {
  it('releases a slot while the ticket waits', async () => {
    const harness = await startEngine({ policy: makePolicy(), maxWorkers: 1 });
    const first = assertDispatched(
      await harness.engine.dispatch({
        title: 'First',
        scope: 'first',
        instruction: 'do the first',
        actor: { source: 'operator', id: 'operator' },
        sessionId: 'coordinator',
      }),
    );
    const second = assertDispatched(
      await harness.engine.dispatch({
        title: 'Second',
        scope: 'second',
        instruction: 'do the second',
        actor: { source: 'operator', id: 'operator' },
        sessionId: 'coordinator',
      }),
    );
    void second;

    await harness.engine.drainEffects(harness.clock.now());
    expect(harness.sessions.submittedOf('launch')).toHaveLength(1);

    await harness.engine.reportAssignment(first.ticketId, {
      state: 'waiting',
      summary: 'waiting for CI',
    });
    harness.clock.advance(5_000);
    await harness.engine.drainEffects(harness.clock.now());

    expect(harness.sessions.submittedOf('launch')).toHaveLength(2);
  });
});
