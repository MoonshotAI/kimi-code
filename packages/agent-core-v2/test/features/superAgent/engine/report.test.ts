import { describe, expect, it } from 'bun:test';

import { SOURCE, makePolicy, makeTrigger, startEngine } from './fakes';

function assertAccepted<T extends { readonly accepted: boolean }>(
  result: T,
): Extract<T, { readonly accepted: true }> {
  expect(result.accepted).toBe(true);
  if (!result.accepted) throw new Error('expected report to be accepted');
  return result as Extract<T, { readonly accepted: true }>;
}

function assertRejected<T extends { readonly accepted: boolean }>(
  result: T,
): Extract<T, { readonly accepted: false }> {
  expect(result.accepted).toBe(false);
  if (result.accepted) throw new Error('expected report to be rejected');
  return result as Extract<T, { readonly accepted: false }>;
}

describe('superagent engine worker reports', () => {
  it('moves a ready report into review and ends the ticket when the PR closes', async () => {
    const harness = await startEngine({ policy: makePolicy() });
    const ticketId = (await harness.engine.intake(makeTrigger())).ticketId as string;
    await harness.engine.drainEffects(harness.clock.now());

    const progress = assertAccepted(
      await harness.engine.reportAssignment(ticketId, {
        state: 'progress',
        summary: 'parser half fixed',
      }),
    );
    expect(progress.stage).toEqual({ stage: 'working' });
    expect(harness.engine.snapshot().tickets[ticketId]?.assignment?.state).toBe('running');

    const ready = assertAccepted(
      await harness.engine.reportAssignment(ticketId, {
        state: 'ready',
        summary: 'PR #12 is open',
        pullRequest: { repo: 'acme/widgets', number: 12 },
      }),
    );
    expect(ready.stage).toEqual({ stage: 'person', action: 'review' });

    const review = harness.engine.ticketView(ticketId);
    expect(review?.ticket.assignment?.state).toBe('ended');
    expect(review?.ticket.latestReport?.state).toBe('ready');
    expect(review?.stage).toEqual({ stage: 'person', action: 'review' });
    const replies = Object.values(harness.engine.snapshot().effects).filter(
      (effect) => effect.kind === 'reply',
    );
    expect(replies).toHaveLength(1);
    expect(replies[0]?.payload['text']).toContain('PR #12 is open');

    const closed = await harness.engine.closeTicket(ticketId, {
      outcome: 'merged',
      reason: 'PR #12 merged',
    });
    expect(closed).toBe(true);
    const ended = harness.engine.ticketView(ticketId);
    expect(ended?.stage).toEqual({ stage: 'ended' });
    expect(ended?.ticket.ended).toEqual({
      at: harness.clock.now(),
      outcome: 'merged',
      reason: 'PR #12 merged',
    });
    expect(ended?.ticket.assignment?.state).toBe('ended');
  });

  it('completes a ready report without a pull request when review is not required', async () => {
    const harness = await startEngine({ policy: makePolicy() });
    const ticketId = (await harness.engine.intake(makeTrigger())).ticketId as string;
    await harness.engine.drainEffects(harness.clock.now());

    const ready = assertAccepted(
      await harness.engine.reportAssignment(ticketId, {
        state: 'ready',
        summary: 'docs typo fixed',
      }),
    );

    expect(ready.stage).toEqual({ stage: 'ended' });
    const ended = harness.engine.snapshot().tickets[ticketId];
    expect(ended?.ended).toEqual({
      at: harness.clock.now(),
      outcome: 'completed',
      reason: 'docs typo fixed',
    });
  });

  it('keeps a ready report open for review and completes it on acceptance', async () => {
    const harness = await startEngine({ policy: makePolicy(), reviewReady: true });
    const ticketId = (await harness.engine.intake(makeTrigger())).ticketId as string;
    await harness.engine.drainEffects(harness.clock.now());

    const ready = assertAccepted(
      await harness.engine.reportAssignment(ticketId, {
        state: 'ready',
        summary: 'docs typo fixed',
      }),
    );

    expect(ready.stage).toEqual({ stage: 'person', action: 'review' });
    const pending = harness.engine.ticketView(ticketId);
    expect(pending?.stage).toEqual({ stage: 'person', action: 'review' });
    expect(pending?.ticket.ended).toBeUndefined();
    expect(pending?.ticket.assignment?.state).toBe('ended');

    const accepted = await harness.engine.acceptTicket(ticketId, 'reviewed the diff');

    expect(accepted).toEqual({ accepted: true, ticketId });
    const ended = harness.engine.ticketView(ticketId);
    expect(ended?.stage).toEqual({ stage: 'ended' });
    expect(ended?.ticket.ended).toEqual({
      at: harness.clock.now(),
      outcome: 'completed',
      reason: 'reviewed the diff',
    });
  });

  it('refuses acceptance before a ready report and after the ticket ended', async () => {
    const harness = await startEngine({ policy: makePolicy(), reviewReady: true });
    const ticketId = (await harness.engine.intake(makeTrigger())).ticketId as string;
    await harness.engine.drainEffects(harness.clock.now());

    const early = await harness.engine.acceptTicket(ticketId);
    expect(early).toEqual({ accepted: false, ticketId, reason: 'not-ready' });

    await harness.engine.reportAssignment(ticketId, { state: 'ready', summary: 'done' });
    const accepted = await harness.engine.acceptTicket(ticketId);
    expect(accepted).toEqual({ accepted: true, ticketId });
    expect(harness.engine.snapshot().tickets[ticketId]?.ended?.reason).toBe('done');

    const again = await harness.engine.acceptTicket(ticketId);
    expect(again).toEqual({ accepted: false, ticketId, reason: 'ended' });
    const unknown = await harness.engine.acceptTicket('ticket_missing');
    expect(unknown).toEqual({
      accepted: false,
      ticketId: 'ticket_missing',
      reason: 'unknown-ticket',
    });
  });

  it('refuses acceptance while the ticket follows a pull request', async () => {
    const harness = await startEngine({ policy: makePolicy(), reviewReady: true });
    const ticketId = (await harness.engine.intake(makeTrigger())).ticketId as string;
    await harness.engine.drainEffects(harness.clock.now());
    await harness.engine.reportAssignment(ticketId, {
      state: 'ready',
      summary: 'PR #12 is open',
      pullRequest: { repo: 'acme/widgets', number: 12 },
    });

    const refused = await harness.engine.acceptTicket(ticketId);

    expect(refused).toEqual({ accepted: false, ticketId, reason: 'pull-request' });
    expect(harness.engine.ticketView(ticketId)?.ticket.ended).toBeUndefined();
  });

  it('marks a waiting report as idle without ending the assignment', async () => {
    const harness = await startEngine({ policy: makePolicy() });
    const ticketId = (await harness.engine.intake(makeTrigger())).ticketId as string;
    await harness.engine.drainEffects(harness.clock.now());

    const waiting = assertAccepted(
      await harness.engine.reportAssignment(ticketId, {
        state: 'waiting',
        summary: 'CI is still running',
      }),
    );

    expect(waiting.stage).toEqual({ stage: 'idle' });
    expect(harness.engine.snapshot().tickets[ticketId]?.assignment?.state).toBe('running');
  });

  it('rejects a report when no assignment is running', async () => {
    const harness = await startEngine({ policy: makePolicy() });
    const ticketId = (await harness.engine.intake(makeTrigger())).ticketId as string;

    const result = assertRejected(
      await harness.engine.reportAssignment(ticketId, {
        state: 'progress',
        summary: 'not started yet',
      }),
    );

    expect(result.reason).toBe('no-running-assignment');
  });

  it('ends a ticket as dropped when the worker drops it', async () => {
    const harness = await startEngine({ policy: makePolicy() });
    const ticketId = (await harness.engine.intake(makeTrigger())).ticketId as string;
    await harness.engine.drainEffects(harness.clock.now());

    const dropped = await harness.engine.reportAssignment(ticketId, {
      state: 'dropped',
      summary: 'out of scope for this repository',
    });

    expect(dropped.accepted).toBe(true);
    const view = harness.engine.ticketView(ticketId);
    expect(view?.stage).toEqual({ stage: 'ended' });
    expect(view?.ticket.ended?.outcome).toBe('dropped');
  });

  it('binds a ready report to the pull request thread and persists the reference', async () => {
    const harness = await startEngine({ policy: makePolicy() });
    const ticketId = (await harness.engine.intake(makeTrigger())).ticketId as string;
    await harness.engine.drainEffects(harness.clock.now());

    const ready = await harness.engine.reportAssignment(ticketId, {
      state: 'ready',
      summary: 'branch agent/parser, PR #7 is open',
      pullRequest: { repo: 'acme/widgets', number: 7 },
    });

    expect(ready.accepted).toBe(true);
    const ticket = harness.engine.snapshot().tickets[ticketId];
    expect(ticket?.subscriptions).toEqual(['issue#1', 'acme/widgets#7']);
    expect(ticket?.pullRequest).toEqual({ repo: 'acme/widgets', number: 7 });
    expect(ticket?.latestReport?.pullRequest).toEqual({ repo: 'acme/widgets', number: 7 });

    await harness.engine.pollSource(SOURCE);
    expect(harness.sources.polls.at(-1)?.threads).toContain('acme/widgets#7');
  });

  it('accepts a pull request URL or a bare number resolved against the source repository', async () => {
    const harness = await startEngine({
      policy: makePolicy(),
      definitions: [
        {
          id: SOURCE,
          kind: 'local-inbox',
          config: { dir: '/tmp/superagent-inbox', repo: 'acme/widgets' },
        },
      ],
    });
    const firstId = (await harness.engine.intake(makeTrigger())).ticketId as string;
    const secondId = (await harness.engine.intake(
      makeTrigger({ externalId: 'event-2', threadKey: 'issue#2', body: 'fix the lexer' }),
    )).ticketId as string;
    await harness.engine.drainEffects(harness.clock.now());

    await harness.engine.reportAssignment(firstId, {
      state: 'ready',
      summary: 'PR #8 is open',
      pullRequest: 'https://github.com/acme/widgets/pull/8',
    });
    await harness.engine.reportAssignment(secondId, {
      state: 'ready',
      summary: 'PR #9 is open',
      pullRequest: { number: 9 },
    });

    expect(harness.engine.snapshot().tickets[firstId]?.pullRequest).toEqual({
      repo: 'acme/widgets',
      number: 8,
    });
    expect(harness.engine.snapshot().tickets[secondId]?.pullRequest).toEqual({
      repo: 'acme/widgets',
      number: 9,
    });
  });

  it('rejects an invalid pull request reference without recording the report', async () => {
    const harness = await startEngine({ policy: makePolicy() });
    const ticketId = (await harness.engine.intake(makeTrigger())).ticketId as string;
    await harness.engine.drainEffects(harness.clock.now());

    await expect(
      harness.engine.reportAssignment(ticketId, {
        state: 'ready',
        summary: 'PR is open',
        pullRequest: 'not a pull request',
      }),
    ).rejects.toThrow('pull request');

    const ticket = harness.engine.snapshot().tickets[ticketId];
    expect(ticket?.latestReport).toBeUndefined();
    expect(ticket?.pullRequest).toBeUndefined();
    expect(ticket?.subscriptions).toEqual(['issue#1']);
    expect(ticket?.assignment?.state).toBe('running');
  });

  it('binds the pull request carried by a progress report', async () => {
    const harness = await startEngine({ policy: makePolicy() });
    const ticketId = (await harness.engine.intake(makeTrigger())).ticketId as string;
    await harness.engine.drainEffects(harness.clock.now());

    await harness.engine.reportAssignment(ticketId, {
      state: 'progress',
      summary: 'PR #7 is taking shape',
      pullRequest: { repo: 'acme/widgets', number: 7 },
    });

    const ticket = harness.engine.snapshot().tickets[ticketId];
    expect(ticket?.pullRequest).toEqual({ repo: 'acme/widgets', number: 7 });
    expect(ticket?.subscriptions).toEqual(['issue#1', 'acme/widgets#7']);
    expect(ticket?.latestReport?.pullRequest).toEqual({ repo: 'acme/widgets', number: 7 });
  });

  it('applies a merge observed while the worker runs to the later ready report', async () => {
    const harness = await startEngine({ policy: makePolicy() });
    const ticketId = (await harness.engine.intake(makeTrigger())).ticketId as string;
    await harness.engine.drainEffects(harness.clock.now());
    await harness.engine.reportAssignment(ticketId, {
      state: 'progress',
      summary: 'PR #7 is open',
      pullRequest: { repo: 'acme/widgets', number: 7 },
    });

    harness.sources.results.push({
      triggers: [],
      cursor: {},
      issues: [],
      polledAt: harness.clock.now(),
      pullRequests: [
        { threadKey: 'acme/widgets#7', state: 'merged', reason: 'merged by a maintainer' },
      ],
    });
    await harness.engine.pollSource(SOURCE);

    const working = harness.engine.snapshot();
    expect(working.tickets[ticketId]?.ended).toBeUndefined();
    expect(working.pullRequestOutcomes[ticketId]?.state).toBe('merged');
    expect(working.pullRequestOutcomes[ticketId]?.pullRequest).toEqual({
      repo: 'acme/widgets',
      number: 7,
    });
    expect(working.tickets[ticketId]?.assignment?.state).toBe('running');

    const ready = assertAccepted(
      await harness.engine.reportAssignment(ticketId, {
        state: 'ready',
        summary: 'PR #7 is ready',
        pullRequest: { repo: 'acme/widgets', number: 7 },
      }),
    );

    expect(ready.stage).toEqual({ stage: 'ended' });
    const ended = harness.engine.snapshot().tickets[ticketId];
    expect(ended?.ended?.outcome).toBe('merged');
    expect(ended?.ended?.reason).toBe('merged by a maintainer');
    expect(harness.engine.snapshot().pullRequestOutcomes[ticketId]).toBeUndefined();
  });

  it('applies a merge to a ready report that omits the known pull request', async () => {
    const harness = await startEngine({ policy: makePolicy() });
    const ticketId = (await harness.engine.intake(makeTrigger())).ticketId as string;
    await harness.engine.drainEffects(harness.clock.now());
    await harness.engine.reportAssignment(ticketId, {
      state: 'progress',
      summary: 'PR #7 is open',
      pullRequest: { repo: 'acme/widgets', number: 7 },
    });

    harness.sources.results.push({
      triggers: [],
      cursor: {},
      issues: [],
      polledAt: harness.clock.now(),
      pullRequests: [{ threadKey: 'acme/widgets#7', state: 'merged' }],
    });
    await harness.engine.pollSource(SOURCE);

    const ready = assertAccepted(
      await harness.engine.reportAssignment(ticketId, {
        state: 'ready',
        summary: 'all checks are green',
      }),
    );

    expect(ready.stage).toEqual({ stage: 'ended' });
    const ended = harness.engine.snapshot().tickets[ticketId];
    expect(ended?.ended?.outcome).toBe('merged');
    expect(ended?.ended?.reason).toContain('acme/widgets#7');
  });
});
