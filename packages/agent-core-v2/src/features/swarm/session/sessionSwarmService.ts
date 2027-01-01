import type { TokenUsage } from '@moonshot-ai/core/llm/usage';
import { Error2, ErrorCodes } from '#/errors';
import { linkAbortSignal, userCancellationReason } from '#/_base/utils/abort';
import type { IAgentScopeHandle } from '#/_base/di/scope';
import { onUnexpectedError } from '#/_base/errors/unexpectedError';
import { onLoopEvent } from '#/agent/loop/agentLoopEvent';
import { IAgentLoopService } from '#/agent/loop/loop';
import { IAgentPermissionModeService } from '#/features/permission/agent/permissionMode/permissionMode';
import { IEventBus } from '#/app/event/eventBus';
import { agentContextOf } from '#/agent/scopeContext/scopeContext';
import { hasPinnedPermissionMode } from '#/features/tower/tower';
import { IAgentLifecycleService } from '#/session/agentLifecycle/agentLifecycle';
import { createAgentAwaitingClose } from '#/session/agentLifecycle/createAwaitingClose';
import {
  isSubagentMeta,
  labelsFromAgentMeta,
  subagentLabels,
  subagentParentAgentId,
  subagentSwarmItem,
} from '#/session/agentLifecycle/subagentMetadata';
import {
  classifyRunTermination,
  mirrorAgentRun,
  trackAgentRunSpawned,
} from '#/features/subagent/session/mirrorAgentRun';
import type { AgentOpenAttribution } from '#/session/agentLifecycle/agentLifecycleEvents';
import {
  type AgentRunHandle,
  type AgentRunOutcome,
  ISessionSubagentService,
} from '#/features/subagent/session/subagent';
import { ISessionMetadata, type AgentMeta } from '#/session/sessionMetadata/sessionMetadata';
import { IAgentTaskLifecycleBridge } from '#/features/task/agent/taskLifecycle';

import {
  ISessionSwarmService,
  type SessionSwarmRunArgs,
  type SessionSwarmRunResult,
  type SessionSwarmTask,
  type SwarmMemberStateChange,
} from './sessionSwarm';
import {
  resolveSwarmMaxConcurrency,
  AgentRunBatch,
  type AgentRunAttemptOptions,
  type AgentSpawnAttemptOptions,
  type AgentRunBatchLauncher,
  type AgentRunAttemptHandle,
} from './agentRunBatch';
import { SwarmMemberTasks } from './swarmMemberTask';

const RESUMED_PROFILE_FALLBACK = 'subagent';

type SettleSubagent = (agentId: string, outcome: AgentRunOutcome) => void;

function attributionOf(options: AgentRunAttemptOptions): AgentOpenAttribution {
  return {
    parentToolCallId: options.parentToolCallId,
    parentToolCallUuid: options.parentToolCallUuid,
    description: options.description,
    swarmIndex: options.swarmIndex,
    runInBackground: options.runInBackground,
  };
}

export class SessionSwarmService implements ISessionSwarmService {
  declare readonly _serviceBrand: undefined;

  private readonly inFlight = new Map<string, AbortController>();

  constructor(
    @IAgentLifecycleService private readonly agentLifecycle: IAgentLifecycleService,
    @ISessionSubagentService private readonly subagents: ISessionSubagentService,
    @ISessionMetadata private readonly metadata: ISessionMetadata,
  ) {}

  async getSwarmItem(args: {
    readonly callerAgentId: string;
    readonly agentId: string;
  }): Promise<string | undefined> {
    const meta = await this.agentMeta(args.agentId);
    if (!isSubagentMeta(meta)) return undefined;
    if (subagentParentAgentId(meta) !== args.callerAgentId) return undefined;
    return subagentSwarmItem(meta);
  }

  run<T>(args: SessionSwarmRunArgs<T>): Promise<readonly SessionSwarmRunResult<T>[]> {
    const { callerAgentId, tasks, onMemberStateChange } = args;
    const maxConcurrency = resolveSwarmMaxConcurrency();
    const controller = new AbortController();
    this.inFlight.set(callerAgentId, controller);
    const unlinks: Array<() => void> = [];
    const memberControllers = new Map<SessionSwarmTask, AbortController>();
    const linkedTasks: SessionSwarmTask<T>[] = tasks.map((task) => {
      const memberController = new AbortController();
      if (task.signal !== undefined) unlinks.push(linkAbortSignal(task.signal, memberController));
      unlinks.push(linkAbortSignal(controller.signal, memberController));
      const linked = { ...task, signal: memberController.signal };
      memberControllers.set(linked, memberController);
      return linked;
    });
    const caller = this.agentLifecycle.handleOf(callerAgentId);
    const members = new SwarmMemberTasks(
      caller?.accessor.get(IAgentTaskLifecycleBridge),
      linkedTasks,
    );
    const terminalized = new Set<string>();
    const notifyState = (change: Parameters<ISessionSubagentService['notifyAgentRunState']>[0]): void => {
      this.agentLifecycle.handleOf(callerAgentId)?.accessor
        .get(ISessionSubagentService)
        ?.notifyAgentRunState(change);
    };
    const settle: SettleSubagent = (agentId, outcome) => {
      if (terminalized.has(agentId)) return;
      terminalized.add(agentId);
      notifyState({ agentId, state: 'settled', outcome });
    };
    const notifyMember = (change: SwarmMemberStateChange): void => {
      try {
        onMemberStateChange?.(change);
      } catch (error) {
        onUnexpectedError(error);
      }
    };
    const launcher: AgentRunBatchLauncher = {
      spawn: (options) => this.spawnAttempt(callerAgentId, options, settle, notifyMember),
      resume: (agentId, options) =>
        this.resumeAttempt(callerAgentId, agentId, options, false, settle, notifyMember),
      retry: (agentId, options) =>
        this.resumeAttempt(callerAgentId, agentId, options, true, settle, notifyMember),
      suspended: (event) => {
        notifyState({ agentId: event.agentId, state: 'suspended' });
        members.suspended(event.task, event.reason);
        notifyMember({
          state: 'suspended',
          agentId: event.agentId,
          swarmIndex: event.task.swarmIndex,
          reason: event.reason,
        });
      },
      abandoned: (event) => {
        settle(event.agentId, event.outcome === 'failed' ? 'failed' : 'cancelled');
      },
    };
    const promise = new AgentRunBatch(launcher, linkedTasks, {
      maxConcurrency,
      signal: controller.signal,
      onStarted: (task, handle) => members.started(task, handle),
      onSettled: (result) => members.settled(result),
    }).run();
    void promise.then(
      (results) => {
        for (const result of results) members.settled(result);
      },
      (error: unknown) => members.failAll(error),
    );
    void promise
      .finally(() => {
        for (const unlink of unlinks) unlink();
        if (this.inFlight.get(callerAgentId) === controller) this.inFlight.delete(callerAgentId);
      })
      .catch(() => {});
    return promise;
  }

  cancel({ callerAgentId }: { readonly callerAgentId: string }): void {
    this.inFlight.get(callerAgentId)?.abort(userCancellationReason());
  }

  private async spawnAttempt(
    callerAgentId: string,
    options: AgentSpawnAttemptOptions,
    settle: SettleSubagent,
    notifyMember: (change: SwarmMemberStateChange) => void,
  ): Promise<AgentRunAttemptHandle> {
    options.signal.throwIfAborted();
    const caller = this.requireHandle(callerAgentId, 'Caller agent');
    const { plan } = options;
    const spawned = await this.subagents.spawn({
      callerAgentId,
      plan,
      labels: subagentLabels(callerAgentId, { swarmItem: options.swarmItem }),
      prompt: options.prompt,
      attribution: attributionOf(options),
    });
    trackAgentRunSpawned(caller, spawned.agentId, {
      profileName: plan.profileName,
      parentToolCallId: options.parentToolCallId,
      parentToolCallUuid: options.parentToolCallUuid,
      description: options.description,
      swarmIndex: options.swarmIndex,
      runInBackground: options.runInBackground,
      model: plan.model,
      modelSource: plan.modelSource,
    });
    const child = this.requireHandle(spawned.agentId, 'Agent instance');
    try {
      options.signal.throwIfAborted();
    } catch (error) {
      settle(spawned.agentId, classifyRunTermination(error, options.signal));
      await this.agentLifecycle.remove(agentContextOf(child)).catch(() => undefined);
      throw error;
    }
    return this.observe(
      caller,
      child,
      plan.profileName,
      {
        kind: 'prompt',
        prompt: options.prompt,
      },
      options,
      settle,
      notifyMember,
    );
  }

  private async resumeAttempt(
    callerAgentId: string,
    agentId: string,
    options: AgentRunAttemptOptions,
    retryTurn: boolean,
    settle: SettleSubagent,
    notifyMember: (change: SwarmMemberStateChange) => void,
  ): Promise<AgentRunAttemptHandle> {
    options.signal.throwIfAborted();
    const meta = await this.requireOwnedSubagent(callerAgentId, agentId);
    const caller = this.requireHandle(callerAgentId, 'Caller agent');
    const child =
      this.agentLifecycle.handleOf(agentId) ??
      (await this.rebuildSubagent(agentId, meta, caller, options.signal, attributionOf(options)));
    this.requireIdleSubagent(agentId, child);
    const profileName =
      child.accessor.get(IAgentLoopService).data().profileName ?? RESUMED_PROFILE_FALLBACK;
    if (!retryTurn) {
      const resumedModel = child.accessor.get(IAgentLoopService).data().modelAlias;
      trackAgentRunSpawned(caller, agentId, {
        profileName,
        parentToolCallId: options.parentToolCallId,
        parentToolCallUuid: options.parentToolCallUuid,
        description: options.description,
        swarmIndex: options.swarmIndex,
        runInBackground: options.runInBackground,
        model: resumedModel,
      });
    }
    const request = retryTurn
      ? ({ kind: 'retry' } as const)
      : ({ kind: 'prompt', prompt: options.prompt } as const);
    return this.observe(caller, child, profileName, request, options, settle, notifyMember);
  }

  private async observe(
    caller: IAgentScopeHandle,
    child: IAgentScopeHandle,
    profileName: string,
    request: { kind: 'prompt'; prompt: string } | { kind: 'retry' },
    options: AgentRunAttemptOptions,
    settle: SettleSubagent,
    notifyMember: (change: SwarmMemberStateChange) => void,
  ): Promise<AgentRunAttemptHandle> {
    const agentId = child.id;
    let firstToken: Promise<void> | undefined;
    let run: AgentRunHandle;
    try {
      run = await this.subagents.run(agentContextOf(child), request, {
        signal: options.signal,
        onReady: options.onReady,
      });
    } catch (error) {
      settle(agentId, classifyRunTermination(error, options.signal));
      throw error;
    }
    notifyMember({ state: 'started', agentId, swarmIndex: options.swarmIndex });
    const mirrored = mirrorAgentRun(caller, run, {
      profileName,
      prompt: request.kind === 'prompt' ? request.prompt : undefined,
      suppressRateLimitSettle: options.suppressRateLimitSettle,
      signal: options.signal,
    });
    const profile = child.accessor.get(IAgentLoopService);
    return {
      agentId,
      profileName,
      model: profile.data().modelAlias,
      thinkingEffort: profile.getEffectiveThinkingLevel(),
      get firstToken() {
        firstToken ??= createFirstTokenSignal(child.accessor.get(IEventBus), options.signal, mirrored);
        return firstToken;
      },
      completion: mirrored.then((r) => ({
        result: r.summary,
        usage: r.usage,
        stopReason: r.stopReason,
      })),
    };
  }

  private requireHandle(agentId: string, label: string): IAgentScopeHandle {
    const handle = this.agentLifecycle.handleOf(agentId);
    if (handle === undefined) {
      throw new Error2(ErrorCodes.AGENT_NOT_FOUND, `${label} "${agentId}" does not exist`, {
        details: { agentId },
      });
    }
    return handle;
  }

  private requireIdleSubagent(agentId: string, child: IAgentScopeHandle): void {
    if (child.accessor.get(IAgentLoopService).snapshot().state === 'running') {
      throw new Error2(
        ErrorCodes.AGENT_ALREADY_RUNNING,
        `Agent instance "${agentId}" is already running and cannot run concurrently`,
        { details: { agentId } },
      );
    }
  }

  private async rebuildSubagent(
    agentId: string,
    meta: AgentMeta,
    caller: IAgentScopeHandle,
    signal: AbortSignal,
    attribution: AgentOpenAttribution,
  ): Promise<IAgentScopeHandle> {
    await createAgentAwaitingClose(
      this.agentLifecycle,
      { agentId, labels: labelsFromAgentMeta(meta), forkedFrom: meta.forkedFrom, attribution },
      signal,
    );
    const rebuilt = this.agentLifecycle.handleOf(agentId);
    if (rebuilt === undefined) {
      throw new Error2(ErrorCodes.AGENT_NOT_FOUND, `Agent instance "${agentId}" does not exist`, {
        details: { agentId },
      });
    }
    if (!hasPinnedPermissionMode(rebuilt.accessor.get(IAgentLoopService).data().profileName)) {
      rebuilt.accessor
        .get(IAgentPermissionModeService)
        .setMode(caller.accessor.get(IAgentPermissionModeService).mode);
    }
    return rebuilt;
  }

  private async requireOwnedSubagent(callerAgentId: string, agentId: string): Promise<AgentMeta> {
    const meta = await this.agentMeta(agentId);
    if (meta === undefined || !isSubagentMeta(meta)) {
      throw new Error2(ErrorCodes.AGENT_NOT_A_SUBAGENT, `Agent instance "${agentId}" is not a subagent`, {
        details: { agentId },
      });
    }
    if (subagentParentAgentId(meta) !== callerAgentId) {
      throw new Error2(
        ErrorCodes.AGENT_NOT_OWNED,
        `Agent instance "${agentId}" does not belong to this parent agent`,
        { details: { agentId, callerAgentId } },
      );
    }
    return meta;
  }

  private async agentMeta(agentId: string): Promise<AgentMeta | undefined> {
    const meta = await this.metadata.read();
    return meta.agents?.[agentId];
  }
}

export type _AgentRunUsage = TokenUsage;

function createFirstTokenSignal(
  bus: IEventBus,
  signal: AbortSignal,
  settled: Promise<unknown>,
): Promise<void> {
  return new Promise<void>((resolve) => {
    let stopped = false;
    const stop = () => {
      if (stopped) return;
      stopped = true;
      subscription.dispose();
      signal.removeEventListener('abort', notify);
    };
    const notify = () => {
      stop();
      resolve();
    };
    const subscription = onLoopEvent(bus, 'llm.delta.part', notify);
    signal.addEventListener('abort', notify, { once: true });
    void settled.then(stop, stop);
    if (signal.aborted) notify();
  });
}

