import { describe, expect, it } from 'bun:test';

import {
  SESSION_HEADER,
  hasSessionHeader,
  sessionHeaderEntries,
} from '#/provider-catalog/session-header';

describe('provider session header', () => {
  it('sends the session id when no header is configured', () => {
    expect(sessionHeaderEntries(undefined, 'ses_1')).toEqual({ [SESSION_HEADER]: 'ses_1' });
    expect(sessionHeaderEntries({ 'X-Other': 'v' }, 'ses_1')).toEqual({
      [SESSION_HEADER]: 'ses_1',
    });
  });

  it('keeps a configured header', () => {
    expect(hasSessionHeader({ 'X-Opencode-Session': 'ses_configured' })).toBe(true);
    expect(sessionHeaderEntries({ 'X-Opencode-Session': 'ses_configured' }, 'ses_1')).toEqual({});
  });

  it('replaces a blank configured header', () => {
    expect(sessionHeaderEntries({ [SESSION_HEADER]: '  ' }, 'ses_1')).toEqual({
      [SESSION_HEADER]: 'ses_1',
    });
  });

  it('falls back to a generated id when the session id is missing', () => {
    const entries = sessionHeaderEntries({}, undefined);
    expect(entries[SESSION_HEADER]).toMatch(/^ses_[0-9a-f]{32}$/);
  });

  it('falls back to a generated id when the session id is blank', () => {
    const entries = sessionHeaderEntries({}, '   ');
    expect(entries[SESSION_HEADER]).toMatch(/^ses_[0-9a-f]{32}$/);
  });
});
