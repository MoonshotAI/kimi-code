import { createInterface } from 'node:readline';
import { fileURLToPath } from 'node:url';

import { app, utilityProcess, type UtilityProcess } from 'electron';

import type { EngineHost } from '../../engine/engine-host';
import type { EngineHostInfo } from '../../engine/host';
import type { EngineAddress } from '../../engine/host-bridge';
import type { RpcPort } from '../../engine/rpc';
import { log } from '../diagnostics/log';
import { createRemoteEngineHost, serveMainBridge, type MainBridgeDeps } from './engine-bridge';

export const ENGINE_SERVICE_NAME = 'kimi-engine';
export const ENGINE_START_TIMEOUT_MS = 60_000;

export function engineEntryPath(): string {
  return fileURLToPath(new URL('./engine.cjs', import.meta.url));
}

export function enginePreloads(argv: readonly string[], packaged: boolean): string[] {
  if (packaged) return [];
  const preloads: string[] = [];
  for (let index = 1; index < argv.length; index += 1) {
    const arg = argv[index]!;
    const next = argv[index + 1];
    if ((arg === '-r' || arg === '--require') && next !== undefined) {
      preloads.push(next);
      index += 1;
    } else if (arg.startsWith('--require=')) {
      preloads.push(arg.slice('--require='.length));
    }
  }
  return preloads;
}

export function utilityProcessPort(child: UtilityProcess): RpcPort {
  return {
    postMessage: (message) => child.postMessage(message),
    onMessage: (listener) => {
      child.on('message', listener);
      return () => { child.off('message', listener); };
    },
    onClose: (listener) => {
      child.on('exit', listener);
      return () => { child.off('exit', listener); };
    },
    close: () => {},
  };
}

function forwardLines(stream: NodeJS.ReadableStream | null, write: (line: string) => void): void {
  if (stream === null) return;
  createInterface({ input: stream, crlfDelay: Infinity }).on('line', (line) => {
    if (line.trim() !== '') write(`[engine] ${line}`);
  });
}

function startedWithin<T>(promise: Promise<T>, timeoutMs: number): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  return Promise.race([
    promise,
    new Promise<never>((_, reject) => {
      timer = setTimeout(() => reject(new Error(`timed out after ${timeoutMs} ms`)), timeoutMs);
    }),
  ]).finally(() => clearTimeout(timer));
}

export interface UtilityEngineOptions {
  readonly info: EngineHostInfo;
  readonly authSecret: string;
  readonly webAssetsDir?: string;
  readonly corsOrigins: readonly string[];
  readonly port: number;
  readonly deps: MainBridgeDeps;
}

export async function startUtilityEngine(options: UtilityEngineOptions): Promise<EngineHost> {
  const child = utilityProcess.fork(engineEntryPath(), [], {
    serviceName: ENGINE_SERVICE_NAME,
    stdio: ['ignore', 'inherit', 'pipe'],
    env: { ...process.env },
  });
  child.stderr?.pipe(process.stderr, { end: false });
  forwardLines(child.stderr, (line) => log.warn(line));
  child.on('error', (type, location) => {
    log.error(`[kimi-desktop] engine process error: type=${type} location=${location}`);
  });
  const exited = new Promise<number>((resolve) => child.once('exit', resolve));
  const onGone = (_event: Electron.Event, details: Electron.Details): void => {
    if (details.type !== 'Utility' || details.name !== ENGINE_SERVICE_NAME) return;
    log.error(`[kimi-desktop] engine process gone: reason=${details.reason} exitCode=${details.exitCode}`);
  };
  app.on('child-process-gone', onGone);
  void exited.then(() => app.off('child-process-gone', onGone));

  const bridge = serveMainBridge(utilityProcessPort(child), options.deps);
  const startedAt = Date.now();
  let address: EngineAddress;
  try {
    address = await startedWithin(bridge.engine.request('start', [{
      info: options.info,
      authSecret: options.authSecret,
      webAssetsDir: options.webAssetsDir,
      corsOrigins: options.corsOrigins,
      browserControlEnabled: options.deps.browser.control.enabled(),
      port: options.port,
      parentPid: process.pid,
      preloads: enginePreloads(process.argv, options.info.packaged),
    }]), ENGINE_START_TIMEOUT_MS);
  } catch (error) {
    child.kill();
    bridge.dispose();
    throw new Error(`The engine process did not start: ${error instanceof Error ? error.message : String(error)}`, { cause: error });
  }
  log.info(`[kimi-desktop] engine process ${String(child.pid)} ready in ${Date.now() - startedAt} ms`);

  const remote = createRemoteEngineHost(bridge, address);
  return {
    ...remote,
    killTrackedProcessesSync: () => {
      child.kill();
      remote.killTrackedProcessesSync();
    },
    close: async () => {
      try {
        await remote.close();
      } finally {
        child.kill();
        await exited;
        bridge.dispose();
      }
    },
  };
}
