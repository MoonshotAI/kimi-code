import { onMounted, onUnmounted } from 'vue';
import { isAppActionId, type AppActionId } from '../../shared/action-ids';
import { useActiveSession, useDebugContextOverlay } from '../client/composables';
import { hasDesktopBridge } from '../core/lib';
import { isHistoryNavigationAction, shortcutActionById } from '../lib/keymap';
import type { AppActionSource } from './useAppActions';
import { canCaptureScreenshot } from './useScreenshotCapture';
import { matchShortcutAction, terminalPassesChordToPty } from './useShortcuts';

export interface AppShortcutsHost {
  runAction: (id: AppActionId, source: AppActionSource) => void;
  overlayOpen: () => boolean;
  settingsOpen: () => boolean;
  searchOpen: () => boolean;
  terminalAvailable: () => boolean;
}

export function useAppShortcuts(host: AppShortcutsHost) {
  const { activeSessionId } = useActiveSession();
  const desktopBridge = hasDesktopBridge();

  function onShortcutKeydown(e: KeyboardEvent): void {
    if (e.defaultPrevented) return;
    // oxlint-disable-next-line typescript/no-deprecated -- Chromium/Safari IME composition still reports keyCode 229
    if (e.isComposing || e.keyCode === 229) return;
    if (e.repeat) return;
    const id = matchShortcutAction(e, 'global');
    if (id === null || !isAppActionId(id)) return;
    if (
      e.target instanceof HTMLElement &&
      e.target.closest('.terminal-host') !== null &&
      terminalPassesChordToPty(e, id)
    ) {
      return;
    }
    const action = shortcutActionById(id);
    if (action?.requiresSession === true && !activeSessionId.value) return;
    if (isHistoryNavigationAction(id) && !desktopBridge) return;
    if (host.overlayOpen()) {
      const closesOpenDialog =
        (id === 'openSettings' && host.settingsOpen()) ||
        (id === 'searchSessions' && host.searchOpen());
      if (!closesOpenDialog && id !== 'closeSessionView') {
        if (isHistoryNavigationAction(id)) e.preventDefault();
        return;
      }
    }
    if (id === 'toggleTerminal' && !host.terminalAvailable()) return;
    if (id === 'toggleDebugContext' && !useDebugContextOverlay().debugModeEnabled.value) return;
    if (id === 'captureScreenshot' && !canCaptureScreenshot()) return;
    e.preventDefault();
    host.runAction(id, 'shortcut');
  }

  function navigateHistory(direction: 'back' | 'forward'): void {
    if (host.overlayOpen()) return;
    host.runAction(direction === 'back' ? 'navigateBack' : 'navigateForward', 'button');
  }

  function onHistoryMouseButton(e: MouseEvent): void {
    if (!desktopBridge || (e.button !== 3 && e.button !== 4)) return;
    e.preventDefault();
    navigateHistory(e.button === 3 ? 'back' : 'forward');
  }

  onMounted(() => {
    window.addEventListener('keydown', onShortcutKeydown);
    window.addEventListener('mouseup', onHistoryMouseButton);
  });
  onUnmounted(() => {
    window.removeEventListener('keydown', onShortcutKeydown);
    window.removeEventListener('mouseup', onHistoryMouseButton);
  });

  return { navigateHistory };
}
