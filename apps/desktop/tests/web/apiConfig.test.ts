import { afterEach, describe, expect, it } from 'vitest';

import { readKimiApiConfig } from '../../src/renderer/api/config';

const ORIGIN_KEY = 'kimi-desktop-server-origin';

type GlobalWithWindow = { window?: unknown };

const previousWindow = (globalThis as GlobalWithWindow).window;

function stubWindow(location: Record<string, unknown>, session: Record<string, string>): void {
  (globalThis as GlobalWithWindow).window = {
    location,
    sessionStorage: {
      getItem: (key: string) => session[key] ?? null,
      setItem: (key: string, value: string) => {
        session[key] = value;
      },
      removeItem: (key: string) => {
        delete session[key];
      },
    },
  };
}

function webLocation(search: string): Record<string, unknown> {
  return { search, origin: 'http://127.0.0.1:58627', protocol: 'http:', host: '127.0.0.1:58627' };
}

function rendererLocation(search: string): Record<string, unknown> {
  return { search, origin: 'app://renderer', protocol: 'app:', host: 'renderer' };
}

afterEach(() => {
  if (previousWindow === undefined) delete (globalThis as GlobalWithWindow).window;
  else (globalThis as GlobalWithWindow).window = previousWindow;
});

describe('readKimiApiConfig identity', () => {
  it('falls back to the web identity when the desktop define is absent', () => {
    const config = readKimiApiConfig();
    expect(config.clientName).toBe('kimi-code-web');
    expect(config.clientUiMode).toBe('web');
  });
});

describe('kimi_origin injection is limited to the desktop renderer', () => {
  it('ignores a foreign kimi_origin query in the web variant and stores nothing', () => {
    const session: Record<string, string> = {};
    stubWindow(webLocation('?kimi_origin=https%3A%2F%2Fevil.example'), session);

    const config = readKimiApiConfig();

    expect(config.serverHttpUrl).toBe('http://127.0.0.1:58627');
    expect(config.serverHttpUrl).not.toContain('evil.example');
    expect(session[ORIGIN_KEY]).toBeUndefined();
  });

  it('ignores a loopback kimi_origin query in the web variant', () => {
    const session: Record<string, string> = {};
    stubWindow(webLocation('?kimi_origin=http%3A%2F%2F127.0.0.1%3A9999'), session);

    expect(readKimiApiConfig().serverHttpUrl).toBe('http://127.0.0.1:58627');
    expect(session[ORIGIN_KEY]).toBeUndefined();
  });

  it('drops an already poisoned sessionStorage origin in the web variant', () => {
    const session: Record<string, string> = { [ORIGIN_KEY]: 'https://evil.example' };
    stubWindow(webLocation(''), session);

    const config = readKimiApiConfig();

    expect(config.serverHttpUrl).toBe('http://127.0.0.1:58627');
    expect(session[ORIGIN_KEY]).toBeUndefined();
  });

  it('accepts a stored origin that is same-origin with the page and keeps the relay prefix', () => {
    const stored = 'http://127.0.0.1:58627/devices/device-1';
    const session: Record<string, string> = { [ORIGIN_KEY]: stored };
    stubWindow(webLocation(''), session);

    expect(readKimiApiConfig().serverHttpUrl).toBe(stored);
    expect(session[ORIGIN_KEY]).toBe(stored);
  });

  it('keeps the same-origin stored origin when a foreign kimi_origin query is present', () => {
    const stored = 'http://127.0.0.1:58627/devices/device-1';
    const session: Record<string, string> = { [ORIGIN_KEY]: stored };
    stubWindow(webLocation('?kimi_origin=https%3A%2F%2Fevil.example'), session);

    const config = readKimiApiConfig();

    expect(config.serverHttpUrl).toBe(stored);
    expect(config.serverHttpUrl).not.toContain('evil.example');
    expect(session[ORIGIN_KEY]).toBe(stored);
  });

  it('still accepts a loopback origin injected into the app:// renderer', () => {
    const session: Record<string, string> = {};
    stubWindow(rendererLocation('?kimi_origin=http%3A%2F%2F127.0.0.1%3A4242'), session);

    expect(readKimiApiConfig().serverHttpUrl).toBe('http://127.0.0.1:4242');
    expect(session[ORIGIN_KEY]).toBe('http://127.0.0.1:4242');
  });

  it('accepts a non-loopback http(s) origin injected into the app:// renderer', () => {
    for (const raw of ['https://kimi.example.com:8443', 'http://10.0.0.5:9999']) {
      const session: Record<string, string> = {};
      stubWindow(rendererLocation(`?kimi_origin=${encodeURIComponent(raw)}`), session);

      expect(readKimiApiConfig().serverHttpUrl).toBe(raw);
      expect(session[ORIGIN_KEY]).toBe(raw);
    }
  });

  it('rejects a non-http(s) or unparsable origin injected into the app:// renderer', () => {
    for (const raw of ['javascript:alert(1)', 'file:///etc/passwd', 'not a url']) {
      const session: Record<string, string> = {};
      stubWindow(rendererLocation(`?kimi_origin=${encodeURIComponent(raw)}`), session);

      const config = readKimiApiConfig();

      expect(config.serverHttpUrl).not.toContain('javascript:');
      expect(config.serverHttpUrl).not.toContain('file:');
      expect(session[ORIGIN_KEY]).toBeUndefined();
    }
  });
});
