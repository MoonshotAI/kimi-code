import type { IAgentScopeHandle } from '#/_base/di/scope';
import { isAbortError, isUserCancellation, userCancellationReason } from '#/_base/utils/abort';
import { IAgentLoopService } from '#/agent/loop/loop';
import { tryAgentContextOf } from '#/agent/scopeContext/scopeContext';
import { isProviderRateLimitError } from '#/features/providerCatalog/catalog/errors';
import { type TokenUsage } from '@moonshot-ai/core/llm/usage';
import { IConfigService } from '#/app/config/config';
import { ITelemetryService } from '#/app/telemetry/telemetry';
import type { SubagentCreatedEvent, SubagentFinishedEvent } from '#/app/telemetry/events';
import { toKimiErrorPayload } from '#/errors';
import { IProviderCatalogService } from '#/features/providerCatalog/catalog/providerCatalogService';
import { ISessionUsageService } from '#/features/usage/session/sessionUsage';
import { IAgentLifecycleService } from '#/session/agentLifecycle/agentLifecycle';

import {
  type AgentRunCompletion,
  type AgentRunHandle,
  type AgentRunOutcome,
  ISessionSubagentService,
} from './subagent';
import { resolveSubagentModelPool, type SubagentModelSource } from './configSection';
import { isSubagentModelInPool, subagentPoolTelemetry } from './secondaryModelTelemetry';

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
  readonly suppressRateLimitSettle?: boolean;
  readonly signal: AbortSignal;
  readonly cancel?: (reason?: unknown) => void;
  readonly deferStarted?: boolean;
}

export function trackAgentRunSpawned(
  requester: IAgentScopeHandle,
  targetAgentId: string,
  meta: AgentRunSpawnedMeta,
): void {
  const childProfile = requester.accessor
    .get(IAgentLifecycleService)
    .handleOf(targetAgentId)
    ?.accessor.get(IAgentLoopService);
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
        ? resolveSubagentModelPool(config, catalog)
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
  const subagents = requester.accessor.get(ISessionSubagentService);
  const agentLifecycle = requester.accessor.get(IAgentLifecycleService);
  const startedAt = Date.now();
  void run.completion.catch(() => {});
  if (options.deferStarted !== true) {
    subagents?.notifyAgentRunState({ agentId: run.agentId, state: 'started' });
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
      if (!suppressesRateLimitFailure(options, outcome.error)) {
        subagents?.notifyAgentRunState({
          agentId: run.agentId,
          state: 'settled',
          outcome: termination,
        });
      }
      try {
        emitSubagentFinished(
          requester,
          agentLifecycle,
          run.agentId,
          options.profileName,
          termination,
          durationMs,
          outcome.error,
        );
      } catch {
        // Once the session has closed, the services this reads are gone. The caller still has to learn how the run ended.
      }
      throw outcome.error;
    }
    const { result } = outcome;
    subagents?.notifyAgentRunState({ agentId: run.agentId, state: 'settled', outcome: 'completed' });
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

export type RunTermination = Extract<AgentRunOutcome, 'cancelled' | 'failed'>;

export function classifyRunTermination(error: unknown, signal: AbortSignal): RunTermination {
  if (!signal.aborted && !isAbortError(error)) return 'failed';
  const reason = signal.aborted ? signal.reason : error;
  if (isUserCancellation(reason)) return 'cancelled';
  return reason instanceof Error && !isAbortError(reason) ? 'failed' : 'cancelled';
}

function suppressesRateLimitFailure(options: MirrorAgentRunOptions, error: unknown): boolean {
  return options.suppressRateLimitSettle === true && isProviderRateLimitError(error);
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
