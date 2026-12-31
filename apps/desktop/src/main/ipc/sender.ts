import type { WebContents } from 'electron';
import { isRegisteredAppWebContents } from '../server/server-auth';
import { getMainWindow } from '../window/window-registry';

export function isMainRendererSender(sender: WebContents | undefined): boolean {
  if (sender === undefined) return false;
  const win = getMainWindow();
  return win !== null && !win.isDestroyed() && sender === win.webContents;
}

export function isAppRendererSender(sender: WebContents | undefined): boolean {
  return isMainRendererSender(sender) || isRegisteredAppWebContents(sender);
}
