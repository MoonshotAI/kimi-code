import { createRenderer, defineComponent, h, nextTick, ref, ssrContextKey } from 'vue';
import { afterEach, expect, it, vi } from 'vitest';
import { deferred } from '@moonshot-ai/testkit/fixtures';
import { copyTextToClipboard } from '@moonshot-ai/app-core/lib';
import ChatHeader from '../../src/renderer/components/chat/ChatHeader.vue';
import type { BrowserOverlayMenuRegistration } from '../../src/renderer/lib/browserOverlayMenu';
const mocks = vi.hoisted(() => ({ client: null as unknown, archive: vi.fn(), reload: vi.fn(), registration: null as BrowserOverlayMenuRegistration | null, sessionLinks: true }));
vi.mock('vue-i18n',()=>({useI18n:()=>({t:(k:string)=>k})}));
const overlayOpen = ref(false);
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
vi.mock('@moonshot-ai/app-core/lib',async(importOriginal)=>({sessionLink:(await importOriginal<typeof import('@moonshot-ai/app-core/lib')>()).sessionLink,copyTextToClipboard:vi.fn(),sessionLinksSupported:()=>mocks.sessionLinks,isMacosDesktop:true,safeGetJson:vi.fn(()=>null),safeSetJson:vi.fn(),STORAGE_KEYS:{shortcutOverrides:'kimi.shortcutOverrides'}}));
vi.mock('@moonshot-ai/app-core/composables',()=>({useSidebarTabs:()=>({sidebarTabs:ref(false)})}));
vi.mock('@moonshot-ai/app-components',()=>({OpenInMenu:{}}));
vi.mock('@moonshot-ai/app-client/contracts',()=>({track(){}}));
vi.mock('@moonshot-ai/app-client/client',()=>({useKimiWebClient:()=>mocks.client}));
vi.mock('@moonshot-ai/app-client/composables',()=>({useWorkspaceViews:()=>({activePanelRoot:ref(''),isLocalWorkspace:ref(true)}),useSessionViews:()=>({activeSessionTitle:ref('A'),activeSessionPinned:ref(false)})}));
vi.mock('@moonshot-ai/app-client/panel',()=>({panelApiKey:Symbol()}));
vi.mock('../../src/renderer/composables/useNativeTerminal',()=>({useNativeTerminal:()=>({})}));
vi.mock('@moonshot-ai/app-ui',()=>({Icon:{},IconButton:{},isImeKeyEvent:()=>false,Menu:{},MenuItem:{},Tooltip:{}}));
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
afterEach(() => { vi.clearAllMocks(); });


it('rejects old session menu actions after switching and reopening another context', async () => {
  const client = { activeSessionId: ref('A'), activeSessionArchived: ref(false), visibleWorkspace: ref(null), activeSessionEnvironment: ref('local'), status: ref({}), gitInfo: ref(null), gitDiffStats: ref(null), activePullRequest: ref(null), archiveSessionWithToast: mocks.archive };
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
  const client = { activeSessionId: ref('A'), activeSessionArchived: ref(false), visibleWorkspace: ref(null), activeSessionEnvironment: ref('local'), status: ref({}), gitInfo: ref(null), gitDiffStats: ref(null), activePullRequest: ref(null), archiveSessionWithToast: mocks.archive, reloadSession: mocks.reload };
  mocks.client = client;
  vi.stubGlobal('document', { addEventListener() {}, removeEventListener() {} });
  vi.stubGlobal('window', { addEventListener() {}, removeEventListener() {} });
  const app = renderer.createApp(defineComponent(() => {
    (ChatHeader as unknown as { setup: (props: unknown, context: unknown) => unknown }).setup({}, { expose() {}, emit() {} });
    return () => h('div');
  }));
  app.provide(ssrContextKey, {});
  app.mount({ children: [], props: {} });
  return { app, menu: mocks.registration!, activeSessionId: client.activeSessionId };
}

it('groups session actions and keeps copy items open', () => {
  const { app, menu } = mountHeader();
  const items = menu.items();
  const itemIds = items.filter(item => item.kind === 'item').map(item => {
    if (item.kind !== 'item') throw new Error('expected item');
    return item.id.slice(item.id.indexOf(':') + 1);
  });
  expect(itemIds).toEqual(['rename', 'pin', 'fork', 'copy-all', 'copy-summary', 'copy-id', 'copy-link', 'export', 'reload', 'archive']);
  expect(items.filter(item => item.kind === 'separator')).toHaveLength(2);
  for (const item of items) {
    if (item.kind !== 'item') continue;
    const action = item.id.slice(item.id.indexOf(':') + 1);
    if (action === 'copy-all' || action === 'copy-summary' || action === 'copy-id' || action === 'copy-link') {
      expect(item.keepOpen).toBe(true);
    } else {
      expect(item.keepOpen).toBeUndefined();
    }
  }
  app.unmount();
});

it('copies the session deep link from the menu', () => {
  vi.mocked(copyTextToClipboard).mockResolvedValue(true);
  const { app, menu } = mountHeader();
  const item = menu.items().find(item => item.kind === 'item' && item.label === 'header.copySessionLink');
  if (item?.kind !== 'item') throw new Error('Missing copy link action');
  menu.onSelect(item.id);
  expect(copyTextToClipboard).toHaveBeenCalledExactlyOnceWith('kimi-code://sessions/A');
  app.unmount();
});

it('copies the current session link and ignores old menu selections across A → B → A', async () => {
  vi.mocked(copyTextToClipboard).mockResolvedValue(true);
  const { app, menu, activeSessionId } = mountHeader();
  const copyAction = () => {
    const item = menu.items().find(item => item.kind === 'item' && item.label === 'header.copySessionLink');
    if (item?.kind !== 'item') throw new Error('Missing copy link action');
    return item.id;
  };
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
  const copyLink = () => {
    const item = menu.items().find(item => item.kind === 'item' && item.label === 'header.copySessionLink');
    if (item?.kind !== 'item') throw new Error('Missing copy link action');
    menu.onSelect(item.id);
  };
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
    expect(menu.items().some(item => item.kind === 'item' && item.label === 'header.copySessionId')).toBe(true);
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
  (mocks.client as { activeSessionArchived: { value: boolean } }).activeSessionArchived.value = true;
  await nextTick();
  expect(reloadId()).toBeUndefined();
  app.unmount();
});
