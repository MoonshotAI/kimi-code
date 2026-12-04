import { describe, expect, it } from 'bun:test';

import { sessionWorkChangedEventSchema } from '../src/protocol/events-zod';

const base = { type: 'event.session.work_changed', busy: false };

describe('event.session.work_changed external owner', () => {
  it('accepts a lock owner with display name and pid', () => {
    const parsed = sessionWorkChangedEventSchema.safeParse({
      ...base,
      external_owner: { client_identity: 'kimi_code_cli', client_display_name: 'Kimi Code CLI', pid: 42 },
    });
    expect(parsed.success).toBe(true);
    if (parsed.success) {
      expect(parsed.data.external_owner).toEqual({
        client_identity: 'kimi_code_cli',
        client_display_name: 'Kimi Code CLI',
        pid: 42,
      });
    }
  });

  it('accepts an explicit release', () => {
    expect(
      sessionWorkChangedEventSchema.safeParse({ ...base, external_owner: null }).success,
    ).toBe(true);
  });

  it('accepts a work change that says nothing about the owner', () => {
    expect(sessionWorkChangedEventSchema.safeParse(base).success).toBe(true);
  });

  it('rejects a malformed owner', () => {
    expect(
      sessionWorkChangedEventSchema.safeParse({
        ...base,
        external_owner: { client_identity: 'kimi_code_cli', pid: '42' },
      }).success,
    ).toBe(false);
  });
});
