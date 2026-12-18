import { execFile } from 'node:child_process';
import { join } from 'node:path';
import { promisify } from 'node:util';

import type { ProcessEntry } from '#/fixtures/process-tree';

const run = promisify(execFile);
const query = [
  "$ErrorActionPreference = 'Stop'",
  'Add-Type -Path $env:TESTKIT_FILE_OWNER_SOURCE',
  '[WindowsFileOwners]::Query($env:TESTKIT_LOCKED_FILE)',
].join('; ');

export async function windowsFileOwners(path: string): Promise<readonly Pick<ProcessEntry, 'pid' | 'started'>[]> {
  if (process.platform !== 'win32') throw new Error('Windows Restart Manager requires Windows.');
  const { stdout } = await run('powershell.exe', ['-NoProfile', '-NonInteractive', '-EncodedCommand', Buffer.from(query, 'utf16le').toString('base64')], {
    windowsHide: true,
    timeout: 4_000,
    env: { ...process.env, TESTKIT_LOCKED_FILE: path, TESTKIT_FILE_OWNER_SOURCE: join(import.meta.dirname, 'windows-file-owners.cs') },
  });
  return stdout.split(/\r?\n/).filter(Boolean).map(line => {
    const match = /^(\d+)@(\d+)$/.exec(line.trim());
    if (!match) throw new Error('Unexpected Windows Restart Manager response.');
    return { pid: Number(match[1]), started: match[2]! };
  });
}
