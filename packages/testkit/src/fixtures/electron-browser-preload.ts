import { appendFileSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';

import { SYSTEM_BROWSER_LOG_ENV } from '#/fixtures/system-browser';

interface ElectronShell {
  openExternal(url: string): Promise<void>;
}

const log = process.env[SYSTEM_BROWSER_LOG_ENV];
if (log === undefined || log === '') throw new Error(`The testkit Electron browser preload needs ${SYSTEM_BROWSER_LOG_ENV}`);
writeFileSync(log, '', { flag: 'a' });
const { shell } = createRequire(import.meta.url)('electron') as { shell?: ElectronShell };
if (shell !== undefined) {
  shell.openExternal = (url) => {
    appendFileSync(log, `${url}\n`);
    return Promise.resolve();
  };
}
