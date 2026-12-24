/* oxlint-disable typescript-eslint/no-unsafe-declaration-merging -- Event2 class+payload-interface declaration merging is the sanctioned event-declaration idiom. */
import { z } from 'zod';

import type { IAgentScopeHandle } from '#/_base/di/scope';
import { isAbortError, isUserCancellation, userCancellationReason } from '#/_base/utils/abort';
import { ISessionTokenCountingService } from '#/features/tokenCounting/session/sessionTokenCounting';
import { IAgentLoopService } from '#/agent/loop/loop';
import { tryAgentContextOf } from '#/agent/scopeContext/scopeContext';
import { isProviderRateLimitError } from '#/features/providerCatalog/catalog/errors';
import { type TokenUsage } from '@moonshot-ai/core/llm/usage';
import { IConfigService } from '#/app/config/config';
import { ITelemetryService } from '#/app/telemetry/telemetry';
import type { SubagentCreatedEvent, SubagentFinishedEvent } from '#/app/telemetry/events';
import { Event2, registerEvent2Class } from '#/app/event/event2';
import { toKimiErrorPayload } from '#/errors';
import { IProviderCatalogService } from '#/features/providerCatalog/catalog/providerCatalogService';
import { ISessionUsageService } from '#/features/usage/session/sessionUsage';
import { IAgentLifecycleService } from '#/session/agentLifecycle/agentLifecycle';
import { IEventDispatcher } from '#/state/eventDispatcher';

import { type AgentRunCompletion, type AgentRunHandle, ISessionSubagentService } from './subagent';
import { ICloudSecondaryModelService } from './cloudSecondaryModel';
import { resolveSubagentModelPool, type SubagentModelSource } from './configSection';
import { isSubagentModelInPool, subagentPoolTelemetry } from './secondaryModelTelemetry';

export interface SubagentSpawnedPayload {
  readonly subagentId: string;
  readonly subagentName: string;
  readonly parentToolCallId: string;
  readonly parentToolCallUuid?: string;
  readonly parentAgentId?: string;
  readonly callerAgentId?: string;
  readonly description?: string;
  readonly swarmIndex?: number;
  readonly runInBackground: boolean;
  readonly model?: string;
  readonly thinkingEffort?: string;
  readonly taskId?: string;
}

export class SubagentSpawned extends Event2<SubagentSpawnedPayload> {
  static override readonly type = 'subagent.spawned';
  static override readonly observable = true;
  static override readonly durable = true;
  static override readonly schema = z.object({
    subagentId: z.string(),
    subagentName: z.string(),
    parentToolCallId: z.string(),
    parentToolCallUuid: z.string().optional(),
    parentAgentId: z.string().optional(),
    callerAgentId: z.string().optional(),
    description: z.string().optional(),
    swarmIndex: z.number().optional(),
    runInBackground: z.boolean(),
    model: z.string().optional(),
    thinkingEffort: z.string().optional(),
    taskId: z.string().optional(),
  });
}
export interface SubagentSpawned extends SubagentSpawnedPayload {}
registerEvent2Class(SubagentSpawned);

export interface SubagentStartedPayload {
  readonly subagentId: string;
}

export class SubagentStarted extends Event2<SubagentStartedPayload> {
  static override readonly type = 'subagent.started';
  static override readonly observable = true;
  static override readonly durable = true;
  static override readonly schema = z.object({ subagentId: z.string() });
}
export interface SubagentStarted extends SubagentStartedPayload {}
registerEvent2Class(SubagentStarted);

export interface SubagentCompletedPayload {
  readonly subagentId: string;
  readonly resultSummary: string;
  readonly usage?: TokenUsage;
  readonly contextTokens?: number;
}

export class SubagentCompleted extends Event2<SubagentCompletedPayload> {
  static override readonly type = 'subagent.completed';
  static override readonly observable = true;
  static override readonly durable = true;
  static override readonly schema = z.object({
    subagentId: z.string(),
    resultSummary: z.string(),
    usage: z.custom<TokenUsage>().optional(),
    contextTokens: z.number().optional(),
  });
}
export interface SubagentCompleted extends SubagentCompletedPayload {}
registerEvent2Class(SubagentCompleted);

export interface SubagentFailedPayload {
  readonly subagentId: string;
  readonly error: string;
}

export class SubagentFailed extends Event2<SubagentFailedPayload> {
  static override readonly type = 'subagent.failed';
  static override readonly observable = true;
  static override readonly durable = true;
  static override readonly schema = z.object({ subagentId: z.string(), error: z.string() });
}
export interface SubagentFailed extends SubagentFailedPayload {}
registerEvent2Class(SubagentFailed);

export interface SubagentCancelledPayload {
  readonly subagentId: string;
}

export class SubagentCancelled extends Event2<SubagentCancelledPayload> {
  static override readonly type = 'subagent.cancelled';
  static override readonly observable = true;
  static override readonly durable = true;
  static override readonly schema = z.object({ subagentId: z.string() });
}
export interface SubagentCancelled extends SubagentCancelledPayload {}
registerEvent2Class(SubagentCancelled);

export interface SubagentSpawnedEvent extends SubagentSpawnedPayload {
  readonly type: 'subagent.spawned';
}

export interface SubagentStartedEvent extends SubagentStartedPayload {
  readonly type: 'subagent.started';
}

export interface SubagentCompletedEvent extends SubagentCompletedPayload {
  readonly type: 'subagent.completed';
}

export interface SubagentFailedEvent extends SubagentFailedPayload {
  readonly type: 'subagent.failed';
}

export interface SubagentCancelledEvent extends SubagentCancelledPayload {
  readonly type: 'subagent.cancelled';
}

export interface AgentRunSpawnedMeta {
  readonly profileName: string;
  readonly parentToolCallId?: string;
  readonly parentToolCallUuid?: string;
  readonly description?: string;
  readonly swarmIndex?: number;
  readonly runInBackground?: boolean;
  readonly model?: string;
  readonly modelSource?: SubagentModelSource;
  readonly taskId?: string;
}

export interface MirrorAgentRunOptions {
  readonly profileName: string;
  readonly prompt?: string;
  readonly suppressRateLimitFailureEvent?: boolean;
  readonly signal: AbortSignal;
  readonly cancel?: (reason?: unknown) => void;
  readonly deferStarted?: boolean;
  readonly terminalize?: (agentId: string, event: Event2) => void;
}

export function emitAgentRunSpawned(
  requester: IAgentScopeHandle,
  targetAgentId: string,
  meta: AgentRunSpawnedMeta,
): void {
  const childProfile = requester.accessor
    .get(IAgentLifecycleService)
    .handleOf(targetAgentId)
    ?.accessor.get(IAgentLoopService);
  void requester.accessor.get(IEventDispatcher)?.dispatch(
    new SubagentSpawned({
      subagentId: targetAgentId,
      subagentName: meta.profileName,
      parentToolCallId: meta.parentToolCallId ?? '',
      parentToolCallUuid: meta.parentToolCallUuid,
      parentAgentId: requester.id,
      callerAgentId: requester.id,
      description: meta.description,
      swarmIndex: meta.swarmIndex,
      runInBackground: meta.runInBackground ?? false,
      model: meta.model,
      thinkingEffort: childProfile?.getEffectiveThinkingLevel(),
      taskId: meta.taskId,
    }),
  );
  childProfile?.republishStatus();
  let poolProps:
    | {
        caller_model: string | undefined;
        pool_models: string;
        pool_size: number;
        follow_main: boolean;
        in_pool: boolean;
      }
    | undefined;
  if (meta.modelSource !== undefined) {
    const config = requester.accessor.get(IConfigService);
    const catalog = requester.accessor.get(IProviderCatalogService);
    const pool =
      config !== undefined && catalog !== undefined
        ? resolveSubagentModelPool(
            config,
            catalog,
            requester.accessor.get(ICloudSecondaryModelService)?.resolvePool(catalog)?.pool,
          )
        : undefined;
    poolProps = {
      caller_model: requester.accessor.get(IAgentLoopService)?.data?.().modelAlias,
      ...subagentPoolTelemetry(pool),
      in_pool: isSubagentModelInPool(pool, meta.model, meta.modelSource),
    };
  }
  const telemetryEvent: SubagentCreatedEvent = {
    subagent_name: meta.profileName,
    run_in_background: meta.runInBackground ?? false,
    agent_id: targetAgentId,
    parent_agent_id: requester.id,
    parent_tool_call_id: meta.parentToolCallId ?? '',
    model: meta.model,
    model_source: meta.modelSource,
    ...poolProps,
  };
  requester.accessor.get(ITelemetryService)?.track2('subagent_created', telemetryEvent);
}

type MirrorSettlement =
  | { readonly ok: true; readonly result: AgentRunCompletion }
  | { readonly ok: false; readonly error: unknown };

export async function mirrorAgentRun(
  requester: IAgentScopeHandle,
  run: AgentRunHandle,
  options: MirrorAgentRunOptions,
): Promise<AgentRunCompletion> {
  const dispatcher = requester.accessor.get(IEventDispatcher);
  const subagents = requester.accessor.get(ISessionSubagentService);
  const agentLifecycle = requester.accessor.get(IAgentLifecycleService);
  const startedAt = Date.now();
  void run.completion.catch(() => {});
  if (options.deferStarted !== true) {
    void dispatcher?.dispatch(new SubagentStarted({ subagentId: run.agentId }));
  }
  let settled = false;
  const settle = (outcome: MirrorSettlement): AgentRunCompletion => {
    if (settled) {
      if (outcome.ok) return outcome.result;
      throw outcome.error;
    }
    settled = true;
    const durationMs = Date.now() - startedAt;
    if (!outcome.ok) {
      const termination = classifyRunTermination(outcome.error, options.signal);
      const event = terminalEventFor(run.agentId, outcome.error, options);
      if (event !== undefined) emitTerminal(dispatcher, options, run.agentId, event);
      emitSubagentFinished(
        requester,
        agentLifecycle,
        run.agentId,
        options.profileName,
        termination,
        durationMs,
        outcome.error,
      );
      throw outcome.error;
    }
    const { result } = outcome;
    const contextTokens = childContextTokens(agentLifecycle, run.agentId);
    void dispatcher?.dispatch(
      new SubagentCompleted({
        subagentId: run.agentId,
        resultSummary: result.summary,
        usage: result.usage,
        contextTokens,
      }),
    );
    emitSubagentFinished(
      requester,
      agentLifecycle,
      run.agentId,
      options.profileName,
      'completed',
      durationMs,
      undefined,
      result.usage,
    );
    subagents?.notifyAgentTaskStopped({
      agentName: options.profileName,
      response: result.summary,
    });
    return result;
  };

  try {
    if (options.prompt !== undefined) {
      let startFailed = false;
      let startError: unknown;
      try {
        await subagents?.runWillStartAgentTask({
          agentName: options.profileName,
          prompt: options.prompt,
          signal: options.signal,
        });
      } catch (error) {
        startFailed = true;
        startError = error;
      }
      if (!startFailed && options.signal.aborted) {
        startFailed = true;
        startError = options.signal.reason ?? userCancellationReason();
      }
      if (startFailed) {
        options.cancel?.(startError);
        void run.completion.catch(() => {});
        throw startError;
      }
    }
    const result = await run.completion;
    return settle({ ok: true, result });
  } catch (error) {
    return settle({ ok: false, error });
  }
}

function emitTerminal(
  dispatcher: IEventDispatcher | undefined,
  options: MirrorAgentRunOptions,
  agentId: string,
  event: Event2,
): void {
  if (options.terminalize !== undefined) {
    options.terminalize(agentId, event);
    return;
  }
  void dispatcher?.dispatch(event);
}

export type RunTermination = 'cancelled' | 'failed';

export function classifyRunTermination(error: unknown, signal: AbortSignal): RunTermination {
  if (!signal.aborted && !isAbortError(error)) return 'failed';
  const reason = signal.aborted ? signal.reason : error;
  if (isUserCancellation(reason)) return 'cancelled';
  return reason instanceof Error && !isAbortError(reason) ? 'failed' : 'cancelled';
}

function terminalEventFor(
  agentId: string,
  error: unknown,
  options: MirrorAgentRunOptions,
): Event2 | undefined {
  if (classifyRunTermination(error, options.signal) === 'cancelled') {
    return new SubagentCancelled({ subagentId: agentId });
  }
  if (suppressesRateLimitFailure(options, error)) return undefined;
  return new SubagentFailed({ subagentId: agentId, error: errorMessage(error) });
}

function suppressesRateLimitFailure(options: MirrorAgentRunOptions, error: unknown): boolean {
  return options.suppressRateLimitFailureEvent === true && isProviderRateLimitError(error);
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function emitSubagentFinished(
  requester: IAgentScopeHandle,
  agentLifecycle: IAgentLifecycleService,
  agentId: string,
  profileName: string,
  outcome: SubagentFinishedEvent['outcome'],
  durationMs: number,
  error?: unknown,
  completionUsage?: TokenUsage,
): void {
  const telemetry = requester.accessor.get(ITelemetryService);
  if (!telemetry) return;
  const child = agentLifecycle.handleOf(agentId);
  const loop = child?.accessor.get(IAgentLoopService);
  const context = child ? tryAgentContextOf(child) : undefined;
  const usage =
    completionUsage ??
    (child && context ? child.accessor.get(ISessionUsageService)?.status(context).total : undefined);
  const event: SubagentFinishedEvent = {
    subagent_name: profileName,
    agent_id: agentId,
    parent_agent_id: requester.id,
    model: loop?.data?.().modelAlias,
    thinking_effort: loop?.getEffectiveThinkingLevel?.(),
    outcome,
    duration_ms: durationMs,
    ...(outcome === 'failed' && error !== undefined
      ? { error_code: toKimiErrorPayload(error).code }
      : {}),
    ...(usage !== undefined
      ? {
          input_tokens: usage.inputOther + (usage.inputCacheRead ?? 0) + usage.inputCacheCreation,
          input_cache_read: usage.inputCacheRead,
          input_cache_creation: usage.inputCacheCreation,
          output_tokens: usage.output,
        }
      : {}),
  };
  telemetry.track2('subagent_finished', event);
}

function childContextTokens(
  agentLifecycle: IAgentLifecycleService,
  agentId: string,
): number | undefined {
  const child = agentLifecycle.handleOf(agentId);
  if (child === undefined) return undefined;
  const context = tryAgentContextOf(child);
  if (context === undefined) return undefined;
  return child.accessor.get(ISessionTokenCountingService)?.statusSize(context);
}
