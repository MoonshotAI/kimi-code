import {
  allocateProviderRegistryId,
  findProviderRegistryId,
  isReservedProviderId,
  withProviderRegistryCredential,
} from '@moonshot-ai/kimi-code-account';
import { nonEmptyString } from '@moonshot-ai/kimi-code-account/provider-credential';

import { type ILogService } from '#/_base/log/log';
import { type IConfigService } from '#/app/config/config';
import {
  type ProviderRegistriesSection,
  type ProviderRegistryConfig,
  type ProvidersSection,
} from '#/features/providerCatalog/catalog/provider/provider';

import { PROVIDER_REGISTRIES_SECTION, PROVIDERS_SECTION } from './configSection';

interface LegacyMember {
  readonly providerId: string;
  readonly provider: Record<string, unknown>;
  readonly sourceKey: string | undefined;
}

export interface LegacyRegistryMigration {
  readonly providers: Readonly<Record<string, Record<string, unknown>>>;
  readonly registries: Readonly<Record<string, ProviderRegistryConfig>>;
  readonly ambiguous: ReadonlyArray<{
    readonly registryId: string;
    readonly providerIds: readonly string[];
  }>;
}

export function planLegacyRegistryMigration(
  providers: Readonly<Record<string, unknown>>,
  registries: Readonly<Record<string, unknown>>,
): LegacyRegistryMigration | undefined {
  const groups = new Map<string, LegacyMember[]>();
  for (const [providerId, provider] of Object.entries(providers)) {
    if (!isRecord(provider) || provider['oauth'] !== undefined) continue;
    if (isReservedProviderId(providerId)) continue;
    const source = provider['source'];
    if (!isRecord(source) || source['kind'] !== 'apiJson') continue;
    const url = nonEmptyString(source['url']);
    if (url === undefined) continue;
    const members = groups.get(url) ?? [];
    members.push({ providerId, provider, sourceKey: nonEmptyString(source['apiKey']) });
    groups.set(url, members);
  }
  if (groups.size === 0) return undefined;

  const knownRegistries: Record<string, unknown> = { ...registries };
  const nextProviders: Record<string, Record<string, unknown>> = {};
  const nextRegistries: Record<string, ProviderRegistryConfig> = {};
  const ambiguous: Array<{ registryId: string; providerIds: string[] }> = [];
  for (const [url, members] of groups) {
    const existingId = findProviderRegistryId(knownRegistries, url);
    const registryId = existingId ?? allocateProviderRegistryId(knownRegistries, url);
    let registry: ProviderRegistryConfig;
    if (existingId === undefined) {
      const legacy = legacyRegistryCredential(url, members);
      registry = legacy.registry;
      knownRegistries[registryId] = registry;
      nextRegistries[registryId] = registry;
      if (legacy.candidates > 1) {
        ambiguous.push({ registryId, providerIds: members.map((member) => member.providerId) });
      }
    } else {
      registry = knownRegistries[existingId] as ProviderRegistryConfig;
    }
    for (const { providerId, provider } of members) {
      const { source: _source, ...migrated } = provider;
      nextProviders[providerId] = withProviderRegistryCredential(
        { ...migrated, registry: registryId },
        registry,
      );
    }
  }
  return { providers: nextProviders, registries: nextRegistries, ambiguous };
}

function legacyRegistryCredential(
  url: string,
  members: readonly LegacyMember[],
): { readonly registry: ProviderRegistryConfig; readonly candidates: number } {
  const declared = members.map(({ provider, sourceKey }) => {
    const apiKeyEnv = nonEmptyString(provider['apiKeyEnv']);
    if (apiKeyEnv !== undefined) return { apiKeyEnv } as const;
    const apiKey = nonEmptyString(provider['apiKey']);
    return { apiKey: apiKey ?? sourceKey, edited: apiKey !== undefined && apiKey !== sourceKey } as const;
  });
  const deliberate = new Set(
    declared.flatMap((entry) =>
      'apiKeyEnv' in entry
        ? [`env:${entry.apiKeyEnv}`]
        : entry.edited
          ? [`key:${entry.apiKey ?? ''}`]
          : [],
    ),
  );
  const candidates =
    deliberate.size > 0
      ? deliberate.size
      : new Set(members.map((member) => member.sourceKey ?? '')).size;
  const env = declared.find((entry) => 'apiKeyEnv' in entry);
  if (env !== undefined && 'apiKeyEnv' in env) {
    return { registry: { url, apiKeyEnv: env.apiKeyEnv }, candidates };
  }
  const edited = declared.find((entry) => 'edited' in entry && entry.edited);
  const chosen =
    edited !== undefined && 'apiKey' in edited
      ? edited.apiKey
      : members.map((member) => member.sourceKey).find((key) => key !== undefined);
  return { registry: chosen === undefined ? { url } : { url, apiKey: chosen }, candidates };
}

export async function migrateLegacyRegistrySources(
  config: IConfigService,
  log?: ILogService,
): Promise<void> {
  const providers = config.inspect<ProvidersSection>(PROVIDERS_SECTION).userValue ?? {};
  const registries =
    config.inspect<ProviderRegistriesSection>(PROVIDER_REGISTRIES_SECTION).userValue ?? {};
  const plan = planLegacyRegistryMigration(providers, registries);
  if (plan === undefined) return;
  try {
    await config.replaceSections(
      {
        [PROVIDERS_SECTION]: plan.providers,
        [PROVIDER_REGISTRIES_SECTION]: plan.registries,
      },
      undefined,
      {
        preserveUnknown: false,
        exactKeys: {
          [PROVIDERS_SECTION]: Object.keys(plan.providers),
          [PROVIDER_REGISTRIES_SECTION]: Object.keys(plan.registries),
        },
        expectedValues: { [PROVIDERS_SECTION]: providers },
      },
    );
  } catch (error) {
    log?.warn('legacy api.json source migration failed; it will be retried', {
      error: error instanceof Error ? error.message : String(error),
    });
    return;
  }
  log?.info('migrated legacy api.json sources to provider registries', {
    registries: Object.keys(plan.registries),
    providers: Object.keys(plan.providers),
  });
  for (const { registryId, providerIds } of plan.ambiguous) {
    log?.warn(
      `providers ${providerIds.join(', ')} stored different credentials for the same api.json URL; [provider_registries.${registryId}] kept one of them. Check the key in settings if refreshing this registry fails.`,
    );
  }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}
