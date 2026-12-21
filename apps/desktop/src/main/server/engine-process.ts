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

export function engineExecArgv(execArgv: readonly string[], packaged: boolean): string[] {
  if (packaged) return [];
  const forwarded: string[] = [];
  for (let index = 0; index < execArgv.length; index += 1) {
    const arg = execArgv[index]!;
    const next = execArgv[index + 1];
    if ((arg === '-r' || arg === '--require') && next !== undefined) {
      forwarded.push(arg, next);
      index += 1;
    } else if (arg.startsWith('--require=')) {
      forwarded.push(arg);
    }
  }
  return forwarded;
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
  readonly deps: MainBridgeDeps;
}

export async function startUtilityEngine(options: UtilityEngineOptions): Promise<EngineHost> {
  const child = utilityProcess.fork(engineEntryPath(), [], {
    serviceName: ENGINE_SERVICE_NAME,
    stdio: 'pipe',
    env: { ...process.env },
    execArgv: engineExecArgv(process.execArgv, options.info.packaged),
  });
  forwardLines(child.stdout, (line) => log.info(line));
  forwardLines(child.stderr, (line) => log.warn(line));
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
      parentPid: process.pid,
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
