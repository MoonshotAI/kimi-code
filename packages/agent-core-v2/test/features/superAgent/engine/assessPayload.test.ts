import { describe, expect, it } from 'bun:test';

import type { Effect } from '#/features/superAgent/core/model';
import { assessPayloadOf } from '#/features/superAgent/engine/support';

function effect(payload: Readonly<Record<string, unknown>>): Effect {
  return { id: 'effect_1', kind: 'assess', key: 'thread:inbox:1', payload, attempts: 0, dueAt: 0 };
}

const TRIGGER = {
  id: 'inbox:1',
  source: 'inbox',
  externalId: '1',
  threadKey: 'inbox:1',
  actor: { source: 'inbox', id: 'alice' },
  human: true,
  addressed: 'direct',
  body: 'fix it',
  receivedAt: 1,
};

const PAYLOAD: Readonly<Record<string, unknown>> = {
  evaluationId: 'evaluation_1',
  threadKey: 'inbox:1',
  strength: 'explicit',
  triggers: [TRIGGER],
  scope: { listened: true, observed: true },
  basis: { via: 'addressed' },
};

describe('assessPayloadOf', () => {
  it('returns the payload of a well-formed assess effect', () => {
    const payload = assessPayloadOf(effect(PAYLOAD));
    expect(payload?.evaluationId).toBe('evaluation_1');
    expect(payload?.triggers).toHaveLength(1);
  });

  it('rejects a trigger that is not a trigger', () => {
    expect(assessPayloadOf(effect({ ...PAYLOAD, triggers: [{ id: 'x' }] }))).toBeUndefined();
    expect(
      assessPayloadOf(effect({ ...PAYLOAD, triggers: [{ ...TRIGGER, actor: 'alice' }] })),
    ).toBeUndefined();
  });

  it('rejects a scope or basis that is not one', () => {
    expect(assessPayloadOf(effect({ ...PAYLOAD, scope: { listened: 'yes' } }))).toBeUndefined();
    expect(assessPayloadOf(effect({ ...PAYLOAD, basis: { via: 'unknown' } }))).toBeUndefined();
  });
});
