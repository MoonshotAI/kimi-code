import { join } from 'pathe';
import { describe, expect, it } from 'vitest';

import { isWireJournalPath } from '#/wire/record';

describe('isWireJournalPath', () => {
  const sessionsDir = '/home/user/.kimi-code/sessions';

  it('recognizes agent event logs under the sessions directory', () => {
    expect(isWireJournalPath(join(sessionsDir, 'ws/session/agents/main/wire.jsonl'), sessionsDir)).toBe(true);
    expect(isWireJournalPath(join(sessionsDir, 'ws/session/agents/sub-1/wire.jsonl'), sessionsDir)).toBe(true);
  });

  it('rejects other files and paths outside the sessions directory', () => {
    expect(isWireJournalPath(join(sessionsDir, 'ws/session/agents/main/notes.jsonl'), sessionsDir)).toBe(false);
    expect(isWireJournalPath('/home/user/.kimi-code/blobs/wire.jsonl', sessionsDir)).toBe(false);
    expect(isWireJournalPath('/elsewhere/sessions/x/wire.jsonl', sessionsDir)).toBe(false);
    expect(isWireJournalPath('/home/user/.kimi-code/sessions-evil/x/wire.jsonl', sessionsDir)).toBe(false);
  });
});
