import type { ServiceIdentifier, ServicesAccessor } from '#/_base/di/instantiation';
import type { IScopeHandle, ISessionScopeHandle, Scope } from '#/_base/di/scope';
import { IAgentCommandService } from '#/agent/command/agentCommand';
import { IAgentEnvironmentBindingService } from '#/agent/environmentBinding/environmentBinding';
import { IAgentFullCompactionService } from '#/features/compaction/fullCompaction';
import { IAgentLoopService } from '#/agent/loop/loop';
import { IAgentMcpService } from '#/features/mcp/agent/mcp';
import { IAgentPermissionModeService } from '#/agent/permissionMode/permissionMode';
import { IAgentShellCommandService } from '#/agent/shellCommand/shellCommand';
import { IAgentTaskService } from '#/features/task/agent/task';
import { IBootstrapService } from '#/app/bootstrap/bootstrap';
import { ICapabilityService } from '#/app/capability/capability';
import { IConfigService } from '#/app/config/config';
import { IFileService } from '#/app/file/fileService';
import { IFlagService } from '#/app/flag/flag';
import { IHostFolderBrowser } from '#/app/hostFolderBrowser/hostFolderBrowser';
import { IMcpManagementService } from '#/features/mcp/app/mcpManagement/mcpManagement';
import { IPluginService } from '#/features/plugin/app/plugin';
import { IProjectService } from '#/app/project/project';
import { ISessionIndex } from '#/app/sessionIndex/sessionIndex';
import { IOAuthService, IAuthSummaryService } from '#/features/auth/auth';
import { IAgentPlanService } from '#/features/plan/plan';
import { IModelsDevImportService } from '#/features/providerCatalog/config/modelsDevImport';
import { IProviderCatalogService } from '#/features/providerCatalog/catalog/providerCatalogService';
import { IProviderDiscoveryService } from '#/features/providerCatalog/config/discovery';
import { ISessionPromptPredictionService } from '#/features/promptPrediction/promptPrediction';
import { ISessionSkillCatalog } from '#/features/skill/session/skillCatalog';
import { ISessionTitleService } from '#/features/sessionTitle/sessionTitle';
import { ISessionTokenCountingService } from '#/features/tokenCounting/session/sessionTokenCounting';
import { ISessionUsageService } from '#/features/usage/session/sessionUsage';
import { IProjectInstanceManager } from '#/project/projectInstance/projectInstanceManager';
import { IAgentLifecycleService, MAIN_AGENT_ID } from '#/session/agentLifecycle/agentLifecycle';
import { getOrRestoreAgent, getOrRestoreAgentCreated } from '#/session/agentLifecycle/getOrRestoreAgent';
import { ensureMainAgentCreated, ensureMainAgentHandle } from '#/session/agentLifecycle/mainAgent';
import { ISessionActivityView } from '#/session/sessionActivity/sessionActivity';
import { ISessionMetadata } from '#/session/sessionMetadata/sessionMetadata';

import { LifecycleScope } from './scopes';
import { ISessionManager } from './sessionManager/sessionManager';
import { getLiveSessionById } from './sessionManager/sessionLookup';

export type ServiceRouteScope = 'core' | 'workspace' | 'session' | 'agent';

export interface ServiceRoute {
  readonly id: ServiceIdentifier<unknown>;
  readonly scope: LifecycleScope;
}

export interface RouteScopeRef {
  readonly workspaceId?: string;
  readonly sessionId?: string;
  readonly agentId?: string;
}

export interface ResolvedRouteScope {
  readonly kind: ServiceRouteScope;
  readonly handle: Scope | IScopeHandle;
  readonly sessionId?: string;
}

export const serviceRoutes: Readonly<Record<string, ServiceRoute>> = {
  sessionIndex: { id: ISessionIndex, scope: LifecycleScope.App },
  workspaceService: { id: IProjectService, scope: LifecycleScope.App },
  configService: { id: IConfigService, scope: LifecycleScope.App },
  providerCatalog: { id: IProviderCatalogService, scope: LifecycleScope.App },
  providerDiscovery: { id: IProviderDiscoveryService, scope: LifecycleScope.App },
  modelsDevImport: { id: IModelsDevImportService, scope: LifecycleScope.App },
  oauthService: { id: IOAuthService, scope: LifecycleScope.App },
  authSummaryService: { id: IAuthSummaryService, scope: LifecycleScope.App },
  flagService: { id: IFlagService, scope: LifecycleScope.App },
  pluginService: { id: IPluginService, scope: LifecycleScope.App },
  capabilityService: { id: ICapabilityService, scope: LifecycleScope.App },
  hostFolderBrowser: { id: IHostFolderBrowser, scope: LifecycleScope.App },
  bootstrapService: { id: IBootstrapService, scope: LifecycleScope.App },
  fileService: { id: IFileService, scope: LifecycleScope.App },
  workspaceInstanceManager: { id: IProjectInstanceManager, scope: LifecycleScope.App },
  sessionManager: { id: ISessionManager, scope: LifecycleScope.App },
  mcpManagementService: { id: IMcpManagementService, scope: LifecycleScope.App },
  sessionMetadata: { id: ISessionMetadata, scope: LifecycleScope.Session },
  sessionSkillCatalog: { id: ISessionSkillCatalog, scope: LifecycleScope.Session },
  sessionTitleService: { id: ISessionTitleService, scope: LifecycleScope.Session },
  sessionActivityView: { id: ISessionActivityView, scope: LifecycleScope.Session },
  sessionPromptPredictionService: { id: ISessionPromptPredictionService, scope: LifecycleScope.Session },
  agentTokenCountingService: { id: ISessionTokenCountingService, scope: LifecycleScope.Session },
  agentUsageService: { id: ISessionUsageService, scope: LifecycleScope.Session },
  agentLoopService: { id: IAgentLoopService, scope: LifecycleScope.Agent },
  agentProfileService: { id: IAgentLoopService, scope: LifecycleScope.Agent },
  agentPermissionModeService: { id: IAgentPermissionModeService, scope: LifecycleScope.Agent },
  agentCommandService: { id: IAgentCommandService, scope: LifecycleScope.Agent },
  agentEnvironmentBindingService: { id: IAgentEnvironmentBindingService, scope: LifecycleScope.Agent },
  agentShellCommandService: { id: IAgentShellCommandService, scope: LifecycleScope.Agent },
  agentPlanService: { id: IAgentPlanService, scope: LifecycleScope.Agent },
  agentTaskService: { id: IAgentTaskService, scope: LifecycleScope.Agent },
  agentMcpService: { id: IAgentMcpService, scope: LifecycleScope.Agent },
  agentFullCompactionService: { id: IAgentFullCompactionService, scope: LifecycleScope.Agent },
};

const SCOPE_DEPTH: Readonly<Record<LifecycleScope, number>> = {
  [LifecycleScope.App]: 0,
  [LifecycleScope.Session]: 1,
  [LifecycleScope.Agent]: 2,
};

const ROUTE_SCOPE_DEPTH: Readonly<Record<ServiceRouteScope, number>> = {
  core: 0,
  workspace: 0,
  session: 1,
  agent: 2,
};

export function resolveServiceRoute(name: string): ServiceRoute | undefined {
  return Object.hasOwn(serviceRoutes, name) ? serviceRoutes[name] : undefined;
}

export function isServiceAvailableInScope(
  serviceScope: LifecycleScope,
  requested: ServiceRouteScope,
): boolean {
  return ROUTE_SCOPE_DEPTH[requested] >= SCOPE_DEPTH[serviceScope];
}

export async function resolveRouteScope(
  root: { readonly accessor: ServicesAccessor },
  ref: RouteScopeRef,
  options: { readonly opened?: boolean } = {},
): Promise<ResolvedRouteScope | undefined> {
  if (ref.workspaceId !== undefined) {
    const lease = await root.accessor
      .get(IProjectInstanceManager)
      .acquire({ workspaceId: ref.workspaceId });
    try {
      const _program = lease.instance.program;
      return { kind: 'workspace', handle: root as Scope | IScopeHandle };
    } finally {
      lease.dispose();
    }
  }
  const sessionId = ref.sessionId ?? '';
  if (ref.sessionId === undefined) {
    return { kind: 'core', handle: root as Scope | IScopeHandle };
  }
  const session = getLiveSessionById(root.accessor, sessionId);
  if (session === undefined) return undefined;
  if (ref.agentId === undefined) return { kind: 'session', handle: session, sessionId };
  const agent = await resolveAgentScope(session, ref.agentId, options.opened !== false);
  if (agent === undefined) return undefined;
  return { kind: 'agent', handle: agent, sessionId };
}

async function resolveAgentScope(
  session: ISessionScopeHandle,
  agentId: string,
  opened: boolean,
) {
  if (agentId === MAIN_AGENT_ID) {
    if (opened) return ensureMainAgentHandle(session);
    const context = await ensureMainAgentCreated(session);
    return session.accessor.get(IAgentLifecycleService).handleOf(context.agentId);
  }
  return opened ? getOrRestoreAgent(session, agentId) : getOrRestoreAgentCreated(session, agentId);
}
