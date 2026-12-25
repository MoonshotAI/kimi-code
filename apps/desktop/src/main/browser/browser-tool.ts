import { formatBrowserToolResult } from './browser-tool-output';
import {
  describeInvalidBrowserRunRequest,
  asBrowserRunRequest,
  BROWSER_OPERATIONS,
} from '../../shared/browser-automation';
import { browserTakeoverRefusal, isAgentLocalFileAddress, runBrowserAutomation } from './browser-automation';
import type { BrowserOperationErrorCode, BrowserOperationResultEvent } from '../diagnostics/telemetry-events';
import { trySendDesktopEvent } from '../diagnostics/track';
import { DESKTOP_BROWSER_DISABLED_ERROR, describeRestrictedDesktopBrowser } from '../../engine/browser/browser-tool-definition';
import type { BrowserSubagentRun } from '../../shared/browser-run';
import { browserOperationActs } from './browser-activity';
import { browserControlOwnership } from './browser-control-ownership';
import { DESKTOP_BROWSER_SUBAGENT_RUN_REASON, type DesktopBrowserSubagentRun } from './browser-subagent-control';

export interface DesktopBrowserAgentControl {
  enabled(): boolean;
  onDidChange(listener: (enabled: boolean) => void): () => void;
}

export interface DesktopBrowserAccess {
  allows(sessionId: string): boolean;
  resolveRun(sessionId: string, run: BrowserSubagentRun): DesktopBrowserSubagentRun | null;
}

export const DESKTOP_BROWSER_SUBAGENT_RUN_ERROR = describeRestrictedDesktopBrowser(DESKTOP_BROWSER_SUBAGENT_RUN_REASON);

export type DesktopBrowserToolContent =
  | { type: 'text'; text: string }
  | { type: 'image'; data: string; mimeType: string };

export interface DesktopBrowserToolResult {
  content: DesktopBrowserToolContent[];
  isError: boolean;
  takenOver?: boolean;
}

export interface DesktopBrowserToolRequest {
  readonly sessionId: string;
  readonly args: unknown;
  readonly agentId?: string;
  readonly mainTurnNumber?: number;
  readonly run?: BrowserSubagentRun;
  readonly signal: AbortSignal;
  readonly imageMaxEdgePx: number;
}

function browserOperationOf(args: unknown): BrowserOperationResultEvent['operation'] {
  if (typeof args !== 'object' || args === null || Array.isArray(args)) return 'unknown';
  const operation = (args as Record<string, unknown>)['operation'];
  return BROWSER_OPERATIONS.find(item => item === operation) ?? 'unknown';
}

function refusal(text: string): DesktopBrowserToolResult {
  return { content: [{ type: 'text', text }], isError: true };
}

function trackBrowserOperation(
  operation: BrowserOperationResultEvent['operation'],
  errorCode: BrowserOperationErrorCode | undefined,
  startedAt: number,
  caller: BrowserOperationResultEvent['caller'],
  sessionId: string,
): void {
  try {
    trySendDesktopEvent('browser_operation_result', {
      operation,
      ok: errorCode === undefined,
      ...(errorCode === undefined ? {} : { error_code: errorCode }),
      duration_ms: Date.now() - startedAt,
      caller,
      session_id: sessionId,
    });
  } catch {}
}

export async function refuseDesktopBrowserToolAfterTakeover(
  access: Pick<DesktopBrowserAccess, 'allows'>,
  request: DesktopBrowserToolRequest,
): Promise<DesktopBrowserToolResult | undefined> {
  const { sessionId, args, run, signal } = request;
  if (!access.allows(sessionId)) return undefined;
  const input = asBrowserRunRequest(args, { isLocalFileAddress: isAgentLocalFileAddress });
  if (input === null) return undefined;
  const startedAt = Date.now();
  const result = await browserTakeoverRefusal(input, sessionId, run, signal);
  if (result === undefined) return undefined;
  trackBrowserOperation(result.operation, result.error?.code ?? 'INTERNAL_ERROR', startedAt, run === undefined ? 'main' : 'subagent', sessionId);
  return refusal(formatBrowserToolResult(result));
}

const HANDED_BACK_SKIPPED = 'The user was in control of this page and has now handed it back to you. This operation was not carried out, because the page may have changed. Read the page again, then continue your task.';
const HANDED_BACK_INTERRUPTED = 'The user took control of this page while this operation was running and has now handed it back to you. The operation may have been carried out fully, partly or not at all. Read the page again, then continue your task.';

function handedBackResult(operation: BrowserOperationResultEvent['operation'], message: string): DesktopBrowserToolResult {
  if (operation === 'unknown') return refusal(message);
  return refusal(formatBrowserToolResult({ ok: false, operation, error: { code: 'BROWSER_HANDED_BACK', message } }));
}

export type HeldBrowserToolRequest = DesktopBrowserToolRequest & { readonly agentId: string };

export async function holdBeforeBrowserTool(request: HeldBrowserToolRequest): Promise<DesktopBrowserToolResult | undefined> {
  const { sessionId, agentId, signal } = request;
  const operation = browserOperationOf(request.args);
  const held = await browserControlOwnership.waitForHandBack(sessionId, request.run, agentId, signal);
  if (held === 'handed_back' && operation !== 'unknown' && operation !== 'browser.create_tab' && browserOperationActs(operation)) {
    return handedBackResult(operation, HANDED_BACK_SKIPPED);
  }
  return undefined;
}

export async function holdAfterBrowserTool<R extends { readonly takenOver?: boolean }>(request: HeldBrowserToolRequest, result: R): Promise<Omit<R, 'takenOver'> | DesktopBrowserToolResult> {
  if (result.takenOver !== true) return result;
  const { takenOver: _takenOver, ...refused } = result;
  const outcome = await browserControlOwnership.waitForHandBack(request.sessionId, request.run, request.agentId, request.signal);
  return outcome === 'handed_back' || outcome === 'free' ? handedBackResult(browserOperationOf(request.args), HANDED_BACK_INTERRUPTED) : refused;
}

export async function runHeldBrowserTool(
  request: HeldBrowserToolRequest,
  run: () => Promise<DesktopBrowserToolResult>,
): Promise<DesktopBrowserToolResult> {
  return await holdBeforeBrowserTool(request) ?? holdAfterBrowserTool(request, await run());
}

export async function runDesktopBrowserTool(access: DesktopBrowserAccess, request: DesktopBrowserToolRequest): Promise<DesktopBrowserToolResult> {
  const { sessionId, args, signal } = request;
  const startedAt = Date.now();
  let operation = browserOperationOf(args);
  let caller: BrowserOperationResultEvent['caller'] = 'main';
  let errorCode: BrowserOperationErrorCode | undefined = 'INTERNAL_ERROR';
  try {
    if (!access.allows(sessionId)) {
      errorCode = 'CONTROL_DISABLED';
      return refusal(DESKTOP_BROWSER_DISABLED_ERROR);
    }
    let run: DesktopBrowserSubagentRun | undefined;
    if (request.run !== undefined) {
      run = access.resolveRun(sessionId, request.run) ?? undefined;
      if (run === undefined) {
        errorCode = 'SUBAGENT_RUN_INVALID';
        return refusal(DESKTOP_BROWSER_SUBAGENT_RUN_ERROR);
      }
      caller = 'subagent';
    }
    const requestOptions = { isLocalFileAddress: isAgentLocalFileAddress };
    const input = asBrowserRunRequest(args, requestOptions);
    if (input === null) {
      errorCode = 'INVALID_ARGS';
      return refusal(describeInvalidBrowserRunRequest(args, requestOptions));
    }
    const identity = run ?? (request.mainTurnNumber === undefined ? undefined : { mainTurnNumber: request.mainTurnNumber });
    const result = await runBrowserAutomation(input, signal, sessionId, identity, request.imageMaxEdgePx, ...(request.agentId === undefined ? [] : [request.agentId]));
    operation = result.operation;
    errorCode = result.ok ? undefined : result.error?.code ?? 'INTERNAL_ERROR';
    const content: DesktopBrowserToolContent[] = [{ type: 'text', text: formatBrowserToolResult(result) }];
    const image = result.visual ?? result.crop;
    if (image !== undefined) {
      content.push({ type: 'image', data: image.data, mimeType: image.mimeType });
    }
    return { content, isError: !result.ok, ...(request.agentId !== undefined && errorCode === 'BROWSER_USER_TAKEOVER' ? { takenOver: true } : {}) };
  } finally {
    trackBrowserOperation(operation, errorCode, startedAt, caller, sessionId);
  }
}
