import { ScopeActivation } from '#/_base/di/scope';
import { IAgentShellCommandService } from '#/agent/shellCommand/shellCommand';
import { AgentShellCommandService } from '#/agent/shellCommand/shellCommandService';
import type { CompositionModule } from '#/app/composition/module';
import { IGitService } from '#/app/git/git';
import { GitService } from '#/app/git/gitService';
import { FileProjectPersistence } from '#/app/project/fileProjectPersistence';
import { IProjectService } from '#/app/project/project';
import { IProjectPersistence } from '#/app/project/projectPersistence';
import { ProjectService } from '#/app/project/projectService';
import { IProjectAliases } from '#/app/projectAliases/projectAliases';
import { ProjectAliasesService } from '#/app/projectAliases/projectAliasesService';
import { IProjectLocalConfigService } from '#/app/projectLocalConfig/projectLocalConfig';
import { IProjectSessions } from '#/app/projectSessions/projectSessions';
import { ProjectSessionsService } from '#/app/projectSessions/projectSessionsService';
import { ISessionAdmission } from '#/app/sessionAdmission/sessionAdmission';
import { SessionAdmissionService } from '#/app/sessionAdmission/sessionAdmissionService';
import { ISessionLegacyService } from '#/app/sessionLegacy/sessionLegacy';
import { SessionLegacyService } from '#/app/sessionLegacy/sessionLegacyService';
import { ISessionManager } from '#/app/sessionManager/sessionManager';
import { SessionManager } from '#/app/sessionManager/sessionManagerService';
import { ISessionPresence } from '#/app/sessionPresence/sessionPresence';
import { SessionPresenceService } from '#/app/sessionPresence/sessionPresenceService';
import { FileProjectLocalConfigService } from '#/persistence/backends/node-fs/projectLocalConfigService';
import { IProjectInstanceManager } from '#/project/projectInstance/projectInstanceManager';
import { ProjectInstanceManager } from '#/project/projectInstance/projectInstanceManagerService';
import { IAgentLifecycleService } from '#/session/agentLifecycle/agentLifecycle';
import { AgentLifecycleService } from '#/session/agentLifecycle/agentLifecycleService';
import { ISessionMetadata } from '#/session/sessionMetadata/sessionMetadata';
import { SessionMetadata } from '#/session/sessionMetadata/sessionMetadataService';
import { ISessionSnapshotService } from '#/session/sessionSnapshot/sessionSnapshot';
import { SessionSnapshotService } from '#/session/sessionSnapshot/sessionSnapshotService';
import { ISessionSubagentService } from '#/session/subagent/subagent';
import { ISessionSubagentModelsValidationService } from '#/session/subagent/subagentModelsValidation';
import { SessionSubagentModelsValidationService } from '#/session/subagent/subagentModelsValidationService';
import { ISessionSubagentScopeCacheService } from '#/session/subagent/subagentScopeCache';
import { SessionSubagentScopeCacheService } from '#/session/subagent/subagentScopeCacheService';
import { SessionSubagentService } from '#/session/subagent/subagentService';
import { AgentWorkspaceContextService } from '#/session/workspaceContext/agentWorkspaceContextService';
import { ISessionWorkspaceContext } from '#/session/workspaceContext/workspaceContext';
import { SessionWorkspaceContextService } from '#/session/workspaceContext/workspaceContextService';

export function workspaceModule(): CompositionModule {
  return {
    name: 'workspace',
    app: (add) => {
      add(IGitService, GitService, ScopeActivation.OnScopeCreated, 'git');
      add(IProjectLocalConfigService, FileProjectLocalConfigService, ScopeActivation.OnScopeCreated, 'projectLocalConfig');
      add(IProjectInstanceManager, ProjectInstanceManager, ScopeActivation.OnScopeCreated, 'workspaceInstanceManager');
      add(ISessionManager, SessionManager, ScopeActivation.OnScopeCreated, 'sessionManager');
      add(ISessionLegacyService, SessionLegacyService, ScopeActivation.OnScopeCreated, 'sessionLegacy');
      add(IProjectService, ProjectService, ScopeActivation.OnScopeCreated, 'workspace');
      add(IProjectPersistence, FileProjectPersistence, ScopeActivation.OnScopeCreated, 'workspace');
      add(IProjectAliases, ProjectAliasesService, ScopeActivation.OnScopeCreated, 'workspaceAliases');
      add(IProjectSessions, ProjectSessionsService, ScopeActivation.OnScopeCreated, 'workspaceSessions');
      add(ISessionAdmission, SessionAdmissionService, ScopeActivation.OnScopeCreated, 'sessionAdmission');
      add(ISessionPresence, SessionPresenceService, ScopeActivation.OnScopeCreated, 'sessionPresence');
    },
    session: (add) => {
      add(ISessionMetadata, SessionMetadata, ScopeActivation.OnScopeCreated, 'sessionMetadata');
      add(ISessionSnapshotService, SessionSnapshotService, ScopeActivation.OnScopeCreated, 'sessionSnapshot');
      add(IAgentLifecycleService, AgentLifecycleService, ScopeActivation.OnScopeCreated, 'agentLifecycle');
      add(ISessionSubagentService, SessionSubagentService, ScopeActivation.OnScopeCreated, 'subagent');
      add(ISessionSubagentModelsValidationService, SessionSubagentModelsValidationService, ScopeActivation.OnScopeCreated, 'subagent');
      add(ISessionSubagentScopeCacheService, SessionSubagentScopeCacheService, ScopeActivation.OnScopeCreated, 'subagent');
      add(ISessionWorkspaceContext, SessionWorkspaceContextService, ScopeActivation.OnScopeCreated, 'workspaceContext');
    },
    agent: (add) => {
      add(ISessionWorkspaceContext, AgentWorkspaceContextService, ScopeActivation.OnScopeCreated, 'workspaceContext');
      add(IAgentShellCommandService, AgentShellCommandService, ScopeActivation.OnScopeCreated, 'shellCommand');
    },
  };
}
