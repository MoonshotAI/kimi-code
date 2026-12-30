import { createDecorator, type ServiceIdentifier } from '#/_base/di/instantiation';
import type { RequestModel, TurnModelStep, TurnReplyModel } from '#/agent/loop/turnOps';
import type { LoopEmitted } from '@moonshot-ai/core/loop/index';
import type { CanonicalEvent } from '#/wire/v1x/index';

import type { AgentAttributionMeta } from './attributionReducer';

export interface AgentRequestAttribution {
  readonly userInputId?: string;
  readonly parentRequestId?: string;
  readonly activeRequestId?: string;
  readonly lastRequestId?: string;
}

export interface TurnAttributionSummary {
  readonly requestId?: string;
  readonly replyModel?: TurnReplyModel;
  readonly modelSteps?: TurnModelStep[];
}

export interface ISessionRequestAttributionService {
  readonly _serviceBrand: undefined;

  of(agentId: string): AgentRequestAttribution;
  requestMetadata(agentId: string): AgentAttributionMeta;
  observe(agentId: string, event: LoopEmitted, options?: { readonly silent?: boolean; readonly parentAgentId?: string }): void;
  restoreAgent(
    agentId: string,
    events: readonly CanonicalEvent[],
    parentAgentId: string,
    activeTurnIds?: ReadonlySet<number>,
  ): void;
  noteModel(agentId: string, turnId: number, step: number, model: RequestModel): void;
  modelStep(agentId: string, turnId: number, step: number): (TurnModelStep & { providerName?: string; thinkingEffort?: string }) | undefined;
  turnSummary(agentId: string, turnId: number): TurnAttributionSummary | undefined;
}

export const ISessionRequestAttributionService: ServiceIdentifier<ISessionRequestAttributionService> =
  createDecorator<ISessionRequestAttributionService>('sessionRequestAttributionService');
