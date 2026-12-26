import { win32 } from 'node:path';

import { FileOwnerError, listProcesses, processTree, stopProcesses, TIMEOUTS, until, WaitTimeoutError, windowsFileOwners, type ProcessEntry, type TestHome } from '@moonshot-ai/testkit/fixtures';

import type { DesktopShutdown } from './desktop-shutdown';

export const WINDOWS_CLEANUP = 'windows-desktop-cleanup';
export const DESKTOP_LAUNCHED = '[launch] version=';

export function sinceLastLaunch(log: string): string {
  return log.slice(log.lastIndexOf(DESKTOP_LAUNCHED));
}

export function selectedWindowsBash(log: string): string | undefined {
  return sinceLastLaunch(log).split(/\r?\n/).findLast((line) => line.includes('Windows Bash selected '));
}

type Phase = 'running' | 'before-stop' | 'after-stop' | 'before-close' | 'after-exit' | 'before-kill' | 'after-kill' | 'remove';
type Identity = Pick<ProcessEntry, 'pid' | 'started'>;

interface Shell extends Identity {
  readonly parent: number;
  readonly image: string;
  readonly runtime: string;
  readonly source: 'tree' | 'earlier' | 'path';
}

interface Sample {
  readonly launch: number;
  readonly phase: Phase;
  readonly timeMs: number;
  readonly step?: number;
  readonly shells: readonly Shell[];
  readonly unavailable?: boolean;
}

interface FileLock {
  readonly code: string;
  readonly diagnostic?: string;
  readonly image: string;
  readonly runtime?: string;
  readonly timeMs: number;
  readonly status: 'queried' | 'unavailable' | 'timeout' | 'outside-home';
  readonly owners: readonly (Identity & { readonly observed: boolean })[];
}

export interface IdleShells {
  readonly launch: number;
  readonly pids: readonly number[];
}

export interface DesktopCleanup {
  readonly samples: readonly Sample[];
  readonly home: 'retained' | 'removed' | 'failed';
  readonly firstFailure?: FileLock;
  readonly idleShells?: readonly IdleShells[];
  readonly pending: readonly number[];
}

function sameProcess(a: Identity, b: Identity): boolean {
  return a.pid === b.pid && /^[1-9]\d*$/.test(a.started) && /^[1-9]\d*$/.test(b.started)
    && BigInt(a.started) / 10n === BigInt(b.started) / 10n;
}

function relative(root: string, path: string): string | undefined {
  if (!win32.isAbsolute(path)) return undefined;
  const part = win32.relative(root, path.replace(/^\\\\\?\\/, ''));
  if (!part || part === '..' || part.startsWith('..\\') || win32.isAbsolute(part)) return undefined;
  return part.replaceAll('\\', '/');
}

export const IDLE_SHELLS_LEFT = 'idle bash left after quit';
const MAX_IDLE_SHELLS = 2;
const IDLE_CHECKS = 5;
const CONSOLE_HOST = /^[a-z]:\\windows\\system32\\conhost\.exe$/i;

const RUNTIME = /^user-data\/windows-bash\/([a-f0-9]{64})\/usr\/bin\/(bash|sh|sleep|tee)\.exe$/i;

export class WindowsDesktop {
  private readonly start = performance.now();
  private readonly samples: Sample[] = [];
  private readonly known: Identity[] = [];
  private removal: DesktopCleanup['home'] = 'retained';
  private firstFailure: FileLock | undefined;
  readonly idleShells: IdleShells[] = [];

  constructor(
    private readonly root: string,
    private readonly lookup = windowsFileOwners,
    private readonly list = () => listProcesses(4_000),
    private readonly stop: (entries: readonly ProcessEntry[]) => Promise<void> = stopProcesses,
    private readonly intervalMs = 1_000,
  ) {}

  listing(launch: number, phase: Phase, step?: number) {
    return (table: readonly ProcessEntry[], tree: readonly ProcessEntry[]): void => {
      const shells: Shell[] = [];
      for (const entry of table) {
        if (!entry.executable) continue;
        const match = RUNTIME.exec(relative(this.root, entry.executable) ?? '');
        if (!match) continue;
        const { pid, parent, started } = entry;
        const owned = tree.some(member => sameProcess(member, entry));
        const earlier = this.known.some(member => sameProcess(member, entry));
        if (owned && !earlier) this.known.push({ pid, started });
        shells.push({
          pid, parent, started, runtime: match[1]!.toLowerCase(), image: match[2]!.toLowerCase() + '.exe',
          source: owned ? 'tree' : earlier ? 'earlier' : 'path',
        });
      }
      this.samples.push({ launch, phase, timeMs: this.elapsed(), ...(step === undefined ? {} : { step }), shells });
    };
  }

  observeExit(launch: number, phase: 'after-exit' | 'after-kill', allowIdleShells = false) {
    return {
      onListing: this.listing(launch, phase),
      ...(allowIdleShells ? { settle: (left: readonly ProcessEntry[]) => this.settleIdleShells(left, launch) } : {}),
      describe: (entry: ProcessEntry) => `pid ${entry.pid} (parent ${entry.parent}, started ${entry.started})`,
    };
  }

  async leftAfterExit(launch: number, timeoutMs: number = TIMEOUTS.wait): Promise<string | undefined> {
    const last = this.samples.findLast(sample => sample.launch === launch && sample.phase === 'after-exit');
    if (!last?.shells.length) return undefined;
    let left: readonly ProcessEntry[] = [];
    try {
      await until(
        'the commands of the bundled shell to exit',
        async () => {
          const table = await this.list();
          this.listing(launch, 'after-exit')(table, []);
          left = this.bundled(table);
          return left.length === 0;
        },
        { timeoutMs, intervalMs: 1_000 },
      );
      return undefined;
    } catch (error) {
      if (!(error instanceof WaitTimeoutError) || error.cause !== undefined) throw error;
    }
    if (await this.settleIdleShells(left, launch)) return undefined;
    const listed = left.map(entry => `- pid ${entry.pid} (parent ${entry.parent}): ${win32.basename(entry.executable ?? '')}`).join('\n');
    try {
      await this.stop(left);
      return `${left.length} process(es); the test stopped them:\n${listed}`;
    } catch (error) {
      return `${left.length} process(es):\n${listed}\n${error instanceof Error ? error.message : String(error)}`;
    }
  }

  private bundled(table: readonly ProcessEntry[]): readonly ProcessEntry[] {
    return table.filter(entry => entry.executable !== undefined && RUNTIME.test(relative(this.root, entry.executable) ?? ''));
  }

  private async exitOnTheirOwn(entries: readonly ProcessEntry[]): Promise<boolean> {
    let looks = 0;
    const seen = await until('the programs held by the idle shells to exit', async () => {
      const table = entries.length === 0 ? [] : await this.list();
      if (!table.some(entry => entries.some(waited => sameProcess(waited, entry)))) return 'gone';
      looks += 1;
      return looks > IDLE_CHECKS && 'running';
    }, { timeoutMs: TIMEOUTS.server, intervalMs: this.intervalMs });
    return seen === 'gone';
  }

  private async settleIdleShells(left: readonly ProcessEntry[], launch: number): Promise<boolean> {
    const shells = this.bundled(await this.list());
    if (shells.length === 0 || shells.length > MAX_IDLE_SHELLS || shells.some(entry => win32.basename(entry.executable!).toLowerCase() !== 'bash.exe')) return false;
    const heldByShells = left.filter(entry => !shells.some(shell => sameProcess(shell, entry)));
    if (!heldByShells.every(entry => CONSOLE_HOST.test(entry.executable ?? ''))) return false;
    let looks = 0;
    const seen = await until('the shells left behind to work, or to stay idle', async () => {
      const table = await this.list();
      this.listing(launch, 'after-exit')(table, []);
      const others = table.filter(entry => !shells.some(shell => sameProcess(shell, entry)));
      const children = others.some(entry => shells.some(shell => entry.parent === shell.pid && BigInt(entry.started) >= BigInt(shell.started)));
      const idle = this.bundled(table).every(entry => shells.some(shell => sameProcess(shell, entry) && shell.activity !== undefined && shell.activity === entry.activity));
      if (children || !idle) return 'working';
      looks += 1;
      return looks > IDLE_CHECKS && 'idle';
    }, { timeoutMs: TIMEOUTS.server, intervalMs: this.intervalMs });
    if (seen === 'working') return false;
    await this.stop(shells);
    if (!(await this.exitOnTheirOwn(heldByShells))) return false;
    this.idleShells.push({ launch, pids: shells.map(entry => entry.pid) });
    return true;
  }

  async sample(launch: number, phase: Phase, pid?: number, step?: number): Promise<void> {
    const capture = this.listing(launch, phase, step);
    try {
      const table = await this.list();
      const direct = pid !== undefined && table.some(entry => entry.pid === pid && entry.parent === process.pid);
      capture(table, direct ? processTree(pid, table) : []);
    } catch {
      this.samples.push({ launch, phase, timeMs: this.elapsed(), shells: [], unavailable: true });
    }
  }

  private elapsed(): number {
    return Math.round(performance.now() - this.start);
  }

  private async inspect(error: NodeJS.ErrnoException, launch: number): Promise<void> {
    const path = error.path;
    const file = path && relative(this.root, path);
    const match = file && RUNTIME.exec(file);
    const issue = {
      code: error.code && /^E[A-Z0-9]{1,24}$/.test(error.code) ? error.code : 'unknown',
      image: match ? match[2]!.toLowerCase() + '.exe' : 'other',
      ...(match ? { runtime: match[1]!.toLowerCase() } : {}),
      timeMs: this.elapsed(),
    };
    if (!path || !file) {
      this.firstFailure = { ...issue, status: 'outside-home', owners: [] };
      return;
    }
    const snapshot = this.sample(launch, 'remove');
    try {
      const owners = await this.lookup(path);
      await snapshot;
      this.firstFailure = {
        ...issue, status: 'queried',
        owners: owners.map(({ pid, started }) => ({
          pid, started,
          observed: this.samples.some(sample => sample.shells.some(shell => sameProcess(shell, { pid, started }))),
        })),
      };
    } catch (error) {
      const timedOut = error instanceof FileOwnerError && error.timedOut;
      this.firstFailure = {
        ...issue, status: timedOut ? 'timeout' : 'unavailable', owners: [],
        ...(error instanceof FileOwnerError ? { diagnostic: error.message } : {}),
      };
    } finally {
      await snapshot;
    }
  }

  async remove(home: Pick<TestHome, 'remove'>, launch: number): Promise<void> {
    let inspection: Promise<void> | undefined;
    this.removal = 'failed';
    try {
      await home.remove(error => { inspection ??= this.inspect(error, launch); });
      this.removal = 'removed';
    } finally {
      await inspection;
    }
  }

  async finish(cleanup: () => Promise<void>, shutdowns: readonly DesktopShutdown[], publish: (report: DesktopCleanup) => Promise<void>): Promise<void> {
    try {
      await cleanup();
    } catch (error) {
      try {
        await publish(this.report(shutdowns));
      } catch {
        console.warn('[Desktop] Could not attach cleanup evidence. Preserving the original failure.');
      }
      throw error;
    }
    const report = this.report(shutdowns);
    await publish(report);
    if (report.pending.length && report.home === 'removed') throw new Error(`Playwright close still pending after pipe release on Desktop launch ${report.pending.join(', ')}.`);
  }

  report(shutdowns: readonly DesktopShutdown[]): DesktopCleanup {
    return {
      samples: this.samples, home: this.removal,
      ...(this.firstFailure ? { firstFailure: this.firstFailure } : {}),
      ...(this.idleShells.length ? { idleShells: this.idleShells } : {}),
      pending: shutdowns.filter(s => s.context === 'pending').map(s => s.launch),
    };
  }
}
