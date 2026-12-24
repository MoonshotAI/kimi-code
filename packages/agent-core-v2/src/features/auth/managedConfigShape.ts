import type { ManagedKimiConfigShape } from '#/features/providerCatalog/config/managedModels';

import type { IConfigService } from '#/app/config/config';
import {
  DEFAULT_MODEL_SECTION,
  DEFAULT_PROVIDER_SECTION,
  MODELS_SECTION,
  PROVIDERS_SECTION,
  THINKING_SECTION,
} from '#/features/providerCatalog/config/configSection';
import type { ModelRecord } from '#/features/providerCatalog/catalog/model/model';
import type { ProviderConfig } from '#/features/providerCatalog/catalog/provider/provider';

import { SERVICES_SECTION } from '#/features/web/config/configSection';

export const MANAGED_CONFIG_SECTIONS = [
  DEFAULT_MODEL_SECTION,
  DEFAULT_PROVIDER_SECTION,
  PROVIDERS_SECTION,
  MODELS_SECTION,
  THINKING_SECTION,
  SERVICES_SECTION,
] as const;

export function readUserManagedConfigShape(config: IConfigService): ManagedKimiConfigShape {
  const providers =
    config.inspect<Record<string, ProviderConfig>>(PROVIDERS_SECTION).userValue ?? {};
  const models = config.inspect<Record<string, ModelRecord>>(MODELS_SECTION).userValue ?? {};
  const services = config.inspect<ManagedKimiConfigShape['services']>(SERVICES_SECTION).userValue;
  const defaultModel = config.inspect<string>(DEFAULT_MODEL_SECTION).userValue;
  const thinking = config.inspect<ManagedKimiConfigShape['thinking']>(THINKING_SECTION).userValue;
  const defaultProvider = config.inspect<string>(DEFAULT_PROVIDER_SECTION).userValue;
  return {
    providers: { ...providers } as ManagedKimiConfigShape['providers'],
    models: { ...models } as ManagedKimiConfigShape['models'],
    services: services === undefined ? undefined : { ...services },
    defaultModel,
    thinking: thinking === undefined ? undefined : { ...thinking },
    defaultProvider,
  };
}
