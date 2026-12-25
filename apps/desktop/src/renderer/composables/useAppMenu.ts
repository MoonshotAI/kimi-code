import { onMounted, onUnmounted } from 'vue';
import type { AppActionId } from '../../shared/action-ids';
import { useUpdateStatus, useWorkspaceBoot } from '../client/composables';
import { warningsStore } from '../client/stores';
import { selectContentsOf } from '../core/lib';
import { runComposerMenuEdit } from '../editor/runtime';
import { track } from '../lib/track';
import { selectAllTerminalIn } from './terminalInstances';
import type { AppActionSource } from './useAppActions';
import { runWhenInitialized } from './useTrayAttention';

export interface AppMenuHost {
  runAction: (id: AppActionId, source: AppActionSource) => void;
  closeActivePanelTab: () => boolean;
  overlayOpen: () => boolean;
  settingsOpen: () => boolean;
  browserShortcut: (action: 'reload' | 'new-tab' | 'focus-address') => Promise<boolean | undefined>;
  selectConversationRegion: (active: Element | null) => void;
  openGlobalFeedback: (source: 'menu') => void;
}

const MENU_ACTION_TO_SHORTCUT: Record<string, AppActionId> = {
  'open-settings': 'openSettings',
  'new-chat': 'newSession',
  'close-session-view': 'closeSessionView',
  'open-folder': 'openFolder',
  'toggle-terminal': 'toggleTerminal',
  'new-terminal-tab': 'newTerminalTab',
};

export function useAppMenu(host: AppMenuHost): void {
  const { initialized } = useWorkspaceBoot();
  const { openGlobalFeedback } = host;
  let offMenuAction: (() => void) | undefined;
  let cancelPendingFeedbackMenu: (() => void) | null = null;

  function selectAllFromMenu(): void {
    const active = document.activeElement;
    if (active instanceof Element && active.closest('.terminal-host') !== null && selectAllTerminalIn(active)) {
      return;
    }
    if (active instanceof HTMLInputElement || active instanceof HTMLTextAreaElement) {
      active.select();
      return;
    }
    if (active instanceof HTMLElement && active.isContentEditable) {
      selectContentsOf(active);
      return;
    }
    if (host.overlayOpen()) {
      selectContentsOf(document.body);
      return;
    }
    host.selectConversationRegion(active);
  }

  function undoRedoFromMenu(command: 'undo' | 'redo'): void {
    const active = document.activeElement;
    if (!(active instanceof HTMLElement)) return;
    if (runComposerMenuEdit(active, command)) return;
    if (active instanceof HTMLInputElement || active instanceof HTMLTextAreaElement || active.isContentEditable) {
      // oxlint-disable-next-line typescript/no-deprecated -- no other API undoes edits in a focused field
      document.execCommand(command);
    }
  }

  function onMenuAction(menuId: string): void {
    if (menuId === 'open-update-dialog') {
      useUpdateStatus().openDialog();
      return;
    }
    if (menuId === 'close-panel-tab') {
      if (host.overlayOpen()) return;
      if (!host.closeActivePanelTab()) window.close();
      return;
    }
    if (menuId === 'browser-reload' || menuId === 'browser-new-tab' || menuId === 'browser-focus-address') {
      if (host.overlayOpen()) return;
      const action = menuId === 'browser-reload' ? 'reload' : menuId === 'browser-new-tab' ? 'new-tab' : 'focus-address';
      void (async () => {
        const handled = await host.browserShortcut(action);
        if (!handled && action === 'reload') window.location.reload();
      })().catch((error: unknown) => warningsStore().pushWarning({ severity: 'warning', title: error instanceof Error ? error.message : String(error) }));
      return;
    }
    if (menuId === 'select-all') {
      track('action_invoked', { action: 'select-all', source: 'menu' });
      selectAllFromMenu();
      return;
    }
    if (menuId === 'undo' || menuId === 'redo') {
      undoRedoFromMenu(menuId);
      return;
    }
    if (menuId === 'retry-connection') {
      track('action_invoked', { action: 'retry-connection', source: 'menu' });
      return;
    }
    if (menuId === 'open-feedback') {
      if (cancelPendingFeedbackMenu !== null) return;
      const openFromMenu = (): void => {
        cancelPendingFeedbackMenu = null;
        if (host.overlayOpen()) return;
        track('action_invoked', { action: 'open-feedback', source: 'menu' });
        openGlobalFeedback('menu');
      };
      if (initialized.value) {
        openFromMenu();
      } else {
        cancelPendingFeedbackMenu = runWhenInitialized(initialized, openFromMenu);
      }
      return;
    }
    const actionId = MENU_ACTION_TO_SHORTCUT[menuId];
    if (actionId === undefined) return;
    if (
      host.overlayOpen() &&
      !(actionId === 'openSettings' && host.settingsOpen()) &&
      actionId !== 'closeSessionView'
    ) {
      return;
    }
    host.runAction(actionId, 'menu');
  }

  onMounted(() => {
    offMenuAction = (window as { kimiDesktop?: { onMenuAction?: (cb: (id: string) => void) => () => void } })
      .kimiDesktop?.onMenuAction?.(onMenuAction);
  });
  onUnmounted(() => {
    cancelPendingFeedbackMenu?.();
    cancelPendingFeedbackMenu = null;
    offMenuAction?.();
  });
}
