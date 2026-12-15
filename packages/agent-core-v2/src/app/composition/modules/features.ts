import { SyncDescriptor } from '#/_base/di/descriptors';
import type { ServiceClassRecipe } from '#/_base/di/fiber';
import { ScopeActivation } from '#/_base/di/scope';
import type { CompositionModule } from '#/app/composition/module';
import { IFeatureManager } from '#/app/feature/featureManager';
import { FeatureManagerService } from '#/app/feature/featureManagerService';

export function featureModule(features: readonly ServiceClassRecipe[]): CompositionModule {
  return {
    name: 'features',
    app: (add) => {
      add(
        IFeatureManager,
        new SyncDescriptor(FeatureManagerService, [features]),
        ScopeActivation.OnScopeCreated,
        'feature',
      );
    },
  };
}
