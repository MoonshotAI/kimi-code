import { Service } from '#/_base/di/service';
import { Emitter, type Event } from '#/_base/event';
import type { AgentContext } from '#/agent/agentContext/agentContext';
import { agentSpaceOf } from '#/agent/agentContext/agentSpace';
import type { AgentLLMRequestSource, UsageRecordedContext, UsageStatus } from '#/features/usage/agent/usage';
import { copyUsage } from '#/features/usage/agent/usageOps';
import { emptyUsage, toPublicUsage, usageSourceOf, type TokenUsage } from '@moonshot-ai/core/llm/usage';

import { ISessionUsageService } from './sessionUsage';
import { UsageAgentModelDefinition } from './usageAgentModel';

export class SessionUsageService extends Service implements ISessionUsageService {
  declare readonly _serviceBrand: undefined;

  private readonly onDidRecordEmitter = this._register(new Emitter<UsageRecordedContext>());
  readonly onDidRecord: Event<UsageRecordedContext> = this.onDidRecordEmitter.event;

  async record(
    agent: AgentContext,
    model: string,
    usage: TokenUsage | undefined,
    source?: AgentLLMRequestSource,
    requestStartedAt?: number,
  ): Promise<void> {
    const recordedUsage = usage === undefined ? emptyUsage() : toPublicUsage(usage);
    const { firstRecord, previousRecordedAt } = await agentSpaceOf(agent).use(UsageAgentModelDefinition, (m) =>
      m.record({ model, usage: recordedUsage, source }),
    );
    this.onDidRecordEmitter.fire({
      agent,
      model,
      usage: copyUsage(recordedUsage),
      usageReported: usage !== undefined && usageSourceOf(usage) === 'remote',
      source,
      requestStartedAt,
      firstRecord,
      previousRecordedAt,
    });
  }

  status(agent: AgentContext): UsageStatus {
    return agentSpaceOf(agent).use(UsageAgentModelDefinition, (m) => m.status());
  }
}
