import { ScopeActivation } from '#/_base/di/instantiation';
import { LifecycleScope } from '#/app/scopes';
import { Feature } from '#/features/feature';
import { IAgentTowerService } from '#/features/tower/tower';
import { AgentTowerService } from '#/features/tower/towerService';

import { IAgentModeMutexService } from './agent/modeMutex/modeMutex';
import { AgentModeMutexService } from './agent/modeMutex/modeMutexService';
import { IAgentPermissionGate } from './agent/permissionGate/permissionGate';
import { AgentPermissionGate } from './agent/permissionGate/permissionGateService';
import { IAgentPermissionModeService } from './agent/permissionMode/permissionMode';
import { AgentPermissionModeService } from './agent/permissionMode/permissionModeService';
import { IAgentPermissionPolicyService } from './agent/permissionPolicy/permissionPolicy';
import { AgentPermissionPolicyService } from './agent/permissionPolicy/permissionPolicyService';
import { IAgentPermissionRulesService } from './agent/permissionRules/permissionRules';
import { AgentPermissionRulesService } from './agent/permissionRules/permissionRulesService';
import { IProjectPermissionRulesService } from './agent/permissionRules/projectPermissionRules';
import { ProjectPermissionRulesService } from './agent/permissionRules/projectPermissionRulesService';
import { IAgentToolApprovalService } from './agent/toolApproval/toolApproval';
import { AgentToolApprovalService } from './agent/toolApproval/toolApprovalService';
import { IAgentToolPolicyService } from './agent/toolPolicy/toolPolicy';
import { AgentToolPolicyService } from './agent/toolPolicy/toolPolicyService';
import { ISessionPermissionModeCoordinator } from './session/permissionMode/sessionPermissionModeCoordinator';
import { SessionPermissionModeCoordinator } from './session/permissionMode/sessionPermissionModeCoordinatorService';
import { ISessionToolPolicy } from './session/sessionToolPolicy/sessionToolPolicy';
import { SessionToolPolicyService } from './session/sessionToolPolicy/sessionToolPolicyService';
import { ISessionToolPolicyGate } from './session/sessionToolPolicyGate/sessionToolPolicyGate';
import { NoopSessionToolPolicyGate } from './session/sessionToolPolicyGate/sessionToolPolicyGateService';

export class PermissionFeature extends Feature {
  static override readonly name = 'permission';

  constructor() {
    super();
    this.contributeService(LifecycleScope.Session, ISessionToolPolicy, SessionToolPolicyService, {
      activation: ScopeActivation.OnScopeCreated,
    });
    this.contributeService(
      LifecycleScope.Session,
      ISessionPermissionModeCoordinator,
      SessionPermissionModeCoordinator,
      { activation: ScopeActivation.OnScopeCreated },
    );
    this.contributeService(
      LifecycleScope.Session,
      ISessionToolPolicyGate,
      NoopSessionToolPolicyGate,
      { activation: ScopeActivation.OnScopeCreated },
    );
    this.contributeService(
      LifecycleScope.Session,
      IProjectPermissionRulesService,
      ProjectPermissionRulesService,
      { activation: ScopeActivation.OnScopeCreated },
    );
    this.contributeAgentService(IAgentPermissionGate, AgentPermissionGate, {
      activation: ScopeActivation.OnScopeCreated,
    });
    this.contributeAgentService(IAgentToolApprovalService, AgentToolApprovalService, {
      activation: ScopeActivation.OnScopeCreated,
    });
    this.contributeAgentService(IAgentModeMutexService, AgentModeMutexService, {
      activation: ScopeActivation.OnScopeCreated,
    });
    this.contributeAgentService(IAgentTowerService, AgentTowerService, {
      activation: ScopeActivation.OnScopeCreated,
    });
    this.contributeAgentService(IAgentToolPolicyService, AgentToolPolicyService, {
      activation: ScopeActivation.OnScopeCreated,
    });
    this.contributeAgentService(IAgentPermissionModeService, AgentPermissionModeService, {
      activation: ScopeActivation.OnScopeCreated,
    });
    this.contributeAgentService(IAgentPermissionPolicyService, AgentPermissionPolicyService, {
      activation: ScopeActivation.OnScopeCreated,
    });
    this.contributeAgentService(IAgentPermissionRulesService, AgentPermissionRulesService, {
      activation: ScopeActivation.OnScopeCreated,
    });
  }
}
