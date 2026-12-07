import type { KimiConfig, KimiConfigPatch, KimiHarness } from '@moonshot-ai/kimi-code-sdk';
import {
  reconcileSecondaryModelCatalogChange,
  type SecondaryModelCatalogSnapshot,
  type SecondaryModelConfig,
  type SecondaryModelConfigPatch,
} from '@moonshot-ai/agent-core-v2/session/subagent/secondaryModelSchema';

export type ProviderConfigHarness = Pick<
  KimiHarness,
  'getConfig' | 'removeProvider' | 'setConfig'
>;

export function reconcileReplacedProviderSecondaryModel(input: {
  readonly previousSecondaryModel?: SecondaryModelConfig;
  readonly afterRemoveSecondaryModel?: SecondaryModelConfig;
  readonly previous: SecondaryModelCatalogSnapshot;
  readonly next: SecondaryModelCatalogSnapshot;
}): SecondaryModelConfigPatch | null | undefined {
  const reconciled = reconcileSecondaryModelCatalogChange(input.previousSecondaryModel, {
    previous: input.previous,
    next: input.next,
  });
  const target = reconciled.changed ? reconciled.value : input.previousSecondaryModel;
  if (target === undefined) {
    return input.afterRemoveSecondaryModel === undefined ? undefined : null;
  }
  return JSON.stringify(input.afterRemoveSecondaryModel) === JSON.stringify(target)
    ? undefined
    : target;
}

export async function saveProviderWithReconciledSecondaryModel(
  harness: ProviderConfigHarness,
  providerId: string,
  buildPatch: (draft: KimiConfig, previous: KimiConfig) => KimiConfigPatch,
): Promise<KimiConfig> {
  const previous = await harness.getConfig();
  const existingProvider = previous.providers[providerId] !== undefined;
  const removed = existingProvider ? await harness.removeProvider(providerId) : undefined;
  const draft =
    removed ?? (existingProvider ? await harness.getConfig() : structuredClone(previous));
  const afterRemoveSecondaryModel = structuredClone(draft.secondaryModel);
  const patch = buildPatch(draft, previous);
  const secondaryModelPatch = existingProvider
    ? reconcileReplacedProviderSecondaryModel({
        previousSecondaryModel: previous.secondaryModel,
        afterRemoveSecondaryModel,
        previous: { providers: previous.providers, models: previous.models },
        next: { providers: draft.providers, models: draft.models },
      })
    : undefined;
  return harness.setConfig(
    secondaryModelPatch === undefined
      ? patch
      : { ...patch, secondaryModel: secondaryModelPatch },
  );
}
