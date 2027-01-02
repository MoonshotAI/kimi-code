import { computed, nextTick, onUnmounted, ref, watch } from 'vue';
import { createBrowserId, type BrowserState } from '../../shared/browser';
import { useActiveSession, useIsMobile, useSessionActions, useWarningActions, useWorkspaceViews, type usePanelTabs } from '../client/composables';
import type { BrowserTabPayload, PanelCloseAction } from '../client/panel';
import type { Translator } from '../core/contracts';
import { registerBrowserOverlayDialog } from '../lib/browserOverlayDialog';
import { clonedBrowserTabPayload } from '../lib/browserTabClone';
import type { BrowserTabAction } from '../lib/browserTabMenu';
import {
  clearBrowserTabUserMuted,
  isBrowserTabUserMuted,
  markBrowserTabUserMuted,
} from '../lib/browserUserMuteState';
import { getNativeBrowserBridge } from '../lib/nativeBrowser';
import { browserManualAllowed } from '../lib/browserPolicy';

export interface BrowserPanelHandle {
  navigateTo: (url: string) => Promise<unknown>;
  focusAddress: () => Promise<unknown>;
  reload: () => Promise<unknown>;
}

export interface OpenBrowserUrlOptions {
  pluginOwnerId?: string;
  pluginTabKey?: string;
  customTitle?: string;
  activate?: boolean;
  muted?: boolean;
  clearUserMuteOverride?: boolean;
}

export function usePanelBrowserTabs(options: {
  panel: ReturnType<typeof usePanelTabs>;
  t: Translator;
  canOpenBrowser: () => boolean;
  browserPanel: (tabId: string) => BrowserPanelHandle | undefined;
  requestClose: (action: PanelCloseAction, id?: string) => Promise<void>;
  focusTab: (tabId: string) => void;
  focusAfterClose: () => void;
}) {
  const { panel, t, canOpenBrowser, browserPanel, requestClose, focusTab, focusAfterClose } = options;
  const { activeSessionId } = useActiveSession();
  const { activeWorkspaceId } = useWorkspaceViews();
  const { forkSession } = useSessionActions();
  const { pushOperationFailure } = useWarningActions();
  const isMobile = useIsMobile();

  const browserBindings = computed(() =>
    panel.panelTabs.value
      .filter((tab) => tab.type === 'browser' && tab.payload !== undefined)
      .map((tab) => ({
        tabId: tab.id,
        browserId: (tab.payload as BrowserTabPayload).browserId,
      })),
  );
  const browserStates = ref<Record<string, BrowserState>>({});
  watch(browserBindings, (bindings, prevBindings) => {
    const ids = new Set(bindings.map(binding => binding.tabId));
    const liveBrowserIds = new Set(bindings.map(binding => binding.browserId));
    for (const prev of prevBindings) {
      if (!liveBrowserIds.has(prev.browserId)) {
        clearBrowserTabUserMuted(prev.browserId);
      }
    }
    browserStates.value = Object.fromEntries(Object.entries(browserStates.value).filter(([id]) => ids.has(id)));
  });
  function onBrowserStateChange(tabId: string, state: BrowserState): void {
    browserStates.value[tabId] = state;
  }
  let renameTabId: string | null = null;
  const renameDialog = registerBrowserOverlayDialog({
    id: 'browser.tab.rename',
    onConfirm: value => {
      if (renameTabId !== null) panel.renameBrowserTab(renameTabId, value ?? '');
      renameTabId = null;
      renameDialog.close();
    },
    onCancel: () => { renameTabId = null; renameDialog.close(); },
  });
  onUnmounted(() => renameDialog.dispose());

  async function openBrowserUrl(url: string, openOptions?: OpenBrowserUrlOptions): Promise<void> {
    if (!browserManualAllowed.value) return;
    const pluginOwnerId = openOptions?.pluginOwnerId?.trim() || undefined;
    const pluginTabKey = openOptions?.pluginTabKey?.trim() || undefined;
    const hasCustomTitle = openOptions?.customTitle !== undefined;
    const customTitle = openOptions?.customTitle?.trim().slice(0, 512) || undefined;
    const shouldActivate = openOptions?.activate !== false;
    let tab = pluginTabKey
      ? panel.panelTabs.value.find(
          (candidate) =>
            candidate.type === 'browser' &&
            (candidate.payload as BrowserTabPayload | undefined)?.pluginTabKey === pluginTabKey,
        )
      : undefined;

    if (tab && tab.payload !== undefined) {
      const prevPayload = tab.payload as BrowserTabPayload;
      const needsPayloadUpdate =
        (hasCustomTitle && prevPayload.customTitle !== customTitle) ||
        (pluginOwnerId !== undefined && prevPayload.pluginOwnerId !== pluginOwnerId);
      if (needsPayloadUpdate) {
        const nextPayload: BrowserTabPayload = {
          ...prevPayload,
          ...(hasCustomTitle ? { customTitle } : {}),
          ...(pluginOwnerId !== undefined ? { pluginOwnerId } : {}),
        };
        if (typeof panel.updateTabPayload === 'function') {
          panel.updateTabPayload(tab.id, nextPayload);
        } else if (hasCustomTitle) {
          panel.renameBrowserTab(tab.id, customTitle ?? '');
        }
      }
      if (shouldActivate) {
        panel.activateTab(tab.id);
      }
    } else {
      const payload: BrowserTabPayload = {
        browserId: createBrowserId(),
        ...(customTitle !== undefined ? { customTitle } : {}),
        ...(pluginTabKey !== undefined ? { pluginTabKey } : {}),
        ...(pluginOwnerId !== undefined ? { pluginOwnerId } : {}),
      };
      tab = shouldActivate
        ? panel.openTab('browser', payload)
        : panel.addTabInBackground('browser', payload);
    }

    const browserId = (tab.payload as BrowserTabPayload).browserId;
    if (openOptions?.clearUserMuteOverride) {
      markBrowserTabUserMuted(browserId, false);
    }
    const effectiveMuted = !shouldActivate
      ? true
      : openOptions?.muted === false &&
          isBrowserTabUserMuted(browserId) &&
          openOptions?.clearUserMuteOverride !== true
        ? true
        : openOptions?.muted;
    await nextTick();
    if (typeof effectiveMuted === 'boolean') {
      const state = await getNativeBrowserBridge()?.browserTabCommand({
        browserId,
        action: effectiveMuted ? 'mute' : 'unmute',
      });
      if (state && panel.panelTabs.value.some((candidate) => candidate.id === tab!.id)) {
        browserStates.value[tab.id] = state;
      }
    }
    const handle = browserPanel(tab.id);
    if (handle) {
      await handle.navigateTo(url);
    } else {
      await getNativeBrowserBridge()?.browserNavigate(browserId, url);
    }
  }

  function countPluginBrowserTabs(pluginId: string): {
    count: number;
    hasTabKey: (pluginTabKey: string) => boolean;
    isTabUserMuted: (pluginTabKey: string) => boolean;
  } {
    const owned = panel.panelTabs.value.filter((tab) => {
      if (tab.type !== 'browser' || tab.payload === undefined) return false;
      const p = tab.payload as BrowserTabPayload;
      return p.pluginOwnerId === pluginId || p.pluginTabKey?.startsWith(`${pluginId}:`) === true;
    });
    return {
      count: owned.length,
      hasTabKey: (targetKey: string) =>
        panel.panelTabs.value.some(
          (tab) =>
            tab.type === 'browser' &&
            (tab.payload as BrowserTabPayload | undefined)?.pluginTabKey === targetKey,
        ),
      isTabUserMuted: (targetKey: string) => {
        const hit = panel.panelTabs.value.find(
          (tab) =>
            tab.type === 'browser' &&
            (tab.payload as BrowserTabPayload | undefined)?.pluginTabKey === targetKey,
        );
        const bid = (hit?.payload as BrowserTabPayload | undefined)?.browserId;
        return bid ? isBrowserTabUserMuted(bid) : false;
      },
    };
  }

  async function mutePluginBrowserTabs(pluginId: string): Promise<void> {
    const bridge = getNativeBrowserBridge();
    if (!bridge) return;
    const owned = panel.panelTabs.value.filter((tab) => {
      if (tab.type !== 'browser' || tab.payload === undefined) return false;
      const p = tab.payload as BrowserTabPayload;
      return p.pluginOwnerId === pluginId || p.pluginTabKey?.startsWith(`${pluginId}:`) === true;
    });
    for (const tab of owned) {
      const bid = (tab.payload as BrowserTabPayload).browserId;
      const state = await bridge.browserTabCommand({ browserId: bid, action: 'mute' }).catch(() => undefined);
      if (state && panel.panelTabs.value.some((candidate) => candidate.id === tab.id)) {
        browserStates.value[tab.id] = state;
      }
    }
  }

  async function openBrowserTab(): Promise<void> {
    if (!browserManualAllowed.value) return;
    const tab = panel.openTab('browser', {
      browserId: createBrowserId(),
    } satisfies BrowserTabPayload);
    await nextTick();
    await browserPanel(tab.id)?.focusAddress();
  }

  function onBrowserTabAction(tabId: string, action: BrowserTabAction): void {
    void runBrowserTabAction(tabId, action).catch((error: unknown) => pushOperationFailure('browser-tab-action', error, { title: t('browser.tabMenu.actionFailed') }));
  }

  async function runBrowserTabAction(tabId: string, action: BrowserTabAction): Promise<void> {
    const source = panel.panelTabs.value.find(tab => tab.id === tabId && tab.type === 'browser');
    if (!source?.payload) return;
    if ((action === 'new-right' || action === 'duplicate') && !canOpenBrowser()) return;
    const payload = source.payload as BrowserTabPayload;
    if (action === 'new-right') {
      const tab = panel.openTab('browser', { browserId: createBrowserId() } satisfies BrowserTabPayload);
      panel.moveTabAfter(tab.id, tabId);
      await nextTick();
      await browserPanel(tab.id)?.focusAddress();
      return;
    }
    if (action === 'duplicate') {
      const bridge = getNativeBrowserBridge();
      if (bridge === null) return;
      const session = activeSessionId.value, workspace = activeWorkspaceId.value;
      const interaction = panel.panelInteractionVersion.value;
      const browserId = createBrowserId();
      const state = await bridge.browserClone(payload.browserId, browserId);
      if (activeSessionId.value !== session || activeWorkspaceId.value !== workspace || !panel.panelTabs.value.some(tab => tab.id === tabId)) {
        bridge.browserClose(browserId);
        return;
      }
      const copy: BrowserTabPayload = clonedBrowserTabPayload(payload, browserId, state);
      const tab = interaction === panel.panelInteractionVersion.value ? panel.openTab('browser', copy) : panel.addTabInBackground('browser', copy);
      panel.moveTabAfter(tab.id, tabId);
      browserStates.value[tab.id] = state;
      return;
    }
    if (action === 'rename') {
      renameTabId = tabId;
      renameDialog.show({ title: t('browser.tabMenu.rename'), confirmLabel: t('browser.tabMenu.saveName'), cancelLabel: t('common.cancel'), closeLabel: t('common.close'), variant: 'primary', input: { label: t('browser.tabMenu.tabName'), value: payload.customTitle ?? source.title, placeholder: t('browser.tabMenu.automaticName') } });
      return;
    }
    if (action === 'copy-url' || action === 'open-external' || action === 'mute' || action === 'unmute') {
      if (action === 'mute' || action === 'unmute') {
        markBrowserTabUserMuted(payload.browserId, action === 'mute');
      }
      const state = await getNativeBrowserBridge()?.browserTabCommand({ browserId: payload.browserId, action });
      if (state && panel.panelTabs.value.some(tab => tab.id === tabId)) browserStates.value[tabId] = state;
      return;
    }
    if (action === 'fork') {
      const sessionId = activeSessionId.value;
      if (sessionId !== null) {
        panel.activateTab(tabId);
        await forkSession(sessionId);
      }
      return;
    }
    if (action === 'reload') {
      await browserPanel(tabId)?.reload();
      return;
    }
    if (action === 'close') {
      panel.closeTab(tabId);
      focusAfterClose();
      return;
    }
    await requestClose(action === 'close-others' ? 'others' : 'right', tabId);
    await nextTick();
    focusTab(tabId);
  }

  async function browserShortcut(action: 'reload' | 'new-tab' | 'focus-address'): Promise<boolean> {
    if (!canOpenBrowser() || isMobile.value) return false;
    if (action === 'new-tab') { await openBrowserTab(); return true; }
    const active = panel.activeTab.value;
    if (!panel.panelVisible.value || active?.type !== 'browser') return false;
    const browser = browserPanel(active.id);
    if (browser === undefined) return true;
    if (action === 'reload') await browser.reload();
    else await browser.focusAddress();
    return true;
  }

  return {
    browserBindings,
    browserStates,
    onBrowserStateChange,
    openBrowserUrl,
    countPluginBrowserTabs,
    mutePluginBrowserTabs,
    openBrowserTab,
    onBrowserTabAction,
    browserShortcut,
  };
}
