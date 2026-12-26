import { mkdir } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

import { kimiCliEnv, NETWORK_GUARD_PRELOAD, networkGuardEnv, readNetworkViolations, until, TIMEOUTS } from '@moonshot-ai/testkit/fixtures';
import { _electron, chromium, type Locator, type Page } from '@playwright/test';
import { expect } from 'vitest';

import { offlineStubs } from '../../../../../tests/e2e/surfaces/offline';

import type { Session } from './fixture';

const offline = '--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE 127.0.0.1, EXCLUDE localhost';

export function input(page: Page) {
  return page.getByRole('combobox', { name: 'Message input' });
}

export async function waitForFeedback(locator: Locator, state: 'visible' | 'hidden' = 'visible') {
  await until(`${locator.toString()} to be ${state}`, () => state === 'visible' ? locator.isVisible() : locator.isHidden(),
    { timeoutMs: TIMEOUTS.server });
}

async function interact<T>(page: Page, run: (page: Page) => Promise<T>) {
  const errors: string[] = [];
  page.on('pageerror', error => errors.push(error.name));
  page.setDefaultTimeout(TIMEOUTS.server);
  const skip = page.getByRole('button', { name: 'Skip', exact: true });
  await waitForFeedback(skip);
  await skip.click();
  await waitForFeedback(skip, 'hidden');
  await waitForFeedback(input(page));
  await page.bringToFront();
  await page.waitForFunction(() => document.visibilityState === 'visible' && document.hasFocus());
  const result = await run(page);
  expect(errors).toEqual([]);
  return result;
}

let launches = 0;

type Run<T> = (page: Page, memoryMb: () => Promise<number>) => Promise<T>;

async function desktop<T>({ server, home, entry, env }: Session, run: Run<T>) {
  const root = resolve(entry, '../../../desktop');
  const launch = launches++;
  const desktopHome = join(home.root, `desktop-home-${launch}`);
  const log = join(home.root, `desktop-network-${launch}.log`);
  await mkdir(desktopHome);
  await mkdir(join(home.home, 'Downloads'), { recursive: true });
  const app = await _electron.launch({
    args: ['-r', fileURLToPath(NETWORK_GUARD_PRELOAD), ...(process.platform === 'linux' ? ['--disable-gpu'] : []), root, `--user-data-dir=${join(home.root, `profile-${launch}`)}`,
      '--lang=en-US', `--workspace=${home.workspace}`, offline],
    cwd: home.workspace,
    env: {
      ...kimiCliEnv(home, {
        KIMI_SERVER_URL: server.origin, KIMI_CODE_HOME: desktopHome, KIMI_DESKTOP_E2E: '1', KIMI_DESKTOP_NO_SHELL_ENV: '1',
        ELECTRON_RUN_AS_NODE: undefined, LANG: 'en_US.UTF-8', ...env,
      }),
      ...networkGuardEnv(log, offlineStubs()),
    },
    timeout: TIMEOUTS.server,
  });
  try {
    if (launch === 0) process.stdout.write(`GPU ${JSON.stringify(await app.evaluate(({ app: electron }) => electron.getGPUFeatureStatus()))}\n`);
    const page = await until('the desktop workspace', () => app.windows().find(window =>
      window.url().startsWith('app://renderer/') && !/^app:\/\/renderer\/(browser-|screenshot|pin|capture-host)/.test(window.url())),
    { timeoutMs: TIMEOUTS.server });
    await page.waitForLoadState('domcontentloaded');
    const dialog = page.getByRole('dialog', { name: 'Server token required' });
    await waitForFeedback(dialog);
    await dialog.getByPlaceholder('Token').fill(server.token);
    await dialog.getByRole('button', { name: 'Connect' }).click();
    await waitForFeedback(dialog, 'hidden');
    const window = await app.browserWindow(page);
    const pid = await window.evaluate(view => view.webContents.getOSProcessId());
    const memoryMb = async () => {
      const kib = await app.evaluate(({ app: electron }, id) => electron.getAppMetrics().find(row => row.pid === id)?.memory.workingSetSize, pid);
      if (!kib) throw new Error('No memory reading for the window');
      return kib / 1024;
    };
    return await interact(page, current => run(current, memoryMb));
  } finally {
    await app.close();
    expect(await readNetworkViolations(log)).toEqual([]);
  }
}

export async function withRenderer<T>(session: Session, run: Run<T>): Promise<T> {
  if (process.env['PERF_SURFACE'] === 'desktop') return desktop(session, run);
  const { server } = session;
  const browser = await chromium.launch({ args: [offline, '--proxy-server=direct://'] });
  try {
    const page = await browser.newPage({ viewport: { width: 1440, height: 1180 }, locale: 'en-US' });
    await page.route('**/*', route => {
      const url = new URL(route.request().url());
      return url.origin === server.origin || ['blob:', 'data:'].includes(url.protocol) ? route.continue() : route.abort();
    });
    await page.goto(`${server.origin}/#token=${server.token}`);
    return await interact(page, current => run(current, () => Promise.reject(new Error('Memory is read from the desktop app only'))));
  } finally {
    await browser.close();
  }
}

export async function switchTo(page: Page, id: string, message: string, expectedDraft?: string) {
  const row = page.locator(`[data-session-id="${id}"] .t`);
  await row.waitFor();
  const start = performance.now();
  await row.click();
  await page.waitForURL(url => url.pathname.includes(id) || url.hash.includes(id));
  await waitForFeedback(page.getByText(message, { exact: false }).last());
  if (expectedDraft !== undefined) {
    await page.waitForFunction(text => {
      const editor = document.querySelector<HTMLElement>('[role="combobox"][aria-label="Message input"]');
      return editor !== null && editor.getClientRects().length > 0 && editor.innerText.trim() === text;
    }, expectedDraft);
    await page.evaluate(() => new Promise<void>(resolve => requestAnimationFrame(() => resolve())));
    expect((await input(page).innerText()).trim()).toBe(expectedDraft);
  }
  return performance.now() - start;
}
