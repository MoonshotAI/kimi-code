import { ref, type LiveRef } from '#/_base/di/instantiation';
import { Service } from '#/_base/di/service';
import { onCoreTurnLifecycle } from '#/agent/loop/coreLoopEvent';
import { IAgentModeMutexService } from '#/agent/modeMutex/modeMutex';
import { IAgentScopeContext } from '#/agent/scopeContext/scopeContext';
import { IAgentStateService } from '#/agent/state/agentState';
import { IEventBus } from '#/app/event/eventBus';
import type { SwarmModeTransitionEvent } from '#/app/telemetry/events';
import { ITelemetryService } from '#/app/telemetry/telemetry';
import { Error2, ErrorCodes } from '#/errors';
import { IEventDispatcher } from '#/state/eventDispatcher';

import { IAgentSwarmService, type SwarmModeTrigger } from './swarm';
import { SwarmModeEnter, SwarmModeExit, swarmKey } from '../swarmOps';

export class AgentSwarmService extends Service implements IAgentSwarmService {
  declare readonly _serviceBrand: undefined;

  constructor(
    @IEventDispatcher private readonly dispatcher: IEventDispatcher,
    @IEventBus eventBus: IEventBus,
    @IAgentScopeContext private readonly agentCtx: IAgentScopeContext,
    @IAgentStateService private readonly agentState: IAgentStateService,
    @ITelemetryService private readonly telemetry: ITelemetryService,
    @ref(IAgentModeMutexService) private readonly modeMutex: LiveRef<IAgentModeMutexService>,
  ) {
    super();
    this.agentState.contributeState(swarmKey);
    this._register(
      onCoreTurnLifecycle(eventBus, {
        onEnded: () => {
          if (!this.shouldAutoExit) return;
          this.exit();
        },
      }),
    );
  }

  enter(trigger: SwarmModeTrigger): void {
    if (trigger === 'tool') {
      throw new Error2(ErrorCodes.VALIDATION_FAILED, 'Only the user can turn on swarm mode.');
    }
    if (this.agentState.get(swarmKey) !== null) return;
    this.modeMutex.current?.beforeSwarmEnter();
    void this.dispatcher.dispatch(new SwarmModeEnter({ agentId: this.agentCtx.agentId, trigger }));
    const properties: SwarmModeTransitionEvent = { trigger };
    this.telemetry.track2('swarm_mode_entered', properties);
  }

  exit(): void {
    const trigger = this.agentState.get(swarmKey);
    if (trigger === null) return;
    void this.dispatcher.dispatch(new SwarmModeExit({ agentId: this.agentCtx.agentId }));
    this.telemetry.track2('swarm_mode_exited', { trigger });
  }

  get isActive(): boolean {
    return this.agentState.get(swarmKey) !== null;
  }

  private get shouldAutoExit(): boolean {
    const trigger = this.agentState.get(swarmKey);
    return trigger === 'task' || trigger === 'tool';
  }
}
