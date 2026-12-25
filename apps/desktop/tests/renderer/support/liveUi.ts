import { within, type BoundFunctions, type queries } from '@testing-library/dom';
import { afterAll, afterEach, beforeAll, beforeEach, vi } from 'vitest';
import { createApp, h, nextTick, type App, type Component } from 'vue';

import { initClientApi, resetClientApi, resetKimiClientDeps, setKimiClientDeps, startKimiClient } from '../../../src/renderer/client/client';
import { useSessionSelection, useWorkspaceBoot } from '../../../src/renderer/client/composables';
import { panelApiKey } from '../../../src/renderer/client/panel';
import { appSession, appWorkspace, createFakeKimiWebApi } from '../../../src/renderer/client/testing';
import type { AppSession, HostRoutingControls, KimiEventConnection, KimiEventHandlers, KimiWebApi } from '../../../src/renderer/core/api';
import { createKimiI18n } from '../../../src/renderer/i18n';
import { IconResolverKey } from '../../../src/renderer/ui';

/**
 * Renders renderer components the way the app does: real components, real client
 * hooks and stores. Only three things are replaced, all of them outside the renderer:
 * the server (a scripted `KimiWebApi`), and the browser features jsdom lacks.
 */

export type Screen = BoundFunctions<typeof queries>;

export interface ServerRequest {
  readonly method: string;
  readonly args: readonly unknown[];
}

export interface MountedUi {
  readonly host: HTMLElement;
  /** Queries the whole page, because dialogs and menus render outside the mounted root. */
  readonly screen: Screen;
  unmount(): void;
}

export interface LiveUi {
  /** Pushes what the server would push over its event connection. */
  readonly server: KimiEventHandlers;
  /** Every call the renderer made to the server, oldest first. */
  readonly requests: readonly ServerRequest[];
  /** The arguments of each call to one server method, oldest first. */
  sent(method: string): readonly (readonly unknown[])[];
  openSession(sessionId: string): Promise<void>;
  /** Changes a session on the server and pushes the new state to the renderer. */
  changeSession(sessionId: string, change: Partial<AppSession>): Promise<void>;
  mount(root: Component | (() => unknown), props?: Record<string, unknown>): Promise<MountedUi>;
}

export interface LiveUiOptions {
  readonly sessions?: readonly Partial<AppSession>[];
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
  const measure = { font: '', measureText: (text: string) => ({ width: text.length * 8 }) };
  vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockImplementation(() => measure as never);
}

/** Lets pending promise callbacks and the renders they schedule finish. */
export async function settle(): Promise<void> {
  for (let round = 0; round < 5; round += 1) {
    await Promise.resolve();
    await nextTick();
  }
}

/**
 * Starts the renderer client once for the test file, against a scripted server, and
 * cleans up after every test. The client is a page-wide singleton, as in the app, so
 * tests of one file share it: give each test its own session when their state must not mix.
 */
export function useLiveUi(options: LiveUiOptions = {}): LiveUi {
  const i18n = createKimiI18n({ locale: 'en' });
  const rows = (options.sessions ?? []).map((row, index) => appSession({
    id: `session-${index + 1}`, title: `Session ${index + 1}`, workspaceId: WORKSPACE, cwd: ROOT, model: MODEL.id, ...row,
  }));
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

  const connection = {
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
  } as KimiEventConnection;

  beforeAll(async () => {
    vi.stubGlobal('WebSocket', vi.fn());
    setKimiClientDeps({ t: (key, params) => i18n.global.t(key, params ?? {}) });
    initClientApi(recorded(createFakeKimiWebApi({
      getAuth: async () => ({ modelsReady: true, providersCount: 1, managedProvider: null }) as never,
      listModels: async () => [MODEL] as never,
      listProviders: async () => [],
      getConfig: async () => ({ providers: {}, defaultModel: MODEL.id }) as never,
      getUserInfo: async () => ({ kind: 'error', message: 'offline' }) as never,
      listManagedWorkspaces: async () => ({ kind: 'ok', workspaces: [] }) as never,
      listWorkspaces: async () => [appWorkspace(WORKSPACE, { root: ROOT, sessionCount: rows.length })],
      listSessionGroups: async () => ({
        groups: [{ workspaceId: WORKSPACE, sessions: rows, total: rows.length }] as never,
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
  });

  beforeEach(() => {
    installBrowserGaps();
    requests.length = 0;
  });

  afterEach(() => {
    for (const app of mounted.splice(0)) app.unmount();
    document.body.replaceChildren();
  });

  afterAll(() => {
    stop();
    resetClientApi();
    resetKimiClientDeps();
  });

  return {
    get server(): KimiEventHandlers {
      if (server === undefined) throw new Error('the live UI is only available inside a test');
      return server;
    },
    requests,
    sent: method => requests.filter(request => request.method === method).map(request => request.args),
    openSession: async (sessionId) => {
      await useSessionSelection().selectSession(sessionId);
      await settle();
    },
    changeSession: async (sessionId, change) => {
      const index = rows.findIndex(candidate => candidate.id === sessionId);
      if (index < 0) throw new Error(`the scripted server has no session ${sessionId}`);
      rows[index] = { ...rows[index]!, ...change };
      if (server === undefined) throw new Error('the live UI is only available inside a test');
      server.onEvent({ type: 'sessionWorkChanged', sessionId, busy: false, session: rows[index] }, { sessionId });
      await settle();
    },
    mount: async (root, props = {}) => {
      const host = document.createElement('div');
      document.body.append(host);
      const app = createApp({ render: () => (isRenderFunction(root) ? root() : h(root, props)) });
      app.use(i18n);
      app.provide(IconResolverKey, (name: string) => ({ render: () => h('svg', { 'data-icon': name }) }));
      app.provide(panelApiKey, undefined);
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

/**
 * The text a user can reach: skips subtrees that are inert, hidden from assistive tech or
 * not displayed. jsdom has no `inert` property, so Vue writes `inert="false"` where a
 * browser would drop the attribute; that spelling counts as not inert.
 */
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
