import { IConfigService, IProviderCatalogService, requiresStrictThinkingValidation, type Scope } from '@moonshot-ai/agent-core-v2';
import { THINKING_SECTION } from '@moonshot-ai/agent-core-v2/features/providerCatalog/config/configSection';
import { resolveThinkingEffortForModel, type ThinkingDefaults } from '@moonshot-ai/core/llm/thinking';

export interface EngineChoices {
  startingThinking(alias: string): string | undefined;
}

export function engineChoices(core: Scope): EngineChoices {
  return {
    startingThinking: (alias) => {
      try {
        const catalog = core.accessor.get(IProviderCatalogService);
        const { spec, protocol, providerType } = catalog.get(alias);
        return resolveThinkingEffortForModel(
          undefined,
          core.accessor.get(IConfigService).get<ThinkingDefaults | undefined>(THINKING_SECTION),
          spec,
          requiresStrictThinkingValidation(catalog, protocol, providerType),
        );
      } catch {
        return undefined;
      }
    },
  };
}
