import { lstatSync, realpathSync, symlinkSync } from 'node:fs';
import { basename, dirname, isAbsolute, join } from 'node:path';

import { isPythonLauncher, isUserBin, preserveLauncher, readShim, renameTargetFor } from './migrate.mjs';
import { pendingPnpmBin, pnpmBinTargets, pnpmUserPath } from './pnpm.mjs';
import { commandLocation, firstCommand, npmPackageDir } from './reach.mjs';

const realpath = process.platform === 'win32' ? realpathSync.native : realpathSync;

export const NPM_PATH_REPAIR = 'hash -r && node "$(npm root -g)/@moonshot-ai/kimi-code/dist/main.mjs" doctor path --fix ' +
  '"$(command -v kimi)" "$(command -v kimi-legacy)" && hash -r && kimi --version';

function pointsTo(file, entry, pm, env) {
  if (!file) return false;
  if (pm === 'pnpm' && process.platform !== 'win32') return pnpmBinTargets(file, entry, env);
  if (realpath(file) === entry) return true;
  if (process.platform !== 'win32') return false;
  const target = 'node_modules/@moonshot-ai/kimi-code/dist/main.mjs';
  return readShim(file).replaceAll('\\', '/').includes(target) &&
    realpath(join(dirname(file), target)) === entry;
}

function isGlobalNpmBin(file, entry) {
  if (process.platform !== 'win32' && basename(dirname(file)) !== 'bin') return false;
  const prefix = process.platform === 'win32' ? dirname(file) : dirname(dirname(file));
  try {
    return realpath(join(npmPackageDir(prefix, '@moonshot-ai/kimi-code'), 'dist', 'main.mjs')) === entry;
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
  const target = realpath(entry);
  try {
    return resolveOrSwitch(target, path, options);
  } catch (error) {
    throw new Error(`${error.message}\n${useDirectly(target)}`, { cause: error });
  }
}

function resolveOrSwitch(target, rawPath, { fix, shellCommand = undefined, shellBackup = undefined, env = process.env, pm = 'npm' }) {
  const pnpm = pm === 'pnpm' && process.platform !== 'win32';
  const path = pnpm ? pnpmUserPath(target, rawPath) : rawPath;
  const current = firstCommand(path, 'kimi');
  if (shellCommand !== undefined && (shellCommand || current) && (!isAbsolute(shellCommand) || commandLocation(shellCommand) !== current)) {
    throw new Error(`The shell and PATH disagree about kimi. Check aliases and functions.`);
  }
  if (pointsTo(current, target, pm, env) || (pnpm && !current)) return { command: current, backup: undefined };

  const selected = current ? `PATH selects ${current}.` : 'No kimi command found on PATH.';
  const next = current && firstCommand(path, 'kimi', current);
  const pending = pnpm && path !== rawPath && fix && current && !next ? pendingPnpmBin(target, path, current, env) : undefined;
  if (!current || (!pending && !pointsTo(next, target, pm, env))) {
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
    throw new Error(`${selected} To save the Python launcher as ${backup} and switch to ${next}, run in Bash or Zsh:\n${NPM_PATH_REPAIR}`);
  }
  try {
    if (pending) {
      symlinkSync(pending.installed, pending.bin);
      if (firstCommand(path, 'kimi', current) !== pending.bin || !pointsTo(pending.bin, target, pm, env)) {
        throw new Error('The pnpm command is not next on PATH.');
      }
    }
    preserveLauncher(current, backup, original);
  } catch (error) {
    throw new Error(`Could not switch ${current}: ${error.message}.`);
  }
  const active = firstCommand(path, 'kimi');
  if (!pointsTo(active, target, pm, env) || firstCommand(path, 'kimi-legacy') !== backup) {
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
