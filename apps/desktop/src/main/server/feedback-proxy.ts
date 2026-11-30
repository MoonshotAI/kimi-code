import { session } from 'electron';

export function proxyUrlFromPacResult(pac: string): string | undefined {
  for (const rawEntry of pac.split(';')) {
    const entry = rawEntry.trim();
    if (entry === '') continue;
    const match = /^(DIRECT|PROXY|HTTPS|SOCKS5?|SOCKS4|QUIC)(?:\s+(.+))?$/i.exec(entry);
    if (match === null) continue;
    const kind = match[1]!.toUpperCase();
    if (kind === 'DIRECT') return undefined;
    const authority = match[2]?.trim();
    if (authority === undefined || authority === '' || kind === 'QUIC' || /[/?#\s]/.test(authority)) continue;
    const scheme = kind === 'PROXY' ? 'http' : kind === 'HTTPS' ? 'https' : kind === 'SOCKS4' ? 'socks4' : 'socks5';
    const candidate = `${scheme}://${authority}`;
    try {
      const parsed = new URL(candidate);
      if (parsed.hostname === '' || parsed.username !== '' || parsed.password !== '') continue;
      return candidate;
    } catch {
      continue;
    }
  }
  return undefined;
}

export function createDesktopFeedbackProxyResolver(
  resolveProxy: (url: string) => Promise<string> = (url) => session.defaultSession.resolveProxy(url),
): (url: string) => Promise<string | undefined> {
  return async (url: string) => {
    try {
      return proxyUrlFromPacResult(await resolveProxy(url));
    } catch {
      return undefined;
    }
  };
}
