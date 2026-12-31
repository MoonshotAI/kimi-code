import { normalizeApiKeyCommand, type ApiKeyCommand } from '#/features/providerCatalog/config/api-key-command';

export interface ProviderCredentialView {
  readonly apiKey?: unknown;
  readonly apiKeyEnv?: unknown;
  readonly apiKeyCommand?: unknown;
  readonly oauth?: unknown;
  readonly registry?: unknown;
}

export interface ProviderRegistryCredentialView {
  readonly apiKey?: unknown;
  readonly apiKeyEnv?: unknown;
}

export type DeclaredProviderCredential =
  | { readonly kind: 'inline'; readonly apiKey: string }
  | { readonly kind: 'env'; readonly apiKeyEnv: string }
  | { readonly kind: 'command'; readonly apiKeyCommand: ApiKeyCommand }
  | { readonly kind: 'none' }
  | { readonly kind: 'conflict'; readonly message: string };

export function declaredProviderCredential(
  provider: ProviderCredentialView,
  providerName: string,
  registry?: ProviderRegistryCredentialView,
): DeclaredProviderCredential {
  const registryId = nonEmptyString(provider.registry);
  if (registryId !== undefined) {
    return declaredRegistryCredential(provider, providerName, registryId, registry);
  }
  const inlineApiKey = nonEmptyString(provider.apiKey);
  const apiKeyEnv = nonEmptyString(provider.apiKeyEnv);
  const apiKeyCommand = normalizeApiKeyCommand(provider.apiKeyCommand);
  const present: Array<{ readonly name: string; readonly credential: DeclaredProviderCredential }> = [];
  if (inlineApiKey !== undefined) present.push({ name: 'apiKey', credential: { kind: 'inline', apiKey: inlineApiKey } });
  if (apiKeyEnv !== undefined) present.push({ name: 'apiKeyEnv', credential: { kind: 'env', apiKeyEnv } });
  if (apiKeyCommand !== undefined) present.push({ name: 'apiKeyCommand', credential: { kind: 'command', apiKeyCommand } });
  if (provider.oauth !== undefined) present.push({ name: 'oauth', credential: { kind: 'none' } });
  if (present.length > 2) {
    return {
      kind: 'conflict',
      message: `Provider "${providerName}" sets ${present.map((item) => item.name).join(', ')} in config.toml - they are mutually exclusive. Keep only one.`,
    };
  }
  const [first, second] = present;
  if (first !== undefined && second !== undefined) {
    return {
      kind: 'conflict',
      message: credentialConflictMessage('Provider', providerName, first.name, second.name),
    };
  }
  return first?.credential ?? { kind: 'none' };
}

function declaredRegistryCredential(
  provider: ProviderCredentialView,
  providerName: string,
  registryId: string,
  registry: ProviderRegistryCredentialView | undefined,
): DeclaredProviderCredential {
  if (provider.oauth !== undefined) {
    return {
      kind: 'conflict',
      message: `Provider "${providerName}" belongs to provider registry "${registryId}" and must not set oauth in config.toml. Set the credential on [provider_registries.${registryId}] instead.`,
    };
  }
  if (normalizeApiKeyCommand(provider.apiKeyCommand) !== undefined) {
    return {
      kind: 'conflict',
      message: `Provider "${providerName}" belongs to provider registry "${registryId}" and must not set api_key_command in config.toml. Configure api_key or api_key_env on [provider_registries.${registryId}] instead, or detach the provider from the registry.`,
    };
  }
  if (registry === undefined) {
    return {
      kind: 'conflict',
      message: `Provider "${providerName}" references provider registry "${registryId}", which is not configured in config.toml.`,
    };
  }
  const apiKey = nonEmptyString(registry.apiKey);
  const apiKeyEnv = nonEmptyString(registry.apiKeyEnv);
  if (apiKey !== undefined && apiKeyEnv !== undefined) {
    return {
      kind: 'conflict',
      message: credentialConflictMessage('Provider registry', registryId, 'apiKey', 'apiKeyEnv'),
    };
  }
  if (apiKey !== undefined) return { kind: 'inline', apiKey };
  if (apiKeyEnv !== undefined) return { kind: 'env', apiKeyEnv };
  return { kind: 'none' };
}

export function credentialConflictMessage(
  kind: string,
  name: string,
  first: string,
  second: string,
): string {
  return `${kind} "${name}" has both ${first} and ${second} set in config.toml - they are mutually exclusive. Remove one.`;
}

export function apiKeyEnvMissingMessage(providerName: string, envName: string): string {
  return `Provider "${providerName}" declares api_key_env = "${envName}" in config.toml, but the environment variable is not set or is empty.`;
}

export interface ProviderCredentialUpdate {
  readonly apiKey?: string;
  readonly apiKeyEnv?: string;
  readonly apiKeyCommand?: ApiKeyCommand;
}

export type ProviderCredentialReconciliation =
  | {
      readonly ok: true;
      readonly apiKey?: string;
      readonly apiKeyEnv?: string;
      readonly apiKeyCommand?: ApiKeyCommand;
    }
  | { readonly ok: false; readonly message: string };

export function reconcileProviderCredentialUpdate(
  existing: ProviderCredentialUpdate,
  submitted: ProviderCredentialUpdate,
  providerName: string,
): ProviderCredentialReconciliation {
  const key = nonEmptyString(submitted.apiKey);
  const env = nonEmptyString(submitted.apiKeyEnv);
  const command = submitted.apiKeyCommand === '' ? undefined : normalizeApiKeyCommand(submitted.apiKeyCommand);
  const submittedNames = [
    ...(key !== undefined ? (['apiKey'] as const) : []),
    ...(env !== undefined ? (['apiKeyEnv'] as const) : []),
    ...(command !== undefined ? (['apiKeyCommand'] as const) : []),
  ];
  if (submittedNames.length > 2) {
    return {
      ok: false,
      message: `Provider "${providerName}" sets ${submittedNames.join(', ')} in config.toml - they are mutually exclusive. Keep only one.`,
    };
  }
  const [first, second] = submittedNames;
  if (first !== undefined && second !== undefined) {
    return {
      ok: false,
      message: credentialConflictMessage('Provider', providerName, first, second),
    };
  }
  if (env !== undefined) return { ok: true, apiKeyEnv: env };
  if (key !== undefined) return { ok: true, apiKey: key };
  if (command !== undefined) return { ok: true, apiKeyCommand: command };
  return {
    ok: true,
    apiKey: submitted.apiKey === undefined ? existing.apiKey : undefined,
    apiKeyEnv: submitted.apiKeyEnv === undefined ? existing.apiKeyEnv : undefined,
    apiKeyCommand: submitted.apiKeyCommand === undefined ? existing.apiKeyCommand : undefined,
  };
}

export function nonEmptyString(value: unknown): string | undefined {
  if (typeof value !== 'string') return undefined;
  const trimmed = value.trim();
  return trimmed.length > 0 ? trimmed : undefined;
}
