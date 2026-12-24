import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { vi } from 'vitest';

import { attachBrowserAnnotationWindow } from '../../../src/main/browser/browser-annotations';
import { attachBrowserAutomationWindow } from '../../../src/main/browser/browser-automation';
import { attachBrowserToastWindow } from '../../../src/main/browser/browser-toast';
import { attachBrowserWindow } from '../../../src/main/browser/browser-view';
import { registerBrowserIpc } from '../../../src/main/ipc/handlers/browserIpc';
import '../../../src/main/ipc/preload';
import type { KimiDesktopApi } from '../../../src/main/ipc/preload';
import { setMainWindow, type MainWindow } from '../../../src/main/window/window-registry';
import { windowViewStack } from '../../../src/main/window/window-view-stack';
import { desktop, FakeDownload, FakeMenu, FakeView, FakeWindow, type FakeContents } from './electronApp';

let sequence = 0;

export function startBrowserDesktop(): { page: KimiDesktopApi; userData: string } {
  const userData = mkdtempSync(join(tmpdir(), 'kimi-desktop-main-'));
  desktop.paths.set('userData', userData);
  desktop.paths.set('downloads', join(userData, 'Downloads'));
  registerBrowserIpc();
  return { page: desktop.api<KimiDesktopApi>('kimiDesktop'), userData };
}

export function openMainWindow(): FakeWindow {
  const win = new FakeWindow();
  const main = win as unknown as MainWindow;
  setMainWindow(main);
  windowViewStack(main).setHostView(main.hostView);
  attachBrowserWindow(main);
  attachBrowserAnnotationWindow(main);
  attachBrowserAutomationWindow(main);
  attachBrowserToastWindow(main);
  desktop.usePage(win.webContents);
  return win;
}

export function newTabId(): string {
  sequence += 1;
  return `tab-${sequence}`;
}

export function pageShowing(url: string): FakeContents {
  const found = FakeView.all.map(view => view.webContents).findLast(contents => !contents.destroyed && contents.url === url);
  if (found === undefined) throw new Error(`No page shows ${url}; open pages: ${FakeView.all.map(view => view.webContents.url).join(', ')}`);
  return found;
}

export function viewOf(contents: FakeContents): FakeView {
  return FakeView.all.find(view => view.webContents === contents)!;
}

export async function openPage(page: KimiDesktopApi, url: string): Promise<{ tab: string; contents: FakeContents }> {
  const tab = newTabId();
  page.browserSetBounds(tab, { x: 600, y: 80, width: 640, height: 600 });
  page.browserSetVisible(tab, true);
  await page.browserNavigate(tab, url);
  const contents = pageShowing(url);
  await vi.waitFor(() => { if (contents.loading) throw new Error('still loading'); });
  return { tab, contents };
}

export async function contextMenu(contents: FakeContents, params: Record<string, unknown> = {}): Promise<FakeMenu> {
  const opened = FakeMenu.popups.length;
  FakeWindow.focused = FakeWindow.getAllWindows().at(-1) ?? null;
  contents.emit('context-menu', {}, {
    pageURL: contents.url, linkURL: '', isEditable: false, selectionText: '', x: 12, y: 34, editFlags: { canCopy: false, canPaste: false }, ...params,
  });
  await vi.waitFor(() => { if (FakeMenu.popups.length === opened) throw new Error('No context menu opened'); });
  return FakeMenu.popups.at(-1)!;
}

export async function openInNewWindow(contents: FakeContents, url: string): Promise<FakeWindow> {
  (await contextMenu(contents, { linkURL: url })).choose('Open Link in New Window');
  const popup = FakeWindow.all.at(-1)!;
  await vi.waitFor(() => { if (popup.webContents.url !== url || popup.webContents.loading) throw new Error(`The new window does not show ${url}`); });
  return popup;
}

export function startDownload(contents: FakeContents | null, name: string): FakeDownload {
  const item = new FakeDownload(`https://files.example/${name}`, name);
  desktop.partition('persist:kimi-browser').emit('will-download', { preventDefault: vi.fn() }, item, contents);
  return item;
}
