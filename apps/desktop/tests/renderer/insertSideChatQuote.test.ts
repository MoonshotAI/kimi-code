// @vitest-environment jsdom
import { ref } from 'vue';
import { describe, expect, it, vi } from 'vitest';
import { insertSideChatQuote } from '../../src/renderer/composables/insertSideChatQuote';
import type { usePanelTabs } from '../../src/renderer/client/composables';
import type { BtwTabPayload } from '../../src/renderer/client/panel';

type PanelSlice = Pick<ReturnType<typeof usePanelTabs>, 'panelTabs' | 'activeTabId' | 'panelVisible' | 'activateTab' | 'openSideChatTab'>;

interface FakeTab {
  id: string;
  type: string;
  payload?: unknown;
}

function setup(initialTabs: FakeTab[] = []) {
  const panelTabs = ref(initialTabs);
  const activeTabId = ref<string | null>(null);
  const panelVisible = ref(false);
  const activateTab = vi.fn((id: string) => {
    activeTabId.value = id;
    panelVisible.value = true;
  });
  const sendPrompt = vi.fn();
  const openSideChatOn = vi.fn(async (parent: string, initialPrompt?: Parameters<PanelSlice['openSideChatTab']>[0]) => {
    const target = { agentId: `agent-${panelTabs.value.length + 1}`, seq: panelTabs.value.length + 1 };
    if (initialPrompt !== undefined) sendPrompt(initialPrompt);
    const tab = { id: `tab-${target.agentId}`, type: 'btw', payload: { parentId: parent, ...target } satisfies BtwTabPayload };
    panelTabs.value = [...panelTabs.value, tab];
    activateTab(tab.id);
    return { target, sent: initialPrompt === undefined };
  });
  const openSideChatTab = vi.fn(async (prompt?: Parameters<PanelSlice['openSideChatTab']>[0]) => {
    const result = await openSideChatOn('session-1', prompt);
    return { sessionId: 'session-1', agentId: result.target.agentId, sent: result.sent };
  });
  const panel: PanelSlice = { panelTabs: panelTabs as never, activeTabId, panelVisible, activateTab, openSideChatTab };
  const insertQuote = vi.fn(() => true);
  const onRequiresSession = vi.fn();
  const activeSessionId = ref<string | null>('session-1');
  const run = () => insertSideChatQuote({ quote: '季度发布计划包含三个里程碑', source: 'plan.md:L2', activeSessionId, panel, insertQuote, onRequiresSession });
  return { panelTabs, panel, activeSessionId, activateTab, openSideChatOn, openSideChatTab, sendPrompt, insertQuote, onRequiresSession, run };
}

describe('insertSideChatQuote', () => {
  it('activates the most recent open side chat and inserts the quote without opening another', async () => {
    const { run, activateTab, openSideChatTab, insertQuote } = setup([
      { id: 'tab-1', type: 'btw', payload: { parentId: 'session-1', agentId: 'agent-1', seq: 1 } },
      { id: 'tab-file', type: 'file', payload: { path: 'plan.md' } },
      { id: 'tab-2', type: 'btw', payload: { parentId: 'session-1', agentId: 'agent-2', seq: 2 } },
    ]);
    await run();
    expect(activateTab).toHaveBeenCalledExactlyOnceWith('tab-2');
    expect(openSideChatTab).not.toHaveBeenCalled();
    expect(insertQuote).toHaveBeenCalledExactlyOnceWith('季度发布计划包含三个里程碑', 'plan.md:L2');
  });

  it('opens an empty side chat without a prompt and inserts the quote once its composer mounts', async () => {
    const ctx = setup([]);
    ctx.insertQuote.mockReturnValueOnce(false).mockReturnValue(true);
    await ctx.run();
    expect(ctx.openSideChatOn).toHaveBeenCalledExactlyOnceWith('session-1', undefined);
    expect(ctx.sendPrompt).not.toHaveBeenCalled();
    expect(ctx.insertQuote).toHaveBeenCalledTimes(2);
    expect(ctx.insertQuote).toHaveBeenLastCalledWith('季度发布计划包含三个里程碑', 'plan.md:L2');
    expect(ctx.panel.activeTabId.value).toBe('tab-agent-1');
    expect(ctx.panel.panelVisible.value).toBe(true);
  });

  it('warns and does nothing when no session is open', async () => {
    const ctx = setup([]);
    ctx.activeSessionId.value = null;
    await ctx.run();
    expect(ctx.onRequiresSession).toHaveBeenCalledOnce();
    expect(ctx.openSideChatTab).not.toHaveBeenCalled();
    expect(ctx.insertQuote).not.toHaveBeenCalled();
  });

  it('stops retrying without inserting again after the active tab changes mid-wait', async () => {
    const ctx = setup([
      { id: 'tab-1', type: 'btw', payload: { parentId: 'session-1', agentId: 'agent-1', seq: 1 } },
      { id: 'tab-2', type: 'btw', payload: { parentId: 'session-1', agentId: 'agent-2', seq: 2 } },
    ]);
    ctx.panel.activeTabId.value = 'tab-2';
    ctx.panel.panelVisible.value = true;
    ctx.insertQuote.mockImplementationOnce(() => {
      ctx.panel.activeTabId.value = 'tab-1';
      return false;
    });
    await ctx.run();
    expect(ctx.insertQuote).toHaveBeenCalledTimes(1);
  });

  it('does not insert into a side chat after the active session changes mid-open', async () => {
    const ctx = setup([]);
    ctx.openSideChatTab.mockImplementationOnce(async () => {
      ctx.activeSessionId.value = 'session-2';
      ctx.panelTabs.value = [...ctx.panelTabs.value, { id: 'tab-agent-1', type: 'btw', payload: { parentId: 'session-1', agentId: 'agent-1', seq: 1 } }];
      return { sessionId: 'session-1', agentId: 'agent-1', sent: true };
    });
    await ctx.run();
    expect(ctx.insertQuote).not.toHaveBeenCalled();
  });
});
