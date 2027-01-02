import {
  loadRuntimeConfigSafe,
  resolveConfigPath,
  resolveKimiHome,
} from '@moonshot-ai/kimi-code-sdk/lite';
import {
  KIMI_CODE_OAUTH_KEY,
  resolveKimiCodeRuntimeAuth,
  type ManagedKimiRuntimeAuth,
} from '@moonshot-ai/kimi-code-account';
import {
  createKimiRegionResolver,
  type KimiRegionAuthRead,
  type KimiRegionResolver,
} from '@moonshot-ai/agent-core-v2/features/serviceRegion/resolver';
import {
  KIMI_REGION_PROFILES,
  type KimiRegion,
  type KimiRegionProfile,
} from '@moonshot-ai/agent-core-v2/features/serviceRegion/profile';
import type { KimiRegionResolution } from '@moonshot-ai/agent-core-v2/features/serviceRegion/resolve';

const MANAGED_KIMI_CODE_PROVIDER_KEY = 'managed:kimi-code';

export const KIMI_CODE_GLOBAL_PLATFORM_VALUE = 'kimi-code-global';

export interface PersistedKimiOAuthRef {
  readonly key: string;
  readonly oauthHost?: string;
}

export function persistedKimiOAuthRef(): PersistedKimiOAuthRef | undefined {
  const result = loadRuntimeConfigSafe(resolveConfigPath({}));
  const oauth = result.config.providers?.[MANAGED_KIMI_CODE_PROVIDER_KEY]?.oauth;
  if (oauth === undefined) return undefined;
  return { key: oauth.key, oauthHost: oauth.oauthHost };
}

export function currentKimiManagedRuntimeAuth(): ManagedKimiRuntimeAuth {
  const config = loadRuntimeConfigSafe(resolveConfigPath({})).config;
  const provider = config.providers?.[MANAGED_KIMI_CODE_PROVIDER_KEY];
  return resolveKimiCodeRuntimeAuth({
    configuredBaseUrl: provider?.baseUrl,
    configuredOAuthRef: provider?.oauth,
  });
}

function readAuth(): KimiRegionAuthRead {
  try {
    const result = loadRuntimeConfigSafe(resolveConfigPath({}));
    if (result.fileError !== undefined) return { status: 'unreadable' };
    const ref = result.config.providers?.[MANAGED_KIMI_CODE_PROVIDER_KEY]?.oauth;
    return ref === undefined ? { status: 'logged-out' } : { status: 'logged-in', ref };
  } catch {
    return { status: 'unreadable' };
  }
}

let resolver: KimiRegionResolver | undefined;

function regionResolver(): KimiRegionResolver {
  resolver ??= createKimiRegionResolver({
    homeDir: resolveKimiHome(),
    readAuth,
    authFilePath: resolveConfigPath({}),
    readMarker: process.env['KIMI_CODE_REGION_MARKER'] !== 'off',
  });
  return resolver;
}

export function regionForBareLogin(ref: PersistedKimiOAuthRef | undefined): KimiRegion | undefined {
  if (ref === undefined) return currentKimiRegion();
  return ref.key === KIMI_CODE_OAUTH_KEY ? 'mainland-cn' : undefined;
}

export function currentKimiRegionResolution(): KimiRegionResolution {
  return regionResolver().current();
}

export function resolveKimiRegionFresh(): KimiRegionResolution {
  return regionResolver().refresh();
}

export function currentKimiRegion(): KimiRegion {
  return currentKimiRegionResolution().region;
}

export function currentKimiProfile(): KimiRegionProfile {
  return KIMI_REGION_PROFILES[currentKimiRegion()];
}

export function freshKimiProfile(): KimiRegionProfile {
  return KIMI_REGION_PROFILES[resolveKimiRegionFresh().region];
}

export function refreshKimiRegion(): KimiRegion {
  return resolveKimiRegionFresh().region;
}

export function resetKimiRegionCache(): void {
  resolver = undefined;
}
