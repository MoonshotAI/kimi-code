import { onUnmounted, provide, watch } from 'vue';
import type { BrowserAnnotationContextRequest } from '../../shared/browser-annotation';
import { useActiveSession, useWorkspaceViews, type usePanelTabs } from '../client/composables';
import type { BrowserTabPayload } from '../client/panel';
import { warningsStore } from '../client/stores';
import type { Translator } from '../core/contracts';
import { BrowserReceiptReaderKey, ComposerBrowserReferenceHostKey, ComposerNativeMenuHostKey } from '../features';
import { createBrowserAnnotationHost } from '../lib/browserAnnotationHost';
import { registerBrowserOverlayMenu } from '../lib/browserOverlayMenu';
import { getBrowserReceiptBridge } from '../lib/browserReceipts';
import { openBrowserLinkTab } from '../lib/browserTabVisibility';
import { getNativeBrowserBridge } from '../lib/nativeBrowser';
import { browserManualAllowed } from '../lib/browserPolicy';

type PageRequestPanel = Pick<
  ReturnType<typeof usePanelTabs>,
  'panelTabs' | 'activateTab' | 'browserTabOwner' | 'addSessionBrowserTab' | 'closeSessionBrowserTab'
>;

interface PageRequestBridge {
  onBrowserAnnotationRequested?: (cb: (request: BrowserAnnotationContextRequest) => void) => () => void;
  onBrowserOpenLinkRequested?: (cb: (request: { browserId: string; url: string; background?: boolean }) => void) => () => void;
  onBrowserCloseRequested?: (cb: (browserId: string) => void) => () => void;
}

export interface BrowserPageRequestsOptions {
  panel: () => PageRequestPanel;
  t: Translator;
  onOpenLinkError: (error: unknown) => void;
}

export function useBrowserPageRequests({ panel, t, onOpenLinkError }: BrowserPageRequestsOptions): void {
  const { activeSessionId } = useActiveSession();
  const { activeWorkspaceId } = useWorkspaceViews();
  const requests = (window as { kimiDesktop?: PageRequestBridge }).kimiDesktop;
  const tabOf = (browserId: string) =>
    panel().panelTabs.value.find((tab) => tab.type === 'browser' && (tab.payload as BrowserTabPayload).browserId === browserId);

  provide(ComposerNativeMenuHostKey, { register: registerBrowserOverlayMenu });
  const annotationHost = createBrowserAnnotationHost({
    context: () => JSON.stringify([activeSessionId.value, activeWorkspaceId.value]),
    t: (key, values) => t(key, values ?? {}),
    notify: (message) => warningsStore().pushWarning({ severity: 'warning', title: message }),
    revealBrowser: (browserId) => {
      const target = tabOf(browserId);
      if (target === undefined) return false;
      panel().activateTab(target.id);
      return true;
    },
  });
  if (annotationHost !== null) provide(ComposerBrowserReferenceHostKey, annotationHost);
  const receiptBridge = getBrowserReceiptBridge();
  if (receiptBridge !== null) provide(BrowserReceiptReaderKey, (sessionId, receiptId) => receiptBridge.browserReadReceipt(sessionId, receiptId));

  const offAnnotation = requests?.onBrowserAnnotationRequested?.((request) => {
    if (tabOf(request.browserId) === undefined) return;
    void annotationHost?.beginPick(request.browserId, request.targetId);
  });
  const offOpenLink = requests?.onBrowserOpenLinkRequested?.((request) => {
    if (!browserManualAllowed.value) return;
    const bridge = getNativeBrowserBridge();
    if (bridge) void openBrowserLinkTab(panel(), request.browserId, request.url, (id, url) => bridge.browserNavigate(id, url), request.background === true).catch(onOpenLinkError);
  });
  const offClose = requests?.onBrowserCloseRequested?.((browserId) => {
    const owner = panel().browserTabOwner(browserId);
    if (owner) panel().closeSessionBrowserTab(owner.sessionId, owner.tabId);
  });
  watch(() => [activeSessionId.value, activeWorkspaceId.value], () => annotationHost?.cancelAll());
  onUnmounted(() => {
    offOpenLink?.();
    offClose?.();
    offAnnotation?.();
    annotationHost?.dispose();
  });
}
