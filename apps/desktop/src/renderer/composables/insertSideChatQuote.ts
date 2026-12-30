import { nextTick, type Ref } from 'vue';
import type { usePanelTabs } from '../client/composables';
import type { BtwTabPayload } from '../client/panel';

export interface InsertSideChatQuoteOptions {
  quote: string;
  source?: string;
  activeSessionId: Ref<string | null>;
  panel: Pick<ReturnType<typeof usePanelTabs>, 'panelTabs' | 'activeTabId' | 'panelVisible' | 'activateTab' | 'openSideChatTab'>;
  insertQuote: (quote: string, source?: string) => boolean;
  onRequiresSession: () => void;
}

export async function insertSideChatQuote(opts: InsertSideChatQuoteOptions): Promise<void> {
  if (!opts.activeSessionId.value) {
    opts.onRequiresSession();
    return;
  }
  const sessionId = opts.activeSessionId.value;
  let tab = opts.panel.panelTabs.value.findLast((item) => item.type === 'btw');
  if (!tab) {
    const opened = await opts.panel.openSideChatTab();
    if (opened.agentId === null || opened.sessionId !== sessionId || opts.activeSessionId.value !== sessionId) return;
    tab = opts.panel.panelTabs.value.find(
      (item) => item.type === 'btw' && (item.payload as BtwTabPayload | undefined)?.agentId === opened.agentId,
    );
  }
  if (!tab) return;
  if (opts.panel.activeTabId.value !== tab.id || !opts.panel.panelVisible.value) {
    opts.panel.activateTab(tab.id);
  }
  for (let attempt = 0; attempt < 10; attempt += 1) {
    await nextTick();
    if (opts.panel.activeTabId.value !== tab.id || opts.activeSessionId.value !== sessionId) return;
    if (opts.insertQuote(opts.quote, opts.source)) return;
  }
}
