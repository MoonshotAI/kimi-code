import { TestkitError } from '#/errors';
import { kimiCliCommand, kimiCliEnv, kimiServiceStubs } from '#/fixtures/cli';
import type { TestHome } from '#/fixtures/home';
import type { FetchStub } from '#/fixtures/network';
import { TestProcess, type NodeCommand, type ProcessExit } from '#/fixtures/process';
import { childProcessTree, processSubtrees, startedNoEarlier, stopLeftoverProcesses, type ProcessEntry } from '#/fixtures/process-tree';
import { TIMEOUTS } from '#/fixtures/timeouts';
import { KapClient } from '#/kap/client';
import type { KapFrame } from '#/kap/frames';

export interface StartKapProcessOptions {
  readonly home: TestHome;
  readonly command?: NodeCommand;
  readonly env?: Readonly<Record<string, string | undefined>>;
  readonly fetchStubs?: readonly FetchStub[];
  readonly onFrame?: (frame: KapFrame) => void;
}

export interface CloseKapProcessOptions {
  readonly keepsRunning?: readonly number[];
  readonly signal?: 'SIGINT' | 'SIGTERM' | 'SIGHUP';
}

export type KapStopMode = 'close' | 'crash';

const LEFTOVER_AFTER_KILL_MS = 1_000;

interface ReadyLine {
  readonly origin: string;
  readonly token: string;
}

interface Running {
  child: TestProcess;
  ready: ReadyLine;
  stopping: Promise<void> | undefined;
}

export class KapProcess extends KapClient {
  private readonly running: Running;
  private readonly options: StartKapProcessOptions;

  private constructor(running: Running, options: StartKapProcessOptions) {
    super({ origin: () => running.ready.origin, token: () => running.ready.token }, { workspace: options.home.workspace, onFrame: options.onFrame });
    this.running = running;
    this.options = options;
  }

  static async start(options: StartKapProcessOptions): Promise<KapProcess> {
    const { child, ready } = await launch(options, '0');
    return new KapProcess({ child, ready, stopping: undefined }, options);
  }

  get pid(): number {
    return this.running.child.pid;
  }

  describe(): string {
    return this.running.child.describe();
  }

  close(options: CloseKapProcessOptions = {}): Promise<void> {
    this.running.stopping ??= this.stop('close', options);
    return this.running.stopping;
  }

  crash(): Promise<void> {
    this.running.stopping ??= this.stop('crash');
    return this.running.stopping;
  }

  async restart(mode: KapStopMode = 'close'): Promise<void> {
    if (this.running.stopping !== undefined) throw new TestkitError('The KAP server was already stopped; start a new KapProcess instead of restarting this one');
    const previous = this.running.ready;
    await (mode === 'crash' ? this.crash() : this.close());
    const { child, ready } = await launch(this.options, new URL(previous.origin).port);
    if (ready.origin !== previous.origin) {
      await child.forceKill();
      throw new TestkitError(`The restarted KAP server listens on ${ready.origin} instead of ${previous.origin}`);
    }
    Object.assign(this.running, { child, ready, stopping: undefined });
  }

  private async stop(mode: KapStopMode, { keepsRunning = [], signal }: CloseKapProcessOptions = {}): Promise<void> {
    const child = this.running.child;
    const exitedEarly = child.exited;
    const exclude = keepsRunning.some((pid) => Number.isSafeInteger(pid) && pid > 0)
      ? (table: readonly ProcessEntry[]): readonly ProcessEntry[] => processesToStop(table, child.pid, keepsRunning)
      : undefined;
    let started: readonly ProcessEntry[] = [];
    try {
      if (mode === 'close' && !exitedEarly) {
        started = processesToStop(await childProcessTree(child.pid), child.pid, keepsRunning);
      }
      const exit = mode === 'crash' ? await child.forceKill() : await this.shutdown(child, signal);
      await this.closeSockets();
      const blocked = await child.networkViolations();
      if (blocked.length > 0) throw new TestkitError(`The KAP server tried to reach non-loopback addresses: ${blocked.join(', ')}`);
      const expected = mode === 'crash' ? killedByTest(exit) : exit.code === 0;
      if (exitedEarly || !expected) throw new TestkitError(`The KAP server ended unexpectedly while the test asked it to ${mode}`);
      const left = await stopLeftoverProcesses(started, { exclude });
      if (left !== undefined) throw new TestkitError(`The KAP server exited but left processes it had started still running: ${left}`);
    } catch (cause) {
      await child.forceKill();
      await this.closeSockets();
      const left = await stopLeftoverProcesses(started, { timeoutMs: LEFTOVER_AFTER_KILL_MS, exclude }).catch((error: unknown) => `they could not be listed (${String(error)})`);
      const running = left === undefined ? '' : `\nProcesses it had started were still running after it was killed: ${left}`;
      throw new TestkitError(`Could not ${mode} the KAP server\n${child.describe()}${running}`, { cause });
    }
  }

  private async shutdown(child: TestProcess, signal: CloseKapProcessOptions['signal']): Promise<ProcessExit> {
    await this.closeSockets();
    if (signal === undefined) await this.rest.request('/api/v1/shutdown', { method: 'POST', body: {}, signal: AbortSignal.timeout(TIMEOUTS.wait) });
    else process.kill(child.pid, signal);
    let timedOut = false;
    const timer = setTimeout(() => {
      timedOut = true;
      void child.forceKill();
    }, TIMEOUTS.server);
    try {
      const exit = await child.closed;
      if (timedOut) throw new TestkitError(`The KAP server did not exit within ${TIMEOUTS.server} ms after ${signal ?? 'the shutdown request'}`);
      return exit;
    } finally {
      clearTimeout(timer);
    }
  }
}

async function launch(options: StartKapProcessOptions, port: string): Promise<{ child: TestProcess; ready: ReadyLine }> {
  const child = TestProcess.start({
    label: 'KAP server',
    command: options.command ?? kimiCliCommand(),
    args: ['web', '--port', port, '--json'],
    cwd: options.home.workspace,
    env: kimiCliEnv(options.home, options.env),
    logDir: options.home.root,
    fetchStubs: [...kimiServiceStubs(), ...(options.fetchStubs ?? [])],
  });
  try {
    const line = await child.waitForLine((text) => text.trimStart().startsWith('{'), { description: 'the KAP ready line' });
    return { child, ready: readyLineOf(line) };
  } catch (cause) {
    await child.forceKill();
    throw new TestkitError(`The KAP server failed to start\n${child.describe()}`, { cause });
  }
}

const WINDOWS_CONSOLE_HOST_EXECUTABLE = /^(?:\\\?\?\\)?[a-z]:\\windows\\system32\\conhost\.exe$/i;
const WINDOWS_CONSOLE_HOST_COMMAND = /^(?:"(?:(?:\\\?\?\\)?[a-z]:\\windows\\system32\\)?conhost\.exe"|(?:(?:\\\?\?\\)?[a-z]:\\windows\\system32\\)?conhost\.exe)(?:\s|$)/i;

export function processesToStop(
  tree: readonly ProcessEntry[],
  server: number | undefined,
  keepsRunning: readonly number[],
  platform: NodeJS.Platform = process.platform,
): readonly ProcessEntry[] {
  const keptIds = keepsRunning.filter((pid) => Number.isSafeInteger(pid) && pid > 0);
  if (keptIds.length === 0) return tree;
  const keptRoots = tree.filter((entry) => keptIds.includes(entry.pid) || (entry.group !== undefined && keptIds.includes(entry.group)));
  const kept = new Set<ProcessEntry>(processSubtrees(keptRoots, tree, platform));
  if (platform === 'win32') {
    const consoleOwners = windowsConsoleOwners(tree, server, keptRoots, platform);
    for (const entry of tree) {
      if (consoleOwners.has(entry.parent) && isWindowsConsoleHost(entry)) kept.add(entry);
    }
  }
  return tree.filter((entry) => !kept.has(entry));
}

function windowsConsoleOwners(
  tree: readonly ProcessEntry[],
  server: number | undefined,
  keptRoots: readonly ProcessEntry[],
  platform: NodeJS.Platform,
): ReadonlySet<number> {
  const byPid = new Map<number, ProcessEntry[]>();
  for (const entry of tree) {
    const entries = byPid.get(entry.pid);
    if (entries === undefined) byPid.set(entry.pid, [entry]);
    else entries.push(entry);
  }
  const owners = new Set<number>();
  if (server !== undefined) owners.add(server);
  for (const root of keptRoots) {
    let current: ProcessEntry | undefined = root;
    const visited = new Set<ProcessEntry>();
    while (current !== undefined && !visited.has(current)) {
      visited.add(current);
      owners.add(current.pid);
      if (current.pid === server || current.parent <= 0) break;
      const candidates = byPid.get(current.parent);
      if (candidates === undefined) {
        owners.add(current.parent);
        break;
      }
      const parent = candidates.find((candidate) => startedNoEarlier(current!, candidate, platform));
      if (parent === undefined) break;
      owners.add(parent.pid);
      if (parent.pid === server) break;
      current = parent;
    }
  }
  return owners;
}

function isWindowsConsoleHost(entry: ProcessEntry): boolean {
  if (entry.executable !== undefined && entry.executable !== '') {
    return WINDOWS_CONSOLE_HOST_EXECUTABLE.test(entry.executable);
  }
  return WINDOWS_CONSOLE_HOST_COMMAND.test(entry.command.trimStart());
}

function killedByTest(exit: ProcessExit): boolean {
  return process.platform === 'win32' ? exit.code === 1 : exit.signal === 'SIGKILL';
}

function readyLineOf(line: string): ReadyLine {
  const ready = JSON.parse(line) as { readonly origin?: unknown; readonly ws_url?: unknown; readonly token?: unknown };
  if (typeof ready.origin !== 'string' || typeof ready.token !== 'string' || ready.token === '') throw new TestkitError(`Invalid KAP ready line: ${line}`);
  const origin = new URL(ready.origin);
  if (origin.protocol !== 'http:' || origin.hostname !== '127.0.0.1' || ready.ws_url !== `ws://${origin.host}/api/v1/ws`) {
    throw new TestkitError(`The KAP ready line does not describe a loopback server: ${line}`);
  }
  return { origin: origin.origin, token: ready.token };
}
