import {
  abortPrompt,
  archiveSession,
  cancelSession,
  activateSkill,
  addMcpServer,
  createHarness,
  createProvider,
  createSession,
  createWorkspace,
  deleteMcpEntry,
  deleteProvider,
  deleteSkillEntry,
  deleteSession,
  deleteWorkspace,
  forkSession,
  getAuthSummary,
  getCapability,
  getConfig,
  getContextItem,
  getContextSummary,
  getMcpServer,
  getOAuthLoginFlow,
  getPluginInfo,
  getProvider,
  getSession,
  getWorkspaceTrust,
  installPlugin,
  isKapError,
  listCapabilities,
  listContextOutline,
  listMcpEntries,
  listMcpServers,
  listModels,
  listPluginMarketplace,
  listPlugins,
  listPrompts,
  listProviders,
  listSessionSkills,
  listSkillEntries,
  listSkillFiles,
  listTools,
  listWorkspaceSkills,
  listSessionInteractions,
  listSessions,
  listSessionWarnings,
  listTurnFileChanges,
  listWorkspaceFiles,
  listWorkspaceGitBranches,
  listWorkspaces,
  NOTIFY_USER_UI_CAPABILITY,
  parseMcpEntries,
  previewPlugin,
  readMcpEntry,
  readSkillFile,
  reloadPlugins,
  removeMcpServer,
  replaceProvider,
  runCapabilityAction,
  runPluginAction,
  saveMcpEntries,
  respondToInteraction,
  restoreSessions,
  runSessionFsAction,
  searchWorkspaceFiles,
  setDefaultModel,
  setMcpEntryEnabled,
  setSkillEnabled,
  steerPrompts,
  submitPrompt,
  suggestFilesInRoots,
  suggestWorkspaceFiles,
  trustWorkspace,
  undoSession,
  untrustWorkspace,
  updateConfig,
  updateMcpServer,
  updateSessionProfile,
  updateWorkspace,
  waitForSession,
} from '@moonshot-ai/agent-core-v2';
import type { RunningServer } from '@moonshot-ai/kap-server';
import { createTestHome, mergeKimiConfig, testEnv, TIMEOUTS, WaitTimeoutError, writeKimiConfig, type KimiConfig, type TestHome } from '@moonshot-ai/testkit/fixtures';
import {
  CONVERSATION_FRAME_TYPES,
  KapEnvelopeError,
  TESTKIT_HOST_IDENTITY,
  turnsFromFrames,
  type KapFrame,
  type KapHarness,
  type KapInteractionResponse,
  type KapPendingInteraction,
  type KapPromptQueue,
  type KapSession,
  type KapTurn,
} from '@moonshot-ai/testkit/kap';
import { createFakeModel, fakeModelConfig, type FakeModel } from '@moonshot-ai/testkit/model';
import { vi } from 'vitest';

export type EntryName = 'http' | 'in-process';

export interface EntryFailure {
  readonly code: number | undefined;
  readonly message: string;
  readonly details?: unknown;
}

export interface EntryWatch {
  frames(): readonly KapFrame[];
  turns(): KapTurn[];
}

export interface PromptOptions {
  readonly permissionMode?: 'manual' | 'auto' | 'yolo';
}

export type SkillListing = 'entries' | 'files' | 'file' | 'workspace' | 'session';
export type McpEntryAction = 'list' | 'read' | 'parse' | 'save' | 'set-enabled' | 'delete';
export type McpServerAction = 'list' | 'get' | 'add' | 'update' | 'remove';
export type PluginAction = 'list' | 'marketplace' | 'info' | 'preview' | 'install' | 'reload' | 'run';

export interface KapEntry {
  readonly name: EntryName;
  readonly model: FakeModel;
  readonly home: TestHome;
  createSession(body: Readonly<Record<string, unknown>>): Promise<KapSession>;
  session(sessionId: string): Promise<KapSession>;
  submit(sessionId: string, promptId: string, text: string, options?: PromptOptions): Promise<unknown>;
  prompts(sessionId: string): Promise<KapPromptQueue>;
  steer(sessionId: string, promptIds: readonly string[]): Promise<unknown>;
  abort(sessionId: string, promptId: string): Promise<unknown>;
  cancel(sessionId: string): Promise<unknown>;
  interactions(sessionId: string): Promise<readonly KapPendingInteraction[]>;
  respond(sessionId: string, interactionId: string, response: KapInteractionResponse): Promise<unknown>;
  watch(sessionId: string): Promise<EntryWatch>;
  list(query?: Readonly<Record<string, string>>): Promise<unknown>;
  rename(sessionId: string, title: string): Promise<unknown>;
  fork(sessionId: string, title: string): Promise<KapSession>;
  archive(sessionId: string): Promise<unknown>;
  restoreAll(sessionIds: readonly string[]): Promise<unknown>;
  wait(sessionId: string): Promise<unknown>;
  undo(sessionId: string, turnId: string): Promise<unknown>;
  warnings(sessionId: string): Promise<unknown>;
  remove(sessionId: string): Promise<unknown>;
  workspaces(): Promise<unknown>;
  createWorkspace(body: Readonly<Record<string, unknown>>): Promise<unknown>;
  updateWorkspace(workspaceId: string, body: Readonly<Record<string, unknown>>): Promise<unknown>;
  removeWorkspace(workspaceId: string): Promise<unknown>;
  workspaceTrust(workspaceId: string, change?: 'trust' | 'untrust'): Promise<unknown>;
  workspaceBranches(workspaceId: string): Promise<unknown>;
  contextSummary(sessionId: string): Promise<unknown>;
  contextItems(sessionId: string, query?: Readonly<Record<string, string>>): Promise<unknown>;
  contextItem(sessionId: string, itemId: string): Promise<unknown>;
  fileChanges(sessionId: string, turnNumber: number): Promise<unknown>;
  sessionFs(sessionId: string, action: string, body?: Readonly<Record<string, unknown>>): Promise<unknown>;
  workspaceFiles(kind: 'list' | 'search' | 'suggest', workspace: string, request?: Readonly<Record<string, unknown>>): Promise<unknown>;
  suggestInRoots(roots: readonly string[], query: string): Promise<unknown>;
  config(): Promise<unknown>;
  updateConfig(patch: Readonly<Record<string, unknown>>): Promise<unknown>;
  providers(): Promise<unknown>;
  models(): Promise<unknown>;
  createProvider(body: Readonly<Record<string, unknown>>): Promise<unknown>;
  provider(providerId: string): Promise<unknown>;
  replaceProvider(providerId: string, body: Readonly<Record<string, unknown>>): Promise<unknown>;
  removeProvider(providerId: string): Promise<void>;
  setDefaultModel(tail: string): Promise<unknown>;
  authSummary(): Promise<unknown>;
  loginFlow(): Promise<unknown>;
  skills(kind: SkillListing, query?: Readonly<Record<string, string>>): Promise<unknown>;
  changeSkill(action: 'set-enabled' | 'delete', body: Readonly<Record<string, unknown>>): Promise<unknown>;
  activateSkill(sessionId: string, tail: string, body?: Readonly<Record<string, unknown>>): Promise<unknown>;
  mcpEntries(action: McpEntryAction, body?: Readonly<Record<string, unknown>>): Promise<unknown>;
  mcpServers(action: McpServerAction, name?: string, body?: Readonly<Record<string, unknown>>): Promise<unknown>;
  capabilities(target?: string, action?: 'run'): Promise<unknown>;
  tools(sessionId?: string): Promise<unknown>;
  plugins(action: PluginAction, target?: string, body?: unknown): Promise<unknown>;
  failure(error: unknown): EntryFailure | undefined;
}

export interface InProcessEntry extends KapEntry {
  close(): Promise<void>;
}

const PLUGIN_HOST = { serverVersion: '0.0.0', assetTokenFor: (pluginId: string) => `asset-token-${pluginId}` };

const BASE_CONFIG: KimiConfig = {
  promptPrediction: { enabled: false },
  extra: { model_catalog: { refresh_on_start: false, refresh_interval_ms: 0 } },
};

export function httpEntry(kap: KapHarness<RunningServer>, model: FakeModel): KapEntry {
  const path = (sessionId: string): string => `/api/v1/sessions/${encodeURIComponent(sessionId)}`;
  return {
    name: 'http',
    model,
    home: kap.home,
    createSession: (body) => kap.rest.post<KapSession>('/api/v1/sessions', body),
    session: (sessionId) => kap.session(sessionId),
    submit: (sessionId, promptId, text, options = {}) =>
      kap.rest.put(`${path(sessionId)}/prompts/${encodeURIComponent(promptId)}`, {
        content: [{ type: 'text', text }],
        permission_mode: options.permissionMode,
      }),
    prompts: (sessionId) => kap.prompts(sessionId),
    steer: (sessionId, promptIds) => kap.rest.post(`${path(sessionId)}/prompts:steer`, { prompt_ids: promptIds }),
    abort: (sessionId, promptId) => kap.rest.post(`${path(sessionId)}/prompts/${encodeURIComponent(promptId)}:abort`, {}),
    cancel: (sessionId) => kap.cancel(sessionId),
    interactions: (sessionId) => kap.interactions(sessionId),
    respond: (sessionId, interactionId, response) => kap.answer(sessionId, interactionId, response),
    watch: async (sessionId) => {
      const socket = await kap.connect();
      const from = socket.mark();
      await socket.subscribe(sessionId);
      return {
        frames: () =>
          socket.frames
            .slice(from)
            .filter((frame) => frame['session_id'] === sessionId && frame['agent_id'] === 'main' && CONVERSATION_FRAME_TYPES.has(frame.type)),
        turns: () => socket.turns(sessionId),
      };
    },
    list: (query) => kap.rest.get('/api/v1/sessions', query),
    rename: (sessionId, title) => kap.rest.post(`${path(sessionId)}/profile`, { title }),
    fork: (sessionId, title) => kap.rest.post<KapSession>(`${path(sessionId)}:fork`, { title }),
    archive: (sessionId) => kap.rest.post(`${path(sessionId)}:archive`, {}),
    restoreAll: (sessionIds) => kap.rest.post('/api/v1/sessions:restore', { ids: sessionIds }),
    wait: (sessionId) => kap.rest.post(`${path(sessionId)}:wait`, { timeout_ms: 0 }),
    undo: (sessionId, turnId) => kap.rest.post(`${path(sessionId)}:undo`, { turn_id: turnId }),
    warnings: (sessionId) => kap.rest.get(`${path(sessionId)}/warnings`),
    remove: (sessionId) => kap.rest.post(`${path(sessionId)}:delete`, {}),
    workspaces: () => kap.rest.get('/api/v1/workspaces'),
    createWorkspace: (body) => kap.rest.post('/api/v1/workspaces', body),
    updateWorkspace: (workspaceId, body) => kap.rest.patch(`/api/v1/workspaces/${workspaceId}`, body),
    removeWorkspace: (workspaceId) => kap.rest.delete(`/api/v1/workspaces/${workspaceId}`),
    workspaceTrust: (workspaceId, change) =>
      change === undefined
        ? kap.rest.get(`/api/v1/workspaces/${workspaceId}/trust`)
        : kap.rest.post(`/api/v1/workspaces/${workspaceId}/${change}`, {}),
    workspaceBranches: (workspaceId) => kap.rest.get(`/api/v1/workspaces/${workspaceId}/git/branches`),
    contextSummary: (sessionId) => kap.rest.get(`${path(sessionId)}/context/summary`),
    contextItems: (sessionId, query) => kap.rest.get(`${path(sessionId)}/context/items`, query),
    contextItem: (sessionId, itemId) => kap.rest.get(`${path(sessionId)}/context/items/${encodeURIComponent(itemId)}`),
    fileChanges: (sessionId, turnNumber) =>
      kap.rest.get(`${path(sessionId)}/file-history/changes`, { turn_number: String(turnNumber) }),
    sessionFs: (sessionId, action, body) => kap.rest.post(`${path(sessionId)}/fs:${action}`, body ?? {}),
    workspaceFiles: (kind, workspace, request) => kap.rest.post(`/api/v1/workspace/fs:${kind}`, { workspace, ...request }),
    suggestInRoots: (roots, query) => kap.rest.post('/api/v1/fs:suggest', { roots, query }),
    config: () => kap.rest.get('/api/v1/config'),
    updateConfig: (patch) => kap.rest.post('/api/v1/config', patch),
    providers: () => kap.rest.get('/api/v1/providers'),
    models: () => kap.rest.get('/api/v1/models'),
    createProvider: (body) => kap.rest.post('/api/v1/providers', body),
    provider: (providerId) => kap.rest.get(`/api/v1/providers/${providerId}`),
    replaceProvider: (providerId, body) => kap.rest.put(`/api/v1/providers/${providerId}`, body),
    removeProvider: async (providerId) => {
      const path = `/api/v1/providers/${providerId}`;
      const response = await kap.rest.raw(path, { method: 'DELETE' });
      if (response.status === 204) return;
      const refusal = (await response.json()) as { readonly code?: number };
      throw new KapEnvelopeError('DELETE', path, response.status, refusal.code, refusal);
    },
    setDefaultModel: (tail) => kap.rest.post(`/api/v1/models/${encodeURIComponent(tail)}`, {}),
    authSummary: () => kap.rest.get('/api/v1/auth'),
    loginFlow: () => kap.rest.get('/api/v1/oauth/login'),
    skills: (kind, query = {}) => {
      if (kind === 'workspace') return kap.rest.get(`/api/v1/workspaces/${query['id']}/skills`);
      if (kind === 'session') return kap.rest.get(`${path(query['id'] ?? '')}/skills`);
      return kap.rest.get(kind === 'entries' ? '/api/v1/skills' : `/api/v1/skills:${kind}`, query);
    },
    changeSkill: (action, body) => kap.rest.post(`/api/v1/skills:${action}`, body),
    activateSkill: (sessionId, tail, body = {}) => kap.rest.post(`${path(sessionId)}/skills/${encodeURIComponent(tail)}`, body),
    mcpEntries: (action, body = {}) =>
      action === 'list'
        ? kap.rest.get('/api/v1/mcp/entries', body as Readonly<Record<string, string>>)
        : kap.rest.post(`/api/v1/mcp/entries:${action}`, body),
    mcpServers: (action, name = '', body = {}) => {
      const one = `/api/v1/mcp/servers/${encodeURIComponent(name)}`;
      if (action === 'list') return kap.rest.get('/api/v1/mcp/servers');
      if (action === 'add') return kap.rest.post('/api/v1/mcp/servers', body);
      if (action === 'update') return kap.rest.put(one, body);
      return action === 'get' ? kap.rest.get(one) : kap.rest.delete(one);
    },
    capabilities: (target, action) => {
      if (target === undefined) return kap.rest.get('/api/v1/capabilities');
      const one = `/api/v1/capabilities/${encodeURIComponent(target)}`;
      return action === 'run' ? kap.rest.post(one, {}) : kap.rest.get(one);
    },
    tools: (sessionId) => kap.rest.get('/api/v1/tools', sessionId === undefined ? undefined : { session_id: sessionId }),
    plugins: (action, target = '', body = {}) => {
      const one = `/api/v1/plugins/${encodeURIComponent(target)}`;
      if (action === 'list') return kap.rest.get('/api/v1/plugins');
      if (action === 'marketplace') return kap.rest.get('/api/v1/plugins/marketplace');
      if (action === 'info') return kap.rest.get(one);
      if (action === 'preview') return kap.rest.post('/api/v1/plugins/preview', body);
      if (action === 'install') return kap.rest.post('/api/v1/plugins', body);
      return action === 'reload' ? kap.rest.post('/api/v1/plugins:reload', {}) : kap.rest.post(one, body);
    },
    failure: (error) => {
      if (!(error instanceof KapEnvelopeError)) return undefined;
      const body = error.body as { readonly msg?: unknown; readonly details?: unknown } | null;
      return { code: error.code, message: typeof body?.msg === 'string' ? body.msg : '', details: body?.details ?? undefined };
    },
  };
}

export async function startInProcessEntry(config: KimiConfig, env: Readonly<Record<string, string>> = {}): Promise<InProcessEntry> {
  const home = await createTestHome('testkit-harness');
  const model = createFakeModel();
  try {
    await model.listen();
    await writeKimiConfig(home.dataDir, [BASE_CONFIG, fakeModelConfig(model), config].reduce((merged, next) => mergeKimiConfig(merged, next)));
    const entry = await openInProcessEntry(home, model, env);
    return {
      ...entry,
      close: async () => {
        try {
          await entry.close();
        } finally {
          await model.close();
          await home.remove();
        }
      },
    };
  } catch (error) {
    await model.close();
    await home.remove();
    throw error;
  }
}

export async function openInProcessEntry(
  home: TestHome,
  model: FakeModel,
  env: Readonly<Record<string, string>> = {},
): Promise<InProcessEntry> {
  const harness = await createHarness({
    homeDir: home.dataDir,
    osHomeDir: home.home,
    cwd: home.workspace,
    env: testEnv({ set: { HOME: home.home, ...env } }),
    clientIdentity: TESTKIT_HOST_IDENTITY,
    args: { uiCapabilities: [NOTIFY_USER_UI_CAPABILITY], surface: 'web', experimentalProfile: 'cli' },
  });
  const { context } = harness;
  return {
    name: 'in-process',
    model,
    home,
    createSession: async (body) => (await createSession(context, body)) as unknown as KapSession,
    session: async (sessionId) => (await getSession(context, { session_id: sessionId })) as unknown as KapSession,
    submit: (sessionId, promptId, text, options = {}) =>
      submitPrompt(
        context,
        { session_id: sessionId, prompt_id: promptId },
        { content: [{ type: 'text', text }], permission_mode: options.permissionMode },
      ),
    prompts: async (sessionId) => (await listPrompts(context, { session_id: sessionId })) as unknown as KapPromptQueue,
    steer: (sessionId, promptIds) => steerPrompts(context, { session_id: sessionId }, { prompt_ids: [...promptIds] }),
    abort: (sessionId, promptId) => abortPrompt(context, { session_id: sessionId, prompt_id: promptId }),
    cancel: (sessionId) => cancelSession(context, { session_id: sessionId }, {}),
    interactions: async (sessionId) =>
      (await listSessionInteractions(context, { session_id: sessionId })).items as unknown as readonly KapPendingInteraction[],
    respond: (sessionId, interactionId, response) =>
      respondToInteraction(context, { session_id: sessionId, interaction_id: interactionId }, response as never),
    watch: async (sessionId) => {
      const frames: KapFrame[] = [];
      await harness.subscribe({ session_id: sessionId }, (message) => frames.push(structuredClone(message) as unknown as KapFrame));
      return { frames: () => [...frames], turns: () => turnsFromFrames(frames) };
    },
    list: (query) => listSessions(context, query ?? {}),
    rename: (sessionId, title) => updateSessionProfile(context, { session_id: sessionId }, { title }),
    fork: async (sessionId, title) => (await forkSession(context, { session_id: sessionId }, { title })) as unknown as KapSession,
    archive: (sessionId) => archiveSession(context, { session_id: sessionId }),
    restoreAll: (sessionIds) => restoreSessions(context, { ids: [...sessionIds] }),
    wait: (sessionId) => waitForSession(context, { session_id: sessionId }, { timeout_ms: 0 }),
    undo: (sessionId, turnId) => undoSession(context, { session_id: sessionId }, { turn_id: turnId }),
    warnings: (sessionId) => listSessionWarnings(context, { session_id: sessionId }),
    remove: (sessionId) => deleteSession(context, { session_id: sessionId }, {}),
    workspaces: () => listWorkspaces(context),
    createWorkspace: (body) => createWorkspace(context, body as never),
    updateWorkspace: (workspaceId, body) => updateWorkspace(context, { workspace_id: workspaceId }, body as never),
    removeWorkspace: (workspaceId) => deleteWorkspace(context, { workspace_id: workspaceId }),
    workspaceTrust: (workspaceId, change) =>
      (change === undefined ? getWorkspaceTrust : change === 'trust' ? trustWorkspace : untrustWorkspace)(context, {
        workspace_id: workspaceId,
      }),
    workspaceBranches: (workspaceId) => listWorkspaceGitBranches(context, { workspace_id: workspaceId }),
    contextSummary: (sessionId) => getContextSummary(context, { session_id: sessionId }),
    contextItems: (sessionId, query) => listContextOutline(context, { session_id: sessionId }, query),
    contextItem: (sessionId, itemId) => getContextItem(context, { session_id: sessionId, item_id: itemId }),
    fileChanges: (sessionId, turnNumber) =>
      listTurnFileChanges(context, { session_id: sessionId }, { turn_number: turnNumber }),
    sessionFs: async (sessionId, action, body) =>
      (await runSessionFsAction(context, { session_id: sessionId, tail: `fs:${action}` }, body)).data,
    workspaceFiles: (kind, workspace, request) =>
      (kind === 'list' ? listWorkspaceFiles : kind === 'search' ? searchWorkspaceFiles : suggestWorkspaceFiles)(context, {
        workspace,
        ...request,
      } as never),
    suggestInRoots: (roots, query) => suggestFilesInRoots(context, { roots, query }),
    config: () => getConfig(context),
    updateConfig: (patch) => updateConfig(context, patch as never),
    providers: () => listProviders(context),
    models: () => listModels(context),
    createProvider: (body) => createProvider(context, body as never),
    provider: (providerId) => getProvider(context, { provider_id: providerId }),
    replaceProvider: (providerId, body) => replaceProvider(context, { provider_id: providerId }, body as never),
    removeProvider: (providerId) => deleteProvider(context, { provider_id: providerId }),
    setDefaultModel: (tail) => setDefaultModel(context, { tail }),
    authSummary: () => getAuthSummary(context),
    loginFlow: async () => getOAuthLoginFlow(context, {}),
    skills: (kind, query = {}) => {
      if (kind === 'workspace') return listWorkspaceSkills(context, { workspace_id: query['id'] ?? '' });
      if (kind === 'session') return listSessionSkills(context, { session_id: query['id'] ?? '' });
      if (kind === 'entries') return listSkillEntries(context, query as never);
      return kind === 'files' ? listSkillFiles(context, query as never) : readSkillFile(context, query as never);
    },
    changeSkill: (action, body) =>
      action === 'delete' ? deleteSkillEntry(context, body as never) : setSkillEnabled(context, body as never),
    activateSkill: (sessionId, tail, body = {}) => activateSkill(context, { session_id: sessionId, tail }, body as never),
    mcpEntries: (action, body = {}) => {
      if (action === 'list') return listMcpEntries(context, body as never);
      if (action === 'read') return readMcpEntry(context, body as never);
      if (action === 'parse') return parseMcpEntries(context, body as never);
      if (action === 'save') return saveMcpEntries(context, body as never);
      return action === 'delete' ? deleteMcpEntry(context, body as never) : setMcpEntryEnabled(context, body as never);
    },
    mcpServers: (action, name = '', body = {}) => {
      if (action === 'list') return listMcpServers(context);
      if (action === 'add') return addMcpServer(context, body as never);
      if (action === 'update') return updateMcpServer(context, { name }, body as never);
      return action === 'get' ? getMcpServer(context, { name }) : removeMcpServer(context, { name });
    },
    capabilities: (target, action) => {
      if (target === undefined) return listCapabilities(context);
      return action === 'run' ? runCapabilityAction(context, { tail: target }, {}) : getCapability(context, { capability_id: target });
    },
    tools: (sessionId) => listTools(context, sessionId === undefined ? {} : { session_id: sessionId }),
    plugins: (action, target = '', body = {}) => {
      if (action === 'list') return listPlugins(context, {}, PLUGIN_HOST);
      if (action === 'marketplace') return listPluginMarketplace(context);
      if (action === 'info') return getPluginInfo(context, { tail: target }, {}, PLUGIN_HOST);
      if (action === 'preview') return previewPlugin(context, body);
      if (action === 'install') return installPlugin(context, body, PLUGIN_HOST);
      return action === 'reload' ? reloadPlugins(context) : runPluginAction(context, { tail: target }, body);
    },
    failure: (error) => (isKapError(error) ? { code: error.code, message: error.message, details: error.details ?? undefined } : undefined),
    close: () => harness.close(),
  };
}

export function waitIdle(entry: KapEntry, sessionId: string, timeoutMs: number = TIMEOUTS.request): Promise<KapSession> {
  return vi.waitFor(
    async () => {
      const [session, queue] = await Promise.all([entry.session(sessionId), entry.prompts(sessionId)]);
      const idle = session.activity === 'idle' && session.pending_interaction === 'none' && queue.active === null && queue.queued.length === 0;
      if (!idle) throw new WaitTimeoutError(`Session ${sessionId} is not idle on the ${entry.name} entry (last state: ${JSON.stringify(session)})`);
      return session;
    },
    { timeout: timeoutMs, interval: 25 },
  );
}

export function waitForInteraction(entry: KapEntry, sessionId: string, timeoutMs: number = TIMEOUTS.request): Promise<KapPendingInteraction> {
  return vi.waitFor(
    async () => {
      const [first] = await entry.interactions(sessionId);
      if (first === undefined) throw new WaitTimeoutError(`Session ${sessionId} has no pending interaction on the ${entry.name} entry`);
      return first;
    },
    { timeout: timeoutMs, interval: 25 },
  );
}
