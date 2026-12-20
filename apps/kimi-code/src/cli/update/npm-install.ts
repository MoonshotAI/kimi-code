import { readFileSync } from 'node:fs';
import { join } from 'node:path';

import { commandStatus, ensureKimiCommand } from '../../../scripts/postinstall/takeover.mjs';
import { getHostPackageRoot } from '../version';
import { NPM_PACKAGE_NAME } from './types';

export function activateNpmUpdate(version: string, root = getHostPackageRoot()): string | undefined {
  const pkg = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8')) as { name?: string; version?: string };
  if (pkg.name !== NPM_PACKAGE_NAME || pkg.version !== version) {
    throw new Error(`npm exited successfully but ${root} does not contain ${NPM_PACKAGE_NAME}@${version}.`);
  }
  const result = ensureKimiCommand(join(root, 'dist', 'main.mjs'), process.env['PATH'] ?? '', { fix: true });
  return result.backup ? commandStatus(result) : undefined;
}
