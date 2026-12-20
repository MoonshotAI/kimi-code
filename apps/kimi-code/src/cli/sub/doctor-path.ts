import { linkSync, lstatSync, readlinkSync, realpathSync, statSync, symlinkSync, unlinkSync, type Stats } from 'node:fs';
import { delimiter, dirname, isAbsolute, join } from 'node:path';

import { isPythonLauncher, renameTargetFor } from '../../../scripts/postinstall/migrate.mjs';
import { isExecutableFile } from '#/utils/process/resolve-command';
import { classifyInstallSource, detectNativeInstall } from '../update/source';

function firstCommand(path: string, name: string, skip?: string): string | undefined {
  for (const dir of path.split(delimiter)) {
    const candidate = join(dir, name);
    if (!isExecutableFile(candidate, process.platform)) continue;
    if (!isAbsolute(dir)) throw new Error(`Found ${name} in a relative PATH entry. Check your PATH first.`);
    const file = join(realpathSync(dir), name);
    if (file !== skip) return file;
  }
  return undefined;
}

function sameFile(left: Stats, right: Stats): boolean {
  return left.dev === right.dev && left.ino === right.ino;
}

function preserveLauncher(file: string, backup: string, original: Stats): void {
  if (!sameFile(original, lstatSync(file))) throw new Error(`${file} changed. Run the check again.`);
  if (original.isSymbolicLink()) symlinkSync(readlinkSync(file), backup);
  else linkSync(file, backup);

  if (!sameFile(original, lstatSync(file)) || !sameFile(statSync(file), statSync(backup))) {
    throw new Error(`The launcher changed while saving ${backup}. Check both files before continuing.`);
  }
  unlinkSync(file);
}

export async function checkKimiPath(entry: string | undefined, path: string, fix: boolean): Promise<string> {
  if (process.platform === 'win32' || detectNativeInstall() || !entry) {
    throw new Error('Run doctor path from the npm installation on macOS or Linux.');
  }
  const target = realpathSync(entry);
  const current = firstCommand(path, 'kimi');
  if (current && realpathSync(current) === target) return `PATH selects this installation: ${current}`;

  const selected = current ? `PATH selects ${current}.` : 'No kimi command found on PATH.';
  const next = current && firstCommand(path, 'kimi', current);
  if (!current || !next || realpathSync(next) !== target) {
    throw new Error(`${selected} Check the order of directories on PATH or run ${entry} directly.`);
  }
  if (classifyInstallSource(dirname(dirname(target)), dirname(dirname(next))) !== 'npm-global') {
    throw new Error(`${selected} ${next} is not a global npm installation. No files changed.`);
  }
  const original = lstatSync(current);
  if (!(await isPythonLauncher(current))) {
    throw new Error(`${selected} This is not a recognized Python launcher. Run ${next} directly or change your PATH.`);
  }

  const backup = renameTargetFor(current);
  if (lstatSync(backup, { throwIfNoEntry: false }) || firstCommand(path, 'kimi-legacy')) {
    throw new Error(`${selected} An existing kimi-legacy prevents a safe backup. Check your PATH.`);
  }
  if (!fix) {
    throw new Error(`${selected} Run the same command with --fix to save the Python launcher as ${backup} and use ${next}.`);
  }

  preserveLauncher(current, backup, original);
  const active = firstCommand(path, 'kimi');
  if (!active || realpathSync(active) !== target) {
    throw new Error(`Saved the Python launcher as ${backup}, but PATH no longer selects ${next}.`);
  }
  return `Saved the Python launcher as ${backup}. PATH now selects ${active}. Open a new terminal or run hash -r before using kimi.`;
}
