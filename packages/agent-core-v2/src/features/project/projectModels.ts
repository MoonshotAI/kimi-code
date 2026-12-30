import { Error2, ErrorCodes } from '#/errors';
import type { ModelCatalogItem } from '#/features/providerCatalog/catalog/model/catalog';
import type { IProviderCatalogService } from '#/features/providerCatalog/catalog/providerCatalogService';

export type ProjectModelSetting = 'coordinator_model' | 'default_thread_model' | 'role_model';

export interface ProjectModelFallback {
  readonly setting: ProjectModelSetting;
  readonly requested: string;
  readonly used?: string;
  readonly droppedThinking?: string;
}

export interface ProjectModelRequest {
  readonly model?: string;
  readonly modelSetting?: ProjectModelSetting;
  readonly thinking?: string;
  readonly thinkingIsStored?: boolean;
  readonly mayHaveNoModel?: boolean;
}

export interface ResolvedProjectModel {
  readonly modelId?: string;
  readonly thinking?: string;
  readonly fallback?: ProjectModelFallback;
}

type ModelCatalog = Pick<IProviderCatalogService, 'listModels' | 'findByName' | 'getDefaultModelId'>;

export async function resolveProjectModel(
  catalog: ModelCatalog,
  request: ProjectModelRequest,
): Promise<ResolvedProjectModel> {
  const { model: requested, modelSetting, thinking: requestedThinking } = request;
  const models = await catalog.listModels().catch(() => [] as readonly ModelCatalogItem[]);
  if (requested === undefined || models.length === 0) {
    return {
      ...(requested === undefined ? {} : { modelId: requested }),
      ...(requestedThinking === undefined ? {} : { thinking: requestedThinking }),
    };
  }

  const found = matchCatalogModel(models, requested, catalog);
  const used = found ?? (modelSetting === undefined ? undefined : defaultModelOf(models, catalog));
  if (used === undefined && modelSetting !== undefined && request.mayHaveNoModel === true) {
    return { fallback: { setting: modelSetting, requested, droppedThinking: requestedThinking } };
  }
  if (used === undefined) {
    const available = models.slice(0, 12).map((item) => item.model).join(', ');
    throw new Error2(
      ErrorCodes.REQUEST_INVALID,
      `Unknown model "${requested}". Call ListModels to inspect available models (e.g. ${available}).`,
    );
  }

  const supported = used.support_efforts ?? [];
  if (
    request.thinkingIsStored !== true &&
    requestedThinking !== undefined &&
    supported.length > 0 &&
    !supported.includes(requestedThinking) &&
    !(requestedThinking === 'off' && canTurnThinkingOff(used))
  ) {
    throw new Error2(
      ErrorCodes.REQUEST_INVALID,
      `Thinking effort "${requestedThinking}" is not supported by model "${used.model}". Supported values: ${supported.join(', ')}.`,
    );
  }
  const dropped =
    request.thinkingIsStored === true &&
    requestedThinking !== undefined &&
    !acceptsStoredThinking(used, requestedThinking);
  const thinking = dropped ? used.default_effort : (requestedThinking ?? used.default_effort);
  const fallback: ProjectModelFallback | undefined =
    modelSetting !== undefined && (found === undefined || dropped)
      ? {
          setting: modelSetting,
          requested,
          used: used.model,
          ...(dropped ? { droppedThinking: requestedThinking } : {}),
        }
      : undefined;
  return {
    modelId: used.model,
    ...(thinking === undefined ? {} : { thinking }),
    ...(fallback === undefined ? {} : { fallback }),
  };
}

/** "off" is the lowest level of a model that has it, although the catalogue does not list it. */
export function canTurnThinkingOff(model: ModelCatalogItem): boolean {
  return model.capabilities?.includes('always_thinking') !== true;
}

export function acceptsStoredThinking(model: ModelCatalogItem, thinking: string): boolean {
  if (thinking === 'off') return canTurnThinkingOff(model);
  if (model.support_efforts !== undefined && model.support_efforts.length > 0) {
    return model.support_efforts.includes(thinking);
  }
  return model.capabilities === undefined || model.capabilities.some((item) => item.includes('thinking'));
}

function defaultModelOf(
  models: readonly ModelCatalogItem[],
  catalog: ModelCatalog,
): ModelCatalogItem | undefined {
  const id = catalog.getDefaultModelId();
  return id === undefined ? undefined : models.find((item) => item.model === id);
}

export function matchCatalogModel(
  models: readonly ModelCatalogItem[],
  requested: string,
  catalog: ModelCatalog,
): ModelCatalogItem | undefined {
  const trimmed = requested.trim();
  const exact = models.find(
    (item) => item.model === trimmed || `${item.provider}/${item.model}` === trimmed,
  );
  if (exact !== undefined) return exact;
  const byName = catalog.findByName(trimmed);
  for (const id of byName) {
    const found = models.find((item) => item.model === id);
    if (found !== undefined) return found;
  }
  const lower = trimmed.toLowerCase();
  return models.find(
    (item) =>
      item.model.toLowerCase() === lower ||
      item.display_name?.toLowerCase() === lower,
  );
}
