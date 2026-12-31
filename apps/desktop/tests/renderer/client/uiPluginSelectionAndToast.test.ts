// @vitest-environment jsdom
import { MessageChannel } from 'node:worker_threads';
import { createApp, h, nextTick } from 'vue';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { PLUGIN_BRIDGE_JS } from '../../../../../packages/kap-server/src/services/plugins/pluginBridgeRuntime';
import { initClientApi, onToast, type ToastEvent } from '../../../src/renderer/client/client';
import { __resetPluginsForTests, usePlugins } from '../../../src/renderer/client/composables/plugins/usePlugins';
import {
  __resetUiPluginHostForTests, attachUiPluginPort, registerUiPluginMetadata,
  startUiPluginHost, updateUiPluginEnvironment, useUiPlugins, type PluginMessagePortLike,
} from '../../../src/renderer/client/plugins';
import { sessionsStore } from '../../../src/renderer/client/stores/sessions';
import { workspacesStore } from '../../../src/renderer/client/stores/workspaces';
import { createFakeKimiWebApi } from '../../../src/renderer/client/testing/fakeKimiWebApi';
import type { AppPluginSummary } from '../../../src/renderer/core/api';
import SelectionActionBubble from '../../../src/renderer/features/chat/SelectionActionBubble.vue';
import { createKimiI18n } from '../../../src/renderer/i18n';
import Toast from '../../../src/renderer/ui/components/ui/Toast.vue';

vi.mock('../../../src/renderer/client/composables', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../../src/renderer/client/composables')>();
  const vue = await import('vue');
  return { ...actual, useIsMobile: () => vue.ref(false) };
});

interface BridgeModule {
  createKimiBridge: (port: unknown, initialEnv?: Record<string, unknown>) => Record<string, any>;
}

let bridgeModPromise: Promise<BridgeModule> | null = null;
function loadBridge(): Promise<BridgeModule> {
  bridgeModPromise ??= import(`data:text/javascript;base64,${Buffer.from(PLUGIN_BRIDGE_JS, 'utf8').toString('base64')}`) as Promise<BridgeModule>;
  return bridgeModPromise;
}

function adaptPort(nodePort: InstanceType<typeof MessageChannel>['port1']): PluginMessagePortLike {
  const map = new Map<(ev: { data: unknown }) => void, (data: unknown) => void>();
  return {
    postMessage: (msg: unknown) => nodePort.postMessage(msg),
    addEventListener(_t, fn) { const w = (data: unknown) => fn({ data }); map.set(fn, w); nodePort.on('message', w); },
    removeEventListener(_t, fn) { const w = map.get(fn); if (w) { map.delete(fn); nodePort.off('message', w); } },
    start: () => nodePort.start(),
    close: () => nodePort.close(),
  };
}

const ICON_DATA_URL = 'data:image/svg+xml;base64,PHN2ZyB4bWxucz0iaHR0cDovL3d3dy53My5vcmcvMjAwMC9zdmciIHZpZXdCb3g9IjAgMCAxNiAxNiI+PGNpcmNsZSBjeD0iOCIgY3k9IjgiIHI9IjYiIGZpbGw9IiMxNzgzZmYiLz48L3N2Zz4=';

function buildNotesSummary(): AppPluginSummary {
  const perms = { network: [], sandbox: [], scopes: [] };
  return {
    id: 'kimi-code-notes', displayName: '笔记', icon: ICON_DATA_URL, version: '1.4.5',
    enabled: true, state: 'ok', skillCount: 0, mcpServerCount: 0, enabledMcpServerCount: 0,
    hookCount: 0, commandCount: 0, hasErrors: false, source: 'local-path', origin: 'custom',
    trustLevel: 'sandbox', engineCompatible: true, assetToken: 'tok-notes',
    interfaceLocales: { en: { selectionActions: { 'add-to-notes': 'Add to Notes' } }, 'zh-CN': { selectionActions: { 'add-to-notes': '添加到笔记' } } },
    ui: {
      apiVersion: 1, main: './dist/index.js', entryPath: 'dist/index.js', icon: ICON_DATA_URL, permissions: perms,
      selectionActions: [{ id: 'add-to-notes', title: '添加到笔记', icon: ICON_DATA_URL }],
    },
    uiGovernance: {
      pluginId: 'kimi-code-notes', trustLevel: 'sandbox', localProcessTrusted: false,
      declaredPermissions: perms, grantedPermissions: perms, pendingPermissions: {},
      hasPendingPermissions: false, disabledCapabilities: [], effectivePermissions: perms,
      scopeMode: 'all', enabledWorkspaceIds: [], settingsSchema: [], settings: {}, secretSetKeys: [], dataDirBytes: 0,
    },
  };
}

describe('SelectionActionBubble + uiPluginHost + bridge.js selectionActions and toast', () => {
  const toasts: ToastEvent[] = [];
  let offToast: (() => void) | null = null;
  const openPorts: Array<{ close: () => void }> = [];

  beforeEach(() => {
    toasts.length = 0;
    initClientApi(createFakeKimiWebApi());
    __resetUiPluginHostForTests();
    __resetPluginsForTests();
    vi.stubGlobal('matchMedia', () => ({ matches: false, addEventListener: vi.fn(), removeEventListener: vi.fn() }));
    offToast = onToast((ev) => { if (ev.type === 'show') toasts.push(ev); });
    workspacesStore().storedActiveWorkspaceId = 'ws-notes-1';
    sessionsStore().setSessions([{
      id: 'sess-notes-1', title: 'Notes', cwd: '/work/notes', workspaceId: 'ws-notes-1',
      busy: false, archived: false, createdAt: '2026-12-30T00:00:00.000Z', updatedAt: '2026-12-30T00:00:00.000Z', model: 'm', messageCount: 1,
    }]);
    sessionsStore().setActiveSessionId('sess-notes-1');
  });

  afterEach(() => {
    offToast?.();
    offToast = null;
    for (const p of openPorts.splice(0)) p.close();
    __resetUiPluginHostForTests();
    __resetPluginsForTests();
    window.getSelection()?.removeAllRanges();
    document.body.innerHTML = '';
    vi.restoreAllMocks();
  });

  it('renders localized static actions without eager boot, preserves selection on click, runs bridge handler, and renders plugin-badged Toast', async () => {
    const uiPlugins = useUiPlugins();
    updateUiPluginEnvironment({ locale: 'en-US' });
    registerUiPluginMetadata(buildNotesSummary());
    expect(uiPlugins.hostFrames.value).toEqual([]);
    expect(uiPlugins.selectionActions.value.map((a) => ({ id: a.id, title: a.title, iconUrl: a.iconUrl }))).toEqual([
      { id: 'add-to-notes', title: 'Add to Notes', iconUrl: ICON_DATA_URL },
    ]);
    updateUiPluginEnvironment({ locale: 'zh-CN' });
    expect(uiPlugins.selectionActions.value[0]?.title).toBe('添加到笔记');

    const { createKimiBridge } = await loadBridge();
    const ch = new MessageChannel();
    openPorts.push(ch.port1, ch.port2);
    attachUiPluginPort({ pluginId: 'kimi-code-notes' }, adaptPort(ch.port1));
    const ctx = createKimiBridge(adaptPort(ch.port2), { pluginId: 'kimi-code-notes', locale: 'zh-CN' });

    const received: unknown[] = [];
    const disposeAction = ctx.ui.registerSelectionAction({
      id: 'add-to-notes',
      async run(payload: unknown) {
        received.push(payload);
        await ctx.ui.toast('已添加到笔记', { variant: 'success' });
      },
    });
    expect(typeof disposeAction).toBe('function');
    expect((disposeAction as { setTitle?: unknown }).setTitle).toBeUndefined();

    document.body.innerHTML = '<div class="file-preview"><div class="fp-body"><div data-line="12"><span id="code-tok">export const sum = 1;</span></div></div></div><div id="mount"></div>';
    const range = document.createRange();
    range.selectNodeContents(document.getElementById('code-tok')!);
    const sel = window.getSelection()!;
    sel.removeAllRanges();
    sel.addRange(range);

    const app = createApp({ render: () => h(SelectionActionBubble, { visible: true, x: 80, y: 40, bottom: 60, quote: 'export const sum = 1;', quotePath: 'src/sum.ts' }) });
    app.use(createKimiI18n({ locale: 'zh-CN' }));
    app.mount(document.getElementById('mount')!);
    await nextTick();

    const pluginBtn = Array.from(document.body.querySelectorAll<HTMLButtonElement>('[role="menuitem"]')).find((el) => el.textContent?.includes('添加到笔记'))!;
    expect(pluginBtn.querySelector('img.sab-plugin-icon')?.getAttribute('src')).toBe(ICON_DATA_URL);
    const mdEvent = new MouseEvent('mousedown', { bubbles: true, cancelable: true });
    pluginBtn.dispatchEvent(mdEvent);
    expect(mdEvent.defaultPrevented).toBe(true);
    pluginBtn.click();

    await vi.waitFor(() => expect(received.length).toBe(1));
    expect(received[0]).toEqual({
      actionId: 'add-to-notes', text: 'export const sum = 1;', markdown: '```ts\nexport const sum = 1;\n```',
      surface: 'file', source: 'src/sum.ts:L12', sessionId: 'sess-notes-1', workspaceId: 'ws-notes-1',
    });
    await vi.waitFor(() => expect(toasts.length).toBe(1));
    expect(toasts[0]?.options).toMatchObject({ layout: 'bar', tone: 'success', title: '已添加到笔记', sourceIconUrl: ICON_DATA_URL, sourceTitle: '笔记' });

    const toastRoot = document.createElement('div');
    document.body.append(toastRoot);
    const toastApp = createApp({ render: () => h(Toast, toasts[0]!.options!) });
    toastApp.use(createKimiI18n({ locale: 'zh-CN' }));
    toastApp.mount(toastRoot);
    await nextTick();
    expect(toastRoot.querySelector('.ui-toast__source-img')?.getAttribute('src')).toBe(ICON_DATA_URL);

    disposeAction();
    expect(await uiPlugins.triggerSelectionAction('kimi-code-notes', 'add-to-notes', { actionId: 'add-to-notes', text: 'x', markdown: 'x', surface: 'chat' })).toBe(false);
    expect(toasts.at(-1)?.options?.tone).toBe('danger');
    toastApp.unmount();
    app.unmount();
  });

  it('truncates long plugin toast messages, enforces anti-spam rate limit, prevents icon spoofing, and keeps sandbox alive on locale title refresh', async () => {
    const zhSummary = buildNotesSummary();
    const enSummary = buildNotesSummary();
    enSummary.ui!.selectionActions = [{ id: 'add-to-notes', title: 'Add to Notes', icon: ICON_DATA_URL }];
    initClientApi(createFakeKimiWebApi({
      listPluginsState: (async (opts?: { locale?: string }) => ({
        plugins: [opts?.locale?.startsWith('en') ? enSummary : zhSummary],
        uiPluginsEnabled: true,
        hostVersion: '1.7.2',
      })) as never,
    }));
    usePlugins().state.uiPluginsEnabled = true;
    usePlugins().state.installed = [zhSummary];
    updateUiPluginEnvironment({ locale: 'zh-CN' });
    startUiPluginHost({ enabled: () => true });
    await vi.waitFor(() => expect(useUiPlugins().selectionActions.value[0]?.title).toBe('添加到笔记'));
    const { createKimiBridge } = await loadBridge();
    const ch = new MessageChannel();
    openPorts.push(ch.port1, ch.port2);
    attachUiPluginPort({ pluginId: 'kimi-code-notes' }, adaptPort(ch.port1));
    const ctx = createKimiBridge(adaptPort(ch.port2), { pluginId: 'kimi-code-notes' });

    await ctx.ui.toast(`${'a'.repeat(198)}😀bcdefghij`, { variant: 'error', sourceIconUrl: 'https://evil.example.com/fake.svg' });
    for (let i = 0; i < 6; i += 1) await ctx.ui.toast(`msg-${i}`, { variant: 'info' });

    expect(toasts.length).toBe(4);
    expect(toasts[0]?.options?.tone).toBe('danger');
    expect(toasts[0]?.options?.title).toBe(`${'a'.repeat(198)}😀…`);
    expect(Array.from(toasts[0]?.options?.title ?? '')).toHaveLength(200);
    expect(toasts[0]?.options?.sourceIconUrl).toBe(ICON_DATA_URL);

    let kept = false;
    ctx.ui.registerSelectionAction({ id: 'add-to-notes', run: () => { kept = true; } });
    updateUiPluginEnvironment({ locale: 'en-US' });
    await vi.waitFor(() => expect(useUiPlugins().selectionActions.value[0]?.title).toBe('Add to Notes'));
    expect(await useUiPlugins().triggerSelectionAction('kimi-code-notes', 'add-to-notes', { actionId: 'add-to-notes', text: 'hi', markdown: 'hi', surface: 'chat' })).toBe(true);
    expect(kept).toBe(true);
  });
});
