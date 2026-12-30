import { mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { basename, join, resolve, sep } from 'node:path';
import { stripVTControlCharacters } from 'node:util';

import {
  BUSINESS_MEMBERSHIP_REVOKED_MESSAGE,
  ErrorCodes,
  KimiError,
  log,
  type GoalSnapshot,
  type ManagedAccountProfile,
  type ManagedAccountProfileResult,
  type ManagedWorkspace,
  type WorktreeListing,
  type WorktreeRemovalCheck,
} from '@moonshot-ai/kimi-code-sdk/lite';
import { fetchOpenPlatformModels } from '@moonshot-ai/agent-core-v2/features/providerCatalog/config/open-platform';
import {
  clientBannerDefinition,
  readResourceConfigShownState,
  resourceConfigShownStateFile,
  type ClientBanner,
} from '@moonshot-ai/kimi-code-product/resource-configs/node';
import type { MigrationPlan } from '@moonshot-ai/migration-legacy';
import type {
  Component,
  Focusable,
  ProgramStatus,
  TerminalColors,
  TerminalColorScheme,
} from '@moonshot-ai/pi-tui';
import { removeDirectory } from '@moonshot-ai/testkit/fixtures';
import { useKimiServices } from '@moonshot-ai/testkit/vitest';
import { beforeEach, describe, expect, it, onTestFinished, vi } from 'vitest';

import { ClientBannerLoader } from '#/tui/banner/client-banner';
import { handleLoginCommand, handleLogoutCommand } from '#/tui/commands/auth';
import { handleUndoCommand } from '#/tui/commands/undo';
import { promptPlatformSelection, promptLogoutProviderSelection } from '#/tui/commands/prompts';
import { setExperimentalFeatures } from '#/tui/commands/experimental-flags';
import type { CustomEditor } from '#/tui/components/editor/custom-editor';
import { ApiKeyInputDialogComponent } from '#/tui/components/dialogs/api-key-input-dialog';
import { ChoicePickerComponent } from '#/tui/components/dialogs/choice-picker';
import {
  SessionPickerComponent,
  type SessionRow,
} from '#/tui/components/dialogs/session-picker';
import { WorktreeFormComponent } from '#/tui/components/dialogs/worktree-form';
import { WorktreePanelComponent } from '#/tui/components/dialogs/worktree-panel';
import { ModelSelectorComponent } from '#/tui/components/dialogs/model-selector';
import { BannerComponent } from '#/tui/components/chrome/banner';
import { WelcomeComponent } from '#/tui/components/chrome/welcome';
import { MoonLoader } from '#/tui/components/chrome/moon-loader';
import type { FooterGitBinding } from '#/tui/components/chrome/footer';
import { EarlyInput } from '#/early-input/early-input';
import { QUIET_MS } from '#/early-input/quiet-gate';
import { setEarlyInput } from '#/early-input/slot';
import { DEFAULT_LOCALE, setLocale } from '#/tui/i18n';
import { KimiTUI, type KimiTUIStartupInput, type TUIState } from '#/tui/kimi-tui';
import { maybeShowModelMigrationPrompt } from '#/tui/controllers/model-migration';
import type { ApprovalPanelData, QuestionPanelData } from '#/tui/reverse-rpc/types';
import { SESSION_LIST_PAGE_SIZE } from '#/tui/constant/kimi-tui';
import type { WorkLocation } from '#/tui/types';
import { REPLAY_FETCH_TURN_LIMIT } from '#/tui/utils/message-replay';
import { copyTextToClipboard } from '#/utils/clipboard/clipboard-text';
import { acknowledgeModelMigration } from '#/utils/model-migration-state';
import { appendInputHistory, loadInputHistory } from '#/utils/history/input-history';
import { getCacheDir, getInputHistoryFile } from '#/utils/paths';
import { mountFooter } from '#/tui/tui-state';
import { resumeInDirectoryCommand } from '#/utils/resume-command';
import { resumeElsewhereHint } from '#/utils/session-directory';
import { getBuiltInPalette } from '#/tui/theme';

import { useFakeStdio } from '../early-input/fake-stdio';
import { decodeOsc7577Writes } from '../helpers/osc7577';

vi.mock(import('@moonshot-ai/agent-core-v2/features/providerCatalog/config/open-platform'), async (importOriginal) => {
  const actual = await importOriginal();
  return { ...actual, fetchOpenPlatformModels: vi.fn() };
});
vi.mock('#/tui/commands/prompts', async (importOriginal) => {
  const actual = await importOriginal<typeof import('#/tui/commands/prompts')>();
  return { ...actual, promptPlatformSelection: vi.fn(), promptLogoutProviderSelection: vi.fn() };
});
vi.mock('#/utils/clipboard/clipboard-text', () => ({
  copyTextToClipboard: vi.fn(async () => {}),
}));
vi.mock('#/utils/flow-control', () => ({ disableFlowControl: () => undefined }));
vi.mock('#/utils/open-url', () => ({ openUrl: vi.fn() }));
vi.mock('#/utils/process/fd-detect', () => ({
  detectFdPath: vi.fn(() => null),
  ensureFdPath: vi.fn(async () => null),
}));
const modelMigrationState = vi.hoisted(() => ({ acknowledged: {} as Record<string, string> }));
vi.mock('#/utils/model-migration-state', () => ({
  readModelMigrationAcknowledgements: vi.fn(async () => ({ ...modelMigrationState.acknowledged })),
  acknowledgeModelMigration: vi.fn(async (fromAlias: string, toModel: string) => {
    modelMigrationState.acknowledged = { ...modelMigrationState.acknowledged, [fromAlias]: toModel };
  }),
}));
const tuiModePromptState = vi.hoisted(() => ({ settled: true }));
vi.mock('#/utils/tui-mode-prompt-state', () => ({
  isTuiModePromptSettled: vi.fn(async () => tuiModePromptState.settled),
  markTuiModePromptSettled: vi.fn(() => {
    tuiModePromptState.settled = true;
  }),
}));

const copyTextToClipboardMock = vi.mocked(copyTextToClipboard);

interface StartupDriver {
  state: TUIState & { editor: CustomEditor };
  init(): Promise<boolean>;
  handleLoginCommand(): Promise<void>;
  handleLogoutCommand(): Promise<void>;
  stop(exitCode?: number): Promise<void>;
  setSession(session: unknown): Promise<void>;
  syncRuntimeState(session?: unknown): Promise<void>;
  refreshSlashCommandAutocomplete(): void;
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
      environment: undefined,
      ...cliOptions,
    },
    tuiConfig: {
      theme: 'dark',
      disablePasteBurst: false,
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
    getStatus: vi.fn(async () => ({
      model: 'k2',
      thinkingEffort: 'off',
      permission: 'manual',
      planMode: false,
      contextTokens: 10,
      maxContextTokens: 100,
      contextUsage: 0.1,
    })),
    setApprovalHandler: vi.fn(),
    setQuestionHandler: vi.fn(),
    setStaleReloadHandler: vi.fn(),
    setModel: vi.fn(async () => {}),
    setThinking: vi.fn(async () => {}),
    setPermission: vi.fn(async () => {}),
    setPlanMode: vi.fn(async () => {}),
    getGoal: vi.fn(async () => ({ goal: null })),
    getCronTasks: vi.fn(async () => ({ tasks: [] })),
    listMcpServers: vi.fn(async () => []),
    onEvent: vi.fn(() => () => {}),
    getResumeState: vi.fn(() => null),
    listSkills: vi.fn(async () => []),
    close: vi.fn(async () => {}),
    getEnvironment: vi.fn(async () => ({ environmentId: 'local' })),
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
    wallClockMs: 1000,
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
    getConfig: vi.fn(async () => ({
      models: {
        k2: { model: 'moonshot-v1', maxContextSize: 100 },
      },
    })),
    resolveSessionEnvironment: vi.fn(async (options: { workDir?: string; environmentId?: string; environmentCwd?: string }) => ({ environmentId: options.environmentId ?? 'local', cwd: options.environmentCwd })),
    resolveWorkLocation: vi.fn(async (cwd: string) => ({ cwd, projectRoot: cwd, isGitRepo: false })),
    onConfigSectionChanged: vi.fn(() => vi.fn()),
    onConfigDiagnosticsChanged: vi.fn(() => vi.fn()),
    createSession: vi.fn(
      async (_options?: {
        environmentId?: string;
        environmentCwd?: string;
        agentProfile?: string;
      }) => session,
    ),
    resumeSession: vi.fn(async () => session),
    moveSession: vi.fn(async (_input: { id: string; workDir: string }) => session),
    listSessions: vi.fn(async () => []),
    close: vi.fn(async () => {}),
    track: vi.fn(),
    setTelemetryContext: vi.fn(),
    getExperimentalFeatures: vi.fn(async () => []),
    getWorkspaceAdditionalDirs: vi.fn(async () => []),
    getGitStatus: vi.fn(async () => null),
    getGitPullRequest: vi.fn(async () => null),
    getWorkspaceTrustInfo: vi.fn(async () => ({ trusted: true, projectRoot: '/tmp/proj-a', gatedMcpServers: [], gatedAdditionalDirs: [], additionalDirSources: [], warnings: [], instructionSources: { agentsMdPaths: [], skills: [], agentProfiles: [], paths: [] } })),
    refreshProviderModels: vi.fn(async () => ({ changed: [], unchanged: [], failed: [] })),
    auth: {
      status: vi.fn(async () => ({ providers: [] })),
      login: vi.fn(async () => {}),
      logout: vi.fn(),
      getManagedUsage: vi.fn(),
      getCachedAccessToken: vi.fn(async () => undefined),
    },
    ...overrides,
  };
  if (!('listSessionsPage' in harness)) {
    const listSessions = harness.listSessions as (input?: {
      workDir?: string;
      sessionId?: string;
    }) => Promise<unknown[]>;
    Object.assign(harness, {
      listSessionsPage: vi.fn(
        async (input: { workDir?: string; sessionId?: string } = {}) => ({
          items: await listSessions({ workDir: input.workDir, sessionId: input.sessionId }),
          nextCursor: undefined,
        }),
      ),
    });
  }
  return harness;
}

function existingDir(name: string): string {
  const base = mkdtempSync(join(tmpdir(), 'kimi-tui-resume-'));
  onTestFinished(() => removeDirectory(base));
  const dir = join(base, name);
  mkdirSync(dir, { recursive: true });
  return dir;
}

function makeDriver(harness: ReturnType<typeof makeHarness>, input: KimiTUIStartupInput) {
  const tui = new KimiTUI(harness as never, input);
  const start = vi.spyOn(tui, 'start');
  onTestFinished(async () => {
    if (start.mock.calls.length > 0) await tui.stop();
  });
  const driver = tui as unknown as StartupDriver;
  vi.spyOn(driver.state.ui, 'requestRender').mockImplementation(() => {});
  vi.spyOn(driver.state.terminal, 'setProgress').mockImplementation(() => {});
  return driver;
}


function captureColorTracking(driver: StartupDriver) {
  const queries: Array<(colors: TerminalColors) => void> = [];
  const schemeListeners: Array<(scheme: TerminalColorScheme) => void> = [];
  const stopListening = vi.fn<() => void>();
  vi.spyOn(driver.state.ui, 'queryTerminalColors').mockImplementation(
    () => new Promise<TerminalColors>((resolve) => queries.push(resolve)),
  );
  vi.spyOn(driver.state.ui, 'onTerminalColorSchemeChange').mockImplementation((listener) => {
    schemeListeners.push(listener);
    return stopListening;
  });
  const setNotifications = vi
    .spyOn(driver.state.ui, 'setTerminalColorSchemeNotifications')
    .mockImplementation(() => {});
  return { queries, schemeListeners, stopListening, setNotifications };
}

useKimiServices();

describe('KimiTUI startup', () => {
  it('loads persisted and startup additional directories before the lazy session', async () => {
    const getWorkspaceAdditionalDirs = vi.fn(async () => ['/tmp/extra', '/tmp/cli-extra']);
    const harness = makeHarness(makeSession(), { getWorkspaceAdditionalDirs });
    const driver = makeDriver(harness, {
      ...makeStartupInput({ model: 'k2' }),
      additionalDirs: ['../cli-extra'],
    });

    await (driver as unknown as { initMainTui(): Promise<boolean> }).initMainTui();

    const expectedDirs = ['/tmp/extra', '../cli-extra'].map((dir) =>
      resolve('/tmp/proj-a', dir).replaceAll('\\', '/'),
    );
    expect(getWorkspaceAdditionalDirs).toHaveBeenCalledWith('/tmp/proj-a');
    expect(driver.state.appState.additionalDirs).toEqual(expectedDirs);
    expect(driver.state.appState.sessionId).toBe('');
    expect(harness.createSession).not.toHaveBeenCalled();
    const showStatus = vi.spyOn(
      driver as unknown as { showStatus: (msg: string) => void },
      'showStatus',
    );
    (driver as unknown as { handleUserInput(text: string): void }).handleUserInput('/add-dir list');
    await vi.waitFor(() => {
      expect(showStatus).toHaveBeenCalledWith(expect.stringContaining(expectedDirs[0]!));
    });
  });

  it('loads workspace additional directories for picker startup', async () => {
    const harness = makeHarness(makeSession(), {
      getWorkspaceAdditionalDirs: vi.fn(async () => ['/tmp/extra']),
    });
    const driver = makeDriver(harness, makeStartupInput({ session: '' }));

    await (driver as unknown as { initMainTui(): Promise<boolean> }).initMainTui();

    expect(driver.state.startupState).toBe('picker');
    expect(driver.state.appState.additionalDirs).toEqual([
      resolve('/tmp/extra').replaceAll('\\', '/'),
    ]);
    expect(harness.createSession).not.toHaveBeenCalled();
    expect(harness.resumeSession).not.toHaveBeenCalled();
  });

  it('does not silently drop startup directories when workspace directory loading fails', async () => {
    const harness = makeHarness(makeSession(), {
      getWorkspaceAdditionalDirs: vi.fn(async () => {
        throw new Error('invalid workspace directories');
      }),
    });
    const driver = makeDriver(harness, {
      ...makeStartupInput({ model: 'k2' }),
      additionalDirs: ['../cli-extra'],
    });

    await expect(
      (driver as unknown as { initMainTui(): Promise<boolean> }).initMainTui(),
    ).rejects.toThrow('invalid workspace directories');
    expect(driver.state.appState.additionalDirs).toEqual(['../cli-extra']);
    expect(harness.createSession).not.toHaveBeenCalled();
  });

  it('does not reuse the startup workspace snapshot when creating the first session', async () => {
    const getWorkspaceAdditionalDirs = vi.fn(async () => ['/tmp/removed']);
    const harness = makeHarness(makeSession(), { getWorkspaceAdditionalDirs });
    const driver = makeDriver(harness, makeStartupInput({ model: 'k2' }));
    await (driver as unknown as { initMainTui(): Promise<boolean> }).initMainTui();
    getWorkspaceAdditionalDirs.mockResolvedValue([]);

    await (driver as unknown as { ensureSession(): Promise<unknown> }).ensureSession();

    expect(getWorkspaceAdditionalDirs).toHaveBeenCalledTimes(1);
    expect(harness.createSession).toHaveBeenCalledWith(
      expect.not.objectContaining({ additionalDirs: expect.anything() }),
    );
  });

  it('continues sessionless startup when Git Bash is unavailable', async () => {
    const error = Object.assign(new Error('Git Bash missing'), {
      code: ErrorCodes.SHELL_GIT_BASH_NOT_FOUND,
    });
    const harness = makeHarness(makeSession(), {
      getWorkspaceAdditionalDirs: vi.fn(async () => {
        throw error;
      }),
    });
    const driver = makeDriver(harness, makeStartupInput({ model: 'k2' }));

    await expect(
      (driver as unknown as { initMainTui(): Promise<boolean> }).initMainTui(),
    ).resolves.toBe(false);

    expect(driver.state.startupState).toBe('ready');
    expect(harness.createSession).not.toHaveBeenCalled();
    expect((driver as unknown as { startupNotice?: string }).startupNotice).toContain(
      'Git Bash missing',
    );
  });

  it('cleans up the started event loop when workspace directory loading fails', async () => {
    const harness = makeHarness(makeSession(), {
      getWorkspaceAdditionalDirs: vi.fn(async () => {
        throw new Error('invalid workspace directories');
      }),
    });
    const driver = makeDriver(harness, makeStartupInput({ model: 'k2' })) as unknown as MigrateExitDriver;
    vi.spyOn(
      driver as unknown as { maybeRunWorkspaceTrustPrompt(): Promise<boolean> },
      'maybeRunWorkspaceTrustPrompt',
    ).mockResolvedValue(true);
    const stop = vi.spyOn(driver.state.ui, 'stop').mockImplementation(() => {});
    const dispose = vi.fn();
    driver.terminalFocusTrackingDispose = dispose;

    await expect(driver.start()).rejects.toThrow('invalid workspace directories');

    expect(dispose).toHaveBeenCalledTimes(1);
    expect(stop).toHaveBeenCalledTimes(1);
  });

  it('expands home directories for mentions but preserves them for session creation', async () => {
    const harness = makeHarness(makeSession(), {
      getWorkspaceAdditionalDirs: vi.fn(async () => []),
    });
    const driver = makeDriver(harness, {
      ...makeStartupInput({ model: 'k2' }),
      additionalDirs: ['~/extra'],
    });

    await (driver as unknown as { initMainTui(): Promise<boolean> }).initMainTui();
    expect(driver.state.appState.additionalDirs).toEqual([
      join(homedir(), 'extra').replaceAll('\\', '/'),
    ]);

    await (driver as unknown as { ensureSession(): Promise<unknown> }).ensureSession();
    expect(harness.createSession).toHaveBeenCalledWith(
      expect.objectContaining({ additionalDirs: ['~/extra'] }),
    );
  });

  it('passes only explicit startup directories to resumed sessions', async () => {
    const session = makeSession({ id: 'ses-resume' });
    const harness = makeHarness(session, {
      listSessions: vi.fn(async () => [{ id: 'ses-resume', workDir: '/tmp/proj-a' }]),
    });
    const driver = makeDriver(harness, {
      ...makeStartupInput({ continue: true, model: 'k2' }),
      additionalDirs: ['~/extra'],
    });

    await driver.init();

    expect(harness.resumeSession).toHaveBeenCalledWith(
      expect.objectContaining({ additionalDirs: ['~/extra'] }),
    );
  });

  it('starts session-less on the v2 engine and carries startup flags to appState', async () => {
    const harness = makeHarness(makeSession(), {
      getConfig: vi.fn(async () => ({
        models: {
          k2: { model: 'moonshot-v1', maxContextSize: 200 },
        },
        defaultModel: 'k2',
        defaultPermissionMode: 'auto',
      })),
    });
    const driver = makeDriver(
      harness,
      { ...makeStartupInput({ model: 'k2', yolo: true }) },
    );

    await expect(driver.init()).resolves.toBe(false);

    expect(harness.createSession).not.toHaveBeenCalled();
    expect(driver.state.startupState).toBe('ready');
    expect(driver.state.appState).toMatchObject({
      sessionId: '',
      model: 'k2',
      permissionMode: 'yolo',
    });
  });

  it('rejects precheckMoveSession before creating a worktree when scheduled cron tasks exist', async () => {
    const session = makeSession({
      getCronTasks: vi.fn(async () => ({
        tasks: [{ id: 'cron-1', cron: '*/15 * * * *', prompt: 'Check CI', recurring: true, createdAt: 1, nextFireAt: 2 }],
      })),
    });
    const driver = makeDriver(makeHarness(session), makeStartupInput());
    await driver.setSession(session);

    await expect(
      (driver as unknown as { precheckMoveSession(): Promise<void> }).precheckMoveSession(),
    ).rejects.toThrow('Cannot move the session while scheduled tasks are active.');
  });

  it('mounts the docked fullscreen layout when tui_mode is fullscreen', async () => {
    const harness = makeHarness(makeSession());
    const driver = makeDriver(harness, { ...makeStartupInput({}, { tuiMode: 'fullscreen' }) });

    expect(driver.state.ui.mode).toBe('fullscreen');
    expect(driver.state.ui.children).toHaveLength(0);

    await expect(driver.init()).resolves.toBe(false);
    mountFooter(driver.state);

    expect(driver.state.dockContainer?.children).toHaveLength(7);
    expect(driver.state.activityContainer.render(80).map((line) => line.trim())).toEqual(['']);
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

  it('reports the legacy survey setting migration and applies the migrated value', async () => {
    const homeDir = mkdtempSync(join(tmpdir(), 'kimi-tui-survey-home-'));
    vi.stubEnv('KIMI_CODE_HOME', homeDir);
    try {
      writeFileSync(join(homeDir, 'tui.toml'), 'disable_feedback_survey = true\n');
      const setConfig = vi.fn(async () => ({}));
      const harness = makeHarness(makeSession(), {
        getConfig: vi.fn(async () => ({
          models: {
            k2: { model: 'moonshot-v1', maxContextSize: 100 },
          },
        })),
        setConfig,
      });
      const driver = makeDriver(harness, {
        ...makeStartupInput({}, { disableFeedbackSurvey: true }),
      });

      await expect(driver.init()).resolves.toBe(false);
      await (
        driver as unknown as { finishStartup(shouldReplayHistory: boolean): Promise<void> }
      ).finishStartup(false);

      await vi.waitFor(() => {
        expect(harness.track).toHaveBeenCalledWith('survey_setting_migration', {
          legacy: true,
          configured: 'absent',
          action: 'written',
        });
      });
      expect(setConfig).toHaveBeenCalledWith({ disableFeedbackSurvey: true });
      expect(driver.state.appState.disableFeedbackSurvey).toBe(true);
      expect(readFileSync(join(homeDir, 'tui.toml'), 'utf-8')).not.toContain(
        'disable_feedback_survey',
      );
    } finally {
      rmSync(homeDir, { recursive: true, force: true });
    }
  });

  it.each([
    { legacy: true, configured: false, action: 'kept_existing', reportedConfigured: false },
    { legacy: false, configured: undefined, action: 'dropped_default', reportedConfigured: 'absent' },
  ])(
    'reports $action for the legacy survey setting migration',
    async ({ legacy, configured, action, reportedConfigured }) => {
      const homeDir = mkdtempSync(join(tmpdir(), 'kimi-tui-survey-home-'));
      vi.stubEnv('KIMI_CODE_HOME', homeDir);
      try {
        writeFileSync(join(homeDir, 'tui.toml'), `disable_feedback_survey = ${String(legacy)}\n`);
        const setConfig = vi.fn(async () => ({}));
        const harness = makeHarness(makeSession(), {
          getConfig: vi.fn(async () => ({
            models: {
              k2: { model: 'moonshot-v1', maxContextSize: 100 },
            },
            disableFeedbackSurvey: configured,
          })),
          setConfig,
        });
        const driver = makeDriver(harness, {
          ...makeStartupInput({}, { disableFeedbackSurvey: legacy }),
        });

        await expect(driver.init()).resolves.toBe(false);
        await (
          driver as unknown as { finishStartup(shouldReplayHistory: boolean): Promise<void> }
        ).finishStartup(false);

        await vi.waitFor(() => {
          expect(harness.track).toHaveBeenCalledWith('survey_setting_migration', {
            legacy,
            configured: reportedConfigured,
            action,
          });
        });
        expect(setConfig).not.toHaveBeenCalled();
        expect(readFileSync(join(homeDir, 'tui.toml'), 'utf-8')).not.toContain(
          'disable_feedback_survey',
        );
      } finally {
        rmSync(homeDir, { recursive: true, force: true });
      }
    },
  );

  it('does not report the survey setting migration without a legacy key', async () => {
    const harness = makeHarness(makeSession());
    const driver = makeDriver(harness, { ...makeStartupInput() });

    await expect(driver.init()).resolves.toBe(false);
    await (
      driver as unknown as { finishStartup(shouldReplayHistory: boolean): Promise<void> }
    ).finishStartup(false);

    await vi.waitFor(() => {
      expect(harness.getConfig).toHaveBeenCalled();
    });
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(harness.track).not.toHaveBeenCalledWith(
      'survey_setting_migration',
      expect.anything(),
    );
  });

  it('shows config defaults in appState before the lazy session exists (v2)', async () => {
    const harness = makeHarness(makeSession(), {
      getConfig: vi.fn(async () => ({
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
      getConfig: vi.fn(async () => ({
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
      getConfig: vi.fn(async () => ({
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
      getConfig: vi.fn(async () =>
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
        status: vi.fn(async () => ({ providers: [] })),
        login: vi.fn(async () => {
          loggedIn = true;
        }),
        logout: vi.fn(),
        getManagedUsage: vi.fn(),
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

    vi.mocked(promptPlatformSelection).mockResolvedValue('kimi-code');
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
      getConfig: vi.fn(async () =>
        loggedIn
          ? {
              models: { k2: { model: 'moonshot-v1', maxContextSize: 100 } },
              defaultPermissionMode: 'auto',
            }
          : { models: {} },
      ),
      auth: {
        status: vi.fn(async () => ({ providers: [] })),
        login: vi.fn(async () => {
          loggedIn = true;
        }),
        logout: vi.fn(),
        getManagedUsage: vi.fn(),
      },
    });
    const driver = makeDriver(harness, { ...makeStartupInput() });

    await expect(driver.init()).resolves.toBe(false);

    vi.mocked(promptPlatformSelection).mockResolvedValue('kimi-code');
    await handleLoginCommand(driver as any);

    expect(harness.createSession).not.toHaveBeenCalled();
    expect(driver.state.appState).toMatchObject({
      sessionId: '',
      model: '',
      permissionMode: 'auto',
    });
  });

  it('keeps open-platform login blocked across prompts until cancellation', async () => {
    const driver = makeDriver(makeHarness(), makeStartupInput());
    const statusWrites = vi.spyOn(driver.state.terminal, 'setProgramStatus').mockImplementation(() => {});
    const rootStatus = () => statusWrites.mock.calls
      .findLast(([status]) => status.id === undefined)?.[0];
    let respond!: (models: Awaited<ReturnType<typeof fetchOpenPlatformModels>>) => void;
    const fetchModelsMock = vi.mocked(fetchOpenPlatformModels);
    fetchModelsMock.mockImplementation(() => new Promise((resolve) => {
      respond = resolve;
    }));
    try {
      vi.mocked(promptPlatformSelection).mockResolvedValue('moonshot-cn');
      const login = handleLoginCommand(driver as any);
      await vi.waitFor(() => {
        expect(driver.state.editorContainer.children[0]).toBeInstanceOf(ApiKeyInputDialogComponent);
      });
      expect(rootStatus()).toMatchObject({ state: 'blocked', kind: 'auth' });

      const apiKeyDialog = driver.state.editorContainer.children[0] as ApiKeyInputDialogComponent;
      apiKeyDialog.handleInput('YOUR_API_KEY');
      apiKeyDialog.handleInput('\r');
      await vi.waitFor(() => {
        expect(fetchModelsMock).toHaveBeenCalledOnce();
      });
      const statusDuringVerification = rootStatus();

      respond([{
        id: 'kimi-k2.5',
        contextLength: 262144,
        supportsReasoning: true,
        supportsImageIn: false,
        supportsVideoIn: false,
      }]);
      await vi.waitFor(() => {
        expect(driver.state.editorContainer.children[0]).toBeInstanceOf(ModelSelectorComponent);
      });
      const statusDuringModelSelection = rootStatus();

      (driver.state.editorContainer.children[0] as ModelSelectorComponent).handleInput('\u001B');
      await login;
      expect(statusDuringVerification).toMatchObject({ state: 'blocked', kind: 'auth' });
      expect(statusDuringModelSelection).toMatchObject({ state: 'blocked', kind: 'auth' });
      expect(rootStatus()).toMatchObject({ state: 'idle' });
    } finally {
      fetchModelsMock.mockReset();
    }
  });

  it('clears auth required after OAuth succeeds with an existing session model and no default model', async () => {
    const driver = makeDriver(makeHarness(), makeStartupInput());
    driver.state.appState.model = 'session-only-model';
    const statusWrites = vi.spyOn(driver.state.terminal, 'setProgramStatus').mockImplementation(() => {});
    (driver as any).programStatus.setAuthRequired(true);
    const rootStatus = () => statusWrites.mock.calls
      .findLast(([status]) => status.id === undefined)?.[0];

    vi.mocked(promptPlatformSelection).mockResolvedValue('kimi-code');
    await handleLoginCommand(driver as any);

    expect(rootStatus()).toEqual({ state: 'idle', app: 'kimi-code' });
  });

  it('keeps auth required when login is cancelled before authentication succeeds', async () => {
    const driver = makeDriver(makeHarness(), makeStartupInput());
    const statusWrites = vi.spyOn(driver.state.terminal, 'setProgramStatus').mockImplementation(() => {});
    (driver as any).programStatus.setAuthRequired(true);
    const rootStatus = () => statusWrites.mock.calls
      .findLast(([status]) => status.id === undefined)?.[0];

    vi.mocked(promptPlatformSelection).mockResolvedValue(undefined);
    await handleLoginCommand(driver as any);

    expect(rootStatus()).toMatchObject({ state: 'blocked', kind: 'auth' });
  });

  it('keeps auth required after OAuth succeeds when no model is available', async () => {
    const driver = makeDriver(makeHarness(), makeStartupInput());
    driver.state.appState.model = '';
    const statusWrites = vi.spyOn(driver.state.terminal, 'setProgramStatus').mockImplementation(() => {});
    (driver as any).programStatus.setAuthRequired(true);
    const rootStatus = () => statusWrites.mock.calls
      .findLast(([status]) => status.id === undefined)?.[0];

    vi.mocked(promptPlatformSelection).mockResolvedValue('kimi-code');
    await handleLoginCommand(driver as any);

    expect(rootStatus()).toMatchObject({ state: 'blocked', kind: 'auth' });
  });

  it('carries the --agent binding for the lazy-created first session (v2)', async () => {
    const harness = makeHarness(makeSession());
    const driver = makeDriver(
      harness,
      {
        ...makeStartupInput({ model: 'k2' }),
        agentProfile: 'reviewer',
      },
    );

    await expect(driver.init()).resolves.toBe(false);

    expect(harness.createSession).not.toHaveBeenCalled();
    expect(driver.state.appState).toMatchObject({ agentProfile: 'reviewer' });
  });

  it('pre-creates the startup environment session with its cwd override (v2)', async () => {
    const harness = makeHarness(makeSession(), {
      getConfig: vi.fn(async () => ({
        models: {
          k2: { model: 'moonshot-v1', maxContextSize: 100 },
        },
        defaultModel: 'k2',
      })),
    });
    const driver = makeDriver(
      harness,
      makeStartupInput({ environment: 'dev-box', environmentCwd: '/remote/work' }),
    );

    await expect(driver.init()).resolves.toBe(false);

    expect(harness.createSession).toHaveBeenCalledWith(
      expect.objectContaining({ environmentId: 'dev-box', environmentCwd: '/remote/work' }),
    );
  });

  it('labels an explicit remote before creation defaults have loaded', () => {
    const driver = makeDriver(makeHarness(), makeStartupInput({ environment: 'dev-box' }));
    expect((driver as unknown as { startupProgressLabel(): string }).startupProgressLabel()).toBe('Connecting to dev-box…');
  });

  it('pre-creates an engine-resolved remote default without a CLI environment flag', async () => {
    const harness = makeHarness(makeSession(), {
      resolveSessionEnvironment: vi.fn(async () => ({ environmentId: 'dev-box', cwd: '/remote/work' })),
    });
    const driver = makeDriver(harness, makeStartupInput({ model: 'k2' }));
    await driver.init();
    expect(harness.resolveSessionEnvironment).toHaveBeenCalledWith({
      workDir: '/tmp/proj-a', environmentId: undefined, environmentCwd: undefined,
    });
    expect(harness.createSession).toHaveBeenCalledTimes(1);
    expect((driver as unknown as { startupProgressLabel(): string }).startupProgressLabel()).toBe('Connecting to dev-box…');
  });

  it('offers no remote @ candidates while the first remote session is still connecting', async () => {
    let release!: () => void;
    const pending = new Promise<void>((resolve) => { release = resolve; });
    const session = makeSession();
    const suggestFiles = vi.fn(async () => ({ items: [], truncated: false }));
    const harness = makeHarness(session, {
      resolveSessionEnvironment: vi.fn(async () => ({ environmentId: 'dev-box', cwd: '/remote/work' })),
      createSession: vi.fn(async () => { await pending; return session; }),
      suggestFiles,
    });
    const driver = makeDriver(harness, makeStartupInput({ model: 'k2' }));
    try {
      await driver.init();
      const providerSpy = vi.spyOn(driver.state.editor, 'setAutocompleteProvider');
      driver.refreshSlashCommandAutocomplete();
      const provider = providerSpy.mock.calls.at(-1)![0];
      await provider.getSuggestions(['@app'], 0, 4, { signal: new AbortController().signal });
      expect(suggestFiles).not.toHaveBeenCalled();
    } finally {
      release();
      await (driver as unknown as { waitForSessionAssembly(): Promise<void> }).waitForSessionAssembly();
    }
  });

  it('reads footer git state through the engine, skipping a remote binding until its session exists', async () => {
    type GitBindingDriver = { footerGitBinding(state: TUIState['appState']): FooterGitBinding | null };
    const localHarness = makeHarness();
    const local = makeDriver(localHarness, makeStartupInput());
    const localBinding = (local as unknown as GitBindingDriver).footerGitBinding(local.state.appState);
    expect(localBinding?.source.localWorkDir).toBe(local.state.appState.workDir);
    await localBinding?.source.status();
    expect(localHarness.getGitStatus).toHaveBeenCalledWith(local.state.appState.workDir, { sessionId: undefined });

    const remoteHarness = makeHarness();
    const remote = makeDriver(remoteHarness, makeStartupInput({ environment: 'dev-box' }));
    const driver = remote as unknown as GitBindingDriver;
    expect(driver.footerGitBinding(remote.state.appState)).toBeNull();

    const connected = {
      ...remote.state.appState,
      sessionId: 'ses-remote',
      environment: { environmentId: 'dev-box', type: 'ssh' as const, status: 'ready' as const, cwd: '/remote/work' },
    };
    const remoteBinding = driver.footerGitBinding(connected);
    expect(remoteBinding?.source.localWorkDir).toBeUndefined();
    await remoteBinding?.source.pullRequest();
    expect(remoteHarness.getGitPullRequest).toHaveBeenCalledWith(remote.state.appState.workDir, { sessionId: 'ses-remote' });
    expect(driver.footerGitBinding({ ...connected, environment: { ...connected.environment, status: 'disconnected' } })?.key)
      .toBe(remoteBinding?.key);
  });

  it('completes remote @ mentions through the live session', async () => {
    const suggestFilesStream = vi.fn(async function* () {
      yield {
        phase: 'final' as const,
        items: [{ path: 'src/app.ts', name: 'app.ts', kind: 'file' as const, matchPositions: [0] }],
        truncated: false,
      };
    });
    const session = makeSession();
    const harness = makeHarness(session, { suggestFilesStream });
    const driver = makeDriver(harness, makeStartupInput({ model: 'k2' }));
    await driver.init();
    await driver.setSession(session);
    driver.state.appState.environment = {
      environmentId: 'dev-box',
      type: 'ssh',
      status: 'ready',
      cwd: '/remote/work',
    };
    const setAutocompleteProvider = vi.spyOn(driver.state.editor, 'setAutocompleteProvider');
    driver.refreshSlashCommandAutocomplete();
    const provider = setAutocompleteProvider.mock.calls.at(-1)?.[0];

    const result = await provider!.getSuggestions(['@app'], 0, 4, {
      signal: new AbortController().signal,
    });

    expect(suggestFilesStream).toHaveBeenCalledWith(driver.state.appState.workDir, {
      query: 'app',
      limit: 20,
      sessionId: session.id,
      followGitignore: false,
      signal: expect.any(AbortSignal),
    });
    expect(result?.items[0]).toMatchObject({ value: '@src/app.ts' });
  });

  it('binds /new to the current session environment and cwd, not the startup flag', async () => {
    const session = makeSession({
      getEnvironment: vi.fn(async () => ({
        environmentId: 'dev-box',
        cwd: '/remote/custom',
      })),
    });
    const harness = makeHarness(session, {
      getConfig: vi.fn(async () => ({
        models: { k2: { model: 'moonshot-v1', maxContextSize: 100 } },
        defaultModel: 'k2',
      })),
    });
    const driver = makeDriver(harness, makeStartupInput({ model: 'k2' }));
    await expect(driver.init()).resolves.toBe(false);
    driver.state.appState.agentProfile = 'reviewer';
    (driver as unknown as { session: typeof session }).session = session;

    await (driver as unknown as { createNewSession(): Promise<void> }).createNewSession();

    expect(harness.createSession).toHaveBeenCalledWith(
      expect.objectContaining({
        environmentId: 'dev-box',
        environmentCwd: '/remote/custom',
      }),
    );
    expect(harness.createSession.mock.calls[0]?.[0]).not.toHaveProperty('agentProfile');
  });

  it('passes an explicit local binding so /new does not fall back to the config default', async () => {
    const session = makeSession({
      getEnvironment: vi.fn(async () => ({ environmentId: 'local', cwd: '/tmp/proj-a' })),
    });
    const harness = makeHarness(session, {
      getConfig: vi.fn(async () => ({
        models: { k2: { model: 'moonshot-v1', maxContextSize: 100 } },
        defaultModel: 'k2',
      })),
    });
    const driver = makeDriver(harness, makeStartupInput({ model: 'k2' }));
    await expect(driver.init()).resolves.toBe(false);
    (driver as unknown as { session: typeof session }).session = session;

    await (driver as unknown as { createNewSession(): Promise<void> }).createNewSession();

    expect(harness.createSession).toHaveBeenCalledWith(expect.objectContaining({ environmentId: 'local' }));
  });

  it('leaves pinning a /new session at the startup directory to the engine so its main agent stays lazy', async () => {
    const session = makeSession({
      getEnvironment: vi.fn(async () => ({ environmentId: 'local', cwd: '/tmp/proj-a' })),
    });
    const harness = makeHarness(session, {
      getConfig: vi.fn(async () => ({
        models: { k2: { model: 'moonshot-v1', maxContextSize: 100 } },
        defaultModel: 'k2',
      })),
    });
    const driver = makeDriver(harness, makeStartupInput({ model: 'k2' }));
    await expect(driver.init()).resolves.toBe(false);
    (driver as unknown as { session: typeof session }).session = session;

    await (driver as unknown as { createNewSession(): Promise<void> }).createNewSession();

    expect(harness.createSession.mock.calls[0]?.[0]).toMatchObject({ workDir: '/tmp/proj-a', environmentId: 'local' });
    expect(harness.createSession.mock.calls[0]?.[0]?.environmentCwd).toBeUndefined();
  });

  it('keeps an explicitly pinned local cwd of the current session for /new', async () => {
    const session = makeSession({
      getEnvironment: vi.fn(async () => ({ environmentId: 'local', cwd: '/tmp/elsewhere' })),
    });
    const harness = makeHarness(session, {
      getConfig: vi.fn(async () => ({
        models: { k2: { model: 'moonshot-v1', maxContextSize: 100 } },
        defaultModel: 'k2',
      })),
    });
    const driver = makeDriver(
      harness,
      makeStartupInput({ model: 'k2', environment: 'local', environmentCwd: '/tmp/elsewhere' }),
    );
    await expect(driver.init()).resolves.toBe(false);
    (driver as unknown as { session: typeof session }).session = session;

    await (driver as unknown as { createNewSession(): Promise<void> }).createNewSession();

    expect(harness.createSession).toHaveBeenCalledWith(
      expect.objectContaining({ environmentId: 'local', environmentCwd: '/tmp/elsewhere' }),
    );
  });

  it('resumes the latest session for --continue and marks history for replay', async () => {
    const session = makeSession({ id: 'ses-latest' });
    const harness = makeHarness(session, {
      listSessions: vi.fn(async () => [{ id: 'ses-latest' }, { id: 'ses-old' }]),
    });
    const driver = makeDriver(harness, makeStartupInput({ continue: true }));

    await expect(driver.init()).resolves.toBe(true);

    expect((harness as unknown as { listSessionsPage: ReturnType<typeof vi.fn> }).listSessionsPage).toHaveBeenCalledWith({
      workDir: '/tmp/proj-a',
      limit: 1,
    });
    expect(harness.resumeSession).toHaveBeenCalledWith({
      id: 'ses-latest',
      replayTurnLimit: REPLAY_FETCH_TURN_LIMIT,
    });
    expect(harness.createSession).not.toHaveBeenCalled();
    expect(driver.state.startupState).toBe('ready');
    expect(driver.state.appState.sessionId).toBe('ses-latest');
  });

  it('applies --auto permission when resuming a session via --continue', async () => {
    let permission = 'manual';
    const session = makeSession({
      id: 'ses-latest',
      getStatus: vi.fn(async () => ({
        model: 'k2',
        thinkingEffort: 'off',
        permission,
        planMode: false,
        contextTokens: 10,
        maxContextTokens: 100,
        contextUsage: 0.1,
      })),
      setPermission: vi.fn(async (mode: string) => {
        permission = mode;
      }),
    });
    const harness = makeHarness(session, {
      listSessions: vi.fn(async () => [{ id: 'ses-latest' }]),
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
      getStatus: vi.fn(async () => ({
        model: 'k2',
        thinkingEffort: 'off',
        permission,
        planMode: false,
        contextTokens: 10,
        maxContextTokens: 100,
        contextUsage: 0.1,
      })),
      setPermission: vi.fn(async (mode: string) => {
        permission = mode;
      }),
    });
    const harness = makeHarness(session, {
      listSessions: vi.fn(async () => [{ id: 'ses-latest' }]),
    });
    const driver = makeDriver(harness, makeStartupInput({ continue: true, yolo: true }));

    await expect(driver.init()).resolves.toBe(true);

    expect(session.setPermission).toHaveBeenCalledWith('yolo');
    expect(driver.state.appState.permissionMode).toBe('yolo');
  });

  it('shows managed policy rejections for startup overrides on resume without aborting startup', async () => {
    const session = makeSession({
      id: 'ses-latest',
      getResumeState: vi.fn(() => createResumeState()),
      setPermission: vi.fn(async () => {
        throw new Error('Blocked by managed policy: permission mode is pinned to "manual"');
      }),
      setModel: vi.fn(async () => {
        throw new Error('Blocked by managed policy: model is pinned to "k2"');
      }),
    });
    const harness = makeHarness(session, {
      listSessions: vi.fn(async () => [{ id: 'ses-latest' }]),
    });
    const driver = makeDriver(
      harness,
      makeStartupInput({ continue: true, yolo: true, model: 'other-model' }),
    );

    await expect(driver.init()).resolves.toBe(true);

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
      getStatus: vi.fn(async () => ({
        model: 'k2',
        thinkingEffort: 'off',
        permission: 'manual',
        planMode,
        contextTokens: 10,
        maxContextTokens: 100,
        contextUsage: 0.1,
      })),
      setPlanMode: vi.fn(async (enabled: boolean) => {
        planMode = enabled;
      }),
    });
    const harness = makeHarness(session, {
      listSessions: vi.fn(async () => [{ id: 'ses-latest' }]),
    });
    const driver = makeDriver(harness, makeStartupInput({ continue: true, plan: true }));

    await expect(driver.init()).resolves.toBe(true);

    expect(session.setPlanMode).toHaveBeenCalledWith(true);
    expect(driver.state.appState.planMode).toBe(true);
  });

  it('skips setPlanMode when the resumed session is already in plan mode', async () => {
    const session = makeSession({
      id: 'ses-latest',
      getStatus: vi.fn(async () => ({
        model: 'k2',
        thinkingEffort: 'off',
        permission: 'manual',
        planMode: true,
        contextTokens: 10,
        maxContextTokens: 100,
        contextUsage: 0.1,
      })),
      setPlanMode: vi.fn(async () => {
        throw new Error('Already in plan mode');
      }),
    });
    const harness = makeHarness(session, {
      listSessions: vi.fn(async () => [{ id: 'ses-latest' }]),
    });
    const driver = makeDriver(harness, makeStartupInput({ continue: true, plan: true }));

    await expect(driver.init()).resolves.toBe(true);

    expect(session.setPlanMode).not.toHaveBeenCalled();
    expect(driver.state.appState.planMode).toBe(true);
  });

  it('forces footer state to reflect --auto even if getStatus lags behind', async () => {
    const session = makeSession({
      id: 'ses-latest',
      getStatus: vi.fn(async () => ({
        model: 'k2',
        thinkingEffort: 'off',
        permission: 'manual',
        planMode: false,
        contextTokens: 10,
        maxContextTokens: 100,
        contextUsage: 0.1,
      })),
      setPermission: vi.fn(async () => {}),
    });
    const harness = makeHarness(session, {
      listSessions: vi.fn(async () => [{ id: 'ses-latest' }]),
    });
    const driver = makeDriver(harness, makeStartupInput({ continue: true, auto: true }));

    await expect(driver.init()).resolves.toBe(true);

    expect(session.setPermission).toHaveBeenCalledWith('auto');
    expect(driver.state.appState.permissionMode).toBe('auto');
  });

  it('forces footer state to reflect --plan even if getStatus lags behind', async () => {
    const session = makeSession({
      id: 'ses-latest',
      getStatus: vi.fn(async () => ({
        model: 'k2',
        thinkingEffort: 'off',
        permission: 'manual',
        planMode: false,
        contextTokens: 10,
        maxContextTokens: 100,
        contextUsage: 0.1,
      })),
      setPlanMode: vi.fn(async () => {}),
    });
    const harness = makeHarness(session, {
      listSessions: vi.fn(async () => [{ id: 'ses-latest' }]),
    });
    const driver = makeDriver(harness, makeStartupInput({ continue: true, plan: true }));

    await expect(driver.init()).resolves.toBe(true);

    expect(session.setPlanMode).toHaveBeenCalledWith(true);
    expect(driver.state.appState.planMode).toBe(true);
  });

  it('keeps --auto in the footer after session replay hydration', async () => {
    const session = makeSession({
      id: 'ses-latest',
      getResumeState: vi.fn(() => createResumeState({ permissionMode: 'manual', planMode: false })),
    });
    const harness = makeHarness(session, {
      listSessions: vi.fn(async () => [{ id: 'ses-latest' }]),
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
      getResumeState: vi.fn(() => createResumeState({ permissionMode: 'manual', planMode: false })),
    });
    const harness = makeHarness(session, {
      listSessions: vi.fn(async () => [{ id: 'ses-latest' }]),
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
      listMcpServers: vi.fn(async () => []),
      getResumeState: vi.fn(() =>
        Object.assign(createResumeState(), {
          warning:
            'Session model "removed-model" is not configured in config.toml. Use /model to select an available model.',
        }),
      ),
    });
    const harness = makeHarness(session, {
      listSessions: vi.fn(async () => [{ id: 'ses-latest' }]),
    });
    const driver = makeDriver(harness, makeStartupInput({ continue: true }));

    await expect(driver.init()).resolves.toBe(true);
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
      listMcpServers: vi.fn(async () => []),
      setModel: vi.fn(async () => {
        warning = undefined;
      }),
      getResumeState: vi.fn(() => Object.assign(createResumeState(), { warning })),
    });
    const harness = makeHarness(session, {
      listSessions: vi.fn(async () => [{ id: 'ses-target', workDir: '/tmp/proj-a' }]),
    });
    const driver = makeDriver(harness, makeStartupInput({ session: 'ses-target', model: 'k2' }));

    await expect(driver.init()).resolves.toBe(true);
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
      getStatus: vi.fn(async () => ({
        model: 'k2',
        thinkingEffort: 'off',
        permission,
        planMode: false,
        contextTokens: 10,
        maxContextTokens: 100,
        contextUsage: 0.1,
      })),
      setPermission: vi.fn(async (mode: string) => {
        permission = mode;
      }),
    });
    const harness = makeHarness(session, {
      listSessions: vi.fn(async () => [{ id: 'ses-target', workDir: '/tmp/proj-a' }]),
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
      getGoal: vi.fn(async () => ({ goal })),
    });
    const harness = makeHarness(session, {
      listSessions: vi.fn(async () => [{ id: 'ses-latest' }]),
      getExperimentalFeatures: vi.fn(async () => [{ id: 'micro_compaction', enabled: true }]),
    });
    const driver = makeDriver(harness, makeStartupInput({ continue: true }));

    await expect(driver.init()).resolves.toBe(true);

    expect(session.getGoal).toHaveBeenCalledOnce();
    expect(driver.state.appState.goal).toEqual(goal);
  });

  it('syncs goal state regardless of the goal flag', async () => {
    const goal = goalSnapshot();
    const session = makeSession({
      getGoal: vi.fn(async () => ({ goal })),
    });
    const harness = makeHarness(session);
    const driver = makeDriver(harness, makeStartupInput());

    await expect(driver.init()).resolves.toBe(false);
    await driver.setSession(session);
    await driver.syncRuntimeState(session);

    expect(session.getGoal).toHaveBeenCalledOnce();
    expect(driver.state.appState.goal).toEqual(goal);
  });

  it('clears goal state when closing the current session', async () => {
    const goal = goalSnapshot();
    const session = makeSession({
      getGoal: vi.fn(async () => ({ goal })),
    });
    const harness = makeHarness(session, {
      getExperimentalFeatures: vi.fn(async () => [{ id: 'micro_compaction', enabled: true }]),
    });
    const driver = makeDriver(harness, makeStartupInput()) as unknown as RuntimeStateDriver;

    await expect(driver.init()).resolves.toBe(false);
    await driver.setSession(session);
    await driver.syncRuntimeState(session);
    expect(driver.state.appState.goal).toEqual(goal);

    await driver.closeSession('test close');

    expect(driver.state.appState.goal).toBeNull();
  });

  it('applies the CLI model override when resuming a startup session', async () => {
    let model = 'k2';
    const session = makeSession({
      setModel: vi.fn(async (nextModel: string) => {
        model = nextModel;
      }),
      getStatus: vi.fn(async () => ({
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
      listSessions: vi.fn(async () => [{ id: 'ses-latest' }]),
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
      getStatus: vi.fn(async () => ({
        model: 'k2',
        thinkingEffort: 'off',
        permission,
        planMode: false,
        contextTokens: 10,
        maxContextTokens: 100,
        contextUsage: 0.1,
      })),
      setPermission: vi.fn(async (mode: string) => {
        permission = mode;
      }),
    });
    const harness = makeHarness(session, {
      listSessions: vi.fn(async () => [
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
    await (driver as unknown as { bootstrapFromPicker(): Promise<void> }).bootstrapFromPicker();

    const picker = driver.state.editorContainer.children[0] as { handleInput(data: string): void };
    picker.handleInput('\r');

    await vi.waitFor(() => {
      expect(session.setPermission).toHaveBeenCalledWith('auto');
    });
    expect(driver.state.appState.permissionMode).toBe('auto');
  });

  it('applies --model after picking a session from bare --session', async () => {
    let model = 'k2';
    const session = makeSession({
      id: 'ses-picked',
      getStatus: vi.fn(async () => ({
        model,
        thinkingEffort: 'off',
        permission: 'manual',
        planMode: false,
        contextTokens: 10,
        maxContextTokens: 100,
        contextUsage: 0.1,
      })),
      setModel: vi.fn(async (alias: string) => {
        model = alias;
      }),
    });
    const harness = makeHarness(session, {
      listSessions: vi.fn(async () => [
        {
          id: 'ses-picked',
          title: 'Picked session',
          workDir: '/tmp/proj-a',
          updatedAt: Date.now(),
        },
      ]),
    });
    const driver = makeDriver(harness, makeStartupInput({ session: '', model: 'backup' }));

    await (driver as unknown as { initMainTui(): Promise<boolean> }).initMainTui();
    expect(driver.state.startupState).toBe('picker');
    await (driver as unknown as { bootstrapFromPicker(): Promise<void> }).bootstrapFromPicker();

    const picker = driver.state.editorContainer.children[0] as { handleInput(data: string): void };
    picker.handleInput('\r');

    await vi.waitFor(() => {
      expect(session.setModel).toHaveBeenCalledWith('backup');
    });
    await vi.waitFor(() => {
      expect(driver.state.appState.model).toBe('backup');
    });
  });

  it('does not show the unavailable model warning when -m overrides the model of a session picked from bare --session', async () => {
    let warning: string | undefined =
      'Session model "removed-model" is not configured in config.toml. Use /model to select an available model.';
    const session = makeSession({
      id: 'ses-picked',
      setModel: vi.fn(async () => {
        warning = undefined;
      }),
      getResumeState: vi.fn(() => Object.assign(createResumeState(), { warning })),
    });
    const harness = makeHarness(session, {
      listSessions: vi.fn(async () => [
        {
          id: 'ses-picked',
          title: 'Picked session',
          workDir: '/tmp/proj-a',
          updatedAt: Date.now(),
        },
      ]),
    });
    const driver = makeDriver(harness, makeStartupInput({ session: '', model: 'backup' }));

    await (driver as unknown as { initMainTui(): Promise<boolean> }).initMainTui();
    await (driver as unknown as { bootstrapFromPicker(): Promise<void> }).bootstrapFromPicker();

    const picker = driver.state.editorContainer.children[0] as { handleInput(data: string): void };
    picker.handleInput('\r');

    await vi.waitFor(() => {
      expect(driver.state.appState.sessionId).toBe('ses-picked');
    });
    expect(session.setModel).toHaveBeenCalledWith('backup');
    const transcript = driver.state.transcriptContainer
      .render(120)
      .join('\n')
      .replaceAll(/\u001B\[[0-9;]*m/g, '');
    expect(transcript).not.toContain('is not configured in config.toml');
  });

  it('shows why -m was rejected after picking a session from bare --session', async () => {
    const session = makeSession({
      id: 'ses-picked',
      setModel: vi.fn(async () => {
        throw new Error('Model "missing-model" is not configured.');
      }),
    });
    const harness = makeHarness(session, {
      listSessions: vi.fn(async () => [
        {
          id: 'ses-picked',
          title: 'Picked session',
          workDir: '/tmp/proj-a',
          updatedAt: Date.now(),
        },
      ]),
    });
    const driver = makeDriver(harness, makeStartupInput({ session: '', model: 'missing-model' }));

    await (driver as unknown as { initMainTui(): Promise<boolean> }).initMainTui();
    await (driver as unknown as { bootstrapFromPicker(): Promise<void> }).bootstrapFromPicker();

    const picker = driver.state.editorContainer.children[0] as { handleInput(data: string): void };
    picker.handleInput('\r');

    await vi.waitFor(() => {
      expect(driver.state.appState.sessionId).toBe('ses-picked');
    });
    await vi.waitFor(() => {
      const transcript = driver.state.transcriptContainer
        .render(120)
        .join('\n')
        .replaceAll(/\u001B\[[0-9;]*m/g, '');
      expect(transcript).toContain('Model "missing-model" is not configured.');
    });
  });

  it('skips setPlanMode after picking a session already in plan mode', async () => {
    const session = makeSession({
      id: 'ses-picked',
      getStatus: vi.fn(async () => ({
        model: 'k2',
        thinkingEffort: 'off',
        permission: 'manual',
        planMode: true,
        contextTokens: 10,
        maxContextTokens: 100,
        contextUsage: 0.1,
      })),
      setPlanMode: vi.fn(async () => {
        throw new Error('Already in plan mode');
      }),
    });
    const harness = makeHarness(session, {
      listSessions: vi.fn(async () => [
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
    await (driver as unknown as { bootstrapFromPicker(): Promise<void> }).bootstrapFromPicker();

    const picker = driver.state.editorContainer.children[0] as { handleInput(data: string): void };
    picker.handleInput('\r');

    await vi.waitFor(() => {
      expect(driver.state.appState.sessionId).toBe('ses-picked');
    });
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
    const listSessions = vi.fn(async (input: { workDir?: string } = {}) => {
      if (input.workDir === '/tmp/proj-a') return [currentWorkDirSession];
      return [currentWorkDirSession, otherWorkDirSession];
    });
    const harness = makeHarness(makeSession({ id: 'ses-current' }), { listSessions });
    const driver = makeDriver(harness, makeStartupInput());
    await expect(driver.init()).resolves.toBe(false);

    await (driver as unknown as { showSessionPicker(): Promise<void> }).showSessionPicker();
    const picker = driver.state.editorContainer.children[0] as { handleInput(data: string): void };
    picker.handleInput('\u0001');

    await vi.waitFor(() => {
      expect(driver.state.sessionsScope).toBe('all');
    });
    expect(listSessions).toHaveBeenNthCalledWith(1, { workDir: '/tmp/proj-a' });
    expect(listSessions).toHaveBeenNthCalledWith(2, {});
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
    const listSessions = vi.fn(async (input: { workDir?: string } = {}) => {
      if (input.workDir === '/tmp/proj-a') return [currentWorkDirSession];
      return [currentWorkDirSession, otherWorkDirSession];
    });
    const harness = makeHarness(makeSession({ id: 'ses-current' }), { listSessions });
    const driver = makeDriver(harness, makeStartupInput());
    await expect(driver.init()).resolves.toBe(false);

    await (driver as unknown as { showSessionPicker(): Promise<void> }).showSessionPicker();
    const firstPicker = driver.state.editorContainer.children[0] as { handleInput(data: string): void };
    firstPicker.handleInput('\u0001');
    await vi.waitFor(() => {
      expect(driver.state.sessionsScope).toBe('all');
    });
    const allPicker = driver.state.editorContainer.children[0] as { handleInput(data: string): void };
    allPicker.handleInput('\u0001');
    await vi.waitFor(() => {
      expect(driver.state.sessionsScope).toBe('cwd');
    });

    expect(listSessions).toHaveBeenNthCalledWith(3, { workDir: '/tmp/proj-a' });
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
    const listSessions = vi.fn((input: { workDir?: string } = {}) => {
      if (input.workDir === '/tmp/proj-a') return Promise.resolve([currentWorkDirSession]);
      return new Promise<unknown[]>((resolve) => {
        resolveAllSessions = resolve;
      });
    });
    const harness = makeHarness(makeSession({ id: 'ses-current' }), { listSessions });
    const driver = makeDriver(harness, makeStartupInput());
    const mountSessionPicker = vi.spyOn(
      driver as unknown as { mountSessionPicker(options: unknown): void },
      'mountSessionPicker',
    );
    await expect(driver.init()).resolves.toBe(false);

    await (driver as unknown as { showSessionPicker(): Promise<void> }).showSessionPicker();
    expect(mountSessionPicker).toHaveBeenCalledTimes(1);

    const picker = driver.state.editorContainer.children[0] as { handleInput(data: string): void };
    picker.handleInput('\u0001');
    (driver as unknown as { hideSessionPicker(): void }).hideSessionPicker();
    resolveAllSessions?.([currentWorkDirSession, otherWorkDirSession]);
    await new Promise((resolve) => setImmediate(resolve));

    expect(driver.state.activeDialog).toBeNull();
    expect(mountSessionPicker).toHaveBeenCalledTimes(1);
  });

  function makePagedListSessionsPage() {
    const firstPage = Array.from({ length: 50 }, (_, index) => ({
      id: `ses-page1-${String(index).padStart(2, '0')}`,
      workDir: '/tmp/proj-a',
      updatedAt: Date.now() - index * 1000,
    }));
    return vi.fn(async (input: { workDir?: string; before?: string } = {}) =>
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
    await vi.waitFor(() => {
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
    await vi.waitFor(() => {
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
    const listSessionsPage = vi.fn((input: { workDir?: string; before?: string } = {}) => {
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
    await vi.waitFor(() => {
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
    await vi.waitFor(() => {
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
    const listSessions = vi.fn(async (input: { workDir?: string } = {}) => {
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
    await vi.waitFor(() => {
      expect(driver.state.sessionsScope).toBe('all');
    });

    const allPicker = driver.state.editorContainer.children[0] as {
      handleInput(data: string): void;
      render(width: number): readonly string[];
    };
    const output = allPicker.render(160).join('\n');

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
    const listSessions = vi.fn(async () => (deleted ? [sesB] : [sesA, sesB]));
    const deleteSession = vi.fn(async () => {
      deleted = true;
    });
    const harness = makeHarness(makeSession({ id: 'ses-current' }), { listSessions, deleteSession });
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

    await vi.waitFor(() => {
      expect(deleteSession).toHaveBeenCalledWith('ses-a');
    });
    await vi.waitFor(() => {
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
    const deleteSession = vi.fn(
      () =>
        new Promise<void>((resolve) => {
          resolveDelete = resolve;
        }),
    );
    const harness = makeHarness(session, {
      listSessions: vi.fn(async () => [sesCurrent]),
      deleteSession,
    });
    const driver = makeDriver(harness, makeStartupInput({ model: 'k2' }));
    await expect(driver.init()).resolves.toBe(false);

    await (driver as unknown as { createNewSession(): Promise<void> }).createNewSession();
    expect(driver.state.appState.sessionId).toBe('ses-current');
    driver.state.appState.additionalDirs = ['/tmp/project-shared', '/tmp/live-extra'];
    Object.assign(session, {
      summary: {
        additionalDirs: ['/tmp/project-shared', '/tmp/live-extra'],
        sessionAdditionalDirs: ['/tmp/live-extra'],
      },
    });
    vi.spyOn(driver as unknown as { hasSessionContent(): boolean }, 'hasSessionContent')
      .mockReturnValue(true);

    await (driver as unknown as { showSessionPicker(): Promise<void> }).showSessionPicker();
    const picker = driver.state.editorContainer.children[0] as { handleInput(data: string): void };
    picker.handleInput('\u0018');
    picker.handleInput('y');

    await vi.waitFor(() => {
      expect(deleteSession).toHaveBeenCalledWith('ses-current');
    });
    expect(driver.state.activeDialog).toBe('session-picker');
    resolveDelete();

    await vi.waitFor(() => {
      expect(harness.createSession).toHaveBeenCalledTimes(2);
    });
    expect(harness.createSession).toHaveBeenNthCalledWith(
      2,
      expect.objectContaining({ additionalDirs: ['/tmp/live-extra'] }),
    );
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
    const deleteSession = vi.fn(async () => {
      throw new Error('boom');
    });
    const harness = makeHarness(session, {
      listSessions: vi.fn(async () => [sesCurrent]),
      deleteSession,
    });
    const driver = makeDriver(harness, makeStartupInput({ model: 'k2' }));
    await expect(driver.init()).resolves.toBe(false);

    await (driver as unknown as { createNewSession(): Promise<void> }).createNewSession();
    vi.spyOn(driver as unknown as { hasSessionContent(): boolean }, 'hasSessionContent')
      .mockReturnValue(true);

    await (driver as unknown as { showSessionPicker(): Promise<void> }).showSessionPicker();
    const picker = driver.state.editorContainer.children[0] as { handleInput(data: string): void };
    picker.handleInput('\u0018');
    picker.handleInput('y');

    await vi.waitFor(() => {
      expect(harness.resumeSession).toHaveBeenCalledWith({
        id: 'ses-current',
        replayTurnLimit: REPLAY_FETCH_TURN_LIMIT,
      });
    });
    await vi.waitFor(() => {
      expect(driver.state.appState.sessionId).toBe('ses-current');
    });
    const transcript = driver.state.transcriptContainer.render(160).join('\n');
    expect(transcript).toContain('Failed to delete session ses-current');
    expect(harness.createSession).toHaveBeenCalledTimes(1);
  });

  it('reattaches when closing the current session fails during deletion', async () => {
    const session = makeSession({
      id: 'ses-current',
      close: vi.fn(async () => {
        throw new Error('close boom');
      }),
    });
    const sesCurrent = {
      id: 'ses-current',
      title: 'Current session',
      workDir: '/tmp/proj-a',
      updatedAt: Date.now(),
    };
    const deleteSession = vi.fn(async () => {});
    const harness = makeHarness(session, {
      listSessions: vi.fn(async () => [sesCurrent]),
      deleteSession,
    });
    const driver = makeDriver(harness, makeStartupInput({ model: 'k2' }));
    await expect(driver.init()).resolves.toBe(false);

    await (driver as unknown as { createNewSession(): Promise<void> }).createNewSession();
    vi.spyOn(driver as unknown as { hasSessionContent(): boolean }, 'hasSessionContent')
      .mockReturnValue(true);

    await (driver as unknown as { showSessionPicker(): Promise<void> }).showSessionPicker();
    const picker = driver.state.editorContainer.children[0] as { handleInput(data: string): void };
    picker.handleInput('\u0018');
    picker.handleInput('y');

    await vi.waitFor(() => {
      expect(harness.resumeSession).toHaveBeenCalledWith({
        id: 'ses-current',
        replayTurnLimit: REPLAY_FETCH_TURN_LIMIT,
      });
    });
    expect(deleteSession).not.toHaveBeenCalled();
    await vi.waitFor(() => {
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
    const listSessions = vi.fn(async () => {
      refreshCalls += 1;
      if (refreshCalls > 1) throw new Error('refresh boom');
      return [sesA, sesB];
    });
    const deleteSession = vi.fn(async () => {});
    const harness = makeHarness(makeSession({ id: 'ses-current' }), { listSessions, deleteSession });
    const driver = makeDriver(harness, makeStartupInput());
    await expect(driver.init()).resolves.toBe(false);

    await (driver as unknown as { showSessionPicker(): Promise<void> }).showSessionPicker();
    const picker = driver.state.editorContainer.children[0] as { handleInput(data: string): void };
    picker.handleInput('\u0018');
    picker.handleInput('y');

    await vi.waitFor(() => {
      expect(deleteSession).toHaveBeenCalledWith('ses-a');
    });
    await vi.waitFor(() => {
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
    const deleteSession = vi.fn(async () => {
      throw new Error('boom');
    });
    const harness = makeHarness(makeSession({ id: 'ses-current' }), {
      listSessions: vi.fn(async () => [sesA]),
      deleteSession,
    });
    const driver = makeDriver(harness, makeStartupInput());
    await expect(driver.init()).resolves.toBe(false);

    await (driver as unknown as { showSessionPicker(): Promise<void> }).showSessionPicker();
    const picker = driver.state.editorContainer.children[0] as { handleInput(data: string): void };
    picker.handleInput('\u0018');
    picker.handleInput('y');

    await vi.waitFor(() => {
      const transcript = driver.state.transcriptContainer.render(160).join('\n');
      expect(transcript).toContain('Failed to delete session ses-a');
    });
    expect(driver.state.activeDialog).toBe('session-picker');
  });

  it('does not arm deletion while a picker selection is in flight', async () => {
    const picked = makeSession({ id: 'ses-2' });
    let resolveResume!: (session: unknown) => void;
    const resumeSession = vi.fn(
      () =>
        new Promise((resolve) => {
          resolveResume = resolve;
        }),
    );
    const deleteSession = vi.fn(async () => {});
    const harness = makeHarness(makeSession({ id: 'ses-current' }), {
      resumeSession,
      deleteSession,
      listSessions: vi.fn(async () => [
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
    await vi.waitFor(() => {
      expect(resumeSession).toHaveBeenCalled();
    });

    picker.handleInput('\u0018');
    expect(picker.render(160).join('\n')).not.toContain('Delete session');
    expect(deleteSession).not.toHaveBeenCalled();

    resolveResume(picked);
    await vi.waitFor(() => {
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
    const listSessions = vi.fn((input: { workDir?: string } = {}) => {
      if (input.workDir === '/tmp/proj-a') return Promise.resolve([sesA, sesB]);
      if (allFetchPending) {
        allFetchPending = false;
        return new Promise<unknown[]>((resolve) => {
          resolveAllSessions = resolve;
        });
      }
      return Promise.resolve([sesA, sesB]);
    });
    const deleteSession = vi.fn(
      () =>
        new Promise<void>((resolve) => {
          resolveDelete = resolve;
        }),
    );
    const harness = makeHarness(makeSession({ id: 'ses-current' }), { listSessions, deleteSession });
    const driver = makeDriver(harness, makeStartupInput());
    const mountSessionPicker = vi.spyOn(
      driver as unknown as { mountSessionPicker(options: unknown): void },
      'mountSessionPicker',
    );
    await expect(driver.init()).resolves.toBe(false);

    await (driver as unknown as { showSessionPicker(): Promise<void> }).showSessionPicker();
    expect(mountSessionPicker).toHaveBeenCalledTimes(1);

    const picker = driver.state.editorContainer.children[0] as { handleInput(data: string): void };
    picker.handleInput('\u0001');
    picker.handleInput('\u0018');
    picker.handleInput('y');
    await vi.waitFor(() => {
      expect(deleteSession).toHaveBeenCalledWith('ses-a');
    });

    resolveAllSessions?.([sesA, sesB]);
    await new Promise((resolve) => setImmediate(resolve));

    expect(mountSessionPicker).toHaveBeenCalledTimes(1);
    expect(driver.state.editorContainer.children[0]).toBe(picker);

    resolveDelete?.();
    await vi.waitFor(() => {
      expect(mountSessionPicker).toHaveBeenCalledTimes(2);
    });
  });

  it('does not remount the picker while a selection is in flight and a scope toggle is pending', async () => {
    const picked = makeSession({ id: 'ses-2' });
    const ses2 = { id: 'ses-2', title: 'Other session', workDir: '/tmp/proj-a', updatedAt: Date.now() };
    let resolveAllSessions: ((value: unknown[]) => void) | undefined;
    let resolveResume: ((value: unknown) => void) | undefined;
    const listSessions = vi.fn((input: { workDir?: string } = {}) => {
      if (input.workDir === '/tmp/proj-a') return Promise.resolve([ses2]);
      return new Promise<unknown[]>((resolve) => {
        resolveAllSessions = resolve;
      });
    });
    const resumeSession = vi.fn(
      () =>
        new Promise((resolve) => {
          resolveResume = resolve;
        }),
    );
    const harness = makeHarness(makeSession({ id: 'ses-current' }), { listSessions, resumeSession });
    const driver = makeDriver(harness, makeStartupInput());
    const mountSessionPicker = vi.spyOn(
      driver as unknown as { mountSessionPicker(options: unknown): void },
      'mountSessionPicker',
    );
    await expect(driver.init()).resolves.toBe(false);

    await (driver as unknown as { showSessionPicker(): Promise<void> }).showSessionPicker();
    expect(mountSessionPicker).toHaveBeenCalledTimes(1);

    const picker = driver.state.editorContainer.children[0] as { handleInput(data: string): void };
    picker.handleInput('\u0001');
    picker.handleInput('\r');
    await vi.waitFor(() => {
      expect(resumeSession).toHaveBeenCalled();
    });

    resolveAllSessions?.([ses2]);
    await new Promise((resolve) => setImmediate(resolve));

    expect(mountSessionPicker).toHaveBeenCalledTimes(1);
    expect(driver.state.editorContainer.children[0]).toBe(picker);

    resolveResume?.(picked);
    await vi.waitFor(() => {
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
    const deleteSession = vi.fn(async () => {});
    const harness = makeHarness(session, {
      listSessions: vi.fn(async () => [sesCurrent]),
      deleteSession,
    });
    const driver = makeDriver(harness, makeStartupInput({ model: 'k2' }));
    await expect(driver.init()).resolves.toBe(false);

    await (driver as unknown as { createNewSession(): Promise<void> }).createNewSession();
    expect(driver.state.appState.sessionId).toBe('ses-current');
    vi.spyOn(driver as unknown as { hasSessionContent(): boolean }, 'hasSessionContent')
      .mockReturnValue(true);
    harness.createSession.mockRejectedValueOnce(new Error('create boom'));

    await (driver as unknown as { showSessionPicker(): Promise<void> }).showSessionPicker();
    const picker = driver.state.editorContainer.children[0] as { handleInput(data: string): void };
    picker.handleInput('\u0018');
    picker.handleInput('y');

    await vi.waitFor(() => {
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
    const deleteSession = vi.fn(async () => {
      throw new Error('delete boom');
    });
    const resumeSession = vi.fn(async () => {
      throw new Error('resume boom');
    });
    const harness = makeHarness(session, {
      listSessions: vi.fn(async () => [sesCurrent]),
      deleteSession,
      resumeSession,
    });
    const driver = makeDriver(harness, makeStartupInput({ model: 'k2' }));
    await expect(driver.init()).resolves.toBe(false);

    await (driver as unknown as { createNewSession(): Promise<void> }).createNewSession();
    expect(driver.state.appState.sessionId).toBe('ses-current');
    vi.spyOn(driver as unknown as { hasSessionContent(): boolean }, 'hasSessionContent')
      .mockReturnValue(true);
    harness.createSession.mockRejectedValueOnce(new Error('create boom'));

    await (driver as unknown as { showSessionPicker(): Promise<void> }).showSessionPicker();
    const picker = driver.state.editorContainer.children[0] as { handleInput(data: string): void };
    picker.handleInput('\u0018');
    picker.handleInput('y');

    await vi.waitFor(() => {
      const transcript = driver.state.transcriptContainer.render(160).join('\n');
      expect(transcript).toContain('Failed to delete session ses-current');
    });
    expect(driver.state.appState.sessionId).toBe('');
    expect(driver.state.activeDialog).toBeNull();
    const transcript = driver.state.transcriptContainer.render(160).join('\n');
    expect(transcript).not.toContain('Started a new session (ses-current)');
  });

  it('does not resume a session from a different cwd and shows a cd hint', async () => {
    const otherDir = existingDir('proj-b');
    const currentWorkDirSession = {
      id: 'ses-cwd',
      title: 'Current cwd session',
      workDir: '/tmp/proj-a',
      updatedAt: Date.now(),
    };
    const otherWorkDirSession = {
      id: 'ses-other-cwd',
      title: 'Other cwd session',
      workDir: otherDir,
      updatedAt: Date.now() - 1000,
    };
    const resumeSession = vi.fn(async () => makeSession({ id: 'ses-other-cwd' }));
    const harness = makeHarness(makeSession({ id: 'ses-current' }), {
      resumeSession,
      listSessions: vi.fn(async () => [currentWorkDirSession, otherWorkDirSession]),
    });
    const driver = makeDriver(harness, makeStartupInput());
    await expect(driver.init()).resolves.toBe(false);
    copyTextToClipboardMock.mockClear();

    await (driver as unknown as { showSessionPicker(): Promise<void> }).showSessionPicker();
    const picker = driver.state.editorContainer.children[0] as { handleInput(data: string): void };
    picker.handleInput('\u001B[B');
    picker.handleInput('\r');

    const expectedResume = resumeInDirectoryCommand(otherDir, 'ses-other-cwd');
    await vi.waitFor(() => {
      expect(copyTextToClipboardMock).toHaveBeenCalledWith(expectedResume.clipboard);
    });
    expect(resumeSession).not.toHaveBeenCalled();
    expect(driver.state.activeDialog).toBeNull();
    const transcript = driver.state.transcriptContainer.render(160 + expectedResume.clipboard.length).join('\n');
    expect(transcript).toContain('Current session is in a different working directory.');
    for (const line of `To resume, run:${expectedResume.shown}`.split('\n')) expect(transcript).toContain(line);
    expect(transcript).toContain('Command copied to clipboard');
  });

  it('copies a shell-safe resume command for another cwd with metacharacters', async () => {
    const currentWorkDirSession = {
      id: 'ses-cwd',
      title: 'Current cwd session',
      workDir: '/tmp/proj-a',
      updatedAt: Date.now(),
    };
    const otherDir = existingDir('proj$(touch /tmp/pwned)');
    const otherWorkDirSession = {
      id: 'ses-other-cwd',
      title: 'Other cwd session',
      workDir: otherDir,
      updatedAt: Date.now() - 1000,
    };
    const resumeSession = vi.fn(async () => makeSession({ id: 'ses-other-cwd' }));
    const harness = makeHarness(makeSession({ id: 'ses-current' }), {
      resumeSession,
      listSessions: vi.fn(async () => [currentWorkDirSession, otherWorkDirSession]),
    });
    const driver = makeDriver(harness, makeStartupInput());
    await expect(driver.init()).resolves.toBe(false);
    copyTextToClipboardMock.mockClear();

    await (driver as unknown as { showSessionPicker(): Promise<void> }).showSessionPicker();
    const picker = driver.state.editorContainer.children[0] as { handleInput(data: string): void };
    picker.handleInput('\u001B[B');
    picker.handleInput('\r');

    const expectedResume = resumeInDirectoryCommand(otherDir, 'ses-other-cwd');
    await vi.waitFor(() => {
      expect(copyTextToClipboardMock).toHaveBeenCalledWith(expectedResume.clipboard);
    });
    expect(resumeSession).not.toHaveBeenCalled();
    const transcript = driver.state.transcriptContainer.render(160 + expectedResume.clipboard.length).join('\n');
    for (const line of `To resume, run:${expectedResume.shown}`.split('\n')) expect(transcript).toContain(line);
  });

  it('exits after picking another cwd from the startup picker', async () => {
    const otherDir = existingDir('proj-b');
    const currentWorkDirSession = {
      id: 'ses-cwd',
      title: 'Current cwd session',
      workDir: '/tmp/proj-a',
      updatedAt: Date.now(),
    };
    const otherWorkDirSession = {
      id: 'ses-other-cwd',
      title: 'Other cwd session',
      workDir: otherDir,
      updatedAt: Date.now() - 1000,
    };
    const resumeSession = vi.fn(async () => makeSession({ id: 'ses-other-cwd' }));
    const harness = makeHarness(makeSession({ id: 'ses-current' }), {
      resumeSession,
      listSessions: vi.fn(async () => [currentWorkDirSession, otherWorkDirSession]),
    });
    const driver = makeDriver(harness, makeStartupInput({ session: '' }));
    const stop = vi.spyOn(driver, 'stop').mockResolvedValue(undefined);
    copyTextToClipboardMock.mockClear();

    await expect((driver as unknown as MigrateExitDriver).initMainTui()).resolves.toBe(false);
    await (driver as unknown as { bootstrapFromPicker(): Promise<void> }).bootstrapFromPicker();

    const picker = driver.state.editorContainer.children[0] as { handleInput(data: string): void };
    picker.handleInput('\u001B[B');
    picker.handleInput('\r');

    await vi.waitFor(() => {
      expect(stop).toHaveBeenCalledWith(0);
    });
    expect(resumeSession).not.toHaveBeenCalled();
    const expectedResume = resumeInDirectoryCommand(otherDir, 'ses-other-cwd');
    expect(copyTextToClipboardMock).toHaveBeenCalledWith(expectedResume.clipboard);
    expect(stop).toHaveBeenCalledOnce();
  });

  it('says a picked session directory no longer exists, offers no cd command, and exits from the startup picker', async () => {
    const missing = join(existingDir('removed'), 'app-fix');
    const currentWorkDirSession = {
      id: 'ses-cwd',
      title: 'Current cwd session',
      workDir: '/tmp/proj-a',
      updatedAt: Date.now(),
    };
    const goneWorkDirSession = {
      id: 'ses-gone-cwd',
      title: 'Removed worktree session',
      workDir: missing,
      updatedAt: Date.now() - 1000,
    };
    const resumeSession = vi.fn(async () => makeSession({ id: 'ses-gone-cwd' }));
    const harness = makeHarness(makeSession({ id: 'ses-current' }), {
      resumeSession,
      listSessions: vi.fn(async () => [currentWorkDirSession, goneWorkDirSession]),
    });
    const driver = makeDriver(harness, makeStartupInput({ session: '' }));
    const stop = vi.spyOn(driver, 'stop').mockResolvedValue(undefined);
    copyTextToClipboardMock.mockClear();

    await expect((driver as unknown as MigrateExitDriver).initMainTui()).resolves.toBe(false);
    await (driver as unknown as { bootstrapFromPicker(): Promise<void> }).bootstrapFromPicker();

    const picker = driver.state.editorContainer.children[0] as { handleInput(data: string): void };
    picker.handleInput('\u001B[B');
    picker.handleInput('\r');

    await vi.waitFor(() => {
      expect(stop).toHaveBeenCalledWith(0);
    });
    expect(resumeSession).not.toHaveBeenCalled();
    expect(copyTextToClipboardMock).not.toHaveBeenCalled();
    const transcript = driver.state.transcriptContainer.render(400).join('\n');
    expect(transcript).toContain("Selected session's working directory no longer exists:");
    expect(transcript).toContain(missing);
    expect(transcript).not.toContain('To resume, run:');
    expect(stop).toHaveBeenCalledOnce();
  });

  it('does not apply startup flags when switching sessions via the /sessions picker', async () => {
    const initial = makeSession({ id: 'ses-1' });
    const picked = makeSession({
      id: 'ses-2',
      setPermission: vi.fn(async () => {}),
      setPlanMode: vi.fn(async () => {
        throw new Error('Already in plan mode');
      }),
    });
    const harness = makeHarness(initial, {
      resumeSession: vi.fn(async () => picked),
      listSessions: vi.fn(async () => [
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

    await vi.waitFor(() => {
      expect(driver.state.appState.sessionId).toBe('ses-2');
    });
    expect(picked.setPermission).not.toHaveBeenCalled();
    expect(picked.setPlanMode).not.toHaveBeenCalled();
    expect(driver.state.appState.permissionMode).toBe('manual');
    expect(driver.state.appState.planMode).toBe(false);
  });

  it('clears startup picker exit confirmation before resuming a selected session', async () => {
    const session = makeSession({ id: 'ses-picked' });
    const harness = makeHarness(session, {
      listSessions: vi.fn(async () => [
        {
          id: 'ses-picked',
          title: 'Picked session',
          workDir: '/tmp/proj-a',
          updatedAt: Date.now(),
        },
      ]),
    });
    const driver = makeDriver(harness, makeStartupInput({ session: '' }));
    const stop = vi.spyOn(driver, 'stop').mockResolvedValue(undefined);

    await expect((driver as unknown as MigrateExitDriver).initMainTui()).resolves.toBe(false);
    await (driver as unknown as { bootstrapFromPicker(): Promise<void> }).bootstrapFromPicker();

    const picker = driver.state.editorContainer.children[0] as { handleInput(data: string): void };
    picker.handleInput('\u0003');
    picker.handleInput('\r');
    await vi.waitFor(() => {
      expect(driver.state.appState.sessionId).toBe('ses-picked');
    });

    driver.state.editor.onCtrlC?.();

    expect(stop).not.toHaveBeenCalled();
  });

  it('follows the terminal background and its light and dark reports while auto theme is active', async () => {
    const harness = makeHarness();
    const driver = makeDriver(
      harness,
      makeStartupInput({}, { theme: 'auto' }),
    ) as unknown as ThemeTrackingDriver;
    const tracking = captureColorTracking(driver);
    onTestFinished(() => {
      driver.state.theme.setTerminalBackground(undefined);
    });

    driver.refreshTerminalThemeTracking();

    expect(tracking.setNotifications).toHaveBeenLastCalledWith(true);
    expect(tracking.queries).toHaveLength(1);
    tracking.queries[0]?.({ background: { r: 0x28, g: 0x2c, b: 0x34 } });
    await vi.waitFor(() => expect(driver.state.ui.requestRender).toHaveBeenCalled());
    expect(driver.state.theme.palette).toBe(getBuiltInPalette('dark'));

    tracking.schemeListeners[0]?.('light');
    expect(tracking.queries).toHaveLength(2);
    tracking.queries[1]?.({ background: { r: 0xfa, g: 0xfb, b: 0xfc } });
    await vi.waitFor(() => expect(driver.state.theme.palette).toBe(getBuiltInPalette('light')));
    expect(driver.state.appState.theme).toBe('auto');
  });

  it('tracks terminal background for explicit themes without changing their palette', async () => {
    const harness = makeHarness();
    const driver = makeDriver(harness, makeStartupInput()) as unknown as ThemeTrackingDriver;
    const tracking = captureColorTracking(driver);
    onTestFinished(() => {
      driver.state.theme.setTerminalBackground(undefined);
    });
    const palette = driver.state.theme.palette;

    driver.refreshTerminalThemeTracking();

    tracking.queries[0]?.({ background: { r: 0xfa, g: 0xfb, b: 0xfc } });
    await vi.waitFor(() => expect(driver.state.ui.requestRender).toHaveBeenCalledOnce());
    expect(driver.state.theme.palette).toBe(palette);
  });

  it('stops the previous tracking when tracking starts again', () => {
    const harness = makeHarness();
    const driver = makeDriver(
      harness,
      makeStartupInput({}, { theme: 'auto' }),
    ) as unknown as ThemeTrackingDriver;
    const tracking = captureColorTracking(driver);

    driver.refreshTerminalThemeTracking();
    driver.state.appState.theme = 'dark';
    driver.refreshTerminalThemeTracking();

    expect(tracking.stopListening).toHaveBeenCalledOnce();
    expect(tracking.setNotifications.mock.calls).toEqual([[true], [false], [true]]);
  });

  it("only shows provider refresh status for added models", async () => {
    const harness = makeHarness();
    const driver = makeDriver(harness, makeStartupInput());
    const showStatus = vi.spyOn(driver as any, "showStatus").mockImplementation(() => {});
    vi.spyOn((driver as any).authFlow, "refreshProviderModels").mockResolvedValue({
      changed: [
        { provider_id: "new-models", provider_name: "New Models", added: 2, removed: 0 },
        { provider_id: "removed-models", provider_name: "Removed Models", added: 0, removed: 3 },
        { provider_id: "metadata-only", provider_name: "Metadata Only", added: 0, removed: 0 },
      ],
      unchanged: [],
      failed: [],
    });

    await (driver as any).refreshProviderModelsInBackground();

    expect(showStatus).toHaveBeenCalledTimes(1);
    expect(showStatus).toHaveBeenCalledWith("New Models · +2 models.");
  });

  it('handles managed OAuth membership revocation in refreshProviderModelsInBackground without leaking raw sentinel', async () => {
    const harness = makeHarness();
    const driver = makeDriver(harness, makeStartupInput());
    driver.state.appState.managedWorkspace = {
      hasBusinessWorkspace: true,
      workspaceName: 'Acme Corp',
      statusWorkspaceLine: 'Alice · Acme Corp',
    };
    const showStatus = vi.spyOn(driver as any, 'showStatus').mockImplementation(() => {});
    const showError = vi.spyOn(driver as any, 'showError').mockImplementation(() => {});
    const revokeSpy = vi.spyOn((driver as any).authFlow, 'handleBusinessMembershipRevoked');
    vi.spyOn((driver as any).authFlow, 'refreshProviderModels').mockResolvedValue({
      changed: [],
      unchanged: [],
      failed: [{ provider: 'managed:kimi-code', reason: BUSINESS_MEMBERSHIP_REVOKED_MESSAGE }],
    });

    await (driver as any).refreshProviderModelsInBackground();

    expect(revokeSpy).toHaveBeenCalledWith('Acme Corp');
    expect(driver.state.appState.managedWorkspace).toBeNull();
    expect(showError).toHaveBeenCalledWith(
      'You have been removed from Acme Corp. Run /login to sign in to another workspace, or contact your workspace administrator.',
    );
    expect(showStatus).not.toHaveBeenCalled();
  });

  async function flushMigrationCheck(): Promise<void> {
    await new Promise<void>((resolve) => setImmediate(resolve));
    await new Promise<void>((resolve) => setImmediate(resolve));
  }

  function installMigrationModels(driver: StartupDriver): void {
    modelMigrationState.acknowledged = {};
    driver.state.appState.model = 'acme/current';
    driver.state.appState.thinkingEffort = 'off';
    driver.state.appState.availableProviders = {
      acme: { type: 'openai' },
    };
    driver.state.appState.availableModels = {
      'acme/current': {
        provider: 'acme',
        model: 'current',
        maxContextSize: 100,
        capabilities: ['tool_use'],
        upgrade: {
          model: 'acme/next',
          migrationMarkdown: 'Use current to next',
          retirementAt: undefined,
        },
      },
      'acme/next': {
        provider: 'acme',
        model: 'next',
        maxContextSize: 100,
        capabilities: ['tool_use', 'thinking'],
        supportEfforts: ['low', 'high'],
        defaultEffort: 'high',
      },
    };
  }

  it.each(['off', 'high'])('persists the migration default effort when the live effort is %s', async (liveEffort) => {
    const session = makeSession({
      getStatus: vi.fn(async () => ({
        model: 'acme/next',
        thinkingEffort: 'high',
        permission: 'manual',
        planMode: false,
        contextTokens: 10,
        maxContextTokens: 100,
        contextUsage: 0.1,
      })),
    });
    const setConfig = vi.fn(async () => ({}));
    const harness = makeHarness(session, {
      setConfig,
      getConfig: vi.fn(async () => ({
        defaultModel: 'acme/current',
        thinking: { enabled: true, effort: 'low' },
      })),
    });
    const driver = makeDriver(harness, makeStartupInput());
    await driver.setSession(session);
    installMigrationModels(driver);
    driver.state.appState.thinkingEffort = liveEffort;

    const prompt = maybeShowModelMigrationPrompt(driver as any, {});
    const picker = driver.state.editorContainer.children[0] as {
      handleInput(data: string): void;
      render(width: number): readonly string[];
    };
    expect(picker.render(100).join('\n')).toContain('Use current to next');
    picker.handleInput('\r');
    await prompt;

    expect(session.setModel).toHaveBeenCalledWith('acme/next');
    if (liveEffort === 'high') {
      expect(session.setThinking).not.toHaveBeenCalled();
    } else {
      expect(session.setThinking).toHaveBeenCalledWith('high');
    }
    expect(setConfig).toHaveBeenCalledWith({
      defaultModel: 'acme/next',
      thinking: { enabled: true, effort: 'high' },
    });
    expect(modelMigrationState.acknowledged).toEqual({ 'acme/current': 'next' });
  });

  it.each([
    ['low', ['low', 'high'], 'low'],
    ['off', ['low', 'high'], 'off'],
    ['max', ['max'], 'high'],
  ] as const)('resolves a live %s effort on a thinking source to the migration effort', async (liveEffort, sourceEfforts, expected) => {
    const session = makeSession({
      getStatus: vi.fn(async () => ({
        model: 'acme/next',
        thinkingEffort: expected,
        permission: 'manual',
        planMode: false,
        contextTokens: 10,
        maxContextTokens: 100,
        contextUsage: 0.1,
      })),
    });
    const setConfig = vi.fn(async () => ({}));
    const harness = makeHarness(session, {
      setConfig,
      getConfig: vi.fn(async () => ({ defaultModel: 'acme/current', thinking: { enabled: true } })),
    });
    const driver = makeDriver(harness, makeStartupInput());
    await driver.setSession(session);
    installMigrationModels(driver);
    Object.assign(driver.state.appState.availableModels['acme/current']!, {
      capabilities: ['tool_use', 'thinking'],
      supportEfforts: [...sourceEfforts],
    });
    driver.state.appState.thinkingEffort = liveEffort;

    const prompt = maybeShowModelMigrationPrompt(driver as any, {});
    const picker = driver.state.editorContainer.children[0] as ChoicePickerComponent;
    expect(picker.render(100).join('\n')).toContain(`thinking ${expected}`);
    picker.handleInput('\r');
    await prompt;

    expect(session.setModel).toHaveBeenCalledWith('acme/next');
    if (expected === liveEffort) {
      expect(session.setThinking).not.toHaveBeenCalled();
    } else {
      expect(session.setThinking).toHaveBeenCalledWith(expected);
    }
    expect(setConfig).toHaveBeenCalledWith({
      defaultModel: 'acme/next',
      thinking: expected === 'off' ? { enabled: false } : { enabled: true, effort: expected },
    });
  });

  it.each(['draft', 'streaming', 'dialog', 'compaction', 'replay', 'external-editor', 'shutdown'])('defers the startup migration during %s', async (blockedBy) => {
    const session = makeSession();
    const setConfig = vi.fn();
    const driver = makeDriver(makeHarness(session, { setConfig }), makeStartupInput());
    installMigrationModels(driver);
    const startup = driver as unknown as {
      backgroundRefreshPromise: Promise<void>;
      finishStartup(replay: boolean): Promise<void>;
      setAppState(patch: Record<string, unknown>): void;
      restoreEditor(): void;
      setExternalEditorRunning(running: boolean): void;
      aborted: boolean;
    };
    let completeRefresh!: () => void;
    startup.backgroundRefreshPromise = new Promise((resolve) => { completeRefresh = resolve; });
    await startup.finishStartup(false);
    if (blockedBy === 'draft') driver.state.editor.setText('Please help');
    if (blockedBy === 'streaming') startup.setAppState({ streamingPhase: 'waiting' });
    if (blockedBy === 'dialog') driver.state.editorReplacementMounted = true;
    if (blockedBy === 'compaction') startup.setAppState({ isCompacting: true });
    if (blockedBy === 'replay') startup.setAppState({ isReplaying: true });
    if (blockedBy === 'external-editor') startup.setExternalEditorRunning(true);
    if (blockedBy === 'shutdown') startup.aborted = true;

    completeRefresh();
    await flushMigrationCheck();
    expect(driver.state.editorContainer.children[0]).not.toBeInstanceOf(ChoicePickerComponent);
    if (blockedBy === 'draft') {
      driver.state.editor.handleInput(' ');
      expect(driver.state.editor.getText()).toBe('Please help ');
      driver.state.editor.setText('');
    }
    if (blockedBy === 'streaming') startup.setAppState({ streamingPhase: 'idle' });
    if (blockedBy === 'dialog') startup.restoreEditor();
    if (blockedBy === 'compaction') startup.setAppState({ isCompacting: false });
    if (blockedBy === 'replay') startup.setAppState({ isReplaying: false });
    if (blockedBy === 'external-editor') startup.setExternalEditorRunning(false);
    await flushMigrationCheck();
    expect(session.setModel).not.toHaveBeenCalled();
    expect(setConfig).not.toHaveBeenCalled();
    if (blockedBy === 'shutdown') {
      expect(driver.state.editorReplacementMounted).toBe(false);
      return;
    }
    const picker = driver.state.editorContainer.children[0] as ChoicePickerComponent;
    expect(picker).toBeInstanceOf(ChoicePickerComponent);
    picker.handleInput(' ');
    expect(driver.state.editorReplacementMounted).toBe(true);
    expect(modelMigrationState.acknowledged).toEqual({});
    picker.handleInput('\u001B');
    await flushMigrationCheck();
    expect(driver.state.editorReplacementMounted).toBe(false);
  });

  it('does not mount a migration while a submitted draft is creating its first session', async () => {
    const prompt = vi.fn(async () => {});
    const session = makeSession({
      prompt,
      getStatus: vi.fn(async () => ({
        model: 'acme/current', thinkingEffort: 'off', permission: 'manual', planMode: false,
        contextTokens: 10, maxContextTokens: 100, contextUsage: 0.1,
      })),
    });
    let completeCreation!: () => void;
    const harness = makeHarness(session, {
      createSession: vi.fn(async () => {
        await new Promise<void>((resolve) => { completeCreation = resolve; });
        return session;
      }),
    });
    const driver = makeDriver(harness, makeStartupInput());
    installMigrationModels(driver);
    const startup = driver as unknown as {
      backgroundRefreshPromise: Promise<void>;
      finishStartup(replay: boolean): Promise<void>;
      persistInputHistory(text: string): Promise<void>;
      setAppState(patch: Record<string, unknown>): void;
    };
    vi.spyOn(startup, 'persistInputHistory').mockResolvedValue(undefined);
    driver.state.editor.setText('First prompt');
    startup.backgroundRefreshPromise = Promise.resolve();
    await startup.finishStartup(false);
    await flushMigrationCheck();

    driver.state.editor.handleInput('\r');
    await flushMigrationCheck();
    expect(harness.createSession).toHaveBeenCalledTimes(1);
    expect(driver.state.editorReplacementMounted).toBe(false);
    expect(prompt).not.toHaveBeenCalled();
    completeCreation();
    await flushMigrationCheck();
    expect(prompt).toHaveBeenCalled();
    expect(driver.state.appState.streamingPhase).toBe('waiting');
    expect(driver.state.editorReplacementMounted).toBe(false);

    startup.setAppState({ streamingPhase: 'idle' });
    await flushMigrationCheck();
    const picker = driver.state.editorContainer.children[0] as ChoicePickerComponent;
    expect(picker).toBeInstanceOf(ChoicePickerComponent);
    picker.handleInput('\u001B');
  });

  it('does not mount a migration while /new is replacing the session', async () => {
    const getStatus = vi.fn(async () => ({
      model: 'acme/current', thinkingEffort: 'off', permission: 'manual', planMode: false,
      contextTokens: 10, maxContextTokens: 100, contextUsage: 0.1,
    }));
    const oldSession = makeSession({ getStatus });
    const newSession = makeSession({ id: 'ses-2', getStatus });
    let completeCreation!: () => void;
    const harness = makeHarness(newSession, {
      createSession: vi.fn(async () => {
        await new Promise<void>((resolve) => { completeCreation = resolve; });
        return newSession;
      }),
    });
    const driver = makeDriver(harness, makeStartupInput());
    installMigrationModels(driver);
    await driver.setSession(oldSession);
    const startup = driver as unknown as {
      modelMigration: { request(): void };
      createNewSession(): Promise<void>;
    };

    startup.modelMigration.request();
    const replacing = startup.createNewSession();
    await flushMigrationCheck();
    expect(harness.createSession).toHaveBeenCalledTimes(1);
    expect(driver.state.editorReplacementMounted).toBe(false);
    expect(newSession.setModel).not.toHaveBeenCalled();

    completeCreation();
    await replacing;
    await flushMigrationCheck();
    const picker = driver.state.editorContainer.children[0] as ChoicePickerComponent;
    expect(picker).toBeInstanceOf(ChoicePickerComponent);
    expect(picker.render(100).join('\n')).toContain('Model migration available');
    picker.handleInput('\u001B');
  });

  it.each([true, false])('checks migrations after the startup session picker (refresh first: %s)', async (refreshFirst) => {
    const session = makeSession({ getStatus: vi.fn(async () => ({
      model: 'acme/current', thinkingEffort: 'off', permission: 'manual', planMode: false,
      contextTokens: 10, maxContextTokens: 100, contextUsage: 0.1,
    })) });
    const harness = makeHarness(session, {
      listSessions: vi.fn(async () => {
        await flushMigrationCheck();
        await flushMigrationCheck();
        return [{
          id: session.id, title: 'Picked', workDir: '/tmp/proj-a', updatedAt: Date.now(),
        }];
      }),
    });
    const driver = makeDriver(harness, makeStartupInput({ session: '' }));
    installMigrationModels(driver);
    harness.getConfig.mockResolvedValue({ models: driver.state.appState.availableModels } as never);
    const startup = driver as unknown as {
      authFlow: { refreshProviderModels(): Promise<unknown> };
      sessionReplay: { hydrateFromReplay(session: unknown): Promise<void> };
      initMainTui(): Promise<boolean>;
      finishStartup(replay: boolean): Promise<void>;
    };
    let completeRefresh!: () => void;
    vi.spyOn(startup.authFlow, 'refreshProviderModels').mockImplementation(async () => {
      await new Promise<void>((resolve) => { completeRefresh = resolve; });
      return { changed: [], unchanged: [], failed: [] };
    });
    vi.spyOn(startup.sessionReplay, 'hydrateFromReplay').mockResolvedValue(undefined);
    await startup.initMainTui();
    await startup.finishStartup(false);
    await flushMigrationCheck();
    expect(driver.state.activeDialog).toBe('session-picker');
    if (refreshFirst) {
      completeRefresh();
      await flushMigrationCheck();
      expect(driver.state.activeDialog).toBe('session-picker');
    }
    const sessionPicker = driver.state.editorContainer.children[0] as { handleInput(data: string): void };
    sessionPicker.handleInput('\r');
    await vi.waitFor(() => {
      expect(harness.resumeSession).toHaveBeenCalled();
    });
    if (!refreshFirst) {
      await vi.waitFor(() => {
        expect(driver.state.editorReplacementMounted).toBe(false);
      });
      completeRefresh();
    }
    await vi.waitFor(() => {
      expect(driver.state.editorContainer.children[0]).toBeInstanceOf(ChoicePickerComponent);
    });
    const migrationPicker = driver.state.editorContainer.children[0] as ChoicePickerComponent;
    expect(migrationPicker.render(100).join('\n')).toContain('Model migration available');
    migrationPicker.handleInput('\u001B');
  });

  function stubUnpromptedRegularModeTerminal(): void {
    vi.stubEnv('KIMI_CODE_TUI_FULL_SCREEN', '');
    vi.stubEnv('TERM', 'xterm-256color');
    vi.stubEnv('TERMUX_VERSION', '');
    vi.stubEnv('TMUX', '');
    tuiModePromptState.settled = false;
    onTestFinished(() => {
      tuiModePromptState.settled = true;
    });
  }

  async function waitForFullscreenPrompt(driver: StartupDriver): Promise<ChoicePickerComponent> {
    return vi.waitFor(() => {
      const mounted = driver.state.editorContainer.children[0];
      expect(mounted).toBeInstanceOf(ChoicePickerComponent);
      expect((mounted as ChoicePickerComponent).render(100).join('\n')).toContain('Fullscreen mode is here');
      return mounted as ChoicePickerComponent;
    });
  }

  it('offers fullscreen once startup finishes for a user on regular mode', async () => {
    stubUnpromptedRegularModeTerminal();
    const driver = makeDriver(makeHarness(), makeStartupInput({}, { tuiMode: 'regular' }));

    await (driver as unknown as { finishStartup(replay: boolean): Promise<void> }).finishStartup(false);

    const prompt = await waitForFullscreenPrompt(driver);
    expect(tuiModePromptState.settled).toBe(true);
    prompt.handleInput('\u001B');
    expect(driver.state.editorReplacementMounted).toBe(false);
  });

  it('offers fullscreen after the user picks a session from the startup session picker', async () => {
    stubUnpromptedRegularModeTerminal();
    const session = makeSession();
    const harness = makeHarness(session, {
      listSessions: vi.fn(async () => [{
        id: session.id, title: 'Picked', workDir: '/tmp/proj-a', updatedAt: Date.now(),
      }]),
    });
    const driver = makeDriver(harness, makeStartupInput({ session: '' }, { tuiMode: 'regular' }));
    const startup = driver as unknown as {
      sessionReplay: { hydrateFromReplay(session: unknown): Promise<void> };
      initMainTui(): Promise<boolean>;
      finishStartup(replay: boolean): Promise<void>;
    };
    vi.spyOn(startup.sessionReplay, 'hydrateFromReplay').mockResolvedValue(undefined);
    await startup.initMainTui();
    await startup.finishStartup(false);
    await flushMigrationCheck();
    expect(driver.state.activeDialog).toBe('session-picker');
    expect(tuiModePromptState.settled).toBe(false);

    const sessionPicker = driver.state.editorContainer.children[0] as { handleInput(data: string): void };
    sessionPicker.handleInput('\r');
    await vi.waitFor(() => {
      expect(harness.resumeSession).toHaveBeenCalled();
    });

    const prompt = await waitForFullscreenPrompt(driver);
    expect(tuiModePromptState.settled).toBe(true);
    prompt.handleInput('\u001B');
  });

  it('keeps the current model and acknowledges the migration', async () => {
    const session = makeSession();
    const driver = makeDriver(makeHarness(session), makeStartupInput());
    await driver.setSession(session);
    installMigrationModels(driver);

    const prompt = maybeShowModelMigrationPrompt(driver as any, {});
    const picker = driver.state.editorContainer.children[0] as { handleInput(data: string): void };
    picker.handleInput('\u001B[B');
    picker.handleInput('\r');
    await prompt;

    expect(session.setModel).not.toHaveBeenCalled();
    expect(session.setThinking).not.toHaveBeenCalled();
    expect(driver.state.appState.model).toBe('acme/current');
    expect(modelMigrationState.acknowledged).toEqual({ 'acme/current': 'next' });
  });

  it('renders provider migration Markdown', async () => {
    const driver = makeDriver(makeHarness(), makeStartupInput());
    installMigrationModels(driver);
    driver.state.appState.availableModels['acme/current']!.upgrade!.migrationMarkdown =
      '### Upgrade\n\nSwitch **current** to **next**.\n\n- Faster replies';

    const prompt = maybeShowModelMigrationPrompt(driver as any, {});
    const picker = driver.state.editorContainer.children[0] as ChoicePickerComponent;
    const output = picker.render(100).join('\n');
    expect(output).not.toContain('###');
    expect(output).not.toContain('**');
    expect(output).toContain('current');
    expect(output).toContain('next');
    picker.handleInput('\u001B');
    await prompt;
  });

  it('strips terminal control sequences from registry-provided migration text', async () => {
    const driver = makeDriver(makeHarness(), makeStartupInput());
    installMigrationModels(driver);
    driver.state.appState.availableModels['acme/current']!.upgrade!.migrationMarkdown =
      'Move to next\u001B]0;pwned\u0007 soon\u001B[2J';
    driver.state.appState.availableModels['acme/next']!.displayName =
      'Next\u001B]8;;https://example.test\u0007';

    const prompt = maybeShowModelMigrationPrompt(driver as any, {});
    const picker = driver.state.editorContainer.children[0] as ChoicePickerComponent;
    const output = picker.render(100).join('\n');
    expect(output).toContain('Move to next soon');
    expect(output).toContain('Switch to Next');
    expect(output).not.toContain('pwned');
    expect(output).not.toContain('\u001B[2J');
    expect(output).not.toContain('example.test');
    picker.handleInput('\u001B');
    await prompt;
  });

  it.each([true, false])('warns about losing the prompt cache only when the conversation has history: %s', async (withHistory) => {
    const driver = makeDriver(makeHarness(), makeStartupInput());
    installMigrationModels(driver);
    if (withHistory) {
      driver.state.transcriptEntries.push({ id: 'u1', kind: 'user', renderMode: 'plain', content: 'hello' });
    }

    const prompt = maybeShowModelMigrationPrompt(driver as any, {});
    const picker = driver.state.editorContainer.children[0] as ChoicePickerComponent;
    const output = picker.render(200).join('\n');
    if (withHistory) {
      expect(output).toContain('Switching models invalidates the existing prompt cache');
    } else {
      expect(output).not.toContain('prompt cache');
    }
    picker.handleInput('\u001B');
    await prompt;
  });

  it.each([
    ['2027-03-01T12:00:00Z', `Retirement date: ${new Date('2027-03-01T12:00:00Z').toLocaleDateString()}`],
    ['soon', 'Use current to next'],
  ])('tells when the current model stops working if the provider gives a date: %s', async (retirementAt, shown) => {
    const driver = makeDriver(makeHarness(), makeStartupInput());
    installMigrationModels(driver);
    driver.state.appState.availableModels['acme/current']!.upgrade!.retirementAt = retirementAt;

    const prompt = maybeShowModelMigrationPrompt(driver as any, {});
    const picker = driver.state.editorContainer.children[0] as ChoicePickerComponent;
    const output = stripVTControlCharacters(picker.render(200).join('\n'));
    expect(output).toContain('Use current to next');
    expect(output).toContain(shown);
    expect(output).not.toContain('Invalid Date');
    picker.handleInput('\u001B');
    await prompt;
  });

  it('says that the answer to a model migration could not be saved', async () => {
    const driver = makeDriver(makeHarness(), makeStartupInput());
    installMigrationModels(driver);
    vi.mocked(acknowledgeModelMigration).mockRejectedValueOnce(new Error('disk is full'));

    const prompt = maybeShowModelMigrationPrompt(driver as any, {});
    const picker = driver.state.editorContainer.children[0] as ChoicePickerComponent;
    picker.handleInput('\u001B[B');
    picker.handleInput('\r');
    await prompt;

    expect(stripVTControlCharacters(driver.state.transcriptContainer.render(120).join('\n'))).toContain(
      'Failed to save model migration preference.',
    );
    expect(driver.state.appState.model).toBe('acme/current');
  });

  it('asks again next time when switching to the newer model fails', async () => {
    const session = makeSession({
      setModel: vi.fn(async () => {
        throw new Error('model is not available');
      }),
    });
    const driver = makeDriver(makeHarness(session), makeStartupInput());
    await driver.setSession(session);
    installMigrationModels(driver);

    const prompt = maybeShowModelMigrationPrompt(driver as any, {});
    (driver.state.editorContainer.children[0] as ChoicePickerComponent).handleInput('\r');
    await prompt;

    expect(session.setModel).toHaveBeenCalledOnce();
    expect(driver.state.appState.model).toBe('acme/current');
    expect(modelMigrationState.acknowledged).toEqual({});
    expect(stripVTControlCharacters(driver.state.transcriptContainer.render(120).join('\n'))).toContain(
      'model is not available',
    );
  });

  it.each(['replace', 'restore'])('settles a displaced migration on editor %s without saving', async (action) => {
    const setConfig = vi.fn();
    const driver = makeDriver(makeHarness(makeSession(), { setConfig }), makeStartupInput());
    installMigrationModels(driver);
    const host = driver as unknown as KimiTUI;
    const onDisplaced = vi.fn();
    const settled = vi.fn();
    const prompt = maybeShowModelMigrationPrompt(host, {}, onDisplaced).then(settled);
    const oldPicker = driver.state.editorContainer.children[0] as ChoicePickerComponent;
    const replacement = new ChoicePickerComponent({
      title: 'Another dialog', options: [], onSelect: vi.fn(), onCancel: vi.fn(),
    });

    if (action === 'replace') host.mountEditorReplacement(replacement);
    else host.restoreEditor();
    await flushMigrationCheck();
    expect(settled).toHaveBeenCalledOnce();
    await prompt;
    expect(onDisplaced).toHaveBeenCalledOnce();
    oldPicker.handleInput('\r');
    oldPicker.handleInput('\u001B');
    expect(driver.state.editorContainer.children[0]).toBe(action === 'replace' ? replacement : driver.state.editor);
    expect(setConfig).not.toHaveBeenCalled();
    expect(modelMigrationState.acknowledged).toEqual({});
    host.restoreEditor();
    expect(onDisplaced).toHaveBeenCalledOnce();
  });

  it.each(['approval', 'question'])('requeues a migration displaced by a background %s', async (modal) => {
    const session = makeSession();
    const setConfig = vi.fn();
    const driver = makeDriver(makeHarness(session, { setConfig }), makeStartupInput({}, {
      notifications: { enabled: false, condition: 'unfocused' },
    }));
    installMigrationModels(driver);
    const host = driver as unknown as {
      modelMigration: { request(): void };
      showApprovalPanel(data: ApprovalPanelData): void;
      hideApprovalPanel(): void;
      showQuestionDialog(data: QuestionPanelData): void;
      hideQuestionDialog(): void;
      setAppState(patch: Record<string, unknown>): void;
      restoreEditor(): void;
    };
    host.modelMigration.request();
    await flushMigrationCheck();
    const oldPicker = driver.state.editorContainer.children[0] as ChoicePickerComponent;
    expect(oldPicker).toBeInstanceOf(ChoicePickerComponent);

    if (modal === 'approval') {
      host.showApprovalPanel({
        id: 'approval-1', tool_call_id: 'tool-1', tool_name: 'WriteFile',
        action: 'Write file', description: '', display: [],
        choices: [{ label: 'Approve once', response: 'approved' }],
      });
    } else {
      host.showQuestionDialog({
        id: 'question-1', tool_call_id: 'tool-1',
        questions: [{ question: 'Choose a path', multi_select: false, options: [{ label: 'A' }] }],
      });
    }
    const panel = driver.state.editorContainer.children[0] as Component & Focusable;
    await flushMigrationCheck();
    expect(panel).not.toBe(oldPicker);
    expect(panel.focused).toBe(true);
    oldPicker.handleInput('\r');
    oldPicker.handleInput('\u001B');
    expect(driver.state.editorContainer.children[0]).toBe(panel);
    expect(panel.focused).toBe(true);
    expect(session.setModel).not.toHaveBeenCalled();
    expect(setConfig).not.toHaveBeenCalled();
    expect(modelMigrationState.acknowledged).toEqual({});

    host.setAppState({ streamingPhase: 'waiting' });
    if (modal === 'approval') host.hideApprovalPanel();
    else host.hideQuestionDialog();
    await flushMigrationCheck();
    expect(driver.state.editorReplacementMounted).toBe(false);
    host.setAppState({ streamingPhase: 'idle' });
    await flushMigrationCheck();
    const retried = driver.state.editorContainer.children[0] as ChoicePickerComponent;
    expect(retried).toBeInstanceOf(ChoicePickerComponent);
    expect(retried).not.toBe(oldPicker);
    retried.handleInput('\u001B');
    host.restoreEditor();
    await flushMigrationCheck();
    expect(driver.state.editorReplacementMounted).toBe(false);
    expect(modelMigrationState.acknowledged).toEqual({});
  });

  it('cancels a model migration without acknowledging it', async () => {
    const session = makeSession();
    const driver = makeDriver(makeHarness(session), makeStartupInput());
    await driver.setSession(session);
    installMigrationModels(driver);

    const prompt = maybeShowModelMigrationPrompt(driver as any, {});
    const picker = driver.state.editorContainer.children[0] as { handleInput(data: string): void };
    picker.handleInput('\u001B');
    await prompt;

    expect(session.setModel).not.toHaveBeenCalled();
    expect(driver.state.editorReplacementMounted).toBe(false);
    expect(modelMigrationState.acknowledged).toEqual({});
  });

  it('skips acknowledged migrations and targets outside the current provider', async () => {
    const driver = makeDriver(makeHarness(), makeStartupInput());
    installMigrationModels(driver);

    await maybeShowModelMigrationPrompt(driver as any, { 'acme/current': 'next' });
    expect(driver.state.editorReplacementMounted).toBe(false);

    driver.state.appState.availableModels = {
      'acme/current': driver.state.appState.availableModels['acme/current']!,
      'other/next': {
        provider: 'other',
        model: 'next',
        maxContextSize: 100,
      },
    };
    await maybeShowModelMigrationPrompt(driver as any, {});
    expect(driver.state.editorReplacementMounted).toBe(false);
  });

  it('skips a startup migration acknowledged in the state file', async () => {
    const driver = makeDriver(makeHarness(), makeStartupInput());
    installMigrationModels(driver);
    modelMigrationState.acknowledged = { 'acme/current': 'next' };
    const startup = driver as unknown as {
      backgroundRefreshPromise: Promise<void>;
      finishStartup(replay: boolean): Promise<void>;
    };
    startup.backgroundRefreshPromise = Promise.resolve();

    await startup.finishStartup(false);
    await flushMigrationCheck();

    expect(driver.state.editorReplacementMounted).toBe(false);
  });

  describe('when a refresh finds the default model dropped by its registry', () => {
    const retiredDefault = { from: 'acme/current', to: 'acme/next', from_display_name: 'Current' };

    async function refreshDroppingDefault(options: {
      readonly withSession: boolean;
      readonly model: string;
      readonly lazySessionThinking?: 'high';
    }) {
      const session = makeSession();
      const setConfig = vi.fn(async () => ({}));
      const harness = makeHarness(session, {
        setConfig,
        getConfig: vi.fn(async () => ({
          providers: { acme: { type: 'openai' } },
          models: { 'acme/next': { provider: 'acme', model: 'next', maxContextSize: 200 } },
          defaultModel: 'acme/next',
          thinking: { enabled: true, effort: 'medium' },
        })),
      });
      const driver = makeDriver(harness, makeStartupInput());
      if (options.withSession) await driver.setSession(session);
      installMigrationModels(driver);
      const remaining = { ...driver.state.appState.availableModels };
      delete remaining['acme/current'];
      driver.state.appState.model = options.model;
      driver.state.appState.thinkingEffort = options.lazySessionThinking ?? 'low';
      driver.state.appState.lazySessionThinking = options.lazySessionThinking;
      const showStatus = vi.spyOn(driver as any, 'showStatus');
      const startup = driver as unknown as {
        authFlow: { refreshProviderModels(): Promise<unknown> };
        refreshProviderModelsInBackground(): Promise<void>;
        modelMigration: { retry(): void };
      };
      vi.spyOn(startup.authFlow, 'refreshProviderModels').mockImplementation(async () => {
        driver.state.appState.availableModels = remaining;
        return { changed: [], unchanged: [], failed: [], retired_default: retiredDefault };
      });
      driver.state.activeDialog = 'session-picker';
      driver.state.editor.setText('draft');

      await startup.refreshProviderModelsInBackground();
      await flushMigrationCheck();
      expect(showStatus).not.toHaveBeenCalled();
      driver.state.activeDialog = null;
      startup.modelMigration.retry();
      await flushMigrationCheck();

      expect(showStatus).toHaveBeenCalledWith(
        'Current is no longer offered by its provider; the default model is now next.',
        'warning',
      );
      return { driver, session, setConfig };
    }

    it('warns once the session picker closes and leaves the live session to the engine', async () => {
      const { session, setConfig } = await refreshDroppingDefault({
        withSession: true,
        model: 'acme/current',
      });

      expect(session.setModel).not.toHaveBeenCalled();
      expect(session.setThinking).not.toHaveBeenCalled();
      expect(setConfig).not.toHaveBeenCalled();
    });

    it('moves a session-less selection onto the new default with the configured thinking', async () => {
      const { driver, setConfig } = await refreshDroppingDefault({
        withSession: false,
        model: 'acme/current',
      });

      expect(driver.state.appState).toMatchObject({
        model: 'acme/next',
        maxContextTokens: 200,
        thinkingEffort: 'medium',
        lazySessionThinking: undefined,
      });
      expect(setConfig).not.toHaveBeenCalled();
    });

    it('keeps a session-only effort picked before the first prompt', async () => {
      const { driver } = await refreshDroppingDefault({
        withSession: false,
        model: 'acme/current',
        lazySessionThinking: 'high',
      });

      expect(driver.state.appState).toMatchObject({
        model: 'acme/next',
        thinkingEffort: 'high',
        lazySessionThinking: 'high',
      });
    });

    it('leaves a session-less selection on another model alone', async () => {
      const { driver } = await refreshDroppingDefault({ withSession: false, model: 'acme/next' });

      expect(driver.state.appState).toMatchObject({
        model: 'acme/next',
        thinkingEffort: 'low',
        lazySessionThinking: undefined,
      });
    });
  });

  it('preserves fresh startup yolo and plan intent after OAuth login', async () => {
    const session = makeSession({
      getStatus: vi.fn(async () => ({
        model: 'k2',
        thinkingEffort: 'off',
        permission: 'yolo',
        planMode: true,
        contextTokens: 10,
        maxContextTokens: 100,
        contextUsage: 0.1,
      })),
    });
    const createSession = vi
      .fn()
      .mockRejectedValueOnce(loginRequiredError())
      .mockResolvedValueOnce(session);
    const harness = makeHarness(session, {
      getConfig: vi.fn(async () => ({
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

    vi.mocked(promptPlatformSelection).mockResolvedValue('kimi-code');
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
      getConfig: vi.fn(async () => ({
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
    expect(driver.state.appState.thinkingEffort).toBe('off');

    vi.mocked(promptPlatformSelection).mockResolvedValue('kimi-code');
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
        status: vi.fn(async () => ({
          providers: [{ providerName: 'managed:kimi-code', hasToken: true }],
        })),
        login: vi.fn(async () => {}),
        logout: vi.fn(),
        getManagedUsage: vi.fn(),
      },
    });
    const driver = makeDriver(harness, makeStartupInput());

    await expect(driver.init()).resolves.toBe(false);
    harness.track.mockClear();

    vi.mocked(promptPlatformSelection).mockResolvedValue('kimi-code');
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

  it('restores auth status after OAuth reissues a device code', async () => {
    const statuses: ProgramStatus[] = [];
    const rootStatus = () => statuses.findLast((status) => status.id === undefined);
    let statusDuringRenewal: ProgramStatus | undefined;
    const harness = makeHarness(makeSession(), {
      auth: {
        status: vi.fn(async () => ({ providers: [] })),
        login: vi.fn(async (
          _provider: string,
          options: {
            onDeviceCode: (auth: { verificationUriComplete: string; userCode: string }) => void;
          },
        ) => {
          options.onDeviceCode({
            verificationUriComplete: 'https://example.com/device',
            userCode: 'FIRST',
          });
          options.onDeviceCode({
            verificationUriComplete: 'https://example.com/device',
            userCode: 'SECOND',
          });
          statusDuringRenewal = rootStatus();
        }),
        logout: vi.fn(),
        getManagedUsage: vi.fn(),
      },
    });
    const driver = makeDriver(harness, makeStartupInput());
    await expect(driver.init()).resolves.toBe(false);
    vi.spyOn(driver.state.terminal, 'setProgramStatus').mockImplementation((status) => {
      statuses.push(status);
    });

    vi.mocked(promptPlatformSelection).mockResolvedValue('kimi-code');
    await handleLoginCommand(driver as any);

    expect(statusDuringRenewal).toMatchObject({ state: 'blocked', kind: 'auth' });
    expect(rootStatus()).toEqual({ state: 'idle', app: 'kimi-code' });
  });

  const PERSONAL_WORKSPACE: Extract<ManagedWorkspace, { kind: 'personal' }> = {
    kind: 'personal',
    key: 'personal',
    target: { kind: 'personal' },
    name: 'Alice',
    kindLabel: 'Personal workspace',
    current: false,
    disabled: false,
    switchable: true,
    roles: ['ROLE_OWNER'],
  };

  const ACME_BUSINESS_WORKSPACE: Extract<ManagedWorkspace, { kind: 'business' }> = {
    kind: 'business',
    key: 'business:biz-1',
    target: { kind: 'business', businessId: 'biz-1' },
    businessId: 'biz-1',
    name: 'Acme Studio',
    status: 'STATUS_ACTIVE',
    kindLabel: 'Business workspace',
    current: true,
    disabled: false,
    switchable: true,
    roles: ['ROLE_MEMBER'],
  };

  const ACME_BUSINESS_PROFILE: ManagedAccountProfile = {
    userId: 'user-1',
    nickname: 'Alice',
    userLevelName: 'Premium',
    workspaceName: 'Acme Studio',
    workspaces: [PERSONAL_WORKSPACE, ACME_BUSINESS_WORKSPACE],
    hasBusinessWorkspace: true,
    activeWorkspaceName: 'Acme Studio',
    statusWorkspaceLine: 'Alice · Acme Studio',
    planLabel: 'Premium',
  };

  function createDeferred<T>() {
    let resolve!: (value: T) => void;
    const promise = new Promise<T>((res) => {
      resolve = res;
    });
    return { promise, resolve };
  }

  async function setupOAuthLoginTest(options: {
    getAccountProfile: (providerName?: string) => Promise<ManagedAccountProfileResult>;
    initialLoggedIn?: boolean;
    userCode?: string;
    getConfig?: () => Promise<Record<string, unknown>>;
  }) {
    let loggedIn = options.initialLoggedIn ?? false;
    const harness = makeHarness(makeSession(), {
      ...(options.getConfig ? { getConfig: options.getConfig } : {}),
      auth: {
        status: vi.fn(async () => ({
          providers: loggedIn ? [{ providerName: 'managed:kimi-code', hasToken: true }] : [],
        })),
        login: vi.fn(async (
          _provider: string,
          loginOptions: {
            onDeviceCode: (auth: { verificationUriComplete: string; userCode: string }) => void;
          },
        ) => {
          loginOptions.onDeviceCode({
            verificationUriComplete: 'https://example.com/device',
            userCode: options.userCode ?? 'TEST-1234',
          });
          loggedIn = true;
        }),
        logout: vi.fn(),
        getManagedUsage: vi.fn(),
        getCachedAccessToken: vi.fn(async () => undefined),
        getAccountProfile: options.getAccountProfile,
      },
    });
    const driver = makeDriver(harness, makeStartupInput());
    await expect(driver.init()).resolves.toBe(false);
    const startOAuthLogin = () => {
      vi.mocked(promptPlatformSelection).mockResolvedValue('kimi-code');
      return handleLoginCommand(driver as unknown as Parameters<typeof handleLoginCommand>[0]);
    };
    const readTranscript = () =>
      stripVTControlCharacters(driver.state.transcriptContainer.render(160).join('\n'));
    return { driver, harness, startOAuthLogin, readTranscript };
  }

  async function runOAuthLoginWithProfile(
    getAccountProfile: (providerName?: string) => Promise<ManagedAccountProfileResult>,
    userCode?: string,
  ) {
    const { driver, harness, startOAuthLogin, readTranscript } = await setupOAuthLoginTest({
      getAccountProfile,
      userCode,
    });
    await startOAuthLogin();
    for (let i = 0; i < 4; i++) await Promise.resolve();
    return { driver, harness, transcript: readTranscript() };
  }

  it('shows the active business workspace and /workspace hint after OAuth login without fetching profile twice', async () => {
    const getAccountProfile = vi.fn(
      async (): Promise<ManagedAccountProfileResult> => ({
        kind: 'ok',
        profile: ACME_BUSINESS_PROFILE,
      }),
    );
    const { driver, transcript } = await runOAuthLoginWithProfile(getAccountProfile, 'ACME-1234');

    expect(transcript).toContain('✓ Logged in to Acme Studio. Run /workspace to switch.');
    expect(driver.state.appState.managedWorkspace).toEqual({
      hasBusinessWorkspace: true,
      workspaceName: 'Acme Studio',
      statusWorkspaceLine: 'Alice · Acme Studio',
      planLabel: 'Premium',
    });
    expect(getAccountProfile).toHaveBeenCalledTimes(1);
    expect(getAccountProfile).toHaveBeenCalledWith('managed:kimi-code');
  });

  it('shows Personal workspace and /workspace hint when a multi-workspace user logs into personal workspace', async () => {
    const getAccountProfile = vi.fn(
      async (): Promise<ManagedAccountProfileResult> => ({
        kind: 'ok',
        profile: {
          userId: 'user-1',
          nickname: 'Alice',
          userLevelName: 'Pro',
          workspaces: [
            { ...PERSONAL_WORKSPACE, current: true },
            { ...ACME_BUSINESS_WORKSPACE, current: false },
          ],
          hasBusinessWorkspace: true,
          activeWorkspaceName: 'Personal workspace',
          statusWorkspaceLine: 'Alice · Personal workspace',
          planLabel: 'Pro',
        },
      }),
    );
    const { transcript } = await runOAuthLoginWithProfile(getAccountProfile, 'PERS-1234');

    expect(transcript).toContain('✓ Logged in to Personal workspace. Run /workspace to switch.');
    expect(getAccountProfile).toHaveBeenCalledTimes(1);
  });

  it('omits the /workspace switch hint for single-business-workspace accounts', async () => {
    const getAccountProfile = vi.fn(
      async (): Promise<ManagedAccountProfileResult> => ({
        kind: 'ok',
        profile: {
          ...ACME_BUSINESS_PROFILE,
          workspaces: [ACME_BUSINESS_WORKSPACE],
        },
      }),
    );
    const { driver, transcript } = await runOAuthLoginWithProfile(getAccountProfile, 'BIZ1-1234');

    expect(transcript).toContain('✓ Logged in to Acme Studio.');
    expect(transcript).not.toContain('Run /workspace to switch.');
    expect(driver.state.appState.managedWorkspace).toEqual({
      hasBusinessWorkspace: true,
      workspaceName: 'Acme Studio',
      statusWorkspaceLine: 'Alice · Acme Studio',
      planLabel: 'Premium',
    });
    expect(getAccountProfile).toHaveBeenCalledTimes(1);
  });

  it('keeps the plain Logged in label for single-workspace personal accounts', async () => {
    const getAccountProfile = vi.fn(
      async (): Promise<ManagedAccountProfileResult> => ({
        kind: 'ok',
        profile: {
          userId: 'user-2',
          nickname: 'Bob',
          userLevelName: 'Pro',
          workspaces: [],
          hasBusinessWorkspace: false,
          activeWorkspaceName: 'Personal workspace',
        },
      }),
    );
    const { driver, transcript } = await runOAuthLoginWithProfile(getAccountProfile, 'SOLO-1234');

    expect(transcript).toContain('✓ Logged in.');
    expect(transcript).not.toContain('Run /workspace to switch.');
    expect(driver.state.appState.managedWorkspace).toEqual({
      hasBusinessWorkspace: false,
    });
    expect(getAccountProfile).toHaveBeenCalledTimes(1);
  });

  it.each([
    {
      name: 'error result',
      setup: () =>
        vi.fn(
          async (): Promise<ManagedAccountProfileResult> => ({
            kind: 'error',
            status: 502,
            message: 'Upstream unavailable',
          }),
        ),
    },
    {
      name: 'thrown exception',
      setup: () =>
        vi.fn(async (): Promise<ManagedAccountProfileResult> => {
          throw new Error('network down');
        }),
    },
  ])(
    'completes OAuth login with the fallback label when getAccountProfile returns $name',
    async ({ setup }) => {
      const { harness, transcript } = await runOAuthLoginWithProfile(setup(), 'FALL-1234');

      expect(transcript).toContain('✓ Logged in.');
      expect(transcript).not.toContain('Run /workspace to switch.');
      expect(harness.track).toHaveBeenCalledWith('login', {
        provider: 'managed:kimi-code',
        method: 'oauth',
        already_logged_in: false,
      });
    },
  );

  it('ignores a pre-login membership-revoked refresh that settles while /login fetches the new profile', async () => {
    const staleProfile = createDeferred<ManagedAccountProfileResult>();
    const loginProfile = createDeferred<ManagedAccountProfileResult>();
    const getAccountProfile = vi
      .fn<(providerName?: string) => Promise<ManagedAccountProfileResult>>()
      .mockReturnValueOnce(staleProfile.promise)
      .mockReturnValueOnce(loginProfile.promise);
    const { driver, startOAuthLogin, readTranscript } = await setupOAuthLoginTest({
      getAccountProfile,
      initialLoggedIn: true,
      userCode: 'RACE-1234',
      getConfig: vi.fn(async () => ({
        models: {
          k2: { model: 'moonshot-v1', provider: 'managed:kimi-code', maxContextSize: 100 },
        },
      })),
    });
    const statuses: ProgramStatus[] = [];
    const rootStatus = () => statuses.findLast((status) => status.id === undefined);
    vi.spyOn(driver.state.terminal, 'setProgramStatus').mockImplementation((status) => {
      statuses.push(status);
    });

    const staleRefresh = (
      driver as unknown as { authFlow: { refreshManagedWorkspaceInBackground(): Promise<void> } }
    ).authFlow.refreshManagedWorkspaceInBackground();
    await vi.waitFor(() => {
      expect(getAccountProfile).toHaveBeenCalledTimes(1);
    });

    const loginPromise = startOAuthLogin();
    await vi.waitFor(() => {
      expect(getAccountProfile).toHaveBeenCalledTimes(2);
    });

    staleProfile.resolve({
      kind: 'error',
      status: 403,
      errorCode: 'REASON_BUSINESS_MEMBER_REMOVED',
      message: 'Member removed from workspace',
    });
    await staleRefresh;

    loginProfile.resolve({
      kind: 'ok',
      profile: ACME_BUSINESS_PROFILE,
    });
    await loginPromise;
    for (let i = 0; i < 4; i++) await Promise.resolve();

    expect(driver.state.appState.managedWorkspace).toEqual({
      hasBusinessWorkspace: true,
      workspaceName: 'Acme Studio',
      statusWorkspaceLine: 'Alice · Acme Studio',
      planLabel: 'Premium',
    });
    expect(rootStatus()).toEqual({ state: 'idle', app: 'kimi-code' });
    expect(readTranscript()).toContain('✓ Logged in to Acme Studio. Run /workspace to switch.');
    expect(getAccountProfile).toHaveBeenCalledTimes(2);
  });

  it('refreshes workspace after login when workspace generation advances while /login awaits getAccountProfile', async () => {
    const loginProfile = createDeferred<ManagedAccountProfileResult>();
    const getAccountProfile = vi
      .fn<(providerName?: string) => Promise<ManagedAccountProfileResult>>()
      .mockReturnValueOnce(loginProfile.promise)
      .mockResolvedValueOnce({
        kind: 'ok',
        profile: ACME_BUSINESS_PROFILE,
      });
    const { driver, startOAuthLogin, readTranscript } = await setupOAuthLoginTest({
      getAccountProfile,
      userCode: 'GEN-1234',
    });

    const loginPromise = startOAuthLogin();
    await vi.waitFor(() => {
      expect(getAccountProfile).toHaveBeenCalledTimes(1);
    });

    (
      driver as unknown as { authFlow: { clearManagedWorkspace(): void } }
    ).authFlow.clearManagedWorkspace();

    loginProfile.resolve({
      kind: 'ok',
      profile: {
        userId: 'user-0',
        nickname: 'Old User',
        userLevelName: 'Pro',
        workspaceName: 'Stale Studio',
        workspaces: [],
        hasBusinessWorkspace: true,
        activeWorkspaceName: 'Stale Studio',
        statusWorkspaceLine: 'Old User · Stale Studio',
        planLabel: 'Pro',
      },
    });
    await loginPromise;

    await vi.waitFor(() => {
      expect(getAccountProfile).toHaveBeenCalledTimes(2);
      expect(driver.state.appState.managedWorkspace).toEqual({
        hasBusinessWorkspace: true,
        workspaceName: 'Acme Studio',
        statusWorkspaceLine: 'Alice · Acme Studio',
        planLabel: 'Premium',
      });
    });
    const transcript = readTranscript();
    expect(transcript).toContain('✓ Logged in.');
    expect(transcript).not.toContain('Stale Studio');
  });

  it('logs login failures with session context', async () => {
    const warn = vi.spyOn(log, 'warn').mockImplementation(() => {});
    const session = makeSession();
    const loginError = new Error('Failed to list Kimi Code models (HTTP 402).');
    const harness = makeHarness(session, {
      auth: {
        status: vi.fn(async () => ({ providers: [] })),
        login: vi.fn(async () => {
          throw loginError;
        }),
        logout: vi.fn(),
        getManagedUsage: vi.fn(),
      },
    });
    const driver = makeDriver(harness, makeStartupInput());

    try {
      await expect(driver.init()).resolves.toBe(false);
      await driver.setSession(session);
      await driver.syncRuntimeState(session);

      vi.mocked(promptPlatformSelection).mockResolvedValue('kimi-code');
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

  it('tracks logout while preserving the active session model', async () => {
    let loggedOut = false;
    const session = makeSession();
    const logout = vi.fn(async () => {
      loggedOut = true;
    });
    const harness = makeHarness(session, {
      getConfig: vi.fn(async () =>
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
            },
      ),
      auth: {
        status: vi.fn(async () => ({
          providers: [{ providerName: 'managed:kimi-code', hasToken: true }],
        })),
        login: vi.fn(async () => {}),
        logout,
        getManagedUsage: vi.fn(),
      },
    });
    const driver = makeDriver(harness, makeStartupInput());

    await expect(driver.init()).resolves.toBe(false);
    await driver.setSession(session);
    await driver.syncRuntimeState(session);
    harness.track.mockClear();

    vi.mocked(promptLogoutProviderSelection).mockResolvedValue('managed:kimi-code');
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
  });

  it('clears the config-derived model when logging out without an active session', async () => {
    let loggedOut = false;
    const logout = vi.fn(async () => {
      loggedOut = true;
    });
    const harness = makeHarness(makeSession(), {
      getConfig: vi.fn(async () =>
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
        status: vi.fn(async () => ({
          providers: [{ providerName: 'managed:kimi-code', hasToken: true }],
        })),
        login: vi.fn(async () => {}),
        logout,
        getManagedUsage: vi.fn(),
      },
    });
    const driver = makeDriver(harness, { ...makeStartupInput() });

    await expect(driver.init()).resolves.toBe(false);
    expect(driver.state.appState.model).toBe('k2');

    vi.mocked(promptLogoutProviderSelection).mockResolvedValue('managed:kimi-code');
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
    const removeProvider = vi.fn(async () => {});
    const harness = makeHarness(session, {
      getConfig: vi.fn(async () => ({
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
        status: vi.fn(async () => ({
          providers: [{ providerName: 'managed:kimi-code', hasToken: true }],
        })),
        login: vi.fn(async () => {}),
        logout: vi.fn(),
        getManagedUsage: vi.fn(),
      },
    });
    const driver = makeDriver(harness, makeStartupInput());

    await expect(driver.init()).resolves.toBe(false);
    await driver.setSession(session);
    await driver.syncRuntimeState(session);
    harness.track.mockClear();

    vi.mocked(promptLogoutProviderSelection).mockResolvedValue('openai');
    await handleLogoutCommand(driver as any);

    expect(removeProvider).toHaveBeenCalledWith('openai');
    expect(harness.auth.logout).not.toHaveBeenCalled();
    expect(session.close).not.toHaveBeenCalled();
    expect(driver.state.appState).toMatchObject({
      sessionId: 'ses-1',
      model: 'k2',
    });
    expect(harness.track).toHaveBeenCalledWith('logout', { provider: 'openai', trigger: 'user' });
  });

  it('clears managed workspace state when logging out managed OAuth while another provider is active', async () => {
    const session = makeSession({ model: 'gpt4' });
    session.getStatus = vi.fn(async () => ({
      model: 'gpt4',
      thinkingEffort: 'off',
      permission: 'manual',
      planMode: false,
      contextTokens: 10,
      maxContextTokens: 100,
      contextUsage: 0.1,
    }));
    const harness = makeHarness(session, {
      getConfig: vi.fn(async () => ({
        models: {
          gpt4: { provider: 'openai', model: 'gpt-4o', maxContextSize: 100 },
          k2: { provider: 'managed:kimi-code', model: 'moonshot-v1', maxContextSize: 100 },
        },
        providers: {
          'managed:kimi-code': { type: 'kimi' },
          openai: { type: 'openai', baseUrl: 'https://api.example.com/v1' },
        },
      })),
      auth: {
        status: vi.fn(async () => ({
          providers: [{ providerName: 'managed:kimi-code', hasToken: true }],
        })),
        login: vi.fn(async () => {}),
        logout: vi.fn(async () => {}),
        getManagedUsage: vi.fn(),
      },
    });
    const driver = makeDriver(harness, makeStartupInput());

    await expect(driver.init()).resolves.toBe(false);
    await driver.setSession(session);
    await driver.syncRuntimeState(session);
    (driver as any).authFlow.applyAccountProfile({
      userId: 'u1',
      nickname: 'Alice',
      userLevelName: 'Premium',
      workspaceName: 'Acme Corp',
      workspaces: [],
      hasBusinessWorkspace: true,
      activeWorkspaceName: 'Acme Corp',
      statusWorkspaceLine: 'Alice · Acme Corp',
    });

    vi.mocked(promptLogoutProviderSelection).mockResolvedValue('managed:kimi-code');
    await handleLogoutCommand(driver as any);

    expect(driver.state.appState.managedWorkspace).toBeNull();
    expect((driver as any).authFlow.lastBusinessWorkspaceName()).toBeUndefined();
  });

  it('can log out a stale managed entry even after the OAuth token is gone', async () => {
    const session = makeSession();
    const harness = makeHarness(session, {
      getConfig: vi.fn(async () => ({
        models: {
          k2: { provider: 'managed:kimi-code', model: 'moonshot-v1', maxContextSize: 100 },
        },
        providers: { 'managed:kimi-code': { type: 'kimi' } },
      })),
      auth: {
        status: vi.fn(async () => ({
          providers: [{ providerName: 'managed:kimi-code', hasToken: false }],
        })),
        login: vi.fn(async () => {}),
        logout: vi.fn(),
        getManagedUsage: vi.fn(),
      },
    });
    const driver = makeDriver(harness, makeStartupInput());

    await expect(driver.init()).resolves.toBe(false);

    vi.mocked(promptLogoutProviderSelection).mockResolvedValue('managed:kimi-code');
    await handleLogoutCommand(driver as any);

    expect(harness.auth.logout).toHaveBeenCalledWith('managed:kimi-code');
  });

  it('starts TUI without replaying when --continue needs OAuth login', async () => {
    const harness = makeHarness(makeSession(), {
      listSessions: vi.fn(async () => [{ id: 'ses-latest' }]),
      resumeSession: vi.fn(async () => {
        throw loginRequiredError();
      }),
    });
    const driver = makeDriver(harness, makeStartupInput({ continue: true }));

    await expect(driver.init()).resolves.toBe(false);

    expect(harness.resumeSession).toHaveBeenCalledWith({
      id: 'ses-latest',
      replayTurnLimit: REPLAY_FETCH_TURN_LIMIT,
    });
    expect(harness.createSession).not.toHaveBeenCalled();
    expect(driver.state.startupState).toBe('ready');
    expect(driver.state.appState.sessionId).toBe('');
  });

  it('starts TUI without replaying when an explicit resume needs OAuth login', async () => {
    const harness = makeHarness(makeSession(), {
      listSessions: vi.fn(async () => [{ id: 'ses-target', workDir: '/tmp/proj-a' }]),
      resumeSession: vi.fn(async () => {
        throw loginRequiredError();
      }),
    });
    const driver = makeDriver(harness, makeStartupInput({ session: 'ses-target' }));

    await expect(driver.init()).resolves.toBe(false);

    expect(harness.resumeSession).toHaveBeenCalledWith({
      id: 'ses-target',
      replayTurnLimit: REPLAY_FETCH_TURN_LIMIT,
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
    vi.spyOn(driver.state.ui, 'start').mockImplementation(() => {});
    vi.spyOn(driver.state.ui, 'stop').mockImplementation(() => {});
    vi.spyOn(driver.state.terminal, 'write').mockImplementation(() => {});
    vi.spyOn(driver, 'runMigrationScreen').mockResolvedValue({ decision: 'later' });
    const onExit = vi.fn(async () => {});
    driver.onExit = onExit;

    await driver.start();

    expect(driver.terminalFocusTrackingDispose).toBeUndefined();
    expect(onExit).toHaveBeenCalledWith(0);
  });

  it('removes the startup progress row once ready and keeps the failure row', async () => {
    const startDriver = (initMainTui: () => Promise<boolean>): MigrateExitDriver => {
      const driver = makeDriver(makeHarness(), makeStartupInput()) as unknown as MigrateExitDriver;
      vi.spyOn(driver.state.ui, 'start').mockImplementation(() => {});
      vi.spyOn(driver.state.ui, 'stop').mockImplementation(() => {});
      vi.spyOn(driver.state.terminal, 'write').mockImplementation(() => {});
      vi.spyOn(driver, 'initMainTui').mockImplementation(initMainTui);
      vi.spyOn(driver as unknown as { finishStartup(): Promise<void> }, 'finishStartup').mockResolvedValue();
      return driver;
    };
    const transcriptText = (driver: MigrateExitDriver): string =>
      driver.state.transcriptContainer.children.flatMap((child) => child.render(80)).join('\n');

    const ready = startDriver(async () => false);
    await ready.start();
    expect(ready.state.transcriptContainer.children.some((child) => child instanceof MoonLoader)).toBe(false);
    expect(transcriptText(ready)).not.toContain('Ready.');

    const failed = startDriver(async () => {
      throw new Error('startup boom');
    });
    await expect(failed.start()).rejects.toThrow('startup boom');
    expect(transcriptText(failed)).toContain('Startup failed.');
  });

  it('disposes terminal tracking when post-migration startup fails', async () => {
    const harness = makeHarness();
    const driver = makeDriver(harness, {
      ...makeStartupInput(),
      migrationPlan: MIGRATION_PLAN,
      migrateOnly: false,
    }) as unknown as MigrateExitDriver;
    vi.spyOn(driver.state.ui, 'start').mockImplementation(() => {});
    vi.spyOn(driver.state.ui, 'stop').mockImplementation(() => {});
    vi.spyOn(driver.state.terminal, 'write').mockImplementation(() => {});
    vi.spyOn(driver, 'runMigrationScreen').mockResolvedValue({ decision: 'later' });
    vi.spyOn(driver, 'initMainTui').mockRejectedValue(new Error('resume boom'));

    await expect(driver.start()).rejects.toThrow('resume boom');

    expect(driver.terminalFocusTrackingDispose).toBeUndefined();
  });

  it('checks workspace trust before entering the migration screen', async () => {
    const getWorkspaceTrustInfo = vi.fn(async () => ({
      trusted: true,
      projectRoot: '/tmp/proj-a',
      gatedMcpServers: [],
      gatedAdditionalDirs: [], additionalDirSources: [], warnings: [],
      instructionSources: { agentsMdPaths: [], skills: [], agentProfiles: [], paths: [] },
      }));
    const harness = makeHarness(makeSession(), { getWorkspaceTrustInfo });
    const driver = makeDriver(harness, {
      ...makeStartupInput({ environment: 'fake-box', environmentCwd: '/remote/work' }),
      migrationPlan: MIGRATION_PLAN,
      migrateOnly: true,
    }) as unknown as MigrateExitDriver;
    vi.spyOn(driver.state.ui, 'start').mockImplementation(() => {});
    vi.spyOn(driver.state.ui, 'stop').mockImplementation(() => {});
    vi.spyOn(driver.state.terminal, 'write').mockImplementation(() => {});
    const migrationSpy = vi
      .spyOn(driver, 'runMigrationScreen')
      .mockResolvedValue({ decision: 'later' });
    const onExit = vi.fn(async () => {});
    driver.onExit = onExit;

    await driver.start();

    expect(getWorkspaceTrustInfo).toHaveBeenCalledWith('/tmp/proj-a', {
      additionalDirs: [],
      environmentId: 'fake-box',
      environmentCwd: '/remote/work',
    });
    expect(getWorkspaceTrustInfo.mock.invocationCallOrder[0]!).toBeLessThan(
      migrationSpy.mock.invocationCallOrder[0]!,
    );
    expect(onExit).toHaveBeenCalledWith(0);
  });

  it('prompts for workspace trust before migrating an untrusted workspace', async () => {
    const getWorkspaceTrustInfo = vi.fn(async () => ({
      trusted: false,
      projectRoot: '/tmp/proj-a',
      gatedMcpServers: [],
      gatedAdditionalDirs: [], additionalDirSources: [], warnings: [],
      instructionSources: { agentsMdPaths: [], skills: [], agentProfiles: [], paths: [] },
      }));
    const trustWorkspace = vi.fn(async () => {});
    const harness = makeHarness(makeSession(), { getWorkspaceTrustInfo, trustWorkspace });
    const driver = makeDriver(harness, {
      ...makeStartupInput(),
      migrationPlan: MIGRATION_PLAN,
      migrateOnly: true,
    }) as unknown as MigrateExitDriver & {
      mountEditorReplacement(panel: { handleInput(data: string): void }): void;
    };
    vi.spyOn(driver.state.ui, 'start').mockImplementation(() => {});
    vi.spyOn(driver.state.ui, 'stop').mockImplementation(() => {});
    vi.spyOn(driver.state.terminal, 'write').mockImplementation(() => {});
    const migrationSpy = vi
      .spyOn(driver, 'runMigrationScreen')
      .mockResolvedValue({ decision: 'later' });
    const mountSpy = vi.spyOn(driver, 'mountEditorReplacement');
    const onExit = vi.fn(async () => {});
    driver.onExit = onExit;

    const startPromise = driver.start();
    await vi.waitFor(() => {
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

  it.each([null, MIGRATION_PLAN])('ends startup when the user declines to trust the workspace and exiting returns, as on Windows', async (migrationPlan) => {
    const getWorkspaceTrustInfo = vi.fn(async () => ({
      trusted: false,
      projectRoot: '/tmp/proj-a',
      gatedMcpServers: [],
      gatedAdditionalDirs: [], additionalDirSources: [], warnings: [],
      instructionSources: { agentsMdPaths: [], skills: [], agentProfiles: [], paths: [] },
    }));
    const harness = makeHarness(makeSession(), { getWorkspaceTrustInfo });
    const driver = makeDriver(harness, { ...makeStartupInput(), migrationPlan }) as unknown as MigrateExitDriver & {
      mountEditorReplacement(panel: { handleInput(data: string): void }): void;
      initMainTui(): Promise<boolean>;
    };
    vi.spyOn(driver.state.ui, 'start').mockImplementation(() => {});
    vi.spyOn(driver.state.ui, 'stop').mockImplementation(() => {});
    vi.spyOn(driver.state.terminal, 'write').mockImplementation(() => {});
    const migration = vi.spyOn(driver, 'runMigrationScreen').mockResolvedValue({ decision: 'later' });
    const initMainTui = vi.spyOn(driver, 'initMainTui').mockRejectedValue(new Error('InstantiationService has been disposed'));
    const mountSpy = vi.spyOn(driver, 'mountEditorReplacement');
    const onExit = vi.fn(async () => {});
    driver.onExit = onExit;

    const started = driver.start();
    await vi.waitFor(() => {
      expect(mountSpy).toHaveBeenCalled();
    });
    mountSpy.mock.calls[0]![0].handleInput('\u001B');
    await started;

    expect(onExit).toHaveBeenCalledTimes(1);
    expect(migration).not.toHaveBeenCalled();
    expect(initMainTui).not.toHaveBeenCalled();
  });

  it('prompts for workspace trust when trust info cannot be read', async () => {
    const getWorkspaceTrustInfo = vi.fn(async () => ({
      trusted: false,
      projectRoot: '/tmp/app',
      gatedMcpServers: [],
      gatedAdditionalDirs: [], additionalDirSources: [], warnings: ['Could not inspect project settings.'],
      instructionSources: { agentsMdPaths: [], skills: [], agentProfiles: [], paths: [] },
    }));
    const trustWorkspace = vi.fn(async () => {});
    const harness = makeHarness(makeSession(), { getWorkspaceTrustInfo, trustWorkspace });
    const driver = makeDriver(harness, {
      ...makeStartupInput(),
      migrationPlan: MIGRATION_PLAN,
      migrateOnly: true,
    }) as unknown as MigrateExitDriver & {
      mountEditorReplacement(panel: { handleInput(data: string): void; render(width: number): string[] }): void;
    };
    vi.spyOn(driver.state.ui, 'start').mockImplementation(() => {});
    vi.spyOn(driver.state.ui, 'stop').mockImplementation(() => {});
    vi.spyOn(driver.state.terminal, 'write').mockImplementation(() => {});
    vi.spyOn(driver, 'runMigrationScreen').mockResolvedValue({ decision: 'later' });
    const mountSpy = vi.spyOn(driver, 'mountEditorReplacement');
    const onExit = vi.fn(async () => {});
    driver.onExit = onExit;

    const startPromise = driver.start();
    await vi.waitFor(() => {
      expect(mountSpy).toHaveBeenCalled();
    });
    const text = mountSpy.mock.calls[0]![0].render(80).join('\n').replaceAll(/\u001B\[[0-9;]*m/g, '');
    mountSpy.mock.calls[0]![0].handleInput('\u001B[A');
    mountSpy.mock.calls[0]![0].handleInput('\r');
    await startPromise;

    expect(text).toContain('Trust this project?');
    expect(text).toContain('/tmp/app');
    expect(text).not.toContain('/tmp/proj-a');
    expect(text).toContain('Could not inspect project settings.');
    expect(trustWorkspace).toHaveBeenCalledWith('/tmp/proj-a');
    expect(onExit).toHaveBeenCalledWith(0);
  });

  describe('keys pressed before the interface has loaded', () => {
    const EARLY_KEYS = ['y', 'n', ' ', '1', '2', '\r', '\n', '\t', '\u001B', '\u001B[A', '\u001B[B', '\u0003', '\u0004'];

    function earlyStartup(overrides: Record<string, unknown>, input: Partial<KimiTUIStartupInput> = {}) {
      const stdio = useFakeStdio();
      const early = new EarlyInput({ detectTheme: false, disablePasteBurst: false });
      setEarlyInput(early);
      onTestFinished(() => {
        early.withdraw();
        setEarlyInput(undefined);
      });
      const harness = makeHarness(makeSession(), overrides);
      const driver = makeDriver(harness, { ...makeStartupInput({}, { tuiMode: 'fullscreen' }), ...input }) as unknown as MigrateExitDriver & {
        mountEditorReplacement(panel: Component): void;
        sendNormalUserInput(text: string): Promise<void>;
        sendInlineSkillUserInput(text: string): Promise<void>;
      };
      expect(driver.state.terminal).toBe(early.terminal);
      driver.onExit = vi.fn(async () => {});
      return { stdio, driver, mountSpy: vi.spyOn(driver, 'mountEditorReplacement') };
    }

    const untrusted = async () => ({
      trusted: false,
      projectRoot: '/tmp/proj-a',
      gatedMcpServers: [],
      gatedAdditionalDirs: [], additionalDirSources: [], warnings: [],
      instructionSources: { agentsMdPaths: [], skills: [], agentProfiles: [], paths: [] },
    });

    function useFakeWaits() {
      vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'setImmediate', 'clearImmediate'] });
      onTestFinished(() => {
        vi.useRealTimers();
      });
    }

    it.each(EARLY_KEYS)('do not answer the workspace trust prompt with %j, and the prompt works after a pause', async (key) => {
      const trustWorkspace = vi.fn(async () => {});
      const { stdio, driver, mountSpy } = earlyStartup({ getWorkspaceTrustInfo: vi.fn(untrusted), trustWorkspace });
      stdio.type(`${key}a`);
      const started = driver.start();
      stdio.type(key);
      await vi.waitFor(() => {
        expect(mountSpy).toHaveBeenCalled();
      });
      const answer = vi.spyOn(mountSpy.mock.calls[0]![0], 'handleInput');
      useFakeWaits();
      stdio.type(key);
      vi.advanceTimersByTime(QUIET_MS - 1);
      stdio.type(key);
      expect(answer).not.toHaveBeenCalled();
      expect(trustWorkspace).not.toHaveBeenCalled();
      expect(driver.onExit).not.toHaveBeenCalled();

      vi.advanceTimersByTime(QUIET_MS * 2);
      vi.useRealTimers();
      stdio.type('\u001B[A');
      stdio.type('\r');
      await started;
      expect(trustWorkspace).toHaveBeenCalledWith('/tmp/proj-a');
    });

    it.each(EARLY_KEYS)('do not answer the migration screen with %j', async (key) => {
      const { stdio, driver, mountSpy } = earlyStartup({}, { migrationPlan: MIGRATION_PLAN });
      stdio.type(`${key}a`);
      const started = driver.start();
      stdio.type(key);
      await vi.waitFor(() => {
        expect(mountSpy).toHaveBeenCalled();
      });
      const answer = vi.spyOn(mountSpy.mock.calls[0]![0], 'handleInput');
      useFakeWaits();
      stdio.type(key);
      vi.advanceTimersByTime(QUIET_MS - 1);
      stdio.type(key);
      expect(answer).not.toHaveBeenCalled();

      vi.advanceTimersByTime(QUIET_MS * 2);
      vi.useRealTimers();
      stdio.type('\u001B[B');
      expect(answer).toHaveBeenCalledWith('\u001B[B');
      stdio.type('\r');
      await started;
    });

    it('draws no bare input box and puts pre-typed text in the first formal frame', async () => {
      const { stdio, driver } = earlyStartup({});
      stdio.type('hello first frame');
      const started = driver.start();
      const outAtStart = stdio.output();
      expect(outAtStart).not.toContain('hello first frame');
      expect(outAtStart).not.toContain('\u001B[?1049h');
      expect(outAtStart).not.toMatch(/[╭╰]/u);

      const bursts: string[] = [];
      const renderNow = driver.state.ui.renderNow.bind(driver.state.ui);
      vi.spyOn(driver.state.ui, 'renderNow').mockImplementation((force?: boolean) => {
        const mark = stdio.output().length;
        renderNow(force);
        bursts.push(stripVTControlCharacters(stdio.output().slice(mark)));
      });
      await started;
      const painted = bursts.filter((burst) => burst.trim().length > 0);
      expect(painted.length).toBeGreaterThan(0);
      expect(painted[0]).toContain('hello first frame');
      expect(painted[0]).toContain('Welcome to Kimi Code');
      expect(driver.state.editor.getText()).toBe('hello first frame');
      const out = stdio.output();
      const altIndex = out.indexOf('\u001B[?1049h');
      expect(altIndex).toBeGreaterThan(-1);
      expect(out.slice(0, altIndex)).not.toContain('hello first frame');
    });

    it('are sent or typed as pressed when nothing asks a question', async () => {
      const { stdio, driver } = earlyStartup({});
      const send = vi.spyOn(driver, 'sendNormalUserInput').mockResolvedValue();
      stdio.type('first');
      stdio.type('\r');
      stdio.type('second');
      const started = driver.start();
      stdio.type('!');
      await started;
      await vi.waitFor(() => {
        expect(send.mock.calls.map(([text]) => text)).toEqual(['first']);
      });
      expect(driver.state.editor.getText()).toBe('second!');
    });

    it('run a skill command whose list is still loading', async () => {
      const skills = Promise.withResolvers<unknown[]>();
      const { stdio, driver } = earlyStartup({ listWorkspaceSkills: vi.fn(() => skills.promise) });
      const send = vi.spyOn(driver, 'sendNormalUserInput').mockResolvedValue();
      const runSkill = vi.spyOn(driver, 'sendInlineSkillUserInput').mockResolvedValue();
      vi.useFakeTimers({ toFake: ['Date'] });
      try {
        stdio.type('/skill:x');
        vi.advanceTimersByTime(150);
        stdio.type('\r');
      } finally {
        vi.useRealTimers();
      }
      await driver.start();
      stdio.type('later');
      expect(driver.state.editor.getText()).toBe('');
      skills.resolve([{ name: 'x', description: 'Test skill', path: '/skills/x/SKILL.md', source: 'user', type: 'prompt' }]);
      await vi.waitFor(() => {
        expect(driver.state.editor.getText()).toBe('later');
      });
      await vi.waitFor(() => {
        expect(runSkill).toHaveBeenCalledOnce();
      });
      expect(send).not.toHaveBeenCalled();
    });

    it.each(['/help', '/find'])('are not sent behind what %s opened', async (command) => {
      const { stdio, driver } = earlyStartup({});
      const send = vi.spyOn(driver, 'sendNormalUserInput').mockResolvedValue();
      const replay = vi.spyOn(driver as unknown as { replayEarlyKeys(): Promise<void> }, 'replayEarlyKeys');
      vi.useFakeTimers({ toFake: ['Date'] });
      try {
        stdio.type(command);
        vi.advanceTimersByTime(150);
        stdio.type('\r');
        vi.advanceTimersByTime(150);
        stdio.type('text');
        vi.advanceTimersByTime(150);
        stdio.type('\r');
      } finally {
        vi.useRealTimers();
      }
      useFakeWaits();
      await driver.start();
      expect(replay).toHaveBeenCalledOnce();
      await replay.mock.results[0]!.value;
      expect(send).not.toHaveBeenCalled();
      expect(driver.state.editor.getText()).toBe('');
      const focused = driver.state.ui.getFocusedComponent();
      expect(focused).not.toBeNull();
      expect(focused).not.toBe(driver.state.editor);
      expect(driver.state.ui.hasOverlay()).toBe(command === '/find');
      expect(driver.state.activeDialog).toBe(command === '/help' ? 'help' : null);
      await vi.advanceTimersByTimeAsync(QUIET_MS * 2);
      expect(send).not.toHaveBeenCalled();
      expect(driver.state.editor.getText()).toBe('text');
    });

    it('shut the interface down normally when Ctrl-C is pressed twice while it starts', async () => {
      const checked = Promise.withResolvers<{ trusted: boolean }>();
      const { stdio, driver, mountSpy } = earlyStartup({ getWorkspaceTrustInfo: vi.fn(() => checked.promise) });
      const exit = vi.spyOn(process, 'exit').mockImplementation((() => {}) as unknown as typeof process.exit);
      onTestFinished(() => {
        exit.mockRestore();
      });
      const started = driver.start();
      stdio.type('\u0003');
      stdio.type('\u0003');
      await vi.waitFor(() => {
        expect(driver.onExit).toHaveBeenCalledOnce();
      });
      expect(exit).not.toHaveBeenCalled();
      expect(stdio.isRaw()).toBe(false);
      checked.resolve({ trusted: false });
      await started;
      expect(mountSpy).not.toHaveBeenCalled();
      expect(stdio.isRaw()).toBe(false);
    });

    it('remember that the window lost the focus while the program loaded', async () => {
      const { stdio, driver } = earlyStartup({});
      stdio.type('\u001B[O');
      await driver.start();
      expect(driver.state.terminalState.focused).toBe(false);
      stdio.type('\u001B[I');
      expect(driver.state.terminalState.focused).toBe(true);
    });

    it('are typed into the input box, without sending, after the workspace is trusted', async () => {
      const { stdio, driver, mountSpy } = earlyStartup({ getWorkspaceTrustInfo: vi.fn(untrusted) });
      const send = vi.spyOn(driver, 'sendNormalUserInput');
      stdio.type('first');
      stdio.type('\r');
      stdio.type('second');
      const started = driver.start();
      await vi.waitFor(() => {
        expect(mountSpy).toHaveBeenCalled();
      });
      useFakeWaits();
      stdio.type('!');
      vi.advanceTimersByTime(QUIET_MS * 2);
      vi.useRealTimers();
      stdio.type('\u001B[A');
      stdio.type('\r');
      await started;
      expect(driver.state.editor.getText()).toBe('first\nsecond!');
      expect(send).not.toHaveBeenCalled();
    });
  });

  describe('workspace trust of a session resumed at startup', () => {
    const untrusted = (projectRoot: string) => ({
      trusted: false,
      projectRoot,
      gatedMcpServers: [],
      gatedAdditionalDirs: [], additionalDirSources: [], warnings: [],
      instructionSources: { agentsMdPaths: [], skills: [], agentProfiles: [], paths: [] },
    });

    function trustHarness(sessions: readonly { readonly id: string; readonly workDir: string }[]) {
      const getWorkspaceTrustInfo = vi.fn(async (_workDir: string, options: { sessionId?: string } = {}) =>
        untrusted(options.sessionId === undefined ? '/tmp/app' : '/tmp/managed'),
      );
      const trustWorkspace = vi.fn(async () => {});
      const listSessions = vi.fn(async (input: { sessionId?: string } = {}) =>
        sessions.filter((session) => session.id === input.sessionId),
      );
      const harness = makeHarness(makeSession(), { getWorkspaceTrustInfo, trustWorkspace, listSessions });
      return { harness, getWorkspaceTrustInfo, trustWorkspace };
    }

    function startupDriver(harness: ReturnType<typeof makeHarness>, session: string) {
      const driver = makeDriver(harness, {
        ...makeStartupInput({ session }),
        migrationPlan: MIGRATION_PLAN,
        migrateOnly: true,
      }) as unknown as MigrateExitDriver & {
        mountEditorReplacement(panel: { handleInput(data: string): void; render(width: number): string[] }): void;
      };
      vi.spyOn(driver.state.ui, 'start').mockImplementation(() => {});
      vi.spyOn(driver.state.ui, 'stop').mockImplementation(() => {});
      vi.spyOn(driver.state.terminal, 'write').mockImplementation(() => {});
      vi.spyOn(driver, 'runMigrationScreen').mockResolvedValue({ decision: 'later' });
      driver.onExit = vi.fn(async () => {});
      return { driver, mountSpy: vi.spyOn(driver, 'mountEditorReplacement') };
    }

    async function answerTrustPrompt({ driver, mountSpy }: ReturnType<typeof startupDriver>) {
      const started = driver.start();
      await vi.waitFor(() => {
        expect(mountSpy).toHaveBeenCalled();
      });
      const prompt = mountSpy.mock.calls[0]![0];
      const text = prompt.render(80).join('\n').replaceAll(/\u001B\[[0-9;]*m/g, '');
      prompt.handleInput('\r');
      await started;
      return text;
    }

    it('asks about and trusts the project the session belongs to', async () => {
      const { harness, trustWorkspace } = trustHarness([{ id: 'ses-managed', workDir: '/tmp/proj-a' }]);

      const text = await answerTrustPrompt(startupDriver(harness, 'ses-managed'));

      expect(text).toContain('/tmp/managed');
      expect(text).not.toContain('/tmp/app');
      expect(trustWorkspace.mock.calls).toEqual([['/tmp/proj-a', { sessionId: 'ses-managed' }]]);
    });

    it.each([
      ['a session that does not exist', 'ses-missing', []],
      ['a session of another directory', 'ses-other', [{ id: 'ses-other', workDir: '/tmp/proj-b' }]],
      ['a session still to be picked', '', [{ id: 'ses-other', workDir: '/tmp/proj-a' }]],
    ] as const)('asks about the project of the startup directory for %s', async (_label, session, sessions) => {
      const { harness, trustWorkspace } = trustHarness(sessions);

      const text = await answerTrustPrompt(startupDriver(harness, session));

      expect(text).toContain('/tmp/app');
      expect(text).not.toContain('/tmp/managed');
      expect(trustWorkspace.mock.calls).toEqual([['/tmp/proj-a']]);
    });

    it('asks nothing when the project of the session is gone and lets resuming report it', async () => {
      const { harness, getWorkspaceTrustInfo, trustWorkspace } = trustHarness([{ id: 'ses-orphan', workDir: '/tmp/proj-a' }]);
      getWorkspaceTrustInfo.mockRejectedValue(new KimiError(ErrorCodes.SESSION_NOT_FOUND, 'Session "ses-orphan" was not found.'));
      const { driver, mountSpy } = startupDriver(harness, 'ses-orphan');

      await driver.start();

      expect(mountSpy).not.toHaveBeenCalled();
      expect(trustWorkspace).not.toHaveBeenCalled();
    });

    it('stops startup when the trust info of the session cannot be read', async () => {
      const { harness, getWorkspaceTrustInfo, trustWorkspace } = trustHarness([{ id: 'ses-managed', workDir: '/tmp/proj-a' }]);
      getWorkspaceTrustInfo.mockRejectedValue(new Error('unavailable'));
      const { driver, mountSpy } = startupDriver(harness, 'ses-managed');

      await expect(driver.start()).rejects.toThrow('Could not check whether this project is trusted: unavailable');

      expect(mountSpy).not.toHaveBeenCalled();
      expect(trustWorkspace).not.toHaveBeenCalled();
    });
  });

  describe('when the project or its trust record cannot be read', () => {
    function unreadableTrust(error: Error) {
      const trustWorkspace = vi.fn(async () => {});
      const harness = makeHarness(makeSession(), {
        homeDir: '/home/example/.kimi-code',
        getWorkspaceTrustInfo: vi.fn(async () => {
          throw error;
        }),
        trustWorkspace,
      });
      const driver = makeDriver(harness, {
        ...makeStartupInput(),
        migrationPlan: MIGRATION_PLAN,
        migrateOnly: true,
      }) as unknown as MigrateExitDriver & { mountEditorReplacement(panel: unknown): void };
      vi.spyOn(driver.state.ui, 'start').mockImplementation(() => {});
      vi.spyOn(driver.state.ui, 'stop').mockImplementation(() => {});
      vi.spyOn(driver.state.terminal, 'write').mockImplementation(() => {});
      const migrationSpy = vi.spyOn(driver, 'runMigrationScreen').mockResolvedValue({ decision: 'later' });
      driver.onExit = vi.fn(async () => {});
      return { driver, trustWorkspace, migrationSpy, mountSpy: vi.spyOn(driver, 'mountEditorReplacement') };
    }

    it('stops startup with the reason and the next step instead of offering to trust', async () => {
      const { driver, trustWorkspace, migrationSpy, mountSpy } = unreadableTrust(new Error('failed to decode workspace-trust/wd_proj-a as json'));

      const failure = await driver.start().then(() => undefined, (error: unknown) => error as Error);

      expect(failure?.message).toContain('Could not check whether this project is trusted: failed to decode workspace-trust/wd_proj-a as json');
      expect(failure?.message).toContain('The project was not opened. Fix the problem and run kimi again; trust settings are kept in /home/example/.kimi-code.');
      expect(mountSpy).not.toHaveBeenCalled();
      expect(migrationSpy).not.toHaveBeenCalled();
      expect(trustWorkspace).not.toHaveBeenCalled();
    });

    it('starts without offering to trust when the reason is a missing Git Bash, which startup reports on its own', async () => {
      const { driver, trustWorkspace, migrationSpy, mountSpy } = unreadableTrust(
        new KimiError(ErrorCodes.SHELL_GIT_BASH_NOT_FOUND, 'Git Bash missing'),
      );

      await driver.start();

      expect(mountSpy).not.toHaveBeenCalled();
      expect(trustWorkspace).not.toHaveBeenCalled();
      expect(migrationSpy).toHaveBeenCalled();
    });
  });

  it('continues startup when persisting trust fails', async () => {
    const getWorkspaceTrustInfo = vi.fn(async () => ({
      trusted: false,
      projectRoot: '/tmp/proj-a',
      gatedMcpServers: [],
      gatedAdditionalDirs: [], additionalDirSources: [], warnings: [],
      instructionSources: { agentsMdPaths: [], skills: [], agentProfiles: [], paths: [] },
      }));
    const trustWorkspace = vi.fn(async (): Promise<void> => {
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
    vi.spyOn(driver.state.ui, 'start').mockImplementation(() => {});
    vi.spyOn(driver.state.ui, 'stop').mockImplementation(() => {});
    vi.spyOn(driver.state.terminal, 'write').mockImplementation(() => {});
    const migrationSpy = vi
      .spyOn(driver, 'runMigrationScreen')
      .mockResolvedValue({ decision: 'later' });
    const mountSpy = vi.spyOn(driver, 'mountEditorReplacement');
    const onExit = vi.fn(async () => {});
    driver.onExit = onExit;

    const startPromise = driver.start();
    await vi.waitFor(() => {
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
      listSessions: vi.fn(async () => []),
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
      listSessions: vi.fn(async () => [{ id: 'ses-target', workDir: '/tmp/proj-a' }]),
    });
    const driver = makeDriver(
      harness,
      makeStartupInput({ session: 'ses-target' }),
    ) as unknown as MigrateExitDriver;

    expect(uiContainsFooter(driver)).toBe(false);

    await driver.initMainTui();

    expect(uiContainsFooter(driver)).toBe(true);
  });

  function bannerItem(banner: ClientBanner) {
    return { id: banner.key, rules: { display: banner.display }, content: banner };
  }

  function readBannerShownState() {
    return readResourceConfigShownState(resourceConfigShownStateFile(clientBannerDefinition, getCacheDir()));
  }

  it('renders the banner below the welcome message after it loads', async () => {
    const loadSpy = vi.spyOn(ClientBannerLoader.prototype, 'load').mockResolvedValue(bannerItem({
      key: 'new-banner',
      tag: 'New',
      mainText: 'Banner main',
      subText: null,
      display: 'always',
    }));
    const session = makeSession({ id: 'ses-target' });
    const harness = makeHarness(session, {
      listSessions: vi.fn(async () => [{ id: 'ses-target', workDir: '/tmp/proj-a' }]),
    });
    const driver = makeDriver(
      harness,
      makeStartupInput({ session: 'ses-target' }),
    ) as unknown as MigrateExitDriver;

    await driver.initMainTui();

    await vi.waitFor(() => {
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

  it('records a once banner in cache/resource-configs/cli/client_banner.json after rendering it', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'kimi-startup-banner-'));
    vi.stubEnv('KIMI_CODE_HOME', dir);

    try {
      const loadSpy = vi.spyOn(ClientBannerLoader.prototype, 'load').mockResolvedValue(bannerItem({
        key: 'once-banner',
        tag: null,
        mainText: 'Banner main',
        subText: null,
        display: 'once',
      }));
      const session = makeSession({ id: 'ses-target' });
      const harness = makeHarness(session, {
        listSessions: vi.fn(async () => [{ id: 'ses-target', workDir: '/tmp/proj-a' }]),
      });
      const driver = makeDriver(
        harness,
        makeStartupInput({ session: 'ses-target' }),
      ) as unknown as MigrateExitDriver;

      await driver.initMainTui();

      await vi.waitFor(() => {
        expect(
          driver.state.transcriptContainer.children.some((child) => child instanceof BannerComponent),
        ).toBe(true);
      });

      expect(resourceConfigShownStateFile(clientBannerDefinition, getCacheDir())).toBe(
        join(dir, 'cache', 'resource-configs', 'cli', 'client_banner.json'),
      );
      await vi.waitFor(
        async () => {
          const state = await readBannerShownState();
          expect(state.shown['once-banner']?.lastShownAt).toBeDefined();
        },
        { timeout: 5000 },
      );

      loadSpy.mockRestore();
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('does not record an always banner', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'kimi-startup-banner-'));
    vi.stubEnv('KIMI_CODE_HOME', dir);

    try {
      const loadSpy = vi.spyOn(ClientBannerLoader.prototype, 'load').mockResolvedValue(bannerItem({
        key: 'always-banner',
        tag: null,
        mainText: 'Banner main',
        subText: null,
        display: 'always',
      }));
      const session = makeSession({ id: 'ses-target' });
      const harness = makeHarness(session, {
        listSessions: vi.fn(async () => [{ id: 'ses-target', workDir: '/tmp/proj-a' }]),
      });
      const driver = makeDriver(
        harness,
        makeStartupInput({ session: 'ses-target' }),
      ) as unknown as MigrateExitDriver;

      await driver.initMainTui();

      await vi.waitFor(() => {
        expect(
          driver.state.transcriptContainer.children.some((child) => child instanceof BannerComponent),
        ).toBe(true);
      });

      await expect(readBannerShownState()).resolves.toEqual({ version: 1, shown: {} });

      loadSpy.mockRestore();
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('resumes a startup session whose Windows workdir differs in drive and letter case', async () => {
    const session = makeSession({ id: 'ses-target' });
    const harness = makeHarness(session, {
      listSessions: vi.fn(async () => [{ id: 'ses-target', workDir: 'c:/users/KIMI/Project' }]),
    });
    const driver = makeDriver(harness, {
      ...makeStartupInput({ session: 'ses-target' }),
      workDir: String.raw`C:\Users\kimi\project`,
    });

    await expect(driver.init()).resolves.toBe(true);

    expect(harness.resumeSession).toHaveBeenCalledWith({
      id: 'ses-target',
      replayTurnLimit: REPLAY_FETCH_TURN_LIMIT,
    });
  });

  it('looks up a resumed session by id in every project and resumes it from its own directory', async () => {
    const session = makeSession({ id: 'ses-managed' });
    const listSessions = vi.fn(async (input: { workDir?: string; sessionId?: string } = {}) =>
      input.workDir === undefined && input.sessionId === 'ses-managed'
        ? [{ id: 'ses-managed', workDir: '/tmp/proj-a' }]
        : [],
    );
    const harness = makeHarness(session, { listSessions });
    const driver = makeDriver(harness, makeStartupInput({ session: 'ses-managed' }));

    await expect(driver.init()).resolves.toBe(true);

    expect(listSessions).toHaveBeenCalledWith({ sessionId: 'ses-managed' });
    expect(harness.resumeSession).toHaveBeenCalledWith({
      id: 'ses-managed',
      replayTurnLimit: REPLAY_FETCH_TURN_LIMIT,
    });
  });

  it('refuses to resume a session of another directory and tells the user where to cd', async () => {
    const otherDir = existingDir('app-fix');
    const harness = makeHarness(makeSession({ id: 'ses-other' }), {
      listSessions: vi.fn(async () => [{ id: 'ses-other', workDir: otherDir }]),
    });
    const driver = makeDriver(harness, makeStartupInput({ session: 'ses-other' }));
    const stderr = vi.spyOn(process.stderr, 'write').mockImplementation(() => true);

    try {
      await expect(driver.init()).rejects.toThrow('Session "ses-other" was created under a different directory.');
      expect(stderr.mock.calls.map(([chunk]) => String(chunk)).join('')).toContain(
        resumeElsewhereHint('ses-other', otherDir).detail,
      );
    } finally {
      stderr.mockRestore();
    }
    expect(harness.resumeSession).not.toHaveBeenCalled();
  });

  it('refuses to resume a session whose directory no longer exists and gives no cd hint', async () => {
    const missing = join(existingDir('removed'), 'app-fix');
    const harness = makeHarness(makeSession({ id: 'ses-gone' }), {
      listSessions: vi.fn(async () => [{ id: 'ses-gone', workDir: missing }]),
    });
    const driver = makeDriver(harness, makeStartupInput({ session: 'ses-gone' }));
    const stderr = vi.spyOn(process.stderr, 'write').mockImplementation(() => true);

    try {
      await expect(driver.init()).rejects.toThrow(
        'Session "ses-gone" was created in a directory that no longer exists.',
      );
      const written = stderr.mock.calls.map(([chunk]) => String(chunk)).join('');
      expect(written).toContain(`  ${missing}`);
      expect(written).not.toContain('kimi -r');
    } finally {
      stderr.mockRestore();
    }
    expect(harness.resumeSession).not.toHaveBeenCalled();
  });

  it('resumes a startup session when Windows workdir uses backslashes', async () => {
    const session = makeSession({ id: 'ses-target' });
    const harness = makeHarness(session, {
      listSessions: vi.fn(async () => [{ id: 'ses-target', workDir: 'C:/Users/kimi/project' }]),
    });
    const driver = makeDriver(harness, {
      ...makeStartupInput({ session: 'ses-target' }),
      workDir: String.raw`C:\Users\kimi\project`,
    });

    await expect(driver.init()).resolves.toBe(true);

    expect(harness.listSessions).toHaveBeenCalledWith({ sessionId: 'ses-target' });
    expect(harness.resumeSession).toHaveBeenCalledWith({
      id: 'ses-target',
      replayTurnLimit: REPLAY_FETCH_TURN_LIMIT,
    });
    expect(driver.state.appState.sessionId).toBe('ses-target');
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
  it('runs animation frames at the startup frame rate, and every 120 ms without one', () => {
    vi.useFakeTimers();
    onTestFinished(() => {
      vi.useRealTimers();
    });
    const frameGaps = (animationFrameRate?: number): number[] => {
      const { ui } = makeDriver(makeHarness(), { ...makeStartupInput(), animationFrameRate }).state;
      const times: number[] = [];
      const step = (time: number): void => {
        times.push(time);
        if (times.length < 4) ui.requestAnimationFrame(step);
      };
      ui.requestAnimationFrame(step);
      vi.advanceTimersByTime(1_000);
      return times.slice(1).map((time, index) => time - (times[index] ?? 0));
    };

    expect(frameGaps()).toEqual([120, 120, 120]);
    expect(frameGaps(20)).toEqual([50, 50, 50]);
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
    vi.stubEnv('KIMI_DISABLE_TELEMETRY', '');
    expect(
      surveyGateTelemetryDisabled({ ...makeStartupInput(), telemetryDisabled: true }),
    ).toBe(true);
    expect(surveyGateTelemetryDisabled(makeStartupInput())).toBe(false);
  });

  it('treats the env kill switch as telemetry-disabled', () => {
    vi.stubEnv('KIMI_DISABLE_TELEMETRY', '1');
    expect(surveyGateTelemetryDisabled(makeStartupInput())).toBe(true);
  });
});

describe('KimiTUI resume location and sessions tabs', () => {
  interface ResumeDriver extends StartupDriver {
    start(): Promise<void>;
    onExit?: (code?: number) => Promise<void>;
    runMigrationScreen(plan: unknown): Promise<unknown>;
    locateStartupSession(): Promise<void>;
    finishStartup(shouldReplayHistory: boolean): Promise<void>;
    showSessionPicker(): Promise<void>;
    handleSessionPickerSelect(session: SessionRow, applyStartupModes: boolean): Promise<void>;
  }

  function tempDir(prefix: string): string {
    const dir = realpathSync(mkdtempSync(join(tmpdir(), prefix)));
    onTestFinished(() => removeDirectory(dir));
    return dir;
  }

  function places() {
    const project = tempDir('kimi-resume-project-');
    const worktree = tempDir('kimi-resume-worktree-');
    const elsewhere = tempDir('kimi-resume-elsewhere-');
    const resolveWorkLocation = vi.fn(async (cwd: string): Promise<WorkLocation> =>
      cwd === worktree
        ? {
            cwd,
            projectRoot: project,
            isGitRepo: true,
            worktree: { root: worktree, name: 'x', repoRoot: project },
          }
        : { cwd, projectRoot: cwd, isGitRepo: cwd === project },
    );
    return { project, worktree, elsewhere, resolveWorkLocation };
  }

  function transcriptText(driver: StartupDriver): string {
    return stripVTControlCharacters(driver.state.transcriptContainer.render(240).join('\n'));
  }

  it('rejects a --session target from another project with the cd hint', async () => {
    const { project, elsewhere } = places();
    const harness = makeHarness(makeSession(), {
      listSessions: vi.fn(async () => [{ id: 'ses-other', workDir: project, projectWorkDir: project }]),
    });
    const driver = makeDriver(harness, {
      ...makeStartupInput({ session: 'ses-other', model: 'k2' }),
      workDir: elsewhere,
      projectRoot: elsewhere,
    }) as ResumeDriver;
    vi.spyOn(driver.state.ui, 'stop').mockImplementation(() => {});
    const stderrWrite = vi.spyOn(process.stderr, 'write').mockImplementation(() => true);
    onTestFinished(() => {
      stderrWrite.mockRestore();
    });

    await driver.locateStartupSession();
    await expect(driver.init()).rejects.toThrow(
      'Session "ses-other" was created under a different directory.',
    );

    expect(String(stderrWrite.mock.calls[0]?.[0])).toContain(resumeElsewhereHint('ses-other', project).detail);
    expect(harness.resumeSession).not.toHaveBeenCalled();
    expect(driver.state.appState.workDir).toBe(elsewhere);
  });

  it('switches automatically to a same-project worktree session on --session', async () => {
    const { project, worktree, resolveWorkLocation } = places();
    const harness = makeHarness(makeSession({ id: 'ses-wt' }), {
      listSessions: vi.fn(async () => [{ id: 'ses-wt', workDir: worktree, projectWorkDir: project }]),
      resolveWorkLocation,
    });
    const driver = makeDriver(harness, {
      ...makeStartupInput({ session: 'ses-wt', model: 'k2' }),
      workDir: project,
      projectRoot: project,
      isGitRepo: true,
    }) as ResumeDriver;

    await driver.locateStartupSession();
    await expect(driver.init()).resolves.toBe(true);
    await driver.finishStartup(true);

    expect(harness.resumeSession).toHaveBeenCalledWith({
      id: 'ses-wt',
      replayTurnLimit: REPLAY_FETCH_TURN_LIMIT,
    });
    expect(driver.state.appState).toMatchObject({
      workDir: worktree,
      projectRoot: project,
      worktree: { name: 'x' },
    });
    expect(transcriptText(driver)).toContain(`Switched to ${worktree} to resume this session.`);
  });

  it('resolves relative startup --add-dir against the launch checkout before switching to a resumed worktree session', async () => {
    const { project, worktree, resolveWorkLocation } = places();
    const harness = makeHarness(makeSession({ id: 'ses-wt' }), {
      listSessions: vi.fn(async () => [
        { id: 'ses-wt', title: 'Worktree work', workDir: worktree, projectWorkDir: project },
      ]),
      resolveWorkLocation,
    });
    const driver = makeDriver(harness, {
      ...makeStartupInput({ session: 'ses-wt', model: 'k2' }),
      additionalDirs: ['../shared', '~/team-dir'],
      workDir: project,
      projectRoot: project,
      isGitRepo: true,
    }) as ResumeDriver;

    await driver.locateStartupSession();
    const expectedShared = resolve(project, '..', 'shared').replaceAll('\\', '/');
    expect(driver.state.appState.additionalDirs).toEqual([expectedShared, '~/team-dir']);

    await expect(driver.init()).resolves.toBe(true);
    expect(harness.resumeSession).toHaveBeenCalledWith({
      id: 'ses-wt',
      additionalDirs: [expectedShared, '~/team-dir'],
      replayTurnLimit: REPLAY_FETCH_TURN_LIMIT,
    });
  });

  it('resumes a same-project session whose worktree directory was deleted and warns in the transcript', async () => {
    const { project, resolveWorkLocation } = places();
    const missing = join(project, 'gone-worktree');
    const resumeSession = vi.fn(async () => makeSession({ id: 'ses-gone' }));
    const harness = makeHarness(makeSession({ id: 'ses-current' }), {
      listSessions: vi.fn(async () => [
        { id: 'ses-gone', title: 'Gone work', workDir: missing, projectWorkDir: project },
      ]),
      resumeSession,
      resolveWorkLocation,
    });
    const driver = makeDriver(harness, {
      ...makeStartupInput({ session: 'ses-gone', model: 'k2' }),
      workDir: project,
      projectRoot: project,
      isGitRepo: true,
    }) as ResumeDriver;

    await driver.locateStartupSession();
    await expect(driver.init()).resolves.toBe(true);
    await driver.finishStartup(true);

    expect(resumeSession).toHaveBeenCalledWith({
      id: 'ses-gone',
      replayTurnLimit: REPLAY_FETCH_TURN_LIMIT,
    });
    expect(driver.state.appState).toMatchObject({
      sessionId: 'ses-gone',
      workDir: missing,
      projectRoot: project,
    });
    expect(transcriptText(driver)).toContain(`Switched to ${missing} to resume this session.`);
    expect(transcriptText(driver)).toContain(
      `Working directory ${missing} no longer exists. You can still send messages`,
    );
  });

  it('resumes a picker session from another worktree in the same project and rejects another project', async () => {
    const { project, worktree, elsewhere, resolveWorkLocation } = places();
    const resumeSession = vi.fn(async () => makeSession({ id: 'ses-wt' }));
    const harness = makeHarness(makeSession({ id: 'ses-current' }), {
      resumeSession,
      resolveWorkLocation,
    });
    const driver = makeDriver(harness, {
      ...makeStartupInput({ model: 'k2' }),
      workDir: project,
      projectRoot: project,
      isGitRepo: true,
    }) as ResumeDriver;
    await driver.init();
    copyTextToClipboardMock.mockClear();

    await driver.handleSessionPickerSelect(
      { id: 'ses-elsewhere', title: null, work_dir: elsewhere, project_work_dir: elsewhere, updated_at: 0 },
      false,
    );
    expect(resumeSession).not.toHaveBeenCalled();
    expect(copyTextToClipboardMock).toHaveBeenCalledOnce();

    copyTextToClipboardMock.mockClear();
    await driver.handleSessionPickerSelect(
      { id: 'ses-wt', title: null, work_dir: worktree, project_work_dir: project, updated_at: 0 },
      true,
    );

    expect(resumeSession).toHaveBeenCalledWith({
      id: 'ses-wt',
      replayTurnLimit: REPLAY_FETCH_TURN_LIMIT,
    });
    expect(copyTextToClipboardMock).not.toHaveBeenCalled();
    expect(driver.state.appState).toMatchObject({
      workDir: worktree,
      projectRoot: project,
      worktree: { name: 'x' },
    });
    expect(transcriptText(driver)).toContain(`Switched to ${worktree} to resume this session.`);
  });

  it('shows three scope tabs in git repos and queries scope: project on the Project tab', async () => {
    const { project, worktree, resolveWorkLocation } = places();
    const listSessionsPage = vi.fn(async (opts?: { workDir?: string; scope?: string }) => ({
      items:
        opts?.scope === 'project'
          ? [
              { id: 'ses-main', title: 'Main', workDir: project, projectWorkDir: project, updatedAt: 1 },
              { id: 'ses-wt', title: 'WT', workDir: worktree, projectWorkDir: project, updatedAt: 2 },
            ]
          : [{ id: 'ses-main', title: 'Main', workDir: project, projectWorkDir: project, updatedAt: 1 }],
      nextCursor: undefined,
    }));
    const harness = makeHarness(makeSession(), { listSessionsPage, resolveWorkLocation });
    const gitDriver = makeDriver(harness, {
      ...makeStartupInput({ model: 'k2' }),
      workDir: project,
      projectRoot: project,
      isGitRepo: true,
    }) as ResumeDriver;
    await gitDriver.showSessionPicker();

    const picker = gitDriver.state.editorContainer.children[0];
    expect(picker).toBeInstanceOf(SessionPickerComponent);
    expect(stripVTControlCharacters(picker!.render(120).join('\n'))).toContain('Project');

    (picker as SessionPickerComponent).handleInput('\t');
    await vi.waitFor(() => {
      expect(listSessionsPage).toHaveBeenCalledWith({
        workDir: project,
        scope: 'project',
        limit: SESSION_LIST_PAGE_SIZE,
      });
    });

    const plainDriver = makeDriver(harness, {
      ...makeStartupInput({ model: 'k2' }),
      workDir: project,
      projectRoot: project,
      isGitRepo: false,
    }) as ResumeDriver;
    await plainDriver.showSessionPicker();
    const plainPicker = plainDriver.state.editorContainer.children[0] as SessionPickerComponent;
    expect(stripVTControlCharacters(plainPicker.render(120).join('\n'))).not.toContain('Tab switch');
  });
});

describe('KimiTUI work location', () => {
  interface LocationDriver extends StartupDriver {
    initMainTui(): Promise<boolean>;
    applyWorkLocation(location: WorkLocation): Promise<void>;
    ensureSession(): Promise<unknown>;
    createNewSession(): Promise<void>;
    fetchSessions(scope?: 'cwd' | 'project' | 'all'): Promise<boolean>;
    persistInputHistory(text: string): Promise<void>;
  }

  function tempDir(prefix: string): string {
    const dir = realpathSync(mkdtempSync(join(tmpdir(), prefix)));
    onTestFinished(() => removeDirectory(dir));
    return dir;
  }

  async function startAt(
    workDir: string,
    harness: ReturnType<typeof makeHarness>,
    cliOptions: Partial<KimiTUIStartupInput['cliOptions']> = {},
    extra: Partial<KimiTUIStartupInput> = {},
  ): Promise<LocationDriver> {
    const driver = makeDriver(harness, {
      ...makeStartupInput({ model: 'k2', ...cliOptions }),
      workDir,
      ...extra,
    }) as LocationDriver;
    await driver.initMainTui();
    return driver;
  }

  it('shows the applied working directory in the footer, the welcome panel, and the git badge', async () => {
    const project = tempDir('kimi-location-project-');
    const worktree = tempDir('kimi-location-worktree-');
    const harness = makeHarness(makeSession(), {
      getGitStatus: vi.fn(async (dir: string) => ({
        branch: dir === worktree ? 'worktree-branch' : 'project-branch',
        dirty: false,
        ahead: 0,
        behind: 0,
        additions: 0,
        deletions: 0,
      })),
    });
    const driver = await startAt(project, harness);
    const footerLine = () => stripVTControlCharacters(driver.state.footer.render(200)[0] ?? '');
    const welcomeText = () => {
      const welcome = driver.state.transcriptContainer.children.find(
        (child) => child instanceof WelcomeComponent,
      );
      return stripVTControlCharacters(welcome?.render(200).join('\n') ?? '');
    };
    await vi.waitFor(() => {
      expect(footerLine()).toContain('project-branch');
    });
    expect(footerLine()).toContain(basename(project));
    expect(welcomeText()).toContain(`Directory: ${project}`);

    await driver.applyWorkLocation({
      cwd: worktree,
      projectRoot: project,
      isGitRepo: true,
      worktree: { root: worktree, name: 'wt', repoRoot: project },
    });

    await vi.waitFor(() => {
      expect(footerLine()).toContain('worktree-branch');
    });
    expect(footerLine()).toContain('worktree wt');
    expect(footerLine()).not.toContain(basename(project));
    expect(welcomeText()).toContain(`Directory: ${worktree}`);
    expect(welcomeText()).toContain(`Worktree:  wt of ${project}`);
  });

  it('blocks sending while a worktree is being created and cancels it on Esc', async () => {
    const project = tempDir('kimi-location-project-');
    let signal: AbortSignal | undefined;
    const harness = makeHarness(makeSession(), {
      createWorktree: vi.fn(
        (_input: unknown, options: { signal: AbortSignal }) =>
          new Promise((_resolve, reject) => {
            signal = options.signal;
            options.signal.addEventListener('abort', () => {
              reject(new KimiError(ErrorCodes.WORKTREE_CANCELLED, 'Worktree operation cancelled.'));
            });
          }),
      ),
    });
    const driver = await startAt(project, harness);
    const tui = driver as unknown as {
      worktreeCreation: { run(request: { name?: string }): Promise<void> };
      handleUserInput(text: string): void;
    };
    const transcriptText = () =>
      stripVTControlCharacters(
        driver.state.transcriptContainer.children
          .map((child) => child.render(200).join('\n'))
          .join('\n'),
      );
    const running = tui.worktreeCreation.run({ name: 'fix-login' });
    await vi.waitFor(() => {
      expect(signal).toBeDefined();
    });

    tui.handleUserInput('hello');
    expect(driver.state.editor.getText()).toBe('hello');
    expect(transcriptText()).toContain('Wait for the worktree to finish setting up.');
    expect(harness.createSession).not.toHaveBeenCalled();

    driver.state.editor.onShiftTab?.();
    await expect((driver as unknown as { ensureSession(): Promise<unknown> }).ensureSession()).resolves.toBeUndefined();
    expect(harness.createSession).not.toHaveBeenCalled();

    driver.state.editor.setText('');
    driver.state.editor.handleInput('\u001B');
    await running;
    expect(signal?.aborted).toBe(true);
    expect(transcriptText()).toContain(`Cancelled. Staying in ${project}.`);
  });

  it('completes @ mentions from the applied working directory', async () => {
    const project = tempDir('kimi-location-project-');
    const worktree = tempDir('kimi-location-worktree-');
    writeFileSync(join(project, 'project-notes.txt'), '');
    writeFileSync(join(worktree, 'worktree-notes.txt'), '');
    const suggestFilesStream = vi.fn(async function* (workDir: string, input: { query: string }) {
      const items = readdirSync(workDir)
        .filter((name) => name.toLowerCase().includes(input.query.toLowerCase()))
        .map((name) => ({ path: name, name, kind: 'file' as const, matchPositions: [0] }));
      yield { phase: 'final' as const, items, truncated: false };
    });
    const driver = makeDriver(makeHarness(undefined, { suggestFilesStream }), {
      ...makeStartupInput({ model: 'k2' }),
      workDir: project,
    }) as LocationDriver;
    const setAutocompleteProvider = vi.spyOn(driver.state.editor, 'setAutocompleteProvider');
    await driver.initMainTui();
    const mentionValues = async () => {
      const provider = setAutocompleteProvider.mock.calls.at(-1)![0];
      const result = await provider.getSuggestions(['@notes'], 0, 6, {
        signal: new AbortController().signal,
        force: true,
      });
      return result?.items.map((item) => item.value) ?? [];
    };
    expect(await mentionValues()).toContain('@project-notes.txt');
    expect(suggestFilesStream.mock.calls.at(-1)?.[0]).toBe(project);

    await driver.applyWorkLocation({ cwd: worktree, projectRoot: project, isGitRepo: true });

    const values = await mentionValues();
    expect(values).toContain('@worktree-notes.txt');
    expect(values).not.toContain('@project-notes.txt');
    expect(suggestFilesStream.mock.calls.at(-1)?.[0]).toBe(worktree);
  });

  it('restores input history on startup and keeps older prompts when a new one is submitted', async () => {
    vi.stubEnv('KIMI_CODE_HOME', tempDir('kimi-history-home-'));
    const workDir = tempDir('kimi-history-dir-');
    interface HistoryDriver extends LocationDriver, Pick<KimiTUI, 'sendNormalUserInput' | 'requestExit'> {
      loadPersistedInputHistory(): Promise<void>;
    }
    const launch = async () => {
      const driver = makeDriver(makeHarness(), { ...makeStartupInput({ model: 'k2' }), workDir }) as HistoryDriver;
      const send = vi.spyOn(driver, 'sendNormalUserInput').mockResolvedValue(undefined);
      vi.spyOn(driver, 'requestExit').mockResolvedValue(undefined);
      const load = vi.spyOn(driver, 'loadPersistedInputHistory');
      const save = vi.spyOn(driver, 'persistInputHistory');
      await driver.initMainTui();
      await load.mock.results[0]?.value;
      const editor = driver.state.editor;
      return {
        editor,
        send,
        async submit(text?: string) {
          if (text !== undefined) editor.setText(text);
          editor.handleInput('\r');
          await save.mock.results.at(-1)?.value;
        },
      };
    };

    const previous = await launch();
    await previous.submit('Shipment A');
    await previous.submit('Shipment B');
    await previous.submit('/exit');

    const current = await launch();
    const { editor } = current;
    editor.handleInput('\u001B[A');
    expect(editor.getText()).toBe('/exit');
    editor.handleInput('\u001B[B');
    expect(editor.getText()).toBe('');

    await current.submit('Shipment C');
    for (const expected of ['Shipment C', '/exit', 'Shipment B', 'Shipment A']) {
      editor.handleInput('\u001B[A');
      expect(editor.getText()).toBe(expected);
    }
    editor.handleInput('\u001B[B');
    expect(editor.getText()).toBe('Shipment B');
    await current.submit();
    expect(current.send.mock.calls.map(([text]) => text)).toEqual(['Shipment C', 'Shipment B']);
    const saved = await loadInputHistory(getInputHistoryFile(workDir));
    expect(saved.map(entry => entry.content)).toEqual(['Shipment A', 'Shipment B', '/exit', 'Shipment C', 'Shipment B']);
  });

  it('reloads input history when switching working directories', async () => {
    vi.stubEnv('KIMI_CODE_HOME', tempDir('kimi-location-home-'));
    const projectA = tempDir('kimi-location-a-');
    const projectB = tempDir('kimi-location-b-');
    await appendInputHistory(getInputHistoryFile(projectA), { content: 'typed in A' });
    await appendInputHistory(getInputHistoryFile(projectB), { content: 'typed in B' });
    const driver = await startAt(projectA, makeHarness());
    const recall = () => {
      driver.state.editor.setText('');
      driver.state.editor.handleInput('\u001B[A');
      return driver.state.editor.getText();
    };
    const persisted = async (dir: string) =>
      (await loadInputHistory(getInputHistoryFile(dir))).map((entry) => entry.content);
    await vi.waitFor(() => {
      expect(recall()).toBe('typed in A');
    });

    await driver.applyWorkLocation({ cwd: projectB, projectRoot: projectB, isGitRepo: false });
    expect(recall()).toBe('typed in B');
    await driver.persistInputHistory('typed in B again');
    expect(await persisted(projectB)).toEqual(['typed in B', 'typed in B again']);
    expect(await persisted(projectA)).toEqual(['typed in A']);
  });

  describe('/worktree', () => {
    const DOWN = '\u001B[B';
    const ENTER = '\r';
    const CTRL_X = '\u0018';

    function removalCheck(
      worktree: string,
      overrides: Partial<WorktreeRemovalCheck> = {},
    ): WorktreeRemovalCheck {
      return {
        path: worktree,
        missing: false,
        branch: undefined,
        uncommittedFiles: 0,
        uniqueCommits: 0,
        openSessionIds: [],
        closedSessionCount: 0,
        ...overrides,
      };
    }

    function worktreeHarness(
      project: string,
      worktree: string,
      session = makeSession(),
      bare = false,
    ) {
      const mocks = {
        listWorktrees: vi.fn(
          async (cwd: string): Promise<WorktreeListing> => ({
            repoRoot: project,
            currentCheckoutRoot:
              cwd === worktree || cwd.startsWith(`${worktree}/`) || cwd.startsWith(`${worktree}\\`)
                ? worktree
                : project,
            bare,
            ...(bare ? {} : { repoBranch: 'main', repoHead: '11111112222222' }),
            worktrees: [
              {
                path: worktree,
                name: 'fix-login',
                head: 'abc1234',
                branch: undefined,
                missing: false,
                managed: true,
              },
            ],
          }),
        ),
        inspectWorktreeRemoval: vi.fn(
          async (_input: unknown): Promise<WorktreeRemovalCheck> => removalCheck(worktree),
        ),
        removeWorktree: vi.fn(async (_input: unknown): Promise<void> => {}),
      };
      const harness = makeHarness(session, {
        ...mocks,
      });
      let created = 0;
      harness.createSession.mockImplementation(async () => {
        created += 1;
        return created === 1 ? session : makeSession({ id: `ses-${String(created)}` });
      });
      return { harness, ...mocks };
    }

    function transcriptText(driver: LocationDriver): string {
      return stripVTControlCharacters(
        driver.state.transcriptContainer.children
          .map((child) => child.render(200).join('\n'))
          .join('\n'),
      );
    }

    function slot<T>(driver: LocationDriver, type: abstract new (...args: never[]) => T): T | undefined {
      const mounted = driver.state.editorContainer.children[0];
      return mounted instanceof type ? mounted : undefined;
    }

    function runCommand(driver: LocationDriver, text: string): void {
      (driver as unknown as { handleUserInput(text: string): void }).handleUserInput(text);
    }

    async function openPanel(driver: LocationDriver): Promise<WorktreePanelComponent> {
      runCommand(driver, '/worktree');
      await vi.waitFor(() => {
        expect(slot(driver, WorktreePanelComponent)).toBeDefined();
      });
      return slot(driver, WorktreePanelComponent)!;
    }

    async function choose(driver: LocationDriver, keys: readonly string[]): Promise<string> {
      await vi.waitFor(() => {
        expect(slot(driver, ChoicePickerComponent)).toBeDefined();
      });
      const picker = slot(driver, ChoicePickerComponent)!;
      const text = stripVTControlCharacters(picker.render(200).join('\n'));
      for (const key of keys) picker.handleInput(key);
      return text;
    }

    function panelText(driver: LocationDriver): string {
      return stripVTControlCharacters(slot(driver, WorktreePanelComponent)?.render(200).join('\n') ?? '');
    }

    it('lists /worktree without an experimental flag', async () => {
      const project = tempDir('kimi-location-project-');
      const commands = (driver: LocationDriver): string[] =>
        (driver as unknown as { getSlashCommands(): readonly { name: string }[] })
          .getSlashCommands()
          .map((command) => command.name);

      expect(commands(await startAt(project, makeHarness()))).toContain('worktree');
    });

    it('moves an active session with content into a newly created worktree without clearing transcript, or starts fresh on Start new', async () => {
      const project = tempDir('kimi-location-project-');
      const newWt = tempDir('kimi-location-created-wt-');
      const session = makeSession({ id: 'ses-1' });
      const { harness } = worktreeHarness(project, newWt, session);
      const createWorktree = vi.fn(async () => ({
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
      }));
      Object.assign(harness, { createWorktree });
      harness.moveSession.mockImplementation(async ({ workDir }: { id: string; workDir: string }) => {
        Object.assign(session, { workDir });
        return session;
      });

      const driver = await startAt(project, harness);
      await driver.ensureSession();

      const emptyPanel = await openPanel(driver);
      emptyPanel.handleInput('\u000E');
      const emptyForm = slot(driver, WorktreeFormComponent);
      expect(emptyForm).toBeDefined();
      expect(stripVTControlCharacters(emptyForm!.render(90).join('\n'))).not.toContain('Session');
      emptyForm!.handleInput('\u001B');
      slot(driver, WorktreePanelComponent)?.handleInput('\u001B');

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

      (
        driver as unknown as {
          backgroundTasks: Map<string, { status: 'running' | 'completed' }>;
        }
      ).backgroundTasks.set('bg-1', { status: 'running' });

      const busyPanel = await openPanel(driver);
      busyPanel.handleInput('\u000E');
      const busyForm = slot(driver, WorktreeFormComponent)!;
      expect(stripVTControlCharacters(busyForm.render(90).join('\n'))).toContain('[ Move current ]');
      busyForm.handleInput(ENTER);
      await vi.waitFor(() => {
        expect(stripVTControlCharacters(busyForm.render(120).join('\n'))).toContain(
          'Cannot move the session while background tasks are running.',
        );
      });
      expect(createWorktree).not.toHaveBeenCalled();

      (
        driver as unknown as {
          backgroundTasks: Map<string, { status: 'running' | 'completed' }>;
        }
      ).backgroundTasks.clear();

      busyForm.handleInput(ENTER);
      await vi.waitFor(() => {
        expect(transcriptText(driver)).toContain('✓ Moved session to worktree feat-move');
      });
      expect(harness.moveSession).toHaveBeenCalledWith({ id: 'ses-1', workDir: newWt });
      expect(harness.createSession).toHaveBeenCalledTimes(1);
      expect(driver.state.transcriptContainer.children).toContain(marker);
      expect(driver.state.appState).toMatchObject({
        sessionId: 'ses-1',
        workDir: newWt,
        projectRoot: project,
        worktree: { root: newWt, name: 'feat-move', repoRoot: project },
      });
      const footerLine = stripVTControlCharacters(driver.state.footer.render(200)[0] ?? '');
      expect(footerLine).toContain('worktree feat-move');

      const newWt2 = tempDir('kimi-location-created-wt2-');
      createWorktree.mockResolvedValueOnce({
        worktree: {
          path: newWt2,
          name: 'feat-fresh',
          head: 'def4567890123',
          branch: undefined,
          missing: false,
          managed: true,
        },
        repoRoot: project,
        sourceRoot: project,
        cwd: newWt2,
        cwdFallback: false,
        copiedFiles: [],
        sourceDirty: false,
      });
      const panel2 = await openPanel(driver);
      panel2.handleInput('\u000E');
      const form2 = slot(driver, WorktreeFormComponent)!;
      form2.handleInput('\t');
      form2.handleInput('\t');
      form2.handleInput('\u001B[C');
      form2.handleInput(ENTER);

      await vi.waitFor(() => {
        expect(transcriptText(driver)).toContain('✓ Entered worktree feat-fresh');
      });
      expect(harness.createSession).toHaveBeenCalledTimes(2);
      expect(driver.state.appState.sessionId).toBe('ses-2');
      expect(driver.state.appState.workDir).toBe(newWt2);
    });

    it('starts a fresh session in the chosen checkout and omits source for bare repos', async () => {
      const project = tempDir('kimi-location-project-');
      const worktree = tempDir('kimi-location-worktree-');
      const { harness } = worktreeHarness(project, worktree);
      const driver = await startAt(project, harness);
      await driver.ensureSession();
      driver.state.transcriptEntries.push({
        id: 'u1',
        kind: 'user',
        renderMode: 'plain',
        content: 'hello',
      });

      const panel = await openPanel(driver);
      expect(panelText(driver)).toContain('main ← current');
      panel.handleInput(DOWN);
      panel.handleInput(ENTER);

      await vi.waitFor(() => {
        expect(transcriptText(driver)).toContain('Now working in worktree fix-login');
      });
      expect(slot(driver, WorktreePanelComponent)).toBeUndefined();
      expect(harness.createSession).toHaveBeenLastCalledWith(
        expect.objectContaining({ workDir: worktree, environmentId: 'local' }),
      );
      expect(driver.state.appState).toMatchObject({
        sessionId: 'ses-2',
        workDir: worktree,
        projectRoot: project,
        worktree: { root: worktree, name: 'fix-login', repoRoot: project },
      });

      const back = await openPanel(driver);
      back.handleInput(DOWN);
      back.handleInput(ENTER);

      await vi.waitFor(() => {
        expect(transcriptText(driver)).toContain(`Back in ${project}`);
      });
      expect(driver.state.appState).toMatchObject({
        sessionId: 'ses-3',
        workDir: project,
        worktree: undefined,
      });

      const bare = worktreeHarness(project, worktree, makeSession(), true);
      const bareDriver = await startAt(worktree, bare.harness, {}, {
        projectRoot: project,
        isGitRepo: true,
        worktree: { root: worktree, name: 'fix-login', repoRoot: project },
      });
      await openPanel(bareDriver);
      const bareBody = panelText(bareDriver)
        .split('\n')
        .filter((line) => line.startsWith('  '))
        .map((line) => line.trimEnd());
      expect(bareBody).toEqual(['  ❯ fix-login  detached abc1234 ← current']);
    });

    it('lands in the matching subdirectory of the worktree, or its root when the commit lacks it', async () => {
      const project = tempDir('kimi-location-project-');
      const worktree = tempDir('kimi-location-worktree-');
      mkdirSync(join(project, 'pkg'));
      const driver = await startAt(join(project, 'pkg'), worktreeHarness(project, worktree).harness);
      const enter = async (key: string): Promise<void> => {
        const panel = await openPanel(driver);
        panel.handleInput(key);
        panel.handleInput(ENTER);
        await vi.waitFor(() => {
          expect(slot(driver, WorktreePanelComponent)).toBeUndefined();
        });
      };

      await enter(DOWN);
      await vi.waitFor(() => {
        expect(transcriptText(driver)).toContain(
          "pkg doesn't exist at this commit, so the session starts at the worktree root.",
        );
      });
      expect(driver.state.appState.workDir).toBe(worktree);

      mkdirSync(join(worktree, 'pkg'));
      await driver.applyWorkLocation({
        cwd: join(project, 'pkg'),
        projectRoot: project,
        isGitRepo: true,
      });
      await enter(DOWN);
      await vi.waitFor(() => {
        expect(driver.state.appState.workDir).toBe(join(worktree, 'pkg'));
      });
      await enter(DOWN);
      await vi.waitFor(() => {
        expect(driver.state.appState.workDir).toBe(join(project, 'pkg'));
      });
    });

    it('pins an external linked checkout as current, preserves ..cache subdirs, and keeps external worktrees unmanaged', async () => {
      const project = tempDir('kimi-location-project-');
      const managed = tempDir('kimi-location-managed-');
      const external = tempDir('kimi-location-external-');
      mkdirSync(join(external, '..cache'));
      mkdirSync(join(managed, '..cache'));
      const { harness, listWorktrees } = worktreeHarness(project, managed);
      listWorktrees.mockImplementation(async (cwd: string): Promise<WorktreeListing> => ({
        repoRoot: project,
        currentCheckoutRoot:
          cwd === managed || cwd.startsWith(`${managed}${sep}`)
            ? managed
            : cwd === external || cwd.startsWith(`${external}${sep}`)
              ? external
              : project,
        bare: false,
        repoBranch: 'main',
        repoHead: '11111112222222',
        worktrees: [
          {
            path: managed,
            name: 'managed-wt',
            head: 'abc1234',
            branch: undefined,
            missing: false,
            managed: true,
          },
          {
            path: external,
            name: 'external-wt',
            head: 'def5678',
            branch: 'feat/external',
            missing: false,
            managed: false,
          },
        ],
      }));
      const driver = await startAt(join(external, '..cache'), harness, {}, {
        projectRoot: project,
        isGitRepo: true,
      });

      const panel = await openPanel(driver);
      const rendered = panelText(driver);
      expect(rendered).toMatch(/external-wt\s+feat\/external ← current/);
      expect(rendered).toContain('  main');
      expect(rendered).not.toMatch(/main ← current/);

      panel.handleInput(DOWN);
      panel.handleInput(DOWN);
      panel.handleInput(ENTER);
      await vi.waitFor(() => {
        expect(driver.state.appState.workDir).toBe(join(managed, '..cache'));
      });
      expect(driver.state.appState.worktree).toEqual({
        root: managed,
        name: 'managed-wt',
        repoRoot: project,
      });

      const backToExternal = await openPanel(driver);
      backToExternal.handleInput(DOWN);
      backToExternal.handleInput(DOWN);
      backToExternal.handleInput(ENTER);
      await vi.waitFor(() => {
        expect(driver.state.appState.workDir).toBe(join(external, '..cache'));
      });
      expect(driver.state.appState.worktree).toBeUndefined();
    });

    it('reports why the panel cannot open', async () => {
      const project = tempDir('kimi-location-project-');
      const outside = worktreeHarness(project, project);
      outside.listWorktrees.mockRejectedValue(
        new KimiError(ErrorCodes.WORKTREE_NOT_GIT_REPO, `${project} is not inside a git repository.`),
      );
      const plain = await startAt(project, outside.harness);
      runCommand(plain, '/worktree');
      await vi.waitFor(() => {
        expect(transcriptText(plain)).toContain(`${project} is not inside a git repository.`);
      });
      expect(slot(plain, WorktreePanelComponent)).toBeUndefined();

      const remoteSession = makeSession({
        getEnvironment: vi.fn(async () => ({ environmentId: 'dev-box', cwd: '/remote/work' })),
      });
      const remote = worktreeHarness(project, project, remoteSession);
      const driver = await startAt(project, remote.harness, {
        environment: 'dev-box',
        environmentCwd: '/remote/work',
      });
      runCommand(driver, '/worktree');
      await vi.waitFor(() => {
        expect(transcriptText(driver)).toContain("Worktrees aren't available for remote environments.");
      });
      expect(remote.listWorktrees).not.toHaveBeenCalled();
    });

    it('deletes a worktree after the user picks what to discard', async () => {
      const project = tempDir('kimi-location-project-');
      const worktree = tempDir('kimi-location-worktree-');
      const { harness, listWorktrees, inspectWorktreeRemoval, removeWorktree } = worktreeHarness(
        project,
        worktree,
      );
      inspectWorktreeRemoval.mockResolvedValue(
        removalCheck(worktree, { uncommittedFiles: 2, uniqueCommits: 1, closedSessionCount: 1 }),
      );
      const driver = await startAt(project, harness);
      await driver.ensureSession();
      const panel = await openPanel(driver);
      listWorktrees.mockResolvedValueOnce({
        repoRoot: project,
        currentCheckoutRoot: project,
        bare: false,
        worktrees: [],
      });

      panel.handleInput(DOWN);
      panel.handleInput(CTRL_X);
      const prompt = await choose(driver, [DOWN, ENTER]);

      expect(prompt).toContain('Delete worktree fix-login?');
      expect(prompt).toContain('2 uncommitted files will be lost.');
      expect(prompt).toContain('1 commit exists only in this worktree.');
      expect(prompt).toContain(
        '1 earlier session worked here. Their conversation history stays available.',
      );
      expect(inspectWorktreeRemoval).toHaveBeenCalledWith({
        repoRoot: project,
        path: worktree,
        deleteBranch: false,
        excludeSessionId: 'ses-1',
      });
      await vi.waitFor(() => {
        expect(panelText(driver)).toContain('Deleted fix-login.');
      });
      expect(removeWorktree).toHaveBeenCalledWith({
        repoRoot: project,
        path: worktree,
        deleteBranch: false,
        discard: { uncommittedFiles: 2, uniqueCommits: 1 },
        excludeSessionId: 'ses-1',
      });
      expect(panelText(driver)).not.toContain('  fix-login');
    });

    it('removes a worktree optimistically without blocking and rolls back if background deletion fails', async () => {
      const project = tempDir('kimi-location-project-');
      const worktree = tempDir('kimi-location-worktree-');
      const { harness, inspectWorktreeRemoval, removeWorktree } = worktreeHarness(project, worktree);
      inspectWorktreeRemoval.mockResolvedValue(removalCheck(worktree, { hasSubmodules: true }));

      let rejectRemove!: (error: Error) => void;
      removeWorktree.mockImplementationOnce(
        () =>
          new Promise<void>((_resolve, reject) => {
            rejectRemove = reject;
          }),
      );

      const driver = await startAt(project, harness);
      await driver.ensureSession();
      const panel = await openPanel(driver);

      panel.handleInput(DOWN);
      panel.handleInput(CTRL_X);
      const prompt = await choose(driver, [DOWN, ENTER]);
      expect(prompt).toContain('Contains git submodules. Force delete is required.');
      expect(prompt).toContain('Force delete worktree');

      expect(panelText(driver)).toContain('Deleting fix-login…');
      expect(panelText(driver)).not.toContain('  fix-login');
      expect(removeWorktree).toHaveBeenCalledWith({
        repoRoot: project,
        path: worktree,
        deleteBranch: false,
        discard: { uncommittedFiles: 0, uniqueCommits: 0 },
        force: true,
        excludeSessionId: 'ses-1',
      });

      rejectRemove(
        new KimiError(ErrorCodes.WORKTREE_GIT_FAILED, 'Could not remove the worktree.', {
          details: { stderr: 'permission denied' },
        }),
      );
      await vi.waitFor(() => {
        expect(panelText(driver)).toContain('permission denied');
      });
      expect(panelText(driver)).toContain('fix-login');

      let resolveSecond!: () => void;
      removeWorktree.mockImplementationOnce(
        () =>
          new Promise<void>((resolve) => {
            resolveSecond = resolve;
          }),
      );
      panel.handleInput(DOWN);
      panel.handleInput(CTRL_X);
      await choose(driver, [DOWN, ENTER]);

      panel.handleInput('\u001B');
      expect(slot(driver, WorktreePanelComponent)).toBeUndefined();

      let stopped = false;
      const stopping = (driver as unknown as { stop(): Promise<void> }).stop().then(() => {
        stopped = true;
      });
      await Promise.resolve();
      await Promise.resolve();
      expect(stopped).toBe(false);
      expect(harness.close).not.toHaveBeenCalled();

      resolveSecond();
      await stopping;
      expect(harness.close).toHaveBeenCalledOnce();
      expect(transcriptText(driver)).toContain('Deleted fix-login.');
    });

    it('resolves relative startup --add-dir against the launch checkout before a sessionless /worktree switch', async () => {
      const project = tempDir('kimi-location-project-');
      const worktree = tempDir('kimi-location-worktree-');
      const { harness } = worktreeHarness(project, worktree);
      const driver = makeDriver(harness, {
        ...makeStartupInput({ model: 'k2' }),
        additionalDirs: ['../shared', '~/team-dir'],
        workDir: project,
        projectRoot: project,
        isGitRepo: true,
      }) as LocationDriver;
      await driver.initMainTui();

      const panel = await openPanel(driver);
      panel.handleInput(DOWN);
      panel.handleInput(ENTER);
      await vi.waitFor(() => {
        expect(driver.state.appState.workDir).toBe(worktree);
      });

      await driver.ensureSession();
      expect(harness.createSession).toHaveBeenCalledWith(
        expect.objectContaining({
          workDir: worktree,
          additionalDirs: [resolve(project, '..', 'shared').replaceAll('\\', '/'), '~/team-dir'],
        }),
      );
    });

    it('switches to a local worktree without probing a broken remote default environment', async () => {
      const project = tempDir('kimi-location-project-');
      const worktree = tempDir('kimi-location-worktree-');
      const { harness } = worktreeHarness(project, worktree);
      const driver = await startAt(project, harness);
      await driver.ensureSession();

      harness.resolveSessionEnvironment.mockImplementation(
        async (input: { workDir?: string; environmentId?: string }) => {
          if (input.environmentId !== 'local') {
            throw new Error('Remote environment dev-box has no defaultCwd');
          }
          return { environmentId: 'local', cwd: input.workDir };
        },
      );

      const panel = await openPanel(driver);
      panel.handleInput(DOWN);
      panel.handleInput(ENTER);

      await vi.waitFor(() => {
        expect(transcriptText(driver)).toContain('Now working in worktree fix-login');
      });
      expect(driver.state.appState.workDir).toBe(worktree);
      expect(harness.createSession).toHaveBeenLastCalledWith(
        expect.objectContaining({ workDir: worktree, environmentId: 'local' }),
      );
    });

    it('refuses to delete a worktree that another window has open', async () => {
      const project = tempDir('kimi-location-project-');
      const worktree = tempDir('kimi-location-worktree-');
      const { harness, inspectWorktreeRemoval, removeWorktree } = worktreeHarness(project, worktree);
      inspectWorktreeRemoval.mockResolvedValueOnce(
        removalCheck(worktree, { openSessionIds: ['ses-9'] }),
      );
      removeWorktree.mockRejectedValue(
        new KimiError(ErrorCodes.WORKTREE_IN_USE, 'The worktree is in use.', {
          details: { path: worktree, openSessionIds: ['ses-9'] },
        }),
      );
      const driver = await startAt(project, harness);
      const panel = await openPanel(driver);

      panel.handleInput(DOWN);
      panel.handleInput(CTRL_X);
      await vi.waitFor(() => {
        expect(panelText(driver)).toContain('fix-login is open in another Kimi Code window.');
      });
      expect(slot(driver, ChoicePickerComponent)).toBeUndefined();

      panel.handleInput(CTRL_X);
      await choose(driver, [DOWN, ENTER]);
      await vi.waitFor(() => {
        expect(removeWorktree).toHaveBeenCalledOnce();
      });
      await vi.waitFor(() => {
        expect(panelText(driver)).toContain('fix-login is open in another Kimi Code window.');
      });
      expect(panelText(driver)).toContain('fix-login');
    });

    it('resumes a same-project session from /sessions even when its directory was deleted and resolveSessionEnvironment rejects missing paths', async () => {
      const project = tempDir('kimi-missing-resume-project-');
      const missingDir = join(project, 'deleted-worktree');
      const resumed = makeSession({ id: 'ses-missing' });
      const listSessionsPage = vi.fn(async () => ({
        items: [
          {
            id: 'ses-missing',
            title: 'Deleted worktree session',
            workDir: missingDir,
            projectWorkDir: project,
            updatedAt: Date.now(),
          },
        ],
        nextCursor: undefined,
      }));
      const harness = makeHarness(makeSession({ id: 'ses-current' }), {
        listSessionsPage,
        resumeSession: vi.fn(async () => resumed),
        resolveSessionEnvironment: vi.fn(async (input: { workDir: string }) => {
          if (input.workDir === missingDir) {
            throw new Error(`Working directory does not exist: ${missingDir}`);
          }
          return { environmentId: 'local' };
        }),
        resolveWorkLocation: vi.fn(async (cwd: string) => ({
          cwd,
          projectRoot: project,
          isGitRepo: true,
        })),
      });
      const driver = await startAt(project, harness, {}, { projectRoot: project, isGitRepo: true });
      await (driver as unknown as { showSessionPicker(): Promise<void> }).showSessionPicker();

      const picker = driver.state.editorContainer.children[0] as { handleInput(data: string): void };
      picker.handleInput(ENTER);

      await vi.waitFor(() => {
        expect(driver.state.appState.sessionId).toBe('ses-missing');
      });
      expect(driver.state.appState.workDir).toBe(missingDir);
      expect(transcriptText(driver)).toContain('no longer exists');

      await driver.fetchSessions('project');
      expect(listSessionsPage).toHaveBeenLastCalledWith(
        expect.objectContaining({ workDir: project, scope: 'project' }),
      );
    });

    it('forces -w startup onto the local environment even when config defaults to a remote environment', async () => {
      const project = tempDir('kimi-wt-local-env-');
      const harness = makeHarness(makeSession({ id: 'ses-local' }), {
        resolveSessionEnvironment: vi.fn(async (input: { environmentId?: string }) => ({
          environmentId: input.environmentId ?? 'dev-box',
          cwd: input.environmentId === 'local' ? project : '/remote/work',
        })),
      });
      const driver = await startAt(
        project,
        harness,
        { worktree: 'fix-login' },
        { projectRoot: project, isGitRepo: true },
      );

      expect(harness.resolveSessionEnvironment).toHaveBeenCalledWith(
        expect.objectContaining({ environmentId: 'local' }),
      );
      expect(harness.createSession).not.toHaveBeenCalled();

      await driver.ensureSession();
      expect(harness.createSession).toHaveBeenCalledWith(
        expect.objectContaining({ environmentId: 'local' }),
      );
    });

    it('keeps the latest tab sessions when an earlier slower tab query resolves later', async () => {
      const project = tempDir('kimi-tab-race-project-');
      let resolveProject!: (page: { items: Array<{ id: string; title: string; workDir: string; updatedAt: number }>; nextCursor?: string }) => void;
      const projectPage = new Promise<{
        items: Array<{ id: string; title: string; workDir: string; updatedAt: number }>;
        nextCursor?: string;
      }>((resolvePromise) => {
        resolveProject = resolvePromise;
      });
      const harness = makeHarness(makeSession({ id: 'ses-current' }), {
        listSessionsPage: vi.fn(async (input: { workDir?: string; scope?: string }) => {
          if (input.scope === 'project') return projectPage;
          if (input.workDir === undefined) {
            return {
              items: [{ id: 'ses-all', title: 'All tab item', workDir: '/tmp/other', updatedAt: Date.now() }],
              nextCursor: 'cursor-all',
            };
          }
          return {
            items: [{ id: 'ses-cwd', title: 'Cwd tab item', workDir: project, updatedAt: Date.now() }],
            nextCursor: undefined,
          };
        }),
      });
      const driver = await startAt(project, harness, {}, { projectRoot: project, isGitRepo: true });
      await (driver as unknown as { showSessionPicker(): Promise<void> }).showSessionPicker();

      const selectScope = (
        driver as unknown as {
          selectSessionPickerScope(scope: 'cwd' | 'project' | 'all', id: string): Promise<void>;
        }
      ).selectSessionPickerScope.bind(driver);

      const staleProject = selectScope('project', 'ses-cwd');
      const newerAll = selectScope('all', 'ses-cwd');
      await newerAll;
      expect(driver.state.sessionsScope).toBe('all');
      expect(driver.state.sessions.map((row) => row.id)).toEqual(['ses-all']);
      expect(driver.state.sessionsNextCursor).toBe('cursor-all');

      resolveProject({
        items: [{ id: 'ses-project-stale', title: 'Stale project item', workDir: project, updatedAt: Date.now() }],
        nextCursor: 'cursor-project-stale',
      });
      await staleProject;

      expect(driver.state.sessionsScope).toBe('all');
      expect(driver.state.sessions.map((row) => row.id)).toEqual(['ses-all']);
      expect(driver.state.sessionsNextCursor).toBe('cursor-all');
      expect(driver.state.loadingSessions).toBe(false);
    });

    it('drops stale pagination pages when the tab switches while sessionLocationTags is resolving', async () => {
      const project = tempDir('kimi-page-race-project-');
      const wtDir = join(project, 'wt-a');
      mkdirSync(wtDir);
      let resolveTag!: (loc: { cwd: string; projectRoot: string; isGitRepo: boolean }) => void;
      const tagPromise = new Promise<{ cwd: string; projectRoot: string; isGitRepo: boolean }>((resolvePromise) => {
        resolveTag = resolvePromise;
      });
      const harness = makeHarness(makeSession({ id: 'ses-current' }), {
        listSessionsPage: vi.fn(async (input: { workDir?: string; scope?: string; before?: string }) => {
          if (input.scope === 'project' && input.before === 'cursor-p1') {
            return {
              items: [{ id: 'ses-project-p2', title: 'Project page 2', workDir: wtDir, updatedAt: Date.now() }],
              nextCursor: 'cursor-p2',
            };
          }
          if (input.scope === 'project') {
            return {
              items: [{ id: 'ses-project-p1', title: 'Project page 1', workDir: project, updatedAt: Date.now() }],
              nextCursor: 'cursor-p1',
            };
          }
          if (input.workDir === undefined) {
            return {
              items: [{ id: 'ses-all-1', title: 'All page 1', workDir: '/tmp/other', updatedAt: Date.now() }],
              nextCursor: 'cursor-all-1',
            };
          }
          return {
            items: [{ id: 'ses-cwd-1', title: 'Cwd page 1', workDir: project, updatedAt: Date.now() }],
            nextCursor: undefined,
          };
        }),
        resolveWorkLocation: vi.fn(async (cwd: string) => {
          if (cwd === wtDir) return tagPromise;
          return { cwd, projectRoot: project, isGitRepo: true };
        }),
      });
      const driver = await startAt(project, harness, {}, { projectRoot: project, isGitRepo: true });
      await (driver as unknown as { showSessionPicker(): Promise<void> }).showSessionPicker();

      const internal = driver as unknown as {
        selectSessionPickerScope(scope: 'cwd' | 'project' | 'all', id: string): Promise<void>;
        fetchMoreSessions(): Promise<boolean>;
      };
      await internal.selectSessionPickerScope('project', 'ses-cwd-1');
      const paging = internal.fetchMoreSessions();
      await vi.waitFor(() => {
        expect(harness.resolveWorkLocation).toHaveBeenCalledWith(wtDir);
      });

      await internal.selectSessionPickerScope('all', 'ses-project-p1');
      resolveTag({ cwd: wtDir, projectRoot: project, isGitRepo: true });
      await expect(paging).resolves.toBe(false);

      expect(driver.state.sessionsScope).toBe('all');
      expect(driver.state.sessions.map((row) => row.id)).toEqual(['ses-all-1']);
      expect(driver.state.sessionsNextCursor).toBe('cursor-all-1');
    });

    it('ignores pagination triggered from the previous tab while a scope switch is in flight', async () => {
      const project = tempDir('kimi-scope-race-project-');
      let resolveProject!: (page: { items: unknown[]; nextCursor?: string }) => void;
      const listSessionsPage = vi.fn(
        (input: { workDir?: string; scope?: string; before?: string }) => {
          if (input.scope === 'project') {
            return new Promise<{ items: unknown[]; nextCursor?: string }>((resolve) => {
              resolveProject = resolve;
            });
          }
          if (input.before === 'cursor-cwd-1') {
            return Promise.resolve({
              items: [{ id: 'ses-cwd-2', title: 'Cwd page 2', workDir: project, updatedAt: 1 }],
              nextCursor: undefined,
            });
          }
          return Promise.resolve({
            items: [{ id: 'ses-cwd-1', title: 'Cwd page 1', workDir: project, updatedAt: 2 }],
            nextCursor: 'cursor-cwd-1',
          });
        },
      );
      const harness = makeHarness(makeSession({ id: 'ses-current' }), { listSessionsPage });
      const driver = await startAt(project, harness, {}, { projectRoot: project, isGitRepo: true });
      await (driver as unknown as { showSessionPicker(): Promise<void> }).showSessionPicker();

      const oldPicker = driver.state.editorContainer.children[0] as { handleInput(data: string): void };
      oldPicker.handleInput('\t');
      await vi.waitFor(() => {
        expect(resolveProject).toBeDefined();
      });

      oldPicker.handleInput('\u001B[B');
      resolveProject({
        items: [{ id: 'ses-project-1', title: 'Project page 1', workDir: project, updatedAt: 3 }],
        nextCursor: undefined,
      });
      await vi.waitFor(() => {
        expect(driver.state.sessionsScope).toBe('project');
      });

      expect(driver.state.sessions.map((row) => row.id)).toEqual(['ses-project-1']);
      expect(listSessionsPage).not.toHaveBeenCalledWith(
        expect.objectContaining({ before: 'cursor-cwd-1' }),
      );
    });

    it('rolls back appState and reports an error when switching to a vanished worktree fails', async () => {
      const project = tempDir('kimi-switch-rollback-project-');
      const vanished = join(project, 'vanished-wt');
      const { harness } = worktreeHarness(project, vanished);
      harness.resolveSessionEnvironment.mockImplementation(async (options) => {
        if (options.workDir === vanished) {
          throw new Error(`Working directory does not exist: ${vanished}`);
        }
        return { environmentId: 'local', cwd: options.environmentCwd };
      });
      const driver = await startAt(project, harness, {}, { projectRoot: project, isGitRepo: true });
      await driver.ensureSession();

      const switched = await (
        driver as unknown as {
          startSessionAt(location: { cwd: string; projectRoot: string; isGitRepo: boolean; worktree: { root: string; name: string; repoRoot: string } }): Promise<boolean>;
        }
      ).startSessionAt({
        cwd: vanished,
        projectRoot: project,
        isGitRepo: true,
        worktree: { root: vanished, name: 'vanished-wt', repoRoot: project },
      });

      expect(switched).toBe(false);
      expect(driver.state.appState.workDir).toBe(project);
      expect(driver.state.appState.worktree).toBeUndefined();
      expect(transcriptText(driver)).toContain(`Working directory does not exist: ${vanished}`);
    });

    it('keeps the previous /sessions tab and rows when a scope query fails', async () => {
      const project = tempDir('kimi-scope-fail-project-');
      const harness = makeHarness(makeSession({ id: 'ses-current' }), {
        listSessionsPage: vi.fn(async (input: { workDir?: string; scope?: string }) => {
          if (input.scope === 'project') {
            throw new Error('Project index unavailable');
          }
          return {
            items: [{ id: 'ses-cwd-only', title: 'Cwd session', workDir: project, updatedAt: Date.now() }],
            nextCursor: 'cursor-cwd',
          };
        }),
      });
      const driver = await startAt(project, harness, {}, { projectRoot: project, isGitRepo: true });
      await (driver as unknown as { showSessionPicker(): Promise<void> }).showSessionPicker();

      expect(driver.state.sessionsScope).toBe('cwd');
      expect(driver.state.sessions.map((row) => row.id)).toEqual(['ses-cwd-only']);
      expect(driver.state.sessionsNextCursor).toBe('cursor-cwd');

      await (
        driver as unknown as {
          selectSessionPickerScope(scope: 'cwd' | 'project' | 'all', id: string): Promise<void>;
        }
      ).selectSessionPickerScope('project', 'ses-cwd-only');

      expect(driver.state.sessionsScope).toBe('cwd');
      expect(driver.state.sessions.map((row) => row.id)).toEqual(['ses-cwd-only']);
      expect(driver.state.sessionsNextCursor).toBe('cursor-cwd');
      expect(transcriptText(driver)).toContain('Failed to load project sessions.');
    });

    it('rolls back appState and closes the resumed session when cross-worktree applyWorkLocation fails', async () => {
      const project = tempDir('kimi-resume-rollback-project-');
      const targetDir = join(project, 'wt-target');
      mkdirSync(targetDir);
      const current = makeSession({ id: 'ses-current' });
      const resumed = makeSession({ id: 'ses-resumed' });
      const harness = makeHarness(current, {
        resumeSession: vi.fn(async () => resumed),
      });
      const driver = await startAt(project, harness, {}, { projectRoot: project, isGitRepo: true });
      await driver.ensureSession();
      vi.spyOn(
        driver as unknown as { refreshSkillCommands: () => Promise<void> },
        'refreshSkillCommands',
      ).mockRejectedValueOnce(new Error(`Skills reload failed for ${targetDir}`));

      const ok = await (
        driver as unknown as {
          resumeSession(
            id: string,
            plan: {
              kind: 'switch';
              location: { cwd: string; projectRoot: string; isGitRepo: boolean; worktree: { root: string; name: string; repoRoot: string } };
              missing: boolean;
            },
          ): Promise<boolean>;
        }
      ).resumeSession('ses-resumed', {
        kind: 'switch',
        location: {
          cwd: targetDir,
          projectRoot: project,
          isGitRepo: true,
          worktree: { root: targetDir, name: 'wt-target', repoRoot: project },
        },
        missing: false,
      });

      expect(ok).toBe(false);
      expect(resumed.close).toHaveBeenCalledOnce();
      expect(driver.state.appState.workDir).toBe(project);
      expect(driver.state.appState.worktree).toBeUndefined();
      expect(driver.state.appState.sessionId).toBe('ses-current');
      expect(transcriptText(driver)).toContain(`Skills reload failed for ${targetDir}`);
    });

    it('skips default-environment resolution when resuming a same-project session in another directory', async () => {
      const project = tempDir('kimi-resume-skip-env-project-');
      const targetDir = join(project, 'wt-target');
      mkdirSync(targetDir);
      const current = makeSession({ id: 'ses-current' });
      const resumed = makeSession({ id: 'ses-resumed' });
      const resolveSessionEnvironment = vi.fn(async (options: { workDir?: string; environmentId?: string; environmentCwd?: string }) => {
        if (options.workDir === targetDir && options.environmentId === undefined) {
          throw new Error('Configured default remote environment is unavailable');
        }
        return { environmentId: 'local', cwd: options.environmentCwd };
      });
      const harness = makeHarness(current, {
        resumeSession: vi.fn(async () => resumed),
        resolveSessionEnvironment,
      });
      const driver = await startAt(project, harness, {}, { projectRoot: project, isGitRepo: true });
      await driver.ensureSession();
      resolveSessionEnvironment.mockClear();

      const ok = await (
        driver as unknown as {
          resumeSession(
            id: string,
            plan: {
              kind: 'switch';
              location: { cwd: string; projectRoot: string; isGitRepo: boolean; worktree: { root: string; name: string; repoRoot: string } };
              missing: boolean;
            },
          ): Promise<boolean>;
        }
      ).resumeSession('ses-resumed', {
        kind: 'switch',
        location: {
          cwd: targetDir,
          projectRoot: project,
          isGitRepo: true,
          worktree: { root: targetDir, name: 'wt-target', repoRoot: project },
        },
        missing: false,
      });

      expect(ok).toBe(true);
      expect(resolveSessionEnvironment).not.toHaveBeenCalled();
      expect(driver.state.appState.workDir).toBe(targetDir);
      expect(driver.state.appState.sessionId).toBe('ses-resumed');
    });

    it('falls back to projectRoot in /worktree and lets the user switch back to source when active workDir is missing', async () => {
      const project = tempDir('kimi-missing-wt-panel-project-');
      const missingWt = join(project, 'deleted-wt');
      const otherWt = tempDir('kimi-missing-wt-panel-other-');
      const { harness, listWorktrees } = worktreeHarness(project, otherWt);
      const driver = await startAt(missingWt, harness, {}, {
        projectRoot: project,
        isGitRepo: true,
        worktree: { root: missingWt, name: 'deleted-wt', repoRoot: project },
      });

      const panel = await openPanel(driver);
      expect(listWorktrees).toHaveBeenCalledWith(project);
      expect(panelText(driver)).not.toContain('← current');

      panel.handleInput(ENTER);
      await vi.waitFor(() => {
        expect(driver.state.appState.workDir).toBe(project);
      });
      expect(driver.state.appState.worktree).toBeUndefined();
    });

    it('clears cached Cwd sessions when reopening /sessions fails after switching checkouts', async () => {
      const project = tempDir('kimi-stale-cwd-project-');
      const otherWt = tempDir('kimi-stale-cwd-wt-');
      const listSessionsPage = vi.fn(async (input: { workDir?: string }) => {
        if (input.workDir === otherWt) {
          throw new Error('Session index unreadable');
        }
        return {
          items: [{ id: 'ses-from-a', title: 'Checkout A session', workDir: project, updatedAt: Date.now() }],
          nextCursor: 'cursor-a',
        };
      });
      const harness = makeHarness(makeSession({ id: 'ses-current' }), { listSessionsPage });
      const driver = await startAt(project, harness, {}, { projectRoot: project, isGitRepo: true });
      await (driver as unknown as { showSessionPicker(): Promise<void> }).showSessionPicker();
      expect(driver.state.sessionsScope).toBe('cwd');
      expect(driver.state.sessions.map((row) => row.id)).toEqual(['ses-from-a']);

      await (
        driver as unknown as {
          startSessionAt(location: { cwd: string; projectRoot: string; isGitRepo: boolean; worktree: { root: string; name: string; repoRoot: string } }): Promise<boolean>;
        }
      ).startSessionAt({
        cwd: otherWt,
        projectRoot: project,
        isGitRepo: true,
        worktree: { root: otherWt, name: 'wt-b', repoRoot: project },
      });

      await (driver as unknown as { showSessionPicker(): Promise<void> }).showSessionPicker();
      expect(driver.state.sessionsScope).toBe('cwd');
      expect(driver.state.sessions).toEqual([]);
      expect(driver.state.sessionsNextCursor).toBeUndefined();
      expect(transcriptText(driver)).toContain('Failed to load sessions.');
    });

    it('falls back to the worktree root instead of following an escaping directory symlink', async () => {
      const project = tempDir('kimi-symlink-project-');
      const worktree = tempDir('kimi-symlink-worktree-');
      const outside = tempDir('kimi-symlink-outside-');
      const projectLink = join(project, 'link-out');
      const worktreeLink = join(worktree, 'link-out');
      symlinkSync(outside, projectLink, 'dir');
      symlinkSync(outside, worktreeLink, 'dir');
      const { harness } = worktreeHarness(project, worktree);
      const driver = await startAt(projectLink, harness, {}, { projectRoot: project, isGitRepo: true });
      await driver.ensureSession();

      const panel = await openPanel(driver);
      panel.handleInput(DOWN);
      panel.handleInput(ENTER);
      await vi.waitFor(() => {
        expect(driver.state.appState.workDir).toBe(worktree);
      });
      expect(driver.state.appState.worktree).toEqual({
        root: worktree,
        name: 'fix-login',
        repoRoot: project,
      });
    });

    it('falls back to the existing project root when replacing a deleted missing-directory session or running /new', async () => {
      const project = tempDir('kimi-missing-fallback-project-');
      const missingDir = join(project, 'deleted-wt');
      const initial = makeSession({ id: 'ses-initial' });
      const resumed = makeSession({ id: 'ses-missing' });
      const replacement = makeSession({ id: 'ses-replacement' });
      const deleteSession = vi.fn(async () => {});
      const harness = makeHarness(initial, {
        resumeSession: vi.fn(async () => resumed),
        deleteSession,
        createSession: vi.fn(async () => replacement),
        resolveWorkLocation: vi.fn(async (cwd: string) => ({
          cwd,
          projectRoot: project,
          isGitRepo: true,
        })),
        resolveSessionEnvironment: vi.fn(async (options: { workDir?: string; environmentCwd?: string }) => {
          if (options.workDir === missingDir) {
            throw new Error(`Working directory does not exist: ${missingDir}`);
          }
          return { environmentId: 'local', cwd: options.environmentCwd };
        }),
      });
      const driver = await startAt(project, harness, {}, { projectRoot: project, isGitRepo: true });
      await driver.ensureSession();

      const internal = driver as unknown as {
        resumeSession(
          id: string,
          plan: {
            kind: 'switch';
            location: { cwd: string; projectRoot: string; isGitRepo: boolean };
            missing: boolean;
          },
        ): Promise<boolean>;
        deleteSessionFromPicker(row: SessionRow): Promise<void>;
      };
      await expect(
        internal.resumeSession('ses-missing', {
          kind: 'switch',
          location: { cwd: missingDir, projectRoot: project, isGitRepo: true },
          missing: true,
        }),
      ).resolves.toBe(true);
      expect(driver.state.appState.workDir).toBe(missingDir);

      await internal.deleteSessionFromPicker({
        id: 'ses-missing',
        title: 'Missing dir session',
        work_dir: missingDir,
        updated_at: Date.now(),
        missing: true,
      });

      expect(deleteSession).toHaveBeenCalledWith('ses-missing');
      expect(driver.state.appState.workDir).toBe(project);
      expect(driver.state.appState.sessionId).toBe('ses-replacement');
      expect(harness.createSession).toHaveBeenLastCalledWith(
        expect.objectContaining({ workDir: project, environmentId: 'local' }),
      );
    });

    it('preserves remote environment binding when deleting a current remote session whose local workDir is missing', async () => {
      const project = tempDir('kimi-remote-missing-project-');
      const missingDir = join(project, 'deleted-wt');
      const initial = makeSession({ id: 'ses-initial' });
      const remoteResumed = makeSession({
        id: 'ses-remote-missing',
        getEnvironment: vi.fn(async () => ({
          environmentId: 'ssh-dev',
          cwd: '/srv/app',
        })),
      });
      const replacement = makeSession({
        id: 'ses-remote-replacement',
        getEnvironment: vi.fn(async () => ({
          environmentId: 'ssh-dev',
          cwd: '/srv/app',
        })),
      });
      const deleteSession = vi.fn(async () => {});
      const harness = makeHarness(initial, {
        resumeSession: vi.fn(async () => remoteResumed),
        deleteSession,
        createSession: vi.fn(async () => replacement),
        resolveWorkLocation: vi.fn(async (cwd: string) => ({
          cwd,
          projectRoot: project,
          isGitRepo: true,
        })),
      });
      const driver = await startAt(project, harness, {}, { projectRoot: project, isGitRepo: true });
      await driver.ensureSession();

      const internal = driver as unknown as {
        resumeSession(
          id: string,
          plan: {
            kind: 'switch';
            location: { cwd: string; projectRoot: string; isGitRepo: boolean };
            missing: boolean;
          },
        ): Promise<boolean>;
        deleteSessionFromPicker(row: SessionRow): Promise<void>;
      };
      await expect(
        internal.resumeSession('ses-remote-missing', {
          kind: 'switch',
          location: { cwd: missingDir, projectRoot: project, isGitRepo: true },
          missing: true,
        }),
      ).resolves.toBe(true);
      driver.state.appState.environment = {
        environmentId: 'ssh-dev',
        type: 'ssh',
        status: 'ready',
        cwd: '/srv/app',
      };
      expect(driver.state.appState.workDir).toBe(missingDir);

      await internal.deleteSessionFromPicker({
        id: 'ses-remote-missing',
        title: 'Remote session with deleted local dir',
        work_dir: missingDir,
        updated_at: Date.now(),
        missing: true,
      });

      expect(deleteSession).toHaveBeenCalledWith('ses-remote-missing');
      expect(driver.state.appState.workDir).toBe(missingDir);
      expect(driver.state.appState.sessionId).toBe('ses-remote-replacement');
      expect(harness.createSession).toHaveBeenLastCalledWith(
        expect.objectContaining({
          environmentId: 'ssh-dev',
          environmentCwd: '/srv/app',
        }),
      );
    });

    it('preserves remote environment binding when running /new on a remote session whose local workDir is missing', async () => {
      const project = tempDir('kimi-remote-new-project-');
      const missingDir = join(project, 'deleted-wt');
      const remoteSession = makeSession({
        id: 'ses-remote-current',
        getEnvironment: vi.fn(async () => ({
          environmentId: 'ssh-dev',
          cwd: '/srv/app',
        })),
      });
      const replacement = makeSession({
        id: 'ses-remote-new',
        getEnvironment: vi.fn(async () => ({
          environmentId: 'ssh-dev',
          cwd: '/srv/app',
        })),
      });
      const harness = makeHarness(remoteSession, {
        resumeSession: vi.fn(async () => remoteSession),
        createSession: vi.fn(async () => replacement),
      });
      const driver = await startAt(project, harness, {}, { projectRoot: project, isGitRepo: true });
      await driver.ensureSession();
      const internal = driver as unknown as {
        resumeSession(
          id: string,
          plan: {
            kind: 'switch';
            location: { cwd: string; projectRoot: string; isGitRepo: boolean };
            missing: boolean;
          },
        ): Promise<boolean>;
        createNewSession(): Promise<void>;
      };
      await expect(
        internal.resumeSession('ses-remote-current', {
          kind: 'switch',
          location: { cwd: missingDir, projectRoot: project, isGitRepo: true },
          missing: true,
        }),
      ).resolves.toBe(true);
      driver.state.appState.environment = {
        environmentId: 'ssh-dev',
        type: 'ssh',
        status: 'ready',
        cwd: '/srv/app',
      };

      await internal.createNewSession();

      expect(driver.state.appState.workDir).toBe(missingDir);
      expect(driver.state.appState.sessionId).toBe('ses-remote-new');
      expect(harness.createSession).toHaveBeenLastCalledWith(
        expect.objectContaining({
          environmentId: 'ssh-dev',
          environmentCwd: '/srv/app',
        }),
      );
    });

    it('reports an error instead of falling back to local when deleting a current remote session with no cwd', async () => {
      const project = tempDir('kimi-remote-err-project-');
      const missingDir = join(project, 'deleted-wt');
      const initial = makeSession({ id: 'ses-initial' });
      const brokenRemote = makeSession({
        id: 'ses-remote-broken',
        getEnvironment: vi.fn(async () => ({
          environmentId: 'ssh-dev',
          cwd: undefined,
        })),
      });
      const createSession = vi.fn(async () => initial);
      const harness = makeHarness(initial, {
        resumeSession: vi.fn(async () => brokenRemote),
        deleteSession: vi.fn(async () => {}),
        createSession,
      });
      const driver = await startAt(project, harness, {}, { projectRoot: project, isGitRepo: true });
      await driver.ensureSession();
      createSession.mockClear();

      const internal = driver as unknown as {
        resumeSession(
          id: string,
          plan: {
            kind: 'switch';
            location: { cwd: string; projectRoot: string; isGitRepo: boolean };
            missing: boolean;
          },
        ): Promise<boolean>;
        deleteSessionFromPicker(row: SessionRow): Promise<void>;
      };
      await expect(
        internal.resumeSession('ses-remote-broken', {
          kind: 'switch',
          location: { cwd: missingDir, projectRoot: project, isGitRepo: true },
          missing: true,
        }),
      ).resolves.toBe(true);
      driver.state.appState.environment = {
        environmentId: 'ssh-dev',
        type: 'ssh',
        status: 'ready',
      };

      await internal.deleteSessionFromPicker({
        id: 'ses-remote-broken',
        title: 'Broken remote session',
        work_dir: missingDir,
        updated_at: Date.now(),
        missing: true,
      });

      expect(createSession).not.toHaveBeenCalled();
      expect(driver.state.appState.workDir).toBe(missingDir);
      expect(transcriptText(driver)).toContain('Failed to start a new session');
    });
  });

  describe('leaving a Kimi worktree', () => {
    interface ExitDriver extends LocationDriver {
      handleUserInput(text: string): void;
      readonly worktreeExit: { readonly outcome?: { readonly kind: string } };
      readonly sessionEventHandler: {
        readonly backgroundTasks: Map<string, { readonly status: 'running' | 'completed' }>;
      };
      mountEditorReplacement(panel: Component & Focusable): void;
    }

    async function startInWorktree(
      removal: { uncommittedFiles: number },
      options: { readonly mockStop?: boolean } = {},
    ) {
      onTestFinished(() => {
        setExperimentalFeatures([]);
      });
      const project = tempDir('kimi-exit-project-');
      const worktree = tempDir('kimi-exit-worktree-');
      const inspectWorktreeRemoval = vi.fn(async () => ({
        path: worktree,
        missing: false,
        branch: undefined,
        uniqueCommits: 0,
        openSessionIds: [],
        closedSessionCount: 0,
        ...removal,
      }));
      const removeWorktree = vi.fn(async (_input: unknown) => {});
      const session = makeSession({ id: 'ses-new' });
      const harness = makeHarness(session, {
        inspectWorktreeRemoval,
        removeWorktree,
      });
      const driver = makeDriver(harness, {
        ...makeStartupInput({ model: 'k2' }),
        workDir: worktree,
        projectRoot: project,
        isGitRepo: true,
        worktree: { root: worktree, name: 'wt', repoRoot: project },
      }) as ExitDriver;
      await driver.initMainTui();
      const stop =
        options.mockStop === false
          ? vi.spyOn(driver, 'stop')
          : vi.spyOn(driver, 'stop').mockResolvedValue(undefined);
      const mount = vi.spyOn(driver, 'mountEditorReplacement');
      return {
        harness,
        session,
        inspectWorktreeRemoval,
        removeWorktree,
        driver,
        worktree,
        stop,
        mount,
      };
    }

    it('asks on /exit, and Ctrl+C in the dialog keeps the worktree and exits', async () => {
      const { removeWorktree, driver, stop, mount } = await startInWorktree({ uncommittedFiles: 1 });

      driver.handleUserInput('/exit');
      await vi.waitFor(() => {
        expect(mount).toHaveBeenCalled();
      });
      const dialog = mount.mock.calls[0]![0];
      expect(stripVTControlCharacters(dialog.render(100).join('\n'))).toContain('Leaving worktree wt');
      expect(stop).not.toHaveBeenCalled();

      dialog.handleInput?.('\u0003');
      await vi.waitFor(() => {
        expect(stop).toHaveBeenCalledOnce();
      });
      expect(removeWorktree).not.toHaveBeenCalled();
      expect(driver.worktreeExit.outcome?.kind).toBe('kept');
    });

    it('asks on /exit even for an untouched worktree, and deletes after closing the session when chosen', async () => {
      const { harness, session, removeWorktree, driver, worktree, stop, mount } =
        await startInWorktree({ uncommittedFiles: 0 }, { mockStop: false });
      const order: string[] = [];
      session.close.mockImplementation(async () => {
        order.push('session.close');
      });
      removeWorktree.mockImplementation(async () => {
        order.push('removeWorktree');
      });
      harness.close.mockImplementation(async () => {
        order.push('harness.close');
      });
      await driver.createNewSession();

      driver.handleUserInput('/exit');
      await vi.waitFor(() => {
        expect(mount).toHaveBeenCalled();
      });
      const dialog = mount.mock.calls[0]![0];
      expect(stripVTControlCharacters(dialog.render(100).join('\n'))).toContain('Leaving worktree wt');
      expect(stop).not.toHaveBeenCalled();

      dialog.handleInput?.('\u001B[B');
      dialog.handleInput?.('\r');
      await vi.waitFor(() => {
        expect(harness.close).toHaveBeenCalledOnce();
      });
      expect(stop).toHaveBeenCalledOnce();
      expect(removeWorktree).toHaveBeenCalledWith(
        expect.objectContaining({ path: worktree, excludeSessionId: 'ses-new' }),
      );
      expect(order).toEqual(['session.close', 'removeWorktree', 'harness.close']);
      expect(driver.worktreeExit.outcome?.kind).toBe('deleted');
    });

    it('quiesces the active session before deleting the current worktree when a background task is running', async () => {
      const { harness, session, removeWorktree, driver, worktree, mount } = await startInWorktree(
        { uncommittedFiles: 0 },
        { mockStop: false },
      );
      const order: string[] = [];
      let finishClose!: () => void;
      session.close.mockImplementation(
        () =>
          new Promise<void>((resolve) => {
            order.push('session.close:start');
            finishClose = () => {
              order.push('session.close:done');
              resolve();
            };
          }),
      );
      removeWorktree.mockImplementation(async () => {
        order.push('removeWorktree');
      });
      harness.close.mockImplementation(async () => {
        order.push('harness.close');
      });
      await driver.ensureSession();
      driver.sessionEventHandler.backgroundTasks.set('bg-1', { status: 'running' });

      driver.handleUserInput('/exit');
      await vi.waitFor(() => {
        expect(mount).toHaveBeenCalled();
      });
      const dialog = mount.mock.calls[0]![0];
      const text = stripVTControlCharacters(dialog.render(100).join('\n'));
      expect(text).toContain('Leaving worktree wt');
      expect(text).toContain('1 background task is still running and will be stopped.');

      dialog.handleInput?.('\u001B[B');
      dialog.handleInput?.('\r');
      await vi.waitFor(() => {
        expect(order).toEqual(['session.close:start']);
      });
      expect(removeWorktree).not.toHaveBeenCalled();

      finishClose();
      await vi.waitFor(() => {
        expect(harness.close).toHaveBeenCalledOnce();
      });
      expect(removeWorktree).toHaveBeenCalledWith(
        expect.objectContaining({ path: worktree, excludeSessionId: 'ses-new' }),
      );
      expect(order).toEqual([
        'session.close:start',
        'session.close:done',
        'removeWorktree',
        'harness.close',
      ]);
      expect(driver.worktreeExit.outcome?.kind).toBe('deleted');
    });

    it('updates the spinning footer hint across shutdown hooks and worktree deletion stages', async () => {
      const { harness, session, removeWorktree, driver, mount } = await startInWorktree(
        { uncommittedFiles: 0 },
        { mockStop: false },
      );
      let finishClose!: () => void;
      let finishRemove!: () => void;
      let finishHarness!: () => void;
      session.close.mockImplementation(
        () =>
          new Promise<void>((resolve) => {
            finishClose = resolve;
          }),
      );
      removeWorktree.mockImplementation(
        () =>
          new Promise<void>((resolve) => {
            finishRemove = resolve;
          }),
      );
      harness.close.mockImplementation(
        () =>
          new Promise<void>((resolve) => {
            finishHarness = resolve;
          }),
      );
      await driver.ensureSession();

      driver.handleUserInput('/exit');
      await vi.waitFor(() => {
        expect(mount).toHaveBeenCalled();
      });
      const dialog = mount.mock.calls[0]![0];
      dialog.handleInput?.('\u001B[B');
      dialog.handleInput?.('\r');

      await vi.waitFor(() => {
        expect(finishClose).toBeDefined();
      });
      expect(stripVTControlCharacters(driver.state.footer.render(160)[1] ?? '')).toMatch(
        /[⠋⠙⠹⠸⠼⠴⠦⠧⠇⠏] Shutting down… \(running shutdown hooks\)/,
      );

      finishClose();
      await vi.waitFor(() => {
        expect(finishRemove).toBeDefined();
      });
      expect(stripVTControlCharacters(driver.state.footer.render(160)[1] ?? '')).toMatch(
        /[⠋⠙⠹⠸⠼⠴⠦⠧⠇⠏] Deleting worktree wt… \(Ctrl\+C to force quit\)/,
      );

      finishRemove();
      await vi.waitFor(() => {
        expect(finishHarness).toBeDefined();
      });
      expect(stripVTControlCharacters(driver.state.footer.render(160)[1] ?? '')).toMatch(
        /[⠋⠙⠹⠸⠼⠴⠦⠧⠇⠏] Shutting down…/,
      );

      finishHarness();
      await vi.waitFor(() => {
        expect(driver.state.footer.getTransientHint()).toBeNull();
      });
      expect(driver.worktreeExit.outcome?.kind).toBe('deleted');
    });

    it('shows pending /worktree background delete progress in the footer during shutdown', async () => {
      onTestFinished(() => {
        setExperimentalFeatures([]);
      });
      const project = tempDir('kimi-bg-delete-project-');
      const otherWt = tempDir('kimi-bg-delete-other-');
      let finishRemove!: () => void;
      const removeWorktree = vi.fn(
        () =>
          new Promise<void>((resolve) => {
            finishRemove = resolve;
          }),
      );
      const session = makeSession({ id: 'ses-main' });
      const harness = makeHarness(session, {
        listWorktrees: vi.fn(async () => ({
          repoRoot: project,
          isBare: false,
          mainBranch: 'main',
          currentCheckoutRoot: project,
          worktrees: [
            {
              path: otherWt,
              name: 'fix-auth',
              managed: true,
              branch: 'feat/auth',
              head: 'abc1234',
              dirty: false,
              locked: false,
              prunable: false,
            },
          ],
        })),
        inspectWorktreeRemoval: vi.fn(async () => ({
          path: otherWt,
          missing: false,
          branch: 'feat/auth',
          uniqueCommits: 0,
          uncommittedFiles: 0,
          openSessionIds: [],
          closedSessionCount: 0,
        })),
        removeWorktree,
      });
      const driver = makeDriver(harness, {
        ...makeStartupInput({ model: 'k2' }),
        workDir: project,
        projectRoot: project,
        isGitRepo: true,
      }) as ExitDriver & { showWorktreePanel(): Promise<void> };
      await driver.initMainTui();
      const mount = vi.spyOn(driver, 'mountEditorReplacement');

      await driver.showWorktreePanel();
      const panel = mount.mock.calls[0]![0];
      panel.handleInput?.('\u001B[B');
      panel.handleInput?.('\u0018');
      await vi.waitFor(() => {
        expect(mount).toHaveBeenCalledTimes(2);
      });
      const confirm = mount.mock.calls[1]![0];
      confirm.handleInput?.('\u001B[B');
      confirm.handleInput?.('\r');
      await vi.waitFor(() => {
        expect(finishRemove).toBeDefined();
      });

      const stopPromise = driver.stop();
      await vi.waitFor(() => {
        expect(stripVTControlCharacters(driver.state.footer.render(160)[1] ?? '')).toMatch(
          /[⠋⠙⠹⠸⠼⠴⠦⠧⠇⠏] Deleting worktree fix-auth… \(Ctrl\+C to force quit\)/,
        );
      });

      finishRemove();
      await stopPromise;
      expect(driver.state.footer.getTransientHint()).toBeNull();
    });
  });
});

describe('OSC 7577 program resume lifecycle', () => {
  beforeEach(() => {
    const platform = Object.getOwnPropertyDescriptor(process, 'platform')!;
    Object.defineProperty(process, 'platform', { configurable: true, value: 'linux' });
    onTestFinished(() => {
      Object.defineProperty(process, 'platform', platform);
    });
  });

  const TEST_OSC_TOKEN = 'tui-osc-token';

  type Osc7577Event =
    | { readonly kind: 'clear' }
    | { readonly kind: 'resume'; readonly argv: readonly string[]; readonly cwd?: string };

  function createOsc7577Tui(
    harness: ReturnType<typeof makeHarness>,
    startupOverrides: Parameters<typeof makeStartupInput>[0] = { model: 'k2' },
  ) {
    const tui = new KimiTUI(harness as never, {
      ...makeStartupInput(startupOverrides),
      programResumeToken: TEST_OSC_TOKEN,
    });
    onTestFinished(() => {
      (tui as unknown as { unregisterSignalHandlers(): void }).unregisterSignalHandlers();
    });
    const writes: string[] = [];
    vi.spyOn(tui.state.terminal, 'write').mockImplementation((data: string) => {
      writes.push(data);
    });
    vi.spyOn(tui.state.terminal, 'setProgress').mockImplementation(() => {});
    vi.spyOn(tui.state.ui, 'start').mockImplementation(() => {});
    vi.spyOn(tui.state.ui, 'stop').mockImplementation(() => {});
    vi.spyOn(tui.state.ui, 'requestRender').mockImplementation(() => {});
    const events = (): Osc7577Event[] =>
      decodeOsc7577Writes(writes, TEST_OSC_TOKEN).map((entry) =>
        entry.kind === 'clear'
          ? { kind: 'clear' }
          : {
              kind: 'resume',
              argv: entry.argv,
              ...(entry.cwd === undefined ? {} : { cwd: entry.cwd }),
            },
      );
    return { tui, events };
  }

  it('stays silent on sessionless startup and reports kimi -r <id> with workDir after the first transcript entry', async () => {
    const session = makeSession({ id: 'ses-first' });
    const harness = makeHarness(session);
    const { tui, events } = createOsc7577Tui(harness);

    await tui.start();
    expect(events()).toEqual([]);

    await tui.ensureSession();
    expect(events()).toEqual([]);

    tui.appendTranscriptEntry({
      id: 'msg-1',
      kind: 'user',
      renderMode: 'plain',
      content: 'hello world',
    });
    expect(events()).toEqual([
      {
        kind: 'resume',
        argv: ['kimi', '-r', 'ses-first'],
        cwd: '/tmp/proj-a',
      },
    ]);
  });

  it('coalesces replay history on startup resume into a single OSC 7577 report', async () => {
    const resumeState = createResumeState();
    (
      resumeState as unknown as {
        agents: { main: { replay: unknown[] } };
      }
    ).agents.main.replay = [
      {
        type: 'message',
        message: { role: 'user', content: [{ type: 'text', text: 'question' }] },
      },
      {
        type: 'message',
        message: { role: 'assistant', content: [{ type: 'text', text: 'answer' }] },
      },
    ];
    const session = makeSession({
      id: 'ses-resumed',
      getResumeState: vi.fn(() => resumeState),
    });
    const harness = makeHarness(session, {
      listSessions: vi.fn(async () => [{ id: 'ses-resumed', workDir: '/tmp/proj-a' }]),
    });
    const { tui, events } = createOsc7577Tui(harness, { session: 'ses-resumed', model: 'k2' });

    await tui.start();

    expect(events()).toEqual([
      {
        kind: 'resume',
        argv: ['kimi', '-r', 'ses-resumed'],
        cwd: '/tmp/proj-a',
      },
    ]);
  });

  it('republishes after external editor returns and clears on /new without leaking (newSessionId, oldEntries)', async () => {
    const firstSession = makeSession({ id: 'ses-old' });
    const secondSession = makeSession({ id: 'ses-new' });
    let sessionIndex = 0;
    const harness = makeHarness(firstSession, {
      createSession: vi.fn(async () => {
        sessionIndex += 1;
        return sessionIndex === 1 ? firstSession : secondSession;
      }),
    });
    const { tui, events } = createOsc7577Tui(harness);

    await tui.start();
    await tui.ensureSession();
    tui.appendTranscriptEntry({
      id: 'msg-old',
      kind: 'user',
      renderMode: 'plain',
      content: 'initial message',
    });
    expect(events()).toEqual([
      { kind: 'resume', argv: ['kimi', '-r', 'ses-old'], cwd: '/tmp/proj-a' },
    ]);

    tui.setExternalEditorRunning(true);
    expect(events()).toHaveLength(1);
    tui.setExternalEditorRunning(false);
    expect(events()).toEqual([
      { kind: 'resume', argv: ['kimi', '-r', 'ses-old'], cwd: '/tmp/proj-a' },
      { kind: 'resume', argv: ['kimi', '-r', 'ses-old'], cwd: '/tmp/proj-a' },
    ]);

    await tui.createNewSession();
    expect(events()).toEqual([
      { kind: 'resume', argv: ['kimi', '-r', 'ses-old'], cwd: '/tmp/proj-a' },
      { kind: 'resume', argv: ['kimi', '-r', 'ses-old'], cwd: '/tmp/proj-a' },
      { kind: 'clear' },
    ]);
  });

  it('stays silent when /undo runs in a /new empty session', async () => {
    const session = makeSession({
      id: 'ses-new-empty',
      undoHistory: vi.fn(async () => {}),
    });
    const harness = makeHarness(session);
    const { tui, events } = createOsc7577Tui(harness);

    await tui.start();
    await tui.createNewSession();
    await handleUndoCommand(tui);

    expect(tui.state.transcriptEntries.map((entry) => entry.content)).toEqual([
      'Nothing to undo.',
    ]);
    expect(tui.hasSessionContent()).toBe(false);
    expect(events()).toEqual([]);
  });

  it('emits clear=1 and reports hasSessionContent() === false when /undo 1 empties all turns', async () => {
    const undoHistory = vi.fn(async () => {});
    const session = makeSession({
      id: 'ses-undo',
      undoHistory,
    });
    const harness = makeHarness(session);
    const { tui, events } = createOsc7577Tui(harness);

    await tui.start();
    await tui.createNewSession();
    await handleUndoCommand(tui);
    expect(events()).toEqual([]);

    tui.appendTranscriptEntry({
      id: 'msg-user-1',
      kind: 'user',
      renderMode: 'plain',
      content: 'first prompt',
    });
    tui.appendTranscriptEntry({
      id: 'msg-assistant-1',
      kind: 'assistant',
      renderMode: 'markdown',
      content: 'first reply',
    });
    expect(tui.hasSessionContent()).toBe(true);
    expect(events()).toEqual([
      { kind: 'resume', argv: ['kimi', '-r', 'ses-undo'], cwd: '/tmp/proj-a' },
    ]);

    await handleUndoCommand(tui, '1');

    expect(undoHistory).toHaveBeenCalledWith(1);
    expect(tui.hasSessionContent()).toBe(false);
    expect(events()).toEqual([
      { kind: 'resume', argv: ['kimi', '-r', 'ses-undo'], cwd: '/tmp/proj-a' },
      { kind: 'clear' },
    ]);
  });
});

describe('KimiTUI start-up from the first frame to the prompt', () => {
  const untrusted = {
    trusted: false,
    projectRoot: '/tmp/proj-a',
    gatedMcpServers: [],
    gatedAdditionalDirs: [],
    additionalDirSources: [],
    warnings: [],
    instructionSources: { agentsMdPaths: [], skills: [], agentProfiles: [], paths: [] },
  };

  function launch(harness: ReturnType<typeof makeHarness>, input: KimiTUIStartupInput) {
    const driver = makeDriver(harness, input) as unknown as MigrateExitDriver;
    vi.spyOn(driver.state.ui, 'start').mockImplementation(() => {});
    vi.spyOn(driver.state.ui, 'stop').mockImplementation(() => {});
    vi.spyOn(driver.state.terminal, 'write').mockImplementation(() => {});
    const text = (component: Component): string =>
      stripVTControlCharacters(component.render(200).join('\n'));
    return {
      driver,
      started: driver.start(),
      screen: () => text(driver.state.transcriptContainer),
      dialog: () => text(driver.state.editorContainer),
      press: (...keys: string[]) => {
        for (const key of keys) driver.state.ui.getFocusedComponent()?.handleInput?.(key);
      },
    };
  }

  it('asks for a new sign-in instead of printing the refresh failure when the Kimi login was rejected', async () => {
    const harness = makeHarness(makeSession(), {
      refreshProviderModels: vi.fn(async () => ({
        changed: [],
        unchanged: [],
        failed: [
          {
            provider: 'managed:kimi-code',
            reason: 'Stored token for "kimi-code" was rejected; re-login required.',
          },
          { provider: 'team-gateway', reason: 'HTTP 503' },
        ],
      })),
    });
    harness.auth.status.mockResolvedValue({
      providers: [{ providerName: 'managed:kimi-code', hasToken: false, revoked: true }],
    } as never);
    const { started, screen } = launch(harness, makeStartupInput());
    await started;

    await vi.waitFor(() => {
      expect(screen()).toContain('OAuth login expired. Send /login to login.');
      expect(screen()).toContain('Skipped refreshing team-gateway: HTTP 503');
    });
    expect(screen()).not.toContain('Stored token');
  });

  it('opens a new session for --continue in a folder without any, and lists what needs attention', async () => {
    const session = makeSession({
      getSessionWarnings: vi.fn(async () => [
        { severity: 'warning', message: 'AGENTS.md is too long' },
        { severity: 'error', message: 'plugin demo is broken' },
      ]),
    });
    const harness = makeHarness(session, {
      refreshProviderModels: vi.fn(async () => ({
        changed: [],
        unchanged: [],
        failed: [{ provider: 'team-gateway', reason: 'HTTP 503' }],
      })),
    });
    const { started, screen } = launch(harness, makeStartupInput({ continue: true }));
    await started;

    await vi.waitFor(() => {
      expect(screen()).toContain('Warning: plugin demo is broken');
      expect(screen()).toContain('Skipped refreshing team-gateway: HTTP 503');
    });
    expect(screen()).toContain('No sessions to continue under "/tmp/proj-a"; starting a fresh session.');
    expect(screen()).toContain('Warning: AGENTS.md is too long');
    expect(harness.createSession).toHaveBeenCalledOnce();
    expect(harness.resumeSession).not.toHaveBeenCalled();
  });

  it.each([
    {
      language: 'zh',
      title: '警告：已跳过无法访问的附加目录',
      project: '项目配置（local.toml）：',
      session: '当前会话：',
      both: '项目配置和当前会话：',
      recovery: '重新加载项目并恢复会话',
    },
    {
      language: 'en',
      title: 'Warning: Skipped unavailable additional directories',
      project: 'Project (local.toml): ',
      session: 'Current session: ',
      both: 'Project and session: ',
      recovery: 'reload the project and resume the session',
    },
  ] as const)('shows unavailable additional directories once with their sources and recovery steps in $language', async (expected) => {
    setLocale(expected.language);
    onTestFinished(() => setLocale(DEFAULT_LOCALE));
    const shared = '/tmp/研究, 归档';
    const session = makeSession({
      getSessionWarnings: vi.fn(async () => [{
        code: 'additional-dirs-missing',
        severity: 'warning',
        message: 'Unavailable directories',
        details: { project_paths: ['/data/archive', shared], session_paths: [shared, '/data/tools'] },
      }]),
    });
    const { started, screen } = launch(
      makeHarness(session),
      makeStartupInput({ continue: true }, { language: expected.language }),
    );
    await started;

    const text = screen();
    expect(text).toContain(expected.title);
    expect(text).toContain(`${expected.project}/data/archive`);
    expect(text).toContain(`${expected.session}/data/tools`);
    expect(text).toContain(`${expected.both}${shared}`);
    expect(text.split(shared)).toHaveLength(2);
    expect(text).toContain(expected.recovery);
  });

  it('says that --plan was refused on --continue and does not pretend to be in plan mode', async () => {
    const session = makeSession({
      id: 'ses-latest',
      getResumeState: vi.fn(() => createResumeState()),
      setPlanMode: vi.fn(async () => {
        throw new Error('Plan mode is turned off by your organization');
      }),
    });
    const harness = makeHarness(session, { listSessions: vi.fn(async () => [{ id: 'ses-latest' }]) });
    const { driver, started, screen } = launch(harness, makeStartupInput({ continue: true, plan: true }));
    await started;

    expect(screen()).toContain('Plan mode is turned off by your organization');
    expect(driver.state.appState.planMode).toBe(false);
  });

  it('creates the worktree of -w and starts the first session of --agent in it', async () => {
    const base = realpathSync(mkdtempSync(join(tmpdir(), 'kimi-tui-start-worktree-')));
    onTestFinished(() => removeDirectory(base));
    const [project, worktree] = [join(base, 'project'), join(base, 'worktree')];
    mkdirSync(project);
    mkdirSync(worktree);
    const createWorktree = vi.fn(async (_input: unknown) => ({
      worktree: { path: worktree, name: 'fix-login', head: 'abc1234567890', branch: undefined, missing: false, managed: true },
      repoRoot: project,
      sourceRoot: project,
      cwd: worktree,
      cwdFallback: false,
      copiedFiles: [],
      sourceDirty: false,
    }));
    const session = makeSession({ prompt: vi.fn(async () => {}) });
    const harness = makeHarness(session, { createWorktree });
    const { driver, started, screen } = launch(harness, {
      ...makeStartupInput({ model: 'k2', worktree: 'fix-login' }),
      workDir: project,
      projectRoot: project,
      isGitRepo: true,
      agentProfile: 'reviewer',
    });
    await started;
    await vi.waitFor(() => {
      expect(screen()).toContain('✓ Entered worktree fix-login');
    });
    expect(createWorktree.mock.calls.map(([input]) => input)).toEqual([
      { cwd: project, name: 'fix-login', base: undefined },
    ]);
    expect(harness.createSession).not.toHaveBeenCalled();

    (driver as unknown as { handleUserInput(text: string): void }).handleUserInput('hello');
    await vi.waitFor(() => {
      expect(harness.createSession).toHaveBeenCalledWith(
        expect.objectContaining({ workDir: worktree, agentProfile: 'reviewer' }),
      );
      expect(session).toHaveProperty('prompt.mock.calls.0.0', 'hello');
    });
  });

  it('exits with the reason and a way on when the worktree of -w already exists', async () => {
    const harness = makeHarness(makeSession(), {
      createWorktree: vi.fn(async () => {
        throw new KimiError(ErrorCodes.WORKTREE_ALREADY_EXISTS, 'Worktree fix-login already exists');
      }),
    });
    const { driver, started } = launch(harness, {
      ...makeStartupInput({ model: 'k2', worktree: 'fix-login' }),
      isGitRepo: true,
    });
    const onExit = vi.fn(async (_code?: number) => {});
    driver.onExit = onExit;
    await started;

    await vi.waitFor(() => {
      expect(onExit.mock.calls).toEqual([[1]]);
    });
    expect((driver as unknown as KimiTUI).exitError).toMatch(/^error: Worktree fix-login already exists\n.*kimi -r.*\/worktree/);
    expect(harness.createSession).not.toHaveBeenCalled();
  });

  it.each([
    ['later', ['\u001B'], []],
    ['never', ['\u001B[B', '\u001B[B', '\r'], ['.skip-migration-from-kimi-cli']],
  ])('goes on to the prompt after the user answers "%s" to the migration offer', async (_answer, keys, remembered) => {
    const homeDir = mkdtempSync(join(tmpdir(), 'kimi-tui-migration-home-'));
    onTestFinished(() => removeDirectory(homeDir));
    const harness = makeHarness(makeSession(), { homeDir });
    const { driver, started, screen, dialog, press } = launch(harness, {
      ...makeStartupInput({ model: 'k2' }),
      migrationPlan: { ...MIGRATION_PLAN, hasConfig: true },
    });
    await vi.waitFor(() => {
      expect(dialog()).toContain('Never');
    });

    press(...keys);
    await started;

    expect(readdirSync(homeDir)).toEqual(remembered);
    expect(driver.state.startupState).toBe('ready');
    expect(driver.state.ui.getFocusedComponent()).toBe(driver.state.editor);
    expect(screen()).not.toMatch(/Preparing Kimi Code|Startup failed/);
  });

  it('leaves without trusting the project when the user picks Exit', async () => {
    const trustWorkspace = vi.fn(async () => {});
    const harness = makeHarness(makeSession(), {
      getWorkspaceTrustInfo: vi.fn(async () => untrusted),
      trustWorkspace,
    });
    const { driver, dialog, press } = launch(harness, makeStartupInput({ model: 'k2' }));
    const onExit = vi.fn(() => new Promise<void>(() => {}));
    driver.onExit = onExit;
    await vi.waitFor(() => {
      expect(dialog()).toContain('Trust and continue');
    });

    press('\u001B[B', '\r');
    await vi.waitFor(() => {
      expect(onExit).toHaveBeenCalledOnce();
    });
    expect(trustWorkspace).not.toHaveBeenCalled();
    expect(harness.createSession).not.toHaveBeenCalled();
    expect(harness.close).toHaveBeenCalledOnce();
  });
});
