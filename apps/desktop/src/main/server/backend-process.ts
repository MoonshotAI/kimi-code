import { spawn, type ChildProcess } from 'node:child_process';
import { existsSync } from 'node:fs';
import { join } from 'node:path';

import { app } from 'electron';

import { log } from '../diagnostics/log';
import { setDesktopTrackImpl } from '../diagnostics/track';
import { desktopServerSecret } from './server-auth';

const READY_TIMEOUT_MS = 60_000;
const EXIT_TIMEOUT_MS = 5_000;

export interface DesktopBackendProcessOptions {
  readonly webAssetsDir?: string;
  readonly extraCorsOrigins?: readonly string[];
  readonly debugEndpoints?: boolean;
  readonly browserHost?: { readonly url: string; readonly token: string };
  readonly telemetry?: {
    readonly deviceId: string;
    readonly theme: 'dark' | 'light';
    readonly launchId: string;
    readonly releaseChannel: string;
    readonly locale?: string;
    readonly firstLaunch?: boolean;
  };
}

export interface DesktopBackendProcessHandle {
  readonly origin: string;
  readonly port: number;
  readonly shutdownTelemetry: () => Promise<void>;
  readonly close: () => Promise<void>;
}

interface ReadyMessage {
  readonly type: 'ready';
  readonly origin: string;
  readonly port: number;
  readonly telemetry?: { readonly url: string; readonly token: string };
  readonly browserTestEndpoint?: { readonly url: string };
}

export function parseBackendReady(line: string): ReadyMessage | null {
  let value: unknown;
  try {
    value = JSON.parse(line);
  } catch {
    return null;
  }
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return null;
  const fields = value as Record<string, unknown>;
  if (fields['type'] !== 'ready') return null;
  const origin = fields['origin'];
  const port = fields['port'];
  if (typeof origin !== 'string' || typeof port !== 'number' || !Number.isInteger(port) || port <= 0) return null;
  const browserEndpointValue = fields['browserTestEndpoint'];
  const browserTestEndpoint = typeof browserEndpointValue === 'object' && browserEndpointValue !== null
    && typeof (browserEndpointValue as Record<string, unknown>)['url'] === 'string'
    ? { url: (browserEndpointValue as Record<string, string>)['url']! }
    : undefined;
  const telemetry = fields['telemetry'];
  if (
    typeof telemetry === 'object' && telemetry !== null
    && typeof (telemetry as Record<string, unknown>)['url'] === 'string'
    && typeof (telemetry as Record<string, unknown>)['token'] === 'string'
  ) {
    return {
      type: 'ready', origin, port,
      telemetry: {
        url: (telemetry as Record<string, string>)['url']!,
        token: (telemetry as Record<string, string>)['token']!,
      },
      ...(browserTestEndpoint === undefined ? {} : { browserTestEndpoint }),
    };
  }
  return { type: 'ready', origin, port, ...(browserTestEndpoint === undefined ? {} : { browserTestEndpoint }) };
}

function backendExecutable(): { command: string; args: string[]; cwd: string } {
  if (app.isPackaged) {
    const name = process.platform === 'win32' ? 'kimi-desktop-backend.exe' : 'kimi-desktop-backend';
    const command = join(process.resourcesPath, 'backend', name);
    if (!existsSync(command)) throw new Error(`Bun backend executable missing at ${command}`);
    return { command, args: [], cwd: process.resourcesPath };
  }
  const entry = join(app.getAppPath(), 'src', 'backend', 'entry.ts');
  if (!existsSync(entry)) throw new Error(`Bun backend entry missing at ${entry}`);
  return {
    command: process.env['KIMI_BUN_BINARY'] ?? 'bun',
    args: [entry],
    cwd: app.getAppPath(),
  };
}

export async function startDesktopBackendProcess(
  options: DesktopBackendProcessOptions = {},
): Promise<DesktopBackendProcessHandle> {
  const executable = backendExecutable();
  const token = desktopServerSecret();
  const child: ChildProcess = spawn(executable.command, executable.args, {
    cwd: executable.cwd,
    env: {
      ...process.env,
      KIMI_DESKTOP_TOKEN: token,
      KIMI_DESKTOP_VERSION: app.getVersion(),
      KIMI_DESKTOP_DEBUG_ENDPOINTS: options.debugEndpoints === true ? '1' : '0',
      KIMI_DESKTOP_SEARCH_WORKER: app.isPackaged
        ? join(process.resourcesPath, 'backend', 'search-worker.mjs')
        : join(app.getAppPath(), 'out', 'search-worker.mjs'),
      ...(options.webAssetsDir === undefined ? {} : { KIMI_DESKTOP_WEB_ASSETS: options.webAssetsDir }),
      ...(options.extraCorsOrigins === undefined || options.extraCorsOrigins.length === 0
        ? {}
        : { KIMI_DESKTOP_CORS_ORIGINS: options.extraCorsOrigins.join(',') }),
      ...(options.browserHost === undefined
        ? {}
        : {
            KIMI_DESKTOP_BROWSER_HOST_URL: options.browserHost.url,
            KIMI_DESKTOP_BROWSER_HOST_TOKEN: options.browserHost.token,
          }),
      ...(options.telemetry === undefined
        ? {}
        : {
            KIMI_DESKTOP_DEVICE_ID: options.telemetry.deviceId,
            KIMI_DESKTOP_THEME: options.telemetry.theme,
            KIMI_DESKTOP_LAUNCH_ID: options.telemetry.launchId,
            KIMI_DESKTOP_RELEASE_CHANNEL: options.telemetry.releaseChannel,
            ...(options.telemetry.locale === undefined ? {} : { KIMI_DESKTOP_LOCALE: options.telemetry.locale }),
            KIMI_DESKTOP_FIRST_LAUNCH: options.telemetry.firstLaunch === true ? '1' : '0',
          }),
    },
    stdio: ['ignore', 'pipe', 'pipe'],
    windowsHide: true,
  });

  let closed = false;
  let exited = false;
  const exitPromise = new Promise<void>((resolve) => {
    child.once('exit', () => {
      exited = true;
      resolve();
    });
  });

  const waitOrTimeout = (timeoutMs: number): Promise<void> =>
    new Promise<void>((resolve) => {
      const timer = setTimeout(resolve, timeoutMs);
      timer.unref?.();
      void exitPromise.then(() => {
        clearTimeout(timer);
        resolve();
      });
    });

  const stopChild = async (): Promise<void> => {
    if (exited || child.pid === undefined) return;
    try {
      child.kill('SIGTERM');
    } catch (error) {
      log.warn(`[kimi-desktop-backend] SIGTERM failed: ${String(error)}`);
    }
    await waitOrTimeout(EXIT_TIMEOUT_MS);
    if (exited) return;
    try {
      child.kill('SIGKILL');
    } catch (error) {
      log.warn(`[kimi-desktop-backend] SIGKILL failed: ${String(error)}`);
    }
    await waitOrTimeout(EXIT_TIMEOUT_MS);
  };

  child.stderr?.setEncoding('utf8');
  child.stderr?.on('data', (chunk: string) => {
    for (const line of chunk.split(/\r?\n/)) {
      if (line.trim() !== '') log.warn(`[kimi-desktop-backend] ${line}`);
    }
  });

  const ready = await new Promise<ReadyMessage>((resolve, reject) => {
    let buffer = '';
    let settled = false;
    const timer = setTimeout(() => {
      fail(new Error(`Bun backend did not report ready within ${READY_TIMEOUT_MS}ms`));
    }, READY_TIMEOUT_MS);
    const cleanup = (): void => {
      clearTimeout(timer);
      child.stdout?.removeListener('data', onData);
      child.removeListener('exit', onExit);
      child.removeListener('error', onError);
    };
    const fail = (error: Error): void => {
      if (settled) return;
      settled = true;
      cleanup();
      void stopChild().then(
        () => reject(error),
        () => reject(error),
      );
    };
    const onData = (chunk: string): void => {
      buffer += chunk;
      let newline = buffer.indexOf('\n');
      while (newline !== -1) {
        const line = buffer.slice(0, newline).trim();
        buffer = buffer.slice(newline + 1);
        if (line !== '') {
          const message = parseBackendReady(line);
          if (message !== null) {
            if (settled) return;
            settled = true;
            cleanup();
            resolve(message);
            return;
          }
          log.info(`[kimi-desktop-backend] ${line}`);
        }
        newline = buffer.indexOf('\n');
      }
    };
    const onExit = (code: number | null, signal: NodeJS.Signals | null): void => {
      fail(new Error(`Bun backend exited before ready (code=${String(code)}, signal=${String(signal)})`));
    };
    const onError = (error: Error): void => {
      fail(error);
    };
    child.stdout?.setEncoding('utf8');
    child.stdout?.on('data', onData);
    child.once('exit', onExit);
    child.once('error', onError);
  });

  const close = async (): Promise<void> => {
    if (closed) return;
    closed = true;
    if (!exited) {
      child.kill('SIGTERM');
      await waitOrTimeout(EXIT_TIMEOUT_MS);
      if (!exited) {
        child.kill('SIGKILL');
        await exitPromise;
      }
    }
    setDesktopTrackImpl(null);
  };

  if (ready.telemetry !== undefined) {
    const target = `${ready.telemetry.url}/track`;
    const token = ready.telemetry.token;
    setDesktopTrackImpl((event, properties) => {
      void fetch(target, {
        method: 'POST',
        headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({ event, properties }),
      }).catch(() => {});
    });
  }
  console.log(`[kimi-desktop] embedded server listening on ${ready.origin}`);
  if (ready.browserTestEndpoint !== undefined) console.log(`[kimi-desktop] Browser test endpoint listening on ${ready.browserTestEndpoint.url}`);
  log.info(`[kimi-desktop-backend] listening on ${ready.origin}`);
  return {
    origin: ready.origin,
    port: ready.port,
    shutdownTelemetry: close,
    close,
  };
}
