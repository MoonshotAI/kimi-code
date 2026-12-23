import { deferred } from '@moonshot-ai/testkit/fixtures';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { effectScope, nextTick, ref, type EffectScope } from 'vue';
import { initClientApi, resetClientApi } from '../../../src/renderer/client/client/api';
import type { SideChatTarget } from '../../../src/renderer/client/client';
import { usePanelTabs, type PanelTab } from '../../../src/renderer/client/composables';
import type { BtwTabPayload, FileTabPayload, PluginTabPayload } from '../../../src/renderer/client/panel';
import { destroyPanelBtwTab } from '../../../src/renderer/client/panel/panelPersistence';
import { createFakeKimiWebApi, showOnlyWorkspace } from '../../../src/renderer/client/testing';

const active = ref<string | null>('chat-1');
let sideChats: Record<string, SideChatTarget[]>;
let removed: string[];
let scope: EffectScope;
let panel: ReturnType<typeof usePanelTabs>;
let startSessionAndOpenSideChat: ReturnType<typeof vi.fn>;
let disk: Parameters<typeof usePanelTabs>[0]['storage'];

const nameOf = ({ type, payload }: PanelTab): string => {
  const { path, title, agentId } = (payload ?? {}) as Partial<FileTabPayload & PluginTabPayload & BtwTabPayload>;
  return path ?? title ?? agentId ?? type;
};
const shown = () => panel.panelTabs.value.map(nameOf);
const selected = () => panel.panelTabs.value.filter(tab => tab.id === panel.activeTabId.value).map(nameOf);
const openFile = (path: string) => panel.openTab('file', { path });
const openSide = (agentId: string) => panel.openTab('btw', { parentId: active.value!, agentId, seq: 1 } satisfies BtwTabPayload);

async function openChat(id: string | null): Promise<void> {
  active.value = id;
  await nextTick();
}

function startApp(): void {
  scope = effectScope();
  panel = scope.run(() => usePanelTabs({
    client: {
      turns: ref([]),
      activeAppTasks: ref([]),
      activeSessionId: active,
      auxiliaryConversations: { getEntry: () => undefined, activate() {}, deactivate() {}, loadOlder: async () => {} },
      getFileUrl: (id: string) => id,
      getSessionMediaUrl: (_session: string, id: string) => id,
      findBashCommandForTask: () => undefined,
      getDraftPromotion: () => null,
      startSessionAndOpenSideChat,
      openSideChatOn: async () => ({ target: null, sent: false }),
      closeSideChat() {},
      sideChatTargetsOfSession: (session: string) => sideChats[session] ?? [],
    } as never,
    sideWidth: ref(240),
    t: (key: string) => key,
    storage: disk,
    onTabRemoved: tab => removed.push(nameOf(tab)),
  }))!;
}

beforeEach(() => {
  initClientApi(createFakeKimiWebApi());
  showOnlyWorkspace('w1');
  active.value = 'chat-1';
  sideChats = {};
  removed = [];
  disk = undefined;
  startSessionAndOpenSideChat = vi.fn(async () => null);
  startApp();
});

afterEach(() => {
  scope.stop();
  showOnlyWorkspace(null);
  resetClientApi();
});

describe('panels of a plugin that was turned off', () => {
  const openPlugin = (pluginId: string, panelId: string) => panel.openPluginPanel({ pluginId, panelId, title: `${pluginId}/${panelId}` });

  it('close in this conversation and in the ones left behind, and other tabs stay', async () => {
    openFile('a.ts');
    panel.openFilesPanel();
    openPlugin('notes', 'list');
    openPlugin('clock', 'main');
    await openChat('chat-2');
    openFile('b.ts');
    openPlugin('notes', 'board');
    openPlugin('notes', 'list');
    openFile('c.ts');
    openFile('d.ts');
    panel.activateTab(panel.panelTabs.value[1]!.id);
    await openChat('chat-3');
    openPlugin('notes', 'list');
    await openChat('chat-1');

    panel.closePluginPanels('notes');
    expect(shown()).toEqual(['a.ts', 'files', 'clock/main']);
    await openChat('chat-2');
    expect(shown()).toEqual(['b.ts', 'c.ts', 'd.ts']);
    expect(selected()).toEqual(['c.ts']);
    expect(panel.panelVisible.value).toBe(true);
    await openChat('chat-3');
    expect(shown()).toEqual([]);
    expect(panel.panelVisible.value).toBe(false);
  });

  it('close only the panel that is gone and keep the chosen tab', async () => {
    openPlugin('notes', 'board');
    openPlugin('notes', 'list');
    openFile('a.ts');
    openFile('b.ts');
    panel.activateTab(panel.panelTabs.value[2]!.id);
    await openChat('chat-2');
    openPlugin('notes', 'board');
    panel.closePluginPanels('notes', 'board');
    expect(shown()).toEqual([]);
    await openChat('chat-1');
    expect(shown()).toEqual(['notes/list', 'a.ts', 'b.ts']);
    expect(selected()).toEqual(['a.ts']);
  });

  it('do not come back in a conversation that is opened after a restart', async () => {
    const saved = new Map<string, string>();
    disk = {
      get length() { return saved.size; },
      key: index => [...saved.keys()][index] ?? null,
      getItem: key => saved.get(key) ?? null,
      setItem: (key, value) => { saved.set(key, value); },
      removeItem: (key) => { saved.delete(key); },
    };
    scope.stop();
    startApp();
    openFile('a.ts');
    openPlugin('notes', 'list');
    await openChat('chat-2');
    panel.closePluginPanels('notes');

    scope.stop();
    startApp();
    await openChat('chat-1');
    expect(shown()).toEqual(['a.ts']);
  });
});

describe('a side chat removed while its conversation is in the background', () => {
  const targets = (...ids: string[]) => ids.map(agentId => ({ agentId, seq: 1 }) as SideChatTarget);

  async function leaveWith(selectedIndex: number): Promise<void> {
    sideChats['chat-1'] = targets('side-1', 'side-2');
    openSide('side-1');
    openSide('side-2');
    openFile('a.ts');
    openFile('b.ts');
    panel.activateTab(panel.panelTabs.value[selectedIndex]!.id);
    await openChat('chat-2');
    sideChats['chat-1'] = targets('side-2');
  }

  it.each([
    ['its neighbour is chosen', 0, 'side-2'],
    ['the chosen tab stays chosen', 2, 'a.ts'],
  ])('is gone on return and %s', async (_name, index, expected) => {
    await leaveWith(index);
    expect(destroyPanelBtwTab('chat-1', 'side-1')).toBe(true);
    expect(removed).toEqual(['side-1']);
    await openChat('chat-1');
    expect(shown()).toEqual(['side-2', 'a.ts', 'b.ts']);
    expect(selected()).toEqual([expected]);
    expect(panel.panelVisible.value).toBe(true);
  });

  it('leaves the panel closed when it was the only tab', async () => {
    sideChats['chat-1'] = targets('side-1');
    openSide('side-1');
    await openChat('chat-2');
    openSide('side-9');
    expect(destroyPanelBtwTab('chat-1', 'side-1')).toBe(true);
    expect(shown()).toEqual(['side-9']);
    sideChats['chat-1'] = [];
    await openChat('chat-1');
    expect(shown()).toEqual([]);
    expect(panel.panelVisible.value).toBe(false);
  });

  it('changes nothing for a side chat that has no tab', async () => {
    await leaveWith(0);
    expect(destroyPanelBtwTab('chat-1', 'side-9')).toBe(false);
    expect(removed).toEqual([]);
  });
});

it('keeps a side question asked before the first message for the conversation it created', async () => {
  const created = deferred<{ sessionId: string; target: SideChatTarget; sent: boolean }>();
  startSessionAndOpenSideChat.mockReturnValue(created.promise);
  await openChat(null);
  const asked = panel.openSideChatTab('why?');
  await openChat('chat-2');
  sideChats['chat-new'] = [{ agentId: 'side-new', seq: 1 } as SideChatTarget];
  created.resolve({ sessionId: 'chat-new', target: sideChats['chat-new'][0]!, sent: true });
  expect(await asked).toEqual({ sessionId: 'chat-new', agentId: 'side-new', sent: true });
  expect(shown()).toEqual([]);
  await openChat('chat-new');
  expect(shown()).toEqual(['side-new']);
});
