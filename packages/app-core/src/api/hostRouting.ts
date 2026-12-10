import type {
  AppEvent,
  AppHost,
  AppSession,
  AppWorkspace,
  KimiEventConnection,
  KimiEventHandlers,
  KimiWebApi,
  ReadRequestOptions,
  TaskSessionSource,
  BatchSessionResponse,
} from './types';
import type { DaemonKimiWebApi } from './daemon/client';

const WORKSPACE_INVENTORY_TIMEOUT_MS = 5_000;

interface WorkspaceInventory {
  items: AppWorkspace[];
  complete: boolean;
  epoch: number;
}

type Route = 'local' | 'session' | 'sessionSync' | 'localSession' | 'workspace' | 'strictWorkspace' | 'file' | 'custom';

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
  steerPrompt: 'session',
  steerPrompts: 'session',
  abortPrompt: 'session',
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
  getPluginInfo: 'local',
  previewPlugin: 'local',
  listPluginMarketplace: 'local',
  installPlugin: 'local',
  setPluginEnabled: 'local',
  removePlugin: 'local',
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
  createSessionFileMediaSource: 'session',
  openFile: 'localSession',
  revealFile: 'localSession',
  openInApp: 'localSession',
  connectEvents: 'custom',
  listWorkspaceTasks: 'strictWorkspace',
  getWorkspaceTask: 'strictWorkspace',
  listWorkspaceTaskRuns: 'strictWorkspace',
  getWorkspaceTaskRun: 'strictWorkspace',
  runWorkspaceTask: 'strictWorkspace',
  cancelWorkspaceTask: 'strictWorkspace',
  listMarketCards: 'strictWorkspace',
  getMarketCard: 'strictWorkspace',
  createMarketCard: 'strictWorkspace',
  refreshMarketCard: 'strictWorkspace',
  getMarketCardRun: 'strictWorkspace',
  readMarketCardArtifact: 'strictWorkspace',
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
  uploadFile: 'custom',
  getFileUrl: 'file',
  getFileBlob: 'file',
  getSessionMediaUrl: 'sessionSync',
  getSessionMediaBlob: 'session',
  readHostFileContent: 'local',
  downloadHostFile: 'local',
  createHostFileMediaSource: 'local',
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
  startAgentRunsSsoLogin: 'local',
  pollAgentRunsSsoLogin: 'local',
  cancelAgentRunsSsoLogin: 'local',
  getAgentRunsSsoStatus: 'local',
  getAgentRunsSsoUserInfo: 'local',
  logoutAgentRunsSso: 'local',
  getClientConfig: 'local',
  getUiPreferences: 'local',
  patchUiPreferences: 'local',
  importUiPreferences: 'local',
} as const satisfies Record<keyof KimiWebApi, Route>;

const IMMEDIATE_CUSTOM: ReadonlySet<string> = new Set([
  'dispose', 'connectEvents', 'createFeedback', 'updateFeedback', 'uploadFeedbackSession', 'archiveSessions', 'restoreSessions',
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

export interface HostRoutingControls {
  deviceApi(hostId: string | undefined): KimiWebApi;
  prepareTaskSource(source: TaskSessionSource): Promise<(conflict: () => void, hasCachedConversation?: boolean) => () => void>;
}

function isRoutedMethod(method: string): method is keyof typeof ROUTES {
  return Object.hasOwn(ROUTES, method);
}

function waitForDiscovery<T>(work: Promise<T>, signal?: AbortSignal): Promise<T> {
  if (!signal) return work;
  return new Promise<T>((resolve, reject) => {
    const onAbort = () => reject(signal.reason instanceof Error ? signal.reason : new DOMException('Workspace discovery canceled', 'AbortError'));
    signal.addEventListener('abort', onAbort, { once: true });
    if (signal.aborted) onAbort();
    void work.then(resolve, reject).finally(() => signal.removeEventListener('abort', onAbort));
  });
}

export class HostRouter implements HostRoutingControls {
  private readonly hosts = new Map<string, HostClient>();
  private readonly sessionHost = new Map<string, string | null>();
  private taskSource?: { source: TaskSessionSource; conflict: () => void; blocked: boolean };
  private readonly conflictingSessionIds = new Set<string>();
  private readonly onSessionHostChanged = new Set<(sessionId: string, hostId: string | null) => void>();

  private setSessionHost(sessionId: string, hostId: string | null): void {
    const previous = this.sessionHost.get(sessionId);
    if (this.rejectTaskSourceHost(sessionId, hostId)) return;
    if (previous !== undefined && previous !== hostId) this.conflictingSessionIds.add(sessionId);
    this.sessionHost.set(sessionId, hostId);
    if (previous !== hostId) {
      for (const listener of this.onSessionHostChanged) listener(sessionId, hostId);
    }
  }
  private rejectTaskSourceHost(sessionId: string, hostId: string | null): boolean {
    const binding = this.taskSource;
    if (!binding || binding.source.sessionId !== sessionId) return false;
    if (binding.source.expectedHostId !== hostId && !binding.blocked) {
      binding.blocked = true;
      binding.conflict();
    }
    return binding.blocked;
  }

  private readonly lookups = new Map<string, Promise<AppSession>>();
  private readonly workspaceOwners = new Map<string, (string | undefined)[]>();
  private workspaceEpoch = 0;
  private workspaceInventory: Promise<WorkspaceInventory> | undefined;
  private readonly fileHost = new Map<string, string>();
  private readonly streamSyncs = new Set<() => void>();
  private readonly hostListeners = new Set<(hosts: AppHost[]) => void>();
  private reportedHosts: string | undefined;
  private ready: Promise<void> | undefined;
  private hostDiscovery: Promise<void> | undefined;

  constructor(
    private readonly local: DaemonKimiWebApi,
    private readonly createHostClient: (hostId: string) => DaemonKimiWebApi,
  ) {}

  createApi(): KimiWebApi & HostRoutingControls {
    return new Proxy({} as KimiWebApi & HostRoutingControls, {
      get: (_target, property) => {
        if (property === 'prepareTaskSource') return this.prepareTaskSource.bind(this);
        if (property === 'deviceApi') return this.deviceApi.bind(this);
        if (typeof property !== 'string' || !isRoutedMethod(property)) return undefined;
        return (...args: unknown[]) => this.invoke(property, args);
      },
    });
  }

  deviceApi(hostId: string | undefined): KimiWebApi {
    return hostId === undefined ? this.local : this.clientFor(hostId);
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

  private refreshHosts(): Promise<void> {
    const discovery: Promise<void> = this.local.listHosts().then(records => {
      if (this.hostDiscovery !== discovery) return this.hostDiscovery;
      this.applyHostRecords(records);
    });
    this.hostDiscovery = discovery;
    return discovery;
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
      this.workspaceEpoch++;
      for (const [id, hostId] of this.sessionHost) {
        if (hostId !== null && removed.has(hostId)) {
          this.sessionHost.delete(id);
          if (this.taskSource?.source.sessionId === id && !this.taskSource.blocked) {
            this.taskSource.blocked = true;
            this.taskSource.conflict();
          }
        }
      }
      for (const [id, hostId] of this.fileHost) {
        if (removed.has(hostId)) this.fileHost.delete(id);
      }
    }
    for (const [id, owners] of this.workspaceOwners) {
      for (const owner of owners) {
        if (owner !== undefined && !known.has(owner)) this.forgetWorkspace(id, owner);
      }
    }
    for (const record of records) {
      const existing = this.hosts.get(record.id);
      if (existing === undefined) {
        this.workspaceEpoch++;
        this.hosts.set(record.id, { api: this.createHostClient(record.id), record });
      }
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
    return [...this.hosts.values()].map((host) => host.record);
  }

  private clientFor(hostId: string): DaemonKimiWebApi {
    const host = this.hosts.get(hostId);
    if (host === undefined) throw new Error(`SSH host "${hostId}" is not configured`);
    return host.api;
  }

  private apiFor(hostId: string | undefined): AnyApi {
    return this.deviceApi(hostId) as unknown as AnyApi;
  }

  private dispatch(method: string, route: Exclude<Route, 'custom'>, args: unknown[]): unknown {
    const key = args[0] as string;
    const options = args.at(-1) as ReadRequestOptions & { workspaceId?: string } | undefined;
    if (method === 'getSessionMediaBlob' && options?.expectedHostId !== undefined && options.workspaceId) {
      return this.dispatchStrictWorkspace(method, args, options.workspaceId);
    }
    if (route === 'strictWorkspace') {
      const target = args[0] as string | { workspaceId: string };
      return this.dispatchStrictWorkspace(method, args, typeof target === 'string' ? target : target.workspaceId);
    }
    if (this.taskSource?.source.sessionId === key && ['session', 'localSession', 'sessionSync'].includes(route)) {
      if (this.taskSource.blocked) {
        const error = new Error('The source conversation has conflicting hosts');
        if (route === 'sessionSync') throw error;
        return Promise.reject(error);
      }
      return this.dispatchSession(method, route === 'localSession' ? route : 'session', args, this.taskSource.source.expectedHostId ?? undefined);
    }
    if (route === 'workspace') return this.dispatchWorkspace(method, key, args);
    if (route === 'session' || route === 'localSession') {
      const owner = this.sessionHost.get(key);
      if (owner === undefined) return this.dispatchUnknownSession(method, route, args);
      return this.dispatchSession(method, route, args, owner ?? undefined);
    }
    if (route === 'sessionSync') {
      const owner = this.sessionHost.get(key);
      if (owner === undefined) void this.sessionDestination(key).catch(() => undefined);
      const api = this.apiFor(owner ?? undefined);
      return api[method]!(...args);
    }
    const hostId = route === 'file' ? this.fileHost.get(key) : undefined;
    const api = this.apiFor(hostId);
    return api[method]!.apply(api, args);
  }

  private async dispatchWorkspace(method: string, workspaceId: string, args: unknown[]): Promise<unknown> {
    const api = this.apiFor(this.workspaceOwner(workspaceId));
    return api[method]!(...args);
  }

  private async strictWorkspaceOwner(workspaceId: string, { signal, expectedHostId }: ReadRequestOptions): Promise<string | undefined> {
    signal?.throwIfAborted();
    await waitForDiscovery(this.ready ? this.refreshHosts() : this.whenReady(), signal);
    for (;;) {
      const topology = this.hostDiscovery ?? this.refreshHosts();
      await waitForDiscovery(topology, signal);
      signal?.throwIfAborted();
      const inventory = await waitForDiscovery(this.discoverWorkspaces({ signal }), signal);
      if (!inventory.complete) throw new Error('Workspace discovery is incomplete');
      if (topology === this.hostDiscovery && inventory.epoch === this.workspaceEpoch) break;
    }
    signal?.throwIfAborted();
    const owners = this.workspaceOwners.get(workspaceId);
    if (!owners) throw new Error('Unknown workspace');
    if (owners.length !== 1) throw new Error('Ambiguous workspace');
    if (expectedHostId !== undefined && expectedHostId !== (owners[0] ?? null)) {
      throw new Error('Workspace host changed. Select the workspace again.');
    }
    return owners[0];
  }

  private async dispatchStrictWorkspace(method: string, args: unknown[], workspaceId: string): Promise<unknown> {
    const options = (args.at(-1) ?? {}) as ReadRequestOptions;
    const hostId = await this.strictWorkspaceOwner(workspaceId, options);
    options.signal?.throwIfAborted();
    const api = this.apiFor(hostId);
    return api[method]!(...args);
  }

  async prepareTaskSource(source: TaskSessionSource): Promise<(conflict: () => void, hasCachedConversation?: boolean) => () => void> {
    const { sessionId, expectedHostId, workspaceId } = source;
    const owner = await this.strictWorkspaceOwner(workspaceId, source);
    const peers = [undefined, ...this.hosts.keys()].filter(hostId => hostId !== owner);
    await Promise.all(peers.map(async hostId => {
      const seen = new Set<string>();
      let pageToken: string | undefined;
      do {
        const page = await this.deviceApi(hostId).listSessionIds({ query: sessionId, localOnly: true, archived: 'all', pageToken });
        if (page.unavailableHosts?.length || (page.hasMore && !page.nextPageToken) || page.items.some(item => item.id === sessionId)) throw new Error('Cannot verify the source conversation');
        pageToken = page.nextPageToken ?? undefined;
        if (pageToken && seen.has(pageToken)) throw new Error('Session pagination did not advance');
        if (pageToken) seen.add(pageToken);
      } while (pageToken);
    }));
    await this.strictWorkspaceOwner(workspaceId, source);
    if (peers.length !== this.hosts.size || peers.some(id => id !== undefined && !this.hosts.has(id))) throw new Error('Host discovery changed');
    return (conflict, hasCachedConversation = false) => {
      const current = this.sessionHost.get(sessionId);
      if (this.conflictingSessionIds.has(sessionId) || ((current !== undefined || hasCachedConversation) && current !== expectedHostId)) {
        throw new Error('The source conversation has conflicting hosts');
      }
      const binding = { source, conflict, blocked: false };
      this.taskSource = binding;
      this.setSessionHost(sessionId, expectedHostId);
      return () => { if (this.taskSource === binding) this.taskSource = undefined; };
    };
  }

  private async dispatchUnknownSession(method: string, route: 'session' | 'localSession', args: unknown[]): Promise<unknown> {
    const sessionId = args[0] as string;
    await this.whenReady();
    if (this.hosts.size === 0) return this.dispatchSession(method, route, args, undefined);
    const session = await this.lookUp(sessionId);
    if (this.taskSource?.source.sessionId === sessionId &&
      (this.taskSource.blocked || (session.hostId ?? null) !== this.taskSource.source.expectedHostId)) throw new Error('The source conversation has conflicting hosts');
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

  private async sessionDestination(sessionId: string, sourceAtRequest = this.taskSource): Promise<() => KimiWebApi> {
    const binding = sourceAtRequest?.source.sessionId === sessionId ? sourceAtRequest : undefined;
    let owner = binding ? binding.source.expectedHostId : this.sessionHost.get(sessionId);
    if (owner === undefined) {
      await this.whenReady();
      if (this.hosts.size) owner = (await this.lookUp(sessionId)).hostId ?? null;
    }
    return () => {
      const current = this.taskSource;
      if ((binding && binding !== current) || (current?.source.sessionId === sessionId &&
        (current.blocked || current.source.expectedHostId !== (owner ?? null)))) {
        throw new Error('The source conversation has conflicting hosts');
      }
      return this.deviceApi(owner ?? undefined);
    };
  }

  private dispatchSession(method: string, route: 'session' | 'localSession', args: unknown[], hostId: string | undefined): unknown {
    if (route === 'localSession' && hostId !== undefined) {
      return Promise.reject(new Error('This action is not available for projects on a remote host'));
    }
    const api = this.apiFor(hostId);
    const result = api[method]!.apply(api, args);
    if (method === 'forkSession') {
      return (result as Promise<{ id?: string }>).then((session) => {
        if (session.id !== undefined) this.setSessionHost(session.id, hostId ?? null);
        return session;
      });
    }
    return result;
  }

  private rememberSessions(hostId: string | undefined, sessions: readonly AppSession[]): AppSession[] {
    for (const session of sessions) this.setSessionHost(session.id, hostId ?? session.hostId ?? null);
    return hostId === undefined ? [...sessions] : sessions.map((session) => ({ ...session, hostId }));
  }

  private rememberWorkspace(hostId: string | undefined, workspace: AppWorkspace): AppWorkspace {
    this.workspaceEpoch++;
    const owner = hostId ?? workspace.hostId;
    const owners = this.workspaceOwners.get(workspace.id) ?? [];
    if (!owners.includes(owner)) this.workspaceOwners.set(workspace.id, [...owners, owner]);
    if (hostId === undefined) return workspace;
    return { ...workspace, hostId };
  }

  private workspaceOwner(workspaceId: string): string | undefined {
    const owners = this.workspaceOwners.get(workspaceId);
    if (owners && owners.length > 1) throw new Error(`Ambiguous workspace "${workspaceId}": it exists on multiple hosts`);
    return owners?.[0];
  }

  private forgetWorkspace(workspaceId: string, hostId: string | undefined): void {
    this.workspaceEpoch++;
    const owners = this.workspaceOwners.get(workspaceId)?.filter((owner) => owner !== hostId);
    if (owners?.length) this.workspaceOwners.set(workspaceId, owners);
    else this.workspaceOwners.delete(workspaceId);
  }

  private rewriteEvent(hostId: string, event: AppEvent): AppEvent {
    switch (event.type) {
      case 'workspaceCreated':
      case 'workspaceUpdated':
        return { ...event, workspace: this.rememberWorkspace(hostId, event.workspace) };
      case 'workspaceDeleted':
        this.forgetWorkspace(event.workspaceId, hostId);
        return event;
      case 'sessionCreated':
        this.setSessionHost(event.session.id, hostId);
        return event;
      case 'sessionArchived':
      case 'sessionRestored':
      case 'sessionWorkChanged':
      case 'sessionMetaUpdated':
      case 'approvalRequested':
      case 'questionRequested':
      case 'interactionsReset':
        this.setSessionHost(event.sessionId, hostId);
        return event;
      case 'sessionDeleted':
        this.sessionHost.delete(event.sessionId);
        return event;
      default:
        return event;
    }
  }

  private taskSourceHandlers(hostId: string | null, handlers: KimiEventHandlers): KimiEventHandlers {
    const guard = <Args extends unknown[]>(callback?: (id: string, ...args: Args) => void) =>
      (id: string, ...args: Args) => { if (!this.rejectTaskSourceHost(id, hostId)) callback?.(id, ...args); };
    return {
      ...handlers,
      onEvent: (event, meta) => {
        const id = event.type === 'sessionCreated' ? event.session.id : 'sessionId' in event ? event.sessionId : meta.sessionId;
        if (!this.rejectTaskSourceHost(id, hostId)) handlers.onEvent(event, meta);
      },
      onConversation: guard(handlers.onConversation?.bind(handlers)),
      onConversationFailed: guard(handlers.onConversationFailed?.bind(handlers)),
      onTaskList: guard(handlers.onTaskList?.bind(handlers)),
      onTask: guard(handlers.onTask?.bind(handlers)),
      onAgentState: guard(handlers.onAgentState?.bind(handlers)),
      onAgentUsage: guard(handlers.onAgentUsage?.bind(handlers)),
      onAgentGoal: guard(handlers.onAgentGoal?.bind(handlers)),
      onAgentTodos: guard(handlers.onAgentTodos?.bind(handlers)),
      onTaskOutput: guard(handlers.onTaskOutput?.bind(handlers)),
      onTaskOutputFailed: guard(handlers.onTaskOutputFailed?.bind(handlers)),
    };
  }

  private fanOut(handlers: KimiEventHandlers): KimiEventConnection {
    const local = this.local.connectEvents(this.taskSourceHandlers(null, {
      ...handlers,
      onEvent: (event, meta) => {
        if (event.type === 'workspaceDeleted') this.forgetWorkspace(event.workspaceId, undefined);
        if (event.type === 'workspaceCreated' || event.type === 'workspaceUpdated') {
          this.rememberWorkspace(event.workspace.hostId, event.workspace);
        }
        handlers.onEvent(event, meta);
      },
    }));
    const remote = new Map<string, KimiEventConnection>();
    const subscriptions = new Map<string, Set<string>>();
    const taskWatches = new Map<string, { sessionId: string; agentId: string; taskId: string }>();
    let debugContext = false;
    const connectionFor = (hostId: string | null | undefined): KimiEventConnection | undefined =>
      hostId === undefined || hostId === null ? local : remote.get(hostId);
    const onOwnerChanged = (sessionId: string, hostId: string | null): void => {
      const connection = connectionFor(hostId);
      if (connection === undefined) return;
      const agents = subscriptions.get(sessionId);
      if (agents !== undefined) {
        for (const agentId of agents) connection.subscribeConversation(sessionId, agentId);
      }
      for (const watch of taskWatches.values()) {
        if (watch.sessionId === sessionId) {
          connection.watchTaskOutput(watch.sessionId, watch.agentId, watch.taskId);
        }
      }
    };
    const sync = (): void => {
      for (const [id, connection] of remote) {
        if (this.hosts.get(id)?.record.status === 'ready') continue;
        connection.close();
        remote.delete(id);
      }
      for (const [id, host] of this.hosts) {
        if (host.record.status !== 'ready' || remote.has(id)) continue;
        const connection = host.api.connectEvents(this.taskSourceHandlers(id, this.hostHandlers(id, handlers)));
        remote.set(id, connection);
        if (debugContext) connection.setDebugContext(true);
        for (const [sessionId, agents] of subscriptions) {
          if (this.sessionHost.get(sessionId) !== id || (this.taskSource?.source.sessionId === sessionId && this.taskSource.blocked)) continue;
          for (const agentId of agents) connection.subscribeConversation(sessionId, agentId);
        }
        for (const watch of taskWatches.values()) {
          if (this.sessionHost.get(watch.sessionId) === id && !(this.taskSource?.source.sessionId === watch.sessionId && this.taskSource.blocked)) {
            connection.watchTaskOutput(watch.sessionId, watch.agentId, watch.taskId);
          }
        }
      }
    };
    this.streamSyncs.add(sync);
    this.onSessionHostChanged.add(onOwnerChanged);
    sync();
    const forSession = (sessionId: string): KimiEventConnection | undefined => {
      const binding = this.taskSource;
      if (binding?.source.sessionId === sessionId) return binding.blocked ? undefined : connectionFor(binding.source.expectedHostId);
      return connectionFor(this.sessionHost.get(sessionId));
    };
    const requireForSession = (sessionId: string): KimiEventConnection => {
      const connection = forSession(sessionId);
      if (!connection && this.taskSource?.source.sessionId === sessionId) throw new Error('Source conversation unavailable');
      return connection ?? local;
    };
    return {
      subscribeConversation: (sessionId, agentId) => {
        let agents = subscriptions.get(sessionId);
        if (agents === undefined) {
          agents = new Set();
          subscriptions.set(sessionId, agents);
        }
        agents.add(agentId);
        forSession(sessionId)?.subscribeConversation(sessionId, agentId);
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
        forSession(sessionId)?.unsubscribeConversation(sessionId, agentIds);
      },
      setDebugContext: (enabled) => {
        debugContext = enabled;
        local.setDebugContext(enabled);
        for (const connection of remote.values()) connection.setDebugContext(enabled);
      },
      watchTaskOutput: (sessionId, agentId, taskId) => {
        taskWatches.set(`${sessionId}\0${agentId}\0${taskId}`, { sessionId, agentId, taskId });
        forSession(sessionId)?.watchTaskOutput(sessionId, agentId, taskId);
      },
      unwatchTaskOutput: (sessionId, agentId, taskId) => {
        taskWatches.delete(`${sessionId}\0${agentId}\0${taskId}`);
        forSession(sessionId)?.unwatchTaskOutput(sessionId, agentId, taskId);
      },
      stopTask: (sessionId, agentId, taskId) => requireForSession(sessionId).stopTask(sessionId, agentId, taskId),
      backgroundTask: (sessionId, agentId, taskId) => requireForSession(sessionId).backgroundTask(sessionId, agentId, taskId),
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
    return {
      ...handlers,
      onEvent: (event, meta) => {
        handlers.onEvent(this.rewriteEvent(hostId, event), { ...meta, hostId });
      },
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
        if (event.type === 'hostsChanged') {
          this.hostDiscovery = undefined;
          this.applyHostRecords(event.hosts);
        } else handlers.onEvent(event, meta);
      },
      onConnectionChange: (connected, hostId) => {
        if (connected) void this.refreshHosts().catch(() => undefined);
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

  protected async route_listWorkspaces(options?: ReadRequestOptions & { strict?: boolean }): Promise<AppWorkspace[]> {
    const snapshot = await this.discoverWorkspaces(options);
    if (options?.strict && !snapshot.complete) throw new Error('Workspace discovery is incomplete');
    return snapshot.items;
  }

  private discoverWorkspaces(options?: ReadRequestOptions): Promise<WorkspaceInventory> {
    options?.signal?.throwIfAborted();
    const epoch = this.workspaceEpoch;
    const hosts = [...this.hosts];
    const readOptions = { ...options, strict: true };
    const remoteSignal = AbortSignal.any([
      AbortSignal.timeout(WORKSPACE_INVENTORY_TIMEOUT_MS),
      ...options?.signal ? [options.signal] : [],
    ]);
    const inventory: Promise<WorkspaceInventory> = Promise.allSettled([
      this.local.listWorkspaces(readOptions),
      ...hosts.map(([, host]) => waitForDiscovery(
        host.api.listWorkspaces({ ...readOptions, signal: remoteSignal }), remoteSignal,
      )),
    ]).then(async ([local, ...remote]) => {
      options?.signal?.throwIfAborted();
      if (this.workspaceInventory !== inventory) {
        try {
          return await waitForDiscovery(this.workspaceInventory!, options?.signal);
        } catch {
          options?.signal?.throwIfAborted();
          return this.discoverWorkspaces(options);
        }
      }
      if (epoch !== this.workspaceEpoch) return this.discoverWorkspaces(options);
      if (local!.status === 'rejected') {
        return { items: [], complete: false, epoch: this.workspaceEpoch };
      }
      const workspaces = local!.value;
      const result = this.replaceWorkspaces(undefined, workspaces.filter((workspace) => workspace.hostId === undefined));
      for (const [index, [hostId]] of hosts.entries()) {
        const response = remote[index]!;
        if (response.status === 'fulfilled') {
          const current = this.replaceWorkspaces(hostId, response.value);
          result.push(...current.filter((workspace) => workspace.kind === 'managed'));
        } else {
          for (const workspace of workspaces) {
            if (workspace.hostId === hostId) result.push(this.rememberWorkspace(hostId, workspace));
          }
        }
      }
      for (const workspace of workspaces) {
        if (workspace.hostId !== undefined && !this.hosts.has(workspace.hostId)) {
          result.push(this.rememberWorkspace(workspace.hostId, workspace));
        }
      }
      return { items: result, epoch: this.workspaceEpoch, complete: remote.every(response => response.status === 'fulfilled')
        && workspaces.every(workspace => workspace.hostId === undefined || this.hosts.has(workspace.hostId)) };
    });
    this.workspaceInventory = inventory;
    return inventory;
  }

  private replaceWorkspaces(hostId: string | undefined, workspaces: readonly AppWorkspace[]): AppWorkspace[] {
    const current = new Set(workspaces.map((workspace) => workspace.id));
    for (const [id, owners] of this.workspaceOwners) {
      if (owners.includes(hostId) && !current.has(id)) this.forgetWorkspace(id, hostId);
    }
    return workspaces.map((workspace) => this.rememberWorkspace(hostId, workspace));
  }

  protected async route_addWorkspace({ hostId, ...rest }: Parameters<KimiWebApi['addWorkspace']>[0]): Promise<AppWorkspace> {
    return this.rememberWorkspace(hostId, await this.deviceApi(hostId).addWorkspace(rest));
  }

  protected async route_updateWorkspace(
    id: string,
    input: Parameters<KimiWebApi['updateWorkspace']>[1],
  ): Promise<AppWorkspace> {
    const hostId = this.workspaceOwner(id);
    return this.rememberWorkspace(hostId, await this.deviceApi(hostId).updateWorkspace(id, input));
  }

  protected async route_setWorkspacePrimary(id: string, path: string): Promise<AppWorkspace> {
    const hostId = this.workspaceOwner(id);
    return this.rememberWorkspace(hostId, await this.deviceApi(hostId).setWorkspacePrimary(id, path));
  }

  protected async route_deleteWorkspace(id: string): Promise<void> {
    const hostId = this.workspaceOwner(id);
    await this.deviceApi(hostId).deleteWorkspace(id);
    this.forgetWorkspace(id, hostId);
  }

  protected async route_createSession(input: Parameters<KimiWebApi['createSession']>[0]): Promise<AppSession> {
    const hostId = input.workspaceId === undefined ? undefined : this.workspaceOwner(input.workspaceId);
    return this.rememberSessions(hostId, [await this.deviceApi(hostId).createSession(input)])[0]!;
  }

  protected async route_createFeedback(input: Parameters<KimiWebApi['createFeedback']>[0]): ReturnType<KimiWebApi['createFeedback']> {
    if (input.kind !== 'turn') return this.local.createFeedback(input);
    const destination = await this.sessionDestination(input.session_id);
    return destination().createFeedback(input);
  }

  protected async route_updateFeedback(...[feedbackId, input, sessionId]: Parameters<KimiWebApi['updateFeedback']>): ReturnType<KimiWebApi['updateFeedback']> {
    if (sessionId === undefined) return this.local.updateFeedback(feedbackId, input);
    const destination = await this.sessionDestination(sessionId);
    return destination().updateFeedback(feedbackId, input);
  }

  protected async route_uploadFeedbackSession(...[feedbackId, sessionId, signal, globalFeedback]: Parameters<KimiWebApi['uploadFeedbackSession']>): ReturnType<KimiWebApi['uploadFeedbackSession']> {
    if (globalFeedback !== undefined) return this.local.uploadFeedbackSession(feedbackId, sessionId, signal, globalFeedback);
    const destination = await this.sessionDestination(sessionId);
    return destination().uploadFeedbackSession(feedbackId, sessionId, signal);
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
    return page;
  }

  protected async route_listSessionGroups(
    input?: Parameters<KimiWebApi['listSessionGroups']>[0],
    options?: Parameters<KimiWebApi['listSessionGroups']>[1],
  ): ReturnType<KimiWebApi['listSessionGroups']> {
    const page = await this.local.listSessionGroups(input, options);
    for (const group of page.groups) {
      this.rememberTagged(group.sessions.map((session) => ({ id: session.id, host_id: session.hostId })));
    }
    return page;
  }

  protected async route_listSessions(input?: Parameters<KimiWebApi['listSessions']>[0], options?: ReadRequestOptions): ReturnType<KimiWebApi['listSessions']> {
    if (options?.expectedHostId !== undefined && input?.workspaceId !== undefined) {
      const owner = await this.strictWorkspaceOwner(input.workspaceId, options);
      const page = await this.deviceApi(owner).listSessions({ ...input, localOnly: true }, options);
      return { ...page, items: page.items.map(item => ({ ...item, hostId: owner })) };
    }
    const hostId = input?.workspaceId === undefined ? undefined : this.workspaceOwner(input.workspaceId);
    const page = await this.deviceApi(hostId).listSessions(input);
    return { ...page, items: this.rememberSessions(hostId, page.items) };
  }

  private async batchByHost(
    method: 'archiveSessions' | 'restoreSessions',
    ids: string[],
  ): Promise<BatchSessionResponse> {
    const sourceAtRequest = this.taskSource;
    await this.whenReady();
    const owners = await Promise.all(ids.map((id) => this.sessionDestination(id, sourceAtRequest)));
    const grouped = new Map<KimiWebApi, string[]>();
    ids.forEach((id, index) => {
      const destination = owners[index]!();
      grouped.set(destination, [...(grouped.get(destination) ?? []), id]);
    });
    const responses = await Promise.all(
      [...grouped].map(([destination, group]) => destination[method](group)),
    );
    return { ...responses[0]!, results: responses.flatMap((response) => response.results) };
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
    const host = await this.local.connectHost(id);
    await this.refreshHosts();
    return host;
  }
}
