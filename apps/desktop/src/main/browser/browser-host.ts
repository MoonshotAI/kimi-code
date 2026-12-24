import type { IDisposable } from '@moonshot-ai/agent-core-v2';
import type { IHostBrowser } from './browser-host-contract';
import { Emitter } from '@moonshot-ai/agent-core-v2/_base/event';
import type { BrowserSubagentRun } from '../../shared/browser-run';
import {
  DESKTOP_BROWSER_CONTROL_OFF_REASON,
  DESKTOP_BROWSER_DISABLED_ERROR,
  DESKTOP_BROWSER_TOOL,
  DESKTOP_BROWSER_UNAVAILABLE_NOTICE,
  describeBlockedDesktopBrowser,
  describeRejectedDesktopBrowserApproval,
  describeToolPolicyDesktopBrowser,
  refuseDesktopBrowserToolAfterTakeover,
  runDesktopBrowserTool,
  runHeldBrowserTool,
  type DesktopBrowserAccess,
  type DesktopBrowserAgentControl,
} from './browser-tool';
import { BrowserSubagentRunRegistry, type DesktopBrowserSubagentRun } from './browser-subagent-control';
import { finishBrowserAgentTurn, observeBrowserMainTurn, restoreBrowserSubagentRuns, revokeBrowserSubagentRun } from './browser-control';
import type { BrowserControlTrigger } from '../diagnostics/telemetry-events';
import type { BrowserDialogReminder } from './browser-automation';
import { formatBrowserDialogReminder } from './browser-dialog-reminder';

const DESKTOP_BROWSER_ROUTING_GUIDANCE = `- Follow the user's requested browser, profile, or tool. If it is unavailable, explain why and wait for the user to choose. If the user rejects an approval or explicitly says not to operate a browser, stop and ask; do not switch to Kimi Web Extension (formerly known as Kimi WebBridge), CU, shell, or another path.
- For a one-off lookup of public information, prefer WebSearch or FetchURL. Use a browser when the task requires opening a page, inspecting the current tab, taking a screenshot, or verifying rendering. Use Computer Use (if available) for native desktop apps, system UI, and cross-app tasks.
- For web tasks, keep using the browser already in use for the current task when it remains suitable. Default to the built-in browser when neither option has a clear advantage.
- Use Kimi Web Extension when the task needs the user's real Chrome or Edge tabs, profile, extensions, password manager, or enterprise authentication, or when the built-in browser cannot perform the required network request and response inspection, PDF export, popup OAuth flow, or external protocol handling. Kimi Web Extension is ready only when its skill is available and both its daemon and browser extension are connected. If it is not ready, use the built-in browser for ordinary tasks; if a real browser is required or was requested by the user, explain the required configuration and wait.
- If the built-in browser is already logged in, keep using it. Switch to Kimi Web Extension solely to reuse an existing login only when all of these are true: the built-in browser is not logged in, the target profile is known to be logged in, Kimi Web Extension is ready, and the task is lightweight and low-risk. Prefer the built-in browser for long-running, multi-step, high-frequency, or background tasks, and for guest or test accounts, sign-out, account switching, or storage clearing.
- If locating an element fails, the page does not change, or a submission result is unclear, inspect the page and relevant tabs first; do not repeat the submission. Consider switching tools only when the current tool is unavailable or does not support the required operation.
- When both the built-in browser and Kimi Web Extension are unavailable, verify that Computer Use (if available) has a working browser path, then tell the user and use it for lightweight, low-risk tasks. For batch or high-frequency work, test-account activity, or operations that could affect real accounts or stored data, get user consent before using Computer Use. If none of the three paths is available, explain why and offer the options of re-enabling the built-in browser or configuring Kimi Web Extension.`;

export const DESKTOP_BROWSER_ENABLED_REMINDER = `The Kimi Code Desktop built-in browser is available. With on-demand tool loading, call select_tools with \`mcp__desktop_browser__run\` to load it before use.\n\n${DESKTOP_BROWSER_ROUTING_GUIDANCE}`;
export const DESKTOP_BROWSER_DIRECT_REMINDER = `The Kimi Code Desktop built-in browser is available. Call \`mcp__desktop_browser__run\` directly to use it.\n\n${DESKTOP_BROWSER_ROUTING_GUIDANCE}`;
export const DESKTOP_BROWSER_DISABLED_REMINDER = describeBlockedDesktopBrowser(DESKTOP_BROWSER_CONTROL_OFF_REASON);

const SUBAGENT_CONTROL_DISABLED: DesktopBrowserAgentControl = { enabled: () => false, onDidChange: () => () => {} };

export interface DesktopBrowserDialogSource {
  collect(sessionId: string, agentId?: string): Promise<BrowserDialogReminder | undefined>;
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
      disabledReminder: DESKTOP_BROWSER_DISABLED_REMINDER,
      unavailableNotice: DESKTOP_BROWSER_UNAVAILABLE_NOTICE,
      controlOffGuidance: DESKTOP_BROWSER_DISABLED_ERROR,
      describeToolPolicy: describeToolPolicyDesktopBrowser,
      describeRejectedApproval: describeRejectedDesktopBrowserApproval,
    },
    onDidChangeAvailability: availability.event,
    allows: (sessionId) => control.enabled() || kept.has(sessionId),
    keepSession: (sessionId) => { kept.add(sessionId); },
    observeMainTurn: observeBrowserMainTurn,
    finishAgentTurn: finishBrowserAgentTurn,
    runHeld: runHeldBrowserTool,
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
    dialogReminder: async (sessionId, agentId) => {
      const reminder = await dialogs?.collect(sessionId, ...(agentId === undefined ? [] : [agentId]));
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
