import { describe, expect, it } from 'bun:test';

import { makePolicy, makeTrigger, startEngine, type EngineHarness } from './fakes';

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
    expect(ticket?.updatedAt).toBe(before?.updatedAt ?? -1);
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
    expect(ticket?.updatedAt).toBe(before?.updatedAt ?? -1);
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
    expect(ticket?.updatedAt).toBe(before?.updatedAt ?? -1);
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
    expect(harness.engine.snapshot().tickets[ticketId]?.updatedAt).toBe(before?.updatedAt ?? -1);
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
    expect(ticket?.updatedAt).toBe(before?.updatedAt ?? -1);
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
