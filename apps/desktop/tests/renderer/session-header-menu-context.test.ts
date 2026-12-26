import { createRenderer, defineComponent, h, nextTick, ref, ssrContextKey } from 'vue';
import { afterEach, expect, it, vi } from 'vitest';
import { deferred } from '@moonshot-ai/testkit/fixtures';
import { copyTextToClipboard } from '../../src/renderer/core/lib';
import ChatHeader from '../../src/renderer/components/chat/ChatHeader.vue';
import type { BrowserOverlayMenuRegistration } from '../../src/renderer/lib/browserOverlayMenu';
const mocks = vi.hoisted(() => ({ client: {} as Record<string, unknown>, archive: vi.fn(), reload: vi.fn(), fork: vi.fn(), exportSession: vi.fn(), registration: null as BrowserOverlayMenuRegistration | null, sessionLinks: true }));
vi.mock('vue-i18n',()=>({useI18n:()=>({t:(k:string)=>k})}));
const overlayOpen = ref(false);
const sessionArchived = ref(false);
const showOverlay = vi.fn<(labels: string[]) => void>();
vi.mock('../../src/renderer/lib/browserOverlayMenu', () => ({
  registerBrowserOverlayMenu(registration: BrowserOverlayMenuRegistration) {
    mocks.registration = registration;
    return {
      available: true,
      open: overlayOpen,
      close() { overlayOpen.value = false; },
      refresh() {
        if (overlayOpen.value) showOverlay(registration.items().flatMap(item => item.kind === 'item' ? [item.label] : []));
      },
    };
  },
}));
vi.mock('../../src/renderer/core/lib',async(importOriginal)=>({sessionLink:(await importOriginal<typeof import('../../src/renderer/core/lib')>()).sessionLink,copyTextToClipboard:vi.fn(),sessionLinksSupported:()=>mocks.sessionLinks,isMacosDesktop:true,safeGetJson:vi.fn(()=>null),safeSetJson:vi.fn(),STORAGE_KEYS:{shortcutOverrides:'kimi.shortcutOverrides'}}));
vi.mock('../../src/renderer/core/composables',()=>({useSidebarTabs:()=>({sidebarTabs:ref(false)})}));
vi.mock('../../src/renderer/features',()=>({OpenInMenu:{}}));
vi.mock('../../src/renderer/client/contracts',()=>({track(){}}));
vi.mock('../../src/renderer/client/composables',()=>({useWorkspaceViews:()=>({visibleWorkspace:ref(null),activePanelRoot:ref(''),isLocalWorkspace:ref(true)}),useSessionViews:()=>({activeSessionTitle:ref('A'),activeSessionPinned:ref(false),activeSessionArchived:sessionArchived}),useSessionActions:()=>({forkSession:mocks.fork,reloadSession:mocks.reload}),useSessionToasts:()=>({archiveSessionWithToast:mocks.archive,restoreSessionWithToast:vi.fn(),exportSessionWithToast:mocks.exportSession}), useConversationStatus: () => ({ gitInfo: mocks.client.gitInfo, status: mocks.client.status }), useActiveSession: () => ({ activeSessionEnvironment: mocks.client.activeSessionEnvironment, activeSessionId: mocks.client.activeSessionId }) }));
vi.mock('../../src/renderer/client/stores',()=>({sessionListStore:()=>({renameSession:vi.fn()})}));
vi.mock('../../src/renderer/client/panel',()=>({panelApiKey:Symbol()}));
vi.mock('../../src/renderer/composables/useNativeTerminal',()=>({useNativeTerminal:()=>({})}));
vi.mock('../../src/renderer/ui',()=>({Icon:{},IconButton:{},isImeKeyEvent:()=>false,Menu:{},MenuItem:{},Tooltip:{}}));
interface HostNode {
  tag?: string;
  children: HostNode[];
  props: Record<string, unknown>;
  parent?: HostNode;
}
const renderer = createRenderer<HostNode, HostNode>({
  patchProp: (node, key, _previous, next) => { node.props[key] = next; },
  insert: (node, parent) => { node.parent = parent; parent.children.push(node); },
  remove: () => {},
  createElement: (tag) => ({ tag, children: [], props: {}, select() {}, getBoundingClientRect: () => ({ x: 0, y: 0, width: 400, height: 30 }) }),
  createText: () => ({ children: [], props: {} }),
  createComment: () => ({ children: [], props: {} }),
  setText: () => {}, setElementText: () => {},
  parentNode: (node) => node.parent ?? null, nextSibling: () => null,
  setScopeId: () => {},
});
afterEach(() => {
  sessionArchived.value = false;
  vi.clearAllMocks();
  vi.unstubAllGlobals();
});


it('rejects old session menu actions after switching and reopening another context', async () => {
  const client = { activeSessionId: ref('A'), activeSessionEnvironment: ref('local'), status: ref({}), gitInfo: ref(null), gitDiffStats: ref(null), activePullRequest: ref(null) };
  mocks.client = client;
  vi.stubGlobal('document', { removeEventListener() {} });
  vi.stubGlobal('window', { removeEventListener() {} });
  const app = renderer.createApp(defineComponent(() => {
    (ChatHeader as unknown as { setup: (props: unknown, context: unknown) => unknown }).setup({}, { expose() {}, emit() {} });
    return () => h('div');
  }));
  app.provide(ssrContextKey, {});
  app.mount({ children: [], props: {} });
  const menu = mocks.registration!;
  const archiveId = () => {
    const item = menu.items().find(item => item.kind === 'item' && item.label === 'header.archiveSession');
    if (item?.kind !== 'item') throw new Error('Missing archive action');
    return item.id;
  };
  const oldId = archiveId();
  client.activeSessionId.value = 'B';
  await nextTick();
  const newId = archiveId();
  menu.onSelect(oldId);
  expect(mocks.archive).not.toHaveBeenCalled();
  menu.onSelect(newId);
  expect(mocks.archive).toHaveBeenCalledExactlyOnceWith('B');
  client.activeSessionId.value = 'A';
  await nextTick();
  menu.onSelect(oldId);
  expect(mocks.archive).toHaveBeenCalledTimes(1);
  app.unmount();
});

function mountHeader() {
  const emit = vi.fn();
  const client = {
    activeSessionId: ref('A'),
    activeSessionEnvironment: ref('local'), status: ref({}), gitInfo: ref(null), gitDiffStats: ref(null),
    activePullRequest: ref(null),
  };
  mocks.client = client;
  vi.stubGlobal('document', { addEventListener() {}, removeEventListener() {} });
  vi.stubGlobal('window', { addEventListener() {}, removeEventListener() {} });
  const app = renderer.createApp(defineComponent(() => {
    (ChatHeader as unknown as { setup: (props: unknown, context: unknown) => unknown }).setup({}, { expose() {}, emit });
    return () => h('div');
  }));
  app.provide(ssrContextKey, {});
  app.mount({ children: [], props: {} });
  return { app, emit, fork: mocks.fork, exportSession: mocks.exportSession, menu: mocks.registration!, activeSessionId: client.activeSessionId };
}

function actionId(menu: BrowserOverlayMenuRegistration, label: string) {
  const item = menu.items().find(item => item.kind === 'item' && item.label === label);
  if (item?.kind !== 'item') throw new Error(`Missing menu action ${label}`);
  return item.id;
}

it('groups session actions and keeps copy items open', () => {
  const { app, menu } = mountHeader();
  try {
    const items = menu.items();
    expect(items.map(item => item.kind === 'item' ? [item.label, item.keepOpen] : item.kind)).toEqual([
      ['header.renameSession', undefined],
      ['header.pinSession', undefined],
      ['header.forkSession', undefined],
      'separator',
      ['header.copyAll', true],
      ['header.copyFinalSummary', true],
      ['header.copySessionId', true],
      ['header.copySessionLink', true],
      ['header.exportSession', undefined],
      ['header.reloadSession', undefined],
      'separator',
      ['header.archiveSession', undefined],
      'separator',
      ['header.customizeSessionInfo', undefined],
    ]);
    const ids = items.flatMap(item => item.kind === 'item' ? [item.id] : []);
    expect(new Set(ids).size).toBe(ids.length);
  } finally {
    app.unmount();
  }
});

it('dispatches the action selected by its label in the current session', async () => {
  const { app, menu, activeSessionId, emit, fork, exportSession } = mountHeader();
  const select = (label: string) => menu.onSelect(actionId(menu, label));
  try {
    activeSessionId.value = 'B';
    await nextTick();
    select('header.pinSession');
    select('header.forkSession');
    expect(fork).toHaveBeenCalledExactlyOnceWith('B');
    select('header.exportSession');
    expect(exportSession).toHaveBeenCalledExactlyOnceWith('B');
    select('header.copyAll');
    select('header.copyFinalSummary');
    expect(emit.mock.calls).toEqual([
      ['togglePin', 'B'],
      ['copyAll', expect.any(Function)],
      ['copyFinalSummary', expect.any(Function)],
    ]);
    overlayOpen.value = true;
    await nextTick();
    select('header.renameSession');
    expect(overlayOpen.value).toBe(false);
  } finally {
    app.unmount();
  }
});

it('copies the raw ID and link separately and ignores obsolete ID actions after switching sessions', async () => {
  vi.mocked(copyTextToClipboard).mockResolvedValue(true);
  const { app, menu, activeSessionId } = mountHeader();
  vi.useFakeTimers();
  try {
    const oldId = actionId(menu, 'header.copySessionId');
    activeSessionId.value = 'B';
    await nextTick();
    menu.onSelect(oldId);
    await vi.runAllTimersAsync();
    expect(copyTextToClipboard).not.toHaveBeenCalled();
    menu.onSelect(actionId(menu, 'header.copySessionId'));
    await vi.runAllTimersAsync();
    expect(copyTextToClipboard).toHaveBeenCalledExactlyOnceWith('B');
    menu.onSelect(actionId(menu, 'header.copySessionLink'));
    await vi.runAllTimersAsync();
    expect(vi.mocked(copyTextToClipboard).mock.calls).toEqual([['B'], ['kimi-code://sessions/B']]);

    activeSessionId.value = 'A';
    await nextTick();
    menu.onSelect(oldId);
    await vi.runAllTimersAsync();
    expect(copyTextToClipboard).toHaveBeenCalledTimes(2);
  } finally {
    app.unmount();
    vi.useRealTimers();
  }
});

it('copies the session deep link from the menu', () => {
  vi.mocked(copyTextToClipboard).mockResolvedValue(true);
  const { app, menu } = mountHeader();
  menu.onSelect(actionId(menu, 'header.copySessionLink'));
  expect(copyTextToClipboard).toHaveBeenCalledExactlyOnceWith('kimi-code://sessions/A');
  app.unmount();
});

it('copies the current session link and ignores old menu selections across A → B → A', async () => {
  vi.mocked(copyTextToClipboard).mockResolvedValue(true);
  const { app, menu, activeSessionId } = mountHeader();
  const copyAction = () => actionId(menu, 'header.copySessionLink');
  try {
    const originalA = copyAction();
    activeSessionId.value = 'B';
    await nextTick();
    const fromB = copyAction();
    menu.onSelect(originalA);
    expect(copyTextToClipboard).not.toHaveBeenCalled();
    menu.onSelect(fromB);
    expect(copyTextToClipboard).toHaveBeenCalledExactlyOnceWith('kimi-code://sessions/B');

    activeSessionId.value = 'A';
    await nextTick();
    const reopenedA = copyAction();
    menu.onSelect(fromB);
    menu.onSelect(originalA);
    expect(copyTextToClipboard).toHaveBeenCalledTimes(1);
    menu.onSelect(reopenedA);
    expect(vi.mocked(copyTextToClipboard).mock.calls).toEqual([
      ['kimi-code://sessions/B'],
      ['kimi-code://sessions/A'],
    ]);
  } finally {
    app.unmount();
  }
});

it('does not tell B that its link was copied when the clipboard finishes copying A', async () => {
  const copyingA = deferred<boolean>();
  vi.mocked(copyTextToClipboard).mockReturnValueOnce(copyingA.promise).mockResolvedValueOnce(true);
  const { app, menu, activeSessionId } = mountHeader();
  const copyLink = () => menu.onSelect(actionId(menu, 'header.copySessionLink'));
  vi.useFakeTimers();
  try {
    overlayOpen.value = true;
    await nextTick();
    copyLink();
    activeSessionId.value = 'B';
    await nextTick();
    overlayOpen.value = true;
    await nextTick();

    showOverlay.mockClear();
    copyingA.resolve(true);
    await vi.runAllTimersAsync();
    expect(showOverlay).not.toHaveBeenCalledWith(expect.arrayContaining(['header.copied']));

    copyLink();
    await vi.runAllTimersAsync();
    expect(showOverlay).toHaveBeenCalledWith(expect.arrayContaining(['header.copied']));
    expect(copyTextToClipboard).toHaveBeenLastCalledWith('kimi-code://sessions/B');
  } finally {
    app.unmount();
    vi.useRealTimers();
  }
});

it('leaves the session link out of the menu when this build cannot open session links', () => {
  mocks.sessionLinks = false;
  try {
    const { app, menu } = mountHeader();
    expect(menu.items().some(item => item.kind === 'item' && item.label === 'header.copySessionLink')).toBe(false);
    vi.mocked(copyTextToClipboard).mockResolvedValue(true);
    menu.onSelect(actionId(menu, 'header.copySessionId'));
    expect(copyTextToClipboard).toHaveBeenCalledExactlyOnceWith('A');
    app.unmount();
  } finally {
    mocks.sessionLinks = true;
  }
});

it('reloads the session from the menu and hides the item when archived', async () => {
  const { app, menu } = mountHeader();
  const reloadId = () => {
    const item = menu.items().find(item => item.kind === 'item' && item.label === 'header.reloadSession');
    return item?.kind === 'item' ? item.id : undefined;
  };
  const id = reloadId();
  expect(id).toBeDefined();
  menu.onSelect(id!);
  expect(mocks.reload).toHaveBeenCalledExactlyOnceWith('A');
  sessionArchived.value = true;
  await nextTick();
  expect(reloadId()).toBeUndefined();
  app.unmount();
});
