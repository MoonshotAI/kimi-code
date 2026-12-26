import { Service } from '#/_base/di/service';
import { CoreLoopEvent } from '#/agent/loop/coreLoopEvent';
import { apiRequestId } from '#/agent/loop/requestObservation';
import type { RequestModel, TurnModelStep, TurnReplyModel } from '#/agent/loop/turnOps';
import { ISessionEventBus } from '#/app/event/eventBus';

import {
  type AgentRequestAttribution,
  ISessionRequestAttributionService,
  type TurnAttributionSettlement,
} from './requestAttribution';

interface ObservedStep {
  request: TurnModelStep;
  subagents: TurnModelStep[];
  providerName?: string;
}

interface ModelTurn {
  turnId: number;
  steps: Map<number, ObservedStep>;
  parentStep?: ObservedStep;
  currentStep?: ObservedStep;
  stepRequestId?: string;
  reply?: { requestId?: string; model: TurnReplyModel };
}

export class SessionRequestAttributionService
  extends Service
  implements ISessionRequestAttributionService
{
  declare readonly _serviceBrand: undefined;

  private readonly agents = new Map<string, AgentRequestAttribution>();
  private readonly modelTurns = new Map<string, ModelTurn>();

  constructor(@ISessionEventBus bus?: ISessionEventBus) {
    super();
    if (bus !== undefined) {
      this._register(bus.subscribe(CoreLoopEvent, (envelope) => this.observe(envelope)));
    }
  }

  of(agentId: string): AgentRequestAttribution {
    return this.agents.get(agentId) ?? {};
  }

  noteUserInput(agentId: string, userInputId: string): void {
    this.agents.set(agentId, { ...this.of(agentId), userInputId });
  }

  noteActiveRequest(agentId: string, requestId: string | undefined, active = true, source?: { turnId: number; step?: number }): void {
    const current = this.of(agentId);
    const trimmed = requestId?.trim();
    const valid = trimmed !== undefined && trimmed.length > 0 ? trimmed : undefined;
    const turn = this.modelTurns.get(agentId);
    const step = turn?.currentStep?.request;
    if (source !== undefined && turn?.turnId === source.turnId && step !== undefined && step.step === source.step) {
      step.requestId = valid;
    }
    this.agents.set(agentId, {
      ...current,
      activeRequestId: active ? valid : undefined,
      lastRequestId: valid ?? current.lastRequestId,
    });
  }

  noteSubagentDispatch(agentId: string, parentAgentId: string, turnId?: number): AgentRequestAttribution {
    const current = this.of(agentId);
    const parent = this.of(parentAgentId);
    const parentTurn = this.modelTurns.get(parentAgentId);
    const parentStep = parentTurn?.parentStep ?? parentTurn?.currentStep;
    if (turnId !== undefined && parentStep !== undefined) this.modelTurns.set(agentId, { turnId, steps: new Map(), parentStep });
    const next: AgentRequestAttribution = {
      ...current,
      userInputId: parent.userInputId ?? current.userInputId,
      parentRequestId: parent.activeRequestId ?? current.parentRequestId,
    };
    this.agents.set(agentId, next);
    return next;
  }

  noteModel(agentId: string, turnId: number, step: number, model: RequestModel): void {
    const turn = this.ensureTurn(agentId, turnId);
    const current: ObservedStep = {
      request: { model: model.model, provider: model.provider, isKfc: model.isKfc, step, role: 'step' },
      subagents: [],
      providerName: model.providerName,
    };
    turn.steps.set(step, current);
    turn.currentStep = current;
    const parent = turn.parentStep;
    if (parent !== undefined && !parent.subagents.some(other => other.model === model.model && other.provider === model.provider && other.isKfc === model.isKfc)) {
      parent.subagents.push({
        model: model.model,
        provider: model.provider,
        isKfc: model.isKfc,
        role: 'subagent',
        step: parent.request.step,
      });
    }
  }

  modelStep(agentId: string, turnId: number, step: number): (TurnModelStep & { providerName?: string }) | undefined {
    const turn = this.modelTurns.get(agentId);
    if (turn?.turnId !== turnId) return undefined;
    const observed = turn.steps.get(step);
    return observed === undefined ? undefined : { ...observed.request, providerName: observed.providerName };
  }

  finishModelSteps(agentId: string, turnId: number): TurnModelStep[] | undefined {
    const turn = this.modelTurns.get(agentId);
    if (turn?.turnId !== turnId) return undefined;
    this.modelTurns.delete(agentId);
    if (!turn.steps.size) return undefined;
    return Array.from(turn.steps.values()).flatMap(step => [step.request, ...step.subagents]);
  }

  finishTurn(agentId: string, turnId: number, requestId: string | undefined): TurnAttributionSettlement {
    const turn = this.modelTurns.get(agentId);
    const modelSteps = this.finishModelSteps(agentId, turnId);
    if (turn?.turnId !== turnId) return { requestId, modelSteps };
    const replyModel = modelSteps !== undefined && turn.reply !== undefined && turn.reply.requestId === requestId ? turn.reply.model : undefined;
    return { requestId, replyModel, modelSteps };
  }

  private ensureTurn(agentId: string, turnId: number): ModelTurn {
    let turn = this.modelTurns.get(agentId);
    if (turn?.turnId === turnId) return turn;
    turn = { turnId, steps: new Map() };
    this.modelTurns.set(agentId, turn);
    return turn;
  }

  private observe({ agentId, event }: CoreLoopEvent): void {
    if (event.type === 'turn.started' || event.type === 'turn.resumed') {
      const turn = this.modelTurns.get(agentId);
      if (turn !== undefined && turn.turnId !== event.turnId) this.modelTurns.delete(agentId);
      return;
    }
    if (event.type === 'step.started') {
      this.ensureTurn(agentId, event.turnId).stepRequestId = undefined;
      return;
    }
    if (event.type === 'llm.delta.request_id') {
      this.ensureTurn(agentId, event.turnId).stepRequestId = event.requestId;
      return;
    }
    if (event.type === 'llm.ended') {
      const turn = this.ensureTurn(agentId, event.turnId);
      const errorRequestId = event.outcome.type === 'failed' ? apiRequestId(event.outcome.error) : undefined;
      turn.stepRequestId = event.outcome.requestId ?? errorRequestId ?? turn.stepRequestId;
      return;
    }
    if (event.type === 'turn.ended') {
      if (this.modelTurns.get(agentId)?.turnId === event.turnId) this.modelTurns.delete(agentId);
      return;
    }
    if (event.type !== 'message.appended' || event.source !== 'llm' || event.message?.role !== 'assistant') return;
    const turn = this.ensureTurn(agentId, event.turnId);
    const model = event.message.attributes?.model;
    turn.reply = model === undefined ? undefined : { requestId: turn.stepRequestId, model };
  }
}
