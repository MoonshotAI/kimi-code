import { createDecorator, type ServiceIdentifier } from '#/_base/di/instantiation';
import { LifecycleScope } from '#/app/scopes';
import { IBootstrapService } from '#/app/bootstrap/bootstrap';
import { ScopeActivation, registerScopedService } from '#/_base/di/scope';

import { createPlatformTrustChecker, type ManagedPathTrustChecker } from './trustCheck';

export * from './trustCheck';

export interface IManagedPolicyTrustChecker extends ManagedPathTrustChecker {
  readonly _serviceBrand: undefined;
}

export const IManagedPolicyTrustChecker: ServiceIdentifier<IManagedPolicyTrustChecker> =
  createDecorator<IManagedPolicyTrustChecker>('managedPolicyTrustChecker');

export class ManagedPolicyTrustCheckerService implements IManagedPolicyTrustChecker {
  declare readonly _serviceBrand: undefined;
  private readonly checker: ManagedPathTrustChecker;

  constructor(@IBootstrapService bootstrap: IBootstrapService) {
    this.checker = createPlatformTrustChecker(bootstrap.platform);
  }

  checkPaths(paths: readonly string[]): ReadonlyMap<string, string> {
    return this.checker.checkPaths(paths);
  }
}

registerScopedService(
  LifecycleScope.App,
  IManagedPolicyTrustChecker,
  ManagedPolicyTrustCheckerService,
  ScopeActivation.OnDemand,
  'managedPolicy',
);
