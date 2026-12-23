// @vitest-environment jsdom
import { afterEach, expect, it, vi } from 'vitest';
import { effectScope, nextTick, ref } from 'vue';
import { prepareTerminal, useTerminalArea } from '../../src/renderer/composables/terminalStartup';
import { createNativeTerminalStore, useNativeTerminal, type NativeTerminalBridge } from '../../src/renderer/composables/useNativeTerminal';

function heldGrid() {
  type Grid = { cols: number; rows: number };
  let resolve!: (grid: Grid) => void;
  const promise = new Promise<Grid>(done => { resolve = done; });
  return { promise, resolve };
}

function fixture() {
  let seq = 0;
  const bridge: NativeTerminalBridge = {
    createNativeTerminal: vi.fn(async (opts) => ({ id: String(++seq), shell: 'bash', cwd: opts?.cwd ?? '/' })),
    closeNativeTerminal: vi.fn(),
    nativeTerminalInput: vi.fn(),
    nativeTerminalResize: vi.fn(),
    onNativeTerminalOutput: () => () => {},
    onNativeTerminalExit: () => () => {},
  };
  return bridge;
}

afterEach(() => {
  vi.clearAllMocks();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

it('starts the first shell with the fitted grid even when opening races a second request', async () => {
  const bridge = fixture();
  const grid = heldGrid();
  const prepare = vi.fn(() => grid.promise);
  const store = createNativeTerminalStore(bridge, undefined, prepare);
  store.toggle('/work');
  await nextTick();
  store.ensureTab('/work');
  expect(bridge.createNativeTerminal).not.toHaveBeenCalled();
  grid.resolve({ cols: 152, rows: 11 });
  await vi.waitFor(() => expect(store.tabs.value).toHaveLength(1));
  expect(prepare).toHaveBeenCalledTimes(1);
  expect(bridge.createNativeTerminal).toHaveBeenCalledExactlyOnceWith({ cwd: '/work', cols: 152, rows: 11 });
});

it('measures the destination for new tabs and restarts, preserving explicit caller sizes', async () => {
  const bridge = fixture();
  const store = createNativeTerminalStore(bridge, undefined, async (target) =>
    target === 'panelTabs' ? { cols: 66, rows: 42 } : { cols: 111, rows: 13 });
  const tab = await store.newTab('/a');
  await store.newPanelTab('/b');
  await store.restartTab(tab!.id);
  await store.newTab('/c', { cols: 91, rows: 20 });
  expect(vi.mocked(bridge.createNativeTerminal).mock.calls.map(([opts]) => opts)).toEqual([
    { cwd: '/a', cols: 111, rows: 13 },
    { cwd: '/b', cols: 66, rows: 42 },
    { cwd: '/a', cols: 111, rows: 13 },
    { cwd: '/c', cols: 91, rows: 20 },
  ]);
});

it('does not start a process for a session destroyed while waiting for its first layout', async () => {
  const bridge = fixture();
  const grid = heldGrid();
  const store = createNativeTerminalStore(bridge, undefined, () => grid.promise);
  store.switchSession('gone');
  const created = store.newTab('/gone');
  store.destroySession('gone');
  grid.resolve({ cols: 120, rows: 20 });
  expect(await created).toBeNull();
  expect(bridge.createNativeTerminal).not.toHaveBeenCalled();
});

const xterm = vi.hoisted(() => ({ open: vi.fn<(host: HTMLElement) => void>(), resize: vi.fn(), dispose: vi.fn() }));
vi.mock('@xterm/xterm', () => ({
  Terminal: class {
    open = xterm.open;
    resize = xterm.resize;
    dispose = xterm.dispose;
    loadAddon() {}
  },
}));
vi.mock('@xterm/addon-fit', () => ({ FitAddon: class { proposeDimensions() { return { cols: 134, rows: 16 }; } } }));
vi.mock('@xterm/addon-web-links', () => ({ WebLinksAddon: class { dispose() {} } }));
vi.mock('@xterm/addon-webgl', () => ({ WebglAddon: class { onContextLoss() {} } }));
vi.mock('../../src/renderer/client/composables', () => ({ useWorkspaceViews: () => ({ visibleWorkspace: ref(null) }) }));

it('waits for a nonzero, settled viewport and fits the display before the native shell starts', async () => {
  const bridge = fixture();
  vi.stubGlobal('kimiDesktop', bridge);
  vi.stubGlobal('matchMedia', () => ({ matches: false, addEventListener() {} }));
  let resize: (() => void) | undefined;
  const disconnect = vi.fn();
  vi.stubGlobal('ResizeObserver', class {
    constructor(read: () => void) { resize = read; }
    observe() {}
    disconnect = disconnect;
  });
  const area = document.createElement('div');
  let height = 0;
  Object.defineProperties(area, {
    clientWidth: { value: 1024 },
    clientHeight: { get: () => height },
  });
  const moving = ref(false);
  const scope = effectScope();
  scope.run(() => useTerminalArea('tabs', ref(area), () => moving.value));
  const store = useNativeTerminal();
  try {
    store.openPanel('/workspace');
    await vi.waitFor(() => expect(resize).toBeDefined());
    expect(bridge.createNativeTerminal).not.toHaveBeenCalled();
    moving.value = true;
    await nextTick();
    expect(disconnect).toHaveBeenCalledTimes(1);
    height = 320;
    await nextTick();
    expect(bridge.createNativeTerminal).not.toHaveBeenCalled();
    moving.value = false;
    await vi.waitFor(() => expect(store.tabs.value).toHaveLength(1));
    expect(xterm.open).toHaveBeenCalledOnce();
    expect(xterm.open.mock.calls[0]?.[0].style.width).toBe('1024px');
    expect(xterm.open.mock.calls[0]?.[0].style.height).toBe('320px');
    expect(xterm.resize).toHaveBeenCalledWith(134, 16);
    expect(xterm.resize).toHaveBeenCalledBefore(vi.mocked(bridge.createNativeTerminal));
    expect(bridge.createNativeTerminal).toHaveBeenCalledExactlyOnceWith({ cwd: '/workspace', cols: 134, rows: 16 });
    expect(area.childElementCount).toBe(0);
    store.closeTab(store.tabs.value[0]!.id);
    expect(xterm.dispose).toHaveBeenCalledOnce();
  } finally {
    scope.stop();
    store.destroySession(store.currentKey.value);
  }
});

it('uses the available side panel height and releases the fitted terminal when the shell fails', async () => {
  const bridge = fixture();
  vi.mocked(bridge.createNativeTerminal).mockRejectedValueOnce(new Error('spawn failed'));
  const area = document.createElement('div');
  Object.defineProperties(area, { clientWidth: { value: 460 }, clientHeight: { value: 650 } });
  const hidden = ref(true);
  const scope = effectScope();
  scope.run(() => useTerminalArea('panelTabs', ref(area), () => hidden.value, ref(48)));
  const store = createNativeTerminalStore(bridge, undefined, prepareTerminal);
  try {
    const pending = store.newPanelTab('/work');
    await nextTick();
    expect(bridge.createNativeTerminal).not.toHaveBeenCalled();
    hidden.value = false;
    expect(await pending).toEqual({ tab: null, error: 'spawn failed' });
    expect(xterm.open.mock.calls[0]?.[0].style.height).toBe('602px');
    expect(xterm.dispose).toHaveBeenCalledOnce();
    expect(area.childElementCount).toBe(0);
    expect(store.allTabs.value).toEqual([]);
  } finally {
    scope.stop();
  }
});
