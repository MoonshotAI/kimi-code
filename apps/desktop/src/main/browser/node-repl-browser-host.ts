import { asBrowserRunRequest, describeInvalidBrowserRunRequest, type BrowserOperation } from '../../shared/browser-automation';
import { isAgentLocalFileAddress, resolveBrowserCdpTarget, runBrowserAutomation } from './browser-automation';
import { notifyBrowserAgentAction, observeBrowserControls } from './browser-control';
import { blockingBrowserDialogs, onBrowserDialogOpened } from './browser-dialogs';
import type { DesktopBrowserHost } from './browser-host';
import { NodeReplBrowserBroker, type NodeReplBrowserHost } from './node-repl-browser';
import type { NodeReplBrowserChannel } from '../../shared/node-repl-browser';

export function desktopNodeReplBrowserHost(browser: DesktopBrowserHost, sessionId: string): NodeReplBrowserHost {
  return {
    allows: () => browser.allows(sessionId),
    run: async (value, signal) => {
      const options = { isLocalFileAddress: isAgentLocalFileAddress };
      const request = asBrowserRunRequest(value, options);
      if (request === null) {
        return { ok: false, operation: value['operation'] as BrowserOperation, error: { code: 'INVALID_REQUEST', message: describeInvalidBrowserRunRequest(value, options) } };
      }
      return runBrowserAutomation(request, signal, sessionId);
    },
    target: async (tabId, signal) => {
      const { browserId, webContents, assertControl } = await resolveBrowserCdpTarget(sessionId, tabId, signal);
      return {
        webContents,
        assertControl,
        noteAction: () => { notifyBrowserAgentAction(browserId); },
        onDialog: (listener) => onBrowserDialogOpened(browserId, (dialog) => {
          if (blockingBrowserDialogs(browserId).some((item) => item.dialogId === dialog.dialogId)) listener(dialog);
        }),
      };
    },
    observeControls: (listener) => {
      const stop = observeBrowserControls(listener);
      return () => { stop(); };
    },
  };
}

export function createLocalNodeReplBrowserChannel(browser: DesktopBrowserHost, sessionId: string, post: (message: Record<string, unknown>) => void): NodeReplBrowserChannel {
  return new NodeReplBrowserBroker(desktopNodeReplBrowserHost(browser, sessionId), post);
}
