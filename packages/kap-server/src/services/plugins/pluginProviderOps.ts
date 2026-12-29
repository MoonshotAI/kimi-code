import {
  IAuthSummaryService,
  ILogService,
  IPluginService,
  IProviderCatalogService,
  type Scope,
} from '@moonshot-ai/agent-core-v2';

export async function resolveFallbackDynamicDefaultModel(
  core: Scope,
  models: IProviderCatalogService,
  unavailableModel: string,
): Promise<string | undefined> {
  const slashIdx = unavailableModel.indexOf('/');
  const providerPrefix = slashIdx > 0 ? unavailableModel.slice(0, slashIdx) : '';
  if (!providerPrefix || models.getProviderConfig(providerPrefix) !== undefined) {
    return undefined;
  }
  let isPluginDynamic =
    typeof models.isKnownDynamicProvider === 'function' &&
    models.isKnownDynamicProvider(providerPrefix);
  if (!isPluginDynamic) {
    try {
      const plugins = await core.accessor.get(IPluginService).listPlugins();
      isPluginDynamic = plugins.some(
        (p) =>
          providerPrefix === p.id ||
          providerPrefix.startsWith(`${p.id}-`) ||
          providerPrefix.startsWith(`${p.id}.`),
      );
    } catch {
      isPluginDynamic = false;
    }
  }
  if (!isPluginDynamic) return undefined;

  let authSummary: IAuthSummaryService | undefined;
  try {
    authSummary = core.accessor.get(IAuthSummaryService);
  } catch {}
  let firstResolvable: string | undefined;
  for (const candidate of models.aliases()) {
    try {
      models.get(candidate);
      firstResolvable ??= candidate;
      if (authSummary !== undefined) {
        await authSummary.ensureReady(candidate);
      }
      try {
        core.accessor.get(ILogService).warn('default plugin model unavailable; falling back to available model', {
          unavailableDefaultModel: unavailableModel,
          fallbackModel: candidate,
        });
      } catch {}
      return candidate;
    } catch {}
  }
  return firstResolvable;
}
