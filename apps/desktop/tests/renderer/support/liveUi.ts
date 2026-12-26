import { applyUiPreferenceOp } from '@moonshot-ai/kimi-code-product/ui-preferences';
import { afterAll, afterEach, beforeAll, beforeEach, vi } from 'vitest';
import { createApp, h, nextTick, type App, type Component } from 'vue';

import '../../../src/renderer/uiPreferencesBoot';
import { UI_PREFERENCE_KEYS } from '../../../src/renderer/core/lib';
import { initClientApi, resetClientApi, resetKimiClientDeps, setKimiClientDeps, startKimiClient } from '../../../src/renderer/client/client';
import { useSessionNavigation, useSessionSelection, useWorkspaceBoot } from '../../../src/renderer/client/composables';
import { ModelDisplayKey, SubagentEffortKey } from '../../../src/renderer/client/contracts';
import { workspacesStore } from '../../../src/renderer/client/stores';
import { panelApiKey } from '../../../src/renderer/client/panel';
import { appSession, appWorkspace, createFakeKimiWebApi } from '../../../src/renderer/client/testing';
import type { AppSession, AppWorkspace, HostRoutingControls, KimiEventConnection, KimiEventHandlers, KimiWebApi } from '../../../src/renderer/core/api';
import { createKimiI18n } from '../../../src/renderer/i18n';
import { IconResolverKey } from '../../../src/renderer/ui';
import { within } from '../features/helpers/dom';

export type Screen = ReturnType<typeof within>;

export interface ServerRequest {
  readonly method: string;
  readonly args: readonly unknown[];
}

export interface MountedUi {
  readonly host: HTMLElement;
  readonly screen: Screen;
  unmount(): void;
}

export interface LiveUi {
  readonly server: KimiEventHandlers;
  readonly requests: readonly ServerRequest[];
  sent(method: string): readonly (readonly unknown[])[];
  openSession(sessionId: string): Promise<void>;
  openNewChat(workspaceId?: string): Promise<void>;
  addProject(workspace: AppWorkspace): Promise<void>;
  removeProject(workspaceId: string): Promise<void>;
  changeSession(sessionId: string, change: Partial<AppSession>): Promise<void>;
  useLocale(locale: 'en' | 'zh'): void;
  mount(root: Component | (() => unknown), props?: Record<string, unknown>): Promise<MountedUi>;
}

export interface LiveUiOptions {
  readonly workspaces?: readonly AppWorkspace[];
  readonly sessions?: readonly Partial<AppSession>[];
  readonly locale?: 'en' | 'zh';
  readonly server?: Partial<KimiWebApi & HostRoutingControls>;
  readonly connection?: Partial<KimiEventConnection>;
}

const WORKSPACE = 'workspace-1';
const ROOT = '/workspace';
const MODEL = { id: 'kimi-k3', model: 'kimi-k3', provider: 'managed:kimi-code', maxContextSize: 200_000 };

export function installBrowserGaps(): void {
  vi.stubGlobal('ResizeObserver', class { observe() {} disconnect() {} unobserve() {} });
  vi.stubGlobal('matchMedia', (query: string) => ({
    matches: false, media: query, addEventListener() {}, removeEventListener() {}, addListener() {}, removeListener() {},
  }));
  if (typeof document.elementFromPoint !== 'function') document.elementFromPoint = () => null;
  const caret = (): DOMRect => new DOMRect(0, 0, 10, 20);
  Object.defineProperty(Range.prototype, 'getClientRects', { configurable: true, writable: true, value: () => [caret()] });
  Object.defineProperty(Range.prototype, 'getBoundingClientRect', { configurable: true, writable: true, value: caret });
  window.scrollBy = () => {};
  HTMLElement.prototype.scrollIntoView = () => {};
  const measure = { font: '', measureText: (text: string) => ({ width: text.length * 8 }) };
  vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockImplementation(() => measure as never);
}

export async function settle(): Promise<void> {
  for (let round = 0; round < 5; round += 1) {
    await Promise.resolve();
    await nextTick();
  }
}

export function useLiveUi(options: LiveUiOptions = {}): LiveUi {
  const i18n = createKimiI18n({ locale: options.locale ?? 'en' });
  const workspaces = [...(options.workspaces ?? [appWorkspace(WORKSPACE, { root: ROOT })])];
  const rows = (options.sessions ?? []).map((row, index) => appSession({
    id: `session-${index + 1}`, title: `Session ${index + 1}`, workspaceId: workspaces[0]?.id ?? WORKSPACE, cwd: workspaces[0]?.root ?? ROOT, model: MODEL.id, ...row,
  }));
  const sessionsOf = (workspaceId: string): AppSession[] => rows.filter(row => row.workspaceId === workspaceId);
  const preferences = { revision: 1, values: { [UI_PREFERENCE_KEYS.onboardingCompleted]: true } as Record<string, unknown> };
  const requests: ServerRequest[] = [];
  const mounted: App[] = [];
  let server: KimiEventHandlers | undefined;
  let stop = (): void => {};

  const recorded = <T extends object>(target: T, prefix = ''): T => new Proxy(target, {
    get: (inner, key, receiver): unknown => {
      const value: unknown = Reflect.get(inner, key, receiver);
      if (typeof value !== 'function' || typeof key !== 'string') return value;
      return (...args: unknown[]): unknown => {
        requests.push({ method: `${prefix}${key}`, args });
        return (value as (...input: unknown[]) => unknown).apply(inner, args);
      };
    },
  });

  const connection: KimiEventConnection = {
    subscribeConversation: () => {},
    unsubscribeConversation: () => {},
    setDebugContext: () => {},
    watchTaskOutput: () => {},
    unwatchTaskOutput: () => {},
    stopTask: async () => ({ code: 0 }),
    backgroundTask: async () => ({ code: 0 }),
    health: () => ({ connected: true, open: true, stale: false }),
    reconnect: () => {},
    close: () => {},
    ...options.connection,
  };

  beforeAll(async () => {
    vi.stubGlobal('WebSocket', vi.fn());
    setKimiClientDeps({ t: (key, params) => i18n.global.t(key, params ?? {}) });
    initClientApi(recorded(createFakeKimiWebApi({
      getAuth: async () => ({ modelsReady: true, providersCount: 1, managedProvider: null }),
      listModels: async () => [MODEL],
      listProviders: async () => [],
      getConfig: async () => ({ providers: {}, defaultModel: MODEL.id }),
      getUserInfo: async () => ({ kind: 'error', message: 'offline' }),
      getUiPreferences: async () => ({ revision: preferences.revision, values: { ...preferences.values } }),
      patchUiPreferences: async (ops) => {
        const changed: Record<string, unknown> = {};
        for (const op of ops) {
          const result = applyUiPreferenceOp(preferences.values[op.key], op);
          if (!result.ok) continue;
          preferences.values[op.key] = result.value;
          changed[op.key] = result.value ?? null;
        }
        preferences.revision += 1;
        return { revision: preferences.revision, changed };
      },
      listManagedWorkspaces: async () => ({ kind: 'ok', workspaces: [] }),
      listWorkspaces: async () => workspaces.map(workspace => ({ ...workspace, sessionCount: sessionsOf(workspace.id).length })),
      listSessionGroups: async () => ({
        groups: workspaces.map(workspace => ({ workspaceId: workspace.id, sessions: sessionsOf(workspace.id), total: sessionsOf(workspace.id).length })),
        hasMore: false, nextPageToken: null, total: rows.length,
      }),
      getSession: async (id: string) => {
        const row = rows.find(candidate => candidate.id === id);
        if (row === undefined) throw new Error(`the scripted server has no session ${id}`);
        return row;
      },
      updateSession: async (id: string) => ({ session: rows.find(candidate => candidate.id === id)! }),
      sessionWorktreeAction: async (id: string) => rows.find(candidate => candidate.id === id)!,
      connectEvents: (handlers) => {
        server = handlers;
        return recorded(connection, 'events.');
      },
      ...options.server,
    })));
    stop = startKimiClient();
    await useWorkspaceBoot().load();
    if (server === undefined) throw new Error('the client did not open its event connection');
    server.onConnectionChange(true);
    await settle();
  });

  beforeEach(() => {
    installBrowserGaps();
    requests.length = 0;
  });

  afterEach(() => {
    for (const app of mounted.splice(0)) app.unmount();
    document.body.replaceChildren();
    i18n.global.locale.value = options.locale ?? 'en';
  });

  afterAll(() => {
    stop();
    resetClientApi();
    resetKimiClientDeps();
  });

  const live = (): KimiEventHandlers => {
    if (server === undefined) throw new Error('the live UI is only available inside a test');
    return server;
  };

  return {
    get server(): KimiEventHandlers {
      return live();
    },
    requests,
    sent: method => requests.filter(request => request.method === method).map(request => request.args),
    openSession: async (sessionId) => {
      await useSessionSelection().selectSession(sessionId);
      await settle();
    },
    openNewChat: async (workspaceId) => {
      if (workspaceId !== undefined) workspacesStore().selectWorkspace(workspaceId);
      useSessionNavigation().openDraft('newChat');
      await settle();
    },
    addProject: async (workspace) => {
      if (workspaces.some(candidate => candidate.id === workspace.id)) return;
      workspaces.push(workspace);
      live().onEvent({ type: 'workspaceCreated', workspace }, { sessionId: '' });
      await settle();
    },
    removeProject: async (workspaceId) => {
      const index = workspaces.findIndex(candidate => candidate.id === workspaceId);
      if (index < 0) return;
      const [removed] = workspaces.splice(index, 1);
      live().onEvent({ type: 'workspaceDeleted', workspaceId, root: removed!.root }, { sessionId: '' });
      await settle();
    },
    changeSession: async (sessionId, change) => {
      const index = rows.findIndex(candidate => candidate.id === sessionId);
      if (index < 0) throw new Error(`the scripted server has no session ${sessionId}`);
      rows[index] = { ...rows[index]!, ...change };
      live().onEvent({ type: 'sessionWorkChanged', sessionId, busy: false, session: rows[index] }, { sessionId });
      await settle();
    },
    useLocale: (locale) => {
      i18n.global.locale.value = locale;
    },
    mount: async (root, props = {}) => {
      const host = document.createElement('div');
      document.body.append(host);
      const app = createApp({ render: () => (isRenderFunction(root) ? root() : h(root, props)) });
      app.use(i18n);
      app.provide(IconResolverKey, (name: string) => ({ render: () => h('svg', { 'data-icon': name }) }));
      app.provide(panelApiKey, undefined);
      app.provide(ModelDisplayKey, (alias: string | undefined) => alias);
      app.provide(SubagentEffortKey, () => undefined);
      app.mount(host);
      mounted.push(app);
      await settle();
      return { host, screen: within(document.body), unmount: () => app.unmount() };
    },
  };
}

function isRenderFunction(root: Component | (() => unknown)): root is () => unknown {
  return typeof root === 'function' && root.length === 0 && !('setup' in root) && !('render' in root) && !('__vccOpts' in root);
}

export function reachableText(root: Element): string {
  const copy = root.cloneNode(true) as Element;
  for (const hidden of copy.querySelectorAll('[inert]:not([inert="false"]), [aria-hidden="true"], [hidden], [style*="display: none"]')) hidden.remove();
  return (copy.textContent ?? '').replace(/\s+/g, ' ').trim();
}

export function pressKey(key: string): void {
  document.dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true }));
}

export function typeInto(field: HTMLInputElement | HTMLTextAreaElement, text: string): void {
  field.value = text;
  field.dispatchEvent(new Event('input', { bubbles: true }));
}
