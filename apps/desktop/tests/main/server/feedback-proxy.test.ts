import { describe, expect, it, vi } from 'vitest';

vi.mock('electron', () => ({
  session: { defaultSession: { resolveProxy: vi.fn(async () => 'DIRECT') } },
}));

import { createDesktopFeedbackProxyResolver, proxyUrlFromPacResult } from '../../../src/main/server/feedback-proxy';

describe('proxyUrlFromPacResult', () => {
  it('returns undefined for direct or empty PAC results', () => {
    expect(proxyUrlFromPacResult('DIRECT')).toBeUndefined();
    expect(proxyUrlFromPacResult('')).toBeUndefined();
    expect(proxyUrlFromPacResult('QUIC proxy.example.test:443; DIRECT')).toBeUndefined();
  });

  it('parses HTTP, HTTPS, and SOCKS proxies in priority order', () => {
    expect(proxyUrlFromPacResult('PROXY 127.0.0.1:7890; DIRECT')).toBe('http://127.0.0.1:7890');
    expect(proxyUrlFromPacResult('HTTPS proxy.example.test:8443; PROXY 127.0.0.1:7890')).toBe('https://proxy.example.test:8443');
    expect(proxyUrlFromPacResult('SOCKS5 127.0.0.1:1080; DIRECT')).toBe('socks5://127.0.0.1:1080');
    expect(proxyUrlFromPacResult('SOCKS 127.0.0.1:1080')).toBe('socks5://127.0.0.1:1080');
    expect(proxyUrlFromPacResult('SOCKS4 127.0.0.1:1080')).toBe('socks4://127.0.0.1:1080');
  });

  it('skips malformed or credentialed entries and falls back to the next candidate', () => {
    expect(proxyUrlFromPacResult('PROXY user:pass@127.0.0.1:7890; PROXY 127.0.0.1:7891')).toBe('http://127.0.0.1:7891');
    expect(proxyUrlFromPacResult('PROXY ; SOCKS5 127.0.0.1:1080')).toBe('socks5://127.0.0.1:1080');
    expect(proxyUrlFromPacResult('PROXY http://:bad; DIRECT')).toBeUndefined();
  });
});

describe('createDesktopFeedbackProxyResolver', () => {
  it('resolves proxy URLs through the provided Electron resolver and falls back to direct on failure', async () => {
    const resolveProxy = vi.fn(async (url: string) => url.includes('storage') ? 'SOCKS5 127.0.0.1:1080' : 'DIRECT');
    const resolver = createDesktopFeedbackProxyResolver(resolveProxy);

    await expect(resolver('https://storage.example.test/part')).resolves.toBe('socks5://127.0.0.1:1080');
    await expect(resolver('https://api.example.test/feedback')).resolves.toBeUndefined();

    const failing = createDesktopFeedbackProxyResolver(vi.fn(async () => { throw new Error('resolver unavailable'); }));
    await expect(failing('https://api.example.test/feedback')).resolves.toBeUndefined();
  });
});
