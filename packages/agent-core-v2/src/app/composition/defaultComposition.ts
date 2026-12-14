import type { ServiceClassRecipe } from '#/_base/di/fiber';
import type { ScopedServices } from '#/_base/di/scope';
import type { IBootstrapOptions } from '#/app/bootstrap/bootstrap';
import { LifecycleScope } from '#/app/scopes';

import { builtinToolContributions } from './builtinTools';
import { defaultFeatures } from './defaultFeatures';
import { collectModules, type CompositionModule } from './module';
import { configModule } from './modules/config';
import { environmentModule } from './modules/environment';
import { featureModule } from './modules/features';
import { loopModule } from './modules/loop';
import { mcpModule } from './modules/mcp';
import { mediaModule } from './modules/media';
import { observabilityModule } from './modules/observability';
import { permissionModule } from './modules/permission';
import { pluginModule } from './modules/plugin';
import { profileModule } from './modules/profile';
import { storageModule } from './modules/storage';
import { toolRuntimeModule } from './modules/tools';
import { workspaceModule } from './modules/workspace';

export interface CompositionPlan {
  readonly modules: readonly CompositionModule[];
  readonly features: readonly ServiceClassRecipe[];
}

export function defaultComposition(options: IBootstrapOptions): CompositionPlan {
  const features = defaultFeatures;
  return {
    modules: [
      environmentModule(),
      configModule(),
      mcpModule(),
      mediaModule(),
      observabilityModule(),
      loopModule(),
      profileModule(),
      permissionModule(),
      workspaceModule(),
      pluginModule(),
      featureModule(features),
      storageModule({ homeDir: options.homeDir }),
      toolRuntimeModule(builtinToolContributions),
    ],
    features,
  };
}

export function createDefaultScopedServices(
  options: IBootstrapOptions,
): Readonly<Record<LifecycleScope, ScopedServices>> {
  return collectModules(defaultComposition(options).modules);
}
