import { TIMEOUTS } from '@moonshot-ai/testkit/fixtures';
import { call, type FakeModel, type ModelRequest, type ReplyStep, type Step, type StepFactory } from '@moonshot-ai/testkit/model';

export const BROWSER_PERMISSION = { extra: { permission: { allow: [{ pattern: 'mcp__desktop_browser__run' }] } } };

type BrowserParams = Readonly<Record<string, unknown>>;

export function browse(operation: string, params?: BrowserParams): ReplyStep;
export function browse(operation: string, params: (request: ModelRequest) => BrowserParams): StepFactory;
export function browse(operation: string, params: BrowserParams | ((request: ModelRequest) => BrowserParams) = {}): ReplyStep | StepFactory {
  if (typeof params === 'function') return (request) => browse(operation, params(request));
  return call('mcp__desktop_browser__run', { protocol: 'kimi.browser/1.0.0', operation, ...params });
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
    browse('browser.create_tab', { url }),
    browse('browser.switch_tab', browserTab),
    browse('tab.wait_for_load', (request) => ({ ...browserTab(request), state: 'complete' })),
  ];
}

export function showsBrowserPage(title: string): (text: string) => boolean {
  const titled = new RegExp(String.raw`^ {2}title: ${title.replaceAll(/[.*+?^${}()|[\]\\]/g, String.raw`\$&`)}\r?$`, 'm');
  return (text) => titled.test(text) && /^ {2}loading: false\r?$/m.test(text);
}

export function browseUntil(model: FakeModel, operation: string, done: (text: string) => boolean, ...then: readonly [Step, ...Step[]]): StepFactory {
  let started: number | undefined;
  const poll: StepFactory = (request, context) => {
    const text = lastBrowserText(request);
    if (started !== undefined && done(text)) {
      const [next, ...rest] = then;
      model.script(...rest);
      return typeof next === 'function' ? next(request, context) : next;
    }
    started ??= Date.now();
    if (Date.now() - started >= TIMEOUTS.wait) throw new Error(`${operation} never showed the expected state; last browser tool text: ${JSON.stringify(text)}`);
    model.script(poll);
    return browse(operation, browserTab(request));
  };
  return poll;
}

export function uploadBrowserFile(model: FakeModel, file: string, ...then: readonly Step[]): Step[] {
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
    return browse('page.dialog.respond', { ...dialog, accept: true, files: [file] });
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
