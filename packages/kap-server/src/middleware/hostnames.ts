import net from 'node:net';

import type { FastifyReply, FastifyRequest } from 'fastify';

import { errEnvelope } from '../envelope';
import { ErrorCode } from '../protocol/error-codes';

export interface HostCheckOptions {
  readonly boundHost?: string;
  readonly extra?: readonly string[];
  readonly disable?: boolean;
}

export interface HostCheck {
  readonly onRequest: (req: FastifyRequest, reply: FastifyReply) => Promise<FastifyReply | void>;
  readonly isAllowed: (host: string | undefined) => boolean;
}

export function parseAllowedHosts(env: NodeJS.ProcessEnv = process.env): string[] {
  const raw = env['KIMI_CODE_ALLOWED_HOSTS'];
  if (raw === undefined) {
    return [];
  }
  return raw
    .split(',')
    .map((entry) => entry.trim())
    .filter((entry) => entry.length > 0);
}

export function isHostCheckDisabled(env: NodeJS.ProcessEnv = process.env): boolean {
  return env['KIMI_CODE_DISABLE_HOST_CHECK'] === '1';
}

export function stripPort(host: string): string {
  if (host.startsWith('[')) {
    const end = host.indexOf(']');
    return (end === -1 ? host : host.slice(0, end + 1)).toLowerCase();
  }
  const firstColon = host.indexOf(':');
  if (firstColon === -1) {
    return host.toLowerCase();
  }
  const lastColon = host.lastIndexOf(':');
  if (firstColon === lastColon) {
    const after = host.slice(lastColon + 1);
    if (after.length > 0 && /^\d+$/.test(after)) {
      return host.slice(0, lastColon).toLowerCase();
    }
  }
  return host.toLowerCase();
}

export function formatHostErrorMessage(host: string | undefined): string {
  const normalizedHost = host === undefined || host.length === 0 ? undefined : stripPort(host);
  const hostLabel = normalizedHost ?? '<missing>';
  const hostArg = normalizedHost ?? '<host>';
  return `Invalid Host header: ${hostLabel}; allow this host with KIMI_CODE_ALLOWED_HOSTS=${hostArg} or 'kimi web --allowed-host ${hostArg}'.`;
}

export function canonicalHostname(host: string): string {
  const stripped = stripPort(host);
  const unbracketed =
    stripped.startsWith('[') && stripped.endsWith(']') ? stripped.slice(1, -1) : stripped;
  return (unbracketed.endsWith('.') ? unbracketed.slice(0, -1) : unbracketed).toLowerCase();
}

export function isLinkLocalIPv6(address: string): boolean {
  const unscoped = address.split('%')[0] ?? address;
  if (net.isIP(unscoped) !== 6) {
    return false;
  }
  const first = Number.parseInt(unscoped.split(':')[0] ?? '', 16);
  return first >= 0xfe80 && first <= 0xfebf;
}

const MULTICAST_SUBNETS = new net.BlockList();
MULTICAST_SUBNETS.addSubnet('224.0.0.0', 4, 'ipv4');
MULTICAST_SUBNETS.addSubnet('ff00::', 8, 'ipv6');

const UNSPECIFIED_SUBNETS = new net.BlockList();
UNSPECIFIED_SUBNETS.addSubnet('0.0.0.0', 32, 'ipv4');
UNSPECIFIED_SUBNETS.addSubnet('::', 128, 'ipv6');

const LIMITED_BROADCAST_SUBNETS = new net.BlockList();
LIMITED_BROADCAST_SUBNETS.addSubnet('255.255.255.255', 32, 'ipv4');

function matchesSubnets(address: string, blockList: net.BlockList): boolean {
  const unscoped = address.split('%')[0] ?? address;
  const family = net.isIP(unscoped);
  if (family === 0) {
    return false;
  }
  return blockList.check(unscoped, family === 4 ? 'ipv4' : 'ipv6');
}

export function isMulticastIP(address: string): boolean {
  return matchesSubnets(address, MULTICAST_SUBNETS);
}

export function isUnspecifiedIP(address: string): boolean {
  return matchesSubnets(address, UNSPECIFIED_SUBNETS);
}

export function isLimitedBroadcastIP(address: string): boolean {
  return matchesSubnets(address, LIMITED_BROADCAST_SUBNETS);
}

function assertValidAllowedHostPort(rawEntry: string, rawPort: string): void {
  if (!/^\d+$/.test(rawPort)) {
    throw new Error(`Invalid allowed host "${rawEntry}": port must be numeric.`);
  }
  if (Number(rawPort) > 65535) {
    throw new Error(`Invalid allowed host "${rawEntry}": port must be between 0 and 65535.`);
  }
}

export function assertValidAllowedHost(rawEntry: string): void {
  if (/[\s@/\\?#]/.test(rawEntry)) {
    throw new Error(
      `Invalid allowed host "${rawEntry}": expected a hostname, IP, or .domain suffix without credentials, path, query, or fragment.`,
    );
  }
  if (rawEntry.includes('[') || rawEntry.includes(']')) {
    const bracketed = /^\[([^\]]*)\](?::(\d+))?$/.exec(rawEntry);
    const inner = bracketed?.[1];
    const port = bracketed?.[2];
    if (inner === undefined || (inner !== '' && net.isIP(inner) !== 6)) {
      throw new Error(
        `Invalid allowed host "${rawEntry}": brackets must contain an IPv6 address followed only by an optional numeric port.`,
      );
    }
    if (port !== undefined) {
      assertValidAllowedHostPort(rawEntry, port);
    }
  } else {
    const firstColon = rawEntry.indexOf(':');
    if (firstColon !== -1) {
      if (firstColon === rawEntry.lastIndexOf(':')) {
        assertValidAllowedHostPort(rawEntry, rawEntry.slice(firstColon + 1));
      } else if (net.isIP(rawEntry) !== 6) {
        throw new Error(`Invalid allowed host "${rawEntry}": invalid IPv6 address.`);
      }
    }
  }
  const canonical = canonicalHostname(rawEntry);
  if (canonical.endsWith('.')) {
    throw new Error(
      `Invalid allowed host "${rawEntry}": repeated trailing dots are not allowed (use at most one trailing dot).`,
    );
  }
  const name = canonical.startsWith('.') ? canonical.slice(1) : canonical;
  if (name === '') {
    throw new Error(`Invalid allowed host "${rawEntry}": hostname is empty.`);
  }
  if (net.isIP(name) === 6 && name.includes('%')) {
    throw new Error(
      `Invalid allowed host "${rawEntry}": scoped IPv6 addresses with a zone ID are not supported in browser URLs.`,
    );
  }
  if (isLinkLocalIPv6(name)) {
    throw new Error(
      `Invalid allowed host "${rawEntry}": link-local IPv6 addresses (fe80::/10) require a zone ID and are not supported in browser URLs.`,
    );
  }
  if (isMulticastIP(name)) {
    throw new Error(
      `Invalid allowed host "${rawEntry}": multicast addresses (224.0.0.0/4, ::ffff:224.0.0.0/100, or ff00::/8) cannot be used as HTTP server destinations.`,
    );
  }
  if (isLimitedBroadcastIP(name)) {
    throw new Error(
      `Invalid allowed host "${rawEntry}": limited-broadcast addresses (255.255.255.255 or ::ffff:255.255.255.255) cannot be used as HTTP server destinations.`,
    );
  }
  if (net.isIP(name) === 0) {
    if (name.includes('*')) {
      throw new Error(
        `Invalid allowed host "${rawEntry}": asterisk wildcards are not supported; use a leading dot (e.g. .example.com) to allow a domain and its subdomains.`,
      );
    }
    if (name.split('.').some((label) => label.length === 0)) {
      throw new Error(`Invalid allowed host "${rawEntry}": hostname labels must not be empty.`);
    }
    let parsedHost: string | undefined;
    try {
      parsedHost = new URL(`http://${name}`).hostname;
    } catch {
      parsedHost = undefined;
    }
    if (parsedHost !== name) {
      throw new Error(
        `Invalid allowed host "${rawEntry}": hostname must be a valid canonical URL hostname without URL-forbidden characters.`,
      );
    }
  }
}

export function isAllowedHost(host: string | undefined, opts: HostCheckOptions): boolean {
  if (opts.disable === true) {
    return true;
  }
  if (host === undefined || host.length === 0) {
    return false;
  }
  const h = canonicalHostname(host);

  if (h === 'localhost' || h === '127.0.0.1' || h === '::1') {
    return true;
  }
  if (h.endsWith('.localhost')) {
    return true;
  }
  if (net.isIP(h) !== 0) {
    return true;
  }
  if (opts.boundHost !== undefined && h === canonicalHostname(opts.boundHost)) {
    return true;
  }
  if (opts.extra !== undefined) {
    for (const rawEntry of opts.extra) {
      const entry = canonicalHostname(rawEntry);
      if (entry.startsWith('.')) {
        const base = entry.slice(1);
        if (h === base || h.endsWith(entry)) {
          return true;
        }
      } else if (h === entry) {
        return true;
      }
    }
  }
  return false;
}

export function createHostCheck(opts: HostCheckOptions): HostCheck {
  for (const entry of opts.extra ?? []) {
    assertValidAllowedHost(entry);
  }
  const isAllowed = (host: string | undefined): boolean => isAllowedHost(host, opts);
  const onRequest = async (
    req: FastifyRequest,
    reply: FastifyReply,
  ): Promise<FastifyReply | void> => {
    if (!isAllowed(req.headers.host)) {
      return reply.code(403).send(errEnvelope(ErrorCode.HOST_NOT_ALLOWED, formatHostErrorMessage(req.headers.host), req.id));
    }
  };
  return { onRequest, isAllowed };
}
