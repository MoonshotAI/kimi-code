import { randomUUID } from 'node:crypto';
import { existsSync } from 'node:fs';
import { readFile, rm, writeFile } from 'node:fs/promises';

import { listProcesses, processTree, stopProcesses, TIMEOUTS, until, WaitTimeoutError, type ProcessEntry } from '@moonshot-ai/testkit/fixtures';

export interface HeldExit {
  readonly pid: number | null;
  readonly started: string | null;
  readonly releasedAfterExitMs: number | null;
  readonly verifiedAfterExitMs: number | null;
  readonly exitCode: number | null;
}

interface HeldResult {
  readonly evidence: HeldExit;
  readonly problems: readonly string[];
}

class IdentityError extends Error {}

function sameProcess(a: ProcessEntry, b: ProcessEntry): boolean {
  return a.pid === b.pid && a.started === b.started;
}

function identifiable(entry: ProcessEntry): boolean {
  return Number.isSafeInteger(entry.pid) && entry.pid > 0 && entry.pid !== process.pid &&
    /^([1-9]\d*|[A-Z][a-z]{2} [A-Z][a-z]{2} \d{1,2} \d\d:\d\d:\d\d \d{4})$/.test(entry.started);
}

export class HeldCommand {
  readonly marker = 'held-' + randomUUID();
  private root?: ProcessEntry;
  private tracked: readonly ProcessEntry[] = [];
  private readonly owned = new Map<number, ProcessEntry>();
  private result?: Promise<HeldResult>;

  constructor(
    private readonly path: string,
    private readonly list = listProcesses,
    private readonly stop = stopProcesses,
  ) {}

  async create(): Promise<void> {
    await writeFile(this.path, this.marker + '\n', { flag: 'wx' });
  }

  private marked(entry: ProcessEntry): boolean {
    const command = entry.command.trimEnd();
    return command.endsWith(' ' + this.marker) || command.endsWith(' "' + this.marker + '"');
  }

  capture(table: readonly ProcessEntry[]): void {
    const matches = table.filter(entry => this.marked(entry));
    if (matches.length !== 1 || !identifiable(matches[0]!)) {
      throw new Error('Could not establish a unique background command PID and start time before shutdown.');
    }
    const tree = processTree(matches[0]!.pid, table);
    if (!tree.every(identifiable)) throw new Error('A background process has no usable identity.');
    this.root = matches[0]!;
    this.tracked = tree;
    for (const entry of tree) this.owned.set(entry.pid, entry);
  }

  releaseOnExit(exited: Promise<number>, timeoutMs: number = TIMEOUTS.wait): Promise<HeldResult> {
    return exited.then(at => this.result ??= this.finish(at, timeoutMs));
  }

  collect(timeoutMs: number): Promise<HeldResult> {
    return this.result ??= this.finish(undefined, timeoutMs);
  }

  private confirmed(entry: ProcessEntry): boolean {
    const original = this.owned.get(entry.pid);
    if (!original || !sameProcess(original, entry)) return false;
    return entry.pid === this.root?.pid
      ? this.marked(entry)
      : entry.command === original.command && entry.executable === original.executable;
  }

  private survivors(table: readonly ProcessEntry[]): readonly ProcessEntry[] {
    if (!table.some(entry => entry.pid === process.pid)) throw new IdentityError('Incomplete process listing.');
    const alive = new Map<number, ProcessEntry>();
    for (const entry of table) {
      if (this.marked(entry) && !sameProcess(entry, this.root!)) throw new IdentityError('The background command identity changed.');
      const known = this.tracked.find(previous => previous.pid === entry.pid);
      if (known === undefined) continue;
      if (!identifiable(entry)) throw new IdentityError('Missing start time.');
      if (!sameProcess(known, entry)) continue;
      for (const child of processTree(entry.pid, table)) {
        if (!identifiable(child)) throw new IdentityError('Missing descendant identity.');
        const parent = alive.get(child.parent);
        if (parent && this.confirmed(parent) && !this.owned.has(child.pid)) {
          this.owned.set(child.pid, child);
        }
        alive.set(child.pid, child);
      }
    }
    this.tracked = [...alive.values()];
    return this.tracked;
  }

  private async cleanup(problems: string[]): Promise<void> {
    try {
      const alive = this.survivors(await this.list());
      const confirmed = alive.filter(entry => this.confirmed(entry));
      if (confirmed.length !== alive.length) problems.push('Cannot safely stop every surviving background process.');
      if (confirmed.length) await this.stop(confirmed, entry => 'pid ' + entry.pid);
    } catch {
      problems.push('Could not safely stop the surviving background processes.');
    }
  }

  private async finish(exitedAt: number | undefined, timeoutMs: number): Promise<HeldResult> {
    const start = exitedAt ?? performance.now();
    const elapsed = () => Math.round(performance.now() - start);
    const problems: string[] = [];
    const evidence: { -readonly [K in keyof HeldExit]: HeldExit[K] } = {
      pid: this.root?.pid ?? null, started: this.root?.started ?? null,
      releasedAfterExitMs: null, verifiedAfterExitMs: null, exitCode: null,
    };
    if (exitedAt === undefined) problems.push('The Desktop process exit was not observed before releasing the command.');
    if (existsSync(this.path + '.exit')) problems.push('The background command reported an exit before release.');
    try {
      if (await readFile(this.path, 'utf8') !== this.marker + '\n') problems.push('The background hold changed before shutdown.');
    } catch {
      problems.push('The background hold was missing or unreadable before shutdown.');
    }
    try {
      await rm(this.path, { force: true });
      evidence.releasedAfterExitMs = elapsed();
    } catch {
      problems.push('Could not release the background command.');
    }
    if (this.root === undefined) {
      problems.push('The background command had no verified identity before shutdown.');
      return { evidence, problems };
    }
    try {
      const observation = await until('the held command and its descendants to exit', async () => {
        try {
          const table = await this.list(Math.max(1, timeoutMs - elapsed()));
          return this.survivors(table).length === 0 ? 'gone' : undefined;
        } catch (error) {
          return error instanceof IdentityError ? error.message : 'Process sampling failed.';
        }
      }, { timeoutMs: Math.max(0, timeoutMs - elapsed()), intervalMs: process.platform === 'win32' ? 1_000 : 200 });
      if (observation !== 'gone') {
        problems.push('Could not verify background process identities after exit. ' + observation);
        await this.cleanup(problems);
        return { evidence, problems };
      }
    } catch (error) {
      if (error instanceof WaitTimeoutError) {
        problems.push('The background command left live processes after release. PIDs ' + this.tracked.map(entry => entry.pid).join(', '));
      } else {
        problems.push('Background process verification failed.');
      }
      await this.cleanup(problems);
      return { evidence, problems };
    }
    try {
      const receipt = await readFile(this.path + '.exit', 'utf8');
      const [marker, code] = receipt.trim().split(' ');
      if (marker !== this.marker || !code || !/^\d+$/.test(code) || receipt !== marker + ' ' + code + '\n') {
        problems.push('The background exit receipt did not match the held command.');
      } else {
        evidence.exitCode = Number(code);
        if (evidence.exitCode !== 0) problems.push('The background command exited with code ' + code + '.');
        await rm(this.path + '.exit');
        evidence.verifiedAfterExitMs = elapsed();
      }
    } catch {
      problems.push('The background exit receipt was missing or could not be cleaned up.');
    }
    return { evidence, problems };
  }
}
