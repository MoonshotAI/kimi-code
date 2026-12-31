import { join } from 'node:path';

import { TestkitError } from '#/errors';
import { windowsExecutable } from '#/fixtures/windows-executable';

const SOURCE = join(import.meta.dirname, 'powershell-browser-stand-in.cs');

export function powerShellBrowserStandIn(): Promise<string> {
  if (process.platform !== 'win32') return Promise.reject(new TestkitError('The PowerShell browser stand-in replaces powershell.exe and only runs on Windows.'));
  return windowsExecutable(SOURCE, 'powershell.exe');
}
