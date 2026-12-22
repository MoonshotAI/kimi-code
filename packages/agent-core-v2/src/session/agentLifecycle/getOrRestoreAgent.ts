import type { IAgentScopeHandle, ISessionScopeHandle } from '#/_base/di/scope';
import { ISessionMetadata } from '#/session/sessionMetadata/sessionMetadata';

import { IAgentLifecycleService } from './agentLifecycle';
import { createAgentAwaitingClose } from './createAwaitingClose';

export async function getOrRestoreAgent(
  session: ISessionScopeHandle,
  agentId: string,
  waitForClose?: { signal?: AbortSignal },
): Promise<IAgentScopeHandle | undefined> {
  const lifecycle = session.accessor.get(IAgentLifecycleService);
  const live = lifecycle.handleOf(agentId);
  if (live !== undefined) {
    if (!waitForClose) return live;
    await lifecycle.whenCreateSettled?.(agentId);
    return lifecycle.handleOf(agentId);
  }
  const meta = (await session.accessor.get(ISessionMetadata).read()).agents?.[agentId];
  if (meta === undefined) return undefined;
  const options = { agentId, forkedFrom: meta.forkedFrom, labels: meta.labels };
  if (waitForClose) await createAgentAwaitingClose(lifecycle, options, waitForClose.signal);
  else await lifecycle.create(options);
  return lifecycle.handleOf(agentId);
}
