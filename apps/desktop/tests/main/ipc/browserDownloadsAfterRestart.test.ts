import { mkdirSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { afterAll, expect, it, vi } from 'vitest';

vi.mock('electron', async () => (await import('../helpers/electronApp')).electron);
vi.mock('../../../src/main/diagnostics/log', () => ({
  log: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() },
  redactUrlForLog: (url: string) => url,
}));

import { saveBrowserRecords } from '../../../src/main/app/ui-state';
import { openMainWindow, startBrowserDesktop, startDownload } from '../helpers/browserDesktop';
import { desktop } from '../helpers/electronApp';

const { page, userData } = startBrowserDesktop();
afterAll(() => { rmSync(userData, { recursive: true, force: true }); });

it('starts a download again that the last run left unfinished, before any page is open', async () => {
  const savePath = join(userData, 'Downloads', 'report.csv');
  mkdirSync(join(userData, 'Downloads'), { recursive: true });
  saveBrowserRecords({
    history: [],
    downloads: [{ id: 'left-over', url: 'https://files.example/report.csv', filename: 'report.csv', savePath, state: 'progressing', receivedBytes: 2, totalBytes: 5, startedAt: 1_700_000_000_000 }],
  });
  const win = openMainWindow();
  expect(await page.browserGetDownloads()).toMatchObject([{ id: 'left-over', state: 'interrupted' }]);
  expect(await page.browserOpenDownload('left-over', 'retry')).toBe(true);
  expect(desktop.partition('persist:kimi-browser').downloadURL.mock.calls).toEqual([['https://files.example/report.csv']]);

  const item = startDownload(null, 'report.csv');
  expect([item.savePath, item.asked]).toEqual([savePath, false]);
  item.finish('completed');
  expect(await page.browserGetDownloads()).toMatchObject([{ id: 'left-over', state: 'completed', savePath }]);
  win.destroy();
});
