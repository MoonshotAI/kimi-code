import { accessSync, constants, promises as fs, realpathSync, statSync } from 'node:fs';
import { basename, delimiter, dirname, isAbsolute, join } from 'node:path';

import { executableCandidates } from './platform.mjs';

export function detectPackageManager() {
  const ua = process.env['npm_config_user_agent'] ?? '';
  if (ua.startsWith('pnpm/')) return 'pnpm';
  if (ua.startsWith('yarn/')) return 'yarn';
  return 'npm';
}

export function npmInstallArgs(spec, platform) {
  const args = ['install', '-g', spec];
  if (platform !== 'win32') args.push('--ignore-scripts');
  return args;
}

export function npmInstallCommand(spec, platform = process.platform) {
  const install = ['npm', ...npmInstallArgs(spec, platform)].join(' ');
  if (platform === 'win32') return install;
  return `${install} && hash -r && node "$(npm root -g)/@moonshot-ai/kimi-code/dist/main.mjs" doctor path --fix "$(command -v kimi)" && hash -r && kimi --version`;
}

export function isGlobalInstall() {
  return (
    process.env['npm_config_global'] === 'true' ||
    process.env['pnpm_config_global'] === 'true' ||
    process.env['npm_config_location'] === 'global' ||
    isYarnClassicGlobalAdd()
  );
}

function isYarnClassicGlobalAdd() {
  const ua = process.env['npm_config_user_agent'] ?? '';
  if (!ua.startsWith('yarn/1.')) return false;
  const raw = process.env['npm_config_argv'];
  if (!raw) return false;
  let argv;
  try {
    argv = JSON.parse(raw);
  } catch {
    return false;
  }
  if (!Array.isArray(argv?.original)) return false;
  const globalIdx = argv.original.indexOf('global');
  if (globalIdx === -1) return false;
  const next = argv.original[globalIdx + 1];
  return typeof next === 'string' && YARN_GLOBAL_SUBCOMMANDS.has(next);
}

const YARN_GLOBAL_SUBCOMMANDS = new Set([
  'add',
  'remove',
  'upgrade',
  'upgrade-interactive',
  'list',
  'bin',
  'dir',
]);

export async function ownPackageRoot(startDir) {
  let dir = startDir;
  for (let i = 0; i < 6; i++) {
    try {
      await fs.access(join(dir, 'package.json'));
      try {
        return await fs.realpath(dir);
      } catch {
        return dir;
      }
    } catch {}
    const parent = dirname(dir);
    if (parent === dir) break;
    dir = parent;
  }
  return null;
}

function executable(file) {
  try {
    if (!statSync(file).isFile()) return false;
    if (process.platform !== 'win32') accessSync(file, constants.X_OK);
    return true;
  } catch {
    return false;
  }
}

export function commandLocation(file) {
  if (!isAbsolute(file)) throw new Error(`Cannot verify a relative command, alias or function: ${file}`);
  return join(realpathSync(dirname(file)), basename(file));
}

export function firstCommand(path, name, skip = '') {
  const names = executableCandidates(name);
  for (const dir of path.split(delimiter)) {
    for (const candidate of names) {
      const file = join(dir, candidate);
      if (!executable(file)) continue;
      const location = commandLocation(file);
      if (location !== skip) return location;
    }
  }
  return undefined;
}

export function globalPackageDirs(prefix, name, platform) {
  const modules = join(prefix, 'node_modules', name);
  return platform === 'win32' ? [modules] : [join(prefix, 'lib', 'node_modules', name), modules];
}
