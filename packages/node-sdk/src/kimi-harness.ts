import type { FeedbackSubmitInput } from '@moonshot-ai/agent-core-v2/app/auth/feedback';
import type { ServicesAccessor } from '@moonshot-ai/agent-core-v2';

import type { KimiAuthFacade } from '#/auth';
import { ErrorCodes, KimiError } from '#/errors';
import type { ExperimentalFeatureState } from '#/flag';
import type { ImageLimits } from '#/image';
import type { ConfigSectionChange, SDKRpcClientBase } from '#/rpc';
import { capabilityRpc, Session } from '#/session';
import { withTelemetryContext } from '#/telemetry';
import type {
  AuthenticateMcpServerOptions,
  AppMcpServerInspection,
  CapabilityInstallOptions,
  CapabilityStatus,
  ConfigDiagnostics,
  CreateSessionOptions,
  ExportSessionInput,
  ExportSessionResult,
  FileMeta,
  ForkSessionInput,
  GenerateSessionTitleInput,
  GetConfigOptions,
  ImportCustomRegistryOptions,
  ImportCustomRegistryResult,
  GlobalMcpServerAuthStatus,
  KimiConfig,
  KimiConfigPatch,
  KimiHostIdentity,
  ListSessionsOptions,
  McpManagedServerInfo,
  McpServerConfig,
  McpServerInfo,
  McpServerLocator,
  McpTestResult,
  PluginCommandDef,
  PluginInfo,
  PluginSummary,
  ReloadSummary,
  RenameSessionInput,
  ResumeSessionInput,
  ReloadSessionInput,
  MoveSessionInput,
  RefreshProviderModelsOptions,
  RefreshProviderModelsResponse,
  SessionPlacement,
  SessionSummary,
  SessionSummaryPage,
  SkillSummary,
  SuggestFilesInput,
  SuggestFilesResult,
  GitPullRequest,
  GitQueryInput,
  GitStatusSummary,
  TelemetryClient,
  TelemetryContextPatch,
  TelemetryProperties,
  TestMcpServerOptions,
  Unsubscribe,
  UploadFileOptions,
  WorkspaceTrustInfo,
  WorkspaceTrustInfoOptions,
} from '#/types';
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

export interface KimiHarnessEnvironmentOptions {
  readonly identity?: KimiHostIdentity;
  readonly uiMode?: string;
  readonly homeDir: string;
  readonly configPath: string;
  readonly auth: KimiAuthFacade;
  readonly telemetry: TelemetryClient;
  readonly ensureConfigFile: () => Promise<void>;
  readonly onClose: () => void | Promise<void>;
  readonly sessionStartedProperties?: TelemetryProperties;
  /**
   * Per-emission companion to `sessionStartedProperties`: evaluated at every
   * `session_started` call, so values that can change over the process
   * lifetime (e.g. experimental flag state) stay current. Its keys are
   * engine-owned: they win over both the static and the per-call
   * session-scoped properties, and lose only to the canonical harness fields.
   */
  readonly sessionStartedDynamicProperties?: () => TelemetryProperties;
  readonly imageLimits?: ImageLimits | undefined;
}

/** @deprecated Use {@link KimiHarnessEnvironmentOptions}. */
export type KimiHarnessRuntimeOptions = KimiHarnessEnvironmentOptions;

export class KimiHarness {
  readonly homeDir: string;
  readonly configPath: string;
  readonly auth: KimiAuthFacade;

  private readonly identity: KimiHostIdentity | undefined;
  private readonly uiMode: string;
  private readonly telemetry: TelemetryClient;
  private readonly activeSessions = new Map<string, Session>();
  private readonly resumeInflight = new Map<string, Promise<Session>>();
  private readonly ensureConfigFileImpl: () => Promise<void>;
  private readonly closeImpl: () => void | Promise<void>;
  private readonly sessionStartedProperties: TelemetryProperties;
  private readonly sessionStartedDynamicProperties: (() => TelemetryProperties) | undefined;

  /**
   * Ingestion-side [image] limits owned by this harness's core; undefined for
   * daemon-client hosts, where the env var / built-in defaults apply.
   */
  readonly imageLimits: ImageLimits | undefined;

  constructor(
    private readonly rpc: SDKRpcClientBase,
    options: KimiHarnessEnvironmentOptions,
  ) {
    this.identity = options.identity;
    this.uiMode = options.uiMode ?? DEFAULT_SESSION_STARTED_UI_MODE;
    this.homeDir = options.homeDir;
    this.configPath = options.configPath;
    this.telemetry = options.telemetry;
    this.auth = options.auth;
    this.ensureConfigFileImpl = options.ensureConfigFile;
    this.closeImpl = options.onClose;
    this.sessionStartedProperties = options.sessionStartedProperties ?? {};
    this.sessionStartedDynamicProperties = options.sessionStartedDynamicProperties;
    this.imageLimits = options.imageLimits;
  }

  get sessions(): ReadonlyMap<string, Session> {
    return this.activeSessions;
  }

  get interactiveAgentId(): string {
    return this.rpc.interactiveAgentId;
  }

  /**
   * The in-process engine's app-scope service accessor, when this harness owns
   * the bootstrapped scope; undefined for daemon-client hosts. App-scope
   * services only — session and agent services need their own scope handles.
   */
  get engineAccessor(): ServicesAccessor | undefined {
    return this.rpc.engineAccessor;
  }

  /**
   * Forward the UI language to the engine when the host owns the runtime
   * choice (`/settings` → locale). In-process clients apply it immediately;
   * a client that cannot reach the engine ignores it, so the UI language and
   * the engine language stay independent there rather than throwing.
   */
  setEngineLocale(locale: 'en' | 'zh'): void {
    this.rpc.setEngineLocale?.(locale);
  }

  engineLocale(): 'en' | 'zh' | undefined {
    return this.rpc.engineLocale?.();
  }

  withInteractiveAgent<T>(agentId: string, fn: () => T): T {
    return this.rpc.withInteractiveAgent(agentId, fn);
  }

  track(event: string, properties?: TelemetryProperties): void {
    this.telemetry.track(event, properties);
  }

  trackWithContext(
    event: string,
    properties: TelemetryProperties | undefined,
    context: TelemetryContextPatch,
  ): void {
    withTelemetryContext(this.telemetry, context).track(event, properties);
  }

  setTelemetryContext(patch: TelemetryContextPatch): void {
    this.telemetry.setContext?.(patch);
  }

  async resolveSessionEnvironment(options: Pick<CreateSessionOptions, 'workDir' | 'environmentId' | 'environmentCwd'>) {
    return this.rpc.resolveSessionEnvironment(options);
  }

  async createSession(options: CreateSessionOptions): Promise<Session> {
    const { planMode, sessionStartedProperties, ...coreOptions } = stripLegacyKaosOptions(options);
    const summary = await this.rpc.createSession(coreOptions);
    const session = this.bindSessionInstance(summary);
    if (planMode === true) {
      await session.setPlanMode(true);
    }
    this.trackSessionStarted(summary.id, false, { ...sessionStartedProperties, source: 'startup' });
    this.trackSessionEvent(session.id, 'session_new');
    return session;
  }

  async resumeSession(input: ResumeSessionInput): Promise<Session> {
    const id = normalizeSessionId(input.id);
    const active = this.activeSessions.get(id);
    const { sessionStartedProperties: _sessionStartedProperties, ...resumeInput } =
      stripLegacyKaosOptions(input);
    // A session whose close is in flight (`isClosed` but not yet unmapped)
    // is not a valid resume target — fall through and re-resume fresh, which
    // the engine serializes behind that close.
    if (active !== undefined && !active.isClosed) {
      if (input.agentProfile !== undefined) {
        await this.rpc.resumeSession({ ...resumeInput, id });
      }
      return active;
    }

    // Coalesce concurrent resumes of the same id onto one facade, keyed by
    // the full input so a caller with different options (dirs, replay,
    // profile) never has them silently dropped; without this,
    // parallel identical callers each build their own Session over the
    // shared engine handle, and one facade's close kills the engine handle
    // under the other.
    const key = resumeCoalesceKey(id, input);
    const inflight = this.resumeInflight.get(key);
    if (inflight !== undefined) return inflight;
    const run = this.doResumeSession(input, id);
    this.resumeInflight.set(key, run);
    try {
      return await run;
    } finally {
      if (this.resumeInflight.get(key) === run) this.resumeInflight.delete(key);
    }
  }

  private bindSessionInstance(summary: SessionSummary): Session {
    const session = new Session({
      id: summary.id,
      workDir: summary.workDir,
      summary,
      rpc: this.rpc,
      onClose: () => {
        if (this.activeSessions.get(summary.id) === session) {
          this.activeSessions.delete(summary.id);
        }
      },
    });
    session.setStaleReloadHandler(undefined);
    this.activeSessions.set(session.id, session);
    return session;
  }

  private registerActiveSession(
    summary: SessionSummary,
    sessionStartedProperties?: ResumeSessionInput['sessionStartedProperties'],
  ): Session {
    const session = this.bindSessionInstance(summary);
    this.trackSessionStarted(summary.id, true, { ...sessionStartedProperties, source: 'resume' });
    return session;
  }

  private async doResumeSession(input: ResumeSessionInput, id: string): Promise<Session> {
    const { sessionStartedProperties, ...resumeInput } = stripLegacyKaosOptions(input);
    const summary = await this.rpc.resumeSession({ ...resumeInput, id });
    const session = this.registerActiveSession(summary, sessionStartedProperties);
    this.trackSessionEvent(session.id, 'session_resume');
    return session;
  }

  async reloadSession(input: ReloadSessionInput): Promise<Session> {
    const id = normalizeSessionId(input.id);
    const active = this.activeSessions.get(id);
    if (active !== undefined) {
      await active.reloadSession({
        forcePluginSessionStartReminder: input.forcePluginSessionStartReminder,
      });
      this.trackSessionEvent(active.id, 'session_reload');
      return active;
    }

    const summary = await this.rpc.reloadSession({
      sessionId: id,
      forcePluginSessionStartReminder: input.forcePluginSessionStartReminder,
    });
    const session = this.registerActiveSession(summary);
    this.trackSessionEvent(session.id, 'session_reload');
    return session;
  }

  async moveSession(input: MoveSessionInput): Promise<Session> {
    const id = normalizeSessionId(input.id);
    const active = this.activeSessions.get(id);
    if (active !== undefined && !active.isClosed) {
      await active.moveSession(input.workDir);
      return active;
    }
    const summary = await this.rpc.moveSession({
      sessionId: id,
      workDir: input.workDir,
    });
    return this.registerActiveSession(summary);
  }

  async forkSession(input: ForkSessionInput): Promise<Session> {
    const summary = await this.rpc.forkSession({
      id: normalizeSessionId(input.id),
      forkId: input.forkId,
      title: input.title,
      metadata: input.metadata,
      turnIndex: input.turnIndex,
    });
    const session = this.registerActiveSession(summary);
    this.trackSessionStarted(summary.id, false, { source: 'fork' });
    this.trackSessionEvent(session.id, 'session_fork');
    return session;
  }

  getSession(id: string): Session | undefined {
    return this.activeSessions.get(id);
  }

  async closeSession(id: string): Promise<void> {
    await this.activeSessions.get(id)?.close();
  }

  async deleteSession(id: string): Promise<void> {
    const sessionId = normalizeSessionId(id);
    await this.activeSessions.get(sessionId)?.close();
    await this.rpc.deleteSession({ sessionId });
  }

  async renameSession(input: RenameSessionInput): Promise<void> {
    await this.rpc.renameSession(input);
    this.activeSessions.get(input.id)?.emitMetaUpdated({ title: input.title, isCustomTitle: true });
  }

  /**
   * Generate and apply a session title from the main agent's first prompts
   * (v2 engine only). Resolves to `undefined` when generation is unavailable
   * and the current title is kept.
   */
  async generateSessionTitle(input: GenerateSessionTitleInput): Promise<string | undefined> {
    return this.rpc.generateSessionTitle(input);
  }

  feedbackAvailability(modelAlias?: string, sessionId?: string) {
    return this.rpc.feedbackAvailability(modelAlias, sessionId);
  }

  submitFeedback(input: FeedbackSubmitInput, modelAlias?: string) {
    return this.rpc.submitFeedback(input, modelAlias);
  }

  async exportSession(input: ExportSessionInput): Promise<ExportSessionResult> {
    const result = await this.rpc.exportSession({
      ...input,
      version: input.version ?? this.identity?.version,
    });
    this.trackSessionEvent(input.id, 'export');
    return result;
  }

  async listSessions(options: ListSessionsOptions = {}): Promise<readonly SessionSummary[]> {
    return this.rpc.listSessions(options);
  }

  async setSessionArchived(id: string, archived: boolean): Promise<void> {
    await this.rpc.setSessionArchived({ sessionId: id, archived });
  }

  /**
   * One keyset page of the session listing (`limit` / `before` in
   * `ListSessionsOptions`).
   */
  async listSessionsPage(options: ListSessionsOptions = {}): Promise<SessionSummaryPage> {
    return this.rpc.listSessionsPage(options);
  }

  /** Skills visible to a new session in `workDir`, without creating that session. */
  async listWorkspaceSkills(workDir: string): Promise<readonly SkillSummary[]> {
    return this.rpc.listWorkspaceSkills(workDir);
  }

  /**
   * File suggestions for @ mention-style completion under `workDir`, no
   * session required.
   */
  async suggestFiles(
    workDir: string,
    input: SuggestFilesInput,
  ): Promise<SuggestFilesResult | undefined> {
    return this.rpc.suggestFiles(workDir, input);
  }

  /**
   * Git working-tree summary of `workDir` on this machine, or of a live
   * session's working directory on the environment it runs on. `null` when
   * the directory is not inside a git work tree or git is unavailable there.
   */
  async getGitStatus(workDir: string, input: GitQueryInput = {}): Promise<GitStatusSummary | null> {
    return this.rpc.getGitStatus(workDir, input);
  }

  /**
   * Pull request of the current branch, resolved the same way as
   * {@link getGitStatus}. `null` when there is none, the HEAD is detached,
   * or `gh` is unavailable.
   */
  async getGitPullRequest(
    workDir: string,
    input: GitQueryInput = {},
  ): Promise<GitPullRequest | null> {
    return this.rpc.getGitPullRequest(workDir, input);
  }

  async resolveWorkLocation(cwd: string): Promise<WorkLocation> {
    return this.rpc.resolveWorkLocation(cwd);
  }

  async listWorktrees(cwd: string): Promise<WorktreeListing> {
    return this.rpc.listWorktrees(cwd);
  }

  async createWorktree(input: CreateWorktreeInput, options?: CreateWorktreeOptions): Promise<CreatedWorktree> {
    return this.rpc.createWorktree(input, options);
  }

  async inspectWorktreeRemoval(input: InspectWorktreeRemovalInput): Promise<WorktreeRemovalCheck> {
    return this.rpc.inspectWorktreeRemoval(input);
  }

  async removeWorktree(input: RemoveWorktreeInput): Promise<void> {
    return this.rpc.removeWorktree(input);
  }

  /**
   * App-global plugin command list, no session required.
   */
  async listPluginCommands(): Promise<readonly PluginCommandDef[]> {
    return this.rpc.listPluginCommandsGlobal();
  }

  /**
   * App-global plugin management, no session required. The engine keeps
   * plugin state app-global (these calls are routed through the klient
   * `global.plugins` facade), so `/plugins` works before the first session
   * exists.
   */
  async listPlugins(): Promise<readonly PluginSummary[]> {
    return this.rpc.listPlugins();
  }

  /**
   * Workspace-level MCP server list, no session required. The engine owns one
   * shared connection set per workspace `Program`, so `/mcp` is inspectable
   * before the first session exists.
   */
  async listWorkspaceMcpServers(
    workDir: string,
    options?: Pick<CreateSessionOptions, 'environmentId' | 'environmentCwd'>,
  ): Promise<readonly McpServerInfo[]> {
    return this.rpc.listWorkspaceMcpServers(workDir, options);
  }

  async installPlugin(source: string): Promise<PluginSummary> {
    return this.rpc.installPlugin(source);
  }

  async setPluginEnabled(id: string, enabled: boolean): Promise<void> {
    return this.rpc.setPluginEnabled(id, enabled);
  }

  async setPluginMcpServerEnabled(id: string, server: string, enabled: boolean): Promise<void> {
    return this.rpc.setPluginMcpServerEnabled(id, server, enabled);
  }

  async removePlugin(id: string): Promise<void> {
    return this.rpc.removePlugin(id);
  }

  async reloadPlugins(): Promise<ReloadSummary> {
    return this.rpc.reloadPlugins();
  }

  async getPluginInfo(id: string): Promise<PluginInfo> {
    return this.rpc.getPluginInfo(id);
  }

  /**
   * App-global capability readiness and setup (the built-in product
   * capabilities kimi-cu / kimi-webbridge), no session required. Routed
   * through the same global channel as session capability calls; requires
   * the v2 engine and throws on v1, which has no capability surface.
   */
  async listCapabilities(): Promise<readonly CapabilityStatus[]> {
    return capabilityRpc(this.rpc).listCapabilities();
  }

  async getCapability(id: string): Promise<CapabilityStatus> {
    return capabilityRpc(this.rpc).getCapability(id);
  }

  async installCapability(id: string, options?: CapabilityInstallOptions): Promise<CapabilityStatus> {
    return capabilityRpc(this.rpc).installCapability(id, options);
  }

  /**
   * Trust state of `workDir` (agent-core-v2 only; the v1 engine reports an
   * always-trusted workspace). Querying may register the workDir as a
   * workspace, which session creation would do anyway. With `sessionId`, the
   * answer is about the project that session belongs to.
   */
  async getWorkspaceTrustInfo(
    workDir: string,
    options?: WorkspaceTrustInfoOptions,
  ): Promise<WorkspaceTrustInfo> {
    return this.rpc.getWorkspaceTrustInfo(workDir, options);
  }

  /**
   * Source folders registered for `workDir`'s workspace besides its root.
   * Reading them may register the workDir as a workspace.
   */
  async getWorkspaceAdditionalDirs(workDir: string): Promise<readonly string[]> {
    return this.rpc.getWorkspaceAdditionalDirs(workDir);
  }

  /**
   * Mark `workDir`, or with `sessionId` the project that session belongs to,
   * as trusted; project-level MCP servers connect live afterwards.
   */
  async trustWorkspace(
    workDir: string,
    options?: Pick<WorkspaceTrustInfoOptions, 'sessionId'>,
  ): Promise<void> {
    return this.rpc.trustWorkspace(workDir, options);
  }

  /**
   * Where a session started in `workDir` is kept, for hosts that write session
   * files themselves. A project that does not exist yet is registered.
   */
  async resolveSessionPlacement(workDir: string): Promise<SessionPlacement> {
    return this.rpc.resolveSessionPlacement(workDir);
  }

  async getConfig(options: GetConfigOptions = {}): Promise<KimiConfig> {
    return this.rpc.getConfig(options);
  }

  /** Warnings from the most recent config.toml load; empty when the config is fully valid. */
  async getConfigDiagnostics(): Promise<ConfigDiagnostics> {
    return this.rpc.getConfigDiagnostics();
  }

  onConfigSectionChanged(listener: (change: ConfigSectionChange) => void): Unsubscribe {
    return this.rpc.onConfigSectionChanged(listener);
  }

  /** Called with the full current warning list whenever it changes, e.g. after config.toml is edited and reloaded. */
  onConfigDiagnosticsChanged(listener: (diagnostics: ConfigDiagnostics) => void): Unsubscribe {
    return this.rpc.onConfigDiagnosticsChanged(listener);
  }

  async getExperimentalFeatures(): Promise<readonly ExperimentalFeatureState[]> {
    return this.rpc.getExperimentalFeatures();
  }

  getExperimentalBetaState(): Promise<{ readonly enabled: boolean }> {
    return Promise.resolve({ enabled: this.rpc.experimentalBetaEnabled() });
  }

  /**
   * Upload media bytes to the engine's file store; pair the returned meta
   * with `buildDaemonFileUrl` to reference the file from a prompt.
   */
  async uploadFile(data: Uint8Array, options: UploadFileOptions): Promise<FileMeta> {
    return this.rpc.uploadFile(data, options);
  }

  /** Delete a daemon upload owned by a client-side staging operation. */
  async deleteFile(fileId: string): Promise<void> {
    return this.rpc.deleteFile(fileId);
  }

  async ensureConfigFile(): Promise<void> {
    await this.ensureConfigFileImpl();
  }

  async setConfig(patch: KimiConfigPatch): Promise<KimiConfig> {
    return this.rpc.setConfig(patch);
  }

  async removeProvider(providerId: string): Promise<KimiConfig> {
    return this.rpc.removeProvider(providerId);
  }

  async importCustomRegistry(
    options: ImportCustomRegistryOptions,
  ): Promise<ImportCustomRegistryResult> {
    return this.rpc.importCustomRegistry(options);
  }

  async refreshProviderModels(
    options?: RefreshProviderModelsOptions,
  ): Promise<RefreshProviderModelsResponse> {
    return this.rpc.refreshProviderModels(options);
  }

  /**
   * The unified MCP management view: user-level `<KIMI_CODE_HOME>/mcp.json`
   * entries (mutable), plus read-only project-layer entries when `cwd` is
   * given and plugin-contributed entries — each tagged with its `source`,
   * `origin`, and `mutable` flag.
   */
  async listMcpServers(
    options: { readonly cwd?: string } = {},
  ): Promise<readonly McpManagedServerInfo[]> {
    return this.rpc.listGlobalMcpServers(options);
  }

  /** One entry of the unified MCP management view, resolved by name. */
  async getMcpServer(
    name: string,
    options: { readonly cwd?: string } = {},
  ): Promise<McpManagedServerInfo> {
    return this.rpc.getGlobalMcpServer(name, options);
  }

  async listMcpServerAuthStatuses(
    options: { readonly cwd?: string; readonly verify?: boolean } = {},
  ): Promise<readonly GlobalMcpServerAuthStatus[]> {
    return this.rpc.listGlobalMcpServerAuthStatuses(options);
  }

  /**
   * The app-level MCP catalog (global + plugin entries) with live
   * authorization state: OAuth candidates are probed with a real connection,
   * so a stored-but-rejected grant surfaces as `oauth-expired` and an
   * unreachable one as `unavailable`.
   */
  async inspectAppMcpServers(
    targets?: readonly McpServerLocator[],
    options: { readonly cwd?: string } = {},
  ): Promise<readonly AppMcpServerInspection[]> {
    return this.rpc.inspectAppMcpServers(targets, options);
  }

  async addMcpServer(
    server: McpServerConfig,
    options: { readonly cwd?: string } = {},
  ): Promise<readonly McpManagedServerInfo[]> {
    return this.rpc.addGlobalMcpServer(server, options);
  }

  async updateMcpServer(
    server: McpServerConfig,
    options: { readonly cwd?: string } = {},
  ): Promise<readonly McpManagedServerInfo[]> {
    return this.rpc.updateGlobalMcpServer(server, options);
  }

  async removeMcpServer(
    name: string,
    options: { readonly cwd?: string } = {},
  ): Promise<readonly McpManagedServerInfo[]> {
    return this.rpc.removeGlobalMcpServer(name, options);
  }

  async authenticateMcpServer(name: string, options: AuthenticateMcpServerOptions): Promise<void> {
    const started = await this.rpc.beginGlobalMcpServerAuth(name, { cwd: options.cwd });
    if (started.status === 'already-authorized') return;
    try {
      const opened = await options.onAuthorizationUrl(started.authorizationUrl);
      if (opened === false) {
        throw new KimiError(ErrorCodes.REQUEST_INVALID, 'MCP OAuth authorization was cancelled');
      }
      await this.rpc.completeGlobalMcpServerAuth(
        { flowId: started.flowId, timeoutMs: options.timeoutMs },
        options.signal,
      );
    } catch (error) {
      await this.rpc.cancelGlobalMcpServerAuth(started.flowId).catch(() => undefined);
      throw error;
    }
  }

  async resetMcpServerAuth(name: string, options: { readonly cwd?: string } = {}): Promise<void> {
    return this.rpc.resetGlobalMcpServerAuth(name, options);
  }

  /**
   * The locator-addressed variant of {@link authenticateMcpServer}: plugin
   * servers are addressed by `pluginId` + manifest-local `serverName`, so the
   * flow works even when the runtime name collides with a global entry.
   */
  async authenticateAppMcpServer(
    locator: McpServerLocator,
    options: AuthenticateMcpServerOptions,
  ): Promise<void> {
    const started = await this.rpc.beginMcpServerAuth(locator, { cwd: options.cwd });
    if (started.status === 'already-authorized') return;
    try {
      const opened = await options.onAuthorizationUrl(started.authorizationUrl);
      if (opened === false) {
        throw new KimiError(ErrorCodes.REQUEST_INVALID, 'MCP OAuth authorization was cancelled');
      }
      await this.rpc.completeMcpServerAuth(
        { flowId: started.flowId, timeoutMs: options.timeoutMs },
        options.signal,
      );
    } catch (error) {
      await this.rpc.cancelMcpServerAuth(started.flowId).catch(() => undefined);
      throw error;
    }
  }

  /** The locator-addressed variant of {@link resetMcpServerAuth}. */
  async resetAppMcpServerAuth(
    locator: McpServerLocator,
    options: { readonly cwd?: string } = {},
  ): Promise<void> {
    return this.rpc.resetMcpServerAuth(locator, options);
  }

  async testMcpServer(name: string, options: TestMcpServerOptions = {}): Promise<McpTestResult> {
    return this.rpc.testGlobalMcpServer(name, options);
  }

  /**
   * Probe a full inline MCP server config without saving it first — the
   * config counterpart of {@link testMcpServer}.
   */
  async testMcpServerConfig(
    server: McpServerConfig,
    options: TestMcpServerOptions = {},
  ): Promise<McpTestResult> {
    return this.rpc.testGlobalMcpServerConfig(server, options);
  }

  async close(): Promise<void> {
    await Promise.all(Array.from(this.activeSessions.values(), (session) => session.close()));
    await this.closeImpl();
  }

  private trackSessionEvent(eventSessionId: string, event: string): void {
    withTelemetryContext(this.telemetry, { sessionId: eventSessionId }).track(event);
  }

  private trackSessionStarted(
    eventSessionId: string,
    resumed: boolean,
    sessionScoped?: TelemetryProperties,
  ): void {
    withTelemetryContext(this.telemetry, { sessionId: eventSessionId }).track('session_started', {
      ...this.sessionStartedProperties,
      ...sessionScoped,
      ...this.sessionStartedDynamicProperties?.(),
      // Canonical fields are owned by the harness and must win over any
      // caller-supplied sessionStartedProperties that happen to share a key.
      // A single-process host has no per-connection client id, so `client_id`
      // stays empty; empty strings (unlike null) survive payload flattening,
      // keeping the client-attribution keys present on every row.
      client_id: '',
      client_name: this.identity?.productName ?? '',
      client_version: this.identity?.version ?? '',
      ui_mode: this.uiMode,
      resumed,
    });
  }
}

const DEFAULT_SESSION_STARTED_UI_MODE = 'shell';

function resumeCoalesceKey(id: string, input: ResumeSessionInput): string {
  return JSON.stringify({ ...stripLegacyKaosOptions(input), id });
}

function stripLegacyKaosOptions<T extends object>(input: T): T {
  // JavaScript hosts may still pass the removed kaos options; keep them out of
  // forwarded RPC inputs and serialized keys — custom implementations can hold
  // circular runtime handles.
  const { kaos, persistenceKaos, ...rest } = input as T & {
    kaos?: unknown;
    persistenceKaos?: unknown;
  };
  void kaos;
  void persistenceKaos;
  return rest as T;
}

function normalizeSessionId(value: string): string {
  if (typeof value !== 'string') {
    throw new KimiError(ErrorCodes.SESSION_ID_REQUIRED, 'Session id is required.');
  }
  const normalized = value.trim();
  if (normalized.length === 0) {
    throw new KimiError(ErrorCodes.SESSION_ID_EMPTY, 'Session id cannot be empty.');
  }
  return normalized;
}
