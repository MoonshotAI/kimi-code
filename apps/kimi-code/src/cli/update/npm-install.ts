import { existsSync, lstatSync, readFileSync, realpathSync } from 'node:fs';
import { isAbsolute, join } from 'node:path';

import { npmPackageDir } from '../../../scripts/postinstall/reach.mjs';
import { commandStatus, ensureKimiCommand } from '../../../scripts/postinstall/takeover.mjs';
import { getHostPackageRoot } from '../version';
import { npmGlobalPrefix } from './source';
import { NPM_PACKAGE_NAME } from './types';

export async function checkNpmUpdateTarget(npm: string, root = getHostPackageRoot()): Promise<void> {
  const prefix = await npmGlobalPrefix(process.platform, npm);
  const installed = npmPackageDir(prefix, NPM_PACKAGE_NAME);
  if (!isAbsolute(prefix) || !existsSync(installed) || realpathSync(installed) !== realpathSync(root)) {
    throw new Error('The npm prefix does not match the running installation.');
  }
  const bin = join(prefix, 'bin', 'kimi');
  const current = lstatSync(bin, { throwIfNoEntry: false });
  if (!current) return;
  if (current.isSymbolicLink() && existsSync(bin) && realpathSync(bin) === realpathSync(join(root, 'dist', 'main.mjs'))) return;
  throw new Error(`Refusing to replace ${bin}. Check the existing command first.`);
}

export function activateNpmUpdate(version: string, { fix, root = getHostPackageRoot() }: { fix: boolean; root?: string }): string | undefined {
  const pkg = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8')) as { name?: string; version?: string };
  if (pkg.name !== NPM_PACKAGE_NAME || pkg.version !== version) {
    throw new Error(`npm exited successfully but ${root} does not contain ${NPM_PACKAGE_NAME}@${version}.`);
  }
  const result = ensureKimiCommand(join(root, 'dist', 'main.mjs'), process.env['PATH'] ?? '', { fix });
  return result.backup ? commandStatus(result) : undefined;
}
