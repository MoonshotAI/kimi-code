import { execFile } from 'node:child_process';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { promisify } from 'node:util';

import type { ProcessEntry } from '#/fixtures/process-tree';

const run = promisify(execFile);
const source = join(import.meta.dirname, 'windows-file-owners.cs');
type Stage = 'compile' | 'query' | 'parse';

export class FileOwnerError extends Error {
  readonly timedOut: boolean;

  constructor(stage: Stage, reason: string) {
    super(`${stage}/${/^(?:(?:start|register|list):\d+|CS\d+|E[A-Z0-9]+|timeout|invalid|\d+)$/.test(reason) ? reason : 'unknown'}`);
    this.timedOut = reason === 'timeout';
  }
}

function diagnostic(stage: Stage, cause: unknown): FileOwnerError {
  const error = cause as { killed?: boolean; stdout?: string; code?: unknown };
  const output = error.stdout?.trim() ?? '';
  const reason = stage === 'compile' ? /\bCS\d+\b/.exec(output)?.[0] : /^(?:start|register|list):\d+$/.exec(output)?.[0];
  return new FileOwnerError(stage, error.killed ? 'timeout' : reason ?? String(error.code));
}

export async function windowsFileOwners(path: string): Promise<readonly Pick<ProcessEntry, 'pid' | 'started'>[]> {
  if (process.platform !== 'win32') throw new Error('Windows Restart Manager requires Windows.');
  const dir = await mkdtemp(join(tmpdir(), 'testkit-owner-'));
  const executable = join(dir, 'owners.exe');
  const compiler = join(process.env['SystemRoot'] ?? String.raw`C:\Windows`, 'Microsoft.NET', 'Framework64', 'v4.0.30319', 'csc.exe');
  const deadline = performance.now() + 4_000;
  try {
    await run(compiler, ['/nologo', '/target:exe', '/out:' + executable, source], { windowsHide: true, timeout: 4_000 })
      .catch((error: unknown) => { throw diagnostic('compile', error); });
    const timeout = Math.floor(deadline - performance.now());
    if (timeout <= 0) throw new FileOwnerError('query', 'timeout');
    const { stdout } = await run(executable, [path], { windowsHide: true, timeout })
      .catch((error: unknown) => { throw diagnostic('query', error); });
    return stdout.split(/\r?\n/).filter(Boolean).map(line => {
      const match = /^(\d+)@(\d+)$/.exec(line.trim());
      if (!match) throw new FileOwnerError('parse', 'invalid');
      return { pid: Number(match[1]), started: match[2]! };
    });
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}
