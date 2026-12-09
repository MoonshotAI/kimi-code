/**
 * v2 wiring — an `SDKRpcClientBase` backed by the agent-core-v2 engine
 * (DI × Scope). The engine is
 * bootstrapped in-process and reached through the klient facade over the
 * memory transport, so every call crosses the same contract validation and
 * JSON round-trip as the networked transports.
 *
 * This is the only concrete `SDKRpcClientBase`. The `v1` mentions below name
 * the retired engine whose wire shape this class had to preserve, not a
 * second implementation that still ships: they mark where a result is
 * restored to a shape the SDK's public types promise.
 *
 * Migrated so far:
 * - `getExperimentalFeatures` → `klient.global.flags.list()`
 * - `listWorkspaceSkills` → not covered by the klient facade, so it goes
 *   through the `engineAccessor` escape hatch (the workspace instance's
 *   `IWorkspaceSkillCatalog`) instead.
 * - `suggestFiles` → same escape hatch (the workspace instance's
 *   `IWorkspaceFsService`).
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
 *   through
 *   {@link engineAccessor} where it does not (explicit session ids, resume,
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
 *   the `klient.session(id).agent(id)` facade; `cancel` → the same facade
 *   plus `ISessionInitService.cancelInit` (v1's cascade to the session-level
 *   /init run); `setThinking` / `compact` /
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
 *   the main agent's `IAgentSkillService` (the engine settles
 *   `{turn_id}` and applies v1's main-only metadata update itself);
 *   `generateAgentsMd` →
 *   `ISessionInitService` through the session scope; `getSessionWarnings` →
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
import { Readable } from 'node:stream';
import { ISessionMediaStore } from '@moonshot-ai/agent-core-v2';
import { buildDaemonFileUrl } from '@moonshot-ai/agent-core-v2';
import { join } from 'node:path';

import { encodeWorkDirKey, isAncestorOrSelf } from '@moonshot-ai/agent-core-v2/_base/utils/workdir-slug';
import { SessionMcpService } from '@moonshot-ai/agent-core-v2';
import { ITowerRateLimitService } from '@moonshot-ai/agent-core-v2';
import { readTowerStatusSummary } from '@moonshot-ai/agent-core-v2/features/tower/tools/status/statusReader';
import { loadMcpServers } from '@moonshot-ai/agent-core-v2/app/mcpConfig/configLoader';
import { ILogService } from '@moonshot-ai/agent-core-v2';
import { IAppendLogStore } from '@moonshot-ai/agent-core-v2/persistence/interface/appendLogStore';
import { ISessionLockService } from '@moonshot-ai/agent-core-v2';
import { bootstrap, DEFAULT_AGENT_PROFILE_NAME, drainLogCloses, drainQueryStoreDisposals, drainSessionIndexMirror, ensureKimiHome, ensureMainAgent, getOrRestoreAgent, reloadOnStale, agentContextOf, IAgentChangeNotifierService, IAgentContextMemoryService, IAgentConversationUndoService, IAgentCronService, IAgentFullCompactionService, IAgentGoalService, IAgentPluginService, IAgentLifecycleService, IAgentEnvironmentBindingService, IAgentEnvironmentService, IAgentLoopService, IAgentPermissionModeService, IAgentPermissionRulesService, IAgentPluginCommandService, IAgentProfileService, IAgentSkillService, IAgentSwarmService, IAgentHelloWorldService, IAgentTaskService, ISessionTokenCountingService, IAgentToolPolicyService, IAgentToolRegistryService, type HostUiCapability, type PluginNodeRunner, IAgentTowerService, IBootstrapService, IConfigService, IEventService, IFeedbackService, IFlagService, IHostEnvironment, IHostFileSystem, IMcpManagementService, IMcpOAuthService, IModelService, IProviderService, ISessionBtwService, ISessionContext, ISessionWorkdir, ISessionExportService, ISessionIndex, ISessionIndexMirror, ISessionInitService, ISessionManager, ISessionMcpHandle, ISessionMetadata, ISessionSkillCatalog, IAgentTodoService, ISessionWorkspaceContext, ITelemetryService, IProjectAliases, IProjectService, IProjectSessions, IProjectFsService, IWorktreeService, fsSuggestRequestSchema, ISessionActivityView, IProjectInstanceManager, IEnvironmentService, IEnvironmentDeclarationService, closeSessionById, followSessionLifecycles, getLiveSessionById, isError2, programForSession, setSessionArchived as applySessionArchive, environmentEntryInfo, snapshotAgentEnvironmentBinding, resumeSessionById, sessionDirOf, workspacePersistenceScope, logSeed, MAIN_AGENT_ID, missingConfiguredModelAlias, prepareSystemPromptContext, PRINT_MAX_TURNS_DEFAULT, PRINT_WAIT_CEILING_S_DEFAULT, ProfileError, ProfileErrors, Error2, resolveAgentTaskConfig, resolveConfigPath, resolveKimiHome, resolveLoggingConfig, resolvePrintBackgroundMode, summarizeSkill, towerEnterFailureMessage, parseCronExpression, type IAgentScopeHandle, type IDisposable, type ISessionScopeHandle, type McpManagedServer, Scope, type ServicesAccessor, ProjectInstance, type SessionSummary as CoreSessionSummary, type SessionSummary as V2SessionSummary, type ScopeSeed, IAgentModeMutexService, IAgentSuperAgentModeService, IAgentSpecService, ISessionPromptOptimizerService, SPEC_REQUIRED_FILES } from '@moonshot-ai/agent-core-v2';
import { assertKimiHostIdentity, createKimiDefaultHeaders } from '@moonshot-ai/kimi-code-oauth';
import type { FeedbackSubmitInput } from '@moonshot-ai/agent-core-v2/app/auth/feedback';
import {
  getLocale as getEngineLocale,
  setLocale as setEngineLocale,
  type Locale,
} from '@moonshot-ai/kimi-i18n';
import {
  RPCError,
  type AgentHandle,
  type Klient,
  type ImportCustomRegistryOptions,
  type ImportCustomRegistryResult,
  type RefreshProviderModelsOptions,
  type RefreshProviderModelsResponse,
} from '@moonshot-ai/klient';
import { createKlient } from '@moonshot-ai/klient/memory';
import { RemoteEnvironmentProviderFactory } from '@moonshot-ai/agent-core-v2/remote';

import { KimiAuthFacade } from '#/auth';
import { RegistryImportError } from '#/catalog';
import { ensureConfigFile, HookDefSchema } from '#/config/index';
import type { AgentContextData } from '#/context';
import { ErrorCodes, isKimiErrorCode, KimiError, type KimiErrorCode } from '#/errors';
import type { ExperimentalFeatureState } from '#/flag';
import { KimiHarness } from '#/kimi-harness';
import { configureDiagnosticLogging, log } from '#/logging/logger';
import type { BeginGlobalMcpServerAuthResult } from '#/mcp';
import {
  SDKRpcClientBase,
  type ActivatePluginCommandRpcInput,
  type ActivateSkillRpcInput,
  type ConfigSectionChange,
  type ImportContextRpcInput,
  type MoveSessionRpcInput,
  type OptimizePromptRpcInput,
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
  type SetSessionSpecModeRpcInput,
  type SetSessionSwarmModeRpcInput,
  type SetSessionHelloWorldModeRpcInput,
  type SetSessionHelloWorldStageRpcInput,
  type WaiveHelloWorldRunItemRpcInput,
  type SetSessionThinkingRpcInput,
  type SetSessionTowerModeRpcInput,
  type SetSessionSuperAgentModeRpcInput,
  type SessionSuperAgentModeResult,
  type UpdateSessionMetadataRpcInput,
} from '#/rpc';
import { noopTelemetryClient } from '#/telemetry';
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
  ConfigDiagnostics,
  CreateGoalInput,
  CreateCronTaskInput,
  CreateSessionOptions,
  EditGoalObjectiveInput,
  ExportSessionInput,
  ExportSessionResult,
  FileMeta,
  ForkSessionInput,
  GenerateSessionTitleInput,
  GetConfigOptions,
  GetCronTasksResult,
  CronTaskSnapshot,
  GlobalMcpServerAuthStatus,
  GoalSnapshot,
  GoalToolResult,
  JsonObject,
  KimiConfig,
  KimiConfigPatch,
  KimiHarnessOptions,
  KimiHostIdentity,
  KimiSshPasswordOptions,
  ListSessionsOptions,
  McpManagedServerInfo,
  McpServerConfig,
  McpServerInfo,
  McpServerLocator,
  McpStartupMetrics,
  McpTestResult,
  OAuthRefreshOutcome,
  OperationRecord,
  PluginCommandDef,
  PluginInfo,
  PluginSummary,
  PromptSubmissionResult,
  ReloadSummary,
  RenameSessionInput,
  ResumeSessionInput,
  ResumedAgentState,
  ResumedSessionSummary,
  SessionPlan,
  SpecSnapshot,
  SessionStatus,
  SessionSummary,
  SessionSummaryPage,
  SessionEnvironmentsInfo,
  SessionEnvironmentState,
  SessionTodoItem,
  SessionUsage,
  SkillSummary,
  SuggestFilesInput,
  SuggestFilesResult,
  GitPullRequest,
  GitQueryInput,
  GitStatusSummary,
  TelemetryClient,
  SessionPlacement,
  Unsubscribe,
  UploadFileOptions,
  WorkspaceTrustInfo,
  WorkspaceTrustInfoOptions,
  WorkspaceTrustInstructionSources,
} from '#/types';
import {
  diagnosticsToConfigDiagnostics,
  planProviderRemoval,
  resolvedConfigToKimiConfig,
} from '#/v2/config-mapper';
import { translateGlobalEvent } from '#/v2/event-mapper';
import {
  mcpConfigWithoutName,
  normalizeServerName,
  parseInlineMcpServer,
  parseReconnectMcpServerConfig,
} from '#/v2/global-mcp';
import { assertImportFits, buildImportContextMessage } from '#/v2/import-context';
import { foldAgentWireReplay, type FoldedAgentReplay } from '#/v2/resume-replay';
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
  /** How this host invokes `__plugin_run_node`; forwarded as `BootstrapInput.args.pluginNodeRunner`. */
  readonly pluginNodeRunner?: PluginNodeRunner;
  /** Extra DI seeds merged into the engine bootstrap, for hosts and tests that override a service. */
  readonly serviceSeeds?: ScopeSeed;
}

/**
 * The largest `setTimeout` delay before Node's timer overflows into an
 * immediate fire (2^31 - 1 ms ≈ 24.8 days) — the same bound v1's
 * `timeoutOutcome` clamps to.
 */
const MAX_TIMER_DELAY_MS = 0x7fffffff;

function promptSubmissionResult(result: {
  readonly turn_id?: number;
  readonly prompt_id: string;
  readonly created_at: string;
  readonly state: 'running' | 'queued' | 'blocked';
  readonly steered?: boolean;
}): PromptSubmissionResult {
  return {
    turnId: result.turn_id,
    promptId: result.prompt_id,
    createdAt: result.created_at,
    state: result.state,
    steered: result.steered === true,
  };
}

import {ISessionPromptPredictionService} from '@moonshot-ai/agent-core-v2';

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
   * The model/provider registries (`IModelService` / `IProviderService`)
   * share the config service's ready trap: their `get`/`list` reads are
   * synchronous over state that only exists after hydration, and every
   * agent-side model operation (profile bind, `setModel`, capability reads)
   * flows through them. Agent-interaction overrides await this before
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
    this.auth = new KimiAuthFacade({
      homeDir: this.homeDir,
      configPath: this.configPath,
      identity: this.identity,
      onRefresh: options.onOAuthRefresh,
      telemetry: this.telemetry,
    });

    const identity = assertKimiHostIdentity(this.identity);
    const { app } = bootstrap(
      {
        homeDir: this.homeDir,
        configPath: this.configPath,
        clientIdentity: identity,
        args: {
          // Host identity headers for the engine's outbound requests (model,
          // WebSearch, registry refresh). Without them the managed vendors go
          // out with the SDK's default User-Agent and no X-Msh-* at all.
          requestHeaders: createKimiDefaultHeaders({ homeDir: this.homeDir, ...identity }),
          // `--skills-dir` (v1 parity): explicit skill dirs replace default
          // user / project discovery for every session this client hosts.
          skillDirs: options.skillDirs,
          agentFiles: options.agentFiles,
          nonInteractive: options.nonInteractive,
          uiCapabilities: options.uiCapabilities,
          pluginNodeRunner: options.pluginNodeRunner,
        },
      },
      [
        ...logSeed(resolveLoggingConfig({ homeDir: this.homeDir, env: process.env })),
        ...(options.serviceSeeds ?? []),
      ],
    );
    // The engine seed above feeds the engine's own DI sink; the host-side
    // `log` surface (used by this client and by the embedding app) needs its
    // root logger configured separately or every `log.*` call is dropped.
    void configureDiagnosticLogging({ homeDir: this.homeDir, env: process.env });
    this.app = app;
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
    this.klient = createKlient({ scope: app, validate: false, clonePayloads: false });
    this.configReady = app.accessor.get(IConfigService).ready;
    this.installEngineTelemetry(options.telemetry);
    this.modelReady = Promise.all([
      this.configReady,
      app.accessor.get(IModelService).ready,
      app.accessor.get(IProviderService).ready,
    ]).then(() => undefined);
    this.appSubscriptions.push(
      // v1's stream carries `session.meta.updated` (the prompt metadata
      // path) — the one v1-visible fact the v2 engine publishes on the
      // process-global IEventService rather than a per-agent bus. Every other
      // global-bus type is a daemon/WS-edge event the in-process v1 client
      // never saw, so the translation filters down to that single type.
      this.app.accessor.get(IEventService).subscribe((event) => {
        const translated = translateGlobalEvent(event);
        if (translated !== undefined) this.receiveEvent(translated);
      }),
      // A session closed without going through this client (archive, an
      // engine-initiated close) drops its wiring with the scope. Close events
      // fire per workspace instance, so follow every instance — present and
      // future — through the App-scope registry.
      followSessionLifecycles(this.app.accessor, (service) =>
        service.onDidCloseSession((closed) => {
          this.unwireSession(closed.sessionId);
        }),
      ),
    );
  }

  async ensureConfigFile(): Promise<void> {
    await ensureConfigFile(this.configPath);
    // Surface a missing Git Bash early, before the TUI starts. The wait is
    // Windows-only: the failure cannot happen on POSIX, and `ready` also
    // covers the login-shell PATH enrichment, which spawns the user's login
    // shell (5s timeout) — config-only commands must not block on that.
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
    // Same shutdown order as kap-server: drain the session-index mirror while
    // the query store is still open, then await the asynchronous closes that
    // disposal fires — a host that removes homeDir right after close() must
    // not race an in-flight shard close (ENOTEMPTY on teardown).
    await this.app.accessor.get(ISessionIndexMirror).drain();
    // Await the OAuth service shutdown directly rather than after dispose():
    // its ledger-teardown dispose can queue behind slow async disposables, and
    // the accessor throws once the scope is disposed. shutdown() is
    // idempotent, so the ledger's own teardown turns into a no-op.
    await this.app.accessor.get(IMcpOAuthService).shutdown();
    const remoteEnvironmentProvider = await this.remoteEnvironmentProvider;
    await remoteEnvironmentProvider?.dispose();
    const appendLogStore = this.app.accessor.get(IAppendLogStore);
    this.app.dispose();
    await appendLogStore.drainRetirements();
    await drainSessionIndexMirror();
    await drainQueryStoreDisposals();
    await drainLogCloses();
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
   * Push the UI language into the in-process engine's translation instance.
   *
   * The engine reads its copy of the locale data through
   * `@moonshot-ai/kimi-i18n`, which detects a locale once at module load from
   * `KIMI_LANG`/`LANG`. A host that lets the user switch language at runtime
   * (`/settings` in the TUI) must forward the choice, or engine-side strings
   * (tool output, error copy) stay in the launch-time language while the UI
   * switches. Same-process only, like `engineAccessor`: the engine and the UI
   * share this module instance.
   */
  override setEngineLocale(locale: Locale): void {
    setEngineLocale(locale);
  }

  /** The locale the in-process engine is currently translating with. */
  override engineLocale(): Locale {
    return getEngineLocale();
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
  override get engineAccessor(): ServicesAccessor {
    return this.app.accessor;
  }

  override async getExperimentalFeatures(): Promise<readonly ExperimentalFeatureState[]> {
    return this.klient.global.flags.list();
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
    const fileId = `f_attachment_${new Bun.CryptoHasher('sha256')
      .update(mimeType)
      .update('\0')
      .update(input.data)
      .digest('hex')}`;
    await store.materialize({
      fileId, size: input.data.length, name: input.options.name, mimeType,
      stream: () => Readable.from([input.data]),
    });
    return buildDaemonFileUrl(fileId);
  }

  override async deleteFile(fileId: string): Promise<void> {
    return this.klient.global.files.delete(fileId);
  }

  /**
   * Session-less workspace handler resolution shared by the workspace query
   * surfaces: normalize, reject a missing / non-directory root (the
   * `POST /workspaces` rule), then create-or-get the handler.
   */
  private async withWorkspaceInstance<T>(
    operation: string,
    workDir: string,
    use: (instance: ProjectInstance) => Promise<T>,
  ): Promise<T> {
    const root = normalizeRequiredWorkDir(operation, workDir);
    await assertUsableWorkDir(this.engineAccessor.get(IHostFileSystem), root);
    const lease = await this.engineAccessor.get(IProjectInstanceManager).acquire({ root });
    try {
      return await use(lease.instance);
    } finally {
      lease.dispose();
    }
  }

  /**
   * Through the workspace handler's `IWorkspaceSkillCatalog` — the engine's
   * own merged view (builtin / user / explicit / extra / workspace-root /
   * plugin), so the session-less list matches what a session would serve.
   * `IWorkspaceInstanceManager.acquire` is create-or-get: session creation
   * materializes the instance anyway.
   */
  override async listWorkspaceSkills(workDir: string): Promise<readonly SkillSummary[]> {
    return this.withWorkspaceInstance('listWorkspaceSkills', workDir, async (handler) => {
      const catalog = handler.program.skills;
      await catalog.ready;
      return catalog.catalog.listSkills().map(summarizeSkill);
    });
  }

  /**
   * The same engine suggest the kap-server `fs:suggest` routes serve (fuzzy
   * scoring, directories included, gitignore respected), either through the
   * workspace handler's local fs or a live session's own working directory.
   */
  override async suggestFiles(
    workDir: string,
    input: SuggestFilesInput,
  ): Promise<SuggestFilesResult | undefined> {
    const parsed = fsSuggestRequestSchema.safeParse({
      query: input.query,
      limit: input.limit ?? 50,
      follow_gitignore: input.followGitignore ?? true,
      show_hidden: false,
    });
    if (!parsed.success) {
      const issue = parsed.error.issues[0];
      const where =
        issue !== undefined && issue.path.length > 0 ? `${String(issue.path[0])}: ` : '';
      throw new KimiError(
        ErrorCodes.REQUEST_INVALID,
        `suggestFiles ${where}${issue?.message ?? 'invalid input'}`,
      );
    }
    const suggest = async (fs: { suggest(input: typeof parsed.data): Promise<{ items: readonly { path: string; name: string; kind: 'file' | 'directory' | 'symlink'; match_positions: readonly number[] }[]; truncated: boolean }> }) => {
      const result = await fs.suggest(parsed.data);
      return {
        items: result.items.map((item) => ({
          path: item.path,
          name: item.name,
          kind: item.kind,
          matchPositions: item.match_positions,
        })),
        truncated: result.truncated,
      };
    };
    if (input.sessionId !== undefined) {
      return suggest(this.requireLiveSession(input.sessionId).accessor.get(ISessionWorkdir).fs);
    }
    return this.withWorkspaceInstance('suggestFiles', workDir, (handler) => suggest(handler.program.fs));
  }

  /**
   * The same engine git status the kap-server `fs:git_status` action serves:
   * a live session's working directory on the session's own environment, or
   * `workDir` on this machine. The pull request is read separately so a slow
   * `gh` never delays the status.
   */
  override async getGitStatus(
    workDir: string,
    input: GitQueryInput,
  ): Promise<GitStatusSummary | null> {
    const read = (fs: Pick<IProjectFsService, 'gitStatus'>) =>
      nullWhenGitUnavailable(fs.gitStatus({ include_pull_request: false }));
    const status =
      input.sessionId !== undefined
        ? await read(this.requireLiveSession(input.sessionId).accessor.get(ISessionWorkdir).fs)
        : await this.withWorkspaceInstance('getGitStatus', workDir, (handler) =>
            read(handler.program.fs),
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

  override async getGitPullRequest(
    workDir: string,
    input: GitQueryInput,
  ): Promise<GitPullRequest | null> {
    const read = (fs: Pick<IProjectFsService, 'pullRequest'>) =>
      nullWhenGitUnavailable(fs.pullRequest({}));
    const found =
      input.sessionId !== undefined
        ? await read(this.requireLiveSession(input.sessionId).accessor.get(ISessionWorkdir).fs)
        : await this.withWorkspaceInstance('getGitPullRequest', workDir, (handler) =>
            read(handler.program.fs),
          );
    return found;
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
    return withKimiErrors(this.engineAccessor.get(IWorktreeService).remove(input));
  }

  /**
   * klient has no workspace-trust facade; composed directly from the engine
   * via {@link engineAccessor} — the same `IWorkspaceInstanceManager.acquire({ root })`
   * path
   * `createSession` takes. The disclosure of what trusting would activate is
   * computed inside the engine by `WorkspaceTrustDisclosureService`.
   */
  override async getWorkspaceTrustInfo(
    workDir: string,
    _options?: WorkspaceTrustInfoOptions,
  ): Promise<WorkspaceTrustInfo> {
    return this.withWorkspaceInstance('getWorkspaceTrustInfo', workDir, async (handler) => {
      const projectRoot = normalizeWorkDir(handler.root);
      const trusted = await handler.program.trust.get();
      if (trusted) {
        return {
          trusted: true,
          projectRoot,
          gatedMcpServers: [],
          gatedAdditionalDirs: [],
          additionalDirSources: [],
          warnings: [],
          instructionSources: EMPTY_INSTRUCTION_SOURCES,
        };
      }
      const activation = await handler.program.trustDisclosure.describeGatedActivation();
      return {
        trusted: false,
        projectRoot,
        gatedMcpServers: activation.mcpServers,
        gatedAdditionalDirs: activation.additionalDirs,
        additionalDirSources: activation.additionalDirSources,
        warnings: activation.warnings,
        instructionSources: activation.instructionSources,
      };
    });
  }

  override async getWorkspaceAdditionalDirs(workDir: string): Promise<readonly string[]> {
    const lease = await this.engineAccessor
      .get(IProjectInstanceManager)
      .acquire({ root: workDir });
    try {
      const dirs = lease.instance.program.dirs;
      await dirs.ready;
      return [...dirs.additionalDirs];
    } finally {
      lease.dispose();
    }
  }

  /**
   * klient has no workspace-trust facade; see {@link getWorkspaceTrustInfo}.
   * The flip fires `IWorkspaceTrust.onDidChange`, which makes the engine's
   * `workspaceMcpConfig` reload with project files included — project MCP
   * servers connect live, no restart needed.
   */
  override async trustWorkspace(
    workDir: string,
    _options?: Pick<WorkspaceTrustInfoOptions, 'sessionId'>,
  ): Promise<void> {
    await this.withWorkspaceInstance('trustWorkspace', workDir, async (handler) => {
      await handler.program.trust.trust();
    });
  }

  override async resolveSessionPlacement(workDir: string): Promise<SessionPlacement> {
    const dir = normalizeRequiredWorkDir('resolveSessionPlacement', workDir);
    await assertUsableWorkDir(this.engineAccessor.get(IHostFileSystem), dir);
    const project = await this.engineAccessor.get(IProjectService).resolveImplicit(dir);
    const projectRoot = normalizeWorkDir(project.root);
    return {
      projectId: project.id,
      projectRoot,
      workDir: dir,
      environmentCwd: normalizeWorkDir(dir) === projectRoot ? undefined : dir,
    };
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

  override onConfigSectionChanged(listener: (change: ConfigSectionChange) => void): Unsubscribe {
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
    const [providers, models, defaultModel, defaultProvider] = await Promise.all([
      this.klient.global.config.inspect<Record<string, unknown>>('providers'),
      this.klient.global.config.inspect<Record<string, Record<string, unknown>>>('models'),
      this.klient.global.config.inspect<string>('defaultModel'),
      this.klient.global.config.inspect<string>('defaultProvider'),
    ]);
    const plan = planProviderRemoval({
      providers: providers.userValue,
      models: models.userValue,
      defaultModel: defaultModel.userValue,
      defaultProvider: defaultProvider.userValue,
      providerId,
    });
    const sections: Record<string, unknown> = {
      providers: plan.providers,
      models: plan.models,
    };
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

  override async installPlugin(source: string): Promise<PluginSummary> {
    return this.klient.global.plugins.install(source);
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
    // The v2 engine's hook-event union is a superset of v1's (`TurnStarted`,
    // `UserPromptQueued`, `TaskStarted`, `SessionHeartbeat` are v2-only). The
    // SDK contract keeps the v1 `PluginInfo` shape, so hooks using v2-only
    // events are dropped from the projection — mirroring how the config
    // mapper drops config domains v1 does not know.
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
    input: SessionIdRpcInput,
  ): Promise<readonly PluginCommandDef[]> {
    void input;
    return this.listPluginCommandsGlobal();
  }

  /** App-global live view of the enabled plugin commands, no session required. */
  override async listPluginCommandsGlobal(): Promise<readonly PluginCommandDef[]> {
    return this.klient.global.plugins.listCommands();
  }

  // -----------------------------------------------------------------------
  // Session lifecycle
  //
  // The v2 engine splits what v1's SessionStore + in-memory session map did
  // across the app-scope `ISessionIndex` (persisted read model),
  // `ISessionManager` (live sessions and per-workspace lifecycle controllers),
  // `IWorkspaceInstanceManager` (leased workspace `Program` instances), and
  // live session scopes), and the session-scope
  // metadata/workspace services. The klient facade covers listing and the
  // metadata mutations of a LIVE session; everything that needs an explicit
  // session id, a resume, or a workspace command goes through the
  // `engineAccessor` escape hatch (named per method below).
  // -----------------------------------------------------------------------

  private liveSession(sessionId: string): ISessionScopeHandle | undefined {
    return getLiveSessionById(this.engineAccessor, sessionId);
  }

  /**
   * True while the session's main agent is mid-turn, compacting, holding a
   * queued prompt or running background tasks. Archiving a live session drains
   * and ends its turn, so the caller must stop that work first.
   */
  private mainAgentBusy(sessionId: string): boolean {
    const session = this.liveSession(sessionId);
    if (session === undefined) return false;
    const agent = session.accessor.get(IAgentLifecycleService).handleOf(MAIN_AGENT_ID);
    if (agent === undefined) return false;
    const loop = agent.accessor.get(IAgentLoopService).snapshot();
    if (loop.state === 'running' || loop.queue.length > 0 || loop.hasPendingRequests) return true;
    if (agent.accessor.get(IAgentFullCompactionService).compacting !== null) return true;
    return agent.accessor.get(IAgentTaskService).list(true).length > 0;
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
  private runSessionAccessAll<T>(
    sessionIds: readonly string[],
    work: () => Promise<T>,
  ): Promise<T> {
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
  private async withTemporarySession<T>(sessionId: string, action: () => Promise<T>): Promise<T> {
    if (this.liveSession(sessionId) !== undefined) return action();
    const handle = await resumeSessionById(this.engineAccessor, sessionId);
    if (handle === undefined) throw SDKRpcClientV2.sessionNotFound(sessionId);
    try {
      return await action();
    } finally {
      await closeSessionById(this.engineAccessor, sessionId);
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
    if (handle === undefined) throw SDKRpcClientV2.sessionNotFound(sessionId);
    return handle;
  }

  /**
   * v1's persist-add project guard ported to the workspace loader. This read
   * deliberately includes the project layer even while the workspace is
   * untrusted: a user-level write must not create a shadow that springs into
   * conflict when the workspace is trusted later.
   */
  private async rejectProjectLayerPersistedMcpAdd(cwd: string, name: string): Promise<void> {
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
    // v1's print-steer counters die with the Session object; drop ours with
    // every close path (ours, the engine's, or a delete).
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
    // The live aggregate is authoritative for a live session: a just-resumed
    // session already has the restored outcome in memory, while the metadata
    // document can lag both the backfill and the clear (a retry started after
    // a failure), so never read the document here.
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
    const main = await this.materializeMainAgent(handle, undefined, (message) => {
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
        (error.code !== ErrorCodes.CONFIG_INVALID &&
          error.code !== ProfileErrors.codes.MODEL_CONFIG_INVALID)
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
      } catch {
        // No agents directory at all → the main agent is the whole roster.
      }
      for (const agentId of subagentIds) {
        try {
          // `create` is create-or-get and cold-restores the persisted wire.
          await handle.accessor.get(IAgentLifecycleService).create({ agentId });
          agents[agentId] = await this.resumedAgentState(
            handle,
            handle.accessor.get(IAgentLifecycleService).handleOf(agentId)!,
            'sub',
            replay.replayTurnLimit,
          );
        } catch {
          // Best-effort, same as v1: a subagent whose restore fails is left
          // out of the map (v1 logs a warning and continues with the rest).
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
    const profile = agent.accessor.get(IAgentProfileService).data();
    const toolPolicy = agent.accessor.get(IAgentToolPolicyService);
    const tools = agent.accessor
      .get(IAgentToolRegistryService)
      .list()
      .map((tool) => ({
        name: tool.name,
        description: tool.description,
        active: toolPolicy.isToolActive(tool.name, tool.source),
        source: tool.source,
      }));
    return { type,
      config: {
        cwd: ctx.cwd,
        provider: undefined,
        modelAlias: profile.modelAlias,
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
      helloWorldMode: agent.accessor.get(IAgentHelloWorldService).isActive,
      helloWorldStage: agent.accessor.get(IAgentHelloWorldService).run?.stage,
      usage: usage as ResumedAgentState['usage'],
      tools: tools as ResumedAgentState['tools'],
      toolStore: folded.toolStore,
      background: background as readonly BackgroundTaskInfo[],
    };
  }

  /**
   * Every v2 workspace-id bucket addressing `workDir` (already normalized):
   * the registered workspace's alias set when the catalog knows the root, or
   * the freshly minted bucket key for index-only sessions (mirrors how v1's
   * store lists a bucket that never touched the workspace registry).
   */
  private async workspaceIdsFor(workDir: string): Promise<readonly string[]> {
    const workspaces = await this.klient.global.workspaces.list();
    const ids: string[] = [];
    for (const workspace of workspaces) {
      if (normalizeWorkDir(workspace.root) === workDir) {
        ids.push(
          ...(await this.engineAccessor.get(IProjectAliases).resolveAliasIds(workspace.id)),
        );
        continue;
      }
      const members = workspace.additionalDirs ?? [];
      if (members.some((dir) => normalizeWorkDir(dir) === workDir)) ids.push(workspace.id);
    }
    const implicit = await this.engineAccessor.get(IProjectService).peekImplicit(workDir);
    ids.push(...(await this.engineAccessor.get(IProjectAliases).resolveAliasIds(implicit.id)));
    if (ids.length === 0) return [encodeWorkDirKey(workDir)];
    return [...new Set(ids)];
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
    const includeArchived = input.archivedOnly === true ? true : input.includeArchived;
    const workDir =
      input.workDir === undefined ? undefined : normalizeRequiredWorkDir('listSessions', input.workDir);
    const workspaceIds = workDir === undefined ? undefined : await this.workspaceIdsFor(workDir);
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
    const memberIds = new Set<string>();
    if (workDir !== undefined) {
      for (const workspace of workspaces) {
        const dirs = workspace.additionalDirs ?? [];
        if (!dirs.some((dir) => normalizeWorkDir(dir) === workDir)) continue;
        for (const aliasId of await aliases.resolveAliasIds(workspace.id)) memberIds.add(aliasId);
      }
    }
    const toSummaries = (items: readonly V2SessionSummary[]): SessionSummary[] =>
      items.flatMap((item) => this.mapIndexSummary(item, workspacesById) ?? []);
    const visible = (summary: SessionSummary): boolean =>
      input.includeSuperAgent === true || summary.metadata?.['superagentRole'] === undefined;
    if (workDir !== undefined && input.sessionId === undefined && input.scope !== undefined) {
      const projectSessions = this.engineAccessor.get(IProjectSessions);
      const scoped: SessionSummary[] = [];
      let scopedBefore = input.before;
      // Entries dropped by the mapping or hidden by the SuperAgent filter
      // shrink the page; keep pulling keyset pages until the requested size is
      // filled so callers never see a short or empty page that still carries a
      // cursor — the same invariant the unscoped branch below upholds.
      for (;;) {
        const remaining = input.limit === undefined ? undefined : input.limit - scoped.length;
        if (remaining !== undefined && remaining <= 0) break;
        const query = {
          includeArchived,
          limit: remaining,
          before: scopedBefore,
        };
        const page =
          input.scope === 'project'
            ? await projectSessions.listForProject(workDir, query)
            : await projectSessions.listForWorkdir(workDir, query);
        if (page.items.length === 0) return { items: scoped, nextCursor: undefined };
        for (const summary of toSummaries(page.items)) {
          if (!visible(summary)) continue;
          if (input.archivedOnly === true && summary.archived !== true) continue;
          scoped.push(summary);
        }
        if (page.nextCursor === undefined) return { items: scoped, nextCursor: undefined };
        scopedBefore = page.nextCursor;
        if (input.limit === undefined) return { items: scoped, nextCursor: scopedBefore };
      }
      return { items: scoped, nextCursor: scopedBefore };
    }
    const collected: SessionSummary[] = [];
    let before = input.before;
    // Entries dropped by the mapping (unrecoverable workDir) shrink the page;
    // keep pulling keyset pages until the requested size is filled so callers
    // never see a short or empty page that still carries a cursor.
    for (;;) {
      const remaining = input.limit === undefined ? undefined : input.limit - collected.length;
      if (remaining !== undefined && remaining <= 0) break;
      const page = await this.klient.global.sessions.list({
        workspaceIds,
        sessionId: input.sessionId,
        includeArchived,
        limit: remaining,
        before,
      });
      if (page.items.length === 0) return { items: collected, nextCursor: undefined };
      for (const item of page.items) {
        const summary = this.mapIndexSummary(item, workspacesById);
        if (summary === undefined) continue;
        if (!visible(summary)) continue;
        if (input.archivedOnly === true && summary.archived !== true) continue;
        if (workDir !== undefined && !memberIds.has(item.workspaceId) && !isAncestorOrSelf(workDir, normalizeWorkDir(summary.workDir))) continue;
        collected.push(summary);
      }
      if (page.nextCursor === undefined) return { items: collected, nextCursor: undefined };
      before = page.nextCursor;
      if (input.limit === undefined) return { items: collected, nextCursor: before };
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
    item: CoreSessionSummary,
    workspacesById: ReadonlyMap<string, { readonly root: string }>,
  ): SessionSummary | undefined {
    const projectRoot = workspacesById.get(item.workspaceId)?.root;
    const workDir = item.cwd ?? projectRoot;
    if (workDir === undefined) return undefined;
    // A live session reports its own outcome; the index may still carry a
    // stale one while the mirror's clear is queued (a fresh turn just
    // started after a failure).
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
        workspacePersistenceScope(bootstrapService.scope('sessions'), item.workspaceId),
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
    // An explicit id takes the per-session queue so the check-then-create
    // below is atomic against another create/close of the same id; a random
    // id has no contenders and needs no serialization.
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
        this.liveSession(input.id) ?? (await this.engineAccessor.get(ISessionIndex).get(input.id));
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
      mainAgentBinding: input.environmentId === undefined || input.environmentId === 'local'
        ? undefined
        : {
            profile: DEFAULT_AGENT_PROFILE_NAME,
            model: input.model,
            thinking: input.thinking,
          },
    });
    // Wired before the optional main-agent materialization so a profile-bind
    // warning (oversized AGENTS.md) reaches the listeners like v1's create.
    this.wireSession(handle);
    if (
      input.model !== undefined ||
      input.thinking !== undefined ||
      input.permission !== undefined
    ) {
      const agent = await this.materializeMainAgent(
        handle,
        input.environmentId === undefined || input.environmentId === 'local'
          ? { model: input.model, thinking: input.thinking }
          : undefined,
      );
      if (input.permission !== undefined) {
        agent.accessor.get(IAgentPermissionModeService).setMode(input.permission);
      }
    }
    if (input.metadata !== undefined) {
      await this.klient.session(handle.id).update({ custom: { ...input.metadata } });
    }
    // v1 returns the caller's metadata verbatim on create (not the merged
    // custom map a later listing would report), so override it here too.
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
   * the
   * klient facade fork takes no explicit target id. `turnIndex` truncation and
   * the live-source history conflicts (v1's `SESSION_FORK_ACTIVE_TURN`) are the
   * engine's own now, so their failures cross the in-process call with v1's
   * codes and details (`request.invalid` with `{turnIndex, availableTurns}` /
   * `session.fork_active_turn`). The default title still differs by design
   * (v1: "New Session", v2: "Fork: <source>") — pass an explicit title for
   * identical results.
   */
  override async forkSession(input: ForkSessionInput): Promise<SessionSummary> {
    // The source session's reads (metadata, wire flush) stay atomic against
    // its close/reload through the per-session queue; an explicit target id
    // takes a second (sorted) queue so fork(A→X) is also atomic against
    // create(X) / fork(B→X).
    return this.runSessionAccessAll(
      input.forkId === undefined ? [input.id] : [input.id, input.forkId],
      async () => {
        try {
          const program = await programForSession(this.engineAccessor, input.id);
          if (program === undefined) throw SDKRpcClientV2.sessionNotFound(input.id);
          const meta = await this.engineAccessor.get(ISessionManager).fork({
            sourceSessionId: input.id,
            newSessionId: input.forkId,
            title: input.title,
            metadata: input.metadata,
            turnIndex: input.turnIndex,
          });
          const handle = await resumeSessionById(this.engineAccessor, meta.id);
          if (handle === undefined) throw SDKRpcClientV2.sessionNotFound(meta.id);
          this.wireSession(handle);
          return await this.resumedSessionSummary(handle);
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

  override setSessionArchived(input: {
    readonly sessionId: string;
    readonly archived: boolean;
  }): Promise<void> {
    return this.runSessionAccess(input.sessionId, async () => {
      if (input.archived && this.mainAgentBusy(input.sessionId)) {
        throw new KimiError(
          ErrorCodes.SESSION_BUSY,
          `Session "${input.sessionId}" is busy; stop the turn before archiving`,
          { details: { sessionId: input.sessionId } },
        );
      }
      const outcome = await applySessionArchive(
        this.engineAccessor,
        input.sessionId,
        input.archived,
      );
      if (outcome === 'not_found') throw SDKRpcClientV2.sessionNotFound(input.sessionId);
    });
  }

  /**
   * Through `engineAccessor` (the App-scoped `ISessionManager.delete`)
   * `ISessionManager.delete`
   * `ISessionLifecycleService.delete`) because the klient facade's
   * `session(id).delete()` reports a missing session with its own
   * `RPCError(NOT_FOUND)` where v1's store failure is a
   * `KimiError(SESSION_NOT_FOUND)` — the pre-check here keeps the v1 shape.
   * The engine's delete mirrors v1's order: close the live session first
   * (which also drops this client's wiring via the close subscription), then
   * remove the session dir, the index entry, and journal the deletion.
   */
  override async deleteSession(input: SessionIdRpcInput): Promise<void> {
    // Same per-session queue as close/reload: a delete serializes against
    // every other lifecycle operation on the session.
    return this.runSessionAccess(input.sessionId, async () => {
      try {
        await this.engineAccessor.get(ISessionManager).delete(input.sessionId);
      } catch (error) {
        // The session vanished between the index check and the delete: the
        // engine's own not-found crosses as an Error2 — restate it in v1's shape.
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
   * `restore`,
   * which would also clear the archived flag — v1's resume does not).
   * `includeSubagents` / `replayTurnLimit` shape the returned per-agent
   * snapshot exactly like v1: subagent states are folded best-effort from
   * each persisted agent wire, and every agent's replay is trimmed to the
   * most recent N user turns via the shared `limitAgentReplayByTurns`.
   */
  override async resumeSession(input: ResumeSessionInput): Promise<ResumedSessionSummary> {
    // v1 re-resolves caller-provided additional dirs on every resume and
    // merges them over the workspace-local set; the engine's resume options
    // union them into the workspace-local shared in-memory set while the
    // scope is materialized. Unlike v1, the v2
    // engine has no caller `mcpServers` channel on create/resume (caller
    // servers are an ACP-side concern to be designed separately).
    return this.runSessionAccess(input.id, async () => {
      // The main agent's fold depends only on the persisted wire, never on
      // the restore outcome, so it starts as soon as the wire path is known
      // and overlaps the engine's materialization.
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
          workspacePersistenceScope(bootstrap.scope('sessions'), summary.workspaceId),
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
        live === undefined
          ? await this.engineAccessor.get(ISessionIndex).get(sessionId)
          : undefined;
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
          if (agentHandle.accessor.get(IAgentFullCompactionService).compacting !== null) {
            throw new KimiError(
              ErrorCodes.TURN_AGENT_BUSY,
              `Session "${sessionId}" cannot be reloaded while compaction is running`,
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
        await this.reloadWorkspaceCatalogs(
          live?.accessor.get(ISessionContext).workspaceId ?? indexEntry?.workspaceId,
        );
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
        .notifyAllChanges({ previousSubagentNames: reloadGuard?.previousSubagentNames });
      this.wireSession(handle);
      return this.resumedSessionSummary(handle);
    });
  }

  private async reloadWorkspaceCatalogs(workspaceId: string | undefined): Promise<void> {
    if (workspaceId === undefined) return;
    const target = this.engineAccessor.get(IProjectInstanceManager).get(workspaceId);
    if (target === undefined) return;
    await target.program.reload();
  }

  override moveSession(input: MoveSessionRpcInput): Promise<ResumedSessionSummary> {
    const sessionId = input.sessionId;
    const workDir = normalizeRequiredWorkDir('moveSession', input.workDir);
    return this.runSessionAccess(sessionId, async () => {
      await this.configReady;
      const handle = await withKimiErrors(
        this.engineAccessor.get(ISessionManager).moveToWorkDir({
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
          .filter((session) => session.accessor.get(ISessionContext).workspaceId === handler.id);
        await Promise.all(
          sessions.map(async (session) => {
            if (session.id === excludedSessionId) return;
            const main = session.accessor.get(IAgentLifecycleService).handleOf(MAIN_AGENT_ID);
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
   * Through the leased `WorkspaceInstance.program.dirs` (`IWorkspaceDirs`) — the
   * workspace-level add-dir surface: `persist: true` (default) appends to the
   * project-local `.kimi-code/local.toml`, `persist: false` joins the
   * handler's shared in-memory set. The set is shared by every session of
   * the workspace (a v1 `persist: false` dir was session-scoped and written
   * into session metadata to survive a resume; the v2 handler keeps it for
   * every session of the workspace until the process exits). Returns the
   * same `{additionalDirs, projectRoot, configPath, persisted}` shape as v1.
   */
  override async addAdditionalDir(input: AddAdditionalDirInput): Promise<AddAdditionalDirResult> {
    const handle = this.requireLiveSession(input.id);
    const workspaceId = handle.accessor.get(ISessionContext).workspaceId;
    const lease = await this.engineAccessor.get(IProjectInstanceManager).acquire({ workspaceId });
    try {
      return await lease.instance.program.dirs.addDir({ path: input.path, persist: input.persist });
    } finally {
      lease.dispose();
    }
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

  // -----------------------------------------------------------------------
  // Agent interaction
  //
  // v1 serves these from the session's eagerly-created main agent, already
  // configured with the model/thinking defaults. The v2 engine splits them
  // across the klient agent facade (model / permission / plan / context /
  // usage / cancel — validated contract calls) and agent-scope services the
  // facade does not cover (thinking, compaction, undo, context mutation),
  // reached through the live session handle. Every override requires a live
  // session (v1's `requireSession`) and resolves the target agent from
  // `interactiveAgentId`: the main agent materializes on first use with the
  // default profile bound (v1's eager equivalent); any other agent is lazily
  // rebuilt from its persisted session metadata when the live scope is gone
  // (session reload), falling back to v1's `AGENT_NOT_FOUND` only when the
  // agent was never registered.
  // -----------------------------------------------------------------------

  /**
   * The session's materialized main agent with v1's eager default binding
   * applied: a freshly created agent whose profile is still unbound gets the
   * default profile + configured default model (the same bind kap-server's
   * prompt route performs on first use). A home with no configured model
   * leaves the agent unbound instead of failing — v1's model-less session
   * reads (`model: undefined`, `'off'` thinking, zero capabilities) map onto
   * the unbound state exactly.
   */
  private async materializeMainAgent(
    session: ISessionScopeHandle,
    binding?: { readonly model?: string; readonly thinking?: string },
    onWarning?: (message: string) => void,
  ): Promise<IAgentScopeHandle> {
    await this.modelReady;
    const context = await ensureMainAgent(session);
    const agent = session.accessor.get(IAgentLifecycleService).handleOf(context.agentId);
    if (agent === undefined) {
      throw new KimiError(ErrorCodes.AGENT_NOT_FOUND, 'Main agent was not found');
    }
    const profile = agent.accessor.get(IAgentProfileService);
    const data = profile.data();
    if (binding !== undefined || data.profileName === undefined) {
      try {
        await profile.bind({
          profile: DEFAULT_AGENT_PROFILE_NAME,
          model: binding?.model,
          thinking: binding?.thinking,
        });
      } catch (error) {
        if (
          binding === undefined &&
          error instanceof ProfileError &&
          error.code === ProfileErrors.codes.MODEL_NOT_CONFIGURED
        ) {
          return agent;
        }
        if (binding === undefined && data.modelAlias !== undefined && isError2(error)) {
          const model = error.details?.['model'];
          if (
            error.code === ErrorCodes.CONFIG_INVALID &&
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
    }
    return agent;
  }

  /** The target agent's live scope handle (see the section header). */
  private async agentScope(sessionId: string): Promise<IAgentScopeHandle> {
    const session = this.requireLiveSession(sessionId);
    const agentId = this.interactiveAgentId;
    if (agentId === MAIN_AGENT_ID) return this.materializeMainAgent(session);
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
  private async agentFacade(sessionId: string): Promise<AgentHandle> {
    await this.agentScope(sessionId);
    return this.klient.session(sessionId).agent(this.interactiveAgentId);
  }

  /**
   * Through the agent loop (`IAgentLoopService.setModel`) rather than the
   * profile service: the loop owns the bound requester, and a legacy session
   * restored without a profile name binds here through the loop adapter, so
   * the next prompt uses the selected model instead of the one it restored.
   * Both engines resolve the alias up front, report the resolved provider
   * name, and reject an unknown alias with `config.invalid` (only the
   * trailing message wording differs).
   */
  override async setModel(input: SetSessionModelRpcInput): Promise<SetSessionModelRpcResult> {
    const agent = await this.agentScope(input.sessionId);
    return agent.accessor.get(IAgentLoopService).setModel(input.model);
  }

  /**
   * Through the agent scope (`IAgentProfileService.setThinking`) — no klient
   * facade exists. Same registry-driven strictness as v1's
   * `setThinkingEffort`: an unlisted effort on a strict-thinking model
   * rejects with `model.config_invalid` and the same message on both
   * engines; anything else normalizes through the same resolution.
   */
  override async setThinking(input: SetSessionThinkingRpcInput): Promise<void> {
    const agent = await this.agentScope(input.sessionId);
    agent.accessor.get(IAgentProfileService).setThinking(input.effort);
  }

  override async setPermission(input: SetSessionPermissionRpcInput): Promise<void> {
    const agent = await this.agentFacade(input.sessionId);
    return agent.setPermission(input.mode);
  }

  /**
   * v1 maps the toggle onto two RPCs (`enterPlan` / `cancelPlan`); so does v2.
   * Routed through the mode mutex so entering plan evicts spec/tower first.
   */
  override async setPlanMode(input: SetSessionPlanModeRpcInput): Promise<void> {
    const agent = await this.agentScope(input.sessionId);
    const mutex = agent.accessor.get(IAgentModeMutexService);
    if (!input.enabled) return mutex.leave('plan');
    return mutex.switchTo('plan');
  }

  /**
   * Entering spec mode creates the spec directory; leaving it ends the mode
   * without touching the documents, which stay in the repository for review.
   * Routed through the mode mutex so entering spec evicts plan/swarm/tower.
   */
  override async setSpecMode(input: SetSessionSpecModeRpcInput): Promise<void> {
    const agent = await this.agentScope(input.sessionId);
    const mutex = agent.accessor.get(IAgentModeMutexService);
    if (!input.enabled) return mutex.leave('spec');
    return mutex.switchTo('spec');
  }

  override async resumeSpec(input: SessionIdRpcInput): Promise<void> {
    const agent = await this.agentScope(input.sessionId);
    await agent.accessor.get(IAgentSpecService).resume();
  }

  override async discardSpec(input: SessionIdRpcInput): Promise<void> {
    const agent = await this.agentScope(input.sessionId);
    await agent.accessor.get(IAgentSpecService).discard();
  }

  override async getPlan(input: SessionIdRpcInput): Promise<SessionPlan> {
    const agent = await this.agentFacade(input.sessionId);
    return agent.getPlan();
  }

  override async getSpec(input: SessionIdRpcInput): Promise<SpecSnapshot | null> {
    const agent = await this.agentScope(input.sessionId);
    const service = agent.accessor.get(IAgentSpecService);
    const data = await service.status();
    if (data === null) return null;
    return {
      id: data.id,
      dir: data.dir,
      documents: SPEC_REQUIRED_FILES.map((name) => ({
        name,
        content: data.files[name] ?? '',
      })),
      progress: data.progress,
      missing: data.missing,
      complete: data.complete,
      stage: data.stage,
    };
  }

  override async clearPlan(input: SessionIdRpcInput): Promise<void> {
    const agent = await this.agentFacade(input.sessionId);
    return agent.clearPlan();
  }

  /** Facade (`agentCommandService.list`) — the v2-only contributed-command seam. */
  override async listCommands(input: SessionIdRpcInput): Promise<readonly AgentCommandInfo[]> {
    const agent = await this.agentFacade(input.sessionId);
    return agent.listCommands();
  }

  /** Facade (`agentCommandService.run`) — runs the contribution engine-side. */
  override async runCommand(input: RunCommandRpcInput): Promise<void> {
    const agent = await this.agentFacade(input.sessionId);
    return agent.runCommand({ name: input.name, args: input.args });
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
    const agent = await this.agentFacade(input.sessionId);
    return agent.getEnvironment();
  }

  /**
   * The engine's binding snapshot (binding + live registry generation) joined
   * with the resolved declaration (type).
   */
  override async getEnvironmentState(input: SessionIdRpcInput): Promise<SessionEnvironmentState> {
    const agent = await this.agentScope(input.sessionId);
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
    const agent = await this.agentFacade(input.sessionId);
    return agent.getContext() as Promise<AgentContextData>;
  }

  override async getUsage(input: SessionIdRpcInput): Promise<SessionUsage> {
    const agent = await this.agentFacade(input.sessionId);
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
    const agent = await this.agentScope(input.sessionId);
    const facade = this.klient.session(input.sessionId).agent(this.interactiveAgentId);
    const [context, plan, usage] = await Promise.all([
      facade.getContext(),
      facade.getPlan(),
      facade.getUsage(),
    ]);
    const spec = await agent.accessor.get(IAgentSpecService).status();
    const profile = agent.accessor.get(IAgentProfileService).data();
    const { maxContextTokens } = readStatusModelContext(agent);
    const contextTokens = context.tokenCount;
    // Deliberately unclamped, same as the base class (>100% is the documented
    // overflow signal on this path).
    const contextUsage = maxContextTokens > 0 ? contextTokens / maxContextTokens : 0;
    const hasUsage =
      usage.byModel !== undefined || usage.total !== undefined || usage.currentTurn !== undefined;
    const helloWorldRun = agent.accessor.get(IAgentHelloWorldService).run;
    return {
      model: profile.modelAlias,
      thinkingEffort: profile.thinkingLevel,
      permission: agent.accessor.get(IAgentPermissionModeService).mode,
      planMode: plan !== null,
      specMode: spec !== null,
      specStage: spec?.stage,
      swarmMode: agent.accessor.get(IAgentSwarmService).isActive,
      helloWorldMode: agent.accessor.get(IAgentHelloWorldService).isActive,
      helloWorldStage: helloWorldRun?.stage,
      helloWorldRun: helloWorldRun ?? undefined,
      towerMode: agent.accessor.get(IAgentTowerService).isActive,
      superagentMode: agent.accessor.get(IAgentSuperAgentModeService).isActive,
      contextTokens,
      maxContextTokens,
      contextUsage,
      usage: hasUsage ? usage : undefined,
    };
  }

  /**
   * Facade (`agentLoopService.cancelFromUser`) plus the session-level init
   * run: v1's cancel cascades from the agent's turn to every foreground
   * subagent run of the session, and /init is the one session-level run v2
   * keeps off the agent turn lane — its abort controller lives in
   * `ISessionInitService` (a silent no-op when no init is running).
   */
  override async cancel(input: SessionIdRpcInput): Promise<void> {
    const session = this.requireLiveSession(input.sessionId);
    session.accessor.get(ISessionInitService).cancelInit();
    const agent = await this.agentFacade(input.sessionId);
    return agent.cancel();
  }

  /**
   * Through the agent scope (`IAgentFullCompactionService.begin`) — no klient
   * facade exists. Same semantics as v1's `beginCompaction`: a manual
   * compaction launches the summarizer immediately in the background, is a
   * silent no-op while one is already running, and rejects with
   * `compaction.unable` on an empty history or an active turn.
   */
  override predictNextPrompt(
    input: SessionIdRpcInput & { predictionId: string; expectedTurnId: number },
  ): Promise<string | null> {
    return asPromise(() => {
      const session = this.requireLiveSession(input.sessionId);
      return session.accessor
        .get(ISessionPromptPredictionService)
        .predict({ predictionId: input.predictionId, expectedTurnId: input.expectedTurnId });
    });
  }

  override cancelPromptPrediction(
    input: SessionIdRpcInput & {
      predictionId: string;
      reason?: import('@moonshot-ai/agent-core-v2').PromptPredictionCancelReason;
    },
  ): Promise<boolean> {
    return asPromise(() => {
      const session = this.requireLiveSession(input.sessionId);
      return session.accessor
        .get(ISessionPromptPredictionService)
        .cancel(input.predictionId, input.reason);
    });
  }

  override async compact(input: SessionIdRpcInput & CompactOptions): Promise<void> {
    await this.withStaleReload(input.sessionId, async () => {
      const agent = await this.agentScope(input.sessionId);
      agent.accessor.get(IAgentFullCompactionService).begin({
        source: 'manual',
        instruction: input.instruction,
      });
    });
  }

  /**
   * Through the agent scope (`IAgentFullCompactionService.cancel`) — no
   * klient facade exists. Aborts the in-flight compaction; a no-op when idle,
   * like v1.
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
  override getTodos(input: SessionIdRpcInput): Promise<readonly SessionTodoItem[]> {
    return asPromise(() => {
      const session = this.requireLiveSession(input.sessionId);
      const agents = session.accessor.get(IAgentLifecycleService);
      const main = agents.handleOf(MAIN_AGENT_ID);
      if (main === undefined) return [];
      const todos = main.accessor.get(IAgentTodoService).get();
      return todos.map((todo) => ({ title: todo.title, status: todo.status }));
    });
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

  override async listOperations(
    input: SessionIdRpcInput & { limit?: number },
  ): Promise<readonly OperationRecord[]> {
    const agent = await this.agentFacade(input.sessionId);
    return agent.listOperations(input.limit);
  }

  override async undoOperation(input: SessionIdRpcInput): Promise<OperationRecord> {
    const agent = await this.agentFacade(input.sessionId);
    return agent.undoOperation();
  }

  override async redoOperation(input: SessionIdRpcInput): Promise<OperationRecord> {
    const agent = await this.agentFacade(input.sessionId);
    return agent.redoOperation();
  }

  override async restoreOperation(
    input: SessionIdRpcInput & { targetId: string },
  ): Promise<OperationRecord> {
    const agent = await this.agentFacade(input.sessionId);
    return agent.restoreOperation(input.targetId);
  }

  override takeOverSessionLock(input: SessionIdRpcInput): Promise<void> {
    return asPromise(() => {
      this.engineAccessor.get(ISessionLockService).takeover(input.sessionId);
    });
  }

  /**
   * Through the agent scope (`IAgentContextMemoryService.clear`) — no klient
   * facade exists. v1's `context.clear` has no busy check and does not touch
   * queued or running prompts; the memory-service clear matches that exactly
   * (the prompt service's own `clear` would additionally abort prompts).
   */
  override async clearContext(input: SessionIdRpcInput): Promise<void> {
    const agent = await this.agentScope(input.sessionId);
    agent.accessor.get(IAgentContextMemoryService).clear();
  }

  /**
   * No v2 engine capability exists for import-context (nothing under
   * agent-core-v2 builds this message), so the SDK composes v1's exact
   * behavior over v2 primitives: the same busy rejection
   * (`turn.agent_busy`), the byte-identical import message and validations
   * (`src/v2/import-context.ts`), the same overflow gate, then the same wire
   * `context.append_message` Op v1 persists. Known gap: v1 also adopts the
   * post-import estimate as its reported token count, while v2's reported
   * count is provider-measured and has no public setter — post-import
   * `getContext().tokenCount` diverges (pinned in the parity KNOWN_DIFFS).
   */
  override async importContext(input: ImportContextRpcInput): Promise<void> {
    const agent = await this.agentScope(input.sessionId);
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
    const capability = agent.accessor.get(IAgentProfileService).data().modelCapabilities;
    const currentTokenCount = agent.accessor
      .get(ISessionTokenCountingService)
      .get(agentContextOf(agent)).size;
    assertImportFits(
      message,
      currentTokenCount,
      capability.max_input_tokens ?? capability.max_context_tokens,
    );
    agent.accessor.get(IAgentContextMemoryService).append(message);
  }

  /**
   * Facade (`agentPromptService.submit`). The launch result (`{turn_id}`, or
   * `undefined` when the prompt queued behind a running turn) is dropped —
   * v1's RPC returns void. The pre-provider surface matches v1: the metadata
   * update (title/lastPrompt) runs through the same shared helpers before the
   * turn launches, and a model-less turn fails asynchronously exactly like
   * v1's. One enqueue-semantics gap vs v1, pinned in the migration tracker:
   * v1 drops a prompt submitted while a turn is active (error event only)
   * where v2 queues it FIFO.
   */
  override async prompt(input: SessionPromptRpcInput): Promise<void> {
    await this.withStaleReload(input.sessionId, async () => {
      const agent = await this.agentFacade(input.sessionId);
      await agent.prompt({
        input: input.input,
        promptId: input.promptId,
      });
    });
  }

  /**
   * Facade (`agentSkillService.promptWithSkills`) — bundled skill submission:
   * the engine renders every skill activation into the prompt's own user
   * message, so the bundle launches as one turn and undoes as a single
   * anchor. v2-only: the base class rejects this method on the v1 engine.
   */
  override promptWithSkills(
    input: SessionPromptWithSkillsRpcInput,
  ): Promise<PromptSubmissionResult> {
    return this.withStaleReload(input.sessionId, async () => {
      const agent = await this.agentFacade(input.sessionId);
      const result = await agent.promptWithSkills({
        input: input.input,
        skills: input.skills,
        steerIfActive: input.steerIfActive,
      });
      return promptSubmissionResult(result);
    });
  }

  /**
   * Facade (`agentPromptService.submitSteer`). Matches v1 on both paths: mid-turn
   * steers join the running turn, and an idle-session steer degrades to
   * launching a fresh turn (the enqueue launches it directly) while
   * title/lastPrompt are updated like a prompt's.
   */
  override steer(input: SessionPromptRpcInput): Promise<PromptSubmissionResult> {
    return this.withStaleReload(input.sessionId, async () => {
      const agent = await this.agentFacade(input.sessionId);
      const result = await agent.steer({
        input: input.input,
        ...(input.promptId === undefined ? {} : { promptId: input.promptId }),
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
    const agent = await this.agentFacade(input.sessionId);
    return agent.runShellCommand({ command: input.command, commandId: input.commandId });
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
   * Through the target agent's `IAgentSkillService` — the direct call
   * keeps v1's semantics: validate first (`skill.not_found` /
   * `skill.type_unsupported` reject synchronously), then render the skill
   * prompt and launch a turn with it. The engine updates title/lastPrompt for
   * the MAIN agent only, matching v1's session layer. Busy-turn behavior now
   * matches v1 too: the activation steers into the running turn at the next
   * step boundary (v1's `SkillManager.recordActivation` steer; v2 queues a
   * fresh prompt turn only when idle).
   */
  override async activateSkill(input: ActivateSkillRpcInput): Promise<void> {
    const agent = await this.agentScope(input.sessionId);
    await agent.accessor
      .get(IAgentSkillService)
      .activate({ name: input.name, path: input.path, args: input.args });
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
   * Through the session scope (`ISessionInitService.generateAgentsMd`, the
   * engine's port of v1's `Session.generateAgentsMd`) — a session-level
   * operation pinned to the main agent on both engines, so
   * `interactiveAgentId` does not apply; the main agent is materialized first
   * (v1 creates it eagerly at createSession). The success path is a real
   * subagent LLM round (`/init` brief), so parity covers only the model-less
   * rejection: both engines fail with `session.init_failed`, with different
   * messages (v1 wraps the provider-resolution failure, v2 preflights the
   * missing binding) — pinned in the parity tests.
   */
  override async generateAgentsMd(input: SessionIdRpcInput): Promise<void> {
    const session = this.requireLiveSession(input.sessionId);
    await this.materializeMainAgent(session);
    await session.accessor.get(ISessionInitService).generateAgentsMd();
  }

  /**
   * No v2 service implements the session-warnings aggregate, so the SDK rebuilds v1's
   * `Session.getSessionWarnings` over v2 primitives: the profile's cached
   * `agentsMdWarning` (computed on every bind, v1's bootstrap-time cache),
   * recomputed through the engine's own `prepareSystemPromptContext` when the
   * cache is empty — v1 recomputes on demand whenever no warning is cached,
   * so an AGENTS.md that outgrows the budget mid-session surfaces on both
   * engines. The single warning shape (`agents-md-oversized`, severity
   * `warning`) mirrors v1's assembly.
   */
  override async getSessionWarnings(input: SessionIdRpcInput) {
    const agent = await this.agentScope(input.sessionId);
    const profile = agent.accessor.get(IAgentProfileService);
    let warning = profile.getAgentsMdWarning();
    if (warning === undefined) {
      const session = this.requireLiveSession(input.sessionId);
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
    return [
      ...(warning === undefined
        ? []
        : [{ code: 'agents-md-oversized', message: warning, severity: 'warning' as const }]),
      ...profile.getManagedFallbackWarnings().map((message) => ({
        code: 'managed-policy-fallback',
        message,
        severity: 'warning' as const,
      })),
    ];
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

  /**
   * Through the session scope (`ISessionPromptOptimizerService.optimize`).
   * The engine forks a throwaway child of the main agent, denies every tool it
   * could call, and returns the child's final assistant text; the child is
   * removed before the call resolves, so nothing lands in session history.
   */
  override async optimizePrompt(input: OptimizePromptRpcInput): Promise<string> {
    const session = this.requireLiveSession(input.sessionId);
    await this.materializeMainAgent(session);
    try {
      return await session.accessor.get(ISessionPromptOptimizerService).optimize(
        input.text,
        {
          cwd: session.accessor.get(ISessionContext).cwd,
          recentTurns: input.recentTurns,
          sessionKey: input.sessionId,
          timeoutMs: input.timeoutMs,
          thinking: input.thinking,
        },
        input.signal,
      );
    } catch (error) {
      throw restateEngineError(error);
    }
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
    const agent = await this.agentScope(input.sessionId);
    const swarm = agent.accessor.get(IAgentSwarmService);
    const mutex = agent.accessor.get(IAgentModeMutexService);
    if (input.enabled) {
      // Evict spec/tower before entering; plan+swarm is the one legal pair.
      await mutex.switchTo('swarm');
    } else {
      swarm.exit();
    }
  }

  /**
   * Through the agent scope (`IAgentHelloWorldService.enter` / `.exit`) — enter
   * is idempotent and starts a dev run at stage `requirements`, exit ends the
   * run and pops the trailing reminder. Trigger and task are preserved (the
   * old `mutex.switchTo('hello-world')` path hard-coded `enter('manual')`), and
   * conflicting modes are left explicitly first — the same shape `setTowerMode`
   * uses, because dispatched mode-enter events are not observable and never
   * reach `modeMutex`'s `evictConflictsOf` subscribers.
   */
  override async setHelloWorldMode(input: SetSessionHelloWorldModeRpcInput): Promise<void> {
    const agent = await this.agentScope(input.sessionId);
    const helloWorld = agent.accessor.get(IAgentHelloWorldService);
    const mutex = agent.accessor.get(IAgentModeMutexService);
    if (input.enabled) {
      for (const conflicting of ['spec', 'swarm', 'tower'] as const) {
        if (mutex.activeMode() === conflicting) await mutex.leave(conflicting);
      }
      helloWorld.enter(input.trigger, input.trigger === 'task' ? input.task : undefined);
    } else {
      helloWorld.exit();
    }
  }

  override async setHelloWorldStage(input: SetSessionHelloWorldStageRpcInput): Promise<void> {
    const agent = await this.agentScope(input.sessionId);
    agent.accessor.get(IAgentHelloWorldService).advance(input.stage);
  }

  override async waiveHelloWorldRunItem(input: WaiveHelloWorldRunItemRpcInput): Promise<void> {
    const agent = await this.agentScope(input.sessionId);
    agent.accessor.get(IAgentHelloWorldService).waive(input.item);
  }

  /** v1's `swarm()` composition: enter with the one-shot `task` trigger, then prompt. */
  override async swarm(input: SessionPromptRpcInput): Promise<void> {
    await this.setSwarmMode({ sessionId: input.sessionId, enabled: true, trigger: 'task' });
    return this.prompt(input);
  }

  /** Through the agent scope (`IAgentTowerService.enter` / `.exit`) — no klient facade exists. */
  override async setTowerMode(input: SetSessionTowerModeRpcInput): Promise<void> {
    const agent = await this.agentScope(input.sessionId);
    const tower = agent.accessor.get(IAgentTowerService);
    const mutex = agent.accessor.get(IAgentModeMutexService);
    if (input.enabled) {
      // Evict plan/spec/swarm before entering. `tower.enter` returns a result
      // rather than throwing, so the mutex cannot drive it directly: this
      // leaves the conflicting modes first and only then reports the failure.
      for (const conflicting of ['plan', 'spec', 'swarm'] as const) {
        if (mutex.activeMode() === conflicting) await mutex.leave(conflicting);
      }
      const result = await tower.enter(input.base);
      if (!result.entered) {
        throw new Error2(
          ErrorCodes.SESSION_TOWER_MODE_INVALID,
          towerEnterFailureMessage(result),
        );
      }
    } else {
      await tower.exit();
    }
  }

  override async setSuperAgentMode(
    input: SetSessionSuperAgentModeRpcInput,
  ): Promise<SessionSuperAgentModeResult> {
    const agent = await this.agentScope(input.sessionId);
    const mode = agent.accessor.get(IAgentSuperAgentModeService);
    if (!input.enabled) {
      await mode.exit();
      return { entered: false };
    }
    const result = await mode.enter();
    return { entered: result.entered, ...(result.reason === undefined ? {} : { reason: result.reason }) };
  }

  /** Reads the shared tower status summary; the main agent's tower service is authoritative. */
  override async getTowerStatus(input: SessionIdRpcInput): Promise<string> {
    const agent = await this.materializeMainAgent(this.requireLiveSession(input.sessionId));
    return readTowerStatusSummary({
      active: agent.accessor.get(IAgentTowerService).isActive,
      cwd: agent.accessor.get(ISessionContext).cwd,
      agentId: MAIN_AGENT_ID,
      tasks: agent.accessor.get(IAgentTaskService),
      concurrency: () => agent.accessor.get(ITowerRateLimitService).snapshot(),
    });
  }

  // -----------------------------------------------------------------------
  // Goal / cron / background tasks / print policy
  //
  // The goal service is the v2 port of v1's `GoalMode` (same state machine,
  // same validations, same error codes), so the goal overrides are thin
  // forwards through the agent scope. Cron and the task manager moved from
  // per-agent (v1) to session/agent-scope services with field-identical
  // wire shapes; the two print-policy methods have no v2 service at all
  // (the native v2 print runner re-implements the same policy inline), so
  // they are rebuilt here over the engine's config helpers and the session's
  // per-agent task services.
  // -----------------------------------------------------------------------

  /**
   * Through the target agent scope's `IAgentGoalService` — no klient
   * facade exists for the goal domain. Gap: v2 rejects every goal command on
   * a non-main agent (`goal.unsupported_agent`) where v1 keeps a `GoalMode`
   * on every agent; only reachable through a non-main `interactiveAgentId`
   * (tracked in the migration tracker).
   */
  override async createGoal(input: SessionIdRpcInput & CreateGoalInput): Promise<GoalSnapshot> {
    const agent = await this.agentScope(input.sessionId);
    return agent.accessor
      .get(IAgentGoalService)
      .createGoal({ objective: input.objective, replace: input.replace });
  }

  override async getGoal(input: SessionIdRpcInput): Promise<GoalToolResult> {
    const agent = await this.agentScope(input.sessionId);
    return agent.accessor.get(IAgentGoalService).getGoal();
  }

  override async editGoalObjective(
    input: SessionIdRpcInput & EditGoalObjectiveInput,
  ): Promise<GoalSnapshot> {
    const agent = await this.agentScope(input.sessionId);
    return agent.accessor.get(IAgentGoalService).editGoalObjective({ objective: input.objective });
  }

  override async pauseGoal(input: SessionIdRpcInput): Promise<GoalSnapshot> {
    const agent = await this.agentScope(input.sessionId);
    return agent.accessor.get(IAgentGoalService).pauseGoal();
  }

  override async resumeGoal(input: SessionIdRpcInput): Promise<GoalSnapshot> {
    const agent = await this.agentScope(input.sessionId);
    return agent.accessor.get(IAgentGoalService).resumeGoal();
  }

  override async cancelGoal(input: SessionIdRpcInput): Promise<GoalSnapshot> {
    const agent = await this.agentScope(input.sessionId);
    return agent.accessor.get(IAgentGoalService).cancelGoal();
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
        prompt: task.prompt,
        recurring: task.recurring !== false,
        createdAt: task.createdAt,
        lastFiredAt: task.lastFiredAt,
        nextFireAt: cron.getNextFireForTask(task.id),
      })),
    };
  }

  override async createCronTask(
    input: SessionIdRpcInput & CreateCronTaskInput,
  ): Promise<CronTaskSnapshot> {
    const { sessionId, cron: expression, prompt, recurring } = input;
    try {
      parseCronExpression(expression);
    } catch (error) {
      throw new KimiError(
        ErrorCodes.CRON_EXPRESSION_INVALID,
        error instanceof Error ? error.message : String(error),
      );
    }
    await this.agentScope(sessionId);
    const session = this.requireLiveSession(sessionId);
    const main = session.accessor.get(IAgentLifecycleService).handleOf(MAIN_AGENT_ID);
    if (main === undefined) throw SDKRpcClientV2.sessionNotFound(sessionId);
    const service = main.accessor.get(IAgentCronService);
    const task = service.addTask({ cron: expression, prompt, recurring: recurring ?? true });
    return {
      id: task.id,
      cron: task.cron,
      prompt: task.prompt,
      recurring: task.recurring !== false,
      createdAt: task.createdAt,
      lastFiredAt: task.lastFiredAt,
      nextFireAt: service.getNextFireForTask(task.id),
    };
  }

  override async deleteCronTask(
    input: SessionIdRpcInput & { readonly taskId: string },
  ): Promise<boolean> {
    await this.agentScope(input.sessionId);
    const session = this.requireLiveSession(input.sessionId);
    const main = session.accessor.get(IAgentLifecycleService).handleOf(MAIN_AGENT_ID);
    const service = main?.accessor.get(IAgentCronService);
    if (service === undefined || service.getTask(input.taskId) === undefined) return false;
    return service.removeTasks([input.taskId]).length === 1;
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
    await agent.accessor.get(IAgentTaskService).stop(input.taskId, input.reason);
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
    return agent.accessor.get(IAgentTaskService).detach(input.taskId) as
      | BackgroundTaskInfo
      | undefined;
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
    // 'steer'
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
      const suppressions: Promise<void>[] = [];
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
          suppressions.push(tasks.suppressTerminalNotification(task.taskId));
          // A configured ceiling above the ~24.8-day timer ceiling overflows
          // a raw `setTimeout` into an immediate resolve — clamp here (the
          // engine's `wait` clamps too; this keeps the caller side correct
          // regardless). The outer loop re-enumerates after an early return,
          // so semantics are unchanged.
          const remaining = Math.min(Math.max(1, deadline - Date.now()), MAX_TIMER_DELAY_MS);
          const waiter = tasks.wait(task.taskId, remaining);
          batch.push(waiter);
          allWaiters.push(waiter);
        }
      }
      if (suppressions.length > 0) await Promise.all(suppressions);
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

  // -----------------------------------------------------------------------
  // MCP: the management plane (user-global CRUD, the standalone probe, the
  // locator-addressed inspection catalog, OAuth flows) delegates to the
  // engine's App-scope `IMcpManagementService`; the session-level reads go
  // through the session scope's `SessionMcpService` (no klient facade exists
  // for either group).
  // -----------------------------------------------------------------------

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
    // The legacy surface never reports `unavailable` (no ambiguity check
    // here), so the engine's wider state union narrows to the v1 wire one.
    return statuses as readonly GlobalMcpServerAuthStatus[];
  }

  override async inspectAppMcpServers(
    targets?: readonly McpServerLocator[],
    options: { readonly cwd?: string } = {},
  ): Promise<readonly AppMcpServerInspection[]> {
    const inspections = await this.mcpManagement((management) =>
      management.inspectServers(targets, { cwd: options.cwd }),
    );
    // Field-identical with the v1 wire shape (the engines' locator /
    // config-view / auth-state declarations match structurally).
    return inspections;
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
    return this.mcpManagement((management) => management.completeServerAuth(input, { signal }));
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
    return this.mcpManagement((management) => management.testServer({ name, cwd: options.cwd }));
  }

  /**
   * The inline-config channel of v1's `testGlobalMcpServer`: the same
   * schema-validated, unsaved probe — nothing has to be persisted first.
   */
  override async testGlobalMcpServerConfig(
    server: McpServerConfig,
    options: { readonly cwd?: string } = {},
  ): Promise<McpTestResult> {
    return this.mcpManagement((management) => management.testServer({ server, cwd: options.cwd }));
  }

  /**
   * Through the session scope's `SessionMcpService` view. This is a live
   * snapshot: create/resume no longer waits for MCP startup, so entries may
   * still be pending. The v2 `McpServerEntry` is field-identical with v1's
   * `McpServerInfo` (the cast bridges the two packages' type declarations).
   */
  override listMcpServers(input: SessionIdRpcInput): Promise<readonly McpServerInfo[]> {
    return asPromise(() => {
      const mcp = this.requireLiveSession(input.sessionId).accessor.get(ISessionMcpHandle);
      return mcp.connectionManager.list() as readonly McpServerInfo[];
    });
  }

  /**
   * Workspace-level MCP view (the connection set a session started in that
   * directory would use), so `/mcp` is inspectable on a v2 session-less
   * startup before any session exists. Holds a project-scope activation
   * while reading so a fresh set's winning servers connect, and releases it
   * before returning.
   * Same `McpServerEntry`-as-`McpServerInfo` cast as listMcpServers.
   */
  override async listWorkspaceMcpServers(workDir: string): Promise<readonly McpServerInfo[]> {
    return this.withWorkspaceInstance('listWorkspaceMcpServers', workDir, async (handler) => {
      const mcp = await handler.program.acquireMcp();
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
    // Parity with v1's manager reconnect: a disabled replacement is rejected
    // before anything is applied, not upserted over the live connection.
    if (replacement.enabled === false) {
      throw new KimiError(ErrorCodes.MCP_SERVER_DISABLED, `MCP server is disabled: ${input.name}`);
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
    // The store trims names; keep the manager entry and the persisted key on
    // the same normalized identity, like v1's addSessionMcpServer does.
    const target = { ...parsed, name: normalizeServerName(parsed.name) };
    if (input.persist === true) {
      const cwd = session.accessor.get(ISessionWorkspaceContext).workDir;
      await this.rejectProjectLayerPersistedMcpAdd(cwd, target.name);
      await this.mcpManagement((management) => management.addServer(target, { cwd }));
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
    imageLimits: undefined,
    sessionStartedProperties: options.sessionStartedProperties,
    sessionStartedDynamicProperties: () => ({
      experimental_flags: rpc.enabledExperimentalFlags(),
      experimental_beta: rpc.experimentalBetaEnabled(),
    }),
  });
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
 * a workspace record the engine's `createOrTouch` would accept.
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
 * `KIMI_ERROR_INFO` lookup throws on undeclared codes). The downgrade is
 * logged so a registry drift is observable rather than silent.
 */
function restateEngineError(error: unknown): unknown {
  if (!isError2(error)) return error;
  const declared = isKimiErrorCode(error.code);
  if (!declared) {
    log.warn('engine error code is not declared by this SDK build; restating as internal', {
      code: error.code,
      message: error.message,
    });
  }
  const code: KimiErrorCode = declared ? error.code : ErrorCodes.INTERNAL;
  return new KimiError(code, error.message, {
    details: error.details as Record<string, unknown> | undefined,
    cause: error.cause,
  });
}

async function nullWhenGitUnavailable<T>(read: Promise<T>): Promise<T | null> {
  try {
    return await read;
  } catch (error) {
    if (isError2(error) && error.code === ErrorCodes.FS_GIT_UNAVAILABLE) return null;
    throw error;
  }
}

async function withKimiErrors<T>(call: Promise<T>): Promise<T> {
  try {
    return await call;
  } catch (error) {
    throw restateEngineError(error);
  }
}

function asPromise<T>(run: () => T | Promise<T>): Promise<T> {
  try {
    return Promise.resolve(run());
  } catch (error) {
    return Promise.reject(error);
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

const EMPTY_INSTRUCTION_SOURCES: WorkspaceTrustInstructionSources = {
  agentsMdPaths: [],
  skills: [],
  agentProfiles: [],
  paths: [],
};
