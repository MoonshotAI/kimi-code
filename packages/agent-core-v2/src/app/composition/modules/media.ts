import { ScopeActivation } from '#/_base/di/scope';
import { IImageLimitsService } from '#/agent/media/imageLimits';
import { ImageLimitsService } from '#/agent/media/imageLimitsService';
import { IAgentMediaResolverService } from '#/agent/media/mediaResolver';
import { AgentMediaResolverService } from '#/agent/media/mediaResolverService';
import { IAgentMediaToolsRegistrar } from '#/agent/media/mediaTools';
import { AgentMediaToolsRegistrar } from '#/agent/media/mediaToolsRegistrar';
import { AgentReadMediaModeService, IAgentReadMediaModeService } from '#/agent/media/readMediaMode';
import { ISessionMediaStore } from '#/agent/media/sessionMediaStore';
import { SessionMediaStoreService } from '#/agent/media/sessionMediaStoreService';
import type { CompositionModule } from '#/app/composition/module';

export function mediaModule(): CompositionModule {
  return {
    name: 'media',
    app: (add) => {
      add(IImageLimitsService, ImageLimitsService, ScopeActivation.OnDemand, 'media');
    },
    session: (add) => {
      add(ISessionMediaStore, SessionMediaStoreService, ScopeActivation.OnScopeCreated, 'media');
    },
    agent: (add) => {
      add(IAgentReadMediaModeService, AgentReadMediaModeService, ScopeActivation.OnScopeCreated, 'media');
      add(IAgentMediaToolsRegistrar, AgentMediaToolsRegistrar, ScopeActivation.OnScopeCreated, 'media');
      add(IAgentMediaResolverService, AgentMediaResolverService, ScopeActivation.OnScopeCreated, 'media');
    },
  };
}
