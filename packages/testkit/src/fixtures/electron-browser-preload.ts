import { appendFileSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';

import { ELECTRON_DOWNLOADS_ENV, ELECTRON_DOWNLOADS_RECEIPT_ENV, SYSTEM_BROWSER_LOG_ENV } from '#/fixtures/system-browser';

interface ElectronApp {
  setPath(name: 'downloads', directory: string): void;
  getPath(name: 'downloads'): string;
}

interface ElectronShell {
  openExternal(url: string): Promise<void>;
}

const log = process.env[SYSTEM_BROWSER_LOG_ENV];
if (log === undefined || log === '') throw new Error(`The testkit Electron browser preload needs ${SYSTEM_BROWSER_LOG_ENV}`);
writeFileSync(log, '', { flag: 'a' });
const { app, shell } = createRequire(import.meta.url)('electron') as { app?: ElectronApp; shell?: ElectronShell };
const downloads = process.env[ELECTRON_DOWNLOADS_ENV];
if (downloads !== undefined && app !== undefined) {
  const receipt = process.env[ELECTRON_DOWNLOADS_RECEIPT_ENV];
  if (!receipt) throw new Error(`The testkit Electron browser preload needs ${ELECTRON_DOWNLOADS_RECEIPT_ENV}`);
  app.setPath('downloads', downloads);
  writeFileSync(receipt, app.getPath('downloads'), { flag: 'wx' });
}
if (shell !== undefined) {
  shell.openExternal = (url) => {
    appendFileSync(log, `${url}\n`);
    return Promise.resolve();
  };
}
