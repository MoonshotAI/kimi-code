import { ScopeActivation } from '#/_base/di/instantiation';
import { LifecycleScope } from '#/app/scopes';
import { Feature } from '#/features/feature';

import { IImageLimitsService } from './imageLimits';
import { ImageLimitsService } from './imageLimitsService';
import { IAgentMediaResolverService } from './mediaResolver';
import { AgentMediaResolverService } from './mediaResolverService';
import { IAgentMediaToolsRegistrar } from './mediaTools';
import { AgentMediaToolsRegistrar } from './mediaToolsRegistrar';
import { AgentReadMediaModeService, IAgentReadMediaModeService } from './readMediaMode';
import { ISessionMediaStore } from './sessionMediaStore';
import { SessionMediaStoreService } from './sessionMediaStoreService';

export class MediaFeature extends Feature {
  static override readonly name = 'media';

  constructor() {
    super();
    this.contributeService(LifecycleScope.App, IImageLimitsService, ImageLimitsService, {
      activation: ScopeActivation.OnDemand,
    });
    this.contributeService(LifecycleScope.Session, ISessionMediaStore, SessionMediaStoreService, {
      activation: ScopeActivation.OnScopeCreated,
    });
    this.contributeAgentService(IAgentReadMediaModeService, AgentReadMediaModeService, {
      activation: ScopeActivation.OnScopeCreated,
    });
    this.contributeAgentService(IAgentMediaToolsRegistrar, AgentMediaToolsRegistrar, {
      activation: ScopeActivation.OnScopeCreated,
    });
    this.contributeAgentService(IAgentMediaResolverService, AgentMediaResolverService, {
      activation: ScopeActivation.OnScopeCreated,
    });
  }
}
