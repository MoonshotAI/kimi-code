import { z } from 'zod';

import type { AgentLLMRequestSource, UsageStatus } from '#/features/usage/agent/usage';
import { AgentStatusUpdated } from '#/features/usage/agent/usageEvents';
import {
  copyUsage,
  UsageRecord,
  type UsageModelState,
  type UsageRecordScope,
} from '#/features/usage/agent/usageOps';
import { addUsage, type TokenUsage } from '@moonshot-ai/core/llm/usage';
import { AgentModel, defineAgentModel, type AgentModelContext } from '#/state/agentModel';

export interface UsageRecordInput {
  readonly model: string;
  readonly usage: TokenUsage;
  readonly source?: AgentLLMRequestSource;
}

export interface UsageRecordOutcome {
  readonly firstRecord: boolean;
  readonly previousRecordedAt?: number;
}

export class UsageAgentModel extends AgentModel<UsageModelState> {
  private currentTurnId: number | undefined;
  private currentTurn: TokenUsage | undefined;

  constructor(context: AgentModelContext) {
    super(context);
    this.on(UsageRecord, (event) => {
      const current = this.state.byModel[event.model];
      this.state.byModel[event.model] =
        current === undefined ? copyUsage(event.usage) : addUsage(current, event.usage);
      this.state.lastRecordedAt = event.time;
    });
  }

  record(input: UsageRecordInput): Promise<UsageRecordOutcome> {
    const outcome: UsageRecordOutcome = {
      firstRecord: Object.keys(this.state.byModel).length === 0,
      previousRecordedAt: this.state.lastRecordedAt,
    };
    const usageScope: UsageRecordScope = input.source?.type === 'turn'
      ? 'turn'
      : input.source?.type === 'operation' && input.source.requestKind === 'prompt_prediction'
        ? 'prediction'
        : 'session';
    const recorded = this.emit(
      new UsageRecord({
        agentId: this.agent.agentId,
        model: input.model,
        usage: input.usage,
        usageScope,
      }),
    );
    const turnId = input.source?.type === 'turn' ? input.source.turnId : undefined;
    if (turnId !== undefined) {
      if (this.currentTurnId !== turnId) {
        this.currentTurnId = turnId;
        this.currentTurn = copyUsage(input.usage);
      } else {
        this.currentTurn =
          this.currentTurn === undefined
            ? copyUsage(input.usage)
            : addUsage(this.currentTurn, input.usage);
      }
    }
    const notified = this.emit(
      new AgentStatusUpdated({ agentId: this.agent.agentId, usage: this.status() }),
    );
    return recorded.then(() => notified).then(() => outcome);
  }

  status(): UsageStatus {
    const byModel = Object.fromEntries(
      Object.entries(this.state.byModel).map(([model, usage]) => [model, copyUsage(usage)]),
    );
    const hasByModel = Object.keys(byModel).length > 0;
    let total: TokenUsage | undefined;
    if (hasByModel) {
      for (const usage of Object.values(byModel)) {
        total = total === undefined ? copyUsage(usage) : addUsage(total, usage);
      }
    }
    return {
      byModel: hasByModel ? byModel : undefined,
      total,
      currentTurn: this.currentTurn === undefined ? undefined : copyUsage(this.currentTurn),
    };
  }
}

export const UsageAgentModelDefinition = defineAgentModel({
  id: 'usage',
  model: UsageAgentModel,
  state: {
    initial: (): UsageModelState => ({ byModel: {} }),
    schema: z.custom<UsageModelState>(),
  },
  events: [UsageRecord],
});
