import { ref, type LiveRef } from '#/_base/di/instantiation';
import { Service } from '#/_base/di/service';
import { onLoopEvent } from '#/agent/loop/agentLoopEvent';
import { IAgentToolApprovalService } from '#/agent/toolApproval/toolApproval';
import { IAgentLoopService } from '#/agent/loop/loop';
import { IEventBus } from '#/app/event/eventBus';
import type { SwarmModeTransitionEvent } from '#/app/telemetry/events';
import { ITelemetryService } from '#/app/telemetry/telemetry';
import { IAgentModeMutexService } from '#/agent/modeMutex/modeMutex';
import { IAgentScopeContext } from '#/agent/scopeContext/scopeContext';
import { IAgentStateService } from '#/agent/state/agentState';
import { Error2, ErrorCodes } from '#/errors';
import { IEventDispatcher } from '#/state/eventDispatcher';

import { IAgentSwarmService, type SwarmModeTrigger } from './swarm';
import { SwarmModeEnter, SwarmModeExit, swarmKey } from '../swarmOps';

export class AgentSwarmService extends Service implements IAgentSwarmService {
  declare readonly _serviceBrand: undefined;

  constructor(
    @IEventDispatcher private readonly dispatcher: IEventDispatcher,
    @IEventBus eventBus: IEventBus,
    @IAgentToolApprovalService private readonly toolApproval: IAgentToolApprovalService,
    @IAgentLoopService loop: IAgentLoopService,
    @IAgentScopeContext private readonly agentCtx: IAgentScopeContext,
    @IAgentStateService private readonly agentState: IAgentStateService,
    @ITelemetryService private readonly telemetry: ITelemetryService,
    @ref(IAgentModeMutexService) private readonly modeMutex: LiveRef<IAgentModeMutexService>,
  ) {
    super();
    this.agentState.contributeState(swarmKey);
    const committedTurnIds = new Set<number>();
    const markCommitted = (turnId: number): void => {
      committedTurnIds.add(turnId);
    };
    this._register(onLoopEvent(eventBus, 'step.started', (event) => markCommitted(event.turnId)));
    this._register(onLoopEvent(eventBus, 'turn.resumed', (event) => markCommitted(event.turnId)));
    this._register(onLoopEvent(eventBus, 'message.appended', (event) => {
      if (event.blocked === true || (event.source !== 'normal' && event.source !== 'notify')) return;
      markCommitted(event.turnId);
    }));
    this._register(
      onLoopEvent(eventBus, 'turn.ended', (event) => {
        if (!committedTurnIds.delete(event.turnId)) return;
        if (!this.shouldAutoExit) return;
        this.exit();
      }),
    );
    this._register(loop.addLoopHook({
      id: 'swarm',
      point: 'tool.batch-starting',
      hook: (event) => {
        if (!this.isActive) return undefined;
        const agentSwarmCount = event.toolCalls.filter(
          (toolCall) => toolCall.name === 'AgentSwarm',
        ).length;
        if (agentSwarmCount === 0 || (agentSwarmCount === 1 && event.toolCalls.length === 1)) {
          return undefined;
        }
        return {
          blocked: {
            by: 'swarm',
            reason: 'agent_swarm_batch',
            message: this.toolApproval.formatDenyMessage(
              agentSwarmCount > 1
                ? multipleAgentSwarmDeniedMessage(event.toolCalls.length > agentSwarmCount)
                : mixedAgentSwarmDeniedMessage(),
            ),
          },
        };
      },
    }));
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

function multipleAgentSwarmDeniedMessage(hasOtherToolCalls: boolean): string {
  const suffix = hasOtherToolCalls
    ? ' AgentSwarm also must not be combined with other tools in the same response.'
    : '';
  return (
    'AgentSwarm must be called one swarm at a time. Multiple AgentSwarm calls are not forbidden, ' +
    'but issue them sequentially: call one AgentSwarm, wait for its result, then call the next; ' +
    `or merge the work into a single AgentSwarm when one swarm can cover it.${suffix}`
  );
}

function mixedAgentSwarmDeniedMessage(): string {
  return (
    'AgentSwarm must be the only tool call in a model response. Retry with a single AgentSwarm ' +
    'call by itself, then call any other tools after it returns.'
  );
}
