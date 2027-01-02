#!/usr/bin/env node
import { join } from 'node:path';

import { detectPackageManager, isGlobalInstall, ownPackageRoot } from './postinstall/reach.mjs';
import { commandStatus, ensureKimiCommand } from './postinstall/takeover.mjs';
import { notify } from './postinstall/ui.mjs';

async function main() {
  if (!isGlobalInstall()) return;
  const root = await ownPackageRoot(import.meta.dirname);
  if (!root) throw new Error('Could not find the installed package.');
  const result = ensureKimiCommand(join(root, 'dist', 'main.mjs'), process.env.PATH ?? '', {
    fix: true,
    pm: detectPackageManager(),
  });
  if (result.backup) notify(commandStatus(result));
}

main().catch((err) => {
  const message = err instanceof Error ? err.message : String(err);
  notify(`[kimi-code] postinstall warning: ${message}`);
});
