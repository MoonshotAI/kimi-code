import { homedir } from 'node:os';
import { join } from 'node:path';

export function resolveKimiCodeHome(): string {
  const envHome = process.env['KIMI_CODE_HOME'];
  if (envHome !== undefined && envHome.length > 0) {
    return envHome;
  }
  return join(homedir(), '.kimi-code');
}

export function resolvePort(): number {
  const raw = process.env['PORT'];
  if (raw === undefined || raw.length === 0) return 3001;
  const trimmed = raw.trim();
  if (!/^\d+$/.test(trimmed)) {
    throw new Error(`PORT must be a decimal integer between 1 and 65535, got "${raw}"`);
  }
  const n = Number(trimmed);
  if (n < 1 || n > 65535) {
    throw new Error(`PORT must be a decimal integer between 1 and 65535, got "${raw}"`);
  }
  return n;
}

export function resolveHost(): string {
  const raw = process.env['VIS_HOST'] ?? process.env['HOST'];
  const host = raw?.trim();
  return host !== undefined && host.length > 0 ? host : '127.0.0.1';
}

const LOOPBACK_NAMES = new Set(['localhost', '::1', '0:0:0:0:0:0:0:1']);
const IPV4_LITERAL = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/;

/** True only for a real loopback literal. A hostname that merely starts with
 *  `127.` (`127.0.0.1.example.com`) can resolve anywhere, so it must not pass
 *  as loopback and switch the auth requirement off — the Host-header check in
 *  `app.ts` applies the same rule. */
export function isLoopbackHost(host: string): boolean {
  const normalized = host.trim().toLowerCase().replaceAll('[', '').replaceAll(']', '');
  if (LOOPBACK_NAMES.has(normalized)) return true;
  const octets = IPV4_LITERAL.exec(normalized);
  if (octets === null) return false;
  return Number(octets[1]) === 127 && octets.slice(2).every((part) => Number(part) <= 255);
}

export function hostForUrl(host: string): string {
  if (host.includes(':') && !host.startsWith('[')) return `[${host}]`;
  return host;
}

export function resolveVisAuthToken(host: string = resolveHost()): string | undefined {
  const raw = process.env['VIS_AUTH_TOKEN'];
  const token = raw?.trim();
  if (token !== undefined && token.length > 0) return token;
  if (!isLoopbackHost(host)) {
    throw new Error(
      `VIS_AUTH_TOKEN is required when binding vis-server outside loopback (host=${host})`,
    );
  }
  return undefined;
}

export const KIMI_CODE_HOME: string = resolveKimiCodeHome();
