import { existsSync } from 'node:fs';
import { basename, dirname, join } from 'node:path';

import { FAKE_MCP_OAUTH_APPROVE, installedKimiCliEntry, kimiCliCommand, repoPath, TIMEOUTS, until, type NodeCommand, type TestHome } from '@moonshot-ai/testkit/fixtures';
import { chromium, test, webkit, type BrowserContext, type Page } from '@playwright/test';

import type { Diagnostics } from '../support/diagnostics';
import { recordMode } from '../support/replay';
import { StartupFailure, type Diagnostic, type KimiAccount, type ReopenState, type SecondClientDriver, type SignInEnding, type SurfaceLaunch, type WindowSize } from '../support/verbs';
import { productEnv } from './environment';
import { offlineStubs } from './offline';
import { LAN_HOSTNAME, LOOPBACK_AND_LAN_HOSTS, OFFLINE_NAMES, OFFLINE_NAMES_WITH_LAN_HOST, PageDriver, reasonOf, SERVER_TOKEN_DIALOG } from './page-driver';
import { OUTSIDE_THREADS } from './renderer';
import { cliRelease } from './release-build';
import { SecondTab } from './second-tab';
import { PageObserver } from './page-observer';
import { slowDownSocket, type ServerMessageGate } from './session-load-lag';
import { TerminalProcess } from './terminal-process';
import { dynamicPorts, workerWebPorts, type PortRange } from './web-port';

const ADDRESS = /^\s*Local:\s+(http:\/\/127\.0\.0\.1:(\d+)\/#token=\S+)\s*$/;
const TOKEN = /^\s*Token:\s+(\S+)\s*$/;
const SERVER_TERMINAL = { columns: 400, rows: 50 };
const VIEWPORTS: Readonly<Record<WindowSize, { readonly width: number; readonly height: number }>> = {
  normal: { width: 1440, height: 900 },
  narrow: { width: 390, height: 844 },
  tall: { width: 1440, height: 1200 },
  small: { width: 1024, height: 720 },
};

interface WebLaunch {
  readonly size: WindowSize;
  readonly home: TestHome;
  readonly account: KimiAccount | undefined;
  readonly port: string;
  readonly launch: number;
  readonly lastPrompt: string | undefined;
  readonly workspaceTrust: SurfaceLaunch['workspaceTrust'];
  readonly overLan: boolean;
  readonly typedToken: SurfaceLaunch['serverToken'];
  readonly withoutProject: boolean;
  readonly command: NodeCommand;
  readonly serverMessages: ServerMessageGate | undefined;
}

interface ServerAddress {
  readonly address: string;
  readonly port: string;
}

const NOTHING_BUT_LOOPBACK = { server: 'http://127.0.0.1:9', bypass: '127.0.0.1,localhost' };

function startServerProcess(home: TestHome, account: KimiAccount | undefined, port: string, workspaceTrust: SurfaceLaunch['workspaceTrust'], overLan: boolean, desktop: boolean, command: NodeCommand): Promise<TerminalProcess> {
  return TerminalProcess.start({
    label: 'kimi web',
    command,
    args: ['web', '--port', port, '--no-open', ...(overLan ? ['--allowed-host', LAN_HOSTNAME] : [])],
    cwd: home.workspace,
    env: productEnv(home, account, { FORCE_COLOR: '0', ...(desktop ? { KIMI_CODE_CORS_ORIGINS: 'app://renderer' } : {}), ...(workspaceTrust === undefined ? {} : { KIMI_CODE_TRUST_WORKSPACE: undefined }) }),
    logDir: home.root,
    fetchStubs: offlineStubs(),
    ...SERVER_TERMINAL,
  });
}

async function addressOf(server: TerminalProcess, diagnostics: Diagnostics): Promise<ServerAddress> {
  const line = await server.waitForLine((text) => ADDRESS.test(text), 'the address of the web interface');
  const [, address, port] = ADDRESS.exec(line) ?? [];
  if (address === undefined || port === undefined) throw new Error(`The web server printed an address the driver could not read: ${line}`);
  diagnostics.remember(address);
  return { address, port };
}

async function tokenOf(server: TerminalProcess): Promise<string> {
  const line = await server.waitForLine((text) => TOKEN.test(text), 'the server token kimi web prints');
  const [, token] = TOKEN.exec(line) ?? [];
  if (token === undefined) throw new Error(`kimi web printed a token line the driver could not read: ${line}`);
  return token;
}

export interface DesktopServer {
  readonly origin: string;
  readonly credential: string;
  readonly corrected: boolean;
  stop(): Promise<void>;
  start(watch: () => () => boolean): Promise<void>;
  close(): Promise<void>;
}

function withoutToken(address: string): string {
  return `${new URL(address).origin}/`;
}

function onLanHost(address: string): string {
  const url = new URL(address);
  url.hostname = LAN_HOSTNAME;
  return url.toString();
}

export class WebPageCheckFailure extends Error {}

class WebDriver extends PageDriver {
  private server: TerminalProcess;
  private readonly stoppedServers: TerminalProcess[] = [];
  private stopped = false;
  private readonly home: TestHome;
  private readonly account: KimiAccount | undefined;
  private readonly port: string;
  private readonly reopening: boolean;
  private readonly lastPrompt: string | undefined;
  private readonly workspaceTrust: SurfaceLaunch['workspaceTrust'];
  private readonly overLan: boolean;
  private readonly typedToken: SurfaceLaunch['serverToken'];
  private readonly withoutProject: boolean;
  private readonly command: NodeCommand;
  private readonly serverMessages: ServerMessageGate | undefined;
  private open = true;
  private size: WindowSize;

  constructor(server: TerminalProcess, context: BrowserContext, private readonly filter: Diagnostics, picture: PageObserver, { size, home, account, port, launch, lastPrompt, workspaceTrust, overLan, typedToken, withoutProject, command, serverMessages }: WebLaunch) {
    super(context, home.root, 'web', launch, account, overLan ? LOOPBACK_AND_LAN_HOSTS : undefined, picture);
    this.size = size;
    this.server = server;
    this.home = home;
    this.account = account;
    this.port = port;
    this.reopening = launch > 1;
    this.lastPrompt = lastPrompt;
    this.workspaceTrust = workspaceTrust;
    this.overLan = overLan;
    this.typedToken = typedToken;
    this.withoutProject = withoutProject;
    this.command = command;
    this.serverMessages = serverMessages;
  }

  holdServerMessages(): Promise<void> {
    this.serverMessageGate('holdServerMessages()').hold();
    return Promise.resolve();
  }

  releaseServerMessages(): Promise<void> {
    this.serverMessageGate('releaseServerMessages()').release();
    return Promise.resolve();
  }

  private serverMessageGate(verb: string): ServerMessageGate {
    if (this.serverMessages === undefined) {
      throw new Error(`${verb} needs a scenario that sets serverMessagesCanBeHeld; without it what the server sends goes straight to the page.`);
    }
    return this.serverMessages;
  }

  async forDesktop(corrected: boolean): Promise<DesktopServer> {
    return {
      origin: `http://127.0.0.1:${this.port}`,
      credential: await tokenOf(this.server),
      corrected,
      stop: () => this.stopServer(),
      start: (watch) => this.restartService(watch, true),
      close: async () => {
        try {
          await this.close();
          const violations = await this.networkViolations();
          if (violations.length) throw new Error(violations.join('\n'));
        } finally {
          await this.kill();
        }
      },
    };
  }

  async stopServer(): Promise<void> {
    if (this.stopped) throw new Error(`stopServer() found kimi web already stopped; start it again with startServer().\n${this.describe()}`);
    if (this.server.exited) throw new Error(`The web server exited before the user stopped it.\n${this.describe()}`);
    if (!(await this.idle())) {
      throw new Error(`stopServer() needs an idle product: a user lets the turn end, or stops it, and answers any approval before stopping kimi web.\n${this.describe()}`);
    }
    this.assertKeepablePort('stopServer() would bring kimi web back with startServer()');
    await this.interruptServer('stopServer()');
    this.stopped = true;
  }

  startServer(): Promise<void> {
    return this.restartService(() => this.watchReconnect(), false);
  }

  private async restartService(watch: () => () => boolean, desktop: boolean): Promise<void> {
    if (!this.stopped) throw new Error(`startServer() found kimi web still running on port ${this.port}; stop it first with stopServer().\n${this.describe()}`);
    const reconnected = watch();
    this.stoppedServers.push(this.server);
    this.server = await startServerProcess(this.home, this.account, this.port, this.workspaceTrust, this.overLan, desktop, this.command);
    this.stopped = false;
    const { port } = await addressOf(this.server, this.filter);
    if (port !== this.port) {
      throw new Error(
        `startServer() started kimi web on port ${port} instead of ${this.port}, so the open page cannot reach it. Another process probably took the port.\n${this.describe()}`,
      );
    }
    try {
      await until('the open page to reconnect to kimi web', () => (reconnected() ? true : undefined), { timeoutMs: TIMEOUTS.server });
    } catch (cause) {
      throw new Error(`startServer() started kimi web again, but the open page did not reconnect to it by itself; a user would have to reload the page.\n${this.describe()}`, {
        cause,
      });
    }
  }

  sendWithoutServer(text: string): Promise<void> {
    return this.sendUnanswered(text);
  }

  override async signIn(ending: SignInEnding = 'signed-in'): Promise<void> {
    if (ending === 'cancelled') {
      throw new Error(
        "signIn('cancelled') cannot run on web: the browser that shows kimi web opens the verification page itself, and the fake account approves the sign-in as soon as the page loads, so the user never gets to close the dialog first. Leave web out of this scenario with except.",
      );
    }
    await super.signIn(ending);
  }


  reopenState(): ReopenState {
    this.assertKeepablePort('restart() would reopen the web UI');
    return { port: this.port, size: this.size };
  }

  private assertKeepablePort(plan: string): void {
    const { low, high } = dynamicPorts();
    const port = Number(this.port);
    if (port >= low && port <= high) {
      throw new Error(
        `${plan} on port ${this.port}, inside the range ${low}–${high} this machine hands to any process that asks for a free port, so another process can take it while the product is closed and the page could not come back on the same origin.`,
      );
    }
  }

  async resize(size: WindowSize): Promise<void> {
    const { width, height } = VIEWPORTS[this.size];
    if (size === this.size) throw new Error(`resize() found the window already ${size} (${width}×${height}); resize it to the other size.`);
    await this.resizeWindow(VIEWPORTS[size]);
    this.size = size;
  }

  reloadPage(): Promise<void> {
    return this.reloadWindow();
  }

  async ready(address: string): Promise<void> {
    let starting = true;
    const crashed = this.server.closed.then(() => {
      if (starting) throw new Error('The web server exited while the page was getting ready.');
    });
    try {
      await Promise.race([this.prepare(address), crashed]);
    } finally {
      starting = false;
    }
  }

  async startupFailure(error: unknown): Promise<Error> {
    const page = await this.readPage();
    const diagnostics = await this.diagnostics();
    const state = this.describe();
    await this.kill();
    return new StartupFailure(error, diagnostics, [`The Web interface did not become ready: ${reasonOf(error)}`, page, state].join('\n'), await this.recordings());
  }

  async close(): Promise<void> {
    if (this.server.exited) throw new Error(`${this.serverGone('before the scenario closed it')}\n${this.describe()}`);
    await this.leave();
    await this.shutDown();
  }

  async quitDuringTurn(): Promise<void> {
    if (this.server.exited) throw new Error(`${this.serverGone('before the user quit it')}\n${this.describe()}`);
    await this.leaveDuringTurn();
    await this.shutDown();
  }

  private serverGone(when: string): string {
    return this.stopped
      ? `kimi web was still stopped ${when}; start it again with startServer().`
      : `The web server exited ${when}.`;
  }

  private async shutDown(): Promise<void> {
    this.open = false;
    await this.context.close();
    if (this.server.exited) throw new Error(`The web server exited while the browser was closing.\n${this.describe()}`);
    await this.interruptServer('The web server');
    const problems = this.pageProblems();
    if (problems.length > 0) throw new WebPageCheckFailure(`${problems.join('\n')}\n${this.describe()}`);
  }

  private async interruptServer(who: string): Promise<void> {
    this.server.interrupt();
    let exit;
    try {
      exit = await until('the web server to exit', () => this.server.exit(), { timeoutMs: TIMEOUTS.wait });
    } catch (cause) {
      throw new Error(`${who} did not see kimi web exit after the user pressed Ctrl+C in its terminal.\n${this.describe()}`, { cause });
    }
    if (exit.code !== 0) {
      throw new Error(`kimi web exited with code ${String(exit.code)} and signal ${String(exit.signal)} after the user pressed Ctrl+C in its terminal.\n${this.describe()}`);
    }
  }

  async kill(): Promise<void> {
    this.open = false;
    await this.context.close().catch(() => undefined);
    if (!this.server.exited) await this.server.forceKill();
  }

  processId(): number | undefined {
    return this.server.exited ? undefined : this.server.pid;
  }

  async networkViolations(): Promise<readonly string[]> {
    const servers = [...this.stoppedServers, this.server];
    return [...(await Promise.all(servers.map((server) => server.networkViolations()))).flat(), ...this.beyond];
  }

  async diagnostics(): Promise<readonly Diagnostic[]> {
    if (this.open) await this.readPage();
    await this.saveTrace();
    return [...this.pageDiagnostics(), { name: 'web-session', body: this.describe() }];
  }

  async openSecondClient(): Promise<SecondClientDriver> {
    const address = this.shownAddress();
    const original = this.window();
    const size = await original.conversationSize();
    return SecondTab.open(await this.context.newPage(), address, this.home.workspace, size, original);
  }

  private async prepare(address: string): Promise<void> {
    await this.startTrace();
    const page = await this.context.newPage();
    this.show(page, this.home.workspace, () => Promise.resolve(page));
    await page.goto(this.typedToken ? withoutToken(address) : address, { timeout: TIMEOUTS.server });
    if (this.overLan) await this.expectInsecureContext(page);
    if (this.typedToken && !this.reopening) await this.enterServerToken(page, await tokenOf(this.server), this.typedToken === 'corrected');
    if (this.reopening) {
      try {
        await page.getByRole('status', { name: 'Connecting…' }).first().waitFor({ state: 'hidden', timeout: TIMEOUTS.server });
        await page.getByRole('combobox', { name: 'Message input' }).and(page.locator(OUTSIDE_THREADS)).waitFor({ state: 'visible', timeout: TIMEOUTS.server });
        await this.awaitResumed(this.lastPrompt);
      } catch (error) {
        if (this.typedToken && (await page.getByRole('dialog', { name: SERVER_TOKEN_DIALOG }).isVisible())) {
          throw new Error(`The Web UI asked for the server token again after kimi web restarted, although the user typed it in this browser before.\n${this.describe()}`, { cause: error });
        }
        throw error;
      }
      return;
    }
    if (await this.keepWelcomeForSignIn(page, () => this.finishStartup(page))) return;
    await this.skipWelcome(page);
    await this.finishStartup(page);
  }

  private async expectInsecureContext(page: Page): Promise<void> {
    const cdp = await this.context.newCDPSession(page);
    try {
      const { frameTree } = await cdp.send('Page.getFrameTree');
      const context = frameTree.frame.secureContextType;
      if (context !== 'InsecureScheme') {
        throw new Error(`The page at ${page.url()} is a ${context} context, but a user who opens kimi web by a LAN host name over plain HTTP gets an insecure one, so this run would not cover what it is for.`);
      }
    } finally {
      await cdp.detach();
    }
  }

  protected openedInBrowser(): readonly string[] {
    return this.context.pages().map((page) => page.url());
  }

  protected visitSignInPage(): Promise<void> {
    return Promise.resolve();
  }

  protected async leaveSignInPage(url: string): Promise<void> {
    for (const page of this.context.pages()) if (page.url() === url) await page.close();
  }

  protected async titleInBrowser(url: string): Promise<string> {
    return (await this.browserPage(url)).title();
  }

  protected async approveInBrowser(url: string): Promise<void> {
    const page = await this.browserPage(url);
    const origin = new URL(url).origin;
    await page.getByRole('button', { name: FAKE_MCP_OAUTH_APPROVE, exact: true }).click({ timeout: TIMEOUTS.wait });
    await page.waitForURL((landed) => landed.origin !== origin, { waitUntil: 'load', timeout: TIMEOUTS.server });
    await page.close();
  }

  protected async closeInBrowser(url: string): Promise<void> {
    await (await this.browserPage(url)).close();
  }

  private async browserPage(url: string): Promise<Page> {
    const page = this.context.pages().find((candidate) => candidate.url() === url);
    if (page === undefined) throw new Error(`The browser has no page at ${url}; its pages are at ${JSON.stringify(this.context.pages().map((candidate) => candidate.url()))}.`);
    await page.waitForLoadState('load', { timeout: TIMEOUTS.server });
    return page;
  }

  private async finishStartup(page: Page): Promise<void> {
    await page.getByRole('status', { name: 'Connecting…' }).first().waitFor({ state: 'hidden', timeout: TIMEOUTS.server });
    if (!this.withoutProject) {
      await this.addProject(page);
      await page.getByRole('button', { name: basename(this.home.workspace), exact: true }).waitFor({ state: 'visible', timeout: TIMEOUTS.server });
      if (this.workspaceTrust === 'trust') await this.trustWorkspace(page);
    }
    await page.getByRole('combobox', { name: 'Message input' }).and(page.locator(OUTSIDE_THREADS)).waitFor({ state: 'visible', timeout: TIMEOUTS.server });
  }

  private async addProject(page: Page): Promise<void> {
    await page.getByRole('button', { name: 'New Project', exact: true }).click({ timeout: TIMEOUTS.wait });
    const project = page.getByRole('dialog', { name: 'New project' });
    await project.getByRole('button', { name: 'Click to add folders you can read and write' }).click({ timeout: TIMEOUTS.wait });
    const folders = page.getByRole('dialog', { name: 'Add project' });
    const path = folders.getByRole('combobox', { name: 'Path or folder search' });
    await until('the folder picker to show where it starts', async () => ((await path.inputValue({ timeout: TIMEOUTS.wait })) === '' ? undefined : true), {
      timeoutMs: TIMEOUTS.server,
    });
    await path.fill(this.home.workspace, { timeout: TIMEOUTS.wait });
    await folders.getByRole('button', { name: 'Add', exact: true }).click({ timeout: TIMEOUTS.wait });
    await folders.getByRole('button', { name: 'Add folder (1)', exact: true }).click({ timeout: TIMEOUTS.wait });
    await folders.waitFor({ state: 'hidden', timeout: TIMEOUTS.server });
    await project.getByRole('button', { name: 'Create', exact: true }).click({ timeout: TIMEOUTS.wait });
    await project.waitFor({ state: 'hidden', timeout: TIMEOUTS.server });
  }

  private describe(): string {
    return [...this.stoppedServers.map((server) => `stopped earlier: ${server.describe()}`), this.server.describe(), this.describePage()].join('\n');
  }
}

function launchPort(reopen: SurfaceLaunch['reopen'], ownPorts: PortRange): string {
  const previous = reopen?.state.port;
  if (previous === undefined) return String(ownPorts.low);
  if (reopen?.anotherPort !== true) return previous;
  const count = ownPorts.high - ownPorts.low + 1;
  return String(ownPorts.low + ((Number(previous) - ownPorts.low + 1) % count));
}

export async function startWeb({ home, reopen, workspaceTrust, kimiAccount, variant, serverToken, withoutProject, sessionLoadLagMs, serverMessageGapMs, serverMessagesCanBeHeld, releaseChannel }: SurfaceLaunch, diagnostics: Diagnostics, desktop = false): Promise<WebDriver> {
  const installed = installedKimiCliEntry();
  const root = installed === undefined ? repoPath('apps', 'kimi-code') : dirname(dirname(installed));
  const assets = join(root, 'web-dist', 'index.html');
  if (!existsSync(assets)) {
    if (installed !== undefined) throw new Error(`Installed CLI is missing ${assets}`);
    throw new Error(`${assets} does not exist; build the web assets first with "pnpm sync:web".`);
  }
  const ownPorts = workerWebPorts(test.info().parallelIndex);
  const wanted = reopen === undefined ? undefined : launchPort(reopen, ownPorts);
  const overLan = variant === 'insecure-origin';
  const command = releaseChannel === undefined ? kimiCliCommand() : await cliRelease(home, releaseChannel);
  const inWebKit = variant === 'webkit';
  const server = await startServerProcess(home, kimiAccount, wanted ?? String(ownPorts.low), workspaceTrust, overLan, desktop, command);
  let context: BrowserContext | undefined;
  let driver: WebDriver | undefined;
  try {
    const { address, port } = await addressOf(server, diagnostics);
    if (wanted !== undefined && port !== wanted) {
      throw new Error(
        reopen?.anotherPort === true
          ? `The web server reopened on port ${port} instead of ${wanted}, the other port this worker keeps for it. Another process probably took that port.`
          : `The restarted web server listens on port ${port} instead of ${wanted}, so the page would open on a different origin and lose the browser state a returning user keeps. Another process probably took the port.`,
      );
    }
    if (Number(port) < ownPorts.low || Number(port) > ownPorts.high) {
      throw new Error(
        `The web server listens on port ${port}, outside ports ${ownPorts.low}–${ownPorts.high} that this worker keeps: other programs hold all of them, and a port past them belongs to another worker, which could take it while this one restarts.`,
      );
    }
    const size = reopen?.state.size ?? 'normal';
    context = await (inWebKit ? webkit : chromium).launchPersistentContext(join(home.root, 'web-profile'), {
      ...(inWebKit ? { proxy: NOTHING_BUT_LOOPBACK, env: { ...process.env, CHARSET: 'UTF-8' } } : { args: overLan ? OFFLINE_NAMES_WITH_LAN_HOST : [OFFLINE_NAMES] }),
      headless: process.env['E2E_HEADED'] !== '1',
      timeout: TIMEOUTS.server,
      locale: 'en-US',
      viewport: VIEWPORTS[size],
      ...(recordMode() === 'on' ? { recordVideo: { dir: join(home.root, `web-${reopen?.launch ?? 1}-video`), size: VIEWPORTS[size] } } : {}),
    });
    const serverMessages = slowDownSocket(context, { subscribeLagMs: sessionLoadLagMs, serverMessageGapMs, serverMessagesCanBeHeld });
    const picture = await PageObserver.attach(context);
    driver = new WebDriver(server, context, diagnostics, picture, { size, home, account: kimiAccount, port, launch: reopen?.launch ?? 1, lastPrompt: reopen?.lastPrompt, workspaceTrust, overLan, typedToken: serverToken, withoutProject: withoutProject === true, command, serverMessages });
    await driver.ready(overLan ? onLanHost(address) : address);
    return driver;
  } catch (error) {
    if (driver !== undefined) throw await driver.startupFailure(error);
    const state = server.describe();
    await context?.close().catch(() => undefined);
    if (!server.exited) await server.forceKill();
    throw new StartupFailure(error, [{ name: 'web-server', body: state }], `${reasonOf(error)}\n${state}`);
  }
}
