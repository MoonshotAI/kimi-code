import { storeToRefs } from 'pinia';
import { nextTick } from 'vue';
import type { AppActionId } from '../../shared/action-ids';
import type { SessionCreatedSource } from '../../shared/track-events';
import { useActiveSession, useDebugContextOverlay, useIsMobile, useSessionToasts, useSessionViews, useWorkspaceViews, type usePanelTabs } from '../client/composables';
import { useUiPlugins } from '../client/plugins';
import { sessionShellStore } from '../client/stores';
import { focusAfterTabClose, focusClosedPanelToggle } from '../components/panel/tabCloseFocus';
import { isRightPanelAction } from '../lib/panelLauncher';
import { setSessionIntent } from '../lib/session-intent';
import { track } from '../lib/track';
import type { useNativeTerminal } from './useNativeTerminal';

export type AppActionSource = 'shortcut' | 'menu' | 'button';

export interface AppActionSidebar {
  toggleSearch: () => void;
  setStatusTab: (tab: 'open' | 'done' | 'workspaces') => void;
  selectSibling: (direction: 1 | -1) => void;
}

export interface AppActionPanelTabs {
  rootEl: HTMLElement | null;
  requestClose?: (mode: 'close', tabId: string) => Promise<unknown>;
}

export interface AppActionsHost {
  terminal: ReturnType<typeof useNativeTerminal>;
  panel: () => Pick<
    ReturnType<typeof usePanelTabs>,
    | 'panelAllowed'
    | 'panelVisible'
    | 'activeTab'
    | 'activeTabId'
    | 'closeTab'
    | 'cycleTab'
    | 'hidePanel'
    | 'openDiffDetail'
    | 'openFilesPanel'
  >;
  sidebar: () => AppActionSidebar | null;
  panelTabs: () => AppActionPanelTabs | null;
  overlayOpen: () => boolean;
  toggleSettings: () => void;
  toggleSidebar: () => void;
  toggleRightPanel: () => void;
  toggleSideChat: () => void;
  closeProjectView: () => boolean;
  createSession: () => void;
  openFolder: () => void;
  openInDefaultApp: () => Promise<unknown>;
  openTerminalTab: () => Promise<void> | void;
  captureScreenshot: () => Promise<void>;
}

const SESSION_INTENT_BY_ACTION_SOURCE: Record<AppActionSource, SessionCreatedSource> = {
  shortcut: 'shortcut',
  menu: 'menu',
  button: 'sidebar',
};

function hideWindow(): void {
  const bridge = (window as { kimiDesktop?: { hideWindow?: () => void } }).kimiDesktop;
  if (typeof bridge?.hideWindow === 'function') {
    bridge.hideWindow();
  } else {
    window.close();
  }
}

export function useAppActions(host: AppActionsHost) {
  const { terminal } = host;
  const { activeSessionId } = useActiveSession();
  const { activeSessionArchived } = useSessionViews();
  const { activePanelRoot } = useWorkspaceViews();
  const { archiveSessionWithToast } = useSessionToasts();
  const { activePluginPageKey, closePluginPage } = useUiPlugins();
  const { mainView } = storeToRefs(sessionShellStore());
  const isMobile = useIsMobile();

  function closeActivePanelTab(): boolean {
    const panel = host.panel();
    const tabId = panel.activeTabId.value;
    if (!panel.panelVisible.value || !tabId) return false;
    const view = host.panelTabs();
    if (view?.requestClose) void view.requestClose('close', tabId);
    else panel.closeTab(tabId);
    return true;
  }

  function runAction(id: AppActionId, source: AppActionSource): void {
    const panel = host.panel();
    if (!panel.panelAllowed.value && (isRightPanelAction(id) || id === 'toggleTerminal')) return;
    track('action_invoked', { action: id, source });
    switch (id) {
      case 'openSettings':
        host.toggleSettings();
        break;
      case 'toggleSidebar':
        host.toggleSidebar();
        break;
      case 'toggleRightPanel': {
        const panelRoot = host.panelTabs()?.rootEl ?? null;
        const focusInside = panelRoot !== null && panelRoot.contains(document.activeElement);
        host.toggleRightPanel();
        if (focusInside) void nextTick(focusClosedPanelToggle);
        break;
      }
      case 'searchSessions':
        host.sidebar()?.toggleSearch();
        break;
      case 'newSession':
        setSessionIntent(SESSION_INTENT_BY_ACTION_SOURCE[source]);
        host.createSession();
        break;
      case 'closeSessionView':
        if (!host.overlayOpen() && activePluginPageKey.value !== null) {
          closePluginPage();
          break;
        }
        if (!host.overlayOpen() && mainView.value === 'chat' && host.closeProjectView()) break;
        if (!host.overlayOpen() && closeActivePanelTab()) break;
        if (
          !host.overlayOpen() &&
          (mainView.value !== 'chat' || activeSessionId.value)
        ) {
          host.createSession();
        } else {
          hideWindow();
        }
        break;
      case 'archiveSession': {
        const sid = activeSessionId.value;
        if (sid && !activeSessionArchived.value) void archiveSessionWithToast(sid);
        break;
      }
      case 'toggleSideChat':
        host.toggleSideChat();
        break;
      case 'openFolder':
        host.openFolder();
        break;
      case 'openInDefaultApp':
        void host.openInDefaultApp();
        break;
      case 'newTerminalTab':
        void host.openTerminalTab();
        break;
      case 'toggleTerminal':
        if (!isMobile.value && terminal.available) {
          terminal.toggle(activePanelRoot.value ?? undefined);
        }
        break;
      case 'nextPanelTab':
      case 'previousPanelTab': {
        const direction = id === 'nextPanelTab' ? 1 : -1;
        if (document.activeElement instanceof HTMLElement && terminal.open.value && document.activeElement.closest('.terminal-panel') && terminal.tabs.value.length > 1) {
          const tabs = terminal.tabs.value;
          const index = tabs.findIndex(tab => tab.id === terminal.activeTabId.value);
          terminal.activateTab(tabs[(index + direction + tabs.length) % tabs.length]!.id);
          void nextTick(() => document.querySelector<HTMLElement>('.tp-tab.active .tp-tab-main')?.focus());
        } else if (panel.cycleTab(direction)) {
          focusAfterTabClose();
        }
        break;
      }
      case 'openDiffTab':
        if (activeSessionId.value) panel.openDiffDetail();
        break;
      case 'toggleFilesPanel':
        if (panel.panelVisible.value && panel.activeTab.value?.type === 'files') panel.hidePanel();
        else panel.openFilesPanel();
        break;
      case 'sidebarTabOpen':
      case 'sidebarTabDone':
      case 'sidebarTabWorkspaces':
        host.sidebar()?.setStatusTab(
          id === 'sidebarTabOpen' ? 'open' : id === 'sidebarTabDone' ? 'done' : 'workspaces',
        );
        break;
      case 'selectPrevSibling':
        host.sidebar()?.selectSibling(-1);
        break;
      case 'selectNextSibling':
        host.sidebar()?.selectSibling(1);
        break;
      case 'navigateBack':
        window.history.back();
        break;
      case 'navigateForward':
        window.history.forward();
        break;
      case 'captureScreenshot':
        void host.captureScreenshot();
        break;
      case 'toggleDebugContext':
        useDebugContextOverlay().toggleDebugContext();
        break;
    }
  }

  return { runAction, closeActivePanelTab };
}
