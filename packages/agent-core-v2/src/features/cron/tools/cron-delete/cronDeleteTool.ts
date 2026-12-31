import type { ToolExecuteContext, ToolPrepareContext, ToolPreparation, ToolReturn } from '@moonshot-ai/core/tool/types';
import {
  failedToolReturn,
  okTextToolReturn,
  syntheticToolFailure,
  type AgentToolPrepared,
} from '#/agent/toolExecutor/toolPrepared';
import type { AgentToolContext, AgentToolFields } from '#/agent/toolExecutor/toolExecutor';
import { toInputJsonSchema } from '#/tool/input-schema';
import { literalRulePattern } from '#/tool/rule-match';
import { IAgentScopeContext } from '#/agent/scopeContext/scopeContext';
import { IAgentCronService } from '#/features/cron/cronService';

import { CRON_MAIN_AGENT_ONLY, mainAgentOnlyPreparation } from '#/agent/tools/mainAgentOnly';
import { ICronDeleteTool, CronDeleteInputSchema, type CronDeleteInput } from './cron-delete';
import CRON_DELETE_DESCRIPTION from './cron-delete.md?raw';

const ID_PATTERN = /^(?:[0-9a-f]{8}|[0-9A-HJKMNP-TV-Z]{26})$/i;

export class CronDeleteTool implements ICronDeleteTool {
  declare readonly _serviceBrand: undefined;

  readonly name = 'CronDelete' as const;
  readonly description = CRON_DELETE_DESCRIPTION;
  readonly parameters: Record<string, unknown> = toInputJsonSchema(
    CronDeleteInputSchema,
  );

  constructor(
    @IAgentCronService private readonly cron: IAgentCronService,
    @IAgentScopeContext private readonly scopeContext: IAgentScopeContext,
  ) {}

  prepare({ args }: ToolPrepareContext<CronDeleteInput>): ToolPreparation<AgentToolPrepared> {
    const prepared: AgentToolPrepared = { approvalRule: this.name };
    const denied = mainAgentOnlyPreparation(this.scopeContext, CRON_MAIN_AGENT_ONLY, prepared);
    if (denied !== undefined) return denied;
    if (!ID_PATTERN.test(args.id)) {
      return syntheticToolFailure(
        `Invalid cron job id ${JSON.stringify(args.id)} — must be a ULID.`,
        prepared,
      );
    }

    return {
      type: 'execute',
      prepared: {
        description: `Deleting cron ${args.id}`,
        approvalRule: literalRulePattern(this.name, args.id),
      },
    };
  }

  execute(
    ctx: ToolExecuteContext<CronDeleteInput, AgentToolContext, AgentToolFields, AgentToolPrepared>,
  ): ToolReturn {
    const { args } = ctx;
    const removed = this.cron.removeTasks([args.id]);
    if (removed.length === 0) {
      return failedToolReturn(`No cron job with id ${args.id}.`);
    }

    this.cron.emitDeleted(args.id, this.scopeContext.agentId);

    return okTextToolReturn(ctx, `Deleted cron job ${args.id}.`);
  }
}
