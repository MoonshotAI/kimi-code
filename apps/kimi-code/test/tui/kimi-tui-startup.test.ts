import { afterAll, beforeEach, describe, expect, it, mock, spyOn, type Mock } from 'bun:test';
import { mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { mkdir } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { stripVTControlCharacters } from 'node:util';

import { log, type GoalSnapshot } from '@moonshot-ai/kimi-code-sdk';
import type { MigrationPlan } from '@moonshot-ai/migration-legacy';
import { TuiMainScreen, type Component } from '@moonshot-ai/pi-tui';

import {
  installMsys2,
  markPrompted,
  setUserShellPath,
  shouldPromptMsys2,
} from '#/cli/msys2-prompt';
import { t } from '#/i18n';
import { BannerProvider } from '#/tui/banner/banner-provider';
import { WorktreeFormComponent } from '#/tui/components/dialogs/worktree-form';
import { WorktreePanelComponent } from '#/tui/components/dialogs/worktree-panel';
import { readBannerDisplayState } from '#/tui/banner/state';
import { handleLoginCommand, handleLogoutCommand } from '#/tui/commands/auth';
import { promptPlatformSelection, promptLogoutProviderSelection } from '#/tui/commands/prompts';
import * as promptsModule from '#/tui/commands/prompts';
import { BannerComponent } from '#/tui/components/chrome/banner';
import { WelcomeComponent } from '#/tui/components/chrome/welcome';
import { ThinkingComponent } from '#/tui/components/messages/thinking';
import { getShuttingDownHint } from '#/tui/constant/kimi-tui';
import { KimiTUI, type KimiTUIStartupInput, type TUIState } from '#/tui/kimi-tui';
import { REPLAY_TURN_LIMIT } from '#/tui/utils/message-replay';
import { currentTheme, darkColors } from '#/tui/theme';
import {
  DISABLE_TERMINAL_THEME_REPORTING,
  ENABLE_TERMINAL_THEME_REPORTING,
  OSC11_QUERY,
  QUERY_TERMINAL_THEME,
  TERMINAL_THEME_LIGHT,
} from '#/tui/utils/terminal-theme';
import { copyTextToClipboard } from '#/utils/clipboard/clipboard-text';
import { quoteShellArg } from '#/utils/shell-quote';
import { setEnv, setGlobal, restoreEnvs, restoreGlobals } from '#test/helpers/stubs';
import { waitForAssertion } from '#test/helpers/waitFor';

import { VirtualTerminal } from '../../../../packages/pi-tui/test/virtual-terminal';

void mock.module('#/tui/commands/prompts', () => ({
  ...promptsModule,
  promptPlatformSelection: mock(),
  promptLogoutProviderSelection: mock(),
}));
void mock.module('#/utils/clipboard/clipboard-text', () => ({
  copyTextToClipboard: mock(async () => {}),
}));
void mock.module('#/cli/msys2-prompt', () => ({
  createMsys2PromptDeps: mock(() => ({})),
  shouldPromptMsys2: mock(() => false),
  installMsys2: mock(() => ({ ok: true, bashPath: 'C:\\msys64\\usr\\bin\\bash.exe' })),
  setUserShellPath: mock(() => true),
  markPrompted: mock(async () => {}),
}));

const copyTextToClipboardMock = copyTextToClipboard as Mock<typeof copyTextToClipboard>;
const promptPlatformSelectionMock = promptPlatformSelection as Mock<typeof promptPlatformSelection>;
const promptLogoutProviderSelectionMock = promptLogoutProviderSelection as Mock<
  typeof promptLogoutProviderSelection
>;
const shouldPromptMsys2Mock = shouldPromptMsys2 as Mock<typeof shouldPromptMsys2>;
const installMsys2Mock = installMsys2 as Mock<typeof installMsys2>;
const setUserShellPathMock = setUserShellPath as Mock<typeof setUserShellPath>;

afterAll(() => {
  // mock.module is process-wide and Bun does not undo it between files, so the
  // last MSYS2 gate case would leave shouldPromptMsys2 resolving true. A later
  // file that calls KimiTUI.start() would then wait forever for a prompt nobody
  // can answer; leave a skipped gate behind instead.
  shouldPromptMsys2Mock.mockResolvedValue(false);
});

type EditorChild = TUIState['editorContainer']['children'][number];

interface StartupDriver {
  state: TUIState;
  init(): Promise<boolean>;
  handleLoginCommand(): Promise<void>;
  handleLogoutCommand(): Promise<void>;
  stop(exitCode?: number): Promise<void>;
  setSession(session: unknown): Promise<void>;
  syncRuntimeState(session?: unknown): Promise<void>;
}

interface RuntimeStateDriver extends StartupDriver {
  closeSession(reason: string): Promise<void>;
}

interface ThemeTrackingDriver extends StartupDriver {
  refreshTerminalThemeTracking(): void;
}

interface MigrateExitDriver extends StartupDriver {
  start(): Promise<void>;
  onExit?: (code?: number) => Promise<void>;
  runMigrationScreen(plan: unknown): Promise<unknown>;
  initMainTui(): Promise<boolean>;
  terminalFocusTrackingDispose?: () => void;
}

const MIGRATION_PLAN: MigrationPlan = {
  sourceHome: '/x/.kimi',
  hasConfig: false,
  hasMcp: false,
  hasUserHistory: false,
  hasSkills: false,
  hasPlans: false,
  oauthCredentials: [],
  workdirs: [],
  detectedPlugins: [],
  detectedMcpOauthServers: [],
  totalSessions: 0,
};

function makeStartupInput(
  cliOptions: Partial<KimiTUIStartupInput['cliOptions']> = {},
  tuiConfig: Partial<KimiTUIStartupInput['tuiConfig']> = {},
): KimiTUIStartupInput {
  return {
    cliOptions: {
      environment: undefined,
      session: undefined,
      continue: false,
      yolo: false,
      auto: false,
      plan: false,
      model: undefined,
      outputFormat: undefined,
      prompt: undefined,
      skillsDirs: [],
      agent: undefined,
      agentFiles: [],
      ...cliOptions,
    },
    tuiConfig: {
      theme: 'dark',
      disablePasteBurst: false,
      locale: 'en',
      editorCommand: null,
      notifications: { enabled: true, condition: 'unfocused' },
      upgrade: { autoInstall: true },
      transcript: { toolCallDensity: 'compact', thinking: 'grouped' },
      statusLine: { items: null, command: null },
      ...tuiConfig,
    },
    version: '0.0.0-test',
    workDir: '/tmp/proj-a',
  };
}

function makeSession(overrides: Record<string, unknown> = {}) {
  return {
    id: 'ses-1',
    workDir: '/tmp/proj-a',
    model: 'k2',
    summary: { title: 'Session title' },
    getStatus: mock(() => ({
      model: 'k2',
      thinkingEffort: 'off',
      permission: 'manual',
      planMode: false,
      contextTokens: 10,
      maxContextTokens: 100,
      contextUsage: 0.1,
    })),
    setApprovalHandler: mock(),
    setQuestionHandler: mock(),
    setModel: mock(async () => {}),
    setThinking: mock(async () => {}),
    setPermission: mock(async () => {}),
    setPlanMode: mock(async () => {}),
    getGoal: mock(async () => ({ goal: null })),
    getCronTasks: mock(() => Promise.resolve({ tasks: [] })),
    getEnvironment: mock(async () => ({ environmentId: 'local', cwd: '/tmp/proj-a' })),
    setStaleReloadHandler: mock(),
    onEvent: mock(() => () => {}),
    getResumeState: mock(() => null),
    listSkills: mock(async () => []),
    close: mock(async () => {}),
    ...overrides,
  };
}

function goalSnapshot(overrides: Partial<GoalSnapshot> = {}): GoalSnapshot {
  return {
    goalId: 'goal-1',
    objective: 'Ship feature X',
    status: 'paused',
    turnsUsed: 2,
    tokensUsed: 100,
    inputTokensUsed: 0,
    outputTokensUsed: 0,
    wallClockMs: 1000,
    createdAt: 1000,
    updatedAt: 2000,
    budget: {
      tokenBudget: null,
      turnBudget: null,
      wallClockBudgetMs: null,
      remainingTokens: null,
      remainingTurns: null,
      remainingWallClockMs: null,
      tokenBudgetReached: false,
      turnBudgetReached: false,
      wallClockBudgetReached: false,
      overBudget: false,
      inputTokensUsed: 0,
      outputTokensUsed: 0,
    },
    ...overrides,
  };
}

function createResumeState(overrides: { permissionMode?: string; planMode?: boolean } = {}) {
  return {
    id: 'ses-latest',
    workDir: '/tmp/proj-a',
    sessionDir: '/tmp/proj-a/.kimi/sessions/ses-latest',
    createdAt: Date.now(),
    updatedAt: Date.now(),
    sessionMetadata: {},
    agents: {
      main: {
        type: 'main',
        config: {
          cwd: '/tmp/proj-a',
          modelCapabilities: { max_context_tokens: 100 },
          thinkingEffort: 'off',
          systemPrompt: '',
        },
        context: { history: [], tokenCount: 10 },
        replay: [],
        permission: { mode: overrides.permissionMode ?? 'manual', rules: [] },
        plan: overrides.planMode ? { id: 'plan-1', content: '', path: '/tmp/plan.md' } : null,
        swarmMode: false,
        usage: {},
        tools: [],
        background: [],
      },
    },
  } as never;
}

function loginRequiredError(): Error & { readonly code: string } {
  return Object.assign(new Error('OAuth provider "managed:kimi-code" requires login.'), {
    code: 'auth.login_required',
  });
}

function makeHarness(session = makeSession(), overrides: Record<string, unknown> = {}) {
  const harness = {
    getConfig: mock(async () => ({
      models: {
        k2: { model: 'moonshot-v1', maxContextSize: 100 },
      },
    })),
    resolveSessionEnvironment: mock(async (options: { workDir?: string; environmentId?: string; environmentCwd?: string }) => ({ environmentId: options.environmentId ?? 'local', cwd: options.environmentCwd })),
    resolveWorkLocation: mock(async (cwd: string) => ({ cwd, projectRoot: cwd, isGitRepo: false })),
    onConfigSectionChanged: mock(() => mock()),
    onConfigDiagnosticsChanged: mock(() => mock()),
    createSession: mock(
      async (_options?: {
        environmentId?: string;
        environmentCwd?: string;
        agentProfile?: string;
      }) => session,    ),
    resumeSession: mock(async () => session),
    moveSession: mock(() => Promise.resolve(session)),
    listSessions: mock(async () => []),
    close: mock(async () => {}),
    track: mock(),
    setTelemetryContext: mock(),
    getExperimentalFeatures: mock(async () => []),
    getWorkspaceTrustInfo: mock(async () => ({
      trusted: true,
      gatedMcpServers: [],
      gatedAdditionalDirs: [],
      additionalDirSources: [],
      warnings: [],
      instructionSources: { agentsMdPaths: [], skills: [], agentProfiles: [], paths: [] },
    })),
    getWorkspaceAdditionalDirs: mock(async () => []),
    supportsAtomicSectionReplace: mock(() => false),
    auth: {
      status: mock(async () => ({ providers: [] })),
      login: mock(async () => {}),
      logout: mock(),
      getManagedUsage: mock(),
      getCachedAccessToken: mock(async () => undefined),
    },
    ...overrides,
  };
  if (!('listSessionsPage' in harness)) {
    const listSessions = harness.listSessions as (input?: {
      workDir?: string;
      sessionId?: string;
    }) => Promise<unknown[]>;
    Object.assign(harness, {
      listSessionsPage: mock(async (input: { workDir?: string; sessionId?: string } = {}) => ({
        items: await listSessions({ workDir: input.workDir, sessionId: input.sessionId }),
        nextCursor: undefined,
      })),
    });
  }
  return harness;
}

function makeDriver(harness: ReturnType<typeof makeHarness>, input: KimiTUIStartupInput) {
  const driver = new KimiTUI(harness as never, input) as unknown as StartupDriver;
  spyOn(driver.state.ui, 'requestRender').mockImplementation(() => {});
  spyOn(driver.state.terminal, 'setProgress').mockImplementation(() => {});
  return driver;
}

type InputListener = Parameters<TUIState['ui']['addInputListener']>[0];
const DARK_OSC11_REPORT = '\u001B]11;rgb:2828/2c2c/3434\u0007';
const LIGHT_OSC11_REPORT = '\u001B]11;rgb:fafa/fbfb/fcfc\u0007';

function captureInputListeners(driver: StartupDriver) {
  const listeners: InputListener[] = [];
  const removeInputListener = mock<() => void>();
  const write = spyOn(driver.state.terminal, 'write').mockImplementation(() => {});
  const addInputListener = spyOn(driver.state.ui, 'addInputListener').mockImplementation(
    (listener: InputListener) => {
      listeners.push(listener);
      return removeInputListener;
    },
  );

  return { listeners, removeInputListener, write, addInputListener };
}

describe('KimiTUI startup', () => {
  it('starts session-less on the v2 engine and carries startup flags to appState', async () => {
    const harness = makeHarness(makeSession(), {
      getConfig: mock(async () => ({
        models: {
          k2: { model: 'moonshot-v1', maxContextSize: 200 },
        },
        defaultModel: 'k2',
        defaultPermissionMode: 'auto',
      })),
    });
    const driver = makeDriver(harness, {
      ...makeStartupInput({ model: 'k2', yolo: true }),
    });

    await expect(driver.init()).resolves.toBe(false);

    expect(harness.createSession).not.toHaveBeenCalled();
    expect(driver.state.startupState).toBe('ready');
    expect(driver.state.appState).toMatchObject({
      sessionId: '',
      model: 'k2',
      permissionMode: 'yolo',
    });
  });

  it('mounts the docked fullscreen layout when tui_mode is fullscreen', async () => {
    const harness = makeHarness(makeSession());
    const driver = makeDriver(harness, { ...makeStartupInput({}, { tuiMode: 'fullscreen' }) });

    expect(driver.state.ui.mode).toBe('fullscreen');
    expect(driver.state.ui.children).toHaveLength(0);

    await expect(driver.init()).resolves.toBe(false);
    (driver as unknown as { mountFooter(): void }).mountFooter();

    // Dock = 7 chrome containers + footer wrap, below the transcript viewport.
    expect(driver.state.dockContainer?.children).toHaveLength(8);
    expect(driver.state.activityContainer.render(80).map((line) => line.trim())).toEqual(['']);
  });

  it('toggles live thinking from a fullscreen click', async () => {
    const harness = makeHarness(makeSession());
    const driver = new KimiTUI(harness as never, makeStartupInput({}, { tuiMode: 'fullscreen' }));
    const vt = new VirtualTerminal(120, 30);
    (driver.state.ui as unknown as { terminal: VirtualTerminal }).terminal = vt;
    await (driver as unknown as { init(): Promise<boolean> }).init();

    driver.state.transcriptContainer.clear();
    const thinking = new ThinkingComponent(
      ['line1', 'line2', 'line3', 'line4'].join('\n'),
      true,
      'live',
    );
    driver.state.transcriptContainer.addChild(thinking);
    driver.state.ui.start();
    await vt.waitForRender();

    const row = vt.getViewport().findIndex((line) => line.includes('Thinking'));
    expect(row).toBeGreaterThanOrEqual(0);
    vt.sendInput(`\u001B[<0;5;${row + 1}M`);
    vt.sendInput(`\u001B[<0;5;${row + 1}m`);
    await vt.waitForRender();

    expect(thinking.isExpanded()).toBe(true);

    const expandedRow = vt.getViewport().findIndex((line) => line.includes('Thinking'));
    expect(expandedRow).toBeGreaterThanOrEqual(0);
    await Bun.sleep(600);
    vt.sendInput(`\u001B[<0;5;${expandedRow + 1}M`);
    vt.sendInput(`\u001B[<0;5;${expandedRow + 1}m`);
    await vt.waitForRender();
    expect(thinking.isExpanded()).toBe(false);

    driver.state.ui.stop();
  });

  it('mounts the status surface as a root child in regular mode', async () => {
    const harness = makeHarness(makeSession());
    const driver = makeDriver(harness, makeStartupInput({}));

    await expect(driver.init()).resolves.toBe(false);

    // The todo list, the updates and a pending approval are all regions of one
    // component; nothing else holds them. Mounting the two legacy containers
    // instead left the whole strip unrendered while approvals still took
    // focus and blocked submission.
    expect(driver.state.ui.children).toContain(driver.state.statusSurfaceContainer);
    expect(driver.state.ui.children).not.toContain(driver.state.notifyPanelContainer);
  });

  it('shows a session-less notice on v2 startup', async () => {
    const harness = makeHarness(makeSession());
    const driver = makeDriver(harness, { ...makeStartupInput() });

    await expect(driver.init()).resolves.toBe(false);
    await (
      driver as unknown as { finishStartup(shouldReplayHistory: boolean): Promise<void> }
    ).finishStartup(false);

    const transcript = driver.state.transcriptContainer.render(160).join('\n');
    expect(transcript).toContain('No session yet — one will be created on your first message.');
  });

  it('shows config defaults in appState before the lazy session exists (v2)', async () => {
    const harness = makeHarness(makeSession(), {
      getConfig: mock(async () => ({
        models: {
          k2: { model: 'moonshot-v1', maxContextSize: 200 },
        },
        defaultModel: 'k2',
        defaultPermissionMode: 'auto',
        defaultPlanMode: true,
        thinking: { enabled: true, effort: 'high' },
      })),
    });
    const driver = makeDriver(harness, { ...makeStartupInput() });

    await expect(driver.init()).resolves.toBe(false);

    expect(harness.createSession).not.toHaveBeenCalled();
    expect(driver.state.appState).toMatchObject({
      sessionId: '',
      model: 'k2',
      maxContextTokens: 200,
      permissionMode: 'auto',
      planMode: true,
      thinkingEffort: 'high',
    });
  });

  it('hydrates the model default effort when thinking is enabled without an effort (v2)', async () => {
    const harness = makeHarness(makeSession(), {
      getConfig: mock(async () => ({
        models: {
          k2: {
            model: 'moonshot-v1',
            maxContextSize: 200,
            capabilities: ['thinking'],
            supportEfforts: ['low', 'medium', 'high'],
            defaultEffort: 'high',
          },
        },
        defaultModel: 'k2',
        thinking: { enabled: true },
      })),
    });
    const driver = makeDriver(harness, { ...makeStartupInput() });

    await expect(driver.init()).resolves.toBe(false);

    expect(harness.createSession).not.toHaveBeenCalled();
    expect(driver.state.appState.thinkingEffort).toBe('high');
  });

  it('hydrates the model default effort when no [thinking] section exists (v2)', async () => {
    const harness = makeHarness(makeSession(), {
      getConfig: mock(async () => ({
        models: {
          k2: {
            model: 'moonshot-v1',
            maxContextSize: 200,
            capabilities: ['thinking'],
            supportEfforts: ['low', 'medium', 'high'],
          },
        },
        defaultModel: 'k2',
      })),
    });
    const driver = makeDriver(harness, { ...makeStartupInput() });

    await expect(driver.init()).resolves.toBe(false);

    expect(driver.state.appState.thinkingEffort).toBe('medium');
  });

  it('hydrates permission/plan defaults after a session-less v2 login', async () => {
    let loggedIn = false;
    const harness = makeHarness(makeSession(), {
      getConfig: mock(async () =>
        loggedIn
          ? {
              models: { k2: { model: 'moonshot-v1', maxContextSize: 100 } },
              defaultModel: 'k2',
              defaultPermissionMode: 'auto',
              defaultPlanMode: true,
            }
          : { models: {} },
      ),
      auth: {
        status: mock(async () => ({ providers: [] })),
        login: mock(async () => {
          loggedIn = true;
        }),
        logout: mock(),
        getManagedUsage: mock(),
      },
    });
    const driver = makeDriver(harness, { ...makeStartupInput() });

    await expect(driver.init()).resolves.toBe(false);
    expect(driver.state.appState).toMatchObject({
      sessionId: '',
      model: '',
      permissionMode: 'manual',
      planMode: false,
    });

    promptPlatformSelectionMock.mockResolvedValue('kimi-code');
    await handleLoginCommand(driver as any);

    expect(harness.createSession).not.toHaveBeenCalled();
    expect(driver.state.appState).toMatchObject({
      sessionId: '',
      model: 'k2',
      permissionMode: 'auto',
      planMode: true,
      configDefaultPlanMode: true,
    });
  });

  it('hydrates permission defaults after a session-less v2 login without a default model', async () => {
    let loggedIn = false;
    const harness = makeHarness(makeSession(), {
      getConfig: mock(async () =>
        loggedIn
          ? {
              models: { k2: { model: 'moonshot-v1', maxContextSize: 100 } },
              defaultPermissionMode: 'auto',
            }
          : { models: {} },
      ),
      auth: {
        status: mock(async () => ({ providers: [] })),
        login: mock(async () => {
          loggedIn = true;
        }),
        logout: mock(),
        getManagedUsage: mock(),
      },
    });
    const driver = makeDriver(harness, { ...makeStartupInput() });

    await expect(driver.init()).resolves.toBe(false);

    promptPlatformSelectionMock.mockResolvedValue('kimi-code');
    await handleLoginCommand(driver as any);

    expect(harness.createSession).not.toHaveBeenCalled();
    expect(driver.state.appState).toMatchObject({
      sessionId: '',
      model: '',
      permissionMode: 'auto',
    });
  });

  it('carries the --agent/--agent-file binding for the lazy-created first session (v2)', async () => {
    const harness = makeHarness(makeSession());
    const driver = makeDriver(harness, {
      ...makeStartupInput({ model: 'k2', agentFiles: ['agent.md'] }),
      agentProfile: 'reviewer',
    });

    await expect(driver.init()).resolves.toBe(false);

    expect(harness.createSession).not.toHaveBeenCalled();
    expect(driver.state.appState).toMatchObject({
      agentProfile: 'reviewer',
      agentFiles: ['agent.md'],
    });
  });

  it('completes remote @ mentions through the live session', async () => {
    const suggestFiles = mock(async () => ({
      items: [{ path: 'src/app.ts', name: 'app.ts', kind: 'file', matchPositions: [0] }],
      truncated: false,
    }));
    const session = makeSession();
    const harness = makeHarness(session, { suggestFiles });
    const driver = makeDriver(harness, makeStartupInput({ model: 'k2' }));
    await driver.init();
    await driver.setSession(session);
    driver.state.appState.environment = {
      environmentId: 'dev-box',
      type: 'ssh',
      status: 'ready',
      cwd: '/remote/work',
    };
    const setAutocompleteProvider = spyOn(driver.state.editor, 'setAutocompleteProvider');
    (driver as unknown as { refreshSlashCommandAutocomplete(): void }).refreshSlashCommandAutocomplete();
    const provider = setAutocompleteProvider.mock.calls.at(-1)?.[0];

    const result = await provider!.getSuggestions(['@app'], 0, 4, {
      signal: new AbortController().signal,
    });

    expect(suggestFiles).toHaveBeenCalledWith(driver.state.appState.workDir, {
      query: 'app',
      sessionId: session.id,
      followGitignore: false,
    });
    expect(result?.items[0]).toMatchObject({ value: '@src/app.ts' });
  });

  it('resumes the latest session for --continue and marks history for replay', async () => {
    const session = makeSession({ id: 'ses-latest' });
    const harness = makeHarness(session, {
      listSessions: mock(async () => [{ id: 'ses-latest' }, { id: 'ses-old' }]),
    });
    const driver = makeDriver(harness, makeStartupInput({ continue: true }));

    await expect(driver.init()).resolves.toBe(true);

    expect(harness.resumeSession).toHaveBeenCalledWith({
      id: 'ses-latest',
      replayTurnLimit: REPLAY_TURN_LIMIT,
    });
    expect(harness.createSession).not.toHaveBeenCalled();
    expect(driver.state.startupState).toBe('ready');
    expect(driver.state.appState.sessionId).toBe('ses-latest');
  });

  it('applies --auto permission when resuming a session via --continue', async () => {
    let permission = 'manual';
    const session = makeSession({
      id: 'ses-latest',
      getStatus: mock(async () => ({
        model: 'k2',
        thinkingEffort: 'off',
        permission,
        planMode: false,
        contextTokens: 10,
        maxContextTokens: 100,
        contextUsage: 0.1,
      })),
      setPermission: mock(async (mode: string) => {
        permission = mode;
      }),
    });
    const harness = makeHarness(session, {
      listSessions: mock(async () => [{ id: 'ses-latest' }]),
    });
    const driver = makeDriver(harness, makeStartupInput({ continue: true, auto: true }));

    await expect(driver.init()).resolves.toBe(true);

    expect(session.setPermission).toHaveBeenCalledWith('auto');
    expect(driver.state.appState.permissionMode).toBe('auto');
  });

  it('applies --yolo permission when resuming a session via --continue', async () => {
    let permission = 'manual';
    const session = makeSession({
      id: 'ses-latest',
      getStatus: mock(async () => ({
        model: 'k2',
        thinkingEffort: 'off',
        permission,
        planMode: false,
        contextTokens: 10,
        maxContextTokens: 100,
        contextUsage: 0.1,
      })),
      setPermission: mock(async (mode: string) => {
        permission = mode;
      }),
    });
    const harness = makeHarness(session, {
      listSessions: mock(async () => [{ id: 'ses-latest' }]),
    });
    const driver = makeDriver(harness, makeStartupInput({ continue: true, yolo: true }));

    await expect(driver.init()).resolves.toBe(true);

    expect(session.setPermission).toHaveBeenCalledWith('yolo');
    expect(driver.state.appState.permissionMode).toBe('yolo');
  });

  it('shows managed policy rejections for startup overrides on resume without aborting startup', async () => {
    const session = makeSession({
      id: 'ses-latest',
      getResumeState: mock(() => createResumeState()),
      setPermission: mock(() =>
        Promise.reject(
          new Error('Blocked by managed policy: permission mode is pinned to "manual"'),
        ),
      ),
      setModel: mock(() =>
        Promise.reject(new Error('Blocked by managed policy: model is pinned to "k2"')),
      ),
    });
    const harness = makeHarness(session, {
      listSessions: mock(() => Promise.resolve([{ id: 'ses-latest' }])),
    });
    const driver = makeDriver(
      harness,
      makeStartupInput({ continue: true, yolo: true, model: 'other-model' }),
    );

    const started = await driver.init();
    expect(started).toBe(true);

    expect(session.setPermission).toHaveBeenCalledWith('yolo');
    expect(session.setModel).toHaveBeenCalledWith('other-model');
    const rendered = driver.state.transcriptContainer.children
      .flatMap((child) => child.render(80))
      .join('\n');
    expect(rendered).toContain('Blocked by managed policy: permission mode is pinned to "manual"');
    expect(rendered).toContain('Blocked by managed policy: model is pinned to "k2"');
    expect(driver.state.appState.permissionMode).toBe('manual');
  });

  it('applies --plan mode when resuming a session via --continue', async () => {
    let planMode = false;
    const session = makeSession({
      id: 'ses-latest',
      getStatus: mock(async () => ({
        model: 'k2',
        thinkingEffort: 'off',
        permission: 'manual',
        planMode,
        contextTokens: 10,
        maxContextTokens: 100,
        contextUsage: 0.1,
      })),
      setPlanMode: mock(async (enabled: boolean) => {
        planMode = enabled;
      }),
    });
    const harness = makeHarness(session, {
      listSessions: mock(async () => [{ id: 'ses-latest' }]),
    });
    const driver = makeDriver(harness, makeStartupInput({ continue: true, plan: true }));

    await expect(driver.init()).resolves.toBe(true);

    expect(session.setPlanMode).toHaveBeenCalledWith(true);
    expect(driver.state.appState.planMode).toBe(true);
  });

  it('skips setPlanMode when the resumed session is already in plan mode', async () => {
    const session = makeSession({
      id: 'ses-latest',
      getStatus: mock(async () => ({
        model: 'k2',
        thinkingEffort: 'off',
        permission: 'manual',
        planMode: true,
        contextTokens: 10,
        maxContextTokens: 100,
        contextUsage: 0.1,
      })),
      setPlanMode: mock(async () => {
        throw new Error('Already in plan mode');
      }),
    });
    const harness = makeHarness(session, {
      listSessions: mock(async () => [{ id: 'ses-latest' }]),
    });
    const driver = makeDriver(harness, makeStartupInput({ continue: true, plan: true }));

    await expect(driver.init()).resolves.toBe(true);

    expect(session.setPlanMode).not.toHaveBeenCalled();
    expect(driver.state.appState.planMode).toBe(true);
  });

  it('forces footer state to reflect --auto even if getStatus lags behind', async () => {
    const session = makeSession({
      id: 'ses-latest',
      getStatus: mock(async () => ({
        model: 'k2',
        thinkingEffort: 'off',
        permission: 'manual',
        planMode: false,
        contextTokens: 10,
        maxContextTokens: 100,
        contextUsage: 0.1,
      })),
      setPermission: mock(async () => {}),
    });
    const harness = makeHarness(session, {
      listSessions: mock(async () => [{ id: 'ses-latest' }]),
    });
    const driver = makeDriver(harness, makeStartupInput({ continue: true, auto: true }));

    await expect(driver.init()).resolves.toBe(true);

    expect(session.setPermission).toHaveBeenCalledWith('auto');
    expect(driver.state.appState.permissionMode).toBe('auto');
  });

  it('forces footer state to reflect --plan even if getStatus lags behind', async () => {
    const session = makeSession({
      id: 'ses-latest',
      getStatus: mock(async () => ({
        model: 'k2',
        thinkingEffort: 'off',
        permission: 'manual',
        planMode: false,
        contextTokens: 10,
        maxContextTokens: 100,
        contextUsage: 0.1,
      })),
      setPlanMode: mock(async () => {}),
    });
    const harness = makeHarness(session, {
      listSessions: mock(async () => [{ id: 'ses-latest' }]),
    });
    const driver = makeDriver(harness, makeStartupInput({ continue: true, plan: true }));

    await expect(driver.init()).resolves.toBe(true);

    expect(session.setPlanMode).toHaveBeenCalledWith(true);
    expect(driver.state.appState.planMode).toBe(true);
  });

  it('keeps --auto in the footer after session replay hydration', async () => {
    const session = makeSession({
      id: 'ses-latest',
      getResumeState: mock(() => createResumeState({ permissionMode: 'manual', planMode: false })),
    });
    const harness = makeHarness(session, {
      listSessions: mock(async () => [{ id: 'ses-latest' }]),
    });
    const driver = makeDriver(harness, makeStartupInput({ continue: true, auto: true }));

    await expect(driver.init()).resolves.toBe(true);
    await (
      driver as unknown as {
        finishStartup(shouldReplayHistory: boolean): Promise<void>;
      }
    ).finishStartup(true);

    expect(driver.state.appState.permissionMode).toBe('auto');
  });

  it('keeps --plan in the footer after session replay hydration', async () => {
    const session = makeSession({
      id: 'ses-latest',
      getResumeState: mock(() => createResumeState({ permissionMode: 'manual', planMode: false })),
    });
    const harness = makeHarness(session, {
      listSessions: mock(async () => [{ id: 'ses-latest' }]),
    });
    const driver = makeDriver(harness, makeStartupInput({ continue: true, plan: true }));

    await expect(driver.init()).resolves.toBe(true);
    await (
      driver as unknown as {
        finishStartup(shouldReplayHistory: boolean): Promise<void>;
      }
    ).finishStartup(true);

    expect(driver.state.appState.planMode).toBe(true);
  });

  it('shows the unavailable model warning when startup resumes a session', async () => {
    const session = makeSession({
      id: 'ses-latest',
      listMcpServers: mock(() => []),
      getResumeState: mock(() =>
        Object.assign(createResumeState(), {
          warning:
            'Session model "removed-model" is not configured in config.toml. Use /model to select an available model.',
        }),
      ),
    });
    const harness = makeHarness(session, {
      listSessions: mock(() => [{ id: 'ses-latest' }]),
    });
    const driver = makeDriver(harness, makeStartupInput({ continue: true }));

    expect(await driver.init()).toBe(true);
    await (
      driver as unknown as {
        finishStartup(shouldReplayHistory: boolean): Promise<void>;
      }
    ).finishStartup(true);

    const transcript = driver.state.transcriptContainer
      .render(120)
      .join('\n')
      .replaceAll(/\u001B\[[0-9;]*m/g, '');
    expect(transcript).toContain(
      'Warning: Session model "removed-model" is not configured in config.toml. Use /model to select an available model.',
    );
  });

  it('does not show the unavailable model warning when -m overrides the model on startup resume', async () => {
    let warning: string | undefined =
      'Session model "removed-model" is not configured in config.toml. Use /model to select an available model.';
    const session = makeSession({
      id: 'ses-target',
      listMcpServers: mock(() => []),
      setModel: mock(() => {
        warning = undefined;
      }),
      getResumeState: mock(() => Object.assign(createResumeState(), { warning })),
    });
    const harness = makeHarness(session, {
      listSessions: mock(() => [{ id: 'ses-target', workDir: '/tmp/proj-a' }]),
    });
    const driver = makeDriver(harness, makeStartupInput({ session: 'ses-target', model: 'k2' }));

    expect(await driver.init()).toBe(true);
    await (
      driver as unknown as {
        finishStartup(shouldReplayHistory: boolean): Promise<void>;
      }
    ).finishStartup(true);

    expect(session.setModel).toHaveBeenCalledWith('k2');
    const transcript = driver.state.transcriptContainer
      .render(120)
      .join('\n')
      .replaceAll(/\u001B\[[0-9;]*m/g, '');
    expect(transcript).not.toContain('is not configured in config.toml');
  });

  it('applies --auto permission when resuming an explicit session', async () => {
    let permission = 'manual';
    const session = makeSession({
      id: 'ses-target',
      getStatus: mock(async () => ({
        model: 'k2',
        thinkingEffort: 'off',
        permission,
        planMode: false,
        contextTokens: 10,
        maxContextTokens: 100,
        contextUsage: 0.1,
      })),
      setPermission: mock(async (mode: string) => {
        permission = mode;
      }),
    });
    const harness = makeHarness(session, {
      listSessions: mock(async () => [{ id: 'ses-target', workDir: '/tmp/proj-a' }]),
    });
    const driver = makeDriver(harness, makeStartupInput({ session: 'ses-target', auto: true }));

    await expect(driver.init()).resolves.toBe(true);

    expect(session.setPermission).toHaveBeenCalledWith('auto');
    expect(driver.state.appState.permissionMode).toBe('auto');
  });

  it('syncs a persisted goal when resuming a session', async () => {
    const goal = goalSnapshot({ status: 'blocked', terminalReason: 'needs input' });
    const session = makeSession({
      id: 'ses-latest',
      getGoal: mock(async () => ({ goal })),
    });
    const harness = makeHarness(session, {
      listSessions: mock(async () => [{ id: 'ses-latest' }]),
      getExperimentalFeatures: mock(async () => [{ id: 'micro_compaction', enabled: true }]),
    });
    const driver = makeDriver(harness, makeStartupInput({ continue: true }));

    await expect(driver.init()).resolves.toBe(true);

    expect(session.getGoal).toHaveBeenCalledTimes(1);
    expect(driver.state.appState.goal).toEqual(goal);
  });

  it('syncs goal state regardless of the goal flag', async () => {
    const goal = goalSnapshot();
    const session = makeSession({
      getGoal: mock(async () => ({ goal })),
    });
    const harness = makeHarness(session);
    const driver = makeDriver(harness, makeStartupInput());

    await expect(driver.init()).resolves.toBe(false);
    await driver.setSession(session);
    await driver.syncRuntimeState(session);

    // Materialize the startup session through the lazy-creation path (fresh
    // startup no longer creates one during init).
    if (driver.state.appState.model.length === 0) driver.state.appState.model = 'k2';
    await (driver as unknown as { ensureSession(): Promise<unknown> }).ensureSession();

    expect(session.getGoal).toHaveBeenCalled();
    expect(driver.state.appState.goal).toEqual(goal);
  });

  it('clears goal state when closing the current session', async () => {
    const goal = goalSnapshot();
    const session = makeSession({
      getGoal: mock(async () => ({ goal })),
    });
    const harness = makeHarness(session, {
      getExperimentalFeatures: mock(async () => [{ id: 'micro_compaction', enabled: true }]),
    });
    const driver = makeDriver(harness, makeStartupInput()) as unknown as RuntimeStateDriver;

    await expect(driver.init()).resolves.toBe(false);
    await driver.setSession(session);
    await driver.syncRuntimeState(session);

    // Materialize the startup session through the lazy-creation path (fresh
    // startup no longer creates one during init).
    if (driver.state.appState.model.length === 0) driver.state.appState.model = 'k2';
    await (driver as unknown as { ensureSession(): Promise<unknown> }).ensureSession();
    expect(driver.state.appState.goal).toEqual(goal);

    await driver.closeSession('test close');

    expect(driver.state.appState.goal).toBeNull();
  });

  it('applies the CLI model override when resuming a startup session', async () => {
    let model = 'k2';
    const session = makeSession({
      setModel: mock(async (nextModel: string) => {
        model = nextModel;
      }),
      getStatus: mock(async () => ({
        model,
        thinkingEffort: 'off',
        permission: 'manual',
        planMode: false,
        contextTokens: 10,
        maxContextTokens: 100,
        contextUsage: 0.1,
      })),
    });
    const harness = makeHarness(session, {
      listSessions: mock(async () => [{ id: 'ses-latest' }]),
    });
    const driver = makeDriver(
      harness,
      makeStartupInput({ continue: true, model: 'kimi-code/k2.5' }),
    );

    await expect(driver.init()).resolves.toBe(true);

    expect(session.setModel).toHaveBeenCalledWith('kimi-code/k2.5');
    expect(driver.state.appState.model).toBe('kimi-code/k2.5');
  });

  it('enters picker startup for bare --session without creating a session', async () => {
    const harness = makeHarness();
    const driver = makeDriver(harness, makeStartupInput({ session: '' }));

    await expect(driver.init()).resolves.toBe(false);

    expect(harness.createSession).not.toHaveBeenCalled();
    expect(harness.resumeSession).not.toHaveBeenCalled();
    expect(driver.state.startupState).toBe('picker');
  });

  it('applies --auto after picking a session from bare --session', async () => {
    let permission = 'manual';
    const session = makeSession({
      id: 'ses-picked',
      getStatus: mock(async () => ({
        model: 'k2',
        thinkingEffort: 'off',
        permission,
        planMode: false,
        contextTokens: 10,
        maxContextTokens: 100,
        contextUsage: 0.1,
      })),
      setPermission: mock(async (mode: string) => {
        permission = mode;
      }),
    });
    const harness = makeHarness(session, {
      listSessions: mock(async () => [
        {
          id: 'ses-picked',
          title: 'Picked session',
          workDir: '/tmp/proj-a',
          updatedAt: Date.now(),
        },
      ]),
    });
    const driver = makeDriver(harness, makeStartupInput({ session: '', auto: true }));

    await (driver as unknown as { initMainTui(): Promise<boolean> }).initMainTui();
    expect(driver.state.startupState).toBe('picker');
    await (
      driver as unknown as {
        dialogController: { bootstrapFromPicker(): Promise<void> };
      }
    ).dialogController.bootstrapFromPicker();

    const picker = driver.state.editorContainer.children[0] as { handleInput(data: string): void };
    picker.handleInput('\r');
    await new Promise((resolve) => setTimeout(resolve, 50));

    expect(session.setPermission).toHaveBeenCalledWith('auto');
    expect(driver.state.appState.permissionMode).toBe('auto');
  });

  it('skips setPlanMode after picking a session already in plan mode', async () => {
    const session = makeSession({
      id: 'ses-picked',
      getStatus: mock(async () => ({
        model: 'k2',
        thinkingEffort: 'off',
        permission: 'manual',
        planMode: true,
        contextTokens: 10,
        maxContextTokens: 100,
        contextUsage: 0.1,
      })),
      setPlanMode: mock(async () => {
        throw new Error('Already in plan mode');
      }),
    });
    const harness = makeHarness(session, {
      listSessions: mock(async () => [
        {
          id: 'ses-picked',
          title: 'Picked session',
          workDir: '/tmp/proj-a',
          updatedAt: Date.now(),
        },
      ]),
    });
    const driver = makeDriver(harness, makeStartupInput({ session: '', plan: true }));

    await (driver as unknown as { initMainTui(): Promise<boolean> }).initMainTui();
    expect(driver.state.startupState).toBe('picker');
    await (
      driver as unknown as {
        dialogController: { bootstrapFromPicker(): Promise<void> };
      }
    ).dialogController.bootstrapFromPicker();

    const picker = driver.state.editorContainer.children[0] as { handleInput(data: string): void };
    picker.handleInput('\r');
    await new Promise((resolve) => setTimeout(resolve, 50));

    expect(session.setPlanMode).not.toHaveBeenCalled();
    expect(driver.state.appState.planMode).toBe(true);
  });

  it('toggles the sessions picker from current cwd to all sessions with Ctrl+A', async () => {
    const currentWorkDirSession = {
      id: 'ses-cwd',
      title: 'Current cwd session',
      workDir: '/tmp/proj-a',
      updatedAt: Date.now(),
    };
    const otherWorkDirSession = {
      id: 'ses-other-cwd',
      title: 'Other cwd session',
      workDir: '/tmp/proj-b',
      updatedAt: Date.now() - 1000,
    };
    const listSessions = mock(async (input: { workDir?: string } = {}) => {
      if (input.workDir === '/tmp/proj-a') return [currentWorkDirSession];
      return [currentWorkDirSession, otherWorkDirSession];
    });
    const harness = makeHarness(makeSession({ id: 'ses-current' }), { listSessions });
    const driver = makeDriver(harness, makeStartupInput());
    await expect(driver.init()).resolves.toBe(false);

    await (driver as unknown as { showSessionPicker(): Promise<void> }).showSessionPicker();
    const picker = driver.state.editorContainer.children[0] as { handleInput(data: string): void };
    picker.handleInput('\u0001');
    await new Promise((resolve) => setTimeout(resolve, 50));

    expect(listSessions).toHaveBeenNthCalledWith(1, { workDir: '/tmp/proj-a' });
    expect(listSessions).toHaveBeenNthCalledWith(2, {});
    expect(driver.state.sessionsScope).toBe('all');
    expect(driver.state.sessions.map((session) => session.id)).toEqual([
      'ses-cwd',
      'ses-other-cwd',
    ]);
  });

  it('toggles the sessions picker from all sessions back to current cwd with Ctrl+A', async () => {
    const currentWorkDirSession = {
      id: 'ses-cwd',
      title: 'Current cwd session',
      workDir: '/tmp/proj-a',
      updatedAt: Date.now(),
    };
    const otherWorkDirSession = {
      id: 'ses-other-cwd',
      title: 'Other cwd session',
      workDir: '/tmp/proj-b',
      updatedAt: Date.now() - 1000,
    };
    const listSessions = mock(async (input: { workDir?: string } = {}) => {
      if (input.workDir === '/tmp/proj-a') return [currentWorkDirSession];
      return [currentWorkDirSession, otherWorkDirSession];
    });
    const harness = makeHarness(makeSession({ id: 'ses-current' }), { listSessions });
    const driver = makeDriver(harness, makeStartupInput());
    await expect(driver.init()).resolves.toBe(false);

    await (driver as unknown as { showSessionPicker(): Promise<void> }).showSessionPicker();
    const firstPicker = driver.state.editorContainer.children[0] as {
      handleInput(data: string): void;
    };
    firstPicker.handleInput('\u0001');
    await new Promise((resolve) => setTimeout(resolve, 50));
    const allPicker = driver.state.editorContainer.children[0] as {
      handleInput(data: string): void;
    };
    allPicker.handleInput('\u0001');
    await new Promise((resolve) => setTimeout(resolve, 50));

    expect(listSessions).toHaveBeenNthCalledWith(3, { workDir: '/tmp/proj-a' });
    expect(driver.state.sessionsScope).toBe('cwd');
    expect(driver.state.sessions.map((session) => session.id)).toEqual(['ses-cwd']);
  });

  it('does not remount the session picker after it is closed while a scope toggle is pending', async () => {
    const currentWorkDirSession = {
      id: 'ses-cwd',
      title: 'Current cwd session',
      workDir: '/tmp/proj-a',
      updatedAt: Date.now(),
    };
    const otherWorkDirSession = {
      id: 'ses-other-cwd',
      title: 'Other cwd session',
      workDir: '/tmp/proj-b',
      updatedAt: Date.now() - 1000,
    };
    let resolveAllSessions: ((value: unknown[]) => void) | undefined;
    const listSessions = mock((input: { workDir?: string } = {}) => {
      if (input.workDir === '/tmp/proj-a') return Promise.resolve([currentWorkDirSession]);
      return new Promise<unknown[]>((resolve) => {
        resolveAllSessions = resolve;
      });
    });
    const harness = makeHarness(makeSession({ id: 'ses-current' }), { listSessions });
    const driver = makeDriver(harness, makeStartupInput());
    const mountSessionPicker = spyOn(
      (
        driver as unknown as {
          dialogController: { mountSessionPicker(options: unknown): void };
        }
      ).dialogController,
      'mountSessionPicker',
    );
    await expect(driver.init()).resolves.toBe(false);

    await (driver as unknown as { showSessionPicker(): Promise<void> }).showSessionPicker();
    expect(mountSessionPicker).toHaveBeenCalledTimes(1);

    const picker = driver.state.editorContainer.children[0] as { handleInput(data: string): void };
    picker.handleInput('\u0001');
    (driver as unknown as { hideSessionPicker(): void }).hideSessionPicker();
    resolveAllSessions?.([currentWorkDirSession, otherWorkDirSession]);
    await new Promise((resolve) => setTimeout(resolve, 50));

    expect(driver.state.activeDialog).toBeNull();
    expect(mountSessionPicker).toHaveBeenCalledTimes(1);
  });

  function makePagedListSessionsPage() {
    const firstPage = Array.from({ length: 50 }, (_, index) => ({
      id: `ses-page1-${String(index).padStart(2, '0')}`,
      workDir: '/tmp/proj-a',
      updatedAt: Date.now() - index * 1000,
    }));
    return mock(async (input: { workDir?: string; before?: string } = {}) =>
      input.before === undefined
        ? { items: firstPage, nextCursor: 'ses-page1-49' }
        : {
            items: [{ id: 'ses-page2-0', workDir: '/tmp/proj-a', updatedAt: 0 }],
            nextCursor: undefined,
          },
    );
  }

  it('fetches the next session page when the picker scrolls to the fetched end', async () => {
    const listSessionsPage = makePagedListSessionsPage();
    const harness = makeHarness(makeSession({ id: 'ses-current' }), { listSessionsPage });
    const driver = makeDriver(harness, makeStartupInput());
    await expect(driver.init()).resolves.toBe(false);

    await (driver as unknown as { showSessionPicker(): Promise<void> }).showSessionPicker();
    expect(listSessionsPage).toHaveBeenCalledWith({ workDir: '/tmp/proj-a', limit: 50 });
    expect(driver.state.sessions).toHaveLength(50);

    const picker = driver.state.editorContainer.children[0] as { handleInput(data: string): void };
    for (let i = 0; i < 49; i++) {
      picker.handleInput('\u001B[B');
    }
    await waitForAssertion(() => {
      expect(driver.state.sessions).toHaveLength(51);
    });

    expect(listSessionsPage).toHaveBeenLastCalledWith({
      workDir: '/tmp/proj-a',
      limit: 50,
      before: 'ses-page1-49',
    });
    expect(driver.state.sessions.map((session) => session.id)).toContain('ses-page2-0');
  });

  it('drains the remaining session pages in the background once a query is typed', async () => {
    const listSessionsPage = makePagedListSessionsPage();
    const harness = makeHarness(makeSession({ id: 'ses-current' }), { listSessionsPage });
    const driver = makeDriver(harness, makeStartupInput());
    await expect(driver.init()).resolves.toBe(false);

    await (driver as unknown as { showSessionPicker(): Promise<void> }).showSessionPicker();
    expect(driver.state.sessions).toHaveLength(50);

    const picker = driver.state.editorContainer.children[0] as { handleInput(data: string): void };
    picker.handleInput('x');
    await waitForAssertion(() => {
      expect(driver.state.sessions).toHaveLength(51);
    });

    expect(listSessionsPage).toHaveBeenLastCalledWith({
      workDir: '/tmp/proj-a',
      limit: 50,
      before: 'ses-page1-49',
    });
  });

  it('continues the search drain after an in-flight scroll fetch settles', async () => {
    const firstPage = Array.from({ length: 50 }, (_, index) => ({
      id: `ses-page1-${String(index).padStart(2, '0')}`,
      workDir: '/tmp/proj-a',
      updatedAt: Date.now() - index * 1000,
    }));
    let resolveScrollPage!: (page: { items: unknown[]; nextCursor?: string }) => void;
    const listSessionsPage = mock((input: { workDir?: string; before?: string } = {}) => {
      if (input.before === undefined) {
        return Promise.resolve({ items: firstPage, nextCursor: 'ses-page1-49' });
      }
      if (input.before === 'ses-page1-49') {
        return new Promise<{ items: unknown[]; nextCursor?: string }>((resolve) => {
          resolveScrollPage = resolve;
        });
      }
      return Promise.resolve({
        items: [{ id: 'ses-page3-0', workDir: '/tmp/proj-a', updatedAt: 0 }],
        nextCursor: undefined,
      });
    });
    const harness = makeHarness(makeSession({ id: 'ses-current' }), { listSessionsPage });
    const driver = makeDriver(harness, makeStartupInput());
    await expect(driver.init()).resolves.toBe(false);

    await (driver as unknown as { showSessionPicker(): Promise<void> }).showSessionPicker();
    const picker = driver.state.editorContainer.children[0] as { handleInput(data: string): void };
    for (let i = 0; i < 49; i++) {
      picker.handleInput('\u001B[B');
    }
    await waitForAssertion(() => {
      expect(listSessionsPage).toHaveBeenCalledWith({
        workDir: '/tmp/proj-a',
        limit: 50,
        before: 'ses-page1-49',
      });
    });

    picker.handleInput('x');
    resolveScrollPage({
      items: [{ id: 'ses-page2-0', workDir: '/tmp/proj-a', updatedAt: 1 }],
      nextCursor: 'ses-page2-0',
    });
    await waitForAssertion(() => {
      expect(driver.state.sessions).toHaveLength(52);
    });
    expect(listSessionsPage).toHaveBeenLastCalledWith({
      workDir: '/tmp/proj-a',
      limit: 50,
      before: 'ses-page2-0',
    });
  });

  it('clears the sessions picker search query when toggling scope with Ctrl+A', async () => {
    const currentWorkDirSession = {
      id: 'ses-cwd',
      title: 'Current cwd session',
      workDir: '/tmp/proj-a',
      updatedAt: Date.now(),
    };
    const otherWorkDirSession = {
      id: 'ses-other-cwd',
      title: 'Other cwd session',
      workDir: '/tmp/proj-b',
      updatedAt: Date.now() - 1000,
    };
    const listSessions = mock(async (input: { workDir?: string } = {}) => {
      if (input.workDir === '/tmp/proj-a') return [currentWorkDirSession];
      return [currentWorkDirSession, otherWorkDirSession];
    });
    const harness = makeHarness(makeSession({ id: 'ses-current' }), { listSessions });
    const driver = makeDriver(harness, makeStartupInput());
    await expect(driver.init()).resolves.toBe(false);

    await (driver as unknown as { showSessionPicker(): Promise<void> }).showSessionPicker();
    const firstPicker = driver.state.editorContainer.children[0] as {
      handleInput(data: string): void;
      render(width: number): readonly string[];
    };
    firstPicker.handleInput('c');
    firstPicker.handleInput('w');
    firstPicker.handleInput('d');
    expect(firstPicker.render(160).join('\n')).toContain('Search: cwd');

    firstPicker.handleInput('\u0001');
    await new Promise((resolve) => setTimeout(resolve, 50));

    const allPicker = driver.state.editorContainer.children[0] as {
      handleInput(data: string): void;
      render(width: number): readonly string[];
    };
    const output = allPicker.render(160).join('\n');

    expect(driver.state.sessionsScope).toBe('all');
    expect(output).toContain('All sessions');
    expect(output).toContain('(type to search)');
    expect(output).not.toContain('Search: cwd');
  });

  it('deletes a session from the picker and refreshes the list', async () => {
    const sesA = { id: 'ses-a', title: 'Session A', workDir: '/tmp/proj-a', updatedAt: Date.now() };
    const sesB = {
      id: 'ses-b',
      title: 'Session B',
      workDir: '/tmp/proj-a',
      updatedAt: Date.now() - 1000,
    };
    let deleted = false;
    const listSessions = mock(async () => (deleted ? [sesB] : [sesA, sesB]));
    const deleteSession = mock(async () => {
      deleted = true;
    });
    const harness = makeHarness(makeSession({ id: 'ses-current' }), {
      listSessions,
      deleteSession,
    });
    const driver = makeDriver(harness, makeStartupInput());
    await expect(driver.init()).resolves.toBe(false);

    await (driver as unknown as { showSessionPicker(): Promise<void> }).showSessionPicker();
    const picker = driver.state.editorContainer.children[0] as {
      handleInput(data: string): void;
      render(width: number): readonly string[];
    };
    picker.handleInput('\u0018');
    expect(picker.render(160).join('\n')).toContain('Delete session "Session A"? [y/N]');
    picker.handleInput('y');

    await waitForAssertion(() => {
      expect(deleteSession).toHaveBeenCalledWith('ses-a');
    });
    await waitForAssertion(() => {
      const remounted = driver.state.editorContainer.children[0] as {
        render(width: number): readonly string[];
      };
      expect(remounted.render(160).join('\n')).not.toContain('Session A');
    });
    expect(driver.state.activeDialog).toBe('session-picker');
  });

  it('deleting the current session closes it, deletes it, and starts a new session', async () => {
    const session = makeSession({ id: 'ses-current' });
    const sesCurrent = {
      id: 'ses-current',
      title: 'Current session',
      workDir: '/tmp/proj-a',
      updatedAt: Date.now(),
    };
    let resolveDelete!: () => void;
    const deleteSession = mock(
      () =>
        new Promise<void>((resolve) => {
          resolveDelete = resolve;
        }),
    );
    const harness = makeHarness(session, {
      listSessions: mock(async () => [sesCurrent]),
      deleteSession,
    });
    const driver = makeDriver(harness, makeStartupInput({ model: 'k2' }));
    await expect(driver.init()).resolves.toBe(false);

    await (driver as unknown as { createNewSession(): Promise<void> }).createNewSession();
    expect(driver.state.appState.sessionId).toBe('ses-current');
    // Contentless current sessions are filtered out of picker rows; fake content so the row exists.
    spyOn(
      driver as unknown as { hasSessionContent(): boolean },
      'hasSessionContent',
    ).mockReturnValue(true);

    await (driver as unknown as { showSessionPicker(): Promise<void> }).showSessionPicker();
    const picker = driver.state.editorContainer.children[0] as { handleInput(data: string): void };
    picker.handleInput('\u0018');
    picker.handleInput('y');

    // The picker (and its input lock) stays mounted until the replacement
    // session is ready; the editor must not accept input mid-flight.
    await waitForAssertion(() => {
      expect(deleteSession).toHaveBeenCalledWith('ses-current');
    });
    expect(driver.state.activeDialog).toBe('session-picker');
    resolveDelete();

    await waitForAssertion(() => {
      expect(harness.createSession).toHaveBeenCalledTimes(2);
    });
    expect(session.close).toHaveBeenCalled();
    expect(driver.state.activeDialog).toBeNull();
  });

  it('reattaches to the current session when deleting it fails', async () => {
    const session = makeSession({ id: 'ses-current' });
    const sesCurrent = {
      id: 'ses-current',
      title: 'Current session',
      workDir: '/tmp/proj-a',
      updatedAt: Date.now(),
    };
    const deleteSession = mock(async () => {
      throw new Error('boom');
    });
    const harness = makeHarness(session, {
      listSessions: mock(async () => [sesCurrent]),
      deleteSession,
    });
    const driver = makeDriver(harness, makeStartupInput({ model: 'k2' }));
    await expect(driver.init()).resolves.toBe(false);

    await (driver as unknown as { createNewSession(): Promise<void> }).createNewSession();
    spyOn(
      driver as unknown as { hasSessionContent(): boolean },
      'hasSessionContent',
    ).mockReturnValue(true);

    await (driver as unknown as { showSessionPicker(): Promise<void> }).showSessionPicker();
    const picker = driver.state.editorContainer.children[0] as { handleInput(data: string): void };
    picker.handleInput('\u0018');
    picker.handleInput('y');

    await waitForAssertion(() => {
      expect(harness.resumeSession).toHaveBeenCalledWith({
        id: 'ses-current',
        replayTurnLimit: REPLAY_TURN_LIMIT,
      });
    });
    await waitForAssertion(() => {
      expect(driver.state.appState.sessionId).toBe('ses-current');
    });
    const transcript = driver.state.transcriptContainer.render(160).join('\n');
    expect(transcript).toContain('Failed to delete session ses-current');
    expect(harness.createSession).toHaveBeenCalledTimes(1);
  });

  it('reattaches when closing the current session fails during deletion', async () => {
    const session = makeSession({
      id: 'ses-current',
      close: mock(async () => {
        throw new Error('close boom');
      }),
    });
    const sesCurrent = {
      id: 'ses-current',
      title: 'Current session',
      workDir: '/tmp/proj-a',
      updatedAt: Date.now(),
    };
    const deleteSession = mock(async () => {});
    const harness = makeHarness(session, {
      listSessions: mock(async () => [sesCurrent]),
      deleteSession,
    });
    const driver = makeDriver(harness, makeStartupInput({ model: 'k2' }));
    await expect(driver.init()).resolves.toBe(false);

    await (driver as unknown as { createNewSession(): Promise<void> }).createNewSession();
    spyOn(
      driver as unknown as { hasSessionContent(): boolean },
      'hasSessionContent',
    ).mockReturnValue(true);

    await (driver as unknown as { showSessionPicker(): Promise<void> }).showSessionPicker();
    const picker = driver.state.editorContainer.children[0] as { handleInput(data: string): void };
    picker.handleInput('\u0018');
    picker.handleInput('y');

    await waitForAssertion(() => {
      expect(harness.resumeSession).toHaveBeenCalledWith({
        id: 'ses-current',
        replayTurnLimit: REPLAY_TURN_LIMIT,
      });
    });
    expect(deleteSession).not.toHaveBeenCalled();
    await waitForAssertion(() => {
      expect(driver.state.appState.sessionId).toBe('ses-current');
    });
    const transcript = driver.state.transcriptContainer.render(160).join('\n');
    expect(transcript).toContain('Failed to delete session ses-current');
  });

  it('drops the deleted row locally when the post-delete list refresh fails', async () => {
    const sesA = { id: 'ses-a', title: 'Session A', workDir: '/tmp/proj-a', updatedAt: Date.now() };
    const sesB = {
      id: 'ses-b',
      title: 'Session B',
      workDir: '/tmp/proj-a',
      updatedAt: Date.now() - 1000,
    };
    let refreshCalls = 0;
    const listSessions = mock(async () => {
      refreshCalls += 1;
      if (refreshCalls > 1) throw new Error('refresh boom');
      return [sesA, sesB];
    });
    const deleteSession = mock(async () => {});
    const harness = makeHarness(makeSession({ id: 'ses-current' }), {
      listSessions,
      deleteSession,
    });
    const driver = makeDriver(harness, makeStartupInput());
    await expect(driver.init()).resolves.toBe(false);

    await (driver as unknown as { showSessionPicker(): Promise<void> }).showSessionPicker();
    const picker = driver.state.editorContainer.children[0] as { handleInput(data: string): void };
    picker.handleInput('\u0018');
    picker.handleInput('y');

    await waitForAssertion(() => {
      expect(deleteSession).toHaveBeenCalledWith('ses-a');
    });
    await waitForAssertion(() => {
      const remounted = driver.state.editorContainer.children[0] as {
        render(width: number): readonly string[];
      };
      const output = remounted.render(160).join('\n');
      expect(output).not.toContain('Session A');
      expect(output).toContain('Session B');
    });
    expect(driver.state.activeDialog).toBe('session-picker');
  });

  it('keeps the picker open and surfaces an error when deletion fails', async () => {
    const sesA = { id: 'ses-a', title: 'Session A', workDir: '/tmp/proj-a', updatedAt: Date.now() };
    const deleteSession = mock(async () => {
      throw new Error('boom');
    });
    const harness = makeHarness(makeSession({ id: 'ses-current' }), {
      listSessions: mock(async () => [sesA]),
      deleteSession,
    });
    const driver = makeDriver(harness, makeStartupInput());
    await expect(driver.init()).resolves.toBe(false);

    await (driver as unknown as { showSessionPicker(): Promise<void> }).showSessionPicker();
    const picker = driver.state.editorContainer.children[0] as { handleInput(data: string): void };
    picker.handleInput('\u0018');
    picker.handleInput('y');

    await waitForAssertion(() => {
      const transcript = driver.state.transcriptContainer.render(160).join('\n');
      expect(transcript).toContain('Failed to delete session ses-a');
    });
    expect(driver.state.activeDialog).toBe('session-picker');
  });

  it('does not arm deletion while a picker selection is in flight', async () => {
    const picked = makeSession({ id: 'ses-2' });
    let resolveResume!: (session: unknown) => void;
    const resumeSession = mock(
      () =>
        new Promise((resolve) => {
          resolveResume = resolve;
        }),
    );
    const deleteSession = mock(async () => {});
    const harness = makeHarness(makeSession({ id: 'ses-current' }), {
      resumeSession,
      deleteSession,
      listSessions: mock(async () => [
        { id: 'ses-2', title: 'Other session', workDir: '/tmp/proj-a', updatedAt: Date.now() },
      ]),
    });
    const driver = makeDriver(harness, makeStartupInput());
    await expect(driver.init()).resolves.toBe(false);

    await (driver as unknown as { showSessionPicker(): Promise<void> }).showSessionPicker();
    const picker = driver.state.editorContainer.children[0] as {
      handleInput(data: string): void;
      render(width: number): readonly string[];
    };
    picker.handleInput('\r');
    await waitForAssertion(() => {
      expect(resumeSession).toHaveBeenCalled();
    });

    picker.handleInput('\u0018');
    expect(picker.render(160).join('\n')).not.toContain('Delete session');
    expect(deleteSession).not.toHaveBeenCalled();

    resolveResume(picked);
    await waitForAssertion(() => {
      expect(driver.state.activeDialog).toBeNull();
    });
  });

  it('does not remount the picker while a deletion is in flight and a scope toggle is pending', async () => {
    const sesA = { id: 'ses-a', title: 'Session A', workDir: '/tmp/proj-a', updatedAt: Date.now() };
    const sesB = {
      id: 'ses-b',
      title: 'Session B',
      workDir: '/tmp/proj-a',
      updatedAt: Date.now() - 1000,
    };
    let resolveAllSessions: ((value: unknown[]) => void) | undefined;
    let resolveDelete: (() => void) | undefined;
    let allFetchPending = true;
    const listSessions = mock((input: { workDir?: string } = {}) => {
      if (input.workDir === '/tmp/proj-a') return Promise.resolve([sesA, sesB]);
      if (allFetchPending) {
        allFetchPending = false;
        return new Promise<unknown[]>((resolve) => {
          resolveAllSessions = resolve;
        });
      }
      return Promise.resolve([sesA, sesB]);
    });
    const deleteSession = mock(
      () =>
        new Promise<void>((resolve) => {
          resolveDelete = resolve;
        }),
    );
    const harness = makeHarness(makeSession({ id: 'ses-current' }), {
      listSessions,
      deleteSession,
    });
    const driver = makeDriver(harness, makeStartupInput());
    const mountSessionPicker = spyOn(
      (
        driver as unknown as {
          dialogController: { mountSessionPicker(options: unknown): void };
        }
      ).dialogController,
      'mountSessionPicker',
    );
    await expect(driver.init()).resolves.toBe(false);

    await (driver as unknown as { showSessionPicker(): Promise<void> }).showSessionPicker();
    expect(mountSessionPicker).toHaveBeenCalledTimes(1);

    const picker = driver.state.editorContainer.children[0] as { handleInput(data: string): void };
    picker.handleInput('\u0001');
    picker.handleInput('\u0018');
    picker.handleInput('y');
    await waitForAssertion(() => {
      expect(deleteSession).toHaveBeenCalledWith('ses-a');
    });

    resolveAllSessions?.([sesA, sesB]);
    await new Promise((resolve) => setTimeout(resolve, 50));

    expect(mountSessionPicker).toHaveBeenCalledTimes(1);
    expect(driver.state.editorContainer.children[0]).toBe(picker as EditorChild);

    resolveDelete?.();
    await waitForAssertion(() => {
      expect(mountSessionPicker).toHaveBeenCalledTimes(2);
    });
  });

  it('does not remount the picker while a selection is in flight and a scope toggle is pending', async () => {
    const picked = makeSession({ id: 'ses-2' });
    const ses2 = {
      id: 'ses-2',
      title: 'Other session',
      workDir: '/tmp/proj-a',
      updatedAt: Date.now(),
    };
    let resolveAllSessions: ((value: unknown[]) => void) | undefined;
    let resolveResume: ((value: unknown) => void) | undefined;
    const listSessions = mock((input: { workDir?: string } = {}) => {
      if (input.workDir === '/tmp/proj-a') return Promise.resolve([ses2]);
      return new Promise<unknown[]>((resolve) => {
        resolveAllSessions = resolve;
      });
    });
    const resumeSession = mock(
      () =>
        new Promise((resolve) => {
          resolveResume = resolve;
        }),
    );
    const harness = makeHarness(makeSession({ id: 'ses-current' }), {
      listSessions,
      resumeSession,
    });
    const driver = makeDriver(harness, makeStartupInput());
    const mountSessionPicker = spyOn(
      (
        driver as unknown as {
          dialogController: { mountSessionPicker(options: unknown): void };
        }
      ).dialogController,
      'mountSessionPicker',
    );
    await expect(driver.init()).resolves.toBe(false);

    await (driver as unknown as { showSessionPicker(): Promise<void> }).showSessionPicker();
    expect(mountSessionPicker).toHaveBeenCalledTimes(1);

    const picker = driver.state.editorContainer.children[0] as { handleInput(data: string): void };
    picker.handleInput('\u0001');
    picker.handleInput('\r');
    await waitForAssertion(() => {
      expect(resumeSession).toHaveBeenCalled();
    });

    resolveAllSessions?.([ses2]);
    await new Promise((resolve) => setTimeout(resolve, 50));

    expect(mountSessionPicker).toHaveBeenCalledTimes(1);
    expect(driver.state.editorContainer.children[0]).toBe(picker as EditorChild);

    resolveResume?.(picked);
    await waitForAssertion(() => {
      expect(driver.state.activeDialog).toBeNull();
    });
  });

  it('resets the detached UI when replacement creation fails after deleting the current session', async () => {
    const session = makeSession({ id: 'ses-current' });
    const sesCurrent = {
      id: 'ses-current',
      title: 'Current session',
      workDir: '/tmp/proj-a',
      updatedAt: Date.now(),
    };
    const deleteSession = mock(async () => {});
    const harness = makeHarness(session, {
      listSessions: mock(async () => [sesCurrent]),
      deleteSession,
    });
    const driver = makeDriver(harness, makeStartupInput({ model: 'k2' }));
    await expect(driver.init()).resolves.toBe(false);

    await (driver as unknown as { createNewSession(): Promise<void> }).createNewSession();
    expect(driver.state.appState.sessionId).toBe('ses-current');
    // Contentless current sessions are filtered out of picker rows; fake content so the row exists.
    spyOn(
      driver as unknown as { hasSessionContent(): boolean },
      'hasSessionContent',
    ).mockReturnValue(true);
    harness.createSession.mockRejectedValueOnce(new Error('create boom'));

    await (driver as unknown as { showSessionPicker(): Promise<void> }).showSessionPicker();
    const picker = driver.state.editorContainer.children[0] as { handleInput(data: string): void };
    picker.handleInput('\u0018');
    picker.handleInput('y');

    await waitForAssertion(() => {
      const transcript = driver.state.transcriptContainer.render(160).join('\n');
      expect(transcript).toContain('Failed to start a new session');
    });
    expect(driver.state.appState.sessionId).toBe('');
    expect(driver.state.activeDialog).toBeNull();
    const transcript = driver.state.transcriptContainer.render(160).join('\n');
    expect(transcript).not.toContain('Started a new session (ses-current)');
  });

  it('resets the detached UI when recovery creation also fails after a failed delete', async () => {
    const session = makeSession({ id: 'ses-current' });
    const sesCurrent = {
      id: 'ses-current',
      title: 'Current session',
      workDir: '/tmp/proj-a',
      updatedAt: Date.now(),
    };
    const deleteSession = mock(async () => {
      throw new Error('delete boom');
    });
    const resumeSession = mock(async () => {
      throw new Error('resume boom');
    });
    const harness = makeHarness(session, {
      listSessions: mock(async () => [sesCurrent]),
      deleteSession,
      resumeSession,
    });
    const driver = makeDriver(harness, makeStartupInput({ model: 'k2' }));
    await expect(driver.init()).resolves.toBe(false);

    await (driver as unknown as { createNewSession(): Promise<void> }).createNewSession();
    expect(driver.state.appState.sessionId).toBe('ses-current');
    // Contentless current sessions are filtered out of picker rows; fake content so the row exists.
    spyOn(
      driver as unknown as { hasSessionContent(): boolean },
      'hasSessionContent',
    ).mockReturnValue(true);
    harness.createSession.mockRejectedValueOnce(new Error('create boom'));

    await (driver as unknown as { showSessionPicker(): Promise<void> }).showSessionPicker();
    const picker = driver.state.editorContainer.children[0] as { handleInput(data: string): void };
    picker.handleInput('\u0018');
    picker.handleInput('y');

    await waitForAssertion(() => {
      const transcript = driver.state.transcriptContainer.render(160).join('\n');
      expect(transcript).toContain('Failed to delete session ses-current');
    });
    expect(driver.state.appState.sessionId).toBe('');
    expect(driver.state.activeDialog).toBeNull();
    const transcript = driver.state.transcriptContainer.render(160).join('\n');
    expect(transcript).not.toContain('Started a new session (ses-current)');
  });

  it('does not resume a session from a different cwd and shows a cd hint', async () => {
    const currentWorkDirSession = {
      id: 'ses-cwd',
      title: 'Current cwd session',
      workDir: '/tmp/proj-a',
      updatedAt: Date.now(),
    };
    const otherWorkDirSession = {
      id: 'ses-other-cwd',
      title: 'Other cwd session',
      workDir: '/tmp/proj-b',
      updatedAt: Date.now() - 1000,
    };
    const resumeSession = mock(async () => makeSession({ id: 'ses-other-cwd' }));
    const harness = makeHarness(makeSession({ id: 'ses-current' }), {
      resumeSession,
      listSessions: mock(async () => [currentWorkDirSession, otherWorkDirSession]),
    });
    const driver = makeDriver(harness, makeStartupInput());
    await expect(driver.init()).resolves.toBe(false);
    copyTextToClipboardMock.mockClear();

    await (driver as unknown as { showSessionPicker(): Promise<void> }).showSessionPicker();
    const picker = driver.state.editorContainer.children[0] as { handleInput(data: string): void };
    picker.handleInput('\u001B[B');
    picker.handleInput('\r');
    await new Promise((resolve) => setTimeout(resolve, 50));

    expect(resumeSession).not.toHaveBeenCalled();
    expect(driver.state.activeDialog).toBeNull();
    expect(copyTextToClipboardMock).not.toHaveBeenCalled();
    const transcript = driver.state.transcriptContainer.render(160).join('\n');
    expect(transcript).toContain("Selected session's working directory no longer exists:");
    expect(transcript).toContain('/tmp/proj-b');
  });

  it('copies a shell-safe resume command for another cwd with metacharacters', async () => {
    const otherWorkDir = join(tmpdir(), 'proj$(touch pwned)');
    await mkdir(otherWorkDir, { recursive: true });
    const currentWorkDirSession = {
      id: 'ses-cwd',
      title: 'Current cwd session',
      workDir: '/tmp/proj-a',
      updatedAt: Date.now(),
    };
    const otherWorkDirSession = {
      id: 'ses-other-cwd',
      title: 'Other cwd session',
      workDir: otherWorkDir,
      updatedAt: Date.now() - 1000,
    };
    const resumeSession = mock(async () => makeSession({ id: 'ses-other-cwd' }));
    const harness = makeHarness(makeSession({ id: 'ses-current' }), {
      resumeSession,
      listSessions: mock(async () => [currentWorkDirSession, otherWorkDirSession]),
    });
    const driver = makeDriver(harness, makeStartupInput());
    await expect(driver.init()).resolves.toBe(false);
    copyTextToClipboardMock.mockClear();

    await (driver as unknown as { showSessionPicker(): Promise<void> }).showSessionPicker();
    const picker = driver.state.editorContainer.children[0] as { handleInput(data: string): void };
    picker.handleInput('\u001B[B');
    picker.handleInput('\r');
    await new Promise((resolve) => setTimeout(resolve, 50));

    expect(resumeSession).not.toHaveBeenCalled();
    const expectedResumeCmd = `cd ${quoteShellArg(otherWorkDir)} && kimi --resume ${quoteShellArg('ses-other-cwd')}`;
    expect(copyTextToClipboardMock).toHaveBeenCalledWith(expectedResumeCmd);
    const transcript = driver.state.transcriptContainer.render(160).join('\n');
    expect(transcript).toContain(`To resume, run: ${expectedResumeCmd}`);
  });

  it('exits after picking another cwd from the startup picker', async () => {
    const currentWorkDirSession = {
      id: 'ses-cwd',
      title: 'Current cwd session',
      workDir: '/tmp/proj-a',
      updatedAt: Date.now(),
    };
    const otherWorkDirSession = {
      id: 'ses-other-cwd',
      title: 'Other cwd session',
      workDir: '/tmp/proj-b',
      updatedAt: Date.now() - 1000,
    };
    const resumeSession = mock(async () => makeSession({ id: 'ses-other-cwd' }));
    const harness = makeHarness(makeSession({ id: 'ses-current' }), {
      resumeSession,
      listSessions: mock(async () => [currentWorkDirSession, otherWorkDirSession]),
    });
    const driver = makeDriver(harness, makeStartupInput({ session: '' }));
    const stop = spyOn(driver, 'stop').mockResolvedValue();
    copyTextToClipboardMock.mockClear();

    await expect((driver as unknown as MigrateExitDriver).initMainTui()).resolves.toBe(false);
    await (
      driver as unknown as {
        dialogController: { bootstrapFromPicker(): Promise<void> };
      }
    ).dialogController.bootstrapFromPicker();

    const picker = driver.state.editorContainer.children[0] as { handleInput(data: string): void };
    picker.handleInput('\u001B[B');
    picker.handleInput('\r');
    await new Promise((resolve) => setTimeout(resolve, 50));

    expect(resumeSession).not.toHaveBeenCalled();
    expect(copyTextToClipboardMock).not.toHaveBeenCalled();
    expect(stop).toHaveBeenCalledTimes(1);
    expect(stop).toHaveBeenCalledWith(0);
  });

  it('does not apply startup flags when switching sessions via the /sessions picker', async () => {
    const initial = makeSession({ id: 'ses-1' });
    const picked = makeSession({
      id: 'ses-2',
      setPermission: mock(async () => {}),
      setPlanMode: mock(async () => {
        throw new Error('Already in plan mode');
      }),
    });
    const harness = makeHarness(initial, {
      resumeSession: mock(async () => picked),
      listSessions: mock(async () => [
        {
          id: 'ses-2',
          title: 'Other session',
          workDir: '/tmp/proj-a',
          updatedAt: Date.now(),
        },
      ]),
    });
    const driver = makeDriver(harness, makeStartupInput({ auto: true, plan: true }));
    await expect(driver.init()).resolves.toBe(false);

    await (driver as unknown as { showSessionPicker(): Promise<void> }).showSessionPicker();
    const picker = driver.state.editorContainer.children[0] as { handleInput(data: string): void };
    picker.handleInput('\r');
    await new Promise((resolve) => setTimeout(resolve, 50));

    expect(driver.state.appState.sessionId).toBe('ses-2');
    expect(picked.setPermission).not.toHaveBeenCalled();
    expect(picked.setPlanMode).not.toHaveBeenCalled();
    expect(driver.state.appState.permissionMode).toBe('manual');
    expect(driver.state.appState.planMode).toBe(false);
  });

  it('clears startup picker exit confirmation before resuming a selected session', async () => {
    const session = makeSession({ id: 'ses-picked' });
    const harness = makeHarness(session, {
      listSessions: mock(async () => [
        {
          id: 'ses-picked',
          title: 'Picked session',
          workDir: '/tmp/proj-a',
          updatedAt: Date.now(),
        },
      ]),
    });
    const driver = makeDriver(harness, makeStartupInput({ session: '' }));
    const stop = spyOn(driver, 'stop').mockResolvedValue();

    await expect((driver as unknown as MigrateExitDriver).initMainTui()).resolves.toBe(false);
    await (
      driver as unknown as {
        dialogController: { bootstrapFromPicker(): Promise<void> };
      }
    ).dialogController.bootstrapFromPicker();

    const picker = driver.state.editorContainer.children[0] as { handleInput(data: string): void };
    picker.handleInput('\u0003');
    picker.handleInput('\r');
    await new Promise((resolve) => setTimeout(resolve, 50));

    driver.state.editor.onCtrlC?.();

    expect(stop).not.toHaveBeenCalled();
  });

  it('tracks terminal theme reports while auto theme is active', () => {
    // currentTheme is a process-wide singleton, so a file that switched to the
    // light palette earlier leaves this test starting from light. Pin the
    // dark palette the assertions below assume before installing tracking.
    currentTheme.setPalette(darkColors, 'dark');
    const harness = makeHarness();
    const driver = makeDriver(
      harness,
      makeStartupInput({}, { theme: 'auto' }),
    ) as unknown as ThemeTrackingDriver;
    const { listeners, write, addInputListener } = captureInputListeners(driver);

    driver.refreshTerminalThemeTracking();

    expect(addInputListener).toHaveBeenCalledTimes(1);
    expect(write).toHaveBeenCalledWith(ENABLE_TERMINAL_THEME_REPORTING);
    expect(write).toHaveBeenCalledWith(OSC11_QUERY);
    expect(write).toHaveBeenCalledWith(QUERY_TERMINAL_THEME);
    expect(listeners).toHaveLength(1);

    write.mockClear();
    expect(listeners[0]?.(TERMINAL_THEME_LIGHT)).toEqual({ consume: true });
    expect(write).toHaveBeenCalledWith(OSC11_QUERY);
    expect(driver.state.appState.theme).toBe('auto');
    expect(driver.state.ui.requestRender).not.toHaveBeenCalled();

    expect(listeners[0]?.(DARK_OSC11_REPORT)).toEqual({ consume: true });
    expect(driver.state.appState.theme).toBe('auto');
    expect(driver.state.ui.requestRender).not.toHaveBeenCalled();

    expect(listeners[0]?.(LIGHT_OSC11_REPORT)).toEqual({ consume: true });
    expect(driver.state.appState.theme).toBe('auto');
    expect(driver.state.ui.requestRender).toHaveBeenCalled();
  });

  it('does not track terminal theme reports for explicit themes', () => {
    const harness = makeHarness();
    const driver = makeDriver(harness, makeStartupInput()) as unknown as ThemeTrackingDriver;
    const { write, addInputListener } = captureInputListeners(driver);

    driver.refreshTerminalThemeTracking();

    expect(addInputListener).not.toHaveBeenCalled();
    expect(write).not.toHaveBeenCalled();
  });

  it('disables terminal theme reports after leaving auto theme', () => {
    const harness = makeHarness();
    const driver = makeDriver(
      harness,
      makeStartupInput({}, { theme: 'auto' }),
    ) as unknown as ThemeTrackingDriver;
    const { write, removeInputListener } = captureInputListeners(driver);

    driver.refreshTerminalThemeTracking();
    driver.state.appState.theme = 'dark';
    driver.refreshTerminalThemeTracking();

    expect(removeInputListener).toHaveBeenCalledTimes(1);
    expect(write).toHaveBeenCalledWith(DISABLE_TERMINAL_THEME_REPORTING);
  });

  it('preserves fresh startup yolo and plan intent after OAuth login', async () => {
    const session = makeSession({
      getStatus: mock(async () => ({
        model: 'k2',
        thinkingEffort: 'off',
        permission: 'yolo',
        planMode: true,
        contextTokens: 10,
        maxContextTokens: 100,
        contextUsage: 0.1,
      })),
    });
    const createSession = mock()
      .mockRejectedValueOnce(loginRequiredError())
      .mockResolvedValueOnce(session);
    const harness = makeHarness(session, {
      getConfig: mock(async () => ({
        defaultModel: 'k2',
        thinking: { enabled: false },
        models: {
          k2: { model: 'moonshot-v1', maxContextSize: 100 },
        },
      })),
      createSession,
    });
    const driver = makeDriver(harness, makeStartupInput({ yolo: true, plan: true }));

    await expect(driver.init()).resolves.toBe(false);

    expect(driver.state.appState).toMatchObject({
      sessionId: '',
      model: 'k2',
      permissionMode: 'yolo',
      planMode: true,
    });

    promptPlatformSelectionMock.mockResolvedValue('kimi-code');
    await handleLoginCommand(driver as any);

    expect(createSession).not.toHaveBeenCalled();
    expect(driver.state.appState).toMatchObject({
      sessionId: '',
      model: 'k2',
      permissionMode: 'yolo',
      planMode: true,
    });
  });

  it('does not override active session thinking when configured thinking is enabled after OAuth login', async () => {
    const session = makeSession();
    const harness = makeHarness(session, {
      getConfig: mock(async () => ({
        defaultModel: 'k2',
        thinking: { enabled: true },
        models: {
          k2: { model: 'moonshot-v1', maxContextSize: 100 },
        },
      })),
    });
    const driver = makeDriver(harness, makeStartupInput());

    await expect(driver.init()).resolves.toBe(false);
    await driver.setSession(session);
    await driver.syncRuntimeState(session);

    // Materialize the startup session through the lazy-creation path (fresh
    // startup no longer creates one during init).
    if (driver.state.appState.model.length === 0) driver.state.appState.model = 'k2';
    await (driver as unknown as { ensureSession(): Promise<unknown> }).ensureSession();
    expect(driver.state.appState.thinkingEffort).toBe('off');

    promptPlatformSelectionMock.mockResolvedValue('kimi-code');
    await handleLoginCommand(driver as any);

    expect(session.setModel).toHaveBeenCalledWith('k2');
    expect(session.setThinking).not.toHaveBeenCalled();
    expect(driver.state.appState).toMatchObject({
      model: 'k2',
      thinkingEffort: 'off',
      maxContextTokens: 100,
    });
    expect(harness.track).toHaveBeenCalledWith('login', {
      provider: 'managed:kimi-code',
      method: 'oauth',
      already_logged_in: false,
    });
  });

  it('tracks login with already_logged_in when a token already exists', async () => {
    const session = makeSession();
    const harness = makeHarness(session, {
      auth: {
        status: mock(async () => ({
          providers: [{ providerName: 'managed:kimi-code', hasToken: true }],
        })),
        login: mock(async () => {}),
        logout: mock(),
        getManagedUsage: mock(),
      },
    });
    const driver = makeDriver(harness, makeStartupInput());

    await expect(driver.init()).resolves.toBe(false);
    harness.track.mockClear();

    promptPlatformSelectionMock.mockResolvedValue('kimi-code');
    await handleLoginCommand(driver as any);

    expect(harness.auth.login).toHaveBeenCalledWith(
      'managed:kimi-code',
      expect.objectContaining({
        signal: expect.any(AbortSignal),
        onDeviceCode: expect.any(Function),
      }),
    );
    expect(harness.track).toHaveBeenCalledWith('login', {
      provider: 'managed:kimi-code',
      method: 'oauth',
      already_logged_in: true,
    });
  });

  it('logs login failures with session context', async () => {
    const warn = spyOn(log, 'warn').mockImplementation(() => {});
    const session = makeSession();
    const loginError = new Error('Failed to list Kimi Code models (HTTP 402).');
    const harness = makeHarness(session, {
      auth: {
        status: mock(async () => ({ providers: [] })),
        login: mock(async () => {
          throw loginError;
        }),
        logout: mock(),
        getManagedUsage: mock(),
      },
    });
    const driver = makeDriver(harness, makeStartupInput());

    try {
      await expect(driver.init()).resolves.toBe(false);
      await driver.setSession(session);
      await driver.syncRuntimeState(session);

      // Materialize the startup session through the lazy-creation path (fresh
      // startup no longer creates one during init).
      if (driver.state.appState.model.length === 0) driver.state.appState.model = 'k2';
      await (driver as unknown as { ensureSession(): Promise<unknown> }).ensureSession();

      promptPlatformSelectionMock.mockResolvedValue('kimi-code');
      await handleLoginCommand(driver as any);

      expect(harness.auth.login).toHaveBeenCalledWith(
        'managed:kimi-code',
        expect.objectContaining({
          signal: expect.any(AbortSignal),
          onDeviceCode: expect.any(Function),
        }),
      );
      expect(warn).toHaveBeenCalledWith(
        'login failed',
        expect.objectContaining({
          providerName: 'managed:kimi-code',
          alreadyLoggedIn: false,
          sessionId: 'ses-1',
          error: expect.objectContaining({
            message: 'Failed to list Kimi Code models (HTTP 402).',
          }),
        }),
      );
    } finally {
      warn.mockRestore();
    }
  });

  it('keeps the active session model when logging out the managed provider', async () => {
    let loggedOut = false;
    const session = makeSession();
    const logout = mock(async () => {
      loggedOut = true;
    });
    const harness = makeHarness(session, {
      // Logging out drops the provider, but the model alias itself stays in
      // config — that is the case where an active session keeps its model.
      getConfig: mock(async () =>
        loggedOut
          ? {
              models: {
                k2: {
                  provider: 'managed:kimi-code',
                  model: 'moonshot-v1',
                  maxContextSize: 100,
                },
              },
              providers: {},
            }
          : {
              models: {
                k2: {
                  provider: 'managed:kimi-code',
                  model: 'moonshot-v1',
                  maxContextSize: 100,
                },
              },
              providers: { 'managed:kimi-code': { type: 'kimi' } },
            },
      ),
      auth: {
        status: mock(async () => ({
          providers: [{ providerName: 'managed:kimi-code', hasToken: true }],
        })),
        login: mock(async () => {}),
        logout,
        getManagedUsage: mock(),
      },
    });
    const driver = makeDriver(harness, makeStartupInput());

    await expect(driver.init()).resolves.toBe(false);
    await driver.setSession(session);
    await driver.syncRuntimeState(session);

    // Materialize the startup session through the lazy-creation path (fresh
    // startup no longer creates one during init).
    if (driver.state.appState.model.length === 0) driver.state.appState.model = 'k2';
    await (driver as unknown as { ensureSession(): Promise<unknown> }).ensureSession();
    harness.track.mockClear();

    promptLogoutProviderSelectionMock.mockResolvedValue('managed:kimi-code');
    await handleLogoutCommand(driver as any);

    expect(harness.auth.logout).toHaveBeenCalledWith('managed:kimi-code');
    expect(session.close).not.toHaveBeenCalled();
    expect(driver.state.appState).toMatchObject({
      sessionId: 'ses-1',
      model: 'k2',
      sessionTitle: 'Session title',
      contextTokens: 10,
      maxContextTokens: 100,
      availableModels: {},
      availableProviders: {},
    });
    expect(harness.track).not.toHaveBeenCalledWith('logout', {
      provider: 'managed:kimi-code',
    });
  });

  it('clears the config-derived model when logging out without an active session', async () => {
    let loggedOut = false;
    const logout = mock(async () => {
      loggedOut = true;
    });
    const harness = makeHarness(makeSession(), {
      getConfig: mock(async () =>
        loggedOut
          ? { models: {}, providers: {} }
          : {
              models: {
                k2: {
                  provider: 'managed:kimi-code',
                  model: 'moonshot-v1',
                  maxContextSize: 100,
                },
              },
              providers: { 'managed:kimi-code': { type: 'kimi' } },
              defaultModel: 'k2',
            },
      ),
      auth: {
        status: mock(async () => ({
          providers: [{ providerName: 'managed:kimi-code', hasToken: true }],
        })),
        login: mock(async () => {}),
        logout,
        getManagedUsage: mock(),
      },
    });
    const driver = makeDriver(harness, { ...makeStartupInput() });

    await expect(driver.init()).resolves.toBe(false);
    expect(driver.state.appState.model).toBe('k2');

    promptLogoutProviderSelectionMock.mockResolvedValue('managed:kimi-code');
    await handleLogoutCommand(driver as any);

    expect(harness.createSession).not.toHaveBeenCalled();
    expect(driver.state.appState).toMatchObject({
      sessionId: '',
      model: '',
      contextTokens: 0,
      maxContextTokens: 0,
      availableModels: {},
      availableProviders: {},
    });
  });

  it('keeps the active session when logging out a different provider', async () => {
    const session = makeSession();
    const removeProvider = mock(async () => {});
    const harness = makeHarness(session, {
      getConfig: mock(async () => ({
        models: {
          k2: { provider: 'managed:kimi-code', model: 'moonshot-v1', maxContextSize: 100 },
        },
        providers: {
          'managed:kimi-code': { type: 'kimi' },
          openai: { type: 'openai', baseUrl: 'https://api.openai.com/v1' },
        },
      })),
      removeProvider,
      auth: {
        status: mock(async () => ({
          providers: [{ providerName: 'managed:kimi-code', hasToken: true }],
        })),
        login: mock(async () => {}),
        logout: mock(),
        getManagedUsage: mock(),
      },
    });
    const driver = makeDriver(harness, makeStartupInput());

    await expect(driver.init()).resolves.toBe(false);
    await driver.setSession(session);
    await driver.syncRuntimeState(session);

    // Materialize the startup session through the lazy-creation path (fresh
    // startup no longer creates one during init).
    if (driver.state.appState.model.length === 0) driver.state.appState.model = 'k2';
    await (driver as unknown as { ensureSession(): Promise<unknown> }).ensureSession();
    harness.track.mockClear();

    promptLogoutProviderSelectionMock.mockResolvedValue('openai');
    await handleLogoutCommand(driver as any);

    expect(removeProvider).toHaveBeenCalledWith('openai');
    expect(harness.auth.logout).not.toHaveBeenCalled();
    expect(session.close).not.toHaveBeenCalled();
    expect(driver.state.appState).toMatchObject({
      sessionId: 'ses-1',
      model: 'k2',
    });
    expect(harness.track).toHaveBeenCalledWith('logout', {
      provider: 'openai',
      trigger: 'user',
    });
  });

  it('can log out a stale managed entry even after the OAuth token is gone', async () => {
    const session = makeSession();
    const harness = makeHarness(session, {
      getConfig: mock(async () => ({
        models: {
          k2: { provider: 'managed:kimi-code', model: 'moonshot-v1', maxContextSize: 100 },
        },
        providers: { 'managed:kimi-code': { type: 'kimi' } },
      })),
      auth: {
        status: mock(async () => ({
          providers: [{ providerName: 'managed:kimi-code', hasToken: false }],
        })),
        login: mock(async () => {}),
        logout: mock(),
        getManagedUsage: mock(),
      },
    });
    const driver = makeDriver(harness, makeStartupInput());

    await expect(driver.init()).resolves.toBe(false);

    promptLogoutProviderSelectionMock.mockResolvedValue('managed:kimi-code');
    await handleLogoutCommand(driver as any);

    expect(harness.auth.logout).toHaveBeenCalledWith('managed:kimi-code');
  });

  it('starts TUI without replaying when --continue needs OAuth login', async () => {
    const harness = makeHarness(makeSession(), {
      listSessions: mock(async () => [{ id: 'ses-latest' }]),
      resumeSession: mock(async () => {
        throw loginRequiredError();
      }),
    });
    const driver = makeDriver(harness, makeStartupInput({ continue: true }));

    await expect(driver.init()).resolves.toBe(false);

    expect(harness.resumeSession).toHaveBeenCalledWith({
      id: 'ses-latest',
      replayTurnLimit: REPLAY_TURN_LIMIT,
    });
    expect(harness.createSession).not.toHaveBeenCalled();
    expect(driver.state.startupState).toBe('ready');
    expect(driver.state.appState.sessionId).toBe('');
  });

  it('starts TUI without replaying when an explicit resume needs OAuth login', async () => {
    const harness = makeHarness(makeSession(), {
      listSessions: mock(async () => [{ id: 'ses-target', workDir: '/tmp/proj-a' }]),
      resumeSession: mock(async () => {
        throw loginRequiredError();
      }),
    });
    const driver = makeDriver(harness, makeStartupInput({ session: 'ses-target' }));

    await expect(driver.init()).resolves.toBe(false);

    expect(harness.resumeSession).toHaveBeenCalledWith({
      id: 'ses-target',
      replayTurnLimit: REPLAY_TURN_LIMIT,
    });
    expect(driver.state.startupState).toBe('ready');
    expect(driver.state.appState.sessionId).toBe('');
  });

  it('disposes terminal focus/theme tracking on the kimi migrate exit', async () => {
    const harness = makeHarness();
    const driver = makeDriver(harness, {
      ...makeStartupInput(),
      migrationPlan: MIGRATION_PLAN,
      migrateOnly: true,
    }) as unknown as MigrateExitDriver;
    spyOn(driver.state.ui, 'start').mockImplementation(() => {});
    spyOn(driver.state.ui, 'stop').mockImplementation(() => {});
    spyOn(driver.state.terminal, 'write').mockImplementation(() => {});
    spyOn(driver, 'runMigrationScreen').mockResolvedValue({ decision: 'later' });
    const onExit = mock(async () => {});
    driver.onExit = onExit;

    await driver.start();

    expect(driver.terminalFocusTrackingDispose).toBeUndefined();
    expect(onExit).toHaveBeenCalledWith(0);
  });

  it('disposes terminal tracking when post-migration startup fails', async () => {
    const harness = makeHarness();
    const driver = makeDriver(harness, {
      ...makeStartupInput(),
      migrationPlan: MIGRATION_PLAN,
      migrateOnly: false,
    }) as unknown as MigrateExitDriver;
    spyOn(driver.state.ui, 'start').mockImplementation(() => {});
    spyOn(driver.state.ui, 'stop').mockImplementation(() => {});
    spyOn(driver.state.terminal, 'write').mockImplementation(() => {});
    spyOn(driver, 'runMigrationScreen').mockResolvedValue({ decision: 'later' });
    spyOn(driver, 'initMainTui').mockRejectedValue(new Error('resume boom'));

    await expect(driver.start()).rejects.toThrow('resume boom');

    expect(driver.terminalFocusTrackingDispose).toBeUndefined();
  });

  it('loads the workspace source folders into app state before any session exists', async () => {
    const getWorkspaceAdditionalDirs = mock(async () => ['/tmp/proj-a/extra']);
    const harness = makeHarness(makeSession(), { getWorkspaceAdditionalDirs });
    const driver = makeDriver(harness, makeStartupInput()) as unknown as {
      start(): Promise<void>;
      state: { appState: { additionalDirs: readonly string[] }; ui: { start(): void } };
    };
    spyOn(driver.state.ui, 'start').mockImplementation(() => {});

    await driver.start();

    expect(getWorkspaceAdditionalDirs).toHaveBeenCalledWith('/tmp/proj-a');
    expect(driver.state.appState.additionalDirs).toContain('/tmp/proj-a/extra');
  });

  it('checks workspace trust before entering the migration screen', async () => {
    const getWorkspaceTrustInfo = mock(async () => ({
      trusted: true,
      gatedMcpServers: [],
      gatedAdditionalDirs: [],
      additionalDirSources: [],
      warnings: [],
      instructionSources: { agentsMdPaths: [], skills: [], agentProfiles: [], paths: [] },
    }));
    const harness = makeHarness(makeSession(), { getWorkspaceTrustInfo });
    const driver = makeDriver(harness, {
      ...makeStartupInput(),
      migrationPlan: MIGRATION_PLAN,
      migrateOnly: true,
    }) as unknown as MigrateExitDriver;
    spyOn(driver.state.ui, 'start').mockImplementation(() => {});
    spyOn(driver.state.ui, 'stop').mockImplementation(() => {});
    spyOn(driver.state.terminal, 'write').mockImplementation(() => {});
    const migrationSpy = spyOn(driver, 'runMigrationScreen').mockResolvedValue({
      decision: 'later',
    });
    const onExit = mock(async () => {});
    driver.onExit = onExit;

    await driver.start();

    expect(getWorkspaceTrustInfo).toHaveBeenCalledWith('/tmp/proj-a', { additionalDirs: [] });
    expect(getWorkspaceTrustInfo.mock.invocationCallOrder[0]!).toBeLessThan(
      migrationSpy.mock.invocationCallOrder[0]!,
    );
    expect(onExit).toHaveBeenCalledWith(0);
  });

  it('prompts for workspace trust before migrating an untrusted workspace', async () => {
    const getWorkspaceTrustInfo = mock(async () => ({
      trusted: false,
      gatedMcpServers: [],
      gatedAdditionalDirs: [],
      additionalDirSources: [],
      warnings: [],
      instructionSources: { agentsMdPaths: [], skills: [], agentProfiles: [], paths: [] },
    }));
    const trustWorkspace = mock(async () => {});
    const harness = makeHarness(makeSession(), { getWorkspaceTrustInfo, trustWorkspace });
    const driver = makeDriver(harness, {
      ...makeStartupInput(),
      migrationPlan: MIGRATION_PLAN,
      migrateOnly: true,
    }) as unknown as MigrateExitDriver & {
      mountEditorReplacement(panel: { handleInput(data: string): void }): void;
    };
    spyOn(driver.state.ui, 'start').mockImplementation(() => {});
    spyOn(driver.state.ui, 'stop').mockImplementation(() => {});
    spyOn(driver.state.terminal, 'write').mockImplementation(() => {});
    const migrationSpy = spyOn(driver, 'runMigrationScreen').mockResolvedValue({
      decision: 'later',
    });
    const mountSpy = spyOn(driver, 'mountEditorReplacement');
    const onExit = mock(async () => {});
    driver.onExit = onExit;

    const startPromise = driver.start();
    await waitForAssertion(() => {
      expect(mountSpy).toHaveBeenCalled();
    });
    mountSpy.mock.calls[0]![0].handleInput('\u001B[A');
    mountSpy.mock.calls[0]![0].handleInput('\r');
    await startPromise;

    expect(trustWorkspace).toHaveBeenCalledWith('/tmp/proj-a');
    expect(getWorkspaceTrustInfo.mock.invocationCallOrder[0]!).toBeLessThan(
      migrationSpy.mock.invocationCallOrder[0]!,
    );
    expect(onExit).toHaveBeenCalledWith(0);
  });

  it('prompts for workspace trust when trust info cannot be read', async () => {
    const getWorkspaceTrustInfo = mock(async () => {
      throw new Error('unavailable');
    });
    const trustWorkspace = mock(async () => {});
    const harness = makeHarness(makeSession(), { getWorkspaceTrustInfo, trustWorkspace });
    const driver = makeDriver(harness, {
      ...makeStartupInput(),
      migrationPlan: MIGRATION_PLAN,
      migrateOnly: true,
    }) as unknown as MigrateExitDriver & {
      mountEditorReplacement(panel: { handleInput(data: string): void }): void;
    };
    spyOn(driver.state.ui, 'start').mockImplementation(() => {});
    spyOn(driver.state.ui, 'stop').mockImplementation(() => {});
    spyOn(driver.state.terminal, 'write').mockImplementation(() => {});
    spyOn(driver, 'runMigrationScreen').mockResolvedValue({ decision: 'later' });
    const mountSpy = spyOn(driver, 'mountEditorReplacement');
    const onExit = mock(async () => {});
    driver.onExit = onExit;

    const startPromise = driver.start();
    await waitForAssertion(() => {
      expect(mountSpy).toHaveBeenCalled();
    });
    mountSpy.mock.calls[0]![0].handleInput('\u001B[A');
    mountSpy.mock.calls[0]![0].handleInput('\r');
    await startPromise;

    expect(trustWorkspace).toHaveBeenCalledWith('/tmp/proj-a');
    expect(onExit).toHaveBeenCalledWith(0);
  });

  it('continues startup when persisting trust fails', async () => {
    const getWorkspaceTrustInfo = mock(async () => ({
      trusted: false,
      gatedMcpServers: [],
      gatedAdditionalDirs: [],
      additionalDirSources: [],
      warnings: [],
      instructionSources: { agentsMdPaths: [], skills: [], agentProfiles: [], paths: [] },
    }));
    const trustWorkspace = mock(async (): Promise<void> => {
      throw new Error('disk full');
    });
    const harness = makeHarness(makeSession(), { getWorkspaceTrustInfo, trustWorkspace });
    const driver = makeDriver(harness, {
      ...makeStartupInput(),
      migrationPlan: MIGRATION_PLAN,
      migrateOnly: true,
    }) as unknown as MigrateExitDriver & {
      mountEditorReplacement(panel: { handleInput(data: string): void }): void;
    };
    spyOn(driver.state.ui, 'start').mockImplementation(() => {});
    spyOn(driver.state.ui, 'stop').mockImplementation(() => {});
    spyOn(driver.state.terminal, 'write').mockImplementation(() => {});
    const migrationSpy = spyOn(driver, 'runMigrationScreen').mockResolvedValue({
      decision: 'later',
    });
    const mountSpy = spyOn(driver, 'mountEditorReplacement');
    const onExit = mock(async () => {});
    driver.onExit = onExit;

    const startPromise = driver.start();
    await waitForAssertion(() => {
      expect(mountSpy).toHaveBeenCalled();
    });
    mountSpy.mock.calls[0]![0].handleInput('\u001B[A');
    mountSpy.mock.calls[0]![0].handleInput('\r');
    await startPromise;

    expect(trustWorkspace).toHaveBeenCalledWith('/tmp/proj-a');
    expect(migrationSpy).toHaveBeenCalled();
    expect(onExit).toHaveBeenCalledWith(0);
  });

  it('does not mount the footer when resuming a missing session fails', async () => {
    const harness = makeHarness(makeSession(), {
      listSessions: mock(async () => []),
    });
    const driver = makeDriver(
      harness,
      makeStartupInput({ session: 'missing-session' }),
    ) as unknown as MigrateExitDriver;

    await expect(driver.initMainTui()).rejects.toThrow('Session "missing-session" not found.');
    expect(uiContainsFooter(driver)).toBe(false);
  });

  it('mounts the footer once startup reaches the main TUI', async () => {
    const session = makeSession({ id: 'ses-target' });
    const harness = makeHarness(session, {
      listSessions: mock(async () => [{ id: 'ses-target', workDir: '/tmp/proj-a' }]),
    });
    const driver = makeDriver(
      harness,
      makeStartupInput({ session: 'ses-target' }),
    ) as unknown as MigrateExitDriver;

    expect(uiContainsFooter(driver)).toBe(false);

    await driver.initMainTui();

    expect(uiContainsFooter(driver)).toBe(true);
  });

  it('renders the banner below the welcome message after it loads', async () => {
    const banner = {
      key: 'new-banner',
      tag: 'New',
      mainText: 'Banner main',
      subText: null,
      display: 'always' as const,
    };
    const loadSpy = spyOn(BannerProvider.prototype, 'load').mockResolvedValue(banner);
    const session = makeSession({ id: 'ses-target' });
    const harness = makeHarness(session, {
      listSessions: mock(async () => [{ id: 'ses-target', workDir: '/tmp/proj-a' }]),
    });
    const driver = makeDriver(
      harness,
      makeStartupInput({ session: 'ses-target' }),
    ) as unknown as MigrateExitDriver;

    await driver.initMainTui();

    await waitForAssertion(() => {
      expect(
        driver.state.transcriptContainer.children.some((child) => child instanceof BannerComponent),
      ).toBe(true);
    });

    const welcomeIndex = driver.state.transcriptContainer.children.findIndex(
      (child) => child instanceof WelcomeComponent,
    );
    const bannerIndex = driver.state.transcriptContainer.children.findIndex(
      (child) => child instanceof BannerComponent,
    );
    expect(welcomeIndex).toBeGreaterThanOrEqual(0);
    expect(bannerIndex).toBe(welcomeIndex + 1);

    loadSpy.mockRestore();
  });

  it('writes display state after rendering a once banner', async () => {
    const originalEnv = { ...process.env };
    const dir = mkdtempSync(join(tmpdir(), 'kimi-startup-banner-'));
    process.env['KIMI_CODE_HOME'] = dir;

    try {
      const banner = {
        key: 'once-banner',
        tag: null,
        mainText: 'Banner main',
        subText: null,
        display: 'once' as const,
      };
      const loadSpy = spyOn(BannerProvider.prototype, 'load').mockResolvedValue(banner);
      const session = makeSession({ id: 'ses-target' });
      const harness = makeHarness(session, {
        listSessions: mock(async () => [{ id: 'ses-target', workDir: '/tmp/proj-a' }]),
      });
      const driver = makeDriver(
        harness,
        makeStartupInput({ session: 'ses-target' }),
      ) as unknown as MigrateExitDriver;

      await driver.initMainTui();

      await waitForAssertion(() => {
        expect(
          driver.state.transcriptContainer.children.some(
            (child) => child instanceof BannerComponent,
          ),
        ).toBe(true);
      });

      await waitForAssertion(
        async () => {
          const state = await readBannerDisplayState();
          expect(state.shown['once-banner']?.lastShownAt).toBeDefined();
        },
        { timeout: 5000 },
      );
      await expect(readBannerDisplayState()).resolves.toMatchObject({
        version: 1,
        shown: {
          'once-banner': {
            lastShownAt: expect.any(String),
          },
        },
      });

      loadSpy.mockRestore();
    } finally {
      process.env = { ...originalEnv };
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('does not write display state for an always banner', async () => {
    const originalEnv = { ...process.env };
    const dir = mkdtempSync(join(tmpdir(), 'kimi-startup-banner-'));
    process.env['KIMI_CODE_HOME'] = dir;

    try {
      const banner = {
        key: 'always-banner',
        tag: null,
        mainText: 'Banner main',
        subText: null,
        display: 'always' as const,
      };
      const loadSpy = spyOn(BannerProvider.prototype, 'load').mockResolvedValue(banner);
      const session = makeSession({ id: 'ses-target' });
      const harness = makeHarness(session, {
        listSessions: mock(async () => [{ id: 'ses-target', workDir: '/tmp/proj-a' }]),
      });
      const driver = makeDriver(
        harness,
        makeStartupInput({ session: 'ses-target' }),
      ) as unknown as MigrateExitDriver;

      await driver.initMainTui();

      await waitForAssertion(() => {
        expect(
          driver.state.transcriptContainer.children.some(
            (child) => child instanceof BannerComponent,
          ),
        ).toBe(true);
      });

      await expect(readBannerDisplayState()).resolves.toEqual({
        version: 1,
        shown: {},
      });

      loadSpy.mockRestore();
    } finally {
      process.env = { ...originalEnv };
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('still loads the banner when the access-token lookup fails', async () => {
    const banner = {
      key: 'new-banner',
      tag: null,
      mainText: 'Banner main',
      subText: null,
      display: 'always' as const,
    };
    let capturedAudience: unknown;
    const loadSpy = spyOn(BannerProvider.prototype, 'load').mockImplementation(async (options) => {
      capturedAudience = await options?.audience;
      return banner;
    });
    const session = makeSession({ id: 'ses-target' });
    const harness = makeHarness(session, {
      listSessions: mock(async () => [{ id: 'ses-target', workDir: '/tmp/proj-a' }]),
    });
    harness.auth.getCachedAccessToken = mock(async () => {
      throw new Error('credential storage broken');
    });
    const driver = makeDriver(
      harness,
      makeStartupInput({ session: 'ses-target' }),
    ) as unknown as MigrateExitDriver;

    await driver.initMainTui();

    await waitForAssertion(() => {
      expect(
        driver.state.transcriptContainer.children.some((child) => child instanceof BannerComponent),
      ).toBe(true);
    });
    expect(capturedAudience).toEqual({ login: 'unknown' });

    loadSpy.mockRestore();
  });

  it('resumes a startup session when Windows workdir uses backslashes', async () => {
    const session = makeSession({ id: 'ses-target' });
    const harness = makeHarness(session, {
      listSessions: mock(async () => [{ id: 'ses-target', workDir: 'C:/Users/kimi/project' }]),
    });
    const driver = makeDriver(harness, {
      ...makeStartupInput({ session: 'ses-target' }),
      workDir: String.raw`C:\Users\kimi\project`,
    });

    await expect(driver.init()).resolves.toBe(true);

    expect(harness.listSessions).toHaveBeenCalledWith({
      sessionId: 'ses-target',
    });
    expect(harness.resumeSession).toHaveBeenCalledWith({
      id: 'ses-target',
      replayTurnLimit: REPLAY_TURN_LIMIT,
    });
    expect(driver.state.appState.sessionId).toBe('ses-target');
  });

  it('spins the localized shutdown hint while closing and clears it afterwards', async () => {
    const harness = makeHarness(makeSession());
    const driver = makeDriver(harness, makeStartupInput()) as StartupDriver & RuntimeStateDriver;
    await driver.init();

    let finishClose!: () => void;
    spyOn(driver, 'closeSession').mockImplementation(
      () =>
        new Promise<void>((resolve) => {
          finishClose = resolve;
        }),
    );

    const stopPromise = driver.stop();
    await waitForAssertion(() => {
      expect(driver.state.footer.getTransientHint()).toBe(getShuttingDownHint());
    });
    const [, line2 = ''] = driver.state.footer.render(160);
    expect(line2).toContain(getShuttingDownHint());
    expect(line2).toMatch(/[⠋⠙⠹⠸⠼⠴⠦⠧⠇⠏]/);

    finishClose();
    await stopPromise;
    expect(driver.state.footer.getTransientHint()).toBeNull();
  });
});

describe('MSYS2 install gate', () => {
  beforeEach(() => {
    mock.clearAllMocks();
  });

  interface Msys2GateDriver extends StartupDriver {
    start(): Promise<void>;
    mountEditorReplacement(panel: { handleInput(data: string): void }): void;
  }

  function makeGateDriver() {
    const harness = makeHarness(makeSession());
    const driver = makeDriver(harness, makeStartupInput()) as unknown as Msys2GateDriver;
    spyOn(driver.state.ui, 'start').mockImplementation(() => {});
    spyOn(driver.state.ui, 'stop').mockImplementation(() => {});
    spyOn(driver.state.terminal, 'write').mockImplementation(() => {});
    return { harness, driver };
  }

  it('skips the gate when the prompt is not needed', async () => {
    shouldPromptMsys2Mock.mockResolvedValue(false);
    const { driver } = makeGateDriver();
    const mountSpy = spyOn(driver, 'mountEditorReplacement');

    await driver.start();

    expect(shouldPromptMsys2).toHaveBeenCalled();
    expect(mountSpy).not.toHaveBeenCalled();
    expect(markPrompted).not.toHaveBeenCalled();
  });

  it('asks to install MSYS2 and marks prompted when skipped', async () => {
    shouldPromptMsys2Mock.mockResolvedValue(true);
    const { driver } = makeGateDriver();
    const mountSpy = spyOn(driver, 'mountEditorReplacement');

    const startPromise = driver.start();
    await waitForAssertion(() => {
      expect(mountSpy).toHaveBeenCalled();
    });
    // Move from the default (install) to skip, then confirm.
    mountSpy.mock.calls[0]![0].handleInput('\u001B[B');
    mountSpy.mock.calls[0]![0].handleInput('\r');
    await startPromise;

    expect(markPrompted).toHaveBeenCalled();
    expect(installMsys2).not.toHaveBeenCalled();
  });

  it('installs MSYS2 and switches the shell when confirmed', async () => {
    shouldPromptMsys2Mock.mockResolvedValue(true);
    installMsys2Mock.mockResolvedValue({
      ok: true,
      bashPath: 'C:\\msys64\\usr\\bin\\bash.exe',
    });
    setUserShellPathMock.mockReturnValue(true);
    const { driver } = makeGateDriver();
    const mountSpy = spyOn(driver, 'mountEditorReplacement');

    const startPromise = driver.start();
    await waitForAssertion(() => {
      expect(mountSpy).toHaveBeenCalled();
    });
    mountSpy.mock.calls[0]![0].handleInput('\r');
    await startPromise;

    expect(installMsys2).toHaveBeenCalled();
    expect(setUserShellPath).toHaveBeenCalledWith(
      'C:\\msys64\\usr\\bin\\bash.exe',
      expect.anything(),
    );
    expect(markPrompted).toHaveBeenCalled();
  });

  it('does not mark prompted when the install fails', async () => {
    shouldPromptMsys2Mock.mockResolvedValue(true);
    installMsys2Mock.mockResolvedValue({ ok: false, error: 'winget not found' });
    const { driver } = makeGateDriver();
    const mountSpy = spyOn(driver, 'mountEditorReplacement');

    const startPromise = driver.start();
    await waitForAssertion(() => {
      expect(mountSpy).toHaveBeenCalled();
    });
    mountSpy.mock.calls[0]![0].handleInput('\r');
    await startPromise;

    expect(markPrompted).not.toHaveBeenCalled();
  });

  it('marks prompted and skips the shell switch when setx fails', async () => {
    shouldPromptMsys2Mock.mockResolvedValue(true);
    installMsys2Mock.mockResolvedValue({
      ok: true,
      bashPath: 'C:\\msys64\\usr\\bin\\bash.exe',
    });
    setUserShellPathMock.mockReturnValue(false);
    const { driver } = makeGateDriver();
    const mountSpy = spyOn(driver, 'mountEditorReplacement');

    const startPromise = driver.start();
    await waitForAssertion(() => {
      expect(mountSpy).toHaveBeenCalled();
    });
    mountSpy.mock.calls[0]![0].handleInput('\r');
    await startPromise;

    expect(setUserShellPath).toHaveBeenCalledWith(
      'C:\\msys64\\usr\\bin\\bash.exe',
      expect.anything(),
    );
    expect(markPrompted).toHaveBeenCalled();
  });

  it('treats Esc as skip and marks prompted', async () => {
    shouldPromptMsys2Mock.mockResolvedValue(true);
    const { driver } = makeGateDriver();
    const mountSpy = spyOn(driver, 'mountEditorReplacement');

    const startPromise = driver.start();
    await waitForAssertion(() => {
      expect(mountSpy).toHaveBeenCalled();
    });
    mountSpy.mock.calls[0]![0].handleInput('\u001B');
    await startPromise;

    expect(markPrompted).toHaveBeenCalled();
    expect(installMsys2).not.toHaveBeenCalled();
  });
});

function uiContainsFooter(driver: StartupDriver): boolean {
  const target: unknown = driver.state.footer;
  const visit = (node: unknown): boolean => {
    if (node === target) return true;
    const children = (node as { children?: unknown[] }).children;
    return Array.isArray(children) && children.some(visit);
  };
  return visit(driver.state.ui);
}

describe('animation frame interval wiring', () => {
  it('applies the startup frame rate to the renderer', async () => {
    const setFrameRate = spyOn(TuiMainScreen.prototype, 'setAnimationFrameRate');
    try {
      await makeDriver(makeHarness(), { ...makeStartupInput(), animationFrameRate: 20 });

      expect(setFrameRate).toHaveBeenCalledWith(20);
    } finally {
      setFrameRate.mockRestore();
    }
  });

  it('leaves the renderer at its default frame rate without one', async () => {
    const setFrameRate = spyOn(TuiMainScreen.prototype, 'setAnimationFrameRate');
    try {
      await makeDriver(makeHarness(), makeStartupInput());

      expect(setFrameRate).not.toHaveBeenCalled();
    } finally {
      setFrameRate.mockRestore();
    }
  });
});

describe('survey telemetry gate wiring', () => {
  function surveyGateTelemetryDisabled(input: KimiTUIStartupInput): boolean {
    const driver = new KimiTUI(makeHarness() as never, input);
    const controller = driver.surveyController as unknown as {
      deps: { telemetryDisabled?: () => boolean };
    };
    return controller.deps.telemetryDisabled?.() ?? false;
  }

  it('treats the runtime config opt-out as telemetry-disabled', () => {
    setEnv('KIMI_DISABLE_TELEMETRY', '');
    try {
      expect(surveyGateTelemetryDisabled({ ...makeStartupInput(), telemetryDisabled: true })).toBe(
        true,
      );
      expect(surveyGateTelemetryDisabled(makeStartupInput())).toBe(false);
    } finally {
      restoreEnvs();
    }
  });

  it('treats the env kill switch as telemetry-disabled', () => {
    setEnv('KIMI_DISABLE_TELEMETRY', '1');
    try {
      expect(surveyGateTelemetryDisabled(makeStartupInput())).toBe(true);
    } finally {
      restoreEnvs();
    }
  });
});

const TRUSTED_INFO = {
  trusted: true,
  gatedMcpServers: [],
  gatedAdditionalDirs: [],
  additionalDirSources: [],
  warnings: [],
  instructionSources: { agentsMdPaths: [], skills: [], agentProfiles: [], paths: [] },
};

describe('KimiTUI worktree startup', () => {
  it('switches to a sibling worktree before the trust prompt when resuming kimi -S', async () => {
    const root = mkdtempSync(join(tmpdir(), 'kimi-worktree-resume-'));
    const worktreePath = join(root, 'worktrees', 'fix-login');
    mkdirSync(join(root, 'worktrees'), { recursive: true });
    mkdirSync(worktreePath, { recursive: true });
    const target = {
      id: 'ses-wt',
      workDir: worktreePath,
      projectWorkDir: root,
    };
    const session = makeSession({ id: 'ses-wt' });
    const order: string[] = [];
    const harness = makeHarness(session, {
      listSessions: mock(() => Promise.resolve([target])),
      resolveWorkLocation: mock((cwd: string) => {
        order.push('resolve');
        return Promise.resolve({
          cwd,
          projectRoot: root,
          isGitRepo: true,
          worktree: { root: cwd, name: 'fix-login', repoRoot: root },
        });
      }),
      getWorkspaceTrustInfo: mock((workDir: string) => {
        order.push(`trust:${workDir}`);
        return Promise.resolve(TRUSTED_INFO);
      }),
    });
    const driver = makeDriver(harness, {
      ...makeStartupInput({ session: 'ses-wt' }),
      workDir: root,
    }) as unknown as StartupDriver & { start(): Promise<void>; init(): Promise<boolean> };
    const internal = driver as unknown as {
      maybeRunMsys2Prompt(): Promise<boolean>;
      initMainTui(): Promise<boolean>;
      finishStartup(replay: boolean): Promise<void>;
      startEventLoop(): void;
    };
    spyOn(driver.state.ui, 'start').mockImplementation(() => {});
    spyOn(internal, 'maybeRunMsys2Prompt').mockResolvedValue(false);
    spyOn(internal, 'startEventLoop').mockImplementation(() => {});
    spyOn(internal, 'initMainTui').mockResolvedValue(false);
    spyOn(internal, 'finishStartup').mockResolvedValue();

    await driver.start();
    await driver.init();
    rmSync(root, { recursive: true, force: true });

    expect(order).toEqual(['resolve', `trust:${worktreePath}`]);
    expect(harness.resumeSession).toHaveBeenCalledWith(
      expect.objectContaining({ id: 'ses-wt' }),
    );
    expect(driver.state.appState.workDir).toBe(worktreePath);
    expect(driver.state.appState.projectRoot).toBe(root);
    expect(driver.state.appState.worktree).toEqual({
      root: worktreePath,
      name: 'fix-login',
      repoRoot: root,
    });
  });

  it('creates a -w worktree only after the workspace trust prompt', async () => {
    const events: string[] = [];
    const created = {
      worktree: {
        path: '/tmp/proj-a/worktrees/fix-login',
        name: 'fix-login',
        head: 'abcdef123456',
        branch: undefined,
        missing: false,
        managed: true,
      },
      repoRoot: '/tmp/proj-a',
      sourceRoot: '/tmp/proj-a',
      cwd: '/tmp/proj-a/worktrees/fix-login',
      cwdFallback: false,
      copiedFiles: [],
      sourceDirty: false,
    };
    const harness = makeHarness(makeSession(), {
      getWorkspaceTrustInfo: mock(() => {
        events.push('trust');
        return Promise.resolve(TRUSTED_INFO);
      }),
      createWorktree: mock(() => {
        events.push('create');
        return Promise.resolve(created);
      }),
      resolveWorkLocation: mock((cwd: string) =>
        Promise.resolve({ cwd, projectRoot: '/tmp/proj-a', isGitRepo: true }),
      ),
    });
    const driver = makeDriver(harness, makeStartupInput({ worktree: '', model: 'k2' })) as unknown as StartupDriver & { start(): Promise<void> };
    const createWorktree = (harness as unknown as { createWorktree: Mock<(input: unknown) => Promise<unknown>> }).createWorktree;
    const internal = driver as unknown as {
      maybeRunMsys2Prompt(): Promise<boolean>;
      initMainTui(): Promise<boolean>;
      startEventLoop(): void;
    };
    spyOn(driver.state.ui, 'start').mockImplementation(() => {});
    spyOn(internal, 'maybeRunMsys2Prompt').mockResolvedValue(false);
    spyOn(internal, 'startEventLoop').mockImplementation(() => {});
    spyOn(internal, 'initMainTui').mockResolvedValue(false);

    await driver.start();
    await waitForAssertion(() => {
      expect(events).toContain('create');
    });

    expect(events.indexOf('trust')).toBeLessThan(events.indexOf('create'));
    expect(createWorktree).toHaveBeenCalledWith(
      { cwd: '/tmp/proj-a', name: '', base: undefined },
      expect.objectContaining({ signal: expect.any(AbortSignal) }),
    );
    await waitForAssertion(() => {
      expect(driver.state.appState.workDir).toBe('/tmp/proj-a/worktrees/fix-login');
    });
  });
});

describe('KimiTUI same-project resume', () => {
  it('resumes a sibling-worktree session from /sessions by switching the work location', async () => {
    const root = mkdtempSync(join(tmpdir(), 'kimi-same-project-'));
    const worktreePath = join(root, 'worktrees', 'fix-login');
    mkdirSync(join(root, 'worktrees'), { recursive: true });
    mkdirSync(worktreePath, { recursive: true });
    const target = {
      id: 'ses-wt',
      title: 'Worktree session',
      workDir: worktreePath,
      projectWorkDir: root,
      updatedAt: Date.now(),
    };
    const session = makeSession({ id: 'ses-wt' });
    const resumeSession = mock(() => Promise.resolve(session));
    const harness = makeHarness(session, {
      listSessions: mock(() => Promise.resolve([target])),
      resumeSession,
      resolveWorkLocation: mock((cwd: string) =>
        Promise.resolve({
          cwd,
          projectRoot: root,
          isGitRepo: true,
          worktree: { root: cwd, name: 'fix-login', repoRoot: root },
        }),
      ),
    });
    const driver = makeDriver(harness, {
      ...makeStartupInput(),
      workDir: root,
    }) as unknown as StartupDriver & { showSessionPicker(): Promise<void> };

    await driver.init();
    await driver.showSessionPicker();
    const picker = driver.state.editorContainer.children[0] as {
      handleInput(data: string): void;
    };
    picker.handleInput('\r');
    await waitForAssertion(() => {
      expect(resumeSession).toHaveBeenCalledWith({
        id: 'ses-wt',
        replayTurnLimit: REPLAY_TURN_LIMIT,
      });
    });

    expect(driver.state.appState.workDir).toBe(worktreePath);
    expect(driver.state.appState.projectRoot).toBe(root);
    expect(driver.state.appState.worktree).toEqual({
      root: worktreePath,
      name: 'fix-login',
      repoRoot: root,
    });
    rmSync(root, { recursive: true, force: true });
  });
});

describe('KimiTUI session move into worktree', () => {
  it('rejects precheckMoveSession before creating a worktree when scheduled cron tasks exist', async () => {
    const session = makeSession({
      getCronTasks: mock(() =>
        Promise.resolve({
          tasks: [
            {
              id: 'cron-1',
              cron: '*/15 * * * *',
              prompt: 'Check CI',
              recurring: true,
              createdAt: 1,
              nextFireAt: 2,
            },
          ],
        }),
      ),
    });
    const driver = makeDriver(makeHarness(session), makeStartupInput());
    await driver.setSession(session);

    const failure = await (
      driver as unknown as { precheckMoveSession(): Promise<void> }
    )
      .precheckMoveSession()
      .catch((error: unknown) => error);
    expect(failure).toBeInstanceOf(Error);
    expect((failure as Error).message).toBe(t('tui.worktree.move.whileCronTasks'));
  });

  it('moves an active session into a created worktree without starting a new session', async () => {
    const project = '/tmp/proj-a';
    const newWt = '/tmp/proj-a/worktrees/feat-move';
    const session = makeSession({ id: 'ses-1' });
    const createWorktree = mock(() =>
      Promise.resolve({
        worktree: {
          path: newWt,
          name: 'feat-move',
        head: 'abc1234567890',
        branch: undefined,
        missing: false,
        managed: true,
      },
        repoRoot: project,
        sourceRoot: project,
        cwd: newWt,
        cwdFallback: false,
        copiedFiles: [],
        sourceDirty: true,
      }),
    );
    const moveSession = mock(({ workDir }: { id: string; workDir: string }) => {
      Object.assign(session, { workDir });
      return Promise.resolve(session);
    });
    const harness = makeHarness(session, {
      createWorktree,
      moveSession,
      listWorktrees: mock(() =>
        Promise.resolve({
          repoRoot: project,
          currentCheckoutRoot: project,
          bare: false,
          repoBranch: 'main',
          repoHead: '11111112222222',
          worktrees: [],
        }),
      ),
      resolveWorkLocation: mock((cwd: string) =>
        Promise.resolve({
          cwd,
          projectRoot: project,
          isGitRepo: true,
          worktree: { root: cwd, name: 'feat-move', repoRoot: project },
        }),
      ),
      getGitStatus: mock(() => Promise.resolve(null)),
      getGitPullRequest: mock(() => Promise.resolve(null)),
    });
    const driver = makeDriver(harness, makeStartupInput());
    const initialized = await driver.init();
    expect(initialized).toBe(false);
    await driver.setSession(session);
    await driver.syncRuntimeState(session);
    driver.state.transcriptEntries.push({
      id: 'u1',
      kind: 'user',
      renderMode: 'plain',
      content: 'keep this context',
    });
    const marker: Component = {
      render: () => ['keep-transcript-marker'],
      invalidate: () => {},
    };
    driver.state.transcriptContainer.addChild(marker);

    await (driver as unknown as { showWorktreePanel(): Promise<void> }).showWorktreePanel();
    const panel = driver.state.editorContainer.children[0];
    expect(panel).toBeInstanceOf(WorktreePanelComponent);
    (panel as WorktreePanelComponent).handleInput('\u000E');
    const form = driver.state.editorContainer.children[0];
    expect(form).toBeInstanceOf(WorktreeFormComponent);
    expect(stripVTControlCharacters((form as WorktreeFormComponent).render(90).join('\n'))).toContain(
      '[ Move current ]',
    );

    (form as WorktreeFormComponent).handleInput('\r');

    await waitForAssertion(() => {
      expect(moveSession).toHaveBeenCalledWith({ id: 'ses-1', workDir: newWt });
    });
    expect(harness.createSession).not.toHaveBeenCalled();
    expect(driver.state.appState).toMatchObject({
      sessionId: 'ses-1',
      workDir: newWt,
      projectRoot: project,
      worktree: { root: newWt, name: 'feat-move', repoRoot: project },
    });
    expect(driver.state.transcriptContainer.children).toContain(marker);
  });

  it('starts a new session instead of moving when the form keeps Start new', async () => {
    const project = '/tmp/proj-a';
    const newWt = '/tmp/proj-a/worktrees/feat-fresh';
    const session = makeSession({ id: 'ses-1' });
    const createWorktree = mock(() =>
      Promise.resolve({
        worktree: {
          path: newWt,
          name: 'feat-fresh',
        head: 'def4567890123',
        branch: undefined,
        missing: false,
        managed: true,
      },
        repoRoot: project,
        sourceRoot: project,
        cwd: newWt,
        cwdFallback: false,
        copiedFiles: [],
        sourceDirty: false,
      }),
    );
    const nextSession = makeSession({ id: 'ses-2' });
    const harness = makeHarness(session, {
      createWorktree,
      listWorktrees: mock(() =>
        Promise.resolve({
          repoRoot: project,
          currentCheckoutRoot: project,
          bare: false,
          repoBranch: 'main',
          repoHead: '11111112222222',
          worktrees: [],
        }),
      ),
      resolveWorkLocation: mock((cwd: string) =>
        Promise.resolve({
          cwd,
          projectRoot: project,
          isGitRepo: true,
          worktree: { root: cwd, name: 'feat-fresh', repoRoot: project },
        }),
      ),
      getGitStatus: mock(() => Promise.resolve(null)),
      getGitPullRequest: mock(() => Promise.resolve(null)),
      createSession: mock(() => Promise.resolve(nextSession)),
    });
    const driver = makeDriver(harness, makeStartupInput());
    const initialized = await driver.init();
    expect(initialized).toBe(false);
    await driver.setSession(session);
    await driver.syncRuntimeState(session);

    await (driver as unknown as { showWorktreePanel(): Promise<void> }).showWorktreePanel();
    (driver.state.editorContainer.children[0] as WorktreePanelComponent).handleInput('\u000E');
    const form = driver.state.editorContainer.children[0] as WorktreeFormComponent;
    form.handleInput('\t');
    form.handleInput('\t');
    form.handleInput('\u001B[C');
    form.handleInput('\r');

    await waitForAssertion(() => {
      expect(harness.createSession).toHaveBeenCalledTimes(1);
    });
    expect(harness.moveSession).not.toHaveBeenCalled();
    expect(driver.state.appState.workDir).toBe(newWt);
  });
});
