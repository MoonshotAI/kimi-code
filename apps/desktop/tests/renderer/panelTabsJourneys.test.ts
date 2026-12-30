// @vitest-environment jsdom
import { deferred } from '@moonshot-ai/testkit/fixtures';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { defineComponent, h, onUnmounted, ref } from 'vue';
import type { BrowserState } from '../../src/shared/browser';
import type { NativeTerminalBridge, TerminalActivity } from '../../src/shared/terminal-activity';
import { initClientApi, resetClientApi } from '../../src/renderer/client/client';
import { __resetPluginsForTests, usePanelTabs, usePlugins } from '../../src/renderer/client/composables';
import { setDebugModeEnabled } from '../../src/renderer/client/lib/trace';
import type { BrowserTabPayload, PanelLauncherType, TermTabPayload } from '../../src/renderer/client/panel';
import { insertSideChatQuote } from '../../src/renderer/composables/insertSideChatQuote';
import { __resetUiPluginHostForTests, attachUiPluginPort } from '../../src/renderer/client/plugins';
import { warningsStore } from '../../src/renderer/client/stores';
import { checkOperationFailures, createFakeKimiWebApi, showOnlyWorkspace } from '../../src/renderer/client/testing';
import { cleanup, containing, getByRole, msg, nextMillisecond, press, render, screen, settle, textOf, within } from './features/helpers/dom';
import { overlayWindow } from './panelOverlayWindow';

interface BrowserPage {
  reload: ReturnType<typeof vi.fn>;
  navigateTo: ReturnType<typeof vi.fn>;
  show: (state: Partial<BrowserState>) => void;
}

const native = vi.hoisted(() => ({
  terminal: null as unknown,
  browser: null as unknown,
  pages: new Map<string, unknown>(),
}));
const sideChatDrafts = vi.hoisted(() => new Map<string, string>());

vi.mock('../../src/renderer/client/composables', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../src/renderer/client/composables')>()),
  useActiveSession: () => ({ activeSessionId: client.activeSessionId }),
  useSessionActions: () => ({ forkSession: client.forkSession }),
  useMainTranscript: () => ({ turns: client.turns }),
  useConversationStatus: () => ({ status: client.status, changes: client.changes, gitInfo: client.gitInfo }),
  useSideChat: () => ({
    sideChatRunningOf: client.sideChatRunningOf,
    sideChatSendingOf: client.sideChatSendingOf,
    sideChatTurnsOf: client.sideChatTurnsOf,
    sideChatTurnErrorOf: client.sideChatTurnErrorOf,
  }),
}));

vi.mock('../../src/renderer/composables/useNativeTerminal', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../src/renderer/composables/useNativeTerminal')>()),
  useNativeTerminal: () => native.terminal,
}));

vi.mock('../../src/renderer/lib/nativeBrowser', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../src/renderer/lib/nativeBrowser')>()),
  getNativeBrowserBridge: () => native.browser,
}));

vi.mock('../../src/renderer/components/terminal/PanelTermTab.vue', () => ({
  default: { props: ['ptyId', 'error'], render: () => null },
}));

vi.mock('../../src/renderer/components/browser/PanelBrowserTab.vue', async () => {
  const { defineComponent, h, onUnmounted, ref } = await import('vue');
  return {
    default: defineComponent({
      inheritAttrs: false,
      props: ['browserId', 'active'],
      emits: ['stateChange'],
      setup(props, { emit, expose }) {
        const address = ref<HTMLInputElement | null>(null);
        const page = {
          reload: vi.fn(async () => {}),
          navigateTo: vi.fn(async () => {}),
          show: (state: object) => emit('stateChange', { url: '', title: '', ...state }),
        };
        native.pages.set(props.browserId, page);
        onUnmounted(() => native.pages.delete(props.browserId));
        expose({ ...page, focusAddress: async () => address.value?.focus(), syncBoundsNow() {} });
        return () => h('input', { 'ref': address, 'aria-label': `Address of ${props.browserId}`, 'hidden': !props.active });
      },
    }),
  };
});

vi.mock('../../src/renderer/components/panel/panelComponents', async () => {
  const { defineComponent, h, ref } = await import('vue');
  const page = (label: string) => ({ render: () => h('section', { 'role': 'region', 'aria-label': label }) });
  return {
    panelComponents: {
      file: page('file page'),
      files: page('files page'),
      diff: page('changes page'),
      inspector: page('inspector page'),
      btw: defineComponent({
        inheritAttrs: false,
        props: ['agentId'],
        setup(props, { expose }) {
          const input = ref<HTMLInputElement | null>(null);
          expose({
            focusInput: () => input.value?.focus(),
            insertQuote: (quote: string) => {
              if (!input.value) return false;
              sideChatDrafts.set(props.agentId as string, quote);
              input.value.value = quote;
              return true;
            },
          });
          return () => h('input', { 'ref': input, 'aria-label': 'Side chat question' });
        },
      }),
    },
  };
});

import PanelTabs from '../../src/renderer/components/panel/PanelTabs.vue';
import { createNativeTerminalStore, type NativeTerminalStore } from '../../src/renderer/composables/useNativeTerminal';
import { ConfirmDialogHost } from '../../src/renderer/features';

type Panel = ReturnType<typeof usePanelTabs>;

function terminals() {
  const activity = new Map<string, Omit<TerminalActivity, 'id'>>();
  let count = 0;
  const bridge = {
    createNativeTerminal: vi.fn<NativeTerminalBridge['createNativeTerminal']>(async (options) => {
      count += 1;
      return { id: `pty-${count}`, shell: 'zsh', cwd: options?.cwd ?? '/repo' };
    }),
    inspectNativeTerminals: vi.fn(async (ids: string[]): Promise<TerminalActivity[]> =>
      ids.map(id => ({ id, ...(activity.get(id) ?? { state: 'idle', binary: 'zsh', cwd: '/repo', processes: [] }) }))),
    closeNativeTerminal: vi.fn(),
    nativeTerminalInput: vi.fn(),
    nativeTerminalResize: vi.fn(),
    onNativeTerminalOutput: () => () => {},
    onNativeTerminalExit: () => () => {},
  } satisfies NativeTerminalBridge;
  return { bridge, activity, store: createNativeTerminalStore(bridge) };
}

function browserHost() {
  const copies = new Set<string>();
  return {
    browserClone: vi.fn(async (_source: string, target: string): Promise<BrowserState> => {
      if (typeof target !== 'string' || copies.has(target)) throw new Error('A copy needs an id of its own');
      copies.add(target);
      return pageState({ url: 'https://docs.example/guide', title: 'Guide copy' });
    }),
    browserClose: vi.fn(),
    browserTabCommand: vi.fn(async ({ action }: { browserId: string; action: string }): Promise<BrowserState> =>
      pageState({ url: 'https://docs.example/guide', title: 'Guide', muted: action === 'mute' })),
  };
}

function pageState(state: Partial<BrowserState>): BrowserState {
  return { url: '', title: '', canGoBack: false, canGoForward: false, isLoading: false, ...state } as BrowserState;
}

let panel: Panel;
let overlay: ReturnType<typeof overlayWindow>;
let shells: ReturnType<typeof terminals>;
let host: ReturnType<typeof browserHost>;
let client: ReturnType<typeof kimiClient>;
let sideChats: Map<string, { running?: boolean; sending?: boolean; turns?: unknown[] }>;
let view: { openLauncherTab: (type: PanelLauncherType) => Promise<void>; openBrowserUrl: (url: string) => Promise<void>; browserShortcut: (action: 'reload' | 'new-tab' | 'focus-address') => Promise<boolean>; insertSideChatQuote: (quote: string, source?: string) => boolean };
let expectFailure: ReturnType<typeof checkOperationFailures>;
let onOpenTerm: ReturnType<typeof vi.fn<() => Promise<unknown>>>;

function kimiClient() {
  let nextSideChat = 0;
  return {
    turns: ref([]),
    status: ref({ cwd: '/repo' }),
    changes: ref([]),
    gitInfo: ref(null),
    activeAppTasks: ref([]),
    activeSessionId: ref<string | null>('session-a'),
    auxiliaryConversations: { getEntry: () => undefined, activate: vi.fn(), deactivate: vi.fn(), loadOlder: vi.fn(async () => {}) },
    getFileUrl: (id: string) => `file://${id}`,
    getSessionMediaUrl: (sessionId: string, id: string) => `media://${sessionId}/${id}`,
    findBashCommandForTask: () => undefined,
    getDraftPromotion: () => null,
    startSessionAndOpenSideChat: vi.fn(async () => null),
    openSideChatOn: vi.fn(async (_parent: string) => {
      nextSideChat += 1;
      return { target: { agentId: `side-${nextSideChat}`, seq: nextSideChat }, sent: false };
    }),
    closeSideChat: vi.fn(),
    sideChatTargetsOfSession: (_session: string): { agentId: string; seq: number }[] => [],
    sideChatRunningOf: (id: string) => sideChats.get(id)?.running === true,
    sideChatSendingOf: (id: string) => sideChats.get(id)?.sending === true,
    sideChatTurnsOf: (id: string) => sideChats.get(id)?.turns ?? [],
    sideChatTurnErrorOf: () => null,
    forkSession: vi.fn(async () => {}),
  };
}

async function openTerminal(): Promise<void> {
  const { tab } = await (native.terminal as NativeTerminalStore).newPanelTab('/repo');
  panel.openTab('term', { ptyId: tab!.id, title: tab!.shell, cwd: tab!.cwd } satisfies TermTabPayload);
}

async function mount(options: { desktop?: boolean; canOpenTerm?: boolean } = {}): Promise<void> {
  if (options.desktop !== false) vi.stubGlobal('kimiDesktop', overlay.bridge);
  const filePreview = {
    previewFile: ref(null),
    previewLoading: ref(false),
    previewError: ref(null),
    previewDownloadUrl: ref(null),
    previewMediaUrl: ref(null),
    previewAbsolutePath: ref(null),
    previewTarget: ref(null),
    previewExternalActions: ref(false),
    previewNormalizedPath: ref(null),
    previewRefreshing: ref(false),
    previewLoadStartedSeq: ref(0),
    previewLoadedSeq: ref(0),
    openFilePreview: vi.fn(),
    closeFilePreview: vi.fn(),
  };
  const tabs = ref<typeof view | null>(null);
  render(defineComponent({
    setup() {
      panel = usePanelTabs({
        client: client as never,
        sideWidth: ref(240),
        t: msg,
        onTabRemoved: (tab) => {
          if (tab.type === 'term') (native.terminal as NativeTerminalStore).closePanelTab((tab.payload as TermTabPayload).ptyId!);
        },
      });
      onUnmounted(() => localStorage.clear());
      return () => [
        h('button', { class: 'right-panel-toggle' }, 'Panel switch'),
        h('input', { 'aria-label': 'Message' }),
        h(PanelTabs, {
          ref: tabs as never,
          panel,
          filePreview: filePreview as never,
          canOpenTerm: options.canOpenTerm !== false,
          canOpenBrowser: options.desktop !== false,
          browserOccluded: false,
          onOpenMedia: vi.fn(),
          onOpenBtw: () => panel.openSideChatTab(),
          onOpenTerm,
          onQuoteAction: vi.fn(),
        }),
        h(ConfirmDialogHost),
      ];
    },
  }));
  view = tabs.value!;
  const toggle = screen.getByRole('button', { name: 'Panel switch' });
  toggle.getClientRects = () => [{}] as unknown as DOMRectList;
  await settle();
}

const strip = () => getByRole(document.body, 'tablist');
const tabNames = () => within(strip()).queryAllByRole('tab').map(tab => tab.getAttribute('aria-label'));
const tab = (name: string) => within(strip()).getByRole('tab', { name });
const selected = () => within(strip()).queryAllByRole('tab').filter(item => item.getAttribute('aria-selected') === 'true').map(item => item.getAttribute('aria-label'));
const closeButton = (name: string) => within(tab(name).closest<HTMLElement>('[data-panel-tab-id]')!).getByRole('button', { name: 'Close tab' });
const focused = () => document.activeElement?.getAttribute('aria-label') ?? textOf(document.activeElement);

async function openFiles(...names: string[]): Promise<void> {
  for (const name of names) panel.openFilePreview({ path: `src/${name}` });
  await settle();
}

async function click(target: HTMLElement): Promise<void> {
  target.focus();
  target.click();
  await settle();
}

async function clickWithMouse(target: HTMLElement): Promise<void> {
  target.dispatchEvent(new MouseEvent('mousedown', { bubbles: true, cancelable: true }));
  await settle();
  expect(target.isConnected).toBe(true);
  await click(target);
}

async function rightClick(name: string): Promise<void> {
  await nextMillisecond();
  const asked = new MouseEvent('contextmenu', { bubbles: true, cancelable: true, clientX: 30, clientY: 12 });
  tab(name).dispatchEvent(asked);
  await settle();
  expect(asked.defaultPrevented).toBe(true);
}

const inPageMenu = () => screen.getByRole('menu');
const menuGone = () => vi.waitFor(() => expect(screen.queryByRole('menu')).toBeNull());
const menuLabels = () => within(inPageMenu()).getAllByRole('menuitem').map(item => textOf(item));

beforeEach(() => {
  localStorage.clear();
  sideChatDrafts.clear();
  vi.stubGlobal('matchMedia', () => ({ matches: false, addEventListener() {}, removeEventListener() {} }));
  vi.stubGlobal('ResizeObserver', class { observe(): void {} unobserve(): void {} disconnect(): void {} });
  vi.stubGlobal('CSS', { escape: (id: string) => id });
  Element.prototype.scrollIntoView = () => {};
  initClientApi(createFakeKimiWebApi());
  showOnlyWorkspace('workspace');
  sideChats = new Map();
  client = kimiClient();
  overlay = overlayWindow();
  shells = terminals();
  native.terminal = shells.store;
  host = browserHost();
  native.browser = host;
  onOpenTerm = vi.fn(openTerminal);
  expectFailure = checkOperationFailures(warningsStore());
});

afterEach(() => {
  cleanup();
  setDebugModeEnabled(false);
  __resetUiPluginHostForTests();
  __resetPluginsForTests();
  showOnlyWorkspace(null);
  warningsStore().warnings = [];
  resetClientApi();
  vi.unstubAllGlobals();
});

describe('closing tabs', () => {
  it.each([
    { action: 'Close tab', left: ['a.ts', 'c.ts', 'd.ts'], now: 'c.ts' },
    { action: 'Close Other Tabs', left: ['b.ts'], now: 'b.ts' },
    { action: 'Close Tabs to the Right', left: ['a.ts', 'b.ts'], now: 'b.ts' },
  ])('"$action" on the second of four tabs leaves $left', async ({ action, left, now }) => {
    await mount();
    await openFiles('a.ts', 'b.ts', 'c.ts', 'd.ts');
    await click(tab('b.ts'));

    await rightClick('b.ts');
    await overlay.pick(action);

    expect(tabNames()).toEqual(left);
    expect(selected()).toEqual([now]);
    expect(focused()).toBe(now);
  });

  it('closes the whole panel with its last tab and hands the keyboard to the button that opens it again', async () => {
    await mount();
    await openFiles('a.ts', 'b.ts');

    await rightClick('a.ts');
    await overlay.pick('Close All Tabs');

    expect(panel.panelTabs.value).toEqual([]);
    expect(panel.panelVisible.value).toBe(false);
    expect(focused()).toBe('Panel switch');
  });

  it('closes a background tab from its cross without leaving the tab being read', async () => {
    await mount();
    await openFiles('a.ts', 'b.ts', 'c.ts');

    await click(closeButton('a.ts'));

    expect(tabNames()).toEqual(['b.ts', 'c.ts']);
    expect(selected()).toEqual(['c.ts']);
    expect(focused()).toBe('c.ts');
  });

  it('hides the panel without losing its tabs and leaves the keyboard on the button that shows it again', async () => {
    await mount();
    await openFiles('a.ts', 'b.ts');

    await click(screen.getByRole('button', { name: 'Close right panel' }));
    expect(panel.panelVisible.value).toBe(false);
    expect(focused()).toBe('Panel switch');

    panel.showPanel();
    await settle();
    expect(tabNames()).toEqual(['a.ts', 'b.ts']);
    expect(selected()).toEqual(['b.ts']);
  });

  it('offers only what the position of the tab allows', async () => {
    await mount();
    await openFiles('a.ts');
    await rightClick('a.ts');
    expect(overlay.disabled()).toEqual(['Close Other Tabs', 'Close Tabs to the Right']);
    expect(screen.queryByRole('menu')).toBeNull();

    await openFiles('b.ts');
    await rightClick('a.ts');
    expect(overlay.disabled()).toEqual([]);
    await rightClick('b.ts');
    expect(overlay.disabled()).toEqual(['Close Tabs to the Right']);
  });

  it('asks before closing a terminal that is still running something and keeps it on no', async () => {
    await mount();
    await openFiles('a.ts');
    await openTerminal();
    await openTerminal();
    shells.activity.set('pty-2', { state: 'busy', binary: 'npm', cwd: '/repo/web', processes: [{ pid: 4242, binary: 'npm' }] });
    await settle();
    const [, , busy] = within(strip()).getAllByRole('tab');
    const cross = within(busy!.closest<HTMLElement>('[data-panel-tab-id]')!).getByRole('button', { name: 'Close tab' });

    await click(cross);
    const question = screen.getByRole('dialog');
    expect(textOf(question)).toContain('Close running terminals?');
    expect(textOf(question)).toContain('npm (PID 4242)');
    expect(textOf(question)).toContain('/repo/web');
    await click(within(question).getByRole('button', { name: 'Cancel' }));
    expect(tabNames()).toEqual(['a.ts', 'zsh', 'npm']);
    expect(shells.bridge.closeNativeTerminal).not.toHaveBeenCalled();

    await click(cross);
    await click(screen.getByRole('button', { name: 'Terminate and close' }));
    expect(panel.panelTabs.value.map(item => item.type)).toEqual(['file', 'term']);
    expect(shells.bridge.closeNativeTerminal).toHaveBeenCalledExactlyOnceWith('pty-2');
  });

  it('closes an idle terminal straight away', async () => {
    await mount();
    await openTerminal();
    await settle();

    await click(closeButton('zsh'));

    expect(screen.queryByRole('dialog')).toBeNull();
    expect(panel.panelTabs.value).toEqual([]);
    expect(shells.bridge.closeNativeTerminal).toHaveBeenCalledExactlyOnceWith('pty-1');
  });

  it('asks as well when it cannot tell what a terminal is doing', async () => {
    await mount();
    await openTerminal();
    await settle();
    shells.bridge.inspectNativeTerminals.mockRejectedValueOnce(new Error('the terminal host is gone'));

    await click(closeButton('zsh'));

    expect(textOf(screen.getByRole('dialog'))).toContain('Could not determine process status');
    await click(screen.getByRole('button', { name: 'Cancel' }));
    expect(tabNames()).toEqual(['zsh']);
  });

  it('closes nothing when the reader moves to another session before the terminal check answers', async () => {
    await mount();
    await openTerminal();
    await settle();
    const check = deferred<TerminalActivity[]>();
    shells.bridge.inspectNativeTerminals.mockReturnValueOnce(check.promise);
    await click(closeButton('zsh'));

    client.activeSessionId.value = 'session-b';
    await settle();
    await openFiles('b.ts');
    check.resolve([{ id: 'pty-1', state: 'idle', binary: 'zsh', cwd: '/repo', processes: [] }]);
    await settle();

    expect(tabNames()).toEqual(['b.ts']);
    expect(shells.bridge.closeNativeTerminal).not.toHaveBeenCalled();
    client.activeSessionId.value = 'session-a';
    await settle();
    expect(tabNames()).toEqual(['zsh']);
  });

  it.each([
    { state: 'has an answer', activity: { turns: [{ id: 'turn' }] } },
    { state: 'is answering', activity: { running: true } },
    { state: 'is sending a question', activity: { sending: true } },
  ])('asks before throwing away a side chat that $state', async ({ activity }) => {
    await mount();
    await panel.openSideChatTab();
    await settle();
    sideChats.set('side-1', activity);

    await click(closeButton('Side Chat'));
    expect(textOf(screen.getByRole('dialog'))).toContain('Closing will clear this side chat conversation and it cannot be recovered.');
    await click(screen.getByRole('button', { name: 'Cancel' }));
    expect(tabNames()).toEqual(['Side Chat']);
    expect(client.closeSideChat).not.toHaveBeenCalled();

    await click(closeButton('Side Chat'));
    await click(screen.getByRole('button', { name: 'Close side chat' }));
    expect(panel.panelTabs.value).toEqual([]);
    expect(client.closeSideChat).toHaveBeenCalledExactlyOnceWith('side-1', 'session-a');
  });

  it('counts the side chats that closing everything would lose and leaves unused ones out', async () => {
    await mount();
    for (let index = 0; index < 3; index += 1) await panel.openSideChatTab();
    await openFiles('a.ts');
    sideChats.set('side-1', { turns: [{ id: 'turn' }] });
    sideChats.set('side-3', { running: true });

    await rightClick('a.ts');
    await overlay.pick('Close All Tabs');
    expect(textOf(screen.getByRole('dialog'))).toContain('Closing 2 side chat tabs will clear their conversations');
    await click(screen.getByRole('button', { name: 'Cancel' }));
    expect(panel.panelTabs.value).toHaveLength(4);

    await click(tab('a.ts'));
    await rightClick('a.ts');
    await overlay.pick('Close All Tabs');
    await click(screen.getByRole('button', { name: 'Close side chat' }));
    expect(panel.panelTabs.value).toEqual([]);
    expect(client.closeSideChat.mock.calls.map(([agentId]) => agentId)).toEqual(['side-1', 'side-2', 'side-3']);
  });
});

describe('moving between tabs with the keyboard', () => {
  it('walks to the neighbour or the ends and stops at the edges', async () => {
    await mount();
    await openFiles('a.ts', 'b.ts', 'c.ts');
    const go = async (key: string) => {
      press(document.activeElement!, key);
      await settle();
      expect(selected()).toEqual([focused()]);
      return focused();
    };
    await click(tab('b.ts'));

    expect(await go('ArrowRight')).toBe('c.ts');
    expect(await go('ArrowRight')).toBe('c.ts');
    expect(await go('Home')).toBe('a.ts');
    expect(await go('ArrowLeft')).toBe('a.ts');
    expect(await go('End')).toBe('c.ts');
    expect(await go('ArrowLeft')).toBe('b.ts');
    expect(await go('x')).toBe('b.ts');
  });

  it('scrolls nothing with the arrows and leaves Tab and Enter their usual meaning', async () => {
    await mount();
    await openFiles('a.ts', 'b.ts');
    await click(tab('b.ts'));

    expect(['ArrowLeft', 'ArrowRight', 'Home', 'End'].filter(key => !press(document.activeElement!, key).defaultPrevented)).toEqual([]);
    expect(['Tab', 'Enter', ' '].filter(key => press(document.activeElement!, key).defaultPrevented)).toEqual([]);
  });

  it('carries the focused tab along with Alt and an arrow', async () => {
    await mount();
    await openFiles('a.ts', 'b.ts', 'c.ts');
    const carry = async (key: string) => {
      const goesBackInHistory = document.activeElement!.dispatchEvent(new KeyboardEvent('keydown', { key, altKey: true, bubbles: true, cancelable: true }));
      await settle();
      expect(goesBackInHistory).toBe(false);
    };
    await click(tab('c.ts'));

    await carry('ArrowLeft');
    expect(tabNames()).toEqual(['a.ts', 'c.ts', 'b.ts']);
    expect(focused()).toBe('c.ts');
    await carry('ArrowLeft');
    await carry('ArrowLeft');
    expect(tabNames()).toEqual(['c.ts', 'a.ts', 'b.ts']);
    await carry('ArrowRight');
    expect(tabNames()).toEqual(['a.ts', 'c.ts', 'b.ts']);
    expect(selected()).toEqual(['c.ts']);
  });

  it.each([
    { keys: 'the menu key', init: { key: 'ContextMenu' } },
    { keys: 'Shift+F10', init: { key: 'F10', shiftKey: true } },
  ])('opens the tab menu with $keys, walks it and returns on Escape', async ({ init }) => {
    await mount({ desktop: false });
    await openFiles('a.ts', 'b.ts');
    await click(tab('b.ts'));

    const opensSystemMenu = document.activeElement!.dispatchEvent(new KeyboardEvent('keydown', { ...init, bubbles: true, cancelable: true }));
    await settle();
    expect(opensSystemMenu).toBe(false);
    expect(menuLabels()).toEqual(['Close tab', 'Close Other Tabs', 'Close Tabs to the Right', 'Close All Tabs']);
    expect(focused()).toBe('Close tab');
    expect(press(document.activeElement!, 'ArrowDown').defaultPrevented).toBe(true);
    expect(focused()).toBe('Close Other Tabs');
    press(document.activeElement!, 'ArrowDown');
    expect(focused()).toBe('Close All Tabs');
    expect(press(document.activeElement!, 'Enter').defaultPrevented).toBe(false);
    const elsewhere = vi.fn();
    document.addEventListener('keydown', elsewhere);
    expect(press(document.activeElement!, 'Escape').defaultPrevented).toBe(true);
    document.removeEventListener('keydown', elsewhere);
    await menuGone();
    expect(elsewhere).not.toHaveBeenCalled();

    expect(focused()).toBe('b.ts');
    expect(tabNames()).toEqual(['a.ts', 'b.ts']);
  });
});

describe('a terminal tab', () => {
  it('moves to the bottom panel with its program still running', async () => {
    await mount();
    await openFiles('a.ts');
    await openTerminal();
    await settle();

    await rightClick('zsh');
    await overlay.pick('Move to Bottom Panel');

    expect(tabNames()).toEqual(['a.ts']);
    expect(shells.store.tabs.value.map(item => item.id)).toEqual(['pty-1']);
    expect(shells.store.open.value).toBe(true);
    expect(shells.bridge.closeNativeTerminal).not.toHaveBeenCalled();
  });

  it('offers the bottom panel to terminals only', async () => {
    await mount();
    await openFiles('a.ts');
    await openTerminal();
    await settle();

    await rightClick('a.ts');
    expect(overlay.labels()).not.toContain('Move to Bottom Panel');
    await rightClick('zsh');
    expect(overlay.labels()).toContain('Move to Bottom Panel');
  });
});

describe('the new tab button', () => {
  const plus = () => screen.getByRole('button', { name: 'New tab' });

  it('lists what can be opened, skips what is already open and opens the choice', async () => {
    await mount({ desktop: false });
    panel.openDiffDetail();
    await settle();

    await click(plus());
    expect(menuLabels()).toEqual(['Files', 'Side Chat']);
    await clickWithMouse(within(inPageMenu()).getByRole('menuitem', { name: 'Files' }));

    await menuGone();
    expect(focused()).toBe('New tab');
    expect(tabNames()).toEqual(['Changes', 'Files']);
    expect(selected()).toEqual(['Files']);
    expect(screen.getByRole('region', { name: 'files page' })).toBeTruthy();
  });

  it('goes round the list with the arrow keys and gives the button back on Escape', async () => {
    await mount({ desktop: false });
    await openFiles('a.ts');
    plus().focus();

    press(plus(), 'ArrowDown');
    await settle();
    expect(menuLabels()).toEqual(['Changes', 'Files', 'Side Chat']);
    expect(focused()).toBe('Changes');
    press(document.activeElement!, 'ArrowUp');
    expect(focused()).toBe('Side Chat');
    press(document.activeElement!, 'ArrowDown');
    expect(focused()).toBe('Changes');
    expect(press(document.activeElement!, 'ArrowDown').defaultPrevented).toBe(true);
    expect(focused()).toBe('Files');
    expect(['Enter', ' ', 'Tab'].filter(key => press(document.activeElement!, key).defaultPrevented)).toEqual([]);
    expect(focused()).toBe('Files');
    const elsewhere = vi.fn();
    document.addEventListener('keydown', elsewhere);
    press(document.activeElement!, 'Escape');
    document.removeEventListener('keydown', elsewhere);
    await menuGone();

    expect(elsewhere).not.toHaveBeenCalled();
    expect(focused()).toBe('New tab');
    expect(tabNames()).toEqual(['a.ts']);
  });

  it('closes on a second press, on a click elsewhere and when focus leaves', async () => {
    await mount({ desktop: false });
    await openFiles('a.ts');
    const message = screen.getByRole('textbox', { name: 'Message' });

    await click(plus());
    expect(menuLabels()).toEqual(['Changes', 'Files', 'Side Chat']);
    await clickWithMouse(plus());
    await menuGone();

    await click(plus());
    message.dispatchEvent(new MouseEvent('mousedown', { bubbles: true }));
    await menuGone();

    press(plus(), 'ArrowDown');
    await settle();
    expect(screen.queryByRole('menu')).not.toBeNull();
    message.focus();
    await menuGone();
    expect(focused()).toBe('Message');
    expect(tabNames()).toEqual(['a.ts']);
  });

  it('does not offer changes and side chats before there is a session', async () => {
    client.activeSessionId.value = null;
    await mount({ desktop: false });
    await openFiles('a.ts');

    await click(plus());
    const changes = within(inPageMenu()).getByRole('menuitem', { name: 'Changes' });
    changes.click();
    await settle();

    expect(tabNames()).toEqual(['a.ts']);
    expect(within(inPageMenu()).getAllByRole('menuitem').filter(item => (item as HTMLButtonElement).disabled).map(item => textOf(item))).toEqual(['Changes', 'Side Chat']);
  });

  it('opens a browser tab ready for an address', async () => {
    await mount();
    await openFiles('a.ts');

    await click(plus());
    await overlay.pick('Browser');

    expect(tabNames()).toEqual(['a.ts', 'Browser']);
    expect(focused()).toBe(`Address of ${browserId(1)}`);
  });

  it('keeps the list of the desktop app open while its own window has the keyboard, until a second press', async () => {
    await mount();
    await openFiles('a.ts');
    const message = screen.getByRole('textbox', { name: 'Message' });

    await click(plus());
    plus().blur();
    await settle();
    expect(overlay.labels()).toEqual(['Changes', 'Browser', 'Terminal', 'Files', 'Side Chat']);
    expect(plus().getAttribute('aria-expanded')).toBe('true');
    await clickWithMouse(plus());
    expect(overlay.shown.menu).toBeNull();
    expect(plus().getAttribute('aria-expanded')).toBe('false');

    const elsewhere = vi.fn();
    document.addEventListener('keydown', elsewhere);
    expect(press(message, 'Escape').defaultPrevented).toBe(false);
    document.removeEventListener('keydown', elsewhere);
    expect(elsewhere).toHaveBeenCalledOnce();
  });

  it.each([
    { menu: 'the list of new tabs', open: () => click(plus()) },
    { menu: 'the menu of a file tab', open: () => rightClick('a.ts') },
    { menu: 'the menu of a browser tab', open: () => rightClick('Guide') },
  ])('takes $menu away together with the panel', async ({ open }) => {
    await mount();
    await openFiles('a.ts');
    panel.openTab('browser', { browserId: 'guide', title: 'Guide' } satisfies BrowserTabPayload);
    await settle();

    await open();
    expect(overlay.shown.menu).not.toBeNull();
    panel.hidePanel();
    await settle();

    expect(overlay.shown.menu).toBeNull();
  });

  it('opens the panel of the plugin that was chosen', async () => {
    usePlugins().state.uiPluginsEnabled = true;
    for (const [pluginId, title] of [['acme-board', 'Acme Board'], ['acme-notes', 'Acme Notes']] as const) {
      const panels = [{ id: 'main', title }];
      attachUiPluginPort({ pluginId, displayName: title, manifest: { panels } }, { postMessage() {}, addEventListener() {}, removeEventListener() {}, start() {}, close() {} } as never);
    }
    await mount();
    await openFiles('a.ts');

    await click(plus());
    expect(overlay.labels().slice(-2)).toEqual(['Acme Board', 'Acme Notes']);
    await overlay.pick('Acme Notes');

    expect(tabNames()).toEqual(['a.ts', 'Acme Notes']);
    expect(selected()).toEqual(['Acme Notes']);
  });

  it.each([
    { label: 'Changes', page: 'changes page' },
    { label: 'Files', page: 'files page' },
    { label: 'Inspector', page: 'inspector page' },
  ])('"$label" shows that page', async ({ label, page }) => {
    setDebugModeEnabled(true);
    await mount();
    await openFiles('a.ts');

    await click(plus());
    await overlay.pick(label);

    expect(tabNames()).toEqual(['a.ts', label]);
    expect(screen.getByRole('region', { name: page })).toBeTruthy();
    expect(client.openSideChatOn).not.toHaveBeenCalled();
  });

  it('opens a side chat behind the tab the reader is on when they carried on meanwhile', async () => {
    const ready = deferred();
    client.openSideChatOn.mockImplementationOnce(async () => {
      await ready.promise;
      return { target: { agentId: 'side-1', seq: 1 }, sent: false };
    });
    await mount();
    await openFiles('a.ts');
    const message = screen.getByRole('textbox', { name: 'Message' });

    await click(plus());
    await overlay.pick('Side Chat');
    message.focus();
    press(message, 'h');
    ready.resolve();
    await settle();

    expect(tabNames()).toEqual(['a.ts', 'Side Chat']);
    expect(selected()).toEqual(['a.ts']);
    expect(focused()).toBe('Message');
  });
});

describe('inserting a side chat quote', () => {
  it('lands in the newly activated side chat rather than the previously displayed one', async () => {
    await mount();
    panel.openTab('btw', { parentId: 'session-a', agentId: 'side-1', seq: 1 });
    panel.openTab('btw', { parentId: 'session-a', agentId: 'side-2', seq: 2 });
    panel.activateTab(panel.panelTabs.value[0]!.id);
    await settle();

    await insertSideChatQuote({
      quote: 'Milestone timeline',
      source: 'roadmap.md:L4',
      activeSessionId: client.activeSessionId,
      panel,
      insertQuote: (quote, source) => view.insertSideChatQuote(quote, source),
      onRequiresSession: vi.fn(),
    });
    await settle();

    expect(panel.panelTabs.value.find(tab => tab.id === panel.activeTabId.value)?.id).toBe(panel.panelTabs.value[1]!.id);
    expect(sideChatDrafts.get('side-2')).toBe('Milestone timeline');
    expect(sideChatDrafts.get('side-1')).toBeUndefined();
    expect((screen.getByRole('textbox', { name: 'Side chat question' }) as HTMLInputElement).value).toBe('Milestone timeline');
  });
});

const browserId = (index: number) => (panel.panelTabs.value[index]!.payload as BrowserTabPayload).browserId;

describe('the empty panel', () => {
  const launcher = () => screen.getByRole('group', { name: 'Quick open' });

  it('starts a terminal and puts the keyboard on its tab', async () => {
    await mount();
    panel.showPanel();
    await settle();

    await click(within(launcher()).getByRole('button', { name: containing('Terminal') }));
    await vi.waitFor(() => expect(tabNames()).toEqual(['zsh']));
    await settle();

    expect(focused()).toBe('zsh');
  });

  it('puts the cursor in a new side chat', async () => {
    await mount();
    panel.showPanel();
    await settle();

    await click(within(launcher()).getByRole('button', { name: containing('Side Chat') }));

    expect(client.openSideChatOn).toHaveBeenCalledExactlyOnceWith('session-a', undefined);
    expect(tabNames()).toEqual(['Side Chat']);
    expect(focused()).toBe('Side chat question');
  });

  it('puts the keyboard on the terminal of a project that has no session yet, even if Enter was held down', async () => {
    client.activeSessionId.value = null;
    const started = deferred();
    onOpenTerm = vi.fn(async () => {
      await started.promise;
      await openTerminal();
    });
    await mount();
    panel.showPanel();
    await settle();

    await click(within(launcher()).getByRole('button', { name: containing('Terminal') }));
    document.activeElement!.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', repeat: true, bubbles: true }));
    started.resolve();
    await vi.waitFor(() => expect(tabNames()).toEqual(['zsh']));
    await settle();

    expect(focused()).toBe('zsh');
  });

  it.each([
    { what: 'terminal', name: 'Terminal' },
    { what: 'side chat', name: 'Side Chat' },
  ])('leaves the keyboard alone when another session came to the front before the $what was ready', async ({ name }) => {
    client.activeSessionId.value = 'session-b';
    client.sideChatTargetsOfSession = (session: string) => (session === 'session-b' ? [{ agentId: 'side-1', seq: 1 }] : []);
    const ready = deferred();
    onOpenTerm = vi.fn(() => ready.promise);
    await mount();
    await panel.openSideChatTab();
    client.activeSessionId.value = 'session-a';
    await settle();
    panel.showPanel();
    await settle();
    client.openSideChatOn.mockImplementationOnce(async () => {
      await ready.promise;
      return { target: { agentId: 'side-a', seq: 2 }, sent: false };
    });

    await click(within(launcher()).getByRole('button', { name: containing(name) }));
    client.activeSessionId.value = 'session-b';
    await settle();
    screen.getByRole('textbox', { name: 'Message' }).focus();
    ready.resolve();
    await settle();

    expect(tabNames()[0]).toBe('Side Chat');
    expect(focused()).toBe('Message');
  });

  const userActions = [
    { when: 'clicked elsewhere', act: (message: HTMLElement) => message.dispatchEvent(new MouseEvent('pointerdown', { bubbles: true })) },
    { when: 'started typing', act: (message: HTMLElement) => press(message, 'h') },
    { when: 'switched to another window', act: () => window.dispatchEvent(new Event('blur')) },
    { when: 'covered the app', act: () => document.dispatchEvent(new Event('visibilitychange')) },
  ];

  it.each(userActions)('shows a copied page at once although the reader $when, long after a terminal was opened here', async ({ act }) => {
    const copied = deferred<BrowserState>();
    await mount();
    panel.showPanel();
    await settle();
    await click(within(launcher()).getByRole('button', { name: containing('Terminal') }));
    await vi.waitFor(() => expect(tabNames()).toEqual(['zsh']));
    panel.openTab('browser', { browserId: 'guide', title: 'Guide' } satisfies BrowserTabPayload);
    await settle();
    host.browserClone.mockReturnValueOnce(copied.promise);

    await rightClick('Guide');
    await overlay.pick('Duplicate tab');
    act(screen.getByRole('textbox', { name: 'Message' }));
    copied.resolve(pageState({ title: 'Guide copy' }));
    await settle();

    expect(tabNames()).toEqual(['zsh', 'Guide', 'Guide copy']);
    expect(selected()).toEqual(['Guide copy']);
  });

  it.each(userActions)('does not take the keyboard from a reader who has $when while the terminal started', async ({ act }) => {
    const started = deferred();
    onOpenTerm = vi.fn(async () => {
      await started.promise;
      await openTerminal();
    });
    await mount();
    panel.showPanel();
    await settle();
    await click(within(launcher()).getByRole('button', { name: containing('Terminal') }));

    const message = screen.getByRole('textbox', { name: 'Message' });
    message.focus();
    act(message);
    started.resolve();
    await vi.waitFor(() => expect(tabNames()).toEqual(['zsh']));
    await settle();

    expect(focused()).toBe('Message');
  });

  it('opens a tab for a shortcut without moving the keyboard', async () => {
    await mount();
    const message = screen.getByRole('textbox', { name: 'Message' });
    message.focus();

    await view.openLauncherTab('term');
    await settle();

    expect(tabNames()).toEqual(['zsh']);
    expect(focused()).toBe('Message');
  });
});

describe('a browser tab', () => {
  const pageOf = (index: number) => native.pages.get(browserId(index)) as BrowserPage;

  async function openBrowser(title: string, url = 'https://docs.example/guide'): Promise<void> {
    const opened = panel.openTab('browser', { browserId: `browser-${panel.panelTabs.value.length}`, title } satisfies BrowserTabPayload);
    await settle();
    (native.pages.get((opened.payload as BrowserTabPayload).browserId) as BrowserPage).show({ url, title });
    await settle();
  }

  it.each([
    { page: 'a page that is still empty', url: '', disabled: ['Reload', 'Copy URL', 'Open in external browser'] },
    { page: 'a local file', url: 'file:///repo/index.html', disabled: ['Open in external browser'] },
    { page: 'a website', url: 'https://docs.example/guide', disabled: [] },
  ])('offers what makes sense for $page', async ({ url, disabled }) => {
    await mount();
    await openFiles('a.ts');
    await openBrowser('Guide', url);
    await openFiles('b.ts');

    await rightClick('Guide');

    expect(overlay.disabled()).toEqual(disabled);
    expect(overlay.labels()).toEqual([
      'New tab to the right', 'Reload', 'Duplicate tab', 'Rename tab', 'Copy URL', 'Open in external browser', 'Mute tab',
      'Fork session', 'Close tab', 'Close other tabs', 'Close tabs to the right',
    ]);
  });

  it('offers to close other tabs only where there are some', async () => {
    await mount();
    await openBrowser('Guide');
    await rightClick('Guide');
    expect(overlay.disabled()).toEqual(['Close other tabs', 'Close tabs to the right']);

    await openBrowser('News');
    await rightClick('News');
    expect(overlay.disabled()).toEqual(['Close tabs to the right']);
    await rightClick('Guide');
    expect(overlay.disabled()).toEqual([]);
  });

  it('returns to the tab when its menu is left with Escape and keeps the page that is shown', async () => {
    await mount();
    await openBrowser('Guide');
    await openBrowser('News');
    screen.getByRole('textbox', { name: 'Message' }).focus();

    await rightClick('Guide');
    await overlay.leave('escape');
    await vi.waitFor(() => expect(focused()).toBe('Guide'));
    press(document.activeElement!, 'Home');
    await settle();

    expect(selected()).toEqual(['News']);
    expect(overlay.shown.menu).toBeNull();
  });

  it('does nothing when the tab went away while its menu was open', async () => {
    await mount();
    await openBrowser('Guide');
    await openBrowser('News');
    await rightClick('Guide');
    panel.closeTab(panel.panelTabs.value[0]!.id);
    await settle();

    await overlay.pick('Reload');

    expect(tabNames()).toEqual(['News']);
    expect(warningsStore().warnings).toEqual([]);
  });

  it('keeps a name the reader gave it until that name is cleared', async () => {
    await mount();
    await openBrowser('Guide');
    await openBrowser('News');

    await rightClick('Guide');
    await overlay.pick('Rename tab');
    expect(overlay.shown.dialog).toMatchObject({ title: 'Rename tab', confirmLabel: 'Save', input: { label: 'Tab name', value: 'Guide' } });
    await overlay.answer('confirm', 'My docs');
    expect(overlay.shown.dialog).toBeNull();
    expect(tabNames()).toEqual(['My docs', 'News']);

    await rightClick('My docs');
    await overlay.pick('Rename tab');
    expect(overlay.shown.dialog?.input?.value).toBe('My docs');
    await overlay.answer('cancel', 'Something else');
    expect(overlay.shown.dialog).toBeNull();
    expect(tabNames()).toEqual(['My docs', 'News']);

    await rightClick('My docs');
    await overlay.pick('Rename tab');
    await overlay.answer('confirm', '');
    expect(tabNames()).toEqual(['Guide', 'News']);
  });

  it.each([
    { label: 'Copy URL', action: 'copy-url' },
    { label: 'Open in external browser', action: 'open-external' },
  ])('"$label" acts on the tab whose menu was opened', async ({ label, action }) => {
    await mount();
    await openBrowser('Guide');
    await openBrowser('News');

    await rightClick('Guide');
    await overlay.pick(label);

    expect(host.browserTabCommand).toHaveBeenCalledExactlyOnceWith({ browserId: browserId(0), action });
    expect(selected()).toEqual(['News']);
  });

  it('mutes one tab and offers to unmute that one only', async () => {
    await mount();
    await openBrowser('Guide');
    await openBrowser('News');

    await rightClick('Guide');
    await overlay.pick('Mute tab');
    await rightClick('News');
    expect(overlay.labels()).toContain('Mute tab');
    await rightClick('Guide');
    await overlay.pick('Unmute tab');

    expect(host.browserTabCommand.mock.calls.map(([request]) => request)).toEqual([
      { browserId: browserId(0), action: 'mute' },
      { browserId: browserId(0), action: 'unmute' },
    ]);
    await rightClick('Guide');
    expect(overlay.labels()).toContain('Mute tab');
  });

  it('reloads the page of the tab whose menu was opened', async () => {
    await mount();
    await openBrowser('Guide');
    await openBrowser('News');

    await rightClick('Guide');
    await overlay.pick('Reload');

    expect(pageOf(0).reload).toHaveBeenCalledOnce();
    expect(pageOf(1).reload).not.toHaveBeenCalled();
  });

  it('opens an empty tab right after it, ready for an address', async () => {
    await mount();
    await openBrowser('Guide');
    await openFiles('a.ts');

    await rightClick('Guide');
    await overlay.pick('New tab to the right');

    expect(tabNames()).toEqual(['Guide', 'Browser', 'a.ts']);
    expect(selected()).toEqual(['Browser']);
    expect(focused()).toBe(`Address of ${browserId(1)}`);
  });

  it('puts a copy of the page next to it', async () => {
    await mount();
    await openBrowser('Guide');
    await openFiles('a.ts');

    await rightClick('Guide');
    await overlay.pick('Duplicate tab');

    expect(tabNames()).toEqual(['Guide', 'Guide copy', 'a.ts']);
    expect(host.browserClone).toHaveBeenCalledExactlyOnceWith(browserId(0), browserId(1));
    expect(browserId(1)).not.toBe(browserId(0));
    expect(panel.activeTabId.value).toBe(panel.panelTabs.value[1]!.id);
    await rightClick('Guide copy');
    expect(overlay.disabled()).toEqual([]);
  });

  it('leaves the reader where they went while the copy was made', async () => {
    const copied = deferred<BrowserState>();
    host.browserClone.mockReturnValueOnce(copied.promise);
    await mount();
    await openBrowser('Guide');
    await openFiles('a.ts', 'b.ts');
    await rightClick('Guide');
    await overlay.pick('Duplicate tab');

    await click(tab('a.ts'));
    copied.resolve(pageState({ url: 'https://docs.example/guide', title: 'Guide copy' }));
    await settle();

    expect(tabNames()).toEqual(['Guide', 'Guide copy', 'a.ts', 'b.ts']);
    expect(selected()).toEqual(['a.ts']);
  });

  it.each([
    { when: 'the original was closed', leave: () => click(closeButton('Guide')) },
    { when: 'the reader went to another session', leave: async () => { client.activeSessionId.value = 'session-b'; await settle(); } },
  ])('throws the copy away when $when before it was ready', async ({ leave }) => {
    const copied = deferred<BrowserState>();
    host.browserClone.mockReturnValueOnce(copied.promise);
    await mount();
    await openBrowser('Guide');
    await openFiles('a.ts');
    await rightClick('Guide');
    await overlay.pick('Duplicate tab');

    await leave();
    const before = panel.panelTabs.value.map(item => item.id);
    copied.resolve(pageState({ title: 'Guide copy' }));
    await settle();

    expect(panel.panelTabs.value.map(item => item.id)).toEqual(before);
    expect(host.browserClose).toHaveBeenCalledExactlyOnceWith(host.browserClone.mock.calls[0]![1]);
  });

  it('forks the session with the chosen page in front', async () => {
    await mount();
    await openBrowser('Guide');
    await openBrowser('News');

    await rightClick('Guide');
    await overlay.pick('Fork session');

    expect(selected()).toEqual(['Guide']);
    expect(tabNames()).toEqual(['Guide', 'News']);
    expect(client.forkSession).toHaveBeenCalledExactlyOnceWith('session-a');
  });

  it.each([
    { action: 'Close tab', left: ['Guide', 'c.ts'], now: 'c.ts' },
    { action: 'Close other tabs', left: ['News'], now: 'News' },
    { action: 'Close tabs to the right', left: ['Guide', 'News'], now: 'News' },
  ])('"$action" leaves $left', async ({ action, left, now }) => {
    await mount();
    await openBrowser('Guide');
    await openBrowser('News');
    await openFiles('c.ts');
    await click(tab('News'));

    await rightClick('News');
    await overlay.pick(action);

    expect(tabNames()).toEqual(left);
    expect(selected()).toEqual([now]);
    expect(focused()).toBe(now);
  });

  it('leaves the keyboard on the tab whose menu closed the ones to its right', async () => {
    await mount();
    await openBrowser('Guide');
    await openBrowser('News');
    await openFiles('c.ts');
    await click(tab('Guide'));

    await rightClick('News');
    await overlay.pick('Close tabs to the right');

    expect(tabNames()).toEqual(['Guide', 'News']);
    expect(selected()).toEqual(['Guide']);
    expect(focused()).toBe('News');
  });

  it('says so when the browser refuses an action', async () => {
    const gone = new Error('the page has gone');
    host.browserTabCommand.mockRejectedValueOnce(gone);
    expectFailure('browser-tab-action', gone);
    await mount();
    await openBrowser('Guide');

    await rightClick('Guide');
    const before = warningsStore().warnings.length;
    await overlay.pick('Copy URL');

    expect(warningsStore().warnings.slice(before).map(warning => warning.title)).toEqual(['Tab action failed']);
    expect(tabNames()).toEqual(['Guide']);
  });

  it.each([
    { status: 'running' as const, says: 'Agent is controlling this tab' },
    { status: 'paused' as const, says: 'Waiting for you to continue' },
    { status: 'unknown' as const, says: 'Connection lost; control status unknown' },
  ])('says who is in charge of the page while control is $status', async ({ status, says }) => {
    await mount();
    await openBrowser('Guide');
    panel.openTab('browser', { browserId: 'agent-page', title: 'Shop', controlled: { leaseId: 'lease', turnId: 'turn', status } } satisfies BrowserTabPayload);
    await settle();

    expect(within(tab('Shop')).getByRole('img').getAttribute('aria-label')).toBe(says);
    expect(within(tab('Guide')).queryAllByRole('img')).toEqual([]);
  });

  it('answers the reload and address shortcuts only while it is on screen', async () => {
    await mount();
    await openBrowser('Guide');
    await openBrowser('News');
    expect(await view.browserShortcut('reload')).toBe(true);
    expect(pageOf(1).reload).toHaveBeenCalledOnce();
    expect(pageOf(0).reload).not.toHaveBeenCalled();
    expect(await view.browserShortcut('focus-address')).toBe(true);
    expect(focused()).toBe(`Address of ${browserId(1)}`);

    await openFiles('a.ts');
    expect(await view.browserShortcut('reload')).toBe(false);
    await click(tab('News'));
    panel.hidePanel();
    await settle();
    expect(await view.browserShortcut('focus-address')).toBe(false);
    expect(pageOf(1).reload).toHaveBeenCalledOnce();

    expect(await view.browserShortcut('new-tab')).toBe(true);
    await settle();
    expect(tabNames()).toEqual(['Guide', 'News', 'a.ts', 'Browser']);
  });

  it('leaves its shortcuts to the web browser when the app runs inside one', async () => {
    await mount({ desktop: false });
    await openFiles('a.ts');
    expect(await view.browserShortcut('new-tab')).toBe(false);
    expect(await view.browserShortcut('reload')).toBe(false);
    expect(panel.panelTabs.value.map(item => item.type)).toEqual(['file']);
  });

  it('opens a link from the conversation in a tab of its own', async () => {
    await mount();
    await openBrowser('Guide');

    await view.openBrowserUrl('https://news.example/today');

    expect(tabNames()).toEqual(['Guide', 'Browser']);
    expect(pageOf(1).navigateTo).toHaveBeenCalledExactlyOnceWith('https://news.example/today');
    expect(pageOf(0).navigateTo).not.toHaveBeenCalled();
  });
});
