import {
  IConfigService,
  IKosongConfigService,
  normalizeApiKeyCommand,
  type ModelRecord,
  type ProviderConfig,
  type ProviderRegistriesSection,
  type ProviderRegistryConfig,
  type Scope,
} from '@moonshot-ai/agent-core-v2';
import {
  DEFAULT_MODEL_SECTION,
  MODELS_SECTION,
  ModelsSectionSchema,
  PROVIDER_REGISTRIES_SECTION,
  PROVIDERS_SECTION,
  ProviderRegistriesSectionSchema,
  ProvidersSectionSchema,
} from '@moonshot-ai/agent-core-v2/features/providerCatalog/config/configSection';
import { z } from 'zod';

import { okEnvelope } from '../../envelope';
import { defineRoute } from '../../middleware/defineRoute';
import { ErrorCode } from '../../protocol/error-codes';
import { enqueueProviderWrite } from '../providerWrites';
import type { HostSession } from './hostSession';

const sharedProvidersSchema = z.object({
  providers: ProvidersSectionSchema,
  models: ModelsSectionSchema,
  providerRegistries: ProviderRegistriesSectionSchema.optional(),
}).strict();

export type SharedProviders = z.infer<typeof sharedProvidersSchema>;

export interface ProviderCopyResult {
  readonly providers: readonly string[];
}

export const providerCopyResultSchema = z.object({
  providers: z.array(z.string()),
});

const LOOPBACK_HOSTS = new Set(['localhost', '0.0.0.0', '[::1]', '[::]']);

function loopback(baseUrl: string | undefined): boolean {
  if (baseUrl === undefined) return false;
  let hostname: string;
  try {
    hostname = new URL(baseUrl).hostname.toLowerCase();
  } catch {
    return false;
  }
  return LOOPBACK_HOSTS.has(hostname) || hostname.endsWith('.localhost') || /^127(?:\.\d{1,3}){3}$/.test(hostname);
}

function envOnly(credential: { readonly apiKey?: string; readonly apiKeyEnv?: string }): boolean {
  return (credential.apiKey ?? '') === '' && (credential.apiKeyEnv ?? '') !== '';
}

function canShareProvider(provider: ProviderConfig, registry: ProviderRegistryConfig | undefined): boolean {
  if (provider.oauth !== undefined || loopback(provider.baseUrl)) return false;
  if (normalizeApiKeyCommand(provider.apiKeyCommand) !== undefined) return false;
  // A registry provider takes its credential from [provider_registries.<id>], which has to travel with it.
  if (provider.registry === undefined) return !envOnly(provider);
  return registry !== undefined && !envOnly(registry) && !loopback(registry.url);
}

export async function collectSharedProviders(core: Scope): Promise<SharedProviders> {
  const config = core.accessor.get(IConfigService);
  await config.ready;
  const providers = config.inspect<Record<string, ProviderConfig>>(PROVIDERS_SECTION).userValue ?? {};
  const models = config.inspect<Record<string, ModelRecord>>(MODELS_SECTION).userValue ?? {};
  const registries = config.inspect<ProviderRegistriesSection>(PROVIDER_REGISTRIES_SECTION).userValue ?? {};
  const shared: SharedProviders = { providers: {}, models: {} };
  for (const [id, provider] of Object.entries(providers)) {
    const registry = provider.registry === undefined ? undefined : registries[provider.registry];
    if (id.startsWith('managed:') || !canShareProvider(provider, registry)) continue;
    shared.providers[id] = structuredClone(provider);
    // Sent only when needed: hosts from before registries reject the unknown field.
    if (provider.registry !== undefined && registry !== undefined) {
      shared.providerRegistries = { ...shared.providerRegistries, [provider.registry]: structuredClone(registry) };
    }
  }
  for (const [alias, model] of Object.entries(models)) {
    if (model.provider !== undefined && shared.providers[model.provider] !== undefined) {
      shared.models[alias] = structuredClone(model);
    }
  }
  return shared;
}

function importSharedProviders(core: Scope, incoming: SharedProviders): Promise<ProviderCopyResult> {
  return enqueueProviderWrite(async () => {
    const config = core.accessor.get(IConfigService);
    await config.ready;
    await core.accessor.get(IKosongConfigService).ready;
    const providers = config.inspect<Record<string, ProviderConfig>>(PROVIDERS_SECTION).userValue ?? {};
    const models = config.inspect<Record<string, ModelRecord>>(MODELS_SECTION).userValue ?? {};
    const registries = config.inspect<ProviderRegistriesSection>(PROVIDER_REGISTRIES_SECTION).userValue ?? {};
    const copied = Object.keys(incoming.providers);
    const replaced = new Set(copied.filter((id) => providers[id] !== undefined));
    const staleAliases = Object.entries(models)
      .filter(([alias, model]) => model.provider !== undefined && replaced.has(model.provider) && incoming.models[alias] === undefined)
      .map(([alias]) => alias);
    const kept = Object.fromEntries(Object.entries(models).filter(([alias]) => !staleAliases.includes(alias)));
    const incomingAliases = Object.keys(incoming.models);
    const incomingRegistries = incoming.providerRegistries ?? {};
    // One write, so a copied provider never lands before the registry it references.
    const sections: Record<string, unknown> = {};
    if (copied.length > 0) sections[PROVIDERS_SECTION] = { ...providers, ...incoming.providers };
    if (Object.keys(incomingRegistries).length > 0) sections[PROVIDER_REGISTRIES_SECTION] = { ...registries, ...incomingRegistries };
    if (incomingAliases.length + staleAliases.length > 0) sections[MODELS_SECTION] = { ...kept, ...incoming.models };
    const currentDefault = config.inspect<string>(DEFAULT_MODEL_SECTION).userValue;
    const firstAlias = incomingAliases[0];
    const defaultMissing = currentDefault === undefined || currentDefault.trim() === '' || staleAliases.includes(currentDefault);
    if (defaultMissing && firstAlias !== undefined) sections[DEFAULT_MODEL_SECTION] = firstAlias;
    await config.replaceSections(sections);
    return { providers: copied };
  });
}

export async function sendSharedProviders(session: HostSession, shared: SharedProviders): Promise<ProviderCopyResult> {
  const response = await session.request({
    method: 'POST',
    path: '/api/v1/hosts:import-providers',
    headers: { 'content-type': 'application/json' },
    body: Buffer.from(JSON.stringify(shared)),
    timeoutMs: 60_000,
  });
  const body = JSON.parse(response.body.toString('utf8')) as { code?: number; msg?: string; data?: unknown };
  if (response.status !== 200 || body.code !== 0 || body.data === undefined) {
    throw new Error(body.msg ?? 'Unable to copy model providers to the SSH host');
  }
  return providerCopyResultSchema.parse(body.data);
}

export function registerImportProvidersRoute(app: {
  post(path: string, options: { preHandler: unknown[]; schema?: Record<string, unknown> }, handler: never): unknown;
}, core: Scope): void {
  const route = defineRoute(
    {
      method: 'POST',
      path: '/hosts::import-providers',
      body: sharedProvidersSchema,
      success: { data: providerCopyResultSchema },
      errors: { [ErrorCode.VALIDATION_FAILED]: {} },
      description: 'Add model providers copied from the connecting computer, with the provider registries they reference; providers and registries with the same name here are replaced, providers along with their models',
      tags: ['hosts'],
    },
    async (req, reply) => {
      reply.send(okEnvelope(await importSharedProviders(core, req.body), req.id));
    },
  );
  app.post(route.path, route.options, route.handler as never);
}
