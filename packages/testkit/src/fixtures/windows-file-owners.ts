import { execFile } from 'node:child_process';
import { rmSync } from 'node:fs';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, win32 } from 'node:path';
import { promisify } from 'node:util';

import type { ProcessEntry } from '#/fixtures/process-tree';

const run = promisify(execFile);
const COMPILE_TIMEOUT_MS = 20_000;
const QUERY_TIMEOUT_MS = 4_000;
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

type Helper = 'windows-file-owners' | 'windows-directory-holders';

const compiledHelpers = new Map<Helper, Promise<string>>();

function compileHelper(name: Helper): Promise<string> {
  const known = compiledHelpers.get(name);
  if (known !== undefined) return known;
  const pending = (async () => {
    const dir = await mkdtemp(join(tmpdir(), 'testkit-owner-'));
    const executable = join(dir, 'owners.exe');
    const compiler = join(process.env['SystemRoot'] ?? String.raw`C:\Windows`, 'Microsoft.NET', 'Framework64', 'v4.0.30319', 'csc.exe');
    try {
      await run(compiler, ['/nologo', '/target:exe', '/out:' + executable, join(import.meta.dirname, `${name}.cs`)], { windowsHide: true, timeout: COMPILE_TIMEOUT_MS })
        .catch((error: unknown) => { throw diagnostic('compile', error); });
      process.once('exit', () => {
        rmSync(dir, { recursive: true, force: true });
      });
      return executable;
    } catch (error) {
      await rm(dir, { recursive: true, force: true });
      throw error;
    }
  })();
  const helper = pending.catch((error: unknown) => {
    compiledHelpers.delete(name);
    throw error;
  });
  compiledHelpers.set(name, helper);
  return helper;
}

export async function windowsFileOwners(path: string): Promise<readonly Pick<ProcessEntry, 'pid' | 'started'>[]> {
  if (process.platform !== 'win32') throw new Error('Windows Restart Manager requires Windows.');
  const executable = await compileHelper('windows-file-owners');
  const { stdout } = await run(executable, [path], { windowsHide: true, timeout: QUERY_TIMEOUT_MS })
    .catch((error: unknown) => { throw diagnostic('query', error); });
  return stdout.split(/\r?\n/).filter(Boolean).map(line => {
    const match = /^(\d+)@(\d+)$/.exec(line.trim());
    if (!match) throw new FileOwnerError('parse', 'invalid');
    return { pid: Number(match[1]), started: match[2]! };
  });
}

export interface DirectoryHolder extends Pick<ProcessEntry, 'pid' | 'started'> {
  readonly image: string;
  readonly cwd: string;
}

export async function prepareWindowsDirectoryHolders(): Promise<void> {
  if (process.platform === 'win32') await compileHelper('windows-directory-holders');
}

export async function windowsDirectoryHolders(path: string): Promise<readonly DirectoryHolder[]> {
  if (process.platform !== 'win32') throw new Error('Reading the current directory of other processes requires Windows.');
  const executable = await compileHelper('windows-directory-holders');
  const { stdout } = await run(executable, [win32.resolve(path)], { windowsHide: true, timeout: QUERY_TIMEOUT_MS })
    .catch((error: unknown) => { throw diagnostic('query', error); });
  return stdout.split(/\r?\n/).filter(Boolean).map(line => {
    const [identity, image, cwd] = line.split('\t');
    const match = /^(\d+)@(\d+)$/.exec(identity ?? '');
    if (!match || image === undefined || cwd === undefined) throw new FileOwnerError('parse', 'invalid');
    return { pid: Number(match[1]), started: match[2]!, image, cwd };
  });
}
