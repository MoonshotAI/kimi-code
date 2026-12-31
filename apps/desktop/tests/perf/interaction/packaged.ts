import { existsSync } from 'node:fs';
import { cp, mkdir, rm } from 'node:fs/promises';
import { basename, join } from 'node:path';

import { kimiCliEnv, TIMEOUTS, until } from '@moonshot-ai/testkit/fixtures';
import { KapClient } from '@moonshot-ai/testkit/kap';
import { _electron, type ElectronApplication, type Page } from '@playwright/test';

import { input } from './browser';
import type { Workload } from './fixture';

const LAUNCH_MS = 120_000;

export interface PackagedApp {
  readonly app: ElectronApplication;
  readonly page: Page;
  readonly started: number;
}

/** Starts an installed Kimi Code Desktop on the home of the test. It runs its own embedded server, as it does for users. */
export async function withPackagedApp<T>(executable: string, { home }: Workload, profile: string, run: (packaged: PackagedApp) => Promise<T>): Promise<T> {
  await mkdir(join(home.home, 'Downloads'), { recursive: true });
  const started = performance.now();
  const app = await _electron.launch({
    executablePath: executable,
    args: [`--user-data-dir=${join(home.root, profile)}`, '--lang=en-US', `--workspace=${home.workspace}`,
      '--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE 127.0.0.1, EXCLUDE localhost', ...(process.platform === 'linux' ? ['--no-sandbox', '--disable-gpu'] : [])],
    cwd: home.workspace,
    // Users have the session index, the tests turn it off by default.
    env: kimiCliEnv(home, { KIMI_CODE_PERSISTENCE_MINIDB_READMODEL: undefined, KIMI_DESKTOP_NO_SHELL_ENV: '1', ELECTRON_RUN_AS_NODE: undefined, LANG: 'en_US.UTF-8' }),
    timeout: LAUNCH_MS,
  });
  try {
    const page = await until('the main window', () => app.windows().find(window =>
      window.url().startsWith('app://renderer/') && !/^app:\/\/renderer\/(browser-|screenshot|pin|capture-host)/.test(window.url())), { timeoutMs: LAUNCH_MS });
    page.setDefaultTimeout(TIMEOUTS.server);
    // The welcome dialog of the first launch opens a little after the window is ready.
    await page.addLocatorHandler(page.getByRole('dialog', { name: 'Welcome to Kimi Code' }), dialog =>
      dialog.getByRole('button', { name: 'Skip', exact: true }).click());
    await input(page).waitFor({ timeout: LAUNCH_MS });
    await page.bringToFront();
    return await run({ app, page, started });
  } finally {
    await app.close();
  }
}

/** The server inside the app takes only requests that carry the secret of this launch, so it is read from one of them. */
export async function embeddedServer({ page }: PackagedApp, workspace: string) {
  // The address names the server too, but after a slow launch it no longer does.
  const origin = await page.evaluate(() => sessionStorage.getItem('kimi-desktop-server-origin'));
  if (!origin) throw new Error('The window does not name its server');
  const health = `${origin}/api/v1/healthz`;
  // Since 1.9.0 the server is a process of its own. The window can be ready before it answers, and it answers before the app adds the secret.
  const token = await until('a request of the window with the secret', async () => {
    const [request] = await Promise.all([
      page.waitForRequest(item => item.url() === health),
      page.evaluate(url => fetch(url).then(response => response.text()), health),
    ]);
    const { authorization = '' } = await request.allHeaders();
    return authorization.replace(/^Bearer /, '') || undefined;
  }, { timeoutMs: TIMEOUTS.server });
  return new KapClient({ origin: () => origin, token: () => token }, { workspace });
}

/** Keeps the data of the seeded home, so that every measurement starts from the same conversations. */
export async function keepData({ home }: Workload) {
  const saved = join(home.root, 'seeded');
  await cp(home.dataDir, saved, { recursive: true });
  return async () => {
    await rm(home.dataDir, { recursive: true, force: true, maxRetries: 20, retryDelay: 250 });
    await cp(saved, home.dataDir, { recursive: true });
  };
}

export function packagedAssets(executable: string) {
  const resources = process.platform === 'darwin' ? join(executable, '../../Resources') : join(executable, '../resources');
  const archive = join(resources, 'app.asar');
  if (!existsSync(archive)) throw new Error(`${basename(executable)} has no packaged application`);
  return [archive];
}
