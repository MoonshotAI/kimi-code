import { execFile } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync } from 'node:fs';
import { mkdtemp, readFile, rename } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { promisify } from 'node:util';

import { TestkitError } from '#/errors';
import { removeDirectory } from '#/fixtures/home';

const execFileAsync = promisify(execFile);

const SOURCE = join(import.meta.dirname, 'powershell-browser-stand-in.cs');
const EXECUTABLE = 'powershell.exe';

let built: Promise<string> | undefined;

export function powerShellBrowserStandIn(): Promise<string> {
  if (process.platform !== 'win32') return Promise.reject(new TestkitError('The PowerShell browser stand-in replaces powershell.exe and only runs on Windows.'));
  built ??= build();
  return built;
}

async function build(): Promise<string> {
  const source = await readFile(SOURCE);
  const dir = join(tmpdir(), `testkit-powershell-${createHash('sha256').update(source).digest('hex').slice(0, 16)}`);
  if (existsSync(join(dir, EXECUTABLE))) return dir;
  const staging = await mkdtemp(join(tmpdir(), 'testkit-powershell-build-'));
  const compiler = join(process.env['SystemRoot'] ?? String.raw`C:\Windows`, 'Microsoft.NET', 'Framework64', 'v4.0.30319', 'csc.exe');
  try {
    await execFileAsync(compiler, ['/nologo', '/target:exe', `/out:${join(staging, EXECUTABLE)}`, SOURCE], { windowsHide: true });
  } catch (cause) {
    await removeDirectory(staging);
    const output = typeof cause === 'object' && cause !== null && 'stdout' in cause ? String(cause.stdout) : '';
    throw new TestkitError(`Could not compile the PowerShell browser stand-in with ${compiler}, the C# compiler of .NET Framework 4.\n${output}`, { cause });
  }
  try {
    await rename(staging, dir);
    return dir;
  } catch {
    if (!existsSync(join(dir, EXECUTABLE))) return staging;
    await removeDirectory(staging);
    return dir;
  }
}
