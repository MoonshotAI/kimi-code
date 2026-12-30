import type { BrowserBounds, BrowserId, BrowserSetOccluded, BrowserState, BrowserTabCommand } from '../../shared/browser';
import type { BrowserSiteBridgeMethods } from '../../shared/browser-sites';
import type { BrowserToastEvent, BrowserToastSync } from '../../shared/browser-toast';
import type { BrowserPanelSession } from '../core/client/browserPanelState';
import type { BrowserDeviceModeRequest } from '../../shared/browser-device';
import type { BrowserDataBridgeMethods, BrowserDataSnapshot } from '../../shared/browser-data';
import type { BrowserAgentActivity } from '../../shared/browser-control';
import type { BrowserUiRequest, BrowserUiResponse } from '../../shared/browser-automation';

export interface NativeBrowserBridge extends BrowserDataBridgeMethods, BrowserSiteBridgeMethods {
  browserGetSessions: () => Promise<BrowserPanelSession[]>;
  browserSaveSessions: (sessions: BrowserPanelSession[]) => Promise<void>;
  browserSuspend: (browserId: BrowserId) => void;
  browserSetOccluded: BrowserSetOccluded;
  getBrowserState: (browserId: BrowserId) => Promise<BrowserState>;
  browserNavigate: (browserId: BrowserId, address: string) => Promise<BrowserState>;
  browserBack: (browserId: BrowserId) => Promise<BrowserState>;
  browserForward: (browserId: BrowserId) => Promise<BrowserState>;
  browserReload: (browserId: BrowserId) => Promise<BrowserState>;
  browserFind: (
    browserId: BrowserId,
    text: string,
    options: { forward: boolean; findNext: boolean },
  ) => Promise<void>;
  browserStopFind: (browserId: BrowserId) => Promise<void>;
  browserPrint: (browserId: BrowserId) => Promise<boolean>;
  browserZoom: (browserId: BrowserId, action: 'in' | 'out' | 'reset') => Promise<BrowserState>;
  browserToggleDeviceMode: (browserId: BrowserId) => Promise<BrowserState>;
  browserSetDeviceMode: (
    browserId: BrowserId,
    request: BrowserDeviceModeRequest,
  ) => Promise<BrowserState>;
  browserCaptureScreenshot: (browserId: BrowserId) => Promise<boolean>;
  browserFocusChrome: () => Promise<void>;
  browserChooseAgentDownloadDirectory?: () => Promise<BrowserDataSnapshot>;
  browserCheckDownloadsAccess?: () => Promise<BrowserDataSnapshot>;
  browserClearData: (browserId: BrowserId) => Promise<BrowserState>;
  browserSetBounds: (browserId: BrowserId, bounds: BrowserBounds) => void;
  browserSetFocusEmulation: (browserId: BrowserId, enabled: boolean) => Promise<BrowserState>;
  browserSetVisible: (browserId: BrowserId, visible: boolean) => void;
  browserClose: (browserId: BrowserId) => void;
  browserClone: (sourceId: BrowserId, targetId: BrowserId) => Promise<BrowserState>;
  browserTabCommand: (request: BrowserTabCommand) => Promise<BrowserState>;
  onBrowserState: (cb: (browserId: BrowserId, state: BrowserState) => void) => () => void;
}

export interface NativeBrowserAutomationBridge {
  onBrowserAutomationUiRequest: (cb: (request: BrowserUiRequest) => void) => () => void;
  browserAutomationUiRespond: (response: BrowserUiResponse) => void;
}

function bridgeCandidate(): Partial<NativeBrowserBridge> | undefined {
  return (window as { kimiDesktop?: Partial<NativeBrowserBridge> }).kimiDesktop;
}

export function getNativeBrowserBridge(): NativeBrowserBridge | null {
  const bridge = bridgeCandidate();
  if (
    typeof bridge?.getBrowserState !== 'function' ||
    typeof bridge.browserNavigate !== 'function' ||
    typeof bridge.browserBack !== 'function' ||
    typeof bridge.browserForward !== 'function' ||
    typeof bridge.browserReload !== 'function' ||
    typeof bridge.browserFind !== 'function' ||
    typeof bridge.browserStopFind !== 'function' ||
    typeof bridge.browserPrint !== 'function' ||
    typeof bridge.browserZoom !== 'function' ||
    typeof bridge.browserToggleDeviceMode !== 'function' ||
    typeof bridge.browserSetDeviceMode !== 'function' ||
    typeof bridge.browserCaptureScreenshot !== 'function' ||
    typeof bridge.browserSetOccluded !== 'function' ||
    typeof bridge.browserSetFocusEmulation !== 'function' ||
    typeof bridge.browserFocusChrome !== 'function' ||
    typeof bridge.browserGetSites !== 'function' ||
    typeof bridge.browserGetSite !== 'function' ||
    typeof bridge.browserSetSitePermission !== 'function' ||
    typeof bridge.browserSetSiteAutoplay !== 'function' ||
    typeof bridge.browserSetSiteSound !== 'function' ||
    typeof bridge.browserClearSiteData !== 'function' ||
    typeof bridge.browserGetSystemPermissionStates !== 'function' ||
    typeof bridge.browserOpenSystemPermissionSettings !== 'function' ||
    typeof bridge.browserGetData !== 'function' ||
    typeof bridge.browserUpdatePreferences !== 'function' ||
    typeof bridge.browserClearHistory !== 'function' ||
    typeof bridge.browserClearDownloads !== 'function' ||
    typeof bridge.browserOpenDownload !== 'function' ||
    typeof bridge.browserGetDownloads !== 'function' ||
    typeof bridge.browserRemoveDownload !== 'function' ||
    typeof bridge.browserWatchDownloads !== 'function' ||
    typeof bridge.onBrowserDownloads !== 'function' ||
    typeof bridge.browserClearData !== 'function' ||
    typeof bridge.browserSetBounds !== 'function' ||
    typeof bridge.browserSetVisible !== 'function' ||
    typeof bridge.browserClose !== 'function' ||
    typeof bridge.browserClone !== 'function' ||
    typeof bridge.browserTabCommand !== 'function' ||
    typeof bridge.browserGetSessions !== 'function' ||
    typeof bridge.browserSaveSessions !== 'function' ||
    typeof bridge.browserSuspend !== 'function' ||
    typeof bridge.onBrowserState !== 'function'
  ) {
    return null;
  }
  return bridge as NativeBrowserBridge;
}

export function canUseNativeBrowser(): boolean {
  return getNativeBrowserBridge() !== null;
}

export interface LocalFileBrowserBridge {
  browserOpenLocalFile: (browserId: BrowserId, target: string, urlSuffix?: string) => Promise<void>;
  browserLocalPagesAllowed: () => Promise<boolean>;
}

export function getLocalFileBrowserBridge(): LocalFileBrowserBridge | null {
  const bridge = (window as { kimiDesktop?: Partial<LocalFileBrowserBridge> }).kimiDesktop;
  return typeof bridge?.browserOpenLocalFile === 'function' ? bridge as LocalFileBrowserBridge : null;
}

export function getNativeBrowserAutomationBridge(): NativeBrowserAutomationBridge | null {
  const bridge = (window as { kimiDesktop?: Partial<NativeBrowserAutomationBridge> }).kimiDesktop;
  if (
    typeof bridge?.onBrowserAutomationUiRequest !== 'function' ||
    typeof bridge.browserAutomationUiRespond !== 'function'
  ) {
    return null;
  }
  return bridge as NativeBrowserAutomationBridge;
}

export interface BrowserPageControlBridge {
  onBrowserAgentActivity: (cb: (activity: BrowserAgentActivity) => void) => () => void;
  browserTakeOver: (browserId: BrowserId) => Promise<void>;
  browserHandBack: (browserId: BrowserId) => Promise<void>;
}

export function getBrowserPageControlBridge(): BrowserPageControlBridge | null {
  const bridge = (window as { kimiDesktop?: Partial<BrowserPageControlBridge> }).kimiDesktop;
  return typeof bridge?.browserHandBack === 'function' && typeof bridge.browserTakeOver === 'function' && typeof bridge.onBrowserAgentActivity === 'function'
    ? bridge as BrowserPageControlBridge
    : null;
}

export interface BrowserToastHostBridge {
  browserToastSync: (payload: BrowserToastSync) => void;
  onBrowserToastEvent: (cb: (payload: BrowserToastEvent) => void) => () => void;
}

export function getBrowserToastBridge(): BrowserToastHostBridge | null {
  if (typeof window === 'undefined') return null;
  const candidate = (
    window as {
      kimiDesktop?: Partial<BrowserToastHostBridge> & { browserOverlaySupported?: boolean };
    }
  ).kimiDesktop;
  if (
    candidate?.browserOverlaySupported !== true ||
    typeof candidate.browserToastSync !== 'function' ||
    typeof candidate.onBrowserToastEvent !== 'function'
  ) {
    return null;
  }
  return {
    browserToastSync: candidate.browserToastSync,
    onBrowserToastEvent: candidate.onBrowserToastEvent,
  };
}
