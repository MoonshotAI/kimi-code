import { ScopeActivation, type ServicesAccessor } from '#/_base/di/instantiation';
import { IAgentScopeContext } from '#/agent/scopeContext/scopeContext';
import { AgentToolContribution } from '#/agent/toolRegistry/toolContribution';
import { LifecycleScope } from '#/app/scopes';
import { Feature } from '#/features/feature';
import { MAIN_AGENT_ID } from '#/session/agentLifecycle/agentLifecycle';

import {
  AgentProjectContextInjectionService,
  IAgentProjectContextInjectionService,
} from './projectContextInjection';
import { IProjectCloneService } from './clone/projectClone';
import { ProjectCloneService } from './clone/projectCloneService';
import { IProjectChatMarksService, ProjectChatMarksService } from './projectChatMarks';
import { IProjectDeletionService, ProjectDeletionService } from './projectDeletion';
import { IProjectLimitResumeService, ProjectLimitResumeService } from './projectLimitResume';
import {
  AgentProjectGuardService,
  IAgentProjectGuardService,
} from './projectPermissions';
import { AgentMainFolderCallsService, IAgentMainFolderCallsService } from './mainFolderCalls';
import { ISessionMainFolderWatch, SessionMainFolderWatch } from './mainFolderWatch';
import { PROJECT_THREAD_PROFILE_DEF } from './projectProfiles';
import { ISessionProjectService } from './projectSession';
import { SessionProjectService } from './projectSessionService';
import { IProjectStoreService } from './projectStore';
import { ProjectStoreService } from './projectStoreService';
import { IProjectWorktreeService } from './projectWorktrees';
import {
  ISessionInteractionBridge,
  SessionInteractionBridge,
} from './sessionInteractionBridge';
import { ISessionMessagingService } from './sessionMessaging';
import { SessionMessagingService } from './sessionMessagingService';
import { ISessionThreadsService } from './sessionThreads';
import { SessionThreadsService } from './sessionThreadsService';
import { AddToOutcomeTool, IAddToOutcomeTool } from './tools/addToOutcomeTool';
import { IForwardMessageTool, ForwardMessageTool } from './tools/forwardMessageTool';
import { IListModelsTool, ListModelsTool } from './tools/listModelsTool';
import {
  IResolveThreadInteractionTool,
  ResolveThreadInteractionTool,
} from './tools/resolveThreadInteractionTool';
import { IRoleDeleteTool, RoleDeleteTool } from './tools/roleDeleteTool';
import { IRoleWriteTool, RoleWriteTool } from './tools/roleWriteTool';
import { ISendMessageTool, SendMessageTool } from './tools/sendMessageTool';
import { IThreadCompactTool, ThreadCompactTool } from './tools/threadCompactTool';
import { IThreadConfigureTool, ThreadConfigureTool } from './tools/threadConfigureTool';
import { IThreadCreateTool, ThreadCreateTool } from './tools/threadCreateTool';
import { IThreadListTool, ThreadListTool } from './tools/threadListTool';
import { IThreadStopTool, ThreadStopTool } from './tools/threadStopTool';
import { IThreadMoveTool, ThreadMoveTool } from './tools/threadMoveTool';
import { IMergeThreadsTool, MergeThreadsTool } from './tools/mergeThreadsTool';
import { ITurnProgressTool, TurnProgressTool } from './tools/turnProgressTool';
import { IWrapUpTool, WrapUpTool } from './tools/wrapUpTool';
import { ProjectWorktreeService } from './worktree/projectWorktreeService';

function isProjectSession(accessor: ServicesAccessor): boolean {
  try {
    return accessor.get(ISessionProjectService).projectId !== undefined;
  } catch {
    return false;
  }
}

function isProjectCoordinator(accessor: ServicesAccessor): boolean {
  if (!isProjectSession(accessor)) return false;
  return accessor.get(IAgentScopeContext).agentId === MAIN_AGENT_ID;
}

function isProjectThread(accessor: ServicesAccessor): boolean {
  return isProjectSession(accessor) && accessor.get(IAgentScopeContext).meta?.type === 'independent';
}

function isProjectAgent(accessor: ServicesAccessor): boolean {
  if (!isProjectSession(accessor)) return false;
  const scope = accessor.get(IAgentScopeContext);
  return scope.agentId === MAIN_AGENT_ID || scope.meta?.type === 'independent';
}

export class ProjectFeature extends Feature {
  static override readonly name = 'project';

  constructor() {
    super();
    this.contributeService(LifecycleScope.App, IProjectStoreService, ProjectStoreService, {
      activation: ScopeActivation.OnScopeCreated,
    });
    this.contributeService(LifecycleScope.App, IProjectWorktreeService, ProjectWorktreeService, {
      activation: ScopeActivation.OnDemand,
    });
    this.contributeService(LifecycleScope.App, IProjectDeletionService, ProjectDeletionService, {
      activation: ScopeActivation.OnScopeCreated,
    });
    this.contributeService(LifecycleScope.App, IProjectCloneService, ProjectCloneService, {
      activation: ScopeActivation.OnScopeCreated,
    });
    this.contributeService(LifecycleScope.App, IProjectChatMarksService, ProjectChatMarksService, {
      activation: ScopeActivation.OnDemand,
    });
    this.contributeService(LifecycleScope.App, IProjectLimitResumeService, ProjectLimitResumeService, {
      activation: ScopeActivation.OnDemand,
    });
    this.contributeService(LifecycleScope.Session, ISessionProjectService, SessionProjectService, {
      activation: ScopeActivation.OnScopeCreated,
    });
    this.contributeService(LifecycleScope.Session, ISessionMainFolderWatch, SessionMainFolderWatch, {
      activation: ScopeActivation.OnDemand,
    });
    this.contributeService(LifecycleScope.Session, ISessionThreadsService, SessionThreadsService, {
      activation: ScopeActivation.OnScopeCreated,
    });
    this.contributeService(
      LifecycleScope.Session,
      ISessionMessagingService,
      SessionMessagingService,
      { activation: ScopeActivation.OnScopeCreated },
    );
    this.contributeService(
      LifecycleScope.Session,
      ISessionInteractionBridge,
      SessionInteractionBridge,
      { activation: ScopeActivation.OnScopeCreated },
    );
    this.contributeService(
      LifecycleScope.Agent,
      IAgentProjectGuardService,
      AgentProjectGuardService,
      { activation: ScopeActivation.OnScopeCreated },
    );
    this.contributeService(LifecycleScope.Agent, IAgentMainFolderCallsService, AgentMainFolderCallsService, {
      activation: ScopeActivation.OnScopeCreated,
    });
    this.contributeService(
      LifecycleScope.Agent,
      IAgentProjectContextInjectionService,
      AgentProjectContextInjectionService,
      { activation: ScopeActivation.OnScopeCreated },
    );

    this.registerProjectTool(IListModelsTool, ListModelsTool, 'ListModels', isProjectCoordinator);
    this.registerProjectTool(IThreadCreateTool, ThreadCreateTool, 'ThreadCreate', isProjectCoordinator);
    this.registerProjectTool(
      IThreadConfigureTool,
      ThreadConfigureTool,
      'ThreadConfigure',
      isProjectCoordinator,
    );
    this.registerProjectTool(IThreadListTool, ThreadListTool, 'ThreadList', isProjectCoordinator);
    this.registerProjectTool(IThreadStopTool, ThreadStopTool, 'ThreadStop', isProjectCoordinator);
    this.registerProjectTool(IThreadCompactTool, ThreadCompactTool, 'ThreadCompact', isProjectCoordinator);
    this.registerProjectTool(IThreadMoveTool, ThreadMoveTool, 'ThreadMove', isProjectCoordinator);
    this.registerProjectTool(
      IResolveThreadInteractionTool,
      ResolveThreadInteractionTool,
      'ResolveThreadInteraction',
      isProjectCoordinator,
    );
    this.registerProjectTool(
      IForwardMessageTool,
      ForwardMessageTool,
      'ForwardMessage',
      isProjectCoordinator,
    );
    this.registerProjectTool(IMergeThreadsTool, MergeThreadsTool, 'MergeThreads', isProjectCoordinator);

    this.registerProjectTool(IRoleWriteTool, RoleWriteTool, 'RoleWrite', isProjectCoordinator);
    this.registerProjectTool(IRoleDeleteTool, RoleDeleteTool, 'RoleDelete', isProjectCoordinator);

    this.registerProjectTool(ISendMessageTool, SendMessageTool, 'SendMessage', isProjectAgent);
    this.registerProjectTool(ITurnProgressTool, TurnProgressTool, 'TurnProgress', isProjectThread);
    this.registerProjectTool(IWrapUpTool, WrapUpTool, 'WrapUp', isProjectAgent);
    this.registerProjectTool(IAddToOutcomeTool, AddToOutcomeTool, 'AddToOutcome', isProjectAgent);

    this.contributeProfiles([PROJECT_THREAD_PROFILE_DEF]);
  }

  private registerProjectTool<T extends object>(
    id: import('#/_base/di/instantiation').ServiceIdentifier<T>,
    ctor: new (...args: never[]) => T,
    name: string,
    when: (accessor: ServicesAccessor) => boolean,
  ): void {
    this.contributeService(LifecycleScope.Agent, id, ctor, {
      activation: ScopeActivation.OnDemand,
    });
    this.provide(AgentToolContribution, {
      id: id as never,
      ctor: ctor as never,
      options: {
        name,
        domain: 'project',
        when,
      },
    });
  }
}
