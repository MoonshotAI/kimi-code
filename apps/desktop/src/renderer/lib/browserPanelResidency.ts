import type { PanelTab, UsePanelTabsOptions } from '../client/composables';
import type { BrowserTabPayload } from '../client/panel';
import { getNativeBrowserBridge } from './nativeBrowser';

const browserIdOf = (tab: PanelTab): string => (tab.payload as BrowserTabPayload).browserId;

export function browserPanelResidency(onError: (error: unknown) => void): {
  persistence: UsePanelTabsOptions['browserPersistence'];
  suspend: UsePanelTabsOptions['onBrowserSuspended'];
  close: (tab: PanelTab) => void;
} {
  const bridge = getNativeBrowserBridge();
  return {
    persistence: bridge === null ? undefined : {
      load: () => bridge.browserGetSessions(),
      save: (sessions) => bridge.browserSaveSessions(sessions),
      onError,
    },
    suspend: bridge === null ? undefined : (tab) => bridge.browserSuspend(browserIdOf(tab)),
    close: (tab) => getNativeBrowserBridge()?.browserClose(browserIdOf(tab)),
  };
}
