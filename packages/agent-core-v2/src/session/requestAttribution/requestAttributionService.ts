import { Service } from '#/_base/di/service';
import type { RequestModel, TurnModelStep, TurnReplyModel } from '#/agent/loop/turnOps';

import {
  type AgentRequestAttribution,
  type TurnAttributionSummary,
  ISessionRequestAttributionService,
} from './requestAttribution';

interface ObservedStep {
  request: TurnModelStep;
  subagents: TurnModelStep[];
  providerName?: string;
  thinkingEffort?: string;
}

export class SessionRequestAttributionService
  extends Service
  implements ISessionRequestAttributionService
{
  declare readonly _serviceBrand: undefined;

  private readonly agents = new Map<string, AgentRequestAttribution>();
  private readonly modelTurns = new Map<string, {
    turnId: number;
    steps: Map<number, ObservedStep>;
    parentStep?: ObservedStep;
    currentStep?: ObservedStep;
    replyModel?: { readonly requestId?: string; readonly model: TurnReplyModel };
  }>();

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
    let turn = this.modelTurns.get(agentId);
    if (turn?.turnId !== turnId) {
      turn = { turnId, steps: new Map() };
      this.modelTurns.set(agentId, turn);
    }
    const current: ObservedStep = {
      request: { model: model.model, provider: model.provider, isKfc: model.isKfc, step, role: 'step' },
      subagents: [],
      providerName: model.providerName,
      thinkingEffort: model.thinkingEffort,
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

  modelStep(agentId: string, turnId: number, step: number): (TurnModelStep & { providerName?: string; thinkingEffort?: string }) | undefined {
    const turn = this.modelTurns.get(agentId);
    if (turn?.turnId !== turnId) return undefined;
    const observed = turn.steps.get(step);
    return observed === undefined ? undefined : { ...observed.request, providerName: observed.providerName, thinkingEffort: observed.thinkingEffort };
  }

  noteReplyModel(agentId: string, turnId: number, replyModel: { readonly requestId?: string; readonly model: TurnReplyModel } | undefined): void {
    if (replyModel === undefined) {
      const existing = this.modelTurns.get(agentId);
      if (existing?.turnId === turnId) existing.replyModel = undefined;
      return;
    }
    let turn = this.modelTurns.get(agentId);
    if (turn?.turnId !== turnId) {
      turn = { turnId, steps: new Map() };
      this.modelTurns.set(agentId, turn);
    }
    turn.replyModel = replyModel;
  }

  turnSummary(agentId: string, turnId: number, requestId?: string): TurnAttributionSummary | undefined {
    const turn = this.modelTurns.get(agentId);
    if (turn?.turnId !== turnId) return undefined;
    const modelSteps = turn.steps.size === 0
      ? undefined
      : Array.from(turn.steps.values()).flatMap((step) => [step.request, ...step.subagents]);
    const replyModel = modelSteps !== undefined && turn.replyModel !== undefined && turn.replyModel.requestId === requestId
      ? turn.replyModel.model
      : undefined;
    if (requestId === undefined && replyModel === undefined && modelSteps === undefined) return undefined;
    return {
      ...(requestId === undefined ? {} : { requestId }),
      ...(replyModel === undefined ? {} : { replyModel }),
      ...(modelSteps === undefined ? {} : { modelSteps }),
    };
  }

  finishModelSteps(agentId: string, turnId: number): TurnModelStep[] | undefined {
    const turn = this.modelTurns.get(agentId);
    if (turn?.turnId !== turnId) return undefined;
    this.modelTurns.delete(agentId);
    if (!turn.steps.size) return undefined;
    return Array.from(turn.steps.values()).flatMap(step => [step.request, ...step.subagents]);
  }
}
