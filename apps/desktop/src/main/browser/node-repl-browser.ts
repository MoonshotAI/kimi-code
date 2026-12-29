import type { WebContents } from 'electron';
import { BROWSER_AUTOMATION_PROTOCOL, type BrowserRunResult, type BrowserTabSnapshot } from '../../shared/browser-automation';
import { NODE_REPL_CDP_DOMAINS, type NodeReplBrowserChannel } from '../../shared/node-repl-browser';
import { ensureBrowserDebugger, releaseBrowserDebugger } from './browser-debugger';

export { NODE_REPL_CDP_DOMAINS, type NodeReplBrowserChannel };

export interface NodeReplBrowserTarget {
  readonly webContents: WebContents;
  readonly assertControl: () => void;
  readonly noteAction: () => void;
  readonly onDialog: (listener: (dialog: { dialogId: string; kind: string }) => void) => () => void;
}

export interface NodeReplBrowserHost {
  allows(): boolean;
  run(request: Record<string, unknown>, signal: AbortSignal): Promise<BrowserRunResult>;
  target(tabId: string, signal: AbortSignal): Promise<NodeReplBrowserTarget>;
  observeControls(listener: () => void): () => void;
}

export class NodeReplBrowserError extends Error {
  constructor(readonly code: string, message: string) {
    super(message);
  }
}

const PRIVATE = 'cookies, site storage and credentials are not available';
const BEYOND = 'it reaches beyond this tab';
const FILES = 'it reads local files or chooses where files are saved';
const APP = 'the app manages it for this tab';
const DEVICE = 'device emulation belongs to the app; use tab.set_device_mode in mcp__desktop_browser__run';

const BLOCKED_DOMAINS: Readonly<Record<string, string>> = {
  Storage: PRIVATE, IndexedDB: PRIVATE, DOMStorage: PRIVATE, CacheStorage: PRIVATE, ServiceWorker: PRIVATE,
  WebAuthn: PRIVATE, FedCm: PRIVATE, Autofill: PRIVATE,
  Target: BEYOND, Browser: BEYOND, SystemInfo: BEYOND, Tethering: BEYOND, Security: BEYOND,
  IO: FILES, FileSystem: FILES, Fetch: APP, Overlay: APP, Debugger: APP,
};

const BLOCKED_METHODS: Readonly<Record<string, string>> = {
  'Network.getCookies': PRIVATE, 'Network.getAllCookies': PRIVATE, 'Network.setCookie': PRIVATE, 'Network.setCookies': PRIVATE,
  'Network.deleteCookies': PRIVATE, 'Network.clearBrowserCookies': PRIVATE, 'Network.clearBrowserCache': PRIVATE,
  'Network.setCookieControls': PRIVATE, 'Page.getCookies': PRIVATE, 'Page.deleteCookie': PRIVATE,
  'Network.loadNetworkResource': FILES, 'DOM.setFileInputFiles': FILES, 'DOM.getFileInfo': FILES,
  'Input.dispatchDragEvent': FILES, 'Page.setDownloadBehavior': FILES,
  'Page.navigate': 'navigate with tab.navigate(url) so the browser\'s navigation rules apply',
  'Page.navigateToHistoryEntry': 'navigate with tab.navigate(url) so the browser\'s navigation rules apply',
  'Page.close': 'close the tab with tab.close()',
  'Page.handleJavaScriptDialog': 'answer dialogs with page.dialog.respond in mcp__desktop_browser__run',
  'Page.crash': APP, 'Page.disable': APP, 'Network.disable': APP, 'Page.setInterceptFileChooserDialog': APP,
  'Page.setWebLifecycleState': APP, 'Network.setRequestInterception': APP, 'Input.setIgnoreInputEvents': APP,
  'Input.setInterceptDrags': APP, 'Network.setUserAgentOverride': DEVICE,
};

const RESETS: Readonly<Record<string, readonly [string, Record<string, unknown>]>> = {
  'Emulation.setGeolocationOverride': ['Emulation.clearGeolocationOverride', {}],
  'Emulation.setTimezoneOverride': ['Emulation.setTimezoneOverride', { timezoneId: '' }],
  'Emulation.setLocaleOverride': ['Emulation.setLocaleOverride', {}],
  'Emulation.setEmulatedMedia': ['Emulation.setEmulatedMedia', { media: '', features: [] }],
  'Emulation.setEmulatedVisionDeficiency': ['Emulation.setEmulatedVisionDeficiency', { type: 'none' }],
  'Emulation.setCPUThrottlingRate': ['Emulation.setCPUThrottlingRate', { rate: 1 }],
  'Emulation.setIdleOverride': ['Emulation.clearIdleOverride', {}],
  'Emulation.setScriptExecutionDisabled': ['Emulation.setScriptExecutionDisabled', { value: false }],
  'Network.setExtraHTTPHeaders': ['Network.setExtraHTTPHeaders', { headers: {} }],
  'Network.setBlockedURLs': ['Network.setBlockedURLs', { urls: [] }],
  'Network.emulateNetworkConditions': ['Network.emulateNetworkConditions', { offline: false, latency: 0, downloadThroughput: -1, uploadThroughput: -1 }],
  'Network.setCacheDisabled': ['Network.setCacheDisabled', { cacheDisabled: false }],
  'Network.setBypassServiceWorker': ['Network.setBypassServiceWorker', { bypass: false }],
  'Page.setBypassCSP': ['Page.setBypassCSP', { enabled: false }],
  'Page.setLifecycleEventsEnabled': ['Page.setLifecycleEventsEnabled', { enabled: false }],
  'Page.startScreencast': ['Page.stopScreencast', {}],
};

const EMULATION = new Set(Object.entries(RESETS).flatMap(([method, [reset]]) => [method, reset]).filter((method) => method.startsWith('Emulation.')));
const SHARED_DOMAINS = new Set(['Page', 'Network']);
const BLOCKED_EVENTS = new Set(['Network.requestWillBeSentExtraInfo', 'Network.responseReceivedExtraInfo', 'Network.responseReceivedEarlyHints']);
const SECRET_HEADER = /^(?:cookie2?|set-cookie2?|authorization|proxy-authorization)$/i;
const SECRET_KEYS = new Set(['associatedCookies', 'blockedCookies', 'exemptedCookies', 'cookiePartitionKey', 'headersText', 'requestHeadersText']);
const METHOD = /^([A-Z][A-Za-z]*)\.[a-zA-Z]+$/;
const ACTING = new Set(['Runtime.evaluate', 'Runtime.callFunctionOn', 'Runtime.runScript', 'Page.reload']);

function blocked(method: string, reason: string): NodeReplBrowserError {
  return new NodeReplBrowserError('CDP_METHOD_BLOCKED', `CDP method ${method} is blocked in the built-in browser: ${reason}.`);
}

export function checkNodeReplCdpMethod(method: string): NodeReplBrowserError | undefined {
  const domain = METHOD.exec(method)?.[1];
  if (domain === undefined) return new NodeReplBrowserError('INVALID_REQUEST', `"${method}" is not a CDP method name such as Runtime.evaluate.`);
  const reason = BLOCKED_METHODS[method] ?? BLOCKED_DOMAINS[domain];
  if (reason !== undefined) return blocked(method, reason);
  if (!(NODE_REPL_CDP_DOMAINS as readonly string[]).includes(domain)) {
    return blocked(method, `only the ${NODE_REPL_CDP_DOMAINS.join(', ')} domains are available`);
  }
  if (domain === 'Emulation' && !EMULATION.has(method)) return blocked(method, DEVICE);
  return undefined;
}

function scrubHeaders(headers: unknown): unknown {
  if (Array.isArray(headers)) {
    return headers.filter((entry: unknown) => !(isRecord(entry) && typeof entry['name'] === 'string' && SECRET_HEADER.test(entry['name'])));
  }
  if (!isRecord(headers)) return headers;
  return Object.fromEntries(Object.entries(headers).filter(([name]) => !SECRET_HEADER.test(name)));
}

export function scrubNodeReplCdpValue(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(scrubNodeReplCdpValue);
  if (!isRecord(value)) return value;
  const result: Record<string, unknown> = {};
  for (const [key, item] of Object.entries(value)) {
    if (SECRET_KEYS.has(key)) continue;
    result[key] = /headers$/i.test(key) ? scrubHeaders(item) : scrubNodeReplCdpValue(item);
  }
  return result;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function stringField(message: Record<string, unknown>, key: string): string {
  const value = message[key];
  if (typeof value !== 'string' || value === '') throw new NodeReplBrowserError('INVALID_REQUEST', `\`${key}\` must be a non-empty string.`);
  return value;
}

function tabInfo(tab: BrowserTabSnapshot | undefined): Record<string, unknown> | undefined {
  if (tab === undefined) return undefined;
  return {
    id: tab.tabId,
    url: tab.url,
    title: tab.title,
    loading: tab.loading,
    active: tab.active,
    visible: tab.visible,
    ...(tab.error === undefined ? {} : { error: tab.error }),
  };
}

interface TabEntry {
  readonly tabId: string;
  readonly contents: WebContents;
  readonly consumer: symbol;
  readonly domains: Set<string>;
  readonly resets: Map<string, readonly [string, Record<string, unknown>]>;
  readonly scripts: Set<string>;
  readonly bindings: Set<string>;
  target: NodeReplBrowserTarget;
  undone: boolean;
  readonly listener: (event: unknown, method: string, params: unknown, sessionId?: string) => void;
  readonly onDestroyed: () => void;
}

interface PendingCommand {
  readonly entry: TabEntry;
  readonly reject: (error: unknown) => void;
}

export class NodeReplBrowserBroker implements NodeReplBrowserChannel {
  private readonly entries = new Map<WebContents, TabEntry>();
  private readonly subscriptions = new Map<string, Set<string>>();
  private readonly pending = new Set<PendingCommand>();
  private readonly abort = new AbortController();
  private readonly stopObserving: () => void;
  private disposed = false;

  constructor(private readonly host: NodeReplBrowserHost, private readonly post: (message: Record<string, unknown>) => void) {
    this.stopObserving = host.observeControls(() => this.checkControl());
  }

  handle(message: Record<string, unknown>): void {
    const id = message['id'];
    if (typeof id !== 'number' || this.disposed) return;
    this.dispatch(message).then(
      (value) => this.reply({ type: 'browser-reply', id, ok: true, value }),
      (error: unknown) => this.reply({
        type: 'browser-reply',
        id,
        ok: false,
        code: typeof (error as { code?: unknown })?.code === 'string' ? (error as { code: string }).code : 'INTERNAL_ERROR',
        message: error instanceof Error ? error.message : String(error),
      }),
    );
  }

  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    this.abort.abort();
    this.stopObserving();
    this.subscriptions.clear();
    for (const command of this.pending) command.reject(new NodeReplBrowserError('REPL_STOPPED', 'The REPL stopped.'));
    this.pending.clear();
    for (const entry of this.entries.values()) this.release(entry, true);
  }

  private reply(message: Record<string, unknown>): void {
    if (!this.disposed) this.post(message);
  }

  private async dispatch(message: Record<string, unknown>): Promise<unknown> {
    if (!this.host.allows()) {
      throw new NodeReplBrowserError('CONTROL_DISABLED', 'Agent control of the built-in browser is turned off in Kimi Code Settings > Browser. The user can turn it back on there.');
    }
    switch (message['op']) {
      case 'tabs': {
        const result = await this.run({ operation: 'browser.get_state' });
        return result.browser?.tabs.map(tabInfo) ?? [];
      }
      case 'open':
        return this.tabResult(await this.run({ operation: 'browser.create_tab', ...(message['url'] === undefined ? {} : { url: message['url'] }) }));
      case 'activate':
        return this.tabResult(await this.run({ operation: 'browser.activate_tab', tabId: stringField(message, 'tabId') }));
      case 'navigate':
        return this.tabResult(await this.run({ operation: 'tab.navigate', tabId: stringField(message, 'tabId'), url: message['url'] }));
      case 'waitForLoad':
        return this.tabResult(await this.run({
          operation: 'tab.wait_for_load',
          tabId: stringField(message, 'tabId'),
          state: message['state'] ?? 'complete',
          ...(message['timeoutMs'] === undefined ? {} : { timeoutMs: message['timeoutMs'] }),
        }));
      case 'release':
      case 'close': {
        const tabId = stringField(message, 'tabId');
        const operation = message['op'] === 'close' ? 'browser.close_tab' : 'browser.release_tab';
        if (operation === 'browser.close_tab') this.subscriptions.delete(tabId);
        await this.run({ operation, tabId });
        return undefined;
      }
      case 'send':
        return this.send(stringField(message, 'tabId'), stringField(message, 'method'), message['params']);
      case 'subscribe':
        return this.subscribe(stringField(message, 'tabId'), stringField(message, 'method'));
      case 'unsubscribe': {
        this.subscriptions.get(stringField(message, 'tabId'))?.delete(stringField(message, 'method'));
        return undefined;
      }
      default:
        throw new NodeReplBrowserError('INVALID_REQUEST', 'Unknown browser operation.');
    }
  }

  private async run(request: Record<string, unknown>): Promise<BrowserRunResult> {
    const result = await this.host.run({ protocol: BROWSER_AUTOMATION_PROTOCOL, ...request }, this.abort.signal);
    if (!result.ok) throw new NodeReplBrowserError(result.error?.code ?? 'INTERNAL_ERROR', result.error?.message ?? 'The browser operation failed.');
    return result;
  }

  private tabResult(result: BrowserRunResult): Record<string, unknown> | undefined {
    const tab = tabInfo(result.tab);
    if (tab === undefined) return undefined;
    return result.pendingDialogs === undefined || result.pendingDialogs.length === 0 ? tab : { ...tab, pendingDialogs: result.pendingDialogs };
  }

  private async entryFor(tabId: string): Promise<TabEntry> {
    const target = await this.host.target(tabId, this.abort.signal);
    if (this.disposed) throw new NodeReplBrowserError('REPL_STOPPED', 'The REPL stopped.');
    const contents = target.webContents;
    let entry = this.entries.get(contents);
    if (entry === undefined || entry.tabId !== tabId) {
      if (entry !== undefined) this.release(entry, false);
      const created: TabEntry = {
        tabId,
        contents,
        consumer: Symbol('node-repl'),
        domains: new Set(),
        resets: new Map(),
        scripts: new Set(),
        bindings: new Set(),
        target,
        undone: false,
        listener: (_event, method, params, sessionId) => this.relay(created, method, params, sessionId),
        onDestroyed: () => this.forget(created),
      };
      entry = created;
      this.entries.set(contents, entry);
      contents.debugger.on('message', entry.listener);
      contents.once('destroyed', entry.onDestroyed);
    }
    entry.target = target;
    ensureBrowserDebugger(contents, entry.consumer);
    return entry;
  }

  private async send(tabId: string, method: string, params: unknown): Promise<unknown> {
    const refused = checkNodeReplCdpMethod(method);
    if (refused !== undefined) throw refused;
    if (params !== undefined && !isRecord(params)) throw new NodeReplBrowserError('INVALID_REQUEST', '`params` must be an object.');
    const args = params ?? {};
    if (method === 'Page.removeScriptToEvaluateOnNewDocument' && !this.ownsScript(tabId, args['identifier'])) {
      throw blocked(method, 'only scripts added from this REPL can be removed');
    }
    const entry = await this.entryFor(tabId);
    entry.target.assertControl();
    if (method.startsWith('Input.') || ACTING.has(method)) entry.target.noteAction();
    let offDialog: () => void = () => undefined;
    const sent = entry.contents.debugger.sendCommand(method, args);
    sent.then((value: unknown) => this.settle(entry, method, args, value), () => undefined);
    const result = await new Promise<unknown>((resolve, reject) => {
      const command: PendingCommand = { entry, reject };
      this.pending.add(command);
      offDialog = entry.target.onDialog((dialog) => {
        this.pending.delete(command);
        reject(new NodeReplBrowserError('DIALOG_OPEN', `The page opened ${dialog.kind === 'alert' ? 'an' : 'a'} ${dialog.kind} dialog (dialogId ${dialog.dialogId}) while ${method} ran and is waiting for an answer. Answer it with page.dialog.respond in mcp__desktop_browser__run before other page commands. ${method} may still finish once the dialog is answered; read the page state again before retrying it.`));
      });
      sent.then(resolve, reject).finally(() => this.pending.delete(command));
    }).finally(() => offDialog());
    return method.startsWith('Network.') ? scrubNodeReplCdpValue(result) : result;
  }

  private ownsScript(tabId: string, identifier: unknown): boolean {
    return [...this.entries.values()].some((entry) => entry.tabId === tabId && typeof identifier === 'string' && entry.scripts.has(identifier));
  }

  private settle(entry: TabEntry, method: string, params: Record<string, unknown>, result: unknown): void {
    this.track(entry, method, params, result);
    if (entry.undone) this.undo(entry);
  }

  private track(entry: TabEntry, method: string, params: Record<string, unknown>, result: unknown): void {
    const [domain, command] = method.split('.') as [string, string];
    if (command === 'enable' && !SHARED_DOMAINS.has(domain)) entry.domains.add(domain);
    if (command === 'disable') entry.domains.delete(domain);
    const reset = RESETS[method];
    if (reset !== undefined) entry.resets.set(method, reset);
    if (method === 'Page.addScriptToEvaluateOnNewDocument' && isRecord(result) && typeof result['identifier'] === 'string') entry.scripts.add(result['identifier']);
    if (method === 'Page.removeScriptToEvaluateOnNewDocument' && typeof params['identifier'] === 'string') entry.scripts.delete(params['identifier']);
    if (method === 'Runtime.addBinding' && typeof params['name'] === 'string') entry.bindings.add(params['name']);
    if (method === 'Runtime.removeBinding' && typeof params['name'] === 'string') entry.bindings.delete(params['name']);
  }

  private async subscribe(tabId: string, method: string): Promise<undefined> {
    const refused = checkNodeReplCdpMethod(method);
    if (refused !== undefined && refused.code !== 'CDP_METHOD_BLOCKED') throw refused;
    const domain = method.split('.')[0]!;
    if (BLOCKED_EVENTS.has(method) || BLOCKED_DOMAINS[domain] !== undefined || !(NODE_REPL_CDP_DOMAINS as readonly string[]).includes(domain)) {
      throw new NodeReplBrowserError('CDP_METHOD_BLOCKED', `CDP event ${method} is blocked in the built-in browser.`);
    }
    const entry = await this.entryFor(tabId);
    entry.target.assertControl();
    let methods = this.subscriptions.get(tabId);
    if (methods === undefined) {
      methods = new Set();
      this.subscriptions.set(tabId, methods);
    }
    methods.add(method);
    return undefined;
  }

  private relay(entry: TabEntry, method: string, params: unknown, sessionId?: string): void {
    if (this.disposed || (sessionId !== undefined && sessionId !== '')) return;
    if (this.subscriptions.get(entry.tabId)?.has(method) !== true) return;
    try { entry.target.assertControl(); }
    catch {
      this.subscriptions.delete(entry.tabId);
      return;
    }
    this.post({ type: 'browser-event', tabId: entry.tabId, method, params: method.startsWith('Network.') ? scrubNodeReplCdpValue(params) : params });
  }

  private checkControl(): void {
    for (const entry of this.entries.values()) {
      try { entry.target.assertControl(); }
      catch { this.subscriptions.delete(entry.tabId); }
    }
    for (const command of this.pending) {
      try { command.entry.target.assertControl(); }
      catch (error) {
        this.pending.delete(command);
        command.reject(error);
      }
    }
  }

  private forget(entry: TabEntry): void {
    if (this.entries.get(entry.contents) === entry) this.entries.delete(entry.contents);
    for (const command of this.pending) {
      if (command.entry !== entry) continue;
      this.pending.delete(command);
      command.reject(new NodeReplBrowserError('TAB_NOT_FOUND', 'The browser tab closed.'));
    }
  }

  private release(entry: TabEntry, undo: boolean): void {
    this.forget(entry);
    const { contents } = entry;
    contents.debugger.removeListener('message', entry.listener);
    contents.removeListener('destroyed', entry.onDestroyed);
    if (contents.isDestroyed()) return;
    if (undo) {
      entry.undone = true;
      this.undo(entry);
    }
    releaseBrowserDebugger(contents, entry.consumer);
  }

  private undo(entry: TabEntry): void {
    const { contents } = entry;
    const commands: Array<readonly [string, Record<string, unknown>]> = [
      ...entry.resets.values(),
      ...[...entry.scripts].map((identifier) => ['Page.removeScriptToEvaluateOnNewDocument', { identifier }] as const),
      ...[...entry.bindings].map((name) => ['Runtime.removeBinding', { name }] as const),
      ...[...entry.domains].map((domain) => [`${domain}.disable`, {}] as const),
    ];
    entry.resets.clear();
    entry.scripts.clear();
    entry.bindings.clear();
    entry.domains.clear();
    if (contents.isDestroyed() || !contents.debugger.isAttached()) return;
    for (const [method, params] of commands) contents.debugger.sendCommand(method, params).catch(() => undefined);
  }
}
