import { shell, WebContentsView, type HandlerDetails, type WebContents, type WindowOpenHandlerResponse } from 'electron';
import type { BrowserBounds } from '../../shared/browser-bounds';
import { PREVIEW_CHAT_WINDOW_NAME } from '../../shared/preview-chat';
import type { MainWindow } from '../window/window-registry';
import { installEditableContextMenu } from '../shell/context-menu';
import { installExternalLinkGuard } from '../shell/external-links';
import { serverRequestTarget } from '../server/region';
import { isBrowserOverlayView } from './browser-overlay-state';

interface PreviewChatEntry {
  host: MainWindow;
  view: WebContentsView;
  bounds: BrowserBounds | null;
  visible: boolean;
}

let entry: PreviewChatEntry | null = null;

export function closePreviewChat(): void {
  const current = entry;
  if (current === null) return;
  entry = null;
  if (!current.host.isDestroyed()) current.host.contentView.removeChildView(current.view);
  if (!current.view.webContents.isDestroyed()) current.view.webContents.close();
}

function applyLayout(current: PreviewChatEntry): void {
  if (current.host.isDestroyed() || current.view.webContents.isDestroyed()) return;
  const bounds = current.bounds;
  if (bounds === null) {
    current.view.setVisible(false);
    return;
  }
  const zoom = current.host.webContents.getZoomFactor();
  const hostBounds = current.host.contentView.getBounds();
  const x = Math.min(hostBounds.width, Math.floor(bounds.x * zoom));
  const y = Math.min(hostBounds.height, Math.floor(bounds.y * zoom));
  const width = Math.max(0, Math.min(hostBounds.width - x, Math.ceil((bounds.x + bounds.width) * zoom) - x));
  const height = Math.max(0, Math.min(hostBounds.height - y, Math.ceil((bounds.y + bounds.height) * zoom) - y));
  current.view.webContents.setZoomFactor(zoom);
  current.view.setBounds({ x, y, width, height });
  current.view.setVisible(current.visible && width > 0 && height > 0);
}

export function setPreviewChatBounds(bounds: BrowserBounds): void {
  if (entry === null) return;
  entry.bounds = bounds;
  applyLayout(entry);
}

export function setPreviewChatVisible(visible: boolean): void {
  if (entry === null) return;
  const restoreFocus = !visible && entry.view.webContents.isFocused() && entry.host.isFocused();
  entry.visible = visible;
  applyLayout(entry);
  if (restoreFocus) entry.host.webContents.focus();
}

export function focusPreviewChat(): void {
  if (entry !== null && entry.view.getVisible() && !entry.view.webContents.isDestroyed()) entry.view.webContents.focus();
}

export function previewChatWindowOpen(host: MainWindow, details: HandlerDetails): WindowOpenHandlerResponse | undefined {
  if (details.frameName !== PREVIEW_CHAT_WINDOW_NAME) return undefined;
  if (details.url !== 'about:blank' || host.isDestroyed()) return { action: 'deny' };
  return {
    action: 'allow',
    createWindow: (options) => {
      closePreviewChat();
      const contents = (options as { webContents?: WebContents }).webContents;
      if (contents === undefined) throw new Error('preview-chat: missing child contents');
      const view = new WebContentsView({ webContents: contents });
      view.setBackgroundColor('#00000000');
      view.setBounds({ x: 0, y: 0, width: 1, height: 1 });
      view.setVisible(false);
      const children = host.contentView.children;
      const menuIndex = children.findIndex(isBrowserOverlayView);
      const hostIndex = children.indexOf(host.hostView);
      host.contentView.addChildView(view, Math.min(menuIndex < 0 ? children.length : menuIndex, hostIndex > 0 ? hostIndex : children.length));
      const current: PreviewChatEntry = { host, view, bounds: null, visible: false };
      entry = current;
      installExternalLinkGuard(view.webContents, url => shell.openExternal(url), serverRequestTarget, details =>
        details.url === '' || details.url === 'about:blank' ? { action: 'deny' } : undefined);
      view.webContents.on('will-navigate', event => event.preventDefault());
      view.webContents.once('destroyed', () => {
        if (entry === current) closePreviewChat();
      });
      view.webContents.on('render-process-gone', () => {
        if (entry === current) closePreviewChat();
      });
      installEditableContextMenu(view.webContents);
      return view.webContents;
    },
  };
}

export function attachPreviewChatWindow(host: MainWindow): void {
  closePreviewChat();
  host.once('closed', () => {
    if (entry?.host === host) closePreviewChat();
  });
  host.webContents.on('did-start-navigation', details => {
    if (details.isMainFrame && !details.isSameDocument && entry?.host === host) closePreviewChat();
  });
  host.contentView.on('bounds-changed', () => {
    if (entry?.host === host) applyLayout(entry);
  });
}
