import { TIMEOUTS, waitForEvent } from '@moonshot-ai/testkit/fixtures';
import { call, selectTools, type FakeModel, type ModelRequest, type ReplyStep, type Step, type StepFactory } from '@moonshot-ai/testkit/model';

import { BrowserRun } from './browser-context';

const BROWSER_TOOL = 'mcp__desktop_browser__run';

export const BROWSER_PERMISSION = { extra: { permission: { allow: [{ pattern: BROWSER_TOOL }] } } };

type BrowserParams = Readonly<Record<string, unknown>>;

const allowedBrowserErrors = new WeakMap<BrowserParams, string>();

export function browse(operation: string, params?: BrowserParams, allowedError?: string): ReplyStep;
export function browse(operation: string, params: (request: ModelRequest) => BrowserParams, allowedError?: string): StepFactory;
export function browse(operation: string, params: BrowserParams | ((request: ModelRequest) => BrowserParams) = {}, allowedError?: string): ReplyStep | StepFactory {
  if (typeof params === 'function') return (request) => browse(operation, params(request), allowedError);
  const args = { protocol: 'kimi.browser/1.0.0', operation, ...params };
  if (allowedError !== undefined) allowedBrowserErrors.set(args, allowedError);
  return call(BROWSER_TOOL, args);
}

export async function checkBrowserToolResults(
  model: FakeModel,
  timeoutMs: number,
  run: (scope: BrowserRun) => Promise<void>,
  drainTimeoutMs: number = TIMEOUTS.server,
): Promise<void> {
  const scope = new BrowserRun();
  let checked = 0;
  let failure: Error | undefined;
  const watch = model.waitForRequest(request => {
    if (request.index < checked || failure) return false;
    checked = request.index + 1;
    const problem = browserToolProblem(model, request);
    if (!problem) return false;
    failure = new Error(problem);
    scope.cancel(failure);
    return true;
  }, { timeoutMs });
  const body = Promise.resolve().then(() => {
    scope.signal.throwIfAborted();
    return run(scope);
  });
  try {
    await Promise.race([body, watch.catch(() => body)]);
  } catch (cause) {
    if (!failure) throw cause;
  }
  const original = failure;
  if (!original) return;

  try {
    await waitForEvent<void>(settle => {
      void scope.drained(body).then(settle);
      return () => {};
    }, { timeoutMs: drainTimeoutMs, describe: () => 'the cancelled browser scenario to finish' });
  } catch {
    original.message += '\nThe cancelled browser scenario did not finish before cleanup.';
  }
  throw original;
}

function browserToolProblem(model: FakeModel, request: ModelRequest): string | undefined {
  const messages = request.view.messages;
  const assistant = messages.findLastIndex(({ role }) => role === 'assistant');
  const calls = messages[assistant]?.calls.filter(({ name }) => name === BROWSER_TOOL);
  if (calls === undefined || calls.length === 0) return undefined;
  for (const { role, text, callId } of messages.slice(assistant + 1)) {
    if (role !== 'tool' || callId === undefined || !calls.some(({ id }) => id === callId)) continue;
    if (/^ok: true\r?$/m.test(text)) continue;
    const code = /^error:\r?\n {2}code: ([A-Z_0-9]+)\r?$/m.exec(text)?.[1];
    const args = browserCallArgs(model, callId);
    if (code !== undefined && args !== undefined && allowedBrowserErrors.get(args) === code) continue;
    const operation = (typeof args?.['operation'] === 'string' ? args['operation'] : /^operation: ([\w.]+)\r?$/m.exec(text)?.[1]) ?? BROWSER_TOOL;
    const status = code === undefined ? 'failed without a browser error code' : `→ ${code}`;
    return `Browser tool ${operation} ${status}\n${text}`;
  }
  return undefined;
}

function browserCallArgs(model: FakeModel, callId: string): BrowserParams | undefined {
  for (const { step, index } of model.requests().toReversed()) {
    if (step?.kind !== 'reply') continue;
    const calls = step.parts.filter((part) => part.type === 'call');
    const match = calls.find(({ call: tool }, position) => (tool.id ?? model.callId(index, position)) === callId);
    if (match !== undefined) return match.call.args;
  }
  return undefined;
}

export function lastBrowserText(request: ModelRequest): string {
  const text = request.texts('tool').at(-1);
  if (text === undefined) throw new Error(`Request ${request.index} has no browser tool text: ${JSON.stringify(request.texts('tool'))}`);
  return text;
}

export function browserTab(request: ModelRequest): { tabId: string } {
  const texts = request.texts('tool');
  for (const text of texts.toReversed()) {
    const tabId = text.match(/^tab:\r?\n {2}tabId: ([\w-]+)$/m)?.[1];
    if (tabId !== undefined) return { tabId };
  }
  throw new Error(`Missing tab.tabId in browser tool text: ${JSON.stringify(texts)}`);
}

export function browserElement(request: ModelRequest, role: string, name: string): BrowserParams {
  const text = lastBrowserText(request);
  const snapshotId = text.match(/^ {2}snapshotId: ([\w-]+)$/m)?.[1];
  const ref = browserRows(text, 'elements').find((row) => row['role'] === role && row['name'] === name)?.['ref'];
  if (snapshotId === undefined || ref === undefined || !/^[\w-]+$/.test(ref)) {
    throw new Error(`Missing snapshotId/ref for ${role} ${JSON.stringify(name)} in browser tool text: ${JSON.stringify(text)}`);
  }
  return { ...browserTab(request), snapshotId, ref };
}

export function browserDialog(request: ModelRequest, kind = 'file'): BrowserParams {
  const text = lastBrowserText(request);
  const listed = new RegExp(String.raw`^pendingDialogs\[1\]:\r?\n {2}- dialogId: ([\w-]+)\r?\n {4}tabId: ([\w-]+)\r?\n {4}kind: ${kind}(?:\r?\n|$)`, 'm').exec(text);
  if (listed !== null) return { tabId: listed[2]!, dialogId: listed[1]! };
  const row = /^pendingDialogs\[\d+\]\{/m.test(text) ? browserRows(text, 'pendingDialogs').find((candidate) => candidate['kind'] === kind) : undefined;
  if (row?.['dialogId'] === undefined || row['tabId'] === undefined) {
    throw new Error(`Missing ${kind} dialogId in browser tool text: ${JSON.stringify(text)}`);
  }
  return { tabId: row['tabId'], dialogId: row['dialogId'] };
}

export function openBrowserPage(url: string): Step[] {
  return [
    selectTools(BROWSER_TOOL),
    browse('browser.create_tab', { url }),
    browse('browser.switch_tab', browserTab),
    browse('tab.wait_for_load', (request) => ({ ...browserTab(request), state: 'complete' })),
  ];
}

export function showsBrowserPage(title: string): (text: string) => boolean {
  const titled = new RegExp(String.raw`^ {2}title: ${title.replaceAll(/[.*+?^${}()|[\]\\]/g, String.raw`\$&`)}\r?$`, 'm');
  return (text) => titled.test(text) && /^ {2}loading: false\r?$/m.test(text);
}

export function uploadBrowserFile(model: FakeModel, { file, requiresApproval }: { readonly file: string; readonly requiresApproval?: true }, ...then: readonly Step[]): Step[] {
  let started = 0;
  const chooser: StepFactory = (request) => {
    const text = lastBrowserText(request);
    if (/^ok: true$/m.test(text) && /^operation: page.dialog.get$/m.test(text) && /^pendingDialogs: \[\]$/m.test(text)) {
      if (Date.now() - started >= TIMEOUTS.wait) throw new Error(`The file chooser did not open; last browser tool text: ${JSON.stringify(text)}`);
      model.script(chooser);
      return browse('page.dialog.get', browserTab(request));
    }
    const dialog = browserDialog(request);
    model.script(...then);
    return browse('page.dialog.respond', { ...dialog, accept: true, files: [file] }, requiresApproval === true ? 'WAITING_FOR_USER' : undefined);
  };
  return [
    browse('browser.activate_tab', browserTab),
    browse('page.elements.snapshot', browserTab),
    browse('page.element.click', (request) => browserElement(request, 'textbox', 'Receipt')),
    (request) => {
      started = Date.now();
      model.script(chooser);
      return browse('page.dialog.get', browserTab(request));
    },
  ];
}

function browserRows(text: string, key: 'elements' | 'pendingDialogs'): Readonly<Record<string, string>>[] {
  const lines = text.split(/\r?\n/);
  const index = lines.findIndex((line) => new RegExp(`^ *${key}\\[\\d+\\]\\{[^}]+\\}:$`).test(line));
  const header = lines[index]?.match(/^( *)\w+\[(\d+)\]\{([^}]+)\}:$/);
  if (header === undefined || header === null) throw new Error(`Missing ${key} rows in browser tool text: ${JSON.stringify(text)}`);
  const columns = header[3]!.split(',');
  return lines.slice(index + 1, index + 1 + Number(header[2])).map((line) => {
    const values = line.trim().split(',');
    if (!line.startsWith(`${header[1]}  `) || values.length !== columns.length) {
      throw new Error(`Unexpected ${key} row in browser tool text: ${JSON.stringify(text)}`);
    }
    return Object.fromEntries(columns.map((column, position) => [column, values[position]!]));
  });
}
