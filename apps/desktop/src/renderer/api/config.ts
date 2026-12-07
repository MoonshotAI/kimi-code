
import { v4 as randomUUID } from 'uuid';
import { safeGetString, safeSetString, STORAGE_KEYS } from '@moonshot-ai/app-core/lib';
import { DESKTOP_PRODUCT_NAME, DESKTOP_UI_MODE } from '../../shared/identity';

const CLIENT_ID_KEY = STORAGE_KEYS.clientId;
const WEB_CLIENT_NAME = 'kimi-code-web';
const WEB_CLIENT_UI_MODE = 'web';

const desktopVariant = typeof __KIMI_CODE_DESKTOP__ !== 'undefined' && __KIMI_CODE_DESKTOP__;

export interface KimiApiConfig {
  serverHttpUrl: string;
  clientId: string;
  clientName: string;
  clientVersion: string;
  clientUiMode: string;
}

export function readKimiApiConfig(): KimiApiConfig {
  return {
    serverHttpUrl: resolveServerOrigin(),
    clientId: getClientId(),
    clientName: desktopVariant ? DESKTOP_PRODUCT_NAME : WEB_CLIENT_NAME,
    clientVersion: readClientVersion(),
    clientUiMode: desktopVariant ? DESKTOP_UI_MODE : WEB_CLIENT_UI_MODE,
  };
}

function defaultServerOrigin(): string {
  if (typeof window !== 'undefined' && window.location?.origin) {
    return window.location.origin;
  }
  return 'http://127.0.0.1:58627';
}

function resolveServerOrigin(): string {
  const injected = injectedServerOrigin();
  if (injected) {
    return normalizeServerOrigin(injected);
  }
  return normalizeServerOrigin(import.meta.env.VITE_KIMI_SERVER_HTTP_URL);
}

const INJECTED_ORIGIN_KEY = 'kimi-desktop-server-origin';
const EMBEDDED_SERVER_KEY = 'kimi-desktop-embedded-server';

export const EMBEDDED_UI_PREFERENCES_KEY = 'desktop-embedded';

export function uiPreferencesServerKey(): string {
  return connectedToEmbeddedServer() ? EMBEDDED_UI_PREFERENCES_KEY : resolveServerOrigin();
}

function connectedToEmbeddedServer(): boolean {
  if (typeof window === 'undefined') return false;
  const params = new URLSearchParams(window.location.search);
  const embedded = params.get('kimi_embedded') === '1';
  try {
    if (!params.has('kimi_origin')) return window.sessionStorage.getItem(EMBEDDED_SERVER_KEY) === '1';
    if (embedded) window.sessionStorage.setItem(EMBEDDED_SERVER_KEY, '1');
    else window.sessionStorage.removeItem(EMBEDDED_SERVER_KEY);
    return embedded;
  } catch {
    return embedded;
  }
}

function acceptsInjectedOrigin(): boolean {
  if (desktopVariant) return true;
  const location = typeof window !== 'undefined' ? window.location : undefined;
  if (location === undefined || location === null) return false;
  const protocol = location.protocol;
  if (typeof protocol === 'string' && protocol !== '') return protocol === 'app:';
  const origin = location.origin;
  if (typeof origin !== 'string' || origin === '') return false;
  try {
    return new URL(origin).protocol === 'app:';
  } catch {
    return false;
  }
}

function isHttpServerOrigin(raw: string): boolean {
  try {
    const protocol = new URL(raw).protocol;
    return protocol === 'http:' || protocol === 'https:';
  } catch {
    return false;
  }
}

function isSameOriginAsPage(raw: string): boolean {
  const location = typeof window !== 'undefined' ? window.location : undefined;
  const pageOrigin = location?.origin;
  if (typeof pageOrigin !== 'string' || pageOrigin === '') return false;
  try {
    return new URL(raw).origin === pageOrigin;
  } catch {
    return false;
  }
}

function clearInjectedOrigin(): void {
  try {
    window.sessionStorage?.removeItem(INJECTED_ORIGIN_KEY);
  } catch {}
}

function storedInjectedOrigin(): string | null {
  try {
    return window.sessionStorage?.getItem(INJECTED_ORIGIN_KEY) ?? null;
  } catch {
    return null;
  }
}

function injectedServerOrigin(): string | undefined {
  if (typeof window === 'undefined') return undefined;
  const stored = storedInjectedOrigin();
  if (!acceptsInjectedOrigin()) {
    if (stored === null || stored === '') return undefined;
    if (isHttpServerOrigin(stored) && isSameOriginAsPage(stored)) return stored;
    clearInjectedOrigin();
    return undefined;
  }
  const rawQuery = new URLSearchParams(window.location?.search ?? '').get('kimi_origin');
  const fromQuery = rawQuery !== null && rawQuery !== '' ? rawQuery : null;
  const candidate = fromQuery ?? stored ?? undefined;
  if (candidate === undefined) return undefined;
  if (!isHttpServerOrigin(candidate)) {
    clearInjectedOrigin();
    return undefined;
  }
  if (fromQuery !== null) {
    try {
      window.sessionStorage?.setItem(INJECTED_ORIGIN_KEY, fromQuery);
    } catch {}
  }
  return candidate;
}

export function normalizeServerOrigin(value: string | undefined): string {
  const raw = value && value.trim() ? value : defaultServerOrigin();
  const url = new URL(raw);
  url.pathname = url.pathname.replace(/\/v1\/?$/, '').replace(/\/$/, '');
  url.search = '';
  url.hash = '';
  return url.toString().replace(/\/$/, '');
}

function shortOrigin(origin: string): string {
  return origin.replace(/^https?:\/\//, '').replace(/\/$/, '');
}

export function serverEndpointLabel(): string {
  const direct = import.meta.env.VITE_KIMI_SERVER_HTTP_URL;
  if (direct && direct.trim()) return shortOrigin(normalizeServerOrigin(direct));

  const proxy =
    typeof __KIMI_DEV_PROXY_TARGET__ !== 'undefined' ? __KIMI_DEV_PROXY_TARGET__ : '';
  if (import.meta.env.DEV && proxy) return shortOrigin(proxy);

  if (typeof window !== 'undefined') {
    const injected = injectedServerOrigin();
    if (injected) return shortOrigin(normalizeServerOrigin(injected));
  }
  const origin =
    typeof window !== 'undefined' && window.location?.origin ? window.location.origin : '';
  return shortOrigin(origin);
}

function getClientId(): string {
  const stored = safeGetString(CLIENT_ID_KEY);
  if (stored) return stored;
  const generated = `web_${randomUUID()}`;
  safeSetString(CLIENT_ID_KEY, generated);
  return generated;
}

function readClientVersion(): string {
  return typeof __KIMI_CLIENT_VERSION__ === 'string' && __KIMI_CLIENT_VERSION__.trim()
    ? __KIMI_CLIENT_VERSION__
    : '0.0.0-dev';
}
