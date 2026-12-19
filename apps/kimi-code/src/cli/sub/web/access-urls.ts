import {
  canonicalHostname,
  isLimitedBroadcastIP,
  isLinkLocalIPv6,
  isMulticastIP,
  isUnspecifiedIP,
} from '@moonshot-ai/kap-server';

import { formatHostForUrl, listNetworkAddresses, type NetworkAddress } from './networks';

export function buildOpenableUrl(bareOrigin: string, token: string | undefined): string {
  const base = bareOrigin.endsWith('/') ? bareOrigin.slice(0, -1) : bareOrigin;
  return token === undefined ? `${base}/` : `${base}/#token=${token}`;
}

export function withDebugModeLock(url: string): string {
  const parsed = new URL(url);
  parsed.searchParams.set('kimi_debug', '1');
  return parsed.toString();
}

export function splitTokenFragment(fullUrl: string): [string, string] {
  const marker = '#token=';
  const idx = fullUrl.indexOf(marker);
  return idx < 0 ? [fullUrl, ''] : [fullUrl.slice(0, idx), fullUrl.slice(idx)];
}

export interface AccessUrlLine {
  label: string;
  url: string;
}

function isWildcard(host: string): boolean {
  return host === '' || isUnspecifiedIP(host);
}

export function browserOpenOrigin(origin: string): string {
  const separator = origin.lastIndexOf(':');
  const host = origin.slice(origin.indexOf('://') + 3, separator);
  if (!isWildcard(host)) return origin;
  return `http://localhost${origin.slice(separator)}`;
}

export function isLoopbackHost(host: string): boolean {
  return host === 'localhost' || host === '127.0.0.1' || host === '::1';
}

function hostOrigin(host: string, port: number): string {
  const family = host.includes(':') ? 'IPv6' : 'IPv4';
  return `http://${formatHostForUrl(host, family)}:${port}`;
}

function canonicalizeHost(host: string): string {
  const normalized = canonicalHostname(host);
  if (!normalized.includes(':')) return normalized;
  try {
    return new URL(`http://[${normalized}]`).hostname.slice(1, -1);
  } catch {
    return normalized;
  }
}

function allowedHostOrigin(host: string, port: number): string | undefined {
  const formatted = formatHostForUrl(host, host.includes(':') ? 'IPv6' : 'IPv4');
  const origin = `http://${formatted}:${port}`;
  try {
    const parsed = new URL(origin);
    if (
      parsed.username !== '' ||
      parsed.password !== '' ||
      parsed.hostname !== formatted ||
      parsed.port !== (port === 80 ? '' : String(port)) ||
      parsed.pathname !== '/' ||
      parsed.search !== '' ||
      parsed.hash !== ''
    ) {
      return undefined;
    }
    return origin;
  } catch {
    return undefined;
  }
}

export function allowedHostUrls(
  host: string,
  port: number,
  allowedHosts: readonly string[] | undefined,
  networkAddresses?: NetworkAddress[],
  token?: string,
): string[] {
  if (allowedHosts === undefined || allowedHosts.length === 0) return [];
  const seen = new Set<string>();
  let hasLoopback = false;
  const mark = (value: string): void => {
    if (isLoopbackHost(value)) hasLoopback = true;
    seen.add(value);
  };
  if (isWildcard(host)) {
    mark('localhost');
    for (const addr of networkAddresses ?? listNetworkAddresses()) {
      mark(canonicalizeHost(addr.address));
    }
  } else {
    mark(canonicalizeHost(host));
  }

  const urls: string[] = [];
  for (const entry of allowedHosts) {
    if (entry.startsWith('.')) continue;
    const canonical = canonicalizeHost(entry);
    if (
      canonical === '' ||
      canonical.endsWith('.') ||
      canonical.includes('*') ||
      canonical.split('.').some((label) => label.length === 0) ||
      isWildcard(canonical) ||
      isLinkLocalIPv6(canonical) ||
      isMulticastIP(canonical) ||
      isLimitedBroadcastIP(canonical)
    ) {
      continue;
    }
    if (isLoopbackHost(canonical) ? hasLoopback : seen.has(canonical)) continue;
    const origin = allowedHostOrigin(canonical, port);
    if (origin === undefined) continue;
    mark(canonical);
    urls.push(buildOpenableUrl(origin, token));
  }
  return urls;
}

export function accessUrlLines(
  host: string,
  port: number,
  token: string | undefined,
  networkAddresses?: NetworkAddress[],
  allowedHosts?: readonly string[],
): AccessUrlLine[] {
  const lines: AccessUrlLine[] = [];
  let addrs = networkAddresses;
  if (isWildcard(host)) {
    lines.push({ label: 'Local:    ', url: buildOpenableUrl(`http://localhost:${port}`, token) });
    addrs ??= listNetworkAddresses();
    for (const addr of addrs) {
      lines.push({
        label: 'Network:  ',
        url: buildOpenableUrl(`http://${formatHostForUrl(addr.address, addr.family)}:${port}`, token),
      });
    }
  } else if (isLoopbackHost(host)) {
    lines.push({ label: 'Local:    ', url: buildOpenableUrl(hostOrigin(host, port), token) });
  } else {
    lines.push({ label: 'URL:      ', url: buildOpenableUrl(hostOrigin(host, port), token) });
  }
  for (const url of allowedHostUrls(host, port, allowedHosts, addrs, token)) {
    lines.push({ label: 'Allowed:  ', url });
  }
  return lines;
}
