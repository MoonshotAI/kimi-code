import { type LiveRef, ref } from '#/_base/di/instantiation';
import { ScopeActivation, registerScopedService } from '#/_base/di/scope';
import { IAgentStateService } from '#/agent/state/agentState';
import { toolSelectKey } from '#/agent/toolSelect/toolSelectOps';
import { READ_MEDIA_FILE_TOOL_NAME } from '#/agent/tools/read-media-file/read-media-file';
import { READ_MEDIA_MERGED_FLAG_ID } from '#/agent/tools/os/read/flag';
import { IFlagService } from '#/app/flag/flag';
import { LifecycleScope } from '#/app/scopes';
import { IAgentLifecycleService, MAIN_AGENT_ID } from '#/session/agentLifecycle/agentLifecycle';

import { ISessionReadMediaMode } from './mediaTools';

export class SessionReadMediaModeService implements ISessionReadMediaMode {
  declare readonly _serviceBrand: undefined;

  private pinned: boolean | undefined;

  constructor(
    @IFlagService private readonly flags: IFlagService,
    @ref(IAgentLifecycleService) private readonly lifecycle: LiveRef<IAgentLifecycleService>,
  ) {}

  get merged(): boolean {
    if (this.pinned !== undefined) return this.pinned;
    const states = this.lifecycle.current?.handleOf(MAIN_AGENT_ID)?.accessor.get(IAgentStateService);
    const initial = states?.has(toolSelectKey) ? states.get(toolSelectKey).initial : undefined;
    if (initial === undefined) return this.flags.enabled(READ_MEDIA_MERGED_FLAG_ID);
    this.pinned = !initial.some((tool) => tool.name === READ_MEDIA_FILE_TOOL_NAME);
    return this.pinned;
  }
}

registerScopedService(
  LifecycleScope.Session,
  ISessionReadMediaMode,
  SessionReadMediaModeService,
  ScopeActivation.OnDemand,
  'media',
);
