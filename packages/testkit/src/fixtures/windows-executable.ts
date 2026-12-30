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

const built = new Map<string, Promise<string>>();

export function windowsExecutable(sourceFile: string, name: string): Promise<string> {
  const key = `${sourceFile}\0${name}`;
  let pending = built.get(key);
  if (pending === undefined) {
    pending = build(sourceFile, name);
    built.set(key, pending);
  }
  return pending;
}

async function build(sourceFile: string, name: string): Promise<string> {
  const source = await readFile(sourceFile);
  const dir = join(tmpdir(), `testkit-${name.replace(/\.exe$/, '')}-${createHash('sha256').update(source).digest('hex').slice(0, 16)}`);
  if (existsSync(join(dir, name))) return dir;
  const staging = await mkdtemp(join(tmpdir(), 'testkit-build-'));
  const compiler = join(process.env['SystemRoot'] ?? String.raw`C:\Windows`, 'Microsoft.NET', 'Framework64', 'v4.0.30319', 'csc.exe');
  try {
    await execFileAsync(compiler, ['/nologo', '/target:exe', `/out:${join(staging, name)}`, sourceFile], { windowsHide: true });
  } catch (cause) {
    await removeDirectory(staging);
    const output = typeof cause === 'object' && cause !== null && 'stdout' in cause ? String(cause.stdout) : '';
    throw new TestkitError(`Could not compile ${name} with ${compiler}, the C# compiler of .NET Framework 4.\n${output}`, { cause });
  }
  try {
    await rename(staging, dir);
    return dir;
  } catch {
    if (!existsSync(join(dir, name))) return staging;
    await removeDirectory(staging);
    return dir;
  }
}
