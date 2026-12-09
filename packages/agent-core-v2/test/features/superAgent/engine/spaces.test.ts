import { describe, expect, it } from 'bun:test';

import { makePolicy, startEngine } from './fakes';

const ACTOR = { source: 'operator', id: 'operator' } as const;

function submitText(submit: { readonly text?: string } | undefined): string {
  return submit?.text ?? '';
}

function assertCreated<T extends { readonly status: string }>(
  result: T,
): Extract<T, { readonly status: 'created' }> {
  expect(result.status).toBe('created');
  if (result.status !== 'created') throw new Error('expected a created space');
  return result as Extract<T, { readonly status: 'created' }>;
}

function assertUpdated<T extends { readonly status: string }>(
  result: T,
): Extract<T, { readonly status: 'updated' }> {
  expect(result.status).toBe('updated');
  if (result.status !== 'updated') throw new Error('expected an updated space');
  return result as Extract<T, { readonly status: 'updated' }>;
}

function assertDispatched<T extends { readonly status: string }>(
  result: T,
): Extract<T, { readonly status: 'dispatched' }> {
  expect(result.status).toBe('dispatched');
  if (result.status !== 'dispatched') throw new Error('expected a dispatched ticket');
  return result as Extract<T, { readonly status: 'dispatched' }>;
}

function request(space?: string) {
  return {
    title: 'Survey the parser',
    scope: 'parser',
    instruction: 'read the parser and list the gaps',
    actor: ACTOR,
    ...(space === undefined ? {} : { space }),
  };
}

describe('superagent spaces', () => {
  it('creates, lists, gets and updates a space', async () => {
    const harness = await startEngine({ policy: makePolicy() });

    const created = assertCreated(
      await harness.engine.createSpace({
        name: 'Research',
        goal: 'map the parser',
        projects: ['packages/parser'],
        context: 'use the RFCs in docs/',
      }),
    );
    expect(created.space).toMatchObject({
      name: 'Research',
      goal: 'map the parser',
      projects: ['packages/parser'],
      context: 'use the RFCs in docs/',
    });
    expect(harness.engine.spaces()).toEqual([
      { space: created.space, counts: { open: 0, ended: 0 } },
    ]);
    expect(harness.engine.space(created.space.id)?.space.name).toBe('Research');

    const updated = assertUpdated(
      await harness.engine.updateSpace(created.space.id, {
        name: 'Parser research',
        goal: '',
      }),
    );
    expect(updated.space.name).toBe('Parser research');
    expect(updated.space.goal).toBeUndefined();
    expect(updated.space.context).toBe('use the RFCs in docs/');
  });

  it('refuses duplicate names and invalid updates', async () => {
    const harness = await startEngine({ policy: makePolicy() });
    const created = assertCreated(await harness.engine.createSpace({ name: 'Research' }));

    expect(await harness.engine.createSpace({ name: 'research' })).toEqual({
      status: 'refused',
      reason: 'duplicate',
    });
    expect(await harness.engine.createSpace({ name: '   ' })).toEqual({
      status: 'refused',
      reason: 'invalid',
    });
    expect(await harness.engine.updateSpace(created.space.id, {})).toEqual({
      status: 'refused',
      reason: 'invalid',
    });
    const other = assertCreated(await harness.engine.createSpace({ name: 'Other' }));
    expect(await harness.engine.updateSpace(other.space.id, { name: 'research' })).toEqual({
      status: 'refused',
      reason: 'duplicate',
    });
    expect(await harness.engine.updateSpace('space_missing', { name: 'Other' })).toEqual({
      status: 'refused',
      reason: 'unknown',
    });
  });

  it('dispatches a ticket into a space by name and injects its context', async () => {
    const harness = await startEngine({ policy: makePolicy() });
    const created = assertCreated(
      await harness.engine.createSpace({
        name: 'Research',
        goal: 'map the parser',
        context: 'use the RFCs in docs/',
      }),
    );

    const result = assertDispatched(await harness.engine.dispatch(request('Research')));
    expect(harness.engine.snapshot().tickets[result.ticketId]?.spaceId).toBe(created.space.id);
    expect(harness.engine.space(created.space.id)?.counts.open).toBe(1);

    await harness.engine.drainEffects(harness.clock.now());
    const text = submitText(harness.sessions.submits[0]);
    expect(text).toContain('space: Research');
    expect(text).toContain('space goal: map the parser');
    expect(text).toContain('space context: use the RFCs in docs/');
  });

  it('refuses a dispatch into an unknown space without creating a ticket', async () => {
    const harness = await startEngine({ policy: makePolicy() });

    const result = await harness.engine.dispatch(request('missing'));

    expect(result).toEqual({ status: 'refused', reason: 'unknown-space' });
    expect(harness.engine.snapshot().tickets).toEqual({});
  });

  it('guards the space context with a revision and uses the latest context', async () => {
    const harness = await startEngine({ policy: makePolicy() });
    const created = assertCreated(
      await harness.engine.createSpace({ name: 'Research', context: 'v1' }),
    );

    expect(harness.engine.spaceContext(created.space.id)).toEqual({
      status: 'read',
      context: 'v1',
      revision: 'c1',
    });
    expect(await harness.engine.writeSpaceContext(created.space.id, 'v2', 'c0')).toEqual({
      status: 'refused',
      reason: 'revision',
    });
    expect(await harness.engine.writeSpaceContext(created.space.id, 'v2', 'c1')).toEqual({
      status: 'written',
      context: 'v2',
      revision: 'c2',
    });

    const result = await harness.engine.dispatch(request('Research'));
    expect(result.status).toBe('dispatched');
    await harness.engine.drainEffects(harness.clock.now());
    expect(submitText(harness.sessions.submits[0])).toContain('space context: v2');
  });

  it('uses the updated context when a blocked ticket resumes', async () => {
    const harness = await startEngine({ policy: makePolicy() });
    const created = assertCreated(
      await harness.engine.createSpace({ name: 'Research', context: 'v1' }),
    );
    const dispatched = assertDispatched(await harness.engine.dispatch(request('Research')));
    await harness.engine.drainEffects(harness.clock.now());

    await harness.engine.reportAssignment(dispatched.ticketId, {
      state: 'blocked',
      summary: 'need the format decision',
      question: 'which format?',
    });
    await harness.engine.writeSpaceContext(created.space.id, 'v2', 'c1');
    expect(await harness.engine.answerAttention(dispatched.ticketId, 'use v2')).toBe(true);

    await harness.engine.drainEffects(harness.clock.now());

    expect(submitText(harness.sessions.submits.at(-1))).toContain('space context: v2');
  });

  it('injects a space-scoped working state only into that space', async () => {
    const harness = await startEngine({ policy: makePolicy() });
    const created = assertCreated(await harness.engine.createSpace({ name: 'Research' }));
    const entry = await harness.engine.rememberWorkingState({
      kind: 'constraint',
      scope: { kind: 'space', spaceId: created.space.id },
      text: 'use tabs in the parser',
    });
    expect(entry).toBeDefined();

    const inside = assertDispatched(
      await harness.engine.dispatch({ ...request('Research'), title: 'Inside' }),
    );
    const outside = assertDispatched(await harness.engine.dispatch({ ...request(), title: 'Outside' }));

    await harness.engine.drainEffects(harness.clock.now());

    const insideText = submitText(
      harness.sessions.submits.find((submit) => submit.origin.ticketId === inside.ticketId),
    );
    const outsideText = submitText(
      harness.sessions.submits.find((submit) => submit.origin.ticketId === outside.ticketId),
    );
    expect(insideText).toContain('use tabs in the parser');
    expect(outsideText).not.toContain('use tabs in the parser');
  });
});
