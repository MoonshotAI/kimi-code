import { randomUUID } from 'node:crypto';
import { existsSync } from 'node:fs';
import { mkdir, readFile } from 'node:fs/promises';
import { basename, join, sep } from 'node:path';
import { fileURLToPath } from 'node:url';

import { ELECTRON_BROWSER_PRELOAD, killProcessTree, NETWORK_GUARD_PRELOAD, networkGuardEnv, readNetworkViolations, repoPath, STALL_PRELOAD, stallWatchEnv, systemBrowserEnv, TIMEOUTS, until, WaitTimeoutError, type TestHome } from '@moonshot-ai/testkit/fixtures';
import { _electron, errors, type ElectronApplication, type Frame, type Page } from '@playwright/test';

import { ShutdownObserver } from '../support/desktop-shutdown';
import { recordMode } from '../support/replay';
import { StartupFailure, type BrowserControl, type Diagnostic, type KimiAccount, type PageDialogAnswerer, type ReopenState, type SitePermissionSetting, type SurfaceDriver, type SurfaceLaunch, type TerminalCloseAnswer } from '../support/verbs';
import { selectedWindowsBash, sinceLastLaunch } from '../support/windows-desktop';
import type { DesktopServer } from './web';
import { DesktopNotices } from './desktop-notices';
import { productEnv } from './environment';
import type { NoticeWindow } from './notices';
import { offlineStubs } from './offline';
import { OFFLINE_NAMES, PageDriver, reasonOf } from './page-driver';
import { OUTSIDE_THREADS } from './renderer';
import { desktopRelease, RELEASE_ENV } from './release-build';
import { approveAuthorizationPage, authorizationPageTitle, browserLogOf, loadSignInPage, openedIn } from './system-browser';

const MAIN_PAGE = 'app://renderer/';
const SCREEN_PAGE = 'data:';
const SERVER_FAILED = 'Failed to start the local server';
const RETRY_CONNECTION = 'Retry connection';
const MENU_OVERLAY = 'app://renderer/browser-overlay.html';
const AUXILIARY_PAGES = /^app:\/\/renderer\/(?:browser-overlay|browser-control|screenshot|pin|capture-host)\b/;
const OUTPUT_TAIL = 64 * 1024;

export function findMenuOverlayWindow<T extends { isClosed(): boolean; url(): string }>(windows: readonly T[]): T | undefined {
  return windows.find((candidate) => !candidate.isClosed() && candidate.url() === MENU_OVERLAY);
}

interface DesktopLaunch {
  readonly launch: number;
  readonly lastPrompt: string | undefined;
  readonly workspaceTrust: SurfaceLaunch['workspaceTrust'];
  readonly account: KimiAccount | undefined;
  readonly serverFolderTaken: boolean;
  readonly external: DesktopServer | undefined;
}

class DesktopDriver extends PageDriver {
  readonly processExit: Promise<number>;
  private readonly app: ElectronApplication;
  private readonly child: ReturnType<ElectronApplication['process']>;
  private readonly workspace: string;
  private readonly networkLog: string;
  private readonly desktopLog: string;
  private readonly launchNumber: number;
  private readonly reopening: boolean;
  private readonly lastPrompt: string | undefined;
  private readonly workspaceTrust: SurfaceLaunch['workspaceTrust'];
  private readonly browserLog: string;
  private readonly serverFolderTaken: boolean;
  private readonly external: DesktopServer | undefined;
  private readonly notices: DesktopNotices;
  private failurePage: Page | undefined;
  private output = '';
  private shutdown: ShutdownObserver | undefined;
  private exit: { readonly code: number | null; readonly signal: string | null } | undefined;

  constructor(app: ElectronApplication, home: TestHome, networkLog: string, { launch, lastPrompt, workspaceTrust, account, serverFolderTaken, external }: DesktopLaunch) {
    super(app.context(), home.root, 'desktop', launch, account);
    this.browserLog = browserLogOf(home.root);
    this.desktopLog = join(external ? join(home.root, 'desktop-home') : home.dataDir, 'logs', 'kimi-code-desktop.log');
    this.launchNumber = launch;
    this.reopening = launch > 1;
    this.lastPrompt = lastPrompt;
    this.workspaceTrust = workspaceTrust;
    this.serverFolderTaken = serverFolderTaken;
    this.external = external;
    this.app = app;
    this.notices = new DesktopNotices(app);
    this.child = app.process();
    this.workspace = home.workspace;
    this.networkLog = networkLog;
    const collect = (chunk: Buffer): void => {
      this.output = (this.output + chunk.toString()).slice(-OUTPUT_TAIL);
    };
    this.child.stdout?.on('data', collect);
    this.child.stderr?.on('data', collect);
    this.processExit = new Promise((resolve) => {
      this.child.once('exit', (code, signal) => {
        this.exit = { code, signal };
        this.shutdown?.exited(code, signal);
        resolve(performance.now());
      });
    });
    this.child.once('close', () => this.shutdown?.processClosed());
  }

  async ready(): Promise<void> {
    await this.startTrace();
    if (this.serverFolderTaken) {
      await this.awaitStartupOutcome();
      return;
    }
    const page = await this.wait('the main window to open', () =>
      this.app.windows().find((candidate) => candidate.url().startsWith(MAIN_PAGE) && !AUXILIARY_PAGES.test(candidate.url())),
    );
    await this.enter(page);
  }

  async expectStartupFailure(reason: string): Promise<void> {
    const page = this.failurePage;
    if (page === undefined) {
      throw new Error(`expectStartupFailure() expected the page that says "${SERVER_FAILED}", but the Desktop app started its local server and shows its main window.\n${this.describe()}`);
    }
    const text = await page.locator('body').innerText({ timeout: TIMEOUTS.wait });
    const said = reason.replaceAll('/', sep);
    if (!text.includes(said)) {
      throw new Error(`expectStartupFailure() found the failure page, but it does not say ${JSON.stringify(said)}; it says:\n${text}`);
    }
    if (!(await page.getByRole('link', { name: RETRY_CONNECTION, exact: true }).isVisible())) {
      throw new Error(`expectStartupFailure() found the failure page, but it offers no "${RETRY_CONNECTION}"; it says:\n${text}`);
    }
  }

  async retryConnection(): Promise<void> {
    const page = this.failurePage;
    if (page === undefined) throw new Error(`retryConnection() needs the page that says "${SERVER_FAILED}", but the Desktop app shows its main window.\n${this.describe()}`);
    const retry = page.getByRole('link', { name: RETRY_CONNECTION, exact: true });
    if (!(await retry.isVisible())) throw new Error(`retryConnection() found no "${RETRY_CONNECTION}" on the failure page.\n${this.describe()}`);
    let navigations = 0;
    const count = (frame: Frame): void => {
      if (frame === page.mainFrame()) navigations += 1;
    };
    page.on('framenavigated', count);
    let outcome: 'started' | 'failed';
    try {
      await retry.click({ timeout: TIMEOUTS.wait });
      outcome = await until(
        'the Desktop app to load its main window or show the failure page again',
        async () => {
          if (navigations > 0 && (await this.showsServerFailure(page))) return 'failed' as const;
          return page.url().startsWith(MAIN_PAGE) && (await this.serverStarted()) ? ('started' as const) : undefined;
        },
        { timeoutMs: TIMEOUTS.server },
      );
    } catch (cause) {
      if (!(cause instanceof WaitTimeoutError) && !(cause instanceof errors.TimeoutError)) throw cause;
      throw new Error(`retryConnection() clicked "${RETRY_CONNECTION}", but the Desktop app neither started its local server nor showed the failure page again.\n${this.describe()}`, { cause });
    } finally {
      page.off('framenavigated', count);
    }
    if (outcome === 'failed') {
      const text = await page.locator('body').innerText({ timeout: TIMEOUTS.wait });
      throw new Error(`retryConnection() clicked "${RETRY_CONNECTION}", but the local server failed to start again; the page says:\n${text}`);
    }
    this.failurePage = undefined;
    await this.enter(page);
  }

  private async awaitStartupOutcome(): Promise<void> {
    const page = await this.wait('the main window to open', () =>
      this.app.windows().find((candidate) => (candidate.url().startsWith(SCREEN_PAGE) || candidate.url().startsWith(MAIN_PAGE)) && !AUXILIARY_PAGES.test(candidate.url())),
    );
    this.showScreen(page);
    const outcome = await until(
      'the Desktop app to show the failure page or its main window',
      async () => {
        if (await this.showsServerFailure(page)) return 'failed' as const;
        return page.url().startsWith(MAIN_PAGE) && (await this.serverStarted()) ? ('started' as const) : undefined;
      },
      { timeoutMs: TIMEOUTS.server },
    );
    if (outcome === 'failed') this.failurePage = page;
    else await this.enter(page);
  }

  private async serverStarted(): Promise<boolean> {
    if (this.external) return true;
    const log = await readFile(this.desktopLog, 'utf8').catch(() => '');
    return sinceLastLaunch(log).includes('[startup] server-ready');
  }

  private showsServerFailure(page: Page): Promise<boolean> {
    return page.getByRole('heading', { name: SERVER_FAILED, exact: true }).isVisible();
  }

  private async enter(page: Page): Promise<void> {
    const expectedBash = process.env['E2E_EXPECT_WINDOWS_BASH'];
    if (expectedBash && !this.external) {
      const selection = await until('Desktop to log the Windows Bash this launch selected', async () => selectedWindowsBash(await readFile(this.desktopLog, 'utf8')), { timeoutMs: TIMEOUTS.server });
      const expected = `bundled=${expectedBash === 'fallback'} source=${expectedBash} `;
      if (!selection.includes(expected)) throw new Error(`Expected Windows Bash ${expected.trim()}, got ${selection}`);
    }
    this.show(page, this.workspace, () => this.wait('the window that shows menus', () => findMenuOverlayWindow(this.app.windows())));
    await page.waitForLoadState('domcontentloaded', { timeout: TIMEOUTS.server });
    if (!this.reopening) {
      if (this.external) await this.enterServerToken(page, this.external.credential, this.external.corrected);
      if (this.workspaceTrust === 'trust') await this.trustWorkspace(page);
      if (await this.keepWelcomeForSignIn(page, () => this.finishStartup(page))) return;
      await this.skipWelcome(page);
    }
    await this.finishStartup(page);
  }

  private async finishStartup(page: Page): Promise<void> {
    if (!this.reopening) {
      const name = basename(this.workspace);
      const workspaceButton = page.getByRole('button', { name, exact: true });
      await workspaceButton.or(this.window().projectWithActiveSession(name)).first().waitFor({ state: 'visible', timeout: TIMEOUTS.server });
    }
    await page.getByRole('status', { name: 'Connecting…' }).first().waitFor({ state: 'hidden', timeout: TIMEOUTS.server });
    await page.getByRole('combobox', { name: 'Message input' }).and(page.locator(OUTSIDE_THREADS)).waitFor({ state: 'visible', timeout: TIMEOUTS.server });
    if (this.reopening) await this.awaitResumed(this.lastPrompt);
  }

  protected override noticeWindows(): Promise<readonly NoticeWindow[]> {
    return this.notices.windows();
  }

  protected openedInBrowser(): readonly string[] {
    return openedIn(this.browserLog);
  }

  protected visitSignInPage(url: string): Promise<void> {
    return loadSignInPage(url);
  }

  protected leaveSignInPage(): Promise<void> {
    return Promise.resolve();
  }

  protected titleInBrowser(url: string): Promise<string> {
    return authorizationPageTitle(url);
  }

  protected approveInBrowser(url: string): Promise<void> {
    return approveAuthorizationPage(url);
  }

  protected closeInBrowser(): Promise<void> {
    return Promise.resolve();
  }

  reopenState(): ReopenState {
    return {};
  }

  private externalService(): DesktopServer {
    if (!this.external) throw new Error('Stopping the server independently of Desktop requires serverToken to connect to an external service.');
    return this.external;
  }

  async stopServer(): Promise<void> {
    if (!(await this.idle())) throw new Error('stopServer() needs an idle product.');
    await this.externalService().stop();
  }

  async startServer(): Promise<void> {
    await this.externalService().start(() => this.watchReconnect());
  }

  async sendWithoutServer(text: string): Promise<void> {
    this.externalService();
    await this.sendUnanswered(text);
  }

  importCliSession(title: string): Promise<void> {
    return this.window().importCliSession(title);
  }

  setBrowserControl(state: BrowserControl): Promise<void> {
    return this.switchBrowserControl(state === 'on');
  }

  setAgentDownloadLimit(limit: string): Promise<void> {
    return this.window().setAgentDownloadLimit(limit);
  }

  takeOverBrowser(): Promise<void> {
    return this.window().takeOverBrowser(() => this.app.windows());
  }

  answerUpload(choice: 'allow' | 'deny', file: string): Promise<void> {
    return this.window().answerUpload(() => this.app.windows(), choice, file);
  }

  expectPageDialog(message: string, answerer: PageDialogAnswerer): Promise<void> {
    return this.window().expectPageDialog(() => this.app.windows(), message, answerer);
  }

  answerPageDialog(message: string, button: string): Promise<void> {
    return this.window().answerPageDialog(() => this.app.windows(), message, button);
  }

  closeBrowserTab(title: string): Promise<void> {
    return this.window().closeBrowserTab(title);
  }

  setSitePermission(permission: string, setting: SitePermissionSetting): Promise<void> {
    return this.window().setSitePermission(() => this.app.windows(), permission, setting);
  }

  copyFromLinkedPage(link: string, button: string, copied: string): Promise<void> {
    return this.window().copyFromLinkedPage(() => this.app.windows(), link, button, copied);
  }

  deleteSiteData(): Promise<void> {
    return this.window().deleteSiteData(() => this.app.windows());
  }

  runInTerminal(command: string): Promise<void> {
    return this.window().runInTerminal(command);
  }

  expectTerminal(line: string): Promise<void> {
    return this.window().expectTerminal(line);
  }

  closeTerminal(answer?: TerminalCloseAnswer): Promise<void> {
    return this.window().closeTerminal(answer);
  }

  quoteTerminalOutput(line: string, text: string): Promise<void> {
    return this.window().quoteTerminalOutput(line, text);
  }

  async startupFailure(error: unknown): Promise<Error> {
    const page = await this.readPage();
    const diagnostics = await this.diagnostics();
    const state = this.describe();
    await this.kill();
    return new StartupFailure(error, diagnostics, [`The Desktop app did not become ready: ${reasonOf(error)}`, page, state].join('\n'), await this.recordings());
  }

  async close(): Promise<void> {
    if (this.exit !== undefined) throw new Error(`The Desktop app exited before the scenario closed it.\n${this.describe()}`);
    if (this.failurePage === undefined) await this.leave();
    else await this.saveTrace();
    await this.quit();
  }

  async quitDuringTurn(): Promise<void> {
    if (this.exit !== undefined) throw new Error(`The Desktop app exited before the user quit it.\n${this.describe()}`);
    await this.leaveDuringTurn();
    await this.quit();
  }

  private async quit(): Promise<void> {
    const shutdown = new ShutdownObserver(this.launchNumber, () => this.app.close());
    this.shutdown = shutdown;
    let exit;
    try {
      exit = await until('the Desktop app to exit', () => this.exit, { timeoutMs: TIMEOUTS.server });
    } catch (cause) {
      throw new Error(`The Desktop app did not exit after it was asked to quit.\n${this.describe()}`, { cause });
    }
    const stuck = await this.finishClosing(shutdown);
    const problems = [
      ...(exit.code === 0 ? [] : [`The Desktop app exited with code ${String(exit.code)} and signal ${String(exit.signal)}.`]),
      ...(stuck === undefined ? [] : [stuck]),
      ...this.pageProblems(),
    ];
    if (problems.length > 0) throw new Error(`${problems.join('\n')}\n${this.describe()}`);
  }

  async finishShutdown() {
    return this.shutdown?.finish();
  }

  async kill(): Promise<void> {
    if (this.exit === undefined) await this.forceExit();
    this.dropPipes();
  }

  processId(): number | undefined {
    return this.exit === undefined ? this.child.pid : undefined;
  }

  async networkViolations(): Promise<readonly string[]> {
    return [...(await readNetworkViolations(this.networkLog, 'The Desktop main process')), ...this.beyond];
  }

  async diagnostics(): Promise<readonly Diagnostic[]> {
    if (this.exit === undefined) await this.readPage();
    await this.saveTrace();
    return [...this.pageDiagnostics(), { name: 'desktop-session', body: this.describe() }];
  }

  private async forceExit(): Promise<void> {
    const pid = this.child.pid;
    if (pid !== undefined) killProcessTree(pid);
    try {
      await until('the Desktop app to exit after it was killed', () => this.exit, { timeoutMs: TIMEOUTS.wait });
    } catch {
      this.output = `${this.output}\nThe Desktop app did not exit after it was killed.`;
    }
  }

  private async finishClosing(shutdown: ShutdownObserver): Promise<string | undefined> {
    if (await this.within('closing the Desktop app to finish', () => shutdown.settled)) return undefined;
    const gone = await this.within("the Desktop app's own processes to exit", () => (this.ownProcessesAlive() ? undefined : true));
    if (!gone) return 'The Desktop app exited, but processes of its own were still running.';
    if (shutdown.settled) return undefined;
    this.output = `${this.output}\nThe app and its own processes exited before Playwright finished closing. Releasing inherited pipes.`;
    shutdown.releasingPipes();
    this.dropPipes();
    return undefined;
  }

  private async within(label: string, check: () => unknown): Promise<boolean> {
    try {
      await until(label, check, { timeoutMs: TIMEOUTS.wait });
      return true;
    } catch {
      return false;
    }
  }

  private ownProcessesAlive(): boolean {
    const pid = this.child.pid;
    if (pid === undefined) return false;
    try {
      process.kill(process.platform === 'win32' ? pid : -pid, 0);
      return true;
    } catch {
      return false;
    }
  }

  private dropPipes(): void {
    for (const pipe of this.child.stdio) pipe?.destroy();
  }

  private async wait<T>(label: string, check: () => T | undefined): Promise<Exclude<T, undefined>> {
    let outcome: { readonly value: Exclude<T, undefined> } | { readonly exited: true };
    try {
      outcome = await until(
        label,
        () => {
          const value = check();
          if (value !== undefined) return { value: value as Exclude<T, undefined> };
          return this.exit === undefined ? undefined : { exited: true as const };
        },
        { timeoutMs: TIMEOUTS.server },
      );
    } catch (cause) {
      throw new Error(`${reasonOf(cause)}\n${this.describe()}`, { cause });
    }
    if ('exited' in outcome) throw new Error(`The Desktop app exited while the test waited for ${label}.\n${this.describe()}`);
    return outcome.value;
  }

  private describe(): string {
    return [
      this.exit === undefined ? 'The Desktop app is still running.' : `The Desktop app exited with code ${String(this.exit.code)} and signal ${String(this.exit.signal)}.`,
      `Windows: ${this.exit === undefined ? this.app.windows().map((page) => page.url()).join(', ') : '(closed)'}`,
      this.describePage(),
      `Output:\n${this.output === '' ? '(empty)' : this.output}`,
    ].join('\n');
  }
}

export async function startDesktop({ home, reopen, workspaceTrust, kimiAccount, serverFolderTaken, localPages, releaseChannel }: SurfaceLaunch, external?: DesktopServer): Promise<SurfaceDriver<'desktop'>> {
  const desktop = repoPath('apps', 'desktop');
  for (const built of [join(desktop, 'out', 'main.cjs'), join(desktop, 'desktop-dist', 'index.html')]) {
    if (!existsSync(built)) throw new Error(`${built} does not exist; build the Desktop app first with "pnpm --filter kimi-code-app run build".`);
  }
  const appFolder = releaseChannel === undefined ? desktop : await desktopRelease(home, releaseChannel);
  const launch = reopen?.launch ?? 1;
  const downloads = {
    directory: join(home.home, 'Downloads'),
    receipt: join(home.root, `desktop-downloads-${randomUUID()}.txt`),
  };
  await mkdir(downloads.directory, { recursive: true });
  const networkLog = join(home.root, `desktop-network-${launch}.log`);
  const workspace = reopen === undefined ? [`--workspace=${home.workspace}`] : [];
  const softwareRendering = process.platform === 'linux' && process.env['E2E_DESKTOP_SOFTWARE_RENDERING'] === '1' ? ['--disable-gpu'] : [];
  const app = await _electron.launch({
    args: ['-r', fileURLToPath(NETWORK_GUARD_PRELOAD), '-r', fileURLToPath(ELECTRON_BROWSER_PRELOAD), '-r', fileURLToPath(STALL_PRELOAD), ...softwareRendering, appFolder, `--user-data-dir=${join(home.root, 'user-data')}`, '--lang=en-US', ...workspace, OFFLINE_NAMES],
    cwd: home.workspace,
    env: {
      ...productEnv(home, kimiAccount, {
        ...(releaseChannel === undefined ? {} : RELEASE_ENV),
        ...(external ? { KIMI_SERVER_URL: external.origin, KIMI_CODE_HOME: join(home.root, 'desktop-home') } : {}),
        ELECTRON_RUN_AS_NODE: undefined,
        LANG: 'en_US.UTF-8',
        KIMI_DESKTOP_E2E: process.env['E2E_HEADED'] === '1' ? '1' : 'quiet',
        KIMI_DESKTOP_NO_SHELL_ENV: '1',
        KIMI_DESKTOP_ENGINE_PROCESS: process.env['E2E_DESKTOP_ENGINE_PROCESS'] || undefined,
        KIMI_DESKTOP_UNSAFE_LOCAL_PAGES: localPages ? '1' : undefined,
        ...(workspaceTrust === undefined ? {} : { KIMI_CODE_TRUST_WORKSPACE: undefined }),
      }),
      ...networkGuardEnv(networkLog, offlineStubs()),
      ...stallWatchEnv(home.root, 'desktop'),
      ...systemBrowserEnv(browserLogOf(home.root), downloads),
    },
    timeout: TIMEOUTS.server,
    ...(recordMode() === 'on' ? { recordVideo: { dir: join(home.root, `desktop-${launch}-video`) } } : {}),
  });
  app.context().on('dialog', () => undefined);
  const driver = new DesktopDriver(app, home, networkLog, { launch, lastPrompt: reopen?.lastPrompt, workspaceTrust, account: kimiAccount, serverFolderTaken: serverFolderTaken === true, external });
  try {
    await driver.ready();
    const effective = await readFile(downloads.receipt, 'utf8');
    if (effective !== downloads.directory) throw new Error('Electron did not use the isolated Downloads directory.');
  } catch (error) {
    throw await driver.startupFailure(error);
  }
  return driver;
}
