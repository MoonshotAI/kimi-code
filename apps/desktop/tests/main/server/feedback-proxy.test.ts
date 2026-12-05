/* oxlint-disable eslint/require-await, typescript/require-await, import/first, jest/no-conditional-in-test, vitest/require-mock-type-parameters -- ported upstream suite; the fork's frozen test rules differ. */
import { beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('electron', () => ({
  session: { defaultSession: { resolveProxy: vi.fn(async () => 'DIRECT') } },
}));

const proxyMocks = vi.hoisted(() => ({
  createPacProxyDispatcher: vi.fn((chain: readonly (string | undefined)[]) =>
    chain.some((entry) => entry !== undefined) ? { kind: 'pac-dispatcher', chain } : undefined,
  ),
}));

vi.mock('@moonshot-ai/agent-core-v2/_base/utils/proxy', () => ({
  createPacProxyDispatcher: proxyMocks.createPacProxyDispatcher,
}));

import {
  createDesktopFeedbackProxyResolver,
  proxyChainFromPacResult,
  proxyUrlFromPacResult,
} from '../../../src/main/server/feedback-proxy';

beforeEach(() => {
  proxyMocks.createPacProxyDispatcher.mockClear();
});

describe('proxyChainFromPacResult', () => {
  it('preserves the full PAC failover chain including DIRECT', () => {
    expect(proxyChainFromPacResult('PROXY 127.0.0.1:7890; PROXY proxy.example.test:8080; DIRECT')).toEqual([
      'http://127.0.0.1:7890',
      'http://proxy.example.test:8080',
      undefined,
    ]);
  });

  it('skips unsupported or malformed entries and deduplicates repeated candidates', () => {
    expect(
      proxyChainFromPacResult(
        'QUIC proxy.example.test:443; PROXY user:pass@127.0.0.1:7890; PROXY 127.0.0.1:7890; PROXY 127.0.0.1:7890; SOCKS5 127.0.0.1:1080; DIRECT; DIRECT',
      ),
    ).toEqual(['http://127.0.0.1:7890', 'socks5://127.0.0.1:1080', undefined]);
    expect(proxyChainFromPacResult('DIRECT')).toEqual([undefined]);
    expect(proxyChainFromPacResult('')).toEqual([]);
    expect(proxyChainFromPacResult('QUIC proxy.example.test:443; DIRECT')).toEqual([undefined]);
  });

  it('ignores DIRECT entries that carry arguments', () => {
    expect(proxyChainFromPacResult('DIRECT typo')).toEqual([]);
    expect(proxyChainFromPacResult('PROXY 127.0.0.1:7890; DIRECT typo')).toEqual(['http://127.0.0.1:7890']);
    expect(proxyChainFromPacResult('PROXY 127.0.0.1:7890; DIRECT typo; DIRECT')).toEqual([
      'http://127.0.0.1:7890',
      undefined,
    ]);
  });

  it('maps bare SOCKS and SOCKS4 to socks4 while reserving socks5 for SOCKS5', () => {
    expect(
      proxyChainFromPacResult('SOCKS 127.0.0.1:1080; socks4 127.0.0.1:1081; Socks5 127.0.0.1:1082; socks 127.0.0.1:1083; DIRECT'),
    ).toEqual([
      'socks4://127.0.0.1:1080',
      'socks4://127.0.0.1:1081',
      'socks5://127.0.0.1:1082',
      'socks4://127.0.0.1:1083',
      undefined,
    ]);
  });
});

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
    expect(proxyUrlFromPacResult('SOCKS 127.0.0.1:1080')).toBe('socks4://127.0.0.1:1080');
    expect(proxyUrlFromPacResult('SOCKS4 127.0.0.1:1080')).toBe('socks4://127.0.0.1:1080');
  });

  it('skips malformed or credentialed entries and falls back to the next candidate', () => {
    expect(proxyUrlFromPacResult('PROXY user:pass@127.0.0.1:7890; PROXY 127.0.0.1:7891')).toBe('http://127.0.0.1:7891');
    expect(proxyUrlFromPacResult('PROXY ; SOCKS5 127.0.0.1:1080')).toBe('socks5://127.0.0.1:1080');
    expect(proxyUrlFromPacResult('PROXY http://:bad; DIRECT')).toBeUndefined();
  });
});

describe('createDesktopFeedbackProxyResolver', () => {
  it('builds failover dispatchers from the full PAC chain and caches them per PAC result', async () => {
    const resolveProxy = vi.fn(async (url: string) =>
      url.includes('storage')
        ? 'PROXY 127.0.0.1:7890; SOCKS5 127.0.0.1:1080; DIRECT'
        : 'PROXY 127.0.0.1:7890; PROXY 127.0.0.1:7891; DIRECT',
    );
    const resolver = createDesktopFeedbackProxyResolver(resolveProxy);

    const apiDispatcher = await resolver('https://api.example.test/feedback');
    expect(apiDispatcher).toEqual({
      kind: 'pac-dispatcher',
      chain: ['http://127.0.0.1:7890', 'http://127.0.0.1:7891', undefined],
    });
    await expect(resolver('https://api.example.test/feedback/attachments')).resolves.toBe(apiDispatcher);

    const storageDispatcher = await resolver('https://storage.example.test/part');
    expect(storageDispatcher).toEqual({
      kind: 'pac-dispatcher',
      chain: ['http://127.0.0.1:7890', 'socks5://127.0.0.1:1080', undefined],
    });
    expect(proxyMocks.createPacProxyDispatcher).toHaveBeenCalledTimes(2);
  });

  it('resolves DIRECT-only PAC results to undefined', async () => {
    const direct = createDesktopFeedbackProxyResolver(vi.fn(async () => 'DIRECT'));
    await expect(direct('https://api.example.test/feedback')).resolves.toBeUndefined();
    expect(proxyMocks.createPacProxyDispatcher).toHaveBeenCalledTimes(1);

    const quicThenDirect = createDesktopFeedbackProxyResolver(vi.fn(async () => 'QUIC proxy.example.test:443; DIRECT'));
    await expect(quicThenDirect('https://api.example.test/feedback')).resolves.toBeUndefined();
    expect(proxyMocks.createPacProxyDispatcher).toHaveBeenCalledTimes(2);
  });

  it('fails closed without caching when a PAC result has no usable proxy or explicit DIRECT', async () => {
    const resolveProxy = vi.fn(async () => 'QUIC proxy.example.test:443');
    const resolver = createDesktopFeedbackProxyResolver(resolveProxy);

    for (const pac of [
      'QUIC proxy.example.test:443',
      'PROXY user:pass@127.0.0.1:7890; PROXY http://:bad',
      'PROXY ;',
      '',
    ]) {
      resolveProxy.mockResolvedValueOnce(pac);
      await expect(resolver('https://api.example.test/feedback')).rejects.toMatchObject({
        name: 'FeedbackProxyResolutionError',
        code: 'ERR_FEEDBACK_PROXY_RESOLUTION',
      });
    }
    expect(proxyMocks.createPacProxyDispatcher).not.toHaveBeenCalled();

    await expect(resolver('https://api.example.test/feedback')).rejects.toMatchObject({
      name: 'FeedbackProxyResolutionError',
      code: 'ERR_FEEDBACK_PROXY_RESOLUTION',
    });
    expect(resolveProxy).toHaveBeenCalledTimes(5);

    resolveProxy.mockResolvedValueOnce('SOCKS 127.0.0.1:1080; DIRECT');
    await expect(resolver('https://api.example.test/feedback')).resolves.toEqual({
      kind: 'pac-dispatcher',
      chain: ['socks4://127.0.0.1:1080', undefined],
    });
    expect(proxyMocks.createPacProxyDispatcher).toHaveBeenCalledTimes(1);
  });

  it('rejects DIRECT entries with arguments instead of treating them as an explicit direct fallback', async () => {
    const malformedOnly = createDesktopFeedbackProxyResolver(vi.fn(async () => 'DIRECT typo'));
    await expect(malformedOnly('https://api.example.test/feedback')).rejects.toMatchObject({
      name: 'FeedbackProxyResolutionError',
      code: 'ERR_FEEDBACK_PROXY_RESOLUTION',
    });

    const proxyThenMalformedDirect = createDesktopFeedbackProxyResolver(
      vi.fn(async () => 'PROXY 127.0.0.1:7890; DIRECT typo'),
    );
    await expect(proxyThenMalformedDirect('https://api.example.test/feedback')).resolves.toEqual({
      kind: 'pac-dispatcher',
      chain: ['http://127.0.0.1:7890'],
    });

    const malformedThenValidDirect = createDesktopFeedbackProxyResolver(
      vi.fn(async () => 'PROXY 127.0.0.1:7890; DIRECT typo; DIRECT'),
    );
    await expect(malformedThenValidDirect('https://api.example.test/feedback')).resolves.toEqual({
      kind: 'pac-dispatcher',
      chain: ['http://127.0.0.1:7890', undefined],
    });
  });

  it('fails closed when system proxy resolution rejects instead of falling back to direct', async () => {
    const cause = new Error('resolver unavailable');
    const failing = createDesktopFeedbackProxyResolver(vi.fn(async () => { throw cause; }));

    await expect(failing('https://api.example.test/feedback')).rejects.toMatchObject({
      name: 'FeedbackProxyResolutionError',
      code: 'ERR_FEEDBACK_PROXY_RESOLUTION',
      cause,
    });
    expect(proxyMocks.createPacProxyDispatcher).not.toHaveBeenCalled();
  });

  it('preserves timeout and abort rejections from the proxy resolver', async () => {
    const timeout = new DOMException('timed out', 'TimeoutError');
    const timedOut = createDesktopFeedbackProxyResolver(vi.fn(async () => { throw timeout; }));
    await expect(timedOut('https://api.example.test/feedback')).rejects.toBe(timeout);

    const aborted = new DOMException('aborted', 'AbortError');
    const cancelled = createDesktopFeedbackProxyResolver(vi.fn(async () => { throw aborted; }));
    await expect(cancelled('https://api.example.test/feedback')).rejects.toBe(aborted);
    expect(proxyMocks.createPacProxyDispatcher).not.toHaveBeenCalled();
  });
});
