import type { IAgentScopeHandle, ISessionScopeHandle } from '#/_base/di/scope';
import { MAIN_AGENT_ID } from '#/session/agentLifecycle/agentLifecycle';
import { ensureMainAgentHandle } from '#/session/agentLifecycle/mainAgent';

export { MAIN_AGENT_ID };

export async function ensureMainAgent(session: ISessionScopeHandle): Promise<IAgentScopeHandle> {
  const handle = await ensureMainAgentHandle(session);
  if (handle === undefined) {
    throw new Error('Main agent was not found');
  }
  return handle;
}
