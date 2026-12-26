import type { ToolExecuteContext, ToolPrepareContext, ToolPreparation, ToolReturn } from '@moonshot-ai/core/tool/types';
import { BugIndicatingError } from '#/errors';
import type { AgentToolContext, AgentToolFields } from '#/agent/toolExecutor/toolExecutor';
import {
  failedToolReturn,
  okTextToolReturn,
  syntheticToolFailure,
  type AgentToolPrepared,
} from '#/agent/toolExecutor/toolPrepared';
import { toInputJsonSchema } from '#/tool/input-schema';
import { literalRulePattern } from '#/tool/rule-match';
import { IAgentScopeContext } from '#/agent/scopeContext/scopeContext';
import { IAgentCronService } from '#/features/cron/cronService';
import { computeNextCronRun, cronToHuman, hasFireWithinYears, parseCronExpression, type ParsedCronExpression } from '#/features/cron/internal/cron-expr';
import { formatLocalIsoWithOffset } from '#/features/cron/internal/format';

import {
  ICronCreateTool,
  CronCreateInputSchema,
  MAX_CRON_JOBS_PER_SESSION,
  MAX_PROMPT_BYTES,
  type CronCreateInput,
  type CronCreateOutput,
} from './cron-create';
import { CRON_MAIN_AGENT_ONLY, mainAgentOnlyPreparation } from '#/agent/tools/mainAgentOnly';
import CRON_CREATE_DESCRIPTION from './cron-create.md?raw';

const ONE_SHOT_MAX_FUTURE_MS = 350 * 24 * 60 * 60 * 1000;

export interface CronCreatePrepared extends AgentToolPrepared {
  readonly normalizedCron: string;
  readonly recurring: boolean;
  readonly prompt: string;
  readonly parsed: ParsedCronExpression | null;
}

export class CronCreateTool implements ICronCreateTool {
  declare readonly _serviceBrand: undefined;

  readonly name = 'CronCreate' as const;
  readonly description = CRON_CREATE_DESCRIPTION;
  readonly parameters: Record<string, unknown> = toInputJsonSchema(
    CronCreateInputSchema,
  );

  constructor(
    @IAgentCronService private readonly cron: IAgentCronService,
    @IAgentScopeContext private readonly scopeContext: IAgentScopeContext,
  ) {}

  prepare({ args }: ToolPrepareContext<CronCreateInput>): ToolPreparation<CronCreatePrepared> {
    const normalizedCron = args.cron.trim().split(/\s+/).join(' ');
    const recurring = args.recurring !== false;
    const base: CronCreatePrepared = {
      approvalRule: this.name,
      normalizedCron,
      recurring,
      prompt: args.prompt,
      parsed: null,
    };
    const denied = mainAgentOnlyPreparation(this.scopeContext, CRON_MAIN_AGENT_ONLY, base);
    if (denied !== undefined) return denied;
    if (this.cron.isDisabled()) {
      return syntheticToolFailure('Cron scheduling is disabled (KIMI_DISABLE_CRON=1).', base);
    }

    let parsed: ParsedCronExpression;
    try {
      parsed = parseCronExpression(normalizedCron);
    } catch (err) {
      return syntheticToolFailure(
        `Invalid cron expression: ${err instanceof Error ? err.message : String(err)}`,
        base,
      );
    }

    const prepared: CronCreatePrepared = { ...base, parsed };
    const nowAtPrepare = this.cron.now();
    if (!hasFireWithinYears(parsed, 5, nowAtPrepare)) {
      return syntheticToolFailure(
        `Cron expression ${JSON.stringify(normalizedCron)} has no fire within 5 years; refusing to schedule.`,
        prepared,
      );
    }

    if (this.cron.list().length >= MAX_CRON_JOBS_PER_SESSION) {
      return syntheticToolFailure(capReachedMessage(), prepared);
    }

    const byteLen = Buffer.byteLength(args.prompt, 'utf8');
    if (byteLen > MAX_PROMPT_BYTES) {
      return syntheticToolFailure(
        `Prompt exceeds ${String(MAX_PROMPT_BYTES)} bytes (got ${String(byteLen)}).`,
        prepared,
      );
    }

    if (!recurring) {
      const firstFire = computeNextCronRun(parsed, nowAtPrepare);
      if (firstFire !== null && firstFire - nowAtPrepare > ONE_SHOT_MAX_FUTURE_MS) {
        return syntheticToolFailure(
          `One-shot cron ${JSON.stringify(normalizedCron)} would not fire until ${formatLocalIsoWithOffset(firstFire)} (more than a year out). If you meant "today" or a near date, the pinned day/month has already passed this year — pick a future date or use wildcards.`,
          prepared,
        );
      }
    }

    return {
      type: 'execute',
      prepared: {
        ...prepared,
        description: recurring
          ? `Scheduling cron ${normalizedCron}`
          : `Scheduling one-shot ${normalizedCron}`,
        approvalRule: literalRulePattern(
          this.name,
          JSON.stringify({
            cron: normalizedCron,
            prompt: args.prompt,
            recurring,
          }),
        ),
      },
    };
  }

  execute(
    ctx: ToolExecuteContext<CronCreateInput, AgentToolContext, AgentToolFields, CronCreatePrepared>,
  ): ToolReturn {
    const { prepared } = ctx;
    const { normalizedCron, recurring, prompt, parsed } = prepared;
    if (parsed === null) throw new BugIndicatingError('CronCreate execution requires a parsed cron expression');
    const nowMs = this.cron.now();

    if (this.cron.list().length >= MAX_CRON_JOBS_PER_SESSION) {
      return failedToolReturn(capReachedMessage());
    }

    const task = this.cron.addTask({
      cron: normalizedCron,
      prompt,
      recurring,
    });

    const ideal = computeNextCronRun(parsed, nowMs);
    const nextFireAt =
      ideal === null ? null : this.cron.computeDisplayNextFire(task, parsed, ideal);

    const humanSchedule = cronToHuman(parsed);

    this.cron.emitScheduled(task, this.scopeContext.agentId);

    const output: CronCreateOutput = {
      id: task.id,
      cron: normalizedCron,
      humanSchedule,
      recurring,
      nextFireAt,
    };

    return okTextToolReturn(ctx, formatOutput(output));
  }
}

function capReachedMessage(): string {
  return `Cron job cap reached (max ${String(MAX_CRON_JOBS_PER_SESSION)} per session).`;
}

function formatOutput(o: CronCreateOutput): string {
  const lines = [
    `id: ${o.id}`,
    `cron: ${o.cron}`,
    `humanSchedule: ${o.humanSchedule}`,
    `recurring: ${String(o.recurring)}`,
    `nextFireAt: ${
      o.nextFireAt === null ? 'null' : formatLocalIsoWithOffset(o.nextFireAt)
    }`,
  ];
  return lines.join('\n');
}
