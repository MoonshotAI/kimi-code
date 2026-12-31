import { ref } from 'vue';
import { vi } from 'vitest';
import type {
  AppPluginSummary,
  AppPluginUiManifest,
  AppPluginUiPermissions,
  AppSession,
  KimiEventConnection,
  KimiWebApi,
  PluginWsBridgeHandlers,
} from '../../../src/renderer/core/api';
import { PLUGIN_BRIDGE_JS } from '../../../../../packages/kap-server/src/services/plugins/pluginBridgeRuntime';
import { initClientApi } from '../../../src/renderer/client/client/api';
import { __resetPluginsForTests, usePlugins } from '../../../src/renderer/client/composables/plugins/usePlugins';
import {
  __resetUiPluginHostForTests,
  ensurePluginSandboxBooted,
  registerHostIframeWindow,
  startUiPluginHost,
  useUiPlugins,
} from '../../../src/renderer/client/plugins';
import { agentStatesStore } from '../../../src/renderer/client/stores/agentStates';
import { approvalsStore } from '../../../src/renderer/client/stores/approvals';
import { connectionStore, setEventConn } from '../../../src/renderer/client/stores/connection';
import { filesStore } from '../../../src/renderer/client/stores/files';
import { goalStore } from '../../../src/renderer/client/stores/goal';
import { modeStore } from '../../../src/renderer/client/stores/mode';
import { modelsStore } from '../../../src/renderer/client/stores/models';
import { permissionsStore } from '../../../src/renderer/client/stores/permissions';
import { promptStore } from '../../../src/renderer/client/stores/prompt';
import { sessionInfoStore } from '../../../src/renderer/client/stores/sessionInfo';
import { sessionShellStore } from '../../../src/renderer/client/stores/sessionShell';
import { sessionsStore } from '../../../src/renderer/client/stores/sessions';
import { workspacesStore } from '../../../src/renderer/client/stores/workspaces';
import { createFakeKimiWebApi } from '../../../src/renderer/client/testing/fakeKimiWebApi';

export type PluginContext = Record<string, any>;

export interface ViewRoot {
  innerHTML: string;
  replaceChildren: () => void;
}

interface BridgeModule {
  createKimiBridge: (port: MessagePort, env: Record<string, unknown>, root?: ViewRoot) => PluginContext;
  createPluginFetch: (
    ctx: PluginContext,
    origFetch?: ((input: unknown, init?: Record<string, unknown>) => Promise<Response>) | null,
  ) => (input: unknown, init?: Record<string, unknown>) => Promise<Response>;
}

let bridgeModule: Promise<BridgeModule> | undefined;

export function loadPluginBridge(): Promise<BridgeModule> {
  bridgeModule ??= import(
    `data:text/javascript;base64,${Buffer.from(PLUGIN_BRIDGE_JS, 'utf8').toString('base64')}`
  ) as Promise<BridgeModule>;
  return bridgeModule;
}

export function viewRoot(): ViewRoot {
  const root: ViewRoot = {
    innerHTML: '',
    replaceChildren: () => {
      root.innerHTML = '';
    },
  };
  return root;
}

export type PluginConnection = {
  [K in keyof Required<KimiEventConnection>]: ReturnType<typeof vi.fn> & Required<KimiEventConnection>[K];
} & { bridge: PluginWsBridgeHandlers | null };

export function pluginConnection(): PluginConnection {
  const accepted = async () => ({ code: 0 });
  const connection = {
    bridge: null as PluginWsBridgeHandlers | null,
    subscribeConversation: vi.fn(),
    unsubscribeConversation: vi.fn(),
    setDebugContext: vi.fn(),
    watchTaskOutput: vi.fn(),
    unwatchTaskOutput: vi.fn(),
    stopTask: vi.fn(accepted),
    backgroundTask: vi.fn(accepted),
    registerPluginTool: vi.fn(accepted),
    unregisterPluginTool: vi.fn(accepted),
    sendPluginToolResult: vi.fn(),
    registerPluginHook: vi.fn(accepted),
    unregisterPluginHook: vi.fn(accepted),
    sendPluginHookResult: vi.fn(),
    setPluginBridgeHandlers: vi.fn((handlers: PluginWsBridgeHandlers | null) => {
      connection.bridge = handlers;
    }),
    health: vi.fn(() => ({ connected: true, open: true, stale: false })),
    reconnect: vi.fn(),
    close: vi.fn(),
  };
  return connection as unknown as PluginConnection;
}

export function sessionRow(id: string, over: Partial<AppSession> = {}): AppSession {
  return {
    id,
    title: `Title of ${id}`,
    cwd: '/work/alpha',
    workspaceId: 'ws-alpha',
    busy: false,
    mainTurnActive: false,
    archived: false,
    createdAt: '2026-12-01T00:00:00.000Z',
    updatedAt: '2026-12-01T00:00:00.000Z',
    model: 'model-a',
    messageCount: 1,
    usage: {
      inputTokens: 0,
      outputTokens: 0,
      cacheReadTokens: 0,
      cacheCreationTokens: 0,
      totalCostUsd: 0,
      contextTokens: 1200,
      contextLimit: 64000,
      turnCount: 1,
    },
    ...over,
  };
}

export function pluginSummary(id: string, over: Partial<AppPluginSummary> = {}): AppPluginSummary {
  const permissions = over.ui?.permissions ?? {};
  return {
    id,
    displayName: `Name of ${id}`,
    version: '1.0.0',
    enabled: true,
    state: 'ok',
    skillCount: 0,
    mcpServerCount: 0,
    enabledMcpServerCount: 0,
    hookCount: 0,
    commandCount: 0,
    hasErrors: false,
    source: 'zip-url',
    origin: 'custom',
    installedAt: '2026-12-01T00:00:00.000Z',
    trustLevel: 'sandbox',
    engineCompatible: true,
    assetToken: `asset-${id}`,
    uiGovernance: {
      pluginId: id,
      trustLevel: 'sandbox',
      localProcessTrusted: false,
      declaredPermissions: permissions,
      grantedPermissions: permissions,
      pendingPermissions: {},
      hasPendingPermissions: false,
      disabledCapabilities: [],
      effectivePermissions: permissions,
      scopeMode: 'all',
      enabledWorkspaceIds: [],
      settingsSchema: [],
      settings: {},
      secretSetKeys: [],
      dataDirBytes: 0,
    },
    ...over,
    ui: { apiVersion: 1, main: './dist/index.js', entryPath: 'dist/index.js', ...over.ui },
  };
}

export const installedPlugins: AppPluginSummary[] = [];
export const uiPluginsOn = ref(true);
export const serverPluginsOn = ref(true);

export function resetPluginBench(scripted: Partial<KimiWebApi> = {}): PluginConnection {
  __resetUiPluginHostForTests();
  __resetPluginsForTests();
  installedPlugins.length = 0;
  Object.assign(usePlugins().state, { installed: [], loaded: false });
  uiPluginsOn.value = true;
  serverPluginsOn.value = true;
  initClientApi(
    createFakeKimiWebApi({
      listPluginsState: async () => ({
        plugins: [...installedPlugins],
        uiPluginsEnabled: uiPluginsOn.value && serverPluginsOn.value,
        hostVersion: '1.5.0',
      }),
      ...scripted,
    }),
  );
  const connection = pluginConnection();
  setEventConn(connection);
  connectionStore().markConnected();
  agentStatesStore().resetAgentStates();
  goalStore().resetGoals();
  modeStore().resetMode();
  permissionsStore().$reset();
  promptStore().optimisticMessagesBySession = {};
  modelsStore().models = [];
  workspacesStore().workspaces = [
    { id: 'ws-alpha', name: 'Alpha', root: '/work/alpha', kind: 'managed', additionalDirs: [], sessionCount: 2 },
    { id: 'ws-beta', name: 'Beta', root: '/work/beta', kind: 'managed', additionalDirs: [], sessionCount: 1 },
  ];
  workspacesStore().storedActiveWorkspaceId = 'ws-alpha';
  for (const id of ['here', 'other', 'away']) {
    filesStore().clearSessionGitStatus(id);
    sessionInfoStore().$resetSession(id);
    approvalsStore().$resetSession(id);
  }
  sessionsStore().sessions = [sessionRow('here'), sessionRow('other')];
  sessionsStore().activeSessionId = 'here';
  sessionShellStore().mainView = 'chat';
  startUiPluginHost({ enabled: () => uiPluginsOn.value });
  return connection;
}

export const eventually = <T>(check: () => T | Promise<T>): Promise<T> =>
  vi.waitFor(check, { interval: 2, timeout: 3000 });

const openPorts: MessagePort[] = [];

export function closePluginBench(): void {
  for (const port of openPorts.splice(0)) port.close();
  __resetUiPluginHostForTests();
  __resetPluginsForTests();
  setEventConn(null);
}

export interface ConnectedPlugin {
  ctx: PluginContext;
  root: ViewRoot;
  post: (message: unknown) => void;
  request: (method: string, params?: unknown) => Promise<unknown>;
}

export interface ConnectPluginInput {
  id: string;
  permissions?: AppPluginUiPermissions;
  manifest?: AppPluginUiManifest;
  summary?: Partial<AppPluginSummary>;
  root?: ViewRoot;
}

export async function installPlugin(input: ConnectPluginInput): Promise<AppPluginSummary> {
  const summary = pluginSummary(input.id, {
    ...input.summary,
    ui: { ...input.manifest, permissions: input.permissions ?? {} },
  });
  installedPlugins.push(summary);
  await usePlugins().refreshInstalledOnly();
  return summary;
}

export async function connectPlugin(input: ConnectPluginInput): Promise<LoadedPlugin> {
  await installPlugin(input);
  void ensurePluginSandboxBooted(input.id);
  const plugin = await loadPluginFrame(input.id, input.root);
  plugin.post({ type: 'kimi.plugin.activated', pluginId: input.id });
  await plugin.ctx.permissions.contains({});
  return plugin;
}

async function runPlugin(id: string, port: MessagePort, env: Record<string, unknown>, root: ViewRoot): Promise<ConnectedPlugin> {
  const { createKimiBridge } = await loadPluginBridge();
  const ctx = createKimiBridge(port, env, root);
  let seq = 0;
  const post = (message: unknown) => {
    port.postMessage(message);
  };
  return {
    ctx,
    root,
    post,
    request: (method, params) =>
      new Promise((resolve, reject) => {
        seq += 1;
        const requestId = `raw-${id}-${seq}`;
        const onMessage = (event: MessageEvent) => {
          const reply = event.data as {
            type?: string;
            id?: string;
            ok?: boolean;
            result?: unknown;
            error?: { message: string; code?: string };
          };
          if (reply.type !== 'rpc.response' || reply.id !== requestId) return;
          port.removeEventListener('message', onMessage);
          if (reply.ok === true) resolve(reply.result);
          else reject(Object.assign(new Error(reply.error?.message), { code: reply.error?.code }));
        };
        port.addEventListener('message', onMessage);
        post({ type: 'rpc.request', id: requestId, method, params });
      }),
  };
}

export interface FrameWindow {
  received: Array<{ data: Record<string, unknown>; port: MessagePort | undefined }>;
  say: (data: Record<string, unknown>) => void;
  window: Window;
}

export function frameWindow(): FrameWindow {
  const received: FrameWindow['received'] = [];
  const frame = {
    postMessage: (data: Record<string, unknown>, _origin: string, ports?: MessagePort[]) => {
      if (ports?.[0] !== undefined) openPorts.push(ports[0]);
      received.push({ data, port: ports?.[0] });
    },
  } as unknown as Window;
  return {
    received,
    window: frame,
    say: (data) => {
      window.dispatchEvent(Object.assign(new Event('message'), { data, source: frame }));
    },
  };
}

export interface LoadedPlugin extends ConnectedPlugin {
  frame: FrameWindow;
  src: string;
}

export async function loadPluginFrame(id: string, root: ViewRoot = viewRoot()): Promise<LoadedPlugin> {
  const src = await eventually(() => {
    const found = useUiPlugins().hostFrames.value.find((candidate) => candidate.pluginId === id);
    if (found === undefined) throw new Error(`No frame for ${id}`);
    return found.src;
  });
  const frame = frameWindow();
  registerHostIframeWindow(id, frame.window);
  frame.say({ type: 'kimi.plugin.ready', pluginId: id, nonce: new URL(src).searchParams.get('nonce') });
  const [init] = frame.received;
  if (init?.port === undefined) throw new Error(`The host did not accept the frame of ${id}`);
  return { ...(await runPlugin(id, init.port, init.data, root)), frame, src };
}

export async function loadAuxiliaryFrame(
  id: string,
  src: string,
  readyPayload: Record<string, unknown>,
  root: ViewRoot = viewRoot(),
): Promise<LoadedPlugin> {
  const frame = frameWindow();
  frame.say({ ...readyPayload, pluginId: id, nonce: new URL(src).searchParams.get('nonce') });
  const [init] = frame.received;
  if (init?.port === undefined) throw new Error(`The host did not accept auxiliary frame of ${id}`);
  return { ...(await runPlugin(id, init.port, init.data, root)), frame, src };
}

export function diagnosticsOf(pluginId: string): Array<{ kind: string; method?: string; message: string }> {
  return (useUiPlugins().pluginDiagnostics[pluginId] ?? []).map(({ kind, method, message }) => ({
    kind,
    message,
    ...(method !== undefined ? { method } : {}),
  }));
}
