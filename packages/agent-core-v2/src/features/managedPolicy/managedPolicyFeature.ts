import { ScopeActivation } from '#/_base/di/instantiation';
import { LifecycleScope } from '#/app/scopes';
import { Feature } from '#/features/feature';

import { IManagedPolicyOptions, IManagedPolicyService } from './managedPolicy';
import { DefaultManagedPolicyOptions, ManagedPolicyService } from './managedPolicyService';
import { IManagedPolicyTrustChecker, ManagedPolicyTrustCheckerService } from './trust';
import { IProjectTrustStore, ProjectTrustStore } from './trust/projectTrustStore';

export class ManagedPolicyFeature extends Feature {
  static override readonly name = 'managedPolicy';

  constructor() {
    super();
    this.contributeService(LifecycleScope.App, IProjectTrustStore, ProjectTrustStore, {
      activation: ScopeActivation.OnScopeCreated,
    });
    this.contributeService(
      LifecycleScope.App,
      IManagedPolicyTrustChecker,
      ManagedPolicyTrustCheckerService,
      { activation: ScopeActivation.OnScopeCreated },
    );
    this.contributeService(LifecycleScope.App, IManagedPolicyOptions, DefaultManagedPolicyOptions, {
      activation: ScopeActivation.OnScopeCreated,
    });
    this.contributeService(LifecycleScope.App, IManagedPolicyService, ManagedPolicyService, {
      activation: ScopeActivation.OnScopeCreated,
    });
  }
}
