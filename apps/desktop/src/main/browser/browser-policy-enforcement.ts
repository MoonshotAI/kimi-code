import type { IDisposable } from '@moonshot-ai/agent-core-v2';

import type { BrowserPolicySnapshot } from '../../shared/browser-policy';
import { IPC } from '../ipc/ipc-channels';
import { sendToRenderer } from '../window/window-registry';
import { observeBrowserControls } from './browser-control';
import { getBrowserPolicy, onDidChangeBrowserPolicy } from './browser-policy';
import { closeBrowser, isAgentBrowserTab, listBrowserStates } from './browser-view';

function enforceBrowserPolicy(snapshot: BrowserPolicySnapshot): void {
  if (snapshot.mode === 'enabled') return;
  for (const { browserId } of listBrowserStates()) {
    if (snapshot.mode === 'disabled' || !isAgentBrowserTab(browserId)) closeBrowser(browserId);
  }
}

export function wireBrowserPolicyEnforcement(): IDisposable {
  const apply = (snapshot: BrowserPolicySnapshot): void => {
    enforceBrowserPolicy(snapshot);
    sendToRenderer(IPC.browserPolicyChanged, snapshot);
  };
  const subscription = onDidChangeBrowserPolicy(apply);
  const controlsSubscription = observeBrowserControls(() => {
    const snapshot = getBrowserPolicy();
    if (snapshot.mode !== 'enabled') enforceBrowserPolicy(snapshot);
  });
  enforceBrowserPolicy(getBrowserPolicy());
  return {
    dispose: () => {
      subscription.dispose();
      controlsSubscription();
    },
  };
}
