/**
 * v2 wiring MVP — an `SDKRpcClientBase` backed by the agent-core-v2 engine
 * (DI × Scope) instead of the v1 `KimiCore` RPC pair. The engine is
 * bootstrapped in-process and reached through the klient facade over the
 * memory transport, so every call crosses the same contract validation and
 * JSON round-trip as the networked transports.
 *
 * Migrated so far:
 * - `getExperimentalFeatures` → `klient.global.flags.list()`
 * - `listWorkspaceSkills` → not covered by the klient facade, so it goes
 *   through the `engineAccessor` escape hatch (the workspace instance's
 *   `IWorkspaceSkillCatalog`) instead.
 * - `suggestFiles` → same escape hatch (the workspace instance's
 *   `IWorkspaceFsService`); the v1 client inherits the base's `undefined`
 *   (capability absent).
 * - `getConfig` / `setConfig` / `removeProvider` / `getConfigDiagnostics` →
 *   `klient.global.config.*`, with the v1 `KimiConfig` shape restored by the
 *   pure mapping layer in `src/v2/config-mapper.ts`.
 * - `listPlugins` / `installPlugin` / `setPluginEnabled` /
 *   `setPluginMcpServerEnabled` / `removePlugin` / `reloadPlugins` /
 *   `getPluginInfo` / `listPluginCommands` → `klient.global.plugins.*`. The
 *   wire types are field-identical between the engines, so no mapping layer
 *   is needed. Unlike the config domain, the v2 plugin service serializes
 *   every read behind its own initial load, so there is no ready trap here.
 * - `listSessions` / `createSession` / `renameSession` / `forkSession` /
 *   `closeSession` / `resumeSession` / `reloadSession` / `deleteSession` /
 *   `updateSessionMetadata` / `addAdditionalDir` → the session lifecycle
 *   batch: `klient.global.sessions.list` plus the `klient.session(id)`
 *   metadata mutations where the facade reaches, and the
 *   `ISessionManager`, `IWorkspaceInstanceManager`, and session-scope services
 *   through {@link engineAccessor} where it does not (explicit session ids, resume,
 *   fork ids, delete, the workspace-level add-dir surface). The v1 `SessionSummary` / `SessionMeta`
 *   shapes are restored by the pure mapping layer in
 *   `src/v2/session-mapper.ts`. The resumed results carry the full v1
 *   per-agent snapshot: the live slices are read from the restored agent
 *   scope (profile / permission / swarm services + the klient agent facade),
 *   while `replay` and `toolStore` are folded from each agent's `wire.jsonl`
 *   by the engine's `foldWireRecords`
 *   (`src/v2/resume-replay.ts`) — `includeSubagents` and `replayTurnLimit`
 *   included.
 * - `setModel` / `setPermission` / `setPlanMode` / `getPlan` / `clearPlan` /
 *   `getContext` / `getUsage` / `listCommands` / `runCommand` →
 *   the `klient.session(id).agent(id)` facade; `cancel` → the same facade;
 *   `setThinking` / `compact` /
 *   `cancelCompaction` / `undoHistory` / `clearContext` / `importContext` →
 *   agent-scope services through the live
 *   session handle (no facade exists); `getStatus` → the same six-slice
 *   aggregate the base class builds, re-read from the profile / permission /
 *   swarm services plus the facade. `importContext` composes v1's exact
 *   message + rejections over v2 primitives (`src/v2/import-context.ts`) —
 *   the engine has no import capability of its own. `createSession`'s
 *   `model` / `thinking` / `permission` options are applied in this batch
 *   too (default-profile bind + permission mode).
 * - `getEnvironment` uses the klient agent facade; `listEnvironments`
 *   reads the workspace registry.
 *   `createSession`'s `environmentId` / `environmentCwd` options ride the
 *   engine's own `mainAgentBinding` + environment seed path. The constructor
 *   attaches the `remote-exec` environment provider with the region CDN
 *   artifact locator, mirroring the kap-server composition root.
 * - `prompt` / `steer` / `runShellCommand` / `cancelShellCommand` → the
 *   `klient.session(id).agent(id)` facade; `activatePluginCommand` →
 *   `IAgentPluginCommandService` through the agent scope; `activateSkill` →
 *   the klient `agent.activateSkill` facade returning the submission receipt
 *   (admission only, without waiting for turn start);
 *   `generateAgentsMd` →
 *   `ISessionInitService` through the session scope (submits the /init
 *   prompt to the main agent); `getSessionWarnings` →
 *   rebuilt over the profile's cached AGENTS.md warning plus the engine's
 *   `prepareSystemPromptContext` (no v2 aggregate service exists).
 * - `createGoal` / `editGoalObjective` / `getGoal` / `pauseGoal` / `resumeGoal` / `cancelGoal` →
 *   the target agent scope's `IAgentGoalService`; `getCronTasks` →
 *   with the v1 snapshot
 *   shape restored; `listBackgroundTasks` / `getBackgroundTaskOutput` → the
 *   `klient.session(id).agent(id)` facade; `stopBackgroundTask` /
 *   `detachBackgroundTask` → `IAgentTaskService` through the agent scope
 *   (the facade's no-reason stop substitutes a user-cancellation reason v1
 *   never records); `waitForBackgroundTasksOnPrint` /
 *   `handlePrintMainTurnCompleted` → rebuilt over the v2 print-mode config
 *   helpers and the session's per-agent task services (no v2 service owns
 *   the print policy).
 * - `listGlobalMcpServers` / `getGlobalMcpServer` /
 *   `listGlobalMcpServerAuthStatuses` /
 *   `addGlobalMcpServer` / `updateGlobalMcpServer` /
 *   `removeGlobalMcpServer` / `beginGlobalMcpServerAuth` /
 *   `completeGlobalMcpServerAuth` / `cancelGlobalMcpServerAuth` /
 *   `resetGlobalMcpServerAuth` / `testGlobalMcpServer` /
 *   `testGlobalMcpServerConfig` / `inspectAppMcpServers` /
 *   `beginMcpServerAuth` / `completeMcpServerAuth` / `cancelMcpServerAuth` /
 *   `resetMcpServerAuth` → the engine's App-scope `IMcpManagementService`
 *   (through {@link engineAccessor}; no klient facade exists): the unified
 *   MCP management plane over the `mcpRegistry` read view — user-level
 *   `mcp.json` CRUD guarded against read-only plugin / project-layer
 *   collisions, the standalone connection probe, the locator-addressed
 *   inspection catalog (plugin entries included), and locator-addressed
 *   OAuth flows keyed by flowId. The managed-server results are mapped back
 *   to the v1 wire shape (config flattened to the top level); the inspection
 *   and auth-status shapes are field-identical between the engines.
 * - `listMcpServers` / `getMcpStartupMetrics` / `reconnectMcpServer` /
 *   `addSessionMcpServer` →
 *   the session scope's `SessionMcpService` (no klient facade exists);
 *   the v2 `McpServerEntry` is field-identical with v1's `McpServerInfo`.
 *   `reconnectMcpServer` with an explicit config and `addSessionMcpServer`
 *   ride `SessionMcpService.upsertServer` on a session-owned runtime
 *   source; both reject sessions created with ephemeral `caller` servers,
 *   and an unpersisted upsert stays scoped to its own session.
 * - `onEvent` / `receiveEvent` → the base class registries, fed by a
 *   per-live-session wiring (`src/v2/session-wiring.ts`) that subscribes
 *   every live agent's `IEventBus` and translates each `DomainEvent` back
 *   into the v1 `Event` shape (`src/v2/event-mapper.ts`); the klient events
 *   hub is deliberately bypassed because its contract registry exposes only
 *   13 of the bus types (no `shell.*`, no `turn.step.*`, ...). The one
 *   v1-visible fact on the process-global `IEventService`
 *   (`session.meta.updated`) is forwarded from a constructor subscription.
 * - `setApprovalHandler` / `setQuestionHandler` → the base class registries,
 *   driven by the same session wiring: v1's push callbacks
 *   (`requestApproval` / `requestQuestion` / `toolCall`) are fed from the v2
 *   interaction kernel's pending set (`onDidChangePending`), and the outcome
 *   is written back through the kernel's `respond`.
 * - `exportSession` → `ISessionExportService` (app scope, the v2 port of v1's
 *   export) through {@link engineAccessor}; `listSkills` → the session
 *   scope's `ISessionSkillCatalog`; `startBtw` → the session scope's
 *   `ISessionBtwService`; `setSwarmMode` / `swarm` → the agent scope's
 *   `IAgentSwarmService` (the v2 port of v1's `SwarmMode`), with `swarm()`
 *   recomposed over the `setSwarmMode` + `prompt` overrides; `setTowerMode` →
 *   the agent scope's `IAgentTowerService`; `getTowerStatus` → the shared
 *   tower status summary reader (v2-only — the base class throws
 *   `not_implemented`).
 *   `toolCall` keeps the base class's "not supported" answer, which the
 *   interaction bridge already relies on.
 */
import { readdir } from 'node:fs/promises';
import { createHash } from 'node:crypto';
import { Readable } from 'node:stream';
import { ISessionMediaStore } from '@moonshot-ai/agent-core-v2/agent/media/sessionMediaStore';
import { buildDaemonFileUrl } from '@moonshot-ai/agent-core-v2/agent/media/mediaRef';
import { join } from 'node:path';

import { workDirToPin } from '@moonshot-ai/agent-core-v2/session/workspaceContext/workspaceRoots';
import { ContextClear } from '@moonshot-ai/agent-core-v2/agent/contextMemory/contextEvents';
import { IEventDispatcher } from '@moonshot-ai/agent-core-v2/state/eventDispatcher';
import { historyEntryFromContext } from '@moonshot-ai/agent-core-v2/agent/loop/history';
import { agentTaskInfo } from '@moonshot-ai/agent-core-v2/features/task/agent/handler';
import type { PromptPredictionCancelReason } from '@moonshot-ai/agent-core-v2/features/promptPrediction/promptPrediction';
import { AgentStatusUpdated } from '@moonshot-ai/agent-core-v2/features/usage/agent/usageEvents';
import { ITowerRateLimitService } from '@moonshot-ai/agent-core-v2/features/tower/towerRateLimit';
import { readTowerStatusSummary } from '@moonshot-ai/agent-core-v2/features/tower/sandbox/ops/statusReader';
import { loadMcpServers } from '@moonshot-ai/agent-core-v2/features/mcp/app/mcpConfig/configLoader';
import { IGitService } from '@moonshot-ai/agent-core-v2/app/git/git';
import { IWorktreeService } from '@moonshot-ai/agent-core-v2/features/worktree/app/worktree';
import type { FsSuggestRequest, FsSuggestResponse, FsSuggestStreamEvent } from '@moonshot-ai/agent-core-v2/project/projectFs/fs';
import { ProjectFsService } from '@moonshot-ai/agent-core-v2/project/projectFs/fsService';
import { ILogService } from '@moonshot-ai/agent-core-v2/_base/log/log';
import { ISessionLockService, sessionOccupiedError } from '@moonshot-ai/agent-core-v2/persistence/interface/sessionLock';
import { ISessionRunGate } from '@moonshot-ai/agent-core-v2/session/sessionActivity/sessionRunGate';
import { IWireService } from '@moonshot-ai/agent-core-v2/wire/wire';
import {
  bootstrap,
  DEFAULT_AGENT_PROFILE_NAME,
  ensureKimiHome,
  ensureMainAgent,
  getOrRestoreAgent,
  reloadOnStale,
  reopenSessionById,
  agentContextOf,
  IAgentChangeNotifierService,
  IAgentConversationUndoService,
  IAgentCronService,
  IAgentFullCompactionService,
  IAgentGoalService,
  IAgentPluginService,
  IAgentLifecycleService,
  IAgentEnvironmentBindingService,
  IAgentEnvironmentService,
  IAgentLoopService,
  IAgentPermissionModeService,
  IAgentPermissionRulesService,
  IAgentPluginCommandService,
  IAgentSwarmService,
  IAgentTaskService,
  ISessionTokenCountingService,
  IAgentToolExecutorService,
  IAgentToolPolicyService,
  IAgentToolRegistryService,
  type HostUiCapability,
  IAgentTowerService,
  IBootstrapService,
  visibilityClientKind,
  type Page,
  IConfigService,
  IOAuthService,
  IEventService,
  IFeedbackService,
  IFlagService,
  IHostEnvironment,
  IHostFileSystem,
  IMcpManagementService,
  ISessionBtwService,
  ISessionContext,
  ISessionWorkdir,
  ISessionExportService,
  ISessionIndex,
  ISessionInitService,
  ISessionManager,
  ISessionMcpHandle,
  SessionMcpService,
  ISessionMetadata,
  ISessionSkillCatalog,
  IAgentTodoService,
  ISessionAdditionalDirs,
  ISessionWorkspaceContext,
  ITelemetryService,
  ISessionActivityView,
  IProjectAliases,
  IProjectInstanceManager,
  IProjectService,
  IProjectSessions,
  IEnvironmentService,
  IEnvironmentDeclarationService,
  closeSessionById,
  followSessionLifecycles,
  getLiveSessionById,
  isError2,
  programForSession,
  environmentEntryInfo,
  snapshotAgentEnvironmentBinding,
  sessionWorktreeProperties,
  worktreeSessionProperties,
  LOCAL_ENVIRONMENT_ID,
  reloadProgramForSession,
  resumeSessionById,
  sessionDirOf,
  projectPersistenceScope,
  logSeed,
  MAIN_AGENT_ID,
  missingConfiguredModelAlias,
  prepareSystemPromptContext,
  PRINT_MAX_TURNS_DEFAULT,
  PRINT_WAIT_CEILING_S_DEFAULT,
  ProfileError,
  ProfileErrors,
  Error2 as V2Error2,
  ErrorCodes as V2ErrorCodes,
  resolveAgentTaskConfig,
  resolveConfigPath,
  resolveKimiHome,
  resolveLoggingConfig,
  shutdownApp,
  resolvePrintBackgroundMode,
  summarizeSkill,
  towerEnterFailureMessage,
  type IAgentScopeHandle,
  type IDisposable,
  type ISessionScopeHandle,
  type McpManagedServer,
  type ProgramDisclosedWorkdir,
  type Scope,
  type ServicesAccessor,
  type SessionSummary as V2SessionSummary,
  type ProjectInstance,
  type ProjectInstanceLease,
  type ClientKind,
  IImageLimitsService,
  ISessionTakeoverService,
  mediaExtensionForMime,
  normalizeImageMime,
  parseImageDataUrl,
  type SessionTakeoverMode,
  type SessionTakeoverResult,
  sessionWarnings,
} from '@moonshot-ai/agent-core-v2';
import {
  RPCError,
  type AgentHandle,
  type Klient,
  type ImportCustomRegistryOptions,
  type ImportCustomRegistryResult,
  type RefreshProviderModelsOptions,
  type RefreshProviderModelsResponse,
} from '@moonshot-ai/klient';
import { RegistryImportError } from '#/catalog';
import { createKlient } from '@moonshot-ai/klient/memory';
import { assertKimiHostIdentity, createKimiDefaultHeaders } from '@moonshot-ai/kimi-code-account';
import { RemoteEnvironmentProviderFactory } from '@moonshot-ai/agent-core-v2/remote';

import type { FeedbackSubmitInput } from '@moonshot-ai/agent-core-v2/features/feedback/feedback';
import { KimiAuthFacade, type KimiAuthIdentityChange } from '#/auth';
import { engineAuthConfigStore } from '#/v2/auth-config-store';
import { ensureConfigFile, HookDefSchema } from '#/config/index';
import type { AgentContextData } from '#/context';
import { ErrorCodes, isKimiErrorCode, KimiError, type KimiErrorCode } from '#/errors';
import type { BetaMasterSwitchState, ExperimentalFeatureState } from '#/flag';
import { KimiHarness } from '#/kimi-harness';
import type { BeginGlobalMcpServerAuthResult } from '#/mcp';
import { noopTelemetryClient } from '#/telemetry';
import {
  SDKRpcClientBase,
  type ActivatePluginCommandRpcInput,
  type ActivateSkillRpcInput,
  type CancelRpcInput,
  type ConfigSectionChange,
  type ImportContextRpcInput,
  type MoveSessionRpcInput,
  type ReconnectMcpServerRpcInput,
  type ReloadSessionRpcInput,
  type RunCommandRpcInput,
  type SessionIdRpcInput,
  type SessionPromptRpcInput,
  type SessionPromptWithSkillsRpcInput,
  type SetSessionModelRpcInput,
  type SetSessionModelRpcResult,
  type SetSessionPermissionRpcInput,
  type SetSessionPlanModeRpcInput,
  type SetSessionSwarmModeRpcInput,
  type SetSessionThinkingRpcInput,
  type SetSessionTowerModeRpcInput,
  type UpdateSessionMetadataRpcInput,
} from '#/rpc';
import type {
  AddAdditionalDirInput,
  AddAdditionalDirResult,
  AgentCommandInfo,
  AgentEnvironmentBinding,
  AppMcpServerInspection,
  BackgroundTaskInfo,
  CapabilityInstallOptions,
  CapabilityStatus,
  CompactOptions,
  CompactResult,
  ConfigDiagnostics,
  CreateGoalInput,
  EditGoalObjectiveInput,
  CreateSessionOptions,
  ExportSessionInput,
  ExportSessionResult,
  FileMeta,
  ForkSessionInput,
  GenerateSessionTitleInput,
  GetConfigOptions,
  GetCronTasksResult,
  GlobalMcpServerAuthStatus,
  GoalSnapshot,
  GoalToolResult,
  JsonObject,
  KimiConfig,
  KimiConfigPatch,
  KimiHarnessOptions,
  KimiHostIdentity,
  InstallPluginInput,
  KimiSshPasswordOptions,
  ListSessionsOptions,
  McpManagedServerInfo,
  McpServerConfig,
  ResumeGoalInput,
  McpServerInfo,
  McpServerLocator,
  McpStartupMetrics,
  McpTestResult,
  OAuthRefreshOutcome,
  PluginCommandDef,
  PluginInfo,
  PluginSummary,
  PromptSubmissionResult,
  ReloadSummary,
  RenameSessionInput,
  ResumeSessionInput,
  ResumedAgentState,
  ResumedSessionSummary,
  SessionPlacement,
  SessionPlan,
  SessionStatus,
  SessionSummary,
  SessionSummaryPage,
  SessionEnvironmentsInfo,
  SessionEnvironmentState,
  SessionTodoItem,
  SessionUsage,
  SkillSummary,
  GitPullRequest,
  GitQueryInput,
  GitStatusSummary,
  SuggestFilesInput,
  SuggestFilesResult,
  SuggestFilesStreamEvent,
  SuggestFilesStreamInput,
  TelemetryClient,
  Unsubscribe,
  PromptInput,
  PromptPart,
  SessionAttachmentContent,
  UploadFileOptions,
  WorkspaceTrustInfo,
  WorkspaceTrustInfoOptions,
} from '#/types';
import {
  diagnosticsToConfigDiagnostics,
  planProviderRemoval,
  resolvedConfigToKimiConfig,
} from '#/v2/config-mapper';
import { translateGlobalEvent } from '#/v2/event-mapper';
import { assertImportFits, buildImportContextMessage } from '#/v2/import-context';
import { foldAgentWireReplay, type FoldedAgentReplay } from '#/v2/resume-replay';
import {
  mcpConfigWithoutName,
  normalizeServerName,
  parseInlineMcpServer,
  parseReconnectMcpServerConfig,
} from '#/v2/global-mcp';
import {
  normalizeWorkDir,
  v2MetaToSessionMeta,
  v2SummaryToSessionSummary,
} from '#/v2/session-mapper';
import { readStatusModelContext, SessionEventWiring } from '#/v2/session-wiring';
import type {
  CreatedWorktree,
  CreateWorktreeInput,
  CreateWorktreeOptions,
  InspectWorktreeRemovalInput,
  RemoveWorktreeInput,
  WorkLocation,
  WorktreeListing,
  WorktreeRemovalCheck,
} from '#/worktree';
import { IProviderCatalogService } from '@moonshot-ai/agent-core-v2/features/providerCatalog/catalog/providerCatalogService';
import { z } from 'zod';

const suggestFilesInputSchema = z.object({
  query: z.string(),
  limit: z.number().int().min(1).max(200).optional(),
  followGitignore: z.boolean().optional(),
  additionalDirs: z.array(z.string()).max(32).optional(),
});

export interface SDKRpcClientV2Options {
  readonly homeDir?: string;
  readonly configPath?: string;
  readonly identity?: KimiHostIdentity;
  /**
   * Explicit skill directories for this process (v1's SDK `skillDirs` /
   * the CLI's `--skills-dir`): when non-empty, default user / project skill
   * discovery is skipped and these directories serve as the user skill
   * source. Passed into the engine through `BootstrapInput.args.skillDirs`.
   */
  readonly skillDirs?: readonly string[];
  readonly agentFiles?: readonly string[];
  readonly nonInteractive?: boolean;
  readonly telemetry?: TelemetryClient;
  readonly onOAuthRefresh?: (outcome: OAuthRefreshOutcome) => void;
  readonly sshPassword?: KimiSshPasswordOptions;
  readonly uiMode?: string;
  /** UI surfaces this host renders; forwarded as `BootstrapInput.args.uiCapabilities`. */
  readonly uiCapabilities?: readonly HostUiCapability[];
  readonly clientKind?: ClientKind;
}

/**
 * The largest `setTimeout` delay before Node's timer overflows into an
 * immediate fire (2^31 - 1 ms ≈ 24.8 days) — the same bound v1's
 * `timeoutOutcome` clamps to.
 */
const MAX_TIMER_DELAY_MS = 0x7fffffff;

interface LeasedWorkdir {
  readonly instance: ProjectInstance;
  readonly workdir: ProgramDisclosedWorkdir;
}

function promptSubmissionResult(result: {
  readonly prompt_id: string;
  readonly created_at: string;
  readonly state: 'running' | 'queued' | 'blocked';
  readonly steered?: boolean;
}): PromptSubmissionResult {
  return {
    promptId: result.prompt_id,
    createdAt: result.created_at,
    state: result.state,
    steered: result.steered === true,
  };
}

function mediaUrlOf(part: Exclude<PromptPart, { type: 'text' }>): string {
  return part.type === 'image_url' ? part.imageUrl.url : part.videoUrl.url;
}

export class SDKRpcClientV2 extends SDKRpcClientBase {
  readonly homeDir: string;
  readonly configPath: string;
  readonly identity: KimiHostIdentity | undefined;
  readonly telemetry: TelemetryClient;
  readonly auth: KimiAuthFacade;
  readonly klient: Klient;

  private readonly app: Scope;
  /**
   * The remote environment provider attach handle (`remote-exec` factory), held
   * as a promise because the constructor is synchronous. Disposed in
   * {@link close} before the app scope; an attach failure degrades to no
   * remote environments instead of killing the client.
   */
  private readonly remoteEnvironmentProvider: Promise<{ dispose(): void | Promise<void> } | undefined>;
  /**
   * The engine's config reads (`get`/`getAll`/`inspect`/`diagnostics`) are
   * synchronous over state that only exists once the initial load settles;
   * unlike the mutating methods they do not await `IConfigService.ready`
   * internally, so every config override below awaits this first. Awaiting
   * the engine's own ready handle (via the accessor) instead of issuing a
   * dummy facade call keeps the reads honest no-ops.
   */
  private readonly configReady: Promise<void>;
  /**
   * Per-session print-steer state for `handlePrintMainTurnCompleted`: v1
   * keeps the deadline/turn counters on the `Session` object, so they reset
   * when the session closes (a resume builds a fresh `Session`); mirrored
   * here by deleting the entry in {@link unwireSession}, which every close
   * path (client, engine, delete) funnels through.
   */
  private readonly printSteerStates = new Map<string, { deadline?: number; turns: number }>();
  /**
   * The provider catalog shares the config service's ready trap: its record
   * reads are synchronous over state that only exists after hydration, and
   * every agent-side model operation (profile bind, `setModel`, capability
   * reads) flows through it. Agent-interaction overrides await this before
   * touching a profile.
   */
  private readonly modelReady: Promise<void>;
  /**
   * Per-live-session event/interaction wirings (`src/v2/session-wiring.ts`):
   * created when a session materializes through this client (create / resume /
   * fork / reload), dropped on close (ours or the engine's). Each wiring feeds
   * the base class's event listeners from the session's per-agent event buses
   * and bridges its pending approvals / questions / user-tool calls to the
   * registered handlers.
   */
  private readonly sessionWirings = new Map<string, SessionEventWiring>();
  /**
   * Per-session serialization for the operations that change a session's
   * live ownership: the temporary resume→act→close paths (`renameSession`,
   * `generateSessionTitle`) and the public `resumeSession` / `closeSession`
   * / `reloadSession`. Chaining them through one queue per session id makes
   * the handoff atomic — a public resume either lands first (the temporary
   * path then reuses the live handle and leaves it open) or waits for the
   * temporary close to finish and materializes a fresh scope, so a caller
   * can never receive a handle whose close is already in flight.
   */
  private readonly sessionAccessQueues = new Map<string, Promise<void>>();
  /** App-scope subscriptions (global event forwarding, lifecycle tracking), disposed in {@link close}. */
  private readonly appSubscriptions: IDisposable[] = [];

  constructor(options: SDKRpcClientV2Options = {}) {
    super();
    this.identity =
      options.identity === undefined ? undefined : assertKimiHostIdentity(options.identity);
    this.homeDir = resolveKimiHome(options.homeDir);
    this.configPath = resolveConfigPath({
      homeDir: this.homeDir,
      configPath: options.configPath,
    });
    ensureKimiHome(this.homeDir);
    this.telemetry = options.telemetry ?? noopTelemetryClient;
    let notifyIdentityChanged: (change: KimiAuthIdentityChange) => void = () => {};
    this.auth = new KimiAuthFacade({
      homeDir: this.homeDir,
      configPath: this.configPath,
      configStore: engineAuthConfigStore(this.configPath, () => this.app.accessor.get(IConfigService)),
      identity: this.identity,
      onRefresh: options.onOAuthRefresh,
      onIdentityChanged: (change) => notifyIdentityChanged(change),
      telemetry: this.telemetry,
    });

    const identity = assertKimiHostIdentity(this.identity);
    const { app } = bootstrap(
      {
        homeDir: this.homeDir,
        configPath: this.configPath,
        clientIdentity: identity,
        args: {
          requestHeaders: createKimiDefaultHeaders({ homeDir: this.homeDir, ...identity }),
          skillDirs: options.skillDirs,
          agentFiles: options.agentFiles,
          nonInteractive: options.nonInteractive,
          uiCapabilities: options.uiCapabilities,
          clientKind: options.clientKind,
        },
      },
      [...logSeed(resolveLoggingConfig({ homeDir: this.homeDir, env: process.env }))],
    );
    this.app = app;
    notifyIdentityChanged = (change) => {
      const oauth = app.accessor.get(IOAuthService);
      const notify = () => oauth.notifyIdentityChanged({
        provider: change.providerName,
        kind: change.kind,
      });
      if (change.kind === 'logged_out') {
        notify();
        return;
      }
      void app.accessor.get(IConfigService).reload().catch(() => undefined).then(notify);
    };
    this.remoteEnvironmentProvider = app.accessor
      .get(IEnvironmentService)
      .addProvider(
        new RemoteEnvironmentProviderFactory({
          clientVersion: identity.version,
          sshPassword: options.sshPassword,
        }),
      )
      .catch((error) => {
        app.accessor.get(ILogService).warn('remote environment provider attach failed', { error });
        return undefined;
      });
    this.klient = createKlient({ scope: app });
    this.configReady = Promise.all([
      app.accessor.get(IConfigService).ready,
      app.accessor.get(IFlagService).ready,
    ]).then(() => {});
    this.installEngineTelemetry(options.telemetry);
    this.modelReady = Promise.all([
      this.configReady,
      app.accessor.get(IProviderCatalogService).ready,
    ]).then(() => undefined);
    this.appSubscriptions.push(
      this.app.accessor.get(IEventService).subscribe((event) => {
        const translated = translateGlobalEvent(event);
        if (translated !== undefined) this.receiveEvent(translated);
      }),
      followSessionLifecycles(this.app.accessor, (service) =>
        service.onDidCloseSession((closed) => {
          this.unwireSession(closed.sessionId);
        }),
      ),
    );
  }

  async ensureConfigFile(): Promise<void> {
    await ensureConfigFile(this.configPath);
    if (process.platform === 'win32') {
      await this.app.accessor.get(IHostEnvironment).ready;
    }
  }

  async close(): Promise<void> {
    for (const wiring of this.sessionWirings.values()) {
      wiring.dispose();
    }
    this.sessionWirings.clear();
    for (const subscription of this.appSubscriptions) {
      subscription.dispose();
    }
    await this.klient.close();
    await shutdownApp(this.app, {
      beforeDispose: async () => {
        const remoteEnvironmentProvider = await this.remoteEnvironmentProvider;
        await remoteEnvironmentProvider?.dispose();
      },
    });
  }

  /**
   * Forward engine telemetry to the host-supplied client. Without this the
   * client only served `KimiHarness`-level events and every engine-side event
   * (`track2` facts from agent/session scopes) was dropped on the v2 route.
   * The v1 `TelemetryClient` is wrapped into the engine appender record shape
   * (event + ambient context + final properties). The `telemetry` config
   * section gates engine events the same way the v2 print runner gates them;
   * the host keeps owning the client's lifecycle (flush / shutdown stay with
   * the host, matching the v1 core's arrangement).
   *
   * The engine's own `session_started` is forwarded unless
   * {@link suppressEngineSessionStarted} was called — see its doc for why the
   * harness-assembled client drops that row.
   */
  private installEngineTelemetry(client: TelemetryClient | undefined): void {
    if (client === undefined) return;
    const telemetry = this.app.accessor.get(ITelemetryService);
    telemetry.addAppender({
      track: (record) => {
        if (this.engineSessionStartedSuppressed && record.event === 'session_started') return;
        client.track(record.event, record.properties);
      },
    });
    void this.configReady.then(() => {
      telemetry.setEnabled(this.engineAccessor.get(IConfigService).get('telemetry') !== false);
    });
  }

  private engineSessionStartedSuppressed = false;

  /**
   * Drop the engine's own `session_started` from telemetry forwarding. Called
   * by `createKimiHarness` at assembly time: the harness emits that event
   * for every session it opens (create / resume / reload / fork) with the
   * richer client-attribution schema, so the engine's
   * `{resumed, experimental_flags}` copy would double-count every open.
   * Direct `SDKRpcClientV2` consumers never call this and keep the engine row
   * — it is their only `session_started` producer. Hosts without a harness
   * (run-v2-print, kap-server) wire their own appenders and are unaffected
   * either way.
   */
  suppressEngineSessionStarted(): void {
    this.engineSessionStartedSuppressed = true;
  }

  /**
   * Exposed experimental flag ids in the `session_started` wire shape (sorted,
   * comma-joined), read live from the in-process engine's flag service. The
   * harness-side `session_started` row merges this so both producers of the
   * event carry the same flag dimension. Exposure is the flag system's own
   * notion (`IFlagService.exposedIds`): a flag that is enabled but not yet
   * active in this process (e.g. its feature assembles at App construction)
   * does not count.
   */
  enabledExperimentalFlags(): string {
    return this.engineAccessor.get(IFlagService).exposedIds().toSorted().join(',');
  }

  experimentalBetaEnabled(): boolean {
    return this.engineAccessor.get(IFlagService).betaState().enabled;
  }

  /**
   * Escape hatch to the in-process engine's app-scope service accessor, for
   * SDK methods whose capability exists in agent-core-v2 but is not (yet)
   * exposed through the klient facade. This is a deliberate migration
   * pressure valve, not a new public API direction:
   * - it only exists because this client owns the bootstrapped `Scope` —
   *   there is nothing equivalent on a remote (ipc) transport, so anything
   *   built on it is in-process-only by construction;
   * - it resolves App-scope services only. Session/agent services need their
   *   own scope handles (via the lifecycle services), not this accessor;
   * - every use should name the klient facade method it stands in for, and
   *   move onto the facade once one exists. Remove when the migration ends.
   */
  get engineAccessor(): ServicesAccessor {
    return this.app.accessor;
  }

  override async getExperimentalFeatures(): Promise<readonly ExperimentalFeatureState[]> {
    return this.klient.global.flags.list();
  }

  override async getExperimentalBetaState(): Promise<BetaMasterSwitchState> {
    return this.klient.global.flags.betaState();
  }

  /**
   * `uploadFile` → `klient.global.files.save` (the app-scope `IFileService`).
   * The SDK's single `name` doubles as the engine's `filename`; the engine's
   * `SaveOptions.name` (display name) defaults to it.
   */
  override async uploadFile(data: Uint8Array, options: UploadFileOptions): Promise<FileMeta> {
    return this.klient.global.files.save({
      data,
      filename: options.name,
      mimeType: options.mimeType,
      expiresInSec: options.expiresInSec,
    });
  }

  override async attachFile(input: { sessionId: string; data: Uint8Array; options: Pick<UploadFileOptions, 'name' | 'mimeType'> }): Promise<string> {
    const store = this.requireLiveSession(input.sessionId).accessor.get(ISessionMediaStore);
    const mimeType = input.options.mimeType ?? 'application/octet-stream';
    const fileId = `f_attachment_${createHash('sha256').update(mimeType).update('\0').update(input.data).digest('hex')}`;
    await store.materialize({
      fileId, size: input.data.length, name: input.options.name, mimeType,
      stream: () => Readable.from([input.data]),
    });
    return buildDaemonFileUrl(fileId);
  }

  override async readAttachment(input: { sessionId: string; fileId: string }): Promise<SessionAttachmentContent | undefined> {
    const store = this.requireLiveSession(input.sessionId).accessor.get(ISessionMediaStore);
    const file = await store.open(input.fileId);
    if (file === undefined) return undefined;
    const chunks: Buffer[] = [];
    for await (const chunk of file.stream()) chunks.push(Buffer.from(chunk));
    return { data: Buffer.concat(chunks), mimeType: file.mediaType, name: file.name };
  }

  private async materializeInlineMedia(sessionId: string, parts: PromptInput): Promise<PromptInput> {
    if (!parts.some((part) => part.type !== 'text' && mediaUrlOf(part).startsWith('data:'))) {
      return parts;
    }
    const out: PromptPart[] = [];
    for (const part of parts) {
      if (part.type === 'text') {
        out.push(part);
        continue;
      }
      const parsed = parseImageDataUrl(mediaUrlOf(part));
      if (parsed === null) {
        out.push(part);
        continue;
      }
      const mimeType = normalizeImageMime(parsed.mimeType);
      try {
        const url = await this.attachFile({
          sessionId,
          data: Buffer.from(parsed.base64, 'base64'),
          options: { name: `attachment${mediaExtensionForMime(mimeType) ?? ''}`, mimeType },
        });
        out.push(
          part.type === 'image_url'
            ? { ...part, imageUrl: { ...part.imageUrl, url } }
            : { ...part, videoUrl: { ...part.videoUrl, url } },
        );
      } catch {
        out.push(part);
      }
    }
    return out;
  }

  override async deleteFile(fileId: string): Promise<void> {
    return this.klient.global.files.delete(fileId);
  }

  /**
   * Session-less working-directory acquisition shared by the workspace query
   * surfaces: normalize, reject a missing / non-directory path (the
   * `POST /workspaces` rule), then lease the project the directory resolves
   * to together with the view a new session started there would run in.
   */
  private async withWorkdir<T>(
    operation: string,
    workDir: string,
    use: (leased: LeasedWorkdir) => Promise<T>,
  ): Promise<T> {
    const dir = normalizeRequiredWorkDir(operation, workDir);
    await assertUsableWorkDir(this.engineAccessor.get(IHostFileSystem), dir);
    const lease = await this.engineAccessor.get(IProjectInstanceManager).acquire({ cwd: dir });
    return this.leaseWorkdir(lease, dir, use);
  }

  private async isMissingWithoutProject(dir: string): Promise<boolean> {
    const stat = await this.engineAccessor.get(IHostFileSystem).stat(dir).catch(() => undefined);
    if (stat !== undefined) return false;
    return (await this.engineAccessor.get(IProjectService).peekImplicit(dir)).project === undefined;
  }

  private async leaseWorkdir<T>(
    lease: ProjectInstanceLease,
    dir: string,
    use: (leased: LeasedWorkdir) => Promise<T>,
  ): Promise<T> {
    const { instance } = lease;
    try {
      const pinned = workDirToPin(dir, instance.root);
      const workdir = await instance.program.acquireWorkdir('local', pinned ?? instance.root, pinned === undefined);
      try {
        return await use({ instance, workdir });
      } finally {
        workdir.dispose();
      }
    } finally {
      lease.dispose();
    }
  }

  /**
   * Through the working-directory view's `IWorkspaceSkillCatalog` — the
   * engine's own merged view (builtin / user / explicit / extra /
   * workspace-root / plugin), so the session-less list matches what a session
   * started in `workDir` would serve.
   */
  override async listWorkspaceSkills(workDir: string): Promise<readonly SkillSummary[]> {
    return this.withWorkdir('listWorkspaceSkills', workDir, async ({ workdir }) => {
      await workdir.skills.ready;
      return workdir.skills.catalog.listSkills().map(summarizeSkill);
    });
  }

  override async getWorkspaceAdditionalDirs(workDir: string): Promise<readonly string[]> {
    const dir = normalizeRequiredWorkDir('getWorkspaceAdditionalDirs', workDir);
    if (await this.isMissingWithoutProject(dir)) return [];
    const lease = await this.engineAccessor.get(IProjectInstanceManager).acquire({ cwd: dir });
    return this.leaseWorkdir(lease, dir, async ({ workdir }) => {
      await workdir.dirs.ready;
      return [...workdir.dirs.additionalDirs];
    });
  }

  /**
   * The same engine suggest the kap-server `fs:suggest` routes serve (fuzzy
   * scoring, directories included, gitignore respected), either through the
   * workspace instance's local fs or a live session's own working directory.
   */
  override async suggestFiles(workDir: string, input: SuggestFilesInput): Promise<SuggestFilesResult | undefined> {
    let final: SuggestFilesResult | undefined;
    for await (const event of this.suggestFilesStream(workDir, input)) {
      if (event.phase === 'final') {
        final = { items: event.items, truncated: event.truncated };
      }
    }
    return final;
  }

  override async *suggestFilesStream(
    workDir: string,
    input: SuggestFilesStreamInput,
  ): AsyncGenerator<SuggestFilesStreamEvent> {
    const parsed = suggestFilesInputSchema.safeParse(input);
    if (!parsed.success) {
      const issue = parsed.error.issues[0];
      const where = issue !== undefined && issue.path.length > 0 ? `${String(issue.path[0])}: ` : '';
      throw new KimiError(
        ErrorCodes.REQUEST_INVALID,
        `suggestFiles ${where}${issue?.message ?? 'invalid input'}`,
      );
    }
    const request: FsSuggestRequest = {
      query: parsed.data.query,
      limit: parsed.data.limit ?? 50,
      follow_gitignore: parsed.data.followGitignore ?? true,
      show_hidden: false,
    };
    const signal = input.signal;
    const streamFs = async function* (
      fs: {
        suggest(req: FsSuggestRequest, signal?: AbortSignal): Promise<FsSuggestResponse>;
        suggestStream?(req: FsSuggestRequest, signal?: AbortSignal): AsyncIterable<FsSuggestStreamEvent>;
      },
    ): AsyncGenerator<SuggestFilesStreamEvent> {
      const toResult = (result: FsSuggestResponse): SuggestFilesResult => ({
        items: result.items.map((item) => ({
          path: item.path,
          name: item.name,
          kind: item.kind,
          matchPositions: item.match_positions,
        })),
        truncated: result.truncated,
      });
      if (fs.suggestStream === undefined) {
        const result = await fs.suggest(request, signal);
        if (!signal?.aborted) yield { phase: 'final', ...toResult(result) };
        return;
      }
      for await (const event of fs.suggestStream(request, signal)) {
        if (signal?.aborted) return;
        yield { phase: event.phase, ...toResult(event.response) };
      }
    };

    if (input.sessionId !== undefined) {
      yield* streamFs(this.requireLiveSession(input.sessionId).accessor.get(ISessionWorkdir).fs);
      return;
    }

    const dir = normalizeRequiredWorkDir('suggestFilesStream', workDir);
    await assertUsableWorkDir(this.engineAccessor.get(IHostFileSystem), dir);
    const lease = await this.engineAccessor.get(IProjectInstanceManager).acquire({ cwd: dir });
    try {
      const { instance } = lease;
      const pinned = workDirToPin(dir, instance.root);
      const workdir = await instance.program.acquireWorkdir('local', pinned ?? instance.root, pinned === undefined);
      try {
        const extraDirs = parsed.data.additionalDirs ?? [];
        if (extraDirs.length === 0) {
          yield* streamFs(workdir.fs);
          return;
        }
        await workdir.dirs.ready;
        const resolvedExtraDirs = await workdir.localConfig.resolveAdditionalDirs(dir, extraDirs);
        const scopedFs = new ProjectFsService(
          { workspaceId: instance.id, cwd: dir },
          { primary: dir, additionalDirs: [...new Set([...workdir.dirs.additionalDirs, ...resolvedExtraDirs])] },
          workdir.hostFs,
          this.engineAccessor.get(IEnvironmentService),
          this.engineAccessor.get(ITelemetryService),
          instance.program.git,
        );
        yield* streamFs(scopedFs);
      } finally {
        workdir.dispose();
      }
    } finally {
      lease.dispose();
    }
  }

  /**
   * The same engine git status the kap-server `fs:git_status` route serves:
   * a live session's working directory on the session's own environment, or
   * `workDir` on the local machine. The pull request is read separately so a
   * slow `gh` never delays the status.
   */
  override async getGitStatus(workDir: string, input: GitQueryInput): Promise<GitStatusSummary | null> {
    const status = await nullWhenGitUnavailable(
      input.sessionId !== undefined
        ? this.requireLiveSession(input.sessionId).accessor.get(ISessionWorkdir).fs.gitStatus({ include_pull_request: false })
        : this.engineAccessor.get(IGitService).status(normalizeRequiredWorkDir('getGitStatus', workDir), { includePullRequest: false }),
    );
    if (status === null) return null;
    return {
      branch: status.branch,
      dirty: Object.keys(status.entries).length > 0,
      ahead: status.ahead,
      behind: status.behind,
      additions: status.additions,
      deletions: status.deletions,
    };
  }

  override async getGitPullRequest(workDir: string, input: GitQueryInput): Promise<GitPullRequest | null> {
    return nullWhenGitUnavailable(
      input.sessionId !== undefined
        ? this.requireLiveSession(input.sessionId).accessor.get(ISessionWorkdir).fs.pullRequest({})
        : this.engineAccessor.get(IGitService).pullRequest(normalizeRequiredWorkDir('getGitPullRequest', workDir)),
    );
  }

  override async resolveWorkLocation(cwd: string): Promise<WorkLocation> {
    const resolved = normalizeRequiredWorkDir('resolveWorkLocation', cwd);
    await this.configReady;
    return withKimiErrors(this.engineAccessor.get(IWorktreeService).locate(resolved));
  }

  override async listWorktrees(cwd: string): Promise<WorktreeListing> {
    await this.configReady;
    return withKimiErrors(this.engineAccessor.get(IWorktreeService).list(normalizeRequiredWorkDir('listWorktrees', cwd)));
  }

  override async createWorktree(input: CreateWorktreeInput, options?: CreateWorktreeOptions): Promise<CreatedWorktree> {
    const cwd = normalizeRequiredWorkDir('createWorktree', input.cwd);
    await this.configReady;
    return withKimiErrors(this.engineAccessor.get(IWorktreeService).create({ ...input, cwd }, options));
  }

  override async inspectWorktreeRemoval(input: InspectWorktreeRemovalInput): Promise<WorktreeRemovalCheck> {
    return withKimiErrors(this.engineAccessor.get(IWorktreeService).inspectRemoval(input));
  }

  override async removeWorktree(input: RemoveWorktreeInput): Promise<void> {
    await this.configReady;
    await withKimiErrors(this.engineAccessor.get(IWorktreeService).remove(input));
  }

  /**
   * klient has no workspace-trust facade; composed directly from the engine
   * via {@link engineAccessor}: the project `workDir` resolves to (the same
   * resolver `createSession` runs) decides trust and names `projectRoot`, and
   * the disclosure of what trusting would activate describes a new local
   * session started in `workDir`, or at the explicit local environment cwd,
   * computed inside the engine by `WorkspaceTrustDisclosureService`. With `sessionId` both come from the
   * session instead: the project it is kept in, and the directory it runs in.
   * A disclosure that fails, such as on an unreachable environment, becomes a
   * warning; only an unreadable project or trust record rejects.
   */
  override async getWorkspaceTrustInfo(
    workDir: string,
    options?: WorkspaceTrustInfoOptions,
  ): Promise<WorkspaceTrustInfo> {
    return this.withTrustTarget('getWorkspaceTrustInfo', workDir, options?.sessionId, async (lease) => {
      const projectRoot = lease.instance.root;
      if (await lease.instance.program.trust.get()) {
        return { trusted: true, projectRoot, ...NOTHING_GATED };
      }
      try {
        return { trusted: false, projectRoot, ...(await this.describeGatedActivation(workDir, options, lease)) };
      } catch {
        return { trusted: false, projectRoot, ...NOTHING_GATED, warnings: ['Could not inspect project settings.'] };
      }
    });
  }

  private async describeGatedActivation(
    workDir: string,
    options: WorkspaceTrustInfoOptions | undefined,
    { instance, workdir }: LeasedWorkdir,
  ): Promise<Omit<WorkspaceTrustInfo, 'trusted' | 'projectRoot'>> {
    const environment = options?.environmentId === undefined
      ? undefined
      : await this.resolveSessionEnvironment({
          workDir,
          environmentId: options.environmentId,
          environmentCwd: options.environmentCwd,
        });
    const local = environment === undefined || environment.environmentId === 'local';
    const baseDir = environment?.cwd ?? normalizeRequiredWorkDir('getWorkspaceTrustInfo', workDir);
    let additionalDirs = options?.additionalDirs;
    let pendingAdditionalDirsResolved = false;
    if (environment !== undefined && additionalDirs !== undefined) {
      const environmentWorkdir = await instance.program.acquireWorkdir(
        environment.environmentId,
        environment.cwd ?? baseDir,
        local,
        workdir.dirs.primary,
      );
      try {
        const resolved = await environmentWorkdir.localConfig.resolveAdditionalDirs(
          environment.cwd ?? baseDir,
          additionalDirs,
        );
        additionalDirs = await Promise.all(
          resolved.map(async (dir) => {
            try {
              return await environmentWorkdir.hostFs.realpath(dir);
            } catch {
              return dir;
            }
          }),
        );
        pendingAdditionalDirsResolved = true;
      } finally {
        environmentWorkdir.dispose();
      }
    }
    const savedDirs = await this.openableSavedDirs(options?.sessionId, workdir);
    if (savedDirs.length > 0) additionalDirs = [...(additionalDirs ?? []), ...savedDirs];
    const activation = await workdir.trustDisclosure.describeGatedActivation(
      additionalDirs,
      baseDir,
      pendingAdditionalDirsResolved,
      await instance.program.effectiveMcpWorkDir(local && options?.sessionId === undefined ? baseDir : workdir.dirs.primary),
    );
    return {
      gatedMcpServers: activation.mcpServers,
      gatedAdditionalDirs: activation.additionalDirs,
      additionalDirSources: activation.additionalDirSources,
      warnings: activation.warnings,
      instructionSources: activation.instructionSources,
    };
  }

  private async openableSavedDirs(
    sessionId: string | undefined,
    workdir: LeasedWorkdir['workdir'],
  ): Promise<readonly string[]> {
    if (sessionId === undefined) return [];
    const summary = await this.engineAccessor.get(ISessionIndex).get(sessionId);
    if ((summary?.environmentId ?? 'local') !== 'local') return [];
    const dirs = summary?.additionalDirs ?? [];
    const openable = await Promise.all(
      dirs.map((dir) => workdir.hostFs.stat(dir).then((entry) => entry.isDirectory, () => false)),
    );
    return dirs.filter((_, index) => openable[index]);
  }

  /**
   * klient has no workspace-trust facade; see {@link getWorkspaceTrustInfo}.
   * Trust is recorded for the project `workDir` resolves to, or the one
   * `sessionId` belongs to, on its primary directory. The flip fires
   * `IWorkspaceTrust.onDidChange`, which makes the engine's
   * `workspaceMcpConfig` reload with project files included — project MCP
   * servers connect live, no restart needed.
   */
  override async trustWorkspace(
    workDir: string,
    options?: Pick<WorkspaceTrustInfoOptions, 'sessionId'>,
  ): Promise<void> {
    await this.withTrustTarget('trustWorkspace', workDir, options?.sessionId, async ({ instance }) => {
      await instance.program.trust.trust();
    });
  }

  private async withTrustTarget<T>(
    operation: string,
    workDir: string,
    sessionId: string | undefined,
    use: (leased: LeasedWorkdir) => Promise<T>,
  ): Promise<T> {
    return sessionId === undefined
      ? this.withWorkdir(operation, workDir, use)
      : this.withSessionWorkdir(sessionId, use);
  }

  /**
   * Lease the project a session is kept in, together with the local view of
   * the directory it was started in, or the root view for a session that
   * follows the primary directory.
   */
  private async withSessionWorkdir<T>(
    sessionId: string,
    use: (leased: LeasedWorkdir) => Promise<T>,
  ): Promise<T> {
    const summary = await this.engineAccessor.get(ISessionIndex).get(sessionId);
    if (summary === undefined) throw SDKRpcClientV2.sessionNotFound(sessionId);
    const lease = await programForSession(this.engineAccessor, sessionId).catch((error: unknown) => {
      throw restateEngineError(error);
    });
    if (lease === undefined) throw SDKRpcClientV2.sessionNotFound(sessionId);
    return this.leaseWorkdir(lease, summary.cwd ?? lease.instance.root, use);
  }

  /**
   * The same resolver `createSession` runs, without opening the project. Only
   * a new project is written to the catalog: a project that already exists
   * keeps its last-opened time, because nothing was opened.
   */
  override async resolveSessionPlacement(workDir: string): Promise<SessionPlacement> {
    const dir = normalizeRequiredWorkDir('resolveSessionPlacement', workDir);
    await assertUsableWorkDir(this.engineAccessor.get(IHostFileSystem), dir);
    const workspaces = this.engineAccessor.get(IProjectService);
    const project = (await workspaces.peekImplicit(dir)).project ?? (await workspaces.resolveImplicit(dir));
    return { projectId: project.id, projectRoot: project.root, workDir: dir, environmentCwd: workDirToPin(dir, project.root) };
  }

  /**
   * v1 returns the whole config.toml document as one `KimiConfig`; v2
   * resolves the same file per config domain. `getAll()` is the effective
   * view (file + env overlays + section defaults), which matches v1's
   * runtime config (`loadRuntimeConfigSafe` + the KIMI_MODEL_* overlay);
   * `reload` mirrors v1's re-read-from-disk option.
   */
  override async getConfig(options?: GetConfigOptions): Promise<KimiConfig> {
    await this.configReady;
    if (options?.reload) {
      await this.klient.global.config.reload();
    }
    return resolvedConfigToKimiConfig(await this.klient.global.config.getAll());
  }

  override async getConfigDiagnostics(): Promise<ConfigDiagnostics> {
    await this.configReady;
    return diagnosticsToConfigDiagnostics(await this.klient.global.config.diagnostics());
  }

  override onConfigSectionChanged(
    listener: (change: ConfigSectionChange) => void,
  ): Unsubscribe {
    const subscription = this.klient.events.on('config.sectionChanged', listener);
    return () => {
      subscription.dispose();
    };
  }

  override onConfigDiagnosticsChanged(
    listener: (diagnostics: ConfigDiagnostics) => void,
  ): Unsubscribe {
    const subscription = this.klient.events.on('config.diagnosticsChanged', (diagnostics) => {
      listener(diagnosticsToConfigDiagnostics(diagnostics));
    });
    return () => {
      subscription.dispose();
    };
  }

  /**
   * A v1 patch is one deep-merge over the whole document; v2 deep-merges
   * per domain with the same plain-object-recursive / array-replace
   * semantics, so the patch fans out one `config.set` per top-level field.
   * Unknown-to-v2 fields (`yolo`, `planMode`, `telemetry`, ...) persist as
   * unregistered pass-through domains, like v1's schema keeping them.
   */
  override async setConfig(patch: KimiConfigPatch): Promise<KimiConfig> {
    await this.configReady;
    for (const [domain, domainPatch] of Object.entries(patch)) {
      if (domainPatch === undefined) continue;
      await this.klient.global.config.set({ domain, patch: domainPatch });
    }
    return this.getConfig();
  }

  /**
   * v1's removal cascades: the provider entry, every model pointing at it,
   * and the default pointers when they dangle. The engine's own
   * `kosong.removeProvider` only clears the default-provider pointer, so the
   * full v1 cascade is computed from the user-layer values (see
   * `planProviderRemoval`) and persisted as ONE atomic multi-section
   * replace — the same single-write shape as v1's `removeKimiProvider`, so a
   * process exit can never leave the file in a halfway-cascaded state. The
   * `[secondary_model]` section is left alone on purpose: an entry whose
   * model no longer resolves fails pool validation on the next session
   * create, surfacing a named error instead of silently rewriting the
   * user's configuration.
   */
  override async removeProvider(providerId: string): Promise<KimiConfig> {
    await this.configReady;
    const [providers, providerRegistries, models, defaultModel, defaultProvider] = await Promise.all([
      this.klient.global.config.inspect<Record<string, unknown>>('providers'),
      this.klient.global.config.inspect<Record<string, unknown>>('providerRegistries'),
      this.klient.global.config.inspect<Record<string, Record<string, unknown>>>('models'),
      this.klient.global.config.inspect<string>('defaultModel'),
      this.klient.global.config.inspect<string>('defaultProvider'),
    ]);
    const plan = planProviderRemoval({
      providers: providers.userValue,
      providerRegistries: providerRegistries.userValue,
      models: models.userValue,
      defaultModel: defaultModel.userValue,
      defaultProvider: defaultProvider.userValue,
      providerId,
    });
    const sections: Record<string, unknown> = {
      providers: plan.providers,
      models: plan.models,
    };
    if (plan.providerRegistries !== undefined) {
      sections['providerRegistries'] = plan.providerRegistries;
    }
    if (plan.clearDefaultModel) {
      sections['defaultModel'] = undefined;
    }
    if (plan.clearDefaultProvider) {
      sections['defaultProvider'] = undefined;
    }
    await this.klient.global.config.replaceSections({ sections });
    return this.getConfig();
  }

  override async importCustomRegistry(
    options: ImportCustomRegistryOptions,
  ): Promise<ImportCustomRegistryResult> {
    await this.configReady;
    try {
      return await this.klient.global.kosong.importCustomRegistry(options);
    } catch (error) {
      if (!(error instanceof RPCError)) throw error;
      const details = error.details as Record<string, unknown> | undefined;
      const phase = details?.['phase'];
      throw new RegistryImportError(
        error.message,
        phase === 'fetch' || phase === 'empty' ? phase : 'apply',
        typeof details?.['status'] === 'number' ? details['status'] : undefined,
      );
    }
  }

  override async refreshProviderModels(
    options?: RefreshProviderModelsOptions,
  ): Promise<RefreshProviderModelsResponse> {
    await this.configReady;
    return this.klient.global.kosong.refreshProviders(options);
  }

  override async listPlugins(): Promise<readonly PluginSummary[]> {
    return this.klient.global.plugins.list();
  }

  override async installPlugin(input: string | InstallPluginInput): Promise<PluginSummary> {
    return this.klient.global.plugins.install(input);
  }

  override async setPluginEnabled(id: string, enabled: boolean): Promise<void> {
    return this.klient.global.plugins.setEnabled({ id, enabled });
  }

  override async setPluginMcpServerEnabled(
    id: string,
    server: string,
    enabled: boolean,
  ): Promise<void> {
    return this.klient.global.plugins.setMcpServerEnabled({ id, server, enabled });
  }

  override async removePlugin(id: string): Promise<void> {
    return this.klient.global.plugins.remove(id);
  }

  override async reloadPlugins(): Promise<ReloadSummary> {
    const summary = await this.klient.global.plugins.reload();
    await this.refreshPluginSessionStarts();
    return summary;
  }

  override async getPluginInfo(id: string): Promise<PluginInfo> {
    const info = await this.klient.global.plugins.info(id);
    const manifest =
      info.manifest === undefined
        ? undefined
        : {
            ...info.manifest,
            hooks: info.manifest.hooks?.filter((hook) =>
              (HookDefSchema.shape.event.options as readonly string[]).includes(hook.event),
            ) as NonNullable<PluginInfo['manifest']>['hooks'],
          };
    return { ...info, manifest };
  }

  /**
   * Capability surface (v2-only): built-in product capabilities (kimi-cu,
   * kimi-webbridge) with layered readiness and idempotent installs. v1 has
   * no capability domain, so these stay off the shared base — callers
   * feature-detect via `in` before use.
   */
  async listCapabilities(): Promise<readonly CapabilityStatus[]> {
    return this.klient.global.capabilities.list();
  }

  async getCapability(id: string): Promise<CapabilityStatus> {
    return this.klient.global.capabilities.get(id);
  }

  async installCapability(id: string, options?: CapabilityInstallOptions): Promise<CapabilityStatus> {
    return this.klient.global.capabilities.install(id, options);
  }

  /**
   * Scope gap: v1 answers from the session's creation-time snapshot of the
   * enabled plugin commands, while the v2 engine only exposes the app-global
   * live view (`pluginService.listPluginCommands`), so the sessionId is
   * ignored here. The two agree for any session created after the last
   * plugin change; a v1 session predating an install/toggle goes stale where
   * v2 stays live.
   */
  override async listPluginCommands(
    _input: SessionIdRpcInput,
  ): Promise<readonly PluginCommandDef[]> {
    return this.listPluginCommandsGlobal();
  }

  /** App-global live view of the enabled plugin commands, no session required. */
  override async listPluginCommandsGlobal(): Promise<readonly PluginCommandDef[]> {
    return this.klient.global.plugins.listCommands();
  }

  private liveSession(sessionId: string): ISessionScopeHandle | undefined {
    return getLiveSessionById(this.engineAccessor, sessionId);
  }

  /**
   * Runs `work` after every previously queued operation on the same session
   * settles; different sessions still run in parallel. The map entry drops
   * itself once the queue drains.
   */
  private runSessionAccess<T>(sessionId: string, work: () => Promise<T>): Promise<T> {
    const previous = this.sessionAccessQueues.get(sessionId) ?? Promise.resolve();
    const run = previous.then(work, work);
    const tail = run.then(
      () => undefined,
      () => undefined,
    );
    this.sessionAccessQueues.set(sessionId, tail);
    void tail.then(() => {
      if (this.sessionAccessQueues.get(sessionId) === tail) {
        this.sessionAccessQueues.delete(sessionId);
      }
    });
    return run;
  }

  /**
   * Multi-key variant of {@link runSessionAccess}: acquires the queues in
   * sorted order so concurrent multi-key operations (fork A→B vs fork B→A)
   * cannot deadlock.
   */
  private runSessionAccessAll<T>(sessionIds: readonly string[], work: () => Promise<T>): Promise<T> {
    const keys = [...new Set(sessionIds)].toSorted();
    let chained: () => Promise<T> = work;
    for (const key of [...keys].toReversed()) {
      const inner = chained;
      chained = () => this.runSessionAccess(key, inner);
    }
    return chained();
  }

  /**
   * Runs `action` against the session without changing its live footprint: a
   * session that is already live (publicly resumed or created through this
   * client) is used in place and left open, while a cold session is resumed
   * for the duration of the action and closed again. Only safe inside
   * {@link runSessionAccess} — the queue is what makes the resume/close pair
   * atomic against the public lifecycle operations.
   */
  private async withTemporarySession<T>(
    sessionId: string,
    action: () => Promise<T>,
  ): Promise<T> {
    if (this.liveSession(sessionId) !== undefined) return action();
    try {
      const handle = await resumeSessionById(this.engineAccessor, sessionId);
      if (handle === undefined) throw SDKRpcClientV2.sessionNotFound(sessionId);
      try {
        return await action();
      } finally {
        await closeSessionById(this.engineAccessor, sessionId);
      }
    } catch (error) {
      throw restateEngineError(error);
    }
  }

  /**
   * Runs a call that may start a session run. When another client updated the
   * session (`session.stale`), the engine reloads it from disk, this client
   * re-wires it and lets the host refresh through the stale-reload handler,
   * then the call is retried once (or rejected again when `retry` is false).
   */
  private async withStaleReload<T>(
    sessionId: string,
    run: () => Promise<T>,
    retry = true,
  ): Promise<T> {
    try {
      return await reloadOnStale(this.engineAccessor, sessionId, run, {
        retry,
        onReloaded: async (handle) => {
          this.wireSession(handle);
          await this.notifyStaleReload(sessionId, await this.resumedSessionSummary(handle));
        },
      });
    } catch (error) {
      throw restateEngineError(error);
    }
  }

  /** v1's `requireSession` / store lookup failure shape. */
  private static sessionNotFound(sessionId: string): KimiError {
    return new KimiError(ErrorCodes.SESSION_NOT_FOUND, `Session "${sessionId}" was not found`, {
      details: { sessionId },
    });
  }

  /** The live session handle, or the error v1 raises for a non-active session. */
  private requireLiveSession(sessionId: string): ISessionScopeHandle {
    const handle = this.liveSession(sessionId);
    if (handle !== undefined) return handle;
    const takeoverService = this.engineAccessor.get(ISessionTakeoverService);
    if (takeoverService.wasTakenOverLocally(sessionId)) {
      const { holder } = takeoverService.sessionAccess(sessionId);
      const occupied = sessionOccupiedError(sessionId, holder);
      throw new KimiError(ErrorCodes.SESSION_OCCUPIED, occupied.message, { details: occupied.details });
    }
    throw SDKRpcClientV2.sessionNotFound(sessionId);
  }

  /**
   * v1's persist-add project guard ported to the workspace loader. This read
   * deliberately includes the project layer even while the workspace is
   * untrusted: a user-level write must not create a shadow that springs into
   * conflict when the workspace is trusted later.
   */
  private async rejectProjectLayerPersistedMcpAdd(
    cwd: string,
    name: string,
  ): Promise<void> {
    const fs = this.engineAccessor.get(IHostFileSystem);
    const [withProject, userOnly] = await Promise.all([
      loadMcpServers({ fs, cwd, homeDir: this.homeDir, includeProject: true }),
      loadMcpServers({ fs, cwd, homeDir: this.homeDir, includeProject: false }),
    ]);
    if (withProject[name] !== undefined && userOnly[name] === undefined) {
      throw new KimiError(
        ErrorCodes.REQUEST_INVALID,
        `MCP server "${name}" is read-only: it is defined in the project MCP config — edit that file instead`,
      );
    }
  }

  /**
   * Attach the event/interaction wiring to a freshly materialized session
   * (idempotent). Unwiring needs no call site of its own: every close path
   * goes through the engine's lifecycle close, whose `onDidCloseSession`
   * subscription (constructor) drops the wiring.
   */
  private wireSession(handle: ISessionScopeHandle): void {
    if (this.sessionWirings.has(handle.id)) return;
    this.sessionWirings.set(handle.id, new SessionEventWiring(handle, this));
  }

  private unwireSession(sessionId: string): void {
    this.printSteerStates.delete(sessionId);
    const wiring = this.sessionWirings.get(sessionId);
    if (wiring === undefined) return;
    this.sessionWirings.delete(sessionId);
    wiring.dispose();
  }

  /**
   * The v1 summary of a live session, read from its own scope services (the
   * metadata document, the context's cwd/sessionDir, the workspace context's
   * additional dirs) rather than the index — no disk round-trip, and the
   * additional dirs only exist on the live session in both engines.
   */
  private async liveSessionSummary(handle: ISessionScopeHandle): Promise<SessionSummary> {
    const meta = await handle.accessor.get(ISessionMetadata).read();
    const ctx = handle.accessor.get(ISessionContext);
    const workspace = handle.accessor.get(ISessionWorkspaceContext);
    const liveOutcome = handle.accessor.get(ISessionActivityView).state().lastTurnReason;
    const project = await this.klient.global.workspaces.get(ctx.workspaceId);
    return {
      id: meta.id,
      title: meta.title,
      titleKind: meta.titleKind,
      lastPrompt: meta.lastPrompt,
      workDir: ctx.cwd,
      projectWorkDir: project === undefined ? undefined : normalizeWorkDir(project.root),
      sessionDir: ctx.sessionDir,
      createdAt: meta.createdAt,
      updatedAt: meta.updatedAt,
      archived: meta.archived,
      metadata: meta.custom as JsonObject | undefined,
      additionalDirs: workspace.additionalDirs,
      sessionAdditionalDirs: handle.accessor.get(ISessionAdditionalDirs).dirs,
      lastTurnReason: liveOutcome,
    };
  }

  /**
   * The `ResumedSessionSummary` of a just-materialized session, including the
   * per-agent snapshot v1 serves: the live slices are read from the restored
   * agent scope (profile / permission / swarm services and the klient agent
   * facade for context / plan / usage / background tasks), while `replay` and
   * `toolStore` are folded from the agent's `wire.jsonl` by
   * {@link foldAgentWireReplay} over the engine's `foldWireRecords`. The main
   * agent's fold may arrive already in flight via `mainWireFold` (started by
   * `resumeSession` ahead of the restore; subagents always fold lazily here).
   * `warning` reports when an implicit default model was missing and the
   * previous session model was preserved instead, or when the session's
   * bound model alias is no longer configured in `config.toml`.
   */
  private async resumedSessionSummary(
    handle: ISessionScopeHandle,
    replay?: {
      readonly includeSubagents?: boolean;
      readonly replayTurnLimit?: number;
      readonly mainWireFold?: Promise<FoldedAgentReplay | undefined>;
    },
  ): Promise<ResumedSessionSummary> {
    const meta = await handle.accessor.get(ISessionMetadata).read();
    const agents: Record<string, ResumedAgentState> = {};
    let warning: string | undefined;
    // v1 resumes the main agent eagerly; materializing here cold-restores its
    // wire into the scope (create-or-get) and applies the default binding.
    const main = await this.materializeMainAgent(handle, (message) => {
      warning = message;
    });
    try {
      const missingModel = missingConfiguredModelAlias(main);
      if (warning === undefined && missingModel !== undefined) {
        warning = `Session model "${missingModel}" is not configured in config.toml. Use /model to select an available model.`;
      }
    } catch (error) {
      if (
        !isError2(error) ||
        (error.code !== ErrorCodes.CONFIG_INVALID && error.code !== ProfileErrors.codes.MODEL_CONFIG_INVALID)
      ) {
        throw error;
      }
    }
    agents[MAIN_AGENT_ID] = await this.resumedAgentState(
      handle,
      main,
      'main',
      replay?.replayTurnLimit,
      replay?.mainWireFold,
    );
    if (replay?.includeSubagents === true) {
      const agentsDir = join(handle.accessor.get(ISessionContext).sessionDir, 'agents');
      let subagentIds: readonly string[] = [];
      try {
        subagentIds = (await readdir(agentsDir, { withFileTypes: true }))
          .filter((entry) => entry.isDirectory() && entry.name !== MAIN_AGENT_ID)
          .map((entry) => entry.name);
      } catch {}
      for (const agentId of subagentIds) {
        try {
          await handle.accessor.get(IAgentLifecycleService).create({ agentId });
          agents[agentId] = await this.resumedAgentState(
            handle,
            handle.accessor.get(IAgentLifecycleService).handleOf(agentId)!,
            'sub',
            replay.replayTurnLimit,
          );
        } catch (error) {
          if (isError2(error) && error.code === ErrorCodes.WIRE_VERSION_TOO_LOW) throw error;
        }
      }
    }
    return {
      ...(await this.liveSessionSummary(handle)),
      sessionMetadata: v2MetaToSessionMeta(meta),
      agents,
      warning,
    };
  }

  /**
   * One agent's v1 `ResumedAgentState`. The scope reads mirror v1's
   * `resumeSessionResult` field-by-field; the casts only bridge the two
   * packages' type declarations (the wire shapes are the documented-identical
   * ports, same as the `getContext` / `listBackgroundTasks` overrides). One
   * deliberate gap: `config.provider` is always undefined — v1 resolves the
   * full runtime `ProviderConfig` into the snapshot, agent-core-v2 has no
   * equivalent read, and the TUI only falls back to `provider?.model` when
   * `modelAlias` is unset (pinned in the parity KNOWN_DIFFS). `earlyWireFold`
   * is the main agent's fold started before the engine restore finished; an
   * `undefined` outcome (path unknown ahead of time) falls back to folding
   * from the live handle here.
   */
  private async resumedAgentState(
    session: ISessionScopeHandle,
    agent: IAgentScopeHandle,
    type: 'main' | 'sub',
    replayTurnLimit?: number,
    earlyWireFold?: Promise<FoldedAgentReplay | undefined>,
  ): Promise<ResumedAgentState> {
    const facade = this.klient.session(session.id).agent(agent.id);
    const ctx = session.accessor.get(ISessionContext);
    const foldWire = () =>
      foldAgentWireReplay(join(ctx.sessionDir, 'agents', agent.id, 'wire.jsonl'), replayTurnLimit);
    const [context, plan, usage, background, folded] = await Promise.all([
      facade.getContext(),
      facade.getPlan(),
      facade.getUsage(),
      facade.getTasks({ activeOnly: false }),
      earlyWireFold?.then((early) => early ?? foldWire()) ?? foldWire(),
    ]);
    const profile = agent.accessor.get(IAgentLoopService).data();
    const toolPolicy = agent.accessor.get(IAgentToolPolicyService);
    const tools = agent.accessor.get(IAgentToolRegistryService).list().map((tool) => ({
      name: tool.name,
      description: tool.description,
      active: toolPolicy.isToolActive(tool.name, tool.source),
      source: tool.source,
    }));
    return {
      type,
      config: {
        cwd: ctx.cwd,
        provider: undefined,
        modelAlias: profile.modelAlias,
        model: (() => {
          if (profile.modelAlias === undefined) return undefined;
          try {
            return agent.accessor.get(IAgentLoopService).resolveModelContext().model;
          } catch (error) {
            if (isError2(error) && (error.code === ErrorCodes.CONFIG_INVALID || error.code === ProfileErrors.codes.MODEL_CONFIG_INVALID)) {
              return undefined;
            }
            throw error;
          }
        })(),
        modelCapabilities: profile.modelCapabilities,
        profileName: profile.profileName,
        thinkingEffort: profile.thinkingLevel,
        systemPrompt: profile.systemPrompt,
      },
      context: context as AgentContextData,
      replay: folded.replay,
      userTurnCount: type === 'main' ? folded.userTurnCount : undefined,
      replayWarning: folded.warning,
      replayError: folded.error,
      permission: {
        mode: agent.accessor.get(IAgentPermissionModeService).mode,
        rules: [...agent.accessor.get(IAgentPermissionRulesService).rules],
      } as ResumedAgentState['permission'],
      plan: plan as ResumedAgentState['plan'],
      swarmMode: agent.accessor.get(IAgentSwarmService).isActive,
      usage: usage as ResumedAgentState['usage'],
      tools: tools as ResumedAgentState['tools'],
      toolStore: folded.toolStore,
      background: background as readonly BackgroundTaskInfo[],
    };
  }

  override async listSessions(input: ListSessionsOptions = {}): Promise<readonly SessionSummary[]> {
    const { limit: _limit, before: _before, ...filter } = input;
    const all: SessionSummary[] = [];
    let before: string | undefined;
    for (;;) {
      const page = await this.listSessionsPage({
        ...filter,
        before,
      });
      all.push(...page.items);
      if (page.nextCursor === undefined) return all;
      before = page.nextCursor;
    }
  }

  override async listSessionsPage(input: ListSessionsOptions = {}): Promise<SessionSummaryPage> {
    if (input.scope !== undefined && input.scope !== 'workdir' && input.scope !== 'project') {
      throw new KimiError(ErrorCodes.REQUEST_INVALID, `Invalid listSessions scope: ${String(input.scope)}`);
    }
    if (input.scope !== undefined && input.workDir === undefined) {
      throw new KimiError(ErrorCodes.REQUEST_WORK_DIR_REQUIRED, 'listSessions with scope requires workDir');
    }
    const workDir =
      input.workDir === undefined ? undefined : normalizeRequiredWorkDir('listSessions', input.workDir);
    const workspaces = await this.klient.global.workspaces.list();
    const aliases = this.engineAccessor.get(IProjectAliases);
    const workspacesById = new Map<string, { readonly root: string }>();
    await Promise.all(
      workspaces.map(async (workspace) => {
        workspacesById.set(workspace.id, workspace);
        for (const aliasId of await aliases.resolveAliasIds(workspace.id)) {
          workspacesById.set(aliasId, workspace);
        }
      }),
    );
    const viewKind = visibilityClientKind(this.engineAccessor.get(IBootstrapService).clientKind);
    const visibility = input.sessionId === undefined ? viewKind : undefined;
    const toSummaries = (items: readonly V2SessionSummary[]): SessionSummary[] =>
      items.flatMap((item) => this.mapIndexSummary(item, workspacesById) ?? []);
    const fetchPage = (
      limit: number | undefined,
      before: string | undefined,
    ): Promise<Page<V2SessionSummary>> => {
      const query = { includeArchived: input.includeArchived, limit, before, visibility };
      if (workDir !== undefined && input.sessionId === undefined) {
        const projectSessions = this.engineAccessor.get(IProjectSessions);
        return input.scope === 'project'
          ? projectSessions.listForProject(workDir, query)
          : projectSessions.listForWorkdir(workDir, query);
      }
      return this.klient.global.sessions.list({
        sessionId: input.sessionId,
        ...query,
      });
    };
    const collected: SessionSummary[] = [];
    let before = input.before;
    for (;;) {
      const remaining = input.limit === undefined ? undefined : input.limit - collected.length;
      if (remaining !== undefined && remaining <= 0) break;
      const page = await fetchPage(remaining, before);
      if (page.items.length === 0) return { items: collected, nextCursor: undefined };
      collected.push(...toSummaries(page.items));
      before = page.nextCursor;
      if (before === undefined) return { items: collected, nextCursor: undefined };
      if (input.limit === undefined) return { items: collected, nextCursor: before };
      if (collected.length >= input.limit) {
        return { items: collected, nextCursor: collected.at(-1)!.id };
      }
    }
    return { items: collected, nextCursor: before };
  }

  /**
   * Map one v2 index summary to the v1 wire shape, resolving the filesystem
   * facts the index does not carry. Returns `undefined` when the session's
   * workDir is unrecoverable (corrupt metadata, deleted workspace): such a
   * session cannot be resumed on either engine, and v1's store never lists
   * one in the first place.
   */
  private mapIndexSummary(
    item: V2SessionSummary,
    workspacesById: ReadonlyMap<string, { readonly root: string }>,
  ): SessionSummary | undefined {
    const projectRoot = workspacesById.get(item.projectId)?.root;
    const workDir = item.cwd ?? projectRoot;
    if (workDir === undefined) return undefined;
    const liveHandle = getLiveSessionById(this.engineAccessor, item.id);
    const effectiveItem =
      liveHandle === undefined
        ? item
        : {
            ...item,
            lastTurnReason: liveHandle.accessor.get(ISessionActivityView).state().lastTurnReason,
          };
    const bootstrapService = this.engineAccessor.get(IBootstrapService);
    return v2SummaryToSessionSummary(effectiveItem, {
      workDir,
      projectWorkDir: projectRoot === undefined ? undefined : normalizeWorkDir(projectRoot),
      sessionDir: sessionDirOf(
        bootstrapService.homeDir,
        projectPersistenceScope(bootstrapService.scope('sessions'), item.projectId),
        item.id,
      ),
    });
  }

  /**
   * v1 semantics: register the workDir as a workspace and create the session
   * (the App-scoped `ISessionManager.create` does both; the klient facade
   * wrapper is bypassed because it takes neither an explicit session id nor
   * caller metadata). The `model` / `thinking` / `permission` options are the
   * main-agent configuration v1 applies eagerly at creation: supplying any of
   * them materializes the main agent here (v2 otherwise keeps it lazy) and
   * binds the default profile with the requested model/thinking. v1 never
   * validates either at create time — an unknown alias is recorded verbatim
   * and an unlisted effort normalizes to the model default — so the bind is
   * deliberately NOT `strictThinking`, and the v2-only create-time rejections
   * that still leak through (unknown alias → `config.invalid`, no configured
   * default model → `model.not_configured`) are pinned in the parity tests.
   */
  override async createSession(input: CreateSessionOptions): Promise<SessionSummary> {
    if (input.id !== undefined) {
      return this.runSessionAccess(input.id, () => this.doCreateSession(input));
    }
    return this.doCreateSession(input);
  }

  private async doCreateSession(input: CreateSessionOptions): Promise<SessionSummary> {
    const workDir = normalizeRequiredWorkDir('createSession', input.workDir);
    if (input.environmentCwd !== undefined && input.environmentId === undefined) {
      throw new KimiError(ErrorCodes.REQUEST_INVALID, 'createSession environmentCwd requires environmentId');
    }
    if (input.id !== undefined) {
      const existing =
        this.liveSession(input.id) ??
        (await this.engineAccessor.get(ISessionIndex).get(input.id));
      if (existing !== undefined) {
        throw new KimiError(
          ErrorCodes.SESSION_ALREADY_EXISTS,
          `Session "${input.id}" already exists`,
        );
      }
    }
    const handle = await this.engineAccessor.get(ISessionManager).create({
      sessionId: input.id,
      workDir,
      additionalDirs: input.additionalDirs,
      environmentId: input.environmentId,
      environmentCwd: input.environmentCwd,
      mainAgentBinding:
        (input.environmentId !== undefined && input.environmentId !== 'local') ||
        input.agentProfile !== undefined ||
        input.model !== undefined ||
        input.thinking !== undefined
          ? {
              profile: input.agentProfile ?? DEFAULT_AGENT_PROFILE_NAME,
              model: input.model,
              thinking: input.thinking,
            }
          : undefined,
    });
    this.wireSession(handle);
    if (input.permission !== undefined) {
      const agent = await this.materializeMainAgent(handle);
      agent.accessor.get(IAgentPermissionModeService).setMode(input.permission);
    }
    if (input.metadata !== undefined) {
      await this.klient.session(handle.id).update({ custom: { ...input.metadata } });
    }
    return { ...(await this.liveSessionSummary(handle)), metadata: input.metadata };
  }

  /**
   * v1 renames through the live session when there is one and at the store
   * level otherwise. The v2 metadata service is session-scoped (and the
   * klient session facade 404s on a non-live session), so a closed session is
   * resumed, renamed, and closed again to land in the same state. The v2
   * `setTitle` does no validation, so v1's trim + empty-title rejection lives
   * here.
   */
  override async renameSession(input: RenameSessionInput): Promise<void> {
    const title = input.title.trim();
    if (title.length === 0) {
      throw new KimiError(ErrorCodes.SESSION_TITLE_EMPTY, 'Session title cannot be empty');
    }
    await this.runSessionAccess(input.id, () =>
      this.withTemporarySession(input.id, () => this.klient.session(input.id).setTitle(title)),
    );
  }

  /**
   * v2-only (`ISessionTitleService`, session scope). Like `renameSession`, a
   * closed session is resumed, titled, and closed again so generation does
   * not leak a live session. `undefined` means generation was unavailable
   * (no managed OAuth login, no prompt yet, or a custom title is set) — the
   * current title is kept.
   */
  override async generateSessionTitle(
    input: GenerateSessionTitleInput,
  ): Promise<string | undefined> {
    return this.runSessionAccess(input.id, () =>
      this.withTemporarySession(input.id, () =>
        this.klient
          .session(input.id)
          .generateTitle({ force: input.force === true, source: input.source }),
      ),
    );
  }

  /**
   * Through `engineAccessor` (the App-scoped `ISessionManager.fork`) because
   * the klient facade fork takes no explicit target id. `turnIndex` truncation and
   * live-source history conflicts (v1's `SESSION_FORK_ACTIVE_TURN`) are the
   * engine's own now, so their failures cross the in-process call with v1's
   * codes and details (`request.invalid` with `{turnIndex, availableTurns}` /
   * `session.fork_active_turn`). The default title still differs by design
   * (v1: "New Session", v2: "Fork: <source>") — pass an explicit title for
   * identical results.
   */
  override async forkSession(input: ForkSessionInput): Promise<SessionSummary> {
    return this.withForkedSession(input, async (forkId) => {
      const handle = await resumeSessionById(this.engineAccessor, forkId);
      if (handle === undefined) throw SDKRpcClientV2.sessionNotFound(forkId);
      this.wireSession(handle);
      return this.resumedSessionSummary(handle);
    });
  }

  /** `forkSession` without opening the fork, so nothing of it starts or stops. */
  override async copySession(input: ForkSessionInput): Promise<SessionSummary> {
    return this.withForkedSession(input, async (forkId) => {
      const [summary] = await this.listSessions({ sessionId: forkId });
      if (summary === undefined) throw SDKRpcClientV2.sessionNotFound(forkId);
      return summary;
    });
  }

  private withForkedSession<T>(input: ForkSessionInput, use: (forkId: string) => Promise<T>): Promise<T> {
    return this.runSessionAccessAll(
      input.forkId === undefined ? [input.id] : [input.id, input.forkId],
      async () => {
        try {
          const lease = await programForSession(this.engineAccessor, input.id);
          if (lease === undefined) throw SDKRpcClientV2.sessionNotFound(input.id);
          try {
            const meta = await this.engineAccessor.get(ISessionManager).fork({
              sourceSessionId: input.id,
              newSessionId: input.forkId,
              title: input.title,
              metadata: input.metadata,
              turnIndex: input.turnIndex,
            });
            return await use(meta.id);
          } finally {
            lease.dispose();
          }
        } catch (error) {
          throw restateEngineError(error);
        }
      },
    );
  }

  override async closeSession(input: SessionIdRpcInput): Promise<void> {
    await this.runSessionAccess(input.sessionId, () =>
      this.klient.session(input.sessionId).close(),
    );
  }

  /**
   * Through `engineAccessor` (the App-scoped `ISessionManager.delete`)
   * because the klient facade's
   * `session(id).delete()` reports a missing session with its own
   * `RPCError(NOT_FOUND)` where v1's store failure is a
   * `KimiError(SESSION_NOT_FOUND)` — the pre-check here keeps the v1 shape.
   * The engine's delete mirrors v1's order: close the live session first
   * (which also drops this client's wiring via the close subscription), then
   * remove the session dir, the index entry, and journal the deletion.
   */
  override async deleteSession(input: SessionIdRpcInput): Promise<void> {
    return this.runSessionAccess(input.sessionId, async () => {
      try {
        await this.engineAccessor.get(ISessionManager).delete(input.sessionId);
      } catch (error) {
        if (
          error instanceof Error &&
          (error as { code?: unknown }).code === ErrorCodes.SESSION_NOT_FOUND
        ) {
          throw SDKRpcClientV2.sessionNotFound(input.sessionId);
        }
        throw error;
      }
    });
  }

  /**
   * Materializes the session through `engineAccessor`
   * (`resumeSessionById` through `ISessionManager`; the facade only offers
   * `restore`, which would also clear the archived flag — v1's resume does not).
   * `includeSubagents` / `replayTurnLimit` shape the returned per-agent
   * snapshot exactly like v1: subagent states are folded best-effort from
   * each persisted agent wire, and every agent's replay is trimmed to the
   * most recent N user turns via the shared `limitAgentReplayByTurns`.
   */
  override async resumeSession(input: ResumeSessionInput): Promise<ResumedSessionSummary> {
    let wasLive = false;
    try {
      return await this.runSessionAccess(input.id, async () => {
        const live = this.liveSession(input.id);
        wasLive = live !== undefined;
        if (live !== undefined) await this.flushLiveAgents(live);
        const mainWireFold = this.startMainWireFold(input.id, input.replayTurnLimit);
        const handle = await resumeSessionById(this.engineAccessor, input.id, {
          additionalDirs: input.additionalDirs,
        });
        if (handle === undefined) throw SDKRpcClientV2.sessionNotFound(input.id);
        this.wireSession(handle);
        return this.resumedSessionSummary(handle, {
          includeSubagents: input.includeSubagents,
          replayTurnLimit: input.replayTurnLimit,
          mainWireFold,
        });
      });
    } catch (error) {
      if (!wasLive) await closeSessionById(this.engineAccessor, input.id).catch(() => {});
      throw restateEngineError(error);
    }
  }

  private async flushLiveAgents(session: ISessionScopeHandle): Promise<void> {
    const agents = session.accessor.get(IAgentLifecycleService);
    await Promise.all(agents.list().map(async ({ agentId }) => {
      await agents.handleOf(agentId)?.accessor.get(IWireService).flush();
    }));
  }

  /**
   * Starts the main agent's wire fold as soon as its path is known — a live
   * session's own context, or the bucket computed from the index summary —
   * so the read-only fold overlaps the engine's restore instead of waiting
   * for it. The returned promise never rejects: the fold swallows its own
   * failures into an empty fold, and the path lookup degrades to `undefined`,
   * which makes {@link resumedAgentState} fold from the materialized handle
   * exactly as it would without the early start.
   */
  private startMainWireFold(
    sessionId: string,
    replayTurnLimit?: number,
  ): Promise<FoldedAgentReplay | undefined> {
    const live = this.liveSession(sessionId);
    if (live !== undefined) {
      const sessionDir = live.accessor.get(ISessionContext).sessionDir;
      return foldAgentWireReplay(
        join(sessionDir, 'agents', MAIN_AGENT_ID, 'wire.jsonl'),
        replayTurnLimit,
      );
    }
    const bootstrap = this.engineAccessor.get(IBootstrapService);
    return this.engineAccessor
      .get(ISessionIndex)
      .get(sessionId)
      .then((summary) => {
        if (summary === undefined) return undefined;
        const sessionDir = sessionDirOf(
          bootstrap.homeDir,
          projectPersistenceScope(bootstrap.scope('sessions'), summary.projectId),
          sessionId,
        );
        return foldAgentWireReplay(
          join(sessionDir, 'agents', MAIN_AGENT_ID, 'wire.jsonl'),
          replayTurnLimit,
        );
      })
      .catch(() => undefined);
  }

  /**
   * v1's reload: refuse while a turn runs, re-read config + plugins, close
   * the live session, resume from disk. The v2 busy check reads each live
   * agent's loop status (turn lane only — background tasks do not block,
   * matching v1's `hasActiveTurn`). `forcePluginSessionStartReminder` has no
   * v2 channel (the engine owns plugin session-start injection), so reload
   * refreshes the durable guidance snapshot through the Agent service.
   */
  override async reloadSession(input: ReloadSessionRpcInput): Promise<ResumedSessionSummary> {
    const sessionId = input.sessionId;
    return this.runSessionAccess(sessionId, async () => {
      const live = this.liveSession(sessionId);
      const indexEntry =
        live === undefined ? await this.engineAccessor.get(ISessionIndex).get(sessionId) : undefined;
      if (live !== undefined) {
        const agentLifecycle = live.accessor.get(IAgentLifecycleService);
        for (const agent of agentLifecycle.list()) {
          const agentHandle = agentLifecycle.handleOf(agent.agentId);
          if (agentHandle === undefined) continue;
          if (agentHandle.accessor.get(IAgentLoopService).snapshot().state === 'running') {
            throw new KimiError(
              ErrorCodes.TURN_AGENT_BUSY,
              `Session "${sessionId}" cannot be reloaded while a turn is running`,
              { details: { sessionId } },
            );
          }
          const compaction = agentHandle.accessor.get(IAgentFullCompactionService);
          if (compaction.compacting !== null || compaction.pendingManual !== null) {
            throw new KimiError(
              ErrorCodes.TURN_AGENT_BUSY,
              `Session "${sessionId}" cannot be reloaded while compaction is scheduled or running`,
              { details: { sessionId } },
            );
          }
        }
      } else if (indexEntry === undefined) {
        throw SDKRpcClientV2.sessionNotFound(sessionId);
      }
      await this.configReady;
      const reloadGuard = live
        ?.accessor.get(IAgentLifecycleService)
        .handleOf(MAIN_AGENT_ID)
        ?.accessor.get(IAgentChangeNotifierService)
        .prepareForReload();
      try {
        await this.klient.global.config.reload();
        await this.klient.global.plugins.reload();
        await reloadProgramForSession(this.engineAccessor, sessionId);
        await this.refreshPluginSessionStarts(sessionId);
      } catch (error) {
        await reloadGuard?.restoreAfterFailure();
        throw error;
      }
      if (live !== undefined) {
        await closeSessionById(this.engineAccessor, sessionId);
      }
      const handle = await resumeSessionById(this.engineAccessor, sessionId);
      if (handle === undefined) throw SDKRpcClientV2.sessionNotFound(sessionId);
      const main = handle.accessor.get(IAgentLifecycleService).handleOf(MAIN_AGENT_ID);
      await main?.accessor.get(IAgentPluginService).refreshSessionStart();
      await main
        ?.accessor.get(IAgentChangeNotifierService)
        .notifyAllChanges();
      this.wireSession(handle);
      return this.resumedSessionSummary(handle);
    });
  }

  override async moveSession(input: MoveSessionRpcInput): Promise<ResumedSessionSummary> {
    const sessionId = input.sessionId;
    const workDir = normalizeRequiredWorkDir('moveSession', input.workDir);
    return this.runSessionAccess(sessionId, async () => {
      await this.configReady;
      const handle = await withKimiErrors(
        this.engineAccessor.get(ISessionManager).move({
          sessionId,
          workDir,
        }),
      );
      this.wireSession(handle);
      return this.resumedSessionSummary(handle);
    });
  }

  private async refreshPluginSessionStarts(excludedSessionId?: string): Promise<void> {
    const workspaces = this.engineAccessor.get(IProjectInstanceManager);
    await Promise.all(
      workspaces.list().map(async (handler) => {
        const sessions = this.engineAccessor
          .get(ISessionManager)
          .list()
          .filter(
            (session) => session.accessor.get(ISessionContext).workspaceId === handler.id,
          );
        await Promise.all(
          sessions.map(async (session) => {
            if (session.id === excludedSessionId) return;
            const main = session.accessor
              .get(IAgentLifecycleService)
              .handleOf(MAIN_AGENT_ID);
            if (main === undefined) return;
            await main.accessor.get(IAgentPluginService).refreshSessionStart();
          }),
        );
      }),
    );
  }

  /**
   * The base-class contract merges the patch into the session's `custom` map
   * (v1 routes through the live session and 404s on a closed one; mirrored
   * here by {@link requireLiveSession}).
   */
  override async updateSessionMetadata(input: UpdateSessionMetadataRpcInput): Promise<void> {
    this.requireLiveSession(input.sessionId);
    const current = await this.klient.session(input.sessionId).get();
    const custom = { ...current.custom, ...input.metadata };
    await this.klient.session(input.sessionId).update({ custom });
  }

  /**
   * `persist: false` adds the directory to this session only and stores it in
   * the session's metadata, so a resume loads it again. `persist: true` (default)
   * appends it to the project's registry entry, which every session of the
   * project reads; a session whose own working directory (a worktree or a
   * subdirectory) does not read that entry also keeps the directory itself.
   * The registry holds local paths, so a remote session registers through the
   * project's root view.
   */
  override async addAdditionalDir(input: AddAdditionalDirInput): Promise<AddAdditionalDirResult> {
    const handle = this.requireLiveSession(input.id);
    const sessionDirs = handle.accessor.get(ISessionAdditionalDirs);
    const persist = input.persist ?? true;
    if (persist && handle.accessor.get(ISessionWorkdir).environmentId !== 'local') {
      const lease = await this.engineAccessor
        .get(IProjectInstanceManager)
        .acquire({ workspaceId: handle.accessor.get(ISessionContext).workspaceId });
      try {
        const { additionalDirs, persisted } = await lease.instance.program.dirs.addDir({ path: input.path });
        return {
          additionalDirs: [...new Set([...additionalDirs, ...sessionDirs.dirs])],
          persisted,
          sessionAdditionalDirs: sessionDirs.dirs,
        };
      } finally {
        lease.dispose();
      }
    }
    const added = await sessionDirs.add({ path: input.path, persist });
    return { ...added, sessionAdditionalDirs: sessionDirs.dirs };
  }

  /**
   * Through `engineAccessor` (`ISessionExportService`, app scope) — the v2
   * port of v1's export: same payload fields, same zip writer layout, same
   * live-session flush before the read, and the same
   * `SESSION_EXPORT_NOT_FOUND` for a session without an exportable directory.
   * Works on closed sessions on both engines (v1 reads the store, v2 the
   * index). Gaps, pinned in the migration tracker: v2 additionally validates
   * the host `version` (`SESSION_EXPORT_MISSING_VERSION` on blank — v1
   * records it unchecked), the manifest's activity timestamps come from v2's
   * per-agent wire scan (v1 scans only the root `wire.jsonl`), and the
   * manifest carries v2's extra `webLogPath` field (absent unless the host
   * passes a web log, which this client never does). The zip ENTRY LIST is
   * not part of the parity surface: the two engines lay their session
   * directories out differently by design.
   */
  override async feedbackAvailability(modelAlias?: string, sessionId?: string) {
    return this.engineAccessor.get(IFeedbackService).availability(modelAlias, sessionId);
  }

  override async submitFeedback(input: FeedbackSubmitInput, modelAlias?: string) {
    return this.engineAccessor.get(IFeedbackService).submit(input, modelAlias);
  }

  override async exportSession(input: ExportSessionInput): Promise<ExportSessionResult> {
    return this.engineAccessor.get(ISessionExportService).export({
      sessionId: input.id,
      outputPath: input.outputPath,
      includeGlobalLog: input.includeGlobalLog,
      version: input.version,
      installSource: input.installSource,
      shellEnv: input.shellEnv,
    });
  }

  /**
   * Through the session scope (`ISessionSkillCatalog`) — no klient facade
   * exists. Same merged view v1's `Session.listSkills` serves (builtin +
   * user + project + plugin skills through the same `summarizeSkill`
   * mapping), with the same snapshot-vs-live caveat as `listPluginCommands`:
   * v1 loads the registry once at session creation while the v2 catalog
   * re-merges on source changes mid-session; the two agree for any session
   * created after the last skill change.
   */
  override async listSkills(input: SessionIdRpcInput): Promise<readonly SkillSummary[]> {
    const catalog = this.requireLiveSession(input.sessionId).accessor.get(ISessionSkillCatalog);
    await catalog.ready;
    return catalog.catalog.listSkills().map(summarizeSkill);
  }

  /**
   * The session's materialized main agent. AgentLifecycleService binds the
   * default profile during creation when a model is configured; this retries
   * the default bind only when the agent was created in a model-less home and
   * is still unbound. v1's model-less session reads (`model: undefined`,
   * `'off'` thinking, zero capabilities) map onto the unbound state exactly.
   */
  private async materializeMainAgent(
    session: ISessionScopeHandle,
    onWarning?: (message: string) => void,
  ): Promise<IAgentScopeHandle> {
    await this.modelReady;
    const context = await ensureMainAgent(session);
    const agent = session.accessor.get(IAgentLifecycleService).handleOf(context.agentId);
    if (agent === undefined) {
      throw new KimiError(ErrorCodes.AGENT_NOT_FOUND, 'Main agent was not found');
    }
    const loop = agent.accessor.get(IAgentLoopService);
    const data = loop.data();
    if (data.profileName !== undefined) return agent;
    try {
      await loop.bindProfile({ profile: DEFAULT_AGENT_PROFILE_NAME });
    } catch (error) {
      if (error instanceof ProfileError && error.code === ProfileErrors.codes.MODEL_NOT_CONFIGURED) {
        return agent;
      }
      if (isError2(error)) {
        const model = error.details?.['model'];
        if (
          (error.code === ErrorCodes.CONFIG_INVALID || error.code === ProfileErrors.codes.MODEL_CONFIG_INVALID) &&
          typeof model === 'string' &&
          error.message === `Model "${model}" is not configured in config.toml.`
        ) {
          onWarning?.(
            `Default model "${model}" is not configured. The previous session model "${data.modelAlias}" was preserved. ` +
            'Use /model or restart with -m to select an available model.',
          );
          return agent;
        }
      }
      throw error;
    }
    return agent;
  }

  /** The target agent's live scope handle (see the section header). */
  private async agentScope(sessionId: string, access?: 'inspect'): Promise<IAgentScopeHandle> {
    const session = this.requireLiveSession(sessionId);
    const agentId = this.interactiveAgentId;
    if (agentId === MAIN_AGENT_ID) {
      const initializing = access === 'inspect' &&
        session.accessor.get(IAgentLifecycleService).handleOf(agentId) === undefined;
      const agent = await this.materializeMainAgent(session);
      if (initializing) {
        const locks = this.engineAccessor.get(ISessionLockService);
        const activity = session.accessor.get(ISessionActivityView);
        if (locks.held(sessionId) && !activity.state().busy) {
          await agent.accessor.get(IEventDispatcher).flush();
          if (this.liveSession(sessionId) === session && !activity.state().busy) locks.release(sessionId);
        }
      }
      return agent;
    }
    const agent = await getOrRestoreAgent(session, agentId);
    if (agent === undefined) {
      throw new KimiError(ErrorCodes.AGENT_NOT_FOUND, `Agent "${agentId}" was not found`);
    }
    return agent;
  }

  /**
   * The klient agent facade for the target agent. The scope is resolved
   * first so the main agent exists and carries its default binding before
   * the facade call crosses the channel (the channel's own materialization
   * leaves the profile unbound).
   */
  private async agentFacade(sessionId: string, access?: 'inspect'): Promise<AgentHandle> {
    await this.agentScope(sessionId, access);
    return this.klient.session(sessionId).agent(this.interactiveAgentId);
  }

  private async withAgentWrite<T>(
    sessionId: string,
    write: (agent: IAgentScopeHandle) => T | Promise<T>,
  ): Promise<T> {
    const { agent, lease } = await this.withStaleReload(sessionId, async () => {
      const agent = await this.agentScope(sessionId);
      const gate = this.requireLiveSession(sessionId).accessor.get(ISessionRunGate);
      return { agent, lease: gate.acquire() };
    });
    try {
      const result = await write(agent);
      const wire = agent.accessor.get(IWireService);
      await wire.flush();
      if (wire.readOnly || wire.externallyModified() || !this.engineAccessor.get(ISessionLockService).held(sessionId)) {
        throw new KimiError(ErrorCodes.SESSION_STALE, 'The session changed while saving. Reload and check the result.', {
          details: { sessionId },
        });
      }
      return result;
    } catch (error) {
      throw isError2(error) && isKimiErrorCode(error.code) ? restateEngineError(error) : error;
    } finally {
      lease.release();
    }
  }

  private writeAgentFacade<T>(sessionId: string, write: (agent: AgentHandle) => Promise<T>): Promise<T> {
    return this.withAgentWrite(sessionId, (agent) =>
      write(this.klient.session(sessionId).agent(agent.id)),
    );
  }

  /**
   * Facade (`agentProfileService.setModel`). Both engines resolve the alias
   * up front, report the resolved provider name, and reject an unknown alias
   * with `config.invalid` (only the trailing message wording differs).
   */
  override async setModel(input: SetSessionModelRpcInput): Promise<SetSessionModelRpcResult> {
    return this.writeAgentFacade(input.sessionId, (agent) => agent.setModel(input.model));
  }

  /**
   * Through the agent scope (`IAgentLoopService.setThinking`) — no klient
   * facade exists. Same registry-driven strictness as v1's
   * `setThinkingEffort`: an unlisted effort on a strict-thinking model
   * rejects with `model.config_invalid` and the same message on both
   * engines; anything else normalizes through the same resolution.
   */
  override async setThinking(input: SetSessionThinkingRpcInput): Promise<void> {
    return this.withAgentWrite(input.sessionId, (agent) =>
      agent.accessor.get(IAgentLoopService).setThinking(input.effort),
    );
  }

  override async setPermission(input: SetSessionPermissionRpcInput): Promise<void> {
    return this.writeAgentFacade(input.sessionId, (agent) => agent.setPermission(input.mode));
  }

  /** v1 maps the toggle onto two RPCs (`enterPlan` / `cancelPlan`); so does v2. */
  override async setPlanMode(input: SetSessionPlanModeRpcInput): Promise<void> {
    return this.writeAgentFacade(input.sessionId, (agent) =>
      input.enabled ? agent.enterPlan() : agent.cancelPlan(),
    );
  }

  override async getPlan(input: SessionIdRpcInput): Promise<SessionPlan> {
    const agent = await this.agentFacade(input.sessionId, 'inspect');
    return agent.getPlan();
  }

  override async clearPlan(input: SessionIdRpcInput): Promise<void> {
    return this.writeAgentFacade(input.sessionId, (agent) => agent.clearPlan());
  }

  /** Facade (`agentCommandService.list`) — the v2-only contributed-command seam. */
  override async listCommands(input: SessionIdRpcInput): Promise<readonly AgentCommandInfo[]> {
    const agent = await this.agentFacade(input.sessionId, 'inspect');
    return agent.listCommands();
  }

  /** Facade (`agentCommandService.run`) — runs the contribution engine-side. */
  override async runCommand(input: RunCommandRpcInput): Promise<void> {
    return this.writeAgentFacade(input.sessionId, (agent) =>
      agent.runCommand({ name: input.name, args: input.args }),
    );
  }

  override async resolveSessionEnvironment(options: Pick<CreateSessionOptions, 'workDir' | 'environmentId' | 'environmentCwd'>): Promise<AgentEnvironmentBinding> {
    await this.configReady;
    const binding = await this.engineAccessor.get(ISessionManager).resolveCreationEnvironment({
      workDir: options.workDir,
      environmentId: options.environmentId,
      environmentCwd: options.environmentCwd,
    });
    return { environmentId: binding.environmentId ?? 'local', cwd: binding.environmentCwd };
  }

  override async getEnvironment(input: SessionIdRpcInput): Promise<AgentEnvironmentBinding> {
    const agent = await this.agentFacade(input.sessionId, 'inspect');
    return agent.getEnvironment();
  }

  /**
   * The engine's binding snapshot (binding + live registry generation) joined
   * with the resolved declaration (type).
   */
  override async getEnvironmentState(input: SessionIdRpcInput): Promise<SessionEnvironmentState> {
    const agent = await this.agentScope(input.sessionId, 'inspect');
    const { binding, environment } = snapshotAgentEnvironmentBinding(
      agent.accessor.get(IAgentEnvironmentBindingService),
      agent.accessor.get(IAgentEnvironmentService),
    );
    if (environment === undefined) {
      return { ...binding, type: binding.environmentId === 'local' ? 'local' : 'command', status: 'disposed' };
    }
    const declarations = await this.engineAccessor.get(IEnvironmentDeclarationService).declarations();
    const entry = declarations?.entries.find((declaration) => declaration.id === binding.environmentId)?.entry;
    const info = environmentEntryInfo(environment, entry);
    return { ...binding, type: info.type, status: info.status, connectError: info.connectError };
  }

  /**
   * The app's environment registry snapshot (status) joined with the resolved
   * declarations (type).
   */
  override async listEnvironments(input: SessionIdRpcInput): Promise<SessionEnvironmentsInfo> {
    this.requireLiveSession(input.sessionId);
    const declarations = await this.engineAccessor.get(IEnvironmentDeclarationService).declarations();
    const entries = new Map((declarations?.entries ?? []).map((declaration) => [declaration.id, declaration.entry]));
    return {
      environments: this.engineAccessor.get(IEnvironmentService).snapshot().environments.map((environment) => {
        const { defaultCwd: _defaultCwd, ...info } = environmentEntryInfo(environment, entries.get(environment.environmentId));
        return info;
      }),
    };
  }

  /**
   * Facade (`getContext`, merged client-side from `agentContextMemoryService.get`
   * and `agentTokenCountingService.statusSize`). The v2 `AgentContextData` is the
   * same wire shape as v1's — the cast only bridges the two packages' type
   * declarations (v2's origin union carries kinds a v1 client never sees in
   * practice); the data itself crossed the same JSON boundary on both sides.
   * Token-count semantics differ by design: v1 reports the running estimate,
   * v2 the provider-measured prefix (`0` until the first LLM round) — pinned
   * in the parity KNOWN_DIFFS.
   */
  override async getContext(input: SessionIdRpcInput): Promise<AgentContextData> {
    const agent = await this.agentFacade(input.sessionId, 'inspect');
    return agent.getContext() as Promise<AgentContextData>;
  }

  override async getUsage(input: SessionIdRpcInput): Promise<SessionUsage> {
    const agent = await this.agentFacade(input.sessionId, 'inspect');
    return agent.getUsage();
  }

  /**
   * The base class aggregates v1's per-agent `getConfig` / `getContext` /
   * `getPermission` / `getPlan` / `getSwarmMode` / `getUsage` RPCs. The v2
   * rebuild reads the same six slices: the profile's bound model alias and
   * resolved thinking level + capabilities (v1's agent `getConfig` — its
   * `provider?.model` fallback is unreachable without an alias), the
   * facade's context/plan/usage, and the permission-mode and swarm services.
   */
  override async getStatus(input: SessionIdRpcInput): Promise<SessionStatus> {
    const agent = await this.agentScope(input.sessionId, 'inspect');
    const facade = this.klient.session(input.sessionId).agent(this.interactiveAgentId);
    const [context, plan, usage] = await Promise.all([
      facade.getContext(),
      facade.getPlan(),
      facade.getUsage(),
    ]);
    const profile = agent.accessor.get(IAgentLoopService).data();
    const { maxContextTokens } = readStatusModelContext(agent);
    const contextTokens = context.tokenCount;
    const contextUsage = maxContextTokens > 0 ? contextTokens / maxContextTokens : 0;
    const hasUsage =
      usage.byModel !== undefined || usage.total !== undefined || usage.currentTurn !== undefined;
    return {
      model: profile.modelAlias,
      thinkingEffort: profile.thinkingLevel,
      permission: agent.accessor.get(IAgentPermissionModeService).mode,
      planMode: plan !== null,
      swarmMode: agent.accessor.get(IAgentSwarmService).isActive,
      towerMode: agent.accessor.get(IAgentTowerService).isActive,
      loopLifecycleEvents: true,
      contextTokens,
      maxContextTokens,
      contextUsage,
      usage: hasUsage ? usage : undefined,
    };
  }

  /**
   * Facade (`agentLoopService.cancelFromUser`). With a `promptId` only that
   * prompt is cancelled: its turn when it is running, otherwise the prompt
   * itself before its turn starts.
   */
  override async cancel(input: CancelRpcInput): Promise<void> {
    this.requireLiveSession(input.sessionId);
    const agent = await this.agentFacade(input.sessionId);
    if (input.promptId !== undefined) return agent.cancel({ promptId: input.promptId });
    return agent.cancel();
  }

  /**
   * Through the agent scope (`IAgentFullCompactionService.submitManual`):
   * starts immediately when idle, or schedules a turn-boundary compaction
   * after the active turn while holding queued prompts until it finishes.
   */
  override async compact(input: SessionIdRpcInput & CompactOptions): Promise<CompactResult> {
    return this.withStaleReload(input.sessionId, async () => {
      const agent = await this.agentScope(input.sessionId);
      const ack = agent.accessor.get(IAgentFullCompactionService).submitManual({
        ...(input.promptId === undefined ? {} : { promptId: input.promptId }),
        instruction: input.instruction,
      });
      return { promptId: ack.promptId, acceptedAs: ack.acceptedAs };
    });
  }

  /**
   * Through the agent scope (`IAgentFullCompactionService.cancel`) — no
   * klient facade exists. Cancels a scheduled turn-boundary compaction or
   * aborts the in-flight compaction; a no-op when idle, like v1.
   */
  override async cancelCompaction(input: SessionIdRpcInput): Promise<void> {
    const agent = await this.agentScope(input.sessionId);
    agent.accessor.get(IAgentFullCompactionService).cancel();
  }

  /**
   * Through the agent scope (`IAgentConversationUndoService.undo`) — no
   * klient facade exists; the returned count is
   * dropped (v1 returns void). Failure semantics differ by design: v2
   * prechecks and rejects atomically with `session.undo_unavailable`, while
   * v1 splices a partial suffix out of the live history and then throws
   * `request.invalid` — pinned in the parity KNOWN_DIFFS.
   */
  override async getTodos(input: SessionIdRpcInput): Promise<readonly SessionTodoItem[]> {
    const session = this.requireLiveSession(input.sessionId);
    const agents = session.accessor.get(IAgentLifecycleService);
    const main = agents.handleOf(MAIN_AGENT_ID);
    if (main === undefined) return [];
    const todos = main.accessor.get(IAgentTodoService).get();
    return todos.map((todo) => ({ title: todo.title, status: todo.status }));
  }

  override async undoHistory(input: SessionIdRpcInput & { count: number }): Promise<void> {
    await this.withStaleReload(
      input.sessionId,
      async () => {
        const agent = await this.agentScope(input.sessionId);
        await agent.accessor.get(IAgentConversationUndoService).undo(input.count);
      },
      false,
    );
  }

  override async takeOverSessionLock(
    input: SessionIdRpcInput & { mode?: SessionTakeoverMode },
  ): Promise<SessionTakeoverResult> {
    const { sessionId, mode } = input;
    let result: SessionTakeoverResult | undefined;
    try {
      result = await this.engineAccessor.get(ISessionTakeoverService).takeover(sessionId, { mode });
      return result;
    } finally {
      await this.reopenAfterTakeover(sessionId, result?.status === 'accepted');
    }
  }

  /** A takeover closes the read-only session it started from, and the host keeps using it by its id. */
  private async reopenAfterTakeover(sessionId: string, refresh: boolean): Promise<void> {
    if (this.liveSession(sessionId) !== undefined) return;
    if (!refresh && this.engineAccessor.get(ISessionTakeoverService).wasTakenOverLocally(sessionId)) return;
    try {
      const handle = await reopenSessionById(this.engineAccessor, sessionId);
      if (handle === undefined) return;
      this.wireSession(handle);
      if (refresh) await this.notifyStaleReload(sessionId, await this.resumedSessionSummary(handle));
    } catch (error) {
      throw restateEngineError(error);
    }
  }

  /**
   * Through the agent scope (`IAgentLoopService.replaceHistory`) — no klient
   * facade exists. v1's `context.clear` has no busy check and does not touch
   * queued or running prompts. The Loop only rewrites history at a quiescent
   * boundary, so a clear issued during a turn holds new turns back, waits for
   * the running turn to end, clears, and then lets queued prompts proceed
   * (the prompt service's own `clear` would additionally abort prompts).
   */
  override async clearContext(input: SessionIdRpcInput): Promise<void> {
    return this.withAgentWrite(input.sessionId, (agent) => this.clearAgentContext(agent));
  }

  private async clearAgentContext(agent: IAgentScopeHandle): Promise<void> {
    const loop = agent.accessor.get(IAgentLoopService);
    const agentId = agentContextOf(agent).agentId;
    const dispatcher = agent.accessor.get(IEventDispatcher);
    const clear = (): boolean => loop.history().length === 0 || loop.replaceHistory([], 'clear', () => {
      void dispatcher.dispatch(new ContextClear({ agentId }));
      void dispatcher.dispatch(new AgentStatusUpdated({ agentId, contextTokens: 0 }));
    });
    if (clear()) return;
    const gate = loop.acquireGate();
    if (gate === undefined) throw new KimiError(ErrorCodes.INTERNAL, 'Loop rejected cleared history');
    try {
      await loop.loop.waitForIdle();
      if (loop.loop.state.status === 'interrupted') {
        loop.loop.abort();
        await loop.loop.waitForIdle();
      }
      if (!clear()) throw new KimiError(ErrorCodes.INTERNAL, 'Loop rejected cleared history');
    } finally {
      gate.dispose();
    }
  }

  /**
   * The SDK composes v1's exact behavior over Loop primitives: the same busy
   * rejection (`turn.agent_busy`), the byte-identical import message and validations
   * (`src/v2/import-context.ts`), the same overflow gate, then the same wire
   * `context.append_message` Op v1 persists. Known gap: v1 also adopts the
   * post-import estimate as its reported token count, while v2's reported
   * count is provider-measured and has no public setter — post-import
   * `getContext().tokenCount` diverges (pinned in the parity KNOWN_DIFFS).
   */
  override async importContext(input: ImportContextRpcInput): Promise<void> {
    return this.withAgentWrite(input.sessionId, (agent) => this.importAgentContext(agent, input));
  }

  private async importAgentContext(agent: IAgentScopeHandle, input: ImportContextRpcInput): Promise<void> {
    if (
      agent.accessor.get(IAgentLoopService).snapshot().state === 'running' ||
      agent.accessor.get(IAgentFullCompactionService).compacting !== null
    ) {
      throw new KimiError(
        ErrorCodes.TURN_AGENT_BUSY,
        'Cannot import context while the agent is busy',
      );
    }
    const message = buildImportContextMessage(input.content, input.source);
    const capability = agent.accessor.get(IAgentLoopService).data().modelCapabilities;
    const currentTokenCount = agent.accessor
      .get(ISessionTokenCountingService)
      .get(agentContextOf(agent)).size;
    assertImportFits(
      message,
      currentTokenCount,
      capability.max_input_tokens ?? capability.max_context_tokens,
    );
    const loop = agent.accessor.get(IAgentLoopService);
    await loop.ready();
    loop.remind(historyEntryFromContext(message));
    loop.flushReminders();
    await agent.accessor.get(IEventDispatcher).dispatch(
      new AgentStatusUpdated({ agentId: agentContextOf(agent).agentId }),
    );
  }

  /**
   * Facade (`agentLoopService.submit`) — resolves once the prompt is admitted
   * to the core mailbox, without waiting for prompt hooks or first-step
   * activation. v1's RPC returns void, so the submission receipt is dropped and
   * `turnId` arrives later on `turn.started` events. title/lastPrompt follow
   * the prompt once the engine consumes it, and a model-less turn fails
   * asynchronously exactly like v1's. One enqueue-semantics gap vs v1, pinned
   * in the migration tracker: v1 drops a prompt submitted while a turn is
   * active (error event only) where v2 queues it FIFO.
   */
  override async prompt(input: SessionPromptRpcInput): Promise<void> {
    await this.withStaleReload(input.sessionId, async () => {
      const agent = await this.agentFacade(input.sessionId);
      await agent.prompt({
        input: await this.materializeInlineMedia(input.sessionId, input.input),
        promptId: input.promptId,
      });
    });
  }

  /**
   * Facade (`agentSkillService.promptWithSkills`) — bundled skill submission:
   * the engine renders every skill activation into the prompt's own user
   * message, so the bundle launches as one turn and undoes as a single
   * anchor. Resolves with the submission receipt on admission; `turnId` arrives
   * on later events. v2-only: the base class rejects this method on the v1
   * engine.
   */
  override async promptWithSkills(input: SessionPromptWithSkillsRpcInput): Promise<PromptSubmissionResult> {
    return this.withStaleReload(input.sessionId, async () => {
      const agent = await this.agentFacade(input.sessionId);
      const result = await agent.promptWithSkills({
        input: await this.materializeInlineMedia(input.sessionId, input.input),
        skills: input.skills,
        steerIfActive: input.steerIfActive,
        promptId: input.promptId,
      });
      return promptSubmissionResult(result);
    });
  }

  /**
   * Facade (`agentLoopService.notify`). Matches v1 on both paths: mid-turn
   * steers join the running turn, and an idle-session steer degrades to
   * launching a fresh turn (the enqueue launches it directly) while
   * title/lastPrompt are updated like a prompt's.
   */
  override async steer(input: SessionPromptRpcInput): Promise<PromptSubmissionResult> {
    return this.withStaleReload(input.sessionId, async () => {
      const agent = await this.agentFacade(input.sessionId);
      const result = await agent.steer({
        input: await this.materializeInlineMedia(input.sessionId, input.input),
        promptId: input.promptId,
      });
      return promptSubmissionResult(result);
    });
  }

  /**
   * Facade (`agentShellCommandService.run`) — the same builtin-Bash execution
   * and `shell_command`-origin history records as v1, with an identical
   * `{stdout, stderr, isError?, backgrounded?}` result shape. The `commandId`
   * event stream (`shell.output` / `shell.started` / `shell.completed`) is
   * engine-side on both; translating it into SDK events is the event batch's
   * job, not this one's. Model-less gap, not pinned: v1's builtin tools only
   * exist on a profiled agent, so a model-less v1 session answers "Bash tool
   * is not available." where v2 runs the command.
   */
  override async runShellCommand(input: {
    sessionId: string;
    command: string;
    commandId?: string;
  }): Promise<{ stdout: string; stderr: string; isError?: boolean; backgrounded?: boolean }> {
    return this.writeAgentFacade(input.sessionId, (agent) =>
      agent.runShellCommand({ command: input.command, commandId: input.commandId }),
    );
  }

  /** Facade (`agentShellCommandService.cancel`) — an unknown id is a silent no-op on both engines. */
  override async cancelShellCommand(input: {
    sessionId: string;
    commandId: string;
  }): Promise<void> {
    const agent = await this.agentFacade(input.sessionId);
    return agent.cancelShellCommand({ commandId: input.commandId });
  }

  /**
   * Through the klient facade (`agentSkillService.activate`): validate first
   * (`skill.not_found` / `skill.type_unsupported` reject before admission),
   * then render the skill prompt and enqueue it, resolving with the submission
   * receipt; `turnId` arrives on later `turn.started` events. The engine
   * updates title/lastPrompt for the MAIN agent only, once the prompt is
   * consumed. Busy-turn behavior matches v1: the activation steers into the
   * running turn at the next step boundary (v2 queues a fresh prompt turn only
   * when idle).
   */
  override async activateSkill(input: ActivateSkillRpcInput): Promise<PromptSubmissionResult> {
    return this.withStaleReload(input.sessionId, async () => {
      const agent = await this.agentFacade(input.sessionId);
      const result = await agent.activateSkill({
        name: input.name,
        path: input.path,
        args: input.args,
        promptId: input.promptId,
      });
      return promptSubmissionResult(result);
    });
  }

  /**
   * Through the agent scope (`IAgentPluginCommandService.activate`): the same
   * `request.invalid` rejection text for an unknown command, the same
   * argument expansion, the activation event, the prompt enqueue, and the
   * main-agent-only metadata update. Two gaps vs v1,
   * pinned in the migration tracker: v1 resolves the command against the
   * session's creation-time snapshot (v2 uses the app-global live view), and
   * v1 drops the activation while a turn runs where v2 queues it.
   */
  override async activatePluginCommand(input: ActivatePluginCommandRpcInput): Promise<void> {
    await this.withStaleReload(input.sessionId, async () => {
      const agent = await this.agentScope(input.sessionId);
      await agent.accessor.get(IAgentPluginCommandService).activate({
        pluginId: input.pluginId,
        commandName: input.commandName,
        args: input.args,
      });
    });
  }

  /**
   * Through the session scope (`ISessionInitService.generateAgentsMd`) — a
   * session-level operation pinned to the main agent, so `interactiveAgentId`
   * does not apply; the main agent is materialized first. It returns once the
   * `/init` prompt is submitted to the main agent; the turn that writes
   * AGENTS.md follows on the event stream. A main agent without a model
   * binding fails with `session.init_failed`.
   */
  override async generateAgentsMd(input: SessionIdRpcInput): Promise<void> {
    const session = this.requireLiveSession(input.sessionId);
    await this.materializeMainAgent(session);
    session.accessor.get(ISessionInitService).generateAgentsMd();
  }

  /**
   * No v2 service implements the session-warnings aggregate, so the SDK rebuilds v1's
   * `Session.getSessionWarnings` over v2 primitives: the profile's cached
   * `agentsMdWarning` (computed on every bind, v1's bootstrap-time cache),
   * recomputed through the engine's own `prepareSystemPromptContext` when the
   * cache is empty — v1 recomputes on demand whenever no warning is cached,
   * so an AGENTS.md that outgrows the budget mid-session surfaces on both
   * engines. The `agents-md-oversized` shape (severity
   * `warning`) mirrors v1's assembly.
   */
  override async getSessionWarnings(input: SessionIdRpcInput) {
    const agent = await this.agentScope(input.sessionId, 'inspect');
    const loop = agent.accessor.get(IAgentLoopService);
    const session = this.requireLiveSession(input.sessionId);
    let warning = loop.getAgentsMdWarning();
    if (warning === undefined) {
      const prepared = await prepareSystemPromptContext(
        {
          fs: this.engineAccessor.get(IHostFileSystem),
          homeDir: this.engineAccessor.get(IHostEnvironment).homeDir,
        },
        session.accessor.get(ISessionContext).cwd,
        this.engineAccessor.get(IBootstrapService).homeDir,
        { additionalDirs: session.accessor.get(ISessionWorkspaceContext).additionalDirs },
      );
      warning = prepared.agentsMdWarning;
    }
    return sessionWarnings({
      agentsMd: warning,
      missingDirs: session.accessor.get(ISessionAdditionalDirs).missingWarning,
      managedFallbacks: loop.getManagedFallbackWarnings(),
    });
  }

  /**
   * Through the session scope (`ISessionBtwService`) — no klient facade
   * exists. The v2 service is the port of v1's btw fork: same inherited
   * profile/context, same byte-identical side-question reminder, same
   * tool-call deny, and the same return (the forked child's agent id). The
   * main agent is materialized first — both engines fork it as the source,
   * and v2's `fork('main')` throws on a missing source. Gaps, pinned in the
   * migration tracker: v2 always forks MAIN where v1 forks the agent
   * `interactiveAgentId` addresses (SDK hosts only ever btw the main agent),
   * and the v2 child is a regular persisted agent where v1's is memory-only
   * (`InMemoryAgentRecordPersistence`, no metadata).
   */
  override async startBtw(input: SessionIdRpcInput): Promise<string> {
    return this.withStaleReload(input.sessionId, async () => {
      const session = this.requireLiveSession(input.sessionId);
      await this.materializeMainAgent(session);
      return session.accessor.get(ISessionBtwService).start();
    });
  }

  override async predictNextPrompt(input: {
    sessionId: string;
    predictionId: string;
    expectedTurnId: number;
  }): Promise<string | null> {
    this.requireLiveSession(input.sessionId);
    return this.klient.session(input.sessionId).predictNextPrompt({
      predictionId: input.predictionId,
      expectedTurnId: input.expectedTurnId,
    });
  }

  override async cancelPromptPrediction(input: {
    sessionId: string;
    predictionId: string;
    reason?: PromptPredictionCancelReason;
  }): Promise<boolean> {
    this.requireLiveSession(input.sessionId);
    return this.klient.session(input.sessionId).cancelPromptPrediction(input.predictionId, input.reason);
  }

  /**
   * Through the agent scope (`IAgentSwarmService.enter` / `.exit`) — no
   * klient facade exists. The v2 service is the port of v1's `SwarmMode`:
   * enter is idempotent and schedules the byte-identical enter reminder for
   * non-`tool` triggers on the next step, exit pops that reminder when it is the last message
   * (appending the exit reminder otherwise), and `task` / `tool` triggers
   * auto-exit on turn end. The base class's private enter/exit pair is
   * replaced wholesale; `swarm()` below recomposes it over this override.
   */
  override async setSwarmMode(input: SetSessionSwarmModeRpcInput): Promise<void> {
    return this.withAgentWrite(input.sessionId, (agent) => {
      const swarm = agent.accessor.get(IAgentSwarmService);
      if (input.enabled) swarm.enter(input.trigger);
      else swarm.exit();
    });
  }

  /** v1's `swarm()` composition: enter with the one-shot `task` trigger, then prompt. */
  override async swarm(input: SessionPromptRpcInput): Promise<void> {
    await this.setSwarmMode({ sessionId: input.sessionId, enabled: true, trigger: 'task' });
    return this.prompt(input);
  }

  /** Through the agent scope (`IAgentTowerService.enter` / `.exit`) — no klient facade exists. */
  override async setTowerMode(input: SetSessionTowerModeRpcInput): Promise<void> {
    return this.withAgentWrite(input.sessionId, async (agent) => {
      const tower = agent.accessor.get(IAgentTowerService);
      if (!input.enabled) return tower.exit();
      const result = await tower.enter(input.base);
      if (!result.entered) {
        throw new V2Error2(
          V2ErrorCodes.SESSION_TOWER_MODE_INVALID,
          towerEnterFailureMessage(result),
        );
      }
    });
  }

  /** Reads the shared tower status summary; the main agent's tower service is authoritative. */
  override async getTowerStatus(input: SessionIdRpcInput): Promise<string> {
    const agent = await this.materializeMainAgent(this.requireLiveSession(input.sessionId));
    return readTowerStatusSummary({
      active: agent.accessor.get(IAgentTowerService).isActive,
      cwd: agent.accessor.get(ISessionContext).cwd,
      agentId: MAIN_AGENT_ID,
      toolExecutor: agent.accessor.get(IAgentToolExecutorService),
      concurrency: () => agent.accessor.get(ITowerRateLimitService).snapshot(),
    });
  }

  /**
   * Through the target agent scope's `IAgentGoalService` — no klient
   * facade exists for the goal domain. Gap: v2 rejects every goal command on
   * a non-main agent (`goal.unsupported_agent`) where v1 keeps a `GoalMode`
   * on every agent; only reachable through a non-main `interactiveAgentId`
   * (tracked in the migration tracker).
   */
  override async createGoal(input: SessionIdRpcInput & CreateGoalInput): Promise<GoalSnapshot> {
    return this.withAgentWrite(input.sessionId, (agent) =>
      agent.accessor.get(IAgentGoalService).createGoal({ objective: input.objective, replace: input.replace }),
    );
  }

  override async getGoal(input: SessionIdRpcInput): Promise<GoalToolResult> {
    const agent = await this.agentScope(input.sessionId, 'inspect');
    return agent.accessor.get(IAgentGoalService).getGoal();
  }

  override async editGoalObjective(input: SessionIdRpcInput & EditGoalObjectiveInput): Promise<GoalSnapshot> {
    return this.withAgentWrite(input.sessionId, (agent) =>
      agent.accessor.get(IAgentGoalService).editGoalObjective({ objective: input.objective }),
    );
  }

  override async pauseGoal(input: SessionIdRpcInput): Promise<GoalSnapshot> {
    return this.withAgentWrite(input.sessionId, (agent) => agent.accessor.get(IAgentGoalService).pauseGoal());
  }

  override async resumeGoal(input: SessionIdRpcInput & ResumeGoalInput): Promise<GoalSnapshot> {
    return this.withAgentWrite(input.sessionId, (agent) =>
      agent.accessor.get(IAgentGoalService).resumeGoal({
        reason: input.reason,
        continueIfPaused: input.continueIfPaused,
        continueIfBlocked: input.continueIfBlocked,
      }),
    );
  }

  override async cancelGoal(input: SessionIdRpcInput): Promise<GoalSnapshot> {
    return this.withAgentWrite(input.sessionId, (agent) => agent.accessor.get(IAgentGoalService).cancelGoal());
  }

  /**
   * Through the main agent's `IAgentCronService` — no klient facade
   * exists for cron. v1's cron manager is per-agent: the main agent's
   * manager is what the v2 cron service ports (it borrows the main
   * agent to steer fires), and a v1 subagent reports `[]` (`cron` is null) —
   * mirrored here for a non-main `interactiveAgentId`. The v1 snapshot shape
   * is restored field-by-field: `recurring` defaults to true, and the
   * post-jitter `nextFireAt` comes from the same scheduler read v1's
   * `listTaskSnapshots` forwards to.
   */
  override async getCronTasks(input: SessionIdRpcInput): Promise<GetCronTasksResult> {
    await this.agentScope(input.sessionId);
    if (this.interactiveAgentId !== MAIN_AGENT_ID) return { tasks: [] };
    const session = this.requireLiveSession(input.sessionId);
    const main = session.accessor.get(IAgentLifecycleService).handleOf(MAIN_AGENT_ID);
    if (main === undefined) return { tasks: [] };
    const cron = main.accessor.get(IAgentCronService);
    return {
      tasks: cron.list().map((task) => ({
        id: task.id,
        cron: task.cron,
        recurring: task.recurring !== false,
        createdAt: task.createdAt,
        lastFiredAt: task.lastFiredAt,
        nextFireAt: cron.getNextFireForTask(task.id),
      })),
    };
  }

  /**
   * Facade (`agentTaskService.list`). The v2 `AgentTaskInfo` union is the
   * same wire shape as v1's `BackgroundTaskInfo` — the process / agent /
   * question kinds are field-identical ports — so the cast only bridges the
   * two packages' type declarations. One content gap, pinned in the parity
   * KNOWN_DIFFS: after a detach, v2 rewrites the reported `timeoutMs` to the
   * detach deadline where v1 keeps the foreground one.
   */
  override async listBackgroundTasks(
    input: SessionIdRpcInput & { activeOnly?: boolean; limit?: number },
  ): Promise<readonly BackgroundTaskInfo[]> {
    const agent = await this.agentFacade(input.sessionId);
    return agent.getTasks({ activeOnly: input.activeOnly, limit: input.limit }) as Promise<
      readonly BackgroundTaskInfo[]
    >;
  }

  /**
   * Facade (`agentTaskService.readOutput`) — same unknown-id-returns-`''`
   * behavior and the same trailing-characters `tail` semantics as v1.
   */
  override async getBackgroundTaskOutput(
    input: SessionIdRpcInput & { taskId: string; tail?: number },
  ): Promise<string> {
    const agent = await this.agentFacade(input.sessionId);
    return agent.getTaskOutput({ taskId: input.taskId, tail: input.tail });
  }

  /**
   * Through the agent scope (`IAgentTaskService.stop`) — deliberately NOT the
   * facade's `stopTask`, whose no-reason path routes to `stopByUser` and
   * stamps a user-cancellation `stopReason` where v1's
   * `background.stop(taskId, reason)` records none. The direct call matches
   * v1 in both shapes (reason trimmed, blank → undefined). Timing gap: v1
   * fire-and-forgets the stop so its RPC returns before the kill settles;
   * the v2 service awaits the termination — a strictly stronger guarantee.
   */
  override async stopBackgroundTask(
    input: SessionIdRpcInput & { taskId: string; reason?: string },
  ): Promise<void> {
    const agent = await this.agentScope(input.sessionId);
    const reason = input.reason?.trim();
    await agent.accessor.get(IAgentToolExecutorService).handler(input.taskId)?.stop(
      reason === '' ? undefined : reason,
    );
  }

  /**
   * Through the agent scope (`IAgentTaskService.detach`) — no klient facade
   * exists. Same semantics as v1's `background.detach`: releases the
   * foreground tool-call waiter, returns the live info (or the ghost / live
   * info for an already-terminal task, `undefined` for an unknown id).
   */
  override async detachBackgroundTask(
    input: SessionIdRpcInput & { taskId: string },
  ): Promise<BackgroundTaskInfo | undefined> {
    const agent = await this.agentScope(input.sessionId);
    const handler = agent.accessor.get(IAgentToolExecutorService).handler(input.taskId);
    if (handler?.snapshot().fields.task === undefined) return undefined;
    handler.detach();
    return agentTaskInfo(handler) as BackgroundTaskInfo;
  }

  /**
   * v1's `Session.waitForBackgroundTasksOnPrint`, rebuilt over v2 primitives
   * — no v2 service owns the print policy (the native v2 print runner
   * re-implements the same drain inline in run-v2-print). Same gate (drain
   * mode only), same ceiling, same suppress + wait + re-enumerate loop over
   * every live agent's task service. Config timing note: v1 reads the
   * `background` section captured at session creation; v2 resolves the live
   * config (the `[task]` section layered over `[background]`) — identical
   * unless the config changes mid-session.
   */
  override async waitForBackgroundTasksOnPrint(input: SessionIdRpcInput): Promise<void> {
    const session = this.requireLiveSession(input.sessionId);
    await this.configReady;
    const config = this.engineAccessor.get(IConfigService);
    if (resolvePrintBackgroundMode(config) !== 'drain') return;
    const ceilingS =
      resolveAgentTaskConfig(config)?.printWaitCeilingS ?? PRINT_WAIT_CEILING_S_DEFAULT;
    await this.drainBackgroundTasksOnPrint(session, ceilingS);
  }

  /**
   * v1's `Session.handlePrintMainTurnCompleted`, rebuilt over the same v2
   * primitives: `'exit'` finishes immediately, `'drain'` drains then
   * finishes, and `'steer'` keeps the run alive while background tasks are
   * pending, bounded by the wall-clock ceiling (`print_wait_ceiling_s`) and
   * the turn cap (`print_max_turns`). The steer deadline/turn counters are
   * per-session SDK state ({@link printSteerStates}), mirroring v1's
   * Session-object fields.
   */
  override async handlePrintMainTurnCompleted(
    input: SessionIdRpcInput,
  ): Promise<'finish' | 'continue'> {
    const session = this.requireLiveSession(input.sessionId);
    await this.configReady;
    const config = this.engineAccessor.get(IConfigService);
    const taskConfig = resolveAgentTaskConfig(config);
    const ceilingS = taskConfig?.printWaitCeilingS ?? PRINT_WAIT_CEILING_S_DEFAULT;
    const mode = resolvePrintBackgroundMode(config);
    if (mode === 'exit') return 'finish';
    if (mode === 'drain') {
      await this.drainBackgroundTasksOnPrint(session, ceilingS);
      return 'finish';
    }
    const maxTurns = taskConfig?.printMaxTurns ?? PRINT_MAX_TURNS_DEFAULT;
    const state = this.printSteerStates.get(input.sessionId) ?? { deadline: undefined, turns: 0 };
    this.printSteerStates.set(input.sessionId, state);
    const now = Date.now();
    state.deadline ??= now + ceilingS * 1000;
    state.turns += 1;
    if (now >= state.deadline) return 'finish';
    if (state.turns > maxTurns) return 'finish';
    if (this.countActiveBackgroundTasks(session) > 0) return 'continue';
    return 'finish';
  }

  /**
   * The shared drain pass of the two print-policy overrides, ported from
   * v1's `waitForBackgroundTasksOnPrint` (the native v2 print runner carries
   * the same loop): re-enumerate active tasks across every live agent until
   * none remain or the ceiling expires — a subagent may fan out new tasks
   * mid-drain — with terminal notifications suppressed up front so a
   * completing task cannot steer a finished main turn.
   */
  private async drainBackgroundTasksOnPrint(
    session: ISessionScopeHandle,
    ceilingS: number,
  ): Promise<void> {
    const deadline = Date.now() + ceilingS * 1000;
    const seen = new Set<string>();
    const allWaiters: Promise<unknown>[] = [];
    while (Date.now() < deadline) {
      const batch: Promise<unknown>[] = [];
      let activeCount = 0;
      const agentLifecycle = session.accessor.get(IAgentLifecycleService);
      for (const agent of agentLifecycle.list()) {
        const agentHandle = agentLifecycle.handleOf(agent.agentId);
        if (agentHandle === undefined) continue;
        const tasks = agentHandle.accessor.get(IAgentTaskService);
        for (const task of tasks.list(true)) {
          activeCount++;
          if (seen.has(task.taskId)) continue;
          seen.add(task.taskId);
          const remaining = Math.min(Math.max(1, deadline - Date.now()), MAX_TIMER_DELAY_MS);
          const waiter = tasks.wait(task.taskId, remaining);
          batch.push(waiter);
          allWaiters.push(waiter);
        }
      }
      if (activeCount === 0 || batch.length === 0) break;
      await Promise.all(batch);
    }
    if (allWaiters.length > 0) await Promise.all(allWaiters);
  }

  /** v1's `countActiveBackgroundTasks`: active tasks across every live agent. */
  private countActiveBackgroundTasks(session: ISessionScopeHandle): number {
    let count = 0;
    const agentLifecycle = session.accessor.get(IAgentLifecycleService);
    for (const agent of agentLifecycle.list()) {
      const agentHandle = agentLifecycle.handleOf(agent.agentId);
      if (agentHandle === undefined) continue;
      count += agentHandle.accessor.get(IAgentTaskService).list(true).length;
    }
    return count;
  }

  /**
   * The engine's management plane throws `Error2`; the SDK's public error
   * contract is `KimiError` (what `isKimiError` branches on, and what the v1
   * client throws for the same failures). Restate so both engines surface
   * the identical class — see `restateEngineError`.
   */
  private async mcpManagement<T>(
    call: (management: IMcpManagementService) => Promise<T>,
  ): Promise<T> {
    try {
      return await call(this.engineAccessor.get(IMcpManagementService));
    } catch (error) {
      throw restateEngineError(error);
    }
  }

  override async listGlobalMcpServers(
    options: { readonly cwd?: string } = {},
  ): Promise<readonly McpManagedServerInfo[]> {
    const servers = await this.mcpManagement((management) =>
      management.listServers({ cwd: options.cwd }),
    );
    return servers.map(toManagedServerInfo);
  }

  override async getGlobalMcpServer(
    name: string,
    options: { readonly cwd?: string } = {},
  ): Promise<McpManagedServerInfo> {
    const server = await this.mcpManagement((management) =>
      management.getServer(name, { cwd: options.cwd }),
    );
    return toManagedServerInfo(server);
  }

  override async listGlobalMcpServerAuthStatuses(
    options: { readonly cwd?: string; readonly verify?: boolean } = {},
  ): Promise<readonly GlobalMcpServerAuthStatus[]> {
    const statuses = await this.mcpManagement((management) =>
      management.listAuthStatuses({ cwd: options.cwd, verify: options.verify }),
    );
    return statuses as readonly GlobalMcpServerAuthStatus[];
  }

  override async inspectAppMcpServers(
    targets?: readonly McpServerLocator[],
    options: { readonly cwd?: string } = {},
  ): Promise<readonly AppMcpServerInspection[]> {
    const inspections = await this.mcpManagement((management) =>
      management.inspectServers(targets, { cwd: options.cwd }),
    );
    return inspections as readonly AppMcpServerInspection[];
  }

  override async addGlobalMcpServer(
    server: McpServerConfig,
    options: { readonly cwd?: string } = {},
  ): Promise<readonly McpManagedServerInfo[]> {
    const servers = await this.mcpManagement((management) =>
      management.addServer(server, { cwd: options.cwd }),
    );
    return servers.map(toManagedServerInfo);
  }

  override async updateGlobalMcpServer(
    server: McpServerConfig,
    options: { readonly cwd?: string } = {},
  ): Promise<readonly McpManagedServerInfo[]> {
    const servers = await this.mcpManagement((management) =>
      management.updateServer(server, { cwd: options.cwd }),
    );
    return servers.map(toManagedServerInfo);
  }

  override async removeGlobalMcpServer(
    name: string,
    options: { readonly cwd?: string } = {},
  ): Promise<readonly McpManagedServerInfo[]> {
    const servers = await this.mcpManagement((management) =>
      management.removeServer(name, { cwd: options.cwd }),
    );
    return servers.map(toManagedServerInfo);
  }

  /**
   * The legacy name-only entry point resolves its locator first: exactly one
   * enabled entry may own the runtime name, so a global/plugin collision
   * rejects instead of guessing which credential the flow acts on.
   */
  override async beginGlobalMcpServerAuth(
    name: string,
    options: { readonly cwd?: string } = {},
  ): Promise<BeginGlobalMcpServerAuthResult> {
    return this.mcpManagement(async (management) => {
      const query = { cwd: options.cwd };
      return management.beginServerAuth(await management.resolveServerByName(name, query), query);
    });
  }

  override async beginMcpServerAuth(
    locator: McpServerLocator,
    options: { readonly cwd?: string } = {},
  ): Promise<BeginGlobalMcpServerAuthResult> {
    return this.mcpManagement((management) =>
      management.beginServerAuth(locator, { cwd: options.cwd }),
    );
  }

  override async completeGlobalMcpServerAuth(
    input: {
      readonly flowId: string;
      readonly timeoutMs?: number;
    },
    signal?: AbortSignal,
  ): Promise<void> {
    return this.completeMcpServerAuth(input, signal);
  }

  override async completeMcpServerAuth(
    input: {
      readonly flowId: string;
      readonly timeoutMs?: number;
    },
    signal?: AbortSignal,
  ): Promise<void> {
    return this.mcpManagement((management) =>
      management.completeServerAuth(input, { signal }),
    );
  }

  override async cancelGlobalMcpServerAuth(flowId: string): Promise<void> {
    return this.cancelMcpServerAuth(flowId);
  }

  override async cancelMcpServerAuth(flowId: string): Promise<void> {
    return this.mcpManagement((management) => management.cancelServerAuth({ flowId }));
  }

  override async resetGlobalMcpServerAuth(
    name: string,
    options: { readonly cwd?: string } = {},
  ): Promise<void> {
    return this.mcpManagement(async (management) => {
      const query = { cwd: options.cwd };
      return management.resetServerAuth(await management.resolveServerByName(name, query), query);
    });
  }

  override async resetMcpServerAuth(
    locator: McpServerLocator,
    options: { readonly cwd?: string } = {},
  ): Promise<void> {
    return this.mcpManagement((management) =>
      management.resetServerAuth(locator, { cwd: options.cwd }),
    );
  }

  override async testGlobalMcpServer(
    name: string,
    options: { readonly cwd?: string } = {},
  ): Promise<McpTestResult> {
    return this.mcpManagement((management) =>
      management.testServer({ name, cwd: options.cwd }),
    );
  }

  /**
   * The inline-config channel of v1's `testGlobalMcpServer`: the same
   * schema-validated, unsaved probe — nothing has to be persisted first.
   */
  override async testGlobalMcpServerConfig(
    server: McpServerConfig,
    options: { readonly cwd?: string } = {},
  ): Promise<McpTestResult> {
    return this.mcpManagement((management) =>
      management.testServer({ server, cwd: options.cwd }),
    );
  }

  /**
   * Through the session scope's `SessionMcpService` view. This is a live
   * snapshot: create/resume no longer waits for MCP startup, so entries may
   * still be pending. The v2 `McpServerEntry` is field-identical with v1's
   * `McpServerInfo` (the cast bridges the two packages' type declarations).
   */
  override async listMcpServers(input: SessionIdRpcInput): Promise<readonly McpServerInfo[]> {
    const mcp = this.requireLiveSession(input.sessionId).accessor.get(ISessionMcpHandle);
    return mcp.connectionManager.list() as readonly McpServerInfo[];
  }

  /**
   * Working-directory MCP view (the connection set a session started there
   * would use), so `/mcp` is inspectable on a v2 session-less startup before
   * any session exists. Holds a project-scope activation while reading so a
   * fresh set's winning servers connect, and releases it before returning.
   * Same `McpServerEntry`-as-`McpServerInfo` cast as listMcpServers.
   */
  override async listWorkspaceMcpServers(
    workDir: string,
    options?: Pick<CreateSessionOptions, 'environmentId' | 'environmentCwd'>,
  ): Promise<readonly McpServerInfo[]> {
    return this.withWorkdir('listWorkspaceMcpServers', workDir, async ({ instance, workdir }) => {
      const pinned = options?.environmentId === 'local' ? options.environmentCwd : undefined;
      const mcp = await instance.program.acquireMcp(pinned ?? workdir.dirs.primary);
      let release: (() => Promise<void>) | undefined;
      try {
        release = await mcp.service.acquire();
        return mcp.service.connectionManager().list() as readonly McpServerInfo[];
      } finally {
        await release?.();
        mcp.dispose();
      }
    });
  }

  override async getMcpStartupMetrics(input: SessionIdRpcInput): Promise<McpStartupMetrics> {
    const mcp = this.requireLiveSession(input.sessionId).accessor.get(ISessionMcpHandle);
    await mcp.ready;
    return { durationMs: mcp.connectionManager.initialLoadDurationMs() };
  }

  /**
   * Same direct `reconnect` as v1's session RPC — the v2 view raises the
   * same `mcp.server_not_found` / `mcp.server_disabled` errors, and the tool
   * re-registration rides on the status listeners in both engines. The
   * "name + full config" channel upserts into the session's runtime source
   * (validated exactly like v1's session RPC); a session created with
   * ephemeral `caller` MCP servers rejects loudly.
   */
  override async reconnectMcpServer(input: ReconnectMcpServerRpcInput): Promise<void> {
    const mcp = this.requireLiveSession(input.sessionId).accessor.get(ISessionMcpHandle);
    if (input.config === undefined) {
      await mcp.connectionManager.reconnect(input.name);
      return;
    }
    if (!(mcp instanceof SessionMcpService) || mcp.listSources().some((source) => source.id === 'caller')) {
      throw new KimiError(
        ErrorCodes.NOT_IMPLEMENTED,
        'reconnectMcpServer with an explicit config is not supported for v2 sessions with ephemeral MCP servers',
      );
    }
    const replacement = parseReconnectMcpServerConfig(input.name, input.config);
    if (replacement.enabled === false) {
      throw new KimiError(
        ErrorCodes.MCP_SERVER_DISABLED,
        `MCP server is disabled: ${input.name}`,
      );
    }
    await mcp.upsertServer(input.name, replacement);
  }

  /**
   * v1's `addSessionMcpServer` over `SessionMcpService`: validate, optionally
   * persist to the user-level file, then upsert into the session's runtime
   * source. The v2 entry carries no `source`/`config` tags (the view does not
   * track origins). The same ephemeral-`caller` limitation as
   * {@link reconnectMcpServer} applies.
   */
  override async addSessionMcpServer(input: {
    readonly sessionId: string;
    readonly server: McpServerConfig;
    readonly persist?: boolean;
  }): Promise<McpServerInfo> {
    const session = this.requireLiveSession(input.sessionId);
    const mcp = session.accessor.get(ISessionMcpHandle);
    if (!(mcp instanceof SessionMcpService) || mcp.listSources().some((source) => source.id === 'caller')) {
      throw new KimiError(
        ErrorCodes.NOT_IMPLEMENTED,
        'addSessionMcpServer is not supported for v2 sessions with ephemeral MCP servers',
      );
    }
    const parsed = parseInlineMcpServer(input.server);
    const target = { ...parsed, name: normalizeServerName(parsed.name) };
    if (input.persist === true) {
      await this.withSessionWorkdir(input.sessionId, async ({ instance, workdir }) => {
        const cwd = await instance.program.effectiveMcpWorkDir(workdir.dirs.primary);
        await this.rejectProjectLayerPersistedMcpAdd(cwd, target.name);
        await this.mcpManagement((management) => management.addServer(target, { cwd }));
      });
    }
    await mcp.upsertServer(target.name, mcpConfigWithoutName(target));
    const entry = mcp.connectionManager.get(target.name);
    if (entry === undefined) {
      throw new KimiError(
        ErrorCodes.MCP_SERVER_NOT_FOUND,
        `MCP server "${target.name}" was not connected`,
      );
    }
    return entry as McpServerInfo;
  }
}

export function createKimiHarness(options: KimiHarnessOptions): KimiHarness {
  const rpc = new SDKRpcClientV2(options);
  rpc.suppressEngineSessionStarted();
  return new KimiHarness(rpc, {
    identity: rpc.identity,
    uiMode: options.uiMode,
    homeDir: rpc.homeDir,
    configPath: rpc.configPath,
    auth: rpc.auth,
    telemetry: rpc.telemetry,
    ensureConfigFile: () => rpc.ensureConfigFile(),
    onClose: () => rpc.close(),
    imageLimits: rpc.engineAccessor.get(IImageLimitsService),
    sessionStartedProperties: options.sessionStartedProperties,
    sessionStartedDynamicProperties: async ({ sessionId }) => {
      const session = getLiveSessionById(rpc.engineAccessor, sessionId);
      const worktrees = rpc.engineAccessor.get(IWorktreeService);
      const checkoutOf = (cwd: string) => worktrees.resolveCheckout(cwd);
      return {
        experimental_flags: rpc.enabledExperimentalFlags(),
        experimental_beta: rpc.experimentalBetaEnabled(),
        ...(session === undefined
          ? await storedSessionWorktreeProperties(rpc, sessionId, checkoutOf)
          : await sessionWorktreeProperties(session, checkoutOf)),
      };
    },
  });
}

async function storedSessionWorktreeProperties(
  rpc: SDKRpcClientV2,
  sessionId: string,
  checkoutOf: (cwd: string) => ReturnType<IWorktreeService['resolveCheckout']>,
) {
  const stored = await rpc.engineAccessor.get(ISessionIndex).get(sessionId);
  if (stored === undefined) return {};
  const local = stored.environmentId === undefined || stored.environmentId === LOCAL_ENVIRONMENT_ID;
  if (!local || stored.cwd === undefined) return worktreeSessionProperties(undefined);
  return worktreeSessionProperties(await checkoutOf(stored.cwd).catch(() => undefined));
}

/** v1's `requiredWorkDir`: reject blank and normalize to the canonical spelling. */
function normalizeRequiredWorkDir(operation: string, workDir: string): string {
  if (typeof workDir !== 'string' || workDir.trim() === '') {
    throw new KimiError(ErrorCodes.REQUEST_WORK_DIR_REQUIRED, `${operation} requires workDir`);
  }
  return normalizeWorkDir(workDir);
}

/**
 * The kap-server `POST /workspaces` rule applied to every SDK path that
 * registers a workDir as a workspace: the local root must exist and be a
 * directory — a missing root is rejected here instead of silently creating
 * a workspace record the engine's `resolveImplicit` would accept.
 */
async function assertUsableWorkDir(fs: IHostFileSystem, workDir: string): Promise<void> {
  const stat = await fs.stat(workDir).catch(() => undefined);
  if (stat === undefined) {
    throw new KimiError(ErrorCodes.FS_PATH_NOT_FOUND, `workDir ${workDir} does not exist`);
  }
  if (!stat.isDirectory) {
    throw new KimiError(ErrorCodes.FS_PATH_NOT_FOUND, `workDir ${workDir} is not a directory`);
  }
}

/**
 * Restate an engine `Error2` in the SDK's public error shape (`KimiError`,
 * what `isKimiError` branches on) so the engine-backed entry points throw
 * the same class the v1 client throws for the same failure. Non-Error2
 * failures (DI resolution bugs, aborts) pass through untouched.
 *
 * An engine code this build's registry does not declare (a newer engine than
 * the pinned SDK) restates as `internal` — stamping the unknown code would
 * mint a `KimiError` that `toKimiErrorPayload` cannot serialize (its
 * `KIMI_ERROR_INFO` lookup throws on undeclared codes).
 */
async function nullWhenGitUnavailable<T>(read: Promise<T>): Promise<T | null> {
  try {
    return await read;
  } catch (error) {
    if (isError2(error) && error.code === V2ErrorCodes.FS_GIT_UNAVAILABLE) return null;
    throw error;
  }
}

function restateEngineError(error: unknown): unknown {
  if (!isError2(error)) return error;
  const code: KimiErrorCode = isKimiErrorCode(error.code) ? error.code : ErrorCodes.INTERNAL;
  return new KimiError(code, error.message, {
    details: error.details as Record<string, unknown> | undefined,
    cause: error.cause,
  });
}

async function withKimiErrors<T>(call: Promise<T>): Promise<T> {
  try {
    return await call;
  } catch (error) {
    throw restateEngineError(error);
  }
}

/**
 * v1's `toManagedServerInfo` over the engine's managed view: flatten the
 * config to the top level (mutable entries carry the full values, read-only
 * entries the redacted `envKeys` / `headerKeys` lists) and tag it with the
 * source metadata.
 */
function toManagedServerInfo(server: McpManagedServer): McpManagedServerInfo {
  return {
    name: server.name,
    ...server.config,
    source: server.source,
    origin: server.origin,
    mutable: server.mutable,
    plugin: server.plugin,
  } as McpManagedServerInfo;
}

const NOTHING_GATED: Omit<WorkspaceTrustInfo, 'trusted' | 'projectRoot'> = {
  gatedMcpServers: [],
  gatedAdditionalDirs: [],
  additionalDirSources: [],
  warnings: [],
  instructionSources: { agentsMdPaths: [], skills: [], agentProfiles: [], paths: [] },
};

