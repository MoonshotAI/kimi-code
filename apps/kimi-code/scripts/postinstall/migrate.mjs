import { closeSync, existsSync, fstatSync, linkSync, lstatSync, openSync, readlinkSync, readSync, realpathSync, statSync, symlinkSync, unlinkSync } from 'node:fs';
import { homedir } from 'node:os';
import { basename, dirname, isAbsolute, join } from 'node:path';

import { pathFlavor } from './platform.mjs';

const LEGACY_RENAME = 'kimi-legacy';

export function readShim(file, platform = process.platform) {
  const handle = openSync(file, 'r');
  try {
    const limit = platform === 'win32' ? 256 * 1024 : 4096;
    const size = fstatSync(handle).size;
    if (size > limit) return '';
    const buffer = Buffer.alloc(size);
    return readSync(handle, buffer) === size ? buffer.toString('latin1') : '';
  } finally {
    closeSync(handle);
  }
}

const UV_ARGV = `if sys.argv[0].endswith('-script.pyw'):
sys.argv[0] = sys.argv[0][:-11]
elif sys.argv[0].endswith('.exe'):
sys.argv[0] = sys.argv[0][:-4]`;
const PIP_ARGV = String.raw`sys.argv[0] = re.sub(r'(-script\.pyw|\.exe)?$', '', sys.argv[0])`;
const MAIN_GUARD = "if __name__ == '__main__':";

function isConsoleScript(body) {
  const lines = body.trimEnd().split('\n').map(line => line.trim().replaceAll('"', "'"));
  if (lines[0] === '# -*- coding: utf-8 -*-') lines.shift();
  if (lines[0] === 'import re') lines.shift();
  if (lines.shift() !== 'import sys') return false;
  const deferred = lines[0] === MAIN_GUARD;
  if (deferred) lines.shift();
  const entry = lines.shift();
  if (entry === 'from kimi_cli.__main__ import main') {
    if (lines.pop() !== 'sys.exit(main())') return false;
  } else if (entry === 'from kimi_cli.cli import cli') {
    if (lines.pop() !== 'sys.exit(cli())') return false;
  } else return false;
  if (!deferred && lines[0] === MAIN_GUARD) lines.shift();
  return !lines.length || [UV_ARGV, PIP_ARGV].includes(lines.join('\n'));
}

export function isPythonLauncher(file, platform = process.platform) {
  const script = readShim(file, platform);
  if (platform === 'win32' && script.startsWith('MZ')) {
    const marker = '__main__.py';
    const header = script.indexOf('PK\x03\x04');
    if (header < 0) return false;
    const start = header + 30;
    if (!script.startsWith(marker, start)) return false;
    const end = script.indexOf('PK\x01\x02', start);
    return end > start && isConsoleScript(script.slice(start + marker.length, end));
  }
  const lines = script.replaceAll('\r\n', '\n').split('\n');
  const shebang = lines.shift();
  if (shebang === '#!/bin/sh') {
    const trampoline = lines.shift() ?? '';
    const match = /^'''exec' ('[^']+'|"[^"$`]+"|[\w./-]+) "\$0" "\$@"$/.exec(trampoline);
    if (!match || lines.shift() !== "' '''") return false;
    const interpreter = match[1].replace(/^['"]|['"]$/g, '');
    if (!/^\/.+\/python(?:\d+(?:\.\d+)?)?$/.test(interpreter)) return false;
  } else if (!/^#!(?:\/usr\/bin\/env |\/\S*\/)python(?:\d+(?:\.\d+)?)?$/.test(shebang)) {
    return false;
  }
  return isConsoleScript(lines.join('\n'));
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
