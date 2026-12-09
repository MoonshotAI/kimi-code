import { join } from 'node:path';
import { pathToFileURL } from 'node:url';

export const SYSTEM_BROWSER_LOG_ENV = 'TESTKIT_SYSTEM_BROWSER_LOG';
export const ELECTRON_BROWSER_PRELOAD = pathToFileURL(join(import.meta.dirname, 'electron-browser-preload.ts'));

export function systemBrowserEnv(log: string): Record<string, string> {
  return { [SYSTEM_BROWSER_LOG_ENV]: log };
}
