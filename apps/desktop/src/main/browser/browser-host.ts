import type { IDisposable } from '@moonshot-ai/agent-core-v2';
import type { IHostBrowser } from '../../engine/browser/browser-host-contract';
import {
  DESKTOP_BROWSER_DISABLED_ERROR,
  DESKTOP_BROWSER_DISABLED_REMINDER,
  DESKTOP_BROWSER_DIRECT_REMINDER,
  DESKTOP_BROWSER_ENABLED_REMINDER,
  DESKTOP_BROWSER_MANAGED_DISABLED_REMINDER,
  DESKTOP_BROWSER_UNAVAILABLE_NOTICE,
  DESKTOP_BROWSER_TOOL,
  describeRejectedDesktopBrowserApproval,
  describeToolPolicyDesktopBrowser,
} from '../../engine/browser/browser-tool-definition';
import { Emitter } from '@moonshot-ai/agent-core-v2/_base/event';
import type { BrowserSubagentRun } from '../../shared/browser-run';
import {
  refuseDesktopBrowserToolAfterTakeover,
  runDesktopBrowserTool,
  type DesktopBrowserAccess,
  type DesktopBrowserAgentControl,
} from './browser-tool';
import { BrowserSubagentRunRegistry, type DesktopBrowserSubagentRun } from './browser-subagent-control';
import { observeBrowserMainTurn, restoreBrowserSubagentRuns, revokeBrowserSubagentRun } from './browser-control';
import { isBrowserAgentHardDisabled } from './browser-policy';
import type { BrowserControlTrigger } from '../diagnostics/telemetry-events';
import type { BrowserDialogReminder } from './browser-automation';
import { formatBrowserDialogReminder } from './browser-dialog-reminder';

export { DESKTOP_BROWSER_MANAGED_DISABLED_REMINDER };

const SUBAGENT_CONTROL_DISABLED: DesktopBrowserAgentControl = { enabled: () => false, onDidChange: () => () => {} };

export interface DesktopBrowserDialogSource {
  collect(sessionId: string): Promise<BrowserDialogReminder | undefined>;
}

export interface DesktopBrowserHost extends IHostBrowser, DesktopBrowserAccess, IDisposable {
  readonly control: DesktopBrowserAgentControl;
  readonly subagentControl: DesktopBrowserAgentControl;
  readonly kept: Set<string>;
  readonly runs: BrowserSubagentRunRegistry;
  resolveRun(sessionId: string, run: BrowserSubagentRun): DesktopBrowserSubagentRun | null;
}

export function createDesktopBrowserHost(
  control: DesktopBrowserAgentControl,
  subagentControl: DesktopBrowserAgentControl = SUBAGENT_CONTROL_DISABLED,
  dialogs?: DesktopBrowserDialogSource,
): DesktopBrowserHost {
  const kept = new Set<string>();
  const runs = new BrowserSubagentRunRegistry(() => control.enabled() && subagentControl.enabled());
  const availability = new Emitter<void>();
  let revokeTrigger: BrowserControlTrigger | undefined;
  const syncSubagentRuns = (): void => {
    if (control.enabled() && subagentControl.enabled()) {
      restoreBrowserSubagentRuns();
      return;
    }
    revokeTrigger = 'ipc';
    try {
      runs.revokeAll();
    } finally {
      revokeTrigger = undefined;
    }
  };
  const subscriptions = [
    control.onDidChange((enabled) => {
      syncSubagentRuns();
      if (enabled) kept.clear();
      availability.fire();
    }),
    subagentControl.onDidChange(syncSubagentRuns),
    runs.onDidRevoke((sessionId, run) => revokeBrowserSubagentRun(sessionId, run, revokeTrigger)),
  ];
  const host: DesktopBrowserHost = {
    _serviceBrand: undefined,
    control,
    subagentControl,
    kept,
    runs,
    tool: DESKTOP_BROWSER_TOOL,
    messages: {
      enabledReminder: DESKTOP_BROWSER_ENABLED_REMINDER,
      directReminder: DESKTOP_BROWSER_DIRECT_REMINDER,
      get disabledReminder() {
        return isBrowserAgentHardDisabled()
          ? DESKTOP_BROWSER_MANAGED_DISABLED_REMINDER
          : DESKTOP_BROWSER_DISABLED_REMINDER;
      },
      unavailableNotice: DESKTOP_BROWSER_UNAVAILABLE_NOTICE,
      get controlOffGuidance() {
        return isBrowserAgentHardDisabled()
          ? DESKTOP_BROWSER_MANAGED_DISABLED_REMINDER
          : DESKTOP_BROWSER_DISABLED_ERROR;
      },
      describeToolPolicy: describeToolPolicyDesktopBrowser,
      describeRejectedApproval: describeRejectedDesktopBrowserApproval,
    },
    onDidChangeAvailability: availability.event,
    allows: (sessionId) => !isBrowserAgentHardDisabled() && (control.enabled() || kept.has(sessionId)),
    keepSession: (sessionId) => {
      if (!isBrowserAgentHardDisabled()) kept.add(sessionId);
    },
    observeMainTurn: observeBrowserMainTurn,
    resolveRun: (sessionId, run) => runs.resolve(sessionId, run),
    run: (request) => runDesktopBrowserTool(host, request),
    refuseBeforeApproval: (request) => refuseDesktopBrowserToolAfterTakeover(host, request),
    attachSubagent: (sessionId, agent) => runs.attach(sessionId, agent),
    describeSubagent: (sessionId, agentId, generation, description) => runs.describe(sessionId, agentId, generation, description),
    finishSubagentTurn: (sessionId, run) => runs.finish(sessionId, run),
    closeSubagent: (sessionId, agentId, generation) => runs.closeAgent(sessionId, agentId, generation),
    closeSession: (sessionId) => {
      runs.closeSession(sessionId);
      kept.delete(sessionId);
    },
    dialogReminder: async (sessionId) => {
      const reminder = await dialogs?.collect(sessionId);
      return reminder === undefined ? undefined : formatBrowserDialogReminder(reminder);
    },
    dispose: () => {
      for (const unsubscribe of subscriptions) unsubscribe();
      availability.dispose();
      kept.clear();
    },
  };
  return host;
}
