import { accessSync, constants, existsSync, lstatSync, realpathSync, statSync } from 'node:fs';
import { delimiter, dirname, isAbsolute, join } from 'node:path';

import { readShim } from './migrate.mjs';

export function pnpmUserPath(entry, path) {
  const local = join(dirname(dirname(entry)), 'node_modules', '.bin');
  return path.startsWith(local + delimiter) ? path.slice(local.length + 1) : path;
}

const SHIM_TARGET = '# cmd-shim-target=';
const NODE_BRANCH = 'if [ -x "$basedir/node" ]; then';
const MODERN_BRANCH = 'if [ -n "$exe" ] && [ -x "$basedir/node.exe" ]; then';

export function pnpmBinTargets(file, entry, env) {
  const dir = dirname(file);
  const bin = env.npm_config_global_bin_dir || env.PNPM_HOME;
  if (!bin || !isAbsolute(bin) || !existsSync(bin)) return false;
  const home = realpathSync(bin);
  if (dir !== home && (env.npm_config_global_bin_dir || dir !== join(home, 'bin'))) return false;
  if (realpathSync(file) === entry) return true;
  if (!lstatSync(file).isFile()) return false;
  const script = readShim(file, 16 * 1024, 'utf8');
  if (!script.startsWith('#!/bin/sh\n')) return false;
  const lines = script.trimEnd().split('\n');
  const modern = lines.at(-1).startsWith(SHIM_TARGET);
  if (modern) {
    const declared = lines.pop().slice(SHIM_TARGET.length);
    if (!isAbsolute(declared) || !existsSync(declared) || realpathSync(declared) !== entry) return false;
  } else if (!lines[1]?.startsWith('basedir=$(dirname ')) return false;
  const start = lines.indexOf(modern ? MODERN_BRANCH : NODE_BRANCH);
  if (start < 0 || lines.at(-1) !== 'fi' || lines.at(-3) !== 'else') return false;
  if (lines.slice(0, start).some(line => /^\s*(?:exec|exit|return)\b/.test(line))) return false;
  const branches = lines.slice(start, -1);
  if (branches.length !== (modern ? 12 : 4)) return false;
  return branches.every((line, index) => {
    if (index % 2 === 0) return index === 0 || line === 'else' || line.startsWith('elif ');
    const match = /^\s*exec (?:"\$basedir\/node(?:\.exe)?"|node(?:\.exe)?) +"\$basedir(?:_win|_abs)?\/([^"$`]+\/dist\/main\.mjs)" "\$@"$/.exec(line);
    if (!match) return false;
    const resolved = join(dir, match[1]);
    return existsSync(resolved) && realpathSync(resolved) === entry;
  });
}

export function pendingPnpmBin(entry, path, current, env) {
  const home = env.PNPM_HOME;
  if (!home || !isAbsolute(home) || !/^pnpm\/(?:9|10)\./.test(env.npm_config_user_agent ?? '') ||
      env.npm_config_global !== 'true' || env.npm_config_global_bin_dir || env.npm_config_global_dir ||
      env.npm_config_bin_links !== undefined) return undefined;
  const dirs = path.split(delimiter);
  const first = dirs.indexOf(dirname(current));
  if (first < 0 || dirs.indexOf(home) <= first || realpathSync(home) !== home || statSync(home).uid !== process.getuid()) return undefined;
  const bin = join(home, 'kimi');
  const root = join(home, 'global', '5');
  const installed = join(root, 'node_modules', '@moonshot-ai', 'kimi-code', 'dist', 'main.mjs');
  if (!entry.startsWith(root + '/') || lstatSync(bin, { throwIfNoEntry: false }) || !existsSync(installed) ||
      realpathSync(installed) !== entry || !statSync(entry).isFile()) return undefined;
  accessSync(installed, constants.X_OK);
  return { bin, installed };
}
