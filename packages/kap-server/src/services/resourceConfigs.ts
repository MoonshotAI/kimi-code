import { join } from 'node:path';

import { kimiRegionProfile } from '@moonshot-ai/agent-core-v2/features/serviceRegion/profile';
import { IBootstrapService, IOAuthService, type Scope } from '@moonshot-ai/agent-core-v2';
import {
  ClientConfigClient,
  RESOURCE_CONFIGS_PATH,
} from '@moonshot-ai/kimi-code-product/client-configs/node';
import {
  desktopAnnouncementDefinition,
  markResourceConfigItemShown,
  selectResourceConfigItem,
  type ResourceConfigDefinition,
} from '@moonshot-ai/kimi-code-product/resource-configs/node';
import { z } from 'zod';

import type { ResourceConfigItemDto } from '../protocol/rest-resource-configs';

const definitions = new Map<string, ResourceConfigDefinition<object>>([
  [desktopAnnouncementDefinition.name, desktopAnnouncementDefinition],
]);

export interface ResourceConfigsService {
  select(name: string, clientVersion: string): Promise<ResourceConfigItemDto | null>;
  markShown(name: string, id: string): Promise<boolean>;
}

export function createResourceConfigsService(core: Scope): ResourceConfigsService {
  const bootstrap = core.accessor.get(IBootstrapService);
  const auth = core.accessor.get(IOAuthService);
  const client = new ClientConfigClient({
    region: () => auth.getRegion(),
    baseUrlFor: (region) => bootstrap.getEnv('KIMI_CODE_BASE_URL') ?? kimiRegionProfile(region).baseUrl,
    cacheDir: () => undefined,
  });
  const cacheDir = join(bootstrap.homeDir, 'cache');

  return {
    async select(name, clientVersion) {
      const definition = definitions.get(name);
      if (definition === undefined) return null;
      const item = await selectResourceConfigItem(definition, {
        clientVersion,
        cacheDir,
        fetchConfig: (configName) =>
          client.fetch(configName, z.unknown(), { path: RESOURCE_CONFIGS_PATH }),
        getUserInfo: async () => ((await auth.status()).loggedIn ? auth.getManagedUserInfo() : null),
      });
      return item === null ? null : { id: item.id, content: { ...item.content } };
    },
    async markShown(name, id) {
      const definition = definitions.get(name);
      if (definition === undefined) return false;
      await markResourceConfigItemShown(definition, id, { cacheDir });
      return true;
    },
  };
}
