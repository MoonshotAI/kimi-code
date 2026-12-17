import type { CredentialStore } from '../contracts';
import type {
  AppEvent,
  AppHost,
  AppSession,
  AppWorkspace,
  BatchSessionResponse,
  KimiEventConnection,
  KimiEventHandlers,
  KimiWebApi,
  SessionGroup,
  SessionIdProjection,
} from './types';
import type { DaemonKimiWebApi } from './daemon/client';

type Route = 'local' | 'session' | 'sessionSync' | 'localSession' | 'workspace' | 'file' | 'custom';

const ROUTES = {
  dispose: 'custom',
  getHealth: 'local',
  getMeta: 'local',
  getRemoteControlStatus: 'local',
  setRemoteControlEnabled: 'local',
  listRemoteControlDevices: 'local',
  renameRemoteControlDevice: 'local',
  deactivateRemoteControlDevice: 'local',
  deleteRemoteControlDevice: 'local',
  listSessions: 'custom',
  listSessionIds: 'custom',
  listSessionGroups: 'custom',
  createSession: 'custom',
  getSession: 'session',
  updateSession: 'session',
  evaluateSessionRating: 'session',
  reportSessionRating: 'session',
  createFeedback: 'custom',
  updateFeedback: 'custom',
  uploadFeedbackAttachment: 'local',
  uploadFeedbackSession: 'custom',
  getTurnFileChanges: 'session',
  getTurnFileContent: 'session',
  getSessionWarnings: 'session',
  getSessionContextSummary: 'session',
  getSessionContextItems: 'session',
  getSessionContextItem: 'session',
  archiveSession: 'session',
  restoreSession: 'session',
  reloadSession: 'session',
  takeoverSessionLock: 'session',
  deleteSession: 'session',
  sessionWorktreeAction: 'session',
  archiveSessions: 'custom',
  restoreSessions: 'custom',
  listImportableSessions: 'local',
  importSessions: 'local',
  getAgentTurns: 'session',
  exportSession: 'session',
  submitPrompt: 'session',
  steerPrompts: 'session',
  abortPrompt: 'session',
  abortQueuedPrompt: 'session',
  moveQueuedPrompt: 'session',
  cancelSession: 'session',
  continueSession: 'session',
  compactSession: 'session',
  undoSession: 'session',
  generateSessionTitle: 'session',
  forkSession: 'session',
  startBtw: 'session',
  closeAgent: 'session',
  predictNextPrompt: 'session',
  cancelPromptPrediction: 'session',
  respondApproval: 'session',
  respondQuestion: 'session',
  dismissQuestion: 'session',
  listSkills: 'session',
  listSkillsForWorkspace: 'workspace',
  activateSkill: 'session',
  listCapabilities: 'local',
  getCapability: 'local',
  installCapability: 'local',
  requestCapabilityPermissions: 'local',
  listPlugins: 'local',
  listPluginsState: 'local',
  getPluginInfo: 'local',
  previewPlugin: 'local',
  listPluginMarketplace: 'local',
  installPlugin: 'local',
  setPluginEnabled: 'local',
  removePlugin: 'local',
  getPluginGovernance: 'local',
  updatePluginGovernance: 'local',
  updatePluginSettings: 'local',
  resolvePluginSettings: 'local',
  listPluginKvKeys: 'local',
  getPluginKvValue: 'local',
  setPluginKvValue: 'local',
  deletePluginKvValue: 'local',
  callPluginMcpTool: 'local',
  getPluginAssetUrl: 'local',
  getMcpAuthStatuses: 'local',
  inspectMcpAuthStatuses: 'local',
  beginMcpAuth: 'local',
  completeMcpAuth: 'local',
  cancelMcpAuth: 'local',
  resetMcpAuth: 'local',
  listDirectory: 'session',
  listWorkspaceDirectory: 'workspace',
  readFile: 'session',
  searchFiles: 'workspace',
  suggestFiles: 'workspace',
  suggestFilesAtRoots: 'local',
  grepFiles: 'session',
  getGitStatus: 'session',
  getPullRequest: 'session',
  getGitStatusBatch: 'session',
  getPullRequestBatch: 'session',
  getFileDiff: 'session',
  getFileDownloadUrl: 'sessionSync',
  downloadSessionFile: 'session',
  openFile: 'localSession',
  revealFile: 'localSession',
  openInApp: 'localSession',
  connectEvents: 'custom',
  listWorkspaces: 'custom',
  addWorkspace: 'custom',
  updateWorkspace: 'custom',
  setWorkspacePrimary: 'custom',
  getWorkspaceProjectConfigDirs: 'local',
  deleteWorkspace: 'custom',
  getWorkspaceTrust: 'workspace',
  trustWorkspace: 'workspace',
  getWorkspaceGitBranches: 'workspace',
  listWorktrees: 'local',
  inspectWorktrees: 'local',
  removeWorktree: 'local',
  lookupWorktree: 'local',
  enclosingRepoRoot: 'local',
  browseFs: 'local',
  mkdirFs: 'local',
  listHosts: 'custom',
  putHost: 'local',
  deleteHost: 'local',
  connectHost: 'custom',
  testHost: 'local',
  copyProvidersToHost: 'local',
  listHostSshConfig: 'local',
  getFsHome: 'local',
  listModels: 'local',
  listProviders: 'local',
  getProvider: 'local',
  addProvider: 'local',
  updateProvider: 'local',
  deleteProvider: 'local',
  refreshProvider: 'local',
  refreshAllProviders: 'local',
  refreshOAuthProviderModels: 'local',
  listCatalogProviders: 'local',
  getCatalogProvider: 'local',
  importCatalogProvider: 'local',
  importCustomRegistry: 'local',
  fetchProviderModels: 'local',
  uploadFile: 'custom',
  getFileUrl: 'file',
  getFileBlob: 'file',
  getSessionMediaUrl: 'sessionSync',
  getSessionMediaBlob: 'session',
  readHostFileContent: 'local',
  downloadHostFile: 'local',
  getConfig: 'local',
  setConfig: 'local',
  readHostTextFile: 'local',
  writeHostTextFile: 'local',
  getAuth: 'local',
  startOAuthLogin: 'local',
  pollOAuthLogin: 'local',
  cancelOAuthLogin: 'local',
  logout: 'local',
  getUsage: 'local',
  getUserInfo: 'local',
  listManagedWorkspaces: 'local',
  switchManagedWorkspace: 'local',
  getOAuthRegion: 'local',
  getClientConfig: 'local',
  getUiPreferences: 'local',
  getUrlMetadata: 'local',
  patchUiPreferences: 'local',
  importUiPreferences: 'local',
} as const satisfies Record<keyof KimiWebApi, Route>;

const IMMEDIATE_CUSTOM: ReadonlySet<string> = new Set([
  'dispose',
  'connectEvents',
  'createFeedback',
  'updateFeedback',
  'uploadFeedbackSession',
]);

const EXTERNAL_SESSION_RETURNING_METHODS: ReadonlySet<string> = new Set([
  'getSession',
  'restoreSession',
  'reloadSession',
  'forkSession',
  'sessionWorktreeAction',
]);

type AnyApi = Record<string, (...args: unknown[]) => unknown>;

interface HostClient {
  readonly api: DaemonKimiWebApi;
  record: AppHost;
}

interface HostTagged {
  id: string;
  host_id?: string;
}

export interface KapSourceRegistration {
  readonly pluginId: string;
  readonly sourceId: string;
  readonly name?: string;
  readonly baseUrl: string;
  readonly getToken?: () => string | undefined;
  readonly onAuthRequired?: () => void;
}

export interface RegisteredKapSourceHandle {
  readonly namespace: string;
  dispose(): void;
}

export interface HostRoutingControls {
  deviceApi(hostId: string | undefined): KimiWebApi;
  registerKapSource?(registration: KapSourceRegistration): RegisteredKapSourceHandle;
  unregisterKapSource?(namespace: string): void;
}

export function formatKapSourceNamespace(pluginId: string, sourceId: string): string {
  return `ext:${pluginId}:${sourceId}`;
}

function isRoutedMethod(method: string): method is keyof typeof ROUTES {
  return Object.hasOwn(ROUTES, method);
}

export class HostRouter implements HostRoutingControls {
  private readonly hosts = new Map<string, HostClient>();
  private readonly externalSources = new Map<string, HostClient>();
  private readonly sessionHost = new Map<string, string | null>();
  private readonly onSessionHostChanged = new Set<(sessionId: string, hostId: string | null) => void>();

  private setSessionHost(sessionId: string, hostId: string | null): void {
    const previous = this.sessionHost.get(sessionId);
    this.sessionHost.set(sessionId, hostId);
    if (previous !== hostId) {
      for (const listener of this.onSessionHostChanged) listener(sessionId, hostId);
    }
  }

  private readonly lookups = new Map<string, Promise<AppSession>>();
  private readonly workspaceHost = new Map<string, string>();
  private readonly fileHost = new Map<string, string>();
  private readonly streamSyncs = new Set<() => void>();
  private readonly hostListeners = new Set<(hosts: AppHost[]) => void>();
  private reportedHosts: string | undefined;
  private ready: Promise<void> | undefined;

  constructor(
    private readonly local: DaemonKimiWebApi,
    private readonly createHostClient: (hostId: string) => DaemonKimiWebApi,
    private readonly createExternalClient?: (
      origin: string,
      credentialStore: CredentialStore,
    ) => DaemonKimiWebApi,
  ) {}

  createApi(): KimiWebApi & HostRoutingControls {
    return new Proxy({} as KimiWebApi & HostRoutingControls, {
      get: (_target, property) => {
        if (property === 'deviceApi') return this.deviceApi.bind(this);
        if (property === 'registerKapSource') return this.registerKapSource.bind(this);
        if (property === 'unregisterKapSource') return this.unregisterKapSource.bind(this);
        if (typeof property !== 'string' || !isRoutedMethod(property)) return undefined;
        return (...args: unknown[]) => this.invoke(property, args);
      },
    });
  }

  deviceApi(hostId: string | undefined): KimiWebApi {
    return hostId === undefined ? this.local : this.clientFor(hostId);
  }

  registerKapSource(registration: KapSourceRegistration): RegisteredKapSourceHandle {
    const namespace = formatKapSourceNamespace(registration.pluginId, registration.sourceId);
    this.unregisterKapSource(namespace);

    const origin = registration.baseUrl.replace(/\/+$/, '');
    const credentialStore: CredentialStore = {
      getToken: () => registration.getToken?.(),
      markAuthRequired: () => registration.onAuthRequired?.(),
    };
    const api =
      this.createExternalClient !== undefined
        ? this.createExternalClient(origin, credentialStore)
        : this.createHostClient(namespace);
    const record: AppHost = {
      id: namespace,
      host: origin,
      name: registration.name ?? registration.sourceId,
      enabled: true,
      status: 'ready',
    };
    this.externalSources.set(namespace, { api, record });
    for (const sync of this.streamSyncs) sync();
    this.reportHosts();

    return {
      namespace,
      dispose: () => {
        if (this.externalSources.get(namespace)?.api === api) {
          this.unregisterKapSource(namespace);
        }
      },
    };
  }

  unregisterKapSource(namespace: string): void {
    const existing = this.externalSources.get(namespace);
    if (existing === undefined) return;
    this.externalSources.delete(namespace);
    existing.api.dispose();
    for (const [id, hostId] of this.workspaceHost) {
      if (hostId === namespace) this.workspaceHost.delete(id);
    }
    for (const [id, hostId] of this.sessionHost) {
      if (hostId === namespace) this.sessionHost.delete(id);
    }
    for (const [id, hostId] of this.fileHost) {
      if (hostId === namespace) this.fileHost.delete(id);
    }
    for (const sync of this.streamSyncs) sync();
    this.reportHosts();
  }

  private isExternal(hostId: string | null | undefined): hostId is string {
    return typeof hostId === 'string' && this.externalSources.has(hostId);
  }

  private externalOwnerOf(id: string): string | undefined {
    if (!id.startsWith('ext:')) return undefined;
    for (const namespace of this.externalSources.keys()) {
      if (id.startsWith(`${namespace}:`)) return namespace;
    }
    return undefined;
  }

  private prefixExternalId(namespace: string, rawId: string): string {
    const prefix = `${namespace}:`;
    return rawId.startsWith(prefix) ? rawId : `${prefix}${rawId}`;
  }

  private stripExternalId(namespace: string, id: string): string {
    const prefix = `${namespace}:`;
    return id.startsWith(prefix) ? id.slice(prefix.length) : id;
  }

  private wrapExternalSession(namespace: string, session: AppSession): AppSession {
    const id = this.prefixExternalId(namespace, session.id);
    const workspaceId =
      session.workspaceId !== undefined
        ? this.prefixExternalId(namespace, session.workspaceId)
        : undefined;
    const parentSessionId =
      session.parentSessionId !== undefined
        ? this.prefixExternalId(namespace, session.parentSessionId)
        : undefined;
    this.setSessionHost(id, namespace);
    if (workspaceId !== undefined) this.workspaceHost.set(workspaceId, namespace);
    return {
      ...session,
      id,
      ...(workspaceId !== undefined ? { workspaceId } : {}),
      ...(parentSessionId !== undefined ? { parentSessionId } : {}),
      hostId: namespace,
    };
  }

  private wrapExternalWorkspace(namespace: string, workspace: AppWorkspace): AppWorkspace {
    const id = this.prefixExternalId(namespace, workspace.id);
    this.workspaceHost.set(id, namespace);
    return {
      ...workspace,
      id,
      hostId: namespace,
    };
  }

  private invoke(method: keyof typeof ROUTES, args: unknown[]): unknown {
    const route: Route = ROUTES[method];
    if (route !== 'custom') return this.dispatch(method, route, args);
    const custom = (this as unknown as AnyApi)[`route_${method}`]!;
    if (IMMEDIATE_CUSTOM.has(method)) return custom.apply(this, args);
    return this.whenReady().then(() => custom.apply(this, args));
  }

  private whenReady(): Promise<void> {
    this.ready ??= this.refreshHosts().catch((error: unknown) => {
      this.ready = undefined;
      throw error;
    });
    return this.ready;
  }

  private async refreshHosts(): Promise<void> {
    this.applyHostRecords(await this.local.listHosts());
  }

  private applyHostRecords(records: readonly AppHost[]): void {
    const known = new Set(records.map((record) => record.id));
    const removed = new Set<string>();
    for (const id of this.hosts.keys()) {
      if (known.has(id)) continue;
      removed.add(id);
      this.hosts.get(id)?.api.dispose();
      this.hosts.delete(id);
    }
    if (removed.size > 0) {
      for (const [id, hostId] of this.workspaceHost) {
        if (removed.has(hostId)) this.workspaceHost.delete(id);
      }
      for (const [id, hostId] of this.sessionHost) {
        if (hostId !== null && removed.has(hostId)) this.sessionHost.delete(id);
      }
      for (const [id, hostId] of this.fileHost) {
        if (removed.has(hostId)) this.fileHost.delete(id);
      }
    }
    for (const record of records) {
      const existing = this.hosts.get(record.id);
      if (existing === undefined) this.hosts.set(record.id, { api: this.createHostClient(record.id), record });
      else existing.record = record;
    }
    for (const sync of this.streamSyncs) sync();
    this.reportHosts();
  }

  private reportHosts(): void {
    const hosts = this.hostList();
    const key = JSON.stringify(hosts);
    if (key === this.reportedHosts) return;
    this.reportedHosts = key;
    for (const listener of this.hostListeners) listener(hosts);
  }

  private hostList(): AppHost[] {
    return [...this.hosts.values(), ...this.externalSources.values()].map((host) => host.record);
  }

  private allRemoteClients(): Array<[string, HostClient]> {
    return [...this.hosts.entries(), ...this.externalSources.entries()];
  }

  private clientFor(hostId: string): DaemonKimiWebApi {
    const external = this.externalSources.get(hostId);
    if (external !== undefined) return external.api;
    const host = this.hosts.get(hostId);
    if (host === undefined) throw new Error(`SSH host "${hostId}" is not configured`);
    return host.api;
  }

  private apiFor(hostId: string | undefined): AnyApi {
    return this.deviceApi(hostId) as unknown as AnyApi;
  }

  private dispatch(method: string, route: Exclude<Route, 'custom'>, args: unknown[]): unknown {
    const key = args[0] as string;
    if (route === 'session' || route === 'localSession') {
      const externalOwner = typeof key === 'string' ? this.externalOwnerOf(key) : undefined;
      if (externalOwner !== undefined) {
        this.setSessionHost(key, externalOwner);
        return this.dispatchSession(method, route, args, externalOwner);
      }
      const owner = this.sessionHost.get(key);
      if (owner === undefined) return this.dispatchUnknownSession(method, route, args);
      return this.dispatchSession(method, route, args, owner ?? undefined);
    }
    if (route === 'sessionSync') {
      const externalOwner = typeof key === 'string' ? this.externalOwnerOf(key) : undefined;
      if (externalOwner !== undefined) {
        this.setSessionHost(key, externalOwner);
        const api = this.apiFor(externalOwner);
        return api[method]!(this.stripExternalId(externalOwner, key), ...args.slice(1));
      }
      const owner = this.sessionHost.get(key);
      if (owner === undefined) void this.ownerOf(key).catch(() => undefined);
      const api = this.apiFor(owner ?? undefined);
      return api[method]!(...args);
    }
    const hostId =
      route === 'workspace'
        ? (this.workspaceHost.get(key) ?? (typeof key === 'string' ? this.externalOwnerOf(key) : undefined))
        : route === 'file'
          ? (this.fileHost.get(key) ?? (typeof key === 'string' ? this.externalOwnerOf(key) : undefined))
          : undefined;
    const api = this.apiFor(hostId);
    const callArgs =
      this.isExternal(hostId) && typeof key === 'string'
        ? [this.stripExternalId(hostId, key), ...args.slice(1)]
        : args;
    return api[method]!.apply(api, callArgs);
  }

  private async dispatchUnknownSession(method: string, route: 'session' | 'localSession', args: unknown[]): Promise<unknown> {
    const sessionId = args[0] as string;
    const externalOwner = this.externalOwnerOf(sessionId);
    if (externalOwner !== undefined) {
      this.setSessionHost(sessionId, externalOwner);
      return this.dispatchSession(method, route, args, externalOwner);
    }
    await this.whenReady();
    if (this.hosts.size === 0) return this.dispatchSession(method, route, args, undefined);
    const session = await this.lookUp(sessionId);
    if (method === 'getSession') return session;
    return this.dispatchSession(method, route, args, session.hostId);
  }

  private lookUp(sessionId: string): Promise<AppSession> {
    const pending = this.lookups.get(sessionId);
    if (pending !== undefined) return pending;
    const lookup = this.local
      .findSession(sessionId)
      .then((session) => {
        this.setSessionHost(session.id, session.hostId ?? null);
        return session;
      })
      .finally(() => {
        this.lookups.delete(sessionId);
      });
    this.lookups.set(sessionId, lookup);
    return lookup;
  }

  private async ownerOf(sessionId: string): Promise<string | undefined> {
    const externalOwner = this.externalOwnerOf(sessionId);
    if (externalOwner !== undefined) {
      this.setSessionHost(sessionId, externalOwner);
      return externalOwner;
    }
    const owner = this.sessionHost.get(sessionId);
    if (owner !== undefined) return owner ?? undefined;
    await this.whenReady();
    if (this.hosts.size === 0) return undefined;
    return this.lookUp(sessionId).then((session) => session.hostId);
  }

  private dispatchSession(method: string, route: 'session' | 'localSession', args: unknown[], hostId: string | undefined): unknown {
    if (route === 'localSession' && hostId !== undefined) {
      return Promise.reject(new Error('This action is not available for projects on a remote host'));
    }
    const isExt = this.isExternal(hostId);
    const callArgs =
      isExt && typeof args[0] === 'string'
        ? [this.stripExternalId(hostId, args[0]), ...args.slice(1)]
        : args;
    const api = this.apiFor(hostId);
    const result = api[method]!.apply(api, callArgs);
    if (isExt) {
      if (EXTERNAL_SESSION_RETURNING_METHODS.has(method)) {
        return (result as Promise<AppSession>).then((session) =>
          this.wrapExternalSession(hostId, session),
        );
      }
      if (method === 'updateSession') {
        return (result as Promise<{ session: AppSession; agent?: unknown }>).then((updated) => ({
          ...updated,
          session: this.wrapExternalSession(hostId, updated.session),
        }));
      }
      return result;
    }
    if (method === 'forkSession') {
      return (result as Promise<{ id?: string }>).then((session) => {
        if (session.id !== undefined) this.setSessionHost(session.id, hostId ?? null);
        return session;
      });
    }
    return result;
  }

  private rememberSessions(hostId: string | undefined, sessions: readonly AppSession[]): AppSession[] {
    if (this.isExternal(hostId)) {
      return sessions.map((session) => this.wrapExternalSession(hostId, session));
    }
    for (const session of sessions) this.setSessionHost(session.id, hostId ?? session.hostId ?? null);
    return hostId === undefined ? [...sessions] : sessions.map((session) => ({ ...session, hostId }));
  }

  private rememberWorkspace(hostId: string | undefined, workspace: AppWorkspace): AppWorkspace {
    if (hostId === undefined) return workspace;
    if (this.isExternal(hostId)) return this.wrapExternalWorkspace(hostId, workspace);
    this.workspaceHost.set(workspace.id, hostId);
    return { ...workspace, hostId };
  }

  private rewriteEvent(hostId: string, event: AppEvent): AppEvent {
    const isExt = this.isExternal(hostId);
    switch (event.type) {
      case 'workspaceCreated':
      case 'workspaceUpdated':
        return { ...event, workspace: this.rememberWorkspace(hostId, event.workspace) };
      case 'workspaceDeleted': {
        const workspaceId = isExt ? this.prefixExternalId(hostId, event.workspaceId) : event.workspaceId;
        this.workspaceHost.delete(workspaceId);
        return isExt ? { ...event, workspaceId } : event;
      }
      case 'sessionCreated': {
        if (isExt) {
          return { ...event, session: this.wrapExternalSession(hostId, event.session) };
        }
        this.setSessionHost(event.session.id, hostId);
        return event;
      }
      case 'sessionArchived': {
        const sessionId = isExt ? this.prefixExternalId(hostId, event.sessionId) : event.sessionId;
        const workspaceId =
          isExt && event.workspaceId !== undefined
            ? this.prefixExternalId(hostId, event.workspaceId)
            : event.workspaceId;
        this.setSessionHost(sessionId, hostId);
        return isExt ? { ...event, sessionId, workspaceId } : event;
      }
      case 'sessionWorkChanged': {
        const sessionId = isExt ? this.prefixExternalId(hostId, event.sessionId) : event.sessionId;
        const session =
          isExt && event.session !== undefined
            ? this.wrapExternalSession(hostId, event.session)
            : event.session;
        this.setSessionHost(sessionId, hostId);
        return isExt ? { ...event, sessionId, session } : event;
      }
      case 'sessionRestored':
      case 'sessionMetaUpdated':
      case 'interactionsReset':
      case 'interactionEnded': {
        const sessionId = isExt ? this.prefixExternalId(hostId, event.sessionId) : event.sessionId;
        this.setSessionHost(sessionId, hostId);
        return isExt ? { ...event, sessionId } : event;
      }
      case 'approvalRequested': {
        const sessionId = isExt ? this.prefixExternalId(hostId, event.sessionId) : event.sessionId;
        this.setSessionHost(sessionId, hostId);
        return isExt
          ? { ...event, sessionId, approval: { ...event.approval, sessionId } }
          : event;
      }
      case 'questionRequested': {
        const sessionId = isExt ? this.prefixExternalId(hostId, event.sessionId) : event.sessionId;
        this.setSessionHost(sessionId, hostId);
        return isExt
          ? { ...event, sessionId, question: { ...event.question, sessionId } }
          : event;
      }
      case 'sessionDeleted': {
        const sessionId = isExt ? this.prefixExternalId(hostId, event.sessionId) : event.sessionId;
        this.sessionHost.delete(sessionId);
        return isExt ? { ...event, sessionId } : event;
      }
      default:
        return event;
    }
  }

  private fanOut(handlers: KimiEventHandlers): KimiEventConnection {
    const local = this.local.connectEvents(handlers);
    const remote = new Map<string, KimiEventConnection>();
    const subscriptions = new Map<string, Set<string>>();
    const taskWatches = new Map<string, { sessionId: string; agentId: string; taskId: string }>();
    let debugContext = false;
    const ownerForSession = (sessionId: string): string | null | undefined =>
      this.sessionHost.get(sessionId) ?? this.externalOwnerOf(sessionId);
    const rawSessionIdFor = (hostId: string | null | undefined, sessionId: string): string =>
      this.isExternal(hostId) ? this.stripExternalId(hostId, sessionId) : sessionId;
    const connectionFor = (hostId: string | null | undefined): KimiEventConnection | undefined =>
      hostId === undefined || hostId === null ? local : remote.get(hostId);
    const onOwnerChanged = (sessionId: string, hostId: string | null): void => {
      const connection = connectionFor(hostId);
      if (connection === undefined) return;
      const targetSessionId = rawSessionIdFor(hostId, sessionId);
      const agents = subscriptions.get(sessionId);
      if (agents !== undefined) {
        for (const agentId of agents) connection.subscribeConversation(targetSessionId, agentId);
      }
      for (const watch of taskWatches.values()) {
        if (watch.sessionId === sessionId) {
          connection.watchTaskOutput(targetSessionId, watch.agentId, watch.taskId);
        }
      }
    };
    const sync = (): void => {
      const allRemote = new Map(this.allRemoteClients());
      for (const [id, connection] of remote) {
        if (allRemote.get(id)?.record.status === 'ready') continue;
        connection.close();
        remote.delete(id);
      }
      for (const [id, host] of allRemote) {
        if (host.record.status !== 'ready' || remote.has(id)) continue;
        const connection = host.api.connectEvents(this.hostHandlers(id, handlers));
        remote.set(id, connection);
        if (debugContext) connection.setDebugContext(true);
        for (const [sessionId, agents] of subscriptions) {
          if (ownerForSession(sessionId) !== id) continue;
          const targetSessionId = rawSessionIdFor(id, sessionId);
          for (const agentId of agents) connection.subscribeConversation(targetSessionId, agentId);
        }
        for (const watch of taskWatches.values()) {
          if (ownerForSession(watch.sessionId) === id) {
            connection.watchTaskOutput(
              rawSessionIdFor(id, watch.sessionId),
              watch.agentId,
              watch.taskId,
            );
          }
        }
      }
    };
    this.streamSyncs.add(sync);
    this.onSessionHostChanged.add(onOwnerChanged);
    sync();
    const forSession = (sessionId: string): { hostId: string | null | undefined; conn: KimiEventConnection | undefined } => {
      const hostId = ownerForSession(sessionId);
      return { hostId, conn: connectionFor(hostId) };
    };
    const requireForSession = (sessionId: string): { hostId: string | null | undefined; conn: KimiEventConnection } => {
      const { hostId, conn } = forSession(sessionId);
      return { hostId, conn: conn ?? local };
    };
    return {
      subscribeConversation: (sessionId, agentId) => {
        let agents = subscriptions.get(sessionId);
        if (agents === undefined) {
          agents = new Set();
          subscriptions.set(sessionId, agents);
        }
        agents.add(agentId);
        const { hostId, conn } = forSession(sessionId);
        conn?.subscribeConversation(rawSessionIdFor(hostId, sessionId), agentId);
      },
      unsubscribeConversation: (sessionId, agentIds) => {
        const agents = subscriptions.get(sessionId);
        if (agents !== undefined) {
          if (agentIds === undefined) subscriptions.delete(sessionId);
          else {
            for (const id of agentIds) agents.delete(id);
            if (agents.size === 0) subscriptions.delete(sessionId);
          }
        }
        const { hostId, conn } = forSession(sessionId);
        conn?.unsubscribeConversation(rawSessionIdFor(hostId, sessionId), agentIds);
      },
      setDebugContext: (enabled) => {
        debugContext = enabled;
        local.setDebugContext(enabled);
        for (const connection of remote.values()) connection.setDebugContext(enabled);
      },
      watchTaskOutput: (sessionId, agentId, taskId) => {
        taskWatches.set(`${sessionId}\0${agentId}\0${taskId}`, { sessionId, agentId, taskId });
        const { hostId, conn } = forSession(sessionId);
        conn?.watchTaskOutput(rawSessionIdFor(hostId, sessionId), agentId, taskId);
      },
      unwatchTaskOutput: (sessionId, agentId, taskId) => {
        taskWatches.delete(`${sessionId}\0${agentId}\0${taskId}`);
        const { hostId, conn } = forSession(sessionId);
        conn?.unwatchTaskOutput(rawSessionIdFor(hostId, sessionId), agentId, taskId);
      },
      stopTask: (sessionId, agentId, taskId) => {
        const { hostId, conn } = requireForSession(sessionId);
        return conn.stopTask(rawSessionIdFor(hostId, sessionId), agentId, taskId);
      },
      backgroundTask: (sessionId, agentId, taskId) => {
        const { hostId, conn } = requireForSession(sessionId);
        return conn.backgroundTask(rawSessionIdFor(hostId, sessionId), agentId, taskId);
      },
      registerPluginTool: (input) =>
        local.registerPluginTool
          ? local.registerPluginTool(input)
          : Promise.reject(new Error('Plugin tool registration is unsupported')),
      unregisterPluginTool: (input) =>
        local.unregisterPluginTool
          ? local.unregisterPluginTool(input)
          : Promise.reject(new Error('Plugin tool unregistration is unsupported')),
      sendPluginToolResult: (input) => {
        local.sendPluginToolResult?.(input);
      },
      registerPluginHook: (input) =>
        local.registerPluginHook
          ? local.registerPluginHook(input)
          : Promise.reject(new Error('Plugin hook registration is unsupported')),
      unregisterPluginHook: (input) =>
        local.unregisterPluginHook
          ? local.unregisterPluginHook(input)
          : Promise.reject(new Error('Plugin hook unregistration is unsupported')),
      sendPluginHookResult: (input) => {
        local.sendPluginHookResult?.(input);
      },
      setPluginBridgeHandlers: (pluginHandlers) => {
        local.setPluginBridgeHandlers?.(pluginHandlers);
      },
      health: () => local.health(),
      reconnect: () => {
        local.reconnect();
        for (const connection of remote.values()) connection.reconnect();
      },
      close: () => {
        this.streamSyncs.delete(sync);
        this.onSessionHostChanged.delete(onOwnerChanged);
        subscriptions.clear();
        taskWatches.clear();
        local.close();
        for (const connection of remote.values()) connection.close();
        remote.clear();
      },
    };
  }

  private hostHandlers(hostId: string, handlers: KimiEventHandlers): KimiEventHandlers {
    let stale = true;
    const mapSessionId = (sessionId: string): string =>
      this.isExternal(hostId) && sessionId !== '' && sessionId !== '__global__'
        ? this.prefixExternalId(hostId, sessionId)
        : sessionId;
    return {
      ...handlers,
      onEvent: (event, meta) => {
        handlers.onEvent(this.rewriteEvent(hostId, event), {
          ...meta,
          sessionId: mapSessionId(meta.sessionId),
          hostId,
        });
      },
      onConversation: handlers.onConversation
        ? (sessionId, agentId, frame) =>
            handlers.onConversation?.(mapSessionId(sessionId), agentId, frame)
        : undefined,
      onConversationFailed: handlers.onConversationFailed
        ? (sessionId, code, msg) =>
            handlers.onConversationFailed?.(mapSessionId(sessionId), code, msg)
        : undefined,
      onTaskList: handlers.onTaskList
        ? (sessionId, agentId, tasks) =>
            handlers.onTaskList?.(mapSessionId(sessionId), agentId, tasks)
        : undefined,
      onTask: handlers.onTask
        ? (sessionId, agentId, task) =>
            handlers.onTask?.(mapSessionId(sessionId), agentId, task)
        : undefined,
      onAgentState: handlers.onAgentState
        ? (sessionId, agentId, state) =>
            handlers.onAgentState?.(mapSessionId(sessionId), agentId, state)
        : undefined,
      onAgentUsage: handlers.onAgentUsage
        ? (sessionId, agentId, usage) =>
            handlers.onAgentUsage?.(mapSessionId(sessionId), agentId, usage)
        : undefined,
      onAgentGoal: handlers.onAgentGoal
        ? (sessionId, agentId, goal) =>
            handlers.onAgentGoal?.(mapSessionId(sessionId), agentId, goal)
        : undefined,
      onAgentTodos: handlers.onAgentTodos
        ? (sessionId, agentId, todos) =>
            handlers.onAgentTodos?.(mapSessionId(sessionId), agentId, todos)
        : undefined,
      onAgentQueue: handlers.onAgentQueue
        ? (sessionId, agentId, inputs, canceled) =>
            handlers.onAgentQueue?.(mapSessionId(sessionId), agentId, inputs, canceled)
        : undefined,
      onTaskOutput: handlers.onTaskOutput
        ? (sessionId, agentId, taskId, offset, text) =>
            handlers.onTaskOutput?.(mapSessionId(sessionId), agentId, taskId, offset, text)
        : undefined,
      onTaskOutputFailed: handlers.onTaskOutputFailed
        ? (sessionId, agentId, taskId) =>
            handlers.onTaskOutputFailed?.(mapSessionId(sessionId), agentId, taskId)
        : undefined,
      onError: () => {},
      onConnectionChange: (connected) => {
        if (!connected) stale = true;
        else if (stale) {
          stale = false;
          handlers.onConnectionChange(true, hostId);
        }
      },
    };
  }

  protected route_dispose(): void {
    this.streamSyncs.clear();
    this.onSessionHostChanged.clear();
    this.hostListeners.clear();
    for (const host of this.hosts.values()) host.api.dispose();
    this.hosts.clear();
    for (const ext of this.externalSources.values()) ext.api.dispose();
    this.externalSources.clear();
    this.local.dispose();
  }

  protected route_connectEvents(handlers: KimiEventHandlers): KimiEventConnection {
    const report = (hosts: AppHost[]): void => handlers.onEvent({ type: 'hostsChanged', hosts }, { sessionId: '' });
    this.hostListeners.add(report);
    if (this.reportedHosts !== undefined) report(this.hostList());
    void this.whenReady().catch(() => undefined);
    const connection = this.fanOut({
      ...handlers,
      onEvent: (event, meta) => {
        if (event.type === 'hostsChanged') this.applyHostRecords(event.hosts);
        else handlers.onEvent(event, meta);
      },
      onConnectionChange: (connected, hostId) => {
        if (connected && !this.isExternal(hostId)) void this.refreshHosts().catch(() => undefined);
        handlers.onConnectionChange(connected, hostId);
      },
    });
    return {
      ...connection,
      close: () => {
        this.hostListeners.delete(report);
        connection.close();
      },
    };
  }

  protected async route_listWorkspaces(): Promise<AppWorkspace[]> {
    const [localWorkspaces, ...externalLists] = await Promise.all([
      this.local.listWorkspaces(),
      ...[...this.externalSources.entries()].map(async ([namespace, client]) => {
        try {
          const items = await client.api.listWorkspaces();
          return items.map((ws) => this.wrapExternalWorkspace(namespace, ws));
        } catch {
          return [] as AppWorkspace[];
        }
      }),
    ]);
    for (const workspace of localWorkspaces) {
      if (workspace.hostId !== undefined) this.workspaceHost.set(workspace.id, workspace.hostId);
    }
    return [...localWorkspaces, ...externalLists.flat()];
  }

  protected async route_addWorkspace({ hostId, ...rest }: Parameters<KimiWebApi['addWorkspace']>[0]): Promise<AppWorkspace> {
    return this.rememberWorkspace(hostId, await this.deviceApi(hostId).addWorkspace(rest));
  }

  protected async route_updateWorkspace(
    id: string,
    input: Parameters<KimiWebApi['updateWorkspace']>[1],
  ): Promise<AppWorkspace> {
    const hostId = this.workspaceHost.get(id) ?? this.externalOwnerOf(id);
    const targetId = this.isExternal(hostId) ? this.stripExternalId(hostId, id) : id;
    return this.rememberWorkspace(hostId, await this.deviceApi(hostId).updateWorkspace(targetId, input));
  }

  protected async route_setWorkspacePrimary(id: string, path: string): Promise<AppWorkspace> {
    const hostId = this.workspaceHost.get(id) ?? this.externalOwnerOf(id);
    const targetId = this.isExternal(hostId) ? this.stripExternalId(hostId, id) : id;
    return this.rememberWorkspace(hostId, await this.deviceApi(hostId).setWorkspacePrimary(targetId, path));
  }

  protected async route_deleteWorkspace(id: string): Promise<void> {
    const hostId = this.workspaceHost.get(id) ?? this.externalOwnerOf(id);
    const targetId = this.isExternal(hostId) ? this.stripExternalId(hostId, id) : id;
    await this.deviceApi(hostId).deleteWorkspace(targetId);
    this.workspaceHost.delete(id);
  }

  protected async route_createSession(input: Parameters<KimiWebApi['createSession']>[0]): Promise<AppSession> {
    const hostId =
      input.workspaceId === undefined
        ? undefined
        : (this.workspaceHost.get(input.workspaceId) ?? this.externalOwnerOf(input.workspaceId));
    const callInput =
      this.isExternal(hostId) && input.workspaceId !== undefined
        ? { ...input, workspaceId: this.stripExternalId(hostId, input.workspaceId) }
        : input;
    return this.rememberSessions(hostId, [await this.deviceApi(hostId).createSession(callInput)])[0]!;
  }

  protected async route_createFeedback(input: Parameters<KimiWebApi['createFeedback']>[0]): ReturnType<KimiWebApi['createFeedback']> {
    const owner = input.kind === 'turn' ? await this.ownerOf(input.session_id) : undefined;
    const api = this.deviceApi(owner);
    const callInput =
      input.kind === 'turn' && this.isExternal(owner)
        ? { ...input, session_id: this.stripExternalId(owner, input.session_id) }
        : input;
    return api.createFeedback(callInput);
  }

  protected async route_updateFeedback(...[feedbackId, input, sessionId]: Parameters<KimiWebApi['updateFeedback']>): ReturnType<KimiWebApi['updateFeedback']> {
    const api = sessionId === undefined ? this.local : this.deviceApi(await this.ownerOf(sessionId));
    return api.updateFeedback(feedbackId, input);
  }

  protected async route_uploadFeedbackSession(...[feedbackId, sessionId, signal, globalFeedback]: Parameters<KimiWebApi['uploadFeedbackSession']>): ReturnType<KimiWebApi['uploadFeedbackSession']> {
    if (globalFeedback !== undefined) return this.local.uploadFeedbackSession(feedbackId, sessionId, signal, globalFeedback);
    const owner = await this.ownerOf(sessionId);
    const targetSessionId = this.isExternal(owner) ? this.stripExternalId(owner, sessionId) : sessionId;
    return this.deviceApi(owner).uploadFeedbackSession(feedbackId, targetSessionId, signal);
  }

  protected async route_uploadFile({ hostId, ...rest }: Parameters<KimiWebApi['uploadFile']>[0]): ReturnType<KimiWebApi['uploadFile']> {
    const file = await this.deviceApi(hostId).uploadFile(rest);
    if (hostId !== undefined) this.fileHost.set(file.id, hostId);
    return file;
  }

  private rememberTagged(items: readonly HostTagged[]): void {
    for (const item of items) {
      this.setSessionHost(item.id, item.host_id ?? null);
    }
  }

  protected async route_listSessionIds(
    input?: Parameters<KimiWebApi['listSessionIds']>[0],
  ): ReturnType<KimiWebApi['listSessionIds']> {
    const page = await this.local.listSessionIds(input);
    this.rememberTagged(page.items);
    if (this.externalSources.size === 0 || (input?.pageToken !== undefined && input.pageToken !== '')) {
      return page;
    }
    const unavailable = new Set(page.unavailableHosts ?? []);
    const extraItems: SessionIdProjection[] = [];
    let extraTotal = 0;
    await Promise.all(
      [...this.externalSources.entries()].map(async ([namespace, ext]) => {
        try {
          const extInput =
            input?.workspaceIds !== undefined
              ? {
                  ...input,
                  workspaceIds: input.workspaceIds
                    .filter((wsId) => (this.workspaceHost.get(wsId) ?? this.externalOwnerOf(wsId)) === namespace)
                    .map((wsId) => this.stripExternalId(namespace, wsId)),
                }
              : input;
          if (extInput?.workspaceIds !== undefined && extInput.workspaceIds.length === 0) return;
          const extPage = await ext.api.listSessionIds(extInput);
          extraTotal += extPage.total;
          for (const item of extPage.items) {
            const id = this.prefixExternalId(namespace, item.id);
            this.setSessionHost(id, namespace);
            extraItems.push({ id, archived: item.archived, host_id: namespace });
          }
        } catch {
          unavailable.add(namespace);
        }
      }),
    );
    return {
      ...page,
      items: [...page.items, ...extraItems],
      total: page.total + extraTotal,
      ...(unavailable.size > 0 ? { unavailableHosts: [...unavailable] } : {}),
    };
  }

  protected async route_listSessionGroups(
    input?: Parameters<KimiWebApi['listSessionGroups']>[0],
    options?: Parameters<KimiWebApi['listSessionGroups']>[1],
  ): ReturnType<KimiWebApi['listSessionGroups']> {
    const page = await this.local.listSessionGroups(input, options);
    for (const group of page.groups) {
      this.rememberTagged(group.sessions.map((session) => ({ id: session.id, host_id: session.hostId })));
    }
    if (this.externalSources.size === 0 || (input?.pageToken !== undefined && input.pageToken !== '')) {
      return page;
    }
    const unavailable = new Set(page.unavailableHosts ?? []);
    const extraGroups: SessionGroup[] = [];
    let extraTotal = 0;
    await Promise.all(
      [...this.externalSources.entries()].map(async ([namespace, ext]) => {
        try {
          const extInput =
            input?.workspaceIds !== undefined
              ? {
                  ...input,
                  workspaceIds: input.workspaceIds
                    .filter((wsId) => (this.workspaceHost.get(wsId) ?? this.externalOwnerOf(wsId)) === namespace)
                    .map((wsId) => this.stripExternalId(namespace, wsId)),
                }
              : input;
          if (extInput?.workspaceIds !== undefined && extInput.workspaceIds.length === 0) return;
          const extPage = await ext.api.listSessionGroups(extInput, options);
          extraTotal += extPage.total;
          for (const group of extPage.groups) {
            const workspaceId = this.prefixExternalId(namespace, group.workspaceId);
            this.workspaceHost.set(workspaceId, namespace);
            extraGroups.push({
              workspaceId,
              sessions: group.sessions.map((s) => this.wrapExternalSession(namespace, s)),
              total: group.total,
            });
          }
        } catch {
          unavailable.add(namespace);
        }
      }),
    );
    return {
      ...page,
      groups: [...page.groups, ...extraGroups],
      total: page.total + extraTotal,
      ...(unavailable.size > 0 ? { unavailableHosts: [...unavailable] } : {}),
    };
  }

  protected async route_listSessions(input?: Parameters<KimiWebApi['listSessions']>[0]): ReturnType<KimiWebApi['listSessions']> {
    const hostId =
      input?.workspaceId === undefined
        ? undefined
        : (this.workspaceHost.get(input.workspaceId) ?? this.externalOwnerOf(input.workspaceId));
    if (hostId !== undefined) {
      const callInput =
        this.isExternal(hostId) && input?.workspaceId !== undefined
          ? {
              ...input,
              workspaceId: this.stripExternalId(hostId, input.workspaceId),
              ...(input.beforeId !== undefined ? { beforeId: this.stripExternalId(hostId, input.beforeId) } : {}),
              ...(input.afterId !== undefined ? { afterId: this.stripExternalId(hostId, input.afterId) } : {}),
            }
          : input;
      const page = await this.deviceApi(hostId).listSessions(callInput);
      return { ...page, items: this.rememberSessions(hostId, page.items) };
    }
    const localPage = await this.local.listSessions(input);
    const localItems = this.rememberSessions(undefined, localPage.items);
    if (
      this.externalSources.size === 0 ||
      input?.localOnly === true ||
      (input?.pageToken !== undefined && input.pageToken !== '') ||
      input?.beforeId !== undefined ||
      input?.afterId !== undefined
    ) {
      return { ...localPage, items: localItems };
    }
    const unavailable = new Set(localPage.unavailableHosts ?? []);
    const extItems: AppSession[] = [];
    let extTotal = 0;
    await Promise.all(
      [...this.externalSources.entries()].map(async ([namespace, ext]) => {
        try {
          const extPage = await ext.api.listSessions(input);
          extTotal += extPage.total;
          extItems.push(...this.rememberSessions(namespace, extPage.items));
        } catch {
          unavailable.add(namespace);
        }
      }),
    );
    const merged = [...localItems, ...extItems].toSorted((a, b) =>
      input?.sort === 'updated_at_asc'
        ? Date.parse(a.updatedAt) - Date.parse(b.updatedAt)
        : input?.sort === 'created_at_desc'
          ? Date.parse(b.createdAt) - Date.parse(a.createdAt)
          : Date.parse(b.updatedAt) - Date.parse(a.updatedAt),
    );
    return {
      ...localPage,
      items: merged,
      total: localPage.total + extTotal,
      ...(unavailable.size > 0 ? { unavailableHosts: [...unavailable] } : {}),
    };
  }

  private async batchByHost(
    method: 'archiveSessions' | 'restoreSessions',
    ids: string[],
  ): Promise<BatchSessionResponse> {
    const owners = await Promise.all(ids.map((id) => this.ownerOf(id)));
    const grouped = new Map<string | undefined, Array<{ raw: string; prefixed: string }>>();
    ids.forEach((id, index) => {
      const hostId = owners[index];
      const raw = this.isExternal(hostId) ? this.stripExternalId(hostId, id) : id;
      grouped.set(hostId, [...(grouped.get(hostId) ?? []), { raw, prefixed: id }]);
    });
    const responses = await Promise.all(
      [...grouped].map(async ([hostId, group]) => {
        const res = await this.deviceApi(hostId)[method](group.map((g) => g.raw));
        if (!this.isExternal(hostId)) return res;
        return {
          ...res,
          results: res.results.map((item) => ({
            ...item,
            id: this.prefixExternalId(hostId, item.id),
          })),
        };
      }),
    );
    return {
      results: responses.flatMap((response) => response.results),
      succeeded: responses.reduce((sum, r) => sum + r.succeeded, 0),
      failed: responses.reduce((sum, r) => sum + r.failed, 0),
    };
  }

  protected route_archiveSessions(ids: string[]): Promise<BatchSessionResponse> {
    return this.batchByHost('archiveSessions', ids);
  }

  protected route_restoreSessions(ids: string[]): Promise<BatchSessionResponse> {
    return this.batchByHost('restoreSessions', ids);
  }

  protected async route_listHosts(): Promise<AppHost[]> {
    await this.refreshHosts();
    return this.hostList();
  }

  protected async route_connectHost(id: string): Promise<AppHost> {
    const external = this.externalSources.get(id);
    if (external !== undefined) return external.record;
    const host = await this.local.connectHost(id);
    await this.refreshHosts();
    return host;
  }
}
