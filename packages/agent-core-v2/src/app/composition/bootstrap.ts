import { SyncDescriptor } from '#/_base/di/descriptors';
import type { ServiceIdentifier } from '#/_base/di/instantiation';
import { createAppScope, type Scope, type ScopeSeed } from '#/_base/di/scope';
import {
  bootstrapSeed,
  resolveBootstrapOptions,
  type BootstrapInput,
} from '#/app/bootstrap/bootstrap';
import { FileSkillDiscovery } from '#/features/skill/catalog/fileSkillDiscovery';
import { ISkillDiscovery } from '#/features/skill/catalog/skillDiscovery';

import { createDefaultScopedServices } from './defaultComposition';

export interface BootstrapResult {
  readonly app: Scope;
}

export function bootstrap(input: BootstrapInput, extraSeeds: ScopeSeed = []): BootstrapResult {
  const options = resolveBootstrapOptions(input);
  const app = createAppScope({
    servicesByScope: createDefaultScopedServices(options),
    seeds: [...bootstrapSeed(input), ...skillSeed(), ...extraSeeds],
  });
  return { app };
}

function skillSeed(): ScopeSeed {
  return [
    [
      ISkillDiscovery as ServiceIdentifier<unknown>,
      new SyncDescriptor(FileSkillDiscovery, []),
    ],
  ];
}
