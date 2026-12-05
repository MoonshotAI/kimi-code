import { describe, expect, it } from 'bun:test';

import { RequestMetadataTracker, requestMetadataHeaders } from '#/agent/loop/requestMetadata';
import type { IAgentScopeContext } from '#/agent/scopeContext/scopeContext';
import type { IEventDispatcher } from '#/state/eventDispatcher';

function trackerFor(sessionMode: 'interactive' | 'non_interactive'): RequestMetadataTracker {
  const dispatcher = { restorePhase: 'new', attach: () => {} } as unknown as IEventDispatcher;
  const scopeContext = { agentId: 'main' } as unknown as IAgentScopeContext;
  return new RequestMetadataTracker(scopeContext, dispatcher, sessionMode);
}

describe('request metadata session mode', () => {
  for (const sessionMode of ['interactive', 'non_interactive'] as const) {
    it(`reports session_mode=${sessionMode}`, () => {
      const metadata = trackerFor(sessionMode).resolve(undefined);

      expect(metadata.sessionMode).toBe(sessionMode);
      const header = requestMetadataHeaders(metadata)['X-Msh-Client-Metadata'] ?? '';
      expect(JSON.parse(header).session_mode).toBe(sessionMode);
    });
  }
});
