import type { IAgentScopeHandle } from '#/_base/di/scope';
import type { AgentContext } from '#/agent/agentContext/agentContext';
import { AgentSpaceImpl } from '#/agent/agentContext/agentSpace';

import type { AgentCloseReason } from './agentLifecycleEvents';

export class ManagedAgent {
  active = false;
  closing = false;
  closeReason: AgentCloseReason = 'open_failed';

  constructor(
    readonly context: AgentContext,
    readonly handle: IAgentScopeHandle,
  ) {}

  killSpace(): void {
    const space = this.context.space;
    if (space instanceof AgentSpaceImpl) space._kill();
  }
}
