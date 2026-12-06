import { loopUserAttributes, loopUserEntry } from '#/agent/loop/userEntry';
import { expect, mock } from 'bun:test';
import { EventEmitter } from 'node:events';
import { isAbsolute, relative, resolve } from 'node:path';
import { Readable, type Writable } from 'node:stream';

import { createControlledPromise } from '@antfu/utils';

import { IInstantiationService } from '#/_base/di/instantiation';
import { toDisposable } from '#/_base/di/lifecycle';
import type { IAgentScopeHandle } from '#/_base/di/scope';
import { drainSessionMetadataWrites } from '#/session/sessionMetadata/sessionMetadataService';
import { Emitter, Event, type IWaitUntil } from '#/_base/event';
import type { Promisable, PromisifyMethods } from '#/_base/utils/types';
import type { AgentContext } from '#/agent/agentContext/agentContext';
import { IAgentBlobService } from '#/agent/blob/agentBlobService';
import { AgentBlobServiceImpl } from '#/agent/blob/agentBlobServiceImpl';
import { IManagedPolicyOptions } from '#/app/managedPolicy/managedPolicy';
import type { AgentCommandInfo } from '#/agent/command/agentCommand';
import { IAgentCommandService } from '#/agent/command/agentCommand';
import type { ContextMessage } from '#/agent/contextMemory/types';
import type { AgentContextData } from '#/agent/contextMemory/types';
import type { PromptLaunchResult, PromptPayload, SteerPayload, SteerResult } from '#/agent/loop/loop';
import { IAgentLoopService } from '#/agent/loop/loop';
import type { AgentLLMRequestSource } from '#/agent/usage/usage';
import { IEventService } from '#/app/event/event';
import { IAgentPromptChannel } from '#/agent/loop/promptChannel';
import type { PermissionData, PermissionMode } from '#/agent/permissionPolicy/types';
import type { PermissionRule } from '#/agent/permissionRules/permissionRules';
import type { ActivatePluginCommandPayload } from '#/agent/pluginCommand/pluginCommand';
import { IAgentPluginCommandService } from '#/agent/pluginCommand/pluginCommand';
import { loadAgentsMdForRoots, type LoadedAgentsMd } from '#/agent/profile/context';
import '#/features/reminder/reminderFeature';
import { IAgentProfileService, type AgentConfigData } from '#/agent/profile/profile';
import type { ProfileSetModelResult } from '#/agent/profile/profile';
import type {
  RunShellCommandInput,
  RunShellCommandResult,
} from '#/agent/shellCommand/shellCommand';
import type { AgentTaskInfo } from '#/agent/task/task';
import { IAgentToolPolicyService } from '#/agent/toolPolicy/toolPolicy';
import { IAgentConversationUndoService } from '#/agent/undo/undo';
import type { UserToolRegistration } from '#/agent/userTool/userTool';
import { IAgentIdentity } from '#/app/agentIdentity/agentIdentity';
import { getConfigSectionContributions } from '#/app/config/configSectionContributions';
import { applySectionEnv } from '#/app/config/configService';
import { IFeatureManager } from '#/app/feature/featureManager';
import { IFlagService } from '#/app/flag/flag';
import { IAgentCronService } from '#/features/cron/cronService';
import { IGoalDeadlineScheduler } from '#/features/goal/goalDeadlineScheduler';
import { GoalDeadlineSchedulerService } from '#/features/goal/goalDeadlineSchedulerService';
import { IAgentGoalService } from '#/features/goal/goalService';
import type { CreateGoalInput, GoalSnapshot, GoalToolResult } from '#/features/goal/types';
import { notifyUserAvailable } from '#/features/notify/notifyUserAvailability';
import { ISessionNotify } from '#/features/notify/sessionNotify';
import { IAgentPlanService, type PlanData } from '#/features/plan/plan';
import { InMemorySkillCatalog } from '#/features/skill/catalog/registry';
import { ISessionSkillCatalogData } from '#/features/skill/session/skillCatalogData';
import type { SwarmModeTrigger } from '#/features/swarm/agent/swarm';
import { McpConnectionManager } from '#/mcpCore/connection-manager';
import { HostFileSystem } from '#/os/backends/host/hostFsService';
import { IHostEnvironment } from '#/os/interface/hostEnvironment';
import { IAgentLifecycleService } from '#/session/agentLifecycle/agentLifecycle';
import { ISessionMcpHandle } from '#/session/mcp/sessionMcpHandle';
import { ISessionAgentProfileCatalogSeed } from '#/session/sessionAgentProfileCatalog/agentProfileCatalogSeed';
import { ISessionInstructionsProvider } from '#/session/sessionInstructions/instructionsProvider';
import { ISessionProjectInfo } from '#/session/projectInfo/projectInfo';
import type { ToolInfo } from '#/tool/toolContract';
import { WorkspaceStateService } from '#/project/state/projectStateService';

import { BUILTIN_REPLAYABLE_STATE_KEYS } from '../state/builtinReplayableKeys';
import { type EnvironmentDisclosureSnapshot } from '#/app/agentProfileCatalog/agentProfileCatalog';
import { type LogContext } from '#/_base/log/log';
import { ILogOptions } from '#/_base/log/logConfig';
import { type AgentModelInstanceOf } from '#/agent/agentContext/agentSpace';
import { type ApprovalRequest } from '#/agent/interaction/approval';
import { type ApprovalResponse } from '#/agent/interaction/approval';
import { type QuestionResult } from '#/agent/interaction/question';
import { type QuestionRequest } from '#/agent/interaction/question';
import { TurnPrompt } from '#/agent/loop/turnOps';
import { type LogLevel } from '#/_base/log/log';
import { promptMetadataTextFromContentParts } from '#/agent/prompt/promptMetadataText';

type EmptyPayload = {};
type CreateGoalPayload = CreateGoalInput;
type RegisterToolPayload = UserToolRegistration;
type RunShellCommandPayload = RunShellCommandInput;
type ShellCommandResult = RunShellCommandResult;
type SetModelResult = ProfileSetModelResult;
interface BeginCompactionPayload { readonly instruction?: string }
interface CancelPayload { readonly turnId?: number }
interface CancelPlanPayload { readonly id?: string }
interface CancelShellCommandPayload { readonly commandId: string }
interface DetachTaskPayload { readonly taskId: string }
interface EnterSwarmPayload { readonly trigger: SwarmModeTrigger }
interface GetTaskOutputPayload { readonly taskId: string; readonly tail?: number }
interface GetTasksPayload { readonly activeOnly?: boolean; readonly limit?: number }
interface RunCommandPayload { readonly name: string; readonly args?: string }
interface SetActiveToolsPayload { readonly names: readonly string[] }
interface SetModelPayload { readonly model: string }
interface SetPermissionPayload { readonly mode: PermissionMode }
interface SetThinkingPayload { readonly level: string }
interface StopTaskPayload { readonly taskId: string; readonly reason?: string }
interface UndoHistoryPayload { readonly count: number }
interface UnregisterToolPayload { readonly name: string }
import { type UsageStatus } from '#/agent/usage/usage';
import { type PromptWithSkillsInput, type PromptWithSkillsResult, type SkillActivationInput } from '#/features/skill/skill';
import { IAgentSkillService } from '#/features/skill/skillService';
import { IAgentEnvironmentBindingSeed, IAgentEnvironmentBindingService } from '#/agent/environmentBinding/environmentBinding';
import { IAgentEnvironmentService } from '#/agent/environmentBinding/agentEnvironment';
import type { EnvironmentBinding, EnvironmentLease } from '#/environment/environment';
import { LocalEnvironment } from '#/environment/localEnvironment';
import { IAgentToolDedupeService } from '#/agent/toolDedupe/toolDedupe';
import type {
  ExecutableToolOutput as ToolOutput,
  ExecutableToolResult,
} from '#/tool/toolContract';
import { AGENT_WIRE_RECORD_KEY, type WireRecord } from '#/wire/record';
import { IAgentStateService } from '#/agent/state/agentState';
import { AgentStateService } from '#/agent/state/agentStateService';
import { ISessionStateService } from '#/session/state/sessionState';
import { workspaceContextAdditionalDirsKey } from '#/session/workspaceContext/workspaceContextService';
import type { StateKey } from '#/state/state';
import { IEventDispatcher } from '#/state/eventDispatcher';
import { EventDispatcherService } from '#/state/eventDispatcherService';
import { EVENT2_REGISTRY, event2FromRecord } from '#/app/event/event2';
import { IEventBus, ISessionEventBus } from '#/app/event/eventBus';
import {
  DEFAULT_MODEL_SECTION,
  DEFAULT_PROVIDER_SECTION,
  MODELS_SECTION,
  PROVIDERS_SECTION,
} from '#/app/kosongConfig/configSection';
import { ISessionManager } from '#/app/sessionManager/sessionManager';
import { summarizeSkill, type SkillCatalog } from '#/features/skill/catalog/types';
import { ISessionSkillCatalog } from '#/features/skill/session/skillCatalog';
import { ISessionSwarmService } from '#/features/swarm/session/sessionSwarm';
import { type TodoItem } from '#/features/todo/todoItem';
import { IAgentTodoService } from '#/features/todo/todoService';
import { interactions } from '#/human/interaction/facade';
import {
  INTERACTION_TAG_SESSION_ID,
  type Interaction,
  type InteractionKind,
} from '#/human/interaction/interaction';
import {
  WIRE_PROTOCOL_VERSION,
  AgentTaskService,
  AgentExternalHooksService,
  FileStorageService,
  InMemoryStorageService,
  InMemorySessionLockService,
  ISessionLockService,
  ISessionRunGate,
  AgentFullCompactionService,
  IAppendLogStore,
  IFileSystemStorageService,
  ISessionMetadata,
  IAgentTaskService,
  IBlobStore,
  BlobStoreService,
  IBootstrapService,
  IConfigService,
  IAgentContextMemoryService,
  IAgentContextProjectorService,
  IAgentExternalHooksService,
  IExternalHooksRunnerService,
  IAgentFullCompactionService,
  ILogService,
  IAgentPermissionGate,
  IAgentPermissionModeService,
  IAgentPermissionRulesService,
  IProjectPermissionRulesService,
  IHostFileSystem,
  IHostProcessService,
  ISessionBtwService,
  ISessionContext,
  ISessionWorkdir,
  IAgentScopeContext,
  makeAgentScopeContext,
  IAgentShellCommandService,
  IAgentSwarmService,
  AgentSwarmService,
  ISessionTokenCountingService,
  IAppStateService,
  ITelemetryService,
  IAgentToolRegistryService,
  IAgentToolActivationService,
  IAgentUserToolService,
  ISessionUsageService,
  ISessionWorkspaceContext,
  IProjectStateService,
  IProjectTrust,
  LifecycleScope,
  AgentMcpService,
  AgentPermissionGate,
  AgentPermissionRulesService,
  AgentProfileService,
  SyncDescriptor,
  AgentUserToolService,
  SessionWorkspaceContextService,
  bootstrap,
  bootstrapSeed,
  createAppScope,
  resolveBootstrapOptions,
  type IDisposable,
  type Scope,
  type ScopeSeed,
  type ServiceIdentifier,
} from '#/index';
import { type ModelCapability } from '#/llm-adapter/contract/capability';
import {
  isToolCall,
  isToolCallPart,
  type ContentPart,
  type Message as KosongMessage,
  type StreamedMessagePart,
} from '#/llm-adapter/contract/message';
import { type Tool as KosongTool } from '#/llm-adapter/contract/message';
import { IModelCatalog, type Model } from '#/llm-adapter/model/catalog';
import {
  IProviderCatalogService,
  ProviderCatalogService,
} from '#/provider-catalog/providerCatalogService';
import type { Model as ProviderModel } from '#/provider-catalog/model/catalog';
import type { Protocol as ProviderProtocol } from '#/provider-catalog/protocol/protocol';
import {
  withLegacyLlmRequester,
  withMockProvider,
  type MockProvider,
} from './scripted-generate';
import { IProviderCatalogRuntime } from '#/llm-adapter/model/catalog-runtime';
import { ModelCatalog } from '#/llm-adapter/model/catalog-service';
import { IHostRequestHeaders } from '#/llm-adapter/model/host-request-headers';
import { IModelService, type ModelsSection } from '#/llm-adapter/model/model';
import { IModelOAuthTokens } from '#/llm-adapter/model/model-oauth';
import type { ModelRequestParams, ModelRequester } from '#/llm-adapter/model/model-requester';
import { IProtocolAdapterRegistry } from '#/llm-adapter/protocol/protocol';
import { ProtocolAdapterRegistry } from '#/llm-adapter/protocol/protocolAdapterRegistry';
import {
  IProviderService,
  type ProviderConfig,
  type ProvidersSection,
} from '#/llm-adapter/provider/provider';
import type { IHostProcess } from '#/os/interface/hostProcess';
import { MAIN_AGENT_ID } from '#/session/agentLifecycle/agentLifecycle';
import { applyPromptMetadataUpdate } from '#/session/sessionMetadata/promptMetadata';
import type { PathAccessOperation } from '#/session/workspaceContext/workspaceContext';
import { type AgentModelDefinition } from '#/state/agentModel';
import { IWireService } from '#/wire/wire';
import { WireService } from '#/wire/wireService';
import {
  type SessionCreatedEvent,
  type SessionWillCloseEvent,
} from '#/project/sessionLifecycle/sessionLifecycle';
import { createOpenAIRequester } from '#/human/llm/requester/bases/openai/requester';
import type { LlmRequester } from '#human/llm/requester/requester';
import { type ThinkingEffort } from '#human/llm/thinking';
import { type TokenUsage } from '#/agent/usage/usage';

import { stubAgentIdentity } from '../app/agentIdentity/stubs';
import { stubClientIdentity } from '../app/bootstrap/stubs';
import { recordAgentEvents, type RecordedEventEntry } from '../snapshot/events';
import { stubSessionRunGate } from '../stubs';
import { createFakeHostFs, createFakeProcessRunner } from '../tools/fixtures/fake-exec';
import { createScriptedGenerate } from './scripted-generate';
import {
  DEFAULT_TEST_SYSTEM_PROMPT,
  type EventSnapshot,
  type EventSnapshotEntry,
  type WireSnapshotEntry,
} from './snapshots';

const TEST_HOME_DIR = '/home/test';

const MOCK_PROVIDER = {
  type: 'kimi',
  apiKey: 'test-key',
  baseUrl: 'https://api.example.test/v1',
  model: 'mock-model',
} as const;

interface TestProviderCatalogOptions {
  readonly generate?: LlmRequester;
  readonly scriptedProvider?: MockProvider;
}

interface TestModelProviderOptions {
  readonly promptCacheKey?: string;
  readonly kimiRequestHeaders?: Record<string, string>;
}

function mutedDateChangeEnvironment(): EnvironmentDisclosureSnapshot {
  return { cwd: DATE_CHANGE_MUTED_CWD };
}

const DATE_CHANGE_MUTED_CWD = '/__harness_date_change_muted__';

interface KimiConfig {
  readonly providers: Record<string, ProviderConfigForConfig>;
  readonly models?: ModelsSection;
  readonly defaultProvider?: string;
  readonly defaultModel?: string;
  readonly [domain: string]: unknown;
}

interface ProviderConfigForConfig {
  readonly type: ProviderConfig['type'];
  readonly apiKey?: string;
  readonly baseUrl?: string;
  readonly searchUrl?: string;
  readonly feedbackUrl?: string;
  readonly oauth?: {
    readonly storage: 'file' | 'keyring';
    readonly key: string;
    readonly oauthHost?: string;
  };
}

interface TestProviderConfig {
  readonly type: string;
  readonly model: string;
  readonly apiKey?: string;
  readonly baseUrl?: string;
}

interface Logger {
  info(message: string, payload?: unknown): void;
  warn(message: string, payload?: unknown): void;
  error(message: string, payload?: unknown): void;
  debug(message: string, payload?: unknown): void;
  createChild?(bindings: LogContext): Logger;
  child?(bindings: LogContext): Logger;
}

export interface WireRecordPersistence {
  readonly records: readonly WireRecord[];
  read(): AsyncIterable<WireRecord>;
  append(event: WireRecord): void;
  rewrite(records: readonly WireRecord[]): void;
  flush(): Promise<void>;
  close(): Promise<void>;
}

export class InMemoryWireRecordPersistence implements WireRecordPersistence {
  readonly records: WireRecord[];

  constructor(records: readonly WireRecord[] = []) {
    this.records = records.map(cloneRecord);
  }

  async *read(): AsyncIterable<WireRecord> {
    for (const record of this.records) {
      yield cloneRecord(record);
    }
  }

  append(event: WireRecord): void {
    this.records.push(cloneRecord(event));
  }

  rewrite(records: readonly WireRecord[]): void {
    this.records.splice(0, this.records.length, ...records.map(cloneRecord));
  }

  flush(): Promise<void> {
    return Promise.resolve();
  }

  close(): Promise<void> {
    return Promise.resolve();
  }
}

type RpcPromise<T> = Promise<T> & {
  resolve(value: T): void;
  reject(reason?: unknown): void;
};

interface AgentRpcPassthroughAPI {
  prompt: (payload: PromptPayload) => Promisable<PromptLaunchResult | undefined>;
  promptWithSkills: (payload: PromptWithSkillsInput) => Promisable<PromptWithSkillsResult>;
  steer: (payload: SteerPayload) => Promisable<SteerResult>;
  cancel: (payload: CancelPayload) => void;
  undoHistory: (payload: UndoHistoryPayload) => Promisable<number>;
  setPermission: (payload: SetPermissionPayload) => void;
  cancelCompaction: (payload: EmptyPayload) => void;
  activateSkill: (payload: SkillActivationInput) => Promisable<PromptLaunchResult>;
  activatePluginCommand: (payload: ActivatePluginCommandPayload) => Promisable<void>;
  listCommands: (payload: EmptyPayload) => readonly AgentCommandInfo[];
  runCommand: (payload: RunCommandPayload) => Promisable<void>;
  getContext: (payload: EmptyPayload) => AgentContextData;
  getTools: (payload: EmptyPayload) => readonly ToolInfo[];
  runShellCommand: (payload: RunShellCommandPayload) => Promisable<ShellCommandResult>;
  cancelShellCommand: (payload: CancelShellCommandPayload) => void;
  setThinking: (payload: SetThinkingPayload) => void;
  setModel: (payload: SetModelPayload) => Promisable<SetModelResult>;
  getModel: (payload: EmptyPayload) => string;
  enterPlan: (payload: EmptyPayload) => Promisable<void>;
  cancelPlan: (payload: CancelPlanPayload) => void;
  clearPlan: (payload: EmptyPayload) => Promisable<void>;
  enterSwarm: (payload: EnterSwarmPayload) => void;
  exitSwarm: (payload: EmptyPayload) => void;
  getSwarmMode: (payload: EmptyPayload) => boolean;
  startBtw: (payload: EmptyPayload) => Promisable<string>;
  beginCompaction: (payload: BeginCompactionPayload) => void;
  registerTool: (payload: RegisterToolPayload) => void;
  unregisterTool: (payload: UnregisterToolPayload) => void;
  setActiveTools: (payload: SetActiveToolsPayload) => void;
  stopTask: (payload: StopTaskPayload) => void;
  detachTask: (payload: DetachTaskPayload) => AgentTaskInfo | undefined;
  clearContext: (payload: EmptyPayload) => void;
  createGoal: (payload: CreateGoalPayload) => Promisable<GoalSnapshot>;
  getGoal: (payload: EmptyPayload) => GoalToolResult;
  pauseGoal: (payload: EmptyPayload) => Promisable<GoalSnapshot>;
  resumeGoal: (payload: EmptyPayload) => Promisable<GoalSnapshot>;
  cancelGoal: (payload: EmptyPayload) => Promisable<GoalSnapshot>;
  getTaskOutput: (payload: GetTaskOutputPayload) => Promisable<string>;
  getConfig: (payload: EmptyPayload) => AgentConfigData;
  getPermission: (payload: EmptyPayload) => PermissionData;
  getPlan: (payload: EmptyPayload) => Promisable<PlanData>;
  getUsage: (payload: EmptyPayload) => UsageStatus;
  getTasks: (payload: GetTasksPayload) => readonly AgentTaskInfo[];
}

type PromiseAgentAPI = PromisifyMethods<AgentRpcPassthroughAPI>;

type TestToolResult = ExecutableToolResult & {
  readonly content?: unknown;
};

interface UserToolInteractionPayload {
  readonly turnId?: number;
  readonly toolCallId: string;
  readonly args: unknown;
}

function interactionRpcMethod(
  kind: InteractionKind,
): 'requestApproval' | 'requestQuestion' | 'toolCall' {
  switch (kind) {
    case 'approval':
      return 'requestApproval';
    case 'question':
      return 'requestQuestion';
    case 'user_tool':
      return 'toolCall';
  }
}

interface ResumeStateSnapshot {
  readonly config: {
    readonly cwd: string;
    readonly activeToolNames: readonly string[] | undefined;
    readonly provider: ReturnType<IProviderService['get']>;
    readonly profileName: string | undefined;
    readonly thinkingLevel: string;
    readonly systemPrompt: string;
  };
  readonly context: {
    readonly history: readonly ContextMessage[];
  };
  readonly checkpointedModels: Readonly<Record<string, unknown>>;
  readonly todos: readonly TodoItem[];
  readonly permission: Omit<ReturnType<IAgentPermissionGate['data']>, 'rules'>;
  readonly usage: Omit<ReturnType<ISessionUsageService['status']>, 'currentTurn'>;
}

interface ConfigureOptions {
  readonly tools?: readonly string[] | undefined;
  readonly provider?: TestProviderConfig | undefined;
  readonly modelCapabilities?: ModelCapability | undefined;
  readonly preserveProfile?: boolean | undefined;
}

export type TestAgentContext = AgentTestContext;

export interface TestAgentOptions {
  readonly generate?: LlmRequester | undefined;
  readonly model?: { readonly baseUrl: string; readonly apiKey?: string; readonly model?: string } | undefined;
  readonly telemetry?: ITelemetryService | undefined;
  readonly persistence?: WireRecordPersistence | undefined;
  readonly hookEngine?:
    | (Pick<IExternalHooksRunnerService, 'trigger' | 'triggerBlock' | 'fireAndForgetTrigger'> &
      Partial<Pick<IExternalHooksRunnerService, 'hasHooksFor'>>)
    | undefined;
  readonly initialConfig?: Partial<KimiConfig> | undefined;
  readonly autoConfigure?: boolean | undefined;
  readonly cwd?: string | undefined;
  readonly [key: string]: unknown;
}

type MutableScopeSeed = Array<readonly [ServiceIdentifier<unknown>, unknown]>;

type AnyCtor<T> = new (...args: any[]) => T;
type TestAgentServiceScope = 'app' | 'session' | 'agent';

export interface TestAgentServiceRegistration {
  define<T>(id: ServiceIdentifier<T>, ctor: AnyCtor<T>): void;
  defineDescriptor<T>(id: ServiceIdentifier<T>, descriptor: SyncDescriptor<T>): void;
  defineInstance<T>(id: ServiceIdentifier<T>, instance: T): void;
  definePartialInstance<T>(id: ServiceIdentifier<T>, instance: Partial<T>): void;
}

export type TestAgentServiceGroup = (reg: TestAgentServiceRegistration) => void;

interface TestAgentScopedServiceOverride {
  readonly scope: TestAgentServiceScope;
  register(reg: TestAgentServiceRegistration): void;
}

export type TestAgentServiceOverride =
  | TestAgentScopedServiceOverride
  | readonly TestAgentServiceOverride[];

type TestAgentInput = TestAgentServiceOverride | TestAgentOptions;

export function appServices(group: TestAgentServiceGroup): TestAgentServiceOverride {
  return scopedServices('app', group);
}

export function sessionServices(group: TestAgentServiceGroup): TestAgentServiceOverride {
  return scopedServices('session', group);
}

export function agentServices(group: TestAgentServiceGroup): TestAgentServiceOverride {
  return scopedServices('agent', group);
}

export function appService<T>(
  id: ServiceIdentifier<T>,
  value: T | SyncDescriptor<T>,
): TestAgentServiceOverride {
  return appServices((reg) => defineServiceValue(reg, id, value));
}

export function sessionService<T>(
  id: ServiceIdentifier<T>,
  value: T | SyncDescriptor<T>,
): TestAgentServiceOverride {
  return sessionServices((reg) => defineServiceValue(reg, id, value));
}

export function agentService<T>(
  id: ServiceIdentifier<T>,
  value: T | SyncDescriptor<T>,
): TestAgentServiceOverride {
  return agentServices((reg) => defineServiceValue(reg, id, value));
}

function scopedServices(
  scope: TestAgentServiceScope,
  register: TestAgentServiceGroup,
): TestAgentScopedServiceOverride {
  return { scope, register };
}

function defineServiceValue<T>(
  reg: TestAgentServiceRegistration,
  id: ServiceIdentifier<T>,
  value: T | SyncDescriptor<T>,
): void {
  if (value instanceof SyncDescriptor) {
    reg.defineDescriptor(id, value);
  } else {
    reg.defineInstance(id, value);
  }
}

export interface ExecEnvOverride {
  readonly hostFs?: IHostFileSystem | Partial<IHostFileSystem>;
  readonly processRunner?: IHostProcessService | Partial<IHostProcessService>;
}

export function execEnvServices(override: ExecEnvOverride = {}): TestAgentServiceOverride {
  const session = sessionServices((reg) => {
    reg.defineDescriptor(
      ISessionWorkspaceContext,
      new SyncDescriptor(SessionWorkspaceContextService),
    );
  });
  const app = appServices((reg) => {
    if (override.processRunner !== undefined) {
      reg.defineInstance(IHostProcessService, resolveProcessRunnerOverride(override.processRunner));
    }
    if (override.hostFs !== undefined) {
      reg.defineInstance(IHostFileSystem, resolveHostFsOverride(override.hostFs));
    }
  });
  return [app, session];
}

function resolveHostFsOverride(input: IHostFileSystem | Partial<IHostFileSystem>): IHostFileSystem {
  if (isFullHostFs(input)) return input as IHostFileSystem;
  return createFakeHostFs(input as Partial<IHostFileSystem>);
}

function isFullHostFs(input: unknown): boolean {
  if (typeof input !== 'object' || input === null) return false;
  const keys: readonly (keyof IHostFileSystem)[] = [
    'readText',
    'writeText',
    'appendText',
    'readBytes',
    'readFileHead',
    'writeBytes',
    'readLines',
    'createExclusive',
    'realpath',
    'stat',
    'readdir',
    'walk',
    'mkdir',
    'remove',
  ];
  return keys.every((k) => typeof (input as Record<string, unknown>)[k] === 'function');
}

function resolveProcessRunnerOverride(
  input: IHostProcessService | Partial<IHostProcessService>,
): IHostProcessService {
  if (
    typeof input === 'object' &&
    input !== null &&
    typeof (input as IHostProcessService).spawn === 'function'
  ) {
    return input as IHostProcessService;
  }
  return createFakeProcessRunner(input as Partial<IHostProcessService>);
}

export function homeDirServices(homeDir: string | undefined): TestAgentServiceOverride {
  return appServices((reg) => {
    if (homeDir !== undefined) {
      for (const [id, value] of bootstrapSeed({
        homeDir,
        cwd: process.cwd(),
        env: process.env,
        clientIdentity: stubClientIdentity,
      })) {
        reg.defineInstance(id, value);
      }
      const file = (): SyncDescriptor<IFileSystemStorageService> =>
        new SyncDescriptor(FileStorageService, [homeDir]);
      reg.defineDescriptor(IFileSystemStorageService, file());
      reg.define(IBlobStore, BlobStoreService);
    }
  });
}

export function hostEnvironmentServices(homeDir: string): TestAgentServiceOverride {
  return appServices((reg) => {
    reg.defineInstance(IHostEnvironment, {
      _serviceBrand: undefined,
      osKind: 'Linux',
      osArch: 'x64',
      osVersion: 'test',
      shellName: 'bash',
      shellPath: '/bin/bash',
      pathClass: 'posix',
      homeDir,
      ready: Promise.resolve(),
    } satisfies IHostEnvironment);
  });
}

export function additionalDirServices(additionalDirs: readonly string[]): TestAgentServiceOverride {
  return sessionServices((reg) => {
    reg.defineInstance(
      ISessionWorkspaceContext,
      createWorkspaceContextStub(process.cwd(), additionalDirs),
    );
  });
}

export function modelProviderServices(modelResolver: IModelCatalog): TestAgentServiceOverride {
  return appService(IModelCatalog, modelResolver);
}

export function modelProviderOptionServices(
  options: TestModelProviderOptions,
): TestAgentServiceOverride {
  return appService(IModelCatalog, new SyncDescriptor(ConfigBackedModelCatalog, [options]));
}

export function configServices(readConfig: () => KimiConfig): TestAgentServiceOverride {
  return appService(IConfigService, configService(readConfig));
}

export function wireRecordPersistenceServices(
  persistence: WireRecordPersistence,
  onRead: (event: WireRecord) => void = () => {},
): TestAgentServiceOverride {
  return appService(IAppendLogStore, new PersistenceAppendLogStore(persistence, () => {}, onRead));
}

export function logServices(logger: Logger): TestAgentServiceOverride {
  return [
    appService(ILogService, createLogService(logger)),
    sessionService(ILogService, createLogService(logger)),
  ];
}

export function llmGenerateServices(requester: LlmRequester): TestAgentServiceOverride {
  return appService(IProtocolAdapterRegistry, createGenerateBackedGateway(requester, true));
}

export function telemetryServices(telemetry: ITelemetryService): TestAgentServiceOverride {
  return appService(ITelemetryService, telemetry);
}

export function externalHookServices(
  hookRunner:
    | (Pick<IExternalHooksRunnerService, 'trigger' | 'triggerBlock' | 'fireAndForgetTrigger'> &
      Partial<Pick<IExternalHooksRunnerService, 'hasHooksFor'>>)
    | undefined,
): TestAgentServiceOverride {
  return [
    appService(IExternalHooksRunnerService, resolveExternalHooksRunner(hookRunner)),
    agentService(IAgentExternalHooksService, new SyncDescriptor(AgentExternalHooksService)),
  ];
}

function resolveExternalHooksRunner(
  hookRunner:
    | (Pick<IExternalHooksRunnerService, 'trigger' | 'triggerBlock' | 'fireAndForgetTrigger'> &
      Partial<Pick<IExternalHooksRunnerService, 'hasHooksFor'>>)
    | undefined,
): IExternalHooksRunnerService {
  return hookRunner === undefined
    ? noopHookRunner
    : isRunnerLike(hookRunner)
      ? hookRunner
      : { ...noopHookRunner, ...hookRunner };
}

function isRunnerLike(
  value: Pick<IExternalHooksRunnerService, 'trigger' | 'triggerBlock' | 'fireAndForgetTrigger'>,
): value is IExternalHooksRunnerService {
  const candidate = value as IExternalHooksRunnerService;
  return (
    typeof candidate.trigger === 'function' &&
    typeof candidate.triggerBlock === 'function' &&
    typeof candidate.fireAndForgetTrigger === 'function' &&
    typeof candidate.hasHooksFor === 'function' &&
    candidate.ready instanceof Promise
  );
}

const noopHookRunner: IExternalHooksRunnerService = {
  _serviceBrand: undefined,
  ready: Promise.resolve(),
  settled: () => Promise.resolve(),
  onDidReload: Event.None as Event<void>,
  onDidHookError: Event.None as IExternalHooksRunnerService['onDidHookError'],
  trigger: async () => [],
  triggerBlock: async () => undefined,
  fireAndForgetTrigger: async () => [],
  hasHooksFor: () => false,
};

export function permissionModeServices(mode: PermissionMode): TestAgentServiceOverride {
  return agentService(IAgentPermissionModeService, createPermissionModeService(mode));
}

export function permissionRulesServices(
  rules: readonly PermissionRule[],
): TestAgentServiceOverride {
  return agentService(IAgentPermissionRulesService, createPermissionRulesStub(rules));
}

export function taskServices(): TestAgentServiceOverride {
  return agentService(IAgentTaskService, new SyncDescriptor(AgentTaskService));
}

export function mcpServices(options: {
  readonly manager?: McpConnectionManager;
}): TestAgentServiceOverride {
  return sessionService(ISessionMcpHandle, {
    _serviceBrand: undefined,
    ready: Promise.resolve(),
    connectionManager: options.manager!,
    isBaselineServer: () => true,
  } satisfies ISessionMcpHandle);
}

export function skillServices(
  input: ISessionSkillCatalog | SkillCatalog,
): TestAgentServiceOverride {
  const catalogService = isSessionSkillCatalog(input) ? input : createSessionSkillCatalog(input);
  return [sessionService(ISessionSkillCatalog, catalogService)];
}

function isSessionSkillCatalog(
  input: ISessionSkillCatalog | SkillCatalog,
): input is ISessionSkillCatalog {
  return 'catalog' in input;
}

function createSessionSkillCatalog(catalog: SkillCatalog): ISessionSkillCatalog {
  return {
    _serviceBrand: undefined,
    catalog,
    ready: Promise.resolve(),
    onDidChange: Event.None as Event<string>,
    load: async () => {},
    reload: async () => {},
    list: async () => catalog.listSkills().map(summarizeSkill),
  };
}

export function swarmServices(
  swarmService: ISessionSwarmService | ISessionSwarmService['run'],
): TestAgentServiceOverride {
  const service =
    typeof swarmService === 'function'
      ? ({
          _serviceBrand: undefined,
          getSwarmItem: async () => undefined,
          run: swarmService,
          cancel: () => {},
        } satisfies ISessionSwarmService)
      : swarmService;
  return [
    sessionService(ISessionSwarmService, service),
    agentService(IAgentSwarmService, new SyncDescriptor(AgentSwarmService)),
  ];
}

export function createCommandRunner(stdout: string, exitCode = 0): IHostProcessService {
  function createProcess(): IHostProcess {
    return {
      _serviceBrand: undefined,
      stdin: { write: mock(), end: mock() } as unknown as Writable,
      stdout: Readable.from([stdout]),
      stderr: Readable.from(['']),
      pid: 42,
      exitCode,
      wait: mock().mockResolvedValue(exitCode),
      kill: mock().mockResolvedValue(undefined),
      dispose: mock(),
    };
  }
  return createFakeProcessRunner({
    spawn: mock().mockImplementation(async () => createProcess()),
  });
}

export function testAgent(...inputs: readonly TestAgentInput[]): AgentTestContext {
  return createTestAgent(...inputs);
}

export function createTestAgent(...inputs: readonly TestAgentInput[]): AgentTestContext {
  const { options, overrides } = normalizeTestAgentInputs(inputs);
  return new AgentTestContext(overrides, options);
}

function normalizeTestAgentInputs(inputs: readonly TestAgentInput[]): {
  readonly options: TestAgentOptions;
  readonly overrides: readonly TestAgentServiceOverride[];
} {
  let options: TestAgentOptions = {};
  const overrides: TestAgentServiceOverride[] = [];
  for (const input of inputs) {
    if (isTestAgentOptions(input)) {
      options = mergeTestAgentOptions(options, input);
    } else {
      overrides.push(input);
    }
  }
  return { options, overrides };
}

function isTestAgentOptions(input: TestAgentInput): input is TestAgentOptions {
  return !Array.isArray(input) && !('scope' in input);
}

function mergeTestAgentOptions(base: TestAgentOptions, next: TestAgentOptions): TestAgentOptions {
  return {
    ...base,
    ...next,
    initialConfig: {
      ...base.initialConfig,
      ...next.initialConfig,
    },
  };
}

function flattenServiceOverrides(
  overrides: readonly TestAgentServiceOverride[],
): TestAgentScopedServiceOverride[] {
  const flattened: TestAgentScopedServiceOverride[] = [];
  for (const override of overrides) {
    if (Array.isArray(override)) {
      flattened.push(...flattenServiceOverrides(override));
    } else {
      flattened.push(override as TestAgentScopedServiceOverride);
    }
  }
  return flattened;
}

class TestAgentStateService extends AgentStateService {
  override contributeState<T>(key: StateKey<T>): IDisposable {
    if (this.has(key)) return toDisposable(() => {});
    return super.contributeState(key);
  }
}

function collectScopeSeed(
  baseGroups: readonly TestAgentServiceGroup[],
  overrides: readonly TestAgentScopedServiceOverride[],
  scope: TestAgentServiceScope,
): ScopeSeed {
  const seed: MutableScopeSeed = [];
  const indexes = new Map<ServiceIdentifier<unknown>, number>();

  const register = <T>(
    id: ServiceIdentifier<T>,
    value: T | Partial<T> | SyncDescriptor<T>,
    overwrite: boolean,
  ): void => {
    const key = id as ServiceIdentifier<unknown>;
    const entry = [key, value] as const;
    const existing = indexes.get(key);
    if (existing !== undefined) {
      if (overwrite) {
        seed[existing] = entry;
      }
      return;
    }
    indexes.set(key, seed.length);
    seed.push(entry);
  };

  const baseReg: TestAgentServiceRegistration = {
    define: (id, ctor) => register(id, new SyncDescriptor(ctor), false),
    defineDescriptor: (id, descriptor) => register(id, descriptor, false),
    defineInstance: (id, instance) => register(id, instance, false),
    definePartialInstance: (id, instance) => register(id, instance, false),
  };
  for (const group of baseGroups) {
    group(baseReg);
  }

  const additionalReg: TestAgentServiceRegistration = {
    define: (id, ctor) => register(id, new SyncDescriptor(ctor), true),
    defineDescriptor: (id, descriptor) => register(id, descriptor, true),
    defineInstance: (id, instance) => register(id, instance, true),
    definePartialInstance: (id, instance) => register(id, instance, true),
  };
  for (const override of overrides) {
    if (override.scope === scope) {
      override.register(additionalReg);
    }
  }

  return seed;
}

function reassertServiceOverrides(
  overrides: readonly TestAgentScopedServiceOverride[],
  scope: TestAgentServiceScope,
  instantiation: IInstantiationService,
): void {
  const contributed = new Set(
    instantiation
      .invokeFunction((accessor) => accessor.get(IFeatureManager))
      .contributedServices()
      .filter((entry) => entry.scope === scope)
      .map((entry) => entry.id),
  );
  if (contributed.size === 0) {
    return;
  }
  const reg: TestAgentServiceRegistration = {
    define: (id, ctor) => {
      if (contributed.has(id)) instantiation.provide(id, new SyncDescriptor(ctor));
    },
    defineDescriptor: (id, descriptor) => {
      if (contributed.has(id)) instantiation.provide(id, descriptor);
    },
    defineInstance: (id, instance) => {
      if (contributed.has(id)) instantiation.provide(id, instance);
    },
    definePartialInstance: (id, instance) => {
      if (contributed.has(id)) instantiation.provide(id, instance as never);
    },
  };
  for (const override of overrides) {
    if (override.scope === scope) {
      override.register(reg);
    }
  }
}

class PersistenceAppendLogStore implements IAppendLogStore {
  declare readonly _serviceBrand: undefined;
  readonly onDidWrite: IAppendLogStore['onDidWrite'] = Event.None as IAppendLogStore['onDidWrite'];
  private readonly history: WireRecord[] = [];
  private historySeeded = false;

  constructor(
    private readonly persistence: WireRecordPersistence,
    private readonly onAppend: (event: WireRecord) => void,
    private readonly onRead: (event: WireRecord) => void,
  ) {}

  private seedHistory(): void {
    if (this.historySeeded) return;
    this.history.push(...this.persistence.records.map(cloneRecord));
    this.historySeeded = true;
  }

  append<R>(_scope: string, _key: string, record: R): void {
    this.seedHistory();
    const event = record as WireRecord;
    this.onAppend(event);
    this.persistence.append(event);
    this.history.push(cloneRecord(event));
  }

  async *read<R>(_scope: string, _key: string): AsyncIterable<R> {
    this.seedHistory();
    for await (const event of this.persistence.read()) {
      this.onRead(event);
      yield event as R;
    }
  }

  rewrite<R>(_scope: string, _key: string, records: readonly R[]): Promise<void> {
    this.persistence.rewrite(records as readonly WireRecord[]);
    return Promise.resolve();
  }

  flush(): Promise<void> {
    return this.persistence.flush();
  }

  flushLog(): Promise<void> {
    return this.persistence.flush();
  }

  close(): Promise<void> {
    return this.persistence.close();
  }

  acquire(_scope: string, _key: string): IDisposable {
    return toDisposable(() => {});
  }

  drainRetirements(): Promise<void> {
    return Promise.resolve();
  }

  externallyModified(): boolean {
    return false;
  }

  bindWriteGuard(): IDisposable {
    return toDisposable(() => undefined);
  }
  snapshot(): WireRecord[] {
    return this.persistence.records.map(cloneRecord);
  }

  historySnapshot(): WireRecord[] {
    this.seedHistory();
    return this.history.map(cloneRecord);
  }

  recordRestore(records: readonly WireRecord[]): void {
    this.seedHistory();
    this.history.push(...records.map(cloneRecord));
  }
}

function toProviderModel(model: Model): ProviderModel {
  return {
    id: model.id,
    aliases: model.aliases,
    protocol: model.protocol as unknown as ProviderProtocol,
    spec: {
      provider: model.providerType ?? model.protocol,
      name: model.name,
      capability: model.capabilities,
      thinking: {
        supportEfforts: model.supportEfforts,
        defaultEffort: model.defaultEffort,
        alwaysThinking: model.alwaysThinking,
        adaptiveThinking: model.adaptiveThinking,
      },
      maxContextSize: model.maxContextSize,
      maxInputSize: model.maxInputSize,
    },
    endpoint: {
      ...(model.baseUrl === undefined ? {} : { baseUrl: model.baseUrl }),
      headers: model.headers,
      ...(model.credentialProvider === undefined ? {} : { credentials: model.credentialProvider }),
    },
    ...(model.maxOutputSize === undefined ? {} : { maxOutputSize: model.maxOutputSize }),
    ...(model.displayName === undefined ? {} : { displayName: model.displayName }),
    ...(model.reasoningKey === undefined ? {} : { reasoningKey: model.reasoningKey }),
    ...(model.providerType === undefined ? {} : { providerType: model.providerType }),
    providerName: model.providerName,
    ...(model.providerOptions === undefined ? {} : { providerOptions: model.providerOptions }),
  };
}

class ConfigBackedProviderCatalog extends ProviderCatalogService {
  constructor(
    private readonly options: TestProviderCatalogOptions = {},
    @IModelCatalog private readonly legacy: IModelCatalog,
    @IProtocolAdapterRegistry private readonly adapters?: IProtocolAdapterRegistry,
    @IInstantiationService instantiation?: IInstantiationService,
  ) {
    super(instantiation);
  }

  override get(id: string): ProviderModel {
    return toProviderModel(this.legacy.get(id));
  }

  override createRequester(
    ...args: Parameters<ProviderCatalogService['createRequester']>
  ): ReturnType<ProviderCatalogService['createRequester']> {
    const initialized = super.createRequester(...args);
    const legacyRequester =
      this.options.generate ?? legacyGatewayRequester(this.adapters);
    if (legacyRequester !== undefined) {
      return withLegacyLlmRequester(initialized, legacyRequester);
    }
    return this.options.scriptedProvider === undefined
      ? initialized
      : withMockProvider(initialized, this.options.scriptedProvider);
  }
}

class ConfigBackedModelCatalog extends ModelCatalog {
  constructor(
    private readonly options: TestModelProviderOptions = {},
    @IConfigService private readonly configService: IConfigService,
    @IProviderCatalogRuntime runtime: IProviderCatalogRuntime,
    @IProviderService private readonly providerRegistry: IProviderService,
    @IModelService private readonly modelRegistry: IModelService,
    @IModelOAuthTokens oauthTokens: IModelOAuthTokens,
    @IProtocolAdapterRegistry protocolRegistry: IProtocolAdapterRegistry,
    @IHostRequestHeaders hostRequestHeaders: IHostRequestHeaders,
  ) {
    super(
      runtime,
      providerRegistry,
      modelRegistry,
      oauthTokens,
      protocolRegistry,
      hostRequestHeaders,
      configService,
    );
  }

  private syncRegistriesFromConfig(): void {
    this.providerRegistry.loadAll(
      this.configService.get<ProvidersSection>(PROVIDERS_SECTION) ?? {},
      this.configService.get<string>(DEFAULT_PROVIDER_SECTION),
    );
    this.modelRegistry.loadAll(
      this.configService.get<ModelsSection>(MODELS_SECTION) ?? {},
      this.configService.get<string>(DEFAULT_MODEL_SECTION),
    );
  }

  override get(id: string): Model {
    this.syncRegistriesFromConfig();
    return super.get(id);
  }

  override getRequester(id: string): ModelRequester {
    this.syncRegistriesFromConfig();
    const requester = super.getRequester(id);
    const cacheKey = this.options.promptCacheKey;
    if (cacheKey === undefined) return requester;
    return {
      ...requester,
      request: (
        input: Parameters<ModelRequester['request']>[0],
        signal?: AbortSignal,
        params?: ModelRequestParams,
      ) => requester.request(input, signal, { cacheKey, ...params }),
    };
  }

  override findByName(name: string): readonly string[] {
    this.syncRegistriesFromConfig();
    return super.findByName(name);
  }
}

export class AgentTestContext {
  private readonly serviceOverrides: readonly TestAgentScopedServiceOverride[];
  private readonly options: TestAgentOptions;
  private readonly scriptedGenerate = createScriptedGenerate();
  private readonly testkitModel: boolean;
  private readonly root: Scope;
  private readonly session: Scope;
  private readonly agent: Scope;
  private agentLifecycleScope: Scope | undefined;
  private readonly disposables: IDisposable[] = [];
  private suppressWireSnapshot = false;
  kimiConfig: KimiConfig;
  private cwd = process.cwd();
  private closed = false;

  readonly snapshots = recordAgentEvents();
  readonly emitter = new EventEmitter();
  readonly allEvents: EventSnapshotEntry[] = this.snapshots.entries;
  readonly rpc: PromiseAgentAPI;

  get llmCalls() {
    this.assertNotTestkitModel();
    return this.scriptedGenerate.calls;
  }

  get lastLlmInput() {
    this.assertNotTestkitModel();
    return this.scriptedGenerate.lastInput;
  }

  get llmInputs() {
    this.assertNotTestkitModel();
    return this.scriptedGenerate.inputs;
  }

  get mockNextResponse() {
    this.assertNotTestkitModel();
    return this.scriptedGenerate.mockNextResponse;
  }

  get mockNextProviderResponse() {
    this.assertNotTestkitModel();
    return this.scriptedGenerate.mockNextProviderResponse;
  }

  private assertNotTestkitModel(): void {
    if (this.testkitModel) {
      throw new Error(
        'This API belongs to the built-in harness model, but this agent uses the testkit model',
      );
    }
  }

  constructor(overrides: readonly TestAgentServiceOverride[] = [], options: TestAgentOptions = {}) {
    this.options = options;
    this.testkitModel = options.model !== undefined;
    if (options.cwd !== undefined) this.cwd = options.cwd;
    this.serviceOverrides = flattenServiceOverrides(overrides);
    this.emitter.on('error', () => {});
    this.kimiConfig = applyTestAgentOptionsToConfig(emptyConfig(), options);

    const sessionId = 'test-session';
    const agentId = 'main';
    const persistence = options.persistence ?? new InMemoryWireRecordPersistence();

    const appSeeds = collectScopeSeed(
      [
        (reg) => {
          for (const [id, value] of bootstrapSeed({
            homeDir: '/tmp/kimi-code-agent-app-v2-test',
            cwd: this.cwd,
            osHomeDir: TEST_HOME_DIR,
            env: process.env,
            clientIdentity: stubClientIdentity,
          })) {
            reg.defineInstance(id, value);
          }
          const memoryStorage = (): SyncDescriptor<IFileSystemStorageService> =>
            new SyncDescriptor(InMemoryStorageService, []);
          reg.defineDescriptor(IFileSystemStorageService, memoryStorage());
          const sessionLocks = new InMemorySessionLockService();
          reg.defineInstance(ISessionLockService, sessionLocks);
          reg.defineInstance(ISessionRunGate, stubSessionRunGate(sessionLocks));
          reg.define(IBlobStore, BlobStoreService);
          reg.defineInstance(
            IConfigService,
            configService(() => this.kimiConfig),
          );
          reg.defineInstance(IAgentIdentity, stubAgentIdentity());
          reg.defineInstance(
            IAppendLogStore,
            new PersistenceAppendLogStore(
              persistence,
              (event) => this.captureRecord(event),
              () => {},
            ),
          );
          reg.defineInstance(ILogService, createLogService(undefined));
          reg.defineInstance(ILogOptions, {
            level: 'off',
            globalLogPath: '/tmp/kimi-code-agent-app-v2-test/logs/kimi-code.log',
            globalMaxBytes: 6 * 1024 * 1024,
            globalFiles: 1,
            sessionMaxBytes: 5 * 1024 * 1024,
            sessionFiles: 1,
          } satisfies ILogOptions);
          reg.defineInstance(
            IProtocolAdapterRegistry,
            createGenerateBackedGateway(
              options.generate ??
                (this.testkitModel ? createOpenAIRequester() : this.scriptedGenerate.requester),
            ),
          );
          reg.defineInstance(IModelOAuthTokens, {
            _serviceBrand: undefined,
            hasCachedAccessToken: () => Promise.resolve(false),
            getAccessToken: () =>
              Promise.reject(
                new Error('IModelOAuthTokens.getAccessToken is not supported in the test harness'),
              ),
          } satisfies IModelOAuthTokens);
          reg.defineDescriptor(IModelCatalog, new SyncDescriptor(ConfigBackedModelCatalog, [{}]));
          reg.defineDescriptor(
            IProviderCatalogService,
            new SyncDescriptor(ConfigBackedProviderCatalog, [{
              generate: options.generate,
              scriptedProvider: this.testkitModel ? undefined : this.scriptedGenerate.provider,
            }]),
          );
          reg.defineDescriptor(
            IGoalDeadlineScheduler,
            new SyncDescriptor(GoalDeadlineSchedulerService),
          );
          reg.defineInstance(IManagedPolicyOptions, {
            _serviceBrand: undefined,
            rootDir: `${TEST_HOME_DIR}/managed-policy`,
          });
          if (options.telemetry !== undefined) {
            reg.defineInstance(ITelemetryService, options.telemetry);
          }
          if (options.hookEngine !== undefined) {
            reg.defineInstance(
              IExternalHooksRunnerService,
              resolveExternalHooksRunner(options.hookEngine),
            );
          }
          reg.defineInstance(IHostFileSystem, new HostFileSystem());
          reg.defineInstance(IHostEnvironment, {
            _serviceBrand: undefined,
            osKind: 'Linux',
            osArch: 'x64',
            osVersion: 'test',
            shellName: 'bash',
            shellPath: '/bin/bash',
            pathClass: 'posix',
            homeDir: TEST_HOME_DIR,
            ready: Promise.resolve(),
          } satisfies IHostEnvironment);
        },
      ],
      this.serviceOverrides,
      'app',
    );
    this.root = createAppScope({ seeds: appSeeds });
    reassertServiceOverrides(this.serviceOverrides, 'app', this.root.instantiation);
    const hookRunnerSeed = appSeeds.find(([id]) => id === IExternalHooksRunnerService);
    if (hookRunnerSeed !== undefined) {
      this.root.instantiation.provide(
        IExternalHooksRunnerService,
        hookRunnerSeed[1] as IExternalHooksRunnerService,
      );
    }

    const initialConfig = this.root.accessor.get(IConfigService);
    this.root.accessor
      .get(IProviderService)
      .loadAll(
        initialConfig.get<ProvidersSection>(PROVIDERS_SECTION) ?? {},
        initialConfig.get<string>(DEFAULT_PROVIDER_SECTION),
      );
    this.root.accessor
      .get(IModelService)
      .loadAll(
        initialConfig.get<ModelsSection>(MODELS_SECTION) ?? {},
        initialConfig.get<string>(DEFAULT_MODEL_SECTION),
      );

    const bootstrap = this.root.accessor.get(IBootstrapService);
    const workspaceId = 'test-workspace';
    const agentTelemetry = this.root.accessor
      .get(ITelemetryService)
      .withContext({ agent_id: agentId, mode: 'agent' });
    const sessionScope = `${bootstrap.scope('sessions')}/${workspaceId}/${sessionId}`;
    this.session = this.root.createChild(LifecycleScope.Session, sessionId, {
      seeds: collectScopeSeed(
        [
          (reg) => {
            reg.defineInstance(ISessionContext, {
              _serviceBrand: undefined,
              sessionId,
              workspaceId,
              sessionDir: `${bootstrap.homeDir}/${sessionScope}`,
              metaScope: `${sessionScope}/session-meta`,
              cwd: this.cwd,
              scope: (subKey?: string): string =>
                subKey === undefined || subKey === '' ? sessionScope : `${sessionScope}/${subKey}`,
            });
            reg.definePartialInstance(ISessionManager, {
              onDidCreateSession: Event.None as Event<SessionCreatedEvent & IWaitUntil>,
              onWillCloseSession: Event.None as Event<SessionWillCloseEvent & IWaitUntil>,
            });
            reg.defineInstance(ISessionNotify, {
              _serviceBrand: undefined,
              ready: Promise.resolve(),
              enabled: notifyUserAvailable(this.root.accessor.get(IFlagService), bootstrap),
            });
            reg.defineInstance(ISessionSkillCatalogData, {
              _serviceBrand: undefined,
              ready: Promise.resolve(),
              catalog: new InMemorySkillCatalog(),
              onDidChange: Event.None as Event<string>,
            } satisfies ISessionSkillCatalogData);
            reg.defineInstance(ISessionAgentProfileCatalogSeed, {
              _serviceBrand: undefined,
              workspaceKey: workspaceId,
            } satisfies ISessionAgentProfileCatalogSeed);
            reg.defineInstance(ISessionInstructionsProvider, this.createInstructionsProvider());
            reg.defineInstance(ISessionMcpHandle, {
              _serviceBrand: undefined,
              ready: Promise.resolve(),
              connectionManager: new McpConnectionManager(),
              isBaselineServer: () => true,
            } satisfies ISessionMcpHandle);
            reg.defineInstance(ISessionProjectInfo, {
              _serviceBrand: undefined,
              ready: Promise.resolve(),
              additionalDirs: [],
              ISessionProjectInfo: {},
              onDidChange: Event.None as Event<void>,
            } satisfies ISessionProjectInfo);
            reg.defineInstance(ISessionWorkdir, {
              _serviceBrand: undefined,
              environmentId: 'local',
              cwd: this.cwd,
              fs: undefined as never,
            });
            reg.definePartialInstance(IProjectTrust, {
              get: async () => false,
            });
            reg.defineInstance(
              IProjectStateService,
              new WorkspaceStateService(this.root.accessor.get(IAppStateService)),
            );
            reg.defineDescriptor(
              ISessionWorkspaceContext,
              new SyncDescriptor(SessionWorkspaceContextService),
            );
          },
        ],
        this.serviceOverrides,
        'session',
      ),
    });
    reassertServiceOverrides(this.serviceOverrides, 'session', this.session.instantiation);
    const workspace = this.session.accessor.get(ISessionWorkspaceContext);

    const agentScopeContext = makeAgentScopeContext({
      agentId,
      agentScope: `${sessionScope}/agents/${agentId}`,
      generation: 1,
    });
    this.session.accessor.get(ISessionEventBus).activateAgent(agentScopeContext.agentContext);

    let adoptAgent: (() => void) | undefined;
    this.agent = this.session.createChild(LifecycleScope.Agent, agentId, {
      configureContainer: (container) => {
        const scopeContext = container.invokeFunction((accessor) =>
          accessor.get(IAgentScopeContext),
        );
        this.session.accessor.get(ISessionEventBus).activateAgent(scopeContext.agentContext);
        adoptAgent = () => {
          this.session.accessor.get(IAgentLifecycleService).adopt({
            id: agentId,
            kind: LifecycleScope.Agent,
            accessor: {
              get: (id) => container.invokeFunction((accessor) => accessor.get(id)),
            },
            dispose: () => {
              container.dispose();
            },
          });
        };
      },
      seeds: collectScopeSeed(
        [
          (reg) => {
            reg.defineInstance(IAgentEnvironmentBindingSeed, {
              _serviceBrand: undefined,
              binding: { environmentId: 'local' },
            });
            const harnessBinding = { environmentId: 'local' };
            reg.defineInstance<IAgentEnvironmentBindingService>(IAgentEnvironmentBindingService, {
              _serviceBrand: undefined,
              onDidChange: Event.None as IAgentEnvironmentBindingService['onDidChange'],
              get current() {
                return harnessBinding;
              },
              bind: (environmentId: string, cwd?: string) => ({ ...harnessBinding, environmentId, cwd }),
              rebindLocalWorkDir: ({ cwd }) => Promise.resolve({ environmentId: 'local', cwd }),
            });
            const environment = new LocalEnvironment(this.root.accessor.get(IHostEnvironment),
              this.root.accessor.get(IHostFileSystem),
              this.root.accessor.get(IHostProcessService),
            );
            reg.defineInstance<IAgentEnvironmentService>(IAgentEnvironmentService, {
              _serviceBrand: undefined,
              onDidChange: () => ({ dispose: () => {} }),
              isAvailable: (required = []) => required.every((capability) => environment.capabilities.has(capability)),
              inspect: () => environment,
              acquire: (required = []): EnvironmentLease => {
                const missing = required.filter((capability) => !environment.capabilities.has(capability));
                if (missing.length > 0) {
                  throw new Error(`test environment missing capabilities: ${missing.join(', ')}`);
                }
                return { environment, track: (resource) => resource, dispose: () => {} };
              },
              acquireWhenReady(required = []) { return Promise.resolve(this.acquire(required)); },
              workspaceRoots: () => ({
                workDir: this.session.accessor.get(ISessionContext).cwd,
                additionalDirs: this.session.accessor
                  .get(ISessionStateService)
                  .get(workspaceContextAdditionalDirsKey),
              }),
            });
            reg.defineDescriptor(IWireService, new SyncDescriptor(WireService));
            reg.defineDescriptor(IEventDispatcher, new SyncDescriptor(EventDispatcherService));
            reg.defineDescriptor(IAgentBlobService, new SyncDescriptor(AgentBlobServiceImpl));
            reg.defineDescriptor(IAgentProfileService, new SyncDescriptor(AgentProfileService));
            reg.defineDescriptor(
              IAgentExternalHooksService,
              new SyncDescriptor(AgentExternalHooksService),
            );
            reg.defineDescriptor(
              IAgentFullCompactionService,
              new SyncDescriptor(AgentFullCompactionService),
            );
            reg.defineDescriptor(
              IAgentPermissionRulesService,
              new SyncDescriptor(AgentPermissionRulesService),
            );
            reg.defineInstance(IProjectPermissionRulesService, {
              _serviceBrand: undefined,
              ready: Promise.resolve(),
              rules: [],
              appendRules: () => Promise.resolve(),
            });
            reg.defineDescriptor(IAgentPermissionGate, new SyncDescriptor(AgentPermissionGate));
            reg.defineDescriptor(IAgentTaskService, new SyncDescriptor(AgentTaskService));
            reg.defineDescriptor(IAgentUserToolService, new SyncDescriptor(AgentUserToolService));
            const agentStateService = new TestAgentStateService(
              this.session.accessor.get(ISessionStateService),
            );
            for (const key of BUILTIN_REPLAYABLE_STATE_KEYS) {
              agentStateService.contributeState(key);
            }
            reg.defineInstance(IAgentStateService, agentStateService);
            reg.defineInstance(IAgentScopeContext, agentScopeContext);
            reg.defineInstance(ITelemetryService, agentTelemetry);
          },
        ],
        this.serviceOverrides,
        'agent',
      ),
    });
    this.agentLifecycleScope = this.agent;
    const harnessAgentContext = this.agent.accessor.get(IAgentScopeContext).agentContext;
    this.session.accessor.get(ISessionEventBus).activateAgent(harnessAgentContext);
    adoptAgent!();
    this.installInteractionBridge();
    reassertServiceOverrides(this.serviceOverrides, 'agent', this.agent.instantiation);

    this.initializeRestorableServices();

    const eventBus = this.get(IEventBus);
    this.disposables.push(
      eventBus.subscribe((e) => {
        const { type, ...args } = e;
        this.recordRpc(type, args);
      }),
    );

    this.rpc = this.createPromiseAgentApi();

    if (this.testkitModel) {
      this.configure({
        provider: {
          type: 'openai',
          apiKey: options.model?.apiKey ?? 'test-key',
          baseUrl: options.model!.baseUrl,
          model: options.model?.model ?? 'testkit-model',
        },
        preserveProfile: options.autoConfigure === false,
      });
    } else if (options.autoConfigure !== false) {
      this.configure();
    }
  }

  get<T>(id: ServiceIdentifier<T>): T {
    if (id === undefined) {
      throw new Error('AgentTestContext.get called with undefined service id');
    }
    return this.agent.accessor.get(id);
  }

  get modelResolver(): IModelCatalog {
    return this.session.accessor.get(IModelCatalog);
  }

  get context(): IAgentContextMemoryService {
    return this.get(IAgentContextMemoryService);
  }

  get tokenCounting() {
    const service = this.get(ISessionTokenCountingService);
    const agent = this.agentContext;
    return {
      get strategy() {
        return service.strategy;
      },
      get: (start?: number, end?: number) => service.get(agent, start, end),
      measured: (
        input: readonly KosongMessage[],
        output: readonly KosongMessage[],
        usage: TokenUsage,
      ) => service.measured(agent, input, output, usage),
      latestMeasured: () => service.latestMeasured(agent),
      statusSize: () => service.statusSize(agent),
      requestSize: (request: Parameters<ISessionTokenCountingService['requestSize']>[0]) =>
        service.requestSize(request),
      estimateText: (text: string) => service.estimateText(text),
      estimateMessage: (message: KosongMessage) => service.estimateMessage(message),
      estimateMessages: (messages: readonly KosongMessage[]) => service.estimateMessages(messages),
      estimateTools: (tools: readonly KosongTool[]) => service.estimateTools(tools),
    };
  }

  get usage() {
    const service = this.get(ISessionUsageService);
    const agent = this.agentContext;
    return {
      record: (model: string, usage: TokenUsage, source?: AgentLLMRequestSource) =>
        service.record(agent, model, usage, source),
      status: () => service.status(agent),
      onDidRecord: service.onDidRecord,
    };
  }

  get agentContext(): AgentContext {
    return this.get(IAgentScopeContext).agentContext;
  }

  readModel<D extends AgentModelDefinition<any, any>, R>(
    definition: D,
    read: (model: AgentModelInstanceOf<D>) => R,
  ): R {
    return this.agentContext.space.use(definition, read);
  }

  get wire(): IWireService {
    return this.get(IWireService);
  }

  get dispatcher(): IEventDispatcher {
    return this.get(IEventDispatcher);
  }

  get agentState(): IAgentStateService {
    return this.get(IAgentStateService);
  }

  private persistedRestored: Promise<void> | undefined;

  async restorePersisted(startLoop = true): Promise<void> {
    this.persistedRestored ??= this.dispatcher.restore();
    await this.persistedRestored;
    if (startLoop) await this.get(IAgentLoopService).start();
  }

  private async restoreRecordsOnly(records: readonly WireRecord[]): Promise<void> {
    const scopeContext = this.get(IAgentScopeContext);
    const log = this.get(IAppendLogStore);
    if (log instanceof PersistenceAppendLogStore) log.recordRestore(records);
    await log.rewrite(scopeContext.scope(), AGENT_WIRE_RECORD_KEY, records);
    this.persistedRestored = this.dispatcher.restore();
    await this.persistedRestored;
  }

  private async dispatchRecordsOnly(records: readonly WireRecord[]): Promise<void> {
    for (const record of records) {
      const cls = EVENT2_REGISTRY.get(record.type);
      if (cls === undefined) {
        throw new Error(`Unknown wire record type in test harness: ${record.type}`);
      }
      let eventRecord = record;
      if (cls.agentDomain && record['agentId'] === undefined) {
        eventRecord = { ...record, agentId: this.get(IAgentScopeContext).agentId };
      }
      const event = event2FromRecord(cls, eventRecord);
      if (event === undefined) {
        throw new Error(`Malformed wire record in test harness: ${record.type}`);
      }
      await this.dispatcher.dispatch(event);
    }
    await this.dispatcher.flush();
  }

  private async closeWire(): Promise<void> {
    if (this.session.accessor.get(IAgentLifecycleService).get(this.agent.id) === undefined) return;
    await this.wire.flush();
  }

  private installInteractionBridge(): void {
    const sessionId = this.session.id;
    const bridged = new Map<string, 'requestApproval' | 'requestQuestion' | 'toolCall'>();
    this.disposables.push(
      toDisposable(
        interactions.onDidChangePending(() => {
          for (const pending of interactions.findAll({
            resolved: false,
            tags: { [INTERACTION_TAG_SESSION_ID]: sessionId },
          })) {
            if (bridged.has(pending.id)) continue;
            bridged.set(pending.id, interactionRpcMethod(pending.kind));
            this.bridgeInteraction(pending);
          }
        }),
      ),
      toDisposable(
        interactions.onDidResolve(({ id, response }) => {
          const method = bridged.get(id);
          if (method === undefined) return;
          bridged.delete(id);
          this.resolvePendingRpc(method, id, response);
        }),
      ),
    );
  }

  private bridgeInteraction(interaction: Interaction): void {
    switch (interaction.kind) {
      case 'approval': {
        const {
          sessionId: _sessionId,
          agentId: _agentId,
          ...payload
        } = interaction.payload as ApprovalRequest;
        const response = this.createRpcPromise<ApprovalResponse>();
        void response.then((result) => {
          interactions.respond(interaction.id, result);
        });
        this.recordRpc('requestApproval', payload, response);
        return;
      }
      case 'question': {
        const response = this.createRpcPromise<QuestionResult>();
        void response.then((result) => {
          interactions.respond(interaction.id, result);
        });
        this.recordRpc('requestQuestion', interaction.payload as QuestionRequest, response);
        return;
      }
      case 'user_tool': {
        const payload = interaction.payload as UserToolInteractionPayload;
        const response = this.createRpcPromise<ExecutableToolResult>();
        void response.then(
          (result) => {
            interactions.respond(interaction.id, result);
          },
          () => {
            interactions.respond(interaction.id, { cancelled: true });
          },
        );
        this.recordRpc(
          'toolCall',
          {
            turnId: payload.turnId,
            toolCallId: payload.toolCallId,
            args: payload.args,
          },
          response,
        );
        return;
      }
    }
  }

  private initializeRestorableServices(): void {
    const context = this.get(IAgentContextMemoryService);
    const tokenCounting = this.tokenCounting;
    const usage = this.usage;
    const permissionMode = this.get(IAgentPermissionModeService);
    const permissionRules = this.get(IAgentPermissionRulesService);
    const cron = this.get(IAgentCronService);
    const plan = this.get(IAgentPlanService);
    void this.get(IAgentToolActivationService).activate();
    this.get(IAgentToolDedupeService);
    this.get(IAgentExternalHooksService);
    const tasks = this.get(IAgentTaskService);
    const permission = this.get(IAgentPermissionGate);
    const swarm = this.get(IAgentSwarmService);

    context.get();
    void swarm.isActive;
    tokenCounting.get();
    usage.status();
    tasks.list(false);
    permission.data();
    void permissionMode.mode;
    void permissionRules.rules;
    cron.list();
    void plan.status();

    this.get(IAgentUserToolService);
    this.get(IAgentFullCompactionService);
    this.get(IAgentProfileService);
    const agentState = this.get(IAgentStateService);
    const expected = new Set(BUILTIN_REPLAYABLE_STATE_KEYS.map((key) => key.name));
    const contributed = new Set(agentState.replayableKeys().map((key) => key.name));
    const missing = [...expected].filter((name) => !contributed.has(name));
    const unexpected = [...contributed].filter((name) => !expected.has(name));
    if (missing.length > 0 || unexpected.length > 0) {
      throw new Error(
        `test harness replayable state drift: missing=[${missing.join(', ')}] unexpected=[${unexpected.join(', ')}]`,
      );
    }
  }

  configure({
    tools = [],
    provider = MOCK_PROVIDER,
    modelCapabilities,
    preserveProfile = false,
  }: ConfigureOptions = {}): void {
    this.configureRuntimeModel(provider, modelCapabilities, preserveProfile);
    if (preserveProfile) {
      this.snapshots.drain();
      return;
    }
    const profile = this.get(IAgentProfileService);
    profile.update({
      modelAlias: provider.model,
      systemPrompt: DEFAULT_TEST_SYSTEM_PROMPT,
      thinkingLevel: 'off',
      environmentDisclosure: mutedDateChangeEnvironment(),
    });

    if (tools.length > 0) {
      profile.update({ activeToolNames: [...tools] });
    }

    this.snapshots.drain();
  }

  configureRuntimeModel(
    provider: TestProviderConfig,
    modelCapabilities?: ModelCapability | undefined,
    preserveProfile = false,
  ): void {
    this.kimiConfig = configWithProvider(this.kimiConfig, provider, modelCapabilities);
    (this.get(IModelCatalog) as ModelCatalog).notifyConfigChanged();
    if (preserveProfile) return;
    const profile = this.get(IAgentProfileService);
    profile.update({ modelAlias: provider.model });
  }

  notifyModelConfigChanged(): void {
    (this.get(IModelCatalog) as ModelCatalog).notifyConfigChanged();
  }

  contextData(): { readonly history: readonly ContextMessage[]; readonly tokenCount: number } {
    const context = this.get(IAgentContextMemoryService);
    const tokenCounting = this.tokenCounting;
    return {
      history: context.get(),
      tokenCount: tokenCounting.get().measured,
    };
  }

  project(messages?: readonly ContextMessage[]) {
    const context = this.get(IAgentContextMemoryService);
    const projector = this.get(IAgentContextProjectorService);
    return projector.project(messages ?? context.get());
  }

  toolsData(): Array<
    ReturnType<IAgentToolRegistryService['list']>[number] & { readonly active: boolean }
  > {
    const toolPolicy = this.get(IAgentToolPolicyService);
    const toolRegistry = this.get(IAgentToolRegistryService);
    return toolRegistry.list().map((tool) => ({
      ...tool,
      active: toolPolicy.isToolActive(tool.name, tool.source),
    }));
  }

  appendUserMessage(content: readonly ContentPart[]): void {
    this.appendMessage({
      role: 'user',
      content: [...content],
      toolCalls: [],
      origin: { kind: 'user' },
    });
  }

  appendUserTurn(text: string): void {
    void this.dispatcher.dispatch(
      new TurnPrompt({
        agentId: 'main',
        input: [{ type: 'text', text }],
        origin: { kind: 'user' },
      }),
    );
    this.appendMessage({
      role: 'user',
      content: [{ type: 'text', text }],
      toolCalls: [],
      origin: { kind: 'user' },
    });
  }

  appendSystemReminder(
    content: string,
    origin: ContextMessage['origin'] = { kind: 'injection', variant: 'system-reminder' },
  ): void {
    this.appendMessage({
      role: 'user',
      content: [{ type: 'text', text: `<system-reminder>\n${content.trim()}\n</system-reminder>` }],
      toolCalls: [],
      origin,
    });
  }

  appendLocalCommandStdout(content: string): void {
    this.appendMessage({
      role: 'user',
      content: [
        {
          type: 'text',
          text: `<local-command-stdout>\n${content.trim()}\n</local-command-stdout>`,
        },
      ],
      toolCalls: [],
      origin: { kind: 'injection', variant: 'local-command-stdout' },
    });
  }

  clearContext(): void {
    drainPrompts(this.get(IAgentLoopService));
    this.get(IAgentContextMemoryService).clear();
  }

  async undoHistory(count: number): Promise<number> {
    return this.get(IAgentConversationUndoService).undo(count);
  }

  newEvents(): EventSnapshot {
    return this.snapshots.drain();
  }

  untilTurnEnd(): Promise<EventSnapshot> {
    return this.snapshots.until('turn.ended');
  }

  async persistedWireRecords(): Promise<WireRecord[]> {
    await this.drainWirePersistence();
    return this.persistedRecords();
  }

  untilApprovalRequest(): Promise<EventSnapshot> {
    return this.snapshots.until('requestApproval');
  }

  async takeApprovalRequest(): Promise<{
    events: EventSnapshot;
    respond(response: ApprovalResponse): void;
  }> {
    const approval = await this.snapshots.take<ApprovalResponse>('requestApproval');
    return {
      events: approval.events,
      respond: approval.respond,
    };
  }

  async untilApproval(approved: boolean): Promise<EventSnapshot> {
    const { event, events } = await this.takeUntilRpc('requestApproval');
    this.resolveRpcRequest(event, {
      decision: approved ? 'approved' : 'rejected',
      selectedLabel: approved ? 'approve' : 'reject',
    } satisfies ApprovalResponse);
    return events;
  }

  untilQuestionRequest(): Promise<EventSnapshot> {
    return this.snapshots.until('requestQuestion');
  }

  async untilQuestion(result: QuestionResult): Promise<EventSnapshot> {
    const { event, events } = await this.takeUntilRpc('requestQuestion');
    this.resolveRpcRequest(event, result);
    return events;
  }

  async untilToolCall(result: TestToolResult): Promise<EventSnapshot> {
    const { event, events } = await this.takeUntilRpc('toolCall');
    this.resolveRpcRequest(event, result);
    return events;
  }

  async dispatch(event: WireRecord): Promise<void> {
    this.suppressWireSnapshot = true;
    try {
      await this.dispatchRecordsOnly([event]);
    } finally {
      this.suppressWireSnapshot = false;
    }
  }

  async restore(records: readonly WireRecord[]): Promise<void> {
    this.suppressWireSnapshot = true;
    try {
      await this.restoreRecordsOnly(records);
    } finally {
      this.suppressWireSnapshot = false;
    }
  }

  once(type: string): Promise<void> {
    return this.snapshots.once(type);
  }

  onceAny(types: readonly string[]): Promise<string> {
    return this.snapshots.onceAny(types);
  }

  appendExchange(_step: number, userText: string, assistantText: string, tokenTotal: number): void {
    this.appendUserText(userText);
    this.appendAssistantMessage({
      role: 'assistant',
      content: [{ type: 'text', text: assistantText }],
      toolCalls: [],
    });
    this.coverUsage(tokenTotal);
  }

  appendTurnExchange(userText: string, assistantText: string, tokenTotal?: number): void {
    this.appendUserTurn(userText);
    this.appendAssistantMessage({
      role: 'assistant',
      content: [{ type: 'text', text: assistantText }],
      toolCalls: [],
    });
    this.coverUsage(tokenTotal);
  }

  appendAssistantText(step: number, text: string): void {
    this.appendAssistantTextWithUsage(step, text);
  }

  appendAssistantTextWithUsage(step: number, text: string, tokenTotal?: number): void {
    this.appendUserText(`user before step ${String(step)}`);
    this.appendAssistantMessage({
      role: 'assistant',
      content: [{ type: 'text', text }],
      toolCalls: [],
    });
    this.coverUsage(tokenTotal);
  }

  appendAssistantTurn(_step: number, text: string): void {
    this.appendAssistantMessage({
      role: 'assistant',
      content: [{ type: 'text', text }],
      toolCalls: [],
    });
  }

  appendToolExchange(): void {
    this.appendUserText('lookup something');
    this.appendAssistantMessage({
      role: 'assistant',
      content: [{ type: 'text', text: 'I will call Lookup.' }],
      toolCalls: [toolCall('call_lookup', 'Lookup', { query: 'moon' })],
    });
    this.appendToolResult('call_lookup', 'lookup result');
  }

  appendUnresolvedToolExchange(resolvedToolResults: 0 | 1): void {
    this.appendUserText('run unresolved tools');
    this.appendAssistantMessage({
      role: 'assistant',
      content: [],
      toolCalls: [
        toolCall('call_unresolved_one', 'LookupOne', {}),
        toolCall('call_unresolved_two', 'LookupTwo', {}),
      ],
    });
    if (resolvedToolResults === 1) {
      this.appendToolResult('call_unresolved_one', 'one result');
    }
  }

  appendRichToolExchange(): void {
    this.appendMessage({
      role: 'user',
      content: [
        { type: 'text', text: 'inspect this image' },
        { type: 'image_url', imageUrl: { url: 'ms://image-1', id: 'image-1' } },
      ],
      toolCalls: [],
      origin: { kind: 'user' },
    });
    this.appendAssistantMessage({
      role: 'assistant',
      content: [
        { type: 'think', think: 'checking metadata' },
        { type: 'text', text: 'I will call Lookup.' },
      ],
      toolCalls: [toolCall('call_lookup', 'Lookup', { query: 'moon', limit: 2 })],
    });
    this.coverUsage(60);
    this.appendToolResult('call_lookup', [
      { type: 'text', text: 'lookup result' },
      { type: 'video_url', videoUrl: { url: 'ms://video-1', id: 'video-1' } },
    ]);
  }

  appendContextPartiallyResolvedParallelToolExchange(): void {
    this.appendUserText('run both tools');
    this.appendAssistantMessage({
      role: 'assistant',
      content: [],
      toolCalls: [
        toolCall('call_open_one', 'LookupOne', {}),
        toolCall('call_open_two', 'LookupTwo', {}),
      ],
    });
    this.appendToolResult('call_open_one', 'one result');
  }

  appendPartiallyResolvedParallelToolExchange(): void {
    this.appendUserText('run both tools');
    this.appendAssistantMessage({
      role: 'assistant',
      content: [],
      toolCalls: [
        toolCall('call_open_one', 'LookupOne', { query: 'one' }),
        toolCall('call_open_two', 'LookupTwo', { query: 'two' }),
      ],
    });
    this.appendToolResult('call_open_one', 'one result');
  }

  compactHistory(): Array<{ readonly role: string; readonly text: string }> {
    const context = this.get(IAgentContextMemoryService);
    return context.get().map((message) => ({
      role: message.role,
      text: message.content.map((part) => (part.type === 'text' ? part.text : '')).join(''),
    }));
  }

  async expectResumeMatches(): Promise<void> {
    await this.waitForSessionMetadata();
    await this.drainWirePersistence();
    const configSnapshot = structuredClone(this.get(IConfigService).getAll() as KimiConfig);
    let wireHistory = await this.wireHistory();
    let resumedThroughRecord = wireHistory.length;
    const resumed = createTestAgent(
      { autoConfigure: false, cwd: this.cwd },
      ...this.serviceOverrides,
      configServices(() => configSnapshot),
      llmGenerateServices(failOnResumeRequester),
      wireRecordPersistenceServices(new InMemoryWireRecordPersistence(withMetadata(wireHistory))),
    );

    try {
      await resumed.restorePersisted(false);
      await resumed.waitForSessionMetadata();
      for (let i = 0; i < 5; i += 1) {
        await this.drainWirePersistence();
        wireHistory = await this.wireHistory();
        if (wireHistory.length === resumedThroughRecord) break;
        const nextRecords = wireHistory.slice(resumedThroughRecord);
        resumedThroughRecord = wireHistory.length;
        await resumed.dispatchRecordsOnly(nextRecords);
      }

      expect(resumeStateSnapshot(resumed)).toEqual(resumeStateSnapshot(this));
    } finally {
      await resumed.waitForSessionMetadata();
      await resumed.dispose();
    }
  }

  private async waitForSessionMetadata(): Promise<void> {
    await this.session.accessor.get(ISessionMetadata).ready;
  }

  private async drainWirePersistence(): Promise<void> {
    const wire = this.get(IWireService);
    let lastRecordCount = -1;
    for (let i = 0; i < 25; i += 1) {
      for (let j = 0; j < 5; j += 1) {
        await Promise.resolve();
      }
      await new Promise<void>((resolve) => setImmediate(resolve));
      await wire.flush();
      const persistedRecords = await this.persistedRecords();
      if (
        persistedRecords.length === lastRecordCount &&
        pendingTaskNotificationKeys(persistedRecords).length === 0
      ) {
        return;
      }
      lastRecordCount = persistedRecords.length;
    }
  }

  private async persistedRecords(): Promise<WireRecord[]> {
    const log = this.get(IAppendLogStore);
    if (log instanceof PersistenceAppendLogStore) return log.snapshot();
    const scope = this.get(IAgentScopeContext).scope();
    const records: WireRecord[] = [];
    for await (const record of log.read<WireRecord>(scope, AGENT_WIRE_RECORD_KEY)) {
      records.push(cloneRecord(record));
    }
    return records;
  }

  private async wireHistory(): Promise<WireRecord[]> {
    const log = this.get(IAppendLogStore);
    return log instanceof PersistenceAppendLogStore
      ? log.historySnapshot()
      : this.persistedRecords();
  }

  async close(_reason = 'Agent runtime test closed'): Promise<void> {
    if (this.closed) return;
    this.closed = true;
    for (const disposable of this.disposables.splice(0)) {
      disposable.dispose();
    }
    await this.closeWire();
    this.root.dispose();
    await Promise.all([
      this.agent.instantiation.disposeAsync(),
      this.session.instantiation.disposeAsync(),
      this.root.instantiation.disposeAsync(),
    ]);
    await drainSessionMetadataWrites();
  }

  async dispose(): Promise<void> {
    await this.close();
  }

  private takeUntilRpc(method: string): Promise<{
    event: RecordedEventEntry;
    events: EventSnapshot;
  }> {
    return this.snapshots.take(method);
  }

  private recordWire(event: WireRecord): WireSnapshotEntry {
    const entry = this.snapshots.recordWire(event);
    this.emitter.emit(entry.event, entry);
    this.emitter.emit('event', entry);
    return entry;
  }

  private recordRpc(
    method: string,
    args: unknown,
    response?: RpcPromise<unknown>,
  ): RecordedEventEntry {
    const entry = this.snapshots.recordEmit(method, args, response);
    this.emitter.emit(method, entry);
    this.emitter.emit('event', entry);
    return entry;
  }

  private createRpcPromise<T>(signal?: AbortSignal): RpcPromise<T> {
    const promise = createControlledPromise<T>() as RpcPromise<T>;
    const abort = () => {
      const error = new Error('Aborted');
      error.name = 'AbortError';
      promise.reject(error);
    };
    if (signal?.aborted) {
      abort();
    } else {
      signal?.addEventListener('abort', abort, { once: true });
    }
    return promise;
  }

  private resolveRpcRequest(event: RecordedEventEntry, result: unknown): void {
    this.snapshots.respond(event, result);
  }

  private resolvePendingRpc(method: string, id: string, result: unknown): void {
    this.snapshots.respondPending(method, id, result);
  }

  private createInstructionsProvider(): ISessionInstructionsProvider {
    const fs = this.root.accessor.get(IHostFileSystem);
    const env = this.root.accessor.get(IHostEnvironment);
    const bootstrapService = this.root.accessor.get(IBootstrapService);
    const cwd = this.cwd;
    let current: LoadedAgentsMd = { content: '', warning: undefined, paths: [], files: new Map() };
    return {
      _serviceBrand: undefined,
      get ready(): Promise<void> {
        return loadAgentsMdForRoots({ fs, homeDir: env.homeDir }, bootstrapService.homeDir, [
          cwd,
        ]).then((result) => {
          current = result;
        });
      },
      get agentsMd() {
        return current.content;
      },
      get agentsMdWarning() {
        return current.warning;
      },
      get agentsMdPaths() {
        return current.paths;
      },
      onDidChange: Event.None as ISessionInstructionsProvider['onDidChange'],
    };
  }

  private captureRecord(event: WireRecord): void {
    const cloned = cloneRecord(event);
    if (this.suppressWireSnapshot) return;

    this.recordWire(cloned);
  }

  private createPromiseAgentApi(): PromiseAgentAPI {
    const adapters = this.createRpcPassthroughAdapters();
    return new Proxy(adapters, {
      get(proxyTarget, property, receiver) {
        const value = Reflect.get(proxyTarget, property, receiver) as unknown;
        if (typeof value !== 'function') return value;
        return (payload: unknown) => {
          try {
            return Promise.resolve(value(payload));
          } catch (error) {
            return Promise.reject(error);
          }
        };
      },
    }) as unknown as PromiseAgentAPI;
  }

  private createRpcPassthroughAdapters(): AgentRpcPassthroughAPI {
    return {
      prompt: (payload) => submitPromptFacade(this, payload),
      promptWithSkills: (payload) => this.get(IAgentSkillService).promptWithSkills(payload),
      steer: (payload) => submitSteerPromptFacade(this, payload),
      cancel: (payload) =>
        this.get(IAgentLoopService).cancel(
          payload.turnId === undefined ? undefined : { turnId: payload.turnId },
        ),
      undoHistory: (payload) => this.get(IAgentConversationUndoService).undo(payload.count),
      setPermission: (payload) =>
        this.get(IAgentPermissionModeService).setModeAndBroadcast(payload.mode),
      cancelCompaction: () => this.get(IAgentFullCompactionService).cancel(),
      activateSkill: (payload) => this.get(IAgentSkillService).activate(payload),
      activatePluginCommand: (payload) => this.get(IAgentPluginCommandService).activate(payload),
      listCommands: () => this.get(IAgentCommandService).list(),
      runCommand: (payload) => this.get(IAgentCommandService).run(payload.name, payload.args),
      getContext: () => ({
        history: this.get(IAgentContextMemoryService).get(),
        tokenCount: this.tokenCounting.statusSize(),
      }),
      getTools: () => this.toolsData(),
      runShellCommand: (payload) => this.get(IAgentShellCommandService).run(payload),
      cancelShellCommand: (payload) =>
        this.get(IAgentShellCommandService).cancel(payload.commandId),
      setThinking: (payload) => this.get(IAgentProfileService).setThinking(payload.level),
      setModel: (payload) => this.get(IAgentProfileService).setModel(payload.model),
      getModel: () => this.get(IAgentProfileService).getModel(),
      enterPlan: () => this.get(IAgentPlanService).enter(),
      cancelPlan: (payload) => this.get(IAgentPlanService).cancel(payload.id),
      clearPlan: () => this.get(IAgentPlanService).clear(),
      enterSwarm: (payload) => this.get(IAgentSwarmService).enter(payload.trigger),
      exitSwarm: () => this.get(IAgentSwarmService).exit(),
      getSwarmMode: () => this.get(IAgentSwarmService).isActive,
      startBtw: () => this.get(ISessionBtwService).start(),
      beginCompaction: (payload) =>
        this.get(IAgentFullCompactionService).begin({
          source: 'manual',
          instruction: payload.instruction,
        }),
      registerTool: (payload) => this.get(IAgentUserToolService).register(payload),
      unregisterTool: (payload) => this.get(IAgentUserToolService).unregister(payload.name),
      setActiveTools: (payload) =>
        this.get(IAgentProfileService).update({ activeToolNames: payload.names }),
      stopTask: (payload) => {
        const tasks = this.get(IAgentTaskService);
        if (payload.reason === undefined) {
          void tasks.stopByUser(payload.taskId);
          return;
        }
        void tasks.stop(payload.taskId, payload.reason);
      },
      detachTask: (payload) => this.get(IAgentTaskService).detach(payload.taskId),
      clearContext: () => {
        drainPrompts(this.get(IAgentLoopService));
        this.get(IAgentContextMemoryService).clear();
      },
      createGoal: (payload) => this.get(IAgentGoalService).createGoal(payload),
      getGoal: () => this.get(IAgentGoalService).getGoal(),
      pauseGoal: () => this.get(IAgentGoalService).pauseGoal(),
      resumeGoal: () => this.get(IAgentGoalService).resumeGoal(),
      cancelGoal: () => this.get(IAgentGoalService).cancelGoal(),
      getTaskOutput: (payload) =>
        this.get(IAgentTaskService).readOutput(payload.taskId, payload.tail),
      getConfig: () => this.get(IAgentProfileService).data(),
      getPermission: () => this.get(IAgentPermissionGate).data(),
      getPlan: () => this.get(IAgentPlanService).status(),
      getUsage: () => this.usage.status(),
      getTasks: (payload) =>
        this.get(IAgentTaskService).list(payload.activeOnly ?? false, payload.limit),
    };
  }

  private appendUserText(text: string): void {
    this.appendMessage({
      role: 'user',
      content: [{ type: 'text', text }],
      toolCalls: [],
      origin: { kind: 'user' },
    });
  }

  private appendAssistantMessage(message: ContextMessage): void {
    this.appendMessage(message);
  }

  private appendToolResult(toolCallId: string, output: ToolOutput, isError?: boolean): void {
    this.appendMessage({
      role: 'tool',
      content: contentPartsFromToolOutput(output),
      toolCalls: [],
      toolCallId,
      isError,
    });
  }

  private appendMessage(...messages: ContextMessage[]): void {
    if (messages.length === 0) return;
    const context = this.get(IAgentContextMemoryService);
    context.append(...messages);
  }

  private coverUsage(tokenTotal: number | undefined): void {
    if (tokenTotal === undefined) return;
    const usage = {
      inputOther: tokenTotal - 1,
      output: 1,
      inputCacheRead: 0,
      inputCacheCreation: 0,
    };
    const context = this.get(IAgentContextMemoryService);
    const tokenCounting = this.tokenCounting;
    tokenCounting.measured(context.get(), [], usage);
    const profile = this.get(IAgentProfileService);
    void this.usage.record(profile.data().modelAlias ?? 'mock-model', usage, {
      type: 'turn',
      turnId: context.get().length,
    });
  }
}

function createWorkspaceContextStub(
  initialWorkDir: string,
  initialAdditionalDirs: readonly string[],
): ISessionWorkspaceContext {
  const workDir = resolve(initialWorkDir);
  const additionalDirs = initialAdditionalDirs.map((dir) => resolve(dir));
  const isWithin = (absPath: string): boolean => {
    const target = resolve(absPath);
    if (target === workDir) return true;
    const rel = relative(workDir, target);
    if (rel !== '' && !rel.startsWith('..') && !isAbsolute(rel)) return true;
    return additionalDirs.some((dir) => {
      const r = relative(dir, target);
      return r === '' || (!r.startsWith('..') && !isAbsolute(r));
    });
  };
  return {
    _serviceBrand: undefined,
    workDir,
    additionalDirs,
    setWorkDir: () => {},
    resolve: (path) => (isAbsolute(path) ? resolve(path) : resolve(workDir, path)),
    isWithin,
    assertAllowed: (absPath: string, op: PathAccessOperation) => {
      const target = isAbsolute(absPath) ? resolve(absPath) : resolve(workDir, absPath);
      if (!isWithin(target)) {
        throw new Error(`Path outside workspace (${op}): ${target}`);
      }
      return target;
    },
  };
}

function createPermissionModeService(initialMode: PermissionMode): IAgentPermissionModeService {
  let mode = initialMode;
  const service: IAgentPermissionModeService = {
    _serviceBrand: undefined,
    get mode() {
      return mode;
    },
    setMode: (nextMode) => {
      mode = nextMode;
    },
    setModeAndBroadcast: (nextMode) => {
      service.setMode(nextMode);
    },
    onDidChangeMode: Event.None as IAgentPermissionModeService['onDidChangeMode'],
  };
  return service;
}

function createPermissionRulesStub(
  initialRules: readonly PermissionRule[],
): IAgentPermissionRulesService {
  let rules = [...initialRules];
  return {
    _serviceBrand: undefined,
    get rules() {
      return rules;
    },
    get sessionApprovalRulePatterns() {
      return [];
    },
    addRules: (nextRules) => {
      rules = [...rules, ...nextRules];
      return Promise.resolve();
    },
    recordApprovalResult: () => {},
  };
}

const failOnResumeRequester: LlmRequester = {
  generate: () => Promise.reject(new Error('Resume replay unexpectedly called the LLM')),
};

function resumeStateSnapshot(ctx: AgentTestContext): ResumeStateSnapshot {
  const usage = ctx.usage;
  const permission = ctx.get(IAgentPermissionGate);
  const { currentTurn: _currentTurn, ...usageStatus } = usage.status();
  const { rules: _rules, ...permissionData } = permission.data();
  return {
    config: configStateSnapshot(ctx),
    context: resumeContextSnapshot(ctx),
    checkpointedModels: Object.fromEntries(
      ctx
        .get(IAgentStateService)
        .replayableKeys()
        .filter((key) => key.replayable.undoable !== undefined)
        .map((key) => [key.name, ctx.get(IAgentStateService).get(key)]),
    ),
    todos: ctx.get(IAgentTodoService).get(),
    permission: permissionData,
    usage: usageStatus,
  };
}

function stripUndefinedFields<T extends object>(value: T): T {
  return Object.fromEntries(
    Object.entries(value).filter(([, nested]) => nested !== undefined),
  ) as T;
}

function resumeContextSnapshot(ctx: AgentTestContext) {
  const context = ctx.contextData();
  return {
    history: context.history
      .filter((message) => !isSystemReminderMessage(message))
      .map(stripMessageId),
  };
}

function stripMessageId(message: ContextMessage): ContextMessage {
  if (message.id === undefined) return message;
  const { id: _id, ...rest } = message;
  return rest as ContextMessage;
}

function isSystemReminderMessage(message: ContextMessage): boolean {
  if (message.role !== 'user') return false;
  if (message.origin?.kind === 'compaction_summary') return false;
  const text = message.content
    .map((part) => (part.type === 'text' ? part.text : ''))
    .join('')
    .trimStart();
  return text.startsWith('<system-reminder>');
}

function pendingTaskNotificationKeys(records: readonly WireRecord[]): readonly string[] {
  const terminal = new Set<string>();
  const delivered = new Set<string>();
  for (const record of records) {
    if (record.type === 'task.terminated') {
      const info = record['info'];
      if (
        isTaskInfoLike(info) &&
        info.detached !== false &&
        info.terminalNotificationSuppressed !== true
      ) {
        terminal.add(taskNotificationKey(info.taskId, info.status));
      }
      continue;
    }
    for (const message of contextMessagesFromRecord(record)) {
      const origin = message.origin;
      if (isTaskOriginLike(origin)) {
        delivered.add(`${origin.taskId}\0${origin.status}\0${origin.notificationId}`);
      }
    }
  }
  return [...terminal].filter((key) => !delivered.has(key));
}

function contextMessagesFromRecord(record: WireRecord): readonly ContextMessage[] {
  if (record.type === 'context.append_message') {
    const message = record['message'];
    return isContextMessageLike(message) ? [message] : [];
  }
  return [];
}

function isContextMessageLike(value: unknown): value is ContextMessage {
  return typeof value === 'object' && value !== null && 'role' in value;
}

function isTaskInfoLike(value: unknown): value is {
  readonly taskId: string;
  readonly status: string;
  readonly detached?: boolean;
  readonly terminalNotificationSuppressed?: boolean;
} {
  if (typeof value !== 'object' || value === null) return false;
  const info = value as Record<string, unknown>;
  return typeof info['taskId'] === 'string' && typeof info['status'] === 'string';
}

function isTaskOriginLike(value: unknown): value is {
  readonly taskId: string;
  readonly status: string;
  readonly notificationId: string;
} {
  if (typeof value !== 'object' || value === null) return false;
  const origin = value as Record<string, unknown>;
  return (
    origin['kind'] === 'task' &&
    typeof origin['taskId'] === 'string' &&
    typeof origin['status'] === 'string' &&
    typeof origin['notificationId'] === 'string'
  );
}

function taskNotificationKey(taskId: string, status: string): string {
  return `${taskId}\0${status}\0task:${taskId}:${status}`;
}

function configStateSnapshot(ctx: AgentTestContext): ResumeStateSnapshot['config'] {
  const profile = ctx.get(IAgentProfileService);
  const data = profile.data();
  let model: Model | undefined;
  try {
    model = data.modelAlias === undefined ? undefined : ctx.get(IModelCatalog).get(data.modelAlias);
  } catch {
    model = undefined;
  }
  const providerConfig =
    model === undefined ? undefined : ctx.get(IProviderService).get(model.providerName);
  return {
    cwd: ctx.get(ISessionContext).cwd,
    activeToolNames: data.activeToolNames,
    provider: providerConfig,
    profileName: data.profileName,
    thinkingLevel: data.thinkingLevel,
    systemPrompt: data.systemPrompt,
  };
}

function emptyConfig(): KimiConfig {
  return configWithProvider({ providers: {} }, MOCK_PROVIDER, undefined);
}

function applyTestAgentOptionsToConfig(config: KimiConfig, options: TestAgentOptions): KimiConfig {
  const initialConfig = options.initialConfig ?? {};
  return {
    ...config,
    ...initialConfig,
    providers: {
      ...config.providers,
      ...initialConfig.providers,
    },
    models: {
      ...config.models,
      ...initialConfig.models,
    },
  };
}

function configService(readConfig: () => KimiConfig): IConfigService {
  const effectiveConfig = () => configWithEnvOverrides(readConfig());
  const memory = new Map<string, unknown>();
  const sectionEmitter = new Emitter<{
    readonly domain: string;
    readonly source: 'set';
    readonly value: unknown;
    readonly previousValue: unknown;
  }>();
  const contribution = (domain: string) =>
    getConfigSectionContributions().find((section) => section.domain === domain);
  const valueFor = (domain: string): unknown => {
    const base = memory.has(domain)
      ? memory.get(domain)
      : ((effectiveConfig() as Record<string, unknown>)[domain] ??
        contribution(domain)?.options.defaultValue);
    const env = contribution(domain)?.options.env;
    if (env === undefined) return base;
    return applySectionEnv(base, env, (name) => process.env[name]);
  };
  const replace = (domain: string, value: unknown): Promise<void> => {
    const previousValue = valueFor(domain);
    memory.set(domain, value);
    sectionEmitter.fire({ domain, source: 'set', value, previousValue });
    return Promise.resolve();
  };
  return {
    _serviceBrand: undefined,
    ready: Promise.resolve(),
    onDidChangeConfiguration: () => ({ dispose: () => {} }),
    onDidSectionChange: sectionEmitter.event,
    get: <T>(domain: string) => valueFor(domain) as T,
    assertValid: () => {},
    inspect: (domain: string) => {
      const value = (effectiveConfig() as Record<string, unknown>)[domain];
      return {
        value,
        defaultValue: undefined,
        userValue: undefined,
        memoryValue: value,
      };
    },
    getAll: () => effectiveConfig() as never,
    set: (domain: string, patch: unknown) => {
      const current = valueFor(domain);
      const value =
        typeof current === 'object' &&
        current !== null &&
        typeof patch === 'object' &&
        patch !== null
          ? { ...current, ...patch }
          : patch;
      return replace(domain, value);
    },
    replace,
    reload: () => Promise.resolve(),
    diagnostics: () => [],
  } as unknown as IConfigService;
}

function configWithEnvOverrides(config: KimiConfig): KimiConfig {
  const maxCompletionTokens =
    parseEnvCompletionTokens(process.env['KIMI_MODEL_MAX_COMPLETION_TOKENS']) ??
    parseEnvCompletionTokens(process.env['KIMI_MODEL_MAX_TOKENS']);
  const temperature = parseEnvFloat(process.env['KIMI_MODEL_TEMPERATURE']);
  const topP = parseEnvFloat(process.env['KIMI_MODEL_TOP_P']);
  const forcedEffort = process.env['KIMI_MODEL_THINKING_EFFORT']?.trim();
  const thinkingKeep = process.env['KIMI_MODEL_THINKING_KEEP']?.trim();
  const cron = cronEnvOverrides(asMutableRecord(config['cron']));
  if (
    maxCompletionTokens === undefined &&
    temperature === undefined &&
    topP === undefined &&
    (forcedEffort === undefined || forcedEffort.length === 0) &&
    (thinkingKeep === undefined || thinkingKeep.length === 0) &&
    cron === undefined
  ) {
    return config;
  }
  const modelOverrides = asMutableRecord(config['modelOverrides']);
  const thinking = asMutableRecord(config['thinking']);
  if (temperature !== undefined) modelOverrides['temperature'] = temperature;
  if (topP !== undefined) modelOverrides['topP'] = topP;
  if (thinkingKeep !== undefined && thinkingKeep.length > 0) {
    modelOverrides['thinkingKeep'] = thinkingKeep;
  }
  if (forcedEffort !== undefined && forcedEffort.length > 0) {
    thinking['forcedEffort'] = forcedEffort;
  }
  if (maxCompletionTokens !== undefined) {
    modelOverrides['maxCompletionTokens'] = maxCompletionTokens;
  }
  return {
    ...config,
    cron: cron ?? config['cron'],
    modelOverrides,
    thinking: forcedEffort !== undefined && forcedEffort.length > 0 ? thinking : config['thinking'],
  };
}

function cronEnvOverrides(base: Record<string, unknown>): Record<string, unknown> | undefined {
  const next = { ...base };
  let changed = false;
  const setBoolean = (key: string, envName: string) => {
    const value = parseEnvBoolean(process.env[envName]);
    if (value === undefined) return;
    next[key] = value;
    changed = true;
  };
  setBoolean('debug', 'KIMI_CRON_DEBUG');
  setBoolean('noJitter', 'KIMI_CRON_NO_JITTER');
  setBoolean('noStale', 'KIMI_CRON_NO_STALE');
  setBoolean('disabled', 'KIMI_DISABLE_CRON');
  setBoolean('manualTick', 'KIMI_CRON_MANUAL_TICK');
  const pollIntervalMs = parseEnvCronPollIntervalMs(process.env['KIMI_CRON_POLL_INTERVAL_MS']);
  if (pollIntervalMs !== undefined) {
    next['pollIntervalMs'] = pollIntervalMs;
    changed = true;
  }
  if (process.env['KIMI_CRON_CLOCK'] !== undefined) {
    next['clock'] = process.env['KIMI_CRON_CLOCK'];
    changed = true;
  }
  return changed ? next : undefined;
}

function parseEnvBoolean(raw: string | undefined): boolean | undefined {
  if (raw === undefined) return undefined;
  return raw === '1';
}

function parseEnvCronPollIntervalMs(raw: string | undefined): number | null | undefined {
  const value = raw?.trim();
  if (value === undefined || value.length === 0) return undefined;
  if (value === 'null') return null;
  const parsed = Number(value);
  if (!Number.isFinite(parsed) || !Number.isInteger(parsed) || parsed < 0) return undefined;
  return parsed;
}

function parseEnvCompletionTokens(raw: string | undefined): number | undefined {
  const value = raw?.trim();
  if (value === undefined || value.length === 0) return undefined;
  const parsed = Number(value);
  if (!Number.isFinite(parsed) || !Number.isInteger(parsed)) return undefined;
  return parsed;
}

function parseEnvFloat(raw: string | undefined): number | undefined {
  const value = raw?.trim();
  if (value === undefined || value.length === 0) return undefined;
  const parsed = Number(value);
  return Number.isFinite(parsed) ? parsed : undefined;
}

function asMutableRecord(value: unknown): Record<string, unknown> {
  return value !== null && typeof value === 'object'
    ? { ...(value as Record<string, unknown>) }
    : {};
}

function configWithProvider(
  config: KimiConfig,
  provider: TestProviderConfig,
  modelCapabilities: ModelCapability | undefined,
): KimiConfig {
  const providerName = 'test-provider';
  const maxContextSize = modelCapabilities?.max_context_tokens;
  return {
    ...config,
    providers: {
      ...config.providers,
      [providerName]: providerConfigForAlias(provider),
    },
    models: {
      ...config.models,
      [provider.model]: {
        provider: providerName,
        model: provider.model,
        maxContextSize:
          maxContextSize === undefined || maxContextSize <= 0 ? 1_000_000 : maxContextSize,
        capabilities: capabilityNames(modelCapabilities),
      },
    },
    defaultProvider: providerName,
    defaultModel: provider.model,
  };
}

function providerConfigForAlias(provider: TestProviderConfig): KimiConfig['providers'][string] {
  return {
    type: provider.type,
    apiKey: provider.apiKey,
    baseUrl: provider.baseUrl,
  };
}

function capabilityNames(capabilities: ModelCapability | undefined): string[] {
  if (capabilities === undefined) return [];
  return [
    capabilities.image_in ? 'image_in' : undefined,
    capabilities.video_in ? 'video_in' : undefined,
    capabilities.audio_in ? 'audio_in' : undefined,
    capabilities.thinking ? 'thinking' : undefined,
    capabilities.tool_use ? 'tool_use' : undefined,
    capabilities.dynamically_loaded_tools ? 'dynamically_loaded_tools' : undefined,
  ].filter((capability): capability is string => capability !== undefined);
}

function toolCall(id: string, name: string, args: unknown): ContextMessage['toolCalls'][number] {
  return {
    type: 'function',
    id,
    name,
    arguments: JSON.stringify(args),
  };
}

function contentPartsFromToolOutput(output: ToolOutput): ContentPart[] {
  if (typeof output !== 'string') return [...output];
  return [{ type: 'text', text: output }];
}

function createLogService(logger: Logger | undefined, bindings: LogContext = {}): ILogService {
  let level: LogLevel = 'debug';
  return {
    _serviceBrand: undefined,
    get level() {
      return level;
    },
    setLevel: (next) => {
      level = next;
    },
    info: (message, payload) => {
      writeLog(logger, 'info', message, payload, bindings);
    },
    warn: (message, payload) => {
      writeLog(logger, 'warn', message, payload, bindings);
    },
    error: (message, payload) => {
      writeLog(logger, 'error', message, payload, bindings);
    },
    debug: (message, payload) => {
      writeLog(logger, 'debug', message, payload, bindings);
    },
    child: (childBindings) =>
      createLogService(
        logger?.child?.(childBindings) ?? logger?.createChild?.(childBindings) ?? logger,
        { ...bindings, ...childBindings },
      ),
    flush: () => Promise.resolve(),
  };
}

const LEGACY_GATEWAY_REQUESTER = Symbol('legacyGatewayRequester');

function legacyGatewayRequester(registry: IProtocolAdapterRegistry | undefined): LlmRequester | undefined {
  if (registry === undefined) return undefined;
  return (registry as { [LEGACY_GATEWAY_REQUESTER]?: LlmRequester })[LEGACY_GATEWAY_REQUESTER];
}

function createGenerateBackedGateway(
  requester: LlmRequester,
  markLegacyOverride = false,
): IProtocolAdapterRegistry {
  const real = new ProtocolAdapterRegistry();
  return {
    _serviceBrand: undefined,
    ...(markLegacyOverride ? { [LEGACY_GATEWAY_REQUESTER]: requester } : {}),
    supportedProtocols: () => real.supportedProtocols(),
    resolveAdapterIdentity: (protocol, providerType) =>
      real.resolveAdapterIdentity(protocol, providerType),
    resolveProviderBaseId: (protocol, providerType) =>
      real.resolveProviderBaseId(protocol, providerType),
    resolveCapability: (protocol, modelName, providerType) =>
      real.resolveCapability(protocol, modelName, providerType),
    resolve: (model) => ({ ...real.resolve(model), requester }),
  } as IProtocolAdapterRegistry;
}

function writeLog(
  logger: Logger | undefined,
  level: 'info' | 'warn' | 'error' | 'debug',
  message: string,
  payload: unknown,
  bindings: LogContext,
): void {
  if (logger === undefined) return;
  const hasBindings = Object.keys(bindings).length > 0;
  const mergedPayload = hasBindings
    ? payload === undefined
      ? bindings
      : { ...bindings, payload }
    : payload;
  logger[level](message, mergedPayload);
}

function cloneRecord<T extends WireRecord>(event: T): T {
  return structuredClone(event);
}

function withMetadata(events: readonly WireRecord[]): readonly WireRecord[] {
  if (events.length === 0 || events[0]?.type === 'metadata') return events;
  return [
    {
      type: 'metadata',
      protocol_version: WIRE_PROTOCOL_VERSION,
      created_at: 1,
    },
    ...events,
  ];
}

async function submitPromptFacade(
  ctx: TestAgentContext,
  payload: PromptPayload,
): Promise<PromptLaunchResult | undefined> {
  const loop = ctx.get(IAgentLoopService);
  if (ctx.get(IAgentScopeContext).agentId === MAIN_AGENT_ID) {
    await applyPromptMetadataUpdate(
      {
        metadata: ctx.get(ISessionMetadata),
        eventService: ctx.get(IEventService),
        sessionId: ctx.get(ISessionContext).sessionId,
      },
      promptMetadataTextFromContentParts(payload.input),
    );
  }
  const status = loop.snapshot();
  const { id } = loop.submit(loopUserEntry({
    message: { role: 'user', content: [...payload.input] },
    meta: { promptId: payload.promptId, origin: { kind: 'user' }, tracked: true },
  }));
  if (status.state === 'running' || status.paused || status.queue.length > 0) return undefined;
  const turn = await loop.promptHandle(id)?.launched;
  if (turn === undefined) return undefined;
  await turn.ready.catch(() => undefined);
  return turn.id === undefined ? undefined : { turn_id: turn.id };
}

function submitSteerPromptFacade(ctx: TestAgentContext, payload: SteerPayload): Promise<SteerResult> {
  return ctx.get(IAgentPromptChannel).submitSteer(payload);
}

function drainPrompts(loop: IAgentLoopService): void {
  const snapshot = loop.snapshot();
  for (const item of snapshot.queue) {
    const promptId = loopUserAttributes(item).promptId;
    if (promptId !== undefined) loop.cancel({ promptId });
  }
  if (snapshot.activePromptId !== undefined) {
    loop.cancel({ promptId: snapshot.activePromptId });
  }
}
