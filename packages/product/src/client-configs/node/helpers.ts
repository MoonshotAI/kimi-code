import type {
  ClientConfigCachePolicy,
  ClientConfigClient,
  ClientConfigFetchOptions,
  ClientConfigQuery,
} from '@moonshot-ai/kimi-code-account';

import {
  CLIENT_CONFIG_SCHEMAS,
  CLIENT_UPGRADE_POLICY_CONFIG_NAME,
  EFFORT_SWITCH_CONFIG_NAME,
  ESTIMATED_CACHE_DURATION_CONFIG_NAME,
  MODEL_SWITCH_CONFIRM_CONFIG_NAME,
  RECOMMENDED_EFFORT_CONFIG_NAME,
  SECONDARY_MODEL_CLIENT_CONFIG_NAME,
  type RegisteredClientConfigName,
  type RegisteredClientConfigValue,
} from '../common';

export const CLIENT_CONFIG_REGISTRY = {
  [MODEL_SWITCH_CONFIRM_CONFIG_NAME]: {
    schema: CLIENT_CONFIG_SCHEMAS[MODEL_SWITCH_CONFIRM_CONFIG_NAME],
    cache: 'memory',
    refresh: true,
  },
  [EFFORT_SWITCH_CONFIG_NAME]: {
    schema: CLIENT_CONFIG_SCHEMAS[EFFORT_SWITCH_CONFIG_NAME],
    cache: 'memory',
    refresh: true,
  },
  [RECOMMENDED_EFFORT_CONFIG_NAME]: {
    schema: CLIENT_CONFIG_SCHEMAS[RECOMMENDED_EFFORT_CONFIG_NAME],
    cache: 'disk',
  },
  [ESTIMATED_CACHE_DURATION_CONFIG_NAME]: {
    schema: CLIENT_CONFIG_SCHEMAS[ESTIMATED_CACHE_DURATION_CONFIG_NAME],
    cache: 'disk',
  },
  [CLIENT_UPGRADE_POLICY_CONFIG_NAME]: {
    schema: CLIENT_CONFIG_SCHEMAS[CLIENT_UPGRADE_POLICY_CONFIG_NAME],
    cache: 'none',
  },
  [SECONDARY_MODEL_CLIENT_CONFIG_NAME]: {
    schema: CLIENT_CONFIG_SCHEMAS[SECONDARY_MODEL_CLIENT_CONFIG_NAME],
    cache: 'memory',
    refresh: true,
  },
} as const satisfies Record<RegisteredClientConfigName, Omit<ClientConfigQuery, 'name'>>;

export interface ClientConfigReadOptions extends ClientConfigFetchOptions {
  readonly cache?: ClientConfigCachePolicy;
}

function queryFor(name: RegisteredClientConfigName, cache?: ClientConfigCachePolicy): ClientConfigQuery {
  const definition: Omit<ClientConfigQuery, 'name'> = CLIENT_CONFIG_REGISTRY[name];
  return { name, ...definition, ...(cache === undefined ? {} : { cache }) };
}

export async function getClientConfig<K extends RegisteredClientConfigName>(
  client: ClientConfigClient,
  name: K,
  options: ClientConfigReadOptions = {},
): Promise<RegisteredClientConfigValue<K> | undefined> {
  const { cache, ...fetchOptions } = options;
  const [value] = await client.getMany([queryFor(name, cache)], fetchOptions);
  return value as RegisteredClientConfigValue<K> | undefined;
}

export async function getClientConfigs<K extends RegisteredClientConfigName>(
  client: ClientConfigClient,
  names: readonly K[],
  options: ClientConfigReadOptions = {},
): Promise<{ [P in K]: RegisteredClientConfigValue<P> | undefined }> {
  const { cache, ...fetchOptions } = options;
  const unique = [...new Set(names)];
  const values = await client.getMany(
    unique.map((name) => queryFor(name, cache)),
    fetchOptions,
  );
  return Object.fromEntries(unique.map((name, index) => [name, values[index]])) as {
    [P in K]: RegisteredClientConfigValue<P> | undefined;
  };
}

export function peekClientConfig<K extends RegisteredClientConfigName>(
  client: ClientConfigClient,
  name: K,
  now?: number,
): RegisteredClientConfigValue<K> | undefined {
  return client.peek(name, CLIENT_CONFIG_REGISTRY[name].schema, now) as
    | RegisteredClientConfigValue<K>
    | undefined;
}
