import type { IDisposable, Scope } from '@moonshot-ai/agent-core-v2';
import { ISessionManager } from '@moonshot-ai/agent-core-v2/app/sessionManager/sessionManager';

export function registerBrowserDialogCleanup(core: Scope, forgetSession: (sessionId: string) => void): IDisposable {
  const sessions = core.accessor.get(ISessionManager);
  return sessions.onWillDeleteSession?.(({ sessionId }) => forgetSession(sessionId)) ?? { dispose: () => {} };
}
