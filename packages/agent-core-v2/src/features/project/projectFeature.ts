import { ScopeActivation } from '#/_base/di/instantiation';
import { LifecycleScope } from '#/app/scopes';
import { Feature } from '#/features/feature';

import {
  AgentProjectContextInjectionService,
  IAgentProjectContextInjectionService,
} from './projectContextInjection';
import {
  AgentProjectGuardService,
  IAgentProjectGuardService,
} from './projectPermissions';
import { ISessionProjectService } from './projectSession';
import { SessionProjectService } from './projectSessionService';
import { IProjectStoreService } from './projectStore';
import { ProjectStoreService } from './projectStoreService';

export class ProjectFeature extends Feature {
  static override readonly name = 'project';

  constructor() {
    super();
    this.contributeService(LifecycleScope.App, IProjectStoreService, ProjectStoreService, {
      activation: ScopeActivation.OnScopeCreated,
    });
    this.contributeService(LifecycleScope.Session, ISessionProjectService, SessionProjectService, {
      activation: ScopeActivation.OnScopeCreated,
    });
    this.contributeService(
      LifecycleScope.Agent,
      IAgentProjectGuardService,
      AgentProjectGuardService,
      { activation: ScopeActivation.OnScopeCreated },
    );
    this.contributeService(
      LifecycleScope.Agent,
      IAgentProjectContextInjectionService,
      AgentProjectContextInjectionService,
      { activation: ScopeActivation.OnScopeCreated },
    );
  }
}
