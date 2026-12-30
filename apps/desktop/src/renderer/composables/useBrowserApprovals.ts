import { storeToRefs } from 'pinia';
import { nextTick, onMounted, onUnmounted, watch, watchEffect } from 'vue';
import { useActiveSession, type usePanelTabs } from '../client/composables';
import { sessionShellStore, sessionViewsStore } from '../client/stores';
import { browserApprovalBrowserIds, observeBrowserPageDialogs } from '../lib/browserPageDialogs';
import { observeBrowserPermissions } from '../lib/browserPermissions';
import { showBrowserTab } from '../lib/browserTabVisibility';

type ApprovalPanel = Pick<
  ReturnType<typeof usePanelTabs>,
  'activeTab' | 'panelVisible' | 'browserTabOwner' | 'sessionBrowserTabs' | 'activateTab' | 'withoutMotion'
>;

export function useBrowserApprovals(panel: ApprovalPanel) {
  const { activeSessionId } = useActiveSession();
  const { mainView } = storeToRefs(sessionShellStore());
  const sessionViews = sessionViewsStore();

  function revealApprovalTab(sessionId: string): void {
    const owner = browserApprovalBrowserIds.value.map(browserId => panel.browserTabOwner(browserId)).find(candidate => candidate?.sessionId === sessionId);
    if (owner && (panel.activeTab.value?.id !== owner.tabId || !panel.panelVisible.value)) panel.withoutMotion(() => showBrowserTab(panel, sessionId, sessionId, owner.tabId));
  }

  let stopPermissions: (() => void) | undefined;
  let stopPageDialogs: (() => void) | undefined;
  onMounted(() => {
    stopPermissions = observeBrowserPermissions();
    stopPageDialogs = observeBrowserPageDialogs();
  });
  onUnmounted(() => {
    stopPermissions?.();
    sessionViews.localApprovalCounts = {};
    stopPageDialogs?.();
  });
  watchEffect(() => {
    const counts: Record<string, number> = {};
    for (const browserId of browserApprovalBrowserIds.value) {
      const owner = panel.browserTabOwner(browserId);
      if (owner) counts[owner.sessionId] = (counts[owner.sessionId] ?? 0) + 1;
    }
    sessionViews.localApprovalCounts = counts;
  });
  watch([activeSessionId, mainView], async ([sessionId, view]) => {
    if (!sessionId || view !== 'chat') return;
    await nextTick();
    revealApprovalTab(sessionId);
  });

  return { revealApprovalTab };
}
