import { isAbsolute } from 'node:path';

import { app } from 'electron';
import {
  isAllowedRemotePluginInstallSource,
  isValidPluginCatalogId,
  type PluginInstallRequest,
} from '../../renderer/core/lib/pluginInstallSource';

import { e2eWindowMode } from './e2e-mode';
import { log, redactUrlForLog } from '../diagnostics/log';
import {
  isCanaryChannelEnabled,
  isCanaryDisplay,
  isCanaryVersion,
  isPreviewVersion,
} from '../release/release-channel';

export const DEEP_LINK_SCHEME = 'kimi-code';
export const CANARY_DEEP_LINK_SCHEME = 'kimi-code-canary';

const SESSION_PATH = /^\/([A-Za-z0-9_-]{1,128})$/;
const PLUGIN_ID_SEGMENT = /^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/;
const PR_PATH = /^\/([1-9]\d{0,8})$/;
const PR_PARAM = /^[1-9]\d{0,8}$/;
const DEEP_LINK_PREFIXES = [`${DEEP_LINK_SCHEME}://`, `${CANARY_DEEP_LINK_SCHEME}://`];

function decodeDeepLinkSegment(raw: string): string | null {
  try {
    const decoded = decodeURIComponent(raw);
    return decoded.includes('\0') ? null : decoded;
  } catch {
    return null;
  }
}

function isValidPluginDeepLink(parsed: URL, rawUrl: string): boolean {
  if (rawUrl.includes('\0')) return false;
  if (parsed.username !== '' || parsed.password !== '' || parsed.hash !== '') return false;
  const rawMatch = /^[A-Za-z][A-Za-z0-9+.-]*:\/\/[^/?#]+(\/[^?#]*)?/.exec(rawUrl);
  const rawPathname = rawMatch?.[1] ?? '';
  if (!rawPathname.startsWith('/') || rawPathname.includes('//')) return false;
  const rawSegments = rawPathname.split('/').filter((segment) => segment.length > 0);
  if (rawSegments.length === 0) return false;
  const pluginId = decodeDeepLinkSegment(rawSegments[0]!);
  if (pluginId === null || !PLUGIN_ID_SEGMENT.test(pluginId)) return false;
  for (const segment of rawSegments.slice(1)) {
    const decoded = decodeDeepLinkSegment(segment);
    if (decoded === null || decoded === '.' || decoded === '..' || decoded.includes('/')) return false;
  }
  return true;
}

function deepLinkSessionId(parsed: URL): string | null {
  if (parsed.search !== '' || parsed.hash !== '' || parsed.username !== '' || parsed.password !== '') return null;
  return SESSION_PATH.exec(parsed.pathname)?.[1] ?? null;
}

function deepLinkPrPreviewNumber(parsed: URL): number | null {
  if (parsed.host.toLowerCase() !== 'pr-preview') return null;
  if (parsed.username !== '' || parsed.password !== '' || parsed.hash !== '') return null;
  if (parsed.search === '') {
    const match = PR_PATH.exec(parsed.pathname);
    return match === null ? null : Number(match[1]);
  }
  if (parsed.pathname !== '' && parsed.pathname !== '/') return null;
  const keys = [...parsed.searchParams.keys()];
  if (keys.length !== 1 || keys[0] !== 'pr' || parsed.searchParams.getAll('pr').length !== 1) return null;
  const raw = parsed.searchParams.get('pr') ?? '';
  return PR_PARAM.test(raw) ? Number(raw) : null;
}

function deepLinkPluginInstall(parsed: URL, rawUrl: string): PluginInstallRequest | null {
  if (parsed.host.toLowerCase() !== 'plugin-install') return null;
  if (rawUrl.includes('\0')) return null;
  if (parsed.username !== '' || parsed.password !== '' || parsed.hash !== '') return null;
  if (parsed.pathname !== '' && parsed.pathname !== '/') return null;
  const keys = [...parsed.searchParams.keys()];
  if (keys.length !== 1) return null;
  const key = keys[0];
  if (key === 'source') {
    const source = parsed.searchParams.get('source');
    return isAllowedRemotePluginInstallSource(source) ? { source } : null;
  }
  if (key === 'id') {
    const catalogId = parsed.searchParams.get('id');
    return isValidPluginCatalogId(catalogId) ? { catalogId } : null;
  }
  return null;
}

function stableDeepLinkAllowed(): boolean {
  const version = app.getVersion();
  return !isCanaryVersion(version) && !isPreviewVersion(version);
}

function canaryDeepLinkAllowed(): boolean {
  const version = app.getVersion();
  return e2eWindowMode() === null && !isPreviewVersion(version) && isCanaryChannelEnabled(version, app.isPackaged);
}

export function isKnownDeepLink(url: string): boolean {
  try {
    const parsed = new URL(url);
    if (parsed.protocol === `${CANARY_DEEP_LINK_SCHEME}:`) {
      if (!canaryDeepLinkAllowed()) return false;
      if (parsed.host.toLowerCase() === 'plugins') {
        return isValidPluginDeepLink(parsed, url);
      }
      if (parsed.host.toLowerCase() === 'plugin-install') {
        return deepLinkPluginInstall(parsed, url) !== null;
      }
      return deepLinkPrPreviewNumber(parsed) !== null;
    }
    if (parsed.protocol !== `${DEEP_LINK_SCHEME}:` || !stableDeepLinkAllowed()) {
      return false;
    }
    const host = parsed.host.toLowerCase();
    if (host === 'sessions') {
      return deepLinkSessionId(parsed) !== null;
    }
    if (host === 'plugins') {
      return isValidPluginDeepLink(parsed, url);
    }
    if (host === 'plugin-install') {
      return deepLinkPluginInstall(parsed, url) !== null;
    }
    if (host === 'open') {
      const root = parsed.searchParams.get('root');
      return (
        root !== null &&
        isAbsolute(root) &&
        !root.includes('\0') &&
        (parsed.pathname === '' || parsed.pathname === '/') &&
        parsed.hash === '' &&
        parsed.username === '' &&
        parsed.password === '' &&
        parsed.searchParams.getAll('root').length === 1 &&
        (parsed.searchParams.get('new') === null || parsed.searchParams.get('new') === '1')
      );
    }
    return (
      host === 'auth' &&
      parsed.pathname === '/success' &&
      parsed.search === '' &&
      parsed.hash === ''
    );
  } catch {
    return false;
  }
}

export function extractDeepLink(argv: readonly string[]): string | undefined {
  return argv.find((arg) => {
    const lower = arg.toLowerCase();
    return DEEP_LINK_PREFIXES.some((prefix) => lower.startsWith(prefix));
  });
}

function activeProtocolScheme(): string | null {
  if (e2eWindowMode() !== null) return null;
  const version = app.getVersion();
  if (isPreviewVersion(version)) return null;
  if (!app.isPackaged && process.platform === 'darwin') return null;
  return isCanaryDisplay(version, app.isPackaged) ? CANARY_DEEP_LINK_SCHEME : DEEP_LINK_SCHEME;
}

export function deepLinkSchemeAvailable(): boolean {
  return activeProtocolScheme() === DEEP_LINK_SCHEME;
}

export function registerDeepLinkScheme(): void {
  const scheme = activeProtocolScheme();
  if (scheme === null || process.platform === 'darwin') return;
  if (process.platform !== 'win32' && app.isPackaged) return;
  try {
    if (app.isPackaged) {
      app.setAsDefaultProtocolClient(scheme);
    } else {
      app.setAsDefaultProtocolClient(scheme, process.execPath, [
        process.argv[1] ?? '.',
      ]);
    }
  } catch (error) {
    log.error('[kimi-desktop] deep link scheme registration failed', error);
  }
}

export function handleDeepLink(
  url: string,
  showMainWindow: () => void,
  notifyAuth?: () => void,
  openWorkspace?: (root: string) => void,
  openSession?: (sessionId: string) => void,
  openPrPreview?: (pr: number) => void,
  openPluginDeepLink?: (url: string) => void,
  openPluginInstall?: (request: PluginInstallRequest) => void,
): void {
  if (!isKnownDeepLink(url)) {
    log.warn(`[kimi-desktop] ignoring unknown deep link: ${redactUrlForLog(url)}`);
    return;
  }
  showMainWindow();
  const parsed = new URL(url);
  const pluginInstall = deepLinkPluginInstall(parsed, url);
  if (pluginInstall !== null) {
    log.info(`[kimi-desktop] routing plugin install deep link: ${redactUrlForLog(url)}`);
    openPluginInstall?.(pluginInstall);
    return;
  }
  if (parsed.protocol === `${CANARY_DEEP_LINK_SCHEME}:`) {
    if (parsed.host.toLowerCase() === 'plugins') {
      log.info(`[kimi-desktop] routing canary plugin deep link: ${redactUrlForLog(url)}`);
      openPluginDeepLink?.(url);
    } else {
      openPrPreview?.(deepLinkPrPreviewNumber(parsed)!);
    }
    return;
  }
  const host = parsed.host.toLowerCase();
  if (host === 'sessions') {
    openSession?.(deepLinkSessionId(parsed)!);
  } else if (host === 'plugins') {
    log.info(`[kimi-desktop] routing plugin deep link: ${redactUrlForLog(url)}`);
    openPluginDeepLink?.(url);
  } else if (host === 'open') {
    openWorkspace?.(parsed.searchParams.get('root')!);
  } else {
    notifyAuth?.();
  }
}
