import type { IAgentScopeHandle, ISessionScopeHandle } from '#/_base/di/scope';
import type { AgentContext } from '#/agent/agentContext/agentContext';

import { type CreateAgentOptions, IAgentLifecycleService, MAIN_AGENT_ID } from './agentLifecycle';

export async function ensureMainAgent(
  session: ISessionScopeHandle,
  opts?: Omit<CreateAgentOptions, 'agentId'>,
): Promise<AgentContext> {
  return session.accessor.get(IAgentLifecycleService).create({
    ...opts,
    agentId: MAIN_AGENT_ID,
    waitForClosing: true,
  });
}

export async function ensureMainAgentHandle(
  session: ISessionScopeHandle,
  opts?: Omit<CreateAgentOptions, 'agentId'>,
): Promise<IAgentScopeHandle | undefined> {
  const context = await ensureMainAgent(session, opts);
  return session.accessor.get(IAgentLifecycleService).handleOf(context.agentId);
}
