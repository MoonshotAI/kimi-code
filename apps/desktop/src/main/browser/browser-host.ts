import type { IDisposable } from '@moonshot-ai/agent-core-v2';
import type { HostBrowserRunResult, IHostBrowser } from '../../engine/browser/browser-host-contract';
import { DESKTOP_BROWSER_MESSAGES, DESKTOP_BROWSER_TOOL } from '../../engine/browser/browser-tool-definition';
import { Emitter } from '@moonshot-ai/agent-core-v2/_base/event';
import type { BrowserSubagentRun } from '../../shared/browser-run';
import {
  holdAfterBrowserTool,
  holdBeforeBrowserTool,
  refuseDesktopBrowserToolAfterTakeover,
  runDesktopBrowserTool,
  runHeldBrowserTool,
  type DesktopBrowserAccess,
  type DesktopBrowserAgentControl,
  type DesktopBrowserToolResult,
  type HeldBrowserToolRequest,
} from './browser-tool';
import { BrowserSubagentRunRegistry, type DesktopBrowserSubagentRun } from './browser-subagent-control';
import { finishBrowserAgentTurn, observeBrowserMainTurn, restoreBrowserSubagentRuns, revokeBrowserSubagentRun } from './browser-control';
import type { BrowserControlTrigger } from '../diagnostics/telemetry-events';
import type { BrowserDialogReminder } from './browser-automation';
import { formatBrowserDialogReminder } from './browser-dialog-reminder';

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
  holdBeforeRun(request: HeldBrowserToolRequest): Promise<DesktopBrowserToolResult | undefined>;
  holdAfterRun(request: HeldBrowserToolRequest, result: HostBrowserRunResult): Promise<HostBrowserRunResult>;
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
    messages: DESKTOP_BROWSER_MESSAGES,
    onDidChangeAvailability: availability.event,
    allows: (sessionId) => control.enabled() || kept.has(sessionId),
    keepSession: (sessionId) => { kept.add(sessionId); },
    observeMainTurn: observeBrowserMainTurn,
    finishAgentTurn: finishBrowserAgentTurn,
    runHeld: runHeldBrowserTool,
    holdBeforeRun: holdBeforeBrowserTool,
    holdAfterRun: holdAfterBrowserTool,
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
