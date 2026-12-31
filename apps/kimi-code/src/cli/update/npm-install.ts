import { existsSync, lstatSync, readFileSync, realpathSync } from 'node:fs';
import { isAbsolute, join } from 'node:path';

import { readShim } from '../../../scripts/postinstall/migrate.mjs';
import { npmPackageDir } from '../../../scripts/postinstall/reach.mjs';
import { ensureKimiCommand } from '../../../scripts/postinstall/takeover.mjs';
import { getHostPackageRoot } from '../version';
import { npmGlobalPrefix } from './source';
import { NPM_PACKAGE_NAME } from './types';

export async function checkNpmUpdateTarget(npm: string, root = getHostPackageRoot()): Promise<void> {
  const prefix = await npmGlobalPrefix(process.platform, npm);
  const installed = npmPackageDir(prefix, NPM_PACKAGE_NAME);
  if (!isAbsolute(prefix) || !existsSync(installed) || realpathSync.native(installed) !== realpathSync.native(root)) {
    throw new Error('The npm prefix does not match the running installation.');
  }
  if (process.platform === 'win32') {
    const foreign = ['kimi', 'kimi.cmd', 'kimi.ps1'].map((name) => join(prefix, name)).find((shim) => existsSync(shim) && !startsKimiCode(shim));
    if (foreign === undefined) return;
    throw new Error(`Refusing to replace ${foreign}. Check the existing command first.`);
  }
  const bin = join(prefix, 'bin', 'kimi');
  const current = lstatSync(bin, { throwIfNoEntry: false });
  if (!current) return;
  if (current.isSymbolicLink() && existsSync(bin) && realpathSync(bin) === realpathSync(join(root, 'dist', 'main.mjs'))) return;
  throw new Error(`Refusing to replace ${bin}. Check the existing command first.`);
}

function startsKimiCode(shim: string): boolean {
  return readShim(shim).replaceAll('\\', '/').includes(`node_modules/${NPM_PACKAGE_NAME}/dist/main.mjs`);
}

export function verifyNpmUpdate(version: string, root = getHostPackageRoot()): void {
  const pkg = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8')) as { name?: string; version?: string };
  if (pkg.name !== NPM_PACKAGE_NAME || pkg.version !== version) {
    throw new Error(`npm exited successfully but ${root} does not contain ${NPM_PACKAGE_NAME}@${version}.`);
  }
  ensureKimiCommand(join(root, 'dist', 'main.mjs'), process.env['PATH'] ?? '', { fix: false });
}
