import { EventEmitter } from 'node:events';
import { isAbsolute, relative, resolve } from 'node:path';
import { Readable, type Writable } from 'node:stream';
import { appendContext } from '../agent/contextMemory/stubs';

import { kimiModelOptions } from '@moonshot-ai/testkit/model';
import { createControlledPromise } from '@antfu/utils';
import { expect, vi } from 'vitest';

import { IInstantiationService } from '#/_base/di/instantiation';
import type { InstantiationService } from '#/_base/di/instantiationService';
import { toDisposable } from '#/_base/di/lifecycle';
import { Emitter, Event, type IWaitUntil } from '#/_base/event';
import type { LogContext, LogLevel } from '#/_base/log/log';
import { ILogOptions } from '#/_base/log/logConfig';
import { drainLogCloses } from '#/_base/log/logService';
import { parseBooleanEnv } from '#/_base/utils/env';
import type { Promisable, PromisifyMethods } from '#/_base/utils/types';
import type { AgentContext } from '#/agent/agentContext/agentContext';
import { type AgentModelInstanceOf } from '#/agent/agentContext/agentSpace';
import { IAgentBlobService } from '#/agent/blob/agentBlobService';
import { AgentBlobServiceImpl } from '#/agent/blob/agentBlobServiceImpl';
import { type AgentCommandInfo, IAgentCommandService } from '#/agent/command/agentCommand';
import type { AgentContextData, ContextMessage, PromptOrigin } from '#/agent/contextMemory/types';
import { IAgentEnvironmentService } from '#/agent/environmentBinding/agentEnvironment';
import { AgentReminderService, IAgentReminderService } from '#/features/reminder/reminderService';
import type { ReminderFold, ReminderRegistration, StateReminderCompute } from '#/features/reminder/types';
import { IAgentEnvironmentBindingSeed, IAgentEnvironmentBindingService } from '#/agent/environmentBinding/environmentBinding';
import type {
    LoopNotifyMessage,
    LoopSubmitResult,
    PromptPayload,
    SteerResult,
} from '#/agent/loop/loop';
import type { PermissionData, PermissionMode } from '#/agent/permissionPolicy/types';
import type { PermissionRule } from '#/agent/permissionRules/permissionRules';
import { type ActivatePluginCommandPayload, IAgentPluginCommandService } from '#/features/plugin/agent/pluginCommand/pluginCommand';
import { loadAgentsMdForRoots, type LoadedAgentsMd } from '#/agent/profile/context';
import {
    IAgentProfileService,
    type AgentConfigData,
    type ProfileSetModelResult,
} from '#/agent/profile/profile';
import type { RunShellCommandInput, RunShellCommandResult } from '#/agent/shellCommand/shellCommand';
import { IAgentStateService } from '#/agent/state/agentState';
import { AgentStateService } from '#/agent/state/agentStateService';
import type { AgentTaskInfo } from '#/features/task/agent/task';
import { IAgentToolDedupeService } from '#/agent/toolDedupe/toolDedupe';
import { IAgentToolPolicyService } from '#/agent/toolPolicy/toolPolicy';
import type { ToolRegistrationOptions } from '#/agent/toolRegistry/toolRegistry';
import { IAgentConversationUndoService } from '#/agent/undo/undo';
import type { UserToolRegistration } from '#/agent/userTool/userTool';
import { IAgentIdentity } from '#/app/agentIdentity/agentIdentity';
import type { EnvironmentDisclosureSnapshot } from '#/app/agentProfileCatalog/agentProfileCatalog';
import { createDefaultScopedServices } from '#/app/composition/defaultComposition';
import { getConfigSectionContributions } from '#/app/config/configSectionContributions';
import { applySectionEnv } from '#/app/config/configService';
import { EVENT2_REGISTRY, event2FromRecord } from '#/app/event/event2';
import { IEventBus, ISessionEventBus } from '#/app/event/eventBus';
import { IFeatureManager } from '#/app/feature/featureManager';
import { IFlagService } from '#/app/flag/flag';
import { IManagedPolicyOptions } from '#/app/managedPolicy/managedPolicy';
import { drainSessionIndexMirror } from '#/app/sessionIndex/sessionIndexMirrorService';
import { ISessionManager } from '#/app/sessionManager/sessionManager';
import { noopTelemetryService, type TelemetryContextPatch } from '#/app/telemetry/telemetry';
import type { EnvironmentLease } from '#/environment/environment';
import { LocalEnvironment } from '#/environment/localEnvironment';
import { IAgentCronService } from '#/features/cron/cronService';
import { IGoalDeadlineScheduler } from '#/features/goal/goalDeadlineScheduler';
import { GoalDeadlineSchedulerService } from '#/features/goal/goalDeadlineSchedulerService';
import { IAgentGoalService } from '#/features/goal/goalService';
import type { CreateGoalInput, GoalSnapshot, GoalToolResult } from '#/features/goal/types';
import type { ApprovalRequest, ApprovalResponse } from '#/features/interaction/approval';
import type { QuestionRequest, QuestionResult } from '#/features/interaction/question';
import { notifyUserAvailable } from '#/features/notify/notifyUserAvailability';
import { ISessionNotify } from '#/features/notify/sessionNotify';
import { IAgentPlanService, type PlanData } from '#/features/plan/plan';
import { type Model } from '#/features/providerCatalog/catalog/model/catalog';
import { type ModelsSection } from '#/features/providerCatalog/catalog/model/model';
import { IModelOAuthTokens } from '#/features/providerCatalog/catalog/model/model-oauth';
import {
    type ProviderConfig,
    type ProvidersSection,
} from '#/features/providerCatalog/catalog/provider/provider';
import {
    DEFAULT_MODEL_SECTION,
    DEFAULT_PROVIDER_SECTION,
    MODELS_SECTION,
    PROVIDERS_SECTION,
} from '#/features/providerCatalog/config/configSection';
import { InMemorySkillCatalog } from '#/features/skill/catalog/registry';
import { summarizeSkill, type SkillCatalog } from '#/features/skill/catalog/types';
import { ISessionSkillCatalog } from '#/features/skill/session/skillCatalog';
import { ISessionSkillCatalogData } from '#/features/skill/session/skillCatalogData';
import { type PromptWithSkillsInput, type PromptWithSkillsResult, type SkillActivationInput } from '#/features/skill/skill';
import { IAgentSkillService } from '#/features/skill/skillService';
import type { SwarmModeTrigger } from '#/features/swarm/agent/swarm';
import { ISessionSwarmService } from '#/features/swarm/session/sessionSwarm';
import { type TodoItem } from '#/features/todo/todoItem';
import { IAgentTodoService } from '#/features/todo/todoService';
import { type AgentLLMRequestSource, type UsageStatus } from '#/features/usage/agent/usage';
import { AgentStatusUpdated } from '#/features/usage/agent/usageEvents';
import { interactions } from '#/human/interaction/facade';
import {
    INTERACTION_TAG_SESSION_ID,
    type Interaction,
    type InteractionKind,
} from '#/human/interaction/interaction';
import {
    AgentExternalHooksService,
    AgentFullCompactionService,
    AgentPermissionGate,
    AgentPermissionRulesService,
    AgentProfileService,
    AgentSwarmService,
    AgentTaskHistoryService,
    AgentTaskOutputService,
    AgentTaskRequestService,
    AgentToolResultPipelineService,
    AgentUserToolService,
    BlobStoreService,
    bootstrapSeed,
    createAppScope,
    FileStorageService,
    IAgentExternalHooksService,
    IAgentFullCompactionService,
    IAgentLoopService,
    IAgentPermissionGate,
    IAgentPermissionModeService,
    IAgentPermissionRulesService,
    IAgentScopeContext,
    IAgentShellCommandService,
    IAgentSwarmService,
    IAgentTaskHistoryService,
    IAgentTaskOutputService,
    IAgentTaskService,
    IAgentToolActivationService,
    IAgentToolRegistryService,
    IAgentToolResultPipelineService,
    IAgentUserToolService,
    IAppendLogStore,
    IAppStateService,
    IBlobStore,
    IBootstrapService,
    IConfigService,
    IExternalHooksRunnerService,
    IFileSystemStorageService,
    IHostFileSystem,
    IHostProcessService,
    ILogService,
    InMemorySessionLockService,
    InMemoryStorageService,
    IProjectPermissionRulesService,
    IProjectStateService,
    IProjectTrust,
    ISessionBtwService,
    ISessionContext,
    ISessionLockService,
    ISessionMetadata,
    ISessionRunGate,
    ISessionTokenCountingService,
    ISessionUsageService,
    ISessionWorkdir,
    ISessionWorkspaceContext,
    ITelemetryService,
    LifecycleScope,
    makeAgentScopeContext,
    resolveBootstrapOptions,
    SessionWorkspaceContextService,
    SyncDescriptor,
    WIRE_MIN_READER_VERSION,
    WIRE_PROTOCOL_VERSION,
    type IDisposable,
    type Scope,
    type ScopeSeed,
    type ServiceIdentifier
} from '#/index';
import { McpConnectionManager } from '#/mcpCore/connection-manager';
import { HostEnvironmentService } from '#/os/backends/node-local/hostEnvironmentService';
import { HostFileSystem } from '#/os/backends/node-local/hostFsService';
import { HostProcessService } from '#/os/backends/node-local/hostProcessService';
import { IHostEnvironment, type PathClass } from '#/os/interface/hostEnvironment';
import type { IHostProcess } from '#/os/interface/hostProcess';
import { drainQueryStoreDisposals } from '#/persistence/backends/sqlite/sqliteQueryStore';
import {
    type SessionCreatedEvent,
    type SessionWillCloseEvent,
} from '#/project/sessionLifecycle/sessionLifecycle';
import { ProjectStateService } from '#/project/state/projectStateService';
import { IAgentLifecycleService } from '#/session/agentLifecycle/agentLifecycle';
import { ISessionMcpHandle } from '#/features/mcp/session/sessionMcpHandle';
import { ISessionProjectInfo } from '#/session/projectInfo/projectInfo';
import { ISessionAgentProfileCatalogSeed } from '#/session/sessionAgentProfileCatalog/agentProfileCatalogSeed';
import { ISessionInstructionsProvider } from '#/session/sessionInstructions/instructionsProvider';
import { drainSessionMetadataWrites } from '#/session/sessionMetadata/sessionMetadataService';
import { ISessionStateService } from '#/session/state/sessionState';
import type { PathAccessOperation } from '#/session/workspaceContext/workspaceContext';
import { workspaceContextAdditionalDirsKey } from '#/session/workspaceContext/workspaceContextService';
import { type AgentModelDefinition } from '#/state/agentModel';
import { IEventDispatcher } from '#/state/eventDispatcher';
import { EventDispatcherService } from '#/state/eventDispatcherService';
import type { StateKey } from '#/state/state';
import type {
    AnyNativeExecutableTool,
    ToolInfo,
} from '#/tool/toolContract';
import type {
    AgentToolResultData,
    ToolOutputContent as ToolOutput,
} from '#/agent/toolExecutor/toolResult';
import { sliceMainRecordsForFork, type PendingMainWork } from '#/wire/forkTurnSlice';
import { AGENT_WIRE_RECORD_KEY, type WireRecord } from '#/wire/record';
import { flattenChain } from '#/wire/tree/fork';
import { IWireService } from '#/wire/wire';
import { WireService } from '#/wire/wireService';
import {
    type ContentPart,
    type Message as KosongMessage,
    type ToolDescription as KosongTool
} from '@moonshot-ai/core/llm/message';
import { type ModelCapability } from '@moonshot-ai/core/llm/request';
import { type TokenUsage } from '@moonshot-ai/core/llm/usage';
import { BUILTIN_REPLAYABLE_STATE_KEYS } from '../state/builtinReplayableKeys';
import { stubSessionRunGate } from '../stubs';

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
import { stubAgentIdentity } from '../app/agentIdentity/stubs';
import { stubClientIdentity } from '../app/bootstrap/stubs';
import { hostPathClass } from '../mcpCore/stubs';
import { recordAgentEvents, type RecordedEventEntry } from '../snapshot/events';
import { createFakeHostFs, createFakeProcessRunner } from '../tools/fixtures/fake-exec';

import { IProviderCatalogService, ProviderCatalogService } from '#/features/providerCatalog/catalog/providerCatalogService';
import {
    failingModelEndpoint,
    noModelEndpoint,
    withModelEndpoint,
    type TestModelEndpoint,
} from './model-endpoint';
import {
    createTwinModel,
    forkBreaks,
    parkedEndpoint,
    reportingResumeChecks,
    reportResumeCheck,
    RESUME_CHECK_PROMPT,
    resumeBreak,
    RESUMED_AGENT_COMPACTED,
    SentRequestLog,
    tailDifference,
    turnEndOf,
    TwinDeadline,
    type SentRequest,
} from './resume-twin';
import { projectMessages } from '@moonshot-ai/core/llm/protocol/rules/structure';
import { shouldRenderWallTime } from '#/agent/contextMemory/toolResultRender';
import { contextFromHistoryEntry, projectionInputFromContext } from '#/wire/v1x/index';
import {
    DEFAULT_TEST_SYSTEM_PROMPT,
    type EventSnapshot,
    type EventSnapshotEntry,
    type WireSnapshotEntry,
} from './snapshots';

const TEST_HOME_DIR = '/nonexistent';

/** An alias for `k3.1-pro`, one of the two models most Kimi users have; the service gets the real name. */
export const MOCK_PROVIDER = {
  type: 'kimi',
  apiKey: 'test-key',
  baseUrl: 'https://api.example.test/v1',
  model: 'mock-model',
} as const;

/** The other model most Kimi users have. */
export const FLASH_PROVIDER = { ...MOCK_PROVIDER, model: 'k3.2-flash' } as const;

const CATALOGUED_MODELS = new Map([
  [MOCK_PROVIDER.model as string, kimiModelOptions('k3.1-pro')],
  ['k3.1-pro', kimiModelOptions('k3.1-pro')],
  [FLASH_PROVIDER.model, kimiModelOptions('k3.2-flash')],
]);

interface TestModelProviderOptions {
  readonly promptCacheKey?: string;
  readonly kimiRequestHeaders?: Record<string, string>;
  readonly endpoint?: TestModelEndpoint;
  readonly modelResolver?: Pick<IProviderCatalogService, 'get'> & Partial<IProviderCatalogService>;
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
  prompt: (payload: PromptPayload) => Promisable<LoopSubmitResult>;
  promptWithSkills: (payload: PromptWithSkillsInput) => Promisable<PromptWithSkillsResult>;
  steer: (payload: { readonly input: PromptPayload['input'] }) => Promisable<SteerResult>;
  cancel: (payload: CancelPayload) => void;
  undoHistory: (payload: UndoHistoryPayload) => Promisable<number>;
  setPermission: (payload: SetPermissionPayload) => void;
  cancelCompaction: (payload: EmptyPayload) => void;
  activateSkill: (payload: SkillActivationInput) => Promisable<PromptWithSkillsResult>;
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

type TestToolResult = AgentToolResultData & {
  readonly content?: unknown;
};

interface UserToolInteractionPayload {
  readonly turnId?: number;
  readonly toolCallId: string;
  readonly args: unknown;
}

function interactionRpcMethod(kind: InteractionKind): 'requestApproval' | 'requestQuestion' | 'toolCall' {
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
    readonly provider: ReturnType<IProviderCatalogService['getProviderConfig']>;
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

type TestModelCapabilities = ModelCapability & {
  readonly maxContextSize?: number;
  readonly maxInputSize?: number;
};

interface ConfigureOptions {
  readonly tools?: readonly string[] | undefined;
  readonly provider?: TestProviderConfig | undefined;
  readonly modelCapabilities?: TestModelCapabilities | undefined;
  readonly preserveProfile?: boolean | undefined;
}

export type TestAgentContext = AgentTestContext;

export type { TestModelEndpoint } from './model-endpoint';

const SP_CONTEXT_REMINDER_VARIANTS = new Set([
  'environment_snapshot',
  'workspace_dirs',
  'agents_md_context',
  'skills_catalog',
  'plugin_instructions',
]);

class FilteringAgentReminderService extends AgentReminderService {
  override registerState<S = unknown>(
    variant: string,
    fold: ReminderFold<S>,
    compute: StateReminderCompute<S>,
  ): ReminderRegistration {
    if (SP_CONTEXT_REMINDER_VARIANTS.has(variant)) {
      return { dispose: () => {} };
    }
    return super.registerState(variant, fold, compute);
  }
}

export interface TestAgentOptions {
  readonly enableSpContextReminders?: boolean;
  readonly model?: TestModelEndpoint;
  readonly providerCatalog?: TestModelProviderOptions | undefined;
  readonly telemetry?: ITelemetryService | undefined;
  readonly persistence?: WireRecordPersistence | undefined;
  readonly storage?: IFileSystemStorageService;
  readonly hookEngine?:
  | (Pick<IExternalHooksRunnerService, 'trigger' | 'triggerBlock' | 'fireAndForgetTrigger'> &
    Partial<Pick<IExternalHooksRunnerService, 'hasHooksFor'>>)
  | undefined;
  readonly initialConfig?: Partial<KimiConfig> | undefined;
  readonly autoConfigure?: boolean | undefined;
  readonly autoStart?: boolean | undefined;
  readonly cwd?: string | undefined;
  readonly [key: string]: unknown;
}

type MutableScopeSeed = Array<readonly [ServiceIdentifier<unknown>, unknown]>;

export interface ResumeFromWireOptions {
  readonly hookEngine?: TestAgentOptions['hookEngine'];
  readonly beforeRestore?: (agent: AgentTestContext) => void;
}

export interface ForkFromWireOptions extends ResumeFromWireOptions {
  readonly model: TestModelEndpoint;
  readonly turnIndex?: number;
}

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

export type TestAgentInput = TestAgentServiceOverride | TestAgentOptions;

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
      reg.defineInstance(
        IHostProcessService,
        resolveProcessRunnerOverride(override.processRunner),
      );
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

export async function realHostServices(): Promise<TestAgentServiceOverride> {
  const host = new HostEnvironmentService();
  await host.ready;
  return appService(IHostEnvironment, host);
}

function agentProcessRunner(host: IHostEnvironment, runner: IHostProcessService): IHostProcessService {
  if (host instanceof HostEnvironmentService || !(runner instanceof HostProcessService)) return runner;
  return {
    _serviceBrand: undefined,
    async spawn(command, args, options) {
      if (command === host.shellPath) {
        throw new Error(
          `Cannot launch a real shell on a simulated ${host.osKind} host (${host.pathClass}, ${command}, cwd ${options?.cwd ?? process.cwd()}). `
          + 'Use await realHostServices() or inject a processRunner with execEnvServices().',
        );
      }
      return runner.spawn(command, args, options);
    },
  };
}

export function hostEnvironmentServices(homeDir: string, pathClass: PathClass = hostPathClass): TestAgentServiceOverride {
  return appServices((reg) => {
    reg.defineInstance(
      IHostEnvironment,
      {
        _serviceBrand: undefined,
        osKind: 'Linux',
        osArch: 'x64',
        osVersion: 'test',
        shellName: 'bash',
        shellPath: '/bin/bash',
        pathClass,
        homeDir,
        ready: Promise.resolve(),
      } satisfies IHostEnvironment,
    );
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

export function modelProviderServices(
  modelResolver: Pick<IProviderCatalogService, 'get'> & Partial<IProviderCatalogService>,
): TestAgentOptions {
  return { providerCatalog: { modelResolver } };
}

export function modelProviderOptionServices(
  options: TestModelProviderOptions,
): TestAgentOptions {
  return { providerCatalog: options };
}

export function configServices(readConfig: () => KimiConfig): TestAgentServiceOverride {
  return appService(IConfigService, configService(readConfig));
}

export function wireRecordPersistenceServices(
  persistence: WireRecordPersistence,
  onRead: (event: WireRecord) => void = () => { },
): TestAgentServiceOverride {
  return appService(IAppendLogStore, new PersistenceAppendLogStore(persistence, () => { }, onRead));
}

export function logServices(logger: Logger): TestAgentServiceOverride {
  return [
    appService(ILogService, createLogService(logger)),
    sessionService(ILogService, createLogService(logger)),
  ];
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
      : {
          ...noopHookRunner,
          hasHooksFor: hookRunner.hasHooksFor ?? ((event) => event === 'UserPromptSubmit'),
          ...hookRunner,
        };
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
  hooksLoaded: true,
  settled: async () => {},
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
  return [
    agentService(IAgentTaskService, new SyncDescriptor(AgentTaskRequestService)),
    agentService(IAgentTaskHistoryService, new SyncDescriptor(AgentTaskHistoryService)),
    agentService(IAgentTaskOutputService, new SyncDescriptor(AgentTaskOutputService)),
  ];
}

export function mcpServices(options: {
  readonly manager?: McpConnectionManager;
}): TestAgentServiceOverride {
  return sessionService(ISessionMcpHandle, {
    _serviceBrand: undefined,
    ready: Promise.resolve(),
    connectionManager: options.manager!,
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
    load: async () => { },
    reload: async () => { },
    list: async () => catalog.listSkills().map(summarizeSkill),
  };
}

export function swarmServices(
  swarmService: ISessionSwarmService | ISessionSwarmService['run'],
): TestAgentServiceOverride {
  const service =
    typeof swarmService === 'function'
      ? {
          _serviceBrand: undefined,
          getSwarmItem: async () => undefined,
          run: swarmService,
          cancel: () => {},
        } satisfies ISessionSwarmService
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
      stdin: { write: vi.fn(), end: vi.fn() } as unknown as Writable,
      stdout: Readable.from([stdout]),
      stderr: Readable.from(['']),
      pid: 42,
      exitCode,
      wait: vi.fn().mockResolvedValue(exitCode),
      kill: vi.fn().mockResolvedValue(undefined),
      dispose: vi.fn(),
    };
  }
  return createFakeProcessRunner({
    spawn: vi.fn().mockImplementation(async () => createProcess()),
  });
}

export function testAgent(...inputs: readonly TestAgentInput[]): AgentTestContext {
  return createTestAgent(...inputs);
}

export function createTestAgent(...inputs: readonly TestAgentInput[]): AgentTestContext {
  const { options, overrides } = normalizeTestAgentInputs(inputs);
  return new AgentTestContext(overrides, options);
}

export async function openTestAgent(...inputs: readonly TestAgentInput[]): Promise<AgentTestContext> {
  const agent = createTestAgent(...inputs);
  await agent.open();
  return agent;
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
  if (options.enableSpContextReminders !== true) {
    overrides.push(
      agentService(
        IAgentReminderService,
        new SyncDescriptor(FilteringAgentReminderService),
      ),
    );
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
    providerCatalog:
      next.providerCatalog === undefined
        ? base.providerCatalog
        : { ...base.providerCatalog, ...next.providerCatalog },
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
  private divertedTo: WireRecord[] | undefined;
  private readonly extraLogs = new Map<string, InMemoryWireRecordPersistence>();

  constructor(
    private readonly persistence: WireRecordPersistence,
    private readonly onAppend: (event: WireRecord) => void,
    private readonly onRead: (event: WireRecord) => void,
    source?: IAppendLogStore,
  ) {
    if (source instanceof PersistenceAppendLogStore) {
      for (const [id, log] of source.extraLogs) {
        this.extraLogs.set(id, new InMemoryWireRecordPersistence(log.records));
      }
    }
  }

  private logFor(scope: string, key: string): WireRecordPersistence {
    if (scope === '' || scope.endsWith('/agents/main')) return this.persistence;
    const id = `${scope}\0${key}`;
    let extra = this.extraLogs.get(id);
    if (extra === undefined) {
      extra = new InMemoryWireRecordPersistence();
      this.extraLogs.set(id, extra);
    }
    return extra;
  }

  append<R>(scope: string, key: string, record: R): void {
    const event = record as WireRecord;
    this.onAppend(event);
    if (this.divertedTo === undefined) this.logFor(scope, key).append(event);
    else this.divertedTo.push(cloneRecord(event));
  }

  divert(records: WireRecord[] | undefined): void {
    this.divertedTo = records;
  }

  async *read<R>(scope: string, key: string): AsyncIterable<R> {
    for await (const event of this.logFor(scope, key).read()) {
      this.onRead(event);
      yield event as R;
    }
  }

  rewrite<R>(scope: string, key: string, records: readonly R[]): Promise<void> {
    this.logFor(scope, key).rewrite(records as readonly WireRecord[]);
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
    return toDisposable(() => { });
  }

  drainRetirements(): Promise<void> {
    return Promise.resolve();
  }

  externallyModified(): boolean {
    return false;
  }

  unflushedCount(): number {
    return 0;
  }

  bindWriteGuard(): IDisposable {
    return toDisposable(() => undefined);
  }
  hasRecords(scope: string, key: string): boolean {
    return this.logFor(scope, key).records.length > 0;
  }

  snapshot(): WireRecord[] {
    return this.persistence.records.map(cloneRecord);
  }
}

class ConfigBackedProviderCatalog extends ProviderCatalogService {
  constructor(
    private readonly options: TestModelProviderOptions = {},
    @IConfigService private readonly config: IConfigService,
    @IInstantiationService instantiation?: IInstantiationService,
  ) {
    super(instantiation);
  }

  private syncRegistriesFromConfig(): void {
    this.loadProviderConfigs(
      this.config.get<ProvidersSection>(PROVIDERS_SECTION) ?? {},
      this.config.get<string>(DEFAULT_PROVIDER_SECTION),
    );
    this.loadModelRecords(
      this.config.get<ModelsSection>(MODELS_SECTION) ?? {},
      this.config.get<string>(DEFAULT_MODEL_SECTION),
    );
  }

  override get(id: string): Model {
    this.syncRegistriesFromConfig();
    const model = this.options.modelResolver?.get(id) ?? super.get(id);
    const cacheKey = this.options.promptCacheKey;
    return cacheKey === undefined ? model : Object.assign(model, { promptCacheKey: cacheKey });
  }

  override findByName(name: string): readonly string[] {
    this.syncRegistriesFromConfig();
    return super.findByName(name);
  }

  override createRequester(
    ...args: Parameters<ProviderCatalogService['createRequester']>
  ): ReturnType<ProviderCatalogService['createRequester']> {
    const [model, params, execution] = args;
    const cacheKey = (model as Model & { readonly promptCacheKey?: string }).promptCacheKey;
    const initialized = super.createRequester(model, {
      ...params,
      model: { ...params?.model, cacheKey: params?.model?.cacheKey ?? cacheKey },
    }, execution);
    return this.options.endpoint === undefined
      ? initialized
      : withModelEndpoint(initialized, this.options.endpoint);
  }
}

export class AgentTestContext {
  private readonly serviceOverrides: readonly TestAgentScopedServiceOverride[];
  private readonly options: TestAgentOptions;
  private readonly storage: IFileSystemStorageService;
  private readonly root: Scope;
  private readonly session: Scope;
  private readonly agent: Scope;
  private agentContainer: InstantiationService | undefined;
  private agentServicesActivated = false;
  private readonly deferAgentActivation: boolean;
  private wireOpenWrapped: IWireService | undefined;
  private agentConfigured = false;
  private pendingConfigure: ConfigureOptions | undefined;
  private adoptAgent: (() => void) | undefined;
  private agentLifecycleScope: Scope | undefined;
  private readonly disposables: IDisposable[] = [];
  private suppressWireSnapshot = false;
  kimiConfig: KimiConfig;
  private cwd = process.cwd();
  private closed = false;
  private closing: Promise<void> | undefined;
  private runtimeStarted = false;
  private readonly requestLog: SentRequestLog;
  private readonly forkStarts: number[] = [];
  private readonly testTools = new Map<string, { readonly tool: AnyNativeExecutableTool; readonly options?: ToolRegistrationOptions }>();
  private testToolRegistry: IAgentToolRegistryService | undefined;
  private resumeCheckSkipReason: string | undefined;
  private expectedResumeBreak: string | undefined;
  private twinEvents: ReturnType<typeof recordAgentEvents> | undefined;
  private telemetryMuted = false;
  private releaseTwin: (() => Promise<void>) | undefined;

  readonly snapshots = recordAgentEvents();
  readonly emitter = new EventEmitter();
  readonly allEvents: EventSnapshotEntry[] = this.snapshots.entries;
  readonly rpc: PromiseAgentAPI;

  constructor(overrides: readonly TestAgentServiceOverride[] = [], options: TestAgentOptions = {}) {
    this.options = options;
    if (options.cwd !== undefined) this.cwd = options.cwd;
    this.serviceOverrides = flattenServiceOverrides(overrides);
    this.emitter.on('error', () => { });
    this.kimiConfig = applyTestAgentOptionsToConfig(emptyConfig(), options);

    const sessionId = 'test-session';
    const agentId = 'main';
    const persistence = options.persistence ?? new InMemoryWireRecordPersistence();
    this.storage = options.storage ?? new InMemoryStorageService();
    this.requestLog = new SentRequestLog(options.model ?? noModelEndpoint);

    const appSeeds = mutingTelemetry(collectScopeSeed(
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
          reg.defineInstance(IFileSystemStorageService, this.storage);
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
              () => { },
            ),
          );
          reg.defineInstance(ILogService, createLogService(undefined));
          reg.defineInstance(
            ILogOptions,
            {
              level: 'off',
              globalLogPath: '/tmp/kimi-code-agent-app-v2-test/logs/kimi-code.log',
              globalMaxBytes: 6 * 1024 * 1024,
              globalFiles: 1,
              sessionMaxBytes: 5 * 1024 * 1024,
              sessionFiles: 1,
            } satisfies ILogOptions,
          );
          reg.defineInstance(

            IModelOAuthTokens,
            {
              _serviceBrand: undefined,
              hasCachedAccessToken: () => Promise.resolve(false),
              getAccessToken: () =>
                Promise.reject(
                  new Error(
                    'IModelOAuthTokens.getAccessToken is not supported in the test harness',
                  ),
                ),
            } satisfies IModelOAuthTokens,
          );
          reg.defineDescriptor(
            IProviderCatalogService,
            new SyncDescriptor(ConfigBackedProviderCatalog, [{
              ...options.providerCatalog,
              endpoint: this.requestLog,
            }]),
          );
          reg.defineDescriptor(IGoalDeadlineScheduler, new SyncDescriptor(GoalDeadlineSchedulerService));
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
          reg.defineInstance(
            IHostEnvironment,
            {
              _serviceBrand: undefined,
              osKind: 'Linux',
              osArch: 'x64',
              osVersion: 'test',
              shellName: 'bash',
              shellPath: '/bin/bash',
              pathClass: 'posix',
              homeDir: TEST_HOME_DIR,
              ready: Promise.resolve(),
            } satisfies IHostEnvironment,
          );
        },
      ],
      this.serviceOverrides,
      'app',
    ), () => this.telemetryMuted);
    this.root = createAppScope({ seeds: appSeeds, servicesByScope: createDefaultScopedServices(resolveBootstrapOptions({ homeDir: '/tmp/kimi-code-agent-app-v2-test', cwd: this.cwd, osHomeDir: TEST_HOME_DIR, env: process.env, clientIdentity: stubClientIdentity })) });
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
      .get(IProviderCatalogService)
      .loadProviderConfigs(
        initialConfig.get<ProvidersSection>(PROVIDERS_SECTION) ?? {},
        initialConfig.get<string>(DEFAULT_PROVIDER_SECTION),
      );
    this.root.accessor
      .get(IProviderCatalogService)
      .loadModelRecords(
        initialConfig.get<ModelsSection>(MODELS_SECTION) ?? {},
        initialConfig.get<string>(DEFAULT_MODEL_SECTION),
      );

    const bootstrap = this.root.accessor.get(IBootstrapService);
    const root = this.root;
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
              get enabled() {
                return notifyUserAvailable(root.accessor.get(IFlagService), bootstrap);
              },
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
            } satisfies ISessionMcpHandle);
            reg.defineInstance(ISessionProjectInfo, {
              _serviceBrand: undefined,
              ready: Promise.resolve(),
              additionalDirs: [],
              primaryByWorkspace: {},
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
              new ProjectStateService(this.root.accessor.get(IAppStateService)),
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

    const appendLog = this.root.accessor.get(IAppendLogStore);
    const deferAgentActivation = appendLog instanceof PersistenceAppendLogStore
      ? appendLog.hasRecords(agentScopeContext.scope(), AGENT_WIRE_RECORD_KEY)
      : persistence.records.length > 0;
    this.deferAgentActivation = deferAgentActivation;

    this.agent = this.session.createChild(LifecycleScope.Agent, agentId, {
      configureContainer: (container) => {
        container.cascade.suspendActivation();
        this.agentContainer = container;
        this.adoptAgent = () => {
          this.session.accessor.get(IAgentLifecycleService).adopt({
            id: agentId,
            kind: LifecycleScope.Agent,
            accessor: {
              get: (id) => container.invokeFunction((accessor) => accessor.get(id)),
            },
            dispose: () => { container.dispose(); },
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
              rebindLocalWorkDir: async ({ cwd }) => ({ environmentId: 'local', cwd }),
            });
            const host = this.root.accessor.get(IHostEnvironment);
            const environment = new LocalEnvironment(
              host,
              this.root.accessor.get(IHostFileSystem),
              agentProcessRunner(host, this.root.accessor.get(IHostProcessService)),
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
            reg.defineDescriptor(
              IWireService,
              new SyncDescriptor(WireService),
            );
            reg.defineDescriptor(
              IEventDispatcher,
              new SyncDescriptor(EventDispatcherService),
            );
            reg.defineDescriptor(IAgentBlobService, new SyncDescriptor(AgentBlobServiceImpl));
            reg.defineDescriptor(IAgentProfileService, new SyncDescriptor(AgentProfileService));
            reg.defineDescriptor(
              IAgentExternalHooksService,
              new SyncDescriptor(AgentExternalHooksService),
            );
            reg.defineDescriptor(
              IAgentToolResultPipelineService,
              new SyncDescriptor(AgentToolResultPipelineService),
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
            reg.defineDescriptor(
              IAgentPermissionGate,
              new SyncDescriptor(AgentPermissionGate),
            );
            reg.defineDescriptor(
              IAgentTaskService,
              new SyncDescriptor(AgentTaskRequestService),
            );
            reg.defineDescriptor(
              IAgentTaskHistoryService,
              new SyncDescriptor(AgentTaskHistoryService),
            );
            reg.defineDescriptor(
              IAgentTaskOutputService,
              new SyncDescriptor(AgentTaskOutputService),
            );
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
    this.session.accessor
      .get(ISessionEventBus)
      .activateAgent(harnessAgentContext);
    this.installInteractionBridge();
    reassertServiceOverrides(this.serviceOverrides, 'agent', this.agent.instantiation);

    const eventBus = this.get(IEventBus);
    this.disposables.push(
      eventBus.subscribe((e) => {
        const { type, ...args } = e;
        this.recordRpc(type, args);
      }),
      this.session.accessor.get(IAgentLifecycleService).onDidCreateScope((created) => {
        if (created.meta?.forkedFrom !== undefined) this.forkStarts.push(this.requestLog.sent.length);
      }),
    );

    this.rpc = this.createPromiseAgentApi();
  }

  private activateAgentServices(): void {
    if (this.agentServicesActivated) return;
    this.agentServicesActivated = true;
    this.agentContainer?.cascade.resumeActivation();
    this.adoptAgent?.();
    const loop = this.agent.accessor.get(IAgentLoopService);
    const ready = loop.ready.bind(loop);
    loop.ready = async () => {
      await ready();
      this.runtimeStarted = true;
    };
    if (this.options.autoStart !== false) {
      const restoreAfterWrites = () => {
        if (this.closed) return;
        this.persistedRestored ??= this.wire.open().then(() => this.dispatcher.restore());
        return this.restorePersisted();
      };
      const submit = loop.submit.bind(loop);
      loop.submit = ((input: Parameters<IAgentLoopService['submit']>[0]) => {
        const result = submit(input);
        void Promise.resolve().then(restoreAfterWrites);
        return result;
      }) as IAgentLoopService['submit'];
      const notify = loop.notify.bind(loop);
      loop.notify = ((input: LoopNotifyMessage) => {
        const result = notify(input);
        void Promise.resolve().then(restoreAfterWrites);
        return result;
      }) as IAgentLoopService['notify'];
      const sendNow = loop.sendNow.bind(loop);
      loop.sendNow = ((input: LoopNotifyMessage | readonly string[]) => {
        const result = sendNow(input as LoopNotifyMessage);
        void Promise.resolve().then(restoreAfterWrites);
        return result;
      }) as IAgentLoopService['sendNow'];
      const remind = loop.remind.bind(loop);
      loop.remind = (...entries: readonly import('@moonshot-ai/core/llm/message').Message[]) => {
        remind(...entries);
        void Promise.resolve().then(restoreAfterWrites);
      };
    }
    this.initializeRestorableServices();
    if (!this.agentConfigured && this.options.autoConfigure !== false) {
      this.configure({
        preserveProfile: this.deferAgentActivation && (this.options.persistence?.records.length ?? 0) > 0,
      });
    }
  }

  get<T>(id: ServiceIdentifier<T>): T {
    if (id === undefined) {
      throw new Error('AgentTestContext.get called with undefined service id');
    }
    const service = this.agent.accessor.get(id);
    if ((id as ServiceIdentifier<unknown>) !== IAgentToolRegistryService) return service;
    this.testToolRegistry ??= this.recordingTestTools(service as IAgentToolRegistryService);
    return this.testToolRegistry as T;
  }

  private recordingTestTools(registry: IAgentToolRegistryService): IAgentToolRegistryService {
    return new Proxy(registry, {
      get: (target, property) => {
        if (property === 'register') {
          return (tool: AnyNativeExecutableTool, options?: ToolRegistrationOptions) => {
            const registration = target.register(tool, options);
            this.testTools.set(tool.name, { tool, options });
            return registration;
          };
        }
        const value: unknown = Reflect.get(target, property, target);
        return typeof value === 'function' ? value.bind(target) : value;
      },
    });
  }

  get modelResolver(): IProviderCatalogService {
    return this.session.accessor.get(IProviderCatalogService);
  }

  get context(): IAgentLoopService {
    return this.get(IAgentLoopService);
  }

  get loopStarted(): boolean {
    return this.runtimeStarted;
  }

  get tokenCounting() {
    const service = this.get(ISessionTokenCountingService);
    const agent = this.agentContext;
    return {
      get strategy() {
        return service.strategy;
      },
      get: (start?: number, end?: number) => service.get(agent, start, end),
      latestMeasured: () => service.latestMeasured(agent),
      statusSize: () => service.statusSize(agent),
      requestSize: (request: Parameters<ISessionTokenCountingService['requestSize']>[0]) =>
        service.requestSize(request),
      estimateText: (text: string) => service.estimateText(text),
      estimateMessage: (message: KosongMessage) => service.estimateMessage(message),
      estimateMessages: (messages: readonly KosongMessage[]) =>
        service.estimateMessages(messages),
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
    const wire = this.get(IWireService);
    if (this.wireOpenWrapped !== wire) {
      this.wireOpenWrapped = wire;
      const open = wire.open.bind(wire);
      wire.open = async () => {
        await open();
        if (!this.agentServicesActivated) this.activateAgentServices();
      };
    }
    return wire;
  }

  get dispatcher(): IEventDispatcher {
    return this.get(IEventDispatcher);
  }

  get agentState(): IAgentStateService {
    return this.get(IAgentStateService);
  }

  private persistedRestored: Promise<void> | undefined;
  private starting: Promise<void> | undefined;

  restorePersisted(): Promise<void> {
    if (this.runtimeStarted || this.closed) return Promise.resolve();
    this.starting ??= this.startPersisted();
    return this.starting;
  }

  async open(): Promise<void> {
    await this.wire.seal();
    await this.wire.open();
    this.activateAgentServices();
  }

  private async startPersisted(): Promise<void> {
    this.persistedRestored ??= (async () => {
      await this.open();
      if (this.pendingConfigure !== undefined) {
        const pending = this.pendingConfigure;
        this.pendingConfigure = undefined;
        this.applyProfileConfigure(pending);
      }
      await this.dispatcher.restore();
    })();
    await this.persistedRestored;
    await this.context.ready();
    if (this.context.snapshot().state === 'idle') this.context.flushReminders();
    this.runtimeStarted = true;
  }

  private async restoreRecordsOnly(records: readonly WireRecord[]): Promise<void> {
    await this.persistedRestored;
    if (this.context.snapshot().state === 'idle') this.context.flushReminders();
    const scopeContext = this.get(IAgentScopeContext);
    const log = this.get(IAppendLogStore);
    await log.rewrite(scopeContext.scope(), AGENT_WIRE_RECORD_KEY, records);
    await this.wire.open();
    const loop = this.context as IAgentLoopService & { resetLoop(): Promise<void> };
    const configured = loop.data();
    this.persistedRestored = this.dispatcher.restore().then(async () => {
      if (configured.modelAlias !== undefined && loop.data().modelAlias === undefined) {
        await loop.applyBindingSnapshot(configured);
      }
      await loop.resetLoop();
    });
    await this.persistedRestored;
    this.runtimeStarted = true;
  }

  private async dispatchRecordsOnly(records: readonly WireRecord[]): Promise<void> {
    for (const record of records) {
      const cls = EVENT2_REGISTRY.get(record.type);
      if (cls === undefined) {
        this.wire.appendRecord({
          ...record,
          agentId: record['agentId'] ?? this.get(IAgentScopeContext).agentId,
          time: record['time'] ?? Date.now(),
        });
        continue;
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
        const { sessionId: _sessionId, agentId: _agentId, ...payload } =
          interaction.payload as ApprovalRequest;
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
        const response = this.createRpcPromise<AgentToolResultData>();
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
    const context = this.get(IAgentLoopService);
    const tokenCounting = this.tokenCounting;
    const usage = this.usage;
    const permissionMode = this.get(IAgentPermissionModeService);
    const permissionRules = this.get(IAgentPermissionRulesService);
    const cron = this.get(IAgentCronService);
    const plan = this.get(IAgentPlanService);
    void this.get(IAgentToolActivationService).activate();
    this.get(IAgentToolDedupeService);
    this.get(IAgentExternalHooksService);
    this.get(IAgentToolResultPipelineService);
    const tasks = this.get(IAgentTaskService);
    const permission = this.get(IAgentPermissionGate);
    const swarm = this.get(IAgentSwarmService);

    context.messages();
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
    this.get(IAgentLoopService);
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
    this.agentConfigured = true;
    this.kimiConfig = configWithProvider(this.kimiConfig, provider, modelCapabilities);
    (this.get(IProviderCatalogService) as Partial<ProviderCatalogService>).notifyConfigChanged?.();
    if (!this.agentServicesActivated) {
      this.pendingConfigure = { tools, provider, preserveProfile };
      return;
    }
    this.applyProfileConfigure({ tools, provider, preserveProfile });
  }

  private applyProfileConfigure({
    tools = [],
    provider = MOCK_PROVIDER,
    preserveProfile = false,
  }: ConfigureOptions = {}): void {
    if (!preserveProfile) this.get(IAgentLoopService).update({ modelAlias: provider.model });
    if (preserveProfile) {
      this.snapshots.drain();
      return;
    }
    const profile = this.get(IAgentLoopService);
    const hasBinding = this.get(IWireService).readLoopChain().some(({ record }) => record.type === 'profile.bind');
    if (!hasBinding) {
      void profile.applyBindingSnapshot({
        modelAlias: provider.model,
        profileName: undefined,
        systemPrompt: DEFAULT_TEST_SYSTEM_PROMPT,
        thinkingLevel: 'off',
        environmentDisclosure: mutedDateChangeEnvironment(),
        activeToolNames: tools.length === 0 ? undefined : [...tools],
        disallowedTools: [],
      });
    } else {
      profile.update({
        modelAlias: provider.model,
        systemPrompt: DEFAULT_TEST_SYSTEM_PROMPT,
        thinkingLevel: 'off',
        environmentDisclosure: mutedDateChangeEnvironment(),
      });
      if (tools.length > 0) profile.update({ activeToolNames: [...tools] });
    }

    this.snapshots.drain();
  }

  configureRuntimeModel(
    provider: TestProviderConfig,
    modelCapabilities?: TestModelCapabilities,
    preserveProfile = false,
  ): void {
    this.agentConfigured = true;
    this.kimiConfig = configWithProvider(this.kimiConfig, provider, modelCapabilities);
    (this.get(IProviderCatalogService) as Partial<ProviderCatalogService>).notifyConfigChanged?.();
    if (preserveProfile) return;
    if (this.deferAgentActivation && !this.agentServicesActivated) {
      this.pendingConfigure = { provider, preserveProfile };
      return;
    }
    const profile = this.get(IAgentLoopService);
    profile.update({ modelAlias: provider.model });
  }

  notifyModelConfigChanged(): void {
    (this.get(IProviderCatalogService) as Partial<ProviderCatalogService>).notifyConfigChanged?.();
  }

  contextData(): { readonly history: readonly ContextMessage[]; readonly tokenCount: number } {
    const context = this.get(IAgentLoopService);
    const tokenCounting = this.tokenCounting;
    return {
      history: context.messages().map((entry) => contextFromHistoryEntry(entry)),
      tokenCount: tokenCounting.get().size,
    };
  }

  project(messages?: readonly ContextMessage[]) {
    const source = messages ?? this.get(IAgentLoopService).messages().map((entry) => contextFromHistoryEntry(entry));
    return projectMessages(projectionInputFromContext(source), {
      renderWallTime: shouldRenderWallTime,
    });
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
      origin: { kind: 'user' },
    });
  }

  appendUserTurn(text: string): void {
    this.wire.appendRecord({
      type: 'turn.prompt',
      agentId: 'main',
      input: [{ type: 'text', text }],
      origin: { kind: 'user' },
      trigger: 'normal',
      time: Date.now(),
    });
    this.appendMessage({
      role: 'user',
      content: [{ type: 'text', text }],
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
      origin: { kind: 'injection', variant: 'local-command-stdout' },
    });
  }

  clearContext(): void {
    const loop = this.get(IAgentLoopService);
    drainPrompts(loop);
    if (loop.messages().length === 0) return;
    const accepted = loop.replaceHistory([], 'clear', () => {
      void this.dispatcher.dispatch(
        new AgentStatusUpdated({ agentId: this.agentContext.agentId, contextTokens: 0 }),
      );
    });
    if (!accepted) throw new Error('Loop rejected cleared history');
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
      usage: usageForTotal(tokenTotal),
    });
    this.coverUsage(tokenTotal);
  }

  appendTurnExchange(userText: string, assistantText: string, tokenTotal?: number): void {
    this.appendUserTurn(userText);
    this.appendAssistantMessage({
      role: 'assistant',
      content: [{ type: 'text', text: assistantText }],
      toolCalls: [],
      ...(tokenTotal === undefined ? {} : { usage: usageForTotal(tokenTotal) }),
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
      ...(tokenTotal === undefined ? {} : { usage: usageForTotal(tokenTotal) }),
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

  appendRichToolExchange(text = 'inspect this image'): void {
    this.appendMessage({
      role: 'user',
      content: [
        { type: 'text', text },
        {
          type: 'image_url',
          imageUrl: { url: 'ms://image-1', id: 'image-1' },
        },
      ],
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
      {
        type: 'video_url',
        videoUrl: { url: 'ms://video-1', id: 'video-1' },
      },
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
    const context = this.get(IAgentLoopService);
    return context.messages().map((message) => ({
      role: message.role,
      text: message.content.map((part) => (part.type === 'text' ? part.text : '')).join(''),
    }));
  }

  skipResumeCheck(reason: string): void {
    if (reason.trim() === '') throw new Error('skipResumeCheck(reason) needs the reason this test cannot compare a resumed agent');
    this.resumeCheckSkipReason = reason;
  }

  expectResumeBreak(reason: string): void {
    if (reason.trim() === '') throw new Error('expectResumeBreak(reason) needs the bug that makes the resumed agent break the prompt cache');
    this.expectedResumeBreak = reason;
  }

  resumeFromWire(options: ResumeFromWireOptions = {}): Promise<AgentTestContext> {
    const hooks = options.hookEngine === undefined ? {} : { hookEngine: options.hookEngine };
    return this.resumeAgent({ model: this.options.model, ...hooks }, false, options.beforeRestore);
  }

  async forkFromWire(options: ForkFromWireOptions): Promise<AgentTestContext> {
    const loop = this.get(IAgentLoopService);
    const snapshot = loop.snapshot();
    const activeTurnId = snapshot.activeTurnId ?? snapshot.turn?.turnId;
    const pending: PendingMainWork | undefined = activeTurnId !== undefined || snapshot.hasPendingRequests
      ? { activeTurnId, queuedPromptIds: snapshot.queue.flatMap((item) => (typeof item.attributes?.promptId === 'string' ? [item.attributes.promptId] : [])) }
      : undefined;
    const hold = loop.tryAcquireHold(pending === undefined ? 'quiescence' : 'history');
    if (hold === undefined) throw new Error('the session cannot be forked while another session history operation is in progress');
    const hooks = options.hookEngine === undefined ? {} : { hookEngine: options.hookEngine };
    try {
      return await this.resumeAgent({ model: options.model, ...hooks }, false, options.beforeRestore, (records) => [
        ...(options.turnIndex === undefined && pending === undefined
          ? records
          : sliceMainRecordsForFork(flattenChain(records), 'test-session', options.turnIndex, pending).records),
        { type: 'forked', agentId: 'main', time: Date.now() },
      ]);
    } finally {
      hold.dispose();
    }
  }

  private async resumeAgent(
    model: TestAgentOptions,
    internal: boolean,
    beforeRestore?: (agent: AgentTestContext) => void,
    forkRecords?: (records: readonly WireRecord[]) => readonly WireRecord[],
  ): Promise<AgentTestContext> {
    await this.waitForSessionMetadata();
    await this.drainWirePersistence();
    const configSnapshot = structuredClone(this.get(IConfigService).getAll() as KimiConfig);
    const records = await this.mainRecords();
    const recorder: { agent?: AgentTestContext } = {};
    const resumed = createTestAgent(
      {
        autoConfigure: false,
        cwd: this.cwd,
        providerCatalog: this.options.providerCatalog,
        hookEngine: this.options.hookEngine,
        storage: this.storage,
        enableSpContextReminders: this.options.enableSpContextReminders,
        ...model,
      },
      ...this.serviceOverrides,
      configServices(() => configSnapshot),
      this.replayLogs(records, (event) => recorder.agent?.captureRecord(event), forkRecords),
      ...(internal ? [telemetryServices(noopTelemetryService)] : []),
    );
    recorder.agent = resumed;
    if (internal) internalAgents.add(resumed);
    try {
      beforeRestore?.(resumed);
      await resumed.restorePersisted();
      const liveTools = this.agent.accessor.get(IAgentToolRegistryService);
      const resumedTools = resumed.get(IAgentToolRegistryService);
      for (const [name, { tool, options }] of this.testTools) {
        if (liveTools.resolve(name) === tool && resumedTools.resolve(name) === undefined) resumedTools.register(tool, options);
      }
      return resumed;
    } catch (error) {
      await resumed.dispose();
      throw error;
    }
  }

  private async checkResume(): Promise<void> {
    if (internalAgents.has(this)) return;
    if (this.resumeCheckSkipReason !== undefined) {
      reportResumeCheck({ outcome: 'skipped', reason: this.resumeCheckSkipReason });
      return;
    }
    const baseline = this.requestLog.lastMain();
    if (baseline === undefined && this.forkStarts.length === 0) {
      reportResumeCheck({ outcome: 'no main request' });
      if (this.expectedResumeBreak !== undefined) {
        throw new Error(`expectResumeBreak(${JSON.stringify(this.expectedResumeBreak)}) was declared, but this agent sent no main request to compare. Remove the declaration.`);
      }
      return;
    }
    if (vi.isFakeTimers()) {
      throw new Error(`Fake timers are still on when the agent closes, but the resume check needs real timers. Call vi.useRealTimers() before closing the agent. ${RESUME_CHECK_HELP}`);
    }
    const breaks: string[] = [];
    let outcome = 'forks only';
    let tail: Awaited<ReturnType<typeof tailDifference>>;
    let uncompared: string | undefined;
    const started = performance.now();
    const twin = baseline === undefined || this.liveAgentBusy() ? undefined : await this.sendTwinPrompts();
    if (baseline !== undefined && twin === undefined) outcome = 'agent busy';
    else if (baseline !== undefined && twin !== undefined) {
      const { live, resumed } = twin;
      outcome = 'compared';
      if (live !== undefined && resumed !== undefined) {
        const found = await resumeBreak(baseline, live, resumed);
        if (found !== undefined) breaks.push(twin.resumedCompactedAlone ? `${found} ${RESUMED_AGENT_COMPACTED}` : found);
        if (reportingResumeChecks()) tail = await tailDifference(live, resumed);
      } else if (live !== resumed) {
        breaks.push(`After the same prompt, the ${live === undefined ? 'live' : 'resumed'} agent sent no main request and the other one did.`);
      } else {
        outcome = 'no request after the prompt';
        uncompared = `After the resume check's prompt, neither the live agent nor the resumed agent sent a main request, so there is nothing to compare: the live agent's turn ended ${twin.liveEnded}. A test that leaves the agent unable to send requests calls agent.skipResumeCheck(reason).`;
      }
    }
    breaks.push(...(await forkBreaks(this.requestLog, this.forkStarts)));
    reportResumeCheck({ outcome, forks: this.forkStarts.length, breaks, tail, declared: this.expectedResumeBreak, settled: this.releaseTwin === undefined, ms: Math.round(performance.now() - started) });
    if (uncompared !== undefined) throw new Error(uncompared);
    if (this.expectedResumeBreak !== undefined) {
      if (breaks.length === 0) {
        throw new Error(`expectResumeBreak(${JSON.stringify(this.expectedResumeBreak)}) was declared, but the resume check found no break. Remove the declaration.`);
      }
      return;
    }
    if (breaks.length > 0) throw new Error([...breaks, RESUME_CHECK_HELP].join('\n'));
  }

  private async sendTwinPrompts(): Promise<{ readonly live: SentRequest | undefined; readonly resumed: SentRequest | undefined; readonly liveEnded: string; readonly resumedCompactedAlone: boolean } | undefined> {
    const liveFrom = this.requestLog.sent.length;
    this.requestLog.redirect(parkedEndpoint);
    const model = createTwinModel();
    const store = this.agent.accessor.get(IAppendLogStore);
    const deadline = new TwinDeadline();
    let resumed: AgentTestContext | undefined;
    const compacted = new Set<AgentTestContext>();
    const watching: { dispose(): void }[] = [];
    vi.useFakeTimers({ toFake: ['Date'], now: Date.now() });
    try {
      try {
        resumed = await this.resumeAgent({ model }, true);
      } catch (error) {
        throw new Error(`The resume check could not resume an agent from this agent's wire records: ${error instanceof Error ? error.message : String(error)}. Both agents share the service overrides the test passes as instances; if one is bound to this agent's session, call agent.skipResumeCheck(reason).`, { cause: error });
      }
      if (this.liveAgentBusy()) return undefined;
      await deadline.within('the resumed agent to settle after the restore', resumed.context.settled());
      const resumedFrom = resumed.requestLog.sent.length;
      for (const agent of [this, resumed]) watching.push(agent.get(IAgentFullCompactionService).onDidFinishCompaction(() => compacted.add(agent)));
      this.requestLog.redirect(model);
      if (store instanceof PersistenceAppendLogStore) store.divert([]);
      this.telemetryMuted = true;
      this.twinEvents = recordAgentEvents();
      const liveTurnEnded = this.twinEvents.until('turn.ended');
      const liveEnded = await deadline.within("the live agent's turn to end", this.rpc.prompt({ input: [{ type: 'text', text: RESUME_CHECK_PROMPT }] }).then(() => liveTurnEnded));
      this.requestLog.redirect(parkedEndpoint);
      await this.drainWirePersistence();
      const resumedLoop = resumed.context;
      await deadline.within("the resumed agent's turn to end", resumed.rpc.prompt({ input: [{ type: 'text', text: RESUME_CHECK_PROMPT }] }).then(() => resumedLoop.settled()));
      return { live: this.requestLog.firstMainFrom(liveFrom), resumed: resumed.requestLog.firstMainFrom(resumedFrom), liveEnded: turnEndOf(liveEnded), resumedCompactedAlone: compacted.has(resumed) && !compacted.has(this) };
    } finally {
      for (const watch of watching) watch.dispose();
      deadline.clear();
      this.requestLog.redirect(parkedEndpoint);
      vi.useRealTimers();
      await resumed?.dispose();
      const release = async (): Promise<void> => {
        this.twinEvents = undefined;
        this.telemetryMuted = false;
        if (store instanceof PersistenceAppendLogStore) store.divert(undefined);
        await model.close();
      };
      if (this.liveAgentBusy()) this.releaseTwin = release;
      else await release();
    }
  }

  private liveAgentBusy(): boolean {
    const loop = this.context.snapshot();
    return loop.state !== 'idle' || loop.queue.length > 0;
  }

  async expectResumeMatches(): Promise<void> {
    await this.waitForSessionMetadata();
    await this.drainWirePersistence();
    const configSnapshot = structuredClone(this.get(IConfigService).getAll() as KimiConfig);
    let wireHistory = await this.mainRecords();
    let resumedThroughRecord = wireHistory.length;
    const resumed = createTestAgent(
      { autoConfigure: false, cwd: this.cwd, storage: this.storage, model: RESUME_REPLAY_ENDPOINT },
      ...this.serviceOverrides,
      configServices(() => configSnapshot),
      this.replayLogs(wireHistory),
    );
    internalAgents.add(resumed);

    try {
      await resumed.restorePersisted();
      await resumed.waitForSessionMetadata();
      for (let i = 0; i < 5; i += 1) {
        await this.drainWirePersistence();
        wireHistory = await this.mainRecords();
        if (wireHistory.length === resumedThroughRecord) break;
        const nextRecords = wireHistory.slice(resumedThroughRecord);
        resumedThroughRecord = wireHistory.length;
        await resumed.dispatchRecordsOnly(nextRecords);
      }

      // oxlint-disable-next-line jest/no-standalone-expect -- the harness checks the resume for the test that awaits it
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

  private async mainRecords(): Promise<WireRecord[]> {
    return (await this.persistedRecords()).filter((record) => record['agentId'] === undefined || record['agentId'] === 'main');
  }

  private replayLogs(
    records: readonly WireRecord[],
    onAppend: (event: WireRecord) => void = () => { },
    forkRecords?: (records: readonly WireRecord[]) => readonly WireRecord[],
  ): TestAgentServiceOverride {
    // A fork may stop at an earlier turn. Never graft the live children's later turns onto it.
    const main = forkRecords === undefined ? records : forkRecords(records);
    return appService(IAppendLogStore, new PersistenceAppendLogStore(
      new InMemoryWireRecordPersistence(withMetadata(main)),
      onAppend,
      () => { },
      forkRecords === undefined ? this.get(IAppendLogStore) : undefined,
    ));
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

  async close(_reason = 'Agent runtime test closed'): Promise<void> {
    if (this.closing !== undefined) {
      await this.closing.catch(() => undefined);
      return;
    }
    this.closing = this.closeOnce();
    await this.closing;
  }

  private async closeOnce(): Promise<void> {
    try {
      await this.checkResume();
    } finally {
      this.closed = true;
      await this.starting?.catch(() => undefined);
      await this.persistedRestored?.catch(() => undefined);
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
      await drainSessionIndexMirror();
      await drainQueryStoreDisposals();
      await drainSessionMetadataWrites();
      await drainLogCloses();
      await this.releaseTwin?.();
    }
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
    if (this.twinEvents !== undefined) return this.twinEvents.recordWire(event);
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
    if (this.twinEvents !== undefined) return this.twinEvents.recordEmit(method, args, response);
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
    let current: LoadedAgentsMd = { content: '', warning: undefined, paths: [], files: new Map(), personal: { content: '', paths: [] } };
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
      get: (proxyTarget, property, receiver) => {
        const value = Reflect.get(proxyTarget, property, receiver) as unknown;
        if (typeof value !== 'function') return value;
        return async (payload: unknown) => {
          await this.restorePersisted();
          try {
            return await value(payload);
          } catch (error) {
            return Promise.reject(error);
          }
        };
      },
    }) as unknown as PromiseAgentAPI;
  }

  private createRpcPassthroughAdapters(): AgentRpcPassthroughAPI {
    return {
      prompt: async (payload) =>
        this.get(IAgentLoopService).submit({
          role: 'user',
          content: [...payload.input],
          attributes: { promptId: payload.promptId, origin: { kind: 'user' } },
        }),
      promptWithSkills: (payload) => this.get(IAgentSkillService).promptWithSkills(payload),
      steer: (payload) => this.get(IAgentLoopService).notifyClient({
        role: 'user',
        content: [...payload.input],
        attributes: { origin: { kind: 'user' } },
      }),
      cancel: (payload) =>
        this.get(IAgentLoopService).cancel(
          payload.turnId === undefined ? undefined : { turnId: payload.turnId },
        ),
      undoHistory: (payload) => this.get(IAgentConversationUndoService).undo(payload.count),
      setPermission: (payload) =>
        this.get(IAgentPermissionModeService).setModeAndBroadcast(payload.mode),
      cancelCompaction: () => this.get(IAgentFullCompactionService).cancel(),
      activateSkill: (payload) => this.get(IAgentSkillService).activate(payload),
      activatePluginCommand: (payload) =>
        this.get(IAgentPluginCommandService).activate(payload),
      listCommands: () => this.get(IAgentCommandService).list(),
      runCommand: (payload) => this.get(IAgentCommandService).run(payload.name, payload.args),
      getContext: () => ({
        history: this.get(IAgentLoopService).messages().map((entry) => contextFromHistoryEntry(entry)),
        tokenCount: this.tokenCounting.statusSize(),
      }),
      getTools: () => this.toolsData(),
      runShellCommand: (payload) => this.get(IAgentShellCommandService).run(payload),
      cancelShellCommand: (payload) =>
        this.get(IAgentShellCommandService).cancel(payload.commandId),
      setThinking: (payload) => this.get(IAgentLoopService).setThinking(payload.level),
      setModel: (payload) => this.get(IAgentLoopService).setModel(payload.model),
      getModel: () => this.get(IAgentLoopService).getModel(),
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
        this.get(IAgentLoopService).update({ activeToolNames: payload.names }),
      stopTask: (payload) => {
        const tasks = this.get(IAgentTaskService);
        if (payload.reason === undefined) {
          void tasks.stopByUser(payload.taskId);
          return;
        }
        void tasks.stop(payload.taskId, payload.reason);
      },
      detachTask: (payload) => this.get(IAgentTaskService).detach(payload.taskId),
      clearContext: () => this.clearContext(),
      createGoal: (payload) => this.get(IAgentGoalService).createGoal(payload),
      getGoal: () => this.get(IAgentGoalService).getGoal(),
      pauseGoal: () => this.get(IAgentGoalService).pauseGoal(),
      resumeGoal: () => this.get(IAgentGoalService).resumeGoal(),
      cancelGoal: () => this.get(IAgentGoalService).cancelGoal(),
      getTaskOutput: (payload) =>
        this.get(IAgentTaskService).readOutput(payload.taskId, payload.tail),
      getConfig: () => this.get(IAgentLoopService).data(),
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
      toolCallId,
      isError,
    });
  }

  private appendMessage(...messages: ContextMessage[]): void {
    if (messages.length === 0) return;
    const context = this.get(IAgentLoopService);
    appendContext(context,...messages);
  }

  private coverUsage(tokenTotal: number | undefined): void {
    if (tokenTotal === undefined) return;
    const context = this.get(IAgentLoopService);
    const profile = this.get(IAgentLoopService);
    void this.usage.record(profile.data().modelAlias ?? 'mock-model', usageForTotal(tokenTotal), {
      type: 'turn',
      turnId: context.messages().length,
    });
  }
}

function usageForTotal(tokenTotal: number): TokenUsage {
  return {
    inputOther: tokenTotal - 1,
    output: 1,
    inputCacheRead: 0,
    inputCacheCreation: 0,
  };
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
    resolve: (path) => (isAbsolute(path) ? resolve(path) : resolve(workDir, path)),
    isWithin,
    assertAllowed: (absPath: string, op: PathAccessOperation) => {
      const target = isAbsolute(absPath) ? resolve(absPath) : resolve(workDir, absPath);
      if (!isWithin(target)) {
        throw new Error(`Path outside workspace (${op}): ${target}`);
      }
      return target;
    },
    setWorkDir: () => {},
  };
}

function createPermissionModeService(initialMode: PermissionMode): IAgentPermissionModeService {
  let mode = initialMode;
  const service: IAgentPermissionModeService = {
    _serviceBrand: undefined,
    get mode() {
      return mode;
    },
    applyStartupDefault: () => {},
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
    recordApprovalResult: () => { },
  };
}

const RESUME_REPLAY_ENDPOINT = failingModelEndpoint('Resume replay unexpectedly called the LLM');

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
        .filter((key) => key.replayable.undoable)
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

const internalAgents = new WeakSet<AgentTestContext>();

const RESUME_CHECK_HELP = [
  'When an agent closes, the harness resumes another agent from its wire records, sends the same prompt to both and compares the requests they send.',
  'Declare a known product bug with agent.expectResumeBreak(reason); a test that cannot compare a resumed agent calls agent.skipResumeCheck(reason).',
].join(' ');

function mutingTelemetry(seeds: ScopeSeed, muted: () => boolean): ScopeSeed {
  return seeds.map(([id, value]) =>
    id === ITelemetryService && !(value instanceof SyncDescriptor) ? [id, mutedTelemetry(value as ITelemetryService, muted)] as const : [id, value] as const,
  );
}

function mutedTelemetry(telemetry: ITelemetryService, muted: () => boolean): ITelemetryService {
  return new Proxy(telemetry, {
    get: (target, property) => {
      if (property === 'track' || property === 'track2') {
        return (...args: unknown[]) => {
          if (!muted()) (Reflect.get(target, property, target) as (...input: unknown[]) => void).apply(target, args);
        };
      }
      if (property === 'withContext') return (patch: TelemetryContextPatch) => mutedTelemetry(target.withContext(patch), muted);
      const value: unknown = Reflect.get(target, property, target);
      return typeof value === 'function' ? value.bind(target) : value;
    },
  });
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
  const { id: _id, providerMessageId: _providerMessageId, ...rest } = message;
  return { ...rest, content: rest.content.map(stripUndefinedFields) } as ContextMessage;
}

function isSystemReminderMessage(message: ContextMessage): boolean {
  if (message.role !== 'user') return false;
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
      if (isTaskInfoLike(info) && info.detached !== false && info.terminalNotificationSuppressed !== true) {
        terminal.add(taskNotificationKey(info.taskId, info.status));
      }
      continue;
    }
    for (const message of contextMessagesFromRecord(record)) {
      const origin = message.attributes?.origin as PromptOrigin | undefined;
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
  return origin['kind'] === 'task' &&
    typeof origin['taskId'] === 'string' &&
    typeof origin['status'] === 'string' &&
    typeof origin['notificationId'] === 'string';
}

function taskNotificationKey(taskId: string, status: string): string {
  return `${taskId}\0${status}\0task:${taskId}:${status}`;
}

function configStateSnapshot(ctx: AgentTestContext): ResumeStateSnapshot['config'] {
  const profile = ctx.get(IAgentLoopService);
  const data = profile.data();
  let model: Model | undefined;
  try {
    model = data.modelAlias === undefined ? undefined : ctx.get(IProviderCatalogService).get(data.modelAlias);
  } catch {
    model = undefined;
  }
  const providerConfig =
    model === undefined ? undefined : ctx.get(IProviderCatalogService).getProviderConfig(model.providerName);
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
  return configWithProvider({ providers: {}, promptPrediction: { enabled: false } }, MOCK_PROVIDER, undefined);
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
        (domain === 'promptPrediction' ? { enabled: false } : contribution(domain)?.options.defaultValue));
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
    onDidChangeConfiguration: sectionEmitter.event,
    onDidSectionChange: sectionEmitter.event,
    onDidChangeDiagnostics: Event.None as IConfigService['onDidChangeDiagnostics'],
    registerSectionFallback: () => ({ refresh() {}, dispose() {} }),
    get: <T>(domain: string) => valueFor(domain) as T,
    assertValid: () => {},
    inspect: <T>(domain: string) => {
      const value = (effectiveConfig() as Record<string, unknown>)[domain] as T | undefined;
      return {
        value,
        defaultValue: undefined,
        envValue: undefined,
        userValue: undefined,
        memoryValue: value,
      };
    },
    getAll: () => ({ ...effectiveConfig(), ...Object.fromEntries(memory) }),
    set: (domain: string, patch: unknown) => {
      const current = valueFor(domain);
      const value =
        typeof current === 'object' && current !== null && typeof patch === 'object' && patch !== null
          ? { ...current, ...patch }
          : patch;
      return replace(domain, value);
    },
    replace,
    replaceSections: async (sections) => {
      for (const [domain, value] of Object.entries(sections)) await replace(domain, value);
    },
    reload: () => Promise.resolve(),
    diagnostics: () => [],
  };
}

function configWithEnvOverrides(config: KimiConfig): KimiConfig {
  const maxCompletionTokens =
    parseEnvCompletionTokens(process.env['KIMI_MODEL_MAX_COMPLETION_TOKENS']) ??
    parseEnvCompletionTokens(process.env['KIMI_MODEL_MAX_TOKENS']);
  const temperature = parseEnvFloat(process.env['KIMI_MODEL_TEMPERATURE']);
  const topP = parseEnvFloat(process.env['KIMI_MODEL_TOP_P']);
  const forcedEffort = process.env['KIMI_MODEL_THINKING_EFFORT']?.trim();
  const thinkingKeep = process.env['KIMI_MODEL_THINKING_KEEP']?.trim();
  const stream = parseBooleanEnv(process.env['KIMI_CODE_MODEL_STREAM']);
  const cron = cronEnvOverrides(asMutableRecord(config['cron']));
  if (
    maxCompletionTokens === undefined &&
    temperature === undefined &&
    topP === undefined &&
    (forcedEffort === undefined || forcedEffort.length === 0) &&
    (thinkingKeep === undefined || thinkingKeep.length === 0) &&
    stream === undefined &&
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
  if (stream !== undefined) modelOverrides['stream'] = stream;
  return {
    ...config,
    cron: cron ?? config['cron'],
    modelOverrides,
    thinking:
      forcedEffort !== undefined && forcedEffort.length > 0 ? thinking : config['thinking'],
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
  modelCapabilities: TestModelCapabilities | undefined,
): KimiConfig {
  const providerName = 'test-provider';
  const maxContextSize = modelCapabilities?.maxContextSize;
  const defaults = provider.type === 'kimi' ? CATALOGUED_MODELS.get(provider.model) : undefined;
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
        model: defaults?.modelName ?? provider.model,
        maxContextSize:
          maxContextSize === undefined || maxContextSize <= 0 ? (defaults?.maxContextSize ?? 1_000_000) : maxContextSize,
        maxInputSize: modelCapabilities?.maxInputSize,
        capabilities: defaults !== undefined && !namesCapabilities(modelCapabilities) ? [...defaults.capabilities] : capabilityNames(modelCapabilities),
        supportEfforts: defaults?.supportEfforts && [...defaults.supportEfforts],
        defaultEffort: defaults?.defaultEffort,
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

/** Whether a test says what the model can do, and not only how large its window is. */
function namesCapabilities(capabilities: TestModelCapabilities | undefined): boolean {
  return Object.values(capabilities ?? {}).some((value) => typeof value === 'boolean');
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

function toolCall(
  id: string,
  name: string,
  args: unknown,
): Extract<ContextMessage, { role: 'assistant' }>['toolCalls'][number] {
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
  const shifted = events.map((event) => {
    if (event.type !== 'agent.switched') return event;
    const base = event['base'];
    if (base === null || typeof base !== 'object' || Array.isArray(base)) return event;
    const line = (base as { line?: unknown }).line;
    if (typeof line !== 'number') return event;
    const legacyUndoLine = event['legacyUndoLine'];
    return {
      ...event,
      base: { ...base, line: line + 1 },
      legacyUndoLine: typeof legacyUndoLine === 'number' ? legacyUndoLine + 1 : undefined,
    };
  });
  return [
    {
      type: 'metadata',
      protocol_version: WIRE_PROTOCOL_VERSION,
      min_protocol_version: WIRE_MIN_READER_VERSION,
      created_at: 1,
    },
    ...shifted,
  ];
}

function drainPrompts(loop: IAgentLoopService): void {
  const snapshot = loop.snapshot();
  for (const item of snapshot.queue) {
    if (item.attributes?.promptId !== undefined) loop.cancel({ promptId: item.attributes.promptId });
  }
  if (snapshot.activePromptId !== undefined) {
    loop.cancel({ promptId: snapshot.activePromptId });
  }
}
