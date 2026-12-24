import { z } from 'zod';

import type { IAgentScopeHandle } from '#/_base/di/scope';
import type { IConfigService } from '#/app/config/config';
import type {
  SecondaryModelConfigSavedEvent,
  SubagentSpawnFailedEvent,
  SubagentSpawnFailureReason,
} from '#/app/telemetry/events';
import { ITelemetryService } from '#/app/telemetry/telemetry';
import { ErrorCodes, isError2, toKimiErrorPayload } from '#/errors';
import type { IProviderCatalogService } from '#/features/providerCatalog/catalog/providerCatalogService';

import {
  resolveSubagentModelPool,
  SECONDARY_MODEL_SECTION,
  subagentModelCandidates,
  type SecondaryModelConfig,
  type SubagentModelPool,
  type SubagentModelSource,
} from './configSection';

export function subagentPoolTelemetry(pool: SubagentModelPool | undefined): {
  pool_models: string;
  pool_size: number;
  follow_main: boolean;
} {
  const candidates = pool === undefined ? [] : subagentModelCandidates(pool);
  return {
    pool_models: candidates.join(','),
    pool_size: candidates.length,
    follow_main: pool?.followMain === true,
  };
}

export function isSubagentModelInPool(
  pool: SubagentModelPool | undefined,
  model: string | undefined,
  modelSource: SubagentModelSource | undefined,
): boolean {
  if (pool === undefined) return true;
  if (modelSource === 'inherited') return pool.followMain === true;
  return model !== undefined && Object.hasOwn(pool.models, model);
}

export function secondaryModelConfigSavedProperties(
  config: IConfigService,
  modelCatalog: IProviderCatalogService,
  outcome: 'ok' | 'error',
  error?: unknown,
): SecondaryModelConfigSavedEvent {
  const section = config.get<SecondaryModelConfig | null | undefined>(SECONDARY_MODEL_SECTION);
  const models = Object.keys(section?.models ?? {}).toSorted();
  const providers = [...new Set(section?.providers ?? [])].toSorted();
  const followMain = (models.length === 0 && providers.length === 0) || section?.followMain === true;
  const pool = resolveSubagentModelPool(config, modelCatalog);
  const candidates = pool === undefined ? [] : subagentModelCandidates(pool);
  const describedModelCount = Object.values(pool?.models ?? {}).filter(
    (entry) => entry.description.trim().length > 0,
  ).length;
  const mode: SecondaryModelConfigSavedEvent['mode'] =
    pool === undefined
      ? 'follow'
      : candidates.length === 0
        ? 'empty'
        : candidates.length === 1 && pool.followMain !== true
          ? 'single'
          : 'multi';
  return {
    follow_main: followMain,
    models: models.join(','),
    providers: providers.join(','),
    candidate_count: candidates.length,
    described_model_count: describedModelCount,
    has_rule: pool?.rule !== undefined,
    mode,
    outcome,
    ...(outcome === 'error' && error !== undefined
      ? { error_code: error instanceof z.ZodError ? ErrorCodes.VALIDATION_FAILED : toKimiErrorPayload(error).code }
      : {}),
  };
}

function classifySpawnFailure(
  error: unknown,
  requestedModel: string | undefined,
  pool: SubagentModelPool | undefined,
): SubagentSpawnFailureReason {
  if (isError2(error)) {
    if (error.code === ErrorCodes.VALIDATION_FAILED) return 'model_required';
    if (error.code === ErrorCodes.CONFIG_INVALID) {
      if (error.details?.['field'] === 'providers') return 'empty_pool';
      if (error.details?.['availableModels'] !== undefined) return 'out_of_pool';
      if (pool === undefined && requestedModel !== undefined) return 'out_of_pool';
      return 'model_invalid';
    }
  }
  return 'spawn_failed';
}

export function trackSubagentSpawnFailed(
  requester: IAgentScopeHandle,
  config: IConfigService,
  modelCatalog: IProviderCatalogService,
  meta: {
    readonly profileName: string;
    readonly callerModel?: string;
    readonly requestedModel?: string;
    readonly boundModel?: string;
  },
  error: unknown,
  cloudPool?: SubagentModelPool,
): void {
  const pool = resolveSubagentModelPool(config, modelCatalog, cloudPool);
  const event: SubagentSpawnFailedEvent = {
    subagent_name: meta.profileName,
    parent_agent_id: requester.id,
    caller_model: meta.callerModel,
    requested_model: meta.requestedModel,
    bound_model: meta.boundModel,
    ...subagentPoolTelemetry(pool),
    reason: classifySpawnFailure(error, meta.requestedModel, pool),
    error_code: toKimiErrorPayload(error).code,
  };
  requester.accessor.get(ITelemetryService)?.track2('subagent_spawn_failed', event);
}
