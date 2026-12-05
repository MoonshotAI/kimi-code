import {
  activeBusinessWorkspaceName,
  type ManagedAccountProfile,
} from "@moonshot-ai/kimi-code-oauth";
import {
  createKimiHarness,
  type KimiHarness,
  type Session,
  type SessionSummary,
  type ThinkingEffort,
} from '@moonshot-ai/kimi-code-sdk';
import {
  flushTelemetry,
  setTelemetryContext,
  track,
  withTelemetryContext,
} from '@moonshot-ai/kimi-telemetry';

import { areSameFsPath } from '../utils/fs-path';
import { Events } from '../../shared/bridge';
import { formatBusinessMembershipRevokedMessage } from '../../shared/errors';
import type { WorkspaceTarget } from '../../shared/types';
import {
  corePermissionForLegacyApproval,
  legacyApprovalMetadata,
  readLegacyApprovalFlags,
  readMigratedLegacyApprovalFlags,
  withGlobalYoloMode,
  type LegacyApprovalFlags,
} from './legacy-approval';
import type { RuntimeBroadcast } from './session-runtime';
import { startModelCatalogRefresh } from './model-catalog-refresh';
import { SessionRuntime } from './session-runtime';

export interface KimiRuntimeOptions {
  readonly version: string;
  readonly broadcast: RuntimeBroadcast;
  readonly captureBaseline: (
    session: Pick<SessionSummary, 'id' | 'workDir' | 'metadata'>,
    filePath: string,
    webviewIds: readonly string[],
  ) => void;
  readonly log: (message: string, error?: unknown) => void;
  readonly onAuthChanged?: () => Promise<void> | void;
  readonly homeDir?: string;
  readonly harness?: KimiHarness;
  /**
   * The SDK factory the runtime builds its harness with. Tests pass their own;
   * production leaves it undefined and uses the SDK's `createKimiHarness`.
   */
  readonly createHarness?: typeof createKimiHarness;
}

export interface OpenSessionOptions {
  readonly webviewId: string;
  readonly workDir: string;
  readonly sessionId?: string;
  readonly model: string;
  readonly effort: string;
  readonly yoloMode: boolean;
}

export interface BusinessMembershipRevocationOptions {
  readonly workspaceNameHint?: string;
  readonly useHintOnly?: boolean;
  readonly expectedGeneration?: number;
}

export class KimiRuntime {
  readonly harness: KimiHarness;

  private readonly broadcast: RuntimeBroadcast;
  private readonly captureBaseline: KimiRuntimeOptions["captureBaseline"];
  private readonly log: KimiRuntimeOptions["log"];
  private readonly onAuthChanged: KimiRuntimeOptions["onAuthChanged"];
  private readonly disposeModelCatalogRefresh: () => void;
  private readonly sessions = new Map<string, SessionRuntime>();
  private readonly sessionByView = new Map<string, string>();
  private readonly viewChains = new Map<string, Promise<void>>();
  private readonly deferredModelSyncSessions = new Set<string>();
  private authMutationChain: Promise<unknown> = Promise.resolve();
  private revokingFlight:
    | { readonly generation: number; readonly promise: Promise<string | undefined> }
    | undefined;
  private activeBusinessWorkspaceName: string | undefined;
  private readonly knownBusinessWorkspaceNames = new Map<string, string>();
  private lastRevokedWorkspaceName: string | undefined;
  private _authGeneration = 0;
  private readonly sessionChains = new Map<string, Promise<void>>();
  private closed = false;

  constructor(options: KimiRuntimeOptions) {
    this.broadcast = options.broadcast;
    this.captureBaseline = options.captureBaseline;
    this.log = options.log;
    this.onAuthChanged = options.onAuthChanged;
    this.harness =
      options.harness ??
      (options.createHarness ?? createKimiHarness)({
        homeDir: options.homeDir,
        identity: {
          productName: 'kimi-code-vscode',
          version: options.version,
          platform: 'kimi_code_vscode',
        },
        uiMode: 'vscode',
        telemetry: {
          track,
          withContext: withTelemetryContext,
          setContext: setTelemetryContext,
          flush: () => flushTelemetry(),
        },
      });
    this.disposeModelCatalogRefresh = startModelCatalogRefresh({
      harness: this.harness,
      onChanged: () => {
        this.broadcast(Events.ModelCatalogChanged, {});
      },
      log: this.log,
    });
  }

  getSessionForView(webviewId: string): SessionRuntime | undefined {
    const id = this.sessionByView.get(webviewId);
    return id === undefined ? undefined : this.sessions.get(id);
  }

  getSession(id: string): SessionRuntime | undefined {
    return this.sessions.get(id);
  }

  async openSession(options: OpenSessionOptions): Promise<SessionRuntime> {
    const run = (): Promise<SessionRuntime> =>
      this.serializeView(options.webviewId, () => this.openSessionInner(options));
    return options.sessionId === undefined ? run() : this.serializeSession(options.sessionId, run);
  }

  private async openSessionInner(options: OpenSessionOptions): Promise<SessionRuntime> {
    this.ensureOpen();
    const current = this.getSessionForView(options.webviewId);
    const requestedId = options.sessionId ?? current?.id;

    if (
      current !== undefined &&
      requestedId === current.id &&
      areSameFsPath(current.session.workDir, options.workDir)
    ) {
      await applySessionSettings(current.session, options, current.legacyApprovalFlags);
      await current.announceStatus(options.webviewId);
      return current;
    }

    let runtime = requestedId === undefined ? undefined : this.sessions.get(requestedId);
    if (runtime !== undefined) {
      assertSessionWorkDir(runtime.session, options.workDir);
      await applySessionSettings(runtime.session, options, runtime.legacyApprovalFlags);
      await this.detachViewInner(options.webviewId);
    } else {
      const defaultApproval: LegacyApprovalFlags = { yolo: options.yoloMode, afk: false };
      const session =
        requestedId === undefined
          ? await this.harness.createSession({
              workDir: options.workDir,
              model: options.model || undefined,
              thinking: normalizeEffort(options.effort),
              permission: corePermissionForLegacyApproval(defaultApproval),
              metadata: legacyApprovalMetadata(defaultApproval),
            })
          : await this.harness.resumeSession({ id: requestedId, includeSubagents: true });
      try {
        assertSessionWorkDir(session, options.workDir);
        const storedApproval = readLegacyApprovalFlags(session.summary?.metadata);
        const restoredApproval =
          storedApproval ?? (await this.readMigratedLegacyApproval(session)) ?? defaultApproval;
        const approval = withGlobalYoloMode(restoredApproval, options.yoloMode);
        if (storedApproval === undefined || flagsDiffer(storedApproval, approval)) {
          await session.updateMetadata(legacyApprovalMetadata(approval));
        }
        await applySessionSettings(session, options, approval);
        await this.detachViewInner(options.webviewId);
        runtime = this.wrapSession(session, approval);
      } catch (error) {
        await session.close().catch((closeError: unknown) => {
          this.log('Failed to close a rejected session', closeError);
        });
        throw error;
      }
    }

    runtime.subscribe(options.webviewId);
    this.sessionByView.set(options.webviewId, runtime.id);
    await runtime.announceStatus(options.webviewId);
    return runtime;
  }

  async attachResumedSession(
    webviewId: string,
    session: Session,
    defaultYoloMode = false,
  ): Promise<SessionRuntime> {
    return this.serializeSession(session.id, () =>
      this.serializeView(webviewId, () =>
        this.attachResumedSessionInner(webviewId, session, defaultYoloMode),
      ),
    );
  }

  private async attachResumedSessionInner(
    webviewId: string,
    session: Session,
    defaultYoloMode: boolean,
  ): Promise<SessionRuntime> {
    const existing = this.sessions.get(session.id);
    if (existing !== undefined && this.sessionByView.get(webviewId) === session.id) {
      existing.subscribe(webviewId);
      await existing.announceStatus(webviewId);
      return existing;
    }
    await this.detachViewInner(webviewId);
    let runtime = existing ?? this.sessions.get(session.id);
    if (runtime === undefined) {
      try {
        const storedApproval = readLegacyApprovalFlags(session.summary?.metadata);
        const restoredApproval = storedApproval ??
          (await this.readMigratedLegacyApproval(session)) ?? { yolo: defaultYoloMode, afk: false };
        const approval = withGlobalYoloMode(restoredApproval, defaultYoloMode);
        if (storedApproval === undefined || flagsDiffer(storedApproval, approval)) {
          await session.updateMetadata(legacyApprovalMetadata(approval));
        }
        const status = await session.getStatus();
        const permission = corePermissionForLegacyApproval(approval);
        if (status.permission !== permission) await session.setPermission(permission);
        runtime = this.wrapSession(session, approval);
      } catch (error) {
        await session.close().catch((closeError: unknown) => {
          this.log('Failed to close a rejected session', closeError);
        });
        throw error;
      }
    }
    runtime.subscribe(webviewId);
    this.sessionByView.set(webviewId, runtime.id);
    await runtime.announceStatus(webviewId);
    return runtime;
  }

  async detachView(webviewId: string): Promise<void> {
    return this.serializeView(webviewId, () => this.detachViewInner(webviewId));
  }

  private async detachViewInner(webviewId: string): Promise<void> {
    const id = this.sessionByView.get(webviewId);
    if (id === undefined) return;
    this.sessionByView.delete(webviewId);
    const runtime = this.sessions.get(id);
    if (runtime === undefined) return;
    runtime.unsubscribeView(webviewId);
    if (runtime.subscribers.length === 0) {
      this.sessions.delete(id);
      await runtime.close();
    }
  }

  // A view attaches to at most one session, so opens/detaches for one view
  // must never overlap: concurrent callers that both miss `this.sessions`
  // would wrap the same SDK session twice and double every streamed event.
  private serializeView<T>(webviewId: string, work: () => Promise<T>): Promise<T> {
    const prev = this.viewChains.get(webviewId) ?? Promise.resolve();
    const run = prev.then(work, work);
    const next = run.then(
      () => undefined,
      () => undefined,
    );
    this.viewChains.set(webviewId, next);
    void next.finally(() => {
      if (this.viewChains.get(webviewId) === next) this.viewChains.delete(webviewId);
    });
    return run;
  }

  // Two views may open the same session at once, and the per-view chain above
  // cannot see that: both callers miss `this.sessions`, both resume and both
  // wrap, leaking one SessionRuntime and duplicating every streamed event.
  // Session locks are always taken before view locks, so the two chains cannot
  // deadlock.
  private serializeSession<T>(sessionId: string, work: () => Promise<T>): Promise<T> {
    const prev = this.sessionChains.get(sessionId) ?? Promise.resolve();
    const run = prev.then(work, work);
    const next = run.then(
      () => undefined,
      () => undefined,
    );
    this.sessionChains.set(sessionId, next);
    void next.finally(() => {
      if (this.sessionChains.get(sessionId) === next) this.sessionChains.delete(sessionId);
    });
    return run;
  }

  async closeSession(id: string): Promise<void> {
    const runtime = this.sessions.get(id);
    if (runtime === undefined) {
      await this.harness.closeSession(id);
      return;
    }
    this.sessions.delete(id);
    for (const webviewId of runtime.subscribers) {
      this.sessionByView.delete(webviewId);
    }
    await runtime.close();
  }

  async deleteSession(id: string): Promise<void> {
    await this.closeSession(id);
    await this.harness.deleteSession(id);
  }

  async setYoloModeForActiveSessions(enabled: boolean): Promise<void> {
    await Promise.all(
      [...this.sessions.values()].map((session) => session.setLegacyYoloMode(enabled)),
    );
  }

  get authGeneration(): number {
    return this._authGeneration;
  }

  bumpAuthGeneration(): number {
    this._authGeneration += 1;
    return this._authGeneration;
  }

  async waitForAuthMutations(): Promise<void> {
    await this.authMutationChain;
  }

  async hasBusyManagedSession(): Promise<boolean> {
    const busySessions = [...this.sessions.values()].filter((runtime) => runtime.isBusy);
    if (busySessions.length === 0) return false;
    try {
      const config = await this.harness.getConfig();
      for (const runtime of busySessions) {
        const status = await runtime.session.getStatus();
        const modelId = status.model ?? config.defaultModel;
        const entry = modelId ? config.models?.[modelId] : undefined;
        if (entry?.provider === "managed:kimi-code") {
          return true;
        }
      }
    } catch (error) {
      this.log("Unable to inspect busy session model before workspace switch", error);
      return true;
    }
    return false;
  }

  enqueueAuthMutation<T>(work: () => Promise<T>): Promise<T> {
    const run = this.authMutationChain.then(work, work);
    this.authMutationChain = run.then(
      () => null,
      () => null,
    );
    return run;
  }

  async syncActiveSessionsModel(): Promise<void> {
    if (this.closed) return;
    try {
      const config = await this.harness.getConfig({ reload: true });
      if (this.sessions.size === 0) return;
      await Promise.all(
        [...this.sessions.values()].map((runtime) => this.syncSingleSessionModel(runtime, config)),
      );
    } catch (error) {
      this.log("Unable to reload config after workspace switch", error);
    }
  }

  private deferBusySessionModelSync(runtime: SessionRuntime): void {
    if (this.deferredModelSyncSessions.has(runtime.id)) return;
    this.deferredModelSyncSessions.add(runtime.id);
    void (async () => {
      await runtime.whenIdle();
      this.deferredModelSyncSessions.delete(runtime.id);
      if (this.closed || !this.sessions.has(runtime.id)) return;
      try {
        const config = await this.harness.getConfig({ reload: true });
        await this.syncSingleSessionModel(runtime, config);
      } catch (error) {
        this.log("Unable to reload config after deferred session turn settled", error);
      }
    })();
  }

  private async syncSingleSessionModel(
    runtime: SessionRuntime,
    config: Awaited<ReturnType<KimiHarness["getConfig"]>>,
  ): Promise<void> {
    if (runtime.isBusy) {
      this.deferBusySessionModelSync(runtime);
      return;
    }
    const models = config.models ?? {};
    const fallback =
      config.defaultModel !== undefined && config.defaultModel in models
        ? config.defaultModel
        : Object.keys(models)[0];
    if (!fallback) return;
    try {
      const status = await runtime.session.getStatus();
      if (status.model && !(status.model in models)) {
        await runtime.session.setModel(fallback);
        const targetEffort =
          config.thinking?.enabled === false
            ? "off"
            : normalizeEffort(config.thinking?.effort ?? "on");
        await runtime.session.setThinking(targetEffort).catch(async () => {
          await runtime.session.setThinking("off").catch(() => {});
        });
        await Promise.all(
          runtime.subscribers.map((webviewId) => runtime.announceStatus(webviewId)),
        );
      }
    } catch (error) {
      this.log("Unable to sync session model after workspace switch", error);
    }
  }

  recordAccountProfile(profile: ManagedAccountProfile): void {
    for (const workspace of profile.workspaces) {
      if (workspace.kind === "business") {
        const name = firstNonEmpty(workspace.name);
        if (name !== undefined) {
          this.knownBusinessWorkspaceNames.set(workspace.businessId, name);
        }
      }
    }
    this.activeBusinessWorkspaceName = activeBusinessWorkspaceName(profile);
    this.lastRevokedWorkspaceName = undefined;
  }

  setActiveWorkspaceAfterSwitch(target: WorkspaceTarget): void {
    this.activeBusinessWorkspaceName =
      target.kind === "personal"
        ? undefined
        : this.knownBusinessWorkspaceNames.get(target.businessId);
    this.lastRevokedWorkspaceName = undefined;
  }

  clearKnownWorkspaces(): void {
    this.activeBusinessWorkspaceName = undefined;
    this.lastRevokedWorkspaceName = undefined;
    this.knownBusinessWorkspaceNames.clear();
  }

  onExternalLoginObserved(): void {
    if (this.activeBusinessWorkspaceName === undefined) {
      this.lastRevokedWorkspaceName = undefined;
    }
  }

  getActiveBusinessWorkspaceName(): string | undefined {
    return this.activeBusinessWorkspaceName ?? this.lastRevokedWorkspaceName;
  }

  getKnownBusinessWorkspaceName(businessId: string): string | undefined {
    return this.knownBusinessWorkspaceNames.get(businessId);
  }

  async performBusinessMembershipRevocation(
    options?: BusinessMembershipRevocationOptions,
  ): Promise<string | undefined> {
    if (
      options?.expectedGeneration !== undefined &&
      options.expectedGeneration !== this._authGeneration
    ) {
      return undefined;
    }
    const workspaceName =
      options?.useHintOnly === true
        ? firstNonEmpty(options.workspaceNameHint)
        : firstNonEmpty(
            this.activeBusinessWorkspaceName,
            this.lastRevokedWorkspaceName,
            options?.workspaceNameHint,
          );
    if (options?.useHintOnly === true && workspaceName === undefined) {
      this.lastRevokedWorkspaceName = undefined;
    }
    const message = formatBusinessMembershipRevokedMessage(workspaceName);
    let shouldRevoke = false;
    try {
      const [status, config] = await Promise.all([
        this.harness.auth?.status?.(),
        this.harness.getConfig().catch(() => {}),
      ]);
      const hasManagedToken =
        status?.providers.some(
          (provider) => provider.providerName === "managed:kimi-code" && provider.hasToken,
        ) ?? false;
      const hasManagedProviderConfig = Boolean(config?.providers?.["managed:kimi-code"]);
      shouldRevoke = hasManagedToken || hasManagedProviderConfig;
      if (!shouldRevoke) {
        if (workspaceName !== undefined) {
          this.lastRevokedWorkspaceName = workspaceName;
        }
        return message;
      }
      this._authGeneration += 1;
      this.activeBusinessWorkspaceName = undefined;
      this.knownBusinessWorkspaceNames.clear();
      this.lastRevokedWorkspaceName = workspaceName;
      await this.harness.auth?.logout?.();
    } catch (error) {
      this.log("Failed to clear credentials after business membership revocation", error);
    }
    try {
      await this.onAuthChanged?.();
    } catch (error) {
      this.log("Failed to refresh login state after business membership revocation", error);
    }
    await this.syncActiveSessionsModel();
    this.broadcast(Events.ModelCatalogChanged, {});
    this.broadcast(Events.BusinessMembershipRevoked, { message });
    return message;
  }

  handleBusinessMembershipRevoked(
    options?: BusinessMembershipRevocationOptions,
  ): Promise<string | undefined> {
    if (
      options?.expectedGeneration !== undefined &&
      options.expectedGeneration !== this._authGeneration
    ) {
      return Promise.resolve(void 0);
    }
    if (
      this.revokingFlight !== undefined &&
      (options?.expectedGeneration === undefined ||
        this.revokingFlight.generation === options.expectedGeneration)
    ) {
      return this.revokingFlight.promise;
    }
    const generation = options?.expectedGeneration ?? this._authGeneration;
    const promise = this.enqueueAuthMutation(() =>
      this.performBusinessMembershipRevocation(options),
    ).finally(() => {
      if (this.revokingFlight?.promise === promise) this.revokingFlight = undefined;
    });
    this.revokingFlight = { generation, promise };
    return promise;
  }

  async handleModelBusinessMembershipRevoked(
    modelId?: string,
    expectedGeneration = this._authGeneration,
  ): Promise<void> {
    try {
      const config = await this.harness.getConfig();
      const resolvedId = modelId ?? config.defaultModel;
      const modelEntry = resolvedId ? config.models?.[resolvedId] : undefined;
      if (modelEntry?.provider !== "managed:kimi-code") {
        return;
      }
    } catch (error) {
      this.log("Unable to inspect model provider during membership revocation check", error);
      return;
    }
    await this.handleBusinessMembershipRevoked({ expectedGeneration });
  }

  async handleSessionBusinessMembershipRevoked(session: Session): Promise<void> {
    const expectedGeneration = this._authGeneration;
    try {
      const status = await session.getStatus();
      await this.handleModelBusinessMembershipRevoked(status.model, expectedGeneration);
    } catch (error) {
      this.log("Unable to inspect session model during membership revocation check", error);
    }
  }

  async dispose(): Promise<void> {
    this.disposeModelCatalogRefresh();
    if (this.closed) return;
    this.closed = true;
    await Promise.all([...this.sessions.values()].map((session) => session.close()));
    this.sessions.clear();
    this.sessionByView.clear();
    await this.harness.close();
  }

  private wrapSession(session: Session, legacyApproval: LegacyApprovalFlags): SessionRuntime {
    const runtime = new SessionRuntime({
      session,
      legacyApproval,
      broadcast: this.broadcast,
      captureBaseline: this.captureBaseline,
      log: this.log,
      onBusinessMembershipRevoked: (targetSession) => {
        void this.handleSessionBusinessMembershipRevoked(targetSession);
      },
      getBusinessWorkspaceName: () => this.getActiveBusinessWorkspaceName(),
    });
    this.sessions.set(session.id, runtime);
    return runtime;
  }

  private async readMigratedLegacyApproval(
    session: Session,
  ): Promise<LegacyApprovalFlags | undefined> {
    const metadata = session.summary?.metadata;
    try {
      return await readMigratedLegacyApprovalFlags(metadata);
    } catch (error) {
      this.log('Unable to restore legacy session approval settings', error);
      return undefined;
    }
  }

  private ensureOpen(): void {
    if (this.closed) throw new Error('Kimi runtime is closed.');
  }
}

async function applySessionSettings(
  session: Session,
  options: OpenSessionOptions,
  legacyApproval: LegacyApprovalFlags,
): Promise<void> {
  const status = await session.getStatus();
  // Model and thinking effort are applied only when the session is created
  // (see openSession). An existing session keeps its own — the global config
  // values are defaults for new sessions, matching CLI/TUI resume semantics.
  // Changes made in the pickers reach the active session through the
  // SaveConfig handler instead.
  const permission = corePermissionForLegacyApproval(legacyApproval);
  if (status.permission !== permission) {
    await session.setPermission(permission);
  }
}

export function normalizeEffort(effort: string): ThinkingEffort {
  return (effort.trim() || 'off') as ThinkingEffort;
}

function flagsDiffer(a: LegacyApprovalFlags, b: LegacyApprovalFlags): boolean {
  return a.yolo !== b.yolo || a.afk !== b.afk;
}

function firstNonEmpty(...values: readonly (string | undefined)[]): string | undefined {
  for (const value of values) {
    const trimmed = value?.trim();
    if (trimmed) return trimmed;
  }
  return undefined;
}

function assertSessionWorkDir(session: Pick<Session, "workDir">, expectedWorkDir: string): void {
  if (!areSameFsPath(session.workDir, expectedWorkDir)) {
    throw new Error('The selected session belongs to a different working directory.');
  }
}
