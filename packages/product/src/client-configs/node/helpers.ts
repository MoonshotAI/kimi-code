import type {
  ClientConfigCachePolicy,
  ClientConfigClient,
  ClientConfigFetchOptions,
  ClientConfigQuery,
} from '@moonshot-ai/kimi-code-account';

import {
  CLIENT_CONFIG_REGISTRY,
  type RegisteredClientConfigName,
  type RegisteredClientConfigValue,
} from '../common';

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
