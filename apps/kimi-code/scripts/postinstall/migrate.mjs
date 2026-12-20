import { closeSync, existsSync, fstatSync, linkSync, lstatSync, openSync, readlinkSync, readSync, realpathSync, statSync, symlinkSync, unlinkSync } from 'node:fs';
import { homedir } from 'node:os';
import { basename, dirname, isAbsolute, join } from 'node:path';

import { pathFlavor } from './platform.mjs';

const LEGACY_RENAME = 'kimi-legacy';

export function readShimHead(file) {
  const handle = openSync(file, 'r');
  try {
    const limit = process.platform === 'win32' ? 256 * 1024 : 4096;
    const buffer = Buffer.alloc(Math.min(fstatSync(handle).size, limit));
    return buffer.subarray(0, readSync(handle, buffer)).toString('latin1');
  } finally {
    closeSync(handle);
  }
}

export function isPythonLauncher(file) {
  const head = readShimHead(file);
  if (process.platform === 'win32' && head.startsWith('MZ')) return head.includes('kimi_cli');
  const [shebang, trampoline] = head.split('\n', 2);
  const python = /(?:\/| )python(?:\d+(?:\.\d+)?)?['"]?(?:\s|$)/;
  if (!shebang.startsWith('#!') || !(python.test(shebang) ||
      (shebang === '#!/bin/sh' && trampoline?.startsWith("'''exec' ") && python.test(trampoline)))) return false;
  const main = /^from kimi_cli\.__main__ import main\s*$/m.test(head) && /^\s*sys\.exit\(main\(\)\)\s*$/m.test(head);
  const cli = /^from kimi_cli\.cli import cli\s*$/m.test(head) && /^\s*sys\.exit\(cli\(\)\)\s*$/m.test(head);
  return main || cli;
}

export function renameTargetFor(shimPath, platform = process.platform) {
  const { dirname, extname, join } = pathFlavor(platform);
  const ext = extname(shimPath);
  return join(dirname(shimPath), LEGACY_RENAME + ext);
}

function sameDirectory(dir, other) {
  return Boolean(other && isAbsolute(other) && existsSync(other) && realpathSync(other) === dir);
}

export function isSystemOwnedDir(file, platform = process.platform) {
  const dir = pathFlavor(platform).dirname(file);
  if (platform !== 'win32') return statSync(dir).uid === 0;
  return ['c:\\program files', 'c:\\program files (x86)', 'c:\\programdata', 'c:\\windows'].some(
    root => dir.toLowerCase() === root || dir.toLowerCase().startsWith(root + '\\'),
  );
}

export function isUserBin(file, env) {
  const dir = dirname(file);
  const parent = dirname(dir);
  if (sameDirectory(parent, env.VIRTUAL_ENV) || sameDirectory(parent, env.CONDA_PREFIX) ||
      existsSync(join(parent, 'pyvenv.cfg')) || existsSync(join(parent, 'conda-meta')) ||
      basename(parent) === '.venv' || basename(parent) === 'node_modules') return false;

  if (process.platform === 'win32') {
    if (isSystemOwnedDir(file)) return false;
  } else if (lstatSync(file).uid !== process.getuid() || statSync(dir).uid !== process.getuid()) {
    return false;
  }
  const home = homedir();
  const dirs = [
    join(home, '.local', 'bin'), join(home, 'bin'), env.UV_TOOL_BIN_DIR, env.PIPX_BIN_DIR, env.XDG_BIN_HOME,
    env.PYTHONUSERBASE && join(env.PYTHONUSERBASE, 'bin'),
  ];
  if (process.platform === 'darwin') dirs.push(join(home, 'Library', 'Python', basename(parent), 'bin'));
  if (process.platform === 'win32' && env.APPDATA) dirs.push(join(env.APPDATA, 'Python', basename(parent), 'Scripts'));
  return dirs.some(candidate => sameDirectory(dir, candidate));
}

function sameFile(left, right) {
  return left.dev === right.dev && left.ino === right.ino;
}

export function preserveLauncher(file, backup, original) {
  if (!sameFile(original, lstatSync(file))) throw new Error(`${file} changed. Run the check again.`);
  if (original.isSymbolicLink()) symlinkSync(readlinkSync(file), backup);
  else linkSync(file, backup);

  if (!sameFile(original, lstatSync(file)) || !sameFile(statSync(file), statSync(backup))) {
    throw new Error(`The launcher changed while saving ${backup}. Check both files before continuing.`);
  }
  unlinkSync(file);
}
