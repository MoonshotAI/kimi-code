import { readdir, readFile } from 'node:fs/promises';

import type { IDisposable } from '#/_base/di/lifecycle';
import { waitForProcess } from '#/features/worktree/app/worktreeProcess';
import type { IHostProcessService } from '#/os/interface/hostProcess';

const SAMPLE_MS = 500;
const TERM_GRACE_MS = 2_000;
const POLL_MS = 100;
const MAX_ROUNDS = 5;
const LIST_TIMEOUT_MS = 10_000;
const DARWIN_LINE = /^\s*(\d+)\s+(\d+)\s+(\w{3}\s+\w{3}\s+\d+\s+[\d:]+\s+\d{4})\s+(.*)$/;

interface RunningProcess {
  readonly pid: number;
  readonly parent: number;
  readonly startedAt: string;
  readonly marked: boolean;
}

export class ScriptProcesses {
  private readonly known = new Map<number, string>();
  private sampling: Promise<readonly RunningProcess[]> | undefined;

  constructor(
    private readonly processes: IHostProcessService,
    private readonly rootPid: number,
    private readonly marker: string,
  ) {}

  watch(): IDisposable {
    const timer = setInterval(() => void this.sample(), SAMPLE_MS);
    void this.sample();
    return { dispose: () => clearInterval(timer) };
  }

  async stopRest(): Promise<void> {
    await this.sampling;
    for (let round = 0; round < MAX_ROUNDS; round++) {
      const rest = await this.running();
      if (rest.length === 0) return;
      for (const pid of rest) signal(pid, round === 0 ? 'SIGTERM' : 'SIGKILL');
      const deadline = Date.now() + TERM_GRACE_MS;
      while (Date.now() < deadline && rest.some((pid) => signal(pid, 0))) {
        await new Promise((resolve) => setTimeout(resolve, POLL_MS));
      }
    }
  }

  private async running(): Promise<readonly number[]> {
    const present = await this.sample();
    return present.filter(({ pid, startedAt }) => this.known.get(pid) === startedAt).map(({ pid }) => pid);
  }

  private sample(): Promise<readonly RunningProcess[]> {
    this.sampling ??= this.readProcesses().finally(() => {
      this.sampling = undefined;
    });
    return this.sampling;
  }

  private async readProcesses(): Promise<readonly RunningProcess[]> {
    const present = await this.list().catch(() => []);
    const starts = new Map(present.map(({ pid, startedAt }) => [pid, startedAt]));
    const isKnown = (pid: number): boolean => this.known.has(pid) && this.known.get(pid) === starts.get(pid);
    let size: number;
    do {
      size = this.known.size;
      for (const { pid, parent, startedAt, marked } of present) {
        if (pid === process.pid) continue;
        if (marked || pid === this.rootPid || isKnown(parent)) this.known.set(pid, startedAt);
      }
    } while (this.known.size > size);
    return present;
  }

  private async list(): Promise<readonly RunningProcess[]> {
    if (process.platform === 'linux') return this.listFromProc();
    if (process.platform !== 'darwin') return [];
    const args = ['-Eww', '-axo', 'pid=,ppid=,lstart=,command='];
    const proc = await this.processes.spawn('/bin/ps', args, { env: { LC_ALL: 'C' } });
    try {
      const { stdout } = await waitForProcess(proc, { cwd: '/', timeoutMs: LIST_TIMEOUT_MS });
      return stdout.split('\n').flatMap((line) => {
        const [, pid, parent, startedAt, command] = DARWIN_LINE.exec(line) ?? [];
        if (pid === undefined || parent === undefined || startedAt === undefined) return [];
        const marked = command?.includes(this.marker) === true;
        return [{ pid: Number(pid), parent: Number(parent), startedAt, marked }];
      });
    } finally {
      void proc.dispose();
    }
  }

  private async listFromProc(): Promise<readonly RunningProcess[]> {
    const found: RunningProcess[] = [];
    for (const name of await readdir('/proc')) {
      if (!/^\d+$/.test(name)) continue;
      const stat = await readFile(`/proc/${name}/stat`, 'utf8').catch(() => undefined);
      if (stat === undefined) continue;
      const fields = stat.slice(stat.lastIndexOf(')') + 2).split(' ');
      if (fields[0] === 'Z') continue;
      const environment = await readFile(`/proc/${name}/environ`, 'utf8').catch(() => '');
      const marked = environment.split('\0').includes(this.marker);
      found.push({ pid: Number(name), parent: Number(fields[1]), startedAt: fields[19] ?? '', marked });
    }
    return found;
  }
}

function signal(pid: number, name: NodeJS.Signals | 0): boolean {
  try {
    process.kill(pid, name);
    return true;
  } catch {
    return false;
  }
}
