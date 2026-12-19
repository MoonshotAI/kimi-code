import { ScopeActivation } from '#/_base/di/scope';
import { IBootstrapService } from '#/app/bootstrap/bootstrap';
import { BootstrapService } from '#/app/bootstrap/bootstrapService';
import type { CompositionModule } from '#/app/composition/module';
import { IConfigRegistry, IConfigService } from '#/app/config/config';
import { ConfigRegistry, ConfigService } from '#/app/config/configService';
import { IFlagService } from '#/app/flag/flag';
import { IFlagRegistry } from '#/app/flag/flagRegistry';
import { FlagRegistryService } from '#/app/flag/flagRegistryService';
import { FlagService } from '#/app/flag/flagService';
import { IManagedPolicyOptions, IManagedPolicyService } from '#/app/managedPolicy/managedPolicy';
import { DefaultManagedPolicyOptions, ManagedPolicyService } from '#/app/managedPolicy/managedPolicyService';
import { IManagedPolicyTrustChecker, ManagedPolicyTrustCheckerService } from '#/app/managedPolicy/trust';
import { IProjectTrustStore, ProjectTrustStore } from '#/project/projectTrust/projectTrustStore';

export function configModule(): CompositionModule {
  return {
    name: 'config',
    app: (add) => {
      add(IProjectTrustStore, ProjectTrustStore, ScopeActivation.OnScopeCreated, 'workspaceTrustStore');
      add(IBootstrapService, BootstrapService, ScopeActivation.OnScopeCreated, 'bootstrap');
      add(IConfigRegistry, ConfigRegistry, ScopeActivation.OnScopeCreated, 'config');
      add(IConfigService, ConfigService, ScopeActivation.OnScopeCreated, 'config');
      add(IFlagRegistry, FlagRegistryService, ScopeActivation.OnScopeCreated, 'flag');
      add(IFlagService, FlagService, ScopeActivation.OnScopeCreated, 'flag');
      add(IManagedPolicyTrustChecker, ManagedPolicyTrustCheckerService, ScopeActivation.OnScopeCreated, 'managedPolicy');
      add(IManagedPolicyOptions, DefaultManagedPolicyOptions, ScopeActivation.OnScopeCreated, 'managedPolicy');
      add(IManagedPolicyService, ManagedPolicyService, ScopeActivation.OnScopeCreated, 'managedPolicy');
    },
  };
}
