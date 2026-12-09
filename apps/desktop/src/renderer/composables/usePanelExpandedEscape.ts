import { onScopeDispose, type Ref } from 'vue';
import { clearTableSelection } from '@moonshot-ai/app-markdown';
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

const NESTED_TOOLTIP_SELECTOR = [
  '[aria-describedby~="md-link-tip-text"]',
  '[aria-describedby~="mention-tip"]',
  '.md-link-tip--visible',
  '.mention-tip.positioned',
].join(', ');

function hasNestedEscapeOwner(node: EventTarget | null): boolean {
  if (!(node instanceof Element)) return false;
  if (node.closest('[data-preview-chat-open="true"]') !== null) return true;
  if (node.closest(NESTED_TOOLTIP_SELECTOR) !== null) return true;
  const approval = node.closest('.appr');
  return approval !== null && approval.querySelector('.ab.has-feedback') !== null;
}

function clearSelectedTableAt(...nodes: Array<EventTarget | null>): boolean {
  for (const node of nodes) {
    if (!(node instanceof Element)) continue;
    const wrapper = node.closest<HTMLElement>('.table-node-wrapper.md-table-has-selection');
    if (wrapper !== null && clearTableSelection(wrapper)) return true;
  }
  return false;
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
    if (hasNestedEscapeOwner(event.target) || hasNestedEscapeOwner(document.activeElement)) return;
    event.preventDefault();
    event.stopImmediatePropagation();
    if (!clearSelectedTableAt(event.target, document.activeElement)) {
      panel.toggleExpanded();
    }
  }
  document.addEventListener('keydown', onKeydown, true);
  onScopeDispose(() => {
    document.removeEventListener('keydown', onKeydown, true);
  });
}
