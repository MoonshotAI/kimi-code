import type { LiveRef } from '#/_base/di/instantiation';
import type { ILogService } from '#/_base/log/log';
import type { IAgentIdentity } from '#/features/agentProfile/identity/agentIdentity';
import type { IBuiltinAgentProfileLoader } from '#/features/agentProfile/catalog/builtinAgentProfileLoader';
import type { IAgentProfileRegistry } from '#/features/agentProfile/catalog/agentProfileRegistry';
import type { IBootstrapService } from '#/app/bootstrap/bootstrap';
import type { ICapabilityService } from '#/app/capability/capability';
import type { IConfigService } from '#/app/config/config';
import type { IGitService } from '#/app/git/git';
import type { IManagedPolicyService } from '#/features/managedPolicy/managedPolicy';
import type { McpOAuthService } from '#/mcpCore/oauth/service';
import type { IMcpConfigStore } from '#/features/mcp/app/mcpConfig/configStore';
import type { IPluginService } from '#/features/plugin/app/plugin';
import type { ISessionManager } from '#/app/sessionManager/sessionManager';
import type { IBuiltinSkillSource } from '#/features/skill/catalog/builtinSkillSource';
import type { IUserFileSkillSource } from '#/features/skill/catalog/userFileSkillSource';
import type { IAppStateService } from '#/app/state/appState';
import type { ITelemetryService } from '#/app/telemetry/telemetry';
import type { IProjectService } from '#/app/project/project';
import type { IProjectPersistence } from '#/app/project/projectPersistence';
import type { IAtomicDocumentStore } from '#/persistence/interface/atomicDocumentStore';
import type { SessionLifecycleService } from '#/project/sessionLifecycle/sessionLifecycleService';
import type { IProjectContext } from '#/project/projectContext/projectContext';
import type { IPluginAgentProfileLoader } from '#/features/agentProfile/project/pluginAgentProfileLoader';
import type { IUserAgentProfileLoader } from '#/features/agentProfile/project/userAgentProfileLoader';
import type { IProjectTrust } from '#/features/managedPolicy/trust/projectTrust';
import type { IProjectTrustStore } from '#/features/managedPolicy/trust/projectTrustStore';
import type { ProgramMcpLease } from './programMcp';
import type { ProgramWorkdir } from './programWorkdirs';

export interface ProgramSessionControllerInput {
  readonly context: IProjectContext;
  readonly userAgentProfiles: IUserAgentProfileLoader;
  readonly pluginAgentProfiles: IPluginAgentProfileLoader;
  readonly managedPluginAgentProfiles?: IPluginAgentProfileLoader;
  readonly acquireMcp: (workDir?: string) => Promise<ProgramMcpLease>;
  readonly trust: IProjectTrust;
  readonly acquireWorkdir: (environmentId: string, cwd: string, followsPrimary?: boolean, launchDir?: string) => Promise<ProgramWorkdir>;
  readonly onDispose: () => void;
}

export interface ProgramDependencies {
  readonly appState: IAppStateService;
  readonly bootstrap: IBootstrapService;
  readonly config: IConfigService;
  readonly git: LiveRef<IGitService>;
  readonly identity: IAgentIdentity;
  readonly log: ILogService;
  readonly managedPolicy?: IManagedPolicyService;
  readonly oauth: McpOAuthService;
  readonly configStore: IMcpConfigStore;
  readonly plugins: IPluginService;
  readonly capabilities?: ICapabilityService;
  readonly sessionManager: LiveRef<ISessionManager>;
  readonly agentProfiles: IAgentProfileRegistry;
  readonly builtinAgentProfiles: IBuiltinAgentProfileLoader;
  readonly builtinSkills: IBuiltinSkillSource;
  readonly userSkills: IUserFileSkillSource;
  readonly telemetry: ITelemetryService;
  readonly docs: IAtomicDocumentStore;
  readonly workspaces: IProjectService;
  readonly workspaceStore: IProjectPersistence;
  readonly trustStore: IProjectTrustStore;
  createSessionController(input: ProgramSessionControllerInput): SessionLifecycleService;
}
