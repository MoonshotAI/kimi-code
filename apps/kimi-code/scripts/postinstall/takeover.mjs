import { lstatSync, realpathSync } from 'node:fs';
import { basename, dirname, isAbsolute, join } from 'node:path';

import { isPythonLauncher, isUserBin, preserveLauncher, readShim, renameTargetFor } from './migrate.mjs';
import { commandLocation, firstCommand, npmPackageDir } from './reach.mjs';

function pointsTo(file, entry) {
  if (!file) return false;
  if (realpathSync(file) === entry) return true;
  if (process.platform !== 'win32') return false;
  const target = 'node_modules/@moonshot-ai/kimi-code/dist/main.mjs';
  return readShim(file).replaceAll('\\', '/').includes(target) &&
    realpathSync(join(dirname(file), target)) === entry;
}

function isGlobalNpmBin(file, entry) {
  if (process.platform !== 'win32' && basename(dirname(file)) !== 'bin') return false;
  const prefix = process.platform === 'win32' ? dirname(file) : dirname(dirname(file));
  try {
    return realpathSync(join(npmPackageDir(prefix, '@moonshot-ai/kimi-code'), 'dist', 'main.mjs')) === entry;
  } catch {
    return false;
  }
}

function useDirectly(entry) {
  const quoted = process.platform === 'win32'
    ? "'" + entry.replaceAll("'", "''") + "'"
    : "'" + entry.replaceAll("'", "'\\''") + "'";
  return `Run this installation directly with node ${quoted}`;
}

export function ensureKimiCommand(entry, path, options) {
  const target = realpathSync(entry);
  try {
    return resolveOrSwitch(target, path, options);
  } catch (error) {
    throw new Error(`${error.message}\n${useDirectly(target)}`, { cause: error });
  }
}

function resolveOrSwitch(target, path, { fix, shellCommand = undefined, shellBackup = undefined, env = process.env, pm = 'npm' }) {
  const current = firstCommand(path, 'kimi');
  if (shellCommand !== undefined && (shellCommand || current) && (!isAbsolute(shellCommand) || commandLocation(shellCommand) !== current)) {
    throw new Error(`The shell and PATH disagree about kimi. Check aliases and functions.`);
  }
  if (pointsTo(current, target)) return { command: current, backup: undefined };

  const selected = current ? `PATH selects ${current}.` : 'No kimi command found on PATH.';
  const next = current && firstCommand(path, 'kimi', current);
  if (!current || !next || !pointsTo(next, target)) {
    throw new Error(`${selected} Check the order of directories on PATH.`);
  }
  if (pm === 'npm' && !isGlobalNpmBin(next, target)) {
    throw new Error(`${selected} ${next} is not a global npm installation.`);
  }
  const original = lstatSync(current);
  if (!isUserBin(current, env) || !isPythonLauncher(current)) {
    throw new Error(`${selected} Only a user-wide Python kimi-cli launcher can be moved.`);
  }
  const backup = renameTargetFor(current);
  if (shellBackup || lstatSync(backup, { throwIfNoEntry: false }) || firstCommand(path, 'kimi-legacy')) {
    throw new Error(`${selected} An existing kimi-legacy prevents a safe backup.`);
  }
  if (!fix) {
    throw new Error(`${selected} Run the same command with --fix to save the Python launcher as ${backup} and use ${next}.`);
  }
  try {
    preserveLauncher(current, backup, original);
  } catch (error) {
    throw new Error(`Could not switch ${current}: ${error.message}.`);
  }
  const active = firstCommand(path, 'kimi');
  if (!pointsTo(active, target) || firstCommand(path, 'kimi-legacy') !== backup) {
    throw new Error(`Saved the Python launcher as ${backup}, but could not verify the switch.`);
  }
  return { command: active, backup };
}

export function commandStatus({ command, backup }, refreshShell = true) {
  if (!backup) return `PATH selects this installation: ${command}`;
  const message = `Saved the Python launcher as ${backup}. PATH now selects ${command}.`;
  if (!refreshShell) return message;
  const refresh = process.platform === 'win32' ? 'open a new terminal.' : 'run hash -r or open a new terminal.';
  return `${message} If your shell remembers the old path, ${refresh}`;
}
