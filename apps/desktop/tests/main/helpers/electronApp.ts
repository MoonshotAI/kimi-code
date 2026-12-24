import { EventEmitter } from 'node:events';
import { writeFileSync } from 'node:fs';
import { vi, type Mock } from 'vitest';

type Handler = (event: unknown, ...args: unknown[]) => unknown;
const spy = (): Mock<(...args: unknown[]) => unknown> => vi.fn<(...args: unknown[]) => unknown>();
interface Box { x: number; y: number; width: number; height: number }
interface HistoryEntry { url: string; title: string }

export class FakeSession extends EventEmitter {
  cookieJar: Array<{ name: string; domain: string; hostOnly?: boolean; secure?: boolean; path?: string }> = [];
  cookies = {
    get: vi.fn(async () => this.cookieJar.map(cookie => ({ ...cookie }))),
    remove: vi.fn(async (_url: string, name: string) => { this.cookieJar = this.cookieJar.filter(cookie => cookie.name !== name); }),
  };
  fetch = vi.fn(async () => new Response(null, { status: 404 }));
  webRequest = { onBeforeRequest: spy(), onHeadersReceived: spy(), onBeforeSendHeaders: spy() };
  setUserAgent = spy();
  getUserAgent = vi.fn(() => 'Mozilla/5.0 Chrome/144.0.0.0 Safari/537.36');
  closeAllConnections = vi.fn(async () => {});
  clearData = vi.fn(async (_options?: unknown) => {});
  clearStorageData = vi.fn(async (_options?: unknown) => {});
  clearCache = vi.fn(async () => {});
  clearAuthCache = vi.fn(async () => {});
  createInterruptedDownload = spy();
  downloadURL = spy();
  permissionCheck: (...args: unknown[]) => boolean = () => false;
  permissionRequest: (contents: unknown, permission: string, callback: (allowed: boolean) => void, details: unknown) => void = () => {};
  setPermissionCheckHandler(handler: FakeSession['permissionCheck']): void { this.permissionCheck = handler; }
  setPermissionRequestHandler(handler: FakeSession['permissionRequest']): void { this.permissionRequest = handler; }
  ask(contents: unknown, permission: string, details: Record<string, unknown>): Promise<boolean> {
    return new Promise(resolve => { this.permissionRequest(contents, permission, resolve, { isMainFrame: true, ...details }); });
  }
}

let contentsSequence = 0;
const focus: { contents: FakeContents | null } = { contents: null };

export class FakeDownload extends EventEmitter {
  state = 'progressing';
  savePath = '';
  asked = false;
  received = 0;
  constructor(readonly url: string, readonly name: string) { super(); }
  getURL() { return this.url; }
  getURLChain() { return [this.url]; }
  getFilename() { return this.name; }
  getSavePath() { return this.savePath; }
  setSavePath(path: string) { this.savePath = path; }
  setSaveDialogOptions(options: { defaultPath: string }) { this.asked = true; this.savePath = options.defaultPath; }
  getState() { return this.state; }
  getReceivedBytes() { return this.received; }
  getTotalBytes() { return 5; }
  getStartTime() { return 1_700_000_000; }
  getMimeType() { return 'text/csv'; }
  getETag() { return ''; }
  getLastModifiedTime() { return ''; }
  canResume() { return false; }
  isPaused() { return false; }
  getCurrentBytesPerSecond() { return 0; }
  resume = spy();
  cancel = spy();
  finish(state: 'completed' | 'interrupted'): void {
    this.state = state;
    if (state === 'completed') { this.received = 5; writeFileSync(this.savePath, 'a,b,c'); }
    this.emit('done', {}, state);
  }
}

export class FakeContents extends EventEmitter {
  static refuseRestore = '';
  static refuseLoad = '';
  static restoring: Promise<void> | null = null;
  id = ++contentsSequence;
  session = new FakeSession();
  mainFrame = {};
  url = '';
  title = '';
  loading = false;
  destroyed = false;
  zoomFactor = 1;
  audioMuted = false;
  pid = 4242;
  windowOpenHandler: ((details: { url: string; disposition?: string }) => { action: string }) | undefined;
  entries: HistoryEntry[] = [];
  index = -1;
  commands: Array<{ method: string; params: Record<string, unknown> | undefined }> = [];
  answerCommand: (method: string, params: Record<string, unknown> | undefined) => unknown = () => ({});
  runScript: (code: string) => unknown = () => null;
  sent: Array<{ channel: string; args: unknown[] }> = [];
  attached = false;
  debugger = Object.assign(new EventEmitter(), {
    isAttached: () => this.attached,
    attach: () => { this.attached = true; },
    detach: () => { this.attached = false; this.debugger.emit('detach', {}, 'target closed'); },
    sendCommand: vi.fn(async (method: string, params?: Record<string, unknown>) => {
      this.commands.push({ method, params });
      return this.answerCommand(method, params);
    }),
  });
  navigationHistory = {
    getAllEntries: () => this.entries.map(entry => ({ ...entry })),
    getActiveIndex: () => this.index,
    canGoBack: () => this.index > 0,
    canGoForward: () => this.index < this.entries.length - 1,
    goBack: () => { queueMicrotask(() => { this.travel(this.index - 1); }); },
    goForward: () => { queueMicrotask(() => { this.travel(this.index + 1); }); },
    restore: async ({ entries, index }: { entries: HistoryEntry[]; index: number }) => {
      if (FakeContents.restoring !== null) await FakeContents.restoring;
      if (entries.some(entry => entry.url === FakeContents.refuseRestore)) throw new Error(`Cannot open ${FakeContents.refuseRestore}`);
      this.entries = entries.map(entry => ({ ...entry }));
      this.travel(index);
    },
  };
  constructor() { super(); this.setMaxListeners(0); }
  private commit(url: string, title: string): void {
    this.loading = true;
    this.emit('did-start-navigation', { url, isMainFrame: true, isSameDocument: false }, url, false, true);
    this.emit('did-start-loading');
    this.url = url;
    this.title = title;
    this.emit('did-navigate', {}, url);
    this.emit('page-title-updated', { preventDefault: () => {} }, title);
    this.emit('dom-ready');
    this.loading = false;
    this.emit('did-stop-loading');
  }
  private travel(index: number): void {
    const entry = this.entries[index]!;
    this.index = index;
    this.commit(entry.url, entry.title);
  }
  loadURL = vi.fn(async (url: string, _options?: unknown) => {
    if (FakeContents.refuseLoad !== '' && url.includes(FakeContents.refuseLoad)) throw new Error(`Cannot open ${url}`);
    const title = url === 'about:blank' ? '' : `Title of ${url}`;
    this.entries = [...this.entries.slice(0, this.index + 1), { url, title }];
    this.index = this.entries.length - 1;
    this.commit(url, title);
  });
  reload = vi.fn(() => { queueMicrotask(() => { this.travel(this.index); }); });
  stop = vi.fn(() => { this.loading = false; this.emit('did-stop-loading'); });
  executeJavaScriptInIsolatedWorld = vi.fn(async (_world: number, scripts: Array<{ code: string }>, _gesture?: boolean): Promise<unknown> => this.runScript(scripts[0]!.code));
  send = vi.fn((channel: string, ...args: unknown[]) => { this.sent.push({ channel, args }); });
  messages(channel: string): unknown[][] { return this.sent.filter(item => item.channel === channel).map(item => item.args); }
  focus = vi.fn(() => { focus.contents = this; });
  isFocused(): boolean { return focus.contents === this; }
  isDestroyed(): boolean { return this.destroyed; }
  isCrashed(): boolean { return false; }
  isLoading(): boolean { return this.loading; }
  isLoadingMainFrame(): boolean { return this.loading; }
  getURL(): string { return this.url; }
  getTitle(): string { return this.title; }
  getOSProcessId(): number { return this.pid; }
  getZoomFactor(): number { return this.zoomFactor; }
  setZoomFactor(value: number): void { this.zoomFactor = value; }
  setAudioMuted(value: boolean): void { this.audioMuted = value; }
  setUserAgent = spy();
  setWindowOpenHandler(handler: FakeContents['windowOpenHandler']): void { this.windowOpenHandler = handler; }
  findInPage = spy();
  stopFindInPage = spy();
  inspectElement = spy();
  showDefinitionForSelection = spy();
  devToolsOpened = false;
  isDevToolsOpened(): boolean { return this.devToolsOpened; }
  openDevTools = vi.fn(() => { this.devToolsOpened = true; });
  closeDevTools = vi.fn(() => { this.devToolsOpened = false; });
  beginFrameSubscription = spy();
  endFrameSubscription = spy();
  invalidate = spy();
  image: unknown = undefined;
  capturePage = vi.fn(async () => this.image ?? electron.nativeImage.createFromBuffer(Buffer.from('page')));
  close(): void {
    if (this.destroyed) return;
    if (this.attached) this.debugger.detach();
    this.emit('close');
    this.destroyed = true;
    if (focus.contents === this) focus.contents = null;
    this.emit('destroyed');
  }
}

export class FakeView {
  static all: FakeView[] = [];
  webContents = new FakeContents();
  bounds: Box = { x: 0, y: 0, width: 0, height: 0 };
  visible = true;
  constructor(readonly options: { webPreferences?: { session?: FakeSession; preload?: string; autoplayPolicy?: string } } = {}) {
    const shared = options.webPreferences?.session;
    if (shared !== undefined) this.webContents.session = shared;
    FakeView.all.push(this);
  }
  setBounds(bounds: Box): void { this.bounds = bounds; }
  getBounds(): Box { return this.bounds; }
  setVisible(visible: boolean): void { this.visible = visible; }
  getVisible(): boolean { return this.visible; }
  setBackgroundColor(): void {}
}

export class FakeWindow extends EventEmitter {
  static all: FakeWindow[] = [];
  static focused: FakeWindow | null = null;
  static getFocusedWindow(): FakeWindow | null { return FakeWindow.focused; }
  static fromWebContents(contents: unknown): FakeWindow | null { return FakeWindow.all.find(win => !win.destroyed && win.webContents === contents) ?? null; }
  static getAllWindows(): FakeWindow[] { return FakeWindow.all.filter(win => !win.destroyed); }
  destroyed = false;
  shown = true;
  focused = true;
  fullScreen = false;
  menuBarVisible = true;
  contentSize: [number, number] = [1280, 720];
  hostView = new FakeView();
  webContents = this.hostView.webContents;
  contentView = Object.assign(new EventEmitter(), {
    children: [] as unknown[],
    addChildView: (view: unknown, at?: number) => {
      const next = this.contentView.children.filter(child => child !== view);
      next.splice(at ?? next.length, 0, view);
      this.contentView.children = next;
    },
    removeChildView: (view: unknown) => { this.contentView.children = this.contentView.children.filter(child => child !== view); },
    getBounds: () => ({ x: 0, y: 0, width: this.contentSize[0], height: this.contentSize[1] }),
  });
  constructor(readonly options: { webPreferences?: { session?: FakeSession; autoplayPolicy?: string } } = {}) {
    super();
    this.setMaxListeners(0);
    const shared = options.webPreferences?.session;
    if (shared !== undefined) this.webContents.session = shared;
    this.webContents.once('destroyed', () => { queueMicrotask(() => { this.destroy(); }); });
    FakeWindow.all.push(this);
  }
  loadURL(url: string): Promise<void> { return this.webContents.loadURL(url); }
  isDestroyed(): boolean { return this.destroyed; }
  isFocused(): boolean { return this.focused; }
  isVisible(): boolean { return this.shown && !this.destroyed; }
  isFullScreen(): boolean { return this.fullScreen; }
  isMaximized(): boolean { return false; }
  isMinimized(): boolean { return false; }
  getContentSize(): [number, number] { return this.contentSize; }
  setContentSize(width: number, height: number): void { this.contentSize = [width, height]; }
  getContentBounds(): Box { return { x: 0, y: 0, width: this.contentSize[0], height: this.contentSize[1] }; }
  getBounds(): Box { return this.getContentBounds(); }
  setTitle = spy();
  setVibrancy = spy();
  setBackgroundColor = spy();
  setMenuBarVisibility(visible: boolean): void { this.menuBarVisible = visible; }
  setOverlayIcon = spy();
  flashFrame = spy();
  restore = spy();
  show = vi.fn(() => { this.shown = true; });
  focus = vi.fn(() => { this.focused = true; });
  close = vi.fn(() => { this.destroy(); });
  destroy(): void {
    if (this.destroyed) return;
    this.destroyed = true;
    this.webContents.close();
    this.emit('closed');
  }
}

export interface MenuEntry {
  id?: string;
  label?: string;
  role?: string;
  type?: string;
  enabled?: boolean;
  accelerator?: string;
  registerAccelerator?: boolean;
  click?: (...args: unknown[]) => void;
  submenu?: FakeMenu;
}

export class FakeMenu {
  static popups: FakeMenu[] = [];
  static application: FakeMenu | null = null;
  static sendActionToFirstResponder = spy();
  static setApplicationMenu(menu: FakeMenu | null): void { FakeMenu.application = menu; }
  static buildFromTemplate(template: Array<Record<string, unknown>>): FakeMenu {
    return new FakeMenu(template.map(({ submenu, ...item }) => ({
      ...item, ...(Array.isArray(submenu) ? { submenu: FakeMenu.buildFromTemplate(submenu as Array<Record<string, unknown>>) } : {}),
    }) as MenuEntry));
  }
  options: { window?: unknown; x?: number; y?: number; callback?: () => void } | undefined;
  open = false;
  constructor(readonly items: MenuEntry[]) {}
  popup(options?: FakeMenu['options']): void { this.options = options; this.open = true; FakeMenu.popups.push(this); }
  closePopup(): void {
    if (!this.open) return;
    this.open = false;
    this.options?.callback?.();
  }
  all(): MenuEntry[] { return this.items.flatMap(item => [item, ...(item.submenu?.all() ?? [])]); }
  getMenuItemById(id: string): MenuEntry | null { return this.all().find(item => item.id === id) ?? null; }
  labels(): string[] { return this.items.filter(item => item.type !== 'separator').map(item => item.label ?? item.role ?? ''); }
  item(label: string): MenuEntry {
    const found = this.all().find(item => item.label === label);
    if (found === undefined) throw new Error(`No menu entry "${label}" in ${this.all().map(item => item.label).join(', ')}`);
    return found;
  }
  choose(label: string): void { this.item(label).click?.({}, undefined, {}); }
}

export class FakeTray extends EventEmitter {
  static current: FakeTray | null = null;
  menu: FakeMenu | null = null;
  title = '';
  tip = '';
  constructor(readonly icon: unknown) { super(); FakeTray.current = this; }
  setContextMenu(menu: FakeMenu): void { this.menu = menu; }
  setTitle(title: string): void { this.title = title; }
  setToolTip(tip: string): void { this.tip = tip; }
  destroy(): void { FakeTray.current = null; }
}

if (process.resourcesPath === undefined) Object.defineProperty(process, 'resourcesPath', { value: '/resources', configurable: true });

const channelHandlers = new Map<string, Handler>();
const channelListeners = new Map<string, Handler[]>();
const rendererEvents = new EventEmitter();
rendererEvents.setMaxListeners(0);
const partitions = new Map<string, FakeSession>();
const exposed = new Map<string, unknown>();
const paths = new Map<string, string>();
let page: FakeContents | null = null;

function clone<T>(value: T): T { return value === undefined ? value : structuredClone(value); }

async function invokeAs(sender: unknown, channel: string, ...args: unknown[]): Promise<unknown> {
  const handler = channelHandlers.get(channel);
  if (handler === undefined) throw new Error(`No handler registered for '${channel}'`);
  const frame = sender instanceof FakeContents ? sender.mainFrame : undefined;
  return clone(await handler({ sender, senderFrame: frame }, ...args.map(clone)));
}

function sendAs(sender: unknown, channel: string, ...args: unknown[]): void {
  const frame = sender instanceof FakeContents ? sender.mainFrame : undefined;
  for (const listener of channelListeners.get(channel) ?? []) listener({ sender, senderFrame: frame }, ...args.map(clone));
}

function usePage(contents: FakeContents): void {
  page = contents;
  contents.send.mockImplementation((channel: string, ...args: unknown[]) => {
    contents.sent.push({ channel, args });
    rendererEvents.emit(channel, {}, ...args.map(clone));
  });
}

export const desktop = {
  invokeAs,
  sendAs,
  usePage,
  paths,
  api<T>(name: string): T { return exposed.get(name) as T; },
  partition(name: string): FakeSession {
    const existing = partitions.get(name) ?? new FakeSession();
    partitions.set(name, existing);
    return existing;
  },
  get focusedContents(): FakeContents | null { return focus.contents; },
};

interface FakeImage {
  bytes: Buffer;
  isEmpty: () => boolean;
  setTemplateImage: (template: boolean) => void;
  addRepresentation: (options: unknown) => void;
  toPNG: () => Buffer;
  toDataURL: () => string;
  getSize: () => { width: number; height: number };
  resize: (size: { width?: number; height?: number }) => FakeImage;
  crop: (rect: Box) => FakeImage;
}

function image(bytes: Buffer, size = { width: 1280, height: 720 }): FakeImage {
  return {
    bytes,
    isEmpty: () => bytes.length === 0,
    setTemplateImage: () => {},
    addRepresentation: () => {},
    toPNG: () => bytes,
    toDataURL: () => `data:image/png;base64,${bytes.toString('base64')}`,
    getSize: () => size,
    resize: next => image(bytes, { width: next.width ?? size.width, height: next.height ?? size.height }),
    crop: rect => image(bytes, { width: rect.width, height: rect.height }),
  };
}

export const electron = {
  app: Object.assign(new EventEmitter(), {
    isPackaged: true,
    userAgentFallback: 'Mozilla/5.0 Chrome/144.0.0.0 Safari/537.36',
    getPath: (name: string) => paths.get(name) ?? paths.get('userData') ?? '',
    getVersion: (): string => '1.0.0',
    getLocale: vi.fn(() => 'en-US'),
    getName: () => 'Kimi Code',
    quit: spy(),
    exit: spy(),
    relaunch: spy(),
    getAppPath: () => paths.get('app') ?? '/app',
    dock: { setIcon: spy(), setBadge: spy(), setMenu: spy() },
    setJumpList: vi.fn((_categories: unknown) => 'ok'),
    getJumpListSettings: () => ({ minItems: 10, removedItems: [] }),
  }),
  ipcMain: {
    handle: (channel: string, handler: Handler) => { channelHandlers.set(channel, handler); },
    on: (channel: string, listener: Handler) => { channelListeners.set(channel, [...(channelListeners.get(channel) ?? []), listener]); },
  },
  ipcRenderer: {
    invoke: (channel: string, ...args: unknown[]) => invokeAs(page, channel, ...args),
    send: (channel: string, ...args: unknown[]) => { sendAs(page, channel, ...args); },
    on: (channel: string, listener: (...args: unknown[]) => void) => { rendererEvents.on(channel, listener); },
    removeListener: (channel: string, listener: (...args: unknown[]) => void) => { rendererEvents.removeListener(channel, listener); },
  },
  contextBridge: { exposeInMainWorld: (name: string, api: unknown) => { exposed.set(name, api); } },
  webUtils: { getPathForFile: vi.fn(() => '') },
  webContents: { getFocusedWebContents: () => focus.contents },
  session: { fromPartition: (name: string) => desktop.partition(name) },
  shell: { openExternal: vi.fn(async () => {}), openPath: vi.fn(async () => ''), showItemInFolder: spy() },
  clipboard: { writeText: vi.fn(async () => {}) },
  dialog: {
    showOpenDialog: vi.fn(async (..._args: unknown[]): Promise<{ canceled: boolean; filePaths: string[] }> => ({ canceled: true, filePaths: [] })),
    showSaveDialog: vi.fn(async (..._args: unknown[]): Promise<{ canceled: boolean; filePath?: string }> => ({ canceled: true })),
    showMessageBox: vi.fn(async (..._args: unknown[]) => ({ response: 0, checkboxChecked: false })),
    showErrorBox: spy(),
  },
  nativeTheme: Object.assign(new EventEmitter(), { shouldUseDarkColors: false, themeSource: 'system' }),
  nativeImage: {
    createFromBuffer: (bytes: Buffer) => image(bytes),
    createFromPath: (path: string) => image(Buffer.from(path)),
    createFromBitmap: (bytes: Buffer) => image(bytes),
  },
  systemPreferences: { getMediaAccessStatus: vi.fn((_kind: string) => 'granted') },
  net: { fetch: spy() },
  screen: { getAllDisplays: () => [], getPrimaryDisplay: () => ({ scaleFactor: 1 }) },
  globalShortcut: { register: vi.fn(() => true), unregister: spy(), unregisterAll: spy(), isRegistered: vi.fn(() => false) },
  powerSaveBlocker: { start: vi.fn(() => 1), stop: spy(), isStarted: vi.fn(() => false) },
  contentTracing: { startRecording: vi.fn(async () => {}), stopRecording: vi.fn(async () => '') },
  Menu: FakeMenu,
  Tray: FakeTray,
  BaseWindow: FakeWindow,
  BrowserWindow: FakeWindow,
  WebContentsView: FakeView,
};
