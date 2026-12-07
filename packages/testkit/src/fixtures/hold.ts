import { execFileSync, spawn } from 'node:child_process';
import { existsSync } from 'node:fs';
import { mkdir, writeFile } from 'node:fs/promises';
import { once } from 'node:events';
import { join } from 'node:path';

export const CAN_HOLD_A_PATH = process.platform === 'darwin' || process.platform === 'win32';

export interface HeldPath {
  readonly path: string;
  release(): Promise<void>;
}

export async function holdPathIn(directory: string): Promise<HeldPath> {
  await mkdir(directory, { recursive: true });
  if (process.platform === 'win32') return holdAsWorkingDirectory(directory);
  if (process.platform === 'darwin') return lockFileIn(directory);
  throw new Error(`${process.platform} has no way without root to make deleting a path keep failing with EPERM or EBUSY; guard the test with CAN_HOLD_A_PATH`);
}

async function holdAsWorkingDirectory(directory: string): Promise<HeldPath> {
  const holder = spawn(
    process.execPath,
    ['-e', "process.stdin.on('end', () => process.exit(0)).resume(); process.stdout.write('ready\\n');"],
    { cwd: directory, stdio: ['pipe', 'pipe', 'ignore'], windowsHide: true },
  );
  const exited = once(holder, 'exit');
  await Promise.race([
    once(holder.stdout, 'data'),
    once(holder, 'error').then(([error]: unknown[]) => {
      throw error;
    }),
    exited.then(() => {
      throw new Error(`The process holding ${directory} exited before it was ready`);
    }),
  ]);
  let released = false;
  return {
    path: directory,
    release: async () => {
      if (released) return;
      released = true;
      holder.kill();
      await exited;
    },
  };
}

async function lockFileIn(directory: string): Promise<HeldPath> {
  const locked = join(directory, 'held');
  await writeFile(locked, 'x');
  execFileSync('chflags', ['uchg', locked]);
  let released = false;
  return {
    path: locked,
    release: async () => {
      if (released) return;
      released = true;
      if (existsSync(locked)) execFileSync('chflags', ['nouchg', locked]);
    },
  };
}
