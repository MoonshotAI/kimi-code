import type { IDisposable } from '@moonshot-ai/agent-core-v2';

import type { BrowserPolicySnapshot } from '../../shared/browser-policy';
import { IPC } from '../ipc/ipc-channels';
import { sendToRenderer } from '../window/window-registry';
import { observeBrowserControls } from './browser-control';
import { getBrowserPolicyMode, onDidChangeBrowserPolicy } from './browser-policy';
import { closeBrowser, isAgentBrowserTab, listBrowserStates } from './browser-view';

function enforceBrowserPolicyMode(mode: BrowserPolicySnapshot['mode']): void {
  if (mode === 'enabled') return;
  for (const { browserId } of listBrowserStates()) {
    if (mode === 'disabled' || !isAgentBrowserTab(browserId)) closeBrowser(browserId);
  }
}

export function wireBrowserPolicyEnforcement(): IDisposable {
  const apply = (snapshot: BrowserPolicySnapshot): void => {
    enforceBrowserPolicyMode(snapshot.mode);
    sendToRenderer(IPC.browserPolicyChanged, snapshot);
  };
  const subscription = onDidChangeBrowserPolicy(apply);
  const controlsSubscription = observeBrowserControls(() => {
    enforceBrowserPolicyMode(getBrowserPolicyMode());
  });
  enforceBrowserPolicyMode(getBrowserPolicyMode());
  return {
    dispose: () => {
      subscription.dispose();
      controlsSubscription();
    },
  };
}
