import { ScopeActivation } from '#/_base/di/scope';
import { IAgentModeMutexService } from '#/agent/modeMutex/modeMutex';
import { AgentModeMutexService } from '#/agent/modeMutex/modeMutexService';
import { IAgentPermissionGate } from '#/agent/permissionGate/permissionGate';
import { AgentPermissionGate } from '#/agent/permissionGate/permissionGateService';
import { IAgentPermissionModeService } from '#/agent/permissionMode/permissionMode';
import { AgentPermissionModeService } from '#/agent/permissionMode/permissionModeService';
import { IAgentPermissionPolicyService } from '#/agent/permissionPolicy/permissionPolicy';
import { AgentPermissionPolicyService } from '#/agent/permissionPolicy/permissionPolicyService';
import { IAgentPermissionRulesService } from '#/agent/permissionRules/permissionRules';
import { AgentPermissionRulesService } from '#/agent/permissionRules/permissionRulesService';
import { IProjectPermissionRulesService } from '#/agent/permissionRules/projectPermissionRules';
import { ProjectPermissionRulesService } from '#/agent/permissionRules/projectPermissionRulesService';
import { IAgentToolApprovalService } from '#/agent/toolApproval/toolApproval';
import { AgentToolApprovalService } from '#/agent/toolApproval/toolApprovalService';
import { IAgentToolPolicyService } from '#/agent/toolPolicy/toolPolicy';
import { AgentToolPolicyService } from '#/agent/toolPolicy/toolPolicyService';
import type { CompositionModule } from '#/app/composition/module';
import { IAgentTowerService } from '#/features/tower/tower';
import { AgentTowerService } from '#/features/tower/towerService';
import { ISessionPermissionModeCoordinator } from '#/session/permissionMode/sessionPermissionModeCoordinator';
import { SessionPermissionModeCoordinator } from '#/session/permissionMode/sessionPermissionModeCoordinatorService';
import { ISessionToolPolicy } from '#/session/sessionToolPolicy/sessionToolPolicy';
import { SessionToolPolicyService } from '#/session/sessionToolPolicy/sessionToolPolicyService';
import { ISessionToolPolicyGate } from '#/session/sessionToolPolicyGate/sessionToolPolicyGate';
import { NoopSessionToolPolicyGate } from '#/session/sessionToolPolicyGate/sessionToolPolicyGateService';

export function permissionModule(): CompositionModule {
  return {
    name: 'permission',
    session: (add) => {
      add(ISessionToolPolicy, SessionToolPolicyService, ScopeActivation.OnScopeCreated, 'sessionToolPolicy');
      add(ISessionPermissionModeCoordinator, SessionPermissionModeCoordinator, ScopeActivation.OnScopeCreated, 'permissionMode');
      add(ISessionToolPolicyGate, NoopSessionToolPolicyGate, ScopeActivation.OnScopeCreated, 'sessionToolPolicyGate');
      add(IProjectPermissionRulesService, ProjectPermissionRulesService, ScopeActivation.OnScopeCreated, 'projectPermissionRules');
    },
    agent: (add) => {
      add(IAgentPermissionGate, AgentPermissionGate, ScopeActivation.OnScopeCreated, 'permissionGate');
      add(IAgentToolApprovalService, AgentToolApprovalService, ScopeActivation.OnScopeCreated, 'toolApproval');
      add(IAgentModeMutexService, AgentModeMutexService, ScopeActivation.OnScopeCreated, 'modeMutex');
      add(IAgentTowerService, AgentTowerService, ScopeActivation.OnScopeCreated, 'tower');
      add(IAgentToolPolicyService, AgentToolPolicyService, ScopeActivation.OnScopeCreated, 'toolPolicy');
      add(IAgentPermissionModeService, AgentPermissionModeService, ScopeActivation.OnScopeCreated, 'permissionMode');
      add(IAgentPermissionPolicyService, AgentPermissionPolicyService, ScopeActivation.OnScopeCreated, 'permissionPolicy');
      add(IAgentPermissionRulesService, AgentPermissionRulesService, ScopeActivation.OnScopeCreated, 'permissionRules');
    },
  };
}
