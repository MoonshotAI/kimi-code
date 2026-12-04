import {
  KIMI_CODE_PROVIDER_NAME,
  KIMI_REGION_PROFILES,
  resolveKimiCodeRuntimeAuth,
} from '@moonshot-ai/kimi-code-oauth';

import type { IOAuthService } from '#/app/auth/auth';
import type { IBootstrapService } from '#/app/bootstrap/bootstrap';
import { kimiRegionEnv } from '#/app/region/regionService';
import { isOAuthCatalogVendor } from '#/provider-catalog/provider/provider-definition';
import type { OAuthRef } from '#/provider-catalog/provider/provider';
import type { IProviderCatalogService } from '#/provider-catalog/providerCatalogService';

export const CLIENT_CONFIG_FETCH_TIMEOUT_MS = 5_000;

export interface FetchClientConfigOptions {
  readonly baseUrl: string;
  readonly accessToken: string;
  readonly headers?: Readonly<Record<string, string>>;
  readonly signal?: AbortSignal;
  readonly fetchImpl?: typeof fetch;
}

export async function fetchClientConfigResponse(
  name: string,
  options: FetchClientConfigOptions,
): Promise<unknown> {
  const fetchImpl = options.fetchImpl ?? fetch;
  const timeoutSignal = AbortSignal.timeout(CLIENT_CONFIG_FETCH_TIMEOUT_MS);
  const signal = options.signal === undefined
    ? timeoutSignal
    : AbortSignal.any([options.signal, timeoutSignal]);
  try {
    const response = await fetchImpl(
      `${options.baseUrl.replace(/\/+$/, '')}/client_configs`,
      {
        method: 'POST',
        headers: {
          ...options.headers,
          accept: 'application/json',
          'content-type': 'application/json',
          authorization: `Bearer ${options.accessToken}`,
        },
        body: JSON.stringify({ name }),
        signal,
      },
    );
    if (!response.ok) return undefined;
    return (await response.json()) as unknown;
  } catch {
    return undefined;
  }
}

export interface ManagedKimiAuth {
  readonly baseUrl: string;
  readonly oauthRef: OAuthRef;
  readonly identityKey: string;
}

export function resolveManagedKimiAuth(
  providers: IProviderCatalogService,
  oauth: IOAuthService,
  bootstrap: IBootstrapService,
): ManagedKimiAuth | undefined {
  const provider = providers.getProviderConfig(KIMI_CODE_PROVIDER_NAME);
  if (
    provider === undefined ||
    !isOAuthCatalogVendor(provider.type) ||
    provider.oauth === undefined
  ) {
    return undefined;
  }
  const runtime = resolveKimiCodeRuntimeAuth({
    configuredBaseUrl: provider.baseUrl,
    configuredOAuthRef: provider.oauth,
    env: kimiRegionEnv(bootstrap),
  });
  const baseUrl = runtime.baseUrl ?? KIMI_REGION_PROFILES[oauth.getRegion()].baseUrl;
  return {
    baseUrl,
    oauthRef: runtime.oauthRef,
    identityKey: JSON.stringify([
      baseUrl,
      runtime.oauthRef.storage,
      runtime.oauthRef.key,
      runtime.oauthRef.oauthHost,
    ]),
  };
}
