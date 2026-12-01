import { onScopeDispose, type Ref } from 'vue';
import { anyMenuOpen, isImeKeyEvent, openDialogCount } from '@moonshot-ai/app-ui';
import { openBrowserOverlayDialogCount } from '../lib/browserOverlayDialog';

export interface PanelExpandedEscapeOptions {
  isMobile: Ref<boolean>;
  anyOverlayOpen: Ref<boolean>;
  composerPopupOpen: () => boolean;
  panel: {
    panelVisible: Ref<boolean>;
    panelExpanded: Ref<boolean>;
    activeTab: Ref<{ type: string } | null>;
    toggleExpanded: () => void;
  };
}

function isEditableNode(node: EventTarget | null): boolean {
  return (
    node instanceof HTMLElement &&
    (node.isContentEditable ||
      node.closest('input, textarea, [contenteditable]:not([contenteditable="false"])') !== null)
  );
}

function isTerminalNode(node: EventTarget | null): boolean {
  return node instanceof Element && node.closest('.terminal-host') !== null;
}

function hasNestedEscapeHandler(node: EventTarget | null): boolean {
  return (
    node instanceof Element &&
    node.closest(
      '.table-node-wrapper.md-table-has-selection, [aria-describedby~="md-link-tip-text"], .md-link-tip--visible',
    ) !== null
  );
}

export function usePanelExpandedEscape(options: PanelExpandedEscapeOptions): void {
  const { isMobile, anyOverlayOpen, composerPopupOpen, panel } = options;
  function onKeydown(event: KeyboardEvent): void {
    if (isMobile.value || !panel.panelVisible.value || !panel.panelExpanded.value) return;
    if (event.key !== 'Escape' || event.ctrlKey || event.metaKey || event.altKey || event.shiftKey) return;
    if (event.repeat || isImeKeyEvent(event) || event.defaultPrevented) return;
    if (openDialogCount.value > 0 || openBrowserOverlayDialogCount.value > 0) return;
    if (anyOverlayOpen.value || anyMenuOpen.value || composerPopupOpen()) return;
    if (panel.activeTab.value?.type === 'btw') return;
    if (isEditableNode(event.target) || isEditableNode(document.activeElement)) return;
    if (isTerminalNode(event.target) || isTerminalNode(document.activeElement)) return;
    if (hasNestedEscapeHandler(event.target) || hasNestedEscapeHandler(document.activeElement)) return;
    event.preventDefault();
    event.stopImmediatePropagation();
    panel.toggleExpanded();
  }
  document.addEventListener('keydown', onKeydown, true);
  onScopeDispose(() => {
    document.removeEventListener('keydown', onKeydown, true);
  });
}
