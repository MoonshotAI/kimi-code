import { t } from '@moonshot-ai/kimi-i18n';

import { Service } from '#/_base/di/service';
import { onUnexpectedError } from '#/_base/errors/unexpectedError';
import { IAgentContextMemoryService } from '#/agent/contextMemory/contextMemory';
import { TurnEnded } from '#/agent/loop/turnOps';
import { IAgentScopeContext } from '#/agent/scopeContext/scopeContext';
import { IAgentStateService } from '#/agent/state/agentState';
import { IAgentToolApprovalService } from '#/agent/toolApproval/toolApproval';
import { denyToolExecution } from '#/agent/toolExecutor/beforeToolExecuteEvent';
import { IAgentToolExecutorService } from '#/agent/toolExecutor/toolExecutor';
import { IAgentToolPolicyService } from '#/agent/toolPolicy/toolPolicy';
import { IEventBus } from '#/app/event/eventBus';
import type { SwarmModeTransitionEvent } from '#/app/telemetry/events';
import { ITelemetryService } from '#/app/telemetry/telemetry';
import { Error2, ErrorCodes } from '#/errors';
import { IAgentReminderService } from '#/features/reminder/reminderService';
import { IEventDispatcher } from '#/state/eventDispatcher';

import { SwarmModeEnter, SwarmModeExit, swarmKey } from '../swarmOps';
import { SwarmInjection } from './injection/swarmInjection';
import { IAgentSwarmService, type SwarmModeTrigger } from './swarm';

export class AgentSwarmService extends Service implements IAgentSwarmService {
  declare readonly _serviceBrand: undefined;

  constructor(
    @IEventDispatcher private readonly dispatcher: IEventDispatcher,
    @IAgentReminderService reminder: IAgentReminderService,
    @IEventBus eventBus: IEventBus,
    @IAgentContextMemoryService private readonly context: IAgentContextMemoryService,
    @IAgentToolApprovalService private readonly toolApproval: IAgentToolApprovalService,
    @IAgentToolExecutorService toolExecutor: IAgentToolExecutorService,
    @IAgentToolPolicyService private readonly toolPolicy: IAgentToolPolicyService,
    @IAgentScopeContext private readonly agentCtx: IAgentScopeContext,
    @IAgentStateService private readonly agentState: IAgentStateService,
    @ITelemetryService private readonly telemetry: ITelemetryService,
  ) {
    super();
    this.agentState.contributeState(swarmKey);
    this._register(
      new SwarmInjection(
        { getTrigger: () => this.agentState.get(swarmKey) },
        reminder,
        this.context,
      ),
    );
    this._register(
      toolExecutor.onBeforeExecuteTool((event) => {
        if (!this.isActive) return;
        if (event.toolCall.name !== 'Agent') return;
        event.veto(
          denyToolExecution(this.toolApproval.formatDenyMessage(agentDeniedInSwarmModeMessage())),
        );
      }),
    );
    this._register(
      eventBus.subscribe(TurnEnded, () => {
        if (this.shouldAutoExit) {
          this.exit();
        }
      }),
    );
    this._register(
      toolExecutor.onBeforeExecuteTool((event) => {
        if (!this.isActive) return;
        const agentSwarmCount = event.toolCalls.filter(
          (toolCall) => toolCall.name === 'AgentSwarm',
        ).length;
        if (agentSwarmCount === 0 || (agentSwarmCount === 1 && event.toolCalls.length === 1)) {
          return;
        }
        event.veto(
          denyToolExecution(
            this.toolApproval.formatDenyMessage(
              agentSwarmCount > 1
                ? multipleAgentSwarmDeniedMessage(event.toolCalls.length > agentSwarmCount)
                : mixedAgentSwarmDeniedMessage(),
            ),
          ),
        );
      }),
    );
  }

  enter(trigger: SwarmModeTrigger): void {
    if (trigger === 'tool') {
      throw new Error2(ErrorCodes.VALIDATION_FAILED, 'Only the user can turn on swarm mode.');
    }
    if (this.agentState.get(swarmKey) !== null) return;
    if (!this.toolPolicy.isToolActive('AgentSwarm')) {
      throw new Error2(
        ErrorCodes.VALIDATION_FAILED,
        'Swarm mode requires the AgentSwarm tool; enable it before entering swarm mode',
      );
    }
    void this.dispatcher
      .dispatch(new SwarmModeEnter({ agentId: this.agentCtx.agentId, trigger }))
      .catch(onUnexpectedError);
    const properties: SwarmModeTransitionEvent = { trigger };
    this.telemetry.track2('swarm_mode_entered', properties);
  }

  exit(): void {
    const trigger = this.agentState.get(swarmKey);
    if (trigger === null) return;
    const history = this.context.get();
    void this.dispatcher
      .dispatch(new SwarmModeExit({ agentId: this.agentCtx.agentId }))
      .catch(onUnexpectedError);
    this.telemetry.track2('swarm_mode_exited', { trigger });
    this.context.publishTrailingRemoval(history);
  }

  get isActive(): boolean {
    return this.agentState.get(swarmKey) !== null;
  }

  private get shouldAutoExit(): boolean {
    const trigger = this.agentState.get(swarmKey);
    return trigger === 'task' || trigger === 'tool';
  }
}

function agentDeniedInSwarmModeMessage(): string {
  return t('toolsV2.swarm.agentDeniedInSwarmMode');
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
