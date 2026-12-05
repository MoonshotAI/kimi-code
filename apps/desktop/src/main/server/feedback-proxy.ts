import { session } from 'electron';
import { createPacProxyDispatcher } from '@moonshot-ai/agent-core-v2/_base/utils/proxy';

const MAX_CACHED_PAC_DISPATCHERS = 16;

export class FeedbackProxyResolutionError extends Error {
  readonly code = 'ERR_FEEDBACK_PROXY_RESOLUTION';

  constructor(options?: ErrorOptions) {
    super('System proxy resolution failed; refusing to connect directly.', options);
    this.name = 'FeedbackProxyResolutionError';
  }
}

export function proxyChainFromPacResult(pac: string): readonly (string | undefined)[] {
  const chain: (string | undefined)[] = [];
  for (const rawEntry of pac.split(';')) {
    const entry = rawEntry.trim();
    if (entry === '') continue;
    const match = /^(DIRECT|PROXY|HTTPS|SOCKS5?|SOCKS4|QUIC)(?:\s+(.+))?$/i.exec(entry);
    if (match === null) continue;
    const kind = match[1]?.toUpperCase();
    if (kind === undefined) continue;
    if (kind === 'DIRECT') {
      if (match[2] === undefined && !chain.includes(undefined)) chain.push(undefined);
      continue;
    }
    const authority = match[2]?.trim();
    if (authority === undefined || authority === '' || kind === 'QUIC' || /[/?#\s]/.test(authority)) continue;
    const scheme = kind === 'PROXY' ? 'http' : kind === 'HTTPS' ? 'https' : kind === 'SOCKS5' ? 'socks5' : 'socks4';
    const candidate = `${scheme}://${authority}`;
    try {
      const parsed = new URL(candidate);
      if (parsed.hostname === '' || parsed.username !== '' || parsed.password !== '') continue;
      if (!chain.includes(candidate)) chain.push(candidate);
    } catch {
      continue;
    }
  }
  return chain;
}

export function proxyUrlFromPacResult(pac: string): string | undefined {
  return proxyChainFromPacResult(pac)[0];
}

export function createDesktopFeedbackProxyResolver(
  resolveProxy: (url: string) => Promise<string> = (url) => session.defaultSession.resolveProxy(url),
): (url: string) => Promise<ReturnType<typeof createPacProxyDispatcher>> {
  const dispatchers = new Map<string, ReturnType<typeof createPacProxyDispatcher>>();
  return async (url: string) => {
    let pac: string;
    try {
      pac = await resolveProxy(url);
    } catch (error) {
      if (error instanceof Error && (error.name === 'AbortError' || error.name === 'TimeoutError')) {
        throw error;
      }
      throw new FeedbackProxyResolutionError({ cause: error });
    }
    if (!dispatchers.has(pac)) {
      const chain = proxyChainFromPacResult(pac);
      if (chain.length === 0) {
        throw new FeedbackProxyResolutionError();
      }
      if (dispatchers.size >= MAX_CACHED_PAC_DISPATCHERS) dispatchers.clear();
      dispatchers.set(pac, createPacProxyDispatcher(chain));
    }
    return dispatchers.get(pac);
  };
}
