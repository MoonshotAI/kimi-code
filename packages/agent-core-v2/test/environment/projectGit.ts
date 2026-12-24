import { execFileSync } from 'node:child_process';
import { mkdirSync, symlinkSync } from 'node:fs';
import { basename, dirname, join } from 'node:path';

/** Puts the installed Git inside the project, as pixi and devbox do, and returns the folder to add to PATH. */
export function installGitInProject(project: string): string {
  const [git] = execFileSync(process.platform === 'win32' ? 'where.exe' : 'which', ['git'], { encoding: 'utf8' }).split(/\r?\n/);
  const bin = dirname(git!);
  const environment = join(project, '.pixi', 'envs', 'default');
  mkdirSync(dirname(environment), { recursive: true });
  symlinkSync(dirname(bin), environment, 'junction');
  return join(environment, basename(bin));
}
