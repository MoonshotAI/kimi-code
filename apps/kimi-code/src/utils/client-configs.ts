import { join } from 'node:path';

import { kimiRegionProfile } from '@moonshot-ai/agent-core-v2/features/serviceRegion/profile';
import {
  ClientConfigClient,
  resolveClientConfigsBaseUrl,
} from '@moonshot-ai/kimi-code-product/client-configs/node';

import { getCacheDir } from '#/utils/paths';
import { currentKimiRegion } from '#/utils/region';

export function clientConfigsBaseUrl(region = currentKimiRegion()): string {
  return resolveClientConfigsBaseUrl(
    kimiRegionProfile(region).baseUrl,
    process.env['KIMI_CODE_BASE_URL'],
  );
}

export const clientConfigs = new ClientConfigClient({
  region: currentKimiRegion,
  baseUrlFor: clientConfigsBaseUrl,
  cacheDir: () => join(getCacheDir(), 'client-configs'),
});
