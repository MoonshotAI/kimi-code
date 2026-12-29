import { join } from 'node:path';
import { pathToFileURL } from 'node:url';

export const SYSTEM_BROWSER_LOG_ENV = 'TESTKIT_SYSTEM_BROWSER_LOG';
export const ELECTRON_DOWNLOADS_ENV = 'TESTKIT_ELECTRON_DOWNLOADS';
export const ELECTRON_DOWNLOADS_RECEIPT_ENV = 'TESTKIT_ELECTRON_DOWNLOADS_RECEIPT';
export const ELECTRON_BROWSER_PRELOAD = pathToFileURL(join(import.meta.dirname, 'electron-browser-preload.ts'));

export function systemBrowserEnv(log: string, downloads?: { directory: string; receipt: string }): Record<string, string> {
  if (downloads === undefined) return { [SYSTEM_BROWSER_LOG_ENV]: log };
  return {
    [SYSTEM_BROWSER_LOG_ENV]: log,
    [ELECTRON_DOWNLOADS_ENV]: downloads.directory,
    [ELECTRON_DOWNLOADS_RECEIPT_ENV]: downloads.receipt,
  };
}
