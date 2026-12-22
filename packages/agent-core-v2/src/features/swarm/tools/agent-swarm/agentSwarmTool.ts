import type {
  ToolExecuteContext,
  ToolPrepareContext,
  ToolPreparation,
  ToolReturn,
  ToolStoppingContext,
} from '@moonshot-ai/core/tool/types';
import type { AgentToolContext, AgentToolFields } from '#/agent/toolExecutor/toolExecutor';
import { textToolContent } from '@moonshot-ai/core/tool/tool-executor';
import {
  failedToolReturn,
  stopPreparedTool,
  textToolReturn,
} from '#/agent/toolExecutor/toolPrepared';
import { ToolAccesses } from '#/tool/toolContract';
import { userCancellationReason } from '#/_base/utils/abort';
import { Error2, ErrorCodes } from '#/errors';
import { toInputJsonSchema } from '#/tool/input-schema';
import { IConfigService } from '#/app/config/config';
import { ISessionSwarmService, type SessionSwarmTask } from '#/features/swarm/session/sessionSwarm';
import { resolveSwarmMaxConcurrency } from '#/features/swarm/session/agentRunBatch';
import { resolveSwarmTimeoutMs } from '#/features/swarm/configSection';
import { ISessionSubagentService } from '#/features/subagent/session/subagent';
import type { SubagentSpawnPlan } from '#/features/subagent/session/spawn';
import { IAgentScopeContext } from '#/agent/scopeContext/scopeContext';
import {
  AgentSwarmToolInputSchema,
  IAgentSwarmTool,
  MAX_AGENT_SWARM_SUBAGENTS,
  SWARM_RESUME_ONLY_WITH_MODEL_UNAVAILABLE,
  type AgentSwarmPrepared,
  type AgentSwarmToolInput,
} from './agent-swarm';
import AGENT_SWARM_DESCRIPTION from './agent-swarm.md?raw';

const DEFAULT_SUBAGENT_TYPE = 'coder';
const LAUNCH_SUMMARY_MAX_LISTED = 20;

const AGENT_SWARM_PARAMETERS = toInputJsonSchema(AgentSwarmToolInputSchema);

interface AgentSwarmSpawnSpec {
  readonly kind: 'spawn';
  readonly index: number;
  readonly item: string;
  readonly prompt: string;
  readonly profileName: string;
  readonly model?: string;
}

interface AgentSwarmResumeSpec {
  readonly kind: 'resume';
  readonly index: number;
  readonly agentId: string;
  readonly item?: string;
  readonly prompt: string;
}

type AgentSwarmSpec = AgentSwarmSpawnSpec | AgentSwarmResumeSpec;

interface SwarmRunResult {
  readonly spec: AgentSwarmSpec;
  readonly agentId?: string;
  readonly status: 'completed' | 'failed' | 'aborted';
  readonly state?: 'started' | 'not_started';
  readonly result?: string;
  readonly stopReason?: string;
  readonly error?: string;
}

export class AgentSwarmTool implements IAgentSwarmTool {
  declare readonly _serviceBrand: undefined;
  readonly name = 'AgentSwarm' as const;

  get parameters(): Record<string, unknown> {
    return AGENT_SWARM_PARAMETERS;
  }

  private readonly callerAgentId: string;

  constructor(
    @ISessionSwarmService private readonly swarmService: ISessionSwarmService,
    @IAgentScopeContext scopeContext: IAgentScopeContext,
    @IConfigService private readonly config: IConfigService,
    @ISessionSubagentService private readonly subagents: ISessionSubagentService,
  ) {
    this.callerAgentId = scopeContext.agentId;
  }

  get description(): string {
    return AGENT_SWARM_DESCRIPTION;
  }

  prepare({ args }: ToolPrepareContext<AgentSwarmToolInput>): ToolPreparation<AgentSwarmPrepared> {
    const agentCount = (args.tasks?.length ?? 0) + Object.keys(args.resume_agent_ids ?? {}).length;
    return {
      type: 'execute',
      prepared: {
        accesses: ToolAccesses.all(),
        description: `Launching agent swarm: ${args.description}`,
        display: {
          kind: 'agent_call',
          agent_name: `swarm (${agentCount} subagents)`,
          prompt: args.description,
          background: true,
        },
        approvalRule: this.name,
      },
    };
  }

  stopping(context: ToolStoppingContext<AgentToolFields, AgentSwarmPrepared>): void {
    stopPreparedTool(context);
  }

  async execute(
    ctx: ToolExecuteContext<AgentSwarmToolInput, AgentToolContext, AgentToolFields, AgentSwarmPrepared>,
  ): Promise<ToolReturn> {
    let tasks: SessionSwarmTask<AgentSwarmSpec>[];
    try {
      tasks = await this.buildTasks(ctx.args, ctx.call.id);
    } catch (error) {
      return failedToolReturn(error instanceof Error ? error.message : String(error));
    }

    const launchText = renderLaunchAcknowledgement(ctx.args.description, ctx.taskId, tasks);
    const controller = new AbortController();
    const abortBatch = (): void => {
      controller.abort(userCancellationReason());
    };
    ctx.set({ task: { kind: 'agent', description: ctx.args.description } });
    ctx.prepared.stop = () => {
      abortBatch();
    };
    if (ctx.signal.aborted) {
      abortBatch();
    } else {
      ctx.signal.addEventListener('abort', abortBatch, { once: true });
    }

    const detached = ctx.detach(launchText, { content: textToolContent(launchText) });
    if (detached === undefined) {
      ctx.signal.removeEventListener('abort', abortBatch);
      abortBatch();
      return failedToolReturn('AgentSwarm did not start because the tool call was cancelled.');
    }

    const linkedTasks = tasks.map((task) => ({ ...task, signal: controller.signal }));
    try {
      const results = await this.swarmService.run({
        callerAgentId: this.callerAgentId,
        tasks: linkedTasks,
      });
      const report = renderSwarmResults(
        results.map(({ task, ...result }) => ({ spec: task.data, ...result })),
      );
      ctx.write(report);
      return textToolReturn(report);
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      ctx.write(message);
      return failedToolReturn(message);
    } finally {
      ctx.signal.removeEventListener('abort', abortBatch);
    }
  }

  private async buildTasks(
    args: AgentSwarmToolInput,
    toolCallId: string,
  ): Promise<SessionSwarmTask<AgentSwarmSpec>[]> {
    if ((args.tasks?.length ?? 0) === 0 && args.model !== undefined) {
      throw new Error2(ErrorCodes.VALIDATION_FAILED, SWARM_RESUME_ONLY_WITH_MODEL_UNAVAILABLE);
    }
    resolveSwarmMaxConcurrency();
    const timeoutMs = resolveSwarmTimeoutMs(this.config);
    const specs = await createAgentSwarmSpecs(args, (agentId) =>
      this.swarmService.getSwarmItem({ callerAgentId: this.callerAgentId, agentId }),
    );

    const plans = new Map<string, SubagentSpawnPlan>();
    for (const spec of specs) {
      if (spec.kind !== 'spawn') continue;
      const key = `${spec.profileName}\n${spec.model ?? ''}`;
      if (!plans.has(key)) {
        plans.set(
          key,
          await this.subagents.planSpawn({
            callerAgentId: this.callerAgentId,
            profileName: spec.profileName,
            model: spec.model,
          }),
        );
      }
    }

    return specs.map((spec) => {
      const common = {
        data: spec,
        parentToolCallId: toolCallId,
        prompt: spec.prompt,
        swarmIndex: spec.index,
        runInBackground: false,
        timeout: timeoutMs,
      };
      if (spec.kind === 'resume') {
        return {
          ...common,
          kind: 'resume' as const,
          profileName: 'subagent',
          resumeAgentId: spec.agentId,
          description: `${args.description} #${String(spec.index)} (resume)`,
          swarmItem: spec.item,
        };
      }
      return {
        ...common,
        kind: 'spawn' as const,
        profileName: spec.profileName,
        description: spec.item || childDescription(args.description, spec.index, spec.profileName),
        swarmItem: spec.item || childDescription(args.description, spec.index, spec.profileName),
        plan: plans.get(`${spec.profileName}\n${spec.model ?? ''}`)!,
      };
    });
  }
}

async function createAgentSwarmSpecs(
  args: AgentSwarmToolInput,
  getResumeItem: (agentId: string) => Promise<string | undefined>,
): Promise<AgentSwarmSpec[]> {
  const resumeEntries = Object.entries(args.resume_agent_ids ?? {}).map(([agentId, prompt]) => ({
    agentId: agentId.trim(),
    prompt: prompt.trim(),
  }));
  const tasks = (args.tasks ?? []).map((task) => ({
    prompt: task.prompt.trim(),
    description: normalizeOptionalString(task.description),
    subagentType: normalizeOptionalString(task.subagent_type) ?? normalizeOptionalString(args.subagent_type) ?? DEFAULT_SUBAGENT_TYPE,
    model: normalizeOptionalString(task.model) ?? normalizeOptionalString(args.model),
  }));
  const totalCount = resumeEntries.length + tasks.length;
  if (totalCount === 0) {
    throw new Error2(
      ErrorCodes.VALIDATION_FAILED,
      'AgentSwarm requires at least one task in tasks unless resume_agent_ids is provided.',
    );
  }
  if (totalCount > MAX_AGENT_SWARM_SUBAGENTS) {
    throw new Error2(
      ErrorCodes.VALIDATION_FAILED,
      `AgentSwarm supports at most ${String(MAX_AGENT_SWARM_SUBAGENTS)} subagents.`,
      { details: { total: totalCount, max: MAX_AGENT_SWARM_SUBAGENTS } },
    );
  }

  const seenPrompts = new Map<string, number>();
  for (let i = 0; i < tasks.length; i += 1) {
    const prompt = tasks[i]!.prompt;
    const previous = seenPrompts.get(prompt);
    if (previous !== undefined) {
      throw new Error2(
        ErrorCodes.VALIDATION_FAILED,
        `Duplicate prompts in tasks ${String(previous)} and ${String(i + 1)}. Give each new subagent a distinct prompt.`,
      );
    }
    seenPrompts.set(prompt, i + 1);
  }

  const specs: AgentSwarmSpec[] = [];
  for (const entry of resumeEntries) {
    specs.push({
      kind: 'resume',
      index: specs.length + 1,
      agentId: entry.agentId,
      item: await getResumeItem(entry.agentId),
      prompt: entry.prompt,
    });
  }
  for (let i = 0; i < tasks.length; i += 1) {
    const task = tasks[i]!;
    specs.push({
      kind: 'spawn',
      index: specs.length + 1,
      item: task.description ?? shortPromptLabel(task.prompt),
      prompt: task.prompt,
      profileName: task.subagentType,
      ...(task.model === undefined ? {} : { model: task.model }),
    });
  }
  return specs;
}

function shortPromptLabel(prompt: string): string {
  const line = prompt.split(/\r?\n/).map((l) => l.trim()).find((l) => l.length > 0) ?? prompt;
  return line.length > 60 ? `${line.slice(0, 59)}…` : line;
}

function childDescription(swarmDescription: string, index: number, profileName: string): string {
  return `${swarmDescription} #${String(index)} (${profileName})`;
}

function renderLaunchAcknowledgement(
  description: string,
  taskId: string,
  tasks: readonly SessionSwarmTask<AgentSwarmSpec>[],
): string {
  const lines = [
    `Agent swarm "${description}" started in the background (${String(tasks.length)} subagent${tasks.length === 1 ? '' : 's'} queued/launching).`,
    `task_id: ${taskId}`,
  ];
  for (const task of tasks.slice(0, LAUNCH_SUMMARY_MAX_LISTED)) {
    const spec = task.data;
    if (spec.kind === 'resume') {
      lines.push(`- #${String(spec.index)} resume ${spec.agentId}: ${task.prompt.split('\n')[0]?.slice(0, 100) ?? ''}`);
    } else if (task.kind === 'spawn') {
      lines.push(
        `- #${String(spec.index)} [${task.plan.profileName} · ${task.plan.model}] ${task.description}`,
      );
    }
  }
  if (tasks.length > LAUNCH_SUMMARY_MAX_LISTED) {
    lines.push(`- ... and ${String(tasks.length - LAUNCH_SUMMARY_MAX_LISTED)} more`);
  }
  lines.push(
    'All subagents run in background; results arrive in a task notification when the whole batch finishes. Continue with other work or respond to the user without fabricating results. Use TaskOutput(task_id="' + taskId + '", timeout=0) to check progress or read the full report, TaskStop(task_id="' + taskId + '") to stop the batch.',
  );
  return lines.join('\n');
}

function renderSwarmResults(results: readonly SwarmRunResult[]): string {
  const completed = results.filter((result) => result.status === 'completed').length;
  const failed = results.filter((result) => result.status === 'failed').length;
  const aborted = results.filter((result) => result.status === 'aborted').length;
  const shouldRenderResumeHint =
    results.some((result) => result.status !== 'completed' || result.stopReason !== undefined) &&
    results.some((result) => result.agentId !== undefined);
  const lines = [
    '<agent_swarm_result>',
    `<summary>${renderSwarmSummary(completed, failed, aborted)}</summary>`,
  ];

  if (shouldRenderResumeHint) {
    lines.push(
      '<resume_hint>Call AgentSwarm with resume_agent_ids using the agent_id values in this result to continue unfinished work.</resume_hint>',
    );
  }

  for (const result of results) {
    const agentId = result.agentId === undefined ? '' : ` agent_id="${result.agentId}"`;
    const mode = result.spec.kind === 'resume' ? ' mode="resume"' : '';
    const item = result.spec.item === undefined ? '' : ` item="${escapeXmlAttribute(result.spec.item)}"`;
    const type =
      result.spec.kind === 'spawn'
        ? ` subagent_type="${escapeXmlAttribute(result.spec.profileName)}"`
        : '';
    const model = result.spec.kind === 'spawn' && result.spec.model !== undefined
      ? ` model="${escapeXmlAttribute(result.spec.model)}"`
      : '';
    const state = result.state === undefined ? '' : ` state="${result.state}"`;
    const stopReason =
      result.stopReason === undefined ? '' : ` stop_reason="${escapeXmlAttribute(result.stopReason)}"`;
    const body = result.status === 'completed' ? (result.result ?? '') : (result.error ?? 'unknown error');
    lines.push(
      `<subagent${mode}${agentId}${item}${type}${model}${state} outcome="${result.status}"${stopReason}>${body}</subagent>`,
    );
  }

  lines.push('</agent_swarm_result>');
  return lines.join('\n');
}

function normalizeOptionalString(value: string | undefined): string | undefined {
  if (value === undefined) return undefined;
  const trimmed = value.trim();
  return trimmed.length > 0 ? trimmed : undefined;
}

function renderSwarmSummary(completed: number, failed: number, aborted = 0): string {
  const parts: string[] = [];
  if (completed > 0) parts.push(`completed: ${String(completed)}`);
  if (failed > 0) parts.push(`failed: ${String(failed)}`);
  if (aborted > 0) parts.push(`aborted: ${String(aborted)}`);
  return parts.join(', ');
}

function escapeXmlAttribute(value: string): string {
  return value
    .replaceAll('&', '&amp;')
    .replaceAll('"', '&quot;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;');
}
