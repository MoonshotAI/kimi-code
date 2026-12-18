import { RESOURCE_CONFIGS_PATH } from '@moonshot-ai/kimi-code-product/client-configs/node';
import {
  clientBannerDefinition,
  markResourceConfigItemShown,
  selectResourceConfigItem,
  type ClientBanner,
  type ResourceConfigItem,
} from '@moonshot-ai/kimi-code-product/resource-configs/node';
import type { KimiHarness } from '@moonshot-ai/kimi-code-sdk/lite';
import { z } from 'zod';

import { clientConfigs } from '#/utils/client-configs';
import { getCacheDir } from '#/utils/paths';

type ClientBannerAuth = Pick<KimiHarness['auth'], 'getCachedAccessToken' | 'getManagedUserInfo'>;

export class ClientBannerLoader {
  constructor(
    private readonly clientVersion: string,
    private readonly auth: ClientBannerAuth,
  ) {}

  load(): Promise<ResourceConfigItem<ClientBanner> | null> {
    return selectResourceConfigItem(clientBannerDefinition, {
      clientVersion: this.clientVersion,
      cacheDir: getCacheDir(),
      fetchConfig: (name) => clientConfigs.fetch(name, z.unknown(), { path: RESOURCE_CONFIGS_PATH }),
      getUserInfo: async () =>
        (await this.auth.getCachedAccessToken()) === undefined ? null : this.auth.getManagedUserInfo(),
    });
  }

  markShown(id: string): Promise<void> {
    return markResourceConfigItemShown(clientBannerDefinition, id, { cacheDir: getCacheDir() });
  }
}
