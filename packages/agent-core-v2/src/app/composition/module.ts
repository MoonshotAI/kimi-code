import type { ScopedServices } from '#/_base/di/scope';
import { LifecycleScope } from '#/app/scopes';

export interface CompositionModule {
  readonly name: string;
  readonly app?: ScopedServices;
  readonly session?: ScopedServices;
  readonly agent?: ScopedServices;
}

export function collectModules(
  modules: readonly CompositionModule[],
): Readonly<Record<LifecycleScope, ScopedServices>> {
  const forScope = (
    pick: (module: CompositionModule) => ScopedServices | undefined,
  ): ScopedServices =>
    (add) => {
      for (const module of modules) {
        pick(module)?.(add);
      }
    };
  return {
    [LifecycleScope.App]: forScope((module) => module.app),
    [LifecycleScope.Session]: forScope((module) => module.session),
    [LifecycleScope.Agent]: forScope((module) => module.agent),
  };
}
