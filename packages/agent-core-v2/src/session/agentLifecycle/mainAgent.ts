import type { IAgentScopeHandle, ISessionScopeHandle } from '#/_base/di/scope';
import type { AgentContext } from '#/agent/agentContext/agentContext';
import { IAgentChangeNotifierService, type SubagentChangesInput } from '#/agent/changeNotifier/changeNotifier';

import { type CreateAgentOptions, IAgentLifecycleService, MAIN_AGENT_ID } from './agentLifecycle';

export async function ensureMainAgentCreated(
  session: ISessionScopeHandle,
  opts?: Omit<CreateAgentOptions, 'agentId'>,
): Promise<AgentContext> {
  return session.accessor.get(IAgentLifecycleService).create({
    ...opts,
    agentId: MAIN_AGENT_ID,
  });
}

export async function ensureMainAgent(
  session: ISessionScopeHandle,
  opts?: Omit<CreateAgentOptions, 'agentId'>,
): Promise<AgentContext> {
  return session.accessor.get(IAgentLifecycleService).ensureOpened(MAIN_AGENT_ID, opts);
}

export async function ensureMainAgentHandle(
  session: ISessionScopeHandle,
  opts?: Omit<CreateAgentOptions, 'agentId'>,
): Promise<IAgentScopeHandle | undefined> {
  const context = await ensureMainAgent(session, opts);
  return session.accessor.get(IAgentLifecycleService).handleOf(context.agentId);
}

export async function openMainAgentForReload(
  session: ISessionScopeHandle,
  input?: SubagentChangesInput,
): Promise<IAgentScopeHandle | undefined> {
  const lifecycle = session.accessor.get(IAgentLifecycleService);
  if (lifecycle.handleOf(MAIN_AGENT_ID) === undefined) return undefined;
  await lifecycle.ensureOpened(MAIN_AGENT_ID);
  const handle = lifecycle.handleOf(MAIN_AGENT_ID);
  await handle?.accessor.get(IAgentChangeNotifierService).notifyAllChanges(input);
  return handle;
}
