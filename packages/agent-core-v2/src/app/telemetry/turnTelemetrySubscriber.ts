import { Disposable } from '#/_base/di/lifecycle';
import type { ThinkingEffort } from '@moonshot-ai/core/llm/request';

import { AgentLoopEvent } from '#/agent/loop/agentLoopEvent';
import { turnEndedFactsOf } from '#/agent/loop/outcome';
import { apiRequestId } from '#/agent/loop/requestObservation';
import type { LoopTurn } from '@moonshot-ai/core/loop/index';
import { IAgentScopeContext } from '#/agent/scopeContext/scopeContext';
import { IEventBus } from '#/app/event/eventBus';
import { IPluginService } from '#/features/plugin/app/plugin';
import { ISessionRequestAttributionService } from '#/session/requestAttribution/requestAttribution';

import { ITelemetryService } from './telemetry';
import type { TurnEndedEvent, TurnInterruptedEvent, TurnStartedEvent } from './events';

interface ActiveTurnTelemetry {
  readonly turnId: number;
  readonly mode: 'agent' | 'plan' | undefined;
  readonly providerType: string | undefined;
  readonly protocol: string | undefined;
  started: boolean;
  steps: number;
}

export class TurnTelemetrySubscriber extends Disposable {
  private active: ActiveTurnTelemetry | undefined;
  private readonly agentId: string;

  constructor(
    private readonly getThinkingEffort: () => ThinkingEffort | undefined,
    private readonly getActiveSteps: () => number | undefined,
    @ITelemetryService private readonly telemetry: ITelemetryService,
    @IPluginService private readonly plugins: IPluginService,
    @IEventBus bus: IEventBus,
    @ISessionRequestAttributionService private readonly attribution: ISessionRequestAttributionService,
    @IAgentScopeContext scopeContext: IAgentScopeContext,
  ) {
    super();
    this.agentId = scopeContext.agentId;
    this._register(bus.subscribe(AgentLoopEvent, (envelope) => {
      if (envelope.agentId === this.agentId) this.onLoopEvent(envelope.event, envelope.turn);
    }));
  }

  stepStarting(): void {
    this.telemetry.setContext({ request_id: undefined });
  }

  private activate(turnId: number): ActiveTurnTelemetry {
    if (this.active?.turnId === turnId) return this.active;
    const { mode, provider_type, protocol } = this.telemetry.getContext();
    this.active = { turnId, mode, providerType: provider_type, protocol, started: false, steps: 0 };
    this.telemetry.setContext({ turn_id: turnId });
    this.telemetry.setContext({ thinking_effort: this.getThinkingEffort() });
    return this.active;
  }

  private ensureStarted(turnId: number, turn: LoopTurn | undefined): void {
    const current = this.active;
    if (current === undefined || current.turnId !== turnId || current.started) return;
    if (turn?.id !== turnId || !turn.gatePassed) return;
    current.started = true;
    const started: TurnStartedEvent = {
      turn_id: current.turnId,
      mode: current.mode ?? 'agent',
      provider_type: current.providerType,
      protocol: current.protocol,
      enabled_plugins: this.plugins.enabledPluginIds()?.join(','),
    };
    this.telemetry.track2('turn_started', started);
  }

  private onLoopEvent(event: AgentLoopEvent['event'], turn: LoopTurn | undefined): void {
    if (event.type === 'turn.started') {
      this.activate(event.turnId);
      this.ensureStarted(event.turnId, turn);
      return;
    } else if (event.type === 'turn.resumed') {
      this.activate(event.turnId);
      this.ensureStarted(event.turnId, turn);
      return;
    } else if (event.type === 'step.started') {
      if (this.active === undefined) this.activate(event.turnId);
      this.ensureStarted(event.turnId, turn);
      return;
    } else if (event.type === 'llm.requested') {
      this.telemetry.setContext({ request_id: undefined });
      return;
    } else if (event.type === 'llm.delta.request_id') {
      this.telemetry.setContext({ request_id: event.requestId });
      return;
    } else if (event.type === 'llm.ended') {
      const outcome = event.outcome;
      const errorRequestId = outcome.type === 'failed' ? apiRequestId(outcome.error) : undefined;
      this.telemetry.setContext({ request_id: outcome.requestId ?? errorRequestId ?? this.attribution.of(this.agentId).activeRequestId });
      return;
    } else if (event.type === 'message.appended') {
      if (event.source === 'normal' || event.source === 'notify') this.ensureStarted(event.turnId, turn);
      return;
    } else if (event.type === 'turn.ended') {
      const current = this.active;
      if (current === undefined || current.turnId !== event.turnId) return;
      if (turn?.id !== event.turnId || !turn.gatePassed) {
        this.active = undefined;
        this.telemetry.setContext({ turn_id: undefined, request_id: undefined, thinking_effort: undefined });
        return;
      }
      current.steps = turn.promptOnly ? 0 : (this.getActiveSteps() ?? current.steps);
      this.ensureStarted(event.turnId, turn);
      this.active = undefined;
      const facts = turnEndedFactsOf(event, this.attribution.turnSummary(this.agentId, event.turnId)?.requestId);
      if (facts.interruptReason !== undefined) {
        const interrupted: TurnInterruptedEvent = {
          turn_id: facts.turnId,
          at_step: current.steps,
          mode: current.mode ?? 'agent',
          interrupt_reason: facts.interruptReason,
          provider_type: current.providerType,
          protocol: current.protocol,
          request_id: facts.requestId,
        };
        this.telemetry.track2('turn_interrupted', interrupted);
      }
      const ended: TurnEndedEvent = {
        turn_id: facts.turnId,
        reason: facts.reason === 'blocked' ? 'failed' : facts.reason,
        duration_ms: facts.durationMs ?? 0,
        mode: current.mode ?? 'agent',
        error_type: facts.error?.code,
        provider_type: current.providerType,
        protocol: current.protocol,
        request_id: facts.requestId,
        enabled_plugins: this.plugins.enabledPluginIds()?.join(','),
      };
      this.telemetry.track2('turn_ended', ended);
      this.telemetry.setContext({ turn_id: undefined, request_id: undefined, thinking_effort: undefined });
      return;
    }
    return;
  }
}
