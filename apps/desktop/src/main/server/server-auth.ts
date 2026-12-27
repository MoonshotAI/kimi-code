import { randomBytes } from 'node:crypto';

import type { Session, WebContents } from 'electron';

let launchSecret: string | undefined;

export function desktopServerSecret(): string {
  launchSecret ??= randomBytes(32).toString('base64url');
  return launchSecret;
}

let embeddedOrigin: string | undefined;
let embeddedServerStarting = false;
const waitingSessions = new Set<Session>();

function injectWaitingSessions(): void {
  if (embeddedOrigin === undefined || embeddedServerStarting) return;
  const sessions = [...waitingSessions];
  waitingSessions.clear();
  for (const session of sessions) injectAuthInto(session);
}

export function setEmbeddedServerOrigin(origin: string | undefined): void {
  embeddedOrigin = origin;
  injectWaitingSessions();
}

export function setEmbeddedServerStarting(starting: boolean): void {
  embeddedServerStarting = starting;
  injectWaitingSessions();
}

const appWebContents = new Set<number>();

export function registerAppWebContents(contents: WebContents): void {
  appWebContents.add(contents.id);
  contents.once('destroyed', () => {
    appWebContents.delete(contents.id);
  });
}

export function isRegisteredAppWebContents(contents: WebContents | undefined): boolean {
  if (contents === undefined || typeof contents.id !== 'number') return false;
  return appWebContents.has(contents.id);
}

function isEmbeddedServerUrl(url: string, origin: string): boolean {
  let target: URL;
  let base: URL;
  try {
    target = new URL(url);
    base = new URL(origin);
  } catch {
    return false;
  }
  if (target.host !== base.host) return false;
  return (
    target.protocol === 'http:' ||
    target.protocol === 'https:' ||
    target.protocol === 'ws:' ||
    target.protocol === 'wss:'
  );
}

const injectedSessions = new WeakSet<Session>();

export function installEmbeddedServerAuthInjection(ses: Session): void {
  if (injectedSessions.has(ses)) return;
  injectedSessions.add(ses);
  waitingSessions.add(ses);
  injectWaitingSessions();
}

function injectAuthInto(ses: Session): void {
  ses.webRequest.onBeforeSendHeaders((details, callback) => {
    const origin = embeddedOrigin;
    const contents = details.webContents;
    if (
      origin !== undefined &&
      contents !== undefined &&
      appWebContents.has(contents.id) &&
      details.frame !== null &&
      details.frame !== undefined &&
      details.frame === contents.mainFrame &&
      isEmbeddedServerUrl(details.url, origin)
    ) {
      callback({
        requestHeaders: {
          ...details.requestHeaders,
          Authorization: `Bearer ${desktopServerSecret()}`,
        },
      });
      return;
    }
    callback({});
  });
}
