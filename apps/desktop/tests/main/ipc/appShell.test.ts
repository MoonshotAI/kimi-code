import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('electron', async () => (await import('../helpers/electronApp')).electron);
vi.mock('../../../src/main/diagnostics/log', () => ({
  log: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() },
  redactUrlForLog: (url: string) => url,
  uptimeMs: () => 0,
}));
vi.mock('../../../src/main/diagnostics/track', () => ({ trackDesktopEvent: vi.fn(), trySendDesktopEvent: vi.fn(), setRuntimeLocale: vi.fn() }));

import { getDockIconChoice, isOnboarded } from '../../../src/main/app/ui-state';
import { registerWindowShellIpc } from '../../../src/main/ipc/handlers/windowShellIpc';
import { IPC } from '../../../src/main/ipc/ipc-channels';
import '../../../src/main/ipc/preload';
import type { KimiDesktopApi } from '../../../src/main/ipc/preload';
import { createTray, destroyTray, type TrayActions } from '../../../src/main/shell/tray';
import { setMainWindow, type MainWindow } from '../../../src/main/window/window-registry';
import { desktop, electron, FakeContents, FakeMenu, FakeTray, FakeWindow, type MenuEntry } from '../helpers/electronApp';

let page: KimiDesktopApi;
let userData: string;
let win: FakeWindow;

beforeAll(() => {
  userData = mkdtempSync(join(tmpdir(), 'kimi-desktop-shell-'));
  desktop.paths.set('userData', userData);
  desktop.paths.set('downloads', userData);
  registerWindowShellIpc();
  page = desktop.api<KimiDesktopApi>('kimiDesktop');
});
afterAll(() => { rmSync(userData, { recursive: true, force: true }); });
beforeEach(() => {
  win = new FakeWindow();
  setMainWindow(win as unknown as MainWindow);
  desktop.usePage(win.webContents);
});
afterEach(() => {
  page.setLocale('en');
  destroyTray();
  win.destroy();
  vi.restoreAllMocks();
  vi.clearAllMocks();
});

function runOn(platform: NodeJS.Platform): void { vi.spyOn(process, 'platform', 'get').mockReturnValue(platform); }

function tray(): { menu: () => FakeMenu; actions: { [Name in keyof TrayActions]: ReturnType<typeof vi.fn> } } {
  const actions = {
    showMainWindow: vi.fn(), newChat: vi.fn(), openSession: vi.fn(), reloadWindow: vi.fn(), exportDiagnostics: vi.fn(), openLogsFolder: vi.fn(), quit: vi.fn(), forceQuit: vi.fn(),
  };
  createTray(actions);
  return { menu: () => FakeTray.current!.menu!, actions };
}

function applicationMenu(): FakeMenu { return FakeMenu.application!; }

function armed(items: MenuEntry[]): string[] {
  return items.flatMap(item => item.id !== undefined && item.accelerator !== undefined && item.registerAccelerator !== false ? [`${item.id} ${item.accelerator}`] : []);
}

describe('choosing the app language', () => {
  it('changes the menu bar, the tray and the text menu at once, and back again', () => {
    runOn('darwin');
    const { menu } = tray();
    page.setLocale('zh');
    expect(applicationMenu().labels()).toEqual(['Kimi Code', '文件', '编辑', '视图', '窗口', '帮助']);
    expect(menu().labels()).toEqual(expect.arrayContaining(['强制退出', '打开日志文件夹']));
    page.showSelectionContextMenu('  你好\n世界 ');
    expect(FakeMenu.popups.at(-1)!.labels()).toEqual(['拷贝', expect.stringContaining('你好 世界')]);
    page.setLocale('en');
    expect(applicationMenu().labels()).toEqual(['Kimi Code', 'File', 'Edit', 'View', 'Window', 'Help']);
    expect(menu().labels()).toEqual(expect.arrayContaining(['Force Quit', 'Open Logs Folder']));
    page.showSelectionContextMenu('hello');
    expect(FakeMenu.popups.at(-1)!.labels()).toEqual(['Copy', 'Look Up “hello”']);
    FakeMenu.popups.at(-1)!.choose('Look Up “hello”');
    expect(win.webContents.showDefinitionForSelection).toHaveBeenCalledTimes(1);
  });

  it('renames the recent folders list on the Windows taskbar', () => {
    runOn('win32');
    page.setJumpList([{ root: 'C:\\work\\app', name: 'app' }]);
    page.setLocale('zh');
    page.setLocale('zh');
    const lists = electron.app.setJumpList.mock.calls.map(([categories]) => categories as Array<{ name?: string; items: Array<{ title: string }> }>);
    expect(lists.map(list => [list[0]!.name, list[0]!.items[0]!.title, list[1]!.items[0]!.title])).toEqual([['Recent', 'app', 'New Session'], ['最近', 'app', '新建会话']]);
    desktop.sendAs(win.webContents, IPC.jumpList, [{ root: 5 }]);
    expect(electron.app.setJumpList).toHaveBeenCalledTimes(2);
  });

  it('shows no text menu for an empty selection or for a page that is not part of the app', () => {
    const shown = FakeMenu.popups.length;
    page.showSelectionContextMenu('   ');
    desktop.sendAs(new FakeContents(), IPC.selectionContextMenu, 'hello');
    expect(FakeMenu.popups).toHaveLength(shown);
  });
});

describe('the tray', () => {
  it('counts what waits for the user, opens the chosen session, and gathers the rest in one entry', () => {
    runOn('darwin');
    const { menu, actions } = tray();
    const items = Array.from({ length: 10 }, (_, at) => ({ sessionId: `s${at}`, title: `Task ${at}`, unread: at === 0, approvals: at === 1 ? 2 : 0, questions: 0 }));
    page.setTrayAttention({ unread: 1, approvals: 2, questions: 0, items, recentItems: [{ sessionId: 'r1', title: 'Old work', workspaceName: 'site', updatedAt: '2026-01-01T00:00:00Z' }] });
    expect([FakeTray.current!.title, electron.app.dock.setBadge.mock.lastCall]).toEqual(['3', ['3']]);
    expect(FakeTray.current!.tip).toMatch(/^Kimi Code — /);
    expect(menu().labels()).toContain('2 more…');
    expect(menu().labels()).not.toContain('Task 8');
    menu().choose('Task 3');
    menu().choose('Old work · site');
    expect(actions.openSession.mock.calls).toEqual([['s3'], ['r1']]);
    expect(actions.showMainWindow).not.toHaveBeenCalled();
    menu().choose('2 more…');
    expect(actions.showMainWindow).toHaveBeenCalledTimes(1);

    desktop.sendAs(win.webContents, IPC.trayAttention, { unread: 9, approvals: 0, questions: 0, items: [], recentItems: [null] });
    expect(FakeTray.current!.title).toBe('3');
    page.setTrayAttention({ unread: 0, approvals: 0, questions: 0, items: [], recentItems: [] });
    expect([FakeTray.current!.title, FakeTray.current!.tip, electron.app.dock.setBadge.mock.lastCall]).toEqual(['', 'Kimi Code', ['']]);
  });
});

describe('the Windows taskbar button', () => {
  it('carries the number of waiting items, blinks for a new one behind other windows, and goes quiet when all is read', () => {
    runOn('win32');
    const waiting = (unread: number) => ({ unread, approvals: 0, questions: 0, items: [], recentItems: [] });
    win.focused = false;
    page.setTrayAttention(waiting(1));
    expect(win.setOverlayIcon.mock.lastCall).toEqual([expect.objectContaining({ bytes: expect.any(Uint8Array) as unknown }), expect.stringContaining('1')]);
    expect(win.flashFrame).not.toHaveBeenCalled();
    page.setTrayAttention(waiting(120));
    expect(win.flashFrame.mock.calls).toEqual([[true]]);
    page.setTrayAttention(waiting(0));
    expect(win.setOverlayIcon.mock.lastCall).toEqual([null, '']);
    expect(win.flashFrame.mock.lastCall).toEqual([false]);
  });
});

describe('the menu bar', () => {
  it('uses the shortcuts from settings and goes silent while the user records a new one', () => {
    runOn('darwin');
    page.setMenuShortcuts({ newSession: 'mod+shift+j', openFolder: null });
    expect(armed(applicationMenu().all())).toEqual(expect.arrayContaining(['new-chat CommandOrControl+Shift+J', 'close-session-view CommandOrControl+W']));
    expect(applicationMenu().getMenuItemById('open-folder')!.accelerator).toBeUndefined();
    desktop.sendAs(new FakeContents(), IPC.menuShortcut, { newSession: 'mod+q' });
    desktop.sendAs(win.webContents, IPC.menuShortcut, ['mod+q']);
    expect(armed(applicationMenu().all())).toContain('new-chat CommandOrControl+Shift+J');

    page.setMenuSuspended(true);
    expect(armed(applicationMenu().all())).toEqual(['undo CommandOrControl+Z', 'redo Shift+CommandOrControl+Z', 'select-all CommandOrControl+A']);
    expect(applicationMenu().item('New Session').click).toBeUndefined();
    page.setMenuSuspended(false);
    expect(armed(applicationMenu().all())).toContain('new-chat CommandOrControl+Shift+J');
    page.setMenuShortcuts({});
  });

  it('leaves Ctrl shortcuts to the program in the terminal while the terminal has the keyboard', () => {
    runOn('darwin');
    page.setMenuShortcuts({});
    expect(armed(applicationMenu().all())).toContain('toggle-terminal Control+`');
    page.setTerminalMenuFocus(true);
    expect(armed(applicationMenu().all())).not.toContain('toggle-terminal Control+`');
    expect(armed(applicationMenu().all())).toContain('new-chat CommandOrControl+N');
    page.setTerminalMenuFocus(false);
    expect(armed(applicationMenu().all())).toContain('toggle-terminal Control+`');
  });

  it('opens and toggles the terminal in the app', () => {
    const chosen: string[] = [];
    const stop = page.onMenuAction(id => { chosen.push(id); });
    page.setMenuShortcuts({});
    applicationMenu().getMenuItemById('new-terminal-tab')!.click!();
    expect(win.show).not.toHaveBeenCalled();
    applicationMenu().getMenuItemById('toggle-terminal')!.click!();
    expect(chosen).toEqual(['new-terminal-tab', 'toggle-terminal']);
    expect(win.show).toHaveBeenCalledTimes(1);
    stop();
  });

  it('starts and stops a performance trace, and says where the file is when it cannot be saved', async () => {
    const trace = join(userData, 'recorded.pftrace');
    writeFileSync(trace, 'trace');
    page.setMenuShortcuts({});
    applicationMenu().choose('Performance Trace');
    await vi.waitFor(() => { expect(applicationMenu().item('Stop Performance Trace')).toBeDefined(); });
    expect(electron.dialog.showMessageBox).not.toHaveBeenCalled();

    electron.contentTracing.stopRecording.mockResolvedValueOnce(trace);
    electron.dialog.showSaveDialog.mockResolvedValueOnce({ canceled: false, filePath: join(userData, 'missing', 'folder', 'trace.pftrace') });
    applicationMenu().choose('Stop Performance Trace');
    await vi.waitFor(() => { expect(electron.dialog.showMessageBox).toHaveBeenCalledTimes(1); });
    const [owner, box] = electron.dialog.showMessageBox.mock.lastCall as [unknown, { type: string; message: string }];
    expect(owner).toBe(win);
    expect(box.type).toBe('error');
    expect(box.message).toMatch(/^Performance trace failed: .+\nTrace file kept at /);
    expect(box.message.endsWith(trace)).toBe(true);
    expect(applicationMenu().item('Performance Trace')).toBeDefined();

    electron.contentTracing.startRecording.mockRejectedValueOnce(new Error('tracing is off'));
    applicationMenu().choose('Performance Trace');
    await vi.waitFor(() => { expect(electron.dialog.showMessageBox).toHaveBeenCalledTimes(2); });
    expect((electron.dialog.showMessageBox.mock.lastCall![1] as { message: string }).message).toMatch(/^Performance trace failed: .*tracing is off$/);
  });
});

describe('the menus in the Windows title bar', () => {
  it('open under the button, switch, and close on the second click', async () => {
    runOn('win32');
    page.setMenuShortcuts({});
    win.webContents.zoomFactor = 2;
    const first = page.popupWindowsMenu({ id: 'file', x: 10, y: 20 });
    const file = FakeMenu.popups.at(-1)!;
    expect(file.labels()).toEqual(expect.arrayContaining(['New Session', 'Quit Kimi Code']));
    expect(file.options).toMatchObject({ window: win, x: 20, y: 40 });

    const second = page.popupWindowsMenu({ id: 'help', x: 60, y: 20 });
    expect(await first).toEqual({ opened: true });
    await vi.waitFor(() => { expect(FakeMenu.popups.at(-1)).not.toBe(file); });
    const help = FakeMenu.popups.at(-1)!;
    expect([file.open, help.open]).toEqual([false, true]);
    expect(help.labels()).toContain('Documentation');

    expect(await page.popupWindowsMenu({ id: 'help', x: 60, y: 20 })).toEqual({ opened: false });
    expect(await second).toEqual({ opened: true });
    expect(help.open).toBe(false);
  });

  it.each<[string, unknown]>([
    ['a menu that does not exist', { id: 'tools', x: 1, y: 1 }], ['a position that is not a number', { id: 'file', x: '1', y: 1 }], ['a position off the scale', { id: 'file', x: Number.NaN, y: 1 }], ['nothing', null],
  ])('stay closed for %s', async (_name, request) => {
    runOn('win32');
    page.setMenuShortcuts({});
    const shown = FakeMenu.popups.length;
    expect(await desktop.invokeAs(win.webContents, IPC.menuPopup, request)).toEqual({ opened: false });
    expect(await desktop.invokeAs(new FakeContents(), IPC.menuPopup, { id: 'file', x: 1, y: 1 })).toEqual({ opened: false });
    expect(FakeMenu.popups).toHaveLength(shown);
  });
});

describe('windows', () => {
  it('opens one debug window per plugin, and hiding or asking about full screen means the window that asked', async () => {
    await win.loadURL('https://kimi.example/app?kimi_desktop=1');
    win.fullScreen = true;
    expect(await page.openPluginDebugWindow({ pluginId: 'notes', pluginName: 'My notes' })).toMatchObject({ opened: true });
    const debug = FakeWindow.all.at(-1)!;
    expect((debug.options as { title?: string }).title).toContain('My notes');
    expect(new URL(debug.webContents.url).searchParams.get('pluginDebug')).toBe('notes');
    expect(await page.openPluginDebugWindow({ pluginId: ' notes ' })).toMatchObject({ opened: true, reused: true });
    expect(FakeWindow.all.at(-1)).toBe(debug);
    for (const payload of [null, 'notes', { pluginId: '  ' }]) expect(await desktop.invokeAs(win.webContents, IPC.pluginDebugOpenWindow, payload)).toEqual({ opened: false });
    expect(await desktop.invokeAs(new FakeContents(), IPC.pluginDebugOpenWindow, { pluginId: 'other' })).toEqual({ opened: false });
    expect(FakeWindow.all.at(-1)).toBe(debug);

    expect(await page.isFullscreen()).toBe(true);
    expect(await desktop.invokeAs(debug.webContents, IPC.isFullscreen)).toBe(false);
    desktop.sendAs(debug.webContents, IPC.hideWindow);
    expect([debug.destroyed, win.destroyed]).toEqual([true, false]);
    page.hideWindow();
    expect(win.close).toHaveBeenCalledTimes(1);
  });

  it('turns the see-through sidebar on and off for the main window only', async () => {
    runOn('darwin');
    page.setVibrancy(true);
    expect([win.setVibrancy.mock.lastCall, win.setBackgroundColor.mock.lastCall]).toEqual([['menu'], ['#00000000']]);
    expect(await page.getVibrancy()).toBe(true);
    expect(await desktop.invokeAs(new FakeContents(), IPC.getVibrancy)).toBe(false);
    page.setVibrancy(false);
    expect(win.setVibrancy.mock.lastCall).toEqual([null]);
    expect(win.setBackgroundColor.mock.lastCall).not.toEqual(['#00000000']);
    expect(await page.getVibrancy()).toBe(false);
  });

  it('keeps the chosen Dock icon and the finished introduction for the next start', () => {
    runOn('darwin');
    page.setDockIconChoice('dark');
    page.setDockIconChoice('blue' as never);
    const icons = electron.app.dock.setIcon.mock.calls.map(([icon]) => (icon as { bytes: Buffer }).bytes.toString());
    expect(icons).toHaveLength(1);
    expect(icons[0]).toMatch(/icon-dark\.png$/);
    expect([getDockIconChoice(), isOnboarded()]).toEqual(['dark', false]);
    page.setOnboarded();
    expect(isOnboarded()).toBe(true);
  });

  it('withdraws exactly the quit question that is no longer needed', () => {
    const withdrawn: number[] = [];
    const stop = page.onQuitConfirmCancel(id => { withdrawn.push(id); });
    for (const id of [4, '5', 1.5]) win.webContents.send('kimi:quit-confirm-cancel', id);
    stop();
    win.webContents.send('kimi:quit-confirm-cancel', 6);
    expect(withdrawn).toEqual([4]);
  });
});

describe('the global shortcut', () => {
  it('is released while the user records a shortcut and comes back afterwards', async () => {
    expect(await page.setGlobalShortcut('summonApp', 'mod+shift+k')).toEqual({ ok: true });
    expect(electron.globalShortcut.register.mock.calls.map(call => (call as unknown[])[0])).toEqual(['CommandOrControl+Shift+K']);
    expect(await page.setGlobalShortcutSuspended(true)).toBe(true);
    expect(electron.globalShortcut.unregister.mock.calls).toEqual([['CommandOrControl+Shift+K']]);
    expect(await page.setGlobalShortcutSuspended(true)).toBe(true);
    electron.globalShortcut.register.mockReturnValueOnce(false);
    expect(await page.setGlobalShortcutSuspended(false)).toBe(false);
    expect(electron.globalShortcut.register).toHaveBeenCalledTimes(2);
    expect(await desktop.invokeAs(win.webContents, IPC.globalShortcutSuspend, 'yes')).toBe(false);
    for (const payload of [null, [], { action: 'eraseDisk', binding: 'mod+k' }, { action: 'summonApp', binding: 5 }]) {
      expect(await desktop.invokeAs(win.webContents, IPC.globalShortcut, payload)).toEqual({ ok: false, reason: 'invalid' });
    }
    expect(electron.globalShortcut.register).toHaveBeenCalledTimes(2);
    expect(await page.setGlobalShortcut('summonApp', null)).toEqual({ ok: true });
  });
});
