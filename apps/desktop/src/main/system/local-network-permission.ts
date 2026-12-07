import { randomBytes } from 'node:crypto';
import { createSocket } from 'node:dgram';
import { createRequire } from 'node:module';
import { join } from 'node:path';
import { app } from 'electron';
import { log } from '../diagnostics/log';

export type LocalNetworkProbeStatus = 'granted' | 'denied' | 'not-determined' | 'unknown';

export interface LocalNetworkNativeModule {
  probe: (host: string, port: number, timeoutMs: number) => Promise<LocalNetworkProbeStatus>;
}

export const LOCAL_NETWORK_PROBE_PORT = 9;
export const LOCAL_NETWORK_PROBE_TIMEOUT_MS = 2_500;

let nativeModule: LocalNetworkNativeModule | null | undefined;

function nativeDirectory(): string {
  return app.isPackaged
    ? join(process.resourcesPath, 'local-network')
    : join(app.getAppPath(), 'native', 'local-network', 'dist');
}

function loadNativeModule(): LocalNetworkNativeModule | null {
  if (nativeModule !== undefined) return nativeModule;
  try {
    const loaded = createRequire(import.meta.url)(join(nativeDirectory(), 'local-network-probe.node')) as Partial<LocalNetworkNativeModule>;
    nativeModule = typeof loaded.probe === 'function' ? (loaded as LocalNetworkNativeModule) : null;
  } catch (error) {
    log.warn(`[permissions] local network native module unavailable: ${error instanceof Error ? error.message : String(error)}`);
    nativeModule = null;
  }
  return nativeModule;
}

export function randomLinkLocalIpv6Address(bytes: Buffer = randomBytes(8)): string {
  if (bytes.length < 8) throw new Error('randomLinkLocalIpv6Address requires at least 8 bytes');
  const groups: string[] = ['fe80:'];
  for (let index = 0; index < 8; index += 2) {
    groups.push(bytes.readUInt16BE(index).toString(16));
  }
  return groups.join(':');
}

export function triggerLocalNetworkPermissionPrompt(address = randomLinkLocalIpv6Address()): Promise<void> {
  if (process.platform !== 'darwin') return Promise.resolve();
  return new Promise((resolve) => {
    let settled = false;
    const socket = createSocket('udp6');
    const finish = (): void => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      socket.removeListener('error', finish);
      try {
        socket.close();
      } catch {}
      resolve();
    };
    const timer = setTimeout(finish, 1_000);
    timer.unref();
    socket.once('error', finish);
    try {
      socket.connect(LOCAL_NETWORK_PROBE_PORT, address, finish);
    } catch {
      finish();
    }
  });
}

export async function probeLocalNetworkPermission(
  timeoutMs = LOCAL_NETWORK_PROBE_TIMEOUT_MS,
  address = randomLinkLocalIpv6Address(),
): Promise<LocalNetworkProbeStatus> {
  if (process.platform !== 'darwin') return 'unknown';
  const native = loadNativeModule();
  if (native === null) return 'unknown';
  try {
    const result = await native.probe(address, LOCAL_NETWORK_PROBE_PORT, timeoutMs);
    if (result === 'granted' || result === 'denied' || result === 'not-determined') return result;
    return 'unknown';
  } catch (error) {
    log.warn(`[permissions] local network probe failed: ${error instanceof Error ? error.message : String(error)}`);
    return 'unknown';
  }
}
