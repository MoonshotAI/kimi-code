import { readFile } from 'node:fs/promises';
import { join } from 'node:path';

import { textToolContent } from '@moonshot-ai/core/tool/tool-executor';
import type {
  ToolExecuteContext,
  ToolPrepareContext,
  ToolPreparation,
  ToolReturn,
  ToolStoppingContext,
} from '@moonshot-ai/core/tool/types';
import type { AgentContext } from '#/agent/agentContext/agentContext';
import { IAgentLoopService } from '#/agent/loop/loop';
import { ToolsSettled } from '#/agent/loop/turnOps';
import { type ProfileUpdateData } from '#/agent/profile/profile';
import { IAgentScopeContext } from '#/agent/scopeContext/scopeContext';
import { IAgentPermissionModeService } from '#/agent/permissionMode/permissionMode';
import { IAgentToolActivationService } from '#/agent/toolActivation/toolActivation';
import {
  type AgentCoreTool,
  type AgentToolContext,
  type AgentToolFields,
  IAgentToolExecutorService,
} from '#/agent/toolExecutor/toolExecutor';
import {
  stopPreparedTool,
  failedToolReturn,
  syntheticToolFailure,
  textToolReturn,
  timedToolReturn,
  type AgentToolPrepared,
} from '#/agent/toolExecutor/toolPrepared';
import {
  GitError,
  MISSIONS_DIR,
  TOWER_NAME,
  TowerProtocolError,
  TowerStore,
  WORKTREES_DIR,
  isReservedTowerAgentName,
  missionFileName,
  parseFrontmatter,
  resolveMissionByBranch,
  tryGit,
  type TowerInboxItem,
  type TowerMission,
  type TowerState,
} from '#/features/tower/protocol/index';
import { IAgentTowerService, TOWER_WORKER_PROFILE } from '#/features/tower/tower';
import { isHandoverWorkerSpawnAllowed } from '#/features/tower/handover';
import { ITowerRateLimitService } from '#/features/tower/towerRateLimit';
import { intersectTowerWorkerToolPolicy } from '#/features/tower/workerProfile';
import { IConfigService } from '#/app/config/config';
import { IEventDispatcher } from '#/state/eventDispatcher';
import { toInputJsonSchema } from '#/tool/input-schema';
import { IAgentLifecycleService, MAIN_AGENT_ID } from '#/session/agentLifecycle/agentLifecycle';
import { subagentLabels } from '#/session/agentLifecycle/subagentMetadata';
import { ISessionContext } from '#/session/sessionContext/sessionContext';
import {
  resolveSubagentBinding,
  resolveSubagentTimeoutMs,
  wrapSubagentModelError,
} from '#/features/subagent/session/configSection';
import { emitAgentRunSpawned, mirrorAgentRun } from '#/features/subagent/session/mirrorAgentRun';
import { trackSubagentSpawnFailed } from '#/features/subagent/session/secondaryModelTelemetry';
import { ISessionSubagentService } from '#/features/subagent/session/subagent';

import type { SubagentHandle } from '#/features/subagent/tools/agent/agentTool';

import { newTowerStore, runningTowerAgentIds, TOWER_MAIN_AGENT_ONLY, TOWER_MODE_USER_ENABLED_ONLY } from './support';
import { TowerSpawnInputSchema, type TowerSpawnInput } from '../schemas';
import { IProviderCatalogService } from '#/features/providerCatalog/catalog/providerCatalogService';

type SubagentBinding = ReturnType<typeof resolveSubagentBinding>;

const REVIEW_REQUEST_SCAN_LIMIT = 50;
const REVIEW_HISTORY_ROUNDS = 5;
const REVIEW_EXCERPT_MAX_CHARS = 8000;

function stopReasonText(reason: unknown): string {
  if (typeof reason === 'string') return reason;
  if (reason instanceof Error) return reason.message;
  if (reason === undefined || reason === null) return 'Tower agent stopped';
  if (typeof reason === 'object') {
    const message = (reason as { readonly message?: unknown }).message;
    if (typeof message === 'string' && message.length > 0) return message;
    try {
      const json = JSON.stringify(reason);
      if (json !== undefined) return json;
    } catch {
      return 'Tower agent stopped';
    }
  }
  if (typeof reason === 'number' || typeof reason === 'boolean' || typeof reason === 'bigint') {
    return String(reason);
  }
  return 'Tower agent stopped';
}

function truncateSection(text: string, maxChars: number): string {
  if (text.length <= maxChars) return text;
  return `${text.slice(0, maxChars)}\n…(truncated)`;
}

function sameToolList(a: readonly string[] | undefined, b: readonly string[] | undefined): boolean {
  if (a === b) return true;
  if (a === undefined || b === undefined) return false;
  return a.length === b.length && a.every((value, index) => value === b[index]);
}

async function reviewExcerpt(store: TowerStore, file: string): Promise<string> {
  const { body } = parseFrontmatter(await readFile(store.abs(file), 'utf8'));
  return truncateSection(body.trim(), REVIEW_EXCERPT_MAX_CHARS);
}

function resolveSpawnBinding(
  config: IConfigService,
  modelCatalog: IProviderCatalogService,
  args: TowerSpawnInput,
  own: { modelAlias: string; thinkingLevel: string },
): SubagentBinding {
  if (args.kind === 'reviewer' && args.model === undefined) {
    return { model: own.modelAlias, thinking: own.thinkingLevel, modelSource: 'inherited' };
  }
  return resolveSubagentBinding(config, modelCatalog, own, args.model);
}

async function findCompletionReport(
  store: TowerStore,
  author: string,
  subject: 'review-request' | 'acceptance-request' = 'review-request',
): Promise<TowerInboxItem | undefined> {
  return (await store.readInbox(TOWER_NAME, REVIEW_REQUEST_SCAN_LIMIT)).find(
    (item) => item.from === author && item.subject.startsWith(subject),
  );
}

interface TowerSpawnStopContext {
  readonly reason: unknown;
  readonly abandon: (result?: ToolReturn) => void;
}

export interface TowerSpawnPrepared extends AgentToolPrepared {
  stop?: (context: TowerSpawnStopContext) => void;
}

export class TowerSpawnOp implements AgentCoreTool<TowerSpawnInput, TowerSpawnPrepared> {
  readonly name = 'TowerSpawn' as const;
  readonly description = 'Spawn a tower worker or reviewer agent';
  readonly parameters: Record<string, unknown> = toInputJsonSchema(TowerSpawnInputSchema);

  private readonly callerAgentId: string;

  constructor(
    @IAgentTowerService private readonly tower: IAgentTowerService,
    @ITowerRateLimitService private readonly rateLimit: ITowerRateLimitService,
    @ISessionContext private readonly sessionContext: ISessionContext,
    @IAgentScopeContext scopeContext: IAgentScopeContext,
    @IAgentLifecycleService private readonly agentLifecycle: IAgentLifecycleService,
    @ISessionSubagentService private readonly subagents: ISessionSubagentService,
    @IAgentLoopService private readonly profile: IAgentLoopService,
    @IConfigService private readonly config: IConfigService,
    @IProviderCatalogService private readonly modelCatalog: IProviderCatalogService,
    @IAgentToolExecutorService private readonly tasks: IAgentToolExecutorService,
  ) {
    this.callerAgentId = scopeContext.agentId;
  }

  prepare({ args }: ToolPrepareContext<TowerSpawnInput>): ToolPreparation<TowerSpawnPrepared> {
    if (this.callerAgentId !== MAIN_AGENT_ID) {
      return syntheticToolFailure(TOWER_MAIN_AGENT_ONLY, { approvalRule: this.name });
    }
    return {
      type: 'execute',
      prepared: {
        description: `Spawning tower ${args.kind} "${args.name}"`,
        approvalRule: this.name,
      },
    };
  }

  stopping(context: ToolStoppingContext<AgentToolFields, TowerSpawnPrepared>): void {
    stopPreparedTool(context);
  }

  private newStore(): TowerStore {
    return newTowerStore(this.sessionContext);
  }

  async execute(
    ctx: ToolExecuteContext<TowerSpawnInput, AgentToolContext, AgentToolFields, TowerSpawnPrepared>,
  ): Promise<ToolReturn> {
    const { args, call, signal, taskId, prepared } = ctx;
    const toolCallId = call.id;
    let pendingSpawnAbort: AbortController | undefined;
    try {
      if (!this.tower.isActive) {
        return timedToolReturn(ctx, failedToolReturn(TOWER_MODE_USER_ENABLED_ONLY));
      }
      const store = this.newStore();
      const state = await store.load();

      if (args.name.trim().length === 0 || args.name.trim() !== args.name) {
        return timedToolReturn(ctx, failedToolReturn(`tower agent name "${args.name}" must not be blank or carry surrounding whitespace`));
      }

      if (isReservedTowerAgentName(args.name)) {
        return timedToolReturn(ctx, failedToolReturn(`tower agent name "${args.name}" is reserved by the tower protocol — pick a different name`));
      }

      const existing = store.findByName(state, args.name);
      if (existing !== undefined) {
        return timedToolReturn(ctx, failedToolReturn(
          `tower agent "${args.name}" is already registered (agent_id: ${existing.agentId}, kind: ${existing.kind}) — ` +
          (existing.kind === 'worker'
            ? `resume it instead of spawning a duplicate: Agent(resume="${existing.agentId}", run_in_background=true, prompt="...") — foreground is only the fallback when background task tools are unavailable`
            : 'a reviewer is one-shot: diagnose the previous round and spawn a fresh reviewer with a new name instead of resuming a roster agent'),
        ));
      }

      let mission: TowerMission | undefined;
      let reviewTarget: string | undefined;
      if (args.kind === 'worker') {
        const missionId = args.mission_id;
        if (missionId === undefined) {
          return timedToolReturn(ctx, failedToolReturn('worker spawns require mission_id'));
        }
        mission = state.missions.find((candidate) => candidate.id === missionId);
        if (mission === undefined) {
          const known = state.missions.map((candidate) => candidate.id).join(', ');
          return timedToolReturn(ctx, failedToolReturn(`unknown mission "${missionId}" — known missions: ${known.length > 0 ? known : '(none planned yet)'}`));
        }
        if (mission.status === 'merged' || mission.status === 'abandoned') {
          return timedToolReturn(ctx, failedToolReturn(`mission ${mission.id} is ${mission.status} — terminal missions cannot spawn workers; no worktree or agent was created`));
        }
        if (!isHandoverWorkerSpawnAllowed(state.handover, Date.now())) {
          return timedToolReturn(
            ctx,
            failedToolReturn(
              'handover mode has reached its deadline (closing phase) — new worker spawns are disabled so the run can converge; finish and merge verified in-flight work, record remaining directions in .tower/HANDOVER.md, and call tower.handover.stop when ready',
            ),
          );
        }
        const assigned = mission;
        const runningIds = runningTowerAgentIds(this.tasks);
        const busyOwner = state.roster.agents.find((agent) => {
          if (agent.kind !== 'worker' || agent.diedAt !== undefined) return false;
          if (agent.missionId !== assigned.id && agent.worktree !== assigned.worktree) return false;
          if (runningIds.has(agent.agentId)) return true;
          return (
            this.agentLifecycle
              .handleOf(agent.agentId)
              ?.accessor.get(IAgentLoopService).snapshot().state === 'running'
          );
        });
        if (busyOwner !== undefined) {
          return timedToolReturn(ctx, failedToolReturn(
            `mission ${assigned.id} already has live worker "${busyOwner.name}" (agent_id: ${busyOwner.agentId}) running in worktree "${assigned.worktree}" — ` +
            `spawning another worker would race edits and commits in the same worktree; steer it with tower.send({ to: "${busyOwner.name}", ... }) ` +
            `or resume it in the background (Agent(resume="${busyOwner.agentId}", run_in_background=true)) instead`,
          ));
        }
      } else {
        reviewTarget = args.review_target;
        if (reviewTarget === undefined) {
          return timedToolReturn(ctx, failedToolReturn('reviewer spawns require review_target'));
        }
      }
      const own = this.profile.data();
      if (args.model !== undefined && own.modelAlias === undefined) {
        return timedToolReturn(ctx, failedToolReturn('Caller agent has no model bound'));
      }
      let binding: SubagentBinding | undefined;
      try {
        binding =
          own.modelAlias === undefined
            ? undefined
            : resolveSpawnBinding(this.config, this.modelCatalog, args, {
                modelAlias: own.modelAlias,
                thinkingLevel: own.thinkingLevel,
              });
      } catch (error) {
        const requester = this.agentLifecycle.handleOf(this.callerAgentId);
        if (requester !== undefined) {
          trackSubagentSpawnFailed(
            requester,
            this.config,
            this.modelCatalog,
            {
              profileName: TOWER_WORKER_PROFILE,
              callerModel: own.modelAlias,
              requestedModel: args.model,
            },
            error,
          );
        }
        return timedToolReturn(ctx, failedToolReturn(error instanceof Error ? error.message : String(error)));
      }

  const notes: string[] = [];
  if (mission !== undefined) {
    try {
      const { branch, worktree } = mission;
      const added = await this.tower.withBranchLease(branch, () =>
        store.addWorktree(worktree, branch, state.base, { signal }),
      );
      if (added.spawnBase !== undefined) {
        await store.updateMission(
          TOWER_NAME,
          mission.id,
          { spawnBase: added.spawnBase },
          { silent: true },
        );
        mission = { ...mission, spawnBase: added.spawnBase };
        notes.push(
          `base snapshot: ${added.spawnBase.slice(0, 7)} — the base checkout had uncommitted changes; they are committed as the branch's first commit (the checkout itself was left untouched)`,
        );
      }
    } catch (error) {
      if (error instanceof TowerProtocolError || signal.aborted) throw error;
      notes.push(
        `worktree setup warning (continuing): ${error instanceof Error ? error.message : String(error)}`,
      );
    }
  }

  const reviewMission =
    reviewTarget !== undefined ? resolveMissionByBranch(state, reviewTarget) : undefined;
  const reviewTargetTip =
    reviewTarget === undefined
      ? undefined
      : ((await tryGit(store.repoRoot, ['rev-parse', reviewTarget])) ?? undefined);
  const prompt = await this.buildPrompt(
    args,
    store,
    state,
    mission,
    reviewTarget,
    reviewMission,
    reviewTargetTip,
  );
  const description =
    mission !== undefined
      ? `${mission.id} ${args.name}: ${mission.title}`
      : reviewMission !== undefined
        ? `${reviewMission.id} review: ${reviewTarget ?? ''}`
        : `review ${args.name}: ${reviewTarget ?? ''}`;

  const gate = this.rateLimit.acquire();
  if (!gate.ok) {
    return timedToolReturn(ctx, failedToolReturn(gate.reason));
  }
  let slotHeld = true;
  try {
    const controller = new AbortController();
    let createdContext: AgentContext;
    try {
      createdContext = await this.createWorker(binding);
    } catch (error) {
      return timedToolReturn(ctx, failedToolReturn(`tower spawn failed: ${error instanceof Error ? error.message : String(error)}`));
    }
    const createdAgentId = createdContext.agentId;

    try {
      await store.registerSpawnedAgent(
        {
          name: args.name,
          agentId: createdAgentId,
          sessionId: this.sessionContext.sessionId,
          kind: args.kind,
          missionId: mission?.id,
          reviewTarget,
          ...(reviewTargetTip === undefined ? {} : { reviewTargetTip }),
          reviewMissionId: reviewMission?.id,
          worktree: mission?.worktree,
          branch: mission?.branch,
          spawnedAt: new Date().toISOString(),
        },
        mission === undefined ? undefined : { id: mission.id, owner: args.name },
      );
      await store.appendLog(
        TOWER_NAME,
        'spawn',
        {
          name: args.name,
          kind: args.kind,
          agent: createdAgentId,
          mission: mission?.id,
          target: reviewTarget,
          model: binding?.model,
        },
        mission !== undefined
          ? join(MISSIONS_DIR, missionFileName(mission.id, mission.slug))
          : undefined,
      );
    } catch (error) {
      controller.abort(error);
      await this.agentLifecycle.remove(createdContext).catch(() => {});
      await store
        .markAgentDied(
          createdAgentId,
          'failed',
          error instanceof Error ? error.message : String(error),
          this.sessionContext.sessionId,
        )
        .then(
          () => undefined,
          () => undefined,
        );
      throw error;
    }

    let handle: SubagentHandle;
    {
      const abortBeforeStart = (): void => {
        controller.abort(signal.reason);
      };
      if (signal.aborted) abortBeforeStart();
      else signal.addEventListener('abort', abortBeforeStart, { once: true });
      try {
        handle = await this.startWorkerTurn(
          createdContext,
          prompt,
          description,
          toolCallId,
          controller,
          binding,
        );
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error);
        controller.abort(error);
        await store
          .markAgentDied(createdAgentId, 'failed', message, this.sessionContext.sessionId)
          .then(
            () => undefined,
            () => undefined,
          );
        return timedToolReturn(ctx, failedToolReturn(`tower spawn failed: ${message}`));
      } finally {
        signal.removeEventListener('abort', abortBeforeStart);
      }
    }
    pendingSpawnAbort = controller;

    const timeoutMs = resolveSubagentTimeoutMs(this.config);
    let timedOut = false;
    let stopReason: string | undefined;
    let forceHandle: ReturnType<typeof setTimeout> | undefined;
    const setFields = (): void => {
      ctx.set({
        task: {
          kind: 'agent',
          description,
          agentId: handle.agentId,
          subagentType: handle.profileName,
          parentToolCallId: toolCallId,
          model: handle.model,
          thinkingEffort: handle.thinkingEffort,
          timeoutMs,
          timedOut: timedOut || undefined,
          stopReason,
        },
      });
    };
    setFields();
    const timeoutHandle =
      timeoutMs > 0
        ? setTimeout(() => {
            timedOut = true;
            stopReason = 'Timed out';
            controller.abort(stopReason);
          }, timeoutMs)
        : undefined;
    timeoutHandle?.unref?.();
    prepared.stop = ({ reason, abandon }) => {
      stopReason = stopReasonText(reason);
      controller.abort(reason);
      this.cancelOrphanedWorkerTurns(handle.agentId, stopReason);
      forceHandle = setTimeout(() => {
        setFields();
        abandon(failedToolReturn(stopReason ?? 'Tower agent stopped'));
      }, 5_000);
      forceHandle.unref?.();
    };

    const requestAbort = (): void => {
      controller.abort(signal.reason);
    };
    if (signal.aborted) requestAbort();
    else signal.addEventListener('abort', requestAbort, { once: true });
    const completion = handle.completion.then((outcome) => {
      ctx.write(outcome.result);
      return outcome;
    }).finally(() => {
      signal.removeEventListener('abort', requestAbort);
    });
    const settled = completion.then(
      (outcome): ToolReturn => {
        setFields();
        return timedToolReturn(ctx, textToolReturn(outcome.result));
      },
      async (error: unknown): Promise<ToolReturn> => {
        const status = timedOut ? 'timed_out' : signal.aborted ? 'killed' : 'failed';
        stopReason ??= stopReasonText(error);
        this.cancelOrphanedWorkerTurns(handle.agentId, stopReason);
        setFields();
        await store
          .markAgentDied(handle.agentId, status, stopReason, this.sessionContext.sessionId)
          .then(
            () => undefined,
            () => undefined,
          );
        return timedToolReturn(ctx, failedToolReturn(stopReason));
      },
    );
    void settled.finally(() => {
      this.rateLimit.release();
    });
    slotHeld = false;

    const acknowledgement = [
      `name: ${args.name}`,
      `kind: ${args.kind}`,
      `agent_id: ${handle.agentId}`,
      `task_id: ${taskId}`,
      'status: running',
      ...(binding !== undefined ? [`model: ${binding.model}`] : []),
      ...(mission !== undefined
        ? [
            `mission: ${mission.id} — ${mission.title}`,
            `branch: ${mission.branch}`,
            `worktree: ${store.abs(join(WORKTREES_DIR, mission.worktree))}`,
          ]
        : [
            `review_target: ${reviewTarget ?? ''}`,
            ...(reviewTargetTip === undefined ? [] : [`review_tip: ${reviewTargetTip}`]),
          ]),
      ...notes,
      '',
      args.kind === 'worker'
        ? `The worker runs detached in the background; its completion arrives as a notification. Use tower.inbox.list()/tower.status() only when a decision needs them. If it dies, diagnose first: check why it died (the died entry's status/reason, its task state) before reviving. Resume with Agent(resume="${handle.agentId}", run_in_background=true, prompt="...") (foreground only when background task tools are unavailable) or reassign its work only for a transient cause (lost contact, timeout, OOM); a systematic cause (code or environment defect) is fixed or escalated to the human before any revive. A user-stopped worker is never resumed, reassigned, or replaced.`
        : 'The reviewer runs detached in the background; its completion arrives as a notification. If it dies, diagnose first: check the death status/reason and task state. A reviewer is one-shot — do not resume it or another roster agent; after diagnosis, spawn a fresh reviewer only if the mission still needs one. A user-stopped reviewer is never replaced.',
    ].join('\n');
    ctx.onDetach(() => ({ content: textToolContent(acknowledgement) }));
    ctx.detach(acknowledgement, { content: textToolContent(acknowledgement) });
    try {
      return await settled;
    } finally {
      if (timeoutHandle !== undefined) clearTimeout(timeoutHandle);
      if (forceHandle !== undefined) clearTimeout(forceHandle);
    }
  } finally {
    if (slotHeld) this.rateLimit.release();
  }
    } catch (error) {
      pendingSpawnAbort?.abort(error);
      if (error instanceof TowerProtocolError || error instanceof GitError) {
        return timedToolReturn(ctx, failedToolReturn(error.message));
      }
      throw error;
    }
  }

  private cancelOrphanedWorkerTurns(agentId: string, reason: string): void {
    const child = this.agentLifecycle.handleOf(agentId);
    if (child === undefined) return;
    const loop = child.accessor.get(IAgentLoopService);
    for (const entry of loop.snapshot().queue) {
      const promptId = entry.attributes?.promptId;
      if (promptId === undefined) continue;
      const state = loop.promptSnapshot(promptId)?.state;
      if (state === 'completed' || state === 'failed' || state === 'cancelled' || state === 'blocked') {
        continue;
      }
      loop.cancel({ promptId }, reason);
    }
    loop.cancel(undefined, reason);
  }

  private async createWorker(binding: SubagentBinding | undefined): Promise<AgentContext> {
    try {
      const createdContext = await this.agentLifecycle.create({
        binding: {
          profile: TOWER_WORKER_PROFILE,
          model: binding?.model,
          thinking: binding?.thinking,
        },
        labels: subagentLabels(this.callerAgentId),
      });
      const handle = this.agentLifecycle.handleOf(createdContext.agentId)!;
      const workerLoop = handle.accessor.get(IAgentLoopService);
      const workerData = workerLoop.data();
      const next = intersectTowerWorkerToolPolicy(this.profile.data(), workerData);
      const disallowedTools = next.disallowedTools;
      const changed: ProfileUpdateData = {};
      if (
        next.activeToolNames !== undefined &&
        !sameToolList(next.activeToolNames, workerData.activeToolNames)
      ) {
        changed.activeToolNames = next.activeToolNames;
      }
      if (!sameToolList(disallowedTools, workerData.disallowedTools ?? [])) {
        changed.disallowedTools = disallowedTools;
      }
      if (changed.activeToolNames !== undefined || changed.disallowedTools !== undefined) {
        workerLoop.update(changed);
        if (workerLoop.settledTools() !== undefined && workerLoop.loop.state.status === 'idle') {
          const tools = handle
            .accessor.get(IAgentToolActivationService)
            .activeToolDescriptions();
          workerLoop.loop.seedProfile({ ...workerLoop.loop.state.profile, tools: [...tools] });
          await handle
            .accessor.get(IEventDispatcher)
            .dispatch(new ToolsSettled({ agentId: createdContext.agentId, tools: [...tools] }));
        }
      }
      handle.accessor.get(IAgentPermissionModeService).setMode('auto');
      return createdContext;
    } catch (error) {
      if (binding !== undefined) {
        const requester = this.agentLifecycle.handleOf(this.callerAgentId);
        if (requester !== undefined) {
          trackSubagentSpawnFailed(
            requester,
            this.config,
            this.modelCatalog,
            {
              profileName: TOWER_WORKER_PROFILE,
              callerModel: this.profile.data().modelAlias,
              boundModel: binding.model,
            },
            error,
          );
        }
      }
      throw binding === undefined
        ? error
        : wrapSubagentModelError(error, binding.model, this.profile.data().modelAlias);
    }
  }

  private async startWorkerTurn(
    createdContext: AgentContext,
    prompt: string,
    description: string,
    toolCallId: string,
    controller: AbortController,
    binding: SubagentBinding | undefined,
  ): Promise<SubagentHandle> {
    const requester = this.agentLifecycle.handleOf(this.callerAgentId);
    if (requester === undefined) {
      throw new Error(`Caller agent "${this.callerAgentId}" does not exist`);
    }
    const agentId = createdContext.agentId;
    const created = this.agentLifecycle.handleOf(agentId)!;

    emitAgentRunSpawned(requester, agentId, {
      profileName: TOWER_WORKER_PROFILE,
      parentToolCallId: toolCallId,
      description,
      runInBackground: true,
      model: binding?.model,
      modelSource: binding?.modelSource,
    });

    const run = await this.subagents.run(
      createdContext,
      { kind: 'prompt', prompt },
      { signal: controller.signal },
    );
    const mirrored = mirrorAgentRun(requester, run, {
      profileName: TOWER_WORKER_PROFILE,
      prompt,
      signal: controller.signal,
      cancel: (reason) => {
        controller.abort(reason);
      },
    });
    const completion = mirrored.then((r) => ({ result: r.summary, usage: r.usage }));
    void completion.catch(() => {});
    return {
      agentId,
      profileName: TOWER_WORKER_PROFILE,
      model: binding?.model,
      thinkingEffort: created.accessor.get(IAgentLoopService).getEffectiveThinkingLevel(),
      completion,
    };
  }

  private async buildPrompt(
    args: TowerSpawnInput,
    store: TowerStore,
    state: TowerState,
    mission: TowerMission | undefined,
    reviewTarget: string | undefined,
    targetMission: TowerMission | undefined,
    reviewTargetTip?: string,
  ): Promise<string> {
    const extra =
      args.instructions !== undefined && args.instructions.trim().length > 0
        ? `\n\n# Additional instructions from the tower\n${args.instructions.trim()}`
        : '';
    if (mission !== undefined) {
      const missionText = await readFile(
        store.abs(join(MISSIONS_DIR, missionFileName(mission.id, mission.slug))),
        'utf8',
      );
      const worktreeAbs = store.abs(join(WORKTREES_DIR, mission.worktree));
      const workplace =
        `# Your workplace\n` +
        `- Your private git worktree: ${worktreeAbs}\n` +
        `- Your branch: ${mission.branch} (base: ${state.base})\n` +
        (mission.spawnBase !== undefined
          ? `- Your branch starts from snapshot commit ${mission.spawnBase.slice(0, 7)}: the base checkout's uncommitted changes (WIP), captured at spawn so you can build on them. That commit is your foundation — never revert, amend, or claim it as your own work; your own commits go on top of it.\n`
          : '') +
        `- Your working directory is the main checkout, NOT your worktree — address the worktree explicitly: every Read/Write/Edit/Grep/Glob path must be absolute and under ${worktreeAbs}, and every Bash command must \`cd ${worktreeAbs}\` first. A permission guard hard-denies any Write/Edit outside it; reads are unrestricted — you may read the main checkout (${store.repoRoot}) or another agent's worktree when coordination calls for it.\n` +
        (mission.kind === 'survey'
          ? `- Scope — what you investigate (read-only; reserves nothing): ${mission.scope.join(', ')}\n\n`
          : `- Scope — the only files you may change: ${mission.scope.join(', ')}\n\n`);
      if (mission.kind === 'survey') {
        return (
          `You are "${args.name}", a tower worker agent in a multi-agent workspace, assigned a READ-ONLY survey mission.\n\n` +
          workplace +
          `# Your mission\n\n${missionText.trim()}\n\n` +
          `# Read-only discipline\n` +
          '- Your scope marks what you investigate, not what you may change. You MUST NOT modify, add, or delete any file in the repo, and your branch must end with zero commits — a changed file makes the merge gate reject your mission as a read-only violation.\n' +
          '- Your deliverables are knowledge: record findings as tower.mission notes, send summaries to the tower and to dependent agents with tower.send, and file tower.finding for out-of-scope discoveries (all inside TowerExec).\n\n' +
          `# Communication protocol\n` +
          (state.handover !== undefined
            ? '- Ambiguity is escalated to the tower, not to the human: if the mission leaves substantive doubt about what to investigate, tower.send({ to: "tower", subject: "clarify-request", body: what needs pinning down }) BEFORE acting — the tower is the active handover decision-maker and replies to you directly; never ask the user directly.\n\n'
            : '- Ambiguity is escalated, not guessed: if the mission leaves substantive doubt about what to investigate, tower.send({ to: "tower", subject: "clarify-request", body: what needs pinning down }) BEFORE acting — the tower relays to the human; you never ask the user directly.\n\n') +
          `# When the survey is done\n` +
          '1. Call tower.inbox.list() once and fold anything new into your summary, then tower.inbox.ack(...) — tower.complete refuses while unread messages wait in your inbox.\n' +
          '2. Call tower.complete({ report: the full survey result }). It records completed and stores survey-summary to the tower in one protocol flow — do not substitute a tower.mission status patch or a manual tower.send.\n' +
          '3. Finish with a structured final summary: what you covered, key facts with file:line references, open questions.' +
          extra
        );
      }
      const historySection = await this.workerHistorySection(store, mission, args.name);
      return (
        `You are "${args.name}", a tower worker agent in a multi-agent workspace.\n\n` +
        workplace +
        `# Your mission\n\n${missionText.trim()}\n\n` +
        historySection +
        `# Communication protocol\n` +
        '- All protocol calls go through the TowerExec tool (`tower.*`). Found something notable outside your scope? File it with tower.finding instead of fixing it.\n' +
        '- Keep your mission current with tower.mission: task_done as you finish tasks, note for decisions, blocker when stuck.\n' +
        (state.handover !== undefined
          ? '- Ambiguity is escalated to the tower, not to the human: if the mission leaves substantive doubt about what to build or deliver, tower.send({ to: "tower", subject: "clarify-request", body: what needs pinning down }) BEFORE acting — the tower is the active handover decision-maker and replies to you directly; never ask the user directly.\n\n'
          : mission.kind === 'artifact'
            ? '- Ambiguity is escalated, not guessed: if the mission and its Context leave substantive doubt about what to deliver, tower.send({ to: "tower", subject: "clarify-request", body: what needs pinning down }) BEFORE acting — the tower relays to the human; you never ask the user directly.\n\n'
            : '- Ambiguity is escalated, not guessed: if the mission and its Context leave substantive doubt about what to build, tower.send({ to: "tower", subject: "clarify-request", body: what needs pinning down }) BEFORE acting — the tower relays to the human; you never ask the user directly.\n\n') +
        `# When the mission is done\n` +
        (mission.kind === 'artifact'
          ? '1. `git add` + `git commit` every artifact needed for acceptance in the worktree, inside your scope. Uncommitted files are excluded from acceptance and merge.\n'
          : "1. `git add` + `git commit` your mission's changes in the worktree (source files only — no build outputs).\n") +
        `2. Before completing, call tower.inbox.list() once and incorporate anything new into the delivery, then tower.inbox.ack({ message_ids }) — tower.complete refuses while unread messages wait in your inbox. Re-read your mission too (tower.mission({ id: "${mission.id}" }) with no patch fields): the tower may have changed its tasks mid-flight.\n` +
        (mission.kind === 'artifact'
          ? '3. Call tower.complete({ report: what you delivered and why, reconciled against the mission tasks item by item, key_artifacts: [the committed paths of the key deliverables the human should inspect] }). Every key path must be committed, exist as a file at the current tip, and stay inside your scope, but the list does not need to cover the whole diff. It records completed and stores acceptance-request to the tower in one protocol flow — do not substitute a tower.mission status patch or a manual tower.send. The tower will present those key artifacts and explain that approval authorizes the entire tip, including additional committed files; no independent reviewer is required. If you commit anything after tower.complete, run it again with the updated report and key_artifacts before the tower requests acceptance — acceptance is bound to the last completion tip.\n'
          : '3. Call tower.complete({ report: what you changed and why, reconciled against the mission tasks item by item — the reviewer maps each task to your diff }). It records completed and stores review-request to the tower in one protocol flow — do not substitute a tower.mission status patch or a manual tower.send.\n') +
        (mission.kind === 'artifact'
          ? '4. Finish with a structured final summary: key artifact paths, key decisions, open follow-ups.'
          : '4. Finish with a structured final summary: files changed, key decisions, open follow-ups.') +
        extra
      );
    }
    const target = reviewTarget ?? '';
    const author = targetMission?.owner;
    const reviewBase =
      targetMission !== undefined ? await store.diffBase(state, targetMission) : state.base;
    const missionSection =
      targetMission !== undefined
        ? `# Mission under review — verify the diff against this intent, not only against code health\n\n${(
            await readFile(
              store.abs(join(MISSIONS_DIR, missionFileName(targetMission.id, targetMission.slug))),
              'utf8',
            )
          ).trim()}\n\n`
        : '';
    const completionReport =
      author !== undefined
        ? await findCompletionReport(
            store,
            author,
            targetMission?.kind === 'artifact' ? 'acceptance-request' : 'review-request',
          )
        : undefined;
    const selfReportSection =
      completionReport !== undefined
        ? `# The author's own account (their ${targetMission?.kind === 'artifact' ? 'acceptance-request' : 'review-request'} to the tower)\n${completionReport.body.trim()}\n\n`
        : '';
    const historySection = await this.reviewHistorySection(store, target);
    const checklist =
      targetMission !== undefined
        ? '1. Intent — does the diff deliver the mission above? Map every task to the changes; healthy code that answers the wrong requirement or silently drops a task is a finding, not a pass.\n2. Security\n3. Data integrity\n4. Performance\n5. Error handling\n6. Code quality\n\n'
        : '1. Security\n2. Data integrity\n3. Performance\n4. Error handling\n5. Code quality\n\n';
    return (
      `You are "${args.name}", a tower reviewer agent in a multi-agent workspace.\n\n` +
      `# Your assignment\n` +
      `Review branch "${target}" against base "${reviewBase}".\n` +
      `- Work read-only in the main checkout (${store.repoRoot}): \`git diff ${reviewBase}...${target}\`, \`git log ${reviewBase}..${target}\`, and read files as needed.\n` +
      '- Do NOT modify any code.\n\n' +
      missionSection +
      selfReportSection +
      historySection +
      `# Review checklist (in priority order)\n` +
      checklist +
      `# When done — tower.review (inside TowerExec) is the only mandatory protocol step\n` +
      `1. Submit your verdict via tower.review (inside TowerExec) with target (string: "${target}"), reviewed_tip (string: the exact \`git rev-parse ${target}\` commit SHA you audited${reviewTargetTip === undefined ? '' : `; ${reviewTargetTip} at spawn`}), status ("clean" | "p1-Nitems" | "p2-Nitems"), merge ("merge" | "fix-then-merge" | "hold"), findings (string — Markdown body of ## Findings, NOT an array; pass "None" when clean), checks (optional string[] of verified checklist items), and decision (string — Markdown body of ## Decision). Re-run \`git rev-parse ${target}\` before submitting: if the branch advanced mid-review, inspect the delta up to that new tip and pass that new SHA as reviewed_tip, or report to the tower with tower.send instead of approving an unreviewed tip — omitting reviewed_tip binds to your spawn tip and refuses if the branch moved. ` +
      (targetMission?.kind === 'artifact'
        ? 'This independent review is advisory only: it cannot replace artifact acceptance recorded by reviewer=tower on the exact branch tip. '
        : state.handover !== undefined
          ? 'In handover mode, merge approval comes from a review with merge verdict "merge" on the exact branch tip whose status is "clean" or "p2-Nitems". '
          : 'Only a clean review with merge verdict "merge" on the exact branch tip lets the tower merge. ') +
      (state.handover !== undefined
        ? 'Handover review discipline: block only on genuine P1 issues (contract or intent violation, security/data-integrity defect, broken build or failing required verification, missing core or acceptance task, or gaming the acceptance criteria — weakened/deleted/skipped tests, loosened assertions, tautological or mock-only tests). Do not force rework loops over minor P2 polish, wording, formatting, or optional nice-to-haves: submit status "p2-Nitems" with merge "merge" for non-blocking minor notes and state them clearly in findings so the tower decides whether to address or defer them. Tasks marked (acceptance) are frozen acceptance contracts — never approve dropping or weakening them for convenience.\n'
        : '') +
      'Standard review-result notifications are stored automatically — do not send a second manual tower.send.\n' +
      '2. Before submitting status "clean", wait for every background verification process you launched to finish and confirm its exit result — tower.review refuses "clean" while your background tasks are still running. Then finish with a structured summary of the review.' +
      extra
    );
  }

  private async workerHistorySection(
    store: TowerStore,
    mission: TowerMission,
    agentName: string,
  ): Promise<string> {
    const latest = await store.latestReview(mission.branch);
    const predecessor =
      mission.owner !== undefined && mission.owner !== agentName ? mission.owner : undefined;
    const completionReport =
      predecessor !== undefined
        ? await findCompletionReport(
            store,
            predecessor,
            mission.kind === 'artifact' ? 'acceptance-request' : 'review-request',
          )
        : undefined;
    if (latest === undefined && completionReport === undefined) return '';
    const parts = [
      '# Previous work on this branch',
      mission.kind === 'artifact'
        ? 'An earlier worker already ran on this branch — continue from its work instead of starting over, and address the latest human feedback below rather than re-opening what it already settled.'
        : 'An earlier worker already ran on this branch — continue from its work instead of starting over, and address the review verdict below rather than re-opening what it already settled.',
    ];
    if (latest !== undefined) {
      parts.push(
        mission.kind === 'artifact'
          ? `## Latest feedback — round ${String(latest.round)} by ${latest.reviewer}: ${latest.status}, merge verdict "${latest.merge}"`
          : `## Latest review — round ${String(latest.round)} by ${latest.reviewer}: ${latest.status}, merge verdict "${latest.merge}"`,
        await reviewExcerpt(store, latest.file),
      );
    }
    if (completionReport !== undefined) {
      parts.push(
        mission.kind === 'artifact'
          ? "## The previous worker's acceptance-request to the tower"
          : "## The previous worker's review-request to the tower",
        truncateSection(completionReport.body.trim(), REVIEW_EXCERPT_MAX_CHARS),
      );
    }
    return `${parts.join('\n\n')}\n\n`;
  }

  private async reviewHistorySection(store: TowerStore, target: string): Promise<string> {
    const reviews = await store.reviewsFor(target);
    if (reviews.length === 0) return '';
    const recent = reviews.slice(-REVIEW_HISTORY_ROUNDS);
    const omitted = reviews.length - recent.length;
    const parts = [
      '# Review history on this branch',
      'Earlier review rounds already ran on this branch — verify their findings against the current tip instead of reporting them again; re-report only what still reproduces.',
    ];
    if (omitted > 0) {
      parts.push(
        `(${String(omitted)} earlier round(s) omitted — the full record lives in .tower/comms/reviews/.)`,
      );
    }
    for (const review of recent) {
      parts.push(
        `## Round ${String(review.round)} by ${review.reviewer}: ${review.status}, merge verdict "${review.merge}"`,
        await reviewExcerpt(store, review.file),
      );
    }
    return `${parts.join('\n\n')}\n\n`;
  }
}
