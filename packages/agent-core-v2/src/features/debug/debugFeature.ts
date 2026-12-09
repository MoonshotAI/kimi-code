import { ScopeActivation } from '#/_base/di/instantiation';
import { LifecycleScope } from '#/app/scopes';
import { Feature } from '#/features/feature';
import { registerFeature } from '#/features/featureRegistry';

import { IDebugCascadeService } from './debugCascade';
import { DebugCascadeService } from './debugCascadeService';
import { IDebugGraphService } from './debugGraph';
import { DebugGraphService } from './debugGraphService';
import { IDebugLedgerService } from './debugLedger';
import { DebugLedgerService } from './debugLedgerService';

export class DebugFeature extends Feature {
  static override readonly name = 'debug';

  constructor() {
    super();
    this.contributeService(LifecycleScope.App, IDebugCascadeService, DebugCascadeService);
    this.contributeService(LifecycleScope.App, IDebugLedgerService, DebugLedgerService, {
      activation: ScopeActivation.OnScopeCreated,
    });
    this.contributeService(LifecycleScope.App, IDebugGraphService, DebugGraphService, {
      activation: ScopeActivation.OnScopeCreated,
    });
  }
}

registerFeature(DebugFeature);
