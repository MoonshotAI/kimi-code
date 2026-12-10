import { type ToolExecution } from '#/tool/toolContract';
import { toInputJsonSchema } from '#/tool/input-schema';
import { IAgentScopeContext } from '#/agent/scopeContext/scopeContext';
import { IAgentCronService } from '#/features/cron/cronService';

import { CRON_MAIN_AGENT_ONLY, mainAgentOnlyExecution } from '#/agent/tools/mainAgentOnly';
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

  resolveExecution(args: CronDeleteInput): ToolExecution {
    const denied = mainAgentOnlyExecution(this.scopeContext, CRON_MAIN_AGENT_ONLY);
    if (denied !== undefined) return denied;
    if (!ID_PATTERN.test(args.id)) {
      return {
        isError: true,
        output: `Invalid cron job id ${JSON.stringify(
          args.id,
        )} — must be a ULID.`,
      };
    }

    return {
      description: `Deleting cron ${args.id}`,
      approvalRule: this.name,
      execute: async () => {
        if (this.cron.getTask(args.id) === undefined) {
          return {
            isError: true,
            output: `No cron job with id ${args.id}.`,
          };
        }

        await this.cron.cancelSchedule(args.id);
        this.cron.emitDeleted(args.id, this.scopeContext.agentId);

        return {
          output: `Deleted cron job ${args.id}.`,
          isError: false,
        };
      },
    };
  }
}
