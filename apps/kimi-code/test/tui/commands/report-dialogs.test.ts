import { BUSINESS_MEMBERSHIP_REVOKED_MESSAGE } from '@moonshot-ai/kimi-code-account';
import { isViewportTUI, Text, type Terminal } from '@moonshot-ai/pi-tui';
import { VirtualTerminal } from '@moonshot-ai/pi-tui/testing';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { DEFAULT_OAUTH_PROVIDER_NAME } from '#/constant/app';
import type { SlashCommandHost } from '#/tui/commands/dispatch';
import { showMcpServers, showStatusReport, showUsage } from '#/tui/commands/info';
import { UsagePanelComponent } from '#/tui/components/messages/usage-panel';
import { AuthFlowController, type AuthFlowHost } from '#/tui/controllers/auth-flow';
import { setLocale } from '#/tui/i18n';
import { createTUIState } from '#/tui/kimi-tui';
import { mountFooter, type TUIState } from '#/tui/tui-state';
import type { AppState, ManagedWorkspaceSummary } from '#/tui/types';

const WIDTH = 90;
const HEIGHT = 36;
const SPINNER = /[⠀-⣿]/;

afterEach(() => {
  setLocale('en');
});

interface Deferred<T> {
  readonly promise: Promise<T>;
  resolve(value: T): void;
}

function deferred<T>(): Deferred<T> {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((done) => {
    resolve = done;
  });
  return { promise, resolve };
}

function calls<T>(): { readonly pending: Deferred<T>[]; readonly next: () => Promise<T> } {
  const pending: Deferred<T>[] = [];
  return {
    pending,
    next: () => {
      const call = deferred<T>();
      pending.push(call);
      return call.promise;
    },
  };
}

function appState(fullscreen: boolean, managedWorkspace?: ManagedWorkspaceSummary): AppState {
  return {
    model: 'kimi',
    workDir: '/work/kimi',
    additionalDirs: [],
    sessionId: 'sess-1',
    permissionMode: 'manual',
    planMode: false,
    inputMode: 'prompt',
    swarmMode: false,
    towerMode: false,
    thinkingEffort: 'off',
    contextUsage: 0.25,
    contextTokens: 64_000,
    maxContextTokens: 256_000,
    isCompacting: false,
    isReplaying: false,
    streamingPhase: 'idle',
    streamingStartTime: 0,
    stepRetry: null,
    theme: 'dark',
    version: '0.0.0-test',
    editorCommand: null,
    notifications: { enabled: true, condition: 'unfocused' },
    upgrade: { autoInstall: true },
    transcript: { toolCallDensity: 'compact', thinking: 'grouped' },
    availableModels: { kimi: { provider: DEFAULT_OAUTH_PROVIDER_NAME, model: 'kimi', maxContextSize: 256_000 } },
    availableProviders: {},
    sessionTitle: null,
    mcpServersSummary: null,
    tuiMode: fullscreen ? 'fullscreen' : 'regular',
    copyOnSelect: false,
    ...(managedWorkspace === undefined ? {} : { managedWorkspace }),
  } as AppState;
}

async function start(fullscreen = true, managedWorkspace?: ManagedWorkspaceSummary) {
  const state = createTUIState({
    initialAppState: appState(fullscreen, managedWorkspace),
    startup: { continueLast: false, yolo: false, auto: false, plan: false },
    tuiDom: true,
  });
  const vt = new VirtualTerminal(WIDTH, HEIGHT);
  (state.ui as { terminal: Terminal }).terminal = vt;
  mountFooter(state);
  state.editorContainer.addChild(state.editor);
  state.transcriptContainer.addChild(new Text('transcript line', 0, 0));
  state.ui.setFocus(state.editor);
  state.ui.start();
  await vt.waitForRender();
  return { state, vt };
}

function drag(vt: VirtualTerminal, y: number, from: number, to: number): void {
  vt.sendInput(`\u001B[<0;${from + 1};${y + 1}M`);
  vt.sendInput(`\u001B[<32;${to + 1};${y + 1}M`);
  vt.sendInput(`\u001B[<0;${to + 1};${y + 1}m`);
}

function rows(vt: VirtualTerminal): string[] {
  return vt.getViewport().map((row) => row.trimEnd());
}

async function settle(vt: VirtualTerminal, until: (screen: string[]) => boolean): Promise<string[]> {
  for (let attempt = 0; attempt < 100; attempt++) {
    await vt.waitForRender();
    const screen = rows(vt);
    if (until(screen)) return screen;
  }
  throw new Error(`the screen did not settle:\n${rows(vt).join('\n')}`);
}

function shows(...texts: string[]): (screen: readonly string[]) => boolean {
  return (screen) => texts.every((text) => screen.some((row) => row.includes(text)));
}

function hides(text: string): (screen: readonly string[]) => boolean {
  return (screen) => !screen.some((row) => row.includes(text));
}

function says(...texts: string[]): (screen: readonly string[]) => boolean {
  return (screen) => {
    const top = screen.findIndex((row) => row.includes('╭─ Status ─ Usage '));
    if (top < 0) return false;
    const left = screen[top]!.indexOf('╭');
    const right = screen[top]!.lastIndexOf('╮');
    const bottom = screen.findIndex((row, y) => y > top && row.charAt(left) === '╰');
    const text = screen
      .slice(top, bottom + 1)
      .map((row) => row.slice(left, right + 1).replace(/[│┃╭╮╰╯─]/g, ' '))
      .join(' ')
      .replace(/\s+/g, ' ');
    return texts.every((expected) => text.includes(expected));
  };
}

function rowOf(screen: readonly string[], text: string): number {
  return screen.findIndex((row) => row.includes(text));
}

function quota(usedRatio: number) {
  return {
    kind: 'ok' as const,
    quota: {
      usages: { limit5h: { usedRatio, resetAt: new Date(Date.now() + 3_600_000).toISOString() } },
      extraUsage: null,
    },
  };
}

function failure(message: string) {
  return { kind: 'error' as const, message };
}

type UsageResult = ReturnType<typeof quota> | ReturnType<typeof failure>;

function reportHost(state: TUIState, overrides: Record<string, unknown> = {}): SlashCommandHost {
  return {
    state,
    session: undefined,
    harness: { auth: { getManagedUsage: async () => quota(0.1) } },
    setAppState: (patch: Partial<AppState>) => Object.assign(state.appState, patch),
    showError: (message: string) => {
      throw new Error(message);
    },
    ...overrides,
  } as unknown as SlashCommandHost;
}

async function close(vt: VirtualTerminal, title: string): Promise<void> {
  vt.sendInput('\u0003');
  await settle(vt, hides(`╭─ ${title} `));
}

describe('/usage on the DOM host', () => {
  it('opens at once with plan usage loading, then fills it in', async () => {
    const { state, vt } = await start();
    const usage = calls<UsageResult>();
    void showUsage(reportHost(state, { harness: { auth: { getManagedUsage: usage.next } } }));
    await settle(vt, shows('╭─ Status ─ Usage ', 'Context window', 'Loading plan usage…'));
    usage.pending[0]!.resolve(quota(0.2));
    const screen = await settle(vt, shows('20% used'));
    expect(screen.join('\n')).not.toContain('Loading plan usage…');
    state.ui.stop();
  });

  it('shows why the first load failed and retries on R', async () => {
    const { state, vt } = await start();
    const usage = calls<UsageResult>();
    void showUsage(reportHost(state, { harness: { auth: { getManagedUsage: usage.next } } }));
    await settle(vt, shows('Loading plan usage…'));
    usage.pending[0]!.resolve(failure('Failed to fetch usage: HTTP 502'));
    await settle(vt, says('✕ Could not load plan usage: Failed to fetch usage: HTTP 502', 'R retry'));
    vt.sendInput('r');
    await settle(vt, shows('Loading plan usage…'));
    expect(usage.pending).toHaveLength(2);
    usage.pending[1]!.resolve(quota(0.4));
    const screen = await settle(vt, shows('40% used'));
    expect(screen.join('\n')).not.toContain('R retry');
    state.ui.stop();
  });

  it('retries on an R that the terminal sends as a CSI u key', async () => {
    const { state, vt } = await start();
    const usage = calls<UsageResult>();
    void showUsage(reportHost(state, { harness: { auth: { getManagedUsage: usage.next } } }));
    await settle(vt, shows('Loading plan usage…'));
    usage.pending[0]!.resolve(failure('Failed to fetch usage: HTTP 502'));
    await settle(vt, shows('R retry'));
    vt.sendInput('\u001B[114u');
    await settle(vt, shows('Loading plan usage…'));
    expect(usage.pending).toHaveLength(2);
    state.ui.stop();
  });

  it('loads again after the account changes instead of showing the old account', async () => {
    const { state, vt } = await start();
    const usage = calls<UsageResult>();
    const setAppState = (patch: Partial<AppState>) => Object.assign(state.appState, patch);
    const authFlow = new AuthFlowController({ state, setAppState } as unknown as AuthFlowHost);
    const host = reportHost(state, { authFlow, harness: { auth: { getManagedUsage: usage.next } } });
    void showUsage(host);
    await settle(vt, shows('Loading plan usage…'));
    usage.pending[0]!.resolve(quota(0.2));
    await settle(vt, shows('20% used'));
    await close(vt, 'Status');

    authFlow.clearManagedWorkspace();
    void showUsage(host);
    const screen = await settle(vt, shows('Loading plan usage…'));
    expect(screen.join('\n')).not.toContain('20% used');
    state.ui.stop();
  });

  it('opens at once with the session usage loading until the session answers', async () => {
    const { state, vt } = await start();
    const session = { id: 'sess-1', getUsage: () => new Promise(() => {}) };
    void showUsage(reportHost(state, { session }));
    const screen = await settle(vt, shows('╭─ Status ─ Usage ', 'Loading session usage…'));
    expect(screen.join('\n')).toContain('Context window');
    state.ui.stop();
  });

  it('says the membership was revoked instead of loading forever', async () => {
    const { state, vt } = await start();
    const setAppState = (patch: Partial<AppState>) => Object.assign(state.appState, patch);
    const authFlow = new AuthFlowController({
      state,
      setAppState,
      setAuthRequired: () => {},
      harness: { auth: {} },
    } as unknown as AuthFlowHost);
    void showUsage(
      reportHost(state, {
        authFlow,
        harness: { auth: { getManagedUsage: async () => failure(BUSINESS_MEMBERSHIP_REVOKED_MESSAGE) } },
      }),
    );
    const screen = await settle(vt, shows('✕ Could not load plan usage: You have been removed from'));
    expect(screen.join('\n')).not.toContain('Loading plan usage…');
    state.ui.stop();
  });

  it('still adds a card to the transcript on the regular screen', async () => {
    const { state } = await start(false);
    await showUsage(reportHost(state));
    expect(state.transcriptContainer.children.at(-1)).toBeInstanceOf(UsagePanelComponent);
    state.ui.stop();
  });
});

describe('/status on the DOM host', () => {
  it('opens at once on the Status tab while the workspace loads, with the plan usage on the Usage tab', async () => {
    const { state, vt } = await start();
    const usage = calls<UsageResult>();
    const profile = calls<unknown>();
    void showStatusReport(
      reportHost(state, {
        harness: { auth: { getManagedUsage: usage.next, getAccountProfile: profile.next } },
      }),
    );
    await settle(vt, shows('╭─ Status ─ Usage ', 'Model', '/work/kimi', 'Loading workspace…'));
    profile.pending[0]!.resolve({
      kind: 'ok',
      profile: {
        hasBusinessWorkspace: true,
        workspaceName: 'Acme',
        statusWorkspaceLine: 'Acme (business)',
        workspaces: [{ kind: 'business', name: 'Acme', current: true }],
      },
    });
    usage.pending[0]!.resolve(quota(0.2));
    await settle(vt, (screen) => shows('Acme (business)')(screen) && hides('Loading')(screen));
    vt.sendInput('\t');
    const screen = await settle(vt, shows('Context window', '20% used'));
    expect(screen.join('\n')).not.toContain('Loading');
    expect(state.appState.managedWorkspace?.workspaceName).toBe('Acme');
    state.ui.stop();
  });

  it('puts the loading workspace right below the directory in Chinese', async () => {
    setLocale('zh');
    const { state, vt } = await start();
    const profile = calls<unknown>();
    void showStatusReport(
      reportHost(state, {
        harness: {
          auth: { getManagedUsage: async () => quota(0.1), getAccountProfile: profile.next },
        },
      }),
    );
    const screen = await settle(vt, shows('正在加载工作空间…'));
    expect(rowOf(screen, '正在加载工作空间…')).toBe(rowOf(screen, '/work/kimi') + 1);
    state.ui.stop();
  });

  it('shows the session state as it is now on the next open, never the state cached from the last one', async () => {
    const { state, vt } = await start();
    const statuses = calls<unknown>();
    const status = (planMode: boolean) => ({
      thinkingEffort: 'off',
      permission: 'manual',
      planMode,
      contextTokens: 0,
      maxContextTokens: 0,
      contextUsage: 0,
    });
    const session = { id: 'sess-1', getStatus: statuses.next };
    const host = reportHost(state, { session, harness: { auth: { getManagedUsage: calls<UsageResult>().next } } });
    void showStatusReport(host);
    statuses.pending[0]!.resolve(status(false));
    const first = await settle(vt, shows('╭─ Status '));
    expect(first.find((row) => row.includes('Plan mode'))).toMatch(/Plan mode\W+off/);
    await close(vt, 'Status');

    void showStatusReport(host);
    statuses.pending[1]!.resolve(status(true));
    const second = await settle(vt, shows('╭─ Status '));
    expect(second.find((row) => row.includes('Plan mode'))).toMatch(/Plan mode\W+on/);
    state.ui.stop();
  });

  it('shows why the workspace could not be fetched instead of the workspace it knew', async () => {
    const { state, vt } = await start(true, {
      hasBusinessWorkspace: true,
      workspaceName: 'Acme',
      statusWorkspaceLine: 'Acme (business)',
    });
    void showStatusReport(
      reportHost(state, {
        harness: {
          auth: {
            getManagedUsage: calls<UsageResult>().next,
            getAccountProfile: async () => failure('Failed to fetch profile: HTTP 503'),
          },
        },
      }),
    );
    const screen = await settle(vt, says('Could not load workspace: Failed to fetch profile: HTTP 503'));
    expect(screen.join('\n')).not.toContain('Acme (business)');
    state.ui.stop();
  });

  it('shows the plan usage when the workspace answers first', async () => {
    const { state, vt } = await start();
    const setAppState = (patch: Partial<AppState>) => Object.assign(state.appState, patch);
    const authFlow = new AuthFlowController({ state, setAppState } as unknown as AuthFlowHost);
    const workspaceShown = deferred<void>();
    void showUsage(
      reportHost(state, {
        authFlow,
        harness: {
          auth: {
            getManagedUsage: async () => {
              await workspaceShown.promise;
              return quota(0.2);
            },
            getAccountProfile: async () => ({ kind: 'ok', profile: { hasBusinessWorkspace: false, workspaces: [] } }),
          },
        },
      }),
    );
    await settle(vt, shows('╭─ Status ─ Usage ', 'Loading plan usage…'));
    await vi.waitFor(() => expect(state.appState.managedWorkspace).toBeDefined());
    workspaceShown.resolve();
    const screen = await settle(vt, shows('20% used'));
    expect(screen.join('\n')).not.toContain('Loading');
    state.ui.stop();
  });

  it('shows the workspace the app already knows instead of loading it', async () => {
    const { state, vt } = await start(true, {
      hasBusinessWorkspace: true,
      workspaceName: 'Acme',
      statusWorkspaceLine: 'Acme (business)',
    });
    const profile = calls<unknown>();
    void showStatusReport(
      reportHost(state, {
        harness: { auth: { getManagedUsage: calls<UsageResult>().next, getAccountProfile: profile.next } },
      }),
    );
    const screen = await settle(vt, shows('╭─ Status ─ Usage ', 'Acme (business)'));
    expect(screen.join('\n')).not.toContain('Loading workspace…');
    state.ui.stop();
  });

  it('suppresses Ctrl+F while open, and restores keys to an earlier search before returning them to the input on Escape', async () => {
    const { state, vt } = await start();
    vt.sendInput('\u0006');
    await settle(vt, shows('Find in transcript'));

    void showStatusReport(reportHost(state));
    await settle(vt, shows('╭─ Status ─ Usage '));
    vt.sendInput('\u0006');
    await vt.waitForRender();
    expect(shows('╭─ Status ─ Usage ')(rows(vt))).toBe(true);

    vt.sendInput('\u001B');
    await settle(vt, (screen) => hides('╭─ Status ─ Usage ')(screen) && shows('Find in transcript')(screen));
    vt.sendInput('line');
    await settle(vt, shows('│ line'));

    vt.sendInput('\u001B');
    await settle(vt, hides('Find in transcript'));
    vt.sendInput('hello');
    await settle(vt, shows('│ > hello'));
    expect(state.editor.getText()).toBe('hello');
    state.ui.stop();
  });
});

describe('the Status and Usage tabs on the DOM host', () => {
  it('switches between the tabs with Tab, Shift+Tab and the arrow keys', async () => {
    const { state, vt } = await start();
    void showStatusReport(reportHost(state));
    const statusTab = (screen: readonly string[]) => shows('Model')(screen) && hides('Context window')(screen);
    const usageTab = (screen: readonly string[]) => shows('Context window', '10% used')(screen) && hides('Model')(screen);
    await settle(vt, (screen) => shows('╭─ Status ─ Usage ')(screen) && statusTab(screen));
    vt.sendInput('\t');
    await settle(vt, usageTab);
    vt.sendInput('\u001B[Z');
    await settle(vt, statusTab);
    vt.sendInput('\u001B[C');
    await settle(vt, usageTab);
    vt.sendInput('\u001B[D');
    expect(statusTab(await settle(vt, statusTab))).toBe(true);
    state.ui.stop();
  });

  it('switches to the tab the pointer clicks', async () => {
    const { state, vt } = await start();
    void showStatusReport(reportHost(state));
    const screen = await settle(vt, shows('╭─ Status ─ Usage ', 'Model'));
    const y = rowOf(screen, '╭─ Status ─ Usage ');
    const x = screen[y]!.indexOf(' Usage ') + 2;
    vt.sendInput(`\u001B[<0;${x + 1};${y + 1}M`);
    vt.sendInput(`\u001B[<0;${x + 1};${y + 1}m`);
    const next = await settle(vt, shows('Context window'));
    expect(next.join('\n')).not.toContain('Model');
    state.ui.stop();
  });

  it('retries on R only what failed on the tab it shows', async () => {
    const { state, vt } = await start();
    const usage = calls<UsageResult>();
    const profile = calls<ReturnType<typeof failure>>();
    void showStatusReport(
      reportHost(state, { harness: { auth: { getManagedUsage: usage.next, getAccountProfile: profile.next } } }),
    );
    await settle(vt, shows('Loading workspace…'));
    profile.pending[0]!.resolve(failure('Failed to fetch profile: HTTP 503'));
    usage.pending[0]!.resolve(failure('Failed to fetch usage: HTTP 502'));
    await settle(vt, says('Could not load workspace: Failed to fetch profile: HTTP 503', 'R retry'));
    vt.sendInput('r');
    await settle(vt, (screen) => shows('Loading workspace…')(screen) && hides('R retry')(screen));
    expect([profile.pending.length, usage.pending.length]).toEqual([2, 1]);
    vt.sendInput('\t');
    await settle(vt, says('✕ Could not load plan usage: Failed to fetch usage: HTTP 502', 'R retry'));
    vt.sendInput('r');
    await settle(vt, shows('Loading plan usage…'));
    expect([profile.pending.length, usage.pending.length]).toEqual([2, 2]);
    state.ui.stop();
  });

  it('retries on R only what failed on the tab it shows in Chinese', async () => {
    setLocale('zh');
    const { state, vt } = await start();
    const usage = calls<UsageResult>();
    const profile = calls<ReturnType<typeof failure>>();
    void showStatusReport(
      reportHost(state, {
        harness: { auth: { getManagedUsage: usage.next, getAccountProfile: profile.next } },
      }),
    );
    await settle(vt, shows('正在加载工作空间…'));
    profile.pending[0]!.resolve(failure('Failed to fetch profile: HTTP 503'));
    usage.pending[0]!.resolve(failure('Failed to fetch usage: HTTP 502'));
    await settle(vt, shows('加载工作空间失败'));
    vt.sendInput('\t');
    await settle(vt, shows('加载套餐用量失败'));
    vt.sendInput('r');
    await settle(vt, shows('正在加载套餐用量…'));
    expect([profile.pending.length, usage.pending.length]).toEqual([1, 2]);
    state.ui.stop();
  });
});

describe('/mcp on the DOM host', () => {
  const github = { name: 'github', status: 'connected', transport: 'stdio', toolCount: 12 } as const;
  const linear = {
    name: 'linear',
    status: 'failed',
    transport: 'http',
    toolCount: 0,
    error: 'Timed out after 30000ms',
  } as const;

  it('shows the last table on the next open, every server reconnecting, before a new connection round ends', async () => {
    const { state, vt } = await start();
    const lists = calls<readonly unknown[]>();
    const host = reportHost(state, {
      harness: { listWorkspaceMcpServers: lists.next },
      environmentForNewSession: async () => undefined,
    });
    void showMcpServers(host);
    await settle(vt, shows('Loading MCP servers…'));
    lists.pending[0]!.resolve([github, linear]);
    await settle(vt, shows('╭─ MCP (2) ', '● connected', '✕ failed', 'R retry'));
    await close(vt, 'MCP (2)');

    void showMcpServers(host);
    const reopened = await settle(vt, shows('╭─ MCP (2) ', 'last error: Timed out after 30000ms'));
    expect(reopened.filter((row) => row.includes('reconnecting') && SPINNER.test(row))).toHaveLength(2);
    expect(reopened.join('\n')).not.toContain('R retry');
    lists.pending[1]!.resolve([github, { ...linear, status: 'connected', toolCount: 3, error: undefined }]);
    const fresh = await settle(vt, hides('reconnecting'));
    expect(fresh.filter((row) => row.includes('● connected'))).toHaveLength(2);
    state.ui.stop();
  });

  it('keeps its height while every server reconnects, so it does not move when they come back the same', async () => {
    const { state, vt } = await start();
    const notion = { name: 'notion', status: 'needs-auth', transport: 'http', toolCount: 0 } as const;
    const lists = calls<readonly unknown[]>();
    const host = reportHost(state, {
      harness: { listWorkspaceMcpServers: lists.next },
      environmentForNewSession: async () => undefined,
    });
    void showMcpServers(host);
    await settle(vt, shows('Loading MCP servers…'));
    lists.pending[0]!.resolve([github, linear, notion]);
    await settle(vt, shows('╭─ MCP (3) ', 'action: run /mcp-config login notion'));
    await close(vt, 'MCP (3)');

    void showMcpServers(host);
    const reconnecting = await settle(vt, shows('reconnecting'));
    expect(reconnecting.join('\n')).toContain('action: run /mcp-config login notion');
    lists.pending[1]!.resolve([github, linear, notion]);
    const back = await settle(vt, hides('reconnecting'));
    const height = (screen: readonly string[]) =>
      screen.findIndex((row, y) => y > rowOf(screen, '╭─ MCP') && row.includes('╰')) - rowOf(screen, '╭─ MCP');
    expect(height(back)).toBe(height(reconnecting));
    expect(rowOf(back, '╭─ MCP')).toBe(rowOf(reconnecting, '╭─ MCP'));
    state.ui.stop();
  });

  it('keeps a text selection while it polls a server that is still connecting', async () => {
    const { state, vt } = await start();
    const slow = { name: 'slow', status: 'pending', transport: 'stdio', toolCount: 0 } as const;
    let polls = 0;
    const session = {
      id: 'sess-4',
      listMcpServers: async () => {
        polls += 1;
        return [slow, github];
      },
      reconnectMcpServer: vi.fn(),
    };
    void showMcpServers(reportHost(state, { session }));
    const screen = await settle(vt, shows('╭─ MCP (2) ', 'github'));
    const y = rowOf(screen, 'github  ');
    const x = screen[y]!.indexOf('github');
    drag(vt, y, x, x + 12);
    await vt.waitForRender();
    expect(isViewportTUI(state.ui) && state.ui.hasActiveSelection()).toBe(true);
    const before = polls;
    await vi.waitFor(() => expect(polls).toBeGreaterThan(before + 1), { timeout: 3000 });
    await vt.waitForRender();
    expect(isViewportTUI(state.ui) && state.ui.hasActiveSelection()).toBe(true);
    state.ui.stop();
  });

  it('keeps a row reconnecting when a poll that started before R comes back with the old state', async () => {
    const { state, vt } = await start();
    const slow = { name: 'slow', status: 'pending', transport: 'stdio', toolCount: 0 } as const;
    const lists = calls<readonly unknown[]>();
    const session = {
      id: 'sess-5',
      listMcpServers: lists.next,
      reconnectMcpServer: vi.fn(() => new Promise<void>(() => {})),
    };
    void showMcpServers(reportHost(state, { session }));
    await vi.waitFor(() => expect(lists.pending).toHaveLength(1));
    lists.pending[0]!.resolve([slow, linear]);
    await settle(vt, shows('✕ failed', 'R retry failed'));
    await vi.waitFor(() => expect(lists.pending).toHaveLength(2), { timeout: 3000 });
    vt.sendInput('r');
    await settle(vt, shows('last error: Timed out after 30000ms'));
    lists.pending[1]!.resolve([slow, linear]);
    await vt.waitForRender();
    const screen = await settle(vt, shows('╭─ MCP (2) '));
    expect(screen.join('\n')).not.toContain('✕ failed');
    expect(screen.join('\n')).not.toContain('R retry failed');
    state.ui.stop();
  });

  it('reconnects only the failed servers on R and updates their rows in place', async () => {
    const { state, vt } = await start();
    let servers: readonly unknown[] = [linear, github];
    const reconnects = new Map<string, Deferred<void>>();
    const session = {
      id: 'sess-1',
      listMcpServers: async () => servers,
      reconnectMcpServer: vi.fn((name: string) => {
        const call = deferred<void>();
        reconnects.set(name, call);
        return call.promise;
      }),
    };
    void showMcpServers(reportHost(state, { session }));
    const before = await settle(vt, shows('✕ failed', 'R retry failed'));
    vt.sendInput('r');
    const during = await settle(vt, shows('reconnecting', 'last error: Timed out after 30000ms'));
    expect(session.reconnectMcpServer.mock.calls).toEqual([['linear']]);
    expect(rowOf(during, 'linear')).toBe(rowOf(before, 'linear'));
    expect(during.join('\n')).not.toContain('R retry');

    servers = [{ ...linear, status: 'connected', toolCount: 3, error: undefined }, github];
    reconnects.get('linear')!.resolve();
    const after = await settle(vt, hides('reconnecting'));
    expect(after[rowOf(after, 'linear')]).toContain('● connected');
    expect(rowOf(after, 'linear')).toBe(rowOf(before, 'linear'));
    state.ui.stop();
  });

  it('keeps its width while open when a long error goes away', async () => {
    const { state, vt } = await start();
    const error = 'Timed out after 30000ms while waiting for the server to answer the initialize request';
    let servers: readonly unknown[] = [{ ...linear, error }, github];
    const session = {
      id: 'sess-3',
      listMcpServers: async () => servers,
      reconnectMcpServer: vi.fn(async () => {
        servers = [{ ...linear, status: 'connected', toolCount: 3, error: undefined }, github];
      }),
    };
    void showMcpServers(reportHost(state, { session }));
    const before = await settle(vt, shows('✕ failed', 'R retry failed'));
    vt.sendInput('r');
    const after = await settle(vt, hides('✕ failed'));
    const top = (screen: readonly string[]) => screen.find((row) => row.includes('╭─ MCP'))!;
    expect(after.join('\n')).not.toContain('error');
    expect(top(after)).toBe(top(before));
    state.ui.stop();
  });

  it('leaves the failed servers alone when the dialog opens a second time, until R', async () => {
    const { state, vt } = await start();
    const session = {
      id: 'sess-2',
      listMcpServers: async () => [linear, github],
      reconnectMcpServer: vi.fn(async () => {}),
    };
    const host = reportHost(state, { session });
    void showMcpServers(host);
    await settle(vt, shows('✕ failed'));
    await close(vt, 'MCP (2)');

    void showMcpServers(host);
    await settle(vt, shows('╭─ MCP (2) ', '✕ failed', 'R retry failed'));
    expect(session.reconnectMcpServer).not.toHaveBeenCalled();
    vt.sendInput('r');
    await vi.waitFor(() => expect(session.reconnectMcpServer.mock.calls).toEqual([['linear']]));
    state.ui.stop();
  });
});
