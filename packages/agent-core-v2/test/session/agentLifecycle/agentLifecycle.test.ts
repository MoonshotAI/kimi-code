import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { appendContext } from '../../agent/contextMemory/stubs';

import { IAgentToolPolicyService } from '#/features/permission/agent/toolPolicy/toolPolicy';
import { AgentToolPolicyService } from '#/features/permission/agent/toolPolicy/toolPolicyService';
import { SyncDescriptor } from '#/_base/di/descriptors';
import { createDecorator, IInstantiationService } from '#/_base/di/instantiation';
import { InstantiationService } from '#/_base/di/instantiationService';
import { DisposableStore, toDisposable } from '#/_base/di/lifecycle';
import { ScopeActivation, type ISessionScopeHandle, type ScopedServiceAdder } from '#/_base/di/scope';
import { createScopedTestHost, TestInstantiationService } from '#/_base/di/test';
import { Event } from '#/_base/event';
import { IAgentAgentsMdReminderService } from '#/features/agentProfile/agentsMdReminder/agentsMdReminder';
import { IAgentChangeNotifierService } from '#/features/agentProfile/changeNotifier/changeNotifier';
import { IAgentMcpService } from '#/features/mcp/agent/mcp';
import { ISessionMediaStore } from '#/features/media/sessionMediaStore';
import { SessionMediaStoreService } from '#/features/media/sessionMediaStoreService';
import { IAgentPermissionModeService } from '#/features/permission/agent/permissionMode/permissionMode';
import { DEFAULT_PERMISSION_MODE_SECTION } from '#/features/permission/agent/permissionMode/configSection';
import { AgentPermissionModeService } from '#/features/permission/agent/permissionMode/permissionModeService';
import { PERMISSION_SECTION } from '#/features/permission/agent/permissionRules/configSection';
import { IAgentPermissionRulesService } from '#/features/permission/agent/permissionRules/permissionRules';
import { AgentPermissionRulesService } from '#/features/permission/agent/permissionRules/permissionRulesService';
import { IProjectPermissionRulesService } from '#/features/permission/agent/permissionRules/projectPermissionRules';
import { IAgentProfileService, type ProfileBindingSnapshot } from '#/features/agentProfile/agent/profile';
import { ProfileBind } from '#/features/agentProfile/agent/profileOps';
import { AgentProfileService } from '#/features/agentProfile/agent/profileService';
import { IAgentToolActivationService } from '#/agent/toolActivation/toolActivation';
import { IAgentToolDedupeService } from '#/agent/toolDedupe/toolDedupe';
import { ORGANIZATION_INSTRUCTIONS_HINT } from '#/features/agentProfile/catalog/organizationInstructions';
import { IEventBus, ISessionEventBus } from '#/app/event/eventBus';
import { IManagedPolicyService } from '#/features/managedPolicy/managedPolicy';
import { LifecycleScope } from '#/app/scopes';
import { IKosongConfigService } from '#/features/providerCatalog/config/kosongConfig';
import { McpConnectionManager } from '#/mcpCore/connection-manager';
import { ISessionPermissionModeCoordinator } from '#/features/permission/session/permissionMode/sessionPermissionModeCoordinator';
import { SessionPermissionModeCoordinator } from '#/features/permission/session/permissionMode/sessionPermissionModeCoordinatorService';
import { ISessionSnapshotService } from '#/session/sessionSnapshot/sessionSnapshot';
import { SessionSnapshotService } from '#/session/sessionSnapshot/sessionSnapshotService';
import { stubManagedPolicyService } from '../../features/managedPolicy/stubs';

import { ScopeUnits, type Fiber } from '#/_base/di/fiber';
import { Ledger } from '#/_base/lifecycle/ledger';
import { ILogService } from '#/_base/log/log';
import { INHERITED_IN_FLIGHT_TOOL_OUTPUT } from '#/agent/contextMemory/openToolExchange';
import type { ContextMessage } from '#/agent/contextMemory/types';
import { AgentEnvironmentService, IAgentEnvironmentOverlay, IAgentEnvironmentService } from '#/agent/environmentBinding/agentEnvironment';
import { IAgentEnvironmentBindingService } from '#/agent/environmentBinding/environmentBinding';
import { AgentEnvironmentBindingService } from '#/agent/environmentBinding/environmentBindingService';
import { IAgentFullCompactionService } from '#/features/compaction/fullCompaction';
import { AgentLoopEvent } from '#/agent/loop/agentLoopEvent';
import { IAgentLoopService } from '#/agent/loop/loop';
import { AgentMcpService } from '#/features/mcp/agent/mcpService';
import { IAgentMediaToolsRegistrar } from '#/features/media/mediaTools';
import {
    permissionModeConfiguredKey,
    permissionModeKey,
} from '#/features/permission/agent/permissionMode/permissionModeOps';
import { IAgentPluginService } from '#/features/plugin/agent/agentPlugin';
import { agentContextOf, IAgentScopeContext } from '#/agent/scopeContext/scopeContext';
import { IAgentStateService } from '#/agent/state/agentState';
import { AgentStateService } from '#/agent/state/agentStateService';
import { IAgentTaskService } from '#/features/task/agent/task';
import { AgentToolActivationService } from '#/agent/toolActivation/toolActivationService';
import { IAgentToolApprovalService } from '#/features/permission/agent/toolApproval/toolApproval';
import { AgentToolDedupeService } from '#/agent/toolDedupe/toolDedupeService';
import { IAgentToolExecutorService } from '#/agent/toolExecutor/toolExecutor';
import { AgentToolContribution } from '#/agent/toolRegistry/toolContribution';
import { IFeatureManager } from '#/app/feature/featureManager';
import { FeatureManagerService } from '#/app/feature/featureManagerService';
import { BashFeature } from '#/features/bash/bashFeature';
import { EditFeature } from '#/features/edit/editFeature';
import { FilesFeature } from '#/features/files/filesFeature';
import { IAgentToolRegistryService } from '#/agent/toolRegistry/toolRegistry';
import { IAgentIdentity } from '#/features/agentProfile/identity/agentIdentity';
import { DEFAULT_AGENT_PROFILE_NAME } from '#/features/agentProfile/catalog/agentProfileCatalog';
import { IBuiltinAgentProfileLoader } from '#/features/agentProfile/catalog/builtinAgentProfileLoader';
import { IBootstrapService } from '#/app/bootstrap/bootstrap';
import { IConfigService } from '#/app/config/config';
import { IEnvironmentService, type EnvironmentResolver } from '#/app/environment/environment';
import { AgentEventBusView, EventBusService } from '#/app/event/eventBusService';
import { IFlagService } from '#/app/flag/flag';
import { createMcpOAuthStore } from '#/features/mcp/app/mcpConfig/oauthStore';
import { IPluginService } from '#/features/plugin/app/plugin';
import { ITelemetryService } from '#/app/telemetry/telemetry';
import type { EnvironmentBinding } from '#/environment/environment';
import { EnvironmentError } from '#/environment/environmentRegistry';
import { FakeEnvironment } from '#/environment/fakeEnvironment';
import { ISessionBtwService, SIDE_QUESTION_SYSTEM_REMINDER } from '#/features/btw/btw';
import { SessionBtwService } from '#/features/btw/btwService';
import { IImageLimitsService } from '#/features/media/imageLimits';
import { stubImageLimits } from '../../features/media/stubs';
import { CRON_SECTION } from '#/features/cron/configSection';
import { AgentCronService, IAgentCronService } from '#/features/cron/cronService';
import { ICronCreateTool } from '#/features/cron/tools/cron-create/cron-create';
import { ICronDeleteTool } from '#/features/cron/tools/cron-delete/cron-delete';
import { ICronListTool } from '#/features/cron/tools/cron-list/cron-list';
import {
    attachInteractionAgent,
    cancelInteractionsForTurn,
    detachInteractionAgent,
    purgeInteractionSession,
} from '#/features/interaction/interactionWiring';
import { ISessionNotify } from '#/features/notify/sessionNotify';
import { UNKNOWN_CAPABILITY } from '#/features/providerCatalog/catalog/capability';
import { IProviderCatalogService } from '#/features/providerCatalog/catalog/providerCatalogService';
import { IProviderDiscoveryService } from '#/features/providerCatalog/config/discovery';
import { AgentReminderService, IAgentReminderService } from '#/features/reminder/reminderService';
import { ISessionSkillCatalog } from '#/features/skill/session/skillCatalog';
import { AgentTodoService, IAgentTodoService } from '#/features/todo/todoService';
import { ISessionTokenCountingService } from '#/features/tokenCounting/session/sessionTokenCounting';
import { interactions } from '#/human/interaction/facade';
import { McpOAuthService } from '#/mcpCore/oauth/service';
import { IHostClock } from '#/os/interface/hostClock';
import { IHostEnvironment } from '#/os/interface/hostEnvironment';
import { IHostFileSystem } from '#/os/interface/hostFileSystem';
import { InMemoryStorageService } from '#/persistence/backends/memory/inMemoryStorageService';
import { InMemorySessionLockService } from '#/persistence/backends/memory/sessionLockService';
import { BlobStoreService } from '#/persistence/backends/node-fs/blobStoreService';
import { IAppendLogStore } from '#/persistence/interface/appendLogStore';
import { IAtomicDocumentStore } from '#/persistence/interface/atomicDocumentStore';
import { IBlobStore } from '#/persistence/interface/blobStore';
import { ISessionLockService } from '#/persistence/interface/sessionLock';
import { IFileSystemStorageService } from '#/persistence/interface/storage';
import { IProjectInstanceManager } from '#/project/projectInstance/projectInstanceManager';
import { IProjectTrust } from '#/features/managedPolicy/trust/projectTrust';
import { IAgentLifecycleService } from '#/session/agentLifecycle/agentLifecycle';
import {
  AgentClosed,
  AgentOpened,
} from '#/session/agentLifecycle/agentLifecycleEvents';
import { AgentLifecycleService } from '#/session/agentLifecycle/agentLifecycleService';
import { getOrRestoreAgent } from '#/session/agentLifecycle/getOrRestoreAgent';
import { ensureMainAgent } from '#/session/agentLifecycle/mainAgent';
import { ISessionMcpHandle } from '#/features/mcp/session/sessionMcpHandle';
import { ISessionProjectInfo } from '#/session/projectInfo/projectInfo';
import { ISessionAgentProfileCatalog } from '#/features/agentProfile/session/sessionAgentProfileCatalog';
import { ISessionContext } from '#/session/sessionContext/sessionContext';
import { ISessionInstructionsProvider } from '#/session/sessionInstructions/instructionsProvider';
import { ISessionMetadata, type AgentMeta, type SessionMeta } from '#/session/sessionMetadata/sessionMetadata';
import { ISessionToolPolicy } from '#/features/permission/session/sessionToolPolicy/sessionToolPolicy';
import { ISessionToolPolicyGate } from '#/features/permission/session/sessionToolPolicyGate/sessionToolPolicyGate';
import { ISessionStateService } from '#/session/state/sessionState';
import { SessionStateService } from '#/session/state/sessionStateService';
import { ISessionSubagentService } from '#/features/subagent/session/subagent';
import { SessionSubagentService } from '#/features/subagent/session/subagentService';
import { ISessionWorkdir } from '#/session/workdir/workdir';
import { ISessionWorkspaceContext } from '#/session/workspaceContext/workspaceContext';
import { IEventDispatcher } from '#/state/eventDispatcher';
import { EventDispatcherService } from '#/state/eventDispatcherService';
import { ScopedAppendLogStore } from '../scopedAppendLogStore';
import { AGENT_WIRE_RECORD_KEY, createWireMetadataRecord, type WireRecord } from '#/wire/record';
import { IWireService } from '#/wire/wire';
import type { ToolCall } from '#human/message';
import type { OAuthTokens } from '@modelcontextprotocol/sdk/shared/auth.js';
import type { Message } from '@moonshot-ai/core/llm/message';
import { stubAgentContext } from '../../agent/agentContext/stubs';
import { recordingTelemetry, type TelemetryRecord } from '../../app/telemetry/stubs';
import { stubProviderDiscovery } from '../../stubs';
import { resetUnexpectedErrorHandler, setUnexpectedErrorHandler } from '#/_base/errors/unexpectedError';

const noopLog = {
  _serviceBrand: undefined,
  level: 'off',
  setLevel: () => {},
  flush: async () => {},
  error: () => {},
  warn: () => {},
  info: () => {},
  debug: () => {},
  child: () => noopLog,
} as unknown as ILogService;

const pluginServiceStub = {
  _serviceBrand: undefined,
  onDidReload: () => ({ dispose: () => {} }),
  listPlugins: async () => [],
  installPlugin: async () => ({ id: '' }) as never,
  setPluginEnabled: async () => {},
  setPluginMcpServerEnabled: async () => {},
  removePlugin: async () => {},
  reloadPlugins: async () => ({ added: [], removed: [], errors: [] }),
  getPluginInfo: async () => {
    throw new Error('getPluginInfo is not used by these tests');
  },
  listPluginCommands: async () => [],
  checkUpdates: async () => [],
  pluginSkillRoots: async () => [],
  enabledSessionStarts: async () => [],
  enabledMcpServers: async () => ({}),
  mcpServerEntries: async () => [],
  enabledHooks: async () => [],
  enabledSystemPrompts: async () => [],
  hasLoadedSnapshot: () => true,
} as unknown as IPluginService;

function recordingAppendLog(initial: readonly WireRecord[] = []) {
  const store = new ScopedAppendLogStore();
  if (initial.length > 0) {
    const agentId = initial.find((record) => record['agentId'] !== undefined)?.['agentId'] ?? 'main';
    if (typeof agentId !== 'string') throw new Error('Expected a string agent id for the test journal');
    store.seed(`sessions/ws_test/sess_test/agents/${agentId}`, AGENT_WIRE_RECORD_KEY, initial);
  }
  return { store, appended: store.appended };
}

function collectFileToolContributions(): readonly AgentToolContribution[] {
  const host = createScopedTestHost([], {
    app: (add) => {
      add(
        IFeatureManager,
        new SyncDescriptor(FeatureManagerService, [[FilesFeature, EditFeature, BashFeature]]),
        ScopeActivation.OnScopeCreated,
        'feature',
      );
    },
  });
  try {
    host.app.accessor.get(IFeatureManager);
    return [
      ...(host.app.instantiation as InstantiationService).fiberHost.collectionView(AgentToolContribution)
        .items,
    ];
  } finally {
    host.dispose();
  }
}

const fileToolContributions = collectFileToolContributions();

function lifecycleTestAgentServices(add: ScopedServiceAdder): void {
  add(IAgentEnvironmentService, AgentEnvironmentService, ScopeActivation.OnScopeCreated, 'agentEnvironmentBinding');
  add(IAgentEnvironmentBindingService, AgentEnvironmentBindingService, ScopeActivation.OnScopeCreated, 'agentEnvironmentBinding');
  add(IAgentMcpService, AgentMcpService, ScopeActivation.OnScopeCreated, 'mcp');
  add(IAgentPermissionModeService, AgentPermissionModeService, ScopeActivation.OnScopeCreated, 'permissionMode');
  add(IAgentPermissionRulesService, AgentPermissionRulesService, ScopeActivation.OnScopeCreated, 'permissionRules');
  add(IAgentProfileService, AgentProfileService, ScopeActivation.OnScopeCreated, 'profile');
  add(IAgentStateService, AgentStateService, ScopeActivation.OnScopeCreated, 'state');
  add(IAgentToolPolicyService, AgentToolPolicyService, ScopeActivation.OnDemand, 'toolPolicy');
  add(IAgentToolActivationService, AgentToolActivationService, ScopeActivation.OnScopeCreated, 'toolActivation');
  add(IAgentToolDedupeService, AgentToolDedupeService, ScopeActivation.OnScopeCreated, 'toolDedupe');
  add(IEventBus, AgentEventBusView, ScopeActivation.OnScopeCreated, 'eventView');
  add(IEventDispatcher, EventDispatcherService, ScopeActivation.OnScopeCreated, 'state');
  for (const { id, ctor, options } of fileToolContributions) {
    add(id, ctor, ScopeActivation.OnDemand, options.domain ?? 'unknown');
  }
}

describe('AgentLifecycleService', () => {
  let disposables: DisposableStore;
  let ix: TestInstantiationService;
  let registerAgent: ReturnType<typeof vi.fn<ISessionMetadata['registerAgent']>>;
  let atomicDocs: Map<string, unknown>;
  let stopAllOnExit: ReturnType<typeof vi.fn>;
  let suppressAllTerminalNotifications: ReturnType<typeof vi.fn>;
  let loopActiveTurnId: number | undefined;
  let loopPendingPromptIds: string[];
  let loopCancel: ReturnType<typeof vi.fn<IAgentLoopService['cancel']>>;
  let loopSettled: ReturnType<typeof vi.fn<IAgentLoopService['settled']>>;
  let loopReady: ReturnType<typeof vi.fn<IAgentLoopService['ready']>>;
  let loopReleasedFlag = false;
  let loopClose: ReturnType<typeof vi.fn<IAgentLoopService['close']>>;
  let loopSetProfile: ReturnType<typeof vi.fn<IAgentLoopService['setProfile']>>;
  let loopProfileSequence: ProfileBindingSnapshot[];
  let loopHasPersistedState: boolean;
  let beforeExecuteListeners: number;
  let didExecuteHookIds: string[];

  beforeEach(() => {
    disposables = new DisposableStore();
    ix = disposables.add(new TestInstantiationService());
    ix.setScopedServices({ [LifecycleScope.Agent]: lifecycleTestAgentServices });
    ix.stub(IManagedPolicyService, stubManagedPolicyService());
    ix.stub(IImageLimitsService, stubImageLimits());
    ix.set(ISessionStateService, new SessionStateService());
    ix.set(IAgentStateService, new AgentStateService());
    ix.stub(IAgentEnvironmentOverlay, {
      _serviceBrand: undefined,
      decorate: (lease) => lease,
    });
    ix.set(ISessionEventBus, new SyncDescriptor(EventBusService));
    ix.get(IAgentStateService).contributeState(permissionModeKey);
    ix.get(IAgentStateService).contributeState(permissionModeConfiguredKey);
    ix.stub(IAppendLogStore, recordingAppendLog().store);
    ix.stub(IFileSystemStorageService, new InMemoryStorageService());
    ix.stub(IBlobStore, new BlobStoreService(new InMemoryStorageService()));
    ix.set(ISessionMediaStore, new SyncDescriptor(SessionMediaStoreService));
    registerAgent = vi.fn<ISessionMetadata['registerAgent']>().mockResolvedValue(undefined);
    atomicDocs = new Map();
    ix.stub(ISessionContext, {
      _serviceBrand: undefined,
      sessionId: 'sess_test',
      workspaceId: 'ws_test',
      sessionDir: '/tmp/kimi-agentLifecycle-test',
      metaScope: 'test',
      cwd: '/tmp/kimi-agentLifecycle-work',
      scope: (subKey?: string) =>
        subKey === undefined || subKey === ''
          ? 'sessions/ws_test/sess_test'
          : `sessions/ws_test/sess_test/${subKey}`,
    } as unknown as ISessionContext);
    ix.stub(ISessionProjectInfo, {
      _serviceBrand: undefined,
      ready: Promise.resolve(),
      primaryByWorkspace: {},
      additionalDirs: [],
      onDidChange: Event.None,
    } as ISessionProjectInfo);
    ix.stub(IEnvironmentService, {
      onDidChange: () => ({ dispose: () => {} }),
      _serviceBrand: undefined,
      current: () => undefined,
      inspect: (binding) => new FakeEnvironment({ ...binding, generation: `${binding.environmentId}-one` }),
      acquire: (binding) => ({
        environment: new FakeEnvironment({ ...binding, generation: `${binding.environmentId}-one` }),
        track: (resource) => resource,
        dispose: () => {},
      }),
    });
    ix.stub(ISessionWorkdir, {
      _serviceBrand: undefined,
      environmentId: 'local',
      fs: undefined,
    } as unknown as ISessionWorkdir);
    ix.stub(IProjectTrust, {
      get: async () => false,
    } as unknown as IProjectTrust);
    ix.stub(IProjectPermissionRulesService, {
      _serviceBrand: undefined,
      ready: Promise.resolve(),
      rules: [],
      appendRules: async () => {},
    });
    ix.stub(IProjectInstanceManager, {
      _serviceBrand: undefined,
      onDidChange: () => ({ dispose: () => {} }),
      get: () => undefined,
    });
    let sessionMeta: SessionMeta = { id: 'sess_test', createdAt: 0, updatedAt: 0, archived: false };
    ix.stub(ISessionMetadata, {
      _serviceBrand: undefined,
      ready: Promise.resolve(),
      onDidChangeMetadata: () => ({ dispose: () => {} }),
      read: () => Promise.resolve(sessionMeta),
      update: (patch) => {
        sessionMeta = { ...sessionMeta, ...patch };
        return Promise.resolve();
      },
      updateSnapshot: (snapshot) => {
        sessionMeta = { ...sessionMeta, snapshot };
        return Promise.resolve();
      },
      setTitle: () => Promise.resolve(),
      setArchived: () => Promise.resolve(),
      registerAgent,
    });
    ix.set(ISessionSnapshotService, new SyncDescriptor(SessionSnapshotService));
    ix.set(ISessionPermissionModeCoordinator, disposables.add(new SessionPermissionModeCoordinator()));
    ix.stub(IBootstrapService, {
      _serviceBrand: undefined,
      homeDir: '/tmp/kimi-agentLifecycle-home',
      cwd: '/tmp/kimi-agentLifecycle-home',
      args: {},
      getEnv: () => undefined,
    } as unknown as IBootstrapService);
    ix.stub(IFlagService, {
      _serviceBrand: undefined,
      enabled: () => false,
    } as unknown as IFlagService);
    ix.stub(ISessionNotify, { _serviceBrand: undefined, ready: Promise.resolve(), enabled: false });
    ix.stub(ISessionWorkspaceContext, {
      _serviceBrand: undefined,
      workDir: '/tmp/kimi-agentLifecycle-work',
      additionalDirs: [],
      setWorkDir: () => {},
    } as unknown as ISessionWorkspaceContext);
    ix.stub(IPluginService, pluginServiceStub);
    ix.stub(IProviderDiscoveryService, stubProviderDiscovery());
    ix.stub(IConfigService, {
      ready: Promise.resolve(),
      assertValid: () => {},
      get: (() => undefined) as IConfigService['get'],
      onDidSectionChange: (() => ({ dispose: () => {} })) as IConfigService['onDidSectionChange'],
    } as unknown as IConfigService);
    const atomicDocsStore: IAtomicDocumentStore = {
      _serviceBrand: undefined,
      get: async <T>(scope: string, key: string): Promise<T | undefined> =>
        atomicDocs.get(`${scope}/${key}`) as T | undefined,
      set: async <T>(scope: string, key: string, value: T): Promise<void> => {
        atomicDocs.set(`${scope}/${key}`, value);
      },
      delete: async (scope: string, key: string): Promise<void> => {
        atomicDocs.delete(`${scope}/${key}`);
      },
      list: async (scope: string, prefix = ''): Promise<readonly string[]> =>
        [...atomicDocs.keys()]
          .filter((key) => key.startsWith(`${scope}/${prefix}`))
          .map((key) => key.slice(scope.length + 1)),
      acquire: () => ({ dispose: () => {} }),
    };
    ix.stub(IAtomicDocumentStore, atomicDocsStore);
    ix.stub(ILogService, noopLog);
    ix.stub(IAgentPluginService, {
      _serviceBrand: undefined,
      refreshSessionStart: async () => {},
    });
    ix.stub(IAgentToolRegistryService, {
      _serviceBrand: undefined,
      register: () => ({ dispose: () => {} }),
      resolve: () => undefined,
      list: () => [],
      listReferences: () => [],
    } as unknown as IAgentToolRegistryService);
    ix.stub(IAgentMediaToolsRegistrar, {
      _serviceBrand: undefined,
    } as IAgentMediaToolsRegistrar);
    beforeExecuteListeners = 0;
    didExecuteHookIds = [];
    ix.stub(IAgentToolExecutorService, {
      _serviceBrand: undefined,
      onBeforeExecuteTool: () => {
        beforeExecuteListeners += 1;
        return { dispose: () => {} };
      },
      onWillExecuteTool: () => ({ dispose: () => {} }),
      registerHook: (hook: { observe?: unknown }) => {
        beforeExecuteListeners += 1;
        if (hook.observe !== undefined) didExecuteHookIds.push('toolDedupe');
        return { dispose: () => {} };
      },
      handlers: () => [{ snapshot: () => ({ status: 'success' }), stop: stopAllOnExit }],
      hooks: {
        onDidExecuteTool: {
          register: (id: string) => {
            didExecuteHookIds.push(id);
            return { dispose: () => {} };
          },
        },
      },
    } as unknown as IAgentToolExecutorService);
    loopActiveTurnId = undefined;
    loopPendingPromptIds = [];
    loopCancel = vi.fn<IAgentLoopService['cancel']>((target) => {
      if (target?.promptId !== undefined) {
        loopPendingPromptIds = loopPendingPromptIds.filter((id) => id !== target.promptId);
        return true;
      }
      if (target?.turnId === undefined) {
        loopActiveTurnId = undefined;
      }
      return true;
    });
    loopSettled = vi.fn<IAgentLoopService['settled']>(async () => {
      if (loopActiveTurnId !== undefined || loopPendingPromptIds.length > 0) {
        throw new Error('Agent loop did not settle');
      }
    });
    const loopHistory: Message[] = [];
    let closePromise: Promise<void> | undefined;
    let loopProfile: ProfileBindingSnapshot = { thinkingLevel: 'off', systemPrompt: '' };
    loopHasPersistedState = false;
    loopProfileSequence = [];
    const loopStub = {
      _serviceBrand: undefined,
      ready: vi.fn(async () => {}),
      beforeStart: () => toDisposable(() => {}),
      get hasPersistedState() { return loopHasPersistedState; },
      baselineTools: () => [],
      data: () => ({
        ...(loopProfileSequence.length > 0 ? loopProfileSequence.shift()! : loopProfile),
        modelCapabilities: UNKNOWN_CAPABILITY,
      }),
      setProfile: vi.fn(async (profile: ProfileBindingSnapshot) => {
        loopProfile = { ...profile };
        const lifecycle = ix.get(IAgentLifecycleService);
        const current = lifecycle.list().at(-1)!;
        await lifecycle.handleOf(current.agentId)!.accessor.get(IEventDispatcher).dispatch(new ProfileBind({
          agentId: current.agentId,
          modelAlias: profile.modelAlias,
          profileName: profile.profileName,
          thinkingEffort: profile.thinkingLevel,
          systemPrompt: profile.systemPrompt,
          environmentDisclosure: profile.environmentDisclosure,
          renderGeneration: profile.renderGeneration,
          agentsMdPaths: profile.agentsMdPaths,
          activeToolNames: profile.activeToolNames,
          disallowedTools: profile.disallowedTools ?? [],
          subagents: profile.subagents,
        }));
      }),
      bindProfile: vi.fn(async () => {}),
      applyBindingSnapshot: vi.fn(async () => {}),
      setModel: vi.fn(async (model: string) => ({ model })),
      messages: () => loopHistory,
      rawHistory: () => loopHistory,
      previewRequestContent: () => ({
        systemPrompt: loopProfile.systemPrompt ?? '',
        tools: [],
        messages: [...loopHistory],
      }),
      historyRevision: () => 0,
      replaceHistory: (entries: readonly Message[]) => {
        loopHistory.splice(0, loopHistory.length, ...entries);
        return true;
      },
      initializeHistory: async (entries: readonly Message[]) => {
        loopHistory.splice(0, loopHistory.length, ...entries);
      },
      remind: (...entries: readonly Message[]) => {
        loopHistory.push(...entries);
      },
      flushReminders: () => {},
      addLoopHook: () => ({ dispose: () => {} }),
      addLoopImplementer: () => ({ dispose: () => {} }),
      snapshot: () => ({
        state: loopActiveTurnId === undefined ? 'idle' : 'running',
        activeTurnId: loopActiveTurnId,
        activePromptId: undefined,
        queue: loopPendingPromptIds.map((promptId) => ({
          role: 'user' as const,
          content: [],
          attributes: { promptId },
        })),
        notificationCount: 0,
        paused: false,
        hasPendingRequests: loopActiveTurnId !== undefined || loopPendingPromptIds.length > 0,
        turn: undefined,
        activeTraceId: undefined,
      }),
      cancel: loopCancel,
      settled: loopSettled,
      loop: { tryAcquireHold: vi.fn(() => ({ dispose: vi.fn() })), subscribe: () => () => {} },
      tryAcquireHold: vi.fn(() => ({ dispose: vi.fn() })),
      get hasReleased() {
        return loopReleasedFlag;
      },
      quiesceAndClose: vi.fn(async (options) => {
        for (const promptId of [...loopPendingPromptIds]) loopCancel({ promptId }, options?.reason);
        loopCancel(undefined, options?.reason);
        await loopSettled();
        await loopStub.close();
      }),
      close: vi.fn(() => closePromise ??= (async () => {
        for (const handler of ix.get(IAgentToolExecutorService).handlers()) {
          await handler.stop('Session closed');
        }
      })()),
    };
    loopReleasedFlag = false;
    loopReady = loopStub.ready;
    loopClose = loopStub.close;
    loopSetProfile = loopStub.setProfile;
    ix.stub(IAgentLoopService, loopStub as unknown as IAgentLoopService);
    ix.stub(ITelemetryService, {
      _serviceBrand: undefined,
      track2: () => {},
      setContext: () => {},
      withContext: () => ({
        _serviceBrand: undefined,
        track2: () => {},
        setContext: () => {},
      }) as unknown as ITelemetryService,
    } as unknown as ITelemetryService);
    ix.stub(IHostEnvironment, { _serviceBrand: undefined } as IHostEnvironment);
    ix.stub(IHostFileSystem, { _serviceBrand: undefined } as IHostFileSystem);
    ix.stub(IHostClock, { _serviceBrand: undefined } as IHostClock);
    ix.stub(IProviderCatalogService, {
      _serviceBrand: undefined,
      get: () => ({ spec: { provider: 'stub', name: 'stub', capability: {} } }),
    } as unknown as IProviderCatalogService);
    ix.stub(ISessionTokenCountingService, {
      estimateText: () => 0,
      estimateMessage: () => 0,
      estimateMessages: () => 0,
      recordTruncation: () => {},
    } as unknown as ISessionTokenCountingService);
    ix.stub(IProviderCatalogService, {
      _serviceBrand: undefined,
    } as IProviderCatalogService);
    ix.stub(IBuiltinAgentProfileLoader, {
      _serviceBrand: undefined,
      list: () => [],
    } as unknown as IBuiltinAgentProfileLoader);
    ix.stub(IAgentIdentity, {
      _serviceBrand: undefined,
      resolved: async () => ({ displayName: 'test' }),
    } as unknown as IAgentIdentity);
    ix.stub(IAgentAgentsMdReminderService, {
      _serviceBrand: undefined,
    } as IAgentAgentsMdReminderService);
    ix.stub(IAgentChangeNotifierService, {
      _serviceBrand: undefined,
      seedBeliefs: async () => {},
    } as unknown as IAgentChangeNotifierService);
    ix.stub(ISessionAgentProfileCatalog, {
      _serviceBrand: undefined,
      ready: Promise.resolve(),
      get: (name: string) => name === DEFAULT_AGENT_PROFILE_NAME
        ? { name, renderSystemPrompt: () => ({ text: 'test system prompt' }) }
        : undefined,
      getDefault: () => ({
        name: DEFAULT_AGENT_PROFILE_NAME,
        renderSystemPrompt: () => ({ text: 'test system prompt' }),
      }),
      list: () => [],
      load: () => Promise.resolve(),
      reload: () => Promise.resolve(),
      onDidChange: Event.None,
    } as unknown as ISessionAgentProfileCatalog);
    ix.stub(ISessionSkillCatalog, {
      _serviceBrand: undefined,
      catalog: { skills: [] },
      ready: Promise.resolve(),
      onDidChange: Event.None,
      load: () => Promise.resolve(),
      reload: () => Promise.resolve(),
    } as unknown as ISessionSkillCatalog);
    ix.stub(ISessionToolPolicy, {
      _serviceBrand: undefined,
      ready: Promise.resolve(),
      onDidChange: Event.None,
      disabledTools: () => [],
      setDisabledTools: () => Promise.resolve(),
    } as unknown as ISessionToolPolicy);
    ix.stub(ISessionToolPolicyGate, {
      _serviceBrand: undefined,
      disabledTools: [],
      onDidChange: Event.None as Event<void>,
    } satisfies ISessionToolPolicyGate);
    ix.stub(IAgentPermissionModeService, {
      _serviceBrand: undefined,
      mode: 'manual',
      applyStartupDefault: () => {},
      setMode: () => {},
      onDidChangeMode: Event.None,
    } as unknown as IAgentPermissionModeService);
    ix.stub(ISessionInstructionsProvider, {
      _serviceBrand: undefined,
      ready: Promise.resolve(),
      agentsMd: undefined,
      agentsMdWarning: undefined,
      agentsMdPaths: undefined,
      onDidChange: Event.None as ISessionInstructionsProvider['onDidChange'],
    } satisfies ISessionInstructionsProvider);
    ix.stub(IAgentAgentsMdReminderService, {
      _serviceBrand: undefined,
      seedInjected: () => {},
    });
    ix.stub(ISessionMcpHandle, {
      _serviceBrand: undefined,
      ready: Promise.resolve(),
      connectionManager: new McpConnectionManager({
        log: noopLog,
        oauthService: new McpOAuthService({ store: createMcpOAuthStore(atomicDocsStore) }),
      }),
    } satisfies ISessionMcpHandle);
    stopAllOnExit = vi.fn(async () => []);
    suppressAllTerminalNotifications = vi.fn(async () => {});
    ix.stub(IAgentTaskService, {
      _serviceBrand: undefined,
      stopAllOnExit,
      suppressAllTerminalNotifications,
    } as unknown as IAgentTaskService);
    ix.stub(IAgentFullCompactionService, {
      _serviceBrand: undefined,
      compacting: null,
      cancel: () => false,
    } as unknown as IAgentFullCompactionService);
    ix.fiberHost.addCollectionRecord(
      ScopeUnits(LifecycleScope.Agent),
      'test-reminder',
      new Ledger('test-reminder'),
      {
        name: 'test:agentReminderService',
        apply(fiber: Fiber): void {
          fiber.provide(IAgentReminderService, AgentReminderService);
        },
      },
    );
    ix.set(IKosongConfigService, { _serviceBrand: undefined, ready: Promise.resolve() });
    ix.stub(ISessionLockService, new InMemorySessionLockService());
    ix.set(IAgentLifecycleService, new SyncDescriptor(AgentLifecycleService));
  });
  afterEach(() => {
    disposables.dispose();
    vi.restoreAllMocks();
  });

  function contributeTodoService(): void {
    ix.fiberHost.addCollectionRecord(
      ScopeUnits(LifecycleScope.Agent),
      'test',
      new Ledger('test'),
      {
        name: 'test:agentTodoService',
        apply(fiber: Fiber): void {
          fiber.provide(IAgentTodoService, AgentTodoService);
        },
      },
    );
  }

  function contributeCronService(): void {
    ix.fiberHost.addCollectionRecord(
      ScopeUnits(LifecycleScope.Agent),
      'test',
      new Ledger('test'),
      {
        name: 'test:agentCronService',
        apply(fiber: Fiber): void {
          fiber.provide(IAgentCronService, AgentCronService);
        },
      },
    );
  }

  it('create / get / list / remove', async () => {
    const svc = ix.get(IAgentLifecycleService);
    const main = await svc.create({ agentId: 'main' });
    expect(main.agentId).toBe('main');
    expect(svc.get('main')).toBe(main);
    expect(svc.handleOf('main')).toBeDefined();
    expect(loopReady).toHaveBeenCalledTimes(1);
    expect(svc.list()).toEqual([main]);
    await svc.remove(main);
    expect(svc.get('main')).toBeUndefined();
    expect(svc.handleOf('main')).toBeUndefined();
  });

  it('waits for the kosong config bridge before restoring an agent', async () => {
    let release!: () => void;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    ix.stub(IKosongConfigService, { _serviceBrand: undefined, ready: gate });

    const svc = ix.get(IAgentLifecycleService);
    const creating = svc.create({ agentId: 'main' });
    try {
      await vi.waitFor(() => {
        expect(svc.handleOf('main')?.accessor.get(IEventDispatcher).restorePhase).toBe('new');
      });
      expect(loopReady).not.toHaveBeenCalled();

      release();
      const main = await creating;
      expect(main.agentId).toBe('main');
      expect(svc.handleOf('main')?.accessor.get(IEventDispatcher).restorePhase).toBe('ready');
    } finally {
      release();
      await creating.catch(() => {});
    }
  });

  it('remove flushes the agent wire journal before disposal', async () => {
    const svc = ix.get(IAgentLifecycleService);
    await svc.create({ agentId: 'main' });
    const handle = svc.handleOf('main')!;
    const dispatcher = handle.accessor.get(IEventDispatcher);
    expect((dispatcher as unknown as { wire: IWireService }).wire).toBe(
      handle.accessor.get(IWireService),
    );
    const flush = vi.spyOn(dispatcher, 'flush');
    await svc.remove(svc.get('main')!);
    expect(flush).toHaveBeenCalled();
  });

  it('remove keeps the lifecycle context active through async scope teardown', async () => {
    const svc = ix.get(IAgentLifecycleService);
    const bus = ix.get(ISessionEventBus);
    const main = await svc.create({ agentId: 'main' });
    const seen: string[] = [];
    disposables.add(bus.subscribe(AgentLoopEvent, () => seen.push('delivered')));
    const agentScope = ix.children.find((child) => child.debugLabel === 'main');
    expect(agentScope).toBeDefined();
    let releaseDrain!: () => void;
    let gateEntered!: () => void;
    const entered = new Promise<void>((resolve) => {
      gateEntered = resolve;
    });
    agentScope!.anchorKernelEntry(() => {
      gateEntered();
      return new Promise<void>((resolve) => {
        releaseDrain = resolve;
      });
    }, 'test-async-disposer');
    const unhandled: unknown[] = [];
    const onUnhandled = (reason: unknown): void => {
      unhandled.push(reason);
    };
    process.on('unhandledRejection', onUnhandled);
    try {
      const removal = svc.remove(main);
      await entered;
      bus.publish(new AgentLoopEvent({ agentId: 'main', event: { type: 'turn.resumed', trigger: 'continue', promptIds: [], turnId: 1, step: 1 } }), main);
      expect(seen).toEqual(['delivered']);
      releaseDrain();
      await removal;
      expect(() =>
        bus.publish(new AgentLoopEvent({ agentId: 'main', event: { type: 'turn.resumed', trigger: 'continue', promptIds: [], turnId: 2, step: 1 } }), main),
      ).toThrow("Agent event 'agent.loop.event' has no active lifecycle context");
      expect(unhandled).toEqual([]);
    } finally {
      process.off('unhandledRejection', onUnhandled);
    }
  });

  function contributeDisposeBeacon(
    dispose: (eventBus: ISessionEventBus, scope: IAgentScopeContext) => void | Promise<void>,
  ): void {
    class DisposeBeacon {
      constructor(
        @ISessionEventBus private readonly eventBus: ISessionEventBus,
        @IAgentScopeContext private readonly scope: IAgentScopeContext,
      ) {}

      dispose(): void | Promise<void> {
        return dispose(this.eventBus, this.scope);
      }
    }

    ix.fiberHost.addCollectionRecord(
      ScopeUnits(LifecycleScope.Agent),
      'test',
      new Ledger('test'),
      DisposeBeacon,
    );
  }

  function publishDisposed(eventBus: ISessionEventBus, scope: IAgentScopeContext): void {
    eventBus.publish(
      new AgentLoopEvent({ agentId: scope.agentId, event: { type: 'turn.resumed', trigger: 'continue', promptIds: [], turnId: 1, step: 1 } }),
      scope.agentContext,
    );
  }

  it('remove deactivates after scope-units contributed units are torn down', async () => {
    const svc = ix.get(IAgentLifecycleService);
    const bus = ix.get(ISessionEventBus);
    const seen: string[] = [];
    disposables.add(bus.subscribe(AgentLoopEvent, () => seen.push('delivered')));

    contributeDisposeBeacon(publishDisposed);

    const unhandled: unknown[] = [];
    const onUnhandled = (reason: unknown): void => {
      unhandled.push(reason);
    };
    process.on('unhandledRejection', onUnhandled);
    try {
      const main = await svc.create({ agentId: 'main' });
      await svc.remove(main);
      expect(seen).toEqual(['delivered']);
      expect(unhandled).toEqual([]);
    } finally {
      process.off('unhandledRejection', onUnhandled);
    }
  });

  it('create and close failures after scope creation keep the context active through async teardown', async () => {
    const failure = new Error('boom');
    loopHasPersistedState = true;
    loopReady.mockRejectedValueOnce(failure);
    loopClose.mockRejectedValueOnce(failure);
    const svc = ix.get(IAgentLifecycleService);
    const bus = ix.get(ISessionEventBus);
    const seen: string[] = [];
    disposables.add(bus.subscribe(AgentLoopEvent, () => seen.push('delivered')));

    class GatedBeacon {
      constructor(
        @ISessionEventBus private readonly eventBus: ISessionEventBus,
        @IAgentScopeContext private readonly scope: IAgentScopeContext,
        @IInstantiationService instantiation: IInstantiationService,
      ) {
        (instantiation as InstantiationService).anchorKernelEntry(
          () => new Promise<void>((resolve) => setTimeout(resolve, 20)),
          'beacon-gate',
        );
      }

      dispose(): void {
        publishDisposed(this.eventBus, this.scope);
      }
    }

    ix.fiberHost.addCollectionRecord(
      ScopeUnits(LifecycleScope.Agent),
      'test',
      new Ledger('test'),
      GatedBeacon,
    );

    const unhandled: unknown[] = [];
    const onUnhandled = (reason: unknown): void => {
      unhandled.push(reason);
    };
    process.on('unhandledRejection', onUnhandled);
    try {
      await expect(svc.create({ agentId: 'main' })).rejects.toBe(failure);
      expect(seen).toEqual(['delivered']);
      expect(unhandled).toEqual([]);
    } finally {
      process.off('unhandledRejection', onUnhandled);
    }
  });

  it('remove awaits asynchronous contributed-unit teardown before deactivating', async () => {
    const svc = ix.get(IAgentLifecycleService);
    const bus = ix.get(ISessionEventBus);
    const seen: string[] = [];
    disposables.add(bus.subscribe(AgentLoopEvent, () => seen.push('delivered')));

    contributeDisposeBeacon(async (eventBus, scope) => {
      await new Promise((resolve) => setTimeout(resolve, 0));
      publishDisposed(eventBus, scope);
    });

    const unhandled: unknown[] = [];
    const onUnhandled = (reason: unknown): void => {
      unhandled.push(reason);
    };
    process.on('unhandledRejection', onUnhandled);
    try {
      const main = await svc.create({ agentId: 'main' });
      await svc.remove(main);
      expect(seen).toEqual(['delivered']);
      expect(unhandled).toEqual([]);
    } finally {
      process.off('unhandledRejection', onUnhandled);
    }
  });

  it('remove stops the agent background tasks before disposal', async () => {
    const svc = ix.get(IAgentLifecycleService);
    const main = await svc.create({ agentId: 'main' });

    await svc.remove(main);

    expect(stopAllOnExit).toHaveBeenCalledWith('Session closed');
    expect(loopSettled).toHaveBeenCalled();
    expect(stopAllOnExit.mock.invocationCallOrder[0]).toBeGreaterThan(
      loopSettled.mock.invocationCallOrder[0]!,
    );
  });

  it('remove finishes teardown instead of reactivating a partially torn-down scope', async () => {
    const svc = ix.get(IAgentLifecycleService);
    const main = await svc.create({ agentId: 'main' });
    const closed: string[] = [];
    disposables.add(ix.get(ISessionEventBus).subscribe(AgentClosed, (event) => closed.push(event.agentId)));
    stopAllOnExit.mockRejectedValueOnce(new Error('stop failed'));

    await expect(svc.remove(main)).rejects.toThrow('stop failed');

    expect(svc.get('main')).toBeUndefined();
    expect(svc.handleOf('main')).toBeUndefined();
    expect(closed).toEqual(['main']);

    await svc.remove(main);
    expect(stopAllOnExit).toHaveBeenCalledOnce();
  });

  it('remove waits for prompt intake to drain before disposing the agent scope', async () => {
    let releaseDrain!: () => void;
    let markDrainStarted!: () => void;
    const drainStarted = new Promise<void>((resolve) => {
      markDrainStarted = resolve;
    });
    loopSettled.mockImplementationOnce(() => {
      markDrainStarted();
      return new Promise<undefined>((resolve) => {
        releaseDrain = () => {
          resolve(undefined);
        };
      });
    });
    const svc = ix.get(IAgentLifecycleService);
    const main = await svc.create({ agentId: 'main' });
    const disposed: string[] = [];
    disposables.add(ix.get(ISessionEventBus).subscribe(AgentClosed, (event) => disposed.push(event.agentId)));

    const removal = svc.remove(main);
    await drainStarted;
    await Promise.resolve();

    expect(disposed).toEqual([]);

    releaseDrain();
    await removal;
    expect(disposed).toEqual(['main']);
  });

  it('remove delegates the quiesce deadline to quiesceAndClose even if the agent loop never settles', async () => {
    const svc = ix.get(IAgentLifecycleService);
    const main = await svc.create({ agentId: 'main' });
    const disposed: string[] = [];
    disposables.add(ix.get(ISessionEventBus).subscribe(AgentClosed, (event) => disposed.push(event.agentId)));
    const loop = svc.handleOf('main')!.accessor.get(IAgentLoopService);
    let releaseClose!: () => void;
    const closing = new Promise<void>((resolve) => {
      releaseClose = resolve;
    });
    vi.mocked(loop.quiesceAndClose).mockImplementation(async () => closing);
    loopSettled.mockImplementation(() => new Promise<undefined>(() => {}));

    const removal = svc.remove(main);
    await vi.waitFor(() => {
      expect(loop.quiesceAndClose).toHaveBeenCalledWith(expect.objectContaining({ timeoutMs: 3_000 }));
    });
    expect(disposed).toEqual([]);

    releaseClose();
    await removal;
    expect(disposed).toEqual(['main']);
  });

  it('remove waits for forced loop cleanup after the quiesce deadline before disposing the agent scope', async () => {
    const svc = ix.get(IAgentLifecycleService);
    const main = await svc.create({ agentId: 'main' });
    const order: string[] = [];
    disposables.add(ix.get(ISessionEventBus).subscribe(AgentClosed, () => order.push('scope disposed')));
    const loop = svc.handleOf('main')!.accessor.get(IAgentLoopService);
    let finishForcedCleanup!: () => void;
    const forcedCleanup = new Promise<void>((resolve) => {
      finishForcedCleanup = resolve;
    });
    vi.mocked(loop.quiesceAndClose).mockImplementation(async () => {
      await forcedCleanup;
      order.push('quiesceAndClose finished');
    });
    vi.useFakeTimers();
    try {
      const removal = svc.remove(main);
      await vi.advanceTimersByTimeAsync(3_100);

      expect(order).toEqual([]);

      finishForcedCleanup();
      await removal;
      expect(order).toEqual(['quiesceAndClose finished', 'scope disposed']);
    } finally {
      vi.useRealTimers();
    }
  });

  it('remove cancels queued turns before waiting for the active turn to settle', async () => {
    loopActiveTurnId = 1;
    loopPendingPromptIds = ['q2', 'q3'];
    const svc = ix.get(IAgentLifecycleService);
    const main = await svc.create({ agentId: 'main' });

    await svc.remove(main);

    expect(loopCancel.mock.calls.map(([target]) => target)).toEqual([
      { promptId: 'q2' },
      { promptId: 'q3' },
      undefined,
    ]);
    expect(loopSettled).toHaveBeenCalledOnce();
  });

  it('remove waits for an active full compaction to reject after aborting it', async () => {
    const abortController = new AbortController();
    let rejectCompaction!: (reason: unknown) => void;
    const promise = new Promise<never>((_resolve, reject) => {
      rejectCompaction = reject;
    });
    const aborted = new Promise<void>((resolve) => {
      abortController.signal.addEventListener(
        'abort',
        () => {
          resolve();
        },
        { once: true },
      );
    });
    ix.stub(IAgentFullCompactionService, {
      _serviceBrand: undefined,
      compacting: {
        abortController,
        promise,
        trigger: 'manual',
        tokenCount: 100,
      },
      cancel: () => {
        abortController.abort();
        return true;
      },
    } as unknown as IAgentFullCompactionService);
    const svc = ix.get(IAgentLifecycleService);
    const main = await svc.create({ agentId: 'main' });

    let removed = false;
    const removal = svc.remove(main).then(() => {
      removed = true;
    });
    await aborted;
    await Promise.resolve();
    expect(removed).toBe(false);

    rejectCompaction(abortController.signal.reason);
    await removal;
    expect(removed).toBe(true);
  });

  it('ignites the self-wiring toolDedupe plugin so its listeners exist before the first turn', async () => {
    const svc = ix.get(IAgentLifecycleService);
    await svc.create({ agentId: 'main' });
    expect(beforeExecuteListeners).toBeGreaterThan(0);
    expect(didExecuteHookIds).toContain('toolDedupe');
  });

  it('create skips auto ids that collide with agents persisted by a previous run', async () => {
    ix.stub(ISessionMetadata, {
      _serviceBrand: undefined,
      ready: Promise.resolve(),
      onDidChangeMetadata: () => ({ dispose: () => {} }),
      read: () =>
        Promise.resolve({
          id: 'sess_test',
          createdAt: 0,
          updatedAt: 0,
          archived: false,
          agents: {
            'agent-0': { homedir: '/tmp/kimi-agentLifecycle-test/agents/agent-0', type: 'sub' },
            'agent-1': { homedir: '/tmp/kimi-agentLifecycle-test/agents/agent-1', type: 'sub' },
          },
        }),
      update: () => Promise.resolve(),
      setTitle: () => Promise.resolve(),
      setArchived: () => Promise.resolve(),
      registerAgent,
    });
    const svc = ix.get(IAgentLifecycleService);

    const first = await svc.create({});
    expect(first.agentId).toBe('agent-2');

    const second = await svc.create({});
    expect(second.agentId).toBe('agent-3');
  });

  it('seeds each agent scope with a telemetry view bound to its own agent id', async () => {
    const records: TelemetryRecord[] = [];
    ix.stub(ITelemetryService, recordingTelemetry(records));
    const svc = ix.get(IAgentLifecycleService);
    await svc.create({ agentId: 'main' });
    const sub = await svc.create({});

    svc.handleOf('main')!.accessor.get(ITelemetryService).track2('yolo_toggle', { enabled: true });
    svc.handleOf(sub.agentId)!.accessor.get(ITelemetryService).track2('yolo_toggle', { enabled: false });

    expect(records).toContainEqual({
      event: 'yolo_toggle',
      properties: { agent_id: 'main', enabled: true, mode: 'agent' },
    });
    expect(records).toContainEqual({
      event: 'yolo_toggle',
      properties: { agent_id: sub.agentId, enabled: false, mode: 'agent' },
    });
  });

  it('create assigns sequential ids when unspecified', async () => {
    const svc = ix.get(IAgentLifecycleService);
    const a = await svc.create({});
    const b = await svc.create({});
    expect(a.agentId).not.toBe(b.agentId);
  });

  it('persists complete agent metadata when creating a child', async () => {
    const svc = ix.get(IAgentLifecycleService);

    const child = await svc.create({
      agentId: 'child',
      forkedFrom: 'main',
      labels: { swarmItem: 'swarm-item-1' },
    });

    expect(child.agentId).toBe('child');
    expect(registerAgent).toHaveBeenCalledWith('child', {
      homedir: '/tmp/kimi-agentLifecycle-home/sessions/ws_test/sess_test/agents/child',
      type: 'sub',
      parentAgentId: 'main',
      forkedFrom: 'main',
      labels: { swarmItem: 'swarm-item-1' },
    });
  });

  it('seals a fresh wire log with the metadata envelope as the first record', async () => {
    const log = recordingAppendLog();
    ix.stub(IAppendLogStore, log.store);
    const svc = ix.get(IAgentLifecycleService);

    await svc.create({
      agentId: 'main',
      initialProfile: {
        profileName: 'agent',
        modelAlias: 'mock-model',
        thinkingLevel: 'off',
        systemPrompt: 'initial',
        disallowedTools: [],
      },
    });

    expect(log.appended[0]).toMatchObject({
      type: 'metadata',
      protocol_version: createWireMetadataRecord().protocol_version,
    });
    expect(log.appended.filter((record) => record.type === 'profile.bind')).toHaveLength(1);
    expect(loopSetProfile).toHaveBeenCalledOnce();
    expect(loopReady).toHaveBeenCalledOnce();
    expect(loopSetProfile.mock.invocationCallOrder[0]).toBeLessThan(
      loopReady.mock.invocationCallOrder[0]!,
    );
    loopReady.mockClear();
    loopHasPersistedState = true;
    await svc.create({ agentId: 'restored' });
    expect(loopReady).toHaveBeenCalledOnce();
  });

  it('does not re-seal a wire log that already has records', async () => {
    const existing: WireRecord = {
      type: 'profile.bind',
      agentId: 'main',
      thinkingEffort: 'off',
      systemPrompt: 'existing',
      disallowedTools: [],
    };
    const log = recordingAppendLog([existing]);
    ix.stub(IAppendLogStore, log.store);
    loopHasPersistedState = true;
    const svc = ix.get(IAgentLifecycleService);

    await svc.create({ agentId: 'main' });

    expect(log.appended.some((record) => record.type === 'metadata')).toBe(false);
    expect(log.appended.some((record) => record.type === 'profile.bind')).toBe(false);
    expect(loopSetProfile).not.toHaveBeenCalled();
    expect(loopReady).toHaveBeenCalledTimes(1);
  });

  it('leaves permission mode at the default when permissionMode is omitted', async () => {
    const svc = ix.get(IAgentLifecycleService);

    await svc.create({ agentId: 'child' });
    expect(svc.handleOf('child')!.accessor.get(IAgentPermissionModeService).mode).toBe('manual');
  });

  it('applies the configured permission mode when the Agent has no persisted mode', async () => {
    ix.stub(IConfigService, {
      ready: Promise.resolve(),
      assertValid: () => {},
      get: ((section: unknown) =>
        section === DEFAULT_PERMISSION_MODE_SECTION ? 'auto' : undefined) as IConfigService['get'],
      onDidSectionChange: (() => ({ dispose: () => {} })) as IConfigService['onDidSectionChange'],
    } as unknown as IConfigService);

    const svc = ix.get(IAgentLifecycleService);
    await svc.create({ agentId: 'main' });

    expect(svc.handleOf('main')!.accessor.get(IAgentStateService).get(permissionModeKey)).toBe('auto');
  });

  it('loads configured permission rules into a new Agent', async () => {
    const rule = { decision: 'deny', scope: 'user', pattern: 'Read(/secret.txt)' };
    ix.stub(IConfigService, {
      ready: Promise.resolve(),
      assertValid: () => {},
      get: ((section: unknown) =>
        section === PERMISSION_SECTION ? { rules: [rule] } : undefined) as IConfigService['get'],
      onDidSectionChange: (() => ({ dispose: () => {} })) as IConfigService['onDidSectionChange'],
    } as unknown as IConfigService);

    const svc = ix.get(IAgentLifecycleService);
    await svc.create({ agentId: 'main' });

    expect(svc.handleOf('main')!.accessor.get(IAgentPermissionRulesService).rules).toEqual([rule]);
  });

  it('loads configured permission rules into a subagent', async () => {
    const rule = { decision: 'deny', scope: 'user', pattern: 'Bash(curl *)' };
    ix.stub(IConfigService, {
      ready: Promise.resolve(),
      assertValid: () => {},
      get: ((section: unknown) =>
        section === PERMISSION_SECTION ? { rules: [rule] } : undefined) as IConfigService['get'],
      onDidSectionChange: (() => ({ dispose: () => {} })) as IConfigService['onDidSectionChange'],
    } as unknown as IConfigService);

    const svc = ix.get(IAgentLifecycleService);
    await svc.create({ agentId: 'agent-1' });

    expect(svc.handleOf('agent-1')!.accessor.get(IAgentPermissionRulesService).rules).toEqual([rule]);
  });

  it('loads the current permission rules when restoring an Agent', async () => {
    const rule = { decision: 'deny', scope: 'user', pattern: 'Bash(curl *)' };
    ix.stub(IAppendLogStore, recordingAppendLog([
      createWireMetadataRecord(1),
      { type: 'permission.set_mode', mode: 'manual', time: 2 },
    ]).store);
    ix.stub(IConfigService, {
      ready: Promise.resolve(),
      assertValid: () => {},
      get: ((section: unknown) => {
        if (section === PERMISSION_SECTION) return { rules: [rule] };
        return section === DEFAULT_PERMISSION_MODE_SECTION ? 'manual' : undefined;
      }) as IConfigService['get'],
      onDidSectionChange: (() => ({ dispose: () => {} })) as IConfigService['onDidSectionChange'],
    } as unknown as IConfigService);

    const svc = ix.get(IAgentLifecycleService);
    await svc.create({ agentId: 'main' });

    expect(svc.handleOf('main')!.accessor.get(IAgentPermissionRulesService).rules).toEqual([rule]);
  });

  it('keeps the restored permission mode instead of overwriting it with the default', async () => {
    ix.stub(IAppendLogStore, recordingAppendLog([
      createWireMetadataRecord(1),
      { type: 'permission.set_mode', mode: 'manual', time: 2 },
    ]).store);
    ix.stub(IConfigService, {
      ready: Promise.resolve(),
      assertValid: () => {},
      get: ((section: unknown) =>
        section === DEFAULT_PERMISSION_MODE_SECTION ? 'auto' : undefined) as IConfigService['get'],
      onDidSectionChange: (() => ({ dispose: () => {} })) as IConfigService['onDidSectionChange'],
    } as unknown as IConfigService);

    const svc = ix.get(IAgentLifecycleService);
    await svc.create({ agentId: 'main' });

    expect(svc.handleOf('main')!.accessor.get(IAgentPermissionModeService).mode).toBe('manual');
  });

  it('restores the environment binding without persisting a generation', async () => {
    ix.stub(IAppendLogStore, recordingAppendLog([
      createWireMetadataRecord(1),
      { type: 'environment.set_binding', workspaceId: 'ws_test', environmentId: 'remote', time: 2 },
    ]).store);

    const svc = ix.get(IAgentLifecycleService);
    await svc.create({ agentId: 'main' });
    const agent = svc.handleOf('main')!;

    expect(agent.accessor.get(IAgentEnvironmentBindingService).current).toEqual({
      environmentId: 'remote',
    });
    expect(agent.accessor.get(IAgentEnvironmentService).inspect().identity.generation).toBe('remote-one');
  });

  function stubRemoteResolver(options: { remoteStatus?: 'ready' | 'disconnected' } = {}) {
    const connectCalls: string[] = [];
    const localEnvironment = new FakeEnvironment(
      { environmentId: 'local', generation: 'local-one' },
      { status: 'ready', capabilities: ['fs', 'process'] },
    );
    const remoteEnvironment = new FakeEnvironment(
      { environmentId: 'remote', generation: 'remote-one' },
      { status: options.remoteStatus ?? 'disconnected', capabilities: ['fs', 'process'] },
    );
    Object.assign(remoteEnvironment, {
      connect: async () => {
        connectCalls.push('remote');
        remoteEnvironment.setStatus('ready');
      },
    });
    const environmentFor = (binding: EnvironmentBinding): FakeEnvironment => {
      if (binding.environmentId === 'local') return localEnvironment;
      if (binding.environmentId === 'remote') return remoteEnvironment;
      throw new EnvironmentError('environment.not_found', `environment ${binding.environmentId} does not exist in workspace ws_test`);
    };
    ix.stub(IEnvironmentService, {
      onDidChange: () => ({ dispose: () => {} }),
      _serviceBrand: undefined,
      inspect: (binding: EnvironmentBinding) => environmentFor(binding),
      acquire: (binding: EnvironmentBinding) => ({
        environment: environmentFor(binding),
        track: (resource: unknown) => resource,
        dispose: () => {},
      }),
    } as unknown as EnvironmentResolver);
    return { connectCalls, remoteEnvironment };
  }

  function expectCurrentBinding(agentId: string, expected: EnvironmentBinding): void {
    const svc = ix.get(IAgentLifecycleService);
    expect(svc.handleOf(agentId)!.accessor.get(IAgentEnvironmentBindingService).current).toEqual(expected);
  }

  it('persists a create-seeded remote binding at create time', async () => {
    const log = recordingAppendLog();
    ix.stub(IAppendLogStore, log.store);
    stubRemoteResolver({ remoteStatus: 'ready' });

    const svc = ix.get(IAgentLifecycleService);
    await svc.create({ agentId: 'agent-1', environmentId: 'remote', environmentCwd: '/remote/work' });

    expect(log.appended.filter((record) => record.type === 'environment.set_binding')).toEqual([
      expect.objectContaining({
        agentId: 'agent-1',
        environmentId: 'remote',
        cwd: '/remote/work',
      }),
    ]);
    expectCurrentBinding('agent-1', { environmentId: 'remote', cwd: '/remote/work' });
  });

  it('inherits the session workdir when create omits the environment', async () => {
    const log = recordingAppendLog();
    ix.stub(IAppendLogStore, log.store);
    stubRemoteResolver({ remoteStatus: 'ready' });
    ix.stub(ISessionWorkdir, {
      _serviceBrand: undefined,
      environmentId: 'remote',
      cwd: '/remote/work',
      fs: undefined,
    } as unknown as ISessionWorkdir);

    const svc = ix.get(IAgentLifecycleService);
    await svc.create({ agentId: 'agent-1' });

    expect(log.appended.filter((record) => record.type === 'environment.set_binding')).toEqual([
      expect.objectContaining({
        agentId: 'agent-1',
        environmentId: 'remote',
        cwd: '/remote/work',
      }),
    ]);
    expectCurrentBinding('agent-1', { environmentId: 'remote', cwd: '/remote/work' });
  });

  it('keeps an explicit local binding when the session workdir is remote', async () => {
    const log = recordingAppendLog();
    ix.stub(IAppendLogStore, log.store);
    stubRemoteResolver({ remoteStatus: 'ready' });
    ix.stub(ISessionWorkdir, {
      _serviceBrand: undefined,
      environmentId: 'remote',
      cwd: '/remote/work',
      fs: undefined,
    } as unknown as ISessionWorkdir);

    const svc = ix.get(IAgentLifecycleService);
    await svc.create({ agentId: 'agent-1', environmentId: 'local' });

    expect(log.appended.filter((record) => record.type === 'environment.set_binding')).toEqual([
      expect.objectContaining({ agentId: 'agent-1', environmentId: 'local' }),
    ]);
    expect(log.appended.some((record) => record['cwd'] === '/remote/work')).toBe(false);
    expectCurrentBinding('agent-1', { environmentId: 'local' });
  });

  it('keeps a restored gone environment declaration bound and fails explicitly at use', async () => {
    ix.stub(IAppendLogStore, recordingAppendLog([
      createWireMetadataRecord(1),
      { type: 'environment.set_binding', agentId: 'agent-1', workspaceId: 'ws_test', environmentId: 'ghost', cwd: '/ghost/work', time: 2 },
    ]).store);
    stubRemoteResolver();

    const svc = ix.get(IAgentLifecycleService);
    await svc.create({ agentId: 'agent-1' });
    const agent = svc.handleOf('agent-1')!;

    expectCurrentBinding('agent-1', { environmentId: 'ghost', cwd: '/ghost/work' });
    expect(() => agent.accessor.get(IAgentEnvironmentService).acquire()).toThrowError(
      expect.objectContaining<Partial<EnvironmentError>>({ code: 'environment.not_found' }),
    );
  });

  it('attaches durable environments before restore and replays their records', async () => {
    ix.stub(IAppendLogStore, recordingAppendLog([
      createWireMetadataRecord(1),
      {
        type: 'tools.update_store',
        key: 'todo',
        value: [{ title: 'bridged', status: 'pending' }],
        time: 2,
      },
      {
        type: 'cron.add',
        task: { id: 'cron-1', cron: '0 9 * * *', prompt: 'ping', createdAt: 1, recurring: true },
        time: 4,
      },
    ]).store);
    ix.stub(IConfigService, {
      ready: Promise.resolve(),
      assertValid: () => {},
      get: ((section: unknown) =>
        section === CRON_SECTION ? { disabled: true } : undefined) as IConfigService['get'],
      onDidSectionChange: (() => ({ dispose: () => {} })) as IConfigService['onDidSectionChange'],
    } as unknown as IConfigService);
    ix.stub(IAgentToolRegistryService, {
      _serviceBrand: undefined,
      register: () => ({ dispose: () => {} }),
    } as unknown as IAgentToolRegistryService);
    ix.stub(ICronCreateTool, { _serviceBrand: undefined });
    ix.stub(ICronListTool, { _serviceBrand: undefined });
    ix.stub(ICronDeleteTool, { _serviceBrand: undefined });
    contributeTodoService();
    contributeCronService();

    const svc = ix.get(IAgentLifecycleService);
    await svc.create({ agentId: 'main' });

    expect(svc.handleOf('main')!.accessor.get(IAgentTodoService).get()).toEqual([
      { title: 'bridged', status: 'pending' },
    ]);
    expect(svc.handleOf('main')!.accessor.get(IAgentCronService).list()).toEqual([
      { id: 'cron-1', cron: '0 9 * * *', prompt: 'ping', recurring: true, createdAt: 1, lastFiredAt: undefined },
    ]);
  });

  it('waits for Cron restore readiness before create returns', async () => {
    let releaseConfig!: () => void;
    const configReady = new Promise<void>((resolve) => { releaseConfig = resolve; });
    ix.stub(IConfigService, {
      ready: configReady,
      get: ((section: unknown) => section === CRON_SECTION
        ? { debug: false, noJitter: true, noStale: false, disabled: false, manualTick: true }
        : undefined) as IConfigService['get'],
      onDidSectionChange: (() => ({ dispose: () => {} })) as IConfigService['onDidSectionChange'],
    } as unknown as IConfigService);
    contributeCronService();
    const svc = ix.get(IAgentLifecycleService);
    let created = false;

    const creation = svc.create({ agentId: 'main' }).then((agent) => {
      created = true;
      return agent;
    });
    await vi.waitFor(() => { expect(registerAgent).toHaveBeenCalledOnce(); });

    expect(created).toBe(false);

    releaseConfig();
    await creation;

    expect(created).toBe(true);
    expect(svc.handleOf('main')!.accessor.get(IAgentCronService).isDisabled()).toBe(false);
  });

  it('wires MCP OAuth credentials through the session atomic document store', async () => {
    const svc = ix.get(IAgentLifecycleService);
    await svc.create({ agentId: 'main' });

    const mcp = svc.handleOf('main')!.accessor.get(IAgentMcpService);
    const oauth = mcp.oauthService;
    if (oauth === undefined) throw new Error('Expected session MCP manager to provide OAuth');
    const provider = oauth.getProvider('linear', 'https://linear.example.com/mcp');
    await provider.ready;

    await provider.saveTokens({
      access_token: 'session-token',
      token_type: 'Bearer',
    } satisfies OAuthTokens);

    const tokenEntries = [...atomicDocs.entries()].filter(
      ([key]) => key.startsWith('credentials/mcp/') && key.endsWith('-tokens.json'),
    );
    expect(tokenEntries).toEqual([
      [
        expect.stringMatching(/^credentials\/mcp\/linear-[a-f0-9]{24}-tokens\.json$/),
        {
          access_token: 'session-token',
          token_type: 'Bearer',
          obtained_at: expect.any(Number),
        },
      ],
    ]);
  });

  it('returns an agent without waiting for the MCP handle readiness', async () => {
    let releaseReady!: () => void;
    const ready = new Promise<void>((resolve) => {
      releaseReady = resolve;
    });
    ix.stub(ISessionMcpHandle, {
      _serviceBrand: undefined,
      ready,
      connectionManager: new McpConnectionManager({ log: noopLog }),
    } satisfies ISessionMcpHandle);

    const svc = ix.get(IAgentLifecycleService);
    const handle = await svc.create({ agentId: 'main' });
    expect(handle.agentId).toBe('main');

    releaseReady();
  });

  it('binds the default main profile during creation before warming up loop readiness', async () => {
    let releaseReady!: () => void;
    const ready = new Promise<void>((resolve) => {
      releaseReady = resolve;
    });
    ix.stub(ISessionMcpHandle, {
      _serviceBrand: undefined,
      ready,
      connectionManager: new McpConnectionManager({ log: noopLog }),
    } satisfies ISessionMcpHandle);
    ix.stub(IConfigService, {
      ready: Promise.resolve(),
      assertValid: () => {},
      get: ((section: unknown) => section === 'defaultModel' ? 'kimi-test' : undefined) as IConfigService['get'],
      onDidSectionChange: (() => ({ dispose: () => {} })) as IConfigService['onDidSectionChange'],
    } as unknown as IConfigService);
    ix.stub(IProviderCatalogService, {
      _serviceBrand: undefined,
      get: () => ({
        id: 'kimi-test',
        aliases: [],
        protocol: 'openai',
        spec: {
          provider: 'stub',
          name: 'stub',
          capability: {},
          thinking: { alwaysThinking: false },
          maxContextSize: 1_000,
        },
        endpoint: { headers: {} },
      }),
    } as unknown as IProviderCatalogService);

    const svc = ix.get(IAgentLifecycleService);
    await svc.create({ agentId: 'main' });

    expect(loopSetProfile).toHaveBeenCalledTimes(1);
    expect(loopSetProfile).toHaveBeenCalledWith(expect.objectContaining({
      profileName: DEFAULT_AGENT_PROFILE_NAME,
      modelAlias: 'kimi-test',
      systemPrompt: 'test system prompt',
    }));
    expect(loopReady).toHaveBeenCalledTimes(1);
    expect(loopSetProfile.mock.invocationCallOrder[0]).toBeLessThan(loopReady.mock.invocationCallOrder[0]!);
    releaseReady();
  });

  it('leaves a fresh main agent unbound when no default model is configured and skips default binding for subagents', async () => {
    const svc = ix.get(IAgentLifecycleService);
    await svc.create({ agentId: 'main' });
    await svc.create({ agentId: 'agent-1' });

    expect(loopSetProfile).not.toHaveBeenCalled();
    expect(loopReady).toHaveBeenCalledTimes(2);
  });

  it('exposes the in-flight handle and joins it after bootstrap', async () => {
    let releaseRegister!: () => void;
    let registerStarted!: () => void;
    const registerCalled = new Promise<void>((resolve) => {
      registerStarted = resolve;
    });
    registerAgent.mockImplementationOnce(() => {
      registerStarted();
      return new Promise<void>((resolve) => {
        releaseRegister = resolve;
      });
    });
    const svc = ix.get(IAgentLifecycleService);
    const create = svc.create({ agentId: 'main' });

    const joined = svc.create({ agentId: 'main' });
    await registerCalled;
    const early = svc.handleOf('main');
    expect(early).toBeDefined();
    releaseRegister();
    const handle = await joined;
    const created = await create;
    expect(handle).toBe(created);
    expect(svc.handleOf('main')).toBe(early);
  });

  it('ensureMainAgent returns one handle when calls start concurrently', async () => {
    const session: ISessionScopeHandle = {
      id: 'sess_test',
      kind: LifecycleScope.Session,
      accessor: ix,
      dispose: () => {},
    };

    const [first, second] = await Promise.all([
      ensureMainAgent(session),
      ensureMainAgent(session),
    ]);

    expect(first).toBe(second);
    expect(registerAgent).toHaveBeenCalledTimes(1);
    expect(ix.get(IAgentLifecycleService).list()).toEqual([first]);
  });

  function sessionHandle(): ISessionScopeHandle {
    return { id: 'sess_test', kind: LifecycleScope.Session, accessor: ix, dispose: () => {} };
  }

  function stubPersistedAgents(
    agents: Record<string, AgentMeta>,
  ): ReturnType<typeof vi.fn<ISessionMetadata['registerAgent']>> {
    const tracked = vi.fn<ISessionMetadata['registerAgent']>(async (agentId, meta) => {
      agents[agentId] = meta;
    });
    ix.stub(ISessionMetadata, {
      _serviceBrand: undefined,
      ready: Promise.resolve(),
      onDidChangeMetadata: () => ({ dispose: () => {} }),
      read: () =>
        Promise.resolve({ id: 'sess_test', createdAt: 0, updatedAt: 0, archived: false, agents }),
      update: () => Promise.resolve(),
      setTitle: () => Promise.resolve(),
      setArchived: () => Promise.resolve(),
      registerAgent: tracked,
    });
    return tracked;
  }

  it('getOrRestoreAgent returns the live handle when the agent already exists', async () => {
    const svc = ix.get(IAgentLifecycleService);
    await svc.create({ agentId: 'main' });

    const handle = await getOrRestoreAgent(sessionHandle(), 'main');

    expect(handle).toBe(svc.handleOf('main'));
  });

  it('getOrRestoreAgent returns undefined for an agent missing from session metadata', async () => {
    const svc = ix.get(IAgentLifecycleService);

    await expect(getOrRestoreAgent(sessionHandle(), 'agent-7')).resolves.toBeUndefined();
    expect(svc.get('agent-7')).toBeUndefined();
  });

  it('getOrRestoreAgent rebuilds a registered agent with its persisted identity', async () => {
    const agents: Record<string, AgentMeta> = {
      'agent-3': {
        homedir: '/tmp/kimi-agentLifecycle-home/agents/agent-3',
        type: 'sub',
        parentAgentId: 'main',
        forkedFrom: 'main',
        labels: { parentAgentId: 'main', btw: 'true' },
      },
    };
    const tracked = stubPersistedAgents(agents);
    const svc = ix.get(IAgentLifecycleService);

    const handle = await getOrRestoreAgent(sessionHandle(), 'agent-3');

    expect(handle).toBeDefined();
    expect(handle).toBe(svc.handleOf('agent-3'));
    expect(svc.handleOf('agent-3')!.accessor.get(IAgentScopeContext).forkedFrom).toBe('main');
    expect(tracked).toHaveBeenCalledWith(
      'agent-3',
      expect.objectContaining({
        forkedFrom: 'main',
        labels: { parentAgentId: 'main', btw: 'true' },
      }),
    );
  });

  it('getOrRestoreAgent returns one handle when rebuild calls start concurrently', async () => {
    const agents: Record<string, AgentMeta> = {
      'agent-4': { type: 'sub', parentAgentId: 'main', forkedFrom: 'main' },
    };
    const tracked = stubPersistedAgents(agents);
    const session = sessionHandle();

    const [first, second] = await Promise.all([
      getOrRestoreAgent(session, 'agent-4'),
      getOrRestoreAgent(session, 'agent-4'),
    ]);

    expect(first).toBeDefined();
    expect(first).toBe(second);
    expect(tracked).toHaveBeenCalledTimes(1);
  });

  it('getOrRestoreAgent restores the rebuilt agent context from the wire journal', async () => {
    const agents: Record<string, AgentMeta> = {};
    stubPersistedAgents(agents);
    const svc = ix.get(IAgentLifecycleService);
    await svc.create({ agentId: 'main' });
    const child = await svc.fork(agentContextOf(svc.handleOf('main')!), { agentId: 'agent-btw' });
    appendContext(svc.handleOf(child.agentId)!.accessor.get(IAgentLoopService), {
      role: 'user',
      content: [{ type: 'text', text: 'persisted side question' }],
    });
    await svc.remove(svc.get(child.agentId)!);
    expect(svc.handleOf(child.agentId)).toBeUndefined();

    const rebuilt = await getOrRestoreAgent(sessionHandle(), child.agentId);

    expect(rebuilt).toBeDefined();
    const restored = rebuilt!.accessor.get(IAgentLoopService).messages();
    expect(
      restored.some(
        (m) =>
          m.role === 'user' &&
          m.content.some((p) => p.type === 'text' && p.text === 'persisted side question'),
      ),
    ).toBe(true);
  });

  it('rebuilds a btw agent with its reminder context and read-only veto', async () => {
    const agents: Record<string, AgentMeta> = {};
    stubPersistedAgents(agents);
    ix.stub(IAgentToolApprovalService, {
      _serviceBrand: undefined,
      formatDenyMessage: (message: string) => message,
    } as unknown as IAgentToolApprovalService);
    ix.set(ISessionBtwService, new SyncDescriptor(SessionBtwService));
    const svc = ix.get(IAgentLifecycleService);
    await svc.create({ agentId: 'main' });
    const beforePlain = beforeExecuteListeners;
    await svc.create({ agentId: 'plain' });
    const baseline = beforeExecuteListeners - beforePlain;

    const childId = await ix.get(ISessionBtwService).start();
    expect(agents[childId]?.labels?.['btw']).toBe('true');
    await svc.remove(svc.get(childId)!);

    const beforeRebuild = beforeExecuteListeners;
    const rebuilt = await getOrRestoreAgent(sessionHandle(), childId);

    expect(rebuilt).toBeDefined();
    expect(beforeExecuteListeners - beforeRebuild).toBe(baseline + 1);
    const restored = rebuilt!.accessor.get(IAgentLoopService).messages();
    expect(
      restored.some((m) =>
        m.content.some((p) => p.type === 'text' && p.text.includes(SIDE_QUESTION_SYSTEM_REMINDER)),
      ),
    ).toBe(true);
  });

  it('drops the handle when creation bootstrap fails so the next create starts clean', async () => {
    registerAgent.mockRejectedValueOnce(new Error('bootstrap boom'));
    const svc = ix.get(IAgentLifecycleService);

    await expect(svc.create({ agentId: 'main' })).rejects.toThrow('bootstrap boom');
    expect(svc.get('main')).toBeUndefined();
    expect(svc.handleOf('main')).toBeUndefined();

    const main = await svc.create({ agentId: 'main' });
    expect(main.agentId).toBe('main');
  });

  it('fork throws when the source agent does not exist', async () => {
    const svc = ix.get(IAgentLifecycleService);
    await expect(svc.fork(stubAgentContext('missing'))).rejects.toThrow(
      'Source agent "missing" does not exist',
    );
  });

  it('fork copies the bound profile snapshot without catalog resolution', async () => {
    const svc = ix.get(IAgentLifecycleService);
    const source = await svc.create({ agentId: 'main' });
    await svc.handleOf('main')!.accessor.get(IAgentLoopService).setProfile({
      profileName: 'deleted-profile',
      thinkingLevel: 'high',
      systemPrompt: 'original prompt',
      activeToolNames: ['Read'],
      disallowedTools: ['Bash'],
      subagents: ['explore'],
    });

    const child = await svc.fork(source, { agentId: 'forked' });

    expect(svc.handleOf(child.agentId)!.accessor.get(IAgentProfileService).data()).toMatchObject({
      profileName: 'deleted-profile',
      thinkingLevel: 'high',
      systemPrompt: 'original prompt',
      activeToolNames: ['Read'],
      disallowedTools: ['Bash'],
      subagents: ['explore'],
    });
  });

  it('fork reads session organization instructions when overriding the profile', async () => {
    await ix.get(ISessionSnapshotService).initializeOnce(
      'organizationInstructions',
      async () => 'ORGANIZATION',
    );
    ix.stub(IProviderCatalogService, {
      _serviceBrand: undefined,
      get: () => ({
        id: 'kimi-test',
        aliases: [],
        protocol: 'openai',
        spec: {
          provider: 'stub',
          name: 'stub',
          capability: {},
          thinking: { alwaysThinking: false },
          maxContextSize: 1_000,
        },
        endpoint: { headers: {} },
      }),
    } as unknown as IProviderCatalogService);
    const svc = ix.get(IAgentLifecycleService);
    const source = await svc.create({ agentId: 'main' });
    await svc.handleOf('main')!.accessor.get(IAgentLoopService).setProfile({
      profileName: 'agent',
      modelAlias: 'kimi-test',
      thinkingLevel: 'off',
      systemPrompt: 'original prompt',
      disallowedTools: [],
    });

    const child = await svc.fork(source, {
      agentId: 'forked-profile',
      binding: { profile: DEFAULT_AGENT_PROFILE_NAME },
    });

    const forkedProfile = svc.handleOf(child.agentId)!.accessor.get(IAgentLoopService).data();
    expect(forkedProfile.profileName).toBe(DEFAULT_AGENT_PROFILE_NAME);
    expect(forkedProfile.systemPrompt).toContain(ORGANIZATION_INSTRUCTIONS_HINT);
    expect(forkedProfile.systemPrompt).toContain('ORGANIZATION');
  });

  it('fork snapshots the source environment and remains independent', async () => {
    const svc = ix.get(IAgentLifecycleService);
    const source = await svc.create({ agentId: 'main' });
    const sourceEnvironment = svc.handleOf('main')!.accessor.get(IAgentEnvironmentBindingService);
    sourceEnvironment.bind('remote');

    const child = await svc.fork(source, { agentId: 'forked-environment' });
    const childEnvironment = svc.handleOf(child.agentId)!.accessor.get(IAgentEnvironmentBindingService);
    expect(childEnvironment.current.environmentId).toBe('remote');

    sourceEnvironment.bind('local');
    expect(childEnvironment.current.environmentId).toBe('remote');
    childEnvironment.bind('local');
    expect(sourceEnvironment.current.environmentId).toBe('local');
  });

  it('fork seeds the child context, closing the trailing open tool exchange', async () => {
    const svc = ix.get(IAgentLifecycleService);
    await svc.create({ agentId: 'main' });
    const sourceHandle = svc.handleOf('main')!;
    const agentCall: ToolCall = {
      type: 'function',
      id: 'call_agent',
      name: 'Agent',
      arguments: '{}',
    };
    const history: ContextMessage[] = [
      { role: 'user', content: [{ type: 'text', text: 'analyze this repo' }] },
      { role: 'assistant', content: [], toolCalls: [agentCall], partial: true },
    ];
    appendContext(sourceHandle.accessor.get(IAgentLoopService), ...history);

    const child = await svc.fork(agentContextOf(sourceHandle), { agentId: 'forked' });

    const childLoop = svc.handleOf(child.agentId)!.accessor.get(IAgentLoopService);
    const seeded = childLoop.messages();
    expect(seeded).toHaveLength(3);
    expect(seeded[0]).toMatchObject({ role: 'user' });
    expect(seeded[1]).toMatchObject({ role: 'assistant' });
    expect(seeded[1]?.attributes?.partial).toBeUndefined();
    expect(childLoop.rawHistory()[1]?.attributes?.partial).toBeUndefined();
    expect(seeded[2]).toMatchObject({
      role: 'tool',
      toolCallId: 'call_agent',
      content: [{ type: 'text', text: INHERITED_IN_FLIGHT_TOOL_OUTPUT }],
    });
  });

  it('fork leaves the child context empty when the source history is empty', async () => {
    const svc = ix.get(IAgentLifecycleService);
    const source = await svc.create({ agentId: 'main' });

    const child = await svc.fork(agentContextOf(svc.handleOf(source.agentId)!), { agentId: 'forked' });

    expect(
      svc.handleOf(child.agentId)!.accessor.get(IAgentLoopService).messages(),
    ).toEqual([]);
  });

  it('fork passes labels through to the registered agent metadata', async () => {
    const svc = ix.get(IAgentLifecycleService);
    const source = await svc.create({ agentId: 'main' });

    await svc.fork(agentContextOf(svc.handleOf(source.agentId)!), {
      agentId: 'forked',
      labels: { parentAgentId: 'main' },
    });

    expect(registerAgent).toHaveBeenCalledWith(
      'forked',
      expect.objectContaining({ forkedFrom: 'main', labels: { parentAgentId: 'main' } }),
    );
  });

  it('records the bound profile in the subagent metadata at registration', async () => {
    const svc = ix.get(IAgentLifecycleService);

    await svc
      .create({
        agentId: 'child',
        binding: { profile: 'coder', model: 'kimi-test' },
        labels: { parentAgentId: 'main' },
      })
      .catch(() => undefined);

    expect(registerAgent).toHaveBeenCalledWith(
      'child',
      expect.objectContaining({
        type: 'sub',
        labels: { parentAgentId: 'main', profileName: 'coder' },
      }),
    );
  });

  it('fork records the inherited profile in the subagent metadata', async () => {
    const svc = ix.get(IAgentLifecycleService);
    const source = await svc.create({ agentId: 'main' });
    await svc.handleOf('main')!.accessor.get(IAgentLoopService).setProfile({
      profileName: 'coder',
      thinkingLevel: 'off',
      systemPrompt: 'coder prompt',
      activeToolNames: ['Read'],
      disallowedTools: [],
      subagents: undefined,
    });

    await svc.fork(agentContextOf(svc.handleOf(source.agentId)!), {
      agentId: 'forked',
      labels: { parentAgentId: 'main' },
    });

    expect(registerAgent).toHaveBeenCalledWith(
      'forked',
      expect.objectContaining({
        forkedFrom: 'main',
        labels: { parentAgentId: 'main', profileName: 'coder' },
      }),
    );
    expect(registerAgent).toHaveBeenCalledWith(
      'main',
      expect.objectContaining({ type: 'main', labels: undefined }),
    );
  });

  it('run throws when the agent does not exist', () => {
    ix.set(ISessionSubagentService, new SyncDescriptor(SessionSubagentService));
    const svc = ix.get(ISessionSubagentService);
    expect(() =>
      svc.run(
        stubAgentContext('missing'),
        { kind: 'prompt', prompt: 'hi' },
        { signal: new AbortController().signal },
      ),
    ).toThrow('Agent "missing" does not exist');
  });

  it('fires onDidCreate on create and agent.closed on the event bus on remove', async () => {
    const svc = ix.get(IAgentLifecycleService);
    const created: string[] = [];
    const closed: string[] = [];
    disposables.add(svc.onDidCreate((agent) => created.push(agent.agentId)));
    disposables.add(ix.get(ISessionEventBus).subscribe(AgentClosed, (event) => closed.push(event.agentId)));

    const a = await svc.create({});
    expect(created).toEqual([a.agentId]);

    await svc.remove(a);
    expect(closed).toEqual([a.agentId]);
  });

  it('registers agent metadata before firing onDidCreate', async () => {
    const svc = ix.get(IAgentLifecycleService);
    const order: string[] = [];
    registerAgent.mockImplementation(async () => { order.push('register'); });
    disposables.add(svc.onDidCreate(() => { order.push('create'); }));
    disposables.add(svc.onDidCreateScope(() => { order.push('createScope'); }));

    await svc.create({ agentId: 'main' });
    expect(order).toEqual(['register', 'create', 'createScope']);
  });

  it('assigns a new lifecycle generation when recreating the same agent id', async () => {
    const svc = ix.get(IAgentLifecycleService);
    const first = await svc.create({ agentId: 'main' });
    expect(svc.get('main')).toBe(first);

    await svc.remove(first);
    expect(svc.get('main')).toBeUndefined();
    const second = await svc.create({ agentId: 'main' });

    expect(second.agentId).toBe(first.agentId);
    expect(second.generation).toBeGreaterThan(first.generation);
    expect(second).not.toBe(first);
    expect(svc.get('main')).toBe(second);
  });

  it('rejects a stale context after the same agent id is recreated', async () => {
    contributeTodoService();
    const svc = ix.get(IAgentLifecycleService);
    const first = await svc.create({ agentId: 'agent-1' });
    const firstHandle = svc.handleOf('agent-1')!;
    await svc.remove(first);
    const second = await svc.create({ agentId: 'agent-1' });

    expect(svc.get('agent-1')).toBe(second);
    expect(() => firstHandle.accessor.get(IAgentTodoService)).toThrow('has been disposed');
    expect(svc.handleOf('agent-1')!.accessor.get(IAgentTodoService).get()).toEqual([]);
  });

  it('disposes the agent scope on remove', async () => {
    const order: string[] = [];
    contributeTodoService();
    const svc = ix.get(IAgentLifecycleService);
    const willClose: string[] = [];
    disposables.add(svc.registerClosingHook((agent) => willClose.push(agent.agentId)));
    const main = await svc.create({ agentId: 'main' });
    const handle = svc.handleOf('main')!;
    const originalDispose = handle.dispose.bind(handle);
    handle.dispose = () => {
      order.push('scope-disposed');
      return originalDispose();
    };
    handle.accessor.get(IAgentTodoService).get();

    await svc.remove(main);

    expect(willClose).toEqual(['main']);
    expect(order).toEqual(['scope-disposed']);
    expect(svc.handleOf('main')).toBeUndefined();
  });

  it('accepts a durable participant attached after restore completed', async () => {
    const svc = ix.get(IAgentLifecycleService);
    await svc.create({ agentId: 'main' });
    const dispatcher = svc.handleOf('main')!.accessor.get(IEventDispatcher);

    const attachment = dispatcher.attach({
      id: 'late-environment',
      events: [],
      undoable: false,
      transition: () => undefined,
      getState: () => ({}),
      commit: () => {},
    });
    expect(attachment).toBeDefined();
    attachment.dispose();
  });

  it('de-dupes concurrent create calls for the same agent id', async () => {
    let resolveRegistration!: () => void;
    const registration = new Promise<void>((resolve) => {
      resolveRegistration = resolve;
    });
    registerAgent.mockReturnValue(registration);
    const svc = ix.get(IAgentLifecycleService);

    const first = svc.create({ agentId: 'main' });
    const second = svc.create({ agentId: 'main' });

    resolveRegistration();
    const [a, b] = await Promise.all([first, second]);
    expect(a).toBe(b);
    expect(registerAgent).toHaveBeenCalledTimes(1);
  });

  it('create returns the existing agent on a sequential duplicate id', async () => {
    const svc = ix.get(IAgentLifecycleService);

    const first = await svc.create({ agentId: 'main' });
    const second = await svc.create({ agentId: 'main' });

    expect(second).toBe(first);
    expect(registerAgent).toHaveBeenCalledTimes(1);
  });

  it('cancelInteractionsForTurn and detachInteractionAgent stay within their session', () => {
    const own = interactions.enqueue({
      kind: 'approval',
      payload: {},
      tags: { agentId: 'main', sessionId: 'sess_test', turnId: 1 },
    });
    const other = interactions.enqueue({
      kind: 'approval',
      payload: {},
      tags: { agentId: 'main', sessionId: 'sess_other', turnId: 1 },
    });

    cancelInteractionsForTurn('main', 'sess_test', 1);
    expect(interactions.findOne({ id: own.id })).toMatchObject({
      resolved: true,
      response: { cancelled: true, reason: 'turn_ended' },
    });
    expect(interactions.findOne({ id: other.id, resolved: false })).toBeDefined();

    detachInteractionAgent('main', 'sess_test');
    expect(interactions.findOne({ id: other.id, resolved: false })).toBeDefined();

    interactions.respond(other.id, { decision: 'approved' });
    interactions.purgeSession('sess_test');
    interactions.purgeSession('sess_other');
  });

  it('cancels pending interactions on loop turn.ended and disposes the listener on re-attach and detach', () => {
    const listeners = new Set<(envelope: { readonly agentId: string; readonly event: { readonly type: 'turn.ended'; readonly turnId: number; readonly outcome: { readonly type: 'done' } } }) => void>();
    const bus = {
      subscribe: (_cls: unknown, listener: (envelope: { readonly agentId: string; readonly event: { readonly type: 'turn.ended'; readonly turnId: number; readonly outcome: { readonly type: 'done' } } }) => void) => {
        listeners.add(listener);
        return toDisposable(() => {
          listeners.delete(listener);
        });
      },
    } as unknown as IEventBus;
    const dispatcher = { dispatch: async () => {} } as unknown as IEventDispatcher;

    try {
      attachInteractionAgent('main', 'sess_dispatch', bus, dispatcher);
      attachInteractionAgent('main', 'sess_dispatch', bus, dispatcher);
      expect(listeners.size).toBe(1);

      const own = interactions.enqueue({
        kind: 'approval',
        payload: {},
        tags: { agentId: 'main', sessionId: 'sess_dispatch', turnId: 7 },
      });
      const other = interactions.enqueue({
        kind: 'approval',
        payload: {},
        tags: { agentId: 'main', sessionId: 'sess_dispatch_other', turnId: 7 },
      });
      for (const listener of [...listeners]) listener({ agentId: 'main', event: { type: 'turn.ended', turnId: 7, outcome: { type: 'done' } } });
      expect(interactions.findOne({ id: own.id })).toMatchObject({
        resolved: true,
        response: { cancelled: true, reason: 'turn_ended' },
      });
      expect(interactions.findOne({ id: other.id, resolved: false })).toBeDefined();

      detachInteractionAgent('main', 'sess_dispatch');
      expect(listeners.size).toBe(0);
      interactions.respond(other.id, { decision: 'approved' });
    } finally {
      detachInteractionAgent('main', 'sess_dispatch');
      interactions.purgeSession('sess_dispatch');
      interactions.purgeSession('sess_dispatch_other');
    }
  });

  it('purges loop turn.ended interaction subscriptions when purgeInteractionSession runs without per-agent detach', () => {
    const listeners = new Set<(envelope: { readonly agentId: string; readonly event: { readonly type: 'turn.ended'; readonly turnId: number; readonly outcome: { readonly type: 'done' } } }) => void>();
    const bus = {
      subscribe: (_cls: unknown, listener: (envelope: { readonly agentId: string; readonly event: { readonly type: 'turn.ended'; readonly turnId: number; readonly outcome: { readonly type: 'done' } } }) => void) => {
        listeners.add(listener);
        return toDisposable(() => {
          listeners.delete(listener);
        });
      },
    } as unknown as IEventBus;
    const dispatcher = { dispatch: async () => {} } as unknown as IEventDispatcher;

    try {
      attachInteractionAgent('main', 'sess_purge_a', bus, dispatcher);
      attachInteractionAgent('sub_1', 'sess_purge_a', bus, dispatcher);
      attachInteractionAgent('main', 'sess_purge_b', bus, dispatcher);
      expect(listeners.size).toBe(3);

      purgeInteractionSession('sess_purge_a');
      expect(listeners.size).toBe(1);

      const other = interactions.enqueue({
        kind: 'approval',
        payload: {},
        tags: { agentId: 'main', sessionId: 'sess_purge_b', turnId: 9 },
      });
      for (const listener of [...listeners]) listener({ agentId: 'main', event: { type: 'turn.ended', turnId: 9, outcome: { type: 'done' } } });
      expect(interactions.findOne({ id: other.id })).toMatchObject({
        resolved: true,
        response: { cancelled: true, reason: 'turn_ended' },
      });
    } finally {
      purgeInteractionSession('sess_purge_a');
      purgeInteractionSession('sess_purge_b');
    }
  });

  const isLifecycleBusEvent = (type: string): boolean => type === AgentOpened.type || type === AgentClosed.type;

  it('runs registered opening hooks synchronously in registration order before scope construction and supports contributeSeed', async () => {
    interface SeedValue { readonly marker: string }
    const seedToken = createDecorator<SeedValue>('testOpeningSeed');
    const readerToken = createDecorator<{ readonly marker: string }>('testOpeningSeedReader');
    const lazyToken = createDecorator<{ readonly lazy: true }>('testOpeningLazy');
    class LazyContribution {
      readonly lazy = true as const;
    }
    const constructed: string[] = [];
    class SeedReader {
      constructor(@seedToken seed: SeedValue) {
        constructed.push(seed.marker);
      }
      get marker(): string {
        return constructed.at(-1)!;
      }
    }
    ix.setScopedServices({
      [LifecycleScope.Agent]: (add) => {
        lifecycleTestAgentServices(add);
        add(readerToken, SeedReader, ScopeActivation.OnScopeCreated, 'test');
      },
    });
    const svc = ix.get(IAgentLifecycleService);
    const busTypes: string[] = [];
    disposables.add(ix.get(ISessionEventBus).subscribe((event) => {
      if (isLifecycleBusEvent(event.type)) busTypes.push(event.type);
    }));
    const order: string[] = [];
    const removed = vi.fn();
    const removedRegistration = svc.registerOpeningHook(removed);
    removedRegistration.dispose();
    disposables.add(removedRegistration);
    disposables.add(svc.registerOpeningHook((event) => {
      order.push('first');
      expect(event.agentId).toBe('main');
      expect(event.source).toBe('startup');
      expect(event.reopened).toBe(false);
      expect(svc.handleOf('main')).toBeUndefined();
      expect(constructed).toEqual([]);
      event.contributeSeed(seedToken, { marker: 'seed-from-session' });
      event.contributeSeed(lazyToken, new SyncDescriptor(LazyContribution));
    }));
    disposables.add(svc.registerOpeningHook(() => order.push('second')));

    const main = await svc.create({ agentId: 'main' });
    expect(order).toEqual(['first', 'second']);
    expect(removed).not.toHaveBeenCalled();
    expect(constructed).toEqual(['seed-from-session']);
    const handle = svc.handleOf('main')!;
    expect(handle.accessor.get(readerToken).marker).toBe('seed-from-session');
    expect(handle.accessor.get(lazyToken).lazy).toBe(true);
    expect(busTypes).toEqual(['agent.opened']);
    await svc.remove(main);
  });

  it('emits agent.opened on the bus with an initialized loop after restore and profile binding, before loop.ready()', async () => {
    const svc = ix.get(IAgentLifecycleService);
    const bus = ix.get(ISessionEventBus);
    let releaseReady!: () => void;
    const timeline: string[] = [];
    const origSetProfile = loopSetProfile.getMockImplementation();
    loopSetProfile.mockImplementationOnce(async (profile) => {
      timeline.push('setProfile');
      await origSetProfile?.(profile);
    });
    let openedLoop: unknown;
    disposables.add(bus.subscribe(AgentOpened, (event) => {
      const source = bus.sourceOf(event);
      const handle = svc.handleOf(event.agentId)!;
      const loop = handle.accessor.get(IAgentLoopService);
      timeline.push('opened');
      openedLoop = loop.loop;
      expect(source).toBeDefined();
      expect(svc.get(event.agentId)).toBe(source);
      expect(loop.loop).toBeDefined();
      expect(typeof loop.loop.subscribe).toBe('function');
      expect(handle.accessor.get(IEventDispatcher).restorePhase).toBe('ready');
      expect(loopSetProfile).toHaveBeenCalled();
      expect(loopReady).not.toHaveBeenCalled();
    }));
    loopReady.mockImplementationOnce(() => {
      timeline.push('ready');
      return new Promise<void>((resolve) => { releaseReady = resolve; });
    });

    let settled = false;
    const creating = svc.create({
      agentId: 'main',
      initialProfile: { profileName: 'agent', modelAlias: 'mock-model', systemPrompt: 'sys', thinkingLevel: 'off' },
    }).then((agent) => { settled = true; return agent; });
    await vi.waitFor(() => expect(timeline).toEqual(['setProfile', 'opened', 'ready']));
    expect(openedLoop).toBeDefined();
    expect(settled).toBe(false);

    releaseReady();
    const main = await creating;
    expect(svc.get('main')).toBe(main);
    await svc.remove(main);
  });

  it('resolves create() for a fresh main agent before the startup barrier settles, after agent.opened', async () => {
    const svc = ix.get(IAgentLifecycleService);
    let releaseReady!: () => void;
    const timeline: string[] = [];
    disposables.add(ix.get(ISessionEventBus).subscribe(AgentOpened, (event) => {
      timeline.push('opened');
      expect(loopReady).not.toHaveBeenCalled();
      expect(svc.handleOf(event.agentId)!.accessor.get(IAgentLoopService).loop).toBeDefined();
    }));
    loopReady.mockImplementationOnce(() => {
      timeline.push('ready');
      return new Promise<void>((resolve) => { releaseReady = resolve; });
    });

    const main = await svc.create({ agentId: 'main' });
    expect(timeline).toEqual(['opened', 'ready']);
    expect(svc.get('main')).toBe(main);

    releaseReady();
    await svc.remove(main);
  });

  it('waits for agent.opened and startup barrier before turns when initialProfile requires immediate start', async () => {
    const svc = ix.get(IAgentLifecycleService);
    const timeline: string[] = [];
    let releaseReady!: () => void;
    loopReady.mockImplementationOnce(() => {
      timeline.push('ready');
      return new Promise<void>((resolve) => { releaseReady = resolve; });
    });
    disposables.add(ix.get(ISessionEventBus).subscribe(AgentOpened, (event) => {
      timeline.push('opened');
      expect(event.source).toBe('subagent');
      expect(svc.handleOf(event.agentId)!.accessor.get(IAgentLoopService).loop).toBeDefined();
    }));

    let settled = false;
    const creating = svc.create({
      agentId: 'agent-1',
      initialProfile: { profileName: 'coder', modelAlias: 'mock-model', systemPrompt: 'sub', thinkingLevel: 'off' },
    }).then((agent) => { settled = true; return agent; });
    await vi.waitFor(() => expect(timeline).toEqual(['opened', 'ready']));
    expect(settled).toBe(false);

    releaseReady();
    const child = await creating;
    expect(child.agentId).toBe('agent-1');
    await svc.remove(child);
  });

  it('aborts create() when an opening hook throws and pairs closing hooks with closed(open_failed)', async () => {
    const svc = ix.get(IAgentLifecycleService);
    const busTypes: Array<{ readonly type: string; readonly reason?: string }> = [];
    disposables.add(ix.get(ISessionEventBus).subscribe((event) => {
      if (isLifecycleBusEvent(event.type)) {
        busTypes.push({ type: event.type, ...(event.type === AgentClosed.type ? { reason: (event as AgentClosed).reason } : {}) });
      }
    }));
    const order: string[] = [];
    const closed: string[] = [];
    disposables.add(svc.registerOpeningHook(() => { order.push('h1'); throw new Error('opening hook failed'); }));
    disposables.add(svc.registerOpeningHook(() => order.push('h2')));
    disposables.add(svc.registerClosingHook((event) => order.push(`closing:${event.reason}`)));
    disposables.add(ix.get(ISessionEventBus).subscribe(AgentOpened, () => order.push('opened')));
    disposables.add(ix.get(ISessionEventBus).subscribe(AgentClosed, (event) => { order.push(`closed:${event.reason}`); closed.push(`${event.agentId}:${event.reason}`); }));

    await expect(svc.create({ agentId: 'main' })).rejects.toThrow('opening hook failed');

    expect(order).toEqual(['h1', 'closing:open_failed', 'closed:open_failed']);
    expect(closed).toEqual(['main:open_failed']);
    expect(svc.get('main')).toBeUndefined();
    expect(svc.handleOf('main')).toBeUndefined();
    expect(busTypes).toEqual([{ type: 'agent.closed', reason: 'open_failed' }]);
  });

  it('runs closing hooks and emits closed(open_failed) with zero opened when initialization fails before opened', async () => {
    const svc = ix.get(IAgentLifecycleService);
    const bus = ix.get(ISessionEventBus);
    const events: Array<{ readonly type: string; readonly reason?: string }> = [];
    disposables.add(bus.subscribe((event) => {
      if (isLifecycleBusEvent(event.type)) {
        events.push({ type: event.type, ...(event.type === AgentClosed.type ? { reason: (event as AgentClosed).reason } : {}) });
      }
    }));
    const hooks: string[] = [];
    disposables.add(svc.registerOpeningHook(() => hooks.push('opening')));
    disposables.add(svc.registerClosingHook((event) => hooks.push(`closing:${event.reason}`)));
    const closed: string[] = [];
    disposables.add(bus.subscribe(AgentClosed, (event) => closed.push(`${event.agentId}:${event.reason}`)));
    loopSetProfile.mockRejectedValueOnce(new Error('profile bind failed'));

    await expect(svc.create({
      agentId: 'main',
      initialProfile: { profileName: 'agent', modelAlias: 'mock-model', systemPrompt: 'sys', thinkingLevel: 'off' },
    })).rejects.toThrow('profile bind failed');

    expect(svc.get('main')).toBeUndefined();
    expect(svc.handleOf('main')).toBeUndefined();
    expect(hooks).toEqual(['opening', 'closing:open_failed']);
    expect(events).toEqual([{ type: 'agent.closed', reason: 'open_failed' }]);
    expect(closed).toEqual(['main:open_failed']);
  });

  it('removes the agent and pairs closing/closed when background loop.ready() fails', async () => {
    const svc = ix.get(IAgentLifecycleService);
    const bus = ix.get(ISessionEventBus);
    const reasons: string[] = [];
    const sessionEvents: string[] = [];
    const closingReasons: string[] = [];
    disposables.add(svc.registerClosingHook((event) => closingReasons.push(event.reason)));
    disposables.add(bus.subscribe(AgentClosed, (event) => reasons.push(event.reason)));
    disposables.add(bus.subscribe((event) => {
      if (isLifecycleBusEvent(event.type)) {
        sessionEvents.push(`${event.type}:${event.type === AgentClosed.type ? (event as AgentClosed).reason : ''}`);
      }
    }));
    loopReady.mockImplementationOnce(() => Promise.reject(new Error('background barrier failed')));

    const main = await svc.create({ agentId: 'main' });
    expect(main.agentId).toBe('main');
    await vi.waitFor(() => {
      expect(svc.get('main')).toBeUndefined();
      expect(reasons).toEqual(['open_failed']);
    });
    expect(closingReasons).toEqual(['open_failed']);
    expect(sessionEvents).toEqual(['agent.opened:', 'agent.closed:open_failed']);
  });

  it('keeps an already-released agent alive and reports a post-release ready failure', async () => {
    const svc = ix.get(IAgentLifecycleService);
    const bus = ix.get(ISessionEventBus);
    const closedReasons: string[] = [];
    disposables.add(bus.subscribe(AgentClosed, (event) => closedReasons.push(event.reason)));
    const failure = new Error('seedProfile raced a concurrent reset');
    loopReady.mockImplementationOnce(() => {
      loopReleasedFlag = true;
      return Promise.reject(failure);
    });
    const unexpected: unknown[] = [];
    setUnexpectedErrorHandler((error) => unexpected.push(error));
    try {
      const main = await svc.create({ agentId: 'main' });
      await vi.waitFor(() => expect(unexpected).toContain(failure));
      expect(svc.get('main')).toBe(main);
      expect(closedReasons).toEqual([]);
    } finally {
      resetUnexpectedErrorHandler();
    }
  });

  it('delivers opened/closed (and no *-ing events) to a per-agent wildcard subscriber attached on scope creation', async () => {
    const svc = ix.get(IAgentLifecycleService);
    const bus = ix.get(ISessionEventBus);
    const channelEvents: string[] = [];
    disposables.add(svc.onDidCreateScope(({ context }) => {
      disposables.add(bus.subscribeAgent(context, (event) => {
        if (event.type.startsWith('agent.')) channelEvents.push(event.type);
      }));
    }));

    const main = await svc.create({ agentId: 'main' });
    expect(channelEvents).toEqual(['agent.opened']);
    await svc.remove(main);
    expect(channelEvents).toEqual(['agent.opened', 'agent.closed']);
  });

  it('rolls back with open_failed when awaited loop.ready() rejects after opened', async () => {
    const svc = ix.get(IAgentLifecycleService);
    const types: string[] = [];
    const closingReasons: string[] = [];
    disposables.add(svc.registerClosingHook((event) => closingReasons.push(event.reason)));
    disposables.add(ix.get(ISessionEventBus).subscribe((event) => {
      if (event.type.startsWith('agent.open') || event.type.startsWith('agent.clos')) types.push(event.type);
    }));
    loopReady.mockRejectedValueOnce(new Error('startup barrier failed'));

    await expect(svc.create({
      agentId: 'agent-1',
      initialProfile: { profileName: 'coder', modelAlias: 'mock-model', systemPrompt: 'sub', thinkingLevel: 'off' },
    })).rejects.toThrow('startup barrier failed');

    expect(svc.get('agent-1')).toBeUndefined();
    expect(types).toEqual(['agent.opened', 'agent.closed']);
    expect(closingReasons).toEqual(['open_failed']);
  });

  it('runs registered closing hooks synchronously in order while services are alive, isolates hook errors, and delivers closed to wildcard subscribers', async () => {
    const svc = ix.get(IAgentLifecycleService);
    const bus = ix.get(ISessionEventBus);
    const channelTypes: string[] = [];
    disposables.add(svc.onDidCreateScope(({ context }) => {
      disposables.add(bus.subscribeAgent(context, (event) => {
        if (event.type.startsWith('agent.open') || event.type.startsWith('agent.clos')) {
          channelTypes.push(event.type);
        }
      }));
    }));
    const main = await svc.create({ agentId: 'main' });
    const hookOrder: string[] = [];
    const closedReasons: string[] = [];
    disposables.add(svc.registerClosingHook((event) => {
      expect(event.context).toBe(main);
      expect(event.reason).toBe('session_close');
      expect(event.loop).toBeDefined();
      expect(event.handle!.accessor.get(IAgentStateService)).toBeDefined();
      hookOrder.push('first');
    }));
    disposables.add(svc.registerClosingHook(() => {
      hookOrder.push('throwing');
      throw new Error('closing hook failed');
    }));
    const detachedHook = vi.fn();
    svc.registerClosingHook(detachedHook).dispose();
    disposables.add(svc.registerClosingHook(() => hookOrder.push('third')));
    disposables.add(bus.subscribe(AgentClosed, (event) => closedReasons.push(event.reason)));

    await svc.remove(main, { reason: 'session_close' });
    expect(hookOrder).toEqual(['first', 'throwing', 'third']);
    expect(detachedHook).not.toHaveBeenCalled();
    expect(closedReasons).toEqual(['session_close']);
    expect(channelTypes).toEqual(['agent.opened', 'agent.closed']);
  });

  it('never persists agent lifecycle events to the wire journal', async () => {
    const svc = ix.get(IAgentLifecycleService);
    const main = await svc.create({ agentId: 'main' });
    const wire = svc.handleOf('main')!.accessor.get(IWireService);
    await svc.remove(main);
    const lifecycleTypes = new Set(['agent.opening', 'agent.opened', 'agent.closing', 'agent.closed']);
    expect(wire.readJournalChain().some((record) => lifecycleTypes.has(record.type))).toBe(false);
    expect(wire.readLoopChain().some((line) => lifecycleTypes.has(line.record.type))).toBe(false);
  });
});
