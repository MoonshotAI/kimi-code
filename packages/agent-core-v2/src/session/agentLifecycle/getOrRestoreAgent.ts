import type { IAgentScopeHandle, ISessionScopeHandle } from '#/_base/di/scope';
import { ISessionThreadsService } from '#/features/project/sessionThreads';
import { ISessionMetadata } from '#/session/sessionMetadata/sessionMetadata';

import { IAgentLifecycleService } from './agentLifecycle';

export async function getOrRestoreAgent(
  session: ISessionScopeHandle,
  agentId: string,
): Promise<IAgentScopeHandle | undefined> {
  const lifecycle = session.accessor.get(IAgentLifecycleService);
  const live = lifecycle.handleOf(agentId);
  if (live !== undefined) return live;
  try {
    const threads = session.accessor.get(ISessionThreadsService);
    if ((await threads.get(agentId)) !== undefined) {
      return await threads.ensureLiveAgent(agentId);
    }
  } catch {
  }
  const meta = (await session.accessor.get(ISessionMetadata).read()).agents?.[agentId];
  if (meta === undefined) return undefined;
  await lifecycle.create({
    agentId,
    type: meta.type,
    parentAgentId: meta.parentAgentId,
    forkedFrom: meta.forkedFrom,
    labels: meta.labels,
  });
  return lifecycle.handleOf(agentId);
}
