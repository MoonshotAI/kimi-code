import { isDeepStrictEqual } from 'node:util';

import type { IConfigService } from '@moonshot-ai/agent-core-v2';
import {
  MANAGED_CONFIG_SECTIONS,
  readUserManagedConfigShape,
} from '@moonshot-ai/agent-core-v2/features/auth/managedConfigShape';
import type { ManagedKimiConfigShape } from '@moonshot-ai/agent-core-v2/features/providerCatalog/config/managedModels';

import type { KimiAuthConfigStore } from '#/auth';
import { invalidConfigForUpdateError } from '#/config/index';

const MANAGED_KEYS: ReadonlySet<string> = new Set(MANAGED_CONFIG_SECTIONS);

export function engineAuthConfigStore(
  configPath: string,
  config: () => IConfigService,
): KimiAuthConfigStore {
  const readSnapshots = new WeakMap<ManagedKimiConfigShape, ManagedKimiConfigShape>();
  return {
    read: async () => {
      const service = config();
      await service.reload();
      try {
        for (const section of MANAGED_CONFIG_SECTIONS) service.assertValid(section);
      } catch (error) {
        throw invalidConfigForUpdateError(configPath, error);
      }
      const snapshot = readUserManagedConfigShape(service);
      const shape = structuredClone(snapshot);
      readSnapshots.set(shape, structuredClone(snapshot));
      return shape;
    },
    write: async (next) => {
      const snapshot = readSnapshots.get(next);
      if (snapshot === undefined) {
        throw new Error('Kimi auth config can only be written from the object read returned.');
      }
      const unmanaged = Object.keys(next).filter(
        (key) => !MANAGED_KEYS.has(key) && next[key] !== undefined,
      );
      if (unmanaged.length > 0) {
        throw new Error(`Kimi auth cannot write config keys: ${unmanaged.join(', ')}.`);
      }
      const changed = MANAGED_CONFIG_SECTIONS.filter(
        (section) => !isDeepStrictEqual(snapshot[section], next[section]),
      );
      await config().replaceSections(
        Object.fromEntries(changed.map((section) => [section, next[section]])),
      );
    },
  };
}
