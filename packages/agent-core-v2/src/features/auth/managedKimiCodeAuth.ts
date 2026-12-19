import {
  KIMI_CODE_PROVIDER_NAME,
  KIMI_REGION_PROFILES,
  resolveKimiCodeRuntimeAuth,
} from '@moonshot-ai/kimi-code-account';

import type { IBootstrapService } from '#/app/bootstrap/bootstrap';
import { kimiRegionEnv } from '#/app/region/regionService';
import type { IOAuthService } from '#/features/auth/auth';
import type { OAuthRef } from '#/features/providerCatalog/catalog/provider/provider';
import { isOAuthCatalogVendor } from '#/features/providerCatalog/catalog/provider/provider-definition';
import type { IProviderCatalogService } from '#/features/providerCatalog/catalog/providerCatalogService';

export interface ManagedKimiCodeAuth {
  readonly baseUrl: string;
  readonly oauthRef: OAuthRef;
  readonly identityKey: string;
}

export function resolveManagedKimiCodeAuth(
  providers: IProviderCatalogService,
  oauth: IOAuthService,
  bootstrap: IBootstrapService,
): ManagedKimiCodeAuth | undefined {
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
