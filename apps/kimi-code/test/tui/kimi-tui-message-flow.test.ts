import assert from 'node:assert/strict';
import { registryFor, subagentEvents, type SubagentFixturePayload } from './subagent-fixture';
import { AsyncLocalStorage } from 'node:async_hooks';
import { existsSync } from 'node:fs';
import { mkdir, mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, relative, resolve } from 'node:path';

import { createKimiServices } from '@moonshot-ai/testkit/services';
import {
  deleteAllKittyImages,
  resetCapabilitiesCache,
  setCapabilities,
  setKittyProtocolActive,
  type Component,
  type TuiMouseEvent,
} from '@moonshot-ai/pi-tui';
import {
  BUSINESS_MEMBERSHIP_REVOKED_MESSAGE,
  createKimiHarness,
  DEFAULT_INIT_PROMPT,
  ErrorCodes,
  KimiError,
  type ApprovalRequest,
  type ApprovalResponse,
  type Event,
  type GoalSnapshot,
  type Session,
} from '@moonshot-ai/kimi-code-sdk';
import { removeDirectory } from '@moonshot-ai/testkit/fixtures';
import { call, held, say, startFakeModel } from '@moonshot-ai/testkit/model';
import { checkReportedFailures, useKimiServices } from '@moonshot-ai/testkit/vitest';
import chalk from 'chalk';
import { afterEach, beforeEach, describe, expect, it, onTestFinished, vi } from 'vitest';

import type { CustomEditor } from '#/tui/components/editor/custom-editor';
import { ApprovalPanelComponent } from '#/tui/components/dialogs/approval-panel';
import {
  isExperimentalFlagEnabled,
  setExperimentalFeatures,
} from '#/tui/commands/experimental-flags';
import { StatusMessageComponent } from '#/tui/components/messages/status-message';
import { OAUTH_LOGIN_REQUIRED_CODE } from '#/tui/constant/kimi-tui';
import { CacheHintDialogComponent } from '#/tui/components/dialogs/cache-hint-dialog';
import * as cacheHintConfig from '#/utils/cache-hint-config';
import {
  peekModelSwitchConfirmConfig,
  refreshModelSwitchConfirmConfig,
  resetModelSwitchConfirmConfigCache,
} from '#/utils/model-switch-confirm-config';
import { resetEffortSwitchConfigCache } from '#/utils/effort-switch-config';
import { EffortSelectorComponent } from '#/tui/components/dialogs/effort-selector';
import { kimiCodePluginMarketplaceUrl } from '#/constant/app';
import { MOON_SPINNER_FRAMES } from '#/tui/constant/rendering';
import {
  promptApiKey,
  promptPlatformSelection,
  promptFeedbackAttachment,
  promptFeedbackInput,
  runModelSelector,
  type FeedbackPromptResult,
} from '#/tui/commands/prompts';
import { applyTranscriptConfigChoice } from '#/tui/commands/config';
import type { SlashCommandHost } from '#/tui/commands/dispatch';
import type { FollowUpBehavior, FollowUpDelivery, TranscriptConfig } from '#/tui/config';
import { isReadonlyBash } from '#/utils/readonly-bash';
import {
  AgentSwarmProgressComponent,
  agentSwarmGridHeightForTerminalRows,
} from '#/tui/components/messages/agent-swarm-progress';
import { AssistantMessageComponent } from '#/tui/components/messages/assistant-message';
import { StepSummaryComponent } from '#/tui/components/messages/step-summary';
import { ToolCallComponent } from '#/tui/components/messages/tool-call';
import {
  groupTurns,
  TRANSCRIPT_KEEP_RECENT_ASSISTANT,
  TRANSCRIPT_KEEP_RECENT_ASSISTANT_COMPLETED,
  TRANSCRIPT_KEEP_RECENT_STEPS,
  TRANSCRIPT_HYSTERESIS,
  TRANSCRIPT_MAX_TURNS,
} from '#/tui/utils/transcript-window';
import { BtwPanelComponent } from '#/tui/components/panes/btw-panel';
import { ReadGroupComponent } from '#/tui/components/messages/read-group';
import { ThinkingComponent } from '#/tui/components/messages/thinking';
import { WelcomeComponent } from '#/tui/components/chrome/welcome';
import { ModelSelectorComponent } from '#/tui/components/dialogs/model-selector';
import { ModelSwitchConfirmDialogComponent } from '#/tui/components/dialogs/model-switch-confirm-dialog';
import { TabbedModelSelectorComponent } from '#/tui/components/dialogs/tabbed-model-selector';
import { PermissionSelectorComponent } from '#/tui/components/dialogs/permission-selector';
import { ProviderManagerComponent } from '#/tui/components/dialogs/provider-manager';
import { SettingsSelectorComponent } from '#/tui/components/dialogs/settings-selector';
import { UndoSelectorComponent } from '#/tui/components/dialogs/undo-selector';
import {
  PluginInstallTrustConfirmComponent,
  PluginMcpSelectorComponent,
  PluginRemoveConfirmComponent,
  PluginsPanelComponent,
} from '#/tui/components/dialogs/plugins-selector';
import { KimiTUI, type KimiTUIStartupInput, type TUIState } from '#/tui/kimi-tui';
import type { SessionReplayRenderer } from '#/tui/controllers/session-replay';
import type { StreamingUIController } from '#/tui/controllers/streaming-ui';
import type { SurveyController } from '#/tui/controllers/survey-controller';
import { handleFeedbackCommand } from '#/tui/commands/info';
import { copyTextToClipboard } from '#/utils/clipboard/clipboard-text';
import { openUrl } from '#/utils/open-url';
import { resumeInDirectoryCommand } from '#/utils/resume-command';
import { isPromptQueuedMessage, type InlineSkillActivation, type QueuedMessage, type TranscriptEntry } from '#/tui/types';
import type { ImageAttachmentStore } from '#/tui/utils/image-attachment-store';
import { isToolCallId, monotonicNow, phaseAt, TurnTimeline } from '#/tui/utils/turn-timeline';
import {
  extractMediaAttachments,
  type ExtractionResult,
} from '#/tui/utils/image-placeholder';

import { SESSION_EFFORT, SESSION_MODEL } from '../helpers/kimi-models';
import { baseAgentState } from '../helpers/resume-agent';
import { textStyle } from '../helpers/terminal-cells';

vi.mock('#/tui/commands/prompts', async (importOriginal) => {
  const actual = await importOriginal<typeof import('#/tui/commands/prompts')>();
  return {
    ...actual,
    promptFeedbackInput: vi.fn(),
    promptFeedbackAttachment: vi.fn(),
  };
});

vi.mock('#/utils/open-url', () => ({ openUrl: vi.fn() }));

vi.mock('#/utils/client-configs', () => ({
  clientConfigsBaseUrl: () => 'https://api.example.test',
  clientConfigs: {
    region: vi.fn(() => 'mainland-cn'),
    get: vi.fn(async () => undefined),
    fetch: vi.fn(async () => undefined),
    peek: vi.fn(() => undefined),
    reset: vi.fn(),
  },
}));

vi.mock('#/utils/clipboard/clipboard-text', () => ({
  copyTextToClipboard: vi.fn(async () => 'native'),
}));

const ESC = String.fromCodePoint(0x1b);
const BEL = String.fromCodePoint(0x07);

function stripSgr(text: string): string {
  return text
    .replaceAll(/\u001B\[[0-9;]*m/g, '')
    .replaceAll(new RegExp(`${ESC}\\]8;;[^${BEL}]*${BEL}`, 'g'), '');
}

async function stubModelSwitchConfirmRule(sessionType: 'old' | 'new'): Promise<() => void> {
  const config = {
    enable: true,
    rules: [
      {
        from: '*',
        to: 'k3.1-pro-highspeed',
        session_type: sessionType,
        hint: { en: sessionType === 'old' ? 'Old session hint' : 'Highspeed cost note' },
        warning: sessionType === 'old' ? { en: 'Highspeed warning' } : undefined,
      },
    ],
  };
  const services = createKimiServices();
  services.clientConfig('model_switch_confirm', config);
  const fetchMock = vi.spyOn(globalThis, 'fetch').mockImplementation(services.fetch);
  await refreshModelSwitchConfirmConfig();
  return () => {
    fetchMock.mockRestore();
    resetModelSwitchConfirmConfigCache();
    void services.close();
  };
}

interface MessageDriver {
  showError: KimiTUI['showError'];
  state: TUIState & { editor: CustomEditor };
  btwPanelController: KimiTUI['btwPanelController'];
  surveyController: SurveyController;
  isPromptPredictionEnabled: KimiTUI['isPromptPredictionEnabled'];
  streamingUI: StreamingUIController;
  sessionReplay: SessionReplayRenderer;
  pluginCommandMap: Map<string, string>;
  sessionEventHandler: {
    notifications: import('#/tui/controllers/notify').NotifyController;
    startSubscription(): void;
    handleEvent(event: Event, sendQueued: (item: QueuedMessage) => void): void;
  };
  init(): Promise<boolean>;
  handleUserInput(text: string, delivery?: FollowUpDelivery): void;
  restoreInputText(text: string, inlineSkillActivations?: readonly InlineSkillActivation[]): void;
  toggleToolOutputExpansion(): void;
  appendTranscriptEntry(entry: TranscriptEntry): void;
  persistInputHistory(text: string): Promise<void>;
  sendQueuedMessage(session: unknown, item: QueuedMessage): void;
  failSessionRequest(message: string): void;
  drainQueueIfIdle(): void;
  enqueueModelSwitch: KimiTUI['enqueueModelSwitch'];
  completedCompactionSerial: number;
  recallLastQueued(): QueuedMessage | undefined;
  recallStashedMedia(extraction: ExtractionResult | undefined): void;
  retainSkillVariantSelection(text: string): void;
  skillVariantPathForCommand(commandName: string, tokenStart: number): string | undefined;
  clearQueuedMessages(): void;
  closeSession(reason: string): Promise<void>;
  deferUserMessages: boolean;
  setSession(session: unknown): Promise<void>;
  switchToSession(session: Session, statusMessage: string): Promise<void>;
  reloadCurrentSessionView(session: Session, statusMessage: string): Promise<void>;
  createNewSession(): Promise<void>;
  waitForSessionAssembly(): Promise<void>;
  syncRuntimeState(session?: unknown): Promise<void>;
  refreshEnvironmentSlot(session?: unknown): Promise<void>;
  getCurrentSessionId(): string;
}

interface FeedbackDriver extends MessageDriver {
  handleFeedbackCommand(): Promise<void>;
  promptFeedbackInput(): Promise<FeedbackPromptResult | undefined>;
}

interface ModelSelectorDriver extends MessageDriver {
  runModelSelector(
    models: Record<
      string,
      {
        provider: string;
        model: string;
        maxContextSize: number;
        displayName?: string;
        capabilities?: string[];
      }
    >,
  ): Promise<{ alias: string; thinking: boolean } | undefined>;
}

function makeStartupInput(): KimiTUIStartupInput {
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
    },
    tuiConfig: {
      theme: 'dark',
      disablePasteBurst: false,
      editorCommand: null,
      notifications: { enabled: true, condition: 'unfocused' },
      upgrade: { autoInstall: true },
      transcript: { toolCallDensity: 'compact', thinking: 'grouped' },
      statusLine: { items: null, command: null },
    },
    version: '0.0.0-test',
    workDir: '/tmp/proj-a',
  };
}

function makeSession(overrides: Record<string, unknown> = {}) {
  let model = 'k2';
  let thinkingEffort = SESSION_EFFORT;
  return {
    id: 'ses-1',
    workDir: '/tmp/proj-a',
    model: 'k2',
    summary: { title: null },
    prompt: vi.fn(async (_input: unknown) => {}),
    predictNextPrompt: vi.fn(async () => null as string | null),
    compact: vi.fn(async () => ({ promptId: 'p_compact', acceptedAs: 'compact' as const })),
    steer: vi.fn(async () => {}),
    init: vi.fn(async () => {}),
    startBtw: vi.fn(async () => 'agent-btw'),
    undoHistory: vi.fn(async () => {}),
    cancel: vi.fn(async () => {}),
    cancelCompaction: vi.fn(async () => {}),
    getStatus: vi.fn(async () => ({
      model,
      thinkingEffort,
      permission: 'manual',
      planMode: false,
      contextTokens: 0,
      maxContextTokens: SESSION_MODEL.maxContextSize,
      contextUsage: 0,
    })),
    getGoal: vi.fn(async () => ({ goal: null })),
    getCronTasks: vi.fn(async () => ({ tasks: [] })),
    getEnvironment: vi.fn(async () => ({ environmentId: 'local' })),
    listEnvironments: vi.fn(async () => ({ environments: [] })),
    getEnvironmentState: vi.fn(async () => ({ environmentId: 'local', type: 'local', status: 'ready' })),
    setApprovalHandler: vi.fn(),
    setQuestionHandler: vi.fn(),
    setStaleReloadHandler: vi.fn(),
    setModel: vi.fn(async (alias: string) => {
      model = alias;
    }),
    setThinking: vi.fn(async (effort: string) => {
      thinkingEffort = effort;
    }),
    setPermission: vi.fn(async () => {}),
    setPlanMode: vi.fn(async () => {}),
    getPlan: vi.fn(async () => null),
    setSwarmMode: vi.fn(async () => {}),
    onEvent: vi.fn((_listener: (event: Event) => void) => vi.fn()),
    listMcpServers: vi.fn(async () => []),
    listSkills: vi.fn(async () => []),
    getResumeState: vi.fn(() => {
      const main = baseAgentState([]);
      return {
        sessionMetadata: {},
        agents: {
          main: {
            ...main,
            config: { ...main.config, modelAlias: model, thinkingEffort },
            userTurnCount: 0,
          },
        },
      };
    }),
    close: vi.fn(async () => {}),
    listPlugins: vi.fn(async () => []),
    installPlugin: vi.fn(async () => ({
      id: 'demo',
      displayName: 'Demo',
      version: '1.0.0',
      enabled: true,
      state: 'ok',
      skillCount: 1,
      mcpServerCount: 0,
      enabledMcpServerCount: 0,
      hasErrors: false,
      source: 'local-path',
    })),
    setPluginEnabled: vi.fn(async () => {}),
    setPluginMcpServerEnabled: vi.fn(async () => {}),
    removePlugin: vi.fn(async () => {}),
    reloadPlugins: vi.fn(async () => ({ added: [], removed: [], errors: [] })),
    reloadSession: vi.fn(async () => ({})),
    activateSkill: vi.fn(async () => {}),
    promptWithSkills: vi.fn(async () => {}),
    getPluginInfo: vi.fn(async (id: string) => ({
      id,
      displayName: id,
      version: '1.0.0',
      enabled: true,
      state: 'ok',
      skillCount: 1,
      mcpServerCount: 0,
      enabledMcpServerCount: 0,
      hasErrors: false,
      source: 'local-path',
      root: `/plugins/${id}`,
      manifest: undefined,
      mcpServers: [],
      diagnostics: [],
    })),
    ...overrides,
  };
}

function sessionEventEmitter(session: ReturnType<typeof makeSession>): (event: Event) => void {
  const listeners = new Set<(event: Event) => void>();
  session.onEvent.mockImplementation((listener: (event: Event) => void) => {
    listeners.add(listener);
    return vi.fn(() => {
      listeners.delete(listener);
    });
  });
  return (event) => {
    for (const listener of [...listeners]) listener(event);
  };
}

function makeHarness(session = makeSession(), overrides: Record<string, unknown> = {}) {
  const interactiveAgentScope = new AsyncLocalStorage<string>();
  const harness = {
    getConfig: vi.fn(async () => ({
      models: {
        k2: SESSION_MODEL,
      },
      promptPrediction: { enabled: false },
    })),
    setConfig: vi.fn(async () => ({ providers: {} })),
    resolveSessionEnvironment: vi.fn(async (options: { environmentId?: string; environmentCwd?: string }) => ({ environmentId: options.environmentId ?? 'local', cwd: options.environmentCwd })),
    resolveWorkLocation: vi.fn(async (cwd: string) => ({ cwd, projectRoot: '/tmp/proj-a', isGitRepo: true })),
    getWorkspaceAdditionalDirs: vi.fn(async () => []),
    getGitStatus: vi.fn(async () => null),
    getGitPullRequest: vi.fn(async () => null),
    onConfigSectionChanged: vi.fn(() => vi.fn()),
    onConfigDiagnosticsChanged: vi.fn(() => vi.fn()),
    createSession: vi.fn(async () => session),
    resumeSession: vi.fn(async () => session),
    forkSession: vi.fn(async () => session),
    reloadSession: vi.fn(async () => session),
    listSessions: vi.fn(async () => []),
    exportSession: vi.fn(async () => ({
      zipPath: '/tmp/fake-session.zip',
      entries: ['manifest.json', 'state.json'],
      sessionDir: '/tmp/session-a',
      manifest: {},
    })),
    deleteFile: vi.fn(async () => {}),
    close: vi.fn(async () => {}),
    track: vi.fn(),
    trackWithContext: vi.fn(),
    setTelemetryContext: vi.fn(),
    get interactiveAgentId() {
      return interactiveAgentScope.getStore() ?? 'main';
    },
    withInteractiveAgent: vi.fn((agentId: string, fn: () => unknown) => {
      return interactiveAgentScope.run(agentId, fn);
    }),
    getExperimentalFeatures: vi.fn(async () => []),
    feedbackAvailability: vi.fn(
      async (): Promise<
        | { kind: 'ready'; session?: { sessionId: string; sessionDir: string; files: readonly string[] } }
        | { kind: 'needs-login' }
        | { kind: 'error'; message: string }
      > => ({ kind: 'ready' }),
    ),
    submitFeedback: vi.fn(
      async (): Promise<
        | { kind: 'ok'; feedbackId: number; attachmentFailed?: boolean }
        | { kind: 'error'; message: string }
        | { kind: 'needs-login' }
      > => ({
        kind: 'ok',
        feedbackId: 3,
      }),
    ),
    auth: {
      status: vi.fn(async () => ({
        providers: [{ providerName: 'managed:kimi-code', hasToken: true }],
      })),
      login: vi.fn(),
      logout: vi.fn(),
      getManagedUsage: vi.fn(async () => ({ kind: 'ok', quota: { usages: {} } })),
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

async function makeDriver(
  session = makeSession(),
  harnessOverrides: Record<string, unknown> = {},
  startupInput?: KimiTUIStartupInput,
): Promise<{
  driver: MessageDriver;
  session: ReturnType<typeof makeSession>;
  harness: ReturnType<typeof makeHarness>;
}> {
  const harness = makeHarness(session, harnessOverrides);
  const driver = new KimiTUI(harness as never, startupInput ?? makeStartupInput()) as unknown as MessageDriver;
  vi.spyOn(driver.state.ui, 'requestRender').mockImplementation(() => {});
  vi.spyOn(driver.state.terminal, 'setProgress').mockImplementation(() => {});
  driver.persistInputHistory = vi.fn(async () => {});
  shownScreens.push(driver.state.ui);
  await driver.init();
  if (startupInput === undefined) {
    await driver.setSession(session);
    await driver.syncRuntimeState(session);
  }
  return { driver, session, harness };
}

function makeActiveGoalSnapshot(): GoalSnapshot {
  return {
    goalId: 'g1',
    objective: 'Ship the feature',
    status: 'active',
    turnsUsed: 3,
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
  };
}

function checkUserErrors(driver: MessageDriver) {
  const { report, expectFailure } = checkReportedFailures();
  const showError = driver.showError.bind(driver);
  const observer = vi.spyOn(driver, 'showError').mockImplementation((message) => {
    report('TUI', message);
    showError(message);
  });
  onTestFinished(() => observer.mockRestore());
  return (message: string) => expectFailure('TUI', message);
}

function renderTranscript(driver: MessageDriver): string {
  return driver.state.transcriptContainer.render(120).join('\n');
}

async function isFaded(driver: MessageDriver, text: string): Promise<boolean> {
  return (await textStyle(driver.state.transcriptContainer.render(120), text)).dim;
}

function clickTranscriptLine(driver: MessageDriver, needle: string): void {
  const width = 120;
  const lines = driver.state.transcriptContainer.render(width);
  const y = lines.findIndex((line) => stripSgr(line).includes(needle));
  expect(y).toBeGreaterThanOrEqual(0);
  const event: TuiMouseEvent = {
    type: 'click',
    button: 'left',
    x: 2,
    y,
    screenX: 2,
    screenY: y,
    width,
    height: lines.length,
    shift: false,
    alt: false,
    ctrl: false,
    clickCount: 1,
  };
  driver.state.transcriptContainer.handleMouse(event);
}

function turnSwarmModeOn(driver: MessageDriver): void {
  driver.sessionEventHandler.handleEvent(
    {
      type: 'agent.status.updated',
      agentId: 'main',
      sessionId: 'ses-1',
      swarmMode: true,
    } as Event,
    vi.fn(),
  );
}

async function confirmUndoSelection(driver: MessageDriver): Promise<void> {
  await vi.waitFor(() => {
    expect(driver.state.editorContainer.children[0]).toBeInstanceOf(UndoSelectorComponent);
  });
  (driver.state.editorContainer.children[0] as UndoSelectorComponent).handleInput('\r');
}

function renderActivity(driver: MessageDriver): string {
  return driver.state.activityContainer.render(120).join('\n');
}

function renderBtwPanel(driver: MessageDriver): string {
  return driver.state.btwPanelContainer.render(120).join('\n');
}

function getMountedBtwPanel(driver: MessageDriver): BtwPanelComponent {
  const panel = driver.state.btwPanelContainer.children.find(
    (child) => child instanceof BtwPanelComponent,
  );
  if (panel === undefined) throw new Error('Expected a mounted /btw panel.');
  return panel;
}

async function openBtwPanel(
  driver: MessageDriver,
  session: ReturnType<typeof makeSession>,
  prompt = 'side question',
): Promise<void> {
  driver.handleUserInput(`/btw ${prompt}`);
  await vi.waitFor(() => {
    expect(session.startBtw).toHaveBeenCalled();
    expect(driver.state.btwPanelContainer.children).toHaveLength(2);
  });
}

function setTerminalRows(driver: MessageDriver, rows: number): void {
  Object.defineProperty(driver.state.terminal, 'rows', {
    configurable: true,
    get: () => rows,
  });
}

function setTerminalColumns(driver: MessageDriver, columns: number): void {
  Object.defineProperty(driver.state.terminal, 'columns', {
    configurable: true,
    get: () => columns,
  });
}

function countOccurrences(haystack: string, needle: string): number {
  return haystack.split(needle).length - 1;
}

const tempDirs: string[] = [];
const shownScreens: TUIState['ui'][] = [];

const childRecordEnvironmentKeys = [
  'TMUX',
  'STY',
  'ZELLIJ',
  'ZELLIJ_SESSION_NAME',
  'HERDR_ENV',
];

async function withChildRecordEnvironment(run: () => Promise<void>): Promise<void> {
  for (const key of childRecordEnvironmentKeys) vi.stubEnv(key, undefined);
  await run();
}

async function makeTempHome(): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), 'kimi-code-tui-'));
  tempDirs.push(dir);
  return dir;
}

function stagedImage(imageStore: ImageAttachmentStore, fileId: string) {
  return imageStore.addImage(new Uint8Array([0xaa, 0xbb]), 'image/png', 1, 1, fileId);
}

function steeredPromptId(session: { readonly steer: unknown }): string | undefined {
  const [, options] = vi.mocked(session.steer as (input: unknown, options?: { promptId?: string }) => unknown).mock.lastCall ?? [];
  return options?.promptId;
}

function settleStaging(driver: MessageDriver): Promise<void> {
  return (driver as unknown as { staging: { drain(): Promise<void> } }).staging.drain();
}

function emitTurn(driver: MessageDriver, turnId: number, between?: () => void, promptId?: string): void {
  driver.sessionEventHandler.handleEvent(
    { type: 'turn.started', agentId: 'main', turnId, origin: { kind: 'user' }, promptId } as Event,
    () => {},
  );
  between?.();
  driver.sessionEventHandler.handleEvent(
    { type: 'turn.ended', agentId: 'main', turnId, reason: 'completed', continuation: 'none' } as Event,
    () => {},
  );
}

afterEach(async () => {
  for (const ui of shownScreens.splice(0)) ui.stop();
  resetCapabilitiesCache();
  resetModelSwitchConfirmConfigCache();
  resetEffortSwitchConfigCache();
  for (const dir of tempDirs.splice(0)) {
    await removeDirectory(dir);
  }
});

const kimiServices = useKimiServices();

describe('KimiTUI message flow', () => {
  beforeEach(() => {
    vi.mocked(promptFeedbackInput).mockReset();
    vi.mocked(promptFeedbackAttachment).mockReset();
    vi.mocked(openUrl).mockReset();
  });

  it('tracks editor shortcut and paste hooks', async () => {
    const { driver, harness } = await makeDriver();
    harness.track.mockClear();

    driver.state.editor.handleInput('\u001F');
    vi.stubEnv('VISUAL', undefined);
    vi.stubEnv('EDITOR', undefined);
    driver.state.editor.onOpenExternalEditor?.();
    driver.state.editor.onToggleToolExpand?.();
    driver.state.editor.onTextPaste?.();

    expect(harness.track).toHaveBeenCalledWith('undo', undefined);
    expect(harness.track).toHaveBeenCalledWith('shortcut_editor', undefined);
    expect(harness.track).toHaveBeenCalledWith('shortcut_expand', undefined);
    expect(harness.track).toHaveBeenCalledWith('shortcut_paste', { kind: 'text' });
  });

  it('replaces the draft with what the user saved in their own editor on Ctrl+G', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'kimi-own-editor-'));
    tempDirs.push(dir);
    const script = join(dir, 'editor.mjs');
    await writeFile(script, "import { appendFileSync } from 'node:fs';\nappendFileSync(process.argv.at(-1), ' and a second line\\r\\nadded in the editor\\n');\n");
    const { driver } = await makeDriver();
    driver.state.appState.editorCommand = `"${process.execPath}" "${script}"`;
    driver.state.editor.setText('a draft');

    driver.state.editor.handleInput('\u0007');

    await vi.waitFor(() => {
      expect(driver.state.editor.getText()).toBe('a draft and a second line\nadded in the editor');
    }, { timeout: 10_000 });
    expect(driver.state.externalEditorRunning).toBe(false);
    expect(driver.state.ui.getFocusedComponent()).toBe(driver.state.editor);
  }, 15_000);

  it('keeps the draft when the user quits their own editor with an error', async () => {
    const { driver } = await makeDriver();
    driver.state.appState.editorCommand = `"${process.execPath}" -e "process.exit(1)" --`;
    driver.state.editor.setText('a draft');

    driver.state.editor.handleInput('\u0007');

    expect(driver.state.externalEditorRunning).toBe(true);
    await vi.waitFor(() => {
      expect(driver.state.externalEditorRunning).toBe(false);
    }, { timeout: 10_000 });
    expect(driver.state.editor.getText()).toBe('a draft');
  }, 15_000);

  it('lazily creates the session on the first message (v2 engine)', async () => {
    const session = makeSession({ id: 'ses-lazy' });
    const startupInput: KimiTUIStartupInput = {
      ...makeStartupInput(),
      cliOptions: { ...makeStartupInput().cliOptions, model: 'k2' },
    };
    const { driver, harness } = await makeDriver(session, {}, startupInput);

    expect(harness.createSession).not.toHaveBeenCalled();
    expect(driver.state.appState.sessionId).toBe('');
    expect(driver.state.appState.model).toBe('k2');

    driver.handleUserInput('hello');

    await vi.waitFor(() => {
      expect(session.prompt).toHaveBeenCalledWith('hello', { promptId: expect.any(String) });
    });
    expect(harness.createSession).toHaveBeenCalledTimes(1);
    expect(harness.createSession).toHaveBeenCalledWith({
      workDir: '/tmp/proj-a',
      model: 'k2',
      thinking: undefined,
      permission: 'manual',
      planMode: undefined,
    });
    expect(driver.getCurrentSessionId()).toBe('ses-lazy');
  });

  it('stays busy until the last follow-up turn when setup failed for the first session', async () => {
    const session = makeSession({
      id: 'ses-lazy',
      setPermission: vi.fn(async () => {
        throw new Error('permission setup failed');
      }),
    });
    const startupInput: KimiTUIStartupInput = {
      ...makeStartupInput(),
      cliOptions: { ...makeStartupInput().cliOptions, model: 'k2' },
    };
    const { driver } = await makeDriver(session, {}, startupInput);
    driver.handleUserInput('hello');
    await vi.waitFor(() => {
      expect(stripSgr(renderTranscript(driver))).toContain('Post-create setup failed: permission setup failed');
    });
    driver.handleUserInput('hello again');
    await vi.waitFor(() => {
      expect(session.prompt).toHaveBeenCalledWith('hello again', { promptId: expect.any(String) });
    });
    const runTurn = (turnId: number, continuation: 'turn' | 'none'): void => {
      const main = { agentId: 'main', sessionId: 'ses-lazy', turnId };
      for (const event of [
        { ...main, type: 'turn.started', origin: { kind: 'user' } },
        { ...main, type: 'turn.ended', reason: 'completed', continuation },
      ]) {
        driver.sessionEventHandler.handleEvent(event as Event, vi.fn());
      }
    };

    runTurn(1, 'turn');
    expect(driver.state.appState.streamingPhase).toBe('waiting');

    runTurn(2, 'none');
    expect(driver.state.appState.streamingPhase).toBe('idle');
  });

  it('lazily creates the session for session-requiring slash commands (v2 engine)', async () => {
    const session = makeSession({ id: 'ses-lazy' });
    const startupInput: KimiTUIStartupInput = {
      ...makeStartupInput(),
      cliOptions: { ...makeStartupInput().cliOptions, model: 'k2' },
    };
    const { driver, harness } = await makeDriver(session, {}, startupInput);

    expect(harness.createSession).not.toHaveBeenCalled();

    driver.handleUserInput('/compact');

    await vi.waitFor(() => {
      expect(session.compact).toHaveBeenCalledWith({ instruction: undefined });
    });
    expect(harness.createSession).toHaveBeenCalledTimes(1);
    expect(driver.getCurrentSessionId()).toBe('ses-lazy');
  });

  it('lazily creates the session for skill commands (v2 engine)', async () => {
    const session = makeSession({ id: 'ses-lazy', activateSkill: vi.fn(async () => {}) });
    const startupInput: KimiTUIStartupInput = {
      ...makeStartupInput(),
      cliOptions: { ...makeStartupInput().cliOptions, model: 'k2' },
    };
    const { driver, harness } = await makeDriver(
      session,
      {
        listWorkspaceSkills: vi.fn(async () => [
          {
            name: 'my-skill',
            description: 'A test skill',
            path: '/tmp/my-skill',
            source: 'user',
          },
        ]),
        listPluginCommands: vi.fn(async () => []),
      },
      startupInput,
    );
    await (
      driver as unknown as { refreshSkillCommands(): Promise<void> }
    ).refreshSkillCommands();

    expect(harness.createSession).not.toHaveBeenCalled();

    driver.handleUserInput('/skill:my-skill src/app.ts');

    await vi.waitFor(() => {
      expect(session.promptWithSkills).toHaveBeenCalledWith(
        '/skill:my-skill src/app.ts',
        [{ name: 'my-skill', args: 'src/app.ts' }],
        { promptId: expect.any(String) },
      );
      expect(driver.state.transcriptEntries.filter((entry) => entry.kind === 'user')).toMatchObject([
        { content: '/skill:my-skill src/app.ts' },
      ]);
    });
    expect(session.activateSkill).not.toHaveBeenCalled();
    expect(harness.createSession).toHaveBeenCalledTimes(1);
    expect(driver.getCurrentSessionId()).toBe('ses-lazy');
  });

  it('submits inline skill tokens with the prompt as one grouped submission (v2 engine)', async () => {
    const session = makeSession({ id: 'ses-lazy' });
    const startupInput: KimiTUIStartupInput = {
      ...makeStartupInput(),
      cliOptions: { ...makeStartupInput().cliOptions, model: 'k2' },
    };
    const { driver } = await makeDriver(
      session,
      {
        listWorkspaceSkills: vi.fn(async () => [
          { name: 'review', description: 'Review skill', path: '/tmp/review', source: 'user' },
          { name: 'security', description: 'Security skill', path: '/tmp/security', source: 'user' },
        ]),
        listPluginCommands: vi.fn(async () => []),
      },
      startupInput,
    );
    await (
      driver as unknown as { refreshSkillCommands(): Promise<void> }
    ).refreshSkillCommands();

    driver.handleUserInput('please /skill:review and /skill:security this change');

    await vi.waitFor(() => {
      expect(session.promptWithSkills).toHaveBeenCalledWith(
        'please /skill:review and /skill:security this change',
        [{ name: 'review' }, { name: 'security' }],
        { promptId: expect.any(String) },
      );
    });
    expect(session.prompt).not.toHaveBeenCalled();
    expect(session.activateSkill).not.toHaveBeenCalled();
  });

  it('binds a manually typed command to the visible variant when the default is hidden', async () => {
    const session = makeSession({ id: 'ses-lazy' });
    const path = '/work/B/review/SKILL.md';
    const { driver } = await makeDriver(session, {
      listWorkspaceSkills: vi.fn(async () => [
        { name: 'review', description: 'Review skill', path: '/work/A/review/SKILL.md', source: 'project', workspaceDir: '/work/A', scopes: ['web'] },
        { name: 'review', description: 'Review skill', path, source: 'project', workspaceDir: '/work/B', scopes: ['tui'] },
      ]),
      listPluginCommands: vi.fn(async () => []),
    });
    await (driver as unknown as { refreshSkillCommands(): Promise<void> }).refreshSkillCommands();

    driver.handleUserInput('/skill:review');

    await vi.waitFor(() => {
      expect(session.promptWithSkills).toHaveBeenCalledWith('/skill:review', [
        expect.objectContaining({ name: 'review', path }),
      ], { promptId: expect.any(String) });
    });
  });

  it.each([
    ['/skill:Review', '/work/A/review/SKILL.md'],
    ['/skill:review', '/work/B/review/SKILL.md'],
  ])('preserves the matching case variant for manually typed command %s', async (command, path) => {
    const session = makeSession({ id: 'ses-lazy' });
    const { driver } = await makeDriver(session, {
      listWorkspaceSkills: vi.fn(async () => [
        { name: 'Review', description: 'Review skill', path: '/work/A/review/SKILL.md', source: 'project', workspaceDir: '/work/A' },
        { name: 'review', description: 'Review skill', path: '/work/B/review/SKILL.md', source: 'project', workspaceDir: '/work/B' },
      ]),
      listPluginCommands: vi.fn(async () => []),
    });
    await (driver as unknown as { refreshSkillCommands(): Promise<void> }).refreshSkillCommands();

    driver.handleUserInput(command);

    await vi.waitFor(() => {
      expect(session.promptWithSkills).toHaveBeenCalledWith(command, [
        expect.objectContaining({ path }),
      ], { promptId: expect.any(String) });
    });
  });

  it('restores selected variant bindings when recalling a queued skill', async () => {
    const session = makeSession({ id: 'ses-lazy' });
    const { driver } = await makeDriver(session, {
      listWorkspaceSkills: vi.fn(async () => [
        { name: 'review', description: 'Review skill', path: '/work/A/review/SKILL.md', source: 'project', workspaceDir: '/work/A' },
        { name: 'review', description: 'Review skill', path: '/work/B/review/SKILL.md', source: 'project', workspaceDir: '/work/B' },
      ]),
      listPluginCommands: vi.fn(async () => []),
    });
    await (driver as unknown as { refreshSkillCommands(): Promise<void> }).refreshSkillCommands();
    const variants = driver as unknown as { skillVariantPaths: Map<number, { commandName: string; path: string }> };
    const path = '/work/B/review/SKILL.md';
    variants.skillVariantPaths.set(0, { commandName: 'skill:review', path });
    driver.state.appState.streamingPhase = 'waiting';
    driver.handleUserInput('/skill:review');
    await vi.waitFor(() => { expect(driver.state.queuedMessages).toHaveLength(1); });

    driver.retainSkillVariantSelection('');
    expect(variants.skillVariantPaths.size).toBe(0);
    const recalled = driver.recallLastQueued();
    expect(recalled).toBeDefined();
    expect(driver.skillVariantPathForCommand('skill:review', 0)).toBe(path);

    driver.handleUserInput(recalled!.text);
    await vi.waitFor(() => { expect(driver.state.queuedMessages).toHaveLength(1); });
    expect(driver.state.queuedMessages[0]).toMatchObject({
      text: '/skill:review',
      inlineSkillActivations: [{ skillName: 'review', path }],
    });
  });

  it('restores variant bindings for returned skill drafts', async () => {
    const session = makeSession({ id: 'ses-lazy' });
    const { driver } = await makeDriver(session, {
      listWorkspaceSkills: vi.fn(async () => [
        { name: 'review', description: 'Review skill', path: '/work/A/review/SKILL.md', source: 'project', workspaceDir: '/work/A' },
        { name: 'review', description: 'Review skill', path: '/work/B/review/SKILL.md', source: 'project', workspaceDir: '/work/B' },
      ]),
      listPluginCommands: vi.fn(async () => []),
    });
    await (driver as unknown as { refreshSkillCommands(): Promise<void> }).refreshSkillCommands();
    const path = '/work/B/review/SKILL.md';

    driver.restoreInputText('/skill:review', [{ skillName: 'review', path }]);
    expect(driver.skillVariantPathForCommand('skill:review', 0)).toBe(path);

    driver.state.appState.streamingPhase = 'waiting';
    driver.handleUserInput('/skill:review');
    await vi.waitFor(() => { expect(driver.state.queuedMessages).toHaveLength(1); });
    expect(driver.state.queuedMessages[0]).toMatchObject({
      text: '/skill:review',
      inlineSkillActivations: [{ skillName: 'review', path }],
    });
  });

  it('records selected variant metadata on live transcript entries', async () => {
    const session = makeSession({ id: 'ses-lazy' });
    const path = '/work/B/review/SKILL.md';
    const { driver } = await makeDriver(session, {
      listWorkspaceSkills: vi.fn(async () => [
        { name: 'review', description: 'Review skill', path: '/work/A/review/SKILL.md', source: 'project', workspaceDir: '/work/A' },
        { name: 'review', description: 'Review skill', path, source: 'project', workspaceDir: '/work/B' },
      ]),
      listPluginCommands: vi.fn(async () => []),
    });
    await (driver as unknown as { refreshSkillCommands(): Promise<void> }).refreshSkillCommands();
    driver.restoreInputText('/skill:review', [{ skillName: 'review', path }]);

    driver.handleUserInput('/skill:review');

    await vi.waitFor(() => {
      expect(session.promptWithSkills).toHaveBeenCalledWith('/skill:review', [
        expect.objectContaining({ name: 'review', path }),
      ], { promptId: expect.any(String) });
    });
    const entry = driver.state.transcriptEntries.find((item) => item.kind === 'user' && item.content === '/skill:review');
    expect(entry?.inlineSkillActivations).toEqual([
      expect.objectContaining({ skillName: 'review', path }),
    ]);
  });

  it('retains valid variant bindings across skill list refreshes', async () => {
    const session = makeSession({ id: 'ses-lazy' });
    const path = '/work/B/review/SKILL.md';
    let skills = [
      { name: 'review', description: 'Review skill', path: '/work/A/review/SKILL.md', source: 'project' as const, workspaceDir: '/work/A' },
      { name: 'review', description: 'Review skill', path, source: 'project' as const, workspaceDir: '/work/B' },
    ];
    const { driver } = await makeDriver(session, {
      listWorkspaceSkills: vi.fn(async () => skills),
      listPluginCommands: vi.fn(async () => []),
    });
    await (driver as unknown as { refreshSkillCommands(): Promise<void> }).refreshSkillCommands();
    driver.restoreInputText('/skill:review', [{ skillName: 'review', path }]);

    await (driver as unknown as { refreshSkillCommands(): Promise<void> }).refreshSkillCommands();

    expect(driver.state.editor.getText()).toBe('/skill:review');
    expect(driver.skillVariantPathForCommand('skill:review', 0)).toBe(path);

    skills = skills.filter((skill) => skill.path !== path);
    await (driver as unknown as { refreshSkillCommands(): Promise<void> }).refreshSkillCommands();
    expect(driver.skillVariantPathForCommand('skill:review', 0)).toBeUndefined();
  });

  it('clears stale variant bindings when restoring replacement text', async () => {
    const selectedPath = '/work/B/review/SKILL.md';
    const session = makeSession({
      listSkills: vi.fn(async () => [
        { name: 'review', description: 'Review skill', path: '/work/A/review/SKILL.md', source: 'project', workspaceDir: '/work/A' },
        { name: 'review', description: 'Review skill', path: selectedPath, source: 'project', workspaceDir: '/work/B' },
      ]),
    });
    const { driver } = await makeDriver(session);
    await (
      driver as unknown as { refreshSkillCommands(s: unknown): Promise<void> }
    ).refreshSkillCommands(session);
    driver.restoreInputText('/skill:review', [{ skillName: 'review', path: selectedPath }]);
    expect(driver.skillVariantPathForCommand('skill:review', 0)).toBe(selectedPath);

    driver.restoreInputText('/skill:review');

    expect(driver.skillVariantPathForCommand('skill:review', 0)).toBeUndefined();

    driver.restoreInputText('/skill:review', [{ skillName: 'review', path: selectedPath }]);
    expect(driver.skillVariantPathForCommand('skill:review', 0)).toBe(selectedPath);
  });

  it('keeps identical command text with different variant paths through history reload', async () => {
    const session = makeSession({ id: 'ses-lazy' });
    const pathA = '/work/A/review/SKILL.md';
    const pathB = '/work/B/review/SKILL.md';
    const { driver } = await makeDriver(session, {
      listWorkspaceSkills: vi.fn(async () => [
        { name: 'review', description: 'Review skill', path: pathA, source: 'project', workspaceDir: '/work/A' },
        { name: 'review', description: 'Review skill', path: pathB, source: 'project', workspaceDir: '/work/B' },
      ]),
      listPluginCommands: vi.fn(async () => []),
    });
    await (driver as unknown as { refreshSkillCommands(): Promise<void> }).refreshSkillCommands();
    driver.persistInputHistory = Object.getPrototypeOf(driver).persistInputHistory;
    const history = await import('#/utils/history/input-history');
    const { getInputHistoryFile } = await import('#/utils/paths');
    const { mkdtemp, rm } = await import('node:fs/promises');
    const { tmpdir } = await import('node:os');
    const { join } = await import('pathe');
    const home = await mkdtemp(join(tmpdir(), 'kimi-skill-history-variants-'));
    vi.stubEnv('KIMI_CODE_HOME', home);
    const file = getInputHistoryFile(driver.state.appState.workDir);
    const text = '/skill:review';
    const entries = driver as unknown as {
      inputHistoryEntries: { inlineSkillActivations?: { path?: string }[] }[];
    };
    const paths = () => entries.inputHistoryEntries.map((entry) => entry.inlineSkillActivations?.[0]?.path);
    try {
      driver.restoreInputText(text, [{ skillName: 'review', path: pathA, start: 0 }]);
      await driver.persistInputHistory(text);
      driver.restoreInputText(text, [{ skillName: 'review', path: pathB, start: 0 }]);
      await driver.persistInputHistory(text);

      expect(paths()).toEqual([pathB, pathA]);
      const persisted = await history.loadInputHistory(file);
      expect(persisted.map((entry) => entry.inlineSkillActivations?.[0]?.path)).toEqual([pathA, pathB]);

      entries.inputHistoryEntries = [];
      await (driver as unknown as { loadPersistedInputHistory(): Promise<void> }).loadPersistedInputHistory();
      expect(paths()).toEqual([pathB, pathA]);
    } finally {
      await rm(home, { recursive: true, force: true });
    }
  });

  it('restores skill variants from input history without losing duplicate bindings', async () => {
    const session = makeSession({ id: 'ses-lazy' });
    const { driver } = await makeDriver(session, {
      listWorkspaceSkills: vi.fn(async () => [
        { name: 'review', description: 'Review skill', path: '/work/A/review/SKILL.md', source: 'project', workspaceDir: '/work/A' },
        { name: 'review', description: 'Review skill', path: '/work/B/review/SKILL.md', source: 'project', workspaceDir: '/work/B' },
      ]),
      listPluginCommands: vi.fn(async () => []),
    });
    await (driver as unknown as { refreshSkillCommands(): Promise<void> }).refreshSkillCommands();
    driver.persistInputHistory = Object.getPrototypeOf(driver).persistInputHistory;
    const history = await import('#/utils/history/input-history');
    const { getInputHistoryFile } = await import('#/utils/paths');
    const { mkdtemp, rm } = await import('node:fs/promises');
    const { tmpdir } = await import('node:os');
    const { join } = await import('pathe');
    const home = await mkdtemp(join(tmpdir(), 'kimi-skill-input-history-'));
    vi.stubEnv('KIMI_CODE_HOME', home);
    const file = getInputHistoryFile(driver.state.appState.workDir);
    const pathA = '/work/A/review/SKILL.md';
    const pathB = '/work/B/review/SKILL.md';
    const text = '/skill:review /skill:review';
    const trimmed = text.trim();
    const variant = (path: string, start: number): InlineSkillActivation => ({
      skillName: 'review', path, start, occurrences: [{ commandName: 'skill:review', start }],
    });
    try {
      driver.restoreInputText(text, [variant(pathB, 0), variant(pathB, 14)]);
      await driver.persistInputHistory(text);
      expect(await history.loadInputHistory(file)).toEqual([{
        content: trimmed,
        inlineSkillActivations: [{
          skillName: 'review',
          path: pathB,
          start: 0,
          occurrences: [
            { commandName: 'skill:review', start: 0 },
            { commandName: 'skill:review', start: 14 },
          ],
        }],
      }]);
      await driver.persistInputHistory('another prompt');
      driver.restoreInputText(text, [variant(pathA, 0), variant(pathA, 14)]);
      await driver.persistInputHistory(text);
      const entries = await history.loadInputHistory(file);
      expect(entries).toHaveLength(3);
      expect(entries[0]?.inlineSkillActivations?.[0]?.path).toBe(pathB);
      expect(entries[1]?.content).toBe('another prompt');
      expect(entries[2]?.inlineSkillActivations?.[0]?.path).toBe(pathA);

      driver.state.editor.onHistoryDraftSave?.();
      driver.state.editor.onRecall?.(trimmed, -1);
      expect(driver.skillVariantPathForCommand('skill:review', 0)).toBe(pathA);
      expect(driver.skillVariantPathForCommand('skill:review', 14)).toBe(pathA);
      driver.state.editor.onRecall?.('another prompt', -1);
      expect(driver.skillVariantPathForCommand('skill:review', 0)).toBeUndefined();
      expect(driver.skillVariantPathForCommand('skill:review', 14)).toBeUndefined();
      driver.state.editor.onRecall?.(trimmed, -1);
      expect(driver.skillVariantPathForCommand('skill:review', 0)).toBe(pathB);
      expect(driver.skillVariantPathForCommand('skill:review', 14)).toBe(pathB);
      driver.state.editor.onHistoryDraftRestore?.('prompt');
      expect(driver.skillVariantPathForCommand('skill:review', 0)).toBe(pathA);
      expect(driver.skillVariantPathForCommand('skill:review', 14)).toBe(pathA);

      (driver as unknown as { inputHistoryEntries: unknown[] }).inputHistoryEntries = [];
      driver.retainSkillVariantSelection('');
      await (driver as unknown as { loadPersistedInputHistory(): Promise<void> }).loadPersistedInputHistory();
      driver.state.editor.onHistoryDraftSave?.();
      driver.state.editor.onRecall?.(trimmed, -1);
      expect(driver.skillVariantPathForCommand('skill:review', 0)).toBe(pathA);
      expect(driver.skillVariantPathForCommand('skill:review', 14)).toBe(pathA);
      driver.state.editor.onRecall?.('another prompt', -1);
      expect(driver.skillVariantPathForCommand('skill:review', 0)).toBeUndefined();
      expect(driver.skillVariantPathForCommand('skill:review', 14)).toBeUndefined();
      driver.state.editor.onRecall?.(trimmed, -1);
      expect(driver.skillVariantPathForCommand('skill:review', 0)).toBe(pathB);
      expect(driver.skillVariantPathForCommand('skill:review', 14)).toBe(pathB);
    } finally {
      await rm(home, { recursive: true, force: true });
    }
  });

  it('keeps skill variants aligned with editor recall when non-adjacent prompts repeat', async () => {
    const session = makeSession({ id: 'ses-lazy' });
    const pathA = '/work/A/review/SKILL.md';
    const pathB = '/work/B/review/SKILL.md';
    const { driver } = await makeDriver(session, {
      listWorkspaceSkills: vi.fn(async () => [
        { name: 'review', description: 'Review skill', path: pathA, source: 'project', workspaceDir: '/work/A' },
        { name: 'review', description: 'Review skill', path: pathB, source: 'project', workspaceDir: '/work/B' },
      ]),
      listPluginCommands: vi.fn(async () => []),
    });
    await (driver as unknown as { refreshSkillCommands(): Promise<void> }).refreshSkillCommands();
    driver.persistInputHistory = Object.getPrototypeOf(driver).persistInputHistory;
    const { mkdtemp, rm } = await import('node:fs/promises');
    const { tmpdir } = await import('node:os');
    const { join } = await import('pathe');
    const home = await mkdtemp(join(tmpdir(), 'kimi-skill-history-dedupe-'));
    vi.stubEnv('KIMI_CODE_HOME', home);
    try {
      driver.restoreInputText('/skill:review alpha', [{ skillName: 'review', path: pathA, start: 0 }]);
      await driver.persistInputHistory('/skill:review alpha');
      await driver.persistInputHistory('repeat me');
      driver.restoreInputText('/skill:review beta', [{ skillName: 'review', path: pathB, start: 0 }]);
      await driver.persistInputHistory('/skill:review beta');
      await driver.persistInputHistory('repeat me');

      driver.state.editor.clearHistory();
      (driver as unknown as { inputHistoryEntries: unknown[] }).inputHistoryEntries = [];
      driver.restoreInputText('');
      await (driver as unknown as { loadPersistedInputHistory(): Promise<void> }).loadPersistedInputHistory();

      driver.state.editor.handleInput('\u001B[A');
      expect(driver.state.editor.getText()).toBe('repeat me');
      expect(driver.skillVariantPathForCommand('skill:review', 0)).toBeUndefined();

      driver.state.editor.handleInput('\u001B[A');
      expect(driver.state.editor.getText()).toBe('/skill:review beta');
      expect(driver.skillVariantPathForCommand('skill:review', 0)).toBe(pathB);

      driver.state.editor.handleInput('\u001B[A');
      expect(driver.state.editor.getText()).toBe('/skill:review alpha');
      expect(driver.skillVariantPathForCommand('skill:review', 0)).toBe(pathA);

      driver.state.editor.handleInput('\u001B[B');
      expect(driver.state.editor.getText()).toBe('/skill:review beta');
      expect(driver.skillVariantPathForCommand('skill:review', 0)).toBe(pathB);

      driver.state.editor.handleInput('\u001B[B');
      expect(driver.state.editor.getText()).toBe('repeat me');
      expect(driver.skillVariantPathForCommand('skill:review', 0)).toBeUndefined();
    } finally {
      await rm(home, { recursive: true, force: true });
    }
  });

  it('keeps both variants through queue recall and invalidates edited positions', async () => {
    const session = makeSession({ id: 'ses-lazy' });
    const { driver } = await makeDriver(session, {
      listWorkspaceSkills: vi.fn(async () => [
        { name: 'review', description: 'Review skill', path: '/work/A/review/SKILL.md', source: 'project', workspaceDir: '/work/A' },
        { name: 'review', description: 'Review skill', path: '/work/B/review/SKILL.md', source: 'project', workspaceDir: '/work/B' },
      ]),
      listPluginCommands: vi.fn(async () => []),
    });
    await (driver as unknown as { refreshSkillCommands(): Promise<void> }).refreshSkillCommands();
    const text = '/skill:review /skill:review';
    const pathA = '/work/A/review/SKILL.md';
    const pathB = '/work/B/review/SKILL.md';
    driver.restoreInputText(text, [
      { skillName: 'review', path: pathA, start: 0 },
      { skillName: 'review', path: pathB, start: 14 },
    ]);
    driver.state.appState.streamingPhase = 'waiting';
    driver.handleUserInput(text);
    await vi.waitFor(() => { expect(driver.state.queuedMessages).toHaveLength(1); });
    expect(driver.state.queuedMessages[0]).toMatchObject({
      inlineSkillActivations: [
        { skillName: 'review', path: pathA, start: 0 },
        { skillName: 'review', path: pathB, start: 14 },
      ],
    });

    driver.retainSkillVariantSelection('');
    const recalled = driver.recallLastQueued();
    expect(recalled).toBeDefined();
    expect(driver.skillVariantPathForCommand('skill:review', 0)).toBe(pathA);
    expect(driver.skillVariantPathForCommand('skill:review', 14)).toBe(pathB);
    driver.retainSkillVariantSelection(`note ${text}`);
    expect(driver.skillVariantPathForCommand('skill:review', 0)).toBeUndefined();
    expect(driver.skillVariantPathForCommand('skill:review', 14)).toBeUndefined();

    driver.restoreInputText(
      recalled!.text,
      recalled !== undefined && 'inlineSkillActivations' in recalled ? recalled.inlineSkillActivations : undefined,
    );
    driver.handleUserInput(recalled!.text);
    await vi.waitFor(() => { expect(driver.state.queuedMessages).toHaveLength(1); });
    expect(driver.state.queuedMessages[0]).toMatchObject({
      inlineSkillActivations: [
        { skillName: 'review', path: pathA, start: 0 },
        { skillName: 'review', path: pathB, start: 14 },
      ],
    });
  });

  it('combines a leading skill command with later inline skills into one submission (v2 engine)', async () => {
    const session = makeSession({ id: 'ses-lazy' });
    const startupInput: KimiTUIStartupInput = {
      ...makeStartupInput(),
      cliOptions: { ...makeStartupInput().cliOptions, model: 'k2' },
    };
    const { driver } = await makeDriver(
      session,
      {
        listWorkspaceSkills: vi.fn(async () => [
          { name: 'review', description: 'Review skill', path: '/tmp/review', source: 'user' },
          { name: 'security', description: 'Security skill', path: '/tmp/security', source: 'user' },
        ]),
        listPluginCommands: vi.fn(async () => []),
      },
      startupInput,
    );
    await (
      driver as unknown as { refreshSkillCommands(): Promise<void> }
    ).refreshSkillCommands();

    driver.handleUserInput('/skill:review check this /skill:security');

    await vi.waitFor(() => {
      expect(session.promptWithSkills).toHaveBeenCalledWith(
        '/skill:review check this /skill:security',
        [{ name: 'review' }, { name: 'security' }],
        { promptId: expect.any(String) },
      );
    });
    expect(session.activateSkill).not.toHaveBeenCalled();
  });

  it('bundles a repeated leading skill as one bundled submission (v2 engine)', async () => {
    const session = makeSession({ id: 'ses-lazy' });
    const startupInput: KimiTUIStartupInput = {
      ...makeStartupInput(),
      cliOptions: { ...makeStartupInput().cliOptions, model: 'k2' },
    };
    const { driver } = await makeDriver(
      session,
      {
        listWorkspaceSkills: vi.fn(async () => [
          { name: 'review', description: 'Review skill', path: '/tmp/review', source: 'user' },
        ]),
        listPluginCommands: vi.fn(async () => []),
      },
      startupInput,
    );
    await (
      driver as unknown as { refreshSkillCommands(): Promise<void> }
    ).refreshSkillCommands();

    driver.handleUserInput('/skill:review check /skill:review');

    await vi.waitFor(() => {
      expect(session.promptWithSkills).toHaveBeenCalledWith('/skill:review check /skill:review', [
        { name: 'review' },
      ], { promptId: expect.any(String) });
    });
    expect(session.activateSkill).not.toHaveBeenCalled();
  });

  it('passes no args in a bundle while media rides the prompt parts (v2 engine)', async () => {
    const session = makeSession({ id: 'ses-lazy' });
    const startupInput: KimiTUIStartupInput = {
      ...makeStartupInput(),
      cliOptions: { ...makeStartupInput().cliOptions, model: 'k2' },
    };
    const { driver } = await makeDriver(
      session,
      {
        listWorkspaceSkills: vi.fn(async () => [
          { name: 'review', description: 'Review skill', path: '/tmp/review', source: 'user' },
          { name: 'security', description: 'Security skill', path: '/tmp/security', source: 'user' },
        ]),
        listPluginCommands: vi.fn(async () => []),
      },
      startupInput,
    );
    await (
      driver as unknown as { refreshSkillCommands(): Promise<void> }
    ).refreshSkillCommands();
    const imageStore = (driver as unknown as { imageStore: ImageAttachmentStore }).imageStore;
    const attachment = imageStore.addImage(new Uint8Array([0xaa, 0xbb]), 'image/png', 1, 1);

    driver.handleUserInput(`/skill:review inspect ${attachment.placeholder} /skill:security`);

    await vi.waitFor(() => {
      expect(session.promptWithSkills).toHaveBeenCalledWith(
        [
          { type: 'text', text: '/skill:review inspect ' },
          { type: 'image_url', imageUrl: { url: 'data:image/png;base64,qrs=' } },
          { type: 'text', text: ' /skill:security' },
        ],
        [{ name: 'review' }, { name: 'security' }],
        { promptId: expect.any(String) },
      );
    });
  });

  it('bundles newline-separated skills with the leading one included (v2 engine)', async () => {
    const session = makeSession({ id: 'ses-lazy' });
    const startupInput: KimiTUIStartupInput = {
      ...makeStartupInput(),
      cliOptions: { ...makeStartupInput().cliOptions, model: 'k2' },
    };
    const { driver } = await makeDriver(
      session,
      {
        listWorkspaceSkills: vi.fn(async () => [
          { name: 'review', description: 'Review skill', path: '/tmp/review', source: 'user' },
          { name: 'security', description: 'Security skill', path: '/tmp/security', source: 'user' },
        ]),
        listPluginCommands: vi.fn(async () => []),
      },
      startupInput,
    );
    await (
      driver as unknown as { refreshSkillCommands(): Promise<void> }
    ).refreshSkillCommands();

    driver.handleUserInput('/skill:review\ncheck this /skill:security');

    await vi.waitFor(() => {
      expect(session.promptWithSkills).toHaveBeenCalledWith(
        '/skill:review\ncheck this /skill:security',
        [{ name: 'review' }, { name: 'security' }],
        { promptId: expect.any(String) },
      );
    });
    expect(session.prompt).not.toHaveBeenCalled();
  });

  it('scans inline skills in messages that start with an unknown slash token (v2 engine)', async () => {
    const session = makeSession({ id: 'ses-lazy' });
    const startupInput: KimiTUIStartupInput = {
      ...makeStartupInput(),
      cliOptions: { ...makeStartupInput().cliOptions, model: 'k2' },
    };
    const { driver } = await makeDriver(
      session,
      {
        listWorkspaceSkills: vi.fn(async () => [
          { name: 'review', description: 'Review skill', path: '/tmp/review', source: 'user' },
        ]),
        listPluginCommands: vi.fn(async () => []),
      },
      startupInput,
    );
    await (
      driver as unknown as { refreshSkillCommands(): Promise<void> }
    ).refreshSkillCommands();

    driver.handleUserInput('/dance please use /skill:review');

    await vi.waitFor(() => {
      expect(session.promptWithSkills).toHaveBeenCalledWith(
        '/dance please use /skill:review',
        [{ name: 'review' }],
        { promptId: expect.any(String) },
      );
    });
    expect(session.prompt).not.toHaveBeenCalled();
  });

  it.each([
    { input: '/skill:review check', skills: [{ name: 'review', args: 'check' }] },
    { input: 'check /skill:review', skills: [{ name: 'review' }] },
    { input: '/skill:review check /skill:review', skills: [{ name: 'review' }] },
  ])('submits a skill prompt at an idle goal boundary ($input)', async ({ input, skills }) => {
    const session = makeSession({
      id: 'ses-lazy',
      listSkills: vi.fn(async () => [
        { name: 'review', description: 'Review skill', path: '/tmp/review', source: 'user' },
      ]),
    });
    const startupInput: KimiTUIStartupInput = {
      ...makeStartupInput(),
      cliOptions: { ...makeStartupInput().cliOptions, model: 'k2' },
    };
    const { driver } = await makeDriver(
      session,
      {
        listWorkspaceSkills: vi.fn(async () => [
          { name: 'review', description: 'Review skill', path: '/tmp/review', source: 'user' },
        ]),
        listPluginCommands: vi.fn(async () => []),
      },
      startupInput,
    );
    await (
      driver as unknown as { refreshSkillCommands(): Promise<void> }
    ).refreshSkillCommands();
    await (driver as unknown as { ensureSession(): Promise<unknown> }).ensureSession();
    driver.state.appState.goal = makeActiveGoalSnapshot();

    driver.state.editor.setText(input);
    driver.state.editor.handleInput('\r');

    await vi.waitFor(() => {
      expect(session.promptWithSkills).toHaveBeenCalledWith(input, skills, { promptId: expect.any(String) });
    });
    expect(driver.state.queuedMessages).toEqual([]);
    expect(driver.state.appState.goal?.status).toBe('active');
  });

  it.each([false, true])('queues a leading-combo bundle while busy instead of rejecting it (goal=%s)', async (goalActive) => {
    const session = makeSession({ id: 'ses-lazy' });
    const startupInput: KimiTUIStartupInput = {
      ...makeStartupInput(),
      cliOptions: { ...makeStartupInput().cliOptions, model: 'k2' },
    };
    const { driver } = await makeDriver(
      session,
      {
        listWorkspaceSkills: vi.fn(async () => [
          { name: 'review', description: 'Review skill', path: '/tmp/review', source: 'user' },
          { name: 'security', description: 'Security skill', path: '/tmp/security', source: 'user' },
        ]),
        listPluginCommands: vi.fn(async () => []),
      },
      startupInput,
    );
    await (driver as unknown as { ensureSession(): Promise<unknown> }).ensureSession();
    await (
      driver as unknown as { refreshSkillCommands(): Promise<void> }
    ).refreshSkillCommands();
    if (goalActive) driver.state.appState.goal = makeActiveGoalSnapshot();
    driver.state.appState.streamingPhase = 'waiting';

    driver.handleUserInput('/skill:review check this /skill:security');

    expect(session.promptWithSkills).not.toHaveBeenCalled();
    expect(driver.state.queuedMessages).toEqual([
      expect.objectContaining({
        text: '/skill:review check this /skill:security',
        inlineSkillActivations: [
          { skillName: 'review', start: 0 },
          { skillName: 'security', start: 25 },
        ],
      }),
    ]);
  });

  it('keeps submitted skill history when the grouped submission is rejected (v2 engine)', async () => {
    const session = makeSession({
      id: 'ses-lazy',
      listSkills: vi.fn(async () => [
        { name: 'review', description: 'Review skill', path: '/tmp/review', source: 'user' },
      ]),
      promptWithSkills: vi.fn(async () => {
        throw new Error('Skill "review" was not found');
      }),
    });
    const startupInput: KimiTUIStartupInput = {
      ...makeStartupInput(),
      cliOptions: { ...makeStartupInput().cliOptions, model: 'k2' },
    };
    const { driver } = await makeDriver(
      session,
      {
        listWorkspaceSkills: vi.fn(async () => [
          { name: 'review', description: 'Review skill', path: '/tmp/review', source: 'user' },
        ]),
        listPluginCommands: vi.fn(async () => []),
      },
      startupInput,
    );
    await (
      driver as unknown as { refreshSkillCommands(): Promise<void> }
    ).refreshSkillCommands();

    driver.handleUserInput('please /skill:review');

    await vi.waitFor(() => {
      expect(session.promptWithSkills).toHaveBeenCalled();
    });
    await vi.waitFor(() => {
      expect(driver.state.appState.streamingPhase).toBe('idle');
    });
    expect(driver.state.transcriptEntries.filter((entry) => entry.kind === 'user')).toMatchObject([
      { content: 'please /skill:review', skillNames: ['review'] },
    ]);
  });

  it('refreshes the view through the stale-reload handler while the prompt stays in flight (v2 engine)', async () => {
    let staleReload!: () => Promise<void>;
    let releasePrompt!: () => void;
    const session = makeSession({
      id: 'ses-1',
      setStaleReloadHandler: vi.fn((handler: () => Promise<void>) => {
        staleReload = handler;
      }),
      prompt: vi.fn(
        () =>
          new Promise<void>((resolve) => {
            releasePrompt = resolve;
          }),
      ),
    });
    const { driver, harness } = await makeDriver(session, { reloadSession: vi.fn() });

    driver.handleUserInput('original message');
    await vi.waitFor(() => {
      expect(session.prompt).toHaveBeenCalledTimes(1);
    });
    driver.handleUserInput('queued while reloading');
    driver.state.editor.setText('typed during reload');
    checkUserErrors(driver);

    await staleReload();

    expect(driver.state.appState.streamingPhase).not.toBe('idle');
    expect(driver.state.transcriptEntries.filter((entry) => entry.kind === 'user')).toMatchObject([
      { content: 'original message' },
    ]);
    expect(driver.state.queuedMessages).toMatchObject([{ text: 'queued while reloading' }]);
    expect(driver.state.editor.getText()).toBe('typed during reload');
    expect(harness.reloadSession).not.toHaveBeenCalled();
    expect(session.close).not.toHaveBeenCalled();
    expect(session.prompt).toHaveBeenCalledTimes(1);
    releasePrompt();
  });

  it('applies the relocated work location when a stale reload moves the session into a worktree', async () => {
    let staleReload!: () => Promise<void>;
    const movedDir = await mkdtemp(join(tmpdir(), 'kimi-stale-wt-'));
    try {
      const session = makeSession({
        id: 'ses-moved',
        setStaleReloadHandler: vi.fn((handler: () => Promise<void>) => {
          staleReload = handler;
        }),
      });
      const { driver, harness } = await makeDriver(session, {
        resolveWorkLocation: vi.fn(async (cwd: string) => ({
          cwd,
          projectRoot: '/tmp/proj-a',
          isGitRepo: true,
          worktree: { root: cwd, name: 'wt-moved', repoRoot: '/tmp/proj-a' },
        })),
      });

      session.workDir = movedDir;
      checkUserErrors(driver);
      await staleReload();

      expect(driver.state.appState.workDir).toBe(movedDir);
      expect(driver.state.appState.worktree).toEqual({
        root: movedDir,
        name: 'wt-moved',
        repoRoot: '/tmp/proj-a',
      });
      expect(harness.resolveWorkLocation).toHaveBeenCalledWith(movedDir);
    } finally {
      await rm(movedDir, { recursive: true, force: true });
    }
  });

  it('asks to rerun /undo after the SDK reloaded a stale session (v2 engine)', async () => {
    const session = makeSession({
      id: 'ses-1',
      undoHistory: vi.fn(async () => {
        throw new KimiError(ErrorCodes.SESSION_STALE, 'stale');
      }),
    });
    const { driver, harness } = await makeDriver(session, { reloadSession: vi.fn() });

    driver.handleUserInput('hello');
    driver.state.appState.streamingPhase = 'idle';
    driver.handleUserInput('/undo');
    await confirmUndoSelection(driver);

    await vi.waitFor(() => {
      expect(stripSgr(renderTranscript(driver))).toContain('run /undo again');
    });
    expect(harness.reloadSession).not.toHaveBeenCalled();
  });

  it.each([
    ['two words', '/plug:cmd two words'],
    ['', '/plug:cmd'],
  ])('shows a wrapped occupied notice and restores $1 after cancellation', async (args, expected) => {
    const message =
      'This session is in use by another Kimi Code process. Stop the session in that process or exit it, then try again.';
    const session = makeSession({
      activatePluginCommand: vi.fn(async () => {
        throw new KimiError(ErrorCodes.SESSION_OCCUPIED, message);
      }),
    });
    const { driver } = await makeDriver(session);

    (
      driver as unknown as {
        activatePluginCommand(s: unknown, pluginId: string, command: string, value: string): void;
      }
    ).activatePluginCommand(session, 'plug', 'cmd', args);
    await vi.waitFor(() => {
      expect(driver.state.editorReplacementMounted).toBe(true);
    });
    const picker = driver.state.editorContainer.children[0] as {
      handleInput(data: string): void;
      render(width: number): readonly string[];
    };
    const output = stripSgr(picker.render(40).join(' ')).replaceAll(/\s+/g, ' ');
    expect(output).toContain('Session in use');
    expect(output).toContain(message);
    picker.handleInput('\u001B');

    expect(driver.state.editor.getText()).toBe(expected);
  });

  it.each([
    ['takes over the lock and resends', true],
    ['gives the message back', false],
  ] as const)('offers takeover once a retry is still occupied and %s', async (_label, takeOver) => {
    const occupied = new KimiError(ErrorCodes.SESSION_OCCUPIED, 'in use');
    const prompt = vi
      .fn(async (_input: unknown) => {})
      .mockRejectedValueOnce(occupied)
      .mockRejectedValueOnce(occupied);
    const takeOverLock = vi.fn(async () => ({ status: 'accepted' as const, sessionId: 's-test' }));
    const session = makeSession({ prompt, takeOverLock });
    const { driver } = await makeDriver(session);
    type Picker = { handleInput(data: string): void; render(width: number): readonly string[] };
    const picker = (): Picker => driver.state.editorContainer.children[0] as Picker;

    driver.handleUserInput('hello');
    await vi.waitFor(() => {
      expect(stripSgr(picker().render(80).join(' '))).toContain('Session in use');
    });
    const first = stripSgr(picker().render(80).join(' '));
    expect(first).not.toContain('Take over');
    picker().handleInput('\r');

    await vi.waitFor(() => {
      expect(stripSgr(picker().render(80).join(' '))).toContain('Session still in use');
    });
    expect(stripSgr(picker().render(120).join(' ')).replaceAll(/\s+/g, ' ')).toContain(
      'will save and release the session',
    );
    if (takeOver) picker().handleInput('\u001B[B');
    picker().handleInput('\r');

    if (takeOver) {
      await vi.waitFor(() => {
        expect(prompt).toHaveBeenCalledTimes(3);
      });
      expect(takeOverLock).toHaveBeenCalledTimes(1);
    } else {
      await vi.waitFor(() => {
        expect(driver.state.editor.getText()).toBe('hello');
      });
      expect(prompt).toHaveBeenCalledTimes(2);
      expect(takeOverLock).not.toHaveBeenCalled();
    }
  });

  it('restores rebased skill variants after a manual steer conflict is cancelled', async () => {
    const occupied = new KimiError(ErrorCodes.SESSION_OCCUPIED, 'in use');
    const selectedPath = '/work/B/review/SKILL.md';
    const variants = [
      { name: 'review', description: 'Review skill', path: '/work/A/review/SKILL.md', source: 'project', workspaceDir: '/work/A' },
      { name: 'review', description: 'Review skill', path: selectedPath, source: 'project', workspaceDir: '/work/B' },
    ];
    const session = makeSession({
      listSkills: vi.fn(async () => variants),
      promptWithSkills: vi.fn(async () => {}).mockRejectedValueOnce(occupied).mockRejectedValueOnce(occupied),
    });
    const { driver } = await makeDriver(session);
    await (
      driver as unknown as { refreshSkillCommands(s: unknown): Promise<void> }
    ).refreshSkillCommands(session);
    type Picker = { handleInput(data: string): void; render(width: number): readonly string[] };
    const picker = (): Picker => driver.state.editorContainer.children[0] as Picker;

    (
      driver as unknown as {
        steerMessage(
          session: unknown,
          input: ReadonlyArray<{
            text: string;
            inlineSkillActivations?: ReadonlyArray<{ skillName: string; path: string; start: number }>;
          }>,
          onSettled: undefined,
          manual: boolean,
        ): void;
      }
    ).steerMessage(session, [
      { text: 'before' },
      { text: '/skill:review', inlineSkillActivations: [{ skillName: 'review', path: selectedPath, start: 0 }] },
    ], undefined, true);
    await vi.waitFor(() => {
      expect(stripSgr(picker().render(80).join(' '))).toContain('Session in use');
    });
    picker().handleInput('\r');
    await vi.waitFor(() => {
      expect(stripSgr(picker().render(80).join(' '))).toContain('Session still in use');
    });
    picker().handleInput('\r');

    await vi.waitFor(() => {
      expect(driver.state.editor.getText()).toBe('before\n/skill:review');
    });
    expect(driver.skillVariantPathForCommand('skill:review', 'before\n'.length)).toBe(selectedPath);
  });

  it('renders a bundled replay submission as a single turn', async () => {
    const session = makeSession({ id: 'ses-lazy' });
    const startupInput: KimiTUIStartupInput = {
      ...makeStartupInput(),
      cliOptions: { ...makeStartupInput().cliOptions, model: 'k2' },
    };
    const { driver } = await makeDriver(session, {}, startupInput);
    (session.getResumeState as ReturnType<typeof vi.fn>).mockReturnValue({
      sessionMetadata: {},
      agents: {
        main: {
          config: { modelCapabilities: { max_context_tokens: 100 }, modelAlias: 'k2' },
          plan: null,
          permission: { mode: 'manual' },
          swarmMode: false,
          context: { history: [], tokenCount: 0 },
          background: [],
          toolStore: {},
          replay: [
            {
              type: 'message',
              time: 1,
              message: {
                role: 'user',
                content: [{ type: 'text', text: 'earlier question' }],
                toolCalls: [],
                origin: { kind: 'user' },
              },
            },
            {
              type: 'message',
              time: 2,
              message: {
                role: 'assistant',
                content: [{ type: 'text', text: 'earlier answer' }],
                toolCalls: [],
              },
            },
            {
              type: 'message',
              time: 3,
              message: {
                role: 'user',
                content: [{ type: 'text', text: 'hook note' }],
                toolCalls: [],
                origin: { kind: 'hook_result', event: 'UserPromptSubmit' },
              },
            },
            {
              type: 'message',
              time: 4,
              message: {
                role: 'user',
                content: [
                  { type: 'text', text: 'skill card A body' },
                  { type: 'text', text: 'skill card B body' },
                  { type: 'text', text: 'please /skill:review and /skill:security' },
                ],
                toolCalls: [],
                origin: {
                  kind: 'user',
                  skillActivations: [
                    { activationId: 'act-1', skillName: 'review' },
                    { activationId: 'act-2', skillName: 'security' },
                  ],
                },
              },
            },
            {
              type: 'message',
              time: 5,
              message: {
                role: 'assistant',
                content: [{ type: 'text', text: 'bundled answer' }],
                toolCalls: [],
              },
            },
            {
              type: 'message',
              time: 6,
              message: {
                role: 'user',
                content: [
                  {
                    type: 'text',
                    text: 'skill card C body',
                    meta: { source: 'skill activation', activationId: 'act-3' },
                  },
                  { type: 'text', text: 'please /commit' },
                ],
                toolCalls: [],
                origin: {
                  kind: 'user',
                  skillActivations: [{ activationId: 'act-3', skillName: 'commit' }],
                },
              },
            },
          ],
        },
      },
    });

    const replayed = await driver.sessionReplay.hydrateFromReplay(session as unknown as Session);
    expect(replayed).toBe(true);

    const turns = groupTurns(driver.state.transcriptEntries);
    expect(turns).toHaveLength(3);
    expect(turns[1]!.entries.map((entry) => entry.kind)).toEqual(['assistant', 'user', 'assistant']);
    expect(turns[1]!.entries[0]!.hookResult).toBe(true);
    expect(turns[1]!.entries[1]!.content).toBe('please /skill:review and /skill:security');
    expect(turns[1]!.entries[1]!.skillNames).toEqual(['review', 'security']);
    expect(turns[2]!.entries.map((entry) => entry.kind)).toEqual(['user']);
    expect(turns[2]!.entries[0]!.content).toBe('please /commit');
    expect(stripSgr(renderTranscript(driver))).not.toContain('skill card');
  });

  it('surfaces a warning when replay preserved history around corrupt records', async () => {
    const session = makeSession({
      getResumeState: vi.fn(() => ({
        sessionMetadata: {},
        agents: {
          main: {
            config: { modelCapabilities: { max_context_tokens: 100 }, modelAlias: 'k2' },
            plan: null,
            permission: { mode: 'manual' },
            swarmMode: false,
            context: { history: [], tokenCount: 0 },
            background: [],
            toolStore: {},
            replayWarning: 'Skipped 1 corrupt record while replaying session history (line 3).',
            replay: [
              {
                type: 'message',
                time: 1,
                message: {
                  role: 'user',
                  content: [{ type: 'text', text: 'preserved question' }],
                  toolCalls: [],
                  origin: { kind: 'user' },
                },
              },
            ],
          },
        },
      })),
    });
    const { driver } = await makeDriver(session);

    const replayed = await driver.sessionReplay.hydrateFromReplay(session as unknown as Session);

    expect(replayed).toBe(true);
    const transcript = stripSgr(renderTranscript(driver));
    expect(transcript).toContain('preserved question');
    expect(transcript).toContain(
      'Warning: Skipped 1 corrupt record while replaying session history (line 3).',
    );
  });

  it('reports a replay error instead of treating a failed wire fold as empty history', async () => {
    const session = makeSession({
      getResumeState: vi.fn(() => ({
        sessionMetadata: {},
        agents: {
          main: {
            config: { modelCapabilities: { max_context_tokens: 100 }, modelAlias: 'k2' },
            plan: null,
            permission: { mode: 'manual' },
            swarmMode: false,
            context: { history: [], tokenCount: 0 },
            background: [],
            toolStore: {},
            replayError: 'Agent wire metadata is malformed',
            replay: [],
          },
        },
      })),
    });
    const { driver } = await makeDriver(session);

    const replayed = await driver.sessionReplay.hydrateFromReplay(session as unknown as Session);

    expect(replayed).toBe(false);
    expect(stripSgr(renderTranscript(driver))).toContain(
      'Error: Failed to replay session history: Agent wire metadata is malformed',
    );
  });

  it('focuses Updates with Ctrl+N, pages with Shift+arrows, and returns focus to the editor on Esc', async () => {
    const { driver } = await makeDriver(makeSession());
    const notifications = driver.sessionEventHandler.notifications;
    notifications.setEnabled(true);
    notifications.handleEvent({ type: 'turn.started', agentId: 'main', sessionId: 's1', turnId: 1, origin: { kind: 'user' } });
    for (const [toolCallId, message] of [
      ['n1', 'first update'],
      ['n2', 'second update'],
      ['n3', 'third update'],
    ] as const) {
      notifications.handleEvent({ type: 'tool.call.started', agentId: 'main', sessionId: 's1', origin: 'loop', turnId: 1, toolCallId, name: 'NotifyUser', args: { message } });
      notifications.handleEvent({ type: 'tool.result', agentId: 'main', sessionId: 's1', origin: 'loop', turnId: 1, toolCallId, output: 'Update shown to the user.' });
    }
    driver.state.editor.setText('unsent follow-up');
    const cursor = driver.state.editor.getCursor();
    const { notifyPanel, editor } = driver.state;
    const head = (): string => notifyPanel.render(100)[0]!;
    expect(head()).toContain('main < 3/3 >');
    editor.handleInput('\u000E');
    expect(notifyPanel.focused).toBe(true);
    expect(editor.focused).toBe(false);
    expect(head()).toContain('esc back');
    notifyPanel.handleInput('\u001B[1;2D');
    expect(head()).toContain('main < 2/3 >');
    notifyPanel.handleInput('\u001B[1;2C');
    expect(head()).toContain('main < 3/3 >');
    notifyPanel.handleInput('\u001B');
    expect(editor.focused).toBe(true);
    expect(notifyPanel.focused).toBe(false);
    expect(head()).toContain('ctrl+n to browse');
    expect(driver.state.editor.getText()).toBe('unsent follow-up');
    expect(driver.state.editor.getCursor()).toEqual(cursor);
  });

  it('does not restore old NotifyUser updates into the panel', async () => {
    const session = makeSession({ id: 'ses-notify-replay' });
    const startupInput: KimiTUIStartupInput = {
      ...makeStartupInput(),
      cliOptions: { ...makeStartupInput().cliOptions, model: 'k2' },
    };
    const { driver } = await makeDriver(session, {}, startupInput);
    driver.sessionEventHandler.notifications.setEnabled(true);
    (session.getResumeState as ReturnType<typeof vi.fn>).mockReturnValue({
      sessionMetadata: {},
      agents: {
        main: {
          config: { modelCapabilities: { max_context_tokens: 100 }, modelAlias: 'k2' },
          plan: null,
          permission: { mode: 'manual' },
          swarmMode: false,
          context: { history: [], tokenCount: 0 },
          background: [],
          toolStore: {},
          replay: [
            {
              type: 'message',
              time: 1,
              message: {
                role: 'user',
                content: [{ type: 'text', text: 'first question' }],
                toolCalls: [],
                origin: { kind: 'user' },
              },
            },
            {
              type: 'message',
              time: 2,
              message: {
                role: 'assistant',
                content: [],
                toolCalls: [
                  {
                    type: 'function',
                    id: 'tc-notify-1',
                    name: 'NotifyUser',
                    arguments: JSON.stringify({ message: 'first-turn update' }),
                  },
                ],
              },
            },
            {
              type: 'message',
              time: 3,
              message: {
                role: 'tool',
                toolCallId: 'tc-notify-1',
                content: [{ type: 'text', text: 'Update shown to the user.' }],
                toolCalls: [],
              },
            },
            {
              type: 'message',
              time: 4,
              message: {
                role: 'assistant',
                content: [{ type: 'text', text: 'first answer' }],
                toolCalls: [],
              },
            },
            {
              type: 'message',
              time: 5,
              message: {
                role: 'user',
                content: [{ type: 'text', text: 'second question' }],
                toolCalls: [],
                origin: { kind: 'user' },
              },
            },
            {
              type: 'message',
              time: 6,
              message: {
                role: 'assistant',
                content: [{ type: 'text', text: 'second answer' }],
                toolCalls: [],
              },
            },
          ],
        },
      },
    });

    const replayed = await driver.sessionReplay.hydrateFromReplay(session as unknown as Session);
    expect(replayed).toBe(true);

    expect(driver.state.notifyPanel.isEmpty()).toBe(true);
    expect(driver.state.notifyPanelContainer.children).toHaveLength(0);
  });

  it('leaves the panel empty when replaying previous cron turns', async () => {
    const session = makeSession({ id: 'ses-notify-cron' });
    const startupInput: KimiTUIStartupInput = {
      ...makeStartupInput(),
      cliOptions: { ...makeStartupInput().cliOptions, model: 'k2' },
    };
    const { driver } = await makeDriver(session, {}, startupInput);
    driver.sessionEventHandler.notifications.setEnabled(true);
    (session.getResumeState as ReturnType<typeof vi.fn>).mockReturnValue({
      sessionMetadata: {},
      agents: {
        main: {
          config: { modelCapabilities: { max_context_tokens: 100 }, modelAlias: 'k2' },
          plan: null,
          permission: { mode: 'manual' },
          swarmMode: false,
          context: { history: [], tokenCount: 0 },
          background: [],
          toolStore: {},
          replay: [
            {
              type: 'message',
              time: 1,
              message: {
                role: 'user',
                content: [{ type: 'text', text: 'first question' }],
                toolCalls: [],
                origin: { kind: 'user' },
              },
            },
            {
              type: 'message',
              time: 2,
              message: {
                role: 'assistant',
                content: [],
                toolCalls: [
                  {
                    type: 'function',
                    id: 'tc-notify-cron',
                    name: 'NotifyUser',
                    arguments: JSON.stringify({ message: 'update from the prompt turn' }),
                  },
                ],
              },
            },
            {
              type: 'message',
              time: 3,
              message: {
                role: 'tool',
                toolCallId: 'tc-notify-cron',
                content: [{ type: 'text', text: 'Update shown to the user.' }],
                toolCalls: [],
              },
            },
            {
              type: 'message',
              time: 4,
              message: {
                role: 'user',
                content: [{ type: 'text', text: 'check the build' }],
                toolCalls: [],
                origin: { kind: 'cron_job', jobId: 'job-1', cron: '*/5 * * * *', recurring: true },
              },
            },
            {
              type: 'message',
              time: 5,
              message: {
                role: 'assistant',
                content: [{ type: 'text', text: 'build is green' }],
                toolCalls: [],
              },
            },
          ],
        },
      },
    });

    const replayed = await driver.sessionReplay.hydrateFromReplay(session as unknown as Session);
    expect(replayed).toBe(true);

    expect(driver.state.notifyPanel.isEmpty()).toBe(true);
    expect(driver.state.notifyPanelContainer.children).toHaveLength(0);
  });

  it('keeps hook results recorded before the oldest retained bundle within the replay limit', async () => {
    const session = makeSession({ id: 'ses-lazy' });
    const startupInput: KimiTUIStartupInput = {
      ...makeStartupInput(),
      cliOptions: { ...makeStartupInput().cliOptions, model: 'k2' },
    };
    const { driver } = await makeDriver(session, {}, startupInput);
    const plainTurn = (index: number) => [
      {
        type: 'message',
        time: index * 2,
        message: {
          role: 'user',
          content: [{ type: 'text', text: `question ${index}` }],
          toolCalls: [],
          origin: { kind: 'user' },
        },
      },
      {
        type: 'message',
        time: index * 2 + 1,
        message: {
          role: 'assistant',
          content: [{ type: 'text', text: `answer ${index}` }],
          toolCalls: [],
        },
      },
    ];
    (session.getResumeState as ReturnType<typeof vi.fn>).mockReturnValue({
      sessionMetadata: {},
      agents: {
        main: {
          config: { modelCapabilities: { max_context_tokens: 100 }, modelAlias: 'k2' },
          plan: null,
          permission: { mode: 'manual' },
          swarmMode: false,
          context: { history: [], tokenCount: 0 },
          background: [],
          toolStore: {},
          replay: [
            ...plainTurn(0),
            {
              type: 'message',
              time: 1,
              message: {
                role: 'user',
                content: [{ type: 'text', text: 'hook note' }],
                toolCalls: [],
                origin: { kind: 'hook_result', event: 'UserPromptSubmit' },
              },
            },
            {
              type: 'message',
              time: 2,
              message: {
                role: 'user',
                content: [
                  { type: 'text', text: 'review body' },
                  { type: 'text', text: 'bundled question' },
                ],
                toolCalls: [],
                origin: {
                  kind: 'user',
                  skillActivations: [{ activationId: 'act-1', skillName: 'review' }],
                },
              },
            },
            {
              type: 'message',
              time: 3,
              message: {
                role: 'assistant',
                content: [{ type: 'text', text: 'bundled answer' }],
                toolCalls: [],
              },
            },
            ...Array.from({ length: 9 }, (_, i) => plainTurn(i + 10)).flat(),
          ],
        },
      },
    });

    const replayed = await driver.sessionReplay.hydrateFromReplay(session as unknown as Session);
    expect(replayed).toBe(true);

    const entries = driver.state.transcriptEntries;
    const hookIndex = entries.findIndex((entry) => entry.hookResult === true);
    expect(hookIndex).toBeGreaterThan(-1);
    expect(entries[hookIndex]!.content).toContain('hook note');
    const contents = entries.map((entry) => entry.content);
    expect(contents.indexOf('Activated skill: review')).toBeLessThan(hookIndex);
    expect(contents.indexOf('bundled question')).toBeGreaterThan(hookIndex);
    expect(contents).not.toContain('question 0');
  });

  it('renders an accepted skill prompt once without a user activation card (v2 engine)', async () => {
    const session = makeSession({
      id: 'ses-lazy',
      listSkills: vi.fn(async () => [
        { name: 'review', description: 'Review skill', path: '/tmp/review', source: 'user' },
      ]),
    });
    const startupInput: KimiTUIStartupInput = {
      ...makeStartupInput(),
      cliOptions: { ...makeStartupInput().cliOptions, model: 'k2' },
    };
    const { driver } = await makeDriver(
      session,
      {
        listWorkspaceSkills: vi.fn(async () => [
          { name: 'review', description: 'Review skill', path: '/tmp/review', source: 'user' },
        ]),
        listPluginCommands: vi.fn(async () => []),
      },
      startupInput,
    );
    await (
      driver as unknown as { refreshSkillCommands(): Promise<void> }
    ).refreshSkillCommands();

    let release!: () => void;
    const heldPrompt = new Promise<void>((resolve) => {
      release = resolve;
    });
    (session.promptWithSkills as ReturnType<typeof vi.fn>).mockReturnValue(heldPrompt);

    driver.handleUserInput('please /skill:review');

    await vi.waitFor(() => {
      expect(session.promptWithSkills).toHaveBeenCalled();
    });
    driver.sessionEventHandler.handleEvent(
      {
        type: 'skill.activated',
        sessionId: 'ses-lazy',
        agentId: 'main',
        activationId: 'act-1',
        skillName: 'review',
        trigger: 'user-slash',
      } as Event,
      () => {},
    );
    release();

    await vi.waitFor(() => {
      expect(driver.state.transcriptEntries.map((entry) => entry.kind)).toEqual(['user']);
    });
    expect(driver.state.transcriptEntries[0]).toEqual(expect.objectContaining({
      content: 'please /skill:review', skillNames: ['review'],
    }));
  });

  it.each(['/skill:review inspect project', 'inspect project /skill:review'])(
    'keeps the skill prompt above turn output while submission is pending (%s)',
    async (input) => {
      let resolveSkill!: () => void;
      const request = new Promise<void>((resolve) => { resolveSkill = resolve; });
      const session = makeSession({
        listSkills: vi.fn(async () => [
          { name: 'review', description: 'Review skill', path: '/tmp/review', source: 'user' },
        ]),
        promptWithSkills: vi.fn(() => request),
      });
      const { driver } = await makeDriver(session);
      await (
        driver as unknown as { refreshSkillCommands(s: unknown): Promise<void> }
      ).refreshSkillCommands(session);
      driver.state.editor.setText(input);
      driver.state.editor.handleInput('\r');
      await vi.waitFor(() => { expect(session.promptWithSkills).toHaveBeenCalledOnce(); });
      driver.sessionEventHandler.handleEvent({
        type: 'turn.started', sessionId: session.id, agentId: 'main', turnId: 1,
        origin: { kind: 'user' },
      } as Event, () => {});
      driver.sessionEventHandler.handleEvent({
        type: 'assistant.delta', sessionId: session.id, agentId: 'main', turnId: 1,
        delta: 'REVIEW-PROGRESS',
      } as Event, () => {});
      driver.sessionEventHandler.handleEvent({
        type: 'tool.call.started', sessionId: session.id, agentId: 'main', turnId: 1,
        toolCallId: 'tc-review', name: 'Bash', args: { command: 'printf review' },
      } as Event, () => {});
      resolveSkill();
      await vi.waitFor(() => {
        expect(driver.state.transcriptEntries.some((entry) => entry.content === input)).toBe(true);
      });
      const entries = driver.state.transcriptEntries;
      const userIndex = entries.findIndex((entry) => entry.kind === 'user' && entry.content === input);
      const outputIndex = entries.findIndex((entry) => entry.kind === 'assistant' || entry.kind === 'tool_call');
      expect(outputIndex).toBeGreaterThanOrEqual(0);
      expect(userIndex).toBeLessThan(outputIndex);
      expect(entries.filter((entry) => entry.kind === 'user')).toHaveLength(1);
      expect(driver.streamingUI.hasActiveToolCall('tc-review')).toBe(true);
    },
  );

  it('keeps the previous conclusion visible when a skill turn starts before submission settles', async () => {
    const session = makeSession({
      listSkills: vi.fn(async () => [
        { name: 'review', description: 'Review skill', path: '/tmp/review', source: 'user' },
      ]),
    });
    const { driver } = await makeDriver(session);
    await (driver as unknown as { refreshSkillCommands(s: unknown): Promise<void> }).refreshSkillCommands(session);
    const emit = (event: Event) => driver.sessionEventHandler.handleEvent(event, () => {});
    driver.appendTranscriptEntry({
      id: 'previous-user', kind: 'user', renderMode: 'plain', content: 'previous prompt',
    });
    emit({ type: 'turn.started', agentId: 'main', turnId: 1, origin: { kind: 'user' } } as Event);
    driver.appendTranscriptEntry({
      id: 'previous-answer', kind: 'assistant', turnId: '1', renderMode: 'markdown', content: 'PREVIOUS-CONCLUSION',
    });
    emit({ type: 'turn.ended', agentId: 'main', turnId: 1, reason: 'completed', continuation: 'none' } as Event);
    session.promptWithSkills.mockImplementationOnce(async () => {
      emit({ type: 'turn.started', agentId: 'main', turnId: 2, origin: { kind: 'user' } } as Event);
    });

    driver.handleUserInput('/skill:review src/app.ts');

    await vi.waitFor(() => {
      expect(driver.state.transcriptEntries.some((entry) => entry.content === '/skill:review src/app.ts')).toBe(true);
    });
    driver.appendTranscriptEntry({
      id: 'review-progress', kind: 'assistant', turnId: '2', renderMode: 'markdown', content: 'REVIEW-PROGRESS',
    });
    driver.appendTranscriptEntry({
      id: 'review-answer', kind: 'assistant', turnId: '2', renderMode: 'markdown', content: 'REVIEW-CONCLUSION',
    });
    emit({ type: 'turn.ended', agentId: 'main', turnId: 2, reason: 'completed', continuation: 'none' } as Event);

    const transcript = stripSgr(renderTranscript(driver));
    expect(transcript).toContain('PREVIOUS-CONCLUSION');
    expect(transcript).toContain('REVIEW-CONCLUSION');
  });

  it('serializes concurrent lazy session creation (v2 engine)', async () => {
    const session = makeSession({ id: 'ses-lazy' });
    const startupInput: KimiTUIStartupInput = {
      ...makeStartupInput(),
      cliOptions: { ...makeStartupInput().cliOptions, model: 'k2' },
    };
    const { driver, harness } = await makeDriver(session, {}, startupInput);

    let resolveCreate!: (s: ReturnType<typeof makeSession>) => void;
    harness.createSession.mockImplementationOnce(
      () => new Promise((resolve) => { resolveCreate = resolve; }),
    );

    const ensure = (driver as unknown as { ensureSession(): Promise<unknown> }).ensureSession;
    const first = ensure.call(driver);
    const second = ensure.call(driver);
    resolveCreate(session);
    await Promise.all([first, second]);

    expect(harness.createSession).toHaveBeenCalledTimes(1);
    expect(driver.getCurrentSessionId()).toBe('ses-lazy');
  });

  it('waits out the in-flight lazy creation before /new (v2 engine)', async () => {
    const lazySession = makeSession({ id: 'ses-lazy' });
    const newSession = makeSession({ id: 'ses-new' });
    const startupInput: KimiTUIStartupInput = {
      ...makeStartupInput(),
      cliOptions: { ...makeStartupInput().cliOptions, model: 'k2' },
    };
    const { driver, harness } = await makeDriver(lazySession, {}, startupInput);

    let resolveCreate!: (s: ReturnType<typeof makeSession>) => void;
    harness.createSession
      .mockImplementationOnce(
        () => new Promise((resolve) => { resolveCreate = resolve; }),
      )
      .mockResolvedValueOnce(newSession);
    const ensure = (driver as unknown as { ensureSession(): Promise<unknown> }).ensureSession;
    const pending = ensure.call(driver);
    await vi.waitFor(() => {
      expect(harness.createSession).toHaveBeenCalledTimes(1);
    });

    driver.handleUserInput('/new');
    await new Promise((resolve) => setImmediate(resolve));
    expect(harness.createSession).toHaveBeenCalledTimes(1);

    resolveCreate(lazySession);
    await pending;
    await vi.waitFor(() => {
      expect(harness.createSession).toHaveBeenCalledTimes(2);
      expect(driver.getCurrentSessionId()).toBe('ses-new');
    });
  });

  it('blocks /new while the waited-out first prompt starts a turn (v2 engine)', async () => {
    const lazySession = makeSession({ id: 'ses-lazy' });
    const startupInput: KimiTUIStartupInput = {
      ...makeStartupInput(),
      cliOptions: { ...makeStartupInput().cliOptions, model: 'k2' },
    };
    const { driver, harness } = await makeDriver(lazySession, {}, startupInput);

    let resolveCreate!: (s: ReturnType<typeof makeSession>) => void;
    harness.createSession.mockImplementationOnce(
      () => new Promise((resolve) => { resolveCreate = resolve; }),
    );

    driver.handleUserInput('hello');
    await vi.waitFor(() => {
      expect(harness.createSession).toHaveBeenCalledTimes(1);
    });
    driver.handleUserInput('/new');

    resolveCreate(lazySession);
    await vi.waitFor(() => {
      expect(lazySession.prompt).toHaveBeenCalledWith('hello', { promptId: expect.any(String) });
      expect(stripSgr(renderTranscript(driver))).toContain('Cannot /new while streaming');
    });
    expect(harness.createSession).toHaveBeenCalledTimes(1);
    expect(driver.getCurrentSessionId()).toBe('ses-lazy');
  });

  const thinkingModelsConfig = () => ({
    models: {
      k2: {
        provider: 'managed:kimi-code',
        model: 'kimi-k2',
        maxContextSize: 100,
        capabilities: ['thinking'],
        supportEfforts: ['low', 'high', 'max'],
        defaultEffort: 'high',
      },
    },
    defaultModel: 'k2',
    thinking: { enabled: true },
  });

  it('applies an effort switch without a next-turn notice while the waited-out first prompt has not sent a request (v2 engine)', async () => {
    const lazySession = makeSession({ id: 'ses-lazy' });
    const startupInput: KimiTUIStartupInput = {
      ...makeStartupInput(),
      cliOptions: { ...makeStartupInput().cliOptions, model: 'k2' },
    };
    const { driver, harness } = await makeDriver(
      lazySession,
      { getConfig: vi.fn(async () => thinkingModelsConfig()) },
      startupInput,
    );

    let resolveCreate!: (s: ReturnType<typeof makeSession>) => void;
    harness.createSession.mockImplementationOnce(
      () => new Promise((resolve) => { resolveCreate = resolve; }),
    );

    driver.handleUserInput('hello');
    await vi.waitFor(() => {
      expect(harness.createSession).toHaveBeenCalledTimes(1);
    });
    driver.handleUserInput('/effort low');

    resolveCreate(lazySession);
    await vi.waitFor(() => {
      expect(lazySession.prompt).toHaveBeenCalledWith('hello', { promptId: expect.any(String) });
      expect(lazySession.setThinking).toHaveBeenCalledWith('low');
      expect(stripSgr(renderTranscript(driver))).toContain('Thinking set to low.');
      expect(stripSgr(renderTranscript(driver))).not.toContain('Takes effect from the next turn.');
    });
    expect(lazySession.prompt).toHaveBeenCalledTimes(1);
  });

  it('promises a next-turn effort switch only after the submitted turn sends a request', async () => {
    const session = makeSession();
    const { driver } = await makeDriver(session, {
      getConfig: vi.fn(async () => thinkingModelsConfig()),
      setConfig: vi.fn(async () => ({ providers: {} })),
    });
    driver.state.appState.model = 'k2';
    driver.state.appState.thinkingEffort = 'high';
    driver.state.appState.availableModels = {
      k2: {
        provider: 'custom',
        model: 'kimi-k2',
        displayName: 'K2',
        maxContextSize: 100,
        capabilities: ['thinking'],
        supportEfforts: ['low', 'high', 'max'],
        defaultEffort: 'high',
      },
    };
    const sendQueued = () => {};
    driver.streamingUI.setStep(3);
    driver.handleUserInput('hello');
    expect(driver.state.appState.streamingPhase).toBe('waiting');
    expect(driver.streamingUI.getTurnContext()).toEqual({ turnId: undefined, step: 3 });

    driver.handleUserInput('/effort low');
    await vi.waitFor(() => {
      expect(stripSgr(renderTranscript(driver))).toContain('Thinking set to low.');
    });
    expect(session.setThinking).toHaveBeenCalledWith('low');
    expect(stripSgr(renderTranscript(driver))).not.toContain('Takes effect from the next turn.');

    driver.sessionEventHandler.handleEvent(
      { type: 'turn.started', agentId: 'main', turnId: 2 } as Event,
      sendQueued,
    );
    expect(driver.streamingUI.getTurnContext()).toEqual({ turnId: '2', step: 0 });

    driver.handleUserInput('/effort high');
    await vi.waitFor(() => {
      expect(stripSgr(renderTranscript(driver))).toContain('Thinking set to high.');
    });
    expect(session.setThinking).toHaveBeenCalledWith('high');
    expect(stripSgr(renderTranscript(driver))).not.toContain('Takes effect from the next turn.');

    driver.sessionEventHandler.handleEvent(
      { type: 'turn.step.started', agentId: 'main', turnId: 2, step: 1 } as Event,
      sendQueued,
    );
    expect(driver.streamingUI.getTurnContext()).toEqual({ turnId: '2', step: 1 });

    driver.handleUserInput('/effort max');
    await vi.waitFor(() => {
      expect(stripSgr(renderTranscript(driver))).toContain(
        'Thinking set to max. Takes effect from the next turn.',
      );
    });
    expect(session.setThinking).toHaveBeenCalledWith('max');
  });

  it('applies an effort switch after waiting out an in-flight lazy creation (v2 engine)', async () => {
    const lazySession = makeSession({ id: 'ses-lazy' });
    const startupInput: KimiTUIStartupInput = {
      ...makeStartupInput(),
      cliOptions: { ...makeStartupInput().cliOptions, model: 'k2' },
    };
    const { driver, harness } = await makeDriver(
      lazySession,
      {
        getConfig: vi.fn(async () => thinkingModelsConfig()),
        setConfig: vi.fn(async () => ({ providers: {} })),
      },
      startupInput,
    );

    let resolveCreate!: (s: ReturnType<typeof makeSession>) => void;
    harness.createSession.mockImplementationOnce(
      () => new Promise((resolve) => { resolveCreate = resolve; }),
    );
    const ensure = (driver as unknown as { ensureSession(): Promise<unknown> }).ensureSession;
    const pending = ensure.call(driver);
    await vi.waitFor(() => {
      expect(harness.createSession).toHaveBeenCalledTimes(1);
    });

    driver.handleUserInput('/effort low');
    await new Promise((resolve) => setImmediate(resolve));
    expect(driver.state.appState.thinkingEffort).toBe('high');

    resolveCreate(lazySession);
    await pending;
    await vi.waitFor(() => {
      expect(lazySession.setThinking).toHaveBeenCalledWith('low');
    });
  });

  it('blocks a session-picker switch once the waited-out first prompt starts a turn (v2 engine)', async () => {
    const lazySession = makeSession({ id: 'ses-lazy' });
    const startupInput: KimiTUIStartupInput = {
      ...makeStartupInput(),
      cliOptions: { ...makeStartupInput().cliOptions, model: 'k2' },
    };
    const { driver, harness } = await makeDriver(
      lazySession,
      {
        listSessions: vi.fn(async () => [
          { id: 'ses-old', title: 'Old session', workDir: '/tmp/proj-a', updatedAt: Date.now() },
        ]),
      },
      startupInput,
    );

    let resolveCreate!: (s: ReturnType<typeof makeSession>) => void;
    harness.createSession.mockImplementationOnce(
      () => new Promise((resolve) => { resolveCreate = resolve; }),
    );

    driver.handleUserInput('hello');
    await vi.waitFor(() => {
      expect(harness.createSession).toHaveBeenCalledTimes(1);
    });

    await (driver as unknown as { showSessionPicker(): Promise<void> }).showSessionPicker();
    const picker = driver.state.editorContainer.children[0] as { handleInput(data: string): void };
    picker.handleInput('\r');

    resolveCreate(lazySession);
    await vi.waitFor(() => {
      expect(lazySession.prompt).toHaveBeenCalledWith('hello', { promptId: expect.any(String) });
      expect(stripSgr(renderTranscript(driver))).toContain('Cannot switch sessions while streaming');
    });
    expect(harness.resumeSession).not.toHaveBeenCalled();
    expect(driver.getCurrentSessionId()).toBe('ses-lazy');
  });

  it('carries a session-only thinking choice into the lazy-created session (v2 engine)', async () => {
    const session = makeSession({ id: 'ses-lazy' });
    const startupInput: KimiTUIStartupInput = {
      ...makeStartupInput(),
      cliOptions: { ...makeStartupInput().cliOptions, model: 'k2' },
    };
    const { driver, harness } = await makeDriver(session, {}, startupInput);

    await (
      driver as unknown as {
        authFlow: { activateModelAfterLogin(model: string, effort?: string): Promise<void> };
      }
    ).authFlow.activateModelAfterLogin('k2', 'high');

    driver.handleUserInput('hello');

    await vi.waitFor(() => {
      expect(session.prompt).toHaveBeenCalledWith('hello', { promptId: expect.any(String) });
    });
    expect(harness.createSession).toHaveBeenCalledWith(
      expect.objectContaining({ model: 'k2', thinking: 'high' }),
    );
    expect(driver.state.appState.lazySessionThinking).toBeUndefined();
  });

  it('does not pass the config default plan mode into the lazy-created session (v2 engine)', async () => {
    const session = makeSession({ id: 'ses-lazy' });
    const startupInput: KimiTUIStartupInput = {
      ...makeStartupInput(),
      cliOptions: { ...makeStartupInput().cliOptions, model: 'k2' },
    };
    const { driver, harness } = await makeDriver(
      session,
      {
        getConfig: vi.fn(async () => ({
          models: { k2: { model: 'moonshot-v1', maxContextSize: 100 } },
          defaultModel: 'k2',
          defaultPlanMode: true,
        })),
      },
      startupInput,
    );

    expect(driver.state.appState.planMode).toBe(true);

    driver.handleUserInput('hello');

    await vi.waitFor(() => {
      expect(session.prompt).toHaveBeenCalledWith('hello', { promptId: expect.any(String) });
    });
    expect(harness.createSession).toHaveBeenCalledWith(
      expect.objectContaining({ planMode: undefined }),
    );
  });

  it('passes the explicit --plan flag into the lazy-created session (v2 engine)', async () => {
    const session = makeSession({ id: 'ses-lazy' });
    const startupInput: KimiTUIStartupInput = {
      ...makeStartupInput(),
      cliOptions: { ...makeStartupInput().cliOptions, model: 'k2', plan: true },
    };
    const { driver, harness } = await makeDriver(session, {}, startupInput);

    driver.handleUserInput('hello');

    await vi.waitFor(() => {
      expect(session.prompt).toHaveBeenCalledWith('hello', { promptId: expect.any(String) });
    });
    expect(harness.createSession).toHaveBeenCalledWith(
      expect.objectContaining({ planMode: true }),
    );
  });

  it('queues a bash command submitted while the lazy session is being created (v2 engine)', async () => {
    const runShellCommand = vi.fn(async () => ({ stdout: '', stderr: '', isError: false }));
    const session = makeSession({ id: 'ses-lazy', runShellCommand });
    const startupInput: KimiTUIStartupInput = {
      ...makeStartupInput(),
      cliOptions: { ...makeStartupInput().cliOptions, model: 'k2' },
    };
    const { driver } = await makeDriver(session, {}, startupInput);

    driver.handleUserInput('hello');
    driver.state.appState.inputMode = 'bash';
    driver.state.editor.inputMode = 'bash';
    driver.handleUserInput('ls');

    await vi.waitFor(() => {
      expect(session.prompt).toHaveBeenCalledWith('hello', { promptId: expect.any(String) });
    });
    expect(runShellCommand).not.toHaveBeenCalled();
    expect(driver.state.queuedMessages).toEqual([
      { text: 'ls', agentId: 'main', mode: 'bash' },
    ]);
  });

  it('opens /settings without creating a session (v2 engine)', async () => {
    const session = makeSession({ id: 'ses-lazy' });
    const startupInput: KimiTUIStartupInput = {
      ...makeStartupInput(),
      cliOptions: { ...makeStartupInput().cliOptions },
    };
    const { driver, harness } = await makeDriver(session, {}, startupInput);

    driver.handleUserInput('/settings');

    await vi.waitFor(() => {
      expect(driver.state.editorContainer.children[0]).toBeInstanceOf(SettingsSelectorComponent);
    });
    expect(harness.createSession).not.toHaveBeenCalled();
    expect(driver.state.appState.sessionId).toBe('');
  });

  it('blocks a skill command submitted while the lazy session is being created (v2 engine)', async () => {
    const session = makeSession({ id: 'ses-lazy', activateSkill: vi.fn(async () => {}) });
    const startupInput: KimiTUIStartupInput = {
      ...makeStartupInput(),
      cliOptions: { ...makeStartupInput().cliOptions, model: 'k2' },
    };
    const { driver, harness } = await makeDriver(
      session,
      {
        listWorkspaceSkills: vi.fn(async () => [
          {
            name: 'my-skill',
            description: 'A test skill',
            path: '/tmp/my-skill',
            source: 'user',
          },
        ]),
        listPluginCommands: vi.fn(async () => []),
      },
      startupInput,
    );
    await (
      driver as unknown as { refreshSkillCommands(): Promise<void> }
    ).refreshSkillCommands();

    driver.handleUserInput('hello');
    driver.handleUserInput('/skill:my-skill');

    await vi.waitFor(() => {
      expect(session.prompt).toHaveBeenCalledWith('hello', { promptId: expect.any(String) });
    });
    expect(session.activateSkill).not.toHaveBeenCalled();
    expect(harness.createSession).toHaveBeenCalledTimes(1);
  });

  it('manages plugins without creating a session (v2 engine)', async () => {
    const session = makeSession({ id: 'ses-lazy' });
    const listPlugins = vi.fn(async () => []);
    const startupInput: KimiTUIStartupInput = {
      ...makeStartupInput(),
      cliOptions: { ...makeStartupInput().cliOptions },
    };
    const { driver, harness } = await makeDriver(session, { listPlugins }, startupInput);

    driver.handleUserInput('/plugins list');

    await vi.waitFor(() => {
      expect(listPlugins).toHaveBeenCalled();
    });
    expect(harness.createSession).not.toHaveBeenCalled();
    expect(driver.state.appState.sessionId).toBe('');
  });

  it('mentions files from persisted workspace directories before the lazy session', async () => {
    const root = await makeTempHome();
    vi.stubEnv('KIMI_CODE_HOME', join(root, 'home'));
    const workDir = join(root, 'primary');
    const extraDir = join(root, 'extra');
    await mkdir(join(extraDir, 'src'), { recursive: true });
    await mkdir(workDir, { recursive: true });
    await writeFile(join(extraDir, 'src', 'cold-start-needle.ts'), 'export {};');
    const suggestFilesStream = vi.fn(async function* (
      primaryDir: string,
      input: { query: string; additionalDirs?: readonly string[] },
    ) {
      const items: Array<{ path: string; name: string; kind: 'file'; matchPositions: number[] }> = [];
      for (const rootDir of [primaryDir, ...(input.additionalDirs ?? [])]) {
        const entries = await readdir(join(rootDir, 'src'), { withFileTypes: true }).catch(() => []);
        for (const entry of entries) {
          if (!entry.isFile() || !entry.name.toLowerCase().includes(input.query.toLowerCase())) continue;
          const rel = `src/${entry.name}`;
          items.push({
            path: rootDir === primaryDir ? rel : `${rootDir.replaceAll('\\', '/')}/${rel}`,
            name: entry.name,
            kind: 'file',
            matchPositions: [0],
          });
        }
      }
      yield { phase: 'final' as const, items, truncated: false };
    });
    const harness = makeHarness(makeSession(), {
      getWorkspaceAdditionalDirs: vi.fn(async () => [extraDir]),
      suggestFilesStream,
    });
    const startupInput: KimiTUIStartupInput = {
      ...makeStartupInput(),
      workDir,
      cliOptions: { ...makeStartupInput().cliOptions, model: 'k2' },
    };
    const driver = new KimiTUI(harness as never, startupInput) as unknown as MessageDriver & {
      initMainTui(): Promise<boolean>;
    };
    vi.spyOn(driver.state.ui, 'requestRender').mockImplementation(() => {});
    vi.spyOn(driver.state.terminal, 'setProgress').mockImplementation(() => {});
    driver.persistInputHistory = vi.fn(async () => {});
    vi.spyOn(driver as unknown as { loadBanner: () => Promise<void> }, 'loadBanner')
      .mockResolvedValue(undefined);

    await driver.initMainTui();
    const query = '@cold-start-needle';
    for (const char of query) driver.state.editor.handleInput(char);

    await vi.waitFor(() => {
      expect(driver.state.editor.isShowingAutocomplete()).toBe(true);
    });
    expect(driver.state.editor.render(120).join('\n')).toContain('cold-start-needle.ts');
    driver.state.editor.handleInput('\t');
    const completedPath = `${extraDir.replaceAll('\\', '/')}/src/cold-start-needle.ts`;
    const expectedText = completedPath.includes(' ')
      ? `@"${completedPath}" `
      : `@${completedPath} `;
    expect(driver.state.editor.getText()).toBe(expectedText);
    expect(suggestFilesStream).toHaveBeenCalledWith(workDir, expect.objectContaining({
      query: 'cold-start-needle',
      additionalDirs: [extraDir.replaceAll('\\', '/')],
    }));
    expect(driver.state.appState.sessionId).toBe('');
    expect(harness.createSession).not.toHaveBeenCalled();
  });

  it('lists additional directories without creating a session (v2 engine)', async () => {
    const session = makeSession({ id: 'ses-lazy' });
    const startupInput: KimiTUIStartupInput = {
      ...makeStartupInput(),
      cliOptions: { ...makeStartupInput().cliOptions },
    };
    const { driver, harness } = await makeDriver(session, {}, startupInput);

    driver.handleUserInput('/add-dir list');

    expect(harness.createSession).not.toHaveBeenCalled();
    expect(driver.state.appState.sessionId).toBe('');
  });

  it('lazily creates the session when adding a directory (v2 engine)', async () => {
    const session = makeSession({ id: 'ses-lazy' });
    const startupInput: KimiTUIStartupInput = {
      ...makeStartupInput(),
      cliOptions: { ...makeStartupInput().cliOptions, model: 'k2' },
    };
    const { driver, harness } = await makeDriver(session, {}, startupInput);

    driver.handleUserInput('/add-dir /tmp/extra');

    await vi.waitFor(() => {
      expect(driver.getCurrentSessionId()).toBe('ses-lazy');
    });
    expect(harness.createSession).toHaveBeenCalledTimes(1);
  });

  it('shows pending startup directories in /add-dir list before the lazy session (v2 engine)', async () => {
    const session = makeSession({ id: 'ses-lazy' });
    const startupInput: KimiTUIStartupInput = {
      ...makeStartupInput(),
      additionalDirs: ['/tmp/extra'],
      cliOptions: { ...makeStartupInput().cliOptions },
    };
    const { driver, harness } = await makeDriver(session, {}, startupInput);
    const showStatus = vi.spyOn(
      driver as unknown as { showStatus: (msg: string) => void },
      'showStatus',
    );

    driver.handleUserInput('/add-dir list');

    await vi.waitFor(() => {
      expect(showStatus).toHaveBeenCalledWith(expect.stringContaining('/tmp/extra'));
    });
    expect(harness.createSession).not.toHaveBeenCalled();
  });

  it('refreshes plugin slash commands after a sessionless /plugins reload (v2 engine)', async () => {
    const session = makeSession({ id: 'ses-lazy' });
    const listPluginCommands = vi.fn(async () => [
      {
        pluginId: 'my-plugin',
        name: 'my-command',
        body: 'do things',
        description: 'A plugin command',
      },
    ]);
    const reloadPlugins = vi.fn(async () => ({ added: [], removed: [], errors: [] }));
    const startupInput: KimiTUIStartupInput = {
      ...makeStartupInput(),
      cliOptions: { ...makeStartupInput().cliOptions },
    };
    const { driver, harness } = await makeDriver(
      session,
      { listPluginCommands, reloadPlugins },
      startupInput,
    );

    driver.handleUserInput('/plugins reload');

    await vi.waitFor(() => {
      expect(reloadPlugins).toHaveBeenCalled();
      expect(listPluginCommands).toHaveBeenCalled();
      expect(driver.pluginCommandMap.get('my-plugin:my-command')).toBe('do things');
    });
    expect(harness.createSession).not.toHaveBeenCalled();
  });

  it('hydrates lazy config defaults on a sessionless /reload (v2 engine)', async () => {
    const homeDir = await makeTempHome();
    vi.stubEnv('KIMI_CODE_HOME', homeDir);
    const session = makeSession({ id: 'ses-lazy' });
    const getConfig = vi.fn(
      async (): Promise<{ models: Record<string, unknown>; defaultModel?: string }> => ({
        models: { k2: { model: 'moonshot-v1', maxContextSize: 100 } },
      }),
    );
    const startupInput: KimiTUIStartupInput = {
      ...makeStartupInput(),
      cliOptions: { ...makeStartupInput().cliOptions },
    };
    const { driver, harness } = await makeDriver(session, { getConfig }, startupInput);
    expect(driver.state.appState.model).toBe('');

    getConfig.mockResolvedValue({
      models: { k2: { model: 'moonshot-v1', maxContextSize: 100 } },
      defaultModel: 'k2',
    });
    driver.handleUserInput('/reload');

    await vi.waitFor(() => {
      expect(driver.state.appState.model).toBe('k2');
    });
    expect(harness.createSession).not.toHaveBeenCalled();
  });

  it('clears stale lazy defaults when the default model is removed (v2 engine)', async () => {
    const homeDir = await makeTempHome();
    vi.stubEnv('KIMI_CODE_HOME', homeDir);
    const session = makeSession({ id: 'ses-lazy' });
    const getConfig = vi.fn(
      async (): Promise<{ models: Record<string, unknown>; defaultModel?: string }> => ({
        models: { k2: { model: 'moonshot-v1', maxContextSize: 100 } },
        defaultModel: 'k2',
      }),
    );
    const startupInput: KimiTUIStartupInput = {
      ...makeStartupInput(),
      cliOptions: { ...makeStartupInput().cliOptions },
    };
    const { driver } = await makeDriver(session, { getConfig }, startupInput);
    expect(driver.state.appState.model).toBe('k2');
    expect(driver.state.appState.maxContextTokens).toBe(100);

    getConfig.mockResolvedValue({
      models: { k2: { model: 'moonshot-v1', maxContextSize: 100 } },
    });
    driver.handleUserInput('/reload');

    await vi.waitFor(() => {
      expect(driver.state.appState.model).toBe('');
    });
    expect(driver.state.appState.maxContextTokens).toBe(0);
  });

  it('does not re-enter plan mode on /plan on when config already applied it (v2 engine)', async () => {
    const session = makeSession({
      id: 'ses-lazy',
      getStatus: vi.fn(async () => ({
        model: 'k2',
        thinkingEffort: 'off',
        permission: 'manual',
        planMode: true,
        contextTokens: 0,
        maxContextTokens: 100,
        contextUsage: 0,
      })),
    });
    const startupInput: KimiTUIStartupInput = {
      ...makeStartupInput(),
      cliOptions: { ...makeStartupInput().cliOptions, model: 'k2' },
    };
    const { driver, harness } = await makeDriver(
      session,
      {
        getConfig: vi.fn(async () => ({
          models: { k2: { model: 'moonshot-v1', maxContextSize: 100 } },
          defaultModel: 'k2',
          defaultPlanMode: true,
        })),
      },
      startupInput,
    );

    driver.handleUserInput('/plan on');

    await vi.waitFor(() => {
      expect(harness.createSession).toHaveBeenCalledTimes(1);
    });
    expect(session.setPlanMode).not.toHaveBeenCalled();
    expect(driver.state.appState.planMode).toBe(true);
  });

  it('clears tower state when /plan on enables plan mode', async () => {
    const session = makeSession({
      getPlan: vi.fn(async () => null),
      getStatus: vi.fn(async () => ({
        model: 'k2',
        thinkingEffort: 'off',
        permission: 'auto',
        planMode: false,
        swarmMode: false,
        towerMode: true,
        contextTokens: 0,
        maxContextTokens: 100,
        contextUsage: 0,
      })),
    });
    const { driver } = await makeDriver(session);
    expect(driver.state.appState.towerMode).toBe(true);

    driver.handleUserInput('/plan on');

    await vi.waitFor(() => {
      expect(driver.state.appState.planMode).toBe(true);
    });
    expect(session.setPlanMode).toHaveBeenCalledWith(true);
    expect(driver.state.appState.towerMode).toBe(false);
  });

  it('clears the stale permission default when it is removed from config (v2 engine)', async () => {
    const homeDir = await makeTempHome();
    vi.stubEnv('KIMI_CODE_HOME', homeDir);
    const session = makeSession({ id: 'ses-lazy' });
    const getConfig = vi.fn(
      async (): Promise<{
        models: Record<string, unknown>;
        defaultModel?: string;
        defaultPermissionMode?: string;
      }> => ({
        models: { k2: { model: 'moonshot-v1', maxContextSize: 100 } },
        defaultModel: 'k2',
        defaultPermissionMode: 'auto',
      }),
    );
    const startupInput: KimiTUIStartupInput = {
      ...makeStartupInput(),
      cliOptions: { ...makeStartupInput().cliOptions },
    };
    const { driver } = await makeDriver(session, { getConfig }, startupInput);
    expect(driver.state.appState.permissionMode).toBe('auto');

    getConfig.mockResolvedValue({
      models: { k2: { model: 'moonshot-v1', maxContextSize: 100 } },
      defaultModel: 'k2',
    });
    driver.handleUserInput('/reload');

    await vi.waitFor(() => {
      expect(driver.state.appState.permissionMode).toBe('manual');
    });
  });

  it('does not pass --plan when config already applies default plan mode (v2 engine)', async () => {
    const session = makeSession({
      id: 'ses-lazy',
      getStatus: vi.fn(async () => ({
        model: 'k2',
        thinkingEffort: 'off',
        permission: 'manual',
        planMode: true,
        contextTokens: 0,
        maxContextTokens: 100,
        contextUsage: 0,
      })),
    });
    const startupInput: KimiTUIStartupInput = {
      ...makeStartupInput(),
      cliOptions: { ...makeStartupInput().cliOptions, model: 'k2', plan: true },
    };
    const { driver, harness } = await makeDriver(
      session,
      {
        getConfig: vi.fn(async () => ({
          models: { k2: { model: 'moonshot-v1', maxContextSize: 100 } },
          defaultModel: 'k2',
          defaultPlanMode: true,
        })),
      },
      startupInput,
    );

    driver.handleUserInput('hello');

    await vi.waitFor(() => {
      expect(session.prompt).toHaveBeenCalledWith('hello', { promptId: expect.any(String) });
    });
    expect(harness.createSession).toHaveBeenCalledWith(
      expect.objectContaining({ planMode: undefined }),
    );
    expect(driver.state.appState.planMode).toBe(true);
  });

  it('opens read-only status commands without creating a session (v2 engine)', async () => {
    const session = makeSession({ id: 'ses-lazy' });
    const startupInput: KimiTUIStartupInput = {
      ...makeStartupInput(),
      cliOptions: { ...makeStartupInput().cliOptions },
    };
    const { driver, harness } = await makeDriver(session, {}, startupInput);

    driver.handleUserInput('/status');

    await vi.waitFor(() => {
      expect(stripSgr(renderTranscript(driver))).toContain('Status');
    });
    expect(harness.createSession).not.toHaveBeenCalled();
    expect(driver.state.appState.sessionId).toBe('');
  });

  it('applies /yolo session-less via the permission picker and passes the mode to the lazy session (v2 engine)', async () => {
    const session = makeSession({ id: 'ses-lazy' });
    const startupInput: KimiTUIStartupInput = {
      ...makeStartupInput(),
      cliOptions: { ...makeStartupInput().cliOptions, model: 'k2' },
    };
    const { driver, harness } = await makeDriver(session, {}, startupInput);

    driver.handleUserInput('/yolo');

    await vi.waitFor(() => {
      expect(driver.state.editorContainer.children[0]).toBeInstanceOf(PermissionSelectorComponent);
    });
    (driver.state.editorContainer.children[0] as PermissionSelectorComponent).handleInput('\r');

    await vi.waitFor(() => {
      expect(driver.state.appState.permissionMode).toBe('yolo');
    });
    expect(harness.createSession).not.toHaveBeenCalled();
    expect(session.setPermission).not.toHaveBeenCalled();

    driver.handleUserInput('hello');

    await vi.waitFor(() => {
      expect(session.prompt).toHaveBeenCalledWith('hello', { promptId: expect.any(String) });
    });
    expect(harness.createSession).toHaveBeenCalledWith(
      expect.objectContaining({ permission: 'yolo' }),
    );
  });

  it('waits for lazy session assembly before dispatching further input (v2 engine)', async () => {
    const session = makeSession({ id: 'ses-lazy' });
    const startupInput: KimiTUIStartupInput = {
      ...makeStartupInput(),
      cliOptions: { ...makeStartupInput().cliOptions, model: 'k2' },
    };
    const { driver, harness } = await makeDriver(session, {}, startupInput);

    let resolvePermission!: () => void;
    session.setPermission.mockImplementationOnce(
      () => new Promise<void>((resolve) => { resolvePermission = resolve; }),
    );

    const ensure = (driver as unknown as { ensureSession(): Promise<unknown> }).ensureSession;
    const first = ensure.call(driver);
    await vi.waitFor(() => {
      expect(session.setPermission).toHaveBeenCalled();
    });

    const second = ensure.call(driver);
    let secondResolved = false;
    void second.then(() => {
      secondResolved = true;
    });
    await Promise.resolve();
    expect(secondResolved).toBe(false);

    resolvePermission();
    await Promise.all([first, second]);
    expect(secondResolved).toBe(true);
    expect(harness.createSession).toHaveBeenCalledTimes(1);
  });

  it.each([
    ['the project directory', {}, undefined],
    [
      'the directory of --environment-cwd',
      { environment: 'local', environmentCwd: '/tmp/proj-a/src' },
      { environmentId: 'local', environmentCwd: '/tmp/proj-a/src' },
    ],
  ])('lists MCP servers of %s before the lazy session via the workspace view (v2 engine)', async (_label, startupOptions, environment) => {
    const session = makeSession({ id: 'ses-lazy' });
    const listWorkspaceMcpServers = vi.fn(async () => [
      { name: 'my-mcp', status: 'connected', transport: 'stdio', tools: [] },
    ]);
    const startupInput: KimiTUIStartupInput = {
      ...makeStartupInput(),
      cliOptions: { ...makeStartupInput().cliOptions, ...startupOptions },
    };
    const { driver, harness } = await makeDriver(
      session,
      { listWorkspaceMcpServers },
      startupInput,
    );

    driver.handleUserInput('/mcp');

    await vi.waitFor(() => {
      expect(listWorkspaceMcpServers).toHaveBeenCalledWith('/tmp/proj-a', environment);
    });
    expect(harness.createSession).not.toHaveBeenCalled();
    expect(session.listMcpServers).not.toHaveBeenCalled();
  });

  it('tracks /clear as the clear alias for /new', async () => {
    const { driver, harness } = await makeDriver(makeSession({ id: 'ses-1' }));
    const nextSession = makeSession({ id: 'ses-2' });
    harness.createSession.mockResolvedValueOnce(nextSession);
    harness.track.mockClear();

    driver.handleUserInput('/clear');

    await vi.waitFor(() => {
      expect(driver.getCurrentSessionId()).toBe('ses-2');
    });
    expect(harness.track).toHaveBeenCalledWith('input_command', { command: 'new' });
    expect(harness.track).toHaveBeenCalledWith('clear', undefined);
  });

  it('tracks theme changes from slash commands', async () => {
    vi.stubEnv('KIMI_CODE_HOME', await makeTempHome());
    const { driver, harness } = await makeDriver();
    harness.track.mockClear();

    driver.handleUserInput('/theme light');

    await vi.waitFor(() => {
      expect(driver.state.appState.theme).toBe('light');
    });
    expect(harness.track).toHaveBeenCalledWith('input_command', { command: 'theme' });
    expect(harness.track).toHaveBeenCalledWith('theme_switch', { theme: 'light' });
  });

  it('keeps the language from tui.toml when another setting is saved', async () => {
    const homeDir = await makeTempHome();
    vi.stubEnv('KIMI_CODE_HOME', homeDir);
    const input = makeStartupInput();
    const { driver } = await makeDriver(undefined, undefined, {
      ...input,
      tuiConfig: { ...input.tuiConfig, language: 'zh' },
    });

    driver.handleUserInput('/theme light');

    await vi.waitFor(() => {
      expect(driver.state.appState.theme).toBe('light');
    });
    expect(await readFile(join(homeDir, 'tui.toml'), 'utf8')).toContain(
      '\ntheme = "light" # "auto" | "dark" | "light" | custom theme name\nlanguage = "zh"',
    );
  });

  it('dispatches /reload-tui without reloading the active session', async () => {
    const homeDir = await makeTempHome();
    vi.stubEnv('KIMI_CODE_HOME', homeDir);
    await writeFile(
      join(homeDir, 'tui.toml'),
      `
theme = "light"

[editor]
command = "vim"
`,
      'utf-8',
    );
    const { driver, session, harness } = await makeDriver();
    harness.track.mockClear();
    session.reloadSession.mockClear();

    driver.handleUserInput('/reload-tui');

    await vi.waitFor(() => {
      expect(driver.state.appState.theme).toBe('light');
    });
    expect(driver.state.appState.editorCommand).toBe('vim');
    expect(session.reloadSession).not.toHaveBeenCalled();
    expect(harness.track).toHaveBeenCalledWith('input_command', { command: 'reload-tui' });
  });

  it('dispatches /reload through session reload without applying tui.toml', async () => {
    const homeDir = await makeTempHome();
    vi.stubEnv('KIMI_CODE_HOME', homeDir);
    await writeFile(join(homeDir, 'tui.toml'), 'theme = "light"\n', 'utf-8');
    const { driver, session, harness } = await makeDriver();
    harness.track.mockClear();
    session.reloadSession.mockClear();
    driver.handleUserInput('hello before reload');
    driver.state.appState.streamingPhase = 'idle';

    driver.handleUserInput('/reload');

    await vi.waitFor(() => {
      expect(harness.reloadSession).toHaveBeenCalledWith({
        id: session.id,
      });
    });
    await vi.waitFor(() => {
      expect(stripSgr(renderTranscript(driver))).toContain('Session reloaded.');
    });
    expect(driver.state.appState.theme).toBe('dark');
    expect(session.reloadSession).not.toHaveBeenCalled();
    expect(harness.track).toHaveBeenCalledWith('input_command', { command: 'reload' });
    expect(stripSgr(renderTranscript(driver))).toContain('hello before reload');
  });

  it('runs a skill and a custom command that were added before /reload', async () => {
    vi.stubEnv('KIMI_CODE_HOME', await makeTempHome());
    const skills: object[] = [];
    const commands: object[] = [];
    const activated: unknown[] = [];
    const session = makeSession({
      listSkills: vi.fn(async () => skills),
      listPluginCommands: vi.fn(async () => commands),
      promptWithSkills: vi.fn(async (_text: string, used: object[]) => { activated.push(...used); }),
      activatePluginCommand: vi.fn(async (...call: unknown[]) => { activated.push(call); }),
    });
    const { driver } = await makeDriver(session);
    skills.push({ name: 'packing', description: 'Packs', path: '/skills/packing/SKILL.md', source: 'user' });
    commands.push({ pluginId: 'trip', name: 'route', description: 'Plans a route', body: '', path: '/plugins/trip/route.md' });

    driver.handleUserInput('/reload');
    await vi.waitFor(() => {
      expect(stripSgr(renderTranscript(driver))).toContain('Session reloaded.');
    });
    driver.handleUserInput('/trip:route by rail');
    await vi.waitFor(() => { expect(activated).toEqual([['trip', 'route', 'by rail']]); });
    driver.state.appState.streamingPhase = 'idle';
    driver.handleUserInput('/skill:packing for two days');

    await vi.waitFor(() => { expect(activated).toContainEqual(expect.objectContaining({ name: 'packing', args: 'for two days' })); });
  });

  it('prints the sign-up page and GitHub Issues links when not signed in', async () => {
    const { driver, harness } = await makeDriver(makeSession());
    harness.feedbackAvailability.mockResolvedValueOnce({ kind: 'needs-login' });
    const feedbackDriver = driver as unknown as FeedbackDriver;
    vi.mocked(promptFeedbackInput).mockImplementation(async () => ({ value: 'useful feedback' }));

    await handleFeedbackCommand(feedbackDriver as any);

    expect(openUrl).not.toHaveBeenCalled();
    expect(promptFeedbackInput).not.toHaveBeenCalled();
    expect(harness.submitFeedback).not.toHaveBeenCalled();
    const transcript = stripSgr(renderTranscript(driver));
    expect(transcript).toContain("You're not signed in");
    expect(transcript).toContain('https://www.kimi.com/code');
    expect(transcript).toContain('https://github.com/MoonshotAI/kimi-code/issues');
  });

  it('falls back to GitHub Issues when the sign-in status cannot be read', async () => {
    const { driver, harness } = await makeDriver(makeSession());
    harness.feedbackAvailability.mockRejectedValueOnce(new Error('token storage unavailable'));
    const feedbackDriver = driver as unknown as FeedbackDriver;

    await handleFeedbackCommand(feedbackDriver as any);

    expect(openUrl).toHaveBeenCalledTimes(1);
    expect(openUrl).toHaveBeenCalledWith('https://github.com/MoonshotAI/kimi-code/issues');
    expect(promptFeedbackInput).not.toHaveBeenCalled();
    expect(harness.submitFeedback).not.toHaveBeenCalled();
    const transcript = stripSgr(renderTranscript(driver));
    expect(transcript).toContain('Opening GitHub Issues as fallback');
  });

  it('submits feedback via OAuth for a signed-in user on an API-key model', async () => {
    const { driver, harness } = await makeDriver(makeSession());
    driver.state.appState.availableModels = {
      k2: {
        provider: 'openai',
        model: 'gpt-x',
        maxContextSize: 100,
        displayName: 'GPT X',
        capabilities: [],
      },
    };
    const feedbackDriver = driver as unknown as FeedbackDriver;
    vi.mocked(promptFeedbackInput).mockImplementation(async () => ({ value: 'useful feedback' }));
    vi.mocked(promptFeedbackAttachment).mockImplementation(async () => 'logs');
    harness.submitFeedback.mockResolvedValueOnce({ kind: 'ok', feedbackId: 7 });

    await handleFeedbackCommand(feedbackDriver as any);

    expect(harness.submitFeedback).toHaveBeenCalledOnce();
    const transcript = stripSgr(renderTranscript(driver));
    expect(transcript).toContain('Feedback ID: 7');
  });

  it('drops the codebase attachment option with a hint for remote-bound sessions', async () => {
    const { driver, harness } = await makeDriver(makeSession());
    driver.state.appState.environment = { environmentId: 'dev-box', type: 'ssh', status: 'ready' };
    const feedbackDriver = driver as unknown as FeedbackDriver;
    vi.mocked(promptFeedbackInput).mockImplementation(async () => ({ value: 'useful feedback' }));
    vi.mocked(promptFeedbackAttachment).mockImplementation(async () => 'logs');
    harness.submitFeedback.mockResolvedValueOnce({ kind: 'ok', feedbackId: 9 });

    await handleFeedbackCommand(feedbackDriver as any);

    expect(promptFeedbackAttachment).toHaveBeenCalledWith(expect.anything(), true, undefined);
    const transcript = stripSgr(renderTranscript(driver));
    expect(transcript).toContain('Codebase attachment is not supported for remote sessions');
  });

  it('tracks successful feedback submissions only after the request succeeds', async () => {
    const { driver, harness } = await makeDriver(makeSession());
    const feedbackDriver = driver as unknown as FeedbackDriver;
    vi.mocked(promptFeedbackInput).mockImplementation(async () => ({ value: 'useful feedback' }));
    vi.mocked(promptFeedbackAttachment).mockImplementation(async () => 'logs');
    harness.submitFeedback.mockResolvedValueOnce({ kind: 'ok', feedbackId: 3 });
    harness.track.mockClear();

    await handleFeedbackCommand(feedbackDriver as any);

    expect(harness.submitFeedback).toHaveBeenCalledWith(
      expect.objectContaining({
        content: 'useful feedback',
        sessionId: 'ses-1',
        version: 'kimi-code-0.0.0-test',
        model: 'k2',
      }),
      'k2',
    );
    expect(harness.submitFeedback).toHaveBeenCalledWith(
      expect.not.objectContaining({ contact: expect.anything() }),
      'k2',
    );
    expect(harness.track).toHaveBeenCalledWith('feedback_submitted', undefined);
    const transcript = stripSgr(renderTranscript(driver));
    expect(transcript).toContain('Feedback ID: 3');
  });

  it('forwards optional contact email from promptFeedbackInput to submitFeedback', async () => {
    const { driver, harness } = await makeDriver(makeSession());
    const feedbackDriver = driver as unknown as FeedbackDriver;
    vi.mocked(promptFeedbackInput).mockImplementation(async () => ({
      value: 'useful feedback',
      contact: 'user@example.com',
    }));
    vi.mocked(promptFeedbackAttachment).mockImplementation(async () => 'logs');
    harness.submitFeedback.mockResolvedValueOnce({ kind: 'ok', feedbackId: 8 });

    await handleFeedbackCommand(feedbackDriver as any);

    expect(harness.submitFeedback).toHaveBeenCalledWith(
      expect.objectContaining({
        content: 'useful feedback',
        contact: 'user@example.com',
      }),
      'k2',
    );
  });

  it('forwards the session file preview from feedbackAvailability to the picker and submitFeedback', async () => {
    const { driver, harness } = await makeDriver(makeSession());
    const preview = {
      sessionId: 'ses-1',
      sessionDir: '/tmp/sessions/ses-1',
      files: ['agents/main/wire.jsonl', 'state.json'],
    };
    harness.feedbackAvailability.mockResolvedValueOnce({ kind: 'ready', session: preview });
    const feedbackDriver = driver as unknown as FeedbackDriver;
    vi.mocked(promptFeedbackInput).mockImplementation(async () => ({ value: 'useful feedback' }));
    vi.mocked(promptFeedbackAttachment).mockImplementation(async () => 'logs+codebase');
    harness.submitFeedback.mockResolvedValueOnce({
      kind: 'ok',
      feedbackId: 3,
      attachmentFailed: true,
    });

    await handleFeedbackCommand(feedbackDriver as any);

    expect(openUrl).not.toHaveBeenCalled();
    expect(harness.feedbackAvailability).toHaveBeenCalledWith('k2', 'ses-1');
    expect(promptFeedbackAttachment).toHaveBeenCalledWith(expect.anything(), false, preview);
    expect(harness.submitFeedback).toHaveBeenCalledWith(
      expect.objectContaining({
        content: 'useful feedback',
        sessionId: 'ses-1',
        attachmentLevel: 'logs+codebase',
        workDir: '/tmp/proj-a',
      }),
      'k2',
    );
    const transcript = stripSgr(renderTranscript(driver));
    expect(transcript).toContain("Thanks for taking the time to write this. It'll help us make Kimi better");
    expect(transcript).toContain('Feedback ID: 3');
    expect(transcript).toContain('attachment upload failed');
  });

  it('shows feedback API error messages without replacing them with HTTP status text', async () => {
    const { driver, harness } = await makeDriver(makeSession());
    const feedbackDriver = driver as unknown as FeedbackDriver;
    vi.mocked(promptFeedbackInput).mockImplementation(async () => ({ value: 'useful feedback' }));
    vi.mocked(promptFeedbackAttachment).mockImplementation(async () => 'logs');
    harness.submitFeedback.mockResolvedValueOnce({
      kind: 'error',
      message: 'backend says no',
    });

    await handleFeedbackCommand(feedbackDriver as any);

    const transcript = stripSgr(renderTranscript(driver));
    expect(transcript).toContain('backend says no');
    expect(transcript).toContain('Opening GitHub Issues as fallback');
    expect(transcript).not.toContain('Failed to submit feedback (HTTP 500).');
  });

  it('falls back to GitHub Issues when the submission request rejects', async () => {
    const { driver, harness } = await makeDriver(makeSession());
    const feedbackDriver = driver as unknown as FeedbackDriver;
    vi.mocked(promptFeedbackInput).mockImplementation(async () => ({ value: 'useful feedback' }));
    vi.mocked(promptFeedbackAttachment).mockImplementation(async () => 'logs');
    harness.submitFeedback.mockRejectedValueOnce(new Error('socket hangup'));

    await expect(handleFeedbackCommand(feedbackDriver as any)).rejects.toThrow('socket hangup');

    expect(openUrl).toHaveBeenCalledWith('https://github.com/MoonshotAI/kimi-code/issues');
    const transcript = stripSgr(renderTranscript(driver));
    expect(transcript).toContain('Opening GitHub Issues as fallback');
  });

  it('does not track feedback when the dialog is cancelled', async () => {
    const { driver, harness } = await makeDriver(makeSession());
    const feedbackDriver = driver as unknown as FeedbackDriver;
    vi.mocked(promptFeedbackInput).mockImplementation(async () => undefined);
    harness.track.mockClear();

    await handleFeedbackCommand(feedbackDriver as any);

    expect(harness.submitFeedback).not.toHaveBeenCalled();
    expect(harness.track).not.toHaveBeenCalledWith('feedback_submitted', undefined);
  });

  it('submits feedback through the engine when it reports the channel is ready', async () => {
    const { driver, harness } = await makeDriver(makeSession());
    harness.feedbackAvailability.mockResolvedValueOnce({ kind: 'ready' });
    driver.state.appState.model = 'registry_kimi/k3';
    const feedbackDriver = driver as unknown as FeedbackDriver;
    vi.mocked(promptFeedbackInput).mockImplementation(async () => ({ value: 'custom feedback' }));
    vi.mocked(promptFeedbackAttachment).mockImplementation(async () => 'logs');
    harness.submitFeedback.mockResolvedValueOnce({ kind: 'ok', feedbackId: 11 });

    await handleFeedbackCommand(feedbackDriver as any);

    expect(harness.auth.status).not.toHaveBeenCalled();
    expect(harness.submitFeedback).toHaveBeenCalledWith(
      expect.objectContaining({
        content: 'custom feedback',
        model: 'registry_kimi/k3',
      }),
      'registry_kimi/k3',
    );
    const transcript = stripSgr(renderTranscript(driver));
    expect(transcript).toContain('Feedback ID: 11');
  });

  it('tracks blocked slash commands as invalid without counting them as executed commands', async () => {
    const { driver, harness } = await makeDriver();
    driver.state.appState.streamingPhase = 'waiting';

    for (const command of ['/new', '/sessions']) {
      harness.track.mockClear();

      driver.handleUserInput(command);
      await Promise.resolve();

      expect(harness.track).toHaveBeenCalledWith('input_command_invalid', {
        reason: 'blocked',
        command: command.slice(1),
      });
      expect(harness.track).not.toHaveBeenCalledWith('input_command', {
        command: command.slice(1),
      });
    }
  });

  it('does not re-enter plan mode after creating a plan-mode session', async () => {
    const session = makeSession({
      getStatus: vi.fn(async () => ({
        model: 'k2',
        thinkingEffort: 'off',
        permission: 'manual',
        planMode: true,
        contextTokens: 0,
        maxContextTokens: 100,
        contextUsage: 0,
      })),
      setPlanMode: vi.fn(async () => {
        throw new Error('Already in plan mode');
      }),
    });
    const { driver, harness } = await makeDriver(session);
    harness.createSession.mockClear();
    session.setPlanMode.mockClear();
    driver.state.appState.planMode = true;

    driver.handleUserInput('/new');

    await vi.waitFor(() => {
      expect(harness.createSession).toHaveBeenCalledWith({
        workDir: '/tmp/proj-a',
        model: 'k2',
        thinking: 'off',
        permission: 'manual',
        planMode: true,
        environmentId: 'local',
        environmentCwd: undefined,
      });
    });
    expect(session.setPlanMode).not.toHaveBeenCalled();
    expect(stripSgr(renderTranscript(driver))).not.toContain('Post-create setup failed');
  });

  it('keeps the new session subscribed when post-create setup fails', async () => {
    const initialSession = makeSession({ id: 'ses-initial' });
    const failedSession = makeSession({
      id: 'ses-failed',
      setPermission: vi.fn(async () => {
        throw new Error('permission setup failed');
      }),
    });
    const createSession = vi.fn(async () => failedSession);
    const { driver } = await makeDriver(initialSession, { createSession });
    vi.mocked(failedSession.onEvent).mockClear();

    driver.handleUserInput('/new');

    await vi.waitFor(() => {
      expect(stripSgr(renderTranscript(driver))).toContain(
        'Post-create setup failed: permission setup failed',
      );
    });
    expect(failedSession.onEvent).toHaveBeenCalledOnce();
  });

  it('tracks Shift-Tab mode switches through the editor handler', async () => {
    const { driver, session, harness } = await makeDriver();
    harness.track.mockClear();

    checkUserErrors(driver);
    driver.state.editor.onShiftTab?.();

    await vi.waitFor(() => {
      expect(stripSgr(renderTranscript(driver))).toContain('Plan mode: ON');
      expect(session.setPlanMode).toHaveBeenCalledWith(true);
    });
    expect(driver.state.appState.planMode).toBe(true);
    expect(harness.track).toHaveBeenCalledWith('shortcut_plan_toggle', { enabled: true });
    expect(harness.track).toHaveBeenCalledWith('shortcut_mode_switch', { to_mode: 'plan' });
  });

  it('routes /yolo through session permission state without app-layer telemetry duplication', async () => {
    const { driver, session, harness } = await makeDriver();
    harness.track.mockClear();

    driver.handleUserInput('/yolo');

    await vi.waitFor(() => {
      expect(driver.state.editorContainer.children[0]).toBeInstanceOf(PermissionSelectorComponent);
    });
    (driver.state.editorContainer.children[0] as PermissionSelectorComponent).handleInput('\r');

    await vi.waitFor(() => {
      expect(session.setPermission).toHaveBeenCalledWith('yolo');
    });
    expect(driver.state.appState).toMatchObject({
      permissionMode: 'yolo',
    });
    expect(stripSgr(renderTranscript(driver))).toContain(
      'Routine edits and commands run automatically; risky actions, questions, and plans still ask.',
    );
    expect(harness.track).toHaveBeenCalledWith('input_command', { command: 'yolo' });
    expect(harness.track).not.toHaveBeenCalledWith('yolo_toggle', expect.anything());
  });

  it('keeps showing the old permission mode when the session refuses the new one', async () => {
    const session = makeSession({
      setPermission: vi.fn(async () => {
        throw new Error('the session is closing');
      }),
    });
    const { driver } = await makeDriver(session);

    driver.handleUserInput('/yolo');
    await vi.waitFor(() => {
      expect(driver.state.editorContainer.children[0]).toBeInstanceOf(PermissionSelectorComponent);
    });
    (driver.state.editorContainer.children[0] as PermissionSelectorComponent).handleInput('\r');

    await vi.waitFor(() => {
      expect(stripSgr(renderTranscript(driver))).toContain('Failed to set permission mode: the session is closing');
    });
    expect(session.setPermission).toHaveBeenCalledWith('yolo');
    expect(driver.state.appState.permissionMode).toBe('manual');
    expect(stripSgr(renderTranscript(driver))).not.toContain('Permission mode: YOLO');
  });

  it('hydrates MCP server status after subscribing to session events', async () => {
    const session = makeSession({
      listMcpServers: vi.fn(async () => [
        {
          name: 'local-tools',
          transport: 'stdio',
          status: 'connected',
          toolCount: 2,
        },
        {
          name: 'remote-tools',
          transport: 'http',
          status: 'failed',
          toolCount: 0,
          error: 'connection refused',
        },
      ]),
    });
    const { driver } = await makeDriver(session);

    driver.sessionEventHandler.startSubscription();
    await Promise.resolve();

    expect(session.onEvent).toHaveBeenCalledOnce();
    expect(session.listMcpServers).toHaveBeenCalledOnce();
    const subscribeOrder = session.onEvent.mock.invocationCallOrder[0];
    const snapshotOrder = session.listMcpServers.mock.invocationCallOrder[0];
    if (subscribeOrder === undefined || snapshotOrder === undefined) {
      throw new Error('Expected MCP status sync to subscribe and fetch a snapshot.');
    }
    expect(subscribeOrder).toBeLessThan(snapshotOrder);
    const transcript = renderTranscript(driver);
    expect(transcript).toContain('MCP server "local-tools" connected');
    expect(transcript).toContain('2 tools (stdio)');
    expect(transcript).toContain('MCP server "remote-tools" failed: connection refused');
  });

  it('deduplicates identical MCP status updates while allowing reconnect transitions', async () => {
    const eventListeners: Array<(event: Event) => void> = [];
    const connectedServer = {
      name: 'local-tools',
      transport: 'stdio',
      status: 'connected',
      toolCount: 2,
    };
    const session = makeSession({
      onEvent: vi.fn((listener: (event: Event) => void) => {
        eventListeners.push(listener);
        return vi.fn();
      }),
      listMcpServers: vi.fn(async () => [connectedServer]),
    });
    const { driver } = await makeDriver(session);

    driver.sessionEventHandler.startSubscription();
    await Promise.resolve();
    eventListeners[0]?.({
      type: 'mcp.server.status',
      agentId: 'main',
      sessionId: 'ses-1',
      server: connectedServer,
    } as Event);

    expect(countOccurrences(renderTranscript(driver), 'MCP server "local-tools" connected')).toBe(
      1,
    );

    eventListeners[0]?.({
      type: 'mcp.server.status',
      agentId: 'main',
      sessionId: 'ses-1',
      server: {
        ...connectedServer,
        status: 'pending',
        toolCount: 0,
      },
    } as Event);
    eventListeners[0]?.({
      type: 'mcp.server.status',
      agentId: 'main',
      sessionId: 'ses-1',
      server: connectedServer,
    } as Event);

    expect(countOccurrences(renderTranscript(driver), 'MCP server "local-tools" connected')).toBe(
      2,
    );
  });

  it('does not let a late MCP snapshot overwrite a live status event', async () => {
    const eventListeners: Array<(event: Event) => void> = [];
    let resolveSnapshot: (
      servers: Array<{
        name: string;
        transport: 'stdio' | 'http' | 'sse';
        status: 'pending' | 'connected' | 'failed' | 'disabled';
        toolCount: number;
        error?: string;
      }>,
    ) => void = () => {};
    const snapshot = new Promise((resolve) => {
      resolveSnapshot = resolve;
    });
    const session = makeSession({
      onEvent: vi.fn((listener: (event: Event) => void) => {
        eventListeners.push(listener);
        return vi.fn();
      }),
      listMcpServers: vi.fn(() => snapshot),
    });
    const { driver } = await makeDriver(session);

    driver.sessionEventHandler.startSubscription();
    eventListeners[0]?.({
      type: 'mcp.server.status',
      agentId: 'main',
      sessionId: 'ses-1',
      server: {
        name: 'local-tools',
        transport: 'stdio',
        status: 'connected',
        toolCount: 2,
      },
    } as Event);
    resolveSnapshot([
      {
        name: 'local-tools',
        transport: 'stdio',
        status: 'failed',
        toolCount: 0,
        error: 'stale failure',
      },
    ]);
    await Promise.resolve();

    const transcript = renderTranscript(driver);
    expect(transcript).toContain('MCP server "local-tools" connected');
    expect(transcript).not.toContain('stale failure');
  });

  it('sends normal editor input to the active session and marks the turn as waiting', async () => {
    const { driver, session } = await makeDriver();

    driver.handleUserInput('hello');

    expect(session.prompt).toHaveBeenCalledWith('hello', { promptId: expect.any(String) });
    expect(driver.state.appState.streamingPhase).not.toBe('idle');
    expect(driver.state.appState.streamingPhase).toBe('waiting');
    expect(driver.state.livePane.mode).toBe('waiting');
    expect(driver.state.transcriptEntries).toEqual([
      expect.objectContaining({
        kind: 'user',
        content: 'hello',
      }),
    ]);
  });

  it('keeps the transcript intact when undo RPC fails', async () => {
    const session = makeSession({
      undoHistory: vi.fn(async () => {
        throw new Error('core rpc unavailable');
      }),
    });
    const { driver } = await makeDriver(session);

    driver.handleUserInput('hello');
    driver.state.appState.streamingPhase = 'idle';

    driver.handleUserInput('/undo');
    await confirmUndoSelection(driver);

    await vi.waitFor(() => {
      expect(session.undoHistory).toHaveBeenCalledWith(1);
    });
    await vi.waitFor(() => {
      expect(stripSgr(renderTranscript(driver))).toContain(
        'Error: Failed to undo: core rpc unavailable',
      );
    });

    expect(driver.state.transcriptEntries).toEqual([
      expect.objectContaining({
        kind: 'user',
        content: 'hello',
      }),
    ]);
    const transcript = stripSgr(renderTranscript(driver));
    expect(transcript).toContain('hello');
  });

  it('does not duplicate welcome after undoing the only turn', async () => {
    const { driver } = await makeDriver();

    driver.handleUserInput('hello');
    driver.state.appState.streamingPhase = 'idle';

    driver.handleUserInput('/undo');
    await confirmUndoSelection(driver);

    await vi.waitFor(() => {
      expect(driver.state.transcriptEntries).toEqual([]);
    });

    expect(
      driver.state.transcriptContainer.children.filter(
        (child) => child instanceof WelcomeComponent,
      ),
    ).toHaveLength(1);
  });

  it('keeps command notices that are not part of the undone context', async () => {
    const { driver, session } = await makeDriver();

    driver.handleUserInput('hello');
    driver.state.appState.streamingPhase = 'idle';
    driver.handleUserInput('/auto');

    await vi.waitFor(() => {
      expect(driver.state.editorContainer.children[0]).toBeInstanceOf(PermissionSelectorComponent);
    });
    (driver.state.editorContainer.children[0] as PermissionSelectorComponent).handleInput('\r');

    await vi.waitFor(() => {
      expect(stripSgr(renderTranscript(driver))).toContain('Permission mode: Never Ask');
    });

    driver.handleUserInput('/undo 10');
    await vi.waitFor(() => {
      expect(stripSgr(renderTranscript(driver))).toContain(
        'Cannot undo 10 prompts; only 1 prompt can be undone in the active context.',
      );
    });

    driver.handleUserInput('/undo');
    await confirmUndoSelection(driver);

    await vi.waitFor(() => {
      expect(session.undoHistory).toHaveBeenCalledWith(1);
    });

    const transcript = stripSgr(renderTranscript(driver));
    expect(transcript).not.toContain('hello');
    expect(transcript).not.toContain('Cannot undo 10 prompts');
    expect(transcript).toContain('Permission mode: Never Ask');
    expect(transcript).toContain(
      'Everything runs and is decided automatically; only plans in Plan mode wait for your review.',
    );
    expect(driver.state.appState.permissionMode).toBe('auto');
  });

  it('removes turn-scoped background status entries and restores welcome', async () => {
    const { driver, session } = await makeDriver();

    driver.handleUserInput('hello');
    driver.state.appState.streamingPhase = 'idle';
    driver.sessionEventHandler.handleEvent(
      {
        type: 'background.task.started',
        agentId: 'main',
        sessionId: 'ses-1',
        turnId: 1,
        info: {
          kind: 'process',
          taskId: 'bash-bg123456',
          command: 'npm test',
          description: 'Run tests in background',
          status: 'running',
          pid: 1234,
          exitCode: null,
          startedAt: Date.now(),
          endedAt: null,
        },
      } as Event,
      () => {},
    );

    await vi.waitFor(() => {
      const transcript = stripSgr(renderTranscript(driver));
      expect(transcript).toContain('bash task started in background');
      expect(transcript).toContain('Run tests in background');
    });

    driver.handleUserInput('/undo');
    await confirmUndoSelection(driver);

    await vi.waitFor(() => {
      expect(session.undoHistory).toHaveBeenCalledWith(1);
    });

    const transcript = stripSgr(renderTranscript(driver));
    expect(driver.state.transcriptEntries).toEqual([]);
    expect(transcript).not.toContain('hello');
    expect(transcript).not.toContain('bash task started in background');
    expect(transcript).not.toContain('Run tests in background');
    expect(
      driver.state.transcriptContainer.children.filter(
        (child) => child instanceof WelcomeComponent,
      ),
    ).toHaveLength(1);
  });

  it('removes AgentSwarm progress from undone turns', async () => {
    const { driver, session } = await makeDriver();
    turnSwarmModeOn(driver);
    const sendQueued = vi.fn();

    driver.handleUserInput('launch swarm');
    driver.sessionEventHandler.handleEvent(
      {
        type: 'tool.call.started',
        agentId: 'main',
        sessionId: 'ses-1',
        turnId: 1,
        toolCallId: 'call_swarm',
        name: 'AgentSwarm',
        args: {
          description: 'Review changed files',
          prompt_template: 'Review {{item}}',
          items: ['src/a.ts', 'src/b.ts'],
        },
      } as Event,
      sendQueued,
    );

    let transcript = stripSgr(renderTranscript(driver));
    expect(transcript).toContain('launch swarm');
    expect(transcript).toContain('Agent Swarm');
    expect(transcript).toContain('Review changed files');

    driver.state.appState.streamingPhase = 'idle';
    driver.handleUserInput('/undo');
    await confirmUndoSelection(driver);

    await vi.waitFor(() => {
      expect(session.undoHistory).toHaveBeenCalledWith(1);
    });

    transcript = stripSgr(renderTranscript(driver));
    expect(transcript).not.toContain('launch swarm');
    expect(transcript).not.toContain('Agent Swarm');
    expect(transcript).not.toContain('Review changed files');
  });

  it('records the turn and each call as events and approvals arrive', async () => {
    const { driver, session } = await makeDriver();
    const approvalHandler = vi.mocked(session.setApprovalHandler).mock.calls[0]?.[0] as
      | ((request: ApprovalRequest) => Promise<ApprovalResponse>)
      | undefined;
    if (approvalHandler === undefined) throw new Error('expected approval handler');
    const { timeline } = driver.streamingUI;
    const emit = (event: Record<string, unknown>): void => {
      driver.sessionEventHandler.handleEvent(
        { agentId: 'main', sessionId: 'ses-1', turnId: 1, ...event } as Event,
        () => {},
      );
    };
    const facts = (id: string) => (isToolCallId(id) ? timeline.call(id) : undefined);
    const phase = (id: string) => phaseAt(facts(id), monotonicNow()).kind;

    driver.handleUserInput('hello');
    const sent = timeline.turn();
    expect(sent?.kind).toBe('live');
    emit({ type: 'turn.started', origin: { kind: 'user' } });
    expect(timeline.turn()).toBe(sent);

    emit({ type: 'tool.call.delta', toolCallId: 'call_bash', name: 'Bash', argumentsPart: '{"command":"echo ok"}' });
    expect(phase('call_bash')).toBe('writing');
    const response = approvalHandler({
      agentId: 'main',
      turnId: 1,
      toolCallId: 'call_bash',
      toolName: 'Bash',
      action: 'Run shell command',
      display: {
        kind: 'generic',
        summary: 'Run shell command',
        detail: { command: 'echo ok', description: 'Run a shell command' },
      },
    });
    expect(phase('call_bash')).toBe('queued');
    await vi.waitFor(() => {
      expect(driver.state.editorContainer.children[0]).toBeInstanceOf(ApprovalPanelComponent);
    });
    (driver.state.editorContainer.children[0] as ApprovalPanelComponent).handleInput('1');
    await expect(response).resolves.toMatchObject({ decision: 'approved' });

    emit({ type: 'tool.call.started', toolCallId: 'call_bash', name: 'Bash', args: { command: 'echo ok' } });
    expect(phase('call_bash')).toBe('executing');
    emit({ type: 'tool.result', toolCallId: 'call_bash', output: 'ok' });
    expect(facts('call_bash')?.settle?.kind).toBe('result');

    emit({ type: 'tool.call.delta', toolCallId: 'call_write', name: 'Write', argumentsPart: '{"path":' });
    emit({
      type: 'turn.step.retrying',
      step: 1,
      failedAttempt: 1,
      nextAttempt: 2,
      maxAttempts: 6,
      delayMs: 30_000,
      errorName: 'RateLimitError',
      errorMessage: 'too many requests',
      statusCode: 429,
    });
    expect(facts('call_write')?.settle?.kind).toBe('abandoned');

    emit({ type: 'turn.ended', reason: 'completed', continuation: 'none' });
    expect(timeline.turn()).toMatchObject({ kind: 'ended', start: sent?.start });
  });

  it('forgets the calls of turns the transcript window drops', async () => {
    const { driver } = await makeDriver();
    const emit = (event: Record<string, unknown>): void => {
      driver.sessionEventHandler.handleEvent({ agentId: 'main', sessionId: 'ses-1', ...event } as Event, () => {});
    };
    const facts = (id: string) => (isToolCallId(id) ? driver.streamingUI.timeline.call(id) : undefined);
    const turns = TRANSCRIPT_MAX_TURNS + TRANSCRIPT_HYSTERESIS + 1;
    for (let turnId = 1; turnId <= turns; turnId++) {
      driver.appendTranscriptEntry({ id: `user-${turnId}`, kind: 'user', renderMode: 'plain', content: `question ${turnId}` });
      emit({ type: 'turn.started', turnId, origin: { kind: 'user' } });
      emit({ type: 'tool.call.started', turnId, toolCallId: `call_${turnId}`, name: 'Bash', args: { command: 'echo ok' } });
      emit({ type: 'tool.result', turnId, toolCallId: `call_${turnId}`, output: 'ok' });
      driver.appendTranscriptEntry({ id: `answer-${turnId}`, kind: 'assistant', turnId: String(turnId), renderMode: 'markdown', content: `answer ${turnId}` });
      emit({ type: 'turn.ended', turnId, reason: 'completed', continuation: 'none' });
    }

    expect(driver.state.transcriptEntries.some((entry) => entry.content === 'question 1')).toBe(false);
    expect(facts('call_1')).toBeUndefined();
    expect(facts(`call_${turns}`)?.settle?.kind).toBe('result');
  });

  it('keeps mixed normal, worker and cron turns aligned through live trimming', async () => {
    const { driver } = await makeDriver();
    const emit = (event: Record<string, unknown>): void => {
      driver.sessionEventHandler.handleEvent({ agentId: 'main', sessionId: 'ses-1', ...event } as Event, () => {});
    };
    let turnId = 0;
    let countableTurns = 0;
    let entryId = 0;
    let boundaryWorkerCard: TranscriptEntry | undefined;
    const append = (
      kind: TranscriptEntry['kind'],
      content: string,
      entryTurnId?: string,
    ): TranscriptEntry => {
      const entry: TranscriptEntry = {
        id: `mixed-${++entryId}`,
        kind,
        turnId: entryTurnId,
        renderMode: kind === 'assistant' ? 'markdown' : 'plain',
        content,
      };
      driver.appendTranscriptEntry(entry);
      return entry;
    };
    const streamReply = (text: string) => {
      emit({ type: 'assistant.delta', turnId, delta: text });
      emit({ type: 'turn.ended', turnId, reason: 'completed', continuation: 'none' });
    };
    const normalTurn = (withSkill = false) => {
      turnId++;
      countableTurns++;
      append('user', `question ${turnId}`);
      if (withSkill) append('skill_activation', 'review');
      emit({ type: 'turn.started', turnId, origin: { kind: 'user' } });
      streamReply(`NORMAL-ANSWER-${turnId}`);
    };
    const workerTurn = (captureBoundary = false) => {
      const previousTurnId = String(turnId);
      const workerNumber = turnId + 1;
      emit({
        type: 'background.task.started',
        info: {
          taskId: `task-${workerNumber}`,
          kind: 'agent',
          agentId: `agent-${workerNumber}`,
          description: 'worker',
          status: 'running',
          startedAt: 0,
        },
      });
      const card: TranscriptEntry = {
        id: `mixed-${++entryId}`,
        kind: 'status',
        turnId: previousTurnId,
        renderMode: 'plain',
        content: `WORKER-CARD-${workerNumber}`,
        backgroundAgentStatus: {
          phase: 'completed',
          headline: `WORKER-CARD-${workerNumber}`,
          agentId: `agent-${workerNumber}`,
        },
      };
      driver.appendTranscriptEntry(card);
      if (captureBoundary) boundaryWorkerCard = card;
      turnId++;
      emit({
        type: 'turn.started',
        turnId,
        origin: {
          kind: 'task',
          taskId: `task-${workerNumber}`,
          status: 'completed',
          notificationId: `notification-${workerNumber}`,
        },
      });
      emit({ type: 'tool.call.started', turnId, toolCallId: `worker_call_${turnId}`, name: 'Bash', args: { command: 'echo ok' } });
      emit({ type: 'tool.result', turnId, toolCallId: `worker_call_${turnId}`, output: 'ok' });
      streamReply(`WORKER-ANSWER-${turnId}`);
    };
    const cronTurn = () => {
      turnId++;
      countableTurns++;
      const origin = {
        kind: 'cron_job',
        jobId: `job-${turnId}`,
        cron: '*/5 * * * *',
        recurring: true,
        coalescedCount: 1,
        stale: false,
      };
      emit({ type: 'turn.started', turnId, origin });
      emit({ type: 'cron.fired', origin, prompt: `cron ${turnId}` });
      streamReply(`CRON-ANSWER-${turnId}`);
    };

    normalTurn(true);
    for (let index = 0; index < 5; index++) normalTurn();
    workerTurn(true);
    cronTurn();
    while (countableTurns < TRANSCRIPT_MAX_TURNS + TRANSCRIPT_HYSTERESIS) {
      normalTurn();
      workerTurn();
      if (countableTurns < TRANSCRIPT_MAX_TURNS + TRANSCRIPT_HYSTERESIS) cronTurn();
    }
    normalTurn();

    const transcript = stripSgr(renderTranscript(driver));
    const retainedWorkerTurnId = turnId - 1;
    expect(boundaryWorkerCard?.turnId).toBe('7');
    expect(transcript).not.toContain('WORKER-CARD-7');
    expect(transcript).not.toContain('WORKER-ANSWER-7');
    expect(transcript).not.toContain('NORMAL-ANSWER-6');
    expect(transcript).not.toContain('question 1\n');
    expect(transcript).toContain('CRON-ANSWER-8');
    expect(transcript).toContain(`WORKER-CARD-${retainedWorkerTurnId}`);
    expect(transcript).toContain(`WORKER-ANSWER-${retainedWorkerTurnId}`);
    const workerCallFacts = (id: string) => (isToolCallId(id) ? driver.streamingUI.timeline.call(id) : undefined);
    expect(workerCallFacts('worker_call_7')).toBeUndefined();
    expect(workerCallFacts(`worker_call_${retainedWorkerTurnId}`)?.settle?.kind).toBe('result');
    expect(driver.streamingUI.backgroundNotificationTurnIds.has('7')).toBe(false);
    expect(driver.streamingUI.backgroundNotificationTurnIds.has(String(retainedWorkerTurnId))).toBe(true);
    for (const entry of driver.state.transcriptEntries) {
      if (entry.kind === 'assistant') expect(transcript).toContain(entry.content);
    }
  });

  it('keeps the original user prompt and all replies across many background task notifications', async () => {
    const { driver } = await makeDriver();
    const emit = (event: Record<string, unknown>): void => {
      driver.sessionEventHandler.handleEvent({ agentId: 'main', sessionId: 'ses-1', ...event } as Event, () => {});
    };
    driver.appendTranscriptEntry({
      id: 'bg-user-origin',
      kind: 'user',
      renderMode: 'plain',
      content: 'original user question',
    });
    emit({ type: 'turn.started', turnId: 1, origin: { kind: 'user' } });
    for (let index = 1; index <= 25; index++) {
      const label = String(index).padStart(2, '0');
      for (const fixtureEvent of subagentEvents('subagent.spawned', { subagentId: `agent-${label}`, subagentName: 'explore', parentToolCallId: `tc-${label}`, description: `scout ${label}`, runInBackground: true } as SubagentFixturePayload, { sessionId: 'ses-1', registry: registryFor(driver) })) {
        emit(fixtureEvent as unknown as Record<string, unknown>);
      }
      emit({
        type: 'background.task.started',
        info: {
          taskId: `task-${label}`,
          kind: 'agent',
          agentId: `agent-${label}`,
          description: `scout ${label}`,
          status: 'running',
          startedAt: 0,
        },
      });
      for (const fixtureEvent of subagentEvents('subagent.completed', { subagentId: `agent-${label}`, parentToolCallId: `tc-${label}`, resultSummary: `done ${label}` } as SubagentFixturePayload, { sessionId: 'ses-1', registry: registryFor(driver) })) {
        emit(fixtureEvent as unknown as Record<string, unknown>);
      }
      emit({
        type: 'background.task.terminated',
        info: {
          taskId: `task-${label}`,
          kind: 'agent',
          agentId: `agent-${label}`,
          description: `scout ${label}`,
          status: 'completed',
          startedAt: 0,
          endedAt: 1,
        },
      });
    }
    emit({ type: 'assistant.delta', turnId: 1, delta: 'MAIN-ANSWER' });
    emit({ type: 'turn.ended', turnId: 1, reason: 'completed', continuation: 'none' });

    for (let index = 1; index <= 25; index++) {
      const label = String(index).padStart(2, '0');
      const notificationTurnId = index + 1;
      emit({
        type: 'turn.started',
        turnId: notificationTurnId,
        origin: {
          kind: 'task',
          taskId: `task-${label}`,
          status: 'completed',
          notificationId: `ntf-${label}`,
        },
      });
      emit({ type: 'thinking.delta', turnId: notificationTurnId, delta: `reasoning ${label}` });
      emit({ type: 'assistant.delta', turnId: notificationTurnId, delta: `NOTIFICATION-ANSWER-${label}` });
      emit({ type: 'turn.ended', turnId: notificationTurnId, reason: 'completed', continuation: 'none' });
    }

    const transcript = stripSgr(renderTranscript(driver));
    expect(transcript).toContain('original user question');
    expect(transcript).toContain('MAIN-ANSWER');
    const terminalCards = driver.state.transcriptEntries.filter(
      (entry) => entry.backgroundAgentStatus?.phase === 'completed',
    );
    expect(terminalCards).toHaveLength(25);
    let previousCardPos = -1;
    for (let index = 1; index <= 25; index++) {
      const label = String(index).padStart(2, '0');
      const card = terminalCards[index - 1]!;
      expect(card.turnId).toBe(String(index + 1));
      expect(card.backgroundAgentStatus?.detail).toBe(`scout ${label}`);
      const cardPos = transcript.indexOf(`explore agent completed in background (scout ${label})`);
      const answerPos = transcript.indexOf(`NOTIFICATION-ANSWER-${label}`);
      expect(cardPos).toBeGreaterThan(previousCardPos);
      expect(answerPos).toBeGreaterThan(cardPos);
      previousCardPos = cardPos;
    }
  });

  it('replays the selected session into the transcript without submitting the old question again', async () => {
    const { driver } = await makeDriver();
    checkUserErrors(driver);
    const resumed = makeSession({ id: 'ses-resumed' });
    const state = resumed.getResumeState();
    state.agents.main = {
      ...state.agents.main,
      userTurnCount: 1,
      replay: [
        { type: 'message', time: 1, message: { role: 'user', content: [{ type: 'text', text: 'List my tasks' }], toolCalls: [], origin: { kind: 'user' } } },
        { type: 'message', time: 2, message: { role: 'assistant', content: [{ type: 'text', text: 'Read the release notes' }], toolCalls: [] } },
      ],
    };
    resumed.getResumeState.mockReturnValue(state);

    await driver.switchToSession(resumed as unknown as Session, 'Resumed session');

    expect(driver.getCurrentSessionId()).toBe(resumed.id);
    const transcript = stripSgr(renderTranscript(driver));
    expect(transcript).toContain('List my tasks');
    expect(transcript).toContain('Read the release notes');
    expect(resumed.prompt).not.toHaveBeenCalled();
  });

  it.each(['new', 'switch'] as const)('forgets recorded turns when the session changes (%s)', async (action) => {
    const nextSession = makeSession({ id: 'ses-next' });
    const { driver } = await makeDriver(makeSession(), { createSession: vi.fn(async () => nextSession) });
    const { timeline } = driver.streamingUI;
    driver.handleUserInput('hello');
    emitTurn(driver, 1);
    expect(timeline.turn()).toMatchObject({ kind: 'ended' });
    checkUserErrors(driver);

    if (action === 'new') driver.handleUserInput('/new');
    else await (
      driver as unknown as { switchToSession(s: unknown, status: string): Promise<void> }
    ).switchToSession(nextSession, 'Resumed session');

    await vi.waitFor(() => {
      expect(timeline.turn()).toBeUndefined();
    });
  });

  it('removes approval notices from undone turns', async () => {
    const { driver, session } = await makeDriver();
    const approvalHandler = vi.mocked(session.setApprovalHandler).mock.calls[0]?.[0] as
      | ((request: ApprovalRequest) => Promise<ApprovalResponse>)
      | undefined;
    if (approvalHandler === undefined) throw new Error('expected approval handler');

    driver.handleUserInput('hello');
    driver.state.appState.streamingPhase = 'idle';
    const response = approvalHandler({
      turnId: 1,
      toolCallId: 'call_bash',
      toolName: 'Bash',
      action: 'Run shell command',
      display: {
        kind: 'generic',
        summary: 'Run shell command',
        detail: { command: 'echo ok', description: 'Run a shell command' },
      },
    });

    await vi.waitFor(() => {
      expect(driver.state.editorContainer.children[0]).toBeInstanceOf(ApprovalPanelComponent);
    });
    (driver.state.editorContainer.children[0] as ApprovalPanelComponent).handleInput('1');
    await expect(response).resolves.toMatchObject({ decision: 'approved' });

    await vi.waitFor(() => {
      expect(stripSgr(renderTranscript(driver))).toContain('Approved: Run shell command');
    });

    driver.handleUserInput('/undo');
    await confirmUndoSelection(driver);

    await vi.waitFor(() => {
      expect(session.undoHistory).toHaveBeenCalledWith(1);
    });

    const transcript = stripSgr(renderTranscript(driver));
    expect(transcript).not.toContain('hello');
    expect(transcript).not.toContain('Approved: Run shell command');
  });

  it('removes debug timing status from undone turns', async () => {
    const { driver, session } = await makeDriver();
    vi.stubEnv('KIMI_CODE_DEBUG', '1');
    driver.handleUserInput('hello');
    driver.sessionEventHandler.handleEvent(
      {
        type: 'turn.step.completed',
        agentId: 'main',
        sessionId: 'ses-1',
        turnId: 1,
        step: 1,
        llmFirstTokenLatencyMs: 120,
        llmStreamDurationMs: 800,
      } as Event,
      () => {},
    );

    await vi.waitFor(() => {
      expect(stripSgr(renderTranscript(driver))).toContain('[Debug]');
    });

    driver.state.appState.streamingPhase = 'idle';
    driver.handleUserInput('/undo');
    await confirmUndoSelection(driver);

    await vi.waitFor(() => {
      expect(session.undoHistory).toHaveBeenCalledWith(1);
    });

    const transcript = stripSgr(renderTranscript(driver));
    expect(transcript).not.toContain('hello');
    expect(transcript).not.toContain('[Debug]');
  });

  it('undoes multiple turns when a count is provided', async () => {
    const { driver, session } = await makeDriver();

    driver.handleUserInput('first');
    driver.state.appState.streamingPhase = 'idle';
    driver.handleUserInput('second');
    driver.state.appState.streamingPhase = 'idle';
    driver.handleUserInput('third');
    driver.state.appState.streamingPhase = 'idle';

    driver.handleUserInput('/undo 2');

    await vi.waitFor(() => {
      expect(session.undoHistory).toHaveBeenCalledWith(2);
    });

    expect(driver.state.transcriptEntries).toEqual([
      expect.objectContaining({
        kind: 'user',
        content: 'first',
      }),
    ]);
    const transcript = stripSgr(renderTranscript(driver));
    expect(transcript).toContain('first');
    expect(transcript).not.toContain('second');
    expect(transcript).not.toContain('third');
  });

  it('rejects invalid undo counts without changing context', async () => {
    const { driver, session } = await makeDriver();

    driver.handleUserInput('hello');
    driver.state.appState.streamingPhase = 'idle';

    driver.handleUserInput('/undo 0');

    await vi.waitFor(() => {
      expect(stripSgr(renderTranscript(driver))).toContain(
        'Error: Usage: /undo [count], where count is a positive integer.',
      );
    });

    expect(session.undoHistory).not.toHaveBeenCalled();
    expect(driver.state.transcriptEntries).toEqual([
      expect.objectContaining({
        kind: 'user',
        content: 'hello',
      }),
    ]);
  });

  it('undoes from the real user turn when the last skill activation came from the model', async () => {
    const { driver } = await makeDriver();

    driver.handleUserInput('hello');
    driver.sessionEventHandler.handleEvent(
      {
        type: 'skill.activated',
        agentId: 'main',
        activationId: 'act-model',
        skillName: 'review',
        trigger: 'model-tool',
      } as Event,
      () => {},
    );
    driver.state.appState.streamingPhase = 'idle';

    driver.handleUserInput('/undo');
    await confirmUndoSelection(driver);

    await vi.waitFor(() => {
      expect(driver.state.transcriptEntries).toEqual([]);
    });

    expect(driver.state.transcriptEntries).toEqual([]);
    const transcript = stripSgr(renderTranscript(driver));
    expect(transcript).not.toContain('hello');
    expect(transcript).not.toContain('review');
  });

  it('undoes a user skill prompt together with its activation', async () => {
    const session = makeSession({
      listSkills: vi.fn(async () => [
        { name: 'review', description: 'Review skill', path: '/tmp/review', source: 'user' },
      ]),
    });
    const { driver } = await makeDriver(session);
    await (
      driver as unknown as { refreshSkillCommands(s: unknown): Promise<void> }
    ).refreshSkillCommands(session);
    driver.handleUserInput('hello');
    driver.state.appState.streamingPhase = 'idle';
    driver.handleUserInput('/skill:review');
    await vi.waitFor(() => { expect(driver.state.transcriptEntries).toHaveLength(2); });
    driver.sessionEventHandler.handleEvent(
      {
        type: 'skill.activated',
        agentId: 'main',
        activationId: 'act-user',
        skillName: 'review',
        trigger: 'user-slash',
      } as Event,
      () => {},
    );
    driver.state.appState.streamingPhase = 'idle';

    driver.handleUserInput('/undo');
    await confirmUndoSelection(driver);

    await vi.waitFor(() => {
      expect(driver.state.transcriptEntries).toEqual([
        expect.objectContaining({
          kind: 'user',
          content: 'hello',
        }),
      ]);
    });

    expect(driver.state.transcriptEntries).toEqual([
      expect.objectContaining({
        kind: 'user',
        content: 'hello',
      }),
    ]);
    const transcript = stripSgr(renderTranscript(driver));
    expect(transcript).toContain('hello');
    expect(transcript).not.toContain('review');
  });

  it('deletes a pasted video’s daemon upload when the consuming turn ends', async () => {
    const session = makeSession();
    const { driver, harness } = await makeDriver(session);
    const imageStore = (driver as unknown as { imageStore: ImageAttachmentStore }).imageStore;
    const attachment = imageStore.addVideo('video/mp4', '/tmp/clip.mp4');
    imageStore.completeVideo(attachment, { fileId: 'file-v1' });

    driver.handleUserInput(`watch ${attachment.placeholder}`);

    const parts = vi.mocked(session.prompt).mock.calls[0]?.[0] as
      | Array<{
          type: string;
          text?: string;
          videoUrl?: { url: string };
        }>
      | undefined;
    expect(parts?.[0]).toEqual({ type: 'text', text: 'watch ' });
    expect(parts?.[1]).toEqual({ type: 'video_url', videoUrl: { url: 'kimi-file://file-v1' } });
    expect(harness.deleteFile).not.toHaveBeenCalled();

    emitTurn(driver, 1);

    await vi.waitFor(() => {
      expect(harness.deleteFile).toHaveBeenCalledWith('file-v1');
    });
    expect(attachment.fileId).toBeUndefined();
  });

  it('sends the same pasted video after switching to a model that can watch it', async () => {
    const session = makeSession();
    const { driver, harness } = await makeDriver(session);
    const imageStore = (driver as unknown as { imageStore: ImageAttachmentStore }).imageStore;
    const attachment = imageStore.addVideo('video/mp4', '/tmp/clip.mp4');
    imageStore.completeVideo(attachment, { fileId: 'file-v1' });
    const model = (capabilities: string[]) => ({ provider: 'stub', model: 'stub', maxContextSize: 1_000, capabilities });
    driver.state.appState.availableModels = { blind: model([]), viewer: model(['video_in']) };
    driver.state.appState.model = 'blind';

    driver.handleUserInput(`watch ${attachment.placeholder}`);
    expect(stripSgr(renderTranscript(driver))).toContain('Current model does not support video input.');
    expect(session.prompt).not.toHaveBeenCalled();
    expect(harness.deleteFile).not.toHaveBeenCalled();

    driver.state.appState.model = 'viewer';
    driver.handleUserInput(`watch ${attachment.placeholder}`);
    expect(vi.mocked(session.prompt).mock.calls[0]?.[0]).toEqual([
      { type: 'text', text: 'watch ' },
      { type: 'video_url', videoUrl: { url: 'kimi-file://file-v1' } },
    ]);

    emitTurn(driver, 1);
    await vi.waitFor(() => {
      expect(harness.deleteFile).toHaveBeenCalledExactlyOnceWith('file-v1');
    });
  });

  it('deletes a refused video when the conversation is cleared', async () => {
    const { driver, harness } = await makeDriver();
    const imageStore = (driver as unknown as { imageStore: ImageAttachmentStore }).imageStore;
    const attachment = imageStore.addVideo('video/mp4', '/tmp/clip.mp4');
    imageStore.completeVideo(attachment, { fileId: 'file-v1' });
    driver.state.appState.availableModels = {
      blind: { provider: 'stub', model: 'stub', maxContextSize: 1_000, capabilities: [] },
    };
    driver.state.appState.model = 'blind';
    driver.handleUserInput(`watch ${attachment.placeholder}`);
    expect(harness.deleteFile).not.toHaveBeenCalled();

    (driver as unknown as { clearTranscriptAndRedraw(): void }).clearTranscriptAndRedraw();

    await vi.waitFor(() => {
      expect(harness.deleteFile).toHaveBeenCalledExactlyOnceWith('file-v1');
    });
  });

  it('queues a pasted video (kimi-file part) while a turn is streaming', async () => {
    const session = makeSession();
    const { driver } = await makeDriver(session);
    const imageStore = (driver as unknown as { imageStore: ImageAttachmentStore }).imageStore;
    const attachment = imageStore.addVideo('video/mp4', '/tmp/clip.mp4');
    imageStore.completeVideo(attachment, { fileId: 'file-v1' });
    driver.state.appState.streamingPhase = 'waiting';

    driver.handleUserInput(`describe ${attachment.placeholder}`);

    expect(session.prompt).not.toHaveBeenCalled();
    expect(driver.state.queuedMessages).toHaveLength(1);
    const queued = driver.state.queuedMessages[0];
    assert.ok(queued !== undefined && isPromptQueuedMessage(queued));
    const parts = queued.parts as Array<{ type: string; text?: string; videoUrl?: { url: string } }>;
    expect(parts?.[0]).toEqual({ type: 'text', text: 'describe ' });
    expect(parts?.[1]).toEqual({ type: 'video_url', videoUrl: { url: 'kimi-file://file-v1' } });
    expect(queued.videoAttachmentIds).toEqual([attachment.id]);

    driver.sendQueuedMessage(session, queued);
    expect(vi.mocked(session.prompt).mock.calls[0]?.[0]).toEqual(parts);
  });

  it('falls back to retained bytes when a queued image upload expires before dispatch', async () => {
    const session = makeSession();
    const { driver } = await makeDriver(session);
    const imageStore = (driver as unknown as { imageStore: ImageAttachmentStore }).imageStore;
    const attachment = imageStore.addImage(
      new Uint8Array([0xaa, 0xbb]),
      'image/png',
      1,
      1,
      'file-expired',
      1,
    );

    driver.sendQueuedMessage(session, {
      text: `describe ${attachment.placeholder}`,
      parts: [
        { type: 'image_url', imageUrl: { url: 'kimi-file://file-expired' } },
      ],
      imageAttachmentIds: [attachment.id],
    });

    expect(session.prompt).toHaveBeenCalledWith(
      [{ type: 'image_url', imageUrl: { url: 'data:image/png;base64,qrs=' } }],
      { promptId: expect.any(String) },
    );
  });

  it.each([false, true])('dispatches pasted images without registering separate originals (goal=%s)', async (goalActive) => {
    const attachFile = vi.fn(async () => 'kimi-file://f_original');
    const { driver, session } = await makeDriver(makeSession({ attachFile }));
    const store = (driver as unknown as { imageStore: ImageAttachmentStore }).imageStore;
    const attachment = store.addImage(new Uint8Array([1]), 'image/png', 1, 1);
    if (goalActive) driver.state.appState.goal = makeActiveGoalSnapshot();
    driver.handleUserInput(attachment.placeholder);
    const dispatch = goalActive ? session.steer : session.prompt;
    await vi.waitFor(() => { expect(dispatch).toHaveBeenCalled(); });
    expect(attachFile).not.toHaveBeenCalled();
    expect(dispatch).toHaveBeenCalledWith(
      [{ type: 'image_url', imageUrl: { url: 'data:image/png;base64,AQ==' } }],
      { promptId: expect.any(String) },
    );
  });

  it('sends pasted image placeholders as image content parts', async () => {
    const { driver, session } = await makeDriver();
    const imageStore = (driver as unknown as { imageStore: ImageAttachmentStore }).imageStore;
    const attachment = imageStore.addImage(new Uint8Array([0xaa, 0xbb]), 'image/png', 1, 1);

    driver.handleUserInput(`describe ${attachment.placeholder}`);

    expect(session.prompt).toHaveBeenCalledWith(
      [
        { type: 'text', text: 'describe ' },
        { type: 'image_url', imageUrl: { url: 'data:image/png;base64,qrs=' } },
      ],
      { promptId: expect.any(String) },
    );
    expect(driver.state.transcriptEntries).toEqual([
      expect.objectContaining({
        kind: 'user',
        content: `describe ${attachment.placeholder}`,
        imageAttachmentIds: [attachment.id],
      }),
    ]);
  });

  it('keeps an image staging upload until the consuming turn ends', async () => {
    const { driver, session, harness } = await makeDriver();
    const imageStore = (driver as unknown as { imageStore: ImageAttachmentStore }).imageStore;
    const attachment = stagedImage(imageStore, 'file-1');

    driver.handleUserInput(attachment.placeholder);

    expect(session.prompt).toHaveBeenCalledOnce();
    emitTurn(driver, 1, () => {
      expect(harness.deleteFile).not.toHaveBeenCalled();
    });
    await vi.waitFor(() => {
      expect(harness.deleteFile).toHaveBeenCalledWith('file-1');
    });
    expect(attachment.fileId).toBeUndefined();
    expect(attachment.bytes).toEqual(new Uint8Array([0xaa, 0xbb]));
  });

  it('keeps an image staging upload across lazy session creation (v2 engine)', async () => {
    const session = makeSession({ id: 'ses-lazy' });
    const startupInput: KimiTUIStartupInput = {
      ...makeStartupInput(),
      cliOptions: { ...makeStartupInput().cliOptions, model: 'k2' },
    };
    const { driver, harness } = await makeDriver(session, {}, startupInput);
    const imageStore = (driver as unknown as { imageStore: ImageAttachmentStore }).imageStore;
    const attachment = stagedImage(imageStore, 'file-lazy');

    driver.handleUserInput(attachment.placeholder);

    await vi.waitFor(() => {
      expect(session.prompt).toHaveBeenCalledWith(
        [{ type: 'image_url', imageUrl: { url: 'kimi-file://file-lazy' } }],
        { promptId: expect.any(String) },
      );
    });
    expect(harness.deleteFile).not.toHaveBeenCalled();
    emitTurn(driver, 1, () => {
      expect(harness.deleteFile).not.toHaveBeenCalled();
    });
    await vi.waitFor(() => {
      expect(harness.deleteFile).toHaveBeenCalledWith('file-lazy');
    });
  });

  it('still deletes the staging upload when a cache-hint dismissal precedes the resend', async () => {
    const { driver, session, harness } = await makeDriver();
    const imageStore = (driver as unknown as { imageStore: ImageAttachmentStore }).imageStore;
    const attachment = stagedImage(imageStore, 'file-dismissed');
    const text = `describe ${attachment.placeholder}`;

    const extraction = extractMediaAttachments(text, imageStore);
    driver.recallStashedMedia(extraction);

    driver.handleUserInput(text);

    expect(session.prompt).toHaveBeenCalledOnce();
    emitTurn(driver, 1, () => {
      expect(harness.deleteFile).not.toHaveBeenCalled();
    });
    await vi.waitFor(() => {
      expect(harness.deleteFile).toHaveBeenCalledWith('file-dismissed');
    });
    expect(harness.deleteFile).toHaveBeenCalledTimes(1);
  });

  it('waits briefly for a pending paste ingestion so the submit uses the daemon-ref form', async () => {
    const { driver, session } = await makeDriver();
    const imageStore = (driver as unknown as { imageStore: ImageAttachmentStore }).imageStore;
    const attachment = imageStore.addImage(new Uint8Array([0xaa, 0xbb]), 'image/png', 1, 1);
    let finishIngestion!: () => void;
    attachment.pending = new Promise<void>((resolve) => {
      finishIngestion = () => {
        attachment.fileId = 'file-late';
        attachment.fileExpiresAt = Date.now() + 60 * 60 * 1000;
        attachment.pending = undefined;
        resolve();
      };
    });

    driver.handleUserInput(`describe ${attachment.placeholder}`);
    expect(session.prompt).not.toHaveBeenCalled();

    finishIngestion();
    await vi.waitFor(() => {
      expect(session.prompt).toHaveBeenCalledWith(
        [
          { type: 'text', text: 'describe ' },
          { type: 'image_url', imageUrl: { url: 'kimi-file://file-late' } },
        ],
        { promptId: expect.any(String) },
      );
    });
  });

  it.each(['enter', 'steer'])('preserves literal leading multiline input and editor tab normalization (%s)', async (delivery) => {
    const anyPromptId = expect.any(String);
    for (const separator of ['\n', '\t']) {
      const session = makeSession({
        listSkills: vi.fn(async () => [
          { name: 'review', description: 'Review skill', path: '/tmp/review', source: 'user' },
        ]),
      });
      const { driver } = await makeDriver(session);
      await (
        driver as unknown as { refreshSkillCommands(s: unknown): Promise<void> }
      ).refreshSkillCommands(session);
      driver.state.editor.setText(`/skill:review${separator}explain this`);
      if (delivery === 'steer') driver.state.appState.streamingPhase = 'waiting';
      driver.state.editor.handleInput(delivery === 'enter' ? '\r' : '\u0013');
      if (separator === '\n') {
        await vi.waitFor(() => {
          expect(delivery === 'enter' ? session.prompt : session.steer).toHaveBeenCalled();
        });
        expect(session.promptWithSkills).not.toHaveBeenCalled();
        expect((delivery === 'enter' ? session.prompt : session.steer).mock.calls[0]?.[0]).toBe(
          '/skill:review\nexplain this',
        );
      } else {
        await vi.waitFor(() => {
          expect(session.promptWithSkills).toHaveBeenCalled();
        });
        const options = delivery === 'enter'
          ? { promptId: anyPromptId }
          : { steerIfActive: true, promptId: anyPromptId };
        expect(session.promptWithSkills).toHaveBeenCalledWith(
          '/skill:review    explain this',
          [{ name: 'review', args: 'explain this' }],
          options,
        );
      }
    }
  });

  it('keeps a pending skill video when another input creates the first session', async () => {
    const home = await makeTempHome();
    vi.stubEnv('KIMI_CODE_HOME', home);
    const sourcePath = join(home, 'example.mp4');
    await writeFile(sourcePath, 'example video');
    const session = makeSession({
      listSkills: vi.fn(async () => [
        { name: 'review', description: 'Review skill', path: '/tmp/review', source: 'user' },
      ]),
    });
    const startupInput: KimiTUIStartupInput = {
      ...makeStartupInput(),
      cliOptions: { ...makeStartupInput().cliOptions, model: 'k2' },
    };
    const { driver } = await makeDriver(session, {}, startupInput);
    await (
      driver as unknown as { refreshSkillCommands(s: unknown): Promise<void> }
    ).refreshSkillCommands(session);
    const imageStore = (driver as unknown as { imageStore: ImageAttachmentStore }).imageStore;
    const attachment = imageStore.addVideo('video/mp4', sourcePath);
    let finishIngestion!: () => void;
    attachment.pending = new Promise<void>((resolve) => {
      finishIngestion = () => {
        imageStore.completeVideo(attachment, { fileId: 'file-first-session' });
        resolve();
      };
    });
    const input = `/skill:review ${attachment.placeholder}`;
    driver.state.editor.setText(input);
    driver.state.editor.handleInput('\r');
    driver.handleUserInput('create the first session');
    await vi.waitFor(() => { expect(session.prompt).toHaveBeenCalled(); });
    finishIngestion();
    await vi.waitFor(() => { expect(driver.state.queuedMessages).toHaveLength(1); });
    expect(driver.state.queuedMessages[0]?.text).toBe(input);
    driver.sessionEventHandler.handleEvent(
      { type: 'turn.ended', agentId: 'main', turnId: 1, reason: 'completed', continuation: 'none' } as Event,
      (item) => { driver.sendQueuedMessage(session, item); },
    );
    await vi.waitFor(() => { expect(session.promptWithSkills).toHaveBeenCalledOnce(); });
    expect(stripSgr(renderTranscript(driver))).not.toContain('Session changed');
  });

  it('keeps queued image parts aligned when one stashed skill attachment was removed', async () => {
    vi.stubEnv('KIMI_CODE_HOME', await makeTempHome());
    const { driver, session } = await makeDriver();
    const imageStore = (driver as unknown as { imageStore: ImageAttachmentStore }).imageStore;
    const first = imageStore.addImage(new Uint8Array([1]), 'image/png', 1, 1, 'file-first');
    const second = imageStore.addImage(new Uint8Array([2]), 'image/png', 1, 1, 'file-second');
    const input = `/skill:review ${first.placeholder} ${second.placeholder}`;
    const extraction = extractMediaAttachments(input, imageStore);
    imageStore.remove(first.id);
    driver.state.appState.streamingPhase = 'waiting';
    await (
      driver as unknown as { sendInlineSkillUserInput(t: string, skills: Array<{ skillName: string; args: string }>, e: ExtractionResult): Promise<void> }
    ).sendInlineSkillUserInput(input, [{ skillName: 'review', args: `${first.placeholder} ${second.placeholder}` }], extraction);
    driver.state.appState.streamingPhase = 'idle';
    driver.sendQueuedMessage(session, driver.state.queuedMessages.shift()!);
    await vi.waitFor(() => { expect(session.promptWithSkills).toHaveBeenCalledOnce(); });
    const [parts] = (
      session.promptWithSkills as ReturnType<typeof vi.fn<(input: unknown, skills: unknown) => Promise<void>>>
    ).mock.calls[0]!;
    expect(parts).toEqual([
      { type: 'text', text: '/skill:review ' },
      { type: 'image_url', imageUrl: { url: 'kimi-file://file-first' } },
      { type: 'image_url', imageUrl: { url: 'kimi-file://file-second' } },
    ]);
  });

  it.each([
    { action: 'new', existingSession: true },
    { action: 'switch', existingSession: true },
    { action: 'new', existingSession: false },
    { action: 'switch', existingSession: false },
  ])('does not send a pending skill video after a session change ($action, existing=$existingSession)', async ({ action, existingSession }) => {
    const listSkills = vi.fn(async () => [
      { name: 'review', description: 'Review skill', path: '/tmp/review', source: 'user' },
    ]);
    const session = makeSession({ listSkills });
    const nextSession = makeSession({ id: 'ses-next', listSkills });
    const startupInput: KimiTUIStartupInput = {
      ...makeStartupInput(),
      cliOptions: { ...makeStartupInput().cliOptions, model: 'k2' },
    };
    const { driver } = await makeDriver(session, {
      createSession: vi.fn(async () => nextSession),
    }, existingSession ? undefined : startupInput);
    await (
      driver as unknown as { refreshSkillCommands(s: unknown): Promise<void> }
    ).refreshSkillCommands(session);
    const imageStore = (driver as unknown as { imageStore: ImageAttachmentStore }).imageStore;
    const attachment = imageStore.addVideo('video/mp4', '/tmp/example.mp4');
    let finishIngestion!: () => void;
    attachment.pending = new Promise<void>((resolve) => {
      finishIngestion = () => {
        imageStore.completeVideo(attachment, { fileId: 'file-old-session' });
        resolve();
      };
    });
    driver.state.editor.setText(`/skill:review ${attachment.placeholder}`);
    driver.state.editor.handleInput('\r');
    expect(session.promptWithSkills).not.toHaveBeenCalled();
    const expectError = checkUserErrors(driver);
    expectError('Session changed while preparing media attachment; skill prompt not sent.');
    if (action === 'new') driver.handleUserInput('/new');
    else await (
      driver as unknown as { switchToSession(s: unknown, status: string): Promise<void> }
    ).switchToSession(nextSession, 'Resumed session');
    await vi.waitFor(() => {
      expect(driver.getCurrentSessionId()).toBe(nextSession.id);
    });
    driver.state.editor.setText('keep this new draft');
    finishIngestion();
    await new Promise((resolve) => setImmediate(resolve));

    expect(session.promptWithSkills).not.toHaveBeenCalled();
    expect(nextSession.promptWithSkills).not.toHaveBeenCalled();
    expect(driver.state.queuedMessages).toEqual([]);
    expect(driver.state.editor.getText()).toBe('keep this new draft');
    expect(stripSgr(renderTranscript(driver))).toContain('Session changed');
  });

  it.each(['drain', 'steer'])('uses the cached skill video argument instead of an expired queued video part (%s)', async (delivery) => {
    const home = await makeTempHome();
    vi.stubEnv('KIMI_CODE_HOME', home);
    const sourcePath = join(home, 'example.mp4');
    await writeFile(sourcePath, 'example video');
    const session = makeSession({
      listSkills: vi.fn(async () => [
        { name: 'review', description: 'Review skill', path: '/tmp/review', source: 'user' },
      ]),
    });
    const { driver } = await makeDriver(session);
    await (
      driver as unknown as { refreshSkillCommands(s: unknown): Promise<void> }
    ).refreshSkillCommands(session);
    const imageStore = (driver as unknown as { imageStore: ImageAttachmentStore }).imageStore;
    const attachment = imageStore.addVideo('video/mp4', sourcePath);
    imageStore.completeVideo(attachment, {
      fileId: 'file-expiring-video', fileExpiresAt: Date.now() + 60 * 60 * 1000,
    });
    driver.state.appState.streamingPhase = 'waiting';
    const input = `/skill:review describe ${attachment.placeholder}`;
    driver.state.editor.setText(input);
    driver.state.editor.handleInput('\r');
    expect(driver.state.queuedMessages).toHaveLength(1);
    expect(session.promptWithSkills).not.toHaveBeenCalled();
    attachment.fileExpiresAt = Date.now() - 1;
    if (delivery === 'drain') {
      driver.state.appState.streamingPhase = 'idle';
      driver.sendQueuedMessage(session, driver.state.queuedMessages.shift()!);
    } else {
      driver.state.editor.handleInput('\u0013');
    }
    await vi.waitFor(() => {
      expect(session.promptWithSkills).toHaveBeenCalledOnce();
    });
    const [parts, skills] = (
      session.promptWithSkills as ReturnType<typeof vi.fn<(input: unknown, skills: unknown) => Promise<void>>>
    ).mock.calls[0]!;
    expect(parts).not.toContainEqual({
      type: 'video_url', videoUrl: { url: 'kimi-file://file-expiring-video' },
    });
    const args = (skills as Array<{ args: string }>)[0]!.args;
    const path = args.match(/Attached video file: (.+)$/)?.[1];
    expect(path).toBeDefined();
    expect(await readFile(path!)).toEqual(Buffer.from('example video'));
    expect(driver.state.transcriptEntries).toContainEqual(expect.objectContaining({
      kind: 'user', content: input,
    }));
    emitTurn(driver, 1);
    expect(existsSync(path!)).toBe(true);
    await driver.closeSession('test');
    await vi.waitFor(() => { expect(existsSync(path!)).toBe(false); });
  });

  it.each(['image', 'video'])('preserves skill media arguments when the cache hint starts a new session (%s)', async (kind) => {
    const home = await makeTempHome();
    vi.stubEnv('KIMI_CODE_HOME', home);
    const listSkills = vi.fn(async () => [
      { name: 'review', description: 'Review skill', path: '/tmp/review', source: 'user' },
    ]);
    const session = makeSession({ listSkills });
    const nextSession = makeSession({
      id: 'ses-next', listSkills,
      promptWithSkills: vi.fn(async (_input: unknown, _skills: unknown) => {}),
    });
    const { driver } = await makeDriver(session, {
      createSession: vi.fn(async () => nextSession),
    });
    await (
      driver as unknown as { refreshSkillCommands(s: unknown): Promise<void> }
    ).refreshSkillCommands(session);
    driver.state.appState.availableModels = {
      k2: { model: 'example-model', provider: 'example-provider', maxContextSize: 100 },
    };
    driver.state.appState.availableProviders = {
      'example-provider': { type: 'kimi', oauth: { key: 'kimi-code', storage: 'file' } },
    };
    driver.state.appState.contextTokens = 150000;
    const peek = vi.spyOn(cacheHintConfig, 'peekCacheHintConfig').mockReturnValue({
      version: 1,
      config: { 'example-model': { min_tokens_to_hint: 100000, cache_duration: 600 } },
    });
    (driver as unknown as { cacheHint: { recordActivity(): void } }).cacheHint.recordActivity();
    const now = vi.spyOn(Date, 'now').mockReturnValue(Date.now() + 1200_000);
    const imageStore = (driver as unknown as { imageStore: ImageAttachmentStore }).imageStore;
    const attachment = kind === 'image'
      ? stagedImage(imageStore, 'file-cached-skill')
      : imageStore.addVideo('video/mp4', join(home, 'example.mp4'));
    if (attachment.kind === 'video') {
      await writeFile(attachment.sourcePath, 'example video');
      imageStore.completeVideo(attachment, {
        fileId: 'file-cached-skill', fileExpiresAt: Date.now() + 3600_000,
      });
    }
    const input = `/skill:review describe ${attachment.placeholder}`;
    try {
      driver.state.editor.setText(input);
      driver.state.editor.handleInput('\r');
      const dialog = driver.state.editorContainer.children[0];
      expect(dialog).toBeInstanceOf(CacheHintDialogComponent);
      now.mockRestore();
      dialog!.handleInput!('\u001B[B');
      dialog!.handleInput!('\r');
      await vi.waitFor(() => {
        expect(nextSession.promptWithSkills).toHaveBeenCalledOnce();
      });

      expect(session.promptWithSkills).not.toHaveBeenCalled();
      const [parts, skills] = (
        nextSession.promptWithSkills as ReturnType<typeof vi.fn<(input: unknown, skills: unknown) => Promise<void>>>
      ).mock.calls[0]!;
      expect(parts).toContainEqual(kind === 'image'
        ? { type: 'image_url', imageUrl: { url: 'data:image/png;base64,qrs=' } }
        : { type: 'video_url', videoUrl: { url: 'kimi-file://file-cached-skill' } });
      expect(skills).toEqual([{ name: 'review', args: expect.stringContaining(`Attached ${kind} file:`) }]);
      const args = (skills as Array<{ args: string }>)[0]!.args;
      expect(args).not.toContain(attachment.placeholder);
      const path = args.match(/Attached (?:image|video) file: (.+)$/)?.[1];
      expect(path).toBeDefined();
      expect(await readFile(path!)).toEqual(kind === 'image' ? Buffer.from([0xaa, 0xbb]) : Buffer.from('example video'));
      expect(driver.state.transcriptEntries).toContainEqual(expect.objectContaining({
        kind: 'user', content: input,
      }));
      emitTurn(driver, 1);
      expect(existsSync(path!)).toBe(true);
      await driver.closeSession('test');
      await vi.waitFor(() => { expect(existsSync(path!)).toBe(false); });
    } finally {
      now.mockRestore();
      peek.mockRestore();
    }
  });

  it.each([
    { prefix: '/skill:review', skills: [{ name: 'review', args: expect.stringContaining('Attached video file:') }] },
    { prefix: 'watch /skill:review', skills: [{ name: 'review' }] },
    { prefix: '/skill:review /skill:security', skills: [{ name: 'review' }, { name: 'security' }] },
  ])('waits for a pending video before submitting a skill prompt ($prefix)', async ({ prefix, skills }) => {
    const home = await makeTempHome();
    vi.stubEnv('KIMI_CODE_HOME', home);
    const sourcePath = join(home, 'example.mp4');
    await writeFile(sourcePath, 'example video');
    const session = makeSession({
      listSkills: vi.fn(async () => [
        { name: 'review', description: 'Review skill', path: '/tmp/review', source: 'user' },
        { name: 'security', description: 'Security skill', path: '/tmp/security', source: 'user' },
      ]),
    });
    const { driver, harness } = await makeDriver(session);
    await (
      driver as unknown as { refreshSkillCommands(s: unknown): Promise<void> }
    ).refreshSkillCommands(session);
    const imageStore = (driver as unknown as { imageStore: ImageAttachmentStore }).imageStore;
    const attachment = imageStore.addVideo('video/mp4', sourcePath);
    let finishIngestion!: () => void;
    attachment.pending = new Promise<void>((resolve) => {
      finishIngestion = () => {
        imageStore.completeVideo(attachment, { fileId: 'file-skill-video' });
        resolve();
      };
    });
    const input = `${prefix} ${attachment.placeholder}`;
    driver.state.editor.setText(input);
    driver.state.editor.handleInput('\r');

    expect(session.promptWithSkills).not.toHaveBeenCalled();
    expect(driver.state.editor.getText()).toBe('');
    expect(stripSgr(renderTranscript(driver))).not.toContain('Failed to prepare');
    finishIngestion();

    await vi.waitFor(() => {
      expect(session.promptWithSkills).toHaveBeenCalledWith(
        [
          { type: 'text', text: `${prefix} ` },
          { type: 'video_url', videoUrl: { url: 'kimi-file://file-skill-video' } },
        ],
        skills,
        { promptId: expect.any(String) },
      );
    });
    expect(driver.state.transcriptEntries).toContainEqual(expect.objectContaining({
      kind: 'user', content: input,
    }));
    emitTurn(driver, 1);
    await vi.waitFor(() => {
      expect(harness.deleteFile).toHaveBeenCalledExactlyOnceWith('file-skill-video');
    });
  });

  it.each(['', 'keep this draft'])('keeps a timed-out skill video in input history without changing the editor (%s)', async (nextDraft) => {
    const session = makeSession({
      listSkills: vi.fn(async () => [
        { name: 'review', description: 'Review skill', path: '/tmp/review', source: 'user' },
      ]),
    });
    const { driver } = await makeDriver(session);
    await (
      driver as unknown as { refreshSkillCommands(s: unknown): Promise<void> }
    ).refreshSkillCommands(session);
    driver.persistInputHistory = vi.fn(async (text) => { driver.state.editor.addToHistory(text); });
    const imageStore = (driver as unknown as { imageStore: ImageAttachmentStore }).imageStore;
    const attachment = imageStore.addVideo('video/mp4', '/tmp/example.mp4');
    let finishIngestion!: () => void;
    attachment.pending = new Promise<void>((resolve) => {
      finishIngestion = () => {
        imageStore.completeVideo(attachment, { fileId: 'file-timed-out' });
        resolve();
      };
    });
    const input = `/skill:review ${attachment.placeholder}`;
    vi.useFakeTimers();
    try {
      driver.state.editor.setText(input);
      driver.state.editor.handleInput('\r');
      driver.state.editor.setText(nextDraft);
      await vi.advanceTimersByTimeAsync(1_999);
      expect(stripSgr(renderTranscript(driver))).not.toContain('Failed to prepare');
      expect(session.promptWithSkills).not.toHaveBeenCalled();

      await vi.advanceTimersByTimeAsync(1);
      expect(stripSgr(renderTranscript(driver))).toContain('still uploading');
      expect(driver.state.editor.getText()).toBe(nextDraft);
      expect(driver.state.appState.streamingPhase).toBe('idle');
      expect(session.promptWithSkills).not.toHaveBeenCalled();
      finishIngestion();
      await vi.advanceTimersByTimeAsync(0);
      expect(session.promptWithSkills).not.toHaveBeenCalled();
      driver.state.editor.handleInput('\u0001');
      driver.state.editor.handleInput('\u001B[A');
      expect(driver.state.editor.getText()).toBe(input);
      driver.state.editor.handleInput('\u001B[B');
      expect(driver.state.editor.getText()).toBe(nextDraft);
      expect(imageStore.get(attachment.id)?.fileId).toBe('file-timed-out');
    } finally {
      finishIngestion();
      vi.useRealTimers();
    }
  });

  it('releases staged media exactly once when the prompt dispatch rejects', async () => {
    const session = makeSession({
      prompt: vi.fn(async () => {
        throw new Error('session closed');
      }),
    });
    const { driver, harness } = await makeDriver(session);
    const imageStore = (driver as unknown as { imageStore: ImageAttachmentStore }).imageStore;
    const attachment = stagedImage(imageStore, 'file-reject');

    driver.handleUserInput(attachment.placeholder);

    await vi.waitFor(() => {
      expect(driver.state.appState.streamingPhase).toBe('idle');
    });
    expect(stripSgr(renderTranscript(driver))).toContain('Failed to send: session closed');
    expect(harness.deleteFile).toHaveBeenCalledWith('file-reject');

    emitTurn(driver, 1);
    await driver.closeSession('test');
    expect(harness.deleteFile).toHaveBeenCalledTimes(1);
  });

  it.each(['finished', 'pending'])('bounds a %s background model refresh during shutdown without keeping the process alive', async (state) => {
    const { driver, harness } = await makeDriver();
    const refresh = Promise.withResolvers<void>();
    const tui = driver as unknown as { backgroundRefreshPromise: Promise<void>; stop(): Promise<void> };
    tui.backgroundRefreshPromise = refresh.promise;
    vi.spyOn(driver.state.terminal, 'drainInput').mockResolvedValue(undefined);
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    try {
      const stopped = tui.stop();
      await vi.advanceTimersByTimeAsync(state === 'finished' ? 0 : 1499);
      expect(harness.close).not.toHaveBeenCalled();
      if (state === 'finished') refresh.resolve();
      await vi.advanceTimersByTimeAsync(state === 'finished' ? 0 : 1);
      expect(harness.close).toHaveBeenCalledOnce();
      await stopped;
      expect(vi.getTimerCount()).toBe(0);
    } finally {
      refresh.resolve();
      vi.useRealTimers();
    }
  });

  it('stops transcript group timers during shutdown', async () => {
    const { driver } = await makeDriver();
    vi.useFakeTimers();
    try {
      driver.state.transcriptContainer.setPresentationOptions({
        fullscreen: true,
        toolCallDensity: 'compact',
        thinking: 'grouped',
      });
      driver.state.transcriptContainer.addChild(new ToolCallComponent(
        { id: 'shutdown-live', name: 'Read', args: { path: '/work/a.ts' } },
        undefined,
        driver.state.ui,
        '/work',
      ));
      const timeline = new TurnTimeline();
      driver.state.transcriptContainer.setTimeline(timeline);
      timeline.turnStarted();
      const callId = 'shutdown-live';
      if (isToolCallId(callId)) timeline.callStarted(callId, 'Read');
      renderTranscript(driver);

      const stopped = (driver as unknown as { stop(): Promise<void> }).stop();
      await vi.advanceTimersByTimeAsync(1_500);
      await stopped;
      vi.mocked(driver.state.ui.requestRender).mockClear();
      vi.advanceTimersByTime(200);

      expect(driver.state.ui.requestRender).not.toHaveBeenCalled();
    } finally {
      vi.useRealTimers();
      driver.state.transcriptContainer.clear();
    }
  });

  it('force-exits instead of waiting for shutdown hooks when Ctrl+C is pressed during stop', async () => {
    const { driver } = await makeDriver();
    const stopUiForExit = vi
      .spyOn(driver as unknown as { stopUiForExit(): void }, 'stopUiForExit')
      .mockImplementation(() => {});
    const onExit = vi.fn(async () => {});
    (driver as unknown as { onExit?: (exitCode?: number) => Promise<void> }).onExit = onExit;
    let captured: ((data: string) => { consume?: boolean } | undefined) | undefined;
    vi.spyOn(driver.state.ui, 'addInputListener').mockImplementation(((listener: unknown) => {
      captured = listener as (data: string) => { consume?: boolean } | undefined;
      return () => {};
    }) as never);
    vi.spyOn(driver, 'closeSession').mockReturnValue(new Promise<void>(() => {}));

    const stopped = (driver as unknown as { stop(): Promise<void> }).stop();
    stopped.catch(() => {});

    expect(captured).toBeDefined();
    expect(captured?.('\u0003')).toEqual({ consume: true });
    expect(captured?.('a')).toBeUndefined();
    expect(stopUiForExit).toHaveBeenCalledOnce();
    expect(onExit).toHaveBeenCalledWith(130);
  });

  it('keeps goal-steered staging media past the running goal turn until its own turn ends', async () => {
    const { driver, session, harness } = await makeDriver();
    const imageStore = (driver as unknown as { imageStore: ImageAttachmentStore }).imageStore;
    const attachment = stagedImage(imageStore, 'file-goal');
    driver.state.appState.goal = makeActiveGoalSnapshot();
    driver.state.appState.streamingPhase = 'waiting';
    driver.streamingUI.setTurnId('7');

    driver.sendQueuedMessage(session, {
      text: attachment.placeholder,
      agentId: 'main',
      parts: [{ type: 'image_url', imageUrl: { url: 'data:image/png;base64,qrs=' } }],
      imageAttachmentIds: [attachment.id],
    });

    expect(session.steer).toHaveBeenCalledOnce();
    driver.sessionEventHandler.handleEvent(
      { type: 'turn.ended', agentId: 'main', turnId: 7, reason: 'completed', continuation: 'none' } as Event,
      () => {},
    );
    await settleStaging(driver);
    expect(harness.deleteFile).not.toHaveBeenCalled();

    emitTurn(driver, 8, undefined, steeredPromptId(session));
    await vi.waitFor(() => {
      expect(harness.deleteFile).toHaveBeenCalledWith('file-goal');
    });
    expect(attachment.fileId).toBeUndefined();
  });

  it('releases every queued use of shared media when the queue is discarded', async () => {
    vi.stubEnv('KIMI_CODE_HOME', await makeTempHome());
    const { driver, harness } = await makeDriver();
    const imageStore = (driver as unknown as { imageStore: ImageAttachmentStore }).imageStore;
    const attachment = stagedImage(imageStore, 'file-queued');
    driver.state.appState.streamingPhase = 'waiting';

    driver.handleUserInput(`first ${attachment.placeholder}`);
    driver.handleUserInput(`second ${attachment.placeholder}`);
    expect(driver.state.queuedMessages).toHaveLength(2);

    driver.clearQueuedMessages();

    await vi.waitFor(() => {
      expect(harness.deleteFile).toHaveBeenCalledWith('file-queued');
    });
    expect(harness.deleteFile).toHaveBeenCalledTimes(1);
    expect(attachment.fileId).toBeUndefined();
  });

  it('does not delete shared daemon media while another turn still uses it', async () => {
    const session = makeSession();
    const { driver, harness } = await makeDriver(session);
    driver.state.appState.model = 'k2';
    const imageStore = (driver as unknown as { imageStore: ImageAttachmentStore }).imageStore;
    const attachment = stagedImage(imageStore, 'file-shared-turn');

    driver.handleUserInput(`first ${attachment.placeholder}`);
    driver.sessionEventHandler.handleEvent(
      { type: 'turn.started', agentId: 'main', turnId: 1, origin: { kind: 'user' } } as Event,
      () => {},
    );
    driver.state.appState.streamingPhase = 'waiting';
    driver.handleUserInput(`second ${attachment.placeholder}`);
    driver.clearQueuedMessages();

    await Promise.resolve();
    expect(harness.deleteFile).not.toHaveBeenCalled();

    driver.sessionEventHandler.handleEvent(
      { type: 'turn.ended', agentId: 'main', turnId: 1, reason: 'completed', continuation: 'none' } as Event,
      () => {},
    );
    await vi.waitFor(() => {
      expect(harness.deleteFile).toHaveBeenCalledWith('file-shared-turn');
    });
  });

  it('steers a skill draft with its original text and arguments', async () => {
    const session = makeSession({
      listSkills: vi.fn(async () => [
        { name: 'review', description: 'Review skill', path: '/tmp/review', source: 'user' },
      ]),
    });
    const { driver } = await makeDriver(session);
    await (
      driver as unknown as { refreshSkillCommands(s: unknown): Promise<void> }
    ).refreshSkillCommands(session);
    driver.state.appState.streamingPhase = 'waiting';
    driver.state.editor.setText('/skill:review src/app.ts');

    driver.state.editor.onCtrlS?.();

    await vi.waitFor(() => {
      expect(session.promptWithSkills).toHaveBeenCalledWith(
        '/skill:review src/app.ts',
        [{ name: 'review', args: 'src/app.ts' }],
        { steerIfActive: true, promptId: expect.any(String) },
      );
      expect(driver.state.queuedMessages).toEqual([]);
    });
    expect(session.activateSkill).not.toHaveBeenCalled();
    expect(session.steer).not.toHaveBeenCalled();
    expect(driver.state.editor.getText()).toBe('');
    expect(driver.state.queuedMessages).toEqual([]);
  });

  it('records selected variant metadata on steered transcript entries', async () => {
    const path = '/work/B/review/SKILL.md';
    const session = makeSession({
      listSkills: vi.fn(async () => [
        { name: 'review', description: 'Review skill', path: '/work/A/review/SKILL.md', source: 'project', workspaceDir: '/work/A' },
        { name: 'review', description: 'Review skill', path, source: 'project', workspaceDir: '/work/B' },
      ]),
    });
    const { driver } = await makeDriver(session);
    await (
      driver as unknown as { refreshSkillCommands(s: unknown): Promise<void> }
    ).refreshSkillCommands(session);
    driver.state.appState.streamingPhase = 'waiting';
    driver.restoreInputText('/skill:review', [{ skillName: 'review', path }]);

    driver.state.editor.onCtrlS?.();

    await vi.waitFor(() => {
      expect(session.promptWithSkills).toHaveBeenCalledWith('/skill:review', [
        expect.objectContaining({ name: 'review', path }),
      ], { steerIfActive: true, promptId: expect.any(String) });
    });
    const entry = driver.state.transcriptEntries.find((item) => item.kind === 'user' && item.content === '/skill:review');
    expect(entry?.inlineSkillActivations).toEqual([
      expect.objectContaining({ skillName: 'review', path }),
    ]);
  });

  it.each(['/skill:review', 'check /skill:review'])(
    'retries a failed skill video from input history (%s)',
    async (prefix) => {
      const home = await makeTempHome();
      vi.stubEnv('KIMI_CODE_HOME', home);
      const sourcePath = join(home, 'example.mp4');
      await writeFile(sourcePath, 'example video');
      const promptWithSkills = vi.fn(async (_input: unknown) => {})
        .mockRejectedValueOnce(new Error('Skill dispatch failed'))
        .mockResolvedValue(undefined);
      const session = makeSession({
        promptWithSkills,
        listSkills: vi.fn(async () => [
          { name: 'review', description: 'Review skill', path: '/tmp/review', source: 'user' },
        ]),
      });
      const { driver, harness } = await makeDriver(session);
      await (
        driver as unknown as { refreshSkillCommands(session: unknown): Promise<void> }
      ).refreshSkillCommands(session);
      const imageStore = (driver as unknown as { imageStore: ImageAttachmentStore }).imageStore;
      const attachment = imageStore.addVideo('video/mp4', sourcePath);
      imageStore.completeVideo(attachment, { fileId: 'file-retry-video' });
      const input = `${prefix} ${attachment.placeholder}`;
      driver.persistInputHistory = vi.fn(async (text) => { driver.state.editor.addToHistory(text); });
      driver.state.editor.setText(input);
      driver.state.editor.handleInput('\r');
      await vi.waitFor(() => {
        expect(session.promptWithSkills).toHaveBeenCalledOnce();
        expect(driver.state.appState.streamingPhase).toBe('idle');
      });
      expect(attachment.fileId).toBe('file-retry-video');
      expect(harness.deleteFile).not.toHaveBeenCalled();
      expect(driver.state.queuedMessages).toEqual([]);
      driver.state.editor.handleInput('\u001B[A');
      expect(driver.state.editor.getText()).toBe(input);
      driver.state.editor.handleInput('\r');
      await vi.waitFor(() => { expect(session.promptWithSkills).toHaveBeenCalledTimes(2); });
      expect(promptWithSkills.mock.calls[1]?.[0]).toContainEqual({
        type: 'video_url', videoUrl: { url: 'kimi-file://file-retry-video' },
      });
      emitTurn(driver, 1);
      await vi.waitFor(() => {
        expect(harness.deleteFile).toHaveBeenCalledExactlyOnceWith('file-retry-video');
      });
      expect(attachment.fileId).toBeUndefined();
    },
  );

  it('recalls a skill preparation failure from input history', async () => {
    const session = makeSession({
      listSkills: vi.fn(async () => [
        { name: 'review', description: 'Review skill', path: '/tmp/review', source: 'user' },
      ]),
    });
    const { driver, harness } = await makeDriver(session);
    await (
      driver as unknown as { refreshSkillCommands(s: unknown): Promise<void> }
    ).refreshSkillCommands(session);
    const imageStore = (driver as unknown as { imageStore: ImageAttachmentStore }).imageStore;
    const attachment = imageStore.addVideo('video/mp4', '/tmp/clip.mp4');
    const text = `watch /skill:review ${attachment.placeholder}`;
    driver.persistInputHistory = vi.fn(async (input) => { driver.state.editor.addToHistory(input); });
    driver.state.editor.setText(text);
    driver.state.editor.handleInput('\r');

    expect(session.promptWithSkills).not.toHaveBeenCalled();
    expect(driver.state.editor.getText()).toBe('');
    expect(driver.state.queuedMessages).toEqual([]);
    imageStore.completeVideo(attachment, { fileId: 'file-retried-skill' });
    driver.state.editor.handleInput('\u001B[A');
    expect(driver.state.editor.getText()).toBe(text);
    driver.state.editor.handleInput('\r');
    await vi.waitFor(() => {
      expect(session.promptWithSkills).toHaveBeenCalledWith([
        { type: 'text', text: 'watch /skill:review ' },
        { type: 'video_url', videoUrl: { url: 'kimi-file://file-retried-skill' } },
      ], [{ name: 'review' }], { promptId: expect.any(String) });
    });
    emitTurn(driver, 1);
    await vi.waitFor(() => { expect(harness.deleteFile).toHaveBeenCalledWith('file-retried-skill'); });
  });

  it.each(['/skill:review file.ts', 'check /skill:review file.ts'])(
    'retries a failed skill from input history without requeuing (%s)',
    async (input) => {
      const session = makeSession({
        promptWithSkills: vi.fn().mockRejectedValueOnce(new Error('Skill unavailable')).mockResolvedValue(undefined),
        listSkills: vi.fn(async () => [
          { name: 'review', description: 'Review skill', path: '/tmp/review', source: 'user' },
          { name: 'security', description: 'Security skill', path: '/tmp/security', source: 'user' },
        ]),
      });
      const { driver } = await makeDriver(session);
      await (
        driver as unknown as { refreshSkillCommands(s: unknown): Promise<void> }
      ).refreshSkillCommands(session);
      driver.persistInputHistory = vi.fn(async (text) => { driver.state.editor.addToHistory(text); });
      driver.state.editor.setText(input);
      driver.state.editor.handleInput('\r');
      await vi.waitFor(() => {
        expect(driver.state.appState.streamingPhase).toBe('idle');
        expect(stripSgr(renderTranscript(driver))).toContain('Skill unavailable');
      });
      expect(driver.state.queuedMessages).toEqual([]);
      expect(driver.state.editor.getText()).toBe('');
      expect(driver.state.transcriptEntries).toContainEqual(expect.objectContaining({
        kind: 'user', content: input, skillNames: ['review'],
      }));
      driver.state.editor.handleInput('\u001B[A');
      expect(driver.state.editor.getText()).toBe(input);
      const edited = input.replace('/skill:review', '/skill:security');
      driver.state.editor.setText(edited);
      driver.state.editor.handleInput('\r');
      const skills = input.startsWith('/skill:')
        ? [{ name: 'security', args: 'file.ts' }]
        : [{ name: 'security' }];
      expect(session.promptWithSkills).toHaveBeenLastCalledWith(edited, skills, { promptId: expect.any(String) });
      expect(driver.state.queuedMessages).toEqual([]);
    },
  );

  it.each(['enter', 'queued'])('ignores a skill rejection after switching sessions (%s)', async (delivery) => {
    let rejectSkill!: (error: unknown) => void;
    const held = new Promise<void>((_resolve, reject) => { rejectSkill = reject; });
    const session = makeSession({
      promptWithSkills: vi.fn(() => held),
      listSkills: vi.fn(async () => [
        { name: 'review', description: 'Review skill', path: '/tmp/review', source: 'user' },
      ]),
    });
    const { driver } = await makeDriver(session);
    await (
      driver as unknown as { refreshSkillCommands(s: unknown): Promise<void> }
    ).refreshSkillCommands(session);
    if (delivery === 'queued') {
      driver.state.appState.streamingPhase = 'waiting';
      driver.streamingUI.setTurnId('1');
    }
    driver.state.editor.setText('/skill:review OLD_CHANGE');
    driver.state.editor.handleInput('\r');
    if (delivery === 'queued') {
      driver.sessionEventHandler.handleEvent(
        { type: 'turn.ended', agentId: 'main', turnId: 1, reason: 'completed', continuation: 'none' } as Event,
        (item) => { driver.sendQueuedMessage(session, item); },
      );
    }
    await vi.waitFor(() => { expect(session.promptWithSkills).toHaveBeenCalledOnce(); });
    const nextSession = makeSession({ id: 'ses-next' });
    await driver.setSession(nextSession);
    driver.state.appState.streamingPhase = 'idle';
    driver.state.editor.setText('NEXT_CHANGE');
    driver.state.editor.handleInput('\r');
    expect(nextSession.prompt).toHaveBeenCalledOnce();
    rejectSkill(new Error('Old skill request cancelled'));
    await new Promise((resolve) => setImmediate(resolve));
    expect(driver.state.appState.streamingPhase).toBe('waiting');
    expect(driver.state.queuedMessages).toEqual([]);
    expect(stripSgr(renderTranscript(driver))).not.toContain('Old skill request cancelled');
  });

  it('withdraws a hook-blocked prompt from the transcript and goes idle when its turn ends blocked', async () => {
    const { driver, session } = await makeDriver();
    const statusWrites = vi.spyOn(driver.state.terminal, 'setProgramStatus').mockImplementation(() => {});
    const rootStatus = () => statusWrites.mock.calls
      .findLast(([status]) => status.id === undefined)?.[0];

    driver.handleUserInput('BLOCKED_PROMPT_TEXT');
    await vi.waitFor(() => { expect(session.prompt).toHaveBeenCalledOnce(); });
    const promptId = (session.prompt.mock.calls[0] as unknown as [unknown, { promptId: string }])[1].promptId;
    expect(stripSgr(renderTranscript(driver))).toContain('BLOCKED_PROMPT_TEXT');

    const handle = (event: Event) => driver.sessionEventHandler.handleEvent(event, () => {});
    handle({ type: 'turn.started', agentId: 'main', sessionId: 'ses-1', turnId: 3, promptId, origin: { kind: 'user' } } as Event);
    handle({
      type: 'turn.ended',
      agentId: 'main',
      sessionId: 'ses-1',
      turnId: 3,
      reason: 'blocked',
      error: { code: 'prompt.blocked', message: 'Policy gate: keep the logs.', name: 'Error2', retryable: false },
      interruptReason: 'blocked',
      continuation: 'none',
      promptIds: [promptId],
    } as Event);
    handle({
      type: 'prompt.completed',
      agentId: 'main',
      sessionId: 'ses-1',
      promptId,
      finishedAt: '2026-01-01T00:00:00.000Z',
      reason: 'blocked',
    } as Event);

    expect(driver.state.appState.streamingPhase).toBe('idle');
    expect(driver.state.transcriptEntries.some((entry) => entry.kind === 'user')).toBe(false);
    const transcript = stripSgr(renderTranscript(driver));
    expect(transcript).not.toContain('BLOCKED_PROMPT_TEXT');
    expect(transcript.match(/Turn stopped: prompt hook blocked the request\./g)).toHaveLength(1);
    expect(rootStatus()).toMatchObject({ state: 'error', message: 'Policy gate: keep the logs.' });
  });

  it('withdraws a prompt whose hook gate failed, shows the hook error, and goes idle when its turn ends failed', async () => {
    const { driver, session } = await makeDriver();
    const statusWrites = vi.spyOn(driver.state.terminal, 'setProgramStatus').mockImplementation(() => {});
    const rootStatus = () => statusWrites.mock.calls
      .findLast(([status]) => status.id === undefined)?.[0];

    driver.handleUserInput('GATE_FAILED_PROMPT_TEXT');
    await vi.waitFor(() => { expect(session.prompt).toHaveBeenCalledOnce(); });
    const promptId = (session.prompt.mock.calls[0] as unknown as [unknown, { promptId: string }])[1].promptId;

    const handle = (event: Event) => driver.sessionEventHandler.handleEvent(event, () => {});
    handle({ type: 'turn.started', agentId: 'main', sessionId: 'ses-1', turnId: 5, promptId, origin: { kind: 'user' } } as Event);
    handle({
      type: 'turn.ended',
      agentId: 'main',
      sessionId: 'ses-1',
      turnId: 5,
      reason: 'failed',
      error: { code: 'internal', message: 'Prompt hook failed: gate exploded', name: 'Error2', retryable: false },
      interruptReason: 'error',
      continuation: 'none',
      promptIds: [promptId],
    } as Event);

    expect(driver.state.appState.streamingPhase).toBe('idle');
    expect(driver.state.transcriptEntries.some((entry) => entry.kind === 'user')).toBe(false);
    const transcript = stripSgr(renderTranscript(driver));
    expect(transcript).not.toContain('GATE_FAILED_PROMPT_TEXT');
    expect(transcript.match(/Prompt hook failed: gate exploded/g)).toHaveLength(1);
    expect(rootStatus()).toMatchObject({ state: 'error', message: 'Prompt hook failed: gate exploded' });
  });

  it('closes a blocked notification turn without a stop notice or touching the transcript', async () => {
    const { driver } = await makeDriver();
    driver.handleUserInput('REAL_PROMPT_TEXT');
    const handle = (event: Event) => driver.sessionEventHandler.handleEvent(event, () => {});
    handle({ type: 'turn.started', agentId: 'main', sessionId: 'ses-1', turnId: 4, origin: { kind: 'system_trigger', name: 'notification' } } as Event);
    handle({
      type: 'turn.ended',
      agentId: 'main',
      sessionId: 'ses-1',
      turnId: 4,
      reason: 'blocked',
      error: { code: 'prompt.blocked', message: 'Policy gate: keep the logs.', name: 'Error2', retryable: false },
      interruptReason: 'blocked',
      continuation: 'none',
      promptIds: [],
    } as Event);

    expect(driver.state.appState.streamingPhase).toBe('idle');
    const transcript = stripSgr(renderTranscript(driver));
    expect(transcript).toContain('REAL_PROMPT_TEXT');
    expect(transcript).not.toContain('Turn stopped: prompt hook blocked the request.');
  });

  it('keeps a goal continuation active while a queued skill rejection settles', async () => {
    let rejectSkill!: (error: unknown) => void;
    const held = new Promise<void>((_resolve, reject) => { rejectSkill = reject; });
    const session = makeSession({
      promptWithSkills: vi.fn(() => held),
      listSkills: vi.fn(async () => [
        { name: 'review', description: 'Review skill', path: '/tmp/review', source: 'user' },
      ]),
    });
    const { driver } = await makeDriver(session);
    await (
      driver as unknown as { refreshSkillCommands(s: unknown): Promise<void> }
    ).refreshSkillCommands(session);
    driver.state.editor.setText('/skill:review CHANGE');
    driver.state.editor.handleInput('\r');
    await vi.waitFor(() => { expect(session.promptWithSkills).toHaveBeenCalledOnce(); });
    driver.sessionEventHandler.handleEvent(
      { type: 'turn.started', agentId: 'main', turnId: 1, origin: { kind: 'system_trigger', name: 'goal_continuation' } } as Event,
      () => {},
    );
    rejectSkill(new Error('Prompt blocked by UserPromptSubmit hook'));
    await new Promise((resolve) => setImmediate(resolve));
    expect(driver.state.appState.streamingPhase).toBe('waiting');
    expect(driver.streamingUI.getTurnContext().turnId).toBe('1');
    expect(stripSgr(renderTranscript(driver))).toContain('Prompt blocked by UserPromptSubmit hook');
  });

  it('keeps a skill eligible for automatic dispatch when compaction defers Ctrl-S', async () => {
    const session = makeSession({
      listSkills: vi.fn(async () => [
        { name: 'review', description: 'Review skill', path: '/tmp/review', source: 'user' },
      ]),
    });
    const { driver } = await makeDriver(session);
    await (
      driver as unknown as { refreshSkillCommands(s: unknown): Promise<void> }
    ).refreshSkillCommands(session);
    driver.state.appState.streamingPhase = 'waiting';
    driver.streamingUI.setTurnId('1');
    driver.handleUserInput('first');
    driver.handleUserInput('/skill:review delayed');
    vi.mocked(session.steer).mockImplementation(async () => {
      driver.state.appState.isCompacting = true;
    });
    driver.state.editor.onCtrlS?.();
    await new Promise((resolve) => setImmediate(resolve));
    expect(session.steer).toHaveBeenCalledOnce();
    expect(session.promptWithSkills).not.toHaveBeenCalled();
    driver.state.appState.isCompacting = false;
    driver.sessionEventHandler.handleEvent(
      { type: 'turn.ended', agentId: 'main', turnId: 1, reason: 'completed', continuation: 'none' } as Event,
      (item) => { driver.sendQueuedMessage(session, item); },
    );
    await vi.waitFor(() => { expect(session.promptWithSkills).toHaveBeenCalledOnce(); });
    expect(driver.state.queuedMessages).toEqual([]);
  });

  it('keeps the ordinary queued tail eligible after a skill failure', async () => {
    let rejectSkill!: (error: unknown) => void;
    const held = new Promise<void>((_resolve, reject) => { rejectSkill = reject; });
    const promptWithSkills = vi.fn(() => held);
    const session = makeSession({
      promptWithSkills,
      listSkills: vi.fn(async () => [
        { name: 'review', description: 'Review skill', path: '/tmp/review', source: 'user' },
      ]),
    });
    const { driver } = await makeDriver(session);
    await (
      driver as unknown as { refreshSkillCommands(s: unknown): Promise<void> }
    ).refreshSkillCommands(session);
    driver.state.appState.streamingPhase = 'waiting';
    driver.streamingUI.setTurnId('1');
    driver.handleUserInput('/skill:review FIRST');
    driver.handleUserInput('QUEUED_TAIL');
    driver.sessionEventHandler.handleEvent(
      { type: 'turn.ended', agentId: 'main', turnId: 1, reason: 'completed', continuation: 'none' } as Event,
      (item) => { driver.sendQueuedMessage(session, item); },
    );
    await vi.waitFor(() => { expect(promptWithSkills).toHaveBeenCalledOnce(); });
    driver.handleUserInput('OUTSIDE');
    rejectSkill(new Error('Skill unavailable'));
    await vi.waitFor(() => { expect(driver.state.appState.streamingPhase).toBe('idle'); });
    driver.state.editor.setText('NEXT');
    driver.state.editor.handleInput('\r');
    driver.sessionEventHandler.handleEvent(
      { type: 'turn.ended', agentId: 'main', turnId: 2, reason: 'completed', continuation: 'none' } as Event,
      (item) => { driver.sendQueuedMessage(session, item); },
    );
    await vi.waitFor(() => { expect(session.prompt).toHaveBeenCalledTimes(2); });
    expect(session.prompt).toHaveBeenLastCalledWith('QUEUED_TAIL', { promptId: expect.any(String) });
    expect(driver.state.queuedMessages.map((item) => item.text)).toEqual(['OUTSIDE']);
    expect(promptWithSkills).toHaveBeenCalledOnce();
  });

  it('keeps queued bash dispatch unchanged after a skill rejection', async () => {
    let rejectSkill!: (error: unknown) => void;
    const held = new Promise<void>((_resolve, reject) => { rejectSkill = reject; });
    const promptWithSkills = vi.fn(() => held);
    const runShellCommand = vi.fn(async () => ({ stdout: '', stderr: '', isError: false }));
    const session = makeSession({
      promptWithSkills,
      runShellCommand,
      listSkills: vi.fn(async () => [
        { name: 'review', description: 'Review skill', path: '/tmp/review', source: 'user' },
      ]),
    });
    const { driver } = await makeDriver(session);
    await (
      driver as unknown as { refreshSkillCommands(s: unknown): Promise<void> }
    ).refreshSkillCommands(session);
    driver.state.appState.streamingPhase = 'waiting';
    driver.streamingUI.setTurnId('1');
    driver.handleUserInput('/skill:review FIRST');
    driver.state.appState.inputMode = 'bash';
    driver.state.editor.inputMode = 'bash';
    driver.handleUserInput('echo BASH_TAIL');
    driver.state.appState.inputMode = 'prompt';
    driver.state.editor.inputMode = 'prompt';
    driver.sessionEventHandler.handleEvent(
      { type: 'turn.ended', agentId: 'main', turnId: 1, reason: 'completed', continuation: 'none' } as Event,
      (item) => { driver.sendQueuedMessage(session, item); },
    );
    await vi.waitFor(() => { expect(promptWithSkills).toHaveBeenCalledOnce(); });
    rejectSkill(new Error('Skill unavailable'));
    await vi.waitFor(() => { expect(driver.state.appState.streamingPhase).toBe('idle'); });
    driver.state.editor.setText('NEXT');
    driver.state.editor.handleInput('\r');
    driver.sessionEventHandler.handleEvent(
      { type: 'turn.ended', agentId: 'main', turnId: 2, reason: 'completed', continuation: 'none' } as Event,
      (item) => { driver.sendQueuedMessage(session, item); },
    );
    await vi.waitFor(() => { expect(runShellCommand).toHaveBeenCalledOnce(); });
    expect(runShellCommand).toHaveBeenCalledWith('echo BASH_TAIL', expect.objectContaining({ commandId: expect.any(String) }));
    expect(session.prompt).toHaveBeenCalledOnce();
    expect(promptWithSkills).toHaveBeenCalledOnce();
    expect(driver.state.queuedMessages.map((item) => item.text)).toEqual([]);
  });

  it('keeps dispatched skill media alive when the remaining queue is discarded', async () => {
    let release!: () => void;
    const held = new Promise<void>((resolve) => { release = resolve; });
    const session = makeSession({
      promptWithSkills: vi.fn(() => held),
      listSkills: vi.fn(async () => [
        { name: 'review', description: 'Review skill', path: '/tmp/review', source: 'user' },
      ]),
    });
    const { driver, harness } = await makeDriver(session);
    await (
      driver as unknown as { refreshSkillCommands(s: unknown): Promise<void> }
    ).refreshSkillCommands(session);
    const imageStore = (driver as unknown as { imageStore: ImageAttachmentStore }).imageStore;
    const attachment = imageStore.addImage(new Uint8Array([0xaa]), 'image/png', 1, 1);
    attachment.fileId = 'file-dispatched-skill';
    attachment.fileExpiresAt = Date.now() + 60 * 60 * 1000;
    driver.state.appState.streamingPhase = 'waiting';
    driver.streamingUI.setTurnId('1');
    driver.handleUserInput(`check /skill:review ${attachment.placeholder}`);
    driver.handleUserInput('discard this later note');
    driver.state.editor.onCtrlS?.();
    expect(session.promptWithSkills).toHaveBeenCalledTimes(1);

    (driver as unknown as { clearQueuedMessages(): void }).clearQueuedMessages();

    expect(harness.deleteFile).not.toHaveBeenCalled();
    release();
    await vi.waitFor(() => { expect(driver.state.queuedMessages).toEqual([]); });
    await new Promise((resolve) => setImmediate(resolve));
    expect(session.steer).not.toHaveBeenCalled();
    expect(harness.deleteFile).not.toHaveBeenCalled();
    emitTurn(driver, 1);
    await vi.waitFor(() => { expect(harness.deleteFile).toHaveBeenCalledWith('file-dispatched-skill'); });
    expect(harness.deleteFile).toHaveBeenCalledTimes(1);
  });

  it('keeps a skill steer media lease unclaimed by the previous turn until the consuming turn handoff', async () => {
    vi.stubEnv('KIMI_CODE_HOME', await makeTempHome());
    const session = makeSession({
      listSkills: vi.fn(async () => [
        { name: 'review', description: 'Review skill', path: '/tmp/review', source: 'user' },
      ]),
    });
    const { driver, harness } = await makeDriver(session);
    await (
      driver as unknown as { refreshSkillCommands(s: unknown): Promise<void> }
    ).refreshSkillCommands(session);
    const imageStore = (driver as unknown as { imageStore: ImageAttachmentStore }).imageStore;
    const attachment = stagedImage(imageStore, 'file-goal-skill');
    driver.state.appState.streamingPhase = 'waiting';
    driver.streamingUI.setTurnId('1');
    driver.state.editor.setText(`check /skill:review ${attachment.placeholder}`);

    driver.state.editor.onCtrlS?.();

    await vi.waitFor(() => { expect(session.promptWithSkills).toHaveBeenCalledOnce(); });
    driver.sessionEventHandler.handleEvent(
      { type: 'turn.ended', agentId: 'main', turnId: 1, reason: 'completed', continuation: 'none' } as Event,
      (item) => { driver.sendQueuedMessage(session, item); },
    );
    await new Promise((resolve) => setImmediate(resolve));
    expect(harness.deleteFile).not.toHaveBeenCalled();

    emitTurn(driver, 2);
    await vi.waitFor(() => {
      expect(harness.deleteFile).toHaveBeenCalledExactlyOnceWith('file-goal-skill');
    });
  });

  it('restores idle when skill preparation fails after the previous turn ends during Ctrl-S delivery', async () => {
    const session = makeSession({
      listSkills: vi.fn(async () => [
        { name: 'review', description: 'Review skill', path: '/tmp/review', source: 'user' },
      ]),
    });
    const { driver } = await makeDriver(session);
    await (
      driver as unknown as { refreshSkillCommands(s: unknown): Promise<void> }
    ).refreshSkillCommands(session);
    const imageStore = (driver as unknown as { imageStore: ImageAttachmentStore }).imageStore;
    const missing = imageStore.addVideo('video/quicktime', '/tmp/kimi-missing-source.mov');
    imageStore.completeVideo(missing, { fileId: 'file-ended-turn-skill' });
    const text = `/skill:review look ${missing.placeholder}`;
    driver.state.appState.streamingPhase = 'waiting';
    driver.streamingUI.setTurnId('1');
    driver.handleUserInput('accepted prefix');
    driver.handleUserInput(text);
    driver.handleUserInput('later');
    let endedTurnId = 0;
    vi.mocked(session.steer).mockImplementation(async () => {
      driver.sessionEventHandler.handleEvent(
        { type: 'turn.ended', agentId: 'main', turnId: ++endedTurnId, reason: 'completed', continuation: 'none' } as Event,
        () => {},
      );
    });

    driver.state.editor.onCtrlS?.();

    await vi.waitFor(() => {
      expect(stripSgr(renderTranscript(driver))).toContain('Failed to prepare media attachment');
    });
    expect(driver.state.appState.streamingPhase).toBe('idle');
    expect(driver.state.livePane.mode).toBe('idle');
    expect(driver.state.queuedMessages).toEqual([]);
    expect(session.steer).toHaveBeenCalledTimes(2);
    expect(session.steer).toHaveBeenLastCalledWith('later', { promptId: expect.any(String) });
    expect(session.promptWithSkills).not.toHaveBeenCalled();
    expect(session.prompt).not.toHaveBeenCalled();
  });

  it.each(['/skill:review keep-me', 'check /skill:review keep-me'])('keeps submitted skill input after Ctrl-S rejection (%s)', async (input) => {
    const session = makeSession({
      promptWithSkills: vi.fn(async () => { throw new Error('Skill unavailable'); }),
      listSkills: vi.fn(async () => [
        { name: 'review', description: 'Review skill', path: '/tmp/review', source: 'user' },
      ]),
    });
    const { driver } = await makeDriver(session);
    await (
      driver as unknown as { refreshSkillCommands(s: unknown): Promise<void> }
    ).refreshSkillCommands(session);
    driver.state.appState.streamingPhase = 'waiting';
    driver.streamingUI.setTurnId('1');
    driver.handleUserInput('accepted prefix');
    driver.handleUserInput(input);
    driver.handleUserInput('later');
    let endedTurnId = 0;
    vi.mocked(session.steer).mockImplementation(async () => {
      driver.sessionEventHandler.handleEvent(
        { type: 'turn.ended', agentId: 'main', turnId: ++endedTurnId, reason: 'completed', continuation: 'none' } as Event,
        () => {},
      );
    });

    driver.state.editor.onCtrlS?.();

    await vi.waitFor(() => {
      expect(stripSgr(renderTranscript(driver))).toContain('Skill unavailable');
    });
    expect(driver.state.appState.streamingPhase).toBe('idle');
    expect(driver.state.livePane.mode).toBe('idle');
    expect(driver.state.queuedMessages).toEqual([]);
    expect(driver.state.transcriptEntries).toContainEqual(expect.objectContaining({
      kind: 'user', content: input, skillNames: ['review'],
    }));
    expect(driver.state.transcriptEntries).toContainEqual(expect.objectContaining({
      kind: 'user', content: 'later',
    }));
    expect(session.steer).toHaveBeenCalledTimes(2);
    expect(session.steer).toHaveBeenLastCalledWith('later', { promptId: expect.any(String) });
    expect(session.promptWithSkills).toHaveBeenCalledOnce();
    expect(session.promptWithSkills).toHaveBeenCalledWith(expect.anything(), expect.anything(), {
      steerIfActive: true,
      promptId: expect.any(String),
    });
    expect(session.prompt).not.toHaveBeenCalled();
  });

  it('keeps submitted ordinary Ctrl-S input when the request fails', async () => {
    const session = makeSession({
      steer: vi.fn(async () => { throw new Error('Input unavailable'); }),
    });
    const { driver } = await makeDriver(session);
    driver.state.appState.streamingPhase = 'waiting';
    driver.streamingUI.setTurnId('1');
    driver.state.editor.setText('keep this input');

    driver.state.editor.onCtrlS?.();

    await vi.waitFor(() => {
      expect(stripSgr(renderTranscript(driver))).toContain('Input unavailable');
    });
    expect(session.steer).toHaveBeenCalledWith('keep this input', { promptId: expect.any(String) });
    expect(driver.state.queuedMessages).toEqual([]);
    expect(driver.state.transcriptEntries).toContainEqual(expect.objectContaining({
      kind: 'user', content: 'keep this input',
    }));
  });

  it('fades a Ctrl-S steer until turn.steer, then restores the text', async () => {
    const previousLevel = chalk.level;
    chalk.level = 3;
    try {
      let resolveSteer!: () => void;
      const session = makeSession({
        steer: vi.fn(() => new Promise<void>((resolve) => {
          resolveSteer = resolve;
        })),
      });
      const { driver } = await makeDriver(session);
      driver.state.appState.streamingPhase = 'waiting';
      driver.streamingUI.setTurnId('1');
      driver.state.editor.setText('keep this input');

      driver.state.editor.onCtrlS?.();

      expect(await isFaded(driver, 'keep this input')).toBe(true);
      expect(stripSgr(renderTranscript(driver))).toContain('keep this input');
      driver.sessionEventHandler.handleEvent(
        {
          type: 'turn.steer',
          agentId: 'main',
          sessionId: 'ses-1',
          turnId: 1,
          input: [{ type: 'text', text: 'keep this input' }],
          origin: { kind: 'user' },
        } as unknown as Event,
        () => {},
      );
      const restored = renderTranscript(driver);
      expect(stripSgr(restored)).toContain('keep this input');
      expect(await isFaded(driver, 'keep this input')).toBe(false);
      resolveSteer();
    } finally {
      chalk.level = previousLevel;
    }
  });

  it('uses the accepted prompt id instead of transformed steer text', async () => {
    const previousLevel = chalk.level;
    chalk.level = 3;
    try {
      let resolveSteer!: () => void;
      const session = makeSession({
        steer: vi.fn(() => new Promise<import('@moonshot-ai/kimi-code-sdk').PromptSubmissionResult>((resolve) => {
          resolveSteer = () => resolve({
            promptId: 'prompt-transformed',
            createdAt: '2026-01-01T00:00:00.000Z',
            state: 'running',
            steered: true,
          });
        })),
      });
      const { driver } = await makeDriver(session);
      driver.state.appState.streamingPhase = 'waiting';
      driver.streamingUI.setTurnId('1');
      driver.state.editor.setText('original input');
      driver.state.editor.onCtrlS?.();

      driver.sessionEventHandler.handleEvent(
        {
          type: 'prompt.steered',
          agentId: 'main',
          sessionId: 'ses-1',
          activePromptId: 'active',
          promptIds: ['prompt-transformed'],
          content: [{ type: 'text', text: 'original input' }],
          steeredAt: '2026-01-01T00:00:00.000Z',
        } as Event,
        () => {},
      );
      expect(await isFaded(driver, 'original input')).toBe(true);
      driver.sessionEventHandler.handleEvent(
        {
          type: 'turn.steer',
          agentId: 'main',
          sessionId: 'ses-1',
          turnId: 1,
          promptIds: ['prompt-transformed'],
          input: [{ type: 'text', text: 'rewritten input' }],
          origin: { kind: 'user' },
        } as unknown as Event,
        () => {},
      );

      expect(await isFaded(driver, 'original input')).toBe(true);
      resolveSteer();
      await new Promise((resolve) => setImmediate(resolve));
      expect(await isFaded(driver, 'original input')).toBe(false);
    } finally {
      chalk.level = previousLevel;
    }
  });

  it('keeps a steer unread across turn end until its own turn prompt arrives', async () => {
    const previousLevel = chalk.level;
    chalk.level = 3;
    try {
      const session = makeSession({
        steer: vi.fn(async () => ({
          promptId: 'prompt-seeded',
          createdAt: '2026-01-01T00:00:00.000Z',
          state: 'running',
          steered: true,
          turnId: 1,
        })),
      });
      const { driver } = await makeDriver(session);
      driver.state.appState.streamingPhase = 'waiting';
      driver.streamingUI.setTurnId('1');
      driver.state.editor.setText('carry me forward');
      driver.state.editor.onCtrlS?.();
      await vi.waitFor(() => { expect(session.steer).toHaveBeenCalledOnce(); });
      await new Promise((resolve) => setImmediate(resolve));

      driver.sessionEventHandler.handleEvent(
        { type: 'turn.ended', agentId: 'main', sessionId: 'ses-1', turnId: 1, reason: 'cancelled', continuation: 'none' } as Event,
        () => {},
      );
      expect(await isFaded(driver, 'carry me forward')).toBe(true);
      driver.sessionEventHandler.handleEvent(
        {
          type: 'turn.prompt',
          agentId: 'main',
          sessionId: 'ses-1',
          turnId: 2,
          promptId: 'prompt-seeded',
          input: [{ type: 'text', text: 'carry me forward' }],
          origin: { kind: 'user', inTurn: true },
        } as unknown as Event,
        () => {},
      );

      expect(await isFaded(driver, 'carry me forward')).toBe(false);
    } finally {
      chalk.level = previousLevel;
    }
  });

  it('does not confirm same text under a different prompt id', async () => {
    const session = makeSession({
      steer: vi.fn(async () => ({
        promptId: 'prompt-mine',
        createdAt: '2026-01-01T00:00:00.000Z',
        state: 'running',
        steered: true,
        turnId: 1,
      })),
    });
    const { driver } = await makeDriver(session);
    driver.state.appState.streamingPhase = 'waiting';
    driver.streamingUI.setTurnId('1');
    driver.state.editor.setText('same');
    driver.state.editor.onCtrlS?.();
    await vi.waitFor(() => { expect(session.steer).toHaveBeenCalledOnce(); });
    await new Promise((resolve) => setImmediate(resolve));

    driver.sessionEventHandler.handleEvent(
      {
        type: 'turn.steer',
        agentId: 'main',
        sessionId: 'ses-1',
        turnId: 1,
        promptIds: ['prompt-other-client'],
        input: [{ type: 'text', text: 'same' }],
        origin: { kind: 'user' },
      } as unknown as Event,
      () => {},
    );

    expect(driver.state.transcriptEntries).toContainEqual(expect.objectContaining({
      content: 'same', steerPending: true,
    }));
  });

  it('uses a queued goal submission id when its own turn starts', async () => {
    const session = makeSession({
      steer: vi.fn(async () => ({
        promptId: 'prompt-goal-queued',
        createdAt: '2026-01-01T00:00:00.000Z',
        state: 'queued',
        steered: false,
      })),
    });
    const { driver } = await makeDriver(session);
    driver.state.appState.goal = makeActiveGoalSnapshot();
    driver.handleUserInput('queue behind the continuation');
    await vi.waitFor(() => { expect(session.steer).toHaveBeenCalledOnce(); });
    await new Promise((resolve) => setImmediate(resolve));
    expect(driver.state.transcriptEntries).toContainEqual(expect.objectContaining({
      content: 'queue behind the continuation', steerPending: true,
    }));

    driver.sessionEventHandler.handleEvent(
      {
        type: 'turn.started',
        agentId: 'main',
        sessionId: 'ses-1',
        turnId: 2,
        promptId: 'prompt-goal-queued',
        origin: { kind: 'user' },
      } as Event,
      () => {},
    );

    expect(
      driver.state.transcriptEntries.find(
        (entry) => entry.content === 'queue behind the continuation',
      )?.steerPending,
    ).toBeUndefined();
  });

  it.each(['blocked', 'failed'] as const)('releases a queued steer when its prompt completes as %s', async (reason) => {
    const previousLevel = chalk.level;
    chalk.level = 3;
    try {
      const session = makeSession({
        steer: vi.fn(async () => ({
          promptId: 'prompt-goal-rejected',
          createdAt: '2026-01-01T00:00:00.000Z',
          state: 'queued',
          steered: false,
        })),
      });
      const { driver } = await makeDriver(session);
      driver.state.appState.goal = makeActiveGoalSnapshot();
      driver.handleUserInput('queued but rejected');
      await vi.waitFor(() => { expect(session.steer).toHaveBeenCalledOnce(); });
      await new Promise((resolve) => setImmediate(resolve));
      expect(await isFaded(driver, 'queued but rejected')).toBe(true);

      driver.sessionEventHandler.handleEvent(
        {
          type: 'prompt.completed',
          agentId: 'main',
          sessionId: 'ses-1',
          promptId: 'prompt-goal-rejected',
          finishedAt: '2026-01-01T00:00:00.000Z',
          reason,
        } as Event,
        () => {},
      );

      expect(
        driver.state.transcriptEntries.find(
          (entry) => entry.content === 'queued but rejected',
        )?.steerPending,
      ).toBeUndefined();
      expect(await isFaded(driver, 'queued but rejected')).toBe(false);
    } finally {
      chalk.level = previousLevel;
    }
  });

  it('restores a blocked steer result instead of leaving it faint', async () => {
    const previousLevel = chalk.level;
    chalk.level = 3;
    try {
      const session = makeSession({
        steer: vi.fn(async () => ({
          promptId: 'prompt-blocked',
          createdAt: '2026-01-01T00:00:00.000Z',
          state: 'blocked',
          steered: false,
        })),
      });
      const { driver } = await makeDriver(session);
      driver.state.appState.streamingPhase = 'waiting';
      driver.streamingUI.setTurnId('1');
      driver.state.editor.setText('blocked input');
      driver.state.editor.onCtrlS?.();
      await vi.waitFor(() => { expect(session.steer).toHaveBeenCalledOnce(); });
      await new Promise((resolve) => setImmediate(resolve));

      expect(await isFaded(driver, 'blocked input')).toBe(false);
    } finally {
      chalk.level = previousLevel;
    }
  });

  it('releases local steer pending state when reloading without replaying history', async () => {
    const previousLevel = chalk.level;
    chalk.level = 3;
    try {
      const session = makeSession({
        steer: vi.fn(async () => ({
          promptId: 'prompt-reload',
          createdAt: '2026-01-01T00:00:00.000Z',
          state: 'running',
          steered: true,
          turnId: 1,
        })),
      });
      const { driver } = await makeDriver(session);
      driver.state.appState.streamingPhase = 'waiting';
      driver.streamingUI.setTurnId('1');
      driver.state.editor.setText('pending through reload');
      driver.state.editor.onCtrlS?.();
      await vi.waitFor(() => { expect(session.steer).toHaveBeenCalledOnce(); });
      await new Promise((resolve) => setImmediate(resolve));
      expect(await isFaded(driver, 'pending through reload')).toBe(true);

      await driver.reloadCurrentSessionView(session as unknown as Session, 'Reloaded.');

      expect(await isFaded(driver, 'pending through reload')).toBe(false);
    } finally {
      chalk.level = previousLevel;
    }
  });

  it('does not let an unmatched steer steal a later confirmation of the same text', async () => {
    const previousLevel = chalk.level;
    chalk.level = 3;
    try {
      let submission = 0;
      const session = makeSession({
        steer: vi.fn(async () => ({
          promptId: `prompt-same-${++submission}`,
          createdAt: '2026-01-01T00:00:00.000Z',
          state: 'running',
          steered: true,
          turnId: submission,
        })),
      });
      const { driver } = await makeDriver(session);
      driver.state.appState.streamingPhase = 'waiting';
      driver.streamingUI.setTurnId('1');
      driver.state.editor.setText('same');
      driver.state.editor.onCtrlS?.();
      await vi.waitFor(() => {
        expect(session.steer).toHaveBeenCalledTimes(1);
        expect(driver.state.queuedMessages).toEqual([]);
      });

      driver.sessionEventHandler.handleEvent(
        { type: 'turn.ended', agentId: 'main', sessionId: 'ses-1', turnId: 1, reason: 'completed', continuation: 'none' } as Event,
        () => {},
      );
      driver.state.appState.streamingPhase = 'waiting';
      driver.streamingUI.setTurnId('2');
      driver.state.editor.setText('same');
      driver.state.editor.onCtrlS?.();
      await vi.waitFor(() => {
        expect(session.steer).toHaveBeenCalledTimes(2);
        expect(driver.state.queuedMessages).toEqual([]);
      });
      driver.sessionEventHandler.handleEvent(
        {
          type: 'turn.steer',
          agentId: 'main',
          sessionId: 'ses-1',
          turnId: 2,
          promptIds: ['prompt-same-2'],
          input: [{ type: 'text', text: 'same' }],
          origin: { kind: 'user' },
        } as unknown as Event,
        () => {},
      );

      const entries = driver.state.transcriptEntries.filter((entry) => entry.content === 'same');
      expect(entries).toHaveLength(2);
      expect(entries[0]?.steerPending).toBe(true);
      expect(entries[1]?.steerPending).toBeUndefined();
    } finally {
      chalk.level = previousLevel;
    }
  });

  it('restores a failed Ctrl-S steer instead of leaving it faint', async () => {
    const previousLevel = chalk.level;
    chalk.level = 3;
    try {
      const session = makeSession({
        steer: vi.fn(async () => {
          throw new Error('Input unavailable');
        }),
      });
      const { driver } = await makeDriver(session);
      driver.state.appState.streamingPhase = 'waiting';
      driver.streamingUI.setTurnId('1');
      driver.state.editor.setText('keep this input');

      driver.state.editor.onCtrlS?.();

      await vi.waitFor(() => {
        expect(stripSgr(renderTranscript(driver))).toContain('Input unavailable');
      });
      const rendered = renderTranscript(driver);
      expect(stripSgr(rendered)).toContain('keep this input');
      expect(await isFaded(driver, 'keep this input')).toBe(false);
    } finally {
      chalk.level = previousLevel;
    }
  });

  it('serializes Ctrl-S inputs without blocking later submissions after a skill failure', async () => {
    let rejectSkill!: (error: unknown) => void;
    const held = new Promise<void>((_resolve, reject) => { rejectSkill = reject; });
    const sent: string[] = [];
    const promptWithSkills = vi.fn(async (input: unknown) => { sent.push(String(input)); })
      .mockImplementationOnce((input: unknown) => {
        sent.push(String(input));
        return held;
      });
    const session = makeSession({
      promptWithSkills,
      steer: vi.fn(async (input: unknown) => { sent.push(String(input)); }),
      listSkills: vi.fn(async () => [
        { name: 'review', description: 'Review skill', path: '/tmp/review', source: 'user' },
        { name: 'security', description: 'Security skill', path: '/tmp/security', source: 'user' },
      ]),
    });
    const { driver } = await makeDriver(session);
    await (
      driver as unknown as { refreshSkillCommands(s: unknown): Promise<void> }
    ).refreshSkillCommands(session);
    driver.state.appState.streamingPhase = 'waiting';
    driver.streamingUI.setTurnId('1');
    driver.handleUserInput('first');
    driver.handleUserInput('check /skill:review');
    driver.handleUserInput('later');
    driver.state.editor.setText('draft /skill:security');
    driver.state.editor.onCtrlS?.();
    await vi.waitFor(() => { expect(promptWithSkills).toHaveBeenCalledOnce(); });
    expect(sent).toEqual(['first', 'check /skill:review']);
    driver.state.appState.streamingPhase = 'idle';
    driver.handleUserInput('newer');
    expect(session.prompt).not.toHaveBeenCalled();
    rejectSkill(new Error('Skill unavailable'));
    await vi.waitFor(() => {
      expect(sent).toEqual(['first', 'check /skill:review', 'later', 'draft /skill:security']);
      expect(driver.state.queuedMessages.map((item) => item.text)).toEqual(['newer']);
    });
    expect(stripSgr(renderTranscript(driver))).toContain('Skill unavailable');
    expect(driver.state.transcriptEntries).toContainEqual(expect.objectContaining({
      kind: 'user', content: 'check /skill:review', skillNames: ['review'],
    }));
    driver.sessionEventHandler.handleEvent(
      { type: 'turn.started', agentId: 'main', turnId: 2, origin: { kind: 'user' } } as Event,
      () => {},
    );
    driver.sessionEventHandler.handleEvent(
      { type: 'turn.ended', agentId: 'main', turnId: 2, reason: 'completed', continuation: 'none' } as Event,
      (item) => { driver.sendQueuedMessage(session, item); },
    );
    await vi.waitFor(() => { expect(session.prompt).toHaveBeenCalledOnce(); });
    expect(session.prompt).toHaveBeenCalledWith('newer', { promptId: expect.any(String) });
    expect(promptWithSkills).toHaveBeenCalledTimes(2);
    expect(driver.state.queuedMessages).toEqual([]);
  });

  it.each(['enter', 'ctrl-s'])('keeps skill media args and releases uploads on consumption (%s)', async (submission) => {
    const session = makeSession({
      listSkills: vi.fn(async () => [
        { name: 'review', description: 'Review skill', path: '/tmp/review', source: 'user' },
      ]),
    });
    const { driver, harness } = await makeDriver(session);
    await (
      driver as unknown as { refreshSkillCommands(s: unknown): Promise<void> }
    ).refreshSkillCommands(session);
    const imageStore = (driver as unknown as { imageStore: ImageAttachmentStore }).imageStore;
    const attachment = imageStore.addImage(new Uint8Array([0xaa]), 'image/png', 1, 1);
    attachment.fileId = 'file-skill-media';
    attachment.fileExpiresAt = Date.now() + 60 * 60 * 1000;
    const text = `/skill:review look ${attachment.placeholder}`;
    if (submission === 'ctrl-s') {
      driver.state.appState.streamingPhase = 'waiting';
      driver.streamingUI.setTurnId('1');
      driver.state.editor.setText(text);
      driver.state.editor.onCtrlS?.();
    } else {
      driver.handleUserInput(text);
    }

    await vi.waitFor(() => {
      expect(session.promptWithSkills).toHaveBeenCalled();
    });
    const [input, skills] = vi.mocked(session.promptWithSkills).mock.calls[0] as unknown as [
      unknown,
      Array<{ name: string; args: string }>,
    ];
    expect(input).toEqual([
      { type: 'text', text: '/skill:review look ' },
      { type: 'image_url', imageUrl: { url: 'kimi-file://file-skill-media' } },
    ]);
    expect(skills[0]?.name).toBe('review');
    expect(skills[0]?.args).toMatch(/^look Attached image file: .+\.png$/);
    expect(skills[0]?.args).not.toContain(attachment.placeholder);
    expect(driver.state.transcriptEntries).toContainEqual(
      expect.objectContaining({ kind: 'user', content: text, skillNames: ['review'] }),
    );
    expect(harness.deleteFile).not.toHaveBeenCalled();

    emitTurn(driver, 1);

    await vi.waitFor(() => {
      expect(harness.deleteFile).toHaveBeenCalledWith('file-skill-media');
    });
    expect(harness.deleteFile).toHaveBeenCalledTimes(1);
  });

  it('queues editor input instead of prompting while a turn is already streaming', async () => {
    const { driver, session, harness } = await makeDriver();
    driver.state.appState.streamingPhase = 'waiting';
    harness.track.mockClear();

    driver.handleUserInput('queued message');

    expect(session.prompt).not.toHaveBeenCalled();
    expect(driver.state.queuedMessages).toEqual([{ text: 'queued message', agentId: 'main' }]);
    expect(driver.state.queueContainer.children.length).toBeGreaterThan(0);
    expect(harness.track).toHaveBeenCalledWith('input_queue', undefined);
  });

  it('queues a leading skill prompt while a turn is streaming and submits it on drain', async () => {
    const session = makeSession({
      listSkills: vi.fn(async () => [
        {
          name: 'demo',
          description: 'demo skill',
          path: 'builtin://demo',
          source: 'builtin',
          type: 'inline',
        },
      ]),
    });
    const { driver, harness } = await makeDriver(session);
    await (
      driver as unknown as { refreshSkillCommands(s: unknown): Promise<void> }
    ).refreshSkillCommands(session);
    driver.state.appState.streamingPhase = 'waiting';
    harness.track.mockClear();

    driver.handleUserInput('/demo refactor auth and ui');

    expect(session.activateSkill).not.toHaveBeenCalled();
    expect(driver.state.queuedMessages).toEqual([
      {
        text: '/demo refactor auth and ui',
        agentId: 'main',
        inlineSkillActivations: [{ skillName: 'demo', start: 0, args: 'refactor auth and ui' }],
      },
    ]);
    expect(harness.track).toHaveBeenCalledWith('input_queue', undefined);

    driver.state.appState.streamingPhase = 'idle';
    const queued = driver.state.queuedMessages[0]!;
    driver.state.queuedMessages = [];
    driver.sendQueuedMessage(session, queued);

    expect(session.promptWithSkills).toHaveBeenCalledWith(
      '/demo refactor auth and ui', [{ name: 'demo', args: 'refactor auth and ui' }], { promptId: expect.any(String) },
    );
    expect(session.activateSkill).not.toHaveBeenCalled();
  });

  it('uses the existing media queue policy after the selected model changes', async () => {
    vi.stubEnv('KIMI_CODE_HOME', await makeTempHome());
    const session = makeSession({
      listSkills: vi.fn(async () => [
        { name: 'review', description: 'Review skill', path: '/tmp/review', source: 'user' },
      ]),
    });
    const { driver } = await makeDriver(session);
    await (driver as unknown as { refreshSkillCommands(s: unknown): Promise<void> }).refreshSkillCommands(session);
    const imageStore = (driver as unknown as { imageStore: ImageAttachmentStore }).imageStore;
    const attachment = stagedImage(imageStore, 'file-queued-model-change');
    driver.state.appState.streamingPhase = 'waiting';
    driver.handleUserInput(`inspect /skill:review ${attachment.placeholder}`);
    expect(driver.state.queuedMessages).toHaveLength(1);
    driver.state.appState.model = 'text-only';
    driver.state.appState.availableModels = {
      'text-only': { provider: 'example', model: 'example-model', maxContextSize: 4096, capabilities: [] },
    };
    driver.state.appState.streamingPhase = 'idle';
    const queued = driver.state.queuedMessages.shift()!;

    driver.sendQueuedMessage(session, queued);

    await vi.waitFor(() => {
      expect(session.promptWithSkills).toHaveBeenCalledWith(expect.any(Array), [{ name: 'review' }], { promptId: expect.any(String) });
    });
    expect(driver.state.queuedMessages).toEqual([]);
  });

  it('queues a leading skill prompt while compacting and submits it on drain', async () => {
    const session = makeSession({
      listSkills: vi.fn(async () => [
        {
          name: 'demo',
          description: 'demo skill',
          path: 'builtin://demo',
          source: 'builtin',
          type: 'inline',
        },
      ]),
    });
    const { driver, harness } = await makeDriver(session);
    await (
      driver as unknown as { refreshSkillCommands(s: unknown): Promise<void> }
    ).refreshSkillCommands(session);
    driver.state.appState.isCompacting = true;
    harness.track.mockClear();

    driver.handleUserInput('/demo refactor auth and ui');

    expect(session.activateSkill).not.toHaveBeenCalled();
    expect(driver.state.queuedMessages).toEqual([
      {
        text: '/demo refactor auth and ui',
        agentId: 'main',
        inlineSkillActivations: [{ skillName: 'demo', start: 0, args: 'refactor auth and ui' }],
      },
    ]);
    expect(driver.state.queueContainer.children.length).toBeGreaterThan(0);
    expect(harness.track).toHaveBeenCalledWith('input_queue', undefined);

    driver.state.appState.isCompacting = false;
    const queued = driver.state.queuedMessages[0]!;
    driver.state.queuedMessages = [];
    driver.sendQueuedMessage(session, queued);

    expect(session.promptWithSkills).toHaveBeenCalledWith(
      '/demo refactor auth and ui', [{ name: 'demo', args: 'refactor auth and ui' }], { promptId: expect.any(String) },
    );
    expect(session.activateSkill).not.toHaveBeenCalled();
  });

  it('schedules /compact via the SDK while streaming and holds local queued prompts until it completes', async () => {
    const session = makeSession({
      compact: vi.fn(async () => ({ promptId: 'p_compact', acceptedAs: 'queue' as const })),
    });
    const { driver, harness } = await makeDriver(session);
    driver.state.appState.streamingPhase = 'waiting';
    harness.track.mockClear();

    driver.handleUserInput('/compact focus on src');
    driver.handleUserInput('after compact');

    await vi.waitFor(() => {
      expect(session.compact).toHaveBeenCalledWith({ instruction: 'focus on src' });
    });
    expect(driver.state.queuedMessages.map((m) => m.text)).toEqual(['after compact']);
    expect(harness.track).toHaveBeenCalledWith('input_command', { command: 'compact' });
    expect(stripSgr(renderTranscript(driver))).toContain('Scheduled /compact after current turn.');

    const sendQueued = (item: QueuedMessage) => { driver.sendQueuedMessage(session, item); };
    driver.sessionEventHandler.handleEvent(
      { type: 'compaction.schedule_changed', agentId: 'main', sessionId: 'ses-1', promptId: 'p_compact', instruction: 'focus on src' } as Event,
      sendQueued,
    );
    driver.sessionEventHandler.handleEvent(
      { type: 'turn.ended', agentId: 'main', sessionId: 'ses-1', turnId: 1, reason: 'completed', continuation: 'none' } as Event,
      sendQueued,
    );
    expect(driver.streamingUI.hasHeldContinuation()).toBe(true);
    expect(session.prompt).not.toHaveBeenCalled();
    expect(driver.state.queuedMessages.map((m) => m.text)).toEqual(['after compact']);
    expect(driver.state.scheduledCompaction).toEqual({ promptId: 'p_compact', instruction: 'focus on src' });

    driver.sessionEventHandler.handleEvent(
      { type: 'compaction.schedule_changed', agentId: 'main', sessionId: 'ses-1' } as Event,
      sendQueued,
    );
    driver.sessionEventHandler.handleEvent(
      { type: 'compaction.started', agentId: 'main', sessionId: 'ses-1', trigger: 'manual' } as Event,
      sendQueued,
    );
    driver.sessionEventHandler.handleEvent(
      {
        type: 'compaction.completed',
        agentId: 'main',
        sessionId: 'ses-1',
        result: { summary: 's', compactedCount: 1, tokensBefore: 10, tokensAfter: 5 },
      } as Event,
      sendQueued,
    );

    await vi.waitFor(() => {
      expect(session.prompt).toHaveBeenCalledWith('after compact', { promptId: expect.any(String) });
    });
    expect(driver.state.queuedMessages).toEqual([]);
    expect(driver.state.scheduledCompaction).toBeUndefined();
  });

  it('runs a scheduled /compact at the current turn boundary ahead of all locally queued prompts', async () => {
    const session = makeSession({
      compact: vi.fn(async () => ({ promptId: 'p_compact', acceptedAs: 'queue' as const })),
    });
    const { driver } = await makeDriver(session);
    driver.state.appState.streamingPhase = 'waiting';

    driver.handleUserInput('first');
    driver.handleUserInput('/compact tidy up');
    driver.handleUserInput('second');

    await vi.waitFor(() => {
      expect(session.compact).toHaveBeenCalledWith({ instruction: 'tidy up' });
    });
    expect(driver.state.queuedMessages.map((m) => m.text)).toEqual(['first', 'second']);

    const sendQueued = (item: QueuedMessage) => { driver.sendQueuedMessage(session, item); };
    driver.sessionEventHandler.handleEvent(
      { type: 'compaction.schedule_changed', agentId: 'main', sessionId: 'ses-1', promptId: 'p_compact', instruction: 'tidy up' } as Event,
      sendQueued,
    );
    driver.sessionEventHandler.handleEvent(
      { type: 'turn.ended', agentId: 'main', sessionId: 'ses-1', turnId: 1, reason: 'completed', continuation: 'none' } as Event,
      sendQueued,
    );
    expect(driver.streamingUI.hasHeldContinuation()).toBe(true);
    expect(session.prompt).not.toHaveBeenCalled();

    driver.sessionEventHandler.handleEvent(
      { type: 'compaction.schedule_changed', agentId: 'main', sessionId: 'ses-1' } as Event,
      sendQueued,
    );
    driver.sessionEventHandler.handleEvent(
      { type: 'compaction.started', agentId: 'main', sessionId: 'ses-1', trigger: 'manual' } as Event,
      sendQueued,
    );
    driver.sessionEventHandler.handleEvent(
      {
        type: 'compaction.completed',
        agentId: 'main',
        sessionId: 'ses-1',
        result: { summary: 's', compactedCount: 1, tokensBefore: 10, tokensAfter: 5 },
      } as Event,
      sendQueued,
    );
    await vi.waitFor(() => {
      expect(session.prompt).toHaveBeenCalledWith('first', { promptId: expect.any(String) });
    });
    expect(driver.state.queuedMessages.map((m) => m.text)).toEqual(['second']);

    const compacting = await makeDriver();
    compacting.driver.state.appState.streamingPhase = 'waiting';
    compacting.driver.state.appState.isCompacting = true;
    const compactingSend = vi.fn();
    compacting.driver.handleUserInput('held for compaction');
    compacting.driver.sessionEventHandler.handleEvent(
      { type: 'turn.ended', agentId: 'main', sessionId: 'ses-1', turnId: 4, reason: 'completed', continuation: 'none' } as Event,
      compactingSend,
    );
    expect(compactingSend).not.toHaveBeenCalled();
    expect(compacting.driver.state.queuedMessages.map((item) => item.text)).toEqual(['held for compaction']);

    compacting.driver.sessionEventHandler.handleEvent(
      {
        type: 'compaction.completed',
        agentId: 'main',
        sessionId: 'ses-1',
        result: { summary: 's', compactedCount: 1, tokensBefore: 10, tokensAfter: 5 },
      } as Event,
      compactingSend,
    );
    await vi.waitFor(() => expect(compactingSend).toHaveBeenCalledOnce());
    expect(compacting.driver.state.queuedMessages).toEqual([]);
  });

  it('compacts and switches before sending the next queued prompt', async () => {
    const session = makeSession();
    const emitSessionEvent = sessionEventEmitter(session);
    const { driver } = await makeDriver(session);
    const calls: string[] = [];
    session.compact.mockImplementation(async () => {
      calls.push('compact');
      return { promptId: 'p_compact', acceptedAs: 'compact' as const };
    });
    const originalSetModel = session.setModel.getMockImplementation();
    const originalSetThinking = session.setThinking.getMockImplementation();
    assert.ok(originalSetModel !== undefined && originalSetThinking !== undefined);
    let resolveSetModel!: () => void;
    const setModelGate = new Promise<void>((resolve) => {
      resolveSetModel = resolve;
    });
    session.setModel.mockImplementation(async (alias: string) => {
      calls.push(`setModel:${alias}`);
      await setModelGate;
      await originalSetModel(alias);
    });
    session.setThinking.mockImplementation(async (effort: string) => {
      calls.push(`setThinking:${effort}`);
      await originalSetThinking(effort);
    });
    session.prompt.mockImplementation(async (input: unknown) => {
      calls.push(`prompt:${String(input)}`);
    });
    driver.state.appState.streamingPhase = 'waiting';
    driver.enqueueModelSwitch('model-b', 'low', 'session');
    driver.handleUserInput('after switch');

    expect(driver.state.queuedMessages).toEqual([
      {
        text: '/model model-b',
        mode: 'model-switch',
        alias: 'model-b',
        thinking: 'low',
        persist: 'session',
        queuedAfterCompactionSerial: 0,
      },
      expect.objectContaining({ text: 'after switch' }),
    ]);

    const sendQueued = (item: QueuedMessage) => { driver.sendQueuedMessage(session, item); };
    driver.sessionEventHandler.handleEvent(
      { type: 'turn.ended', agentId: 'main', turnId: 1, reason: 'completed', continuation: 'none' } as Event,
      sendQueued,
    );
    await vi.waitFor(() => {
      expect(session.compact).toHaveBeenCalledWith({});
    });

    driver.sessionEventHandler.handleEvent(
      { type: 'compaction.started', agentId: 'main', sessionId: 'ses-1', trigger: 'manual' } as Event,
      sendQueued,
    );
    const completed = {
      type: 'compaction.completed',
      agentId: 'main',
      sessionId: 'ses-1',
      result: { summary: 's', compactedCount: 1, tokensBefore: 10, tokensAfter: 5 },
    } as Event;
    driver.sessionEventHandler.handleEvent(completed, sendQueued);
    emitSessionEvent(completed);
    await vi.waitFor(() => {
      expect(session.setModel).toHaveBeenCalledWith('model-b');
    });

    driver.handleUserInput('typed during switch');
    expect(session.prompt).not.toHaveBeenCalled();
    expect(driver.state.appState.streamingPhase).toBe('waiting');
    expect(driver.state.queuedMessages.map((item) => item.text)).toEqual([
      'after switch',
      'typed during switch',
    ]);

    resolveSetModel();
    await vi.waitFor(() => {
      expect(session.prompt).toHaveBeenCalledWith('after switch', { promptId: expect.any(String) });
    });
    expect(calls).toEqual([
      'compact',
      'setModel:model-b',
      'setThinking:low',
      'prompt:after switch',
    ]);
    expect(driver.state.queuedMessages.map((item) => item.text)).toEqual(['typed during switch']);
    expect(stripSgr(renderTranscript(driver))).toContain(
      'Switched to model-b with thinking low for this session only.',
    );
    expect(stripSgr(renderTranscript(driver))).not.toContain('Takes effect from the next turn.');

    driver.sessionEventHandler.handleEvent(
      { type: 'turn.ended', agentId: 'main', turnId: 2, reason: 'completed', continuation: 'none' } as Event,
      sendQueued,
    );
    await vi.waitFor(() => {
      expect(session.prompt).toHaveBeenCalledWith('typed during switch', { promptId: expect.any(String) });
    });
  });

  async function holdDequeuedModelSwitch(behind: readonly string[]): Promise<{
    driver: MessageDriver;
    session: ReturnType<typeof makeSession>;
    resolveSetModel: () => void;
    sendQueued: (item: QueuedMessage) => void;
    sent: Array<{ text: string; model: string; effort: string }>;
  }> {
    const session = makeSession();
    const emitSessionEvent = sessionEventEmitter(session);
    const { driver } = await makeDriver(session);
    const sent: Array<{ text: string; model: string; effort: string }> = [];
    const originalSetModel = session.setModel.getMockImplementation();
    const originalSetThinking = session.setThinking.getMockImplementation();
    assert.ok(originalSetModel !== undefined && originalSetThinking !== undefined);
    let resolveSetModel!: () => void;
    const setModelGate = new Promise<void>((resolve) => {
      resolveSetModel = resolve;
    });
    session.setModel.mockImplementation(async (alias: string) => {
      await setModelGate;
      await originalSetModel(alias);
    });
    session.setThinking.mockImplementation(async (effort: string) => {
      await originalSetThinking(effort);
    });
    session.prompt.mockImplementation(async (input: unknown) => {
      const status = await session.getStatus();
      sent.push({
        text: String(input),
        model: status.model,
        effort: status.thinkingEffort,
      });
    });
    driver.state.appState.streamingPhase = 'waiting';
    driver.enqueueModelSwitch('model-b', 'low', 'session');
    for (const text of behind) driver.handleUserInput(text);

    const sendQueued = (item: QueuedMessage) => {
      driver.sendQueuedMessage(session, item);
    };
    driver.sessionEventHandler.handleEvent(
      { type: 'turn.ended', agentId: 'main', turnId: 1, reason: 'completed', continuation: 'none' } as Event,
      sendQueued,
    );
    await vi.waitFor(() => {
      expect(session.compact).toHaveBeenCalledWith({});
    });
    driver.sessionEventHandler.handleEvent(
      { type: 'compaction.started', agentId: 'main', sessionId: 'ses-1', trigger: 'manual' } as Event,
      sendQueued,
    );
    const completed = {
      type: 'compaction.completed',
      agentId: 'main',
      sessionId: 'ses-1',
      result: { summary: 's', compactedCount: 1, tokensBefore: 10, tokensAfter: 5 },
    } as Event;
    driver.sessionEventHandler.handleEvent(completed, sendQueued);
    emitSessionEvent(completed);
    await vi.waitFor(() => {
      expect(session.setModel).toHaveBeenCalledWith('model-b');
    });
    expect(driver.state.appState.isCompacting).toBe(false);
    expect(driver.state.appState.streamingPhase).toBe('waiting');
    expect(driver.state.queuedMessageDispatchPending).toBe(true);
    expect(session.steer).not.toHaveBeenCalled();
    expect(session.prompt).not.toHaveBeenCalled();
    expect(driver.state.queuedMessages.map((item) => item.text)).toEqual(behind);
    return { driver, session, resolveSetModel, sendQueued, sent };
  }

  async function finishHeldModelSwitch(
    held: Awaited<ReturnType<typeof holdDequeuedModelSwitch>>,
    expected: readonly string[],
  ): Promise<void> {
    held.resolveSetModel();
    for (const text of expected) {
      await vi.waitFor(() => {
        expect(held.sent.map((item) => item.text)).toContain(text);
      });
      if (held.sent.length < expected.length) {
        held.driver.sessionEventHandler.handleEvent(
          {
            type: 'turn.ended',
            agentId: 'main',
            turnId: held.sent.length + 1,
            reason: 'completed',
            continuation: 'none',
          } as Event,
          held.sendQueued,
        );
      }
    }
    expect(held.sent).toEqual(
      expected.map((text) => ({ text, model: 'model-b', effort: 'low' })),
    );
    expect(held.session.steer).not.toHaveBeenCalled();
  }

  it('keeps queued prompts in place on Ctrl-S until a dequeued model switch applies', async () => {
    const held = await holdDequeuedModelSwitch(['first after', 'second after']);

    held.driver.state.editor.onCtrlS?.();
    await new Promise((resolve) => setImmediate(resolve));

    expect(held.session.steer).not.toHaveBeenCalled();
    expect(held.driver.state.queuedMessages.map((item) => item.text)).toEqual([
      'first after',
      'second after',
    ]);

    await finishHeldModelSwitch(held, ['first after', 'second after']);
  });

  it('keeps a tower-mode submission queued until a dequeued model switch applies', async () => {
    const held = await holdDequeuedModelSwitch(['first after']);
    held.driver.state.appState.towerMode = true;

    held.driver.handleUserInput('typed during switch');
    await new Promise((resolve) => setImmediate(resolve));

    expect(held.session.steer).not.toHaveBeenCalled();
    expect(held.driver.state.queuedMessages.map((item) => item.text)).toEqual([
      'first after',
      'typed during switch',
    ]);

    await finishHeldModelSwitch(held, ['first after', 'typed during switch']);
  });

  it('skips a queued model-switch compaction after another compaction completes', async () => {
    const { driver, session } = await makeDriver();
    const sendQueued = (item: QueuedMessage) => { driver.sendQueuedMessage(session, item); };
    driver.state.appState.streamingPhase = 'waiting';
    driver.streamingUI.setTurnId('1');
    driver.enqueueModelSwitch('model-b', 'low', 'session');

    driver.sessionEventHandler.handleEvent(
      { type: 'compaction.started', agentId: 'main', sessionId: 'ses-1', trigger: 'manual' } as Event,
      sendQueued,
    );
    driver.sessionEventHandler.handleEvent(
      {
        type: 'compaction.completed',
        agentId: 'main',
        sessionId: 'ses-1',
        result: { summary: 's', compactedCount: 1, tokensBefore: 10, tokensAfter: 5 },
      } as Event,
      sendQueued,
    );
    driver.sessionEventHandler.handleEvent(
      { type: 'turn.ended', agentId: 'main', turnId: 1, reason: 'completed', continuation: 'none' } as Event,
      sendQueued,
    );

    await vi.waitFor(() => {
      expect(session.setModel).toHaveBeenCalledWith('model-b');
    });
    expect(session.compact).not.toHaveBeenCalled();
    expect(stripSgr(renderTranscript(driver))).toContain(
      'Skipped compaction — context was already compacted. Switching model.',
    );
  });

  it('does not switch on a child agent compaction while a queued model switch is waiting', async () => {
    const session = makeSession();
    const emitSessionEvent = sessionEventEmitter(session);
    const { driver } = await makeDriver(session);
    driver.state.appState.streamingPhase = 'waiting';
    driver.enqueueModelSwitch('model-b', 'low', 'session');
    const sendQueued = (item: QueuedMessage) => { driver.sendQueuedMessage(session, item); };

    driver.sessionEventHandler.handleEvent(
      { type: 'turn.ended', agentId: 'main', turnId: 1, reason: 'completed', continuation: 'none' } as Event,
      sendQueued,
    );
    await vi.waitFor(() => {
      expect(session.compact).toHaveBeenCalledWith({});
    });
    expect(session.setModel).not.toHaveBeenCalled();

    const childCompleted = {
      type: 'compaction.completed',
      agentId: 'child-1',
      sessionId: 'ses-1',
      result: { summary: 'child', compactedCount: 1, tokensBefore: 10, tokensAfter: 5 },
    } as Event;
    driver.sessionEventHandler.handleEvent(childCompleted, sendQueued);
    emitSessionEvent(childCompleted);
    await new Promise((resolve) => setImmediate(resolve));
    expect(session.setModel).not.toHaveBeenCalled();

    const completed = {
      type: 'compaction.completed',
      agentId: 'main',
      sessionId: 'ses-1',
      result: { summary: 's', compactedCount: 1, tokensBefore: 10, tokensAfter: 5 },
    } as Event;
    driver.sessionEventHandler.handleEvent(completed, sendQueued);
    emitSessionEvent(completed);
    await vi.waitFor(() => {
      expect(session.setModel).toHaveBeenCalledWith('model-b');
    });
  });

  it('continues with the next queued prompt when model-switch compaction fails', async () => {
    const session = makeSession({
      compact: vi.fn(async () => {
        throw new Error('compaction rejected');
      }),
    });
    const { driver } = await makeDriver(session);
    driver.state.appState.streamingPhase = 'waiting';
    driver.enqueueModelSwitch('model-b', 'low', 'session');
    driver.handleUserInput('after failed compaction');

    driver.sessionEventHandler.handleEvent(
      { type: 'turn.ended', agentId: 'main', turnId: 1, reason: 'completed', continuation: 'none' } as Event,
      (item) => { driver.sendQueuedMessage(session, item); },
    );

    await vi.waitFor(() => {
      expect(session.prompt).toHaveBeenCalledWith('after failed compaction', { promptId: expect.any(String) });
    });
    expect(session.setModel).not.toHaveBeenCalled();
    expect(driver.state.queuedMessageDispatchPending).toBe(false);
    expect(stripSgr(renderTranscript(driver))).toContain(
      'Failed to compact: compaction rejected. Model unchanged.',
    );
  });

  it('keeps the model and continues the queue when compaction cannot start', async () => {
    const session = makeSession({
      compact: vi.fn(async () => {
        throw new KimiError(
          ErrorCodes.COMPACTION_UNABLE,
          'Cannot compact while a turn is active or another context change is running.',
        );
      }),
    });
    const { driver } = await makeDriver(session);
    driver.state.appState.streamingPhase = 'waiting';
    driver.enqueueModelSwitch('model-b', 'low', 'session');
    driver.handleUserInput('after unable compaction');

    driver.sessionEventHandler.handleEvent(
      { type: 'turn.ended', agentId: 'main', turnId: 1, reason: 'completed', continuation: 'none' } as Event,
      (item) => { driver.sendQueuedMessage(session, item); },
    );

    await vi.waitFor(() => {
      expect(session.prompt).toHaveBeenCalledWith('after unable compaction', { promptId: expect.any(String) });
    });
    expect(session.setModel).not.toHaveBeenCalled();
    const transcript = stripSgr(renderTranscript(driver)).replaceAll(/\s+/g, ' ');
    expect(transcript).toContain(
      "Couldn't compact while the agent is still running — model unchanged. Pause the goal or switch with Continue as-is.",
    );
    expect(transcript).not.toContain('Failed to compact:');
  });

  it('steers only messages ahead of a queued model switch on Ctrl-S', async () => {
    let resolveSteer!: () => void;
    const steer = vi.fn((_input: unknown, _options?: { promptId?: string }) =>
      new Promise<void>((resolve) => {
        resolveSteer = resolve;
      }),
    );
    const session = makeSession({ steer });
    const { driver } = await makeDriver(session);
    driver.state.appState.streamingPhase = 'waiting';
    driver.streamingUI.setTurnId('1');
    driver.handleUserInput('msg1');
    driver.enqueueModelSwitch('model-b', 'low', 'session');
    driver.handleUserInput('msg2');

    driver.state.editor.onCtrlS?.();

    const promptId = steer.mock.calls[0]?.[1]?.promptId;
    expect(promptId).toEqual(expect.any(String));
    expect(steer).toHaveBeenCalledWith('msg1', { promptId });
    const emitQueued = (id: string) => {
      driver.sessionEventHandler.handleEvent(
        {
          type: 'prompt.queued',
          agentId: 'main',
          sessionId: 'ses-1',
          promptId: id,
          content: [{ type: 'text', text: 'msg1' }],
          queueLength: 1,
        } as unknown as Event,
        () => {},
      );
    };
    emitQueued('another-client-prompt');
    expect(driver.state.queuedMessages).toHaveLength(3);

    vi.mocked(driver.state.ui.requestRender).mockClear();
    emitQueued(promptId!);

    expect(driver.state.queuedMessages.map((item) => item.text)).toEqual([
      '/model model-b',
      'msg2',
    ]);
    expect(driver.state.ui.requestRender).toHaveBeenCalled();
    expect(driver.state.transcriptEntries).toContainEqual(expect.objectContaining({
      kind: 'user',
      content: 'msg1',
      steerPending: true,
    }));
    resolveSteer();
    await new Promise((resolve) => setImmediate(resolve));
  });

  it('recalls a queued model switch into the editor on up arrow', async () => {
    const session = makeSession();
    const { driver } = await makeDriver(session);
    driver.state.appState.streamingPhase = 'waiting';
    driver.enqueueModelSwitch('model-b', 'low', 'session');

    expect(driver.state.editor.onUpArrowEmpty?.()).toBe(true);

    expect(driver.state.editor.getText()).toBe('/model model-b');
    expect(driver.state.queuedMessages).toEqual([]);
    expect(session.setModel).not.toHaveBeenCalled();
    expect(session.compact).not.toHaveBeenCalled();
  });

  it('sends a second /compact to the SDK to update the scheduled instruction without queueing a message', async () => {
    const session = makeSession({
      compact: vi.fn(async () => ({ promptId: 'p_compact', acceptedAs: 'queue' as const })),
    });
    const { driver } = await makeDriver(session);
    driver.state.appState.streamingPhase = 'waiting';
    driver.handleUserInput('/compact one');
    await vi.waitFor(() => expect(session.compact).toHaveBeenCalledTimes(1));

    driver.handleUserInput('/compact two');

    await vi.waitFor(() => expect(session.compact).toHaveBeenCalledTimes(2));
    expect(session.compact).toHaveBeenNthCalledWith(2, { instruction: 'two' });
    expect(driver.state.queuedMessages).toEqual([]);
    expect(driver.state.editor.getText()).toBe('');
  });

  it('keeps /compact blocked while compacting', async () => {
    const { driver, session, harness } = await makeDriver();
    driver.state.appState.isCompacting = true;
    harness.track.mockClear();

    driver.handleUserInput('/compact');

    expect(session.compact).not.toHaveBeenCalled();
    expect(driver.state.queuedMessages).toEqual([]);
    expect(harness.track).toHaveBeenCalledWith('input_command_invalid', {
      reason: 'blocked',
      command: 'compact',
    });
    expect(stripSgr(renderTranscript(driver))).toContain('Cannot /compact while compacting');
    expect(driver.state.editor.getText()).toBe('/compact');
  });

  it('keeps /compact blocked while a compaction holds the turn', async () => {
    const { driver, session, harness } = await makeDriver();
    driver.state.appState.isCompacting = true;
    driver.state.appState.streamingPhase = 'waiting';
    harness.track.mockClear();

    driver.handleUserInput('/compact');

    expect(session.compact).not.toHaveBeenCalled();
    expect(driver.state.queuedMessages).toEqual([]);
    expect(harness.track).toHaveBeenCalledWith('input_command_invalid', {
      reason: 'blocked',
      command: 'compact',
    });
    expect(stripSgr(renderTranscript(driver))).toContain('Cannot /compact while compacting');
    expect(driver.state.editor.getText()).toBe('/compact');
  });

  it('schedules /compact through the SDK after lazy session creation finishes while streaming', async () => {
    const lazySession = makeSession({
      id: 'ses-lazy',
      compact: vi.fn(async () => ({ promptId: 'p_compact', acceptedAs: 'queue' as const })),
    });
    const startupInput: KimiTUIStartupInput = {
      ...makeStartupInput(),
      cliOptions: { ...makeStartupInput().cliOptions, model: 'k2' },
    };
    const { driver, harness } = await makeDriver(lazySession, {}, startupInput);

    let resolveCreate!: (s: ReturnType<typeof makeSession>) => void;
    harness.createSession.mockImplementationOnce(
      () => new Promise((resolve) => { resolveCreate = resolve; }),
    );

    driver.handleUserInput('hello');
    await vi.waitFor(() => {
      expect(harness.createSession).toHaveBeenCalledTimes(1);
    });
    driver.handleUserInput('/compact');

    resolveCreate(lazySession);
    await vi.waitFor(() => {
      expect(lazySession.prompt).toHaveBeenCalledWith('hello', { promptId: expect.any(String) });
      expect(lazySession.compact).toHaveBeenCalledWith({ instruction: undefined });
    });
    expect(driver.state.queuedMessages).toEqual([]);
    expect(stripSgr(renderTranscript(driver))).not.toContain('Cannot /compact');
  });

  it('reports a /compact failure after lazy session creation without resetting the streaming turn', async () => {
    const lazySession = makeSession({
      id: 'ses-lazy',
      compact: vi.fn(async () => {
        throw new Error('compaction unavailable');
      }),
    });
    const startupInput: KimiTUIStartupInput = {
      ...makeStartupInput(),
      cliOptions: { ...makeStartupInput().cliOptions, model: 'k2' },
    };
    const { driver, harness } = await makeDriver(lazySession, {}, startupInput);

    let resolveCreate!: (s: ReturnType<typeof makeSession>) => void;
    harness.createSession.mockImplementationOnce(
      () => new Promise((resolve) => { resolveCreate = resolve; }),
    );

    driver.handleUserInput('hello');
    await vi.waitFor(() => {
      expect(harness.createSession).toHaveBeenCalledTimes(1);
    });
    driver.handleUserInput('/compact');

    resolveCreate(lazySession);
    await vi.waitFor(() => {
      expect(lazySession.prompt).toHaveBeenCalledWith('hello', { promptId: expect.any(String) });
      expect(stripSgr(renderTranscript(driver))).toContain('compaction unavailable');
    });
    expect(driver.state.appState.streamingPhase).toBe('waiting');
    expect(driver.state.queuedMessages).toEqual([]);
  });

  it('drains locally queued prompts when a scheduled /compact is cleared without starting', async () => {
    const session = makeSession({
      compact: vi.fn(async () => ({ promptId: 'p_compact', acceptedAs: 'queue' as const })),
    });
    const { driver } = await makeDriver(session);
    driver.state.appState.streamingPhase = 'waiting';
    driver.handleUserInput('/compact');
    driver.handleUserInput('after compact');
    await vi.waitFor(() => expect(session.compact).toHaveBeenCalledTimes(1));

    const sendQueued = (item: QueuedMessage) => { driver.sendQueuedMessage(session, item); };
    driver.sessionEventHandler.handleEvent(
      { type: 'compaction.schedule_changed', agentId: 'main', sessionId: 'ses-1', promptId: 'p_compact' } as Event,
      sendQueued,
    );
    driver.sessionEventHandler.handleEvent(
      { type: 'turn.ended', agentId: 'main', sessionId: 'ses-1', turnId: 1, reason: 'completed', continuation: 'none' } as Event,
      sendQueued,
    );
    expect(driver.streamingUI.hasHeldContinuation()).toBe(true);
    expect(session.prompt).not.toHaveBeenCalled();

    driver.sessionEventHandler.handleEvent(
      { type: 'compaction.schedule_changed', agentId: 'main', sessionId: 'ses-1' } as Event,
      sendQueued,
    );

    await vi.waitFor(() => {
      expect(session.prompt).toHaveBeenCalledWith('after compact', { promptId: expect.any(String) });
    });
    expect(driver.state.scheduledCompaction).toBeUndefined();
    expect(driver.state.queuedMessages).toEqual([]);
  });

  it('keeps locally queued prompts held across a cancelled auto compaction while /compact is scheduled', async () => {
    const session = makeSession({
      compact: vi.fn(async () => ({ promptId: 'p_compact', acceptedAs: 'queue' as const })),
    });
    const { driver } = await makeDriver(session);
    driver.state.appState.streamingPhase = 'waiting';
    driver.handleUserInput('/compact');
    driver.handleUserInput('after compact');
    await vi.waitFor(() => expect(session.compact).toHaveBeenCalledWith({ instruction: undefined }));

    const sendQueued = (item: QueuedMessage) => { driver.sendQueuedMessage(session, item); };
    driver.sessionEventHandler.handleEvent(
      { type: 'compaction.schedule_changed', agentId: 'main', sessionId: 'ses-1', promptId: 'p_compact' } as Event,
      sendQueued,
    );
    driver.sessionEventHandler.handleEvent(
      { type: 'compaction.started', agentId: 'main', sessionId: 'ses-1', trigger: 'auto' } as Event,
      sendQueued,
    );
    driver.sessionEventHandler.handleEvent(
      { type: 'compaction.cancelled', agentId: 'main', sessionId: 'ses-1' } as Event,
      sendQueued,
    );
    expect(driver.state.queuedMessageDispatchPending).toBe(false);
    expect(session.prompt).not.toHaveBeenCalled();
    expect(driver.state.queuedMessages.map((m) => m.text)).toEqual(['after compact']);
  });

  it('keeps manual compaction independent of turn state and drains queued input', async () => {
    const { driver, session } = await makeDriver();
    const sendQueued = (item: QueuedMessage) => { driver.sendQueuedMessage(session, item); };
    driver.sessionEventHandler.handleEvent(
      { type: 'turn.ended', agentId: 'main', sessionId: 'ses-1', turnId: 41, reason: 'completed', continuation: 'none' } as Event,
      sendQueued,
    );
    expect(driver.state.appState.streamingPhase).toBe('idle');

    driver.sessionEventHandler.handleEvent(
      { type: 'compaction.started', agentId: 'main', sessionId: 'ses-1', trigger: 'manual' } as Event,
      sendQueued,
    );

    expect(driver.state.appState.isCompacting).toBe(true);
    expect(driver.state.appState.streamingPhase).toBe('idle');
    expect(driver.state.livePane.mode).toBe('idle');

    driver.handleUserInput('after compact');

    expect(session.prompt).not.toHaveBeenCalled();
    expect(driver.state.queuedMessages).toEqual([{ text: 'after compact', agentId: 'main' }]);

    driver.sessionEventHandler.handleEvent(
      {
        type: 'compaction.completed',
        agentId: 'main',
        sessionId: 'ses-1',
        result: { summary: 's', compactedCount: 1, tokensBefore: 10, tokensAfter: 5 },
      } as Event,
      sendQueued,
    );

    expect(driver.streamingUI.getTurnContext().turnId).toBeUndefined();
    expect(driver.state.appState.isCompacting).toBe(false);
    expect(driver.state.appState.streamingPhase).toBe('idle');
    expect(driver.state.livePane.mode).toBe('idle');

    await vi.waitFor(() => {
      expect(session.prompt).toHaveBeenCalledWith('after compact', { promptId: expect.any(String) });
    });
    expect(driver.state.appState.streamingPhase).toBe('waiting');
    expect(driver.state.queuedMessages).toEqual([]);
  });

  it('preserves the active turn across auto compaction', async () => {
    const { driver, session } = await makeDriver();
    const sendQueued = (item: QueuedMessage) => { driver.sendQueuedMessage(session, item); };
    driver.streamingUI.setTurnId('7');
    driver.state.appState.streamingPhase = 'composing';
    driver.state.livePane.mode = 'idle';

    driver.sessionEventHandler.handleEvent(
      { type: 'compaction.started', agentId: 'main', sessionId: 'ses-1', trigger: 'auto' } as Event,
      sendQueued,
    );

    expect(driver.state.appState.isCompacting).toBe(true);
    expect(driver.state.appState.streamingPhase).toBe('composing');
    expect(driver.state.livePane.mode).toBe('idle');

    driver.handleUserInput('queued during auto compaction');

    driver.sessionEventHandler.handleEvent(
      {
        type: 'compaction.completed',
        agentId: 'main',
        sessionId: 'ses-1',
        result: { summary: 's', compactedCount: 1, tokensBefore: 10, tokensAfter: 5 },
      } as Event,
      sendQueued,
    );

    expect(driver.state.appState.isCompacting).toBe(false);
    expect(driver.state.appState.streamingPhase).toBe('composing');
    expect(driver.streamingUI.getTurnContext().turnId).toBe('7');
    expect(session.prompt).not.toHaveBeenCalled();
    expect(driver.state.queuedMessages).toEqual([
      { text: 'queued during auto compaction', agentId: 'main' },
    ]);

    driver.sessionEventHandler.handleEvent(
      { type: 'turn.ended', agentId: 'main', sessionId: 'ses-1', turnId: 7, reason: 'completed', continuation: 'none' } as Event,
      sendQueued,
    );

    expect(driver.state.appState.streamingPhase).toBe('idle');
    expect(driver.state.livePane.mode).toBe('idle');
    expect(driver.streamingUI.getTurnContext().turnId).toBeUndefined();

    await vi.waitFor(() => {
      expect(session.prompt).toHaveBeenCalledWith('queued during auto compaction', { promptId: expect.any(String) });
    });
    expect(driver.state.appState.streamingPhase).toBe('waiting');
    expect(driver.state.queuedMessages).toEqual([]);
  });

  it('clears a stale turn id when a session request fails locally', async () => {
    const { driver } = await makeDriver();
    driver.streamingUI.setTurnId('stale');
    driver.state.appState.streamingPhase = 'waiting';

    driver.failSessionRequest('request failed');

    expect(driver.streamingUI.getTurnContext().turnId).toBeUndefined();
    expect(driver.state.appState.streamingPhase).toBe('idle');
    expect(driver.state.livePane.mode).toBe('idle');
  });

  it('clears a stale turn id when prompt occupancy recovery opens', async () => {
    const session = makeSession({
      prompt: vi.fn(async () => {
        throw new KimiError(ErrorCodes.SESSION_OCCUPIED, 'in use');
      }),
    });
    const { driver } = await makeDriver(session);

    driver.handleUserInput('hello');
    driver.streamingUI.setTurnId('stale');

    await vi.waitFor(() => {
      expect(driver.state.editorReplacementMounted).toBe(true);
    });
    expect(driver.streamingUI.getTurnContext().turnId).toBeUndefined();
    expect(driver.state.appState.streamingPhase).toBe('idle');
    expect(driver.state.livePane.mode).toBe('idle');
  });

  it('reports a failed compact request as an error instead of staying busy', async () => {
    const session = makeSession({
      compact: vi.fn(async () => {
        driver.state.appState.isCompacting = true;
        throw new Error('engine busy');
      }),
    });
    const { driver } = await makeDriver(session);
    const statusWrites = vi.spyOn(driver.state.terminal, 'setProgramStatus').mockImplementation(() => {});
    const rootStatus = () => statusWrites.mock.calls
      .findLast(([status]) => status.id === undefined)?.[0];

    driver.handleUserInput('/compact');

    await vi.waitFor(() => {
      expect(rootStatus()).toMatchObject({ state: 'error', message: 'engine busy' });
    });
    expect(driver.state.appState.isCompacting).toBe(false);
  });

  it('keeps a compaction failure after a cancellation event as an error', async () => {
    const { driver } = await makeDriver();
    const statusWrites = vi.spyOn(driver.state.terminal, 'setProgramStatus').mockImplementation(() => {});
    const rootStatus = () => statusWrites.mock.calls
      .findLast(([status]) => status.id === undefined)?.[0];

    driver.sessionEventHandler.handleEvent(
      { type: 'compaction.started', agentId: 'main', trigger: 'manual' } as Event,
      () => {},
    );
    driver.sessionEventHandler.handleEvent(
      { type: 'compaction.cancelled', agentId: 'main' } as Event,
      () => {},
    );
    driver.sessionEventHandler.handleEvent(
      { type: 'error', agentId: 'main', sessionId: 'ses-1', code: 'compaction.failed', message: 'summarizer failed' } as Event,
      () => {},
    );

    expect(rootStatus()?.state).toBe('error');
    expect(rootStatus()?.message).toContain('summarizer failed');
    expect(driver.state.appState.isCompacting).toBe(false);
  });

  it('reports an occupied compact rejection as an error', async () => {
    const session = makeSession({
      compact: vi.fn(async () => {
        throw new KimiError(ErrorCodes.SESSION_OCCUPIED, 'in use');
      }),
    });
    const { driver } = await makeDriver(session);
    const statusWrites = vi.spyOn(driver.state.terminal, 'setProgramStatus').mockImplementation(() => {});
    const rootStatus = () => statusWrites.mock.calls
      .findLast(([status]) => status.id === undefined)?.[0];

    driver.handleUserInput('/compact');

    await vi.waitFor(() => {
      expect(rootStatus()).toMatchObject({ state: 'error' });
      expect(rootStatus()?.message).toContain('in use');
    });
  });

  it('steers all locally queued prompts on Ctrl-S even when a /compact is scheduled', async () => {
    const session = makeSession({
      compact: vi.fn(async () => ({ promptId: 'p_compact', acceptedAs: 'queue' as const })),
    });
    const { driver } = await makeDriver(session);
    driver.state.appState.streamingPhase = 'waiting';
    driver.streamingUI.setTurnId('1');
    driver.handleUserInput('msg1');
    driver.handleUserInput('/compact foo');
    driver.handleUserInput('msg2');
    await vi.waitFor(() => expect(session.compact).toHaveBeenCalledTimes(1));

    driver.state.editor.onCtrlS?.();
    await vi.waitFor(() => expect(session.steer).toHaveBeenCalledTimes(1));

    expect(session.steer).toHaveBeenCalledWith('msg1\n\nmsg2', { promptId: expect.any(String) });
    await vi.waitFor(() => expect(driver.state.queuedMessages).toEqual([]));
  });

  it('clears settled background records after the steered turn ends', async () => {
    await withChildRecordEnvironment(async () => {
      const { driver, session } = await makeDriver();
      driver.state.appState.streamingPhase = 'waiting';
      driver.streamingUI.setTurnId('1');
      driver.handleUserInput('msg1');
      driver.sessionEventHandler.handleEvent(
        {
          sessionId: 'ses-1',
          agentId: 'main',
          type: 'background.task.terminated',
          info: {
            taskId: 'agent-done',
            kind: 'agent',
            agentId: 'agent-done',
            description: 'finished task',
            status: 'completed',
            startedAt: 0,
            endedAt: 1,
          },
        } as Event,
        (item) => {
          driver.sendQueuedMessage(session, item);
        },
      );
      const setProgramStatus = vi.spyOn(driver.state.terminal, 'setProgramStatus');

      driver.state.editor.onCtrlS?.();
      await new Promise((resolve) => setImmediate(resolve));

      expect(session.steer).toHaveBeenCalledWith('msg1', { promptId: expect.any(String) });
      expect(setProgramStatus).not.toHaveBeenCalledWith({ state: 'clear', id: expect.any(String) });

      driver.sessionEventHandler.handleEvent(
        { type: 'turn.ended', agentId: 'main', turnId: 1, reason: 'completed', continuation: 'none' } as Event,
        () => {},
      );
      expect(setProgramStatus).toHaveBeenCalledWith({ state: 'clear', id: expect.any(String) });
    });
  });

  it('steers nothing on Ctrl-S when only a /compact is scheduled', async () => {
    const session = makeSession({
      compact: vi.fn(async () => ({ promptId: 'p_compact', acceptedAs: 'queue' as const })),
    });
    const { driver } = await makeDriver(session);
    driver.state.appState.streamingPhase = 'waiting';
    driver.streamingUI.setTurnId('1');
    driver.handleUserInput('/compact');
    await vi.waitFor(() => expect(session.compact).toHaveBeenCalledTimes(1));

    driver.state.editor.onCtrlS?.();

    expect(session.steer).not.toHaveBeenCalled();
    expect(driver.state.queuedMessages).toEqual([]);
  });

  it('auto-steers all locally queued prompts when a WaitFor starts even with a scheduled /compact', async () => {
    const session = makeSession({
      compact: vi.fn(async () => ({ promptId: 'p_compact', acceptedAs: 'queue' as const })),
    });
    const { driver } = await makeDriver(session);
    driver.state.appState.streamingPhase = 'waiting';
    driver.handleUserInput('msg1');
    driver.handleUserInput('/compact foo');
    driver.handleUserInput('msg2');
    expect(driver.state.queuedMessages).toHaveLength(2);

    startWaitFor(driver);

    await vi.waitFor(() => expect(session.steer).toHaveBeenCalledTimes(1));
    expect(session.steer).toHaveBeenCalledWith('msg1\n\nmsg2', { promptId: expect.any(String) });
    await vi.waitFor(() => expect(driver.state.queuedMessages).toEqual([]));
  });

  it('shows the scheduled /compact status row without a steer hint when no prompts are queued', async () => {
    const session = makeSession({
      compact: vi.fn(async () => ({ promptId: 'p_compact', acceptedAs: 'queue' as const })),
    });
    const { driver } = await makeDriver(session);
    driver.state.appState.streamingPhase = 'waiting';

    driver.handleUserInput('/compact');
    await vi.waitFor(() => expect(session.compact).toHaveBeenCalledTimes(1));
    driver.sessionEventHandler.handleEvent(
      { type: 'compaction.schedule_changed', agentId: 'main', sessionId: 'ses-1', promptId: 'p_compact' } as Event,
      () => {},
    );

    const compactOnlyPane = driver.state.queueContainer.render(120).map(stripSgr).join('\n');
    expect(compactOnlyPane).toContain('Scheduled /compact after current turn');
    expect(compactOnlyPane).not.toContain('ctrl-s to steer immediately');
  });

  it('renders the scheduled /compact above steerable queued prompts', async () => {
    const session = makeSession({
      compact: vi.fn(async () => ({ promptId: 'p_compact', acceptedAs: 'queue' as const })),
    });
    const { driver } = await makeDriver(session);
    driver.state.appState.streamingPhase = 'waiting';

    driver.handleUserInput('/compact');
    driver.handleUserInput('plain note');
    await vi.waitFor(() => expect(session.compact).toHaveBeenCalledTimes(1));
    driver.sessionEventHandler.handleEvent(
      { type: 'compaction.schedule_changed', agentId: 'main', sessionId: 'ses-1', promptId: 'p_compact' } as Event,
      () => {},
    );

    const pane = driver.state.queueContainer.render(120).map(stripSgr).join('\n');
    expect(pane.indexOf('Scheduled /compact after current turn')).toBeLessThan(pane.indexOf('plain note'));
    expect(pane).toContain('ctrl-s to steer immediately');
  });

  it('cancels only the scheduled /compact on ESC once the turn is idle', async () => {
    const session = makeSession({
      compact: vi.fn(async () => ({ promptId: 'p_compact', acceptedAs: 'queue' as const })),
    });
    const { driver } = await makeDriver(session);
    driver.state.appState.streamingPhase = 'waiting';
    driver.handleUserInput('/compact');
    driver.handleUserInput('plain note');
    await vi.waitFor(() => expect(session.compact).toHaveBeenCalledTimes(1));

    const sendQueued = (item: QueuedMessage) => { driver.sendQueuedMessage(session, item); };
    driver.sessionEventHandler.handleEvent(
      { type: 'compaction.schedule_changed', agentId: 'main', sessionId: 'ses-1', promptId: 'p_compact' } as Event,
      sendQueued,
    );
    driver.sessionEventHandler.handleEvent(
      { type: 'turn.ended', agentId: 'main', sessionId: 'ses-1', turnId: 1, reason: 'completed', continuation: 'none' } as Event,
      sendQueued,
    );
    expect(driver.streamingUI.hasHeldContinuation()).toBe(true);

    driver.state.editor.onEscape?.();
    await vi.waitFor(() => expect(session.cancelCompaction).toHaveBeenCalledTimes(1));
    expect(session.cancel).not.toHaveBeenCalled();

    driver.sessionEventHandler.handleEvent(
      { type: 'compaction.schedule_changed', agentId: 'main', sessionId: 'ses-1' } as Event,
      sendQueued,
    );
    await vi.waitFor(() => {
      expect(session.prompt).toHaveBeenCalledWith('plain note', { promptId: expect.any(String) });
    });
  });

  it('recalls a scheduled /compact into the editor on up arrow and cancels it on the engine', async () => {
    const session = makeSession({
      compact: vi.fn(async () => ({ promptId: 'p_compact', acceptedAs: 'queue' as const })),
    });
    const { driver } = await makeDriver(session);
    driver.state.appState.streamingPhase = 'waiting';
    driver.handleUserInput('/compact bring it back');
    await vi.waitFor(() => expect(session.compact).toHaveBeenCalledTimes(1));
    driver.sessionEventHandler.handleEvent(
      { type: 'compaction.schedule_changed', agentId: 'main', sessionId: 'ses-1', promptId: 'p_compact', instruction: 'bring it back' } as Event,
      () => {},
    );

    expect(driver.state.editor.onUpArrowEmpty?.()).toBe(true);

    expect(driver.state.editor.getText()).toBe('/compact bring it back');
    expect(driver.state.scheduledCompaction).toBeUndefined();
    expect(driver.state.queuedMessages).toEqual([]);
    expect(session.cancelCompaction).toHaveBeenCalledTimes(1);
  });

  it('keeps the streaming turn state intact when /compact fails while busy', async () => {
    const session = makeSession({
      compact: vi.fn(async () => {
        throw new Error('COMPACTION_UNABLE');
      }),
    });
    const { driver } = await makeDriver(session);
    driver.state.appState.streamingPhase = 'waiting';
    driver.handleUserInput('next');
    driver.handleUserInput('/compact');

    await vi.waitFor(() => {
      expect(stripSgr(renderTranscript(driver))).toContain('COMPACTION_UNABLE');
    });
    expect(driver.state.appState.streamingPhase).toBe('waiting');
    expect(driver.state.queuedMessages.map((m) => m.text)).toEqual(['next']);
  });

  it('defers terminal completion notification until a scheduled /compact finishes when no prompts are queued', async () => {
    const session = makeSession({
      compact: vi.fn(async () => ({ promptId: 'p_compact', acceptedAs: 'queue' as const })),
    });
    const { driver } = await makeDriver(session);
    driver.state.appState.notifications = { ...driver.state.appState.notifications, enabled: true };
    driver.state.appState.streamingPhase = 'waiting';
    driver.streamingUI.setTurnId('1');
    driver.handleUserInput('/compact');
    await vi.waitFor(() => expect(session.compact).toHaveBeenCalledTimes(1));

    const sendQueued = (item: QueuedMessage) => { driver.sendQueuedMessage(session, item); };
    driver.sessionEventHandler.handleEvent(
      { type: 'compaction.schedule_changed', agentId: 'main', sessionId: 'ses-1', promptId: 'p_compact' } as Event,
      sendQueued,
    );
    driver.sessionEventHandler.handleEvent(
      { type: 'turn.ended', agentId: 'main', sessionId: 'ses-1', turnId: 1, reason: 'completed', continuation: 'none' } as Event,
      sendQueued,
    );
    expect(driver.state.terminalState.notificationKeys.size).toBe(0);
    expect(driver.state.appState.streamingPhase).toBe('waiting');

    driver.sessionEventHandler.handleEvent(
      { type: 'compaction.schedule_changed', agentId: 'main', sessionId: 'ses-1' } as Event,
      sendQueued,
    );
    driver.sessionEventHandler.handleEvent(
      { type: 'compaction.started', agentId: 'main', sessionId: 'ses-1', trigger: 'manual' } as Event,
      sendQueued,
    );
    driver.sessionEventHandler.handleEvent(
      {
        type: 'compaction.completed',
        agentId: 'main',
        sessionId: 'ses-1',
        result: { summary: 's', compactedCount: 1, tokensBefore: 10, tokensAfter: 5 },
      } as Event,
      sendQueued,
    );

    expect([...driver.state.terminalState.notificationKeys].some((key) => key.startsWith('turn-complete:'))).toBe(true);
    expect(driver.state.appState.streamingPhase).toBe('idle');
  });

  it('updates the scheduled /compact row when the engine publishes a new instruction', async () => {
    const { driver } = await makeDriver();
    driver.state.appState.streamingPhase = 'waiting';

    driver.sessionEventHandler.handleEvent(
      { type: 'compaction.schedule_changed', agentId: 'main', sessionId: 'ses-1', promptId: 'p_compact', instruction: 'first' } as Event,
      () => {},
    );
    expect(driver.state.queueContainer.render(120).map(stripSgr).join('\n')).toContain('Scheduled /compact after current turn: first');

    driver.sessionEventHandler.handleEvent(
      { type: 'compaction.schedule_changed', agentId: 'main', sessionId: 'ses-1', promptId: 'p_compact', instruction: 'second' } as Event,
      () => {},
    );
    expect(driver.state.queueContainer.render(120).map(stripSgr).join('\n')).toContain('Scheduled /compact after current turn: second');
  });

  it('clears a scheduled /compact when starting a new session', async () => {
    const { driver, session } = await makeDriver();
    driver.state.appState.streamingPhase = 'waiting';
    driver.sessionEventHandler.handleEvent(
      { type: 'compaction.schedule_changed', agentId: 'main', sessionId: 'ses-1', promptId: 'p_compact' } as Event,
      () => {},
    );
    expect(driver.state.scheduledCompaction).toEqual({ promptId: 'p_compact' });

    driver.state.appState.streamingPhase = 'idle';
    driver.handleUserInput('/new');

    await vi.waitFor(() => {
      expect(driver.state.scheduledCompaction).toBeUndefined();
    });
    expect(driver.state.queueContainer.render(120)).toEqual([]);
    expect(session.compact).not.toHaveBeenCalled();
  });

  it('steers fresh input while a goal is active even when the streaming phase is idle', async () => {
    const { driver, session } = await makeDriver();
    driver.state.appState.goal = makeActiveGoalSnapshot();

    driver.handleUserInput('hello mid-goal');

    expect(session.steer).toHaveBeenCalledWith('hello mid-goal');
    expect(session.prompt).not.toHaveBeenCalled();
    expect(driver.state.transcriptEntries).toEqual([
      expect.objectContaining({
        kind: 'user',
        content: 'hello mid-goal',
      }),
    ]);
  });

  it('clears settled records when a goal-active steer ends without a new turn start', async () => {
    await withChildRecordEnvironment(async () => {
      const { driver, session } = await makeDriver();
      driver.state.appState.goal = makeActiveGoalSnapshot();
      driver.state.appState.streamingPhase = 'idle';
      driver.streamingUI.setTurnId('1');
      driver.sessionEventHandler.handleEvent(
        {
          type: 'background.task.terminated',
          agentId: 'main',
          info: {
            taskId: 'agent-done',
            kind: 'agent',
            agentId: 'agent-done',
            description: 'finished task',
            status: 'completed',
            startedAt: 0,
            endedAt: 1,
          },
        } as Event,
        () => {},
      );
      const setProgramStatus = vi.spyOn(driver.state.terminal, 'setProgramStatus');

      driver.handleUserInput('hello mid-goal');
      await new Promise((resolve) => setImmediate(resolve));
      expect(session.steer).toHaveBeenCalledWith('hello mid-goal');
      expect(setProgramStatus).not.toHaveBeenCalledWith({ state: 'clear', id: expect.any(String) });

      driver.sessionEventHandler.handleEvent(
        { type: 'turn.ended', agentId: 'main', turnId: 1, reason: 'completed', continuation: 'none' } as Event,
        () => {},
      );
      expect(setProgramStatus).toHaveBeenCalledWith({ state: 'clear', id: expect.any(String) });
    });
  });

  it('does not mark a new session for cleanup when an old goal steer resolves', async () => {
    await withChildRecordEnvironment(async () => {
      const steer = pendingSteer();
      const { driver } = await makeDriver(steer.session);
      driver.state.appState.goal = makeActiveGoalSnapshot();
      driver.handleUserInput('old goal input');
      expect(steer.session.steer).toHaveBeenCalledWith('old goal input');

      (driver as any).session = makeSession();
      driver.sessionEventHandler.handleEvent(
        {
          type: 'background.task.terminated',
          agentId: 'main',
          info: {
            taskId: 'agent-new',
            kind: 'agent',
            agentId: 'agent-new',
            description: 'new session result',
            status: 'completed',
            startedAt: 0,
            endedAt: 1,
          },
        } as Event,
        () => {},
      );
      const setProgramStatus = vi.spyOn(driver.state.terminal, 'setProgramStatus');
      steer.resolve();
      await new Promise((resolve) => setImmediate(resolve));

      driver.sessionEventHandler.handleEvent(
        { type: 'turn.started', agentId: 'main', turnId: 1, origin: { kind: 'task', taskId: 'agent-new', status: 'completed', notificationId: 'n1' } } as Event,
        () => {},
      );
      driver.sessionEventHandler.handleEvent(
        { type: 'turn.ended', agentId: 'main', turnId: 1, reason: 'completed', continuation: 'none' } as Event,
        () => {},
      );
      expect(setProgramStatus).not.toHaveBeenCalledWith({ state: 'clear', id: expect.any(String) });
    });
  });

  it('steers fresh input into the running turn while tower mode is active', async () => {
    const { driver, session } = await makeDriver();
    driver.state.appState.towerMode = true;
    driver.state.appState.streamingPhase = 'waiting';

    driver.handleUserInput('second objective');

    expect(session.steer).toHaveBeenCalledWith('second objective', { promptId: expect.any(String) });
    expect(session.prompt).not.toHaveBeenCalled();
    await vi.waitFor(() => {
      expect(driver.state.queuedMessages).toEqual([]);
    });
    expect(driver.state.transcriptEntries).toEqual([
      expect.objectContaining({ kind: 'user', content: 'second objective' }),
    ]);
  });

  function waitForEvent(
    type: 'tool.call.started' | 'tool.updated' | 'tool.result',
    extra: Record<string, unknown> = {},
  ): Event {
    const base = { agentId: 'main', sessionId: 'ses-1', origin: 'loop', turnId: 1, toolCallId: 'call_wait' };
    if (type === 'tool.call.started') {
      return { type, ...base, name: 'TaskOutput', args: { timeout: 60 }, ...extra } as Event;
    }
    if (type === 'tool.updated') {
      return {
        type,
        ...base,
        taskId: 'task-wait',
        status: 'running',
        detached: false,
        fields: {
          status: 'Waiting 0s / 1m · 1 background task still running',
          statusReplace: true,
          wait: { elapsedS: 0, timeoutS: 60, runningCount: 1 },
        },
        ...extra,
      } as Event;
    }
    return { type, ...base, output: 'wait_status: timed_out', ...extra } as Event;
  }

  function startWaitFor(driver: MessageDriver, extra: Record<string, unknown> = {}): void {
    driver.sessionEventHandler.handleEvent(waitForEvent('tool.call.started', extra), () => {});
    driver.sessionEventHandler.handleEvent(waitForEvent('tool.updated', extra), () => {});
  }

  function pendingSteer(): { session: ReturnType<typeof makeSession>; resolve: () => void; reject: (error: Error) => void } {
    let resolve!: () => void;
    let reject!: (error: Error) => void;
    const session = makeSession({
      steer: vi.fn(
        () =>
          new Promise<void>((res, rej) => {
            resolve = res;
            reject = rej;
          }),
      ),
    });
    return { session, resolve: () => resolve(), reject: (error) => reject(error) };
  }

  it('steers fresh input into the running turn while a WaitFor call is running', async () => {
    const { driver, session } = await makeDriver();
    driver.state.appState.streamingPhase = 'waiting';
    startWaitFor(driver);

    driver.handleUserInput('stop waiting and check this');

    expect(session.steer).toHaveBeenCalledWith('stop waiting and check this', { promptId: expect.any(String) });
    expect(session.prompt).not.toHaveBeenCalled();
    await vi.waitFor(() => {
      expect(driver.state.queuedMessages).toEqual([]);
    });
  });

  it('steers messages queued before a WaitFor starts into the running turn', async () => {
    const { driver, session } = await makeDriver();
    driver.state.appState.streamingPhase = 'waiting';
    driver.handleUserInput('first note');
    driver.handleUserInput('second note');
    expect(driver.state.queuedMessages).toHaveLength(2);

    startWaitFor(driver);

    expect(session.steer).toHaveBeenCalledTimes(1);
    expect(session.steer).toHaveBeenCalledWith('first note\n\nsecond note', { promptId: expect.any(String) });
    await vi.waitFor(() => {
      expect(driver.state.queuedMessages).toEqual([]);
    });
  });

  it('refreshes an expired queued image upload before steering it into a WaitFor', async () => {
    const { driver, session } = await makeDriver();
    const imageStore = (driver as unknown as { imageStore: ImageAttachmentStore }).imageStore;
    const attachment = imageStore.addImage(
      new Uint8Array([0xaa, 0xbb]),
      'image/png',
      1,
      1,
      'file-expired',
      1,
    );
    driver.state.appState.streamingPhase = 'waiting';
    driver.state.queuedMessages.push({
      text: `describe ${attachment.placeholder}`,
      agentId: 'main',
      parts: [{ type: 'image_url', imageUrl: { url: 'kimi-file://file-expired' } }],
      imageAttachmentIds: [attachment.id],
    });

    startWaitFor(driver);

    expect(session.steer).toHaveBeenCalledTimes(1);
    const steered = JSON.stringify(vi.mocked(session.steer).mock.calls[0]);
    expect(steered).toContain('data:image/png;base64,qrs=');
    expect(steered).not.toContain('kimi-file://file-expired');
  });

  it('does not steer the queue for a WaitFor call that never starts waiting', async () => {
    const { driver, session } = await makeDriver();
    driver.state.appState.streamingPhase = 'waiting';
    driver.handleUserInput('queued note');

    driver.sessionEventHandler.handleEvent(waitForEvent('tool.call.started', { args: { timeout: 600 } }), () => {});
    driver.handleUserInput('typed while the call was rejected');
    driver.sessionEventHandler.handleEvent(waitForEvent('tool.result', { output: 'invalid arguments', isError: true }), () => {});

    expect(session.steer).not.toHaveBeenCalled();
    expect(driver.state.queuedMessages).toEqual([
      { text: 'queued note', agentId: 'main' },
      { text: 'typed while the call was rejected', agentId: 'main' },
    ]);
  });

  it('keeps the queue in place when steering it into a WaitFor fails', async () => {
    const steer = pendingSteer();
    const { driver } = await makeDriver(steer.session);
    driver.state.appState.streamingPhase = 'waiting';
    driver.handleUserInput('first note');
    driver.handleUserInput('second note');
    const queued = [...driver.state.queuedMessages];

    startWaitFor(driver);
    steer.reject(new Error('session closed'));

    await vi.waitFor(() => {
      expect(driver.state.transcriptEntries.filter((entry) => entry.kind === 'user')).toEqual([]);
    });
    expect(driver.state.queuedMessages).toEqual(queued);
  });

  it('keeps a queued video upload when steering it into a WaitFor fails', async () => {
    const steer = pendingSteer();
    const { driver, harness } = await makeDriver(steer.session);
    const imageStore = (driver as unknown as { imageStore: ImageAttachmentStore }).imageStore;
    const attachment = imageStore.addVideo('video/mp4', '/tmp/clip.mp4');
    imageStore.completeVideo(attachment, { fileId: 'file-v1' });
    driver.state.appState.streamingPhase = 'waiting';
    driver.handleUserInput(`describe ${attachment.placeholder}`);

    startWaitFor(driver);
    const promptId = (steer.session.steer.mock.calls[0] as [unknown, { promptId: string }] | undefined)?.[1].promptId;
    expect(promptId).toEqual(expect.any(String));
    driver.sessionEventHandler.handleEvent(
      {
        type: 'prompt.queued',
        agentId: 'main',
        sessionId: 'ses-1',
        promptId,
        content: [{ type: 'text', text: 'describe this video' }],
        queueLength: 1,
      } as unknown as Event,
      () => {},
    );
    expect(driver.state.queuedMessages).toEqual([]);
    steer.reject(new Error('session closed'));
    await (driver as unknown as { staging: { drain(): Promise<void> } }).staging.drain();
    driver.sessionEventHandler.handleEvent(
      { type: 'turn.ended', agentId: 'main', turnId: 1, reason: 'completed', continuation: 'none' } as Event,
      () => {},
    );
    await (driver as unknown as { staging: { drain(): Promise<void> } }).staging.drain();

    expect(harness.deleteFile).not.toHaveBeenCalledWith('file-v1');
  });

  it('keeps submission order when a WaitFor steer fails after later input was queued', async () => {
    const steer = pendingSteer();
    const { driver } = await makeDriver(steer.session);
    driver.state.appState.streamingPhase = 'waiting';
    startWaitFor(driver);

    driver.handleUserInput('check this first');
    driver.state.queuedMessages.push({ text: 'make build', agentId: 'main', mode: 'bash' });
    steer.reject(new Error('session closed'));

    await vi.waitFor(() => {
      expect(driver.state.transcriptEntries.filter((entry) => entry.kind === 'user')).toEqual([]);
    });
    expect(driver.state.queuedMessages).toEqual([
      { text: 'check this first', agentId: 'main' },
      { text: 'make build', agentId: 'main', mode: 'bash' },
    ]);
  });

  it('steers input typed while an earlier WaitFor steer is in flight once it succeeds', async () => {
    const steer = pendingSteer();
    const { driver } = await makeDriver(steer.session);
    driver.state.appState.streamingPhase = 'waiting';
    startWaitFor(driver);

    driver.handleUserInput('first');
    driver.handleUserInput('second');
    expect(steer.session.steer).toHaveBeenCalledTimes(1);
    steer.resolve();

    await vi.waitFor(() => {
      expect(steer.session.steer).toHaveBeenCalledTimes(2);
    });
    expect(steer.session.steer).toHaveBeenNthCalledWith(2, 'second', { promptId: expect.any(String) });
    expect(driver.state.queuedMessages).toEqual([{ text: 'second', agentId: 'main' }]);
  });

  it('drains input queued behind a steer that succeeds after the turn ended', async () => {
    const steer = pendingSteer();
    const { driver, session } = await makeDriver(steer.session);
    driver.state.appState.streamingPhase = 'waiting';
    driver.handleUserInput('earlier note');
    startWaitFor(driver);
    driver.state.queuedMessages.push({ text: 'later note', agentId: 'main' });

    driver.sessionEventHandler.handleEvent(
      { type: 'turn.ended', agentId: 'main', turnId: 1, reason: 'completed', continuation: 'none' } as Event,
      () => {},
    );
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(session.prompt).not.toHaveBeenCalled();

    steer.resolve();

    await vi.waitFor(() => {
      expect(session.prompt).toHaveBeenCalledTimes(1);
    });
    expect(vi.mocked(session.prompt).mock.calls[0]?.[0]).toBe('later note');
  });

  it('does not offer Ctrl-S in the queue pane while a queue steer is in flight', async () => {
    const steer = pendingSteer();
    const { driver } = await makeDriver(steer.session);
    driver.state.appState.streamingPhase = 'waiting';
    driver.handleUserInput('queued note');
    expect(stripSgr(driver.state.queueContainer.render(120).join('\n'))).toContain(
      'ctrl-s to steer immediately',
    );

    startWaitFor(driver);

    expect(stripSgr(driver.state.queueContainer.render(120).join('\n'))).not.toContain(
      'ctrl-s to steer immediately',
    );
  });

  it('holds the queue behind an in-flight WaitFor steer across turn end', async () => {
    const steer = pendingSteer();
    const { driver, session } = await makeDriver(steer.session);
    driver.state.appState.streamingPhase = 'waiting';
    driver.handleUserInput('earlier note');
    startWaitFor(driver);
    driver.state.queuedMessages.push({ text: 'later note', agentId: 'main' });

    driver.sessionEventHandler.handleEvent(
      { type: 'turn.ended', agentId: 'main', turnId: 1, reason: 'cancelled', continuation: 'none' } as Event,
      () => {},
    );
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(session.prompt).not.toHaveBeenCalled();

    steer.reject(new Error('turn cancelled'));

    await vi.waitFor(() => {
      expect(session.prompt).toHaveBeenCalledTimes(1);
    });
    expect(vi.mocked(session.prompt).mock.calls[0]?.[0]).toBe('earlier note');
    expect(driver.state.queuedMessages).toEqual([{ text: 'later note', agentId: 'main' }]);
  });

  it('dispatches failed WaitFor input with its media right away when the turn ended meanwhile', async () => {
    const steer = pendingSteer();
    const { driver, harness, session } = await makeDriver(steer.session);
    const imageStore = (driver as unknown as { imageStore: ImageAttachmentStore }).imageStore;
    const attachment = imageStore.addVideo('video/mp4', '/tmp/clip.mp4');
    imageStore.completeVideo(attachment, { fileId: 'file-v1' });
    driver.state.appState.streamingPhase = 'waiting';
    startWaitFor(driver);
    driver.handleUserInput(`describe ${attachment.placeholder}`);

    driver.sessionEventHandler.handleEvent(
      { type: 'turn.ended', agentId: 'main', turnId: 1, reason: 'cancelled', continuation: 'none' } as Event,
      () => {},
    );
    expect(harness.deleteFile).not.toHaveBeenCalledWith('file-v1');
    steer.reject(new Error('turn cancelled'));

    await vi.waitFor(() => {
      expect(session.prompt).toHaveBeenCalledTimes(1);
    });
    const parts = vi.mocked(session.prompt).mock.calls[0]?.[0] as Array<{ type: string; videoUrl?: { url: string } }>;
    expect(parts).toContainEqual({ type: 'video_url', videoUrl: { url: 'kimi-file://file-v1' } });
    await (driver as unknown as { staging: { drain(): Promise<void> } }).staging.drain();
    expect(harness.deleteFile).not.toHaveBeenCalledWith('file-v1');
    expect(driver.state.queuedMessages).toEqual([]);
  });

  describe('steer-draft delivery', () => {
    const occupied = (): KimiError => new KimiError(ErrorCodes.SESSION_OCCUPIED, 'in use');
    type Picker = { handleInput(data: string): void; render(width: number): readonly string[] };
    const picker = (driver: MessageDriver): Picker => driver.state.editorContainer.children[0] as Picker;
    const userEntries = (driver: MessageDriver) =>
      driver.state.transcriptEntries.filter((entry) => entry.kind === 'user');

    async function reviewSkillDriver(overrides: Record<string, unknown> = {}) {
      const session = makeSession({
        listSkills: vi.fn(async () => [
          { name: 'review', description: 'Review skill', path: '/tmp/review', source: 'user' },
        ]),
        ...overrides,
      });
      const made = await makeDriver(session);
      await (
        made.driver as unknown as { refreshSkillCommands(s: unknown): Promise<void> }
      ).refreshSkillCommands(session);
      return made;
    }

    it('steers only the draft and leaves queued messages in place', async () => {
      const { driver, session } = await makeDriver();
      driver.state.appState.streamingPhase = 'waiting';
      driver.handleUserInput('queued note');

      driver.handleUserInput('look at the failing test first', 'steer-draft');

      expect(session.steer).toHaveBeenCalledExactlyOnceWith('look at the failing test first');
      await vi.waitFor(() => {
        expect(userEntries(driver)).toEqual([
          expect.objectContaining({ content: 'look at the failing test first' }),
        ]);
      });
      expect(driver.state.queuedMessages).toEqual([{ text: 'queued note', agentId: 'main' }]);
      expect(session.prompt).not.toHaveBeenCalled();
    });

    it('steers only the draft in tower mode instead of the whole queue', async () => {
      const steer = pendingSteer();
      const { driver } = await makeDriver(steer.session);
      driver.state.appState.towerMode = true;
      driver.state.appState.streamingPhase = 'waiting';
      driver.state.queuedMessages = [{ text: 'queued objective', agentId: 'main' }];

      driver.handleUserInput('draft objective', 'steer-draft');
      steer.resolve();

      await new Promise((resolve) => setTimeout(resolve, 0));
      expect(steer.session.steer).toHaveBeenCalledExactlyOnceWith('draft objective');
      expect(driver.state.queuedMessages).toEqual([{ text: 'queued objective', agentId: 'main' }]);
    });

    it('steers draft media and keeps the upload until the turn that takes it ends', async () => {
      const { driver, session, harness } = await makeDriver();
      const imageStore = (driver as unknown as { imageStore: ImageAttachmentStore }).imageStore;
      const attachment = stagedImage(imageStore, 'file-draft');
      driver.state.appState.streamingPhase = 'waiting';
      driver.streamingUI.setTurnId('7');

      driver.handleUserInput(`check ${attachment.placeholder}`, 'steer-draft');

      expect(session.steer).toHaveBeenCalledWith([
        { type: 'text', text: 'check ' },
        { type: 'image_url', imageUrl: { url: 'kimi-file://file-draft' } },
      ], { promptId: expect.any(String) });
      driver.sessionEventHandler.handleEvent(
        { type: 'turn.ended', agentId: 'main', turnId: 7, reason: 'completed', continuation: 'none' } as Event,
        () => {},
      );
      emitTurn(driver, 8, undefined, 'another-prompt');
      await settleStaging(driver);
      expect(harness.deleteFile).not.toHaveBeenCalled();

      emitTurn(driver, 9, undefined, steeredPromptId(session));
      await vi.waitFor(() => {
        expect(harness.deleteFile).toHaveBeenCalledExactlyOnceWith('file-draft');
      });
      expect(driver.state.queuedMessages).toEqual([]);
    });

    it('steers a skill draft through promptWithSkills', async () => {
      const { driver, session } = await reviewSkillDriver();
      driver.state.appState.streamingPhase = 'waiting';

      driver.handleUserInput('/skill:review src/app.ts', 'steer-draft');

      await vi.waitFor(() => {
        expect(session.promptWithSkills).toHaveBeenCalledWith(
          '/skill:review src/app.ts',
          [{ name: 'review', args: 'src/app.ts' }],
          { steerIfActive: true, promptId: expect.any(String) },
        );
      });
      expect(session.steer).not.toHaveBeenCalled();
      expect(driver.state.queuedMessages).toEqual([]);
    });

    it('steers an unknown slash command as a plain message', async () => {
      const { driver, session } = await makeDriver();
      driver.state.appState.streamingPhase = 'waiting';

      driver.handleUserInput('/foo bar', 'steer-draft');

      await vi.waitFor(() => {
        expect(session.steer).toHaveBeenCalledExactlyOnceWith('/foo bar');
      });
      expect(driver.state.queuedMessages).toEqual([]);
    });

    it('queues the draft with an error when the steer fails', async () => {
      const session = makeSession({
        steer: vi.fn(async () => {
          throw new Error('network down');
        }),
      });
      const { driver } = await makeDriver(session);
      driver.state.appState.streamingPhase = 'waiting';
      driver.streamingUI.setTurnId('1');

      driver.handleUserInput('look here', 'steer-draft');

      await vi.waitFor(() => {
        expect(driver.state.queuedMessages).toEqual([{ text: 'look here', agentId: 'main' }]);
      });
      expect(stripSgr(renderTranscript(driver))).toContain('Failed to steer: network down');
      expect(userEntries(driver)).toEqual([]);
    });

    it('keeps submission order when a draft steer fails after later input was queued', async () => {
      const steer = pendingSteer();
      const { driver } = await makeDriver(steer.session);
      driver.state.appState.streamingPhase = 'waiting';
      driver.streamingUI.setTurnId('1');
      driver.handleUserInput('queued before');

      driver.handleUserInput('first draft', 'steer-draft');
      driver.handleUserInput('second draft', 'steer-draft');
      expect(steer.session.steer).toHaveBeenCalledOnce();
      steer.reject(new Error('network down'));

      await vi.waitFor(() => {
        expect(driver.state.queuedMessages).toEqual([
          { text: 'queued before', agentId: 'main' },
          { text: 'first draft', agentId: 'main' },
          { text: 'second draft', agentId: 'main' },
        ]);
      });
    });

    it('shows a failed skill draft once after it is requeued and dispatched with its media', async () => {
      vi.stubEnv('KIMI_CODE_HOME', await makeTempHome());
      const promptWithSkills = vi
        .fn(async (_input: unknown, _skills: unknown, _options?: unknown) => {})
        .mockRejectedValueOnce(new Error('network down'));
      const { driver, session } = await reviewSkillDriver({ promptWithSkills });
      const imageStore = (driver as unknown as { imageStore: ImageAttachmentStore }).imageStore;
      const attachment = imageStore.addImage(new Uint8Array([0xaa, 0xbb]), 'image/png', 1, 1);
      driver.state.appState.streamingPhase = 'waiting';
      driver.streamingUI.setTurnId('1');
      const text = `/skill:review ${attachment.placeholder}`;

      driver.handleUserInput(text, 'steer-draft');

      await vi.waitFor(() => {
        expect(driver.state.queuedMessages).toHaveLength(1);
      });
      expect(userEntries(driver)).toEqual([]);
      driver.sessionEventHandler.handleEvent(
        { type: 'turn.ended', agentId: 'main', turnId: 1, reason: 'completed', continuation: 'none' } as Event,
        (item) => {
          driver.sendQueuedMessage(session, item);
        },
      );

      await vi.waitFor(() => {
        expect(promptWithSkills).toHaveBeenCalledTimes(2);
      });
      const skills = promptWithSkills.mock.calls[1]?.[1] as Array<{ args?: string }>;
      const staged = /Attached image file: (.+)$/.exec(skills[0]?.args ?? '')?.[1];
      expect(staged !== undefined && existsSync(staged)).toBe(true);
      expect(userEntries(driver)).toEqual([expect.objectContaining({ content: text })]);
    });

    it('gives an occupied draft back to the editor without queueing it', async () => {
      const session = makeSession({ steer: vi.fn(async () => {}).mockRejectedValueOnce(occupied()) });
      const { driver } = await makeDriver(session);
      driver.state.appState.streamingPhase = 'waiting';
      driver.streamingUI.setTurnId('1');

      driver.handleUserInput('look here', 'steer-draft');
      await vi.waitFor(() => {
        expect(stripSgr(picker(driver).render(80).join(' '))).toContain('Session in use');
      });
      picker(driver).handleInput('\u001B[B');
      picker(driver).handleInput('\r');

      await vi.waitFor(() => {
        expect(driver.state.editor.getText()).toBe('look here');
      });
      expect(driver.state.queuedMessages).toEqual([]);
      expect(userEntries(driver)).toEqual([]);
      expect(session.steer).toHaveBeenCalledOnce();
    });

    it('retries an occupied draft steer', async () => {
      const session = makeSession({ steer: vi.fn(async () => {}).mockRejectedValueOnce(occupied()) });
      const { driver } = await makeDriver(session);
      driver.state.appState.streamingPhase = 'waiting';
      driver.streamingUI.setTurnId('1');

      driver.handleUserInput('look here', 'steer-draft');
      await vi.waitFor(() => {
        expect(stripSgr(picker(driver).render(80).join(' '))).toContain('Session in use');
      });
      picker(driver).handleInput('\r');

      await vi.waitFor(() => {
        expect(session.steer).toHaveBeenCalledTimes(2);
      });
      expect(session.steer).toHaveBeenLastCalledWith('look here');
      await vi.waitFor(() => {
        expect(userEntries(driver)).toEqual([expect.objectContaining({ content: 'look here' })]);
      });
      expect(driver.state.queuedMessages).toEqual([]);
    });

    it('steers input queued in tower mode while the draft was in flight once it lands', async () => {
      const steer = pendingSteer();
      const { driver } = await makeDriver(steer.session);
      driver.state.appState.towerMode = true;
      driver.state.appState.streamingPhase = 'waiting';

      driver.handleUserInput('draft objective', 'steer-draft');
      driver.handleUserInput('next objective');
      expect(driver.state.queuedMessages).toEqual([{ text: 'next objective', agentId: 'main' }]);
      steer.resolve();

      await vi.waitFor(() => {
        expect(steer.session.steer).toHaveBeenCalledTimes(2);
      });
      expect(steer.session.steer).toHaveBeenNthCalledWith(2, 'next objective', { promptId: expect.any(String) });
    });

    it('lets the /btw panel take the draft instead of steering', async () => {
      const { driver, session } = await makeDriver();
      driver.handleUserInput('/btw');
      await vi.waitFor(() => {
        expect(session.startBtw).toHaveBeenCalledWith();
      });
      driver.state.appState.streamingPhase = 'waiting';

      driver.handleUserInput('what are you doing?', 'steer-draft');

      await vi.waitFor(() => {
        expect(session.prompt).toHaveBeenCalledWith('what are you doing?');
      });
      expect(session.steer).not.toHaveBeenCalled();
      expect(driver.state.queuedMessages).toEqual([]);
    });

    it('lets the idle cache hint intercept the draft instead of steering', async () => {
      const { driver, session } = await makeDriver();
      driver.state.appState.availableModels = {
        k2: { model: 'example-model', provider: 'example-provider', maxContextSize: 100 },
      };
      driver.state.appState.availableProviders = {
        'example-provider': { type: 'kimi', oauth: { key: 'kimi-code', storage: 'file' } },
      };
      driver.state.appState.contextTokens = 150000;
      const peek = vi.spyOn(cacheHintConfig, 'peekCacheHintConfig').mockReturnValue({
        version: 1,
        config: { 'example-model': { min_tokens_to_hint: 100000, cache_duration: 600 } },
      });
      (driver as unknown as { cacheHint: { recordActivity(): void } }).cacheHint.recordActivity();
      const now = vi.spyOn(Date, 'now').mockReturnValue(Date.now() + 1200_000);
      try {
        driver.handleUserInput('hello again', 'steer-draft');

        expect(driver.state.editorContainer.children[0]).toBeInstanceOf(CacheHintDialogComponent);
        expect(session.steer).not.toHaveBeenCalled();
        expect(session.prompt).not.toHaveBeenCalled();
      } finally {
        now.mockRestore();
        peek.mockRestore();
      }
    });

    describe('through the editor keys', () => {
      const CTRL_ENTER = '\u001B[13;5u';
      const CTRL_Q = '\u0011';

      async function busyDriver(followUpBehavior: FollowUpBehavior | undefined) {
        const made = await makeDriver();
        made.driver.state.appState.followUpBehavior = followUpBehavior;
        made.driver.state.appState.streamingPhase = 'waiting';
        made.driver.handleUserInput('queued note');
        return made;
      }

      function press(driver: MessageDriver, text: string, key: string): void {
        driver.state.editor.setText(text);
        driver.state.editor.handleInput(key);
      }

      it.each([
        [undefined, '\r'],
        ['queue', '\r'],
        ['queue', CTRL_Q],
        ['steer', CTRL_ENTER],
        ['steer', CTRL_Q],
      ] as const)('with follow_up_behavior %s, %j queues behind the running turn', async (followUpBehavior, key) => {
        const { driver, session } = await busyDriver(followUpBehavior);

        press(driver, 'next step', key);
        await new Promise((resolve) => setImmediate(resolve));

        expect(session.steer).not.toHaveBeenCalled();
        expect(driver.state.queuedMessages.map((message) => message.text)).toEqual(['queued note', 'next step']);
      });

      it.each([
        [undefined, CTRL_ENTER],
        ['queue', CTRL_ENTER],
        ['steer', '\r'],
      ] as const)('with follow_up_behavior %s, %j steers only the draft', async (followUpBehavior, key) => {
        const { driver, session } = await busyDriver(followUpBehavior);

        press(driver, 'next step', key);

        expect(session.steer).toHaveBeenCalledExactlyOnceWith('next step');
        await Promise.resolve();
        expect(driver.state.queuedMessages).toEqual([{ text: 'queued note', agentId: 'main' }]);
      });

      it.each([
        ['queue', CTRL_Q],
        ['steer', CTRL_Q],
        ['steer', CTRL_ENTER],
      ] as const)('with follow_up_behavior %s, %j queues in tower mode instead of steering', async (followUpBehavior, key) => {
        const { driver, session } = await makeDriver();
        driver.state.appState.followUpBehavior = followUpBehavior;
        driver.state.appState.towerMode = true;
        driver.state.appState.streamingPhase = 'waiting';

        press(driver, 'after this turn', key);
        await new Promise((resolve) => setImmediate(resolve));

        expect(session.steer).not.toHaveBeenCalled();
        expect(driver.state.queuedMessages.map((message) => message.text)).toEqual(['after this turn']);
      });

      it('queues tower Enter behind a message queued with Ctrl-Q', async () => {
        const { driver, session } = await makeDriver();
        driver.state.appState.towerMode = true;
        driver.state.appState.streamingPhase = 'waiting';

        press(driver, 'after this turn', CTRL_Q);
        press(driver, 'next objective', '\r');
        await new Promise((resolve) => setImmediate(resolve));

        expect(session.steer).not.toHaveBeenCalled();
        expect(driver.state.queuedMessages.map((message) => message.text)).toEqual(['after this turn', 'next objective']);
      });

      it('keeps a message queued with Ctrl-Q in tower mode once an in-flight draft steer lands', async () => {
        const steer = pendingSteer();
        const { driver } = await makeDriver(steer.session);
        driver.state.appState.towerMode = true;
        driver.state.appState.streamingPhase = 'waiting';

        press(driver, 'draft objective', CTRL_ENTER);
        press(driver, 'after this turn', CTRL_Q);
        steer.resolve();
        await new Promise((resolve) => setTimeout(resolve, 0));

        expect(steer.session.steer).toHaveBeenCalledExactlyOnceWith('draft objective');
        expect(driver.state.queuedMessages.map((message) => message.text)).toEqual(['after this turn']);
      });

      it('steers a message queued with Ctrl-Q when Ctrl-S is pressed in tower mode', async () => {
        const { driver, session } = await makeDriver();
        driver.state.appState.towerMode = true;
        driver.state.appState.streamingPhase = 'waiting';

        press(driver, 'after this turn', CTRL_Q);
        driver.state.editor.handleInput('\u0013');

        expect(session.steer).toHaveBeenCalledExactlyOnceWith('after this turn', { promptId: expect.any(String) });
      });

      it.each([undefined, 'queue'] as const)('keeps tower Enter steering the queue with follow_up_behavior %s', async (followUpBehavior) => {
        const { driver, session } = await makeDriver();
        driver.state.appState.followUpBehavior = followUpBehavior;
        driver.state.appState.towerMode = true;
        driver.state.appState.streamingPhase = 'waiting';
        driver.state.queuedMessages = [{ text: 'queued objective', agentId: 'main' }];

        press(driver, 'next objective', '\r');

        expect(session.steer).toHaveBeenCalledExactlyOnceWith('queued objective\n\nnext objective', { promptId: expect.any(String) });
        await vi.waitFor(() => {
          expect(driver.state.queuedMessages).toEqual([]);
        });
      });

      it.each(['\r', CTRL_ENTER, CTRL_Q])('sends %j straight away while idle in steer mode', async (key) => {
        const { driver, session } = await makeDriver();
        driver.state.appState.followUpBehavior = 'steer';

        press(driver, 'hello', key);

        expect(session.prompt).toHaveBeenCalledOnce();
        expect(session.prompt.mock.calls[0]?.[0]).toBe('hello');
        expect(session.steer).not.toHaveBeenCalled();
      });

      it.each([true, false])(
        'describes the submit keys in /help after the chosen behavior (Ctrl-Enter recognized: %s)',
        async (ctrlEnterRecognized) => {
          const { driver } = await makeDriver();
          driver.state.appState.followUpBehavior = 'steer';
          setKittyProtocolActive(ctrlEnterRecognized);

          try {
            driver.handleUserInput('/help');

            await vi.waitFor(() => {
              expect(driver.state.editorContainer.render(120).map(stripSgr)).toContainEqual(
                expect.stringMatching(/^\s+Enter\s+Submit; steers into the running turn$/),
              );
            });
            const lines = driver.state.editorContainer.render(120).map(stripSgr);
            expect(lines).toContainEqual(expect.stringMatching(/^\s+Ctrl-Q\s+Submit; queues while Kimi is working$/));
            expect(lines.some((line) => /^\s+Ctrl-Enter\s+Submit; queues while Kimi is working$/.test(line))).toBe(
              ctrlEnterRecognized,
            );
          } finally {
            setKittyProtocolActive(false);
          }
        },
      );
    });

    describe('falls back to the plain Enter path', () => {
      type Setup = (driver: MessageDriver) => void;
      const busy: Setup = (driver) => {
        driver.state.appState.streamingPhase = 'waiting';
      };
      const cases: ReadonlyArray<readonly [string, Setup, string]> = [
        ['while a shell command runs', (driver) => { driver.state.appState.streamingPhase = 'shell'; }, 'note'],
        ['while compacting', (driver) => { busy(driver); driver.state.appState.isCompacting = true; }, 'note'],
      ];

      it.each(cases)('%s', async (_label, setup, text) => {
        const run = async (delivery: FollowUpDelivery) => {
          const { driver, session } = await makeDriver();
          setup(driver);
          driver.handleUserInput(text, delivery);
          await new Promise((resolve) => setImmediate(resolve));
          return {
            queued: driver.state.queuedMessages,
            steer: session.steer.mock.calls,
            prompt: session.prompt.mock.calls,
          };
        };

        const steered = await run('steer-draft');
        expect(steered).toEqual(await run('default'));
        expect(steered.steer).toEqual([]);
        expect(steered.queued).toHaveLength(1);
      });

      it('for /compact while streaming', async () => {
        const run = async (delivery: FollowUpDelivery) => {
          const { driver, session } = await makeDriver();
          busy(driver);
          driver.handleUserInput('/compact', delivery);
          await new Promise((resolve) => setImmediate(resolve));
          return {
            queued: driver.state.queuedMessages,
            steer: session.steer.mock.calls,
            prompt: session.prompt.mock.calls,
            compact: session.compact.mock.calls,
          };
        };

        const steered = await run('steer-draft');
        expect(steered).toEqual(await run('default'));
        expect(steered.steer).toEqual([]);
        expect(steered.prompt).toEqual([]);
        expect(steered.queued).toEqual([]);
        expect(steered.compact).toEqual([[{ instruction: undefined }]]);
      });

      it('in bash mode', async () => {
        const { driver, session } = await makeDriver();
        busy(driver);
        driver.state.appState.inputMode = 'bash';
        driver.state.editor.inputMode = 'bash';

        driver.handleUserInput('ls', 'steer-draft');

        expect(session.steer).not.toHaveBeenCalled();
        expect(driver.state.queuedMessages).toEqual([{ text: 'ls', agentId: 'main', mode: 'bash' }]);
      });

      it('while an earlier draft steer is in flight', async () => {
        const steer = pendingSteer();
        const { driver } = await makeDriver(steer.session);
        busy(driver);

        driver.handleUserInput('first', 'steer-draft');
        driver.handleUserInput('second', 'steer-draft');

        expect(steer.session.steer).toHaveBeenCalledExactlyOnceWith('first');
        expect(driver.state.queuedMessages).toEqual([{ text: 'second', agentId: 'main' }]);
        steer.resolve();
        await vi.waitFor(() => {
          expect(userEntries(driver)).toEqual([expect.objectContaining({ content: 'first' })]);
        });
        expect(driver.state.queuedMessages).toEqual([{ text: 'second', agentId: 'main' }]);
      });

      it('while idle', async () => {
        const { driver, session } = await makeDriver();

        driver.handleUserInput('hello', 'steer-draft');

        expect(session.prompt).toHaveBeenCalledOnce();
        expect(session.prompt.mock.calls[0]?.[0]).toBe('hello');
        expect(session.steer).not.toHaveBeenCalled();
      });
    });
  });

  it('drops failed WaitFor input when the session changed meanwhile', async () => {
    const steer = pendingSteer();
    const { driver } = await makeDriver(steer.session);
    driver.state.appState.streamingPhase = 'waiting';
    startWaitFor(driver);
    driver.handleUserInput('for the old session');

    const next = makeSession();
    (driver as unknown as { resetSessionRuntime(): void }).resetSessionRuntime();
    (driver as unknown as { session: unknown }).session = next;
    steer.reject(new Error('session closed'));
    await new Promise((resolve) => setTimeout(resolve, 0));

    expect(driver.state.queuedMessages).toEqual([]);
    expect(next.prompt).not.toHaveBeenCalled();
  });

  it('keeps a queue with a bash command queued when a WaitFor starts', async () => {
    const { driver, session } = await makeDriver();
    driver.state.appState.streamingPhase = 'waiting';
    driver.state.queuedMessages = [
      { text: 'note', agentId: 'main' },
      { text: 'make build', agentId: 'main', mode: 'bash' },
    ];

    startWaitFor(driver);

    expect(session.steer).not.toHaveBeenCalled();
    expect(driver.state.queuedMessages).toHaveLength(2);
  });

  it('leaves queued messages alone when a tool other than WaitFor reports progress', async () => {
    const { driver, session } = await makeDriver();
    driver.state.appState.streamingPhase = 'waiting';
    driver.handleUserInput('queued note');

    startWaitFor(driver, { toolCallId: 'call_bash', name: 'Bash', args: { command: 'sleep 5' } });

    expect(session.steer).not.toHaveBeenCalled();
    expect(driver.state.queuedMessages).toEqual([{ text: 'queued note', agentId: 'main' }]);
  });

  it('queues input again once the WaitFor call has returned', async () => {
    const { driver, session } = await makeDriver();
    driver.state.appState.streamingPhase = 'waiting';
    startWaitFor(driver);
    driver.sessionEventHandler.handleEvent(waitForEvent('tool.result'), () => {});

    driver.handleUserInput('after the wait');

    expect(session.steer).not.toHaveBeenCalled();
    expect(driver.state.queuedMessages).toEqual([{ text: 'after the wait', agentId: 'main' }]);
  });

  it('queues input while only a subagent is running WaitFor', async () => {
    const { driver, session } = await makeDriver();
    driver.state.appState.streamingPhase = 'waiting';
    startWaitFor(driver, { agentId: 'agent-child', toolCallId: 'call_child_wait' });

    driver.handleUserInput('main agent is busy');

    expect(session.steer).not.toHaveBeenCalled();
    expect(driver.state.queuedMessages).toEqual([{ text: 'main agent is busy', agentId: 'main' }]);
  });

  it('prompts immediately while tower mode is active and the session is idle', async () => {
    const { driver, session } = await makeDriver();
    driver.state.appState.towerMode = true;

    driver.handleUserInput('first objective');

    expect(session.prompt).toHaveBeenCalledWith('first objective', { promptId: expect.any(String) });
    expect(session.steer).not.toHaveBeenCalled();
  });

  it('queues input while tower mode is active but a foreground shell command is running', async () => {
    const { driver, session } = await makeDriver();
    driver.state.appState.towerMode = true;
    driver.state.appState.streamingPhase = 'shell';

    driver.handleUserInput('objective during shell');

    expect(session.steer).not.toHaveBeenCalled();
    expect(session.prompt).not.toHaveBeenCalled();
    expect(driver.state.queuedMessages).toEqual([
      { text: 'objective during shell', agentId: 'main' },
    ]);
  });

  it('queues input while tower mode is active but compaction is running', async () => {
    const { driver, session } = await makeDriver();
    driver.state.appState.towerMode = true;
    driver.state.appState.streamingPhase = 'waiting';
    driver.state.appState.isCompacting = true;

    driver.handleUserInput('objective during compaction');

    expect(session.steer).not.toHaveBeenCalled();
    expect(session.prompt).not.toHaveBeenCalled();
    expect(driver.state.queuedMessages).toEqual([
      { text: 'objective during compaction', agentId: 'main' },
    ]);
  });

  it('steers the compaction backlog ahead of fresh input once compaction ends mid-turn', async () => {
    const { driver, session } = await makeDriver();
    driver.state.appState.towerMode = true;
    driver.state.appState.streamingPhase = 'waiting';
    driver.state.appState.isCompacting = true;
    driver.handleUserInput('objective one');
    expect(driver.state.queuedMessages).toHaveLength(1);

    driver.state.appState.isCompacting = false;
    driver.handleUserInput('objective two');

    expect(session.steer).toHaveBeenCalledWith('objective one\n\nobjective two', { promptId: expect.any(String) });
    expect(session.prompt).not.toHaveBeenCalled();
    await vi.waitFor(() => {
      expect(driver.state.queuedMessages).toEqual([]);
    });
  });

  it('queues fresh input behind a non-steerable backlog instead of jumping ahead', async () => {
    const { driver, session } = await makeDriver();
    driver.state.appState.towerMode = true;
    driver.state.appState.streamingPhase = 'waiting';
    driver.state.queuedMessages = [{ text: 'make build', agentId: 'main', mode: 'bash' }];

    driver.handleUserInput('objective two');

    expect(session.steer).not.toHaveBeenCalled();
    expect(session.prompt).not.toHaveBeenCalled();
    expect(driver.state.queuedMessages).toEqual([
      { text: 'make build', agentId: 'main', mode: 'bash' },
      { text: 'objective two', agentId: 'main' },
    ]);
  });

  it('resets the streaming phase when steering mid-goal input fails', async () => {
    const session = makeSession({
      steer: vi.fn(async () => {
        throw new Error('session closed');
      }),
    });
    const { driver } = await makeDriver(session);
    driver.state.appState.goal = makeActiveGoalSnapshot();

    driver.handleUserInput('hello mid-goal');

    expect(driver.state.appState.streamingPhase).toBe('waiting');
    await vi.waitFor(() => {
      expect(driver.state.appState.streamingPhase).toBe('idle');
    });
    expect(stripSgr(renderTranscript(driver))).toContain('Failed to steer: session closed');
  });

  it('steers a queued message at a turn boundary while a goal is active', async () => {
    const { driver, session } = await makeDriver();
    driver.state.appState.goal = makeActiveGoalSnapshot();
    driver.state.appState.streamingPhase = 'waiting';
    driver.handleUserInput('mid-goal note');
    expect(driver.state.queuedMessages).toEqual([{ text: 'mid-goal note', agentId: 'main' }]);

    driver.sessionEventHandler.handleEvent(
      {
        type: 'turn.ended',
        agentId: 'main',
        sessionId: 'ses-1',
        turnId: 0,
        reason: 'completed',
        continuation: 'none',
      } as Event,
      (item) => {
        driver.sendQueuedMessage(session, item);
      },
    );

    await vi.waitFor(() => {
      expect(session.steer).toHaveBeenCalledWith('mid-goal note');
    });
    expect(session.prompt).not.toHaveBeenCalled();
    expect(driver.state.queuedMessages).toEqual([]);
  });

  it('prompts the queued message as a new turn when no goal is active', async () => {
    const { driver, session } = await makeDriver();
    driver.state.appState.streamingPhase = 'waiting';
    driver.handleUserInput('after the turn');

    driver.sessionEventHandler.handleEvent(
      {
        type: 'turn.ended',
        agentId: 'main',
        sessionId: 'ses-1',
        turnId: 0,
        reason: 'completed',
        continuation: 'none',
      } as Event,
      (item) => {
        driver.sendQueuedMessage(session, item);
      },
    );

    await vi.waitFor(() => {
      expect(session.prompt).toHaveBeenCalledWith('after the turn', { promptId: expect.any(String) });
    });
    expect(session.steer).not.toHaveBeenCalled();
  });

  it('cancels active streaming from Escape and Ctrl-C editor shortcuts', async () => {
    const { driver, session } = await makeDriver();

    driver.state.appState.streamingPhase = 'waiting';
    driver.state.editor.setText('draft while streaming');
    driver.state.editor.onEscape?.();

    expect(session.cancel).toHaveBeenCalledTimes(1);
    expect(driver.state.editor.getText()).toBe('draft while streaming');

    session.cancel.mockClear();
    driver.state.appState.streamingPhase = 'waiting';
    driver.state.editor.setText('');
    driver.state.editor.onCtrlC?.();

    expect(session.cancel).toHaveBeenCalledTimes(1);
  });

  it('resends a stop pressed before the engine accepted the prompt for that prompt only', async () => {
    const { driver, session } = await makeDriver();
    session.cancel.mockResolvedValueOnce(undefined).mockRejectedValueOnce(
      Object.assign(new Error('prompt not found'), { code: 'prompt.not_found' }),
    );

    driver.handleUserInput('stop this prompt');
    await vi.waitFor(() => {
      expect(session.prompt).toHaveBeenCalledTimes(1);
    });
    const promptId = (session.prompt.mock.calls[0] as unknown as [unknown, { promptId: string }])[1].promptId;
    expect(driver.state.appState.streamingPhase).toBe('waiting');
    driver.state.editor.onEscape?.();
    expect(session.cancel).toHaveBeenCalledTimes(1);
    expect(session.cancel).toHaveBeenLastCalledWith();

    driver.sessionEventHandler.handleEvent(
      { type: 'prompt.submitted', agentId: 'main', sessionId: 'ses-1', promptId: 'other-prompt' } as unknown as Event,
      () => {},
    );
    expect(session.cancel).toHaveBeenCalledTimes(1);

    driver.sessionEventHandler.handleEvent(
      { type: 'prompt.submitted', agentId: 'main', sessionId: 'ses-1', promptId } as unknown as Event,
      () => {},
    );

    expect(session.cancel).toHaveBeenCalledTimes(2);
    expect(session.cancel).toHaveBeenLastCalledWith({ promptId });
    await vi.waitFor(() => {
      expect(stripSgr(renderTranscript(driver))).not.toContain('prompt not found');
    });
  });

  it('resends a pre-turn stop for an inline skill prompt and settles on prompt.aborted', async () => {
    const session = makeSession({
      listSkills: vi.fn(async () => [
        { name: 'review', description: 'Review skill', path: '/tmp/review', source: 'user' },
      ]),
    });
    const { driver } = await makeDriver(session);
    await (driver as unknown as { refreshSkillCommands(s: unknown): Promise<void> }).refreshSkillCommands(session);

    driver.handleUserInput('/skill:review src/app.ts');
    await vi.waitFor(() => {
      expect(session.promptWithSkills).toHaveBeenCalledTimes(1);
    });
    const promptId = (session.promptWithSkills.mock.calls[0] as unknown as [unknown, unknown, { promptId: string }])[2].promptId;
    expect(driver.state.appState.streamingPhase).toBe('waiting');

    driver.state.editor.onEscape?.();
    expect(session.cancel).toHaveBeenCalledTimes(1);
    expect(session.cancel).toHaveBeenLastCalledWith();

    driver.sessionEventHandler.handleEvent(
      { type: 'prompt.submitted', agentId: 'main', sessionId: 'ses-1', promptId } as unknown as Event,
      () => {},
    );
    expect(session.cancel).toHaveBeenCalledTimes(2);
    expect(session.cancel).toHaveBeenLastCalledWith({ promptId });

    driver.sessionEventHandler.handleEvent(
      { type: 'prompt.aborted', agentId: 'main', sessionId: 'ses-1', promptId } as unknown as Event,
      () => {},
    );
    expect(driver.state.appState.streamingPhase).toBe('idle');
    expect(stripSgr(renderTranscript(driver))).toContain('Interrupted by user');
  });

  it('resends a pre-turn stop for an idle skill steer and clears its pending marker on prompt.aborted', async () => {
    const session = makeSession({
      promptWithSkills: vi.fn(async (_input: unknown, _skills: unknown, options?: { promptId?: string }) => ({
        promptId: options!.promptId!,
        createdAt: new Date().toISOString(),
        state: 'queued' as const,
        steered: false,
      })),
      listSkills: vi.fn(async () => [
        { name: 'review', description: 'Review skill', path: '/tmp/review', source: 'user' },
      ]),
    });
    const { driver } = await makeDriver(session);
    await (driver as unknown as { refreshSkillCommands(s: unknown): Promise<void> }).refreshSkillCommands(session);

    (
      driver as unknown as {
        steerMessage(
          session: unknown,
          input: ReadonlyArray<{
            text: string;
            inlineSkillActivations?: ReadonlyArray<{ skillName: string; start: number; args?: string }>;
          }>,
        ): void;
      }
    ).steerMessage(session, [
      { text: '/skill:review src/app.ts', inlineSkillActivations: [{ skillName: 'review', start: 0, args: 'src/app.ts' }] },
    ]);
    await vi.waitFor(() => {
      expect(session.promptWithSkills).toHaveBeenCalledTimes(1);
      expect(driver.state.transcriptEntries.find((entry) => entry.kind === 'user')?.steerPending).toBe(true);
    });
    const promptId = (session.promptWithSkills.mock.calls[0] as unknown as [unknown, unknown, { promptId: string }])[2].promptId;
    expect(driver.state.appState.streamingPhase).toBe('waiting');

    driver.state.editor.onEscape?.();
    driver.sessionEventHandler.handleEvent(
      { type: 'prompt.submitted', agentId: 'main', sessionId: 'ses-1', promptId } as unknown as Event,
      () => {},
    );
    expect(session.cancel).toHaveBeenLastCalledWith({ promptId });

    driver.sessionEventHandler.handleEvent(
      { type: 'prompt.aborted', agentId: 'main', sessionId: 'ses-1', promptId } as unknown as Event,
      () => {},
    );
    expect(driver.state.appState.streamingPhase).toBe('idle');
    expect(driver.state.transcriptEntries.find((entry) => entry.kind === 'user')?.steerPending).toBeUndefined();
    expect(stripSgr(renderTranscript(driver))).toContain('Interrupted by user');
  });

  it('does not resend a pre-turn stop once turn.started has arrived', async () => {
    const { driver, session } = await makeDriver();

    driver.handleUserInput('already started');
    await vi.waitFor(() => {
      expect(session.prompt).toHaveBeenCalledTimes(1);
    });
    const promptId = (session.prompt.mock.calls[0] as unknown as [unknown, { promptId: string }])[1].promptId;
    driver.state.editor.onEscape?.();
    driver.sessionEventHandler.handleEvent(
      { type: 'turn.started', agentId: 'main', sessionId: 'ses-1', turnId: 0, promptId, origin: { kind: 'user' } } as Event,
      () => {},
    );
    driver.sessionEventHandler.handleEvent(
      { type: 'prompt.submitted', agentId: 'main', sessionId: 'ses-1', promptId } as unknown as Event,
      () => {},
    );

    expect(session.cancel).toHaveBeenCalledTimes(1);
    expect(session.cancel).toHaveBeenLastCalledWith();
  });

  it('keeps pre-turn cancellation armed when another turn starts before this prompt is submitted', async () => {
    const { driver, session } = await makeDriver();

    driver.handleUserInput('queued behind notification turn');
    await vi.waitFor(() => {
      expect(session.prompt).toHaveBeenCalledTimes(1);
    });
    const promptId = (session.prompt.mock.calls[0] as unknown as [unknown, { promptId: string }])[1].promptId;

    driver.sessionEventHandler.handleEvent(
      {
        type: 'turn.started',
        agentId: 'main',
        sessionId: 'ses-1',
        turnId: 0,
        promptId: 'task-notification',
        origin: { kind: 'task' },
      } as unknown as Event,
      () => {},
    );
    driver.state.editor.onEscape?.();
    driver.sessionEventHandler.handleEvent(
      { type: 'prompt.submitted', agentId: 'main', sessionId: 'ses-1', promptId } as unknown as Event,
      () => {},
    );

    expect(session.cancel).toHaveBeenCalledWith({ promptId });
  });

  it('shows Interrupted by user and returns to idle when the sent prompt is aborted before its turn starts', async () => {
    const { driver, session } = await makeDriver();

    driver.handleUserInput('stop before starting');
    await vi.waitFor(() => {
      expect(session.prompt).toHaveBeenCalledTimes(1);
    });
    const promptId = (session.prompt.mock.calls[0] as unknown as [unknown, { promptId: string }])[1].promptId;
    expect(driver.state.appState.streamingPhase).toBe('waiting');

    driver.sessionEventHandler.handleEvent(
      { type: 'prompt.aborted', agentId: 'main', sessionId: 'ses-1', promptId: 'another-client' } as unknown as Event,
      () => {},
    );
    expect(driver.state.appState.streamingPhase).toBe('waiting');

    driver.sessionEventHandler.handleEvent(
      { type: 'prompt.aborted', agentId: 'main', sessionId: 'ses-1', promptId } as unknown as Event,
      () => {},
    );

    expect(driver.state.appState.streamingPhase).toBe('idle');
    expect(driver.state.livePane.mode).toBe('idle');
    expect(stripSgr(renderTranscript(driver))).toContain('Interrupted by user');
  });

  it('returns to idle and allows /clear after cancelling ReadMediaFile', async () => {
    const nextSession = makeSession({ id: 'ses-2' });
    const { driver, session, harness } = await makeDriver();
    harness.createSession.mockResolvedValueOnce(nextSession);
    driver.sessionEventHandler.handleEvent(
      { type: 'turn.started', agentId: 'main', sessionId: 'ses-1', turnId: 0, origin: { kind: 'user' } } as Event,
      () => {},
    );
    driver.sessionEventHandler.handleEvent(
      { type: 'turn.step.started', agentId: 'main', sessionId: 'ses-1', turnId: 0, step: 6 } as Event,
      () => {},
    );
    driver.sessionEventHandler.handleEvent(
      {
        type: 'tool.call.started',
        agentId: 'main',
        sessionId: 'ses-1',
        turnId: 0,
        toolCallId: 'tool_LSp6cwjJVBvL6Zzej7YMboRi',
        name: 'ReadMediaFile',
        args: { path: 'analysis/full_small.mp4' },
        display: { kind: 'file_io', operation: 'read', path: '/tmp/full_small.mp4' },
      } as Event,
      () => {},
    );
    expect(driver.state.activitySpinner).not.toBeNull();

    session.cancel.mockImplementation(async () => {
      driver.sessionEventHandler.handleEvent(
        {
          type: 'tool.result',
          agentId: 'main',
          sessionId: 'ses-1',
          turnId: 0,
          toolCallId: 'tool_LSp6cwjJVBvL6Zzej7YMboRi',
          output: 'The user manually interrupted "ReadMediaFile".',
          isError: true,
        } as Event,
        () => {},
      );
      driver.sessionEventHandler.handleEvent(
        {
          type: 'turn.step.interrupted',
          agentId: 'main',
          sessionId: 'ses-1',
          turnId: 0,
          step: 6,
          reason: 'aborted',
        } as Event,
        () => {},
      );
      driver.sessionEventHandler.handleEvent(
        {
          type: 'turn.ended',
          agentId: 'main',
          sessionId: 'ses-1',
          turnId: 0,
          reason: 'cancelled',
          continuation: 'none',
          durationMs: 53847,
          traceId: '87ba9125dc01214ef86100ac03bd4fd9',
        } as Event,
        () => {},
      );
    });

    driver.state.editor.onEscape?.();

    expect(session.cancel).toHaveBeenCalledTimes(1);
    expect(driver.state.appState.streamingPhase).toBe('idle');
    expect(driver.state.livePane.mode).toBe('idle');
    expect(driver.state.activitySpinner).toBeNull();

    driver.handleUserInput('/clear');

    await vi.waitFor(() => {
      expect(driver.getCurrentSessionId()).toBe('ses-2');
    });
    expect(driver.state.appState.streamingPhase).toBe('idle');
    expect(driver.state.livePane.mode).toBe('idle');
    expect(driver.state.activitySpinner).toBeNull();
  });

  it('aborts an in-flight video upload and recovers through /clear with the real engine', async () => {
    const homeDir = await makeTempHome();
    const workDir = await mkdtemp(join(tmpdir(), 'kimi-code-tui-video-'));
    tempDirs.push(workDir);
    await writeFile(
      join(workDir, 'clip.mp4'),
      Buffer.from('00000020667479706d703432000000006d70343269736f6d', 'hex'),
    );

    const model = await startFakeModel();
    model.holdUploads();
    model
      .route('video-upload', () => true)
      .script(call('Read', { path: 'clip.mp4' }, { id: 'call_video_1' }));
    const baseUrl = model.baseUrl;
    await writeFile(
      join(homeDir, 'config.toml'),
      `
default_model = "stub"

[providers.stub]
type = "kimi"
base_url = "${baseUrl}"
api_key = "test-key"

[models.stub]
provider = "stub"
model = "stub"
max_context_size = 262144
capabilities = ["image_in", "video_in"]

[prompt_prediction]
enabled = false
`,
      'utf-8',
    );

    let harness: ReturnType<typeof createKimiHarness> | undefined;
    let driver: MessageDriver | undefined;
    try {
      harness = createKimiHarness({
        homeDir,
        identity: { productName: 'kimi-code-cli', version: '0.0.0-test', platform: 'kimi_code_cli' },
      });
      const startupInput = { ...makeStartupInput(), workDir };
      startupInput.cliOptions.model = 'stub';
      driver = new KimiTUI(harness, startupInput) as unknown as MessageDriver;
      vi.spyOn(driver.state.ui, 'requestRender').mockImplementation(() => {});
      vi.spyOn(driver.state.terminal, 'setProgress').mockImplementation(() => {});
      driver.persistInputHistory = vi.fn(async () => {});
      await driver.init();
      const session = await harness.createSession({ workDir });
      await driver.setSession(session);
      await driver.syncRuntimeState(session);
      driver.sessionEventHandler.startSubscription();

      driver.handleUserInput('watch clip.mp4');
      await vi.waitFor(() => {
        expect(model.uploads()).toHaveLength(1);
      }, { timeout: 10_000 });
      driver.state.editor.onEscape?.();

      await vi.waitFor(() => {
        expect(driver!.state.appState.streamingPhase).toBe('idle');
      }, { timeout: 10_000 });
      await vi.waitFor(() => {
        expect(model.uploads()[0]?.state).toBe('aborted');
      }, { timeout: 10_000 });
      expect(driver.state.activitySpinner).toBeNull();
      const previousSessionId = driver.getCurrentSessionId();

      driver.handleUserInput('/clear');

      await vi.waitFor(() => {
        expect(driver!.getCurrentSessionId()).not.toBe(previousSessionId);
      }, { timeout: 10_000 });
      await driver.waitForSessionAssembly();
      expect(driver.state.appState.streamingPhase).toBe('idle');
      expect(driver.state.livePane.mode).toBe('idle');
      expect(driver.state.activitySpinner).toBeNull();
      model.verify();
    } finally {
      driver?.state.activitySpinner?.instance.stop();
      await driver?.waitForSessionAssembly().catch(() => {});
      await driver?.closeSession('test').catch(() => {});
      await harness?.close();
      await model.close();
    }
  }, 20_000);

  it('resumes a blocked or paused goal during and after live turns with the real engine', async () => {
    const homeDir = await makeTempHome();
    const workDir = await mkdtemp(join(tmpdir(), 'kimi-code-tui-goal-resume-'));
    tempDirs.push(workDir);
    const model = await startFakeModel();
    model.script(
      call('UpdateGoal', { status: 'blocked' }),
      say('Blocked: waiting for an API token.'),
      held('normal-turn-1', say('Token accepted, working on the feature.')),
      call('UpdateGoal', { status: 'blocked' }),
      say('Blocked again: waiting for the design spec.'),
      held('normal-turn-2', say('Reviewing the design spec.')),
      held('normal-turn-3', say('Checking the remaining edge cases.')),
      held('continuation-after-idle-resume', say('Making progress after idle resume.')),
      call('UpdateGoal', { status: 'blocked' }),
      say('Blocked for a shell check.'),
      call('UpdateGoal', { status: 'blocked' }),
      say('Blocked for SDK shell check.'),
      call('UpdateGoal', { status: 'blocked' }),
      say('Blocked for final review.'),
      held('final-user-turn', say('Reviewing the final diff.')),
      call('UpdateGoal', { status: 'complete' }),
      say('Feature shipped, goal complete.'),
    );
    await writeFile(
      join(homeDir, 'config.toml'),
      `
default_model = "stub"

[providers.stub]
type = "kimi"
base_url = "${model.baseUrl}"
api_key = "test-key"

[models.stub]
provider = "stub"
model = "stub"
max_context_size = 262144

[prompt_prediction]
enabled = false
`,
      'utf-8',
    );

    let harness: ReturnType<typeof createKimiHarness> | undefined;
    let driver: MessageDriver | undefined;
    try {
      harness = createKimiHarness({
        homeDir,
        identity: { productName: 'kimi-code-cli', version: '0.0.0-test', platform: 'kimi_code_cli' },
      });
      const startupInput = { ...makeStartupInput(), workDir };
      startupInput.cliOptions.model = 'stub';
      driver = new KimiTUI(harness, startupInput) as unknown as MessageDriver;
      vi.spyOn(driver.state.ui, 'requestRender').mockImplementation(() => {});
      vi.spyOn(driver.state.terminal, 'setProgress').mockImplementation(() => {});
      driver.persistInputHistory = vi.fn(async () => {});
      await driver.init();
      const session = await harness.createSession({ workDir, permission: 'auto' });
      await driver.setSession(session);
      await driver.syncRuntimeState(session);
      driver.sessionEventHandler.startSubscription();

      const startedTurns = new Map<number, Extract<Event, { type: 'turn.started' }>>();
      let shellStarts = 0;
      const shellCompleted = Promise.withResolvers<void>();
      session.onEvent((event) => {
        if (event.type === 'turn.started') startedTurns.set(event.turnId, event);
        if (event.type === 'shell.started') shellStarts += 1;
        if (event.type === 'shell.completed') shellCompleted.resolve();
      });
      const continuationTurns = () =>
        [...startedTurns.values()].filter(
          (event) => event.origin?.kind === 'system_trigger' && event.origin.name === 'goal_continuation',
        );
      const userTurns = () =>
        [...startedTurns.values()].filter((event) => event.origin?.kind === 'user' && event.prompt !== undefined);
      const transcriptText = (): string => {
        driver!.state.transcriptContainer.invalidate();
        return renderTranscript(driver!);
      };

      driver.handleUserInput('/goal Ship feature X');
      await vi.waitFor(() => {
        expect(driver!.state.appState.streamingPhase).toBe('idle');
        expect(driver!.state.appState.goal?.status).toBe('blocked');
        expect(transcriptText()).toContain('Blocked: waiting for an API token.');
      });
      expect((await session.getGoal()).goal).toMatchObject({ status: 'blocked', turnsUsed: 1 });
      expect(model.requests('main')).toHaveLength(2);
      expect(userTurns().map((event) => event.prompt)).toEqual(['Ship feature X']);
      expect(continuationTurns()).toHaveLength(0);

      driver.handleUserInput('I added the API token, please continue.');
      const firstLiveRequest = await model.hold('normal-turn-1').reached();
      await vi.waitFor(() => {
        expect(driver!.state.appState.streamingPhase).not.toBe('idle');
      });
      expect(firstLiveRequest.remindersSinceReply.join('\n')).toContain(
        'If the user does ask you to work on it, call UpdateGoal with `active` before resuming goal-driven work.',
      );
      expect(driver.state.appState.goal?.status).toBe('blocked');

      driver.handleUserInput('/goal resume');
      await vi.waitFor(() => {
        expect(driver!.state.appState.goal?.status).toBe('active');
      });
      expect(driver.state.editor.getText()).toBe('');
      expect(driver.state.queuedMessages).toEqual([]);
      expect(renderTranscript(driver)).not.toContain('Cannot /goal while streaming');
      expect(renderTranscript(driver)).toContain('Goal resumed by the user.');
      expect(model.requests('main')).toHaveLength(3);
      expect(continuationTurns()).toHaveLength(0);

      model.hold('normal-turn-1').release();
      await vi.waitFor(() => {
        expect(driver!.state.appState.streamingPhase).toBe('idle');
        expect(driver!.state.appState.goal?.status).toBe('blocked');
        expect(transcriptText()).toContain('Blocked again: waiting for the design spec.');
      });
      expect(continuationTurns()).toHaveLength(1);
      expect(userTurns()).toHaveLength(2);
      expect(model.requests('main')).toHaveLength(5);
      expect((await session.getGoal()).goal).toMatchObject({ status: 'blocked', turnsUsed: 3 });
      expect(driver.state.queuedMessages).toEqual([]);
      expect(
        driver.state.transcriptEntries.some(
          (entry) => entry.kind === 'user' && entry.content === 'Resume the active goal.',
        ),
      ).toBe(false);

      driver.handleUserInput('Here is the design spec, take another look.');
      await model.hold('normal-turn-2').reached();
      driver.handleUserInput('/goal resume');
      await vi.waitFor(() => {
        expect(driver!.state.appState.goal?.status).toBe('active');
      });
      expect(driver.state.editor.getText()).toBe('');
      expect(driver.state.queuedMessages).toEqual([]);

      driver.state.editor.onEscape?.();
      await vi.waitFor(async () => {
        expect(driver!.state.appState.streamingPhase).toBe('idle');
        expect((await session.getGoal()).goal).toMatchObject({
          status: 'paused',
          terminalReason: 'Paused after interruption',
          turnsUsed: 3,
        });
        expect(model.requests('main')).toHaveLength(6);
        expect(model.requests('main')[5]?.state).toBe('aborted');
      });
      expect(transcriptText()).toContain("Goal paused due to user's interruption");
      expect(continuationTurns()).toHaveLength(1);
      expect(driver.state.queuedMessages).toEqual([]);

      driver.handleUserInput('One more check before resuming.');
      await model.hold('normal-turn-3').reached();
      driver.handleUserInput('/goal resume');
      await vi.waitFor(() => {
        expect(driver!.state.appState.goal?.status).toBe('active');
      });
      driver.state.editor.onEscape?.();
      await vi.waitFor(async () => {
        expect(driver!.state.appState.streamingPhase).toBe('idle');
        expect((await session.getGoal()).goal).toMatchObject({
          status: 'paused',
          terminalReason: 'Paused after interruption',
          turnsUsed: 3,
        });
        expect(model.requests('main')).toHaveLength(7);
        expect(model.requests('main')[6]?.state).toBe('aborted');
      });
      expect(continuationTurns()).toHaveLength(1);
      expect(driver.state.queuedMessages).toEqual([]);

      driver.handleUserInput('/goal resume');
      await model.hold('continuation-after-idle-resume').reached();
      expect(model.requests('main')[7]?.metadata?.turnTrigger).toBe('goal_continuation');
      expect(continuationTurns()).toHaveLength(2);
      expect(userTurns()).toHaveLength(4);
      expect((await session.getGoal()).goal).toMatchObject({ status: 'active', turnsUsed: 4 });
      expect(driver.state.queuedMessages).toEqual([]);

      driver.handleUserInput('/goal pause');
      await vi.waitFor(async () => {
        expect((await session.getGoal()).goal?.status).toBe('paused');
        expect(model.requests('main')[7]?.state).toBe('aborted');
        expect(transcriptText()).toContain('Goal paused. Use `/goal resume` to continue.');
      });
      driver.handleUserInput('/goal resume');
      await vi.waitFor(async () => {
        expect(driver!.state.appState.streamingPhase).toBe('idle');
        expect((await session.getGoal()).goal).toMatchObject({ status: 'blocked', turnsUsed: 5 });
        expect(transcriptText()).toContain('Blocked for a shell check.');
        expect(model.requests('main')).toHaveLength(10);
      });
      expect(continuationTurns()).toHaveLength(3);
      expect(userTurns()).toHaveLength(4);
      expect(model.requests('main')[7]?.state).toBe('aborted');

      driver.state.editor.inputMode = 'bash';
      driver.state.appState.inputMode = 'bash';
      driver.handleUserInput('sleep 0.2');
      await vi.waitFor(() => {
        expect(driver!.state.appState.streamingPhase).toBe('shell');
        expect(shellStarts).toBe(1);
      });
      driver.handleUserInput('/goal resume');
      await vi.waitFor(() => {
        expect(driver!.state.appState.goal?.status).toBe('active');
      });
      expect(driver.state.editor.getText()).toBe('');
      expect(driver.state.queuedMessages).toEqual([]);
      expect(continuationTurns()).toHaveLength(3);
      await shellCompleted.promise;

      await vi.waitFor(async () => {
        expect(driver!.state.appState.streamingPhase).toBe('idle');
        expect((await session.getGoal()).goal).toMatchObject({ status: 'blocked', turnsUsed: 6 });
        expect(transcriptText()).toContain('Blocked for SDK shell check.');
        expect(model.requests('main')).toHaveLength(12);
      });
      expect(continuationTurns()).toHaveLength(4);
      expect(model.requests('main')[10]?.metadata?.turnTrigger).toBe('goal_continuation');
      expect(model.requests('main')[10]?.texts('user').join('\n')).toContain('<bash-stdout>');

      const sdkShell = session.runShellCommand('sleep 0.21');
      await vi.waitFor(async () => {
        const context = await session.getContext();
        expect(JSON.stringify(context.history)).toContain('sleep 0.21');
      });
      expect(shellStarts).toBe(1);
      driver.handleUserInput('/goal resume');
      await vi.waitFor(() => {
        expect(driver!.state.appState.goal?.status).toBe('active');
      });
      expect(continuationTurns()).toHaveLength(4);
      await sdkShell;

      await vi.waitFor(async () => {
        expect(driver!.state.appState.streamingPhase).toBe('idle');
        expect((await session.getGoal()).goal).toMatchObject({ status: 'blocked', turnsUsed: 7 });
        expect(transcriptText()).toContain('Blocked for final review.');
        expect(model.requests('main')).toHaveLength(14);
      });
      expect(continuationTurns()).toHaveLength(5);
      expect(model.requests('main')[12]?.metadata?.turnTrigger).toBe('goal_continuation');

      driver.handleUserInput('Review the final diff.');
      await model.hold('final-user-turn').reached();
      driver.handleUserInput('/goal resume');
      await vi.waitFor(() => {
        expect(driver!.state.appState.goal?.status).toBe('active');
      });
      const pausedBeforeCancel = new Promise<void>((resolve) => {
        const unsubscribe = session.onEvent((event) => {
          if (
            event.type === 'goal.updated' &&
            event.change?.kind === 'lifecycle' &&
            event.change.status === 'paused' &&
            event.change.actor === 'user'
          ) {
            unsubscribe();
            resolve();
          }
        });
      });
      driver.handleUserInput('/goal pause');
      await pausedBeforeCancel;
      driver.handleUserInput('/goal resume');
      await vi.waitFor(async () => {
        expect(driver!.state.appState.streamingPhase).toBe('idle');
        expect((await session.getGoal()).goal).toBeNull();
        expect(model.requests('main')).toHaveLength(17);
      });
      expect(model.requests('main')[14]?.state).toBe('aborted');
      expect(continuationTurns()).toHaveLength(6);
      expect(userTurns()).toHaveLength(5);
      expect(transcriptText()).toContain('Feature shipped, goal complete.');
      expect(
        model
          .requests('main')
          .every((request) => !request.texts('user').some((text) => text.includes('Resume the active goal.'))),
      ).toBe(true);
      model.verify();
    } finally {
      driver?.state.activitySpinner?.instance.stop();
      await driver?.closeSession('test').catch(() => {});
      await harness?.close();
      await model.close();
    }
  }, 20_000);

  it('clears streaming editor text before cancelling the active turn on Ctrl-C', async () => {
    const { driver, session } = await makeDriver();

    driver.state.appState.streamingPhase = 'waiting';
    driver.state.editor.setText('draft while streaming');

    driver.state.editor.onCtrlC?.();

    expect(driver.state.editor.getText()).toBe('');
    expect(session.cancel).not.toHaveBeenCalled();
    expect(driver.state.appState.streamingPhase).toBe('waiting');

    driver.state.editor.onCtrlC?.();

    expect(session.cancel).toHaveBeenCalledTimes(1);
  });

  it('dispatches the next queued message after the active turn ends', async () => {
    vi.useFakeTimers();
    try {
      const { driver, session } = await makeDriver();
      const sendQueued = vi.fn();
      driver.state.appState.streamingPhase = 'waiting';
      driver.state.appState.streamingStartTime = 1;
      driver.streamingUI.setTurnId('1');
      driver.state.queuedMessages = [{ text: 'next' }];

      driver.sessionEventHandler.handleEvent(
        {
          type: 'turn.ended',
          agentId: 'main',
          sessionId: 'ses-1',
          turnId: 1,
          reason: 'completed',
          continuation: 'none',
        } as Event,
        sendQueued,
      );
      await vi.advanceTimersByTimeAsync(0);

      expect(sendQueued).toHaveBeenCalledWith({ text: 'next' });
      expect(driver.state.queuedMessages).toEqual([]);
      expect(driver.state.appState.streamingPhase).toBe('idle');

      const main = { agentId: 'main', sessionId: 'ses-1' };
      const handoffQueued = vi.fn();
      driver.state.appState.streamingPhase = 'waiting';
      driver.state.appState.notifications = { enabled: true, condition: 'always' };
      driver.handleUserInput('first');

      driver.sessionEventHandler.handleEvent(
        { ...main, type: 'turn.ended', turnId: 2, reason: 'completed', continuation: 'turn' } as Event,
        handoffQueued,
      );
      await vi.advanceTimersByTimeAsync(100);
      driver.handleUserInput('second');

      expect(driver.state.queuedMessages.map((item) => item.text)).toEqual(['first', 'second']);
      expect(session.prompt).not.toHaveBeenCalled();
      expect(session.steer).not.toHaveBeenCalled();
      expect(handoffQueued).not.toHaveBeenCalled();
      expect(driver.state.terminalState.notificationKeys.has('turn-complete:2')).toBe(false);

      driver.sessionEventHandler.handleEvent(
        {
          ...main, type: 'turn.started', turnId: 3,
          origin: { kind: 'task', taskId: 'bash-demo', status: 'killed', notificationId: 'task:bash-demo:killed' },
        } as Event,
        handoffQueued,
      );
      driver.sessionEventHandler.handleEvent(
        { ...main, type: 'turn.ended', turnId: 3, reason: 'completed', stopReason: 'notify', continuation: 'none' } as Event,
        handoffQueued,
      );
      await vi.advanceTimersByTimeAsync(0);

      expect(handoffQueued).toHaveBeenCalledOnce();
      expect(handoffQueued).toHaveBeenCalledWith(expect.objectContaining({ text: 'first' }));
      expect(driver.state.queuedMessages.map((item) => item.text)).toEqual(['second']);
      expect(driver.state.terminalState.notificationKeys.has('turn-complete:3')).toBe(false);

      driver.sessionEventHandler.handleEvent(
        { ...main, type: 'turn.started', turnId: 4, origin: { kind: 'user' } } as Event,
        handoffQueued,
      );
      driver.sessionEventHandler.handleEvent(
        { ...main, type: 'turn.ended', turnId: 4, reason: 'completed', continuation: 'none' } as Event,
        handoffQueued,
      );
      await vi.advanceTimersByTimeAsync(0);
      expect(handoffQueued).toHaveBeenCalledTimes(2);
      expect(handoffQueued).toHaveBeenLastCalledWith(expect.objectContaining({ text: 'second' }));
      expect(driver.state.terminalState.notificationKeys.has('turn-complete:4')).toBe(false);

      driver.sessionEventHandler.handleEvent(
        { ...main, type: 'turn.started', turnId: 5, origin: { kind: 'user' } } as Event,
        handoffQueued,
      );
      driver.sessionEventHandler.handleEvent(
        { ...main, type: 'turn.ended', turnId: 5, reason: 'completed', continuation: 'none' } as Event,
        handoffQueued,
      );
      await vi.advanceTimersByTimeAsync(0);
      expect(handoffQueued).toHaveBeenCalledTimes(2);
      expect(driver.state.terminalState.notificationKeys.has('turn-complete:5')).toBe(true);

      const raced = await makeDriver();
      raced.driver.state.appState.streamingPhase = 'waiting';
      const racedSend = vi.fn();
      raced.driver.handleUserInput('requeue for compaction');
      raced.driver.sessionEventHandler.handleEvent(
        { ...main, type: 'turn.ended', turnId: 1, reason: 'completed', continuation: 'none' } as Event,
        racedSend,
      );
      raced.driver.state.appState.isCompacting = true;
      await vi.advanceTimersByTimeAsync(0);
      expect(racedSend).not.toHaveBeenCalled();
      expect(raced.driver.state.queuedMessages.map((item) => item.text)).toEqual(['requeue for compaction']);
      raced.driver.sessionEventHandler.handleEvent(
        { ...main, type: 'compaction.cancelled' } as Event,
        racedSend,
      );
      await vi.advanceTimersByTimeAsync(0);
      expect(racedSend).toHaveBeenCalledWith(expect.objectContaining({ text: 'requeue for compaction' }));

      const stale = await makeDriver();
      stale.driver.state.appState.streamingPhase = 'waiting';
      const staleSend = vi.fn();
      stale.driver.handleUserInput('new work');
      stale.driver.sessionEventHandler.handleEvent(
        { ...main, type: 'turn.ended', turnId: 1, reason: 'completed', continuation: 'none' } as Event,
        staleSend,
      );
      await vi.advanceTimersByTimeAsync(0);
      expect(staleSend).toHaveBeenCalledOnce();
      stale.driver.state.appState.streamingPhase = 'waiting';
      stale.driver.sessionEventHandler.handleEvent(
        { ...main, type: 'turn.ended', turnId: 1, reason: 'completed', continuation: 'none' } as Event,
        staleSend,
      );
      await vi.advanceTimersByTimeAsync(0);
      expect(staleSend).toHaveBeenCalledOnce();
      expect(stale.driver.state.appState.streamingPhase).toBe('waiting');

      const versioned = await makeDriver();
      versioned.driver.state.appState.streamingPhase = 'waiting';
      versioned.driver.sessionEventHandler.handleEvent(
        { ...main, type: 'turn.ended', turnId: 7, reason: 'completed', continuation: 'background' } as Event,
        vi.fn(),
      );
      expect(versioned.driver.state.appState.streamingPhase).toBe('idle');
      versioned.driver.state.appState.streamingPhase = 'waiting';
      versioned.driver.sessionEventHandler.handleEvent(
        { ...main, type: 'turn.ended', turnId: 6, reason: 'completed', continuation: 'none' } as Event,
        vi.fn(),
      );
      expect(versioned.driver.state.appState.streamingPhase).toBe('waiting');
      versioned.driver.sessionEventHandler.handleEvent(
        { ...main, type: 'turn.ended', turnId: 8, reason: 'completed', continuation: 'none' } as Event,
        vi.fn(),
      );
      expect(versioned.driver.state.appState.streamingPhase).toBe('idle');

      const switched = await makeDriver();
      switched.driver.state.appState.streamingPhase = 'waiting';
      switched.driver.sessionEventHandler.handleEvent(
        { ...main, type: 'turn.ended', turnId: 7, reason: 'completed', continuation: 'none' } as Event,
        vi.fn(),
      );
      expect(switched.driver.state.appState.streamingPhase).toBe('idle');
      (switched.driver as unknown as { resetSessionRuntime(): void }).resetSessionRuntime();
      switched.driver.state.appState.streamingPhase = 'waiting';
      switched.driver.sessionEventHandler.handleEvent(
        { ...main, type: 'turn.ended', turnId: 1, reason: 'completed', continuation: 'none' } as Event,
        vi.fn(),
      );
      expect(switched.driver.state.appState.streamingPhase).toBe('idle');
    } finally {
      vi.useRealTimers();
    }
  });

  it('queues bash input with mode bash while a turn is streaming', async () => {
    const { driver, session } = await makeDriver();
    driver.state.appState.streamingPhase = 'waiting';
    driver.state.appState.inputMode = 'bash';
    driver.state.editor.inputMode = 'bash';

    driver.handleUserInput('ls');

    expect(session.prompt).not.toHaveBeenCalled();
    expect(driver.state.queuedMessages).toEqual([
      { text: 'ls', agentId: 'main', mode: 'bash' },
    ]);
  });

  it('queues bash input while compaction is running from idle and drains it afterward', async () => {
    const runShellCommand = vi.fn(async () => ({ stdout: '', stderr: '', isError: false }));
    const session = makeSession({ runShellCommand });
    const { driver } = await makeDriver(session);
    driver.state.appState.streamingPhase = 'idle';
    driver.state.appState.isCompacting = true;
    driver.state.appState.inputMode = 'bash';
    driver.state.editor.inputMode = 'bash';

    driver.handleUserInput('ls');

    expect(runShellCommand).not.toHaveBeenCalled();
    expect(driver.state.queuedMessages).toEqual([
      { text: 'ls', agentId: 'main', mode: 'bash' },
    ]);

    driver.sessionEventHandler.handleEvent(
      {
        type: 'compaction.completed',
        agentId: 'main',
        sessionId: 'ses-1',
        result: { summary: 's', compactedCount: 1, tokensBefore: 10, tokensAfter: 5 },
      } as Event,
      (item) => { driver.sendQueuedMessage(session, item); },
    );

    await vi.waitFor(() => {
      expect(runShellCommand).toHaveBeenCalledWith('ls', expect.objectContaining({ commandId: expect.any(String) }));
    });
    expect(driver.state.queuedMessages).toEqual([]);
  });

  it('dispatches a queued bash item to runShellCommand instead of prompt', async () => {
    const runShellCommand = vi.fn(async () => ({ stdout: '', stderr: '', isError: false }));
    const session = makeSession({ runShellCommand });
    const { driver } = await makeDriver(session);

    driver.sendQueuedMessage(session, { text: 'ls', mode: 'bash' });
    await Promise.resolve();

    expect(runShellCommand).toHaveBeenCalledWith(
      'ls',
      expect.objectContaining({ commandId: expect.any(String) }),
    );
    expect(session.prompt).not.toHaveBeenCalled();
  });

  it('persists bash input to input history with a leading !', async () => {
    const { driver } = await makeDriver();
    driver.state.appState.streamingPhase = 'waiting';
    driver.state.appState.inputMode = 'bash';
    driver.state.editor.inputMode = 'bash';

    driver.handleUserInput('ls');

    expect(driver.persistInputHistory).toHaveBeenCalledWith('!ls');
  });

  it('persists normal input to input history', async () => {
    const { driver } = await makeDriver();

    driver.handleUserInput('hello');

    expect(driver.persistInputHistory).toHaveBeenCalledWith('hello');
  });

  it('does not steer queued bash commands, keeping them queued', async () => {
    const session = makeSession();
    const { driver } = await makeDriver(session);
    driver.state.appState.model = 'k2';
    driver.state.appState.streamingPhase = 'waiting';
    driver.state.queuedMessages = [
      { text: 'ls', agentId: 'main', mode: 'bash' },
      { text: 'focus on tests', agentId: 'main' },
    ];

    driver.state.editor.onCtrlS?.();

    expect(session.steer).toHaveBeenCalledWith('focus on tests', { promptId: expect.any(String) });
    await vi.waitFor(() => {
      expect(driver.state.queuedMessages).toEqual([
        { text: 'ls', agentId: 'main', mode: 'bash' },
      ]);
    });
  });

  it('does not steer while a shell command is running', async () => {
    const session = makeSession();
    const { driver } = await makeDriver(session);
    driver.state.appState.model = 'k2';
    driver.state.appState.streamingPhase = 'shell';
    driver.state.queuedMessages = [{ text: 'summarize the output', agentId: 'main' }];

    driver.state.editor.onCtrlS?.();

    expect(session.steer).not.toHaveBeenCalled();
    expect(driver.state.queuedMessages).toEqual([
      { text: 'summarize the output', agentId: 'main' },
    ]);
  });

  it('does not steer the editor draft while it is in bash mode', async () => {
    const session = makeSession();
    const { driver } = await makeDriver(session);
    driver.state.appState.model = 'k2';
    driver.state.appState.streamingPhase = 'waiting';
    driver.state.editor.inputMode = 'bash';
    driver.state.editor.setText('ls');

    driver.state.editor.onCtrlS?.();

    expect(session.steer).not.toHaveBeenCalled();
    expect(driver.state.editor.getText()).toBe('ls');
  });

  it('drains a queued image message with its media parts', async () => {
    const session = makeSession();
    const { driver } = await makeDriver(session);
    const imageStore = (driver as unknown as { imageStore: ImageAttachmentStore }).imageStore;
    const attachment = imageStore.addImage(new Uint8Array([0xaa, 0xbb]), 'image/png', 1, 1);
    driver.state.appState.streamingPhase = 'waiting';

    driver.handleUserInput(`describe ${attachment.placeholder}`);

    expect(session.prompt).not.toHaveBeenCalled();
    const queued = driver.state.queuedMessages[0];
    assert.ok(queued !== undefined && isPromptQueuedMessage(queued));
    expect(queued.parts).toEqual([
      { type: 'text', text: 'describe ' },
      { type: 'image_url', imageUrl: { url: 'data:image/png;base64,qrs=' } },
    ]);

    driver.sendQueuedMessage(session, queued);

    expect(session.prompt).toHaveBeenCalledWith(
      [
        { type: 'text', text: 'describe ' },
        { type: 'image_url', imageUrl: { url: 'data:image/png;base64,qrs=' } },
      ],
      { promptId: expect.any(String) },
    );
  });

  it('steers editor image input as media parts', async () => {
    const session = makeSession();
    const { driver } = await makeDriver(session);
    driver.state.appState.model = 'k2';
    driver.state.appState.streamingPhase = 'waiting';
    driver.streamingUI.setTurnId('1');
    const imageStore = (driver as unknown as { imageStore: ImageAttachmentStore }).imageStore;
    const attachment = imageStore.addImage(new Uint8Array([0xaa, 0xbb]), 'image/png', 1, 1);
    driver.state.editor.setText(`check ${attachment.placeholder}`);

    driver.state.editor.onCtrlS?.();

    expect(session.steer).toHaveBeenCalledWith([
      { type: 'text', text: 'check ' },
      { type: 'image_url', imageUrl: { url: 'data:image/png;base64,qrs=' } },
    ], { promptId: expect.any(String) });
  });

  it('steers queued image messages with their media parts', async () => {
    const session = makeSession();
    const { driver } = await makeDriver(session);
    driver.state.appState.model = 'k2';
    driver.state.appState.streamingPhase = 'waiting';
    driver.streamingUI.setTurnId('1');
    const imageStore = (driver as unknown as { imageStore: ImageAttachmentStore }).imageStore;
    const attachment = imageStore.addImage(new Uint8Array([0xaa, 0xbb]), 'image/png', 1, 1);
    driver.state.queuedMessages = [
      {
        text: `look ${attachment.placeholder}`,
        agentId: 'main',
        parts: [
          { type: 'text', text: 'look ' },
          { type: 'image_url', imageUrl: { url: 'data:image/png;base64,qrs=' } },
        ],
        imageAttachmentIds: [attachment.id],
      },
    ];

    driver.state.editor.onCtrlS?.();

    expect(session.steer).toHaveBeenCalledWith([
      { type: 'text', text: 'look ' },
      { type: 'image_url', imageUrl: { url: 'data:image/png;base64,qrs=' } },
    ], { promptId: expect.any(String) });
    await vi.waitFor(() => { expect(driver.state.queuedMessages).toEqual([]); });
  });

  it('releases every queued use of shared media after a batched steer', async () => {
    const session = makeSession();
    const { driver, harness } = await makeDriver(session);
    driver.state.appState.model = 'k2';
    driver.state.appState.streamingPhase = 'waiting';
    driver.streamingUI.setTurnId('1');
    const imageStore = (driver as unknown as { imageStore: ImageAttachmentStore }).imageStore;
    const attachment = stagedImage(imageStore, 'file-batched');
    driver.handleUserInput(`first ${attachment.placeholder}`);
    driver.handleUserInput(`second ${attachment.placeholder}`);
    expect(driver.state.queuedMessages).toHaveLength(2);

    driver.state.editor.onCtrlS?.();

    expect(session.steer).toHaveBeenCalledOnce();
    driver.sessionEventHandler.handleEvent(
      { type: 'turn.ended', agentId: 'main', turnId: 1, reason: 'completed', continuation: 'none' } as Event,
      () => {},
    );
    await settleStaging(driver);
    expect(harness.deleteFile).not.toHaveBeenCalled();

    emitTurn(driver, 2, undefined, steeredPromptId(session));
    await vi.waitFor(() => {
      expect(harness.deleteFile).toHaveBeenCalledWith('file-batched');
    });
    expect(harness.deleteFile).toHaveBeenCalledTimes(1);
    expect(attachment.fileId).toBeUndefined();
    expect(driver.state.queuedMessages).toEqual([]);
  });

  it('keeps a shared staged upload alive while another submission still holds it', async () => {
    const session = makeSession();
    const { driver, harness } = await makeDriver(session);
    driver.state.appState.model = 'k2';
    driver.state.appState.streamingPhase = 'waiting';
    const imageStore = (driver as unknown as { imageStore: ImageAttachmentStore }).imageStore;
    const attachment = stagedImage(imageStore, 'file-shared');

    driver.handleUserInput(`compare ${attachment.placeholder} with ${attachment.placeholder}`);
    driver.handleUserInput(`and ${attachment.placeholder}`);
    const [first, second] = driver.state.queuedMessages;

    driver.sendQueuedMessage(session, first!);
    emitTurn(driver, 1);
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(harness.deleteFile).not.toHaveBeenCalled();

    driver.sendQueuedMessage(session, second!);
    emitTurn(driver, 2);
    await vi.waitFor(() => {
      expect(harness.deleteFile).toHaveBeenCalledWith('file-shared');
    });
    expect(harness.deleteFile).toHaveBeenCalledTimes(1);
  });

  it('keeps staged media when a queued message is recalled into the editor', async () => {
    const session = makeSession();
    const { driver, harness } = await makeDriver(session);
    driver.state.appState.model = 'k2';
    driver.state.appState.streamingPhase = 'waiting';
    const imageStore = (driver as unknown as { imageStore: ImageAttachmentStore }).imageStore;
    const attachment = stagedImage(imageStore, 'file-recall');

    driver.handleUserInput(`look ${attachment.placeholder}`);
    expect(driver.state.queuedMessages).toHaveLength(1);

    const recalled = driver.recallLastQueued();
    expect(recalled?.text).toContain(attachment.placeholder);
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(harness.deleteFile).not.toHaveBeenCalled();
    expect(attachment.fileId).toBe('file-recall');

    driver.handleUserInput(recalled!.text);
    const requeued = driver.state.queuedMessages[0];
    assert.ok(requeued !== undefined && isPromptQueuedMessage(requeued));
    expect(requeued.parts).toContainEqual({
      type: 'image_url',
      imageUrl: { url: 'kimi-file://file-recall' },
    });

    driver.sendQueuedMessage(session, requeued);
    emitTurn(driver, 1);
    await vi.waitFor(() => {
      expect(harness.deleteFile).toHaveBeenCalledWith('file-recall');
    });
    expect(harness.deleteFile).toHaveBeenCalledTimes(1);
  });

  it('keeps a recalled video’s daemon upload alive for the restored draft', async () => {
    const session = makeSession();
    const { driver, harness } = await makeDriver(session);
    const imageStore = (driver as unknown as { imageStore: ImageAttachmentStore }).imageStore;
    const attachment = imageStore.addVideo('video/mp4', '/tmp/clip.mp4');
    imageStore.completeVideo(attachment, { fileId: 'file-v1' });
    driver.state.appState.streamingPhase = 'waiting';

    driver.handleUserInput(`describe ${attachment.placeholder}`);
    expect(driver.state.queuedMessages).toHaveLength(1);

    const recalled = driver.recallLastQueued();
    expect(recalled?.text).toContain(attachment.placeholder);
    expect(attachment.fileId).toBe('file-v1');
    expect(harness.deleteFile).not.toHaveBeenCalled();

    driver.handleUserInput(recalled!.text);
    const queued = driver.state.queuedMessages[0];
    assert.ok(queued !== undefined && isPromptQueuedMessage(queued));
    const parts = queued.parts as Array<{ type: string; videoUrl?: { url: string } }>;
    expect(parts?.[1]).toEqual({ type: 'video_url', videoUrl: { url: 'kimi-file://file-v1' } });
    expect(queued.videoAttachmentIds).toEqual([attachment.id]);
  });

  it('steers consecutive image-only messages without a whitespace-only separator part', async () => {
    const session = makeSession();
    const { driver } = await makeDriver(session);
    driver.state.appState.model = 'k2';
    driver.state.appState.streamingPhase = 'waiting';
    driver.streamingUI.setTurnId('1');
    const imageStore = (driver as unknown as { imageStore: ImageAttachmentStore }).imageStore;
    const first = imageStore.addImage(new Uint8Array([0xaa]), 'image/png', 1, 1);
    const second = imageStore.addImage(new Uint8Array([0xbb]), 'image/png', 1, 1);
    const imagePart = (bytes: Uint8Array) => ({
      type: 'image_url' as const,
      imageUrl: { url: `data:image/png;base64,${Buffer.from(bytes).toString('base64')}` },
    });
    driver.state.queuedMessages = [
      {
        text: first.placeholder,
        agentId: 'main',
        parts: [imagePart(first.bytes)],
        imageAttachmentIds: [first.id],
      },
      {
        text: second.placeholder,
        agentId: 'main',
        parts: [imagePart(second.bytes)],
        imageAttachmentIds: [second.id],
      },
    ];

    driver.state.editor.onCtrlS?.();

    expect(session.steer).toHaveBeenCalledWith(
      [imagePart(first.bytes), imagePart(second.bytes)],
      { promptId: expect.any(String) },
    );
  });

  it('steers a media item followed by plain text with a blank-line separator', async () => {
    const session = makeSession();
    const { driver } = await makeDriver(session);
    driver.state.appState.model = 'k2';
    driver.state.appState.streamingPhase = 'waiting';
    driver.streamingUI.setTurnId('1');
    const imageStore = (driver as unknown as { imageStore: ImageAttachmentStore }).imageStore;
    const attachment = imageStore.addImage(new Uint8Array([0xaa, 0xbb]), 'image/png', 1, 1);
    driver.state.queuedMessages = [
      {
        text: `look ${attachment.placeholder}`,
        agentId: 'main',
        parts: [
          { type: 'text', text: 'look ' },
          { type: 'image_url', imageUrl: { url: 'data:image/png;base64,qrs=' } },
        ],
        imageAttachmentIds: [attachment.id],
      },
      { text: 'focus on tests', agentId: 'main' },
    ];

    driver.state.editor.onCtrlS?.();

    expect(session.steer).toHaveBeenCalledWith([
      { type: 'text', text: 'look ' },
      { type: 'image_url', imageUrl: { url: 'data:image/png;base64,qrs=' } },
      { type: 'text', text: '\n\nfocus on tests' },
    ], { promptId: expect.any(String) });
  });

  it('steers plain text followed by a media item with a blank-line separator', async () => {
    const session = makeSession();
    const { driver } = await makeDriver(session);
    driver.state.appState.model = 'k2';
    driver.state.appState.streamingPhase = 'waiting';
    driver.streamingUI.setTurnId('1');
    const imageStore = (driver as unknown as { imageStore: ImageAttachmentStore }).imageStore;
    const attachment = imageStore.addImage(new Uint8Array([0xaa, 0xbb]), 'image/png', 1, 1);
    driver.state.queuedMessages = [
      { text: 'hello', agentId: 'main' },
      {
        text: attachment.placeholder,
        agentId: 'main',
        parts: [{ type: 'image_url', imageUrl: { url: 'data:image/png;base64,qrs=' } }],
        imageAttachmentIds: [attachment.id],
      },
    ];

    driver.state.editor.onCtrlS?.();

    expect(session.steer).toHaveBeenCalledWith([
      { type: 'text', text: 'hello\n\n' },
      { type: 'image_url', imageUrl: { url: 'data:image/png;base64,qrs=' } },
    ], { promptId: expect.any(String) });
  });

  it('reports failed skill media argument materialization without requeuing', async () => {
    const session = makeSession({
      listSkills: vi.fn(async () => [
        { name: 'test', description: 'Test skill', path: '/tmp/test', source: 'user' },
      ]),
    });
    const { driver } = await makeDriver(session);
    await (
      driver as unknown as { refreshSkillCommands(s: unknown): Promise<void> }
    ).refreshSkillCommands(session);
    const imageStore = (driver as unknown as { imageStore: ImageAttachmentStore }).imageStore;
    const missing = imageStore.addVideo('video/quicktime', '/tmp/kimi-missing-source.mov');
    imageStore.completeVideo(missing, { fileId: 'file-missing-source' });
    const text = `/skill:test look ${missing.placeholder}`;

    driver.handleUserInput(text);

    expect(session.promptWithSkills).not.toHaveBeenCalled();
    expect(session.activateSkill).not.toHaveBeenCalled();
    expect(stripSgr(renderTranscript(driver))).toContain('Failed to prepare media attachment');
    expect(driver.state.queuedMessages).toEqual([]);
  });

  it('shows an error instead of throwing when plugin command media materialization fails', async () => {
    const activatePluginCommand = vi.fn(async () => {});
    const session = makeSession({ activatePluginCommand });
    const { driver } = await makeDriver(session);
    const imageStore = (driver as unknown as { imageStore: ImageAttachmentStore }).imageStore;
    const missing = imageStore.addVideo('video/mp4', '/tmp/kimi-missing-source.mp4');

    (
      driver as unknown as {
        activatePluginCommand(s: unknown, pluginId: string, command: string, args: string): void;
      }
    ).activatePluginCommand(session, 'plug', 'cmd', missing.placeholder);

    expect(activatePluginCommand).not.toHaveBeenCalled();
    expect(stripSgr(renderTranscript(driver))).toContain('Failed to prepare media attachment');
  });

  it('keeps the queue and draft intact when steer media extraction fails', async () => {
    const session = makeSession();
    const { driver } = await makeDriver(session);
    driver.state.appState.model = 'k2';
    driver.state.appState.streamingPhase = 'waiting';
    const imageStore = (driver as unknown as { imageStore: ImageAttachmentStore }).imageStore;
    const missing = imageStore.addVideo('video/quicktime', '/tmp/kimi-missing-source.mov');
    driver.state.queuedMessages = [{ text: 'queued note', agentId: 'main' }];
    driver.state.editor.setText(`look ${missing.placeholder}`);

    driver.state.editor.onCtrlS?.();

    expect(session.steer).not.toHaveBeenCalled();
    expect(driver.state.queuedMessages).toEqual([{ text: 'queued note', agentId: 'main' }]);
    expect(driver.state.editor.getText()).toBe(`look ${missing.placeholder}`);
    expect(stripSgr(renderTranscript(driver))).toContain('Failed to prepare media attachment');
  });

  it('recalls a queued bash command back into bash mode on Up', async () => {
    const { driver } = await makeDriver();
    driver.state.appState.streamingPhase = 'waiting';
    driver.state.queuedMessages = [{ text: 'ls', agentId: 'main', mode: 'bash' }];
    driver.state.editor.inputMode = 'prompt';
    driver.state.appState.inputMode = 'prompt';

    const handled = driver.state.editor.onUpArrowEmpty?.();

    expect(handled).toBe(true);
    expect(driver.state.editor.getText()).toBe('ls');
    expect(driver.state.editor.inputMode).toBe('bash');
    expect(driver.state.appState.inputMode).toBe('bash');
    expect(driver.state.queuedMessages).toEqual([]);
  });

  it('recalls a queued prompt message in prompt mode on Up', async () => {
    const { driver } = await makeDriver();
    driver.state.appState.streamingPhase = 'waiting';
    driver.state.queuedMessages = [{ text: 'hello', agentId: 'main' }];
    driver.state.editor.inputMode = 'bash';
    driver.state.appState.inputMode = 'bash';

    const handled = driver.state.editor.onUpArrowEmpty?.();

    expect(handled).toBe(true);
    expect(driver.state.editor.getText()).toBe('hello');
    expect(driver.state.editor.inputMode).toBe('prompt');
    expect(driver.state.appState.inputMode).toBe('prompt');
    expect(driver.state.queuedMessages).toEqual([]);
  });

  it('echoes a foreground bash command once and settles its activity state', async () => {
    let resolveCommand!: (result: { stdout: string; stderr: string; isError: boolean }) => void;
    const runShellCommand = vi.fn(() => new Promise<{ stdout: string; stderr: string; isError: boolean }>((resolve) => {
      resolveCommand = resolve;
    }));
    const session = makeSession({ runShellCommand });
    const { driver, harness } = await makeDriver(session);
    driver.state.appState.inputMode = 'bash';
    driver.state.editor.inputMode = 'bash';

    driver.handleUserInput('ls');
    const commandId = driver.state.transcriptEntries.at(-1)!.id;
    const emit = (event: Event) => driver.sessionEventHandler.handleEvent(event, vi.fn());
    emit({
      type: 'tool.call.started',
      agentId: 'main',
      sessionId: 'ses-1',
      origin: 'shellCommand',
      turnId: -1,
      toolCallId: commandId,
      name: 'Bash',
      args: { command: 'ls' },
    } as Event);
    emit({
      type: 'tool.updated',
      agentId: 'main',
      sessionId: 'ses-1',
      origin: 'shellCommand',
      turnId: -1,
      toolCallId: commandId,
      taskId: 'bash-task-1',
      status: 'running',
      detached: false,
      fields: {},
      output: { offset: 0, text: 'hello' },
    } as Event);
    emit({
      type: 'shell.output',
      agentId: 'main',
      sessionId: 'ses-1',
      commandId,
      update: { kind: 'stdout', text: 'hello' },
    } as Event);
    emit({
      type: 'tool.result',
      agentId: 'main',
      sessionId: 'ses-1',
      origin: 'shellCommand',
      turnId: -1,
      toolCallId: commandId,
      output: 'hello',
    } as Event);
    resolveCommand({ stdout: 'hello', stderr: '', isError: false });
    await vi.waitFor(() => expect(driver.state.appState.streamingPhase).toBe('idle'));

    expect(harness.track).toHaveBeenCalledWith('shell_command', undefined);
    const transcript = stripSgr(driver.state.transcriptContainer.render(120).join('\n'));
    expect(transcript.match(/\$ ls/g)).toHaveLength(1);
    expect(transcript.match(/hello/g)).toHaveLength(1);
    expect(transcript).not.toContain('! ls');
    expect(driver.state.livePane.mode).toBe('idle');
    expect(driver.state.activitySpinner).toBeNull();
  });

  async function startShellCommand(detachBackgroundTask: () => Promise<unknown>) {
    let finish!: (result: { stdout: string; stderr: string; isError: boolean; backgrounded?: boolean }) => void;
    const runShellCommand = vi.fn(() => new Promise((resolve) => {
      finish = resolve;
    }));
    const detach = vi.fn(detachBackgroundTask);
    const { driver } = await makeDriver(makeSession({
      runShellCommand,
      detachBackgroundTask: detach,
      listBackgroundTasks: vi.fn(async () => []),
    }));
    driver.state.appState.inputMode = 'bash';
    driver.state.editor.inputMode = 'bash';
    driver.handleUserInput('sleep 30');
    const commandId = driver.state.transcriptEntries.at(-1)!.id;
    const emit = (event: Record<string, unknown>) => {
      driver.sessionEventHandler.handleEvent({ agentId: 'main', sessionId: 'ses-1', commandId, ...event } as unknown as Event, vi.fn());
    };
    const screen = () => stripSgr(driver.state.transcriptContainer.render(120).join('\n'));
    return { driver, detach, emit, finish, screen };
  }

  it('moves a running ! command to the background with Ctrl+B and leaves its card alone afterwards', async () => {
    const { driver, detach, emit, finish, screen } = await startShellCommand(async () => ({ taskId: 'bash-task-1' }));

    driver.state.editor.handleInput('\u0002');
    expect(driver.state.footer.getTransientHint()).toBe('Command is still starting — try again.');
    expect(detach).not.toHaveBeenCalled();

    emit({ type: 'shell.started', taskId: 'bash-task-1' });
    emit({ type: 'shell.output', update: { kind: 'stdout', text: 'first line\n' } });
    driver.state.editor.handleInput('\u0002');

    await vi.waitFor(() => { expect(screen()).toContain('Moved to background.'); });
    expect(detach).toHaveBeenCalledExactlyOnceWith('bash-task-1');
    expect(driver.state.footer.getTransientHint()).toBe('Moved to background. /tasks to view.');

    finish({ stdout: '', stderr: '', isError: false, backgrounded: true });
    emit({ type: 'shell.output', update: { kind: 'stdout', text: 'printed later\n' } });
    await Promise.resolve();
    expect(screen()).toContain('Moved to background.');
    expect(screen()).not.toContain('printed later');

    driver.state.editor.handleInput('\u0002');
    await vi.waitFor(() => { expect(driver.state.footer.getTransientHint()).toBe('No foreground task running.'); });
    expect(detach).toHaveBeenCalledOnce();
  });

  it('shows the result of a ! command that ended before Ctrl+B could move it', async () => {
    const { driver, emit, finish, screen } = await startShellCommand(async () => undefined);
    emit({ type: 'shell.started', taskId: 'bash-task-1' });

    driver.state.editor.handleInput('\u0002');
    await vi.waitFor(() => { expect(driver.state.footer.getTransientHint()).toBe('Command already finished.'); });
    finish({ stdout: 'all done', stderr: '', isError: false });

    await vi.waitFor(() => { expect(screen()).toContain('all done'); });
    expect(screen()).not.toContain('Moved to background.');
    expect(driver.state.appState.streamingPhase).toBe('idle');
  });

  it('keeps following a ! command that could not be moved to the background', async () => {
    const { driver, emit, finish, screen } = await startShellCommand(async () => {
      throw new Error('engine is gone');
    });
    emit({ type: 'shell.started', taskId: 'bash-task-1' });

    driver.state.editor.handleInput('\u0002');
    await vi.waitFor(() => { expect(screen()).toContain('Failed to move to background: engine is gone'); });
    finish({ stdout: 'all done', stderr: '', isError: false });

    await vi.waitFor(() => { expect(screen()).toContain('all done'); });
    expect(driver.state.appState.streamingPhase).toBe('idle');
  });

  it('collapses long ! output to its first 10 rows and expands it with ctrl+o', async () => {
    const stdout = Array.from({ length: 30 }, (_, i) => `row-${String(i + 1).padStart(2, '0')}`).join(
      '\n',
    );
    const runShellCommand = vi.fn(async () => ({ stdout, stderr: '', isError: false }));
    const session = makeSession({ runShellCommand });
    const { driver } = await makeDriver(session);
    driver.state.appState.inputMode = 'bash';
    driver.state.editor.inputMode = 'bash';

    driver.handleUserInput('seq 30');
    await vi.waitFor(() => {
      const transcript = stripSgr(driver.state.transcriptContainer.render(120).join('\n'));
      expect(transcript).toContain('… (20 more lines, ctrl+o to expand)');
    });

    let transcript = stripSgr(driver.state.transcriptContainer.render(120).join('\n'));
    expect(transcript).toContain('row-01');
    expect(transcript).not.toContain('row-11');

    driver.state.editor.onToggleToolExpand?.();
    transcript = stripSgr(driver.state.transcriptContainer.render(120).join('\n'));
    expect(transcript).toContain('row-30');
    expect(transcript).not.toContain('more lines');

    driver.state.editor.onToggleToolExpand?.();
    transcript = stripSgr(driver.state.transcriptContainer.render(120).join('\n'));
    expect(transcript).toContain('… (20 more lines, ctrl+o to expand)');
    expect(transcript).not.toContain('row-11');
  });

  it('a new ! card inherits an already-on ctrl+o expand state', async () => {
    const stdout = Array.from({ length: 30 }, (_, i) => `row-${String(i + 1).padStart(2, '0')}`).join(
      '\n',
    );
    let resolveCmd!: (value: { stdout: string; stderr: string; isError: boolean }) => void;
    const runShellCommand = vi.fn(
      () =>
        new Promise<{ stdout: string; stderr: string; isError: boolean }>((resolve) => {
          resolveCmd = resolve;
        }),
    );
    const session = makeSession({ runShellCommand });
    const { driver } = await makeDriver(session);
    driver.state.transcriptContainer.toggleToolOutputExpansion();
    driver.state.appState.inputMode = 'bash';
    driver.state.editor.inputMode = 'bash';

    driver.handleUserInput('seq 30');
    await Promise.resolve();
    const outputEntry = driver.state.transcriptEntries.at(-1);
    expect(outputEntry).toBeDefined();

    driver.sessionEventHandler.handleEvent(
      {
        type: 'shell.output',
        agentId: 'main',
        sessionId: 'ses-1',
        commandId: outputEntry!.id,
        update: { kind: 'stdout', text: stdout },
      } as Event,
      vi.fn(),
    );
    let transcript = stripSgr(driver.state.transcriptContainer.render(120).join('\n'));
    expect(transcript).toContain('row-01');
    expect(transcript).not.toContain('+25 lines');

    resolveCmd({ stdout, stderr: '', isError: false });
    await vi.waitFor(() => {
      const finished = stripSgr(driver.state.transcriptContainer.render(120).join('\n'));
      expect(finished).toContain('row-30');
    });
    transcript = stripSgr(driver.state.transcriptContainer.render(120).join('\n'));
    expect(transcript).toContain('row-01');
    expect(transcript).not.toContain('more lines');
  });

  it('renders cron fired events as distinct transcript entries', async () => {
    const { driver } = await makeDriver();

    driver.sessionEventHandler.handleEvent(
      {
        type: 'cron.fired',
        agentId: 'main',
        sessionId: 'ses-1',
        origin: {
          kind: 'cron_job',
          jobId: 'deadbeef',
          cron: '* * * * *',
          recurring: true,
          coalescedCount: 1,
          stale: false,
        },
        prompt: 'Remind the user: this is a once-per-minute reminder',
      } as Event,
      vi.fn(),
    );

    const entry = driver.state.transcriptEntries.at(-1);
    expect(entry).toMatchObject({
      kind: 'cron',
      content: 'Remind the user: this is a once-per-minute reminder',
      cronData: {
        jobId: 'deadbeef',
        cron: '* * * * *',
        coalescedCount: 1,
        stale: false,
      },
    });

    const transcript = stripSgr(driver.state.transcriptContainer.render(120).join('\n'));
    expect(transcript).toContain('Scheduled reminder fired');
    expect(transcript).toContain('* * * * *');
    expect(transcript).toContain('Remind the user: this is a once-per-minute reminder');
    expect(transcript).not.toContain('<cron-fire');
  });

  it('keeps the previous turn’s final answer mounted when a cron turn completes', async () => {
    const { driver } = await makeDriver();
    const emit = (event: Event) => driver.sessionEventHandler.handleEvent(event, () => {});
    let entrySeq = 0;
    const entry = (kind: 'user' | 'assistant', content: string, turnId?: string) => {
      entrySeq += 1;
      driver.appendTranscriptEntry({
        id: `cron-fold-${entrySeq}`,
        kind,
        turnId,
        renderMode: kind === 'assistant' ? 'markdown' : 'plain',
        content,
      });
    };

    entry('user', 'what is the answer?');
    emit({ type: 'turn.started', agentId: 'main', turnId: 1, origin: { kind: 'user' } } as Event);
    entry('assistant', 'working on it', '1');
    entry('assistant', 'FINAL-ANSWER', '1');
    emit({ type: 'turn.ended', agentId: 'main', turnId: 1, reason: 'completed', continuation: 'none' } as Event);

    expect(stripSgr(renderTranscript(driver))).toContain('FINAL-ANSWER');

    const cronOrigin = {
      kind: 'cron_job',
      jobId: 'job-42',
      cron: '*/5 * * * *',
      recurring: true,
      coalescedCount: 1,
      stale: false,
    };
    emit({ type: 'turn.started', agentId: 'main', turnId: 2, origin: cronOrigin } as Event);
    emit({ type: 'cron.fired', agentId: 'main', origin: cronOrigin, prompt: 'inspect the fleet' } as Event);
    entry('assistant', 'cron report part one', '2');
    entry('assistant', 'cron report final', '2');
    emit({ type: 'turn.ended', agentId: 'main', turnId: 2, reason: 'completed', continuation: 'none' } as Event);

    const transcript = stripSgr(renderTranscript(driver));
    expect(transcript).toContain('cron report final');
    expect(transcript).toContain('FINAL-ANSWER');
  });

  it('keeps the in-flight answer mounted when a cron fires mid-turn', async () => {
    const { driver } = await makeDriver();
    const emit = (event: Event) => driver.sessionEventHandler.handleEvent(event, () => {});
    let entrySeq = 0;
    const entry = (kind: 'user' | 'assistant', content: string, turnId?: string) => {
      entrySeq += 1;
      driver.appendTranscriptEntry({
        id: `cron-buffered-${entrySeq}`,
        kind,
        turnId,
        renderMode: kind === 'assistant' ? 'markdown' : 'plain',
        content,
      });
    };

    entry('user', 'what is the answer?');
    emit({ type: 'turn.started', agentId: 'main', turnId: 1, origin: { kind: 'user' } } as Event);
    entry('assistant', 'FINAL-ANSWER', '1');

    const cronOrigin = {
      kind: 'cron_job',
      jobId: 'job-42',
      cron: '*/5 * * * *',
      recurring: true,
      coalescedCount: 1,
      stale: false,
    };
    emit({ type: 'cron.fired', agentId: 'main', origin: cronOrigin, prompt: 'inspect the fleet' } as Event);
    entry('assistant', 'cron report part one', '1');
    entry('assistant', 'cron report final', '1');
    emit({ type: 'turn.ended', agentId: 'main', turnId: 1, reason: 'completed', continuation: 'none' } as Event);

    const transcript = stripSgr(renderTranscript(driver));
    expect(transcript).toContain('FINAL-ANSWER');
    expect(transcript).toContain('cron report final');
  });

  it('keeps the previous turn’s final answer mounted when a task-notification turn completes', async () => {
    const { driver } = await makeDriver();
    const emit = (event: Event) => driver.sessionEventHandler.handleEvent(event, () => {});
    let entrySeq = 0;
    const entry = (kind: 'user' | 'assistant', content: string, turnId?: string) => {
      entrySeq += 1;
      driver.appendTranscriptEntry({
        id: `task-fold-${entrySeq}`,
        kind,
        turnId,
        renderMode: kind === 'assistant' ? 'markdown' : 'plain',
        content,
      });
    };

    entry('user', 'what is the answer?');
    emit({ type: 'turn.started', agentId: 'main', turnId: 1, origin: { kind: 'user' } } as Event);
    entry('assistant', 'working on it', '1');
    entry('assistant', 'FINAL-ANSWER', '1');
    emit({ type: 'turn.ended', agentId: 'main', turnId: 1, reason: 'completed', continuation: 'none' } as Event);

    expect(stripSgr(renderTranscript(driver))).toContain('FINAL-ANSWER');

    emit({
      type: 'background.task.terminated',
      agentId: 'main',
      info: {
        taskId: 'task-1',
        kind: 'process',
        description: 'nightly sync',
        status: 'completed',
        exitCode: 0,
        startedAt: 0,
        endedAt: 1,
      },
    } as unknown as Event);
    const taskOrigin = {
      kind: 'task',
      taskId: 'task-1',
      status: 'completed',
      notificationId: 'ntf-1',
    };
    emit({ type: 'turn.started', agentId: 'main', turnId: 2, origin: taskOrigin } as Event);
    entry('assistant', 'task report part one', '2');
    entry('assistant', 'task report final', '2');
    emit({ type: 'turn.ended', agentId: 'main', turnId: 2, reason: 'completed', continuation: 'none' } as Event);

    const transcript = stripSgr(renderTranscript(driver));
    expect(transcript).toContain('task report final');
    expect(transcript).toContain('FINAL-ANSWER');
  });

  it('keeps the previous turn’s final answer mounted when a background-agent notification turn completes', async () => {
    const { driver } = await makeDriver();
    const emit = (event: Event) => driver.sessionEventHandler.handleEvent(event, () => {});
    let entrySeq = 0;
    const entry = (kind: 'user' | 'assistant', content: string, turnId?: string) => {
      entrySeq += 1;
      driver.appendTranscriptEntry({
        id: `agent-task-fold-${entrySeq}`,
        kind,
        turnId,
        renderMode: kind === 'assistant' ? 'markdown' : 'plain',
        content,
      });
    };

    entry('user', 'what is the answer?');
    emit({ type: 'turn.started', agentId: 'main', turnId: 1, origin: { kind: 'user' } } as Event);
    entry('assistant', 'working on it', '1');
    entry('assistant', 'FINAL-ANSWER', '1');
    emit({ type: 'turn.ended', agentId: 'main', turnId: 1, reason: 'completed', continuation: 'none' } as Event);

    expect(stripSgr(renderTranscript(driver))).toContain('FINAL-ANSWER');

    for (const fixtureEvent of subagentEvents('subagent.spawned', { subagentId: 'agent-9', subagentName: 'explore', parentToolCallId: 'tc-9', description: 'scout the fleet', runInBackground: true } as SubagentFixturePayload, { sessionId: 'ses-1', registry: registryFor(driver) })) {
      emit(fixtureEvent);
    }
    emit({
      type: 'background.task.started',
      agentId: 'main',
      info: {
        taskId: 'task-9',
        kind: 'agent',
        agentId: 'agent-9',
        description: 'scout the fleet',
        status: 'running',
        startedAt: 0,
      },
    } as unknown as Event);
    for (const fixtureEvent of subagentEvents('subagent.completed', { subagentId: 'agent-9', parentToolCallId: 'tc-9', resultSummary: 'fleet scouted' } as SubagentFixturePayload, { sessionId: 'ses-1', registry: registryFor(driver) })) {
      emit(fixtureEvent);
    }
    emit({
      type: 'background.task.terminated',
      agentId: 'main',
      info: {
        taskId: 'task-9',
        kind: 'agent',
        agentId: 'agent-9',
        description: 'scout the fleet',
        status: 'completed',
        startedAt: 0,
        endedAt: 1,
      },
    } as unknown as Event);

    const taskOrigin = {
      kind: 'task',
      taskId: 'task-9',
      status: 'completed',
      notificationId: 'ntf-9',
    };
    emit({ type: 'turn.started', agentId: 'main', turnId: 2, origin: taskOrigin } as Event);
    entry('assistant', 'agent report part one', '2');
    entry('assistant', 'agent report final', '2');
    emit({ type: 'turn.ended', agentId: 'main', turnId: 2, reason: 'completed', continuation: 'none' } as Event);

    const transcript = stripSgr(renderTranscript(driver));
    expect(transcript).toContain('agent report final');
    expect(transcript).toContain('FINAL-ANSWER');
    const terminalCards = driver.state.transcriptEntries.filter(
      (transcriptEntry) => transcriptEntry.backgroundAgentStatus?.phase === 'completed',
    );
    expect(terminalCards).toHaveLength(1);
  });

  it('anchors the fold boundary to the notification turn when another task terminates mid-turn', async () => {
    const { driver } = await makeDriver();
    const emit = (event: Event) => driver.sessionEventHandler.handleEvent(event, () => {});
    let entrySeq = 0;
    const entry = (kind: 'user' | 'assistant', content: string, turnId?: string) => {
      entrySeq += 1;
      driver.appendTranscriptEntry({
        id: `task-anchor-${entrySeq}`,
        kind,
        turnId,
        renderMode: kind === 'assistant' ? 'markdown' : 'plain',
        content,
      });
    };
    const terminate = (taskId: string) =>
      emit({
        type: 'background.task.terminated',
        agentId: 'main',
        info: {
          taskId,
          kind: 'process',
          description: `task ${taskId}`,
          status: 'completed',
          exitCode: 0,
          startedAt: 0,
          endedAt: 1,
        },
      } as unknown as Event);
    const taskOrigin = (taskId: string) => ({
      kind: 'task',
      taskId,
      status: 'completed',
      notificationId: `ntf-${taskId}`,
    });

    entry('user', 'first question');
    emit({ type: 'turn.started', agentId: 'main', turnId: 1, origin: { kind: 'user' } } as Event);
    entry('assistant', 'working', '1');
    entry('assistant', 'USER-FINAL', '1');
    emit({ type: 'turn.ended', agentId: 'main', turnId: 1, reason: 'completed', continuation: 'none' } as Event);

    terminate('task-1');
    emit({ type: 'turn.started', agentId: 'main', turnId: 2, origin: taskOrigin('task-1') } as Event);
    entry('assistant', 'report one intro', '2');
    terminate('task-2');
    entry('assistant', 'REPORT-ONE-FINAL', '2');
    emit({ type: 'turn.ended', agentId: 'main', turnId: 2, reason: 'completed', continuation: 'none' } as Event);

    emit({ type: 'turn.started', agentId: 'main', turnId: 3, origin: taskOrigin('task-2') } as Event);
    entry('assistant', 'report two intro', '3');
    entry('assistant', 'report two middle', '3');
    entry('assistant', 'REPORT-TWO-FINAL', '3');
    emit({ type: 'turn.ended', agentId: 'main', turnId: 3, reason: 'completed', continuation: 'none' } as Event);

    const transcript = stripSgr(renderTranscript(driver));
    expect(transcript).toContain('REPORT-ONE-FINAL');
    expect(transcript).toContain('REPORT-TWO-FINAL');
  });

  it('anchors the fold boundary by mounting a card when an abnormally terminated agent left none', async () => {
    const { driver } = await makeDriver();
    const emit = (event: Event) => driver.sessionEventHandler.handleEvent(event, () => {});
    let entrySeq = 0;
    const entry = (kind: 'user' | 'assistant', content: string, turnId?: string) => {
      entrySeq += 1;
      driver.appendTranscriptEntry({
        id: `agent-lost-fold-${entrySeq}`,
        kind,
        turnId,
        renderMode: kind === 'assistant' ? 'markdown' : 'plain',
        content,
      });
    };

    entry('user', 'what is the answer?');
    emit({ type: 'turn.started', agentId: 'main', turnId: 1, origin: { kind: 'user' } } as Event);
    entry('assistant', 'working on it', '1');
    entry('assistant', 'FINAL-ANSWER', '1');
    emit({ type: 'turn.ended', agentId: 'main', turnId: 1, reason: 'completed', continuation: 'none' } as Event);

    expect(stripSgr(renderTranscript(driver))).toContain('FINAL-ANSWER');

    emit({
      type: 'background.task.terminated',
      agentId: 'main',
      info: {
        taskId: 'task-lost',
        kind: 'agent',
        agentId: 'agent-lost',
        description: 'scout the fleet',
        status: 'timed_out',
        startedAt: 0,
        endedAt: 1,
      },
    } as unknown as Event);
    expect(
      driver.state.transcriptEntries.filter(
        (transcriptEntry) => transcriptEntry.backgroundAgentStatus !== undefined,
      ),
    ).toHaveLength(0);

    emit({
      type: 'turn.started',
      agentId: 'main',
      turnId: 2,
      origin: { kind: 'task', taskId: 'task-lost', status: 'timed_out', notificationId: 'ntf-lost' },
    } as Event);
    entry('assistant', 'timeout report final', '2');
    emit({ type: 'turn.ended', agentId: 'main', turnId: 2, reason: 'completed', continuation: 'none' } as Event);

    const transcript = stripSgr(renderTranscript(driver));
    expect(transcript).toContain('timeout report final');
    expect(transcript).toContain('FINAL-ANSWER');
    const terminalCards = driver.state.transcriptEntries.filter(
      (transcriptEntry) => transcriptEntry.backgroundAgentStatus !== undefined,
    );
    expect(terminalCards).toHaveLength(1);
    expect(terminalCards[0]!.backgroundAgentStatus?.phase).toBe('failed');
  });

  it('coalesces assistant delta component updates', async () => {
    vi.useFakeTimers();
    try {
      const { driver } = await makeDriver();
      vi.mocked(driver.state.ui.requestRender).mockClear();

      driver.sessionEventHandler.handleEvent(
        {
          type: 'assistant.delta',
          agentId: 'main',
          sessionId: 'ses-1',
          turnId: 1,
          delta: 'a',
        } as Event,
        vi.fn(),
      );
      const component = driver.streamingUI.getStreamingBlockComponent();
      if (component === undefined) throw new Error('expected streaming component');
      const updateSpy = vi.spyOn(component, 'updateContent');

      driver.sessionEventHandler.handleEvent(
        {
          type: 'assistant.delta',
          agentId: 'main',
          sessionId: 'ses-1',
          turnId: 1,
          delta: 'b',
        } as Event,
        vi.fn(),
      );
      driver.sessionEventHandler.handleEvent(
        {
          type: 'assistant.delta',
          agentId: 'main',
          sessionId: 'ses-1',
          turnId: 1,
          delta: 'c',
        } as Event,
        vi.fn(),
      );

      expect(updateSpy).not.toHaveBeenCalled();
      await vi.runOnlyPendingTimersAsync();

      expect(updateSpy).toHaveBeenCalledTimes(1);
      expect(updateSpy).toHaveBeenLastCalledWith('abc', { transient: true });
    } finally {
      vi.useRealTimers();
    }
  });

  describe('when a step stream is cut and retried', () => {
    async function makeStreamingDriver() {
      const { driver } = await makeDriver();
      const emit = (event: Record<string, unknown>): void => {
        driver.sessionEventHandler.handleEvent(
          { agentId: 'main', sessionId: 'ses-1', turnId: 1, ...event } as Event,
          vi.fn(),
        );
      };
      const transcript = (): string => stripSgr(renderTranscript(driver));
      const count = (type: abstract new (...args: never[]) => unknown): number =>
        driver.state.transcriptContainer.children.filter((child) => child instanceof type).length;
      const replies = (): string[] =>
        driver.state.transcriptEntries.filter((entry) => entry.kind === 'assistant').map((entry) => entry.content);
      return { driver, emit, transcript, count, replies };
    }

    function retryStep(emit: (event: Record<string, unknown>) => void, step: number, stepId: string): void {
      emit({ type: 'turn.step.stream_reset', step, stepId });
      emit({
        type: 'turn.step.retrying',
        step,
        failedAttempt: 1,
        nextAttempt: 2,
        maxAttempts: 3,
        delayMs: 0,
        errorName: 'APIConnectionError',
        errorMessage: 'stream ended early',
      });
      emit({ type: 'turn.step.started', step, stepId });
    }

    it('keeps only the retried reply', async () => {
      vi.useFakeTimers();
      try {
        const { emit, transcript, count, replies } = await makeStreamingDriver();
        emit({ type: 'turn.started', origin: { kind: 'user' } });
        emit({ type: 'turn.step.started', step: 1, stepId: 'step-1' });
        emit({ type: 'thinking.delta', delta: 'Planning the draft.' });
        emit({ type: 'assistant.delta', delta: 'Draft answer ' });
        emit({ type: 'assistant.delta', delta: 'that gets cut' });
        await vi.runOnlyPendingTimersAsync();
        expect(transcript()).toContain('Draft answer that gets cut');
        expect(count(ThinkingComponent)).toBe(1);

        retryStep(emit, 1, 'step-1');
        emit({ type: 'assistant.delta', delta: 'Final answer after the retry.' });
        emit({ type: 'turn.step.completed', step: 1, stepId: 'step-1' });
        emit({ type: 'turn.ended', reason: 'completed', continuation: 'none' });

        expect(transcript()).toContain('Final answer after the retry.');
        expect(transcript()).not.toContain('Draft answer');
        expect(count(ThinkingComponent)).toBe(0);
        expect(count(AssistantMessageComponent)).toBe(1);
        expect(replies()).toEqual(['Final answer after the retry.']);
      } finally {
        vi.useRealTimers();
      }
    });

    it('drops a tool call the cut stream was still writing', async () => {
      vi.useFakeTimers();
      try {
        const { driver, emit, transcript, count } = await makeStreamingDriver();
        emit({ type: 'turn.started', origin: { kind: 'user' } });
        emit({ type: 'turn.step.started', step: 1, stepId: 'step-1' });
        emit({ type: 'assistant.delta', delta: 'Writing the notes.' });
        const cutCall = 'call_cut';
        assert(isToolCallId(cutCall));
        emit({ type: 'tool.call.delta', toolCallId: cutCall, name: 'Write', argumentsPart: '{"path":"notes.md"' });
        await vi.runOnlyPendingTimersAsync();
        expect(count(ToolCallComponent)).toBe(1);
        expect(driver.streamingUI.timeline.call(cutCall)).toBeDefined();

        retryStep(emit, 1, 'step-1');
        emit({ type: 'assistant.delta', delta: 'Nothing to write after all.' });
        emit({ type: 'turn.step.completed', step: 1, stepId: 'step-1' });
        emit({ type: 'turn.ended', reason: 'completed', continuation: 'none' });

        expect(transcript()).toContain('Nothing to write after all.');
        expect(transcript()).not.toContain('Writing the notes.');
        expect(transcript()).not.toContain('notes.md');
        expect(count(ToolCallComponent)).toBe(0);
        expect(driver.streamingUI.timeline.call(cutCall)).toBeUndefined();
      } finally {
        vi.useRealTimers();
      }
    });

    it('drops reads the cut stream had already grouped', async () => {
      vi.useFakeTimers();
      try {
        const { emit, transcript, count } = await makeStreamingDriver();
        emit({ type: 'turn.started', origin: { kind: 'user' } });
        emit({ type: 'turn.step.started', step: 1, stepId: 'step-1' });
        emit({ type: 'tool.call.delta', toolCallId: 'call_read_a', name: 'Read', argumentsPart: '{"path":"first.txt"}' });
        await vi.runOnlyPendingTimersAsync();
        emit({ type: 'tool.call.delta', toolCallId: 'call_read_b', name: 'Read', argumentsPart: '{"path":"second.txt"}' });
        await vi.runOnlyPendingTimersAsync();
        expect(count(ReadGroupComponent)).toBe(1);

        retryStep(emit, 1, 'step-1');
        emit({ type: 'assistant.delta', delta: 'No files needed.' });
        emit({ type: 'turn.step.completed', step: 1, stepId: 'step-1' });
        emit({ type: 'turn.ended', reason: 'completed', continuation: 'none' });

        expect(transcript()).toContain('No files needed.');
        expect(transcript()).not.toContain('first.txt');
        expect(transcript()).not.toContain('second.txt');
        expect(count(ReadGroupComponent)).toBe(0);
        expect(count(ToolCallComponent)).toBe(0);
      } finally {
        vi.useRealTimers();
      }
    });

    it('keeps what earlier steps showed', async () => {
      vi.useFakeTimers();
      try {
        const { emit, transcript, count, replies } = await makeStreamingDriver();
        emit({ type: 'turn.started', origin: { kind: 'user' } });
        emit({ type: 'turn.step.started', step: 1, stepId: 'step-1' });
        emit({ type: 'thinking.delta', delta: 'Look at the file first.' });
        emit({ type: 'assistant.delta', delta: 'Checking the file.' });
        emit({ type: 'tool.call.delta', toolCallId: 'call_read', name: 'Read', argumentsPart: '{"path":"a.txt"}' });
        emit({ type: 'tool.call.started', toolCallId: 'call_read', name: 'Read', args: { path: 'a.txt' } });
        emit({ type: 'tool.result', toolCallId: 'call_read', output: 'hello' });
        emit({ type: 'turn.step.completed', step: 1, stepId: 'step-1' });
        emit({ type: 'turn.step.started', step: 2, stepId: 'step-2' });
        emit({ type: 'assistant.delta', delta: 'It says hel' });
        await vi.runOnlyPendingTimersAsync();

        retryStep(emit, 2, 'step-2');
        emit({ type: 'assistant.delta', delta: 'It says hello.' });
        emit({ type: 'turn.step.completed', step: 2, stepId: 'step-2' });
        emit({ type: 'turn.ended', reason: 'completed', continuation: 'none' });

        expect(transcript()).toContain('Checking the file.');
        expect(transcript()).toContain('It says hello.');
        expect(replies()).toEqual(['Checking the file.', 'It says hello.']);
        expect(count(ThinkingComponent)).toBe(1);
        expect(count(ToolCallComponent)).toBe(1);
        expect(count(AssistantMessageComponent)).toBe(2);
      } finally {
        vi.useRealTimers();
      }
    });

    it('ignores a reset for another step', async () => {
      vi.useFakeTimers();
      try {
        const { emit, transcript, replies } = await makeStreamingDriver();
        emit({ type: 'turn.started', origin: { kind: 'user' } });
        emit({ type: 'turn.step.started', step: 2, stepId: 'step-2' });
        emit({ type: 'assistant.delta', delta: 'Still streaming.' });
        await vi.runOnlyPendingTimersAsync();

        emit({ type: 'turn.step.stream_reset', step: 1, stepId: 'step-1' });
        await vi.runOnlyPendingTimersAsync();

        expect(transcript()).toContain('Still streaming.');
        expect(replies()).toEqual(['Still streaming.']);
      } finally {
        vi.useRealTimers();
      }
    });
  });

  it('flushes pending assistant deltas before turn completion', async () => {
    vi.useFakeTimers();
    try {
      const { driver } = await makeDriver();
      const sendQueued = vi.fn();
      driver.state.appState.streamingPhase = 'waiting';

      driver.sessionEventHandler.handleEvent(
        {
          type: 'assistant.delta',
          agentId: 'main',
          sessionId: 'ses-1',
          turnId: 1,
          delta: 'done',
        } as Event,
        sendQueued,
      );
      driver.sessionEventHandler.handleEvent(
        {
          type: 'turn.ended',
          agentId: 'main',
          sessionId: 'ses-1',
          turnId: 1,
          reason: 'completed',
          continuation: 'none',
        } as Event,
        sendQueued,
      );

      expect(stripSgr(renderTranscript(driver))).toContain('done');
    } finally {
      vi.useRealTimers();
    }
  });

  it('coalesces streaming tool-call argument preview updates', async () => {
    vi.useFakeTimers();
    try {
      const { driver } = await makeDriver();
      driver.streamingUI.setTurnId('1');
      driver.streamingUI.setStep(1);

      driver.sessionEventHandler.handleEvent(
        {
          type: 'tool.call.delta',
          agentId: 'main',
          sessionId: 'ses-1',
          turnId: 1,
          toolCallId: 'call_bash',
          name: 'Bash',
          argumentsPart: '{"command":"echo hi"}',
        } as Event,
        vi.fn(),
      );

      expect(driver.streamingUI.getToolComponent('call_bash')).toBeUndefined();
      expect(driver.streamingUI.hasActiveToolCall('call_bash')).toBe(false);

      await vi.runOnlyPendingTimersAsync();

      expect(driver.streamingUI.getToolComponent('call_bash')).toBeDefined();
      expect(driver.streamingUI.getActiveToolCall('call_bash')?.args).toMatchObject({
        command: 'echo hi',
      });
    } finally {
      vi.useRealTimers();
    }
  });

  it('cancels manual compaction from the editor', async () => {
    const { driver, session } = await makeDriver();
    driver.sessionEventHandler.handleEvent(
      {
        type: 'compaction.started',
        agentId: 'main',
        sessionId: 'ses-1',
        trigger: 'manual',
      } as Event,
      vi.fn(),
    );

    driver.state.editor.onEscape?.();

    expect(session.cancelCompaction).toHaveBeenCalledTimes(1);

    session.cancelCompaction.mockClear();
    driver.state.appState.isCompacting = true;
    driver.state.editor.onCtrlC?.();

    expect(session.cancelCompaction).toHaveBeenCalledTimes(1);
  });

  it('clears editor text before cancelling compaction on Ctrl-C', async () => {
    const { driver, session } = await makeDriver();
    driver.sessionEventHandler.handleEvent(
      {
        type: 'compaction.started',
        agentId: 'main',
        sessionId: 'ses-1',
        trigger: 'manual',
      } as Event,
      vi.fn(),
    );
    driver.state.editor.setText('draft while compacting');

    driver.state.editor.onCtrlC?.();

    expect(driver.state.editor.getText()).toBe('');
    expect(session.cancelCompaction).not.toHaveBeenCalled();
    expect(driver.state.appState.isCompacting).toBe(true);

    driver.state.editor.onCtrlC?.();

    expect(session.cancelCompaction).toHaveBeenCalledTimes(1);
  });

  it('dispatches the next queued message after compaction is cancelled', async () => {
    vi.useFakeTimers();
    try {
      const { driver } = await makeDriver();
      const sendQueued = vi.fn();
      const onAnimationFrame = () => {
        setTimeout(onAnimationFrame, 120);
      };
      setTimeout(onAnimationFrame, 120);
      driver.sessionEventHandler.handleEvent(
        {
          type: 'compaction.started',
          agentId: 'main',
          sessionId: 'ses-1',
          trigger: 'manual',
        } as Event,
        sendQueued,
      );
      driver.state.queuedMessages = [{ text: 'next' }];

      driver.sessionEventHandler.handleEvent(
        {
          type: 'compaction.cancelled',
          agentId: 'main',
          sessionId: 'ses-1',
        } as Event,
        sendQueued,
      );
      await vi.advanceTimersByTimeAsync(0);

      expect(driver.state.appState.isCompacting).toBe(false);
      expect(driver.state.appState.streamingPhase).toBe('idle');
      expect(driver.state.queuedMessages).toEqual([]);
      expect(sendQueued).toHaveBeenCalledWith({ text: 'next' });
      expect(driver.state.transcriptContainer.render(120).map(stripSgr).join('\n')).toContain(
        'Compaction cancelled',
      );
    } finally {
      vi.useRealTimers();
    }
  });

  it('keeps live compaction progress out of the transcript and expands the completed summary', async () => {
    const { driver } = await makeDriver();
    const sendQueued = vi.fn();

    driver.sessionEventHandler.handleEvent(
      {
        type: 'compaction.started',
        agentId: 'main',
        sessionId: 'ses-1',
        trigger: 'manual',
      } as Event,
      sendQueued,
    );

    const activity = driver.state.activityContainer.render(120).map(stripSgr).join('\n');
    const inProgress = driver.state.transcriptContainer.render(120).map(stripSgr).join('\n');
    expect(activity).toContain('Compacting…');
    expect(inProgress).not.toContain('Compacting context…');

    driver.sessionEventHandler.handleEvent(
      {
        type: 'compaction.completed',
        agentId: 'main',
        sessionId: 'ses-1',
        result: {
          summary: 'Keep the src/tui compaction notes.',
          compactedCount: 4,
          tokensBefore: 120,
          tokensAfter: 24,
        },
      } as Event,
      sendQueued,
    );

    const collapsed = driver.state.transcriptContainer.render(120).map(stripSgr).join('\n');
    expect(collapsed).toContain('Compaction complete');
    expect(collapsed).not.toContain('Keep the src/tui compaction notes.');

    driver.state.editor.onToggleToolExpand?.();

    const expanded = driver.state.transcriptContainer.render(120).map(stripSgr).join('\n');
    expect(driver.state.transcriptContainer.toolOutputExpanded).toBe(true);
    expect(expanded).toContain('Keep the src/tui compaction notes.');
  });

  it('honors existing tool output expansion when a compaction block is created', async () => {
    const { driver } = await makeDriver();
    const sendQueued = vi.fn();

    driver.state.editor.onToggleToolExpand?.();
    expect(driver.state.transcriptContainer.toolOutputExpanded).toBe(true);

    driver.sessionEventHandler.handleEvent(
      {
        type: 'compaction.started',
        agentId: 'main',
        sessionId: 'ses-1',
        trigger: 'manual',
      } as Event,
      sendQueued,
    );

    driver.sessionEventHandler.handleEvent(
      {
        type: 'compaction.completed',
        agentId: 'main',
        sessionId: 'ses-1',
        result: {
          summary: 'Keep the src/tui compaction notes.',
          compactedCount: 4,
          tokensBefore: 120,
          tokensAfter: 24,
        },
      } as Event,
      sendQueued,
    );

    const transcript = driver.state.transcriptContainer.render(120).map(stripSgr).join('\n');
    expect(transcript).toContain('Compaction complete');
    expect(transcript).toContain('Keep the src/tui compaction notes.');
  });

  it('renders an error instead of prompting when no model is selected', async () => {
    const { driver, session } = await makeDriver();
    driver.state.appState.model = '';

    driver.handleUserInput('hello');

    expect(session.prompt).not.toHaveBeenCalled();
    expect(driver.state.transcriptContainer.render(120).join('\n')).toContain('LLM not set');
  });

  it('dispatches /init to the active session and stays busy until the main turn ends', async () => {
    const session = makeSession();
    const { driver, harness } = await makeDriver(session);
    harness.track.mockClear();
    const emit = (event: Event) => driver.sessionEventHandler.handleEvent(event, () => {});

    driver.handleUserInput('/init');

    await vi.waitFor(() => {
      expect(harness.track).toHaveBeenCalledWith('init_complete', undefined);
    });
    expect(session.init).toHaveBeenCalledTimes(1);
    expect(session.prompt).not.toHaveBeenCalled();
    const initEntries = driver.state.transcriptEntries.filter((entry) => entry.kind === 'user');
    expect(initEntries.map((entry) => entry.content)).toEqual([DEFAULT_INIT_PROMPT]);
    expect(stripSgr(renderTranscript(driver))).not.toContain('/init: generate AGENTS.md');
    expect(driver.state.appState.streamingPhase).not.toBe('idle');
    expect(driver.state.livePane.mode).toBe('waiting');

    emit({ type: 'turn.started', agentId: 'main', turnId: 1, origin: { kind: 'user' } } as Event);
    expect(driver.state.appState.streamingPhase).not.toBe('idle');
    emit({ type: 'turn.ended', agentId: 'main', turnId: 1, reason: 'completed', continuation: 'none' } as Event);

    await vi.waitFor(() => {
      expect(driver.state.appState.streamingPhase).toBe('idle');
    });
    expect(driver.state.livePane.mode).toBe('idle');
  });

  it('shows the /init submission error and clears busy state', async () => {
    const session = makeSession({
      init: vi.fn(async () => {
        throw new Error('Main agent has no model bound');
      }),
    });
    const { driver } = await makeDriver(session);

    driver.handleUserInput('/init');

    await vi.waitFor(() => {
      expect(stripSgr(renderTranscript(driver))).toContain('Init failed: Main agent has no model bound');
    });
    expect(driver.state.appState.streamingPhase).toBe('idle');
  });

  it('queues a message typed during the /init turn and sends it once the turn ends', async () => {
    const session = makeSession();
    const { driver } = await makeDriver(session);
    const emit = (event: Event) =>
      driver.sessionEventHandler.handleEvent(event, (item) => {
        driver.sendQueuedMessage(session, item);
      });

    driver.handleUserInput('/init');
    await vi.waitFor(() => {
      expect(session.init).toHaveBeenCalledTimes(1);
    });
    emit({ type: 'turn.started', agentId: 'main', turnId: 1, origin: { kind: 'user' } } as Event);
    driver.handleUserInput('What does AGENTS.md say?');
    expect(driver.state.queuedMessages.map((item) => item.text)).toEqual(['What does AGENTS.md say?']);
    expect(session.prompt).not.toHaveBeenCalled();

    emit({ type: 'turn.ended', agentId: 'main', turnId: 1, reason: 'completed', continuation: 'none' } as Event);

    await vi.waitFor(() => {
      expect(session.prompt).toHaveBeenCalledTimes(1);
    });
    expect(driver.state.queuedMessages).toEqual([]);
  });

  it('starts /btw through a forked side agent without changing the main busy state', async () => {
    const session = makeSession();
    const { driver, harness } = await makeDriver(session);
    harness.track.mockClear();
    driver.state.appState.streamingPhase = 'composing';
    driver.state.livePane.mode = 'thinking';

    driver.handleUserInput('/btw What are you working on right now?');

    await vi.waitFor(() => {
      expect(session.startBtw).toHaveBeenCalledWith();
    });
    await vi.waitFor(() => {
      expect(session.prompt).toHaveBeenCalledWith('What are you working on right now?');
    });
    expect(session.steer).not.toHaveBeenCalled();
    expect(driver.state.appState.streamingPhase).toBe('composing');
    expect(driver.state.livePane.mode).toBe('thinking');
    expect(harness.track).toHaveBeenCalledWith('input_command', { command: 'btw' });
  });

  it('opens /btw without a question and sends the first panel input to a side agent', async () => {
    const session = makeSession();
    const { driver } = await makeDriver(session);

    driver.handleUserInput('/btw');

    await vi.waitFor(() => {
      expect(session.startBtw).toHaveBeenCalledWith();
    });
    expect(session.prompt).not.toHaveBeenCalled();
    expect(stripSgr(renderBtwPanel(driver))).toContain('Ready for a side question…');

    driver.handleUserInput('What are you working on right now?');

    await vi.waitFor(() => {
      expect(session.prompt).toHaveBeenCalledWith('What are you working on right now?');
    });
    expect(session.steer).not.toHaveBeenCalled();
    expect(stripSgr(renderBtwPanel(driver))).toContain('Q: What are you working on right now?');
  });

  it('sends /btw panel input with inline skills via promptWithSkills (v2 engine)', async () => {
    const session = makeSession({
      id: 'ses-lazy',
      listSkills: vi.fn(async () => [
        { name: 'review', description: 'Review skill', path: '/tmp/review', source: 'user' },
      ]),
    });
    const startupInput: KimiTUIStartupInput = {
      ...makeStartupInput(),
      cliOptions: { ...makeStartupInput().cliOptions, model: 'k2' },
    };
    const { driver } = await makeDriver(
      session,
      {
        listWorkspaceSkills: vi.fn(async () => [
          { name: 'review', description: 'Review skill', path: '/tmp/review', source: 'user' },
        ]),
        listPluginCommands: vi.fn(async () => []),
      },
      startupInput,
    );
    await (
      driver as unknown as { refreshSkillCommands(): Promise<void> }
    ).refreshSkillCommands();

    driver.handleUserInput('/btw');
    await vi.waitFor(() => {
      expect(session.startBtw).toHaveBeenCalledWith();
    });
    expect(stripSgr(renderBtwPanel(driver))).toContain('Ready for a side question…');

    driver.handleUserInput('check /skill:review');

    await vi.waitFor(() => {
      expect(session.promptWithSkills).toHaveBeenCalledWith('check /skill:review', [
        { name: 'review' },
      ]);
    });
    expect(session.prompt).not.toHaveBeenCalled();
  });

  it.each([
    { prefix: '/skill:review inspect', skills: [{ name: 'review', args: expect.stringContaining('Attached image file:') }] },
    { prefix: 'inspect /skill:review', skills: [{ name: 'review' }] },
    { prefix: '/skill:review /skill:security', skills: [{ name: 'review' }, { name: 'security' }] },
  ])('sends a skill image to the open BTW panel without releasing it with the main turn ($prefix)', async ({ prefix, skills }) => {
    const agentScopes: string[] = [];
    const session = makeSession({
      listSkills: vi.fn(async () => [
        { name: 'review', description: 'Review skill', path: '/tmp/review', source: 'user' },
        { name: 'security', description: 'Security skill', path: '/tmp/security', source: 'user' },
      ]),
      promptWithSkills: vi.fn(async () => { agentScopes.push(harness.interactiveAgentId); }),
    });
    const { driver, harness } = await makeDriver(session);
    await (
      driver as unknown as { refreshSkillCommands(s: unknown): Promise<void> }
    ).refreshSkillCommands(session);
    await openBtwPanel(driver, session);
    getMountedBtwPanel(driver).markDone();
    const imageStore = (driver as unknown as { imageStore: ImageAttachmentStore }).imageStore;
    const attachment = stagedImage(imageStore, 'file-btw-image');
    const input = `${prefix} ${attachment.placeholder}`;
    driver.state.editor.setText(input);
    driver.state.editor.handleInput('\r');

    await vi.waitFor(() => {
      expect(session.promptWithSkills).toHaveBeenCalledWith([
        { type: 'text', text: `${prefix} ` },
        { type: 'image_url', imageUrl: { url: 'kimi-file://file-btw-image' } },
      ], skills);
    });
    expect(agentScopes).toEqual(['agent-btw']);
    expect(stripSgr(renderBtwPanel(driver))).toContain(input);
    emitTurn(driver, 1);
    expect(harness.deleteFile).not.toHaveBeenCalled();
    driver.sessionEventHandler.handleEvent({
      type: 'turn.started', sessionId: session.id, agentId: 'agent-btw',
      turnId: 1, origin: { kind: 'user' },
    } as Event, () => {});
    driver.sessionEventHandler.handleEvent({
      type: 'turn.ended', sessionId: session.id, agentId: 'agent-btw',
      turnId: 1, reason: 'completed', continuation: 'none',
    } as Event, () => {});
    await vi.waitFor(() => {
      expect(harness.deleteFile).toHaveBeenCalledExactlyOnceWith('file-btw-image');
    });
  });

  it.each(['ready', 'timeout', 'closed'] as const)('keeps a pending BTW skill video with its intended recipient (%s)', async (outcome) => {
    const home = await makeTempHome();
    vi.stubEnv('KIMI_CODE_HOME', home);
    const sourcePath = join(home, 'example.mp4');
    await writeFile(sourcePath, 'example video');
    const session = makeSession({
      listSkills: vi.fn(async () => [
        { name: 'review', description: 'Review skill', path: '/tmp/review', source: 'user' },
      ]),
    });
    const { driver, harness } = await makeDriver(session);
    await (
      driver as unknown as { refreshSkillCommands(s: unknown): Promise<void> }
    ).refreshSkillCommands(session);
    await openBtwPanel(driver, session);
    getMountedBtwPanel(driver).markDone();
    const imageStore = (driver as unknown as { imageStore: ImageAttachmentStore }).imageStore;
    const attachment = imageStore.addVideo('video/mp4', sourcePath);
    let finishIngestion!: () => void;
    attachment.pending = new Promise<void>((resolve) => {
      finishIngestion = () => {
        imageStore.completeVideo(attachment, { fileId: 'file-btw-video' });
        resolve();
      };
    });
    const input = `/skill:review inspect ${attachment.placeholder}`;
    vi.useFakeTimers();
    try {
      driver.state.editor.setText(input);
      driver.state.editor.handleInput('\r');
      expect(session.promptWithSkills).not.toHaveBeenCalled();
      if (outcome === 'closed') driver.btwPanelController.closeOrCancel();
      if (outcome === 'timeout') {
        driver.state.editor.setText('keep this draft');
        await vi.advanceTimersByTimeAsync(2_000);
        expect(stripSgr(renderBtwPanel(driver))).toContain('still uploading');
        expect(driver.state.editor.getText()).toBe('keep this draft');
      }
      finishIngestion();
      await vi.advanceTimersByTimeAsync(0);
      if (outcome === 'ready') {
        expect(session.promptWithSkills).toHaveBeenCalledExactlyOnceWith([
          { type: 'text', text: '/skill:review inspect ' },
          { type: 'video_url', videoUrl: { url: 'kimi-file://file-btw-video' } },
        ], [{ name: 'review', args: expect.stringContaining('Attached video file:') }]);
        driver.sessionEventHandler.handleEvent({
          type: 'turn.started', sessionId: session.id, agentId: 'agent-btw',
          turnId: 1, origin: { kind: 'user' },
        } as Event, () => {});
        driver.btwPanelController.closeOrCancel();
        driver.sessionEventHandler.handleEvent({
          type: 'turn.ended', sessionId: session.id, agentId: 'agent-btw',
          turnId: 1, reason: 'cancelled', continuation: 'none',
        } as Event, () => {});
        await vi.advanceTimersByTimeAsync(0);
        expect(harness.deleteFile).toHaveBeenCalledExactlyOnceWith('file-btw-video');
      } else {
        expect(session.promptWithSkills).not.toHaveBeenCalled();
        expect(session.prompt).toHaveBeenCalledTimes(1);
        expect(imageStore.get(attachment.id)?.fileId).toBe('file-btw-video');
      }
    } finally {
      finishIngestion();
      vi.useRealTimers();
    }
  });

  it('reports a BTW skill failure without refilling the editor', async () => {
    const session = makeSession({
      listSkills: vi.fn(async () => [
        { name: 'review', description: 'Review skill', path: '/tmp/review', source: 'user' },
      ]),
      promptWithSkills: vi.fn()
        .mockRejectedValueOnce(new Error('Prompt rejected'))
        .mockResolvedValue(undefined),
    });
    const { driver, harness } = await makeDriver(session);
    await (
      driver as unknown as { refreshSkillCommands(s: unknown): Promise<void> }
    ).refreshSkillCommands(session);
    await openBtwPanel(driver, session);
    getMountedBtwPanel(driver).markDone();
    const imageStore = (driver as unknown as { imageStore: ImageAttachmentStore }).imageStore;
    const attachment = stagedImage(imageStore, 'file-btw-retry');
    const input = `/skill:review inspect ${attachment.placeholder}`;
    driver.state.editor.setText(input);
    driver.state.editor.handleInput('\r');
    await vi.waitFor(() => {
      expect(stripSgr(renderBtwPanel(driver))).toContain('Prompt rejected');
      expect(driver.state.editor.getText()).toBe('');
    });
    await vi.waitFor(() => {
      expect(harness.deleteFile).toHaveBeenCalledExactlyOnceWith('file-btw-retry');
    });
    expect(driver.state.queuedMessages).toEqual([]);
    expect(session.promptWithSkills).toHaveBeenCalledOnce();
  });

  it('activates inline skills in the initial /btw prompt (v2 engine)', async () => {
    const variants = [
      { name: 'review', description: 'Review skill', path: '/work/A/review/SKILL.md', source: 'project', workspaceDir: '/work/A' },
      { name: 'review', description: 'Review skill', path: '/work/B/review/SKILL.md', source: 'project', workspaceDir: '/work/B' },
    ];
    const session = makeSession({
      id: 'ses-lazy',
      listSkills: vi.fn(async () => variants),
    });
    const startupInput: KimiTUIStartupInput = {
      ...makeStartupInput(),
      cliOptions: { ...makeStartupInput().cliOptions, model: 'k2' },
    };
    const { driver } = await makeDriver(
      session,
      {
        listWorkspaceSkills: vi.fn(async () => variants),
        listPluginCommands: vi.fn(async () => []),
      },
      startupInput,
    );
    await (
      driver as unknown as { refreshSkillCommands(): Promise<void> }
    ).refreshSkillCommands();
    driver.restoreInputText('/btw check this /skill:review', [
      { skillName: 'review', path: '/work/B/review/SKILL.md' },
    ]);

    driver.handleUserInput('/btw check this /skill:review');

    await vi.waitFor(() => {
      expect(session.promptWithSkills).toHaveBeenCalledWith('check this /skill:review', [
        { name: 'review', path: '/work/B/review/SKILL.md' },
      ]);
    });
    expect(session.prompt).not.toHaveBeenCalled();
  });

  it('restores the selected variant after lazy session creation fails for /btw', async () => {
    const input = '/btw check this /skill:review';
    const selectedPath = '/work/B/review/SKILL.md';
    const variants = [
      { name: 'review', description: 'Review skill', path: '/work/A/review/SKILL.md', source: 'project', workspaceDir: '/work/A' },
      { name: 'review', description: 'Review skill', path: selectedPath, source: 'project', workspaceDir: '/work/B' },
    ];
    const session = makeSession({
      id: 'ses-lazy',
      listSkills: vi.fn(async () => variants),
    });
    const startupInput: KimiTUIStartupInput = {
      ...makeStartupInput(),
      cliOptions: { ...makeStartupInput().cliOptions, model: 'k2' },
    };
    const { driver, harness } = await makeDriver(
      session,
      {
        listWorkspaceSkills: vi.fn(async () => variants),
        listPluginCommands: vi.fn(async () => []),
      },
      startupInput,
    );
    await (
      driver as unknown as { refreshSkillCommands(): Promise<void> }
    ).refreshSkillCommands();
    driver.restoreInputText(input, [{ skillName: 'review', path: selectedPath }]);
    harness.createSession.mockRejectedValueOnce(new Error('create failed'));

    driver.state.editor.handleInput('\r');

    await vi.waitFor(() => {
      expect(stripSgr(renderTranscript(driver))).toContain('Failed to start a session: create failed');
    });
    expect(driver.state.editor.getText()).toBe(input);
    expect(driver.skillVariantPathForCommand('skill:review', input.indexOf('/skill:review'))).toBe(selectedPath);

    driver.state.editor.handleInput('\r');

    await vi.waitFor(() => {
      expect(session.promptWithSkills).toHaveBeenCalledWith('check this /skill:review', [
        { name: 'review', path: selectedPath },
      ]);
    });
    expect(harness.createSession).toHaveBeenCalledTimes(2);
  });

  it('cancels a BTW skill prompt while its image upload is pending', async () => {
    let finish!: () => void;
    const session = makeSession({
      listSkills: vi.fn(async () => [
        { name: 'review', description: 'Review skill', path: '/tmp/review', source: 'user' },
      ]),
    });
    const { driver } = await makeDriver(session);
    await (driver as unknown as { refreshSkillCommands(s: unknown): Promise<void> }).refreshSkillCommands(session);
    await openBtwPanel(driver, session);
    getMountedBtwPanel(driver).markDone();
    const store = (driver as unknown as { imageStore: ImageAttachmentStore }).imageStore;
    const attachment = store.addImage(new Uint8Array([1]), 'image/png', 1, 1);
    attachment.pending = new Promise<void>((resolve) => {
      finish = () => {
        attachment.fileId = 'file-btw-upload';
        attachment.pending = undefined;
        resolve();
      };
    });
    driver.handleUserInput(`inspect /skill:review ${attachment.placeholder}`);
    expect(driver.btwPanelController.cancelRunning()).toBe(true);
    finish!();
    await vi.waitFor(() => { expect(getMountedBtwPanel(driver).isRunning()).toBe(false); });
    expect(session.promptWithSkills).not.toHaveBeenCalled();
  });

  it('cancels a BTW skill prompt still waiting for media ingestion', async () => {
    const home = await makeTempHome();
    vi.stubEnv('KIMI_CODE_HOME', home);
    const sourcePath = join(home, 'example.mp4');
    await writeFile(sourcePath, 'example video');
    const session = makeSession({
      listSkills: vi.fn(async () => [
        { name: 'review', description: 'Review skill', path: '/tmp/review', source: 'user' },
      ]),
    });
    const { driver } = await makeDriver(session);
    await (
      driver as unknown as { refreshSkillCommands(s: unknown): Promise<void> }
    ).refreshSkillCommands(session);
    await openBtwPanel(driver, session);
    getMountedBtwPanel(driver).markDone();
    const imageStore = (driver as unknown as { imageStore: ImageAttachmentStore }).imageStore;
    const attachment = imageStore.addVideo('video/mp4', sourcePath);
    let finishIngestion!: () => void;
    attachment.pending = new Promise<void>((resolve) => {
      finishIngestion = () => {
        imageStore.completeVideo(attachment, { fileId: 'file-btw-cancel' });
        resolve();
      };
    });
    driver.state.editor.setText(`/skill:review inspect ${attachment.placeholder}`);
    driver.state.editor.handleInput('\r');
    expect(getMountedBtwPanel(driver).isRunning()).toBe(true);

    expect(driver.btwPanelController.cancelRunning()).toBe(true);
    finishIngestion();

    await vi.waitFor(() => {
      expect(getMountedBtwPanel(driver).isRunning()).toBe(false);
    });
    expect(session.promptWithSkills).not.toHaveBeenCalled();
    expect(stripSgr(renderBtwPanel(driver))).toContain('Interrupted by user');
  });

  it('activates a leading skill token in the initial /btw prompt (v2 engine)', async () => {
    const session = makeSession({
      id: 'ses-lazy',
      listSkills: vi.fn(async () => [
        { name: 'review', description: 'Review skill', path: '/tmp/review', source: 'user' },
      ]),
    });
    const startupInput: KimiTUIStartupInput = {
      ...makeStartupInput(),
      cliOptions: { ...makeStartupInput().cliOptions, model: 'k2' },
    };
    const { driver } = await makeDriver(
      session,
      {
        listWorkspaceSkills: vi.fn(async () => [
          { name: 'review', description: 'Review skill', path: '/tmp/review', source: 'user' },
        ]),
        listPluginCommands: vi.fn(async () => []),
      },
      startupInput,
    );
    await (
      driver as unknown as { refreshSkillCommands(): Promise<void> }
    ).refreshSkillCommands();

    driver.handleUserInput('/btw /skill:review check this');

    await vi.waitFor(() => {
      expect(session.promptWithSkills).toHaveBeenCalledWith('/skill:review check this', [
        { name: 'review' },
      ]);
    });
    expect(session.prompt).not.toHaveBeenCalled();
  });

  it('keeps /btw as the leading command when its prompt mentions multiple skills (v2 engine)', async () => {
    const session = makeSession({
      id: 'ses-lazy',
      listSkills: vi.fn(async () => [
        { name: 'review', description: 'Review skill', path: '/tmp/review', source: 'user' },
        { name: 'security', description: 'Security skill', path: '/tmp/security', source: 'user' },
      ]),
    });
    const startupInput: KimiTUIStartupInput = {
      ...makeStartupInput(),
      cliOptions: { ...makeStartupInput().cliOptions, model: 'k2' },
    };
    const { driver } = await makeDriver(
      session,
      {
        listWorkspaceSkills: vi.fn(async () => [
          { name: 'review', description: 'Review skill', path: '/tmp/review', source: 'user' },
          { name: 'security', description: 'Security skill', path: '/tmp/security', source: 'user' },
        ]),
        listPluginCommands: vi.fn(async () => []),
      },
      startupInput,
    );
    await (
      driver as unknown as { refreshSkillCommands(): Promise<void> }
    ).refreshSkillCommands();

    driver.handleUserInput('/btw check /skill:review /skill:security');

    await vi.waitFor(() => {
      expect(session.startBtw).toHaveBeenCalledWith();
    });
    await vi.waitFor(() => {
      expect(session.promptWithSkills).toHaveBeenCalledWith('check /skill:review /skill:security', [
        { name: 'review' },
        { name: 'security' },
      ]);
    });
    expect(session.prompt).not.toHaveBeenCalled();
  });

  it('cancels an unused /btw side agent when closing an empty panel', async () => {
    const session = makeSession();
    const { driver } = await makeDriver(session);

    driver.handleUserInput('/btw');

    await vi.waitFor(() => {
      expect(session.startBtw).toHaveBeenCalledWith();
    });
    driver.state.editor.onEscape?.();

    expect(session.cancel).toHaveBeenCalledOnce();
    expect(driver.state.btwPanelContainer.children).toHaveLength(0);
  });

  it('renders /btw output in a dedicated panel instead of an Agent tool card', async () => {
    const session = makeSession();
    const { driver } = await makeDriver(session);
    await openBtwPanel(driver, session, 'What are you working on right now?');

    driver.sessionEventHandler.handleEvent(
      {
        type: 'assistant.delta',
        agentId: 'agent-btw',
        sessionId: 'ses-1',
        turnId: 0,
        delta: 'I am implementing the dedicated /btw panel.',
      } as Event,
      () => {},
    );
    driver.sessionEventHandler.handleEvent(
      {
        type: 'turn.ended',
        agentId: 'agent-btw',
        sessionId: 'ses-1',
        turnId: 0,
        reason: 'completed',
        continuation: 'none',
      } as Event,
      () => {},
    );

    expect(driver.state.btwPanelContainer.children).toHaveLength(2);
    expect(driver.state.btwPanelContainer.render(120)[0]?.trim()).toBe('');
    expect(getMountedBtwPanel(driver).isRunning()).toBe(false);
    expect(driver.state.editor.focused).toBe(true);

    const transcript = stripSgr(renderTranscript(driver));
    const panel = stripSgr(renderBtwPanel(driver));
    const editorTopBorder = stripSgr(driver.state.editor.render(80)[0] ?? '');
    expect(panel).toContain('BTW ─ Esc close');
    expect(panel).not.toContain('ctrl+o expand');
    expect(editorTopBorder.startsWith('├')).toBe(true);
    expect(editorTopBorder.endsWith('┤')).toBe(true);

    driver.state.editor.handleInput('/');
    const highlightedEditorTopBorder = stripSgr(driver.state.editor.render(80)[0] ?? '');
    expect(highlightedEditorTopBorder.startsWith('╭')).toBe(true);
    expect(highlightedEditorTopBorder.endsWith('╮')).toBe(true);
    expect(panel).not.toContain('BTW done');
    expect(panel).not.toContain('BTW running');
    expect(panel).not.toContain('BTW failed');
    expect(panel).not.toContain('Ask:');
    expect(panel).not.toContain('Type follow-up');
    expect(panel).toContain('Q: What are you working on right now?');
    expect(panel).toContain('I am implementing the dedicated /btw panel.');
    expect(panel).not.toContain('Agent');
    expect(transcript).not.toContain('BTW');
    expect(transcript).not.toContain('Esc close');
    expect(transcript).not.toContain('I am implementing the dedicated /btw panel.');
  });

  it('keeps the /btw panel closest to the input after later transcript output', async () => {
    const session = makeSession();
    const { driver } = await makeDriver(session);
    await openBtwPanel(driver, session);

    driver.sessionEventHandler.handleEvent(
      {
        type: 'assistant.delta',
        agentId: 'agent-btw',
        sessionId: 'ses-1',
        turnId: 0,
        delta: 'side answer',
      } as Event,
      () => {},
    );
    driver.sessionEventHandler.handleEvent(
      {
        type: 'turn.ended',
        agentId: 'agent-btw',
        sessionId: 'ses-1',
        turnId: 0,
        reason: 'completed',
        continuation: 'none',
      } as Event,
      () => {},
    );

    driver.sessionEventHandler.handleEvent(
      {
        type: 'turn.started',
        agentId: 'main',
        sessionId: 'ses-1',
        turnId: 1,
        origin: { kind: 'user' },
      } as Event,
      () => {},
    );
    driver.sessionEventHandler.handleEvent(
      {
        type: 'assistant.delta',
        agentId: 'main',
        sessionId: 'ses-1',
        turnId: 1,
        delta: 'main answer after btw',
      } as Event,
      () => {},
    );
    driver.streamingUI.flushNow();

    const transcript = stripSgr(renderTranscript(driver));
    const panel = stripSgr(renderBtwPanel(driver));
    const rootChildren = driver.state.ui.children;
    expect(rootChildren.indexOf(driver.state.surveyContainer)).toBe(
      rootChildren.indexOf(driver.state.editorContainer) - 1,
    );
    expect(rootChildren.indexOf(driver.state.btwPanelContainer)).toBe(
      rootChildren.indexOf(driver.state.surveyContainer) - 1,
    );
    expect(transcript).toContain('main answer after btw');
    expect(transcript).not.toContain('side answer');
    expect(panel).toContain('BTW');
    expect(panel).not.toContain('BTW done');
    expect(panel).not.toContain('BTW running');
    expect(panel).not.toContain('BTW failed');
    expect(panel).toContain('side answer');
    expect(panel).not.toContain('main answer after btw');
  });

  it('renders only the tail of /btw thinking output', async () => {
    const session = makeSession();
    const { driver } = await makeDriver(session);
    await openBtwPanel(driver, session);

    driver.sessionEventHandler.handleEvent(
      {
        type: 'thinking.delta',
        agentId: 'agent-btw',
        sessionId: 'ses-1',
        turnId: 0,
        delta: ['line1', 'line2', 'line3', 'line4', 'line5', 'line6', 'line7'].join('\n'),
      } as Event,
      () => {},
    );

    const transcript = stripSgr(renderTranscript(driver));
    const panel = stripSgr(renderBtwPanel(driver));
    expect(transcript).not.toContain('line7');
    expect(panel).not.toContain('line1');
    expect(panel).not.toContain('line5');
    expect(panel).toContain('line6');
    expect(panel).toContain('line7');
  });

  it('renders /btw body at its actual content height when under the cap', async () => {
    const session = makeSession();
    const { driver } = await makeDriver(session);
    await openBtwPanel(driver, session);

    const lines = getMountedBtwPanel(driver).render(80).map(stripSgr);
    expect(lines).toHaveLength(3);
    expect(lines.join('\n')).toContain('Q: side question');
    expect(lines.join('\n')).toContain('Waiting for answer…');
  });

  it('keeps /btw panel height stable when final output is shorter than thinking', async () => {
    const session = makeSession();
    const { driver } = await makeDriver(session);
    await openBtwPanel(driver, session);

    driver.sessionEventHandler.handleEvent(
      {
        type: 'thinking.delta',
        agentId: 'agent-btw',
        sessionId: 'ses-1',
        turnId: 0,
        delta: 'thinking line 1\nthinking line 2',
      } as Event,
      () => {},
    );

    const mountedPanel = getMountedBtwPanel(driver);
    const thinkingLines = mountedPanel.render(80).map(stripSgr);

    driver.sessionEventHandler.handleEvent(
      {
        type: 'assistant.delta',
        agentId: 'agent-btw',
        sessionId: 'ses-1',
        turnId: 0,
        delta: 'final answer',
      } as Event,
      () => {},
    );
    driver.sessionEventHandler.handleEvent(
      {
        type: 'turn.ended',
        agentId: 'agent-btw',
        sessionId: 'ses-1',
        turnId: 0,
        reason: 'completed',
        continuation: 'none',
      } as Event,
      () => {},
    );

    const finalLines = mountedPanel.render(80).map(stripSgr);
    expect(finalLines).toHaveLength(thinkingLines.length);
    expect(finalLines.join('\n')).toContain('final answer');
    expect(finalLines.at(-1)).toMatch(/^│\s+│$/);
  });

  it('caps /btw height to one-third of the terminal and supports scrolling', async () => {
    const session = makeSession();
    const { driver } = await makeDriver(session);
    setTerminalRows(driver, 15);
    await openBtwPanel(driver, session, 'question 1');

    const panel = getMountedBtwPanel(driver);
    panel.appendAnswer('answer 1');
    panel.markDone();
    for (let i = 2; i <= 8; i++) {
      panel.submit(`question ${String(i)}`);
      panel.appendAnswer(`answer ${String(i)}`);
      panel.markDone();
    }

    const collapsed = panel.render(80).map(stripSgr);
    expect(collapsed).toHaveLength(5);
    expect(collapsed.join('\n')).toContain('BTW ─ Esc close · ↑↓ scroll');
    expect(collapsed.join('\n')).not.toContain('ctrl+o expand');
    expect(collapsed.join('\n')).toContain('question 8');
    expect(collapsed.join('\n')).toContain('answer 8');
    expect(collapsed.join('\n')).not.toContain('question 1');

    driver.state.editor.setText('draft main input');
    const collapsedWithInput = panel.render(80).map(stripSgr);
    expect(collapsedWithInput.join('\n')).toContain('BTW ─ Esc close');
    expect(collapsedWithInput.join('\n')).not.toContain('↑↓ scroll');
    driver.state.editor.setText('');

    const requestRender = vi.mocked(driver.state.ui.requestRender);
    requestRender.mockClear();
    for (let i = 0; i < 20; i++) {
      driver.state.editor.handleInput('\u001B[A');
    }
    const scrolledUp = panel.render(80).map(stripSgr);
    expect(requestRender).toHaveBeenCalled();
    expect(scrolledUp.join('\n')).toContain('question 1');
    expect(scrolledUp.join('\n')).not.toContain('answer 8');

    panel.appendAnswer('\nstreamed tail while scrolled');
    expect(panel.render(80).map(stripSgr)).toEqual(scrolledUp);

    requestRender.mockClear();
    for (let i = 0; i < 20; i++) {
      driver.state.editor.handleInput('\u001B[B');
    }
    const scrolledDown = panel.render(80).map(stripSgr);
    expect(requestRender).toHaveBeenCalled();
    expect(scrolledDown.join('\n')).toContain('question 8');
    expect(scrolledDown.join('\n')).toContain('answer 8');
    expect(scrolledDown.join('\n')).toContain('streamed tail while scrolled');

    setTerminalRows(driver, 4);
    const tiny = panel.render(80).map(stripSgr);
    expect(tiny).toHaveLength(3);
    expect(tiny.join('\n')).not.toContain('ctrl+o expand');
    expect(tiny.join('\n')).toContain('answer 8');

    requestRender.mockClear();
    driver.state.editor.onToggleToolExpand?.();
    expect(driver.state.transcriptContainer.toolOutputExpanded).toBe(true);
    expect(panel.render(80).map(stripSgr)).toEqual(tiny);
  });

  it('cancels and closes a running /btw panel on Escape', async () => {
    const session = makeSession();
    const { driver } = await makeDriver(session);
    await openBtwPanel(driver, session);

    const panel = getMountedBtwPanel(driver);
    expect(panel.isRunning()).toBe(true);
    expect(driver.state.editor.focused).toBe(true);

    const requestRender = vi.mocked(driver.state.ui.requestRender);
    requestRender.mockClear();
    driver.state.editor.onEscape?.();

    expect(session.cancel).toHaveBeenCalledOnce();
    expect(driver.state.btwPanelContainer.children).toHaveLength(0);
    expect(requestRender.mock.calls.at(-1)).toEqual([true]);
    const editorTopBorder = stripSgr(driver.state.editor.render(80)[0] ?? '');
    expect(editorTopBorder.startsWith('╭')).toBe(true);
    expect(editorTopBorder.endsWith('╮')).toBe(true);
    expect(driver.state.editor.focused).toBe(true);
  });

  it('cancels a running /btw panel on Ctrl-C without closing it or cancelling main streaming', async () => {
    const session = makeSession();
    const { driver, harness } = await makeDriver(session);
    const cancelledAgentIds: string[] = [];
    session.cancel.mockImplementation(async () => {
      cancelledAgentIds.push(harness.interactiveAgentId);
    });
    await openBtwPanel(driver, session);
    driver.state.appState.streamingPhase = 'waiting';
    driver.state.editor.setText('draft main input');

    const panel = getMountedBtwPanel(driver);
    expect(panel.isRunning()).toBe(true);

    driver.state.editor.onCtrlC?.();

    expect(session.cancel).toHaveBeenCalledOnce();
    expect(cancelledAgentIds).toEqual(['agent-btw']);
    expect(getMountedBtwPanel(driver)).toBe(panel);
    expect(driver.state.btwPanelContainer.children).toHaveLength(2);
    expect(driver.state.editor.focused).toBe(true);
    expect(driver.state.editor.getText()).toBe('draft main input');
    expect(driver.state.appState.streamingPhase).toBe('waiting');
  });

  it('preserves rendered /btw output when a running panel is cancelled', async () => {
    const session = makeSession();
    const { driver } = await makeDriver(session);
    await openBtwPanel(driver, session);
    driver.sessionEventHandler.handleEvent(
      {
        type: 'assistant.delta',
        agentId: 'agent-btw',
        sessionId: 'ses-1',
        turnId: 0,
        delta: 'partial side answer',
      } as Event,
      () => {},
    );

    driver.state.editor.onCtrlC?.();
    driver.sessionEventHandler.handleEvent(
      {
        type: 'turn.ended',
        agentId: 'agent-btw',
        sessionId: 'ses-1',
        turnId: 0,
        reason: 'cancelled',
        continuation: 'none',
      } as Event,
      () => {},
    );

    const panel = stripSgr(renderBtwPanel(driver));
    expect(panel).toContain('partial side answer');
    expect(panel).toContain('Interrupted by user');
  });

  it('cancels a running /btw panel when starting a new session clears it', async () => {
    const initialSession = makeSession({ id: 'ses-initial' });
    const nextSession = makeSession({ id: 'ses-next' });
    const createSession = vi.fn(async () => nextSession);
    const { driver, harness } = await makeDriver(initialSession, { createSession });
    const cancelledAgentIds: string[] = [];
    initialSession.cancel.mockImplementation(async () => {
      cancelledAgentIds.push(harness.interactiveAgentId);
    });
    await openBtwPanel(driver, initialSession);

    driver.handleUserInput('/new');

    await vi.waitFor(() => {
      expect(driver.getCurrentSessionId()).toBe('ses-next');
    });
    expect(initialSession.cancel).toHaveBeenCalledOnce();
    expect(cancelledAgentIds).toEqual(['agent-btw']);
    expect(nextSession.cancel).not.toHaveBeenCalled();
    expect(driver.state.btwPanelContainer.children).toHaveLength(0);
  });

  it('closes a completed /btw panel on Ctrl-C without cancelling main streaming', async () => {
    const session = makeSession();
    const { driver } = await makeDriver(session);
    await openBtwPanel(driver, session);

    driver.sessionEventHandler.handleEvent(
      {
        type: 'turn.ended',
        agentId: 'agent-btw',
        sessionId: 'ses-1',
        turnId: 0,
        reason: 'completed',
        continuation: 'none',
      } as Event,
      () => {},
    );
    driver.state.appState.streamingPhase = 'waiting';
    driver.state.editor.setText('draft main input');

    expect(getMountedBtwPanel(driver).isRunning()).toBe(false);

    driver.state.editor.onCtrlC?.();

    expect(session.cancel).not.toHaveBeenCalled();
    expect(driver.state.btwPanelContainer.children).toHaveLength(0);
    expect(driver.state.editor.focused).toBe(true);
    expect(driver.state.editor.getText()).toBe('draft main input');
    expect(driver.state.appState.streamingPhase).toBe('waiting');
  });

  it('closes a completed /btw panel on Escape without cancelling it', async () => {
    const session = makeSession();
    const { driver } = await makeDriver(session);
    await openBtwPanel(driver, session);

    driver.sessionEventHandler.handleEvent(
      {
        type: 'turn.ended',
        agentId: 'agent-btw',
        sessionId: 'ses-1',
        turnId: 0,
        reason: 'completed',
        continuation: 'none',
      } as Event,
      () => {},
    );

    const panel = getMountedBtwPanel(driver);
    expect(panel.isRunning()).toBe(false);
    expect(driver.state.editor.focused).toBe(true);

    driver.state.editor.onEscape?.();

    expect(session.cancel).not.toHaveBeenCalled();
    expect(driver.state.btwPanelContainer.children).toHaveLength(0);
    expect(driver.state.editor.focused).toBe(true);
  });

  it('sends follow-up /btw input through ordinary prompt on the same side agent', async () => {
    const session = makeSession();
    const { driver } = await makeDriver(session);
    await openBtwPanel(driver, session, 'first question');

    driver.sessionEventHandler.handleEvent(
      {
        type: 'turn.ended',
        agentId: 'agent-btw',
        sessionId: 'ses-1',
        turnId: 0,
        reason: 'completed',
        continuation: 'none',
      } as Event,
      () => {},
    );

    const panel = getMountedBtwPanel(driver);
    expect(panel.isRunning()).toBe(false);
    driver.handleUserInput('follow up');

    await vi.waitFor(() => {
      expect(session.prompt).toHaveBeenCalledWith('follow up');
    });
    expect(session.prompt).toHaveBeenCalledTimes(2);
    expect(driver.state.btwPanelContainer.children).toHaveLength(2);
    expect(driver.state.editor.focused).toBe(true);
  });

  it('keeps main input pointed at /btw while the panel is open', async () => {
    let resolveBtwPrompt: (() => void) | undefined;
    const session = makeSession({
      prompt: vi.fn(
        () =>
          new Promise<void>((resolve) => {
            resolveBtwPrompt = resolve;
          }),
      ),
    });
    const { driver, harness } = await makeDriver(session);

    await openBtwPanel(driver, session, 'slow side question');

    expect(harness.interactiveAgentId).toBe('main');
    driver.handleUserInput('follow-up while btw prompt is pending');
    driver.handleUserInput('another follow-up while btw prompt is pending');

    expect(session.prompt).toHaveBeenCalledTimes(1);
    expect(driver.state.queuedMessages).toEqual([]);
    expect(driver.state.editor.getText()).toBe('another follow-up while btw prompt is pending');
    expect(stripSgr(renderTranscript(driver))).not.toContain(
      'Wait for /btw to finish before sending another question.',
    );
    expect(
      countOccurrences(
        stripSgr(renderBtwPanel(driver)),
        'Wait for /btw to finish before sending another question.',
      ),
    ).toBe(2);

    driver.sessionEventHandler.handleEvent(
      {
        type: 'turn.ended',
        agentId: 'agent-btw',
        sessionId: 'ses-1',
        turnId: 0,
        reason: 'completed',
        continuation: 'none',
      } as Event,
      () => {},
    );

    expect(stripSgr(renderBtwPanel(driver))).not.toContain(
      'Wait for /btw to finish before sending another question.',
    );

    resolveBtwPrompt?.();
  });

  it('keeps the selected variant when a busy /btw restores the draft', async () => {
    const input = 'check /skill:review';
    const selectedPath = '/work/B/review/SKILL.md';
    const variants = [
      { name: 'review', description: 'Review skill', path: '/work/A/review/SKILL.md', source: 'project', workspaceDir: '/work/A' },
      { name: 'review', description: 'Review skill', path: selectedPath, source: 'project', workspaceDir: '/work/B' },
    ];
    const session = makeSession({
      listSkills: vi.fn(async () => variants),
      prompt: vi.fn(() => new Promise<void>(() => {})),
    });
    const { driver } = await makeDriver(session);
    await (
      driver as unknown as { refreshSkillCommands(s: unknown): Promise<void> }
    ).refreshSkillCommands(session);
    await openBtwPanel(driver, session);
    driver.restoreInputText(input, [{ skillName: 'review', path: selectedPath }]);

    driver.state.editor.handleInput('\r');

    await vi.waitFor(() => {
      expect(driver.state.editor.getText()).toBe(input);
    });
    await Promise.resolve();
    expect(driver.skillVariantPathForCommand('skill:review', input.indexOf('/skill:review'))).toBe(selectedPath);

    getMountedBtwPanel(driver).markDone();
    driver.state.editor.handleInput('\r');

    await vi.waitFor(() => {
      expect(session.promptWithSkills).toHaveBeenCalledWith(input, [
        { name: 'review', path: selectedPath },
      ]);
    });
  });

  it('replaces a running /btw panel when another /btw command is submitted', async () => {
    const session = makeSession({
      startBtw: vi.fn()
        .mockResolvedValueOnce('agent-btw-1')
        .mockResolvedValueOnce('agent-btw-2'),
    });
    const { driver } = await makeDriver(session);
    await openBtwPanel(driver, session, 'first question');

    const firstPanel = getMountedBtwPanel(driver);
    expect(firstPanel.isRunning()).toBe(true);

    driver.handleUserInput('/btw second question');

    await vi.waitFor(() => {
      expect(session.startBtw).toHaveBeenCalledTimes(2);
    });
    await vi.waitFor(() => {
      expect(session.prompt).toHaveBeenCalledWith('second question');
    });

    const secondPanel = getMountedBtwPanel(driver);
    expect(secondPanel).not.toBe(firstPanel);
    expect(session.cancel).toHaveBeenCalledTimes(1);
    expect(session.prompt).toHaveBeenCalledTimes(2);

    driver.sessionEventHandler.handleEvent(
      {
        type: 'assistant.delta',
        agentId: 'agent-btw-1',
        sessionId: 'ses-1',
        turnId: 0,
        delta: 'answer from old side agent',
      } as Event,
      () => {},
    );
    driver.sessionEventHandler.handleEvent(
      {
        type: 'assistant.delta',
        agentId: 'agent-btw-2',
        sessionId: 'ses-1',
        turnId: 1,
        delta: 'answer from new side agent',
      } as Event,
      () => {},
    );

    const renderedPanel = stripSgr(renderBtwPanel(driver));
    expect(renderedPanel).not.toContain('answer from old side agent');
    expect(renderedPanel).toContain('answer from new side agent');
  });

  it('does not run /btw without a selected model', async () => {
    const { driver, session } = await makeDriver();

    driver.state.appState.model = '';
    driver.handleUserInput('/btw');
    expect(session.startBtw).not.toHaveBeenCalled();
    expect(driver.state.btwPanelContainer.children).toHaveLength(0);
    expect(stripSgr(renderTranscript(driver))).toContain('LLM not set');

    driver.handleUserInput('/btw What are you doing now?');

    expect(session.startBtw).not.toHaveBeenCalled();
    expect(stripSgr(renderTranscript(driver))).toContain('LLM not set');
  });

  it('says why a custom command failed and is ready for the next message', async () => {
    const activatePluginCommand = vi.fn(async () => {
      throw new Error('command file is missing');
    });
    const session = makeSession({ activatePluginCommand });
    const { driver } = await makeDriver(session);
    driver.pluginCommandMap.set('trip:route', 'trip');

    driver.handleUserInput('/trip:route by rail');

    await vi.waitFor(() => {
      expect(stripSgr(renderTranscript(driver))).toContain('Command "trip:route" failed: command file is missing');
    });
    expect(activatePluginCommand).toHaveBeenCalledWith('trip', 'route', 'by rail');
    expect(driver.state.appState.streamingPhase).toBe('idle');
  });

  it('says that /model does not know a name instead of opening the list', async () => {
    const { driver } = await makeDriver();

    driver.handleUserInput('/model k9');

    await vi.waitFor(() => {
      expect(stripSgr(renderTranscript(driver))).toContain('Unknown model alias: k9');
    });
    expect(driver.state.editorReplacementMounted).toBe(false);
    expect(driver.state.appState.model).toBe('k2');
  });

  it('blocks prompts, inline skills, and plugin commands when the session model is not configured', async () => {
    const activatePluginCommand = vi.fn(async () => {});
    const session = makeSession({ activatePluginCommand });
    const { driver } = await makeDriver(session);
    const skillDriver = driver as unknown as { skillCommandMap: Map<string, string> };
    skillDriver.skillCommandMap.set('review', 'review');
    driver.pluginCommandMap.set('demo:run', 'demo');
    driver.state.appState.model = 'removed-model';

    driver.handleUserInput('hello after removal');
    driver.handleUserInput('/review');
    driver.handleUserInput('/demo:run');
    driver.handleUserInput('/btw side question');
    driver.handleUserInput('/init');

    await vi.waitFor(() => {
      expect(stripSgr(renderTranscript(driver))).toContain(
        'Error: Model "removed-model" is not configured in config.toml. Use /model to select an available model.',
      );
    });
    expect(session.prompt).not.toHaveBeenCalled();
    expect(session.promptWithSkills).not.toHaveBeenCalled();
    expect(activatePluginCommand).not.toHaveBeenCalled();
    expect(session.startBtw).not.toHaveBeenCalled();
    expect(driver.state.btwPanelContainer.children).toHaveLength(0);
    expect(session.init).not.toHaveBeenCalled();
    expect(driver.deferUserMessages).toBe(false);

    driver.state.appState.availableModels['removed-model'] = {
      provider: 'test',
      model: 'removed-wire',
      maxContextSize: 100,
    };
    driver.handleUserInput('hello after re-adding');

    await vi.waitFor(() => {
      expect(session.prompt).toHaveBeenCalledTimes(1);
    });
  });

  it('blocks input routed to an open /btw panel when the session model becomes unavailable', async () => {
    const { driver, session } = await makeDriver();
    await openBtwPanel(driver, session);
    session.prompt.mockClear();
    driver.state.appState.model = 'removed-model';

    driver.handleUserInput('follow up in btw');

    await vi.waitFor(() => {
      expect(stripSgr(renderTranscript(driver))).toContain(
        'Error: Model "removed-model" is not configured in config.toml. Use /model to select an available model.',
      );
    });
    expect(session.prompt).not.toHaveBeenCalled();
  });

  it('does not close the active session when switching to the same session instance', async () => {
    const { driver, session } = await makeDriver();

    await driver.setSession(session);

    expect(session.close).not.toHaveBeenCalled();
  });

  it('shows the resume warning when switching to a session whose model is unavailable', async () => {
    const { driver } = await makeDriver();
    const resumed = makeSession({
      id: 'ses-removed',
      getResumeState: vi.fn(() => ({
        sessionMetadata: {},
        agents: {},
        warning:
          'Session model "removed-model" is not configured in config.toml. Use /model to select an available model.',
      })),
    });

    await driver.switchToSession(resumed as unknown as Session, 'Resumed session (ses-removed).');

    expect(stripSgr(renderTranscript(driver))).toContain(
      'Warning: Session model "removed-model" is not configured in config.toml. Use /model to select an available model.',
    );
    expect(stripSgr(renderTranscript(driver))).toContain('Resumed session (ses-removed).');
  });

  it('recomputes contextUsage when a status update carries contextTokens without it', async () => {
    const { driver } = await makeDriver();
    driver.state.appState.contextTokens = 0;
    driver.state.appState.maxContextTokens = 1_000_000;
    driver.state.appState.contextUsage = 0.74;

    driver.sessionEventHandler.handleEvent(
      {
        type: 'agent.status.updated',
        agentId: 'main',
        sessionId: 'ses-1',
        contextTokens: 180_000,
      } as Event,
      vi.fn(),
    );

    expect(driver.state.appState.contextTokens).toBe(180_000);
    expect(driver.state.appState.contextUsage).toBeCloseTo(0.18);
  });

  it('recomputes contextUsage when a status update carries maxContextTokens without it', async () => {
    const { driver } = await makeDriver();
    driver.state.appState.contextTokens = 180_000;
    driver.state.appState.maxContextTokens = 256_000;
    driver.state.appState.contextUsage = 180_000 / 256_000;

    driver.sessionEventHandler.handleEvent(
      {
        type: 'agent.status.updated',
        agentId: 'main',
        sessionId: 'ses-1',
        maxContextTokens: 1_000_000,
      } as Event,
      vi.fn(),
    );

    expect(driver.state.appState.maxContextTokens).toBe(1_000_000);
    expect(driver.state.appState.contextUsage).toBeCloseTo(0.18);
  });

  it('keeps an explicit contextUsage from status updates instead of recomputing', async () => {
    const { driver } = await makeDriver();
    driver.state.appState.contextTokens = 100;
    driver.state.appState.maxContextTokens = 1_000_000;
    driver.state.appState.contextUsage = 0;

    driver.sessionEventHandler.handleEvent(
      {
        type: 'agent.status.updated',
        agentId: 'main',
        sessionId: 'ses-1',
        contextTokens: 180_000,
        maxContextTokens: 1_000_000,
        contextUsage: 0.42,
      } as Event,
      vi.fn(),
    );

    expect(driver.state.appState.contextUsage).toBe(0.42);
  });

  it('zeroes contextUsage when a recomputation has no known context window', async () => {
    const { driver } = await makeDriver();
    driver.state.appState.contextTokens = 180_000;
    driver.state.appState.maxContextTokens = 0;
    driver.state.appState.contextUsage = 0.74;

    driver.sessionEventHandler.handleEvent(
      {
        type: 'agent.status.updated',
        agentId: 'main',
        sessionId: 'ses-1',
        contextTokens: 190_000,
      } as Event,
      vi.fn(),
    );

    expect(driver.state.appState.contextUsage).toBe(0);
  });

  it('applies the effective thinking effort from status updates', async () => {
    const { driver } = await makeDriver();

    driver.sessionEventHandler.handleEvent(
      {
        type: 'agent.status.updated',
        agentId: 'main',
        sessionId: 'ses-1',
        model: 'turbo',
        thinkingEffort: 'mid',
      } as Event,
      vi.fn(),
    );

    expect(driver.state.appState.model).toBe('turbo');
    expect(driver.state.appState.thinkingEffort).toBe('mid');
  });

  it('applies tower mode from status updates', async () => {
    const { driver } = await makeDriver();

    driver.sessionEventHandler.handleEvent(
      {
        type: 'agent.status.updated',
        agentId: 'main',
        sessionId: 'ses-1',
        towerMode: true,
      } as Event,
      vi.fn(),
    );
    expect(driver.state.appState.towerMode).toBe(true);

    driver.sessionEventHandler.handleEvent(
      {
        type: 'agent.status.updated',
        agentId: 'main',
        sessionId: 'ses-1',
        towerMode: false,
      } as Event,
      vi.fn(),
    );
    expect(driver.state.appState.towerMode).toBe(false);
  });

  it('renders a marker when tower mode exits because a goal was activated', async () => {
    const { driver } = await makeDriver();

    driver.sessionEventHandler.handleEvent(
      {
        type: 'agent.status.updated',
        agentId: 'main',
        sessionId: 'ses-1',
        towerMode: true,
      } as Event,
      vi.fn(),
    );
    expect(driver.state.appState.towerMode).toBe(true);

    driver.sessionEventHandler.handleEvent(
      {
        type: 'agent.status.updated',
        agentId: 'main',
        sessionId: 'ses-1',
        towerMode: false,
        towerExitReason: 'mode-mutex',
      } as Event,
      vi.fn(),
    );

    expect(driver.state.appState.towerMode).toBe(false);
    const transcript = stripSgr(renderTranscript(driver));
    expect(countOccurrences(transcript, 'Tower mode ended — a goal was activated')).toBe(1);
  });

  it('does not render the goal-exit marker for a reasonless tower exit', async () => {
    const { driver } = await makeDriver();

    driver.sessionEventHandler.handleEvent(
      {
        type: 'agent.status.updated',
        agentId: 'main',
        sessionId: 'ses-1',
        towerMode: true,
      } as Event,
      vi.fn(),
    );
    driver.sessionEventHandler.handleEvent(
      {
        type: 'agent.status.updated',
        agentId: 'main',
        sessionId: 'ses-1',
        towerMode: false,
      } as Event,
      vi.fn(),
    );

    expect(driver.state.appState.towerMode).toBe(false);
    expect(stripSgr(renderTranscript(driver))).not.toContain('Tower mode ended');
  });

  it('renders swarm mode markers from /swarm commands, not tool-triggered status updates', async () => {
    const { driver } = await makeDriver();

    driver.sessionEventHandler.handleEvent(
      {
        type: 'agent.status.updated',
        agentId: 'main',
        sessionId: 'ses-1',
        swarmMode: true,
      } as Event,
      vi.fn(),
    );

    expect(driver.state.appState.swarmMode).toBe(true);
    expect(stripSgr(renderTranscript(driver))).not.toContain('Swarm activated');

    let transcript = stripSgr(renderTranscript(driver));
    expect(countOccurrences(transcript, 'Swarm activated')).toBe(0);

    driver.sessionEventHandler.handleEvent(
      {
        type: 'agent.status.updated',
        agentId: 'main',
        sessionId: 'ses-1',
        swarmMode: false,
      } as Event,
      vi.fn(),
    );

    expect(driver.state.appState.swarmMode).toBe(false);
    transcript = stripSgr(renderTranscript(driver));
    expect(transcript).not.toContain('Swarm deactivated');
    expect(transcript).not.toContain('Swarm ended');

    expect(countOccurrences(transcript, 'Swarm activated')).toBe(0);
    expect(countOccurrences(transcript, 'Swarm deactivated')).toBe(0);
    expect(countOccurrences(transcript, 'Swarm ended')).toBe(0);
  });

  it('syncs permission mode from agent.status.updated events', async () => {
    const { driver } = await makeDriver();
    driver.state.appState.permissionMode = 'manual';

    driver.sessionEventHandler.handleEvent(
      {
        type: 'agent.status.updated',
        agentId: 'main',
        sessionId: 'ses-1',
        permission: 'auto',
      } as Event,
      vi.fn(),
    );

    expect(driver.state.appState.permissionMode).toBe('auto');

    driver.sessionEventHandler.handleEvent(
      {
        type: 'agent.status.updated',
        agentId: 'main',
        sessionId: 'ses-1',
        permission: 'yolo',
      } as Event,
      vi.fn(),
    );

    expect(driver.state.appState.permissionMode).toBe('yolo');
  });

  it('renders an ended marker when a one-shot /swarm task exits', async () => {
    const { driver, session } = await makeDriver(undefined);
    driver.state.appState.permissionMode = 'auto';

    driver.handleUserInput('/swarm Ship feature X');

    await vi.waitFor(() => {
      expect(session.setSwarmMode).toHaveBeenCalledWith(true, 'task');
    });
    await vi.waitFor(() => {
      expect(countOccurrences(stripSgr(renderTranscript(driver)), 'Swarm activated')).toBe(1);
    });
    let transcript = stripSgr(renderTranscript(driver));
    expect(countOccurrences(transcript, 'Swarm activated')).toBe(1);
    const usageNotice = transcript.indexOf(
      'High usage: Swarm is built for large parallel jobs and can use many times the tokens',
    );
    expect(usageNotice).toBeGreaterThan(transcript.indexOf('Swarm activated'));
    expect(transcript).toContain("run /swarm off when you're done.");
    expect(transcript).not.toContain('Swarm ended');

    driver.sessionEventHandler.handleEvent(
      {
        type: 'agent.status.updated',
        agentId: 'main',
        sessionId: 'ses-1',
        swarmMode: false,
      } as Event,
      vi.fn(),
    );

    expect(driver.state.appState.swarmMode).toBe(false);
    transcript = stripSgr(renderTranscript(driver));
    expect(countOccurrences(transcript, 'Swarm activated')).toBe(1);
    expect(countOccurrences(transcript, 'Swarm ended')).toBe(1);
    expect(transcript).not.toContain('Swarm deactivated');
  });

  it('cancels the running /init turn through the session', async () => {
    const session = makeSession();
    const { driver } = await makeDriver(session);
    const emit = (event: Event) => driver.sessionEventHandler.handleEvent(event, () => {});

    driver.handleUserInput('/init');
    await vi.waitFor(() => {
      expect(session.init).toHaveBeenCalledTimes(1);
    });
    emit({ type: 'turn.started', agentId: 'main', turnId: 1, origin: { kind: 'user' } } as Event);

    driver.state.editor.onEscape?.();

    await vi.waitFor(() => {
      expect(session.cancel).toHaveBeenCalledTimes(1);
    });
  });

  it('does not run /init when no model is selected', async () => {
    const { driver, session } = await makeDriver();
    driver.state.appState.model = '';

    driver.handleUserInput('/init');

    expect(session.init).not.toHaveBeenCalled();
    expect(driver.state.transcriptContainer.render(120).join('\n')).toContain('LLM not set');
  });

  it('shows the login prompt for auth.login_required session errors', async () => {
    const { driver } = await makeDriver();

    driver.sessionEventHandler.handleEvent(
      {
        type: 'error',
        agentId: 'main',
        sessionId: 'ses-1',
        code: 'auth.login_required',
        message: 'OAuth provider credentials were rejected.',
        retryable: false,
      } as Event,
      vi.fn(),
    );

    const transcript = stripSgr(renderTranscript(driver));
    expect(transcript).toContain('OAuth login expired. Send /login to login.');
    expect(transcript).not.toContain('[auth.login_required]');
    expect(transcript).not.toContain('/export-debug-zip');
  });

  it('shows a programmatic abort reason instead of reporting a user interruption', async () => {
    const { driver } = await makeDriver();

    driver.sessionEventHandler.handleEvent(
      {
        type: 'turn.step.interrupted',
        agentId: 'main',
        sessionId: 'ses-1',
        turnId: 1,
        step: 1,
        reason: 'aborted',
        message: 'Tool execution timed out',
      } as Event,
      vi.fn(),
    );

    const transcript = stripSgr(renderTranscript(driver));
    expect(transcript).toContain('Error: Tool execution timed out');
    expect(transcript).not.toContain('Interrupted by user');
  });

  it('distinguishes steered steps from user interruptions', async () => {
    const { driver } = await makeDriver();

    driver.sessionEventHandler.handleEvent(
      {
        type: 'turn.step.interrupted',
        agentId: 'main',
        sessionId: 'ses-1',
        turnId: 1,
        step: 1,
        reason: 'steered',
      } as Event,
      vi.fn(),
    );

    const steeredTranscript = stripSgr(renderTranscript(driver));
    expect(steeredTranscript).not.toContain('step interrupted (steered)');
    expect(steeredTranscript).not.toContain('Interrupted by user');

    driver.sessionEventHandler.handleEvent(
      {
        type: 'turn.step.interrupted',
        agentId: 'main',
        sessionId: 'ses-1',
        turnId: 1,
        step: 1,
        reason: 'aborted',
      } as Event,
      vi.fn(),
    );

    expect(stripSgr(renderTranscript(driver))).toContain('Interrupted by user');
  });

  it('appends the /export-debug-zip hint beneath session error messages', async () => {
    const { driver } = await makeDriver();

    driver.sessionEventHandler.handleEvent(
      {
        type: 'error',
        agentId: 'main',
        sessionId: 'ses-1',
        code: 'compaction.failed',
        message: "APIStatusError: 400 the message at position 82 with role 'assistant' must not be empty",
        retryable: false,
      } as Event,
      vi.fn(),
    );

    const transcript = stripSgr(driver.state.transcriptContainer.render(200).join('\n'));
    expect(transcript).toContain('Error: [compaction.failed]');
    expect(transcript).toContain('If this persists, run `/export-debug-zip`');
    expect(transcript).toContain("Please don't share it publicly");
    expect(transcript).not.toContain('kimi export');
  });

  it('keeps consecutive approvals pending until each is answered', async () => {
    const { driver } = await makeDriver();
    const controller = (driver as any).approvalController;
    const payload = (id: string) => ({
      id,
      tool_call_id: id,
      tool_name: 'Bash',
      action: 'Run command',
      description: 'Run a command',
      display: [],
      choices: [{ label: 'Allow', response: 'approved' }],
    });
    const first = controller.show(payload('approval-1'));
    const second = controller.show(payload('approval-2'));
    const third = controller.show(payload('approval-3'));

    controller.respond({ decision: 'approved' });
    await expect(first).resolves.toMatchObject({ decision: 'approved' });
    expect(controller.hasPending()).toBe(true);
    controller.respond({ decision: 'approved' });
    await expect(second).resolves.toMatchObject({ decision: 'approved' });
    expect(controller.hasPending()).toBe(true);
    controller.respond({ decision: 'approved' });
    await expect(third).resolves.toMatchObject({ decision: 'approved' });
    expect(controller.hasPending()).toBe(false);
  });

  it('keeps consecutive questions pending until each is answered', async () => {
    const { driver } = await makeDriver();
    const controller = (driver as any).questionController;
    const payload = (id: string) => ({
      id,
      tool_call_id: id,
      questions: [{ question: `Question ${id}`, multi_select: false, options: [{ label: 'Yes' }] }],
    });
    const first = controller.show(payload('question-1'));
    const second = controller.show(payload('question-2'));
    const third = controller.show(payload('question-3'));

    controller.respond({ answers: ['first'] });
    await expect(first).resolves.toMatchObject({ answers: ['first'] });
    expect(controller.hasPending()).toBe(true);
    controller.respond({ answers: ['second'] });
    await expect(second).resolves.toMatchObject({ answers: ['second'] });
    expect(controller.hasPending()).toBe(true);
    controller.respond({ answers: ['third'] });
    await expect(third).resolves.toMatchObject({ answers: ['third'] });
    expect(controller.hasPending()).toBe(false);
  });

  it('opens the whole file from an approval with Ctrl+E and returns to the same approval on Escape', async () => {
    const { driver } = await makeDriver();
    const { ui } = driver.state;
    const press = (key: string) => {
      ui.getFocusedComponent()!.handleInput!(key);
    };
    const screen = () => stripSgr(ui.render(100).join('\n'));
    const decided = vi.fn();
    void (driver as any).approvalController.show({
      id: 'approval-1',
      tool_call_id: 'approval-1',
      tool_name: 'Write',
      action: 'Write file',
      description: 'Write a file',
      display: [{
        type: 'file_content',
        path: 'long.txt',
        content: Array.from({ length: 15 }, (_, i) => `file line ${String(i + 1)}`).join('\n'),
      }],
      choices: [{ label: 'Approve once', response: 'approved' }, { label: 'Reject', response: 'rejected' }],
    }).then(decided);
    await vi.waitFor(() => { expect(ui.getFocusedComponent()).toBeInstanceOf(ApprovalPanelComponent); });
    const approval = ui.getFocusedComponent();
    expect(screen()).not.toContain('file line 15');

    press('\u0005');
    expect(screen()).toContain('file line 15');
    expect(screen()).not.toContain('Approve once');

    press('\u001B');
    expect(ui.getFocusedComponent()).toBe(approval);
    expect(screen()).toContain('Approve once');
    expect(screen()).not.toContain('file line 15');
    expect(decided).not.toHaveBeenCalled();

    press('1');
    await vi.waitFor(() => {
      expect(decided).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ decision: 'approved' }));
    });
    expect(ui.getFocusedComponent()).toBe(driver.state.editor);
  });

  it('advances a queued question after an ordinary panel replaces the approval', async () => {
    const { driver } = await makeDriver();
    const approvalResult = vi.fn();
    const approvalPromise = (driver as any).approvalController.show({
      id: 'approval-1',
      tool_call_id: 'approval-1',
      tool_name: 'Bash',
      action: 'Run command',
      description: 'Run a command',
      display: [],
      choices: [{ label: 'Allow', response: 'approved' }],
    }).then(approvalResult);
    void approvalPromise;
    const questionPromise = (driver as any).questionController.show({
      id: 'question-1',
      tool_call_id: 'question-1',
      questions: [{ question: 'Continue?', multi_select: false, options: [{ label: 'Yes' }] }],
    });

    (driver as any).showHelpPanel();
    await vi.waitFor(() => {
      expect(approvalResult).toHaveBeenCalledWith(
        expect.objectContaining({ decision: 'cancelled' }),
      );
    });
    expect(driver.state.livePane.pendingQuestion).not.toBeNull();
    expect(driver.state.editorContainer.children).toHaveLength(1);

    (driver as any).questionController.respond({ answers: ['Yes'] });
    await questionPromise;
    expect((driver as any).questionController.hasPending()).toBe(false);
  });

  it('settles an API key prompt when an ordinary panel replaces it', async () => {
    const { driver } = await makeDriver();
    const prompt = promptApiKey(driver as any, 'Example provider');

    (driver as any).showHelpPanel();

    await expect(prompt).resolves.toBeUndefined();
    (driver as any).hideHelpPanel();
  });

  it('settles a platform selection prompt when an ordinary panel replaces it', async () => {
    const { driver } = await makeDriver();
    const prompt = promptPlatformSelection(driver as any);

    (driver as any).showHelpPanel();

    await expect(prompt).resolves.toBeUndefined();
    (driver as any).hideHelpPanel();
  });

  it('notifies only for approvals still open after the session decision', async () => {
    const { driver, session } = await makeDriver();
    driver.state.appState.notifications = { enabled: true, condition: 'always' };
    const ask = vi.mocked(session.setApprovalHandler).mock.calls[0]![0] as (request: ApprovalRequest) => Promise<ApprovalResponse>;
    const request = {
      toolName: 'Bash', action: 'Run command', display: { kind: 'command', command: 'pnpm test' },
    } as const;
    const withdrawal = new AbortController();
    const first = ask({ ...request, toolCallId: 'first' });
    const duplicate = ask({ ...request, toolCallId: 'duplicate', signal: withdrawal.signal });
    const other = ask({ ...request, toolCallId: 'other', display: { kind: 'command', command: 'pnpm build' } });
    const keys = driver.state.terminalState.notificationKeys;
    await vi.waitFor(() => expect(keys.has('approval:first')).toBe(true));
    (driver.state.editorContainer.children[0] as ApprovalPanelComponent).handleInput('2');
    const response = await first;
    expect(response).toMatchObject({ decision: 'approved', scope: 'session' });
    withdrawal.abort(response);
    await expect(duplicate).resolves.toEqual(response);
    await vi.waitFor(() => expect(keys.has('approval:other')).toBe(true));
    expect(keys.has('approval:duplicate')).toBe(false);
    (driver.state.editorContainer.children[0] as ApprovalPanelComponent).handleInput('1');
    await expect(other).resolves.toMatchObject({ decision: 'approved' });
    expect(driver.state.livePane.pendingApproval).toBeNull();
  });

  it('settles an approval when another panel replaces it', async () => {
    const { driver } = await makeDriver();
    const approvalResult = vi.fn();
    const approvalPromise = (driver as any).approvalController.show({
      id: 'approval-1',
      tool_call_id: 'approval-1',
      tool_name: 'Bash',
      action: 'Run command',
      description: 'Run a command',
      display: [],
      choices: [{ label: 'Allow', response: 'approved' }],
    }).then(approvalResult);
    void approvalPromise;

    (driver as any).showHelpPanel();

    await vi.waitFor(() => {
      expect(approvalResult).toHaveBeenCalledWith(
        expect.objectContaining({ decision: 'cancelled' }),
      );
    });
    expect((driver as any).approvalController.hasPending()).toBe(false);
    expect(driver.state.livePane.pendingApproval).toBeNull();
    expect(driver.state.editorContainer.children).toHaveLength(1);
    (driver as any).hideHelpPanel();
  });

  it('blocks auth on runtime login-required errors and recovers after model activation', async () => {
    const { driver } = await makeDriver();
    const statusWrites = vi.spyOn(driver.state.terminal, 'setProgramStatus').mockImplementation(() => {});
    const rootStatus = () => statusWrites.mock.calls
      .findLast(([status]) => status.id === undefined)?.[0];

    driver.sessionEventHandler.handleEvent(
      { type: 'error', agentId: 'main', sessionId: 'ses-1', code: 'auth.login_required' } as Event,
      () => {},
    );
    expect(rootStatus()).toMatchObject({ state: 'blocked', kind: 'auth' });

    await (driver as unknown as {
      authFlow: { activateModelAfterLogin(model: string): Promise<boolean> };
    }).authFlow.activateModelAfterLogin('k2');
    expect(rootStatus()).toEqual({ state: 'idle', app: 'kimi-code' });
  });

  it('shows concise provider filter text for filtered session errors', async () => {
    const { driver } = await makeDriver();
    const verboseMessage =
      'The API returned a response containing only thinking content without any text or tool calls. ' +
      'This usually indicates the stream was interrupted or the output token budget was exhausted ' +
      'during reasoning. Provider stop details: finishReason=filtered, rawFinishReason=content_filter. ' +
      'The provider filtered the response before visible output was emitted. Provider: example-provider, model: example-model';

    driver.sessionEventHandler.handleEvent(
      {
        type: 'error',
        agentId: 'main',
        sessionId: 'ses-1',
        code: 'provider.api_error',
        message: verboseMessage,
        details: {
          finishReason: 'filtered',
          rawFinishReason: 'content_filter',
        },
        retryable: true,
      } as Event,
      vi.fn(),
    );

    const transcript = stripSgr(driver.state.transcriptContainer.render(200).join('\n'));
    expect(transcript).toContain(
      'Error: [provider.api_error] Provider filtered the response before visible output',
    );
    expect(transcript).toContain('finishReason=filtered');
    expect(transcript).toContain('rawFinishReason=content_filter');
    expect(transcript).not.toContain('only thinking content');
    expect(transcript).not.toContain('token budget');
    expect(transcript).not.toContain('stream was interrupted');
  });

  it('skips the /export-debug-zip hint when no active session id is set', async () => {
    const { driver } = await makeDriver();
    driver.state.appState.sessionId = '';

    driver.sessionEventHandler.handleEvent(
      {
        type: 'error',
        agentId: 'main',
        sessionId: '',
        code: 'compaction.failed',
        message: 'boom',
        retryable: false,
      } as Event,
      vi.fn(),
    );

    const transcript = stripSgr(renderTranscript(driver));
    expect(transcript).toContain('Error: [compaction.failed]');
    expect(transcript).not.toContain('/export-debug-zip');
  });

  it('shows ExitPlanMode plan only in the current-plan card during approval', async () => {
    const planContent = '# No Duplicate Plan\n\n- Do the non-duplicated plan work';
    const session = makeSession({
      getPlan: vi.fn(async () => ({
        id: 'no-duplicate-plan',
        content: planContent,
        path: '/tmp/no-duplicate-plan.md',
      })),
    });
    const { driver } = await makeDriver(session);

    driver.sessionEventHandler.handleEvent(
      {
        type: 'tool.call.started',
        agentId: 'main',
        sessionId: 'ses-1',
        turnId: 1,
        toolCallId: 'call_exit_plan',
        name: 'ExitPlanMode',
        args: {},
      } as Event,
      vi.fn(),
    );

    await vi.waitFor(() => {
      const transcript = stripSgr(renderTranscript(driver));
      expect(transcript).toContain('Current plan');
      expect(countOccurrences(transcript, 'non-duplicated plan work')).toBe(1);
    });

    const approvalHandler = vi.mocked(session.setApprovalHandler).mock.calls[0]?.[0] as
      | ((request: ApprovalRequest) => Promise<ApprovalResponse>)
      | undefined;
    if (approvalHandler === undefined) throw new Error('expected approval handler');
    void approvalHandler({
      turnId: 1,
      toolCallId: 'call_exit_plan',
      toolName: 'ExitPlanMode',
      action: 'Review plan',
      display: {
        kind: 'plan_review',
        plan: planContent,
        path: '/tmp/no-duplicate-plan.md',
      },
    });

    await vi.waitFor(() => {
      const approval = stripSgr(driver.state.editorContainer.render(120).join('\n'));
      expect(approval).toContain('Ready to build with this plan?');
      expect(approval).not.toContain('non-duplicated plan work');
      expect(approval).not.toContain('/tmp/no-duplicate-plan.md');
    });
  });

  it('renders AgentSwarm progress in the transcript instead of the tool-card body', async () => {
    const { driver } = await makeDriver();
    turnSwarmModeOn(driver);
    const sendQueued = vi.fn();

    driver.sessionEventHandler.handleEvent(
      {
        type: 'tool.call.started',
        agentId: 'main',
        sessionId: 'ses-1',
        turnId: 1,
        toolCallId: 'call_swarm',
        name: 'AgentSwarm',
        args: {
          description: 'Review changed files',
          prompt_template: 'Review {{item}}',
          items: ['src/a.ts', 'src/b.ts'],
        },
      } as Event,
      sendQueued,
    );

    for (const fixtureEvent of subagentEvents('subagent.spawned', { parentToolCallId: 'call_swarm', subagentId: 'agent-1', subagentName: 'coder', description: 'Review changed files #1 (coder)', swarmIndex: 1, runInBackground: false } as SubagentFixturePayload, { sessionId: 'ses-1', registry: registryFor(driver) })) {
      driver.sessionEventHandler.handleEvent(fixtureEvent, sendQueued);
    }

    for (const fixtureEvent of subagentEvents('subagent.spawned', { parentToolCallId: 'call_swarm', subagentId: 'agent-2', subagentName: 'coder', description: 'Review changed files #2 (coder)', swarmIndex: 2, runInBackground: false } as SubagentFixturePayload, { sessionId: 'ses-1', registry: registryFor(driver) })) {
      driver.sessionEventHandler.handleEvent(fixtureEvent, sendQueued);
    }

    vi.mocked(driver.state.ui.requestRender).mockClear();
    driver.sessionEventHandler.handleEvent(
      {
        type: 'tool.call.started',
        agentId: 'agent-1',
        sessionId: 'ses-1',
        turnId: 2,
        toolCallId: 'call_read',
        name: 'Read',
        args: { path: 'src/a.ts' },
      } as Event,
      sendQueued,
    );
    expect(driver.state.ui.requestRender).not.toHaveBeenCalled();

    driver.sessionEventHandler.handleEvent(
      {
        type: 'assistant.delta',
        agentId: 'agent-1',
        sessionId: 'ses-1',
        turnId: 2,
        delta: 'Reviewing src/a.ts and checking imports for regressions in detail',
      } as Event,
      sendQueued,
    );
    let transcript = stripSgr(renderTranscript(driver));
    expect(transcript).toContain('01 [');
    expect(transcript).toContain('Reviewing src/a.ts');

    vi.mocked(driver.state.ui.requestRender).mockClear();
    for (const fixtureEvent of subagentEvents('subagent.suspended', { subagentId: 'agent-1', reason: 'Provider rate limit; subagent requeued for retry.' } as SubagentFixturePayload, { sessionId: 'ses-1', registry: registryFor(driver) })) {
      driver.sessionEventHandler.handleEvent(fixtureEvent, sendQueued);
    }
    expect(driver.state.ui.requestRender).toHaveBeenCalled();

    transcript = stripSgr(renderTranscript(driver));
    expect(transcript).toContain('001 [');
    expect(transcript).toContain('Queued…');
    expect(transcript).not.toContain('Provider rate limit');
    expect(transcript).not.toContain('Failed');

    vi.mocked(driver.state.ui.requestRender).mockClear();
    for (const fixtureEvent of subagentEvents('subagent.started', { subagentId: 'agent-1' } as SubagentFixturePayload, { sessionId: 'ses-1', registry: registryFor(driver) })) {
      driver.sessionEventHandler.handleEvent(fixtureEvent, sendQueued);
    }
    expect(driver.state.ui.requestRender).toHaveBeenCalled();

    transcript = stripSgr(renderTranscript(driver));
    expect(transcript).toContain('01 [');
    expect(transcript).not.toContain('Suspended');

    vi.mocked(driver.state.ui.requestRender).mockClear();
    driver.sessionEventHandler.handleEvent(
      {
        type: 'turn.ended',
        agentId: 'agent-1',
        sessionId: 'ses-1',
        turnId: 2,
        reason: 'completed',
        continuation: 'none',
      } as Event,
      sendQueued,
    );
    expect(driver.state.ui.requestRender).not.toHaveBeenCalled();

    transcript = stripSgr(renderTranscript(driver));
    expect(transcript).toContain('Agent Swarm');
    expect(transcript).toContain('Review changed files');
    expect(transcript).toContain('001 [');
    expect(transcript).toContain('Reviewing src/a.ts');
    expect(transcript).not.toContain('Completed');
    expect(transcript).toContain('002 Queued…');
    expect(transcript).not.toContain('002 [');

    for (const fixtureEvent of subagentEvents('subagent.completed', { subagentId: 'agent-1', resultSummary: 'Imports are stable' } as SubagentFixturePayload, { sessionId: 'ses-1', registry: registryFor(driver) })) {
      driver.sessionEventHandler.handleEvent(fixtureEvent, sendQueued);
    }

    transcript = stripSgr(renderTranscript(driver));
    expect(transcript).toContain('✓ Imports are stable');
    expect(transcript).not.toContain('Completed');
  });

  it('marks only core user-cancellation subagent failures as cancelled', async () => {
    const { driver } = await makeDriver();
    turnSwarmModeOn(driver);
    const sendQueued = vi.fn();

    driver.sessionEventHandler.handleEvent(
      {
        type: 'tool.call.started',
        agentId: 'main',
        sessionId: 'ses-1',
        turnId: 1,
        toolCallId: 'call_swarm',
        name: 'AgentSwarm',
        args: {
          description: 'Review changed files',
          prompt_template: 'Review {{item}}',
          items: ['src/a.ts', 'src/b.ts'],
        },
      } as Event,
      sendQueued,
    );

    for (const [index, subagentId] of ['agent-1', 'agent-2'].entries()) {
      for (const fixtureEvent of subagentEvents('subagent.spawned', { parentToolCallId: 'call_swarm', subagentId, subagentName: 'coder', description: `Review changed files #${String(index + 1)} (coder)`, swarmIndex: index + 1, runInBackground: false } as SubagentFixturePayload, { sessionId: 'ses-1', registry: registryFor(driver) })) {
        driver.sessionEventHandler.handleEvent(fixtureEvent, sendQueued);
      }
    }

    for (const fixtureEvent of subagentEvents('subagent.failed', { subagentId: 'agent-1', error: 'Aborted by the user' } as SubagentFixturePayload, { sessionId: 'ses-1', registry: registryFor(driver) })) {
      driver.sessionEventHandler.handleEvent(fixtureEvent, sendQueued);
    }
    for (const fixtureEvent of subagentEvents('subagent.failed', { subagentId: 'agent-2', error: 'The user manually interrupted this subagent x.' } as SubagentFixturePayload, { sessionId: 'ses-1', registry: registryFor(driver) })) {
      driver.sessionEventHandler.handleEvent(fixtureEvent, sendQueued);
    }

    const transcript = stripSgr(driver.state.transcriptContainer.render(200).join('\n'));
    expect(transcript).toContain('⊘ Cancelled.');
    expect(transcript).toContain('✗ The user manually interrupted this subagent x.');
  });

  it('shows the spawned model on the subagent card at spawn, mapped through the model catalog', async () => {
    const { driver } = await makeDriver();
    const sendQueued = vi.fn();
    driver.state.appState.availableModels = {
      'k2-cheap': {
        provider: 'managed:kimi-code',
        model: 'kimi-k2-cheap',
        maxContextSize: 100_000,
        displayName: 'Kimi K2 Cheap',
        capabilities: [],
      },
    };

    for (const fixtureEvent of subagentEvents('subagent.spawned', { parentToolCallId: 'call_agent', subagentId: 'agent-1', subagentName: 'explore', description: 'explore project', runInBackground: false, model: 'k2-cheap' } as SubagentFixturePayload, { sessionId: 'ses-1', registry: registryFor(driver) })) {
      driver.sessionEventHandler.handleEvent(fixtureEvent, sendQueued);
    }

    expect(stripSgr(renderTranscript(driver))).toContain('Kimi K2 Cheap');
  });

  it('falls back to the raw alias when the spawned model is missing from the catalog', async () => {
    const { driver } = await makeDriver();
    const sendQueued = vi.fn();

    for (const fixtureEvent of subagentEvents('subagent.spawned', { parentToolCallId: 'call_agent', subagentId: 'agent-1', subagentName: 'explore', description: 'explore project', runInBackground: false, model: 'k2-cheap' } as SubagentFixturePayload, { sessionId: 'ses-1', registry: registryFor(driver) })) {
      driver.sessionEventHandler.handleEvent(fixtureEvent, sendQueued);
    }

    expect(stripSgr(renderTranscript(driver))).toContain('k2-cheap');
  });

  it('shows any concrete spawned effort, same as the session or not', async () => {
    const { driver } = await makeDriver();
    const sendQueued = vi.fn();
    driver.state.appState.thinkingEffort = 'high';

    for (const fixtureEvent of subagentEvents('subagent.spawned', { parentToolCallId: 'call_agent', subagentId: 'agent-1', subagentName: 'explore', description: 'explore project', runInBackground: false, model: 'k2-cheap', thinkingEffort: 'high' } as SubagentFixturePayload, { sessionId: 'ses-1', registry: registryFor(driver) })) {
      driver.sessionEventHandler.handleEvent(fixtureEvent, sendQueued);
    }
    expect(stripSgr(renderTranscript(driver))).toContain('· high');
  });

  it('hides the boolean effort states on and off', async () => {
    const { driver } = await makeDriver();
    const sendQueued = vi.fn();

    for (const effort of ['on', 'off']) {
      for (const fixtureEvent of subagentEvents('subagent.spawned', { parentToolCallId: `call_agent_${effort}`, subagentId: `agent-${effort}`, subagentName: 'explore', description: `explore ${effort}`, runInBackground: false, model: 'k2-cheap', thinkingEffort: effort } as SubagentFixturePayload, { sessionId: 'ses-1', registry: registryFor(driver) })) {
        driver.sessionEventHandler.handleEvent(fixtureEvent, sendQueued);
      }
    }

    const transcript = stripSgr(renderTranscript(driver));
    expect(transcript).not.toContain('· on');
    expect(transcript).not.toContain('· off');
  });

  it('keeps the child status update as the model fallback when spawned omits it', async () => {
    const { driver } = await makeDriver();
    const sendQueued = vi.fn();

    for (const fixtureEvent of subagentEvents('subagent.spawned', { parentToolCallId: 'call_agent', subagentId: 'agent-1', subagentName: 'explore', description: 'explore project', runInBackground: false } as SubagentFixturePayload, { sessionId: 'ses-1', registry: registryFor(driver) })) {
      driver.sessionEventHandler.handleEvent(fixtureEvent, sendQueued);
    }
    expect(stripSgr(renderTranscript(driver))).not.toContain('k2-cheap');

    driver.sessionEventHandler.handleEvent(
      {
        type: 'agent.status.updated',
        agentId: 'agent-1',
        sessionId: 'ses-1',
        model: 'k2-cheap',
      } as Event,
      sendQueued,
    );
    expect(stripSgr(renderTranscript(driver))).toContain('k2-cheap');
  });

  it('shows the spawned model in the swarm panel header at spawn', async () => {
    const { driver } = await makeDriver();
    turnSwarmModeOn(driver);
    const sendQueued = vi.fn();

    driver.sessionEventHandler.handleEvent(
      {
        type: 'tool.call.started',
        agentId: 'main',
        sessionId: 'ses-1',
        turnId: 1,
        toolCallId: 'call_swarm',
        name: 'AgentSwarm',
        args: {
          description: 'Review changed files',
          prompt_template: 'Review {{item}}',
          items: ['src/a.ts'],
        },
      } as Event,
      sendQueued,
    );
    for (const fixtureEvent of subagentEvents('subagent.spawned', { parentToolCallId: 'call_swarm', subagentId: 'agent-1', subagentName: 'coder', description: 'Review changed files #1 (coder)', swarmIndex: 1, runInBackground: false, model: 'k2-cheap' } as SubagentFixturePayload, { sessionId: 'ses-1', registry: registryFor(driver) })) {
      driver.sessionEventHandler.handleEvent(fixtureEvent, sendQueued);
    }

    const progress = driver.state.transcriptContainer.children.find(
      (child): child is AgentSwarmProgressComponent => child instanceof AgentSwarmProgressComponent,
    );
    if (progress === undefined) throw new Error('expected AgentSwarm progress');
    expect(stripSgr(progress.render(118).join('\n'))).toContain('k2-cheap');
  });

  it('includes the spawned model in the background-agent transcript entry', async () => {
    const { driver } = await makeDriver();
    const sendQueued = vi.fn();

    for (const fixtureEvent of subagentEvents('subagent.spawned', { parentToolCallId: 'call_agent', subagentId: 'agent-1', subagentName: 'explore', description: 'explore project', runInBackground: true, model: 'k2-cheap' } as SubagentFixturePayload, { sessionId: 'ses-1', registry: registryFor(driver) })) {
      driver.sessionEventHandler.handleEvent(fixtureEvent, sendQueued);
    }

    expect(stripSgr(renderTranscript(driver))).toContain('k2-cheap');
  });

  it('does not let later transcript entries reduce the AgentSwarm grid height', async () => {
    const { driver } = await makeDriver();
    turnSwarmModeOn(driver);
    const sendQueued = vi.fn();
    const terminalColumns = 80;
    setTerminalColumns(driver, terminalColumns);
    const outerChildren = driver.state.ui.children;
    const transcriptIndex = outerChildren.indexOf(driver.state.transcriptContainer);
    const rowsAfterTranscript = outerChildren
      .slice(transcriptIndex + 1)
      .reduce((sum, child) => sum + child.render(terminalColumns).length, 0);
    const nonGridRows = 20 - (agentSwarmGridHeightForTerminalRows(20) ?? 0);
    setTerminalRows(driver, rowsAfterTranscript + nonGridRows + 2);

    driver.sessionEventHandler.handleEvent(
      {
        type: 'tool.call.started',
        agentId: 'main',
        sessionId: 'ses-1',
        turnId: 1,
        toolCallId: 'call_swarm',
        name: 'AgentSwarm',
        args: {
          description: 'Review changed files',
          prompt_template: 'Review {{item}}',
          items: ['src/a.ts', 'src/b.ts', 'src/c.ts', 'src/d.ts'],
        },
      } as Event,
      sendQueued,
    );

    const swarmProgress = driver.state.transcriptContainer.children.find(
      (child): child is AgentSwarmProgressComponent => child instanceof AgentSwarmProgressComponent,
    );
    if (swarmProgress === undefined) throw new Error('expected AgentSwarm progress');

    const transcriptWidth = Math.max(1, terminalColumns - 2);
    const renderSwarm = (): string =>
      stripSgr(swarmProgress.render(transcriptWidth).join('\n'));

    expect(renderSwarm()).toContain('001 Queued…');

    driver.sessionEventHandler.handleEvent(
      {
        type: 'tool.call.started',
        agentId: 'main',
        sessionId: 'ses-1',
        turnId: 1,
        toolCallId: 'call_read',
        name: 'Read',
        args: { path: 'src/after.ts' },
      } as Event,
      sendQueued,
    );

    const transcriptChildren = driver.state.transcriptContainer.children;
    const swarmIndex = transcriptChildren.indexOf(
      swarmProgress as (typeof transcriptChildren)[number],
    );
    expect(swarmIndex).toBeGreaterThanOrEqual(0);

    const rowsAfterSwarmInTranscript = transcriptChildren
      .slice(swarmIndex + 1)
      .reduce((sum, child) => sum + child.render(transcriptWidth).length, 0);
    expect(rowsAfterSwarmInTranscript).toBeGreaterThan(0);

    expect(renderSwarm()).toContain('001 Queued…');
    const transcript = stripSgr(
      driver.state.transcriptContainer.render(terminalColumns).join('\n'),
    );
    expect(transcript).toContain('Using Read (src/after.ts)');
  });

  it('shows AgentSwarm as completed when only some subagents fail', async () => {
    const { driver } = await makeDriver();
    turnSwarmModeOn(driver);
    const sendQueued = vi.fn();

    driver.sessionEventHandler.handleEvent(
      {
        type: 'tool.call.started',
        agentId: 'main',
        sessionId: 'ses-1',
        turnId: 1,
        toolCallId: 'call_swarm',
        name: 'AgentSwarm',
        args: {
          description: 'Review changed files',
          prompt_template: 'Review {{item}}',
          items: ['src/a.ts', 'src/b.ts'],
        },
      } as Event,
      sendQueued,
    );
    driver.sessionEventHandler.handleEvent(
      {
        type: 'tool.result',
        agentId: 'main',
        sessionId: 'ses-1',
        turnId: 1,
        toolCallId: 'call_swarm',
        output: [
          '<agent_swarm_result>',
          '<summary>completed: 1, failed: 1</summary>',
          '<subagent index="1" agent_id="agent-1" outcome="completed">Imports are stable.</subagent>',
          '<subagent index="2" agent_id="agent-2" outcome="failed">Agent timed out after 30s.</subagent>',
          '</agent_swarm_result>',
        ].join('\n'),
        isError: undefined,
      } as Event,
      sendQueued,
    );

    const transcript = stripSgr(renderTranscript(driver));
    const totalStatusLine = transcript.split('\n').find((line) => line.includes('Completed.'));
    expect(totalStatusLine).toBeDefined();
    expect(totalStatusLine).not.toContain('Failed.');
    expect(transcript).toContain('✓ Imports are stable.');
    expect(transcript).toContain('✗ Agent timed out after 30s.');
  });

  it('renders AgentSwarm progress while tool args are still streaming', async () => {
    const { driver } = await makeDriver();
    turnSwarmModeOn(driver);
    const sendQueued = vi.fn();

    driver.sessionEventHandler.handleEvent(
      {
        type: 'tool.call.delta',
        agentId: 'main',
        sessionId: 'ses-1',
        turnId: 1,
        toolCallId: 'call_swarm',
        name: 'AgentSwarm',
        argumentsPart: '{"description":"Review changed files',
      } as Event,
      sendQueued,
    );

    let transcript = stripSgr(renderTranscript(driver));
    expect(transcript).toContain('Agent Swarm');
    expect(transcript).toContain('Orchestrating…');
    expect(transcript).not.toContain('01');

    driver.sessionEventHandler.handleEvent(
      {
        type: 'tool.call.delta',
        agentId: 'main',
        sessionId: 'ses-1',
        turnId: 1,
        toolCallId: 'call_swarm',
        argumentsPart: '","items":["src/a.ts","src/b',
      } as Event,
      sendQueued,
    );

    transcript = stripSgr(renderTranscript(driver));
    expect(transcript).toContain('Agent Swarm');
    expect(transcript).toContain('Review changed files');
    expect(transcript).toContain('001 src/a.ts');
    expect(transcript).toContain('002 src/b');

    for (const fixtureEvent of subagentEvents('subagent.spawned', { parentToolCallId: 'call_swarm', subagentId: 'agent-1', subagentName: 'coder', description: 'Review changed files #1 (coder)', swarmIndex: 1, runInBackground: false } as SubagentFixturePayload, { sessionId: 'ses-1', registry: registryFor(driver) })) {
      driver.sessionEventHandler.handleEvent(fixtureEvent, sendQueued);
    }

    transcript = stripSgr(renderTranscript(driver));
    expect(transcript).toContain('001 Queued…');
    expect(transcript).not.toContain('001 [');
    expect(transcript).toContain('002 src/b');

    driver.sessionEventHandler.handleEvent(
      {
        type: 'tool.call.started',
        agentId: 'main',
        sessionId: 'ses-1',
        turnId: 1,
        toolCallId: 'call_swarm',
        name: 'AgentSwarm',
        args: {
          description: 'Review changed files',
          prompt_template: 'Review {{item}}',
          items: ['src/a.ts', 'src/b.ts'],
        },
      } as Event,
      sendQueued,
    );

    transcript = stripSgr(renderTranscript(driver));
    expect(transcript).toContain('001 Queued…');
    expect(transcript).toContain('002 Queued…');
    expect(transcript).not.toContain('001 [');
    expect(transcript).not.toContain('002 [');
  });

  it('does not render an AgentSwarm call that is rejected while swarm mode is off', async () => {
    const { driver } = await makeDriver();
    const sendQueued = vi.fn();

    driver.sessionEventHandler.handleEvent(
      {
        type: 'tool.call.delta',
        agentId: 'main',
        sessionId: 'ses-1',
        turnId: 1,
        toolCallId: 'call_swarm',
        name: 'AgentSwarm',
        argumentsPart: '{"description":"Review changed files","items":["src/a.ts","src/b',
      } as Event,
      sendQueued,
    );
    expect(stripSgr(renderTranscript(driver))).not.toContain('Agent Swarm');

    driver.sessionEventHandler.handleEvent(
      {
        type: 'tool.call.started',
        agentId: 'main',
        sessionId: 'ses-1',
        turnId: 1,
        toolCallId: 'call_swarm',
        name: 'AgentSwarm',
        args: {
          description: 'Review changed files',
          prompt_template: 'Review {{item}}',
          items: ['src/a.ts', 'src/b.ts'],
        },
      } as Event,
      sendQueued,
    );
    driver.sessionEventHandler.handleEvent(
      {
        type: 'tool.result',
        agentId: 'main',
        sessionId: 'ses-1',
        turnId: 1,
        toolCallId: 'call_swarm',
        output: 'Swarm mode is off, so AgentSwarm did not run and no subagents were started.',
        isError: true,
      } as Event,
      sendQueued,
    );

    const transcript = stripSgr(renderTranscript(driver));
    expect(transcript).not.toContain('Agent Swarm');
    expect(transcript).not.toContain('Review changed files');
    expect(transcript).not.toContain('Failed.');
    expect(transcript).not.toContain('Swarm mode is off');
    expect(
      driver.state.transcriptContainer.children.some(
        (child) => child instanceof AgentSwarmProgressComponent,
      ),
    ).toBe(false);
  });

  it('removes the swarm panel when AgentSwarm is rejected before any subagent starts', async () => {
    const { driver } = await makeDriver();
    turnSwarmModeOn(driver);
    const sendQueued = vi.fn();

    driver.sessionEventHandler.handleEvent(
      {
        type: 'tool.call.started',
        agentId: 'main',
        sessionId: 'ses-1',
        turnId: 1,
        toolCallId: 'call_swarm',
        name: 'AgentSwarm',
        args: {
          description: 'Review changed files',
          prompt_template: 'Review {{item}}',
          items: ['src/a.ts'],
        },
      } as Event,
      sendQueued,
    );
    expect(stripSgr(renderTranscript(driver))).toContain('Agent Swarm');

    driver.sessionEventHandler.handleEvent(
      {
        type: 'tool.result',
        agentId: 'main',
        sessionId: 'ses-1',
        turnId: 1,
        toolCallId: 'call_swarm',
        output: 'AgentSwarm requires at least 2 items unless resume_agent_ids is provided.',
        isError: true,
      } as Event,
      sendQueued,
    );

    const transcript = stripSgr(renderTranscript(driver));
    expect(transcript).not.toContain('Agent Swarm');
    expect(transcript).not.toContain('Failed.');
    expect(transcript).not.toContain('requires at least 2 items');
  });

  it('shows a swarm whose subagents start while swarm mode still shows as off', async () => {
    const { driver } = await makeDriver();
    const sendQueued = vi.fn();

    driver.sessionEventHandler.handleEvent(
      {
        type: 'tool.call.started',
        agentId: 'main',
        sessionId: 'ses-1',
        turnId: 1,
        toolCallId: 'call_swarm',
        name: 'AgentSwarm',
        args: {
          description: 'Review changed files',
          prompt_template: 'Review {{item}}',
          items: ['src/a.ts', 'src/b.ts'],
        },
      } as Event,
      sendQueued,
    );
    expect(stripSgr(renderTranscript(driver))).not.toContain('Agent Swarm');

    for (const fixtureEvent of subagentEvents('subagent.spawned', { parentToolCallId: 'call_swarm', subagentId: 'agent-1', subagentName: 'coder', description: 'Review changed files #1 (coder)', swarmIndex: 1, runInBackground: false } as SubagentFixturePayload, { sessionId: 'ses-1', registry: registryFor(driver) })) {
      driver.sessionEventHandler.handleEvent(fixtureEvent, sendQueued);
    }

    const transcript = stripSgr(renderTranscript(driver));
    expect(transcript).toContain('Agent Swarm');
    expect(transcript).toContain('Review changed files');
    expect(transcript).toContain('001 Queued…');
    expect(transcript).toContain('002 Queued…');
  });

  it('shows plan review reject on the plan card without an approval notice', async () => {
    const planContent = '# Reject Plan\n\n- keep this plan visible after reject';
    const session = makeSession({
      getPlan: vi.fn(async () => ({
        id: 'reject-plan',
        content: planContent,
        path: '/tmp/reject-plan.md',
      })),
    });
    const { driver } = await makeDriver(session);

    driver.sessionEventHandler.handleEvent(
      {
        type: 'tool.call.started',
        agentId: 'main',
        sessionId: 'ses-1',
        turnId: 1,
        toolCallId: 'call_exit_reject_plan',
        name: 'ExitPlanMode',
        args: {},
      } as Event,
      vi.fn(),
    );

    await vi.waitFor(() => {
      const transcript = stripSgr(renderTranscript(driver));
      expect(transcript).toContain('Reject Plan');
      expect(countOccurrences(transcript, 'keep this plan visible after reject')).toBe(1);
    });

    const approvalHandler = vi.mocked(session.setApprovalHandler).mock.calls[0]?.[0] as
      | ((request: ApprovalRequest) => Promise<ApprovalResponse>)
      | undefined;
    if (approvalHandler === undefined) throw new Error('expected approval handler');
    const response = approvalHandler({
      turnId: 1,
      toolCallId: 'call_exit_reject_plan',
      toolName: 'ExitPlanMode',
      action: 'Review plan',
      display: {
        kind: 'plan_review',
        plan: planContent,
        path: '/tmp/reject-plan.md',
      },
    });

    await vi.waitFor(() => {
      expect(driver.state.editorContainer.children[0]).toBeInstanceOf(ApprovalPanelComponent);
    });
    (driver.state.editorContainer.children[0] as ApprovalPanelComponent).handleInput('2');
    await expect(response).resolves.toMatchObject({ decision: 'rejected' });

    driver.sessionEventHandler.handleEvent(
      {
        type: 'tool.result',
        agentId: 'main',
        sessionId: 'ses-1',
        turnId: 1,
        toolCallId: 'call_exit_reject_plan',
        output: 'Plan rejected by user. Plan mode remains active.',
        isError: true,
      } as Event,
      vi.fn(),
    );

    await vi.waitFor(() => {
      const transcript = stripSgr(renderTranscript(driver));
      expect(transcript).toContain('plan: reject-plan.md · Rejected');
      expect(transcript).toContain('Reject Plan');
      expect(countOccurrences(transcript, 'keep this plan visible after reject')).toBe(1);
      expect(transcript).not.toContain('Rejected: Review plan');
      expect(transcript).not.toContain('Plan rejected by user.');
      expect(transcript).not.toContain('Plan mode remains active.');
    });
  });

  it('renders /status using the active session runtime status', async () => {
    const session = makeSession({
      getStatus: vi.fn(async () => ({
        model: 'k2',
        thinkingEffort: 'high',
        permission: 'auto',
        planMode: true,
        contextTokens: 25,
        maxContextTokens: 100,
        contextUsage: 0.25,
      })),
    });
    const { driver } = await makeDriver(session);
    const getStatus = vi.mocked(session.getStatus);
    const previousStatusCalls = getStatus.mock.calls.length;

    driver.handleUserInput('/status');

    await vi.waitFor(() => {
      expect(getStatus).toHaveBeenCalledTimes(previousStatusCalls + 1);
      const output = stripSgr(driver.state.transcriptContainer.render(120).join('\n'));
      expect(output).toContain(' Status ');
      expect(output).toContain('>_ Kimi Code');
      expect(output).toContain('Model');
      expect(output).toContain('thinking high');
      expect(output).toContain('Permissions  Never Ask');
      expect(output).toContain('Plan mode    on');
      expect(output).toContain('Context window');
      expect(output).toContain('25%');
    });
  });

  it('opens the provider manager on /provider', async () => {
    const { driver } = await makeDriver();

    driver.handleUserInput('/provider');

    await vi.waitFor(() => {
      expect(driver.state.editorContainer.children[0]).toBeInstanceOf(ProviderManagerComponent);
    });
  });

  it('renders /usage with the tokens of the session and how full the context window is', async () => {
    const session = makeSession({
      getStatus: vi.fn(async () => ({
        model: 'k2',
        thinkingEffort: 'high',
        permission: 'auto',
        planMode: false,
        contextTokens: 25,
        maxContextTokens: 100,
        contextUsage: 0.25,
      })),
      getUsage: vi.fn(async () => ({
        byModel: { k2: { inputOther: 1200, inputCacheRead: 300, inputCacheCreation: 0, output: 450 } },
      })),
    });
    const { driver } = await makeDriver(session);

    driver.handleUserInput('/usage');

    await vi.waitFor(() => {
      const output = stripSgr(renderTranscript(driver));
      expect(output).toContain(' Usage ');
      expect(output).toMatch(/k2\s+input 1\.5k\s+output 450/);
      expect(output).toContain('Context window');
      expect(output).toContain('25%');
    });
  });

  it('leaves the terminal on /web and hands the session over to a new server', async () => {
    const { driver } = await makeDriver();
    const leaving = driver as unknown as {
      stopUiForExit(): void;
      onExit?: (exitCode?: number) => Promise<void>;
      exitForegroundTask?: (exitCode: number) => Promise<void>;
    };
    vi.spyOn(leaving, 'stopUiForExit').mockImplementation(() => {});
    leaving.onExit = vi.fn(async () => {});

    driver.handleUserInput('/web');

    await vi.waitFor(() => {
      expect(leaving.onExit).toHaveBeenCalledOnce();
    });
    expect(leaving.exitForegroundTask).toBeTypeOf('function');
  });

  it('renders /status with the remote session working directory', async () => {
    const session = makeSession({
      getEnvironmentState: vi.fn(async () => ({
        environmentId: 'dev-box',
        type: 'ssh',
        status: 'ready',
        cwd: '/remote/project',
      })),
    });
    const { driver } = await makeDriver(session);

    driver.handleUserInput('/status');

    await vi.waitFor(() => {
      const output = stripSgr(driver.state.transcriptContainer.render(120).join('\n'));
      expect(output).toContain(' Status ');
      expect(output).toContain('/remote/project');
      expect(output).not.toContain('/tmp/proj-a');
    });
  });

  it('exports Markdown metadata with the remote session working directory', async () => {
    const session = makeSession({
      getEnvironmentState: vi.fn(async () => ({
        environmentId: 'dev-box',
        type: 'ssh',
        status: 'ready',
        cwd: '/remote/project',
      })),
      getContext: vi.fn(async () => ({
        history: [{ role: 'user', content: [{ type: 'text', text: 'hello' }], toolCalls: [] }],
        tokenCount: 1,
      })),
    });
    const { driver } = await makeDriver(session);
    const outputDir = await mkdtemp(join(tmpdir(), 'kimi-code-remote-export-'));
    tempDirs.push(outputDir);
    const outputPath = join(outputDir, 'session.md');

    driver.handleUserInput(`/export-md ${outputPath}`);

    await vi.waitFor(() => expect(existsSync(outputPath)).toBe(true));
    const markdown = await readFile(outputPath, 'utf8');
    expect(markdown).toContain('work_dir: /remote/project');
    expect(markdown).not.toContain('work_dir: /tmp/proj-a');
  });

  it('renders /mcp using a fresh MCP server snapshot', async () => {
    const session = makeSession({
      listMcpServers: vi.fn(async () => [
        {
          name: 'local-tools',
          transport: 'stdio',
          status: 'connected',
          toolCount: 2,
        },
        {
          name: 'remote-tools',
          transport: 'http',
          status: 'failed',
          toolCount: 0,
          error: 'connection refused',
        },
        {
          name: 'linear',
          transport: 'http',
          status: 'needs-auth',
          toolCount: 0,
        },
        {
          name: 'disabled-tools',
          transport: 'stdio',
          status: 'disabled',
          toolCount: 0,
        },
      ]),
    });
    const { driver } = await makeDriver(session);
    const listMcpServers = vi.mocked(session.listMcpServers);
    const previousCalls = listMcpServers.mock.calls.length;

    driver.handleUserInput('/mcp');

    await vi.waitFor(() => {
      expect(listMcpServers).toHaveBeenCalledTimes(previousCalls + 1);
      const output = stripSgr(driver.state.transcriptContainer.render(140).join('\n'));
      expect(output).toContain(' MCP (4) ');
      expect(output).toContain('Servers');
      expect(output).toContain('local-tools');
      expect(output).toContain('connected');
      expect(output).toContain('stdio');
      expect(output).toContain('2 tools');
      expect(output).toContain('remote-tools');
      expect(output).toContain('failed');
      expect(output).toContain('connection refused');
      expect(output).toContain('linear');
      expect(output).toContain('needs auth');
      expect(output).toContain('/mcp-config login linear');
      expect(output).toContain('disabled-tools');
      expect(output).toContain('disabled');
      expect(output).toContain('1 connected · 1 needs auth · 1 failed · 1 disabled · 2 tools available');
    });
  });

  it('renders an empty /mcp state when no MCP servers are configured', async () => {
    const session = makeSession({
      listMcpServers: vi.fn(async () => []),
    });
    const { driver } = await makeDriver(session);

    driver.handleUserInput('/mcp');

    await vi.waitFor(() => {
      const output = stripSgr(driver.state.transcriptContainer.render(120).join('\n'));
      expect(output).toContain('No MCP servers configured. Run /mcp-config to add one.');
    });
  });

  it('renders /mcp list failures as command boundary errors', async () => {
    const session = makeSession({
      listMcpServers: vi.fn(async () => {
        throw new Error('rpc unavailable');
      }),
    });
    const { driver } = await makeDriver(session);

    driver.handleUserInput('/mcp');

    await vi.waitFor(() => {
      const output = stripSgr(driver.state.transcriptContainer.render(120).join('\n'));
      expect(output).toContain('Error: Failed to load MCP servers: rpc unavailable');
    });
  });

  it('toggles plugin MCP servers from the text command', async () => {
    const session = makeSession();
    const { driver } = await makeDriver(session);

    driver.handleUserInput('/plugins mcp enable kimi-datasource data');

    await vi.waitFor(() => {
      expect(session.setPluginMcpServerEnabled).toHaveBeenCalledWith(
        'kimi-datasource',
        'data',
        true,
      );
    });
  });

  it('errors when /plugins install has no argument', async () => {
    const session = makeSession();
    const { driver } = await makeDriver(session);

    driver.handleUserInput('/plugins install');

    await vi.waitFor(() => {
      expect(stripSgr(renderTranscript(driver))).toContain(
        'Usage: /plugins install <local-path-or-zip-url>',
      );
    });
    expect(session.installPlugin).not.toHaveBeenCalled();
  });

  it('installs from a positional source on /plugins install after trusting it', async () => {
    const session = makeSession();
    const { driver } = await makeDriver(session);

    driver.handleUserInput('/plugins install ./plugins/kimi-datasource');

    await vi.waitFor(() => {
      expect(driver.state.editorContainer.children[0]).toBeInstanceOf(
        PluginInstallTrustConfirmComponent,
      );
    });
    const confirm = driver.state.editorContainer.children[0] as PluginInstallTrustConfirmComponent;
    confirm.handleInput('\u001B[B');
    confirm.handleInput('\r');

    await vi.waitFor(() => {
      expect(session.installPlugin).toHaveBeenCalledWith({
        source: resolve('/tmp/proj-a', './plugins/kimi-datasource'),
        grantPermissions: true,
      });
    });
  });

  it('installs a plugin from a Windows home path', async () => {
    const home = 'C:\\Users\\me';
    vi.stubEnv('HOME', home);
    vi.stubEnv('USERPROFILE', home);
    const session = makeSession();
    const { driver } = await makeDriver(session);

    driver.handleUserInput('/plugins install ~\\plugins\\demo');

    await vi.waitFor(() => {
      expect(driver.state.editorContainer.children[0]).toBeInstanceOf(
        PluginInstallTrustConfirmComponent,
      );
    });
    const confirm = driver.state.editorContainer.children[0] as PluginInstallTrustConfirmComponent;
    confirm.handleInput('\u001B[B');
    confirm.handleInput('\r');

    await vi.waitFor(() => {
      expect(session.installPlugin).toHaveBeenCalledWith({
        source: join(home, 'plugins\\demo'),
        grantPermissions: true,
      });
    });
  });

  it('shows a quota note after installing a quota-consuming official plugin', async () => {
    const session = makeSession({
      installPlugin: vi.fn(async () => ({
        id: 'kimi-datasource',
        displayName: 'Kimi Datasource',
        version: '3.3.0',
        enabled: true,
        state: 'ok',
        skillCount: 0,
        mcpServerCount: 1,
        enabledMcpServerCount: 1,
        hasErrors: false,
        source: 'zip-url',
        originalSource: 'https://code.kimi.com/kimi-code/plugins/official/kimi-datasource.zip',
      })),
    });
    const { driver } = await makeDriver(session);

    driver.handleUserInput(
      '/plugins install https://code.kimi.com/kimi-code/plugins/official/kimi-datasource.zip',
    );

    await vi.waitFor(() => {
      const transcript = stripSgr(renderTranscript(driver));
      expect(transcript).not.toContain('/reload');
      expect(transcript).toContain('Note: This plugin consumes membership credits based on usage.');
    });
  });

  it('does not show the quota note for a same-id fork installed from a local path', async () => {
    const session = makeSession({
      installPlugin: vi.fn(async () => ({
        id: 'kimi-datasource',
        displayName: 'Kimi Datasource',
        version: '3.3.0',
        enabled: true,
        state: 'ok',
        skillCount: 0,
        mcpServerCount: 1,
        enabledMcpServerCount: 1,
        hasErrors: false,
        source: 'local-path',
      })),
    });
    const { driver } = await makeDriver(session);

    driver.handleUserInput('/plugins install ./plugins/kimi-datasource-fork');

    await vi.waitFor(() => {
      expect(driver.state.editorContainer.children[0]).toBeInstanceOf(
        PluginInstallTrustConfirmComponent,
      );
    });
    const confirm = driver.state.editorContainer.children[0] as PluginInstallTrustConfirmComponent;
    confirm.handleInput('\u001B[B');
    confirm.handleInput('\r');

    await vi.waitFor(() => {
      const transcript = stripSgr(renderTranscript(driver));
      expect(transcript).toContain('Installed Kimi Datasource');
    });
    expect(stripSgr(renderTranscript(driver))).not.toContain(
      'Note: This plugin consumes membership credits based on usage.',
    );
  });

  it('does not install when the third-party trust prompt is dismissed', async () => {
    const session = makeSession();
    const { driver } = await makeDriver(session);

    driver.handleUserInput('/plugins install ./plugins/kimi-datasource');

    await vi.waitFor(() => {
      expect(driver.state.editorContainer.children[0]).toBeInstanceOf(
        PluginInstallTrustConfirmComponent,
      );
    });
    const confirm = driver.state.editorContainer.children[0] as PluginInstallTrustConfirmComponent;
    confirm.handleInput('\r');

    await vi.waitFor(() => {
      expect(driver.state.editorContainer.children[0]).toBe(driver.state.editor);
    });
    expect(session.installPlugin).not.toHaveBeenCalled();
  });

  it('loads a local plugin marketplace file and installs from it', async () => {
    const marketplaceDir = await makeTempHome();
    const marketplacePath = join(marketplaceDir, 'marketplace.json');
    await writeFile(
      marketplacePath,
      JSON.stringify({
        plugins: [
          {
            id: 'kimi-datasource',
            version: '1.0.0',
            sha256sum: 'a'.repeat(64),
            platforms: ['macos', 'windows', 'linux'],
            distribution: { category: 'official' },
            displayName: 'Kimi Datasource',
            description: 'Datasource plugin',
            source: 'https://code.kimi.com/kimi-code/plugins/official/kimi-datasource.zip',
          },
        ],
      }),
      'utf8',
    );
    vi.stubEnv('KIMI_CODE_PLUGIN_MARKETPLACE_URL', marketplacePath);
    const session = makeSession();
    const { driver } = await makeDriver(session);

    driver.handleUserInput('/plugins marketplace');

    await vi.waitFor(() => {
      expect(driver.state.editorContainer.children[0]).toBeInstanceOf(PluginsPanelComponent);
    });
    const panel = driver.state.editorContainer.children[0] as PluginsPanelComponent;
    await vi.waitFor(() => {
      expect(stripSgr(panel.render(120).join('\n'))).toContain('Kimi Datasource');
    });
    panel.handleInput('\u001B[B');
    panel.handleInput('\r');

    await vi.waitFor(() => {
      expect(session.installPlugin).toHaveBeenCalledWith({
        marketplaceId: 'kimi-datasource',
        expectedVersion: '1.0.0',
        expectedSha256: 'a'.repeat(64),
        migrateFrom: undefined,
        marketplaceSource: marketplacePath,
      });
    });
    await vi.waitFor(() => {
      const transcript = stripSgr(renderTranscript(driver));
      expect(transcript).toContain('Installed Demo');
      expect(transcript).not.toContain('/reload');
      expect(transcript).not.toContain('Note: This plugin consumes membership credits based on usage.');
    });
    await vi.waitFor(() => {
      expect(driver.state.editorContainer.children[0]).toBe(driver.state.editor);
    });
  });

  it('returns to the plugin list when a marketplace install fails', async () => {
    const marketplaceDir = await makeTempHome();
    const marketplacePath = join(marketplaceDir, 'marketplace.json');
    await writeFile(
      marketplacePath,
      JSON.stringify({
        plugins: [
          {
            id: 'kimi-datasource',
            version: '1.0.0',
            sha256sum: 'a'.repeat(64),
            platforms: ['macos', 'windows', 'linux'],
            distribution: { category: 'official' },
            displayName: 'Kimi Datasource',
            source: 'https://code.kimi.com/kimi-code/plugins/official/kimi-datasource.zip',
          },
        ],
      }),
      'utf8',
    );
    vi.stubEnv('KIMI_CODE_PLUGIN_MARKETPLACE_URL', marketplacePath);
    const installPlugin = vi.fn(async () => {
      throw new Error('install failed');
    });
    const session = makeSession({ installPlugin });
    const { driver } = await makeDriver(session);

    driver.handleUserInput('/plugins marketplace');

    await vi.waitFor(() => {
      expect(driver.state.editorContainer.children[0]).toBeInstanceOf(PluginsPanelComponent);
    });
    const panel = driver.state.editorContainer.children[0] as PluginsPanelComponent;
    await vi.waitFor(() => {
      expect(stripSgr(panel.render(120).join('\n'))).toContain('Kimi Datasource');
    });
    panel.handleInput('\r');

    await vi.waitFor(() => {
      const rendered = stripSgr(panel.render(120).join('\n'));
      expect(rendered).toContain('Kimi Datasource');
      expect(rendered).not.toContain('Installing');
    });
  });

  it('prompts for trust before installing a third-party marketplace entry', async () => {
    const marketplaceDir = await makeTempHome();
    const marketplacePath = join(marketplaceDir, 'marketplace.json');
    await writeFile(
      marketplacePath,
      JSON.stringify({
        plugins: [
          {
            id: 'superpowers',
            version: '1.0.0',
            sha256sum: 'a'.repeat(64),
            platforms: ['macos', 'windows', 'linux'],
            distribution: { category: 'third_party' },
            displayName: 'Superpowers',
            description: 'Curated plugin',
            source: './superpowers',
          },
        ],
      }),
      'utf8',
    );
    const session = makeSession();
    const { driver } = await makeDriver(session);

    driver.handleUserInput(
      `/plugins marketplace ${relative(driver.state.appState.workDir, marketplacePath)}`,
    );

    await vi.waitFor(() => {
      expect(driver.state.editorContainer.children[0]).toBeInstanceOf(PluginsPanelComponent);
    });
    const panel = driver.state.editorContainer.children[0] as PluginsPanelComponent;
    await vi.waitFor(() => {
      expect(stripSgr(panel.render(120).join('\n'))).toContain('Superpowers');
    });
    panel.handleInput('\r');

    await vi.waitFor(() => {
      expect(driver.state.editorContainer.children[0]).toBeInstanceOf(
        PluginInstallTrustConfirmComponent,
      );
    });
    const confirm = driver.state.editorContainer.children[0] as PluginInstallTrustConfirmComponent;
    confirm.handleInput('\u001B[B');
    confirm.handleInput('\r');

    await vi.waitFor(() => {
      expect(session.installPlugin).toHaveBeenCalledWith({
        marketplaceId: 'superpowers',
        expectedVersion: '1.0.0',
        expectedSha256: 'a'.repeat(64),
        migrateFrom: undefined,
        marketplaceSource: marketplacePath,
      });
    });
  });

  it('restores the panel when a third-party marketplace install fails', async () => {
    const marketplaceDir = await makeTempHome();
    const marketplacePath = join(marketplaceDir, 'marketplace.json');
    await writeFile(
      marketplacePath,
      JSON.stringify({
        plugins: [
          {
            id: 'superpowers',
            version: '1.0.0',
            sha256sum: 'a'.repeat(64),
            platforms: ['macos', 'windows', 'linux'],
            distribution: { category: 'third_party' },
            displayName: 'Superpowers',
            source: './superpowers',
          },
        ],
      }),
      'utf8',
    );
    const installPlugin = vi.fn(async () => {
      throw new Error('install failed');
    });
    const session = makeSession({ installPlugin });
    const { driver } = await makeDriver(session);

    driver.handleUserInput(`/plugins marketplace ${marketplacePath}`);

    await vi.waitFor(() => {
      expect(driver.state.editorContainer.children[0]).toBeInstanceOf(PluginsPanelComponent);
    });
    const panel = driver.state.editorContainer.children[0] as PluginsPanelComponent;
    await vi.waitFor(() => {
      expect(stripSgr(panel.render(120).join('\n'))).toContain('Superpowers');
    });
    panel.handleInput('\r');

    await vi.waitFor(() => {
      expect(driver.state.editorContainer.children[0]).toBeInstanceOf(
        PluginInstallTrustConfirmComponent,
      );
    });
    const confirm = driver.state.editorContainer.children[0] as PluginInstallTrustConfirmComponent;
    confirm.handleInput('\u001B[B');
    confirm.handleInput('\r');

    await vi.waitFor(() => {
      expect(driver.state.editorContainer.children[0]).toBe(panel);
    });
  });

  it('removes a plugin record without auto-running any cleanup skill', async () => {
    const session = makeSession();
    const { driver } = await makeDriver(session);

    driver.handleUserInput('/plugins remove kimi-webbridge');

    await vi.waitFor(() => {
      expect(driver.state.editorContainer.children[0]).toBeInstanceOf(
        PluginRemoveConfirmComponent,
      );
    });
    const confirm = driver.state.editorContainer.children[0] as PluginRemoveConfirmComponent;
    confirm.handleInput('\u001B[B');
    confirm.handleInput('\r');

    await vi.waitFor(() => {
      expect(session.removePlugin).toHaveBeenCalledWith('kimi-webbridge');
    });
    expect(session.activateSkill).not.toHaveBeenCalled();
  });

  it('installs default marketplace entries after confirming membership credits', async () => {
    const { KimiOAuthToolkit } = await import('@moonshot-ai/kimi-code-account');
    const tokenProvider = vi.spyOn(KimiOAuthToolkit.prototype, 'tokenProvider').mockReturnValue({
      getAccessToken: async () => 'managed-token',
    });
    const cachedToken = vi
      .spyOn(KimiOAuthToolkit.prototype, 'ensureFresh')
      .mockResolvedValue('managed-token');
    const services = kimiServices();
    const earlierCatalogRequests = services.requests('plugin-marketplace').length;
    services.pluginMarketplace({
      plugins: [
        {
          id: 'kimi-datasource',
          version: '1.0.0',
          sha256sum: 'a'.repeat(64),
          platforms: ['macos', 'windows', 'linux'],
          distribution: { category: 'official' },
          displayName: 'Kimi Datasource',
          description: 'Datasource plugin',
          source: 'https://code.kimi.com/kimi-code/plugins/official/kimi-datasource.zip',
        },
      ],
    });
    const session = makeSession();
    const { driver } = await makeDriver(session);

    try {
      driver.handleUserInput('/plugins marketplace');

      await vi.waitFor(() => {
        expect(driver.state.editorContainer.children[0]).toBeInstanceOf(PluginsPanelComponent);
      });
      const panel = driver.state.editorContainer.children[0] as PluginsPanelComponent;
      await vi.waitFor(() => {
        expect(stripSgr(panel.render(120).join('\n'))).toContain('Kimi Datasource');
      });
      panel.handleInput('\u001B[B');
      panel.handleInput('\r');

      await vi.waitFor(() => {
        expect(driver.state.editorContainer.children[0]).toBeInstanceOf(
          PluginInstallTrustConfirmComponent,
        );
      });
      const confirm = driver.state.editorContainer.children[0] as PluginInstallTrustConfirmComponent;
      confirm.handleInput('\u001B[B');
      confirm.handleInput('\r');

      await vi.waitFor(() => {
        expect(session.installPlugin).toHaveBeenCalledWith({
          marketplaceId: 'kimi-datasource',
          expectedVersion: '1.0.0',
          expectedSha256: 'a'.repeat(64),
          migrateFrom: undefined,
          marketplaceSource: undefined,
        });
      });
      const catalogRequests = services.requests('plugin-marketplace').slice(earlierCatalogRequests);
      expect(catalogRequests.length).toBeGreaterThan(0);
      for (const request of catalogRequests) {
        expect(`${services.origin}${request.path}`).toBe(kimiCodePluginMarketplaceUrl());
        expect(request.authorization).toBe('Bearer managed-token');
      }
    } finally {
      cachedToken.mockRestore();
      tokenProvider.mockRestore();
    }
  });

  it('shows an inline Official error when the marketplace is unreachable, keeping the panel open', async () => {
    const originalFetch = globalThis.fetch;
    vi.stubEnv('KIMI_CODE_PLUGIN_MARKETPLACE_URL', 'https://example.test/marketplace.json');
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => {
        throw new Error('fetch failed');
      }),
    );
    const session = makeSession();
    const { driver } = await makeDriver(session);

    try {
      driver.handleUserInput('/plugins');

      await vi.waitFor(() => {
        expect(driver.state.editorContainer.children[0]).toBeInstanceOf(PluginsPanelComponent);
      });
      const panel = driver.state.editorContainer.children[0] as PluginsPanelComponent;
      panel.handleInput('\t');

      await vi.waitFor(() => {
        expect(stripSgr(panel.render(120).join('\n'))).toContain(
          'Marketplace unavailable: fetch failed',
        );
      });
      expect(driver.state.editorContainer.children[0]).toBe(panel);
    } finally {
      vi.stubGlobal('fetch', originalFetch);
    }
  });

  it('toggles plugins from the Installed tab with space', async () => {
    let enabled = true;
    const session = makeSession({
      listPlugins: vi.fn(async () => [
        {
          id: 'demo',
          displayName: 'Demo',
          version: '1.0.0',
          enabled,
          state: 'ok',
          skillCount: 1,
          mcpServerCount: 0,
          enabledMcpServerCount: 0,
          hasErrors: false,
          source: 'local-path',
        },
      ]),
      setPluginEnabled: vi.fn(async (_id: string, nextEnabled: boolean) => {
        enabled = nextEnabled;
      }),
    });
    const { driver } = await makeDriver(session);

    driver.handleUserInput('/plugins');

    await vi.waitFor(() => {
      expect(driver.state.editorContainer.children[0]).toBeInstanceOf(PluginsPanelComponent);
    });
    const panel = driver.state.editorContainer.children[0] as PluginsPanelComponent;
    panel.handleInput(' ');

    expect(driver.state.editorContainer.children[0]).toBeInstanceOf(PluginsPanelComponent);

    await vi.waitFor(() => {
      expect(session.setPluginEnabled).toHaveBeenCalledWith('demo', false);
    });
    await vi.waitFor(() => {
      const refreshed = stripSgr(driver.state.editorContainer.children[0]!.render(120).join('\n'));
      expect(refreshed).toContain('❯ Demo  disabled');
      expect(refreshed).not.toContain('/reload');
    });
    expect(stripSgr(renderTranscript(driver))).not.toContain('/reload');
  });

  it('toggles plugin MCP servers from the overview MCP picker', async () => {
    const serverEnabled = new Map([
      ['metadata', true],
      ['data', true],
    ]);
    const session = makeSession({
      listPlugins: vi.fn(async () => [
        {
          id: 'kimi-datasource',
          displayName: 'Kimi Datasource',
          version: '1.0.0',
          enabled: true,
          state: 'ok',
          skillCount: 1,
          mcpServerCount: 2,
          enabledMcpServerCount: 2,
          hasErrors: false,
        },
      ]),
      getPluginInfo: vi.fn(async () => ({
        id: 'kimi-datasource',
        displayName: 'Kimi Datasource',
        version: '1.0.0',
        enabled: true,
        state: 'ok',
        skillCount: 1,
        mcpServerCount: 2,
        enabledMcpServerCount: [...serverEnabled.values()].filter(Boolean).length,
        hasErrors: false,
        source: 'local-path',
        root: '/plugins/kimi-datasource',
        manifest: undefined,
        mcpServers: [
          {
            name: 'metadata',
            runtimeName: 'plugin-kimi-datasource-metadata',
            enabled: serverEnabled.get('metadata') === true,
            transport: 'stdio',
            command: 'node',
            args: ['./bin/kimi-datasource.mjs', 'metadata'],
          },
          {
            name: 'data',
            runtimeName: 'plugin-kimi-datasource-data',
            enabled: serverEnabled.get('data') === true,
            transport: 'stdio',
            command: 'node',
            args: ['./bin/kimi-datasource.mjs', 'data'],
          },
        ],
        diagnostics: [],
      })),
      setPluginMcpServerEnabled: vi.fn(async (_id: string, _server: string, nextEnabled: boolean) => {
        serverEnabled.set(_server, nextEnabled);
      }),
    });
    const { driver } = await makeDriver(session);

    driver.handleUserInput('/plugins');

    await vi.waitFor(() => {
      expect(driver.state.editorContainer.children[0]).toBeInstanceOf(PluginsPanelComponent);
    });
    const panel = driver.state.editorContainer.children[0] as PluginsPanelComponent;
    panel.handleInput('m');

    await vi.waitFor(() => {
      expect(driver.state.editorContainer.children[0]).toBeInstanceOf(
        PluginMcpSelectorComponent,
      );
    });
    const mcpPicker = driver.state.editorContainer.children[0] as PluginMcpSelectorComponent;
    mcpPicker.handleInput('\u001B[B');
    mcpPicker.handleInput(' ');

    await vi.waitFor(() => {
      expect(session.setPluginMcpServerEnabled).toHaveBeenCalledWith(
        'kimi-datasource',
        'data',
        false,
      );
    });
    await vi.waitFor(() => {
      expect(driver.state.editorContainer.children[0]).toBeInstanceOf(PluginMcpSelectorComponent);
    });
    const out = stripSgr(driver.state.editorContainer.children[0]!.render(120).join('\n'));
    expect(out).toContain('❯ data  disabled');
    expect(out).not.toContain('/reload');
    expect(stripSgr(renderTranscript(driver))).not.toContain('/reload');
  });

  it('requires confirmation before /plugins remove removes a plugin', async () => {
    const session = makeSession();
    const { driver } = await makeDriver(session);

    driver.handleUserInput('/plugins remove demo');

    await vi.waitFor(() => {
      expect(driver.state.editorContainer.children[0]).toBeInstanceOf(
        PluginRemoveConfirmComponent,
      );
    });
    expect(session.removePlugin).not.toHaveBeenCalled();

    const confirm = driver.state.editorContainer.children[0] as PluginRemoveConfirmComponent;
    expect(stripSgr(confirm.render(120).join('\n'))).toContain('Remove demo (demo)?');
    confirm.handleInput('\r');

    await vi.waitFor(() => {
      expect(stripSgr(renderTranscript(driver))).toContain('Remove cancelled: demo.');
    });
    expect(session.removePlugin).not.toHaveBeenCalled();
  });

  it('renders /plugins <id> info to the transcript', async () => {
    const session = makeSession({
      listPlugins: vi.fn(async () => [
        {
          id: 'demo',
          displayName: 'Demo',
          version: '1.0.0',
          enabled: true,
          state: 'ok',
          skillCount: 1,
          mcpServerCount: 0,
          enabledMcpServerCount: 0,
          hasErrors: false,
        },
      ]),
    });
    const { driver } = await makeDriver(session);

    driver.handleUserInput('/plugins demo');

    await vi.waitFor(() => {
      expect(session.getPluginInfo).toHaveBeenCalledWith('demo');
    });
  });

  it('applies /model selection with inline thinking state', async () => {
    const session = makeSession();
    const setConfig = vi.fn(async () => ({ providers: {} }));
    const { driver } = await makeDriver(session, {
      getConfig: vi.fn(async () => ({
        models: {
          k2: {
            provider: 'managed:kimi-code',
            model: 'kimi-k2',
            maxContextSize: 100,
            displayName: 'Kimi K2',
            capabilities: ['thinking'],
          },
          turbo: {
            provider: 'managed:kimi-code',
            model: 'kimi-turbo',
            maxContextSize: 100,
            displayName: 'Kimi Turbo',
            capabilities: ['thinking'],
          },
        },
        defaultModel: 'k2',
        thinking: { enabled: false },
      })),
      setConfig,
    });

    driver.handleUserInput('/model turbo');

    await vi.waitFor(() => {
      expect(driver.state.editorContainer.children[0]).toBeInstanceOf(TabbedModelSelectorComponent);
    });
    const picker = driver.state.editorContainer.children[0];
    const pickerOutput = stripSgr((picker as TabbedModelSelectorComponent).render(120).join('\n'));
    expect(pickerOutput).toMatch(/Kimi K2\s+Kimi Code ← current/);
    expect(pickerOutput).toMatch(/❯ Kimi Turbo\s+Kimi Code/);
    (picker as TabbedModelSelectorComponent).handleInput('t');
    (picker as TabbedModelSelectorComponent).handleInput('u');
    const filteredOutput = stripSgr((picker as TabbedModelSelectorComponent).render(120).join('\n'));
    expect(filteredOutput).toContain('Search: tu');
    expect(filteredOutput).toContain('Kimi Turbo');
    expect(filteredOutput).not.toContain('Kimi K2');
    (picker as TabbedModelSelectorComponent).handleInput('\r');

    await vi.waitFor(() => {
      expect(session.setModel).toHaveBeenCalledWith('turbo');
      expect(session.setThinking).toHaveBeenCalledWith('on');
      expect(setConfig).toHaveBeenCalledWith({
        defaultModel: 'turbo',
        thinking: { enabled: true },
      });
    });
    expect(driver.state.appState.model).toBe('turbo');
    expect(driver.state.appState.thinkingEffort).toBe('on');
  });

  it('applies /model selection to the session only on Alt+S without persisting', async () => {
    const session = makeSession();
    const setConfig = vi.fn(async () => ({ providers: {} }));
    const { driver } = await makeDriver(session, {
      getConfig: vi.fn(async () => ({
        models: {
          k2: {
            provider: 'managed:kimi-code',
            model: 'kimi-k2',
            maxContextSize: 100,
            displayName: 'Kimi K2',
            capabilities: ['thinking'],
          },
          turbo: {
            provider: 'managed:kimi-code',
            model: 'kimi-turbo',
            maxContextSize: 100,
            displayName: 'Kimi Turbo',
            capabilities: ['thinking'],
          },
        },
        defaultModel: 'k2',
        thinking: { enabled: false },
      })),
      setConfig,
    });

    driver.handleUserInput('/model turbo');

    await vi.waitFor(() => {
      expect(driver.state.editorContainer.children[0]).toBeInstanceOf(TabbedModelSelectorComponent);
    });
    const picker = driver.state.editorContainer.children[0];
    (picker as TabbedModelSelectorComponent).handleInput(`${ESC}s`);

    await vi.waitFor(() => {
      expect(session.setModel).toHaveBeenCalledWith('turbo');
      expect(session.setThinking).toHaveBeenCalledWith('on');
    });
    expect(setConfig).not.toHaveBeenCalled();
    expect(driver.state.appState.model).toBe('turbo');
    expect(driver.state.appState.thinkingEffort).toBe('on');
  });

  it('confirms a Highspeed switch in a new session through /model', async () => {
    const restoreConfig = await stubModelSwitchConfirmRule('new');
    try {
      const session = makeSession();
      const { driver, harness } = await makeDriver(session, {
        getConfig: vi.fn(async () => ({
          models: {
            k2: {
              provider: 'managed:kimi-code',
              model: 'kimi-k2',
              maxContextSize: 100,
              displayName: 'Kimi K2',
              capabilities: ['thinking'],
            },
            turbo: {
              provider: 'managed:kimi-code',
              model: 'k3.1-pro-highspeed',
              maxContextSize: 100,
              displayName: 'K3.1 Pro Highspeed',
              capabilities: ['thinking'],
            },
          },
          defaultModel: 'k2',
          thinking: { enabled: false },
        })),
      });
      Object.assign(harness.auth, { getCachedAccessToken: vi.fn(async () => 'test-token') });
      await vi.waitFor(() => {
        expect(peekModelSwitchConfirmConfig()).toBeDefined();
      });
      resetModelSwitchConfirmConfigCache();

      driver.handleUserInput('/model turbo');
      await vi.waitFor(() => {
        expect(driver.state.editorContainer.children[0]).toBeInstanceOf(TabbedModelSelectorComponent);
      });
      (driver.state.editorContainer.children[0] as TabbedModelSelectorComponent).handleInput(`${ESC}s`);

      await vi.waitFor(() => {
        expect(driver.state.editorContainer.children[0]).toBeInstanceOf(ModelSwitchConfirmDialogComponent);
      });
      const dialog = driver.state.editorContainer.children[0] as ModelSwitchConfirmDialogComponent;
      const rendered = stripSgr(dialog.render(120).join('\n'));
      expect(rendered).toContain('Highspeed cost note');
      expect(rendered).toContain('Confirm switch');
      expect(rendered).not.toContain('Highspeed warning');
      expect(rendered).not.toContain('Compact and continue');

      dialog.handleInput('\r');
      await vi.waitFor(() => {
        expect(session.setModel).toHaveBeenCalledWith('turbo');
      });
      expect(session.compact).not.toHaveBeenCalled();
    } finally {
      restoreConfig();
    }
  });

  it('shows one old-session confirmation with hint and warning through /model', async () => {
    const restoreConfig = await stubModelSwitchConfirmRule('old');
    try {
      const session = makeSession();
      const resumeState = session.getResumeState();
      resumeState.agents.main.userTurnCount = 1;
      session.getResumeState.mockReturnValue(resumeState);
      const { driver } = await makeDriver(session, {
        getConfig: vi.fn(async () => ({
          models: {
            k2: {
              provider: 'managed:kimi-code',
              model: 'kimi-k2',
              maxContextSize: 100,
              displayName: 'Kimi K2',
              capabilities: ['thinking'],
            },
            turbo: {
              provider: 'managed:kimi-code',
              model: 'k3.1-pro-highspeed',
              maxContextSize: 100,
              displayName: 'K3.1 Pro Highspeed',
              capabilities: ['thinking'],
            },
          },
          defaultModel: 'k2',
          thinking: { enabled: false },
        })),
      });

      driver.handleUserInput('/model turbo');
      await vi.waitFor(() => {
        expect(driver.state.editorContainer.children[0]).toBeInstanceOf(TabbedModelSelectorComponent);
      });
      const picker = driver.state.editorContainer.children[0] as TabbedModelSelectorComponent;
      expect(stripSgr(picker.render(120).join('\n'))).toContain('Switching models invalidates the existing prompt cache');
      picker.handleInput(`${ESC}s`);

      await vi.waitFor(() => {
        expect(driver.state.editorContainer.children[0]).toBeInstanceOf(ModelSwitchConfirmDialogComponent);
      });
      const dialog = driver.state.editorContainer.children[0] as ModelSwitchConfirmDialogComponent;
      const rendered = stripSgr(dialog.render(120).join('\n'));
      expect(rendered).toContain('Old session hint');
      expect(rendered).toContain('Highspeed warning');
      expect(rendered).toContain('Compact and continue');
      expect(rendered).toContain('Continue as-is');
      expect(rendered).not.toContain('Start a new session');

      dialog.handleInput('\u001B[B');
      dialog.handleInput('\r');
      await vi.waitFor(() => {
        expect(session.setModel).toHaveBeenCalledWith('turbo');
      });
      expect(session.compact).not.toHaveBeenCalled();
    } finally {
      restoreConfig();
    }
  });

  it('uses the effective effort returned after a model-switch fallback', async () => {
    let switched = false;
    const session = makeSession({
      getStatus: vi.fn(async () => ({
        model: switched ? 'turbo' : 'k2',
        thinkingEffort: switched ? 'mid' : 'ultra',
        permission: 'manual',
        planMode: false,
        contextTokens: 0,
        maxContextTokens: 100,
        contextUsage: 0,
      })),
      setModel: vi.fn(async () => {
        switched = true;
      }),
    });
    const setConfig = vi.fn(async () => ({ providers: {} }));
    const { driver } = await makeDriver(session, {
      getConfig: vi.fn(async () => ({
        models: {
          k2: {
            provider: 'managed:kimi-code',
            model: 'kimi-k2',
            maxContextSize: 100,
            capabilities: ['thinking'],
            supportEfforts: ['low', 'high', 'ultra'],
            defaultEffort: 'ultra',
          },
          turbo: {
            provider: 'managed:kimi-code',
            model: 'kimi-turbo',
            maxContextSize: 100,
            capabilities: ['thinking'],
            supportEfforts: ['low', 'mid', 'high'],
            defaultEffort: 'mid',
          },
        },
        defaultModel: 'k2',
        thinking: { enabled: true, effort: 'ultra' },
      })),
      setConfig,
    });

    driver.handleUserInput('/model turbo');

    await vi.waitFor(() => {
      expect(driver.state.editorContainer.children[0]).toBeInstanceOf(TabbedModelSelectorComponent);
    });
    (driver.state.editorContainer.children[0] as TabbedModelSelectorComponent).handleInput('\r');

    await vi.waitFor(() => {
      expect(setConfig).toHaveBeenCalledWith({
        defaultModel: 'turbo',
        thinking: { enabled: true, effort: 'mid' },
      });
    });
    expect(driver.state.appState.model).toBe('turbo');
    expect(driver.state.appState.thinkingEffort).toBe('mid');
    expect(renderTranscript(driver)).toContain('Switched to kimi-turbo with thinking mid.');
  });

  it('persists /model selection even when runtime state is unchanged', async () => {
    const session = makeSession();
    const setConfig = vi.fn(async () => ({ providers: {} }));
    const { driver } = await makeDriver(session, {
      getConfig: vi.fn(async () => ({
        models: {
          k2: SESSION_MODEL,
        },
        defaultModel: 'old-default',
        thinking: { enabled: true },
      })),
      setConfig,
    });

    driver.handleUserInput('/model k2');

    await vi.waitFor(() => {
      expect(driver.state.editorContainer.children[0]).toBeInstanceOf(TabbedModelSelectorComponent);
    });
    const picker = driver.state.editorContainer.children[0];
    (picker as TabbedModelSelectorComponent).handleInput('\r');

    await vi.waitFor(() => {
      expect(setConfig).toHaveBeenCalledWith({
        defaultModel: 'k2',
        thinking: { enabled: true, effort: 'high' },
      });
    });
    expect(session.setModel).not.toHaveBeenCalled();
    expect(session.setThinking).not.toHaveBeenCalled();
  });

  it('does not write config when re-confirming the effort the config already holds', async () => {
    const session = makeSession({
      getStatus: vi.fn(async () => ({
        model: 'k2',
        thinkingEffort: 'high',
        permission: 'manual',
        planMode: false,
        contextTokens: 0,
        maxContextTokens: 100,
        contextUsage: 0,
      })),
    });
    const setConfig = vi.fn(async () => ({ providers: {} }));
    const { driver } = await makeDriver(session, {
      getConfig: vi.fn(async () => ({
        models: {
          k2: {
            provider: 'managed:kimi-code',
            model: 'kimi-k2',
            maxContextSize: 100,
            displayName: 'Kimi K2',
            capabilities: ['thinking'],
            supportEfforts: ['low', 'high', 'max'],
            defaultEffort: 'high',
          },
        },
        defaultModel: 'k2',
        thinking: { enabled: true, effort: 'high' },
      })),
      setConfig,
    });

    driver.handleUserInput('/effort');

    await vi.waitFor(() => {
      expect(driver.state.editorContainer.children[0]).toBeInstanceOf(EffortSelectorComponent);
    });
    (driver.state.editorContainer.children[0] as EffortSelectorComponent).handleInput('\r');

    await vi.waitFor(() => {
      expect(renderTranscript(driver)).toContain('Already using Kimi K2 with thinking high.');
    });
    expect(setConfig).not.toHaveBeenCalled();
    expect(session.setThinking).not.toHaveBeenCalled();
  });

  it('applies /effort to the session only on Alt+S without persisting', async () => {
    const session = makeSession();
    const setConfig = vi.fn(async () => ({ providers: {} }));
    const { driver } = await makeDriver(session, {
      getConfig: vi.fn(async () => ({
        models: {
          k2: {
            provider: 'managed:kimi-code',
            model: 'kimi-k2',
            maxContextSize: 100,
            displayName: 'Kimi K2',
            capabilities: ['thinking'],
            supportEfforts: ['low', 'high', 'max'],
            defaultEffort: 'high',
          },
        },
        defaultModel: 'k2',
        thinking: { enabled: true, effort: 'low' },
      })),
      setConfig,
    });

    driver.handleUserInput('/effort high');
    await vi.waitFor(() => {
      expect(setConfig).toHaveBeenCalledOnce();
    });
    setConfig.mockClear();
    driver.handleUserInput('/effort');
    await vi.waitFor(() => {
      expect(driver.state.editorContainer.children[0]).toBeInstanceOf(EffortSelectorComponent);
    });
    const picker = driver.state.editorContainer.children[0] as EffortSelectorComponent;
    picker.handleInput(`${ESC}[C`);
    picker.handleInput(`${ESC}s`);

    await vi.waitFor(() => {
      expect(stripSgr(renderTranscript(driver))).toContain('Thinking set to max for this session only.');
    });
    expect(session.setThinking).toHaveBeenLastCalledWith('max');
    expect(driver.state.appState.thinkingEffort).toBe('max');
    expect(setConfig).not.toHaveBeenCalled();
  });

  it('persists the effort together with the model when a switch keeps the same effort', async () => {
    let switched = false;
    const session = makeSession({
      getStatus: vi.fn(async () => ({
        model: switched ? 'turbo' : 'k2',
        thinkingEffort: 'high',
        permission: 'manual',
        planMode: false,
        contextTokens: 0,
        maxContextTokens: 100,
        contextUsage: 0,
      })),
      setModel: vi.fn(async () => {
        switched = true;
      }),
    });
    const setConfig = vi.fn(async () => ({ providers: {} }));
    const { driver } = await makeDriver(session, {
      getConfig: vi.fn(async () => ({
        models: {
          k2: {
            provider: 'managed:kimi-code',
            model: 'kimi-k2',
            maxContextSize: 100,
            displayName: 'Kimi K2',
            capabilities: ['thinking'],
            supportEfforts: ['low', 'high', 'max'],
            defaultEffort: 'high',
          },
          turbo: {
            provider: 'managed:kimi-code',
            model: 'kimi-turbo',
            maxContextSize: 100,
            displayName: 'Turbo',
            capabilities: ['thinking'],
            supportEfforts: ['low', 'high', 'max'],
            defaultEffort: 'high',
          },
        },
        defaultModel: 'k2',
        thinking: { enabled: true, effort: 'high' },
      })),
      setConfig,
    });

    driver.handleUserInput('/model turbo');

    await vi.waitFor(() => {
      expect(driver.state.editorContainer.children[0]).toBeInstanceOf(TabbedModelSelectorComponent);
    });
    (driver.state.editorContainer.children[0] as TabbedModelSelectorComponent).handleInput('\r');

    await vi.waitFor(() => {
      expect(setConfig).toHaveBeenCalledWith({
        defaultModel: 'turbo',
        thinking: { enabled: true, effort: 'high' },
      });
    });
  });

  it('persists max when the model default effort is max', async () => {
    let switched = false;
    const session = makeSession({
      getStatus: vi.fn(async () => ({
        model: 'k2',
        thinkingEffort: switched ? 'max' : 'high',
        permission: 'manual',
        planMode: false,
        contextTokens: 0,
        maxContextTokens: 100,
        contextUsage: 0,
      })),
      setThinking: vi.fn(async () => {
        switched = true;
      }),
    });
    const setConfig = vi.fn(async () => ({ providers: {} }));
    const { driver } = await makeDriver(session, {
      getConfig: vi.fn(async () => ({
        models: {
          k2: {
            provider: 'managed:kimi-code',
            model: 'kimi-k2',
            maxContextSize: 100,
            displayName: 'Kimi K2',
            capabilities: ['thinking'],
            supportEfforts: ['low', 'high', 'max'],
            defaultEffort: 'max',
          },
        },
        defaultModel: 'k2',
        thinking: { enabled: true, effort: 'high' },
      })),
      setConfig,
    });

    driver.handleUserInput('/effort max');

    await vi.waitFor(() => {
      expect(session.setThinking).toHaveBeenCalledWith('max');
    });
    await vi.waitFor(() => {
      expect(setConfig).toHaveBeenCalledWith({
        defaultModel: 'k2',
        thinking: { enabled: true, effort: 'max' },
      });
    });
    expect(driver.state.appState.thinkingEffort).toBe('max');
  });

  it('persists the model default for a pick above it on a Kimi subscription model while the session keeps the pick', async () => {
    let switched = false;
    const session = makeSession({
      getStatus: vi.fn(async () => ({
        model: 'k2',
        thinkingEffort: switched ? 'max' : 'low',
        permission: 'manual',
        planMode: false,
        contextTokens: 0,
        maxContextTokens: 100,
        contextUsage: 0,
      })),
      setThinking: vi.fn(async () => {
        switched = true;
      }),
    });
    const setConfig = vi.fn(async () => ({ providers: {} }));
    const { driver } = await makeDriver(session, {
      getConfig: vi.fn(async () => ({
        models: {
          k2: {
            provider: 'managed:kimi-code',
            model: 'kimi-k2',
            maxContextSize: 100,
            displayName: 'Kimi K2',
            capabilities: ['thinking'],
            supportEfforts: ['low', 'high', 'max'],
            defaultEffort: 'high',
          },
        },
        defaultModel: 'k2',
        thinking: { enabled: true, effort: 'low' },
      })),
      setConfig,
    });

    driver.handleUserInput('/effort max');

    await vi.waitFor(() => {
      expect(session.setThinking).toHaveBeenCalledWith('max');
    });
    await vi.waitFor(() => {
      expect(setConfig).toHaveBeenCalledWith({
        defaultModel: 'k2',
        thinking: { enabled: true, effort: 'high' },
      });
    });
    expect(driver.state.appState.thinkingEffort).toBe('max');
  });

  it('persists an xhigh pick as picked for a Claude model via the profile inference', async () => {
    let switched = false;
    const session = makeSession({
      getStatus: vi.fn(async () => ({
        model: 'opus',
        thinkingEffort: switched ? 'xhigh' : 'high',
        permission: 'manual',
        planMode: false,
        contextTokens: 0,
        maxContextTokens: 100,
        contextUsage: 0,
      })),
      setThinking: vi.fn(async () => {
        switched = true;
      }),
    });
    const setConfig = vi.fn(async () => ({ providers: {} }));
    const { driver } = await makeDriver(session, {
      getConfig: vi.fn(async () => ({
        providers: {
          compatible: { type: 'anthropic', apiKey: 'test-key' },
        },
        models: {
          opus: {
            provider: 'compatible',
            model: 'claude-opus-4-7',
            maxContextSize: 100,
          },
        },
        defaultModel: 'opus',
        thinking: { enabled: true, effort: 'high' },
      })),
      setConfig,
    });

    driver.handleUserInput('/effort xhigh');

    await vi.waitFor(() => {
      expect(session.setThinking).toHaveBeenCalledWith('xhigh');
    });
    await vi.waitFor(() => {
      expect(setConfig).toHaveBeenCalledWith({
        defaultModel: 'opus',
        thinking: { enabled: true, effort: 'xhigh' },
      });
    });
    expect(driver.state.appState.thinkingEffort).toBe('xhigh');
  });

  it('refreshes only OAuth provider models before opening /model picker', async () => {
    const { driver } = await makeDriver(makeSession(), {
      getConfig: vi.fn(async () => ({
        models: {
          k2: {
            provider: 'managed:kimi-code',
            model: 'kimi-k2',
            maxContextSize: 100,
            displayName: 'Old Kimi K2',
            capabilities: ['thinking'],
          },
        },
      })),
    });
    const tui = driver as unknown as KimiTUI;
    const refreshProviderModels = vi
      .spyOn(tui.authFlow, 'refreshProviderModels')
      .mockRejectedValue(new Error('full provider refresh should not run'));
    const refreshOAuthProviderModels = vi.fn(async () => {
      await Promise.resolve();
      tui.setAppState({
        availableModels: {
          k2: {
            provider: 'managed:kimi-code',
            model: 'kimi-k2',
            maxContextSize: 100,
            displayName: 'Fresh Kimi K2',
            capabilities: ['thinking'],
          },
        },
      });
      return { changed: [], unchanged: ['managed:kimi-code'], failed: [] };
    });
    (
      tui.authFlow as unknown as {
        refreshOAuthProviderModels: typeof refreshOAuthProviderModels;
      }
    ).refreshOAuthProviderModels = refreshOAuthProviderModels;

    driver.handleUserInput('/model');

    await vi.waitFor(() => {
      const picker = driver.state.editorContainer.children[0];
      expect(picker).toBeInstanceOf(TabbedModelSelectorComponent);
      const output = stripSgr((picker as TabbedModelSelectorComponent).render(120).join('\n'));
      expect(output).toContain('Fresh Kimi K2');
      expect(output).not.toContain('Old Kimi K2');
    });
    expect(refreshOAuthProviderModels).toHaveBeenCalledOnce();
    expect(refreshProviderModels).not.toHaveBeenCalled();
  });

  it('tells a removed workspace member apart from an expired login when /model refreshes', async () => {
    const { driver } = await makeDriver(makeSession(), {
      getConfig: vi.fn(async () => ({
        models: {
          k2: { provider: 'managed:kimi-code', model: 'kimi-k2', maxContextSize: 100 },
        },
      })),
    });
    const tui = driver as unknown as KimiTUI;
    const revoked = vi
      .spyOn(tui.authFlow, 'handleBusinessMembershipRevoked')
      .mockResolvedValue(undefined);
    vi.spyOn(tui.authFlow, 'noteManagedLoginRejected').mockResolvedValue(true);
    vi.spyOn(tui.authFlow, 'refreshOAuthProviderModels').mockResolvedValue({
      changed: [],
      unchanged: [],
      failed: [{ provider: 'managed:kimi-code', reason: BUSINESS_MEMBERSHIP_REVOKED_MESSAGE }],
    });

    driver.handleUserInput('/model');

    await vi.waitFor(() => {
      expect(stripSgr(renderTranscript(driver))).toContain(
        'Run /login to sign in to another workspace',
      );
    });
    expect(revoked).toHaveBeenCalledOnce();
    const transcript = stripSgr(renderTranscript(driver));
    expect(transcript).not.toContain('OAuth login expired');
    expect(transcript).not.toContain('Skipped refreshing');
  });

  it('opens /model picker after 2s when OAuth refresh is still pending', async () => {
    const { driver } = await makeDriver(makeSession(), {
      getConfig: vi.fn(async () => ({
        models: {
          k2: {
            provider: 'managed:kimi-code',
            model: 'kimi-k2',
            maxContextSize: 100,
            displayName: 'Kimi K2',
            capabilities: ['thinking'],
          },
        },
      })),
    });
    const tui = driver as unknown as KimiTUI;
    const refreshOAuthProviderModels = vi.fn(() => new Promise<never>(() => {}));
    (
      tui.authFlow as unknown as {
        refreshOAuthProviderModels: typeof refreshOAuthProviderModels;
      }
    ).refreshOAuthProviderModels = refreshOAuthProviderModels;

    vi.useFakeTimers();
    try {
      driver.handleUserInput('/model');
      await Promise.resolve();

      expect(refreshOAuthProviderModels).toHaveBeenCalledOnce();
      expect(driver.state.editorContainer.children[0]).not.toBeInstanceOf(TabbedModelSelectorComponent);

      await vi.advanceTimersByTimeAsync(1_999);
      expect(driver.state.editorContainer.children[0]).not.toBeInstanceOf(TabbedModelSelectorComponent);

      await vi.advanceTimersByTimeAsync(1);
      const picker = driver.state.editorContainer.children[0];
      expect(picker).toBeInstanceOf(TabbedModelSelectorComponent);
      const output = stripSgr((picker as TabbedModelSelectorComponent).render(120).join('\n'));
      expect(output).toContain('Kimi K2');
    } finally {
      vi.useRealTimers();
    }
  });

  it('enables search in the shared model selector helper', async () => {
    const { driver } = await makeDriver();
    const selection = runModelSelector(driver as any, {
      alpha: {
        provider: 'managed:kimi-code',
        model: 'kimi-alpha',
        maxContextSize: 100,
        displayName: 'Kimi Alpha',
        capabilities: ['thinking'],
      },
      turbo: {
        provider: 'managed:kimi-code',
        model: 'kimi-turbo',
        maxContextSize: 100,
        displayName: 'Kimi Turbo',
        capabilities: ['thinking'],
      },
    });

    const picker = driver.state.editorContainer.children[0];
    expect(picker).toBeInstanceOf(ModelSelectorComponent);
    (picker as ModelSelectorComponent).handleInput('t');
    (picker as ModelSelectorComponent).handleInput('u');

    const output = stripSgr((picker as ModelSelectorComponent).render(120).join('\n'));
    expect(output).toContain('Search: tu');
    expect(output).toContain('Kimi Turbo');
    expect(output).not.toContain('Kimi Alpha');

    (picker as ModelSelectorComponent).handleInput('\u001B');
    (picker as ModelSelectorComponent).handleInput('\u001B');
    await expect(selection).resolves.toBeUndefined();
  });

  it('deletes Kitty inline images when /new clears the transcript', async () => {
    setCapabilities({ images: 'kitty', trueColor: true, hyperlinks: true });
    const { driver, harness } = await makeDriver(makeSession({ id: 'ses-1' }));
    const nextSession = makeSession({ id: 'ses-2' });
    harness.createSession.mockResolvedValueOnce(nextSession);
    const write = vi.spyOn(driver.state.terminal, 'write').mockImplementation(() => {});

    driver.handleUserInput('/new');

    await vi.waitFor(() => {
      expect(harness.createSession).toHaveBeenCalledTimes(1);
      expect(driver.getCurrentSessionId()).toBe('ses-2');
    });
    expect(write).toHaveBeenCalledWith(deleteAllKittyImages());
  });

  it('updates terminal title through pi-tui without changing process title', async () => {
    const originalTitle = process.title;
    const { driver } = await makeDriver(makeSession({ id: 'ses-1' }));
    const setTitle = vi.spyOn(driver.state.terminal, 'setTitle').mockImplementation(() => {});

    try {
      process.title = 'kimi-test-runner';
      driver.sessionEventHandler.handleEvent(
        {
          type: 'session.meta.updated',
          sessionId: 'ses-1',
          agentId: 'main',
          title: 'Implement terminal title',
        } as Event,
        () => {},
      );

      expect(setTitle).toHaveBeenCalledWith('Implement terminal title');
      expect(process.title).toBe('kimi-test-runner');
    } finally {
      process.title = originalTitle;
    }
  });

  it('forks the active session and stays in the source session', async () => {
    const resumeCommand = resumeInDirectoryCommand('/tmp/proj-a', 'ses-fork');
    const originalTitle = process.title;
    const source = makeSession({
      id: 'ses-source',
      summary: { title: 'Source title' },
    });
    const forked = makeSession({
      id: 'ses-fork',
      summary: { title: 'Fork: Source title' },
    });
    const forkSession = vi.fn(async () => forked);
    const { driver, harness } = await makeDriver(source, { forkSession });
    const setTitle = vi.spyOn(driver.state.terminal, 'setTitle').mockImplementation(() => {});

    try {
      process.title = 'kimi-test-runner';
      driver.handleUserInput('/fork ignored args');

      await vi.waitFor(() => {
        expect(forkSession).toHaveBeenCalledWith({ id: 'ses-source' });
        expect(driver.state.transcriptContainer.render(120).join('\n')).toContain(
          'Session forked (ses-fork). Still in the original session; switch to the fork via /sessions.',
        );
      });
      expect(copyTextToClipboard).toHaveBeenCalledWith(resumeCommand.clipboard);
      const transcript = driver.state.transcriptContainer.render(120).join('\n');
      for (const line of `To enter the fork in a new process, run:${resumeCommand.shown}`.split('\n')) expect(transcript).toContain(line);
      expect(transcript).toContain('Command copied to clipboard');
      expect(driver.getCurrentSessionId()).toBe('ses-source');
      expect(source.close).not.toHaveBeenCalled();
      expect(forked.close).toHaveBeenCalledOnce();
      expect(forked.onEvent).not.toHaveBeenCalled();
      expect(setTitle).not.toHaveBeenCalled();
      expect(process.title).toBe('kimi-test-runner');
      expect(harness.resumeSession).not.toHaveBeenCalled();
    } finally {
      process.title = originalTitle;
    }
  });

  it('still prints the fork resume command when the clipboard copy fails', async () => {
    const resumeCommand = resumeInDirectoryCommand('/tmp/proj-a', 'ses-fork');
    vi.mocked(copyTextToClipboard).mockRejectedValueOnce(new Error('no clipboard'));
    const source = makeSession({ id: 'ses-source' });
    const forked = makeSession({ id: 'ses-fork' });
    const forkSession = vi.fn(async () => forked);
    const { driver } = await makeDriver(source, { forkSession });

    driver.handleUserInput('/fork');

    await vi.waitFor(() => {
      const transcript = driver.state.transcriptContainer.render(120).join('\n');
      for (const line of `To enter the fork in a new process, run:${resumeCommand.shown}`.split('\n')) expect(transcript).toContain(line);
      expect(transcript).toContain('Failed to copy command to clipboard');
    });
    expect(driver.getCurrentSessionId()).toBe('ses-source');
  });

  it('labels OSC 52 clipboard delivery as unverified after a fork', async () => {
    vi.mocked(copyTextToClipboard).mockResolvedValueOnce('osc52');
    const source = makeSession({ id: 'ses-source' });
    const forked = makeSession({ id: 'ses-fork' });
    const forkSession = vi.fn(async () => forked);
    const { driver } = await makeDriver(source, { forkSession });

    driver.handleUserInput('/fork');

    await vi.waitFor(() => {
      expect(driver.state.transcriptContainer.render(120).join('\n')).toContain(
        'Command copied via terminal escape sequence (unverified)',
      );
    });
    expect(driver.getCurrentSessionId()).toBe('ses-source');
  });

  it('prints a pushd-based fork resume command on Windows', async () => {
    const platformDescriptor = Object.getOwnPropertyDescriptor(process, 'platform');
    Object.defineProperty(process, 'platform', { value: 'win32' });
    try {
      const source = makeSession({ id: 'ses-source' });
      const forked = makeSession({ id: 'ses-fork' });
      const forkSession = vi.fn(async () => forked);
      const { driver } = await makeDriver(source, { forkSession }, {
        ...makeStartupInput(),
        workDir: 'D:\\proj',
      });
      await driver.setSession(source);
      await driver.syncRuntimeState(source);

      driver.handleUserInput('/fork');

      await vi.waitFor(() => {
        expect(copyTextToClipboard).toHaveBeenCalledWith(
          'pushd "D:\\proj"\r\nkimi --resume "ses-fork"',
        );
      });
      expect(driver.getCurrentSessionId()).toBe('ses-source');
    } finally {
      if (platformDescriptor !== undefined) {
        Object.defineProperty(process, 'platform', platformDescriptor);
      }
    }
  });

  it('keeps the current session when fork fails', async () => {
    const forkSession = vi.fn(async () => {
      throw new Error('fork unavailable');
    });
    const { driver } = await makeDriver(makeSession({ id: 'ses-source' }), { forkSession });

    driver.handleUserInput('/fork');

    await vi.waitFor(() => {
      expect(forkSession).toHaveBeenCalledWith({ id: 'ses-source' });
      expect(driver.getCurrentSessionId()).toBe('ses-source');
      expect(driver.state.transcriptContainer.render(120).join('\n')).toContain(
        'Failed to fork session: fork unavailable',
      );
    });
  });

  it('reports when the forked environment cannot be released', async () => {
    const source = makeSession({ id: 'ses-source' });
    const forked = makeSession({ id: 'ses-fork' });
    forked.close.mockRejectedValueOnce(new Error('close unavailable'));
    const forkSession = vi.fn(async () => forked);
    const { driver } = await makeDriver(source, { forkSession });

    driver.handleUserInput('/fork');

    await vi.waitFor(() => {
      expect(forked.close).toHaveBeenCalledOnce();
      expect(driver.getCurrentSessionId()).toBe('ses-source');
      expect(driver.state.transcriptContainer.render(120).join('\n')).toContain(
        'Session forked (ses-fork), but failed to release its environment: close unavailable',
      );
    });
    expect(source.close).not.toHaveBeenCalled();
  });

  it('does not create a thinking component for empty thinking deltas', async () => {
    const { driver } = await makeDriver();
    driver.state.appState.streamingPhase = 'thinking';
    driver.state.appState.streamingStartTime = 1;

    driver.sessionEventHandler.handleEvent(
      {
        type: 'thinking.delta',
        agentId: 'main',
        sessionId: 'ses-1',
        delta: '',
      } as Event,
      vi.fn(),
    );

    expect(driver.streamingUI.hasActiveThinkingComponent()).toBe(false);
  });

  it('does not create a thinking component for whitespace-only thinking deltas', async () => {
    const { driver } = await makeDriver();
    driver.state.appState.streamingPhase = 'waiting';

    driver.sessionEventHandler.handleEvent(
      {
        type: 'thinking.delta',
        agentId: 'main',
        sessionId: 'ses-1',
        delta: ' ',
      } as Event,
      vi.fn(),
    );
    driver.streamingUI.flushNow();

    expect(driver.streamingUI.hasActiveThinkingComponent()).toBe(false);
    expect(driver.state.appState.streamingPhase).toBe('waiting');

    driver.sessionEventHandler.handleEvent(
      {
        type: 'thinking.delta',
        agentId: 'main',
        sessionId: 'ses-1',
        delta: 'actual reasoning',
      } as Event,
      vi.fn(),
    );
    driver.streamingUI.flushNow();

    expect(driver.state.appState.streamingPhase).toBe('thinking');
    expect(driver.streamingUI.hasActiveThinkingComponent()).toBe(true);
    expect(stripSgr(renderTranscript(driver))).toContain('actual reasoning');
  });

  it('does not create a thinking component for whitespace-only thinking on session replay', async () => {
    const { driver } = await makeDriver();

    driver.streamingUI.onThinkingUpdate(' ');
    driver.streamingUI.onThinkingEnd();

    expect(driver.streamingUI.hasActiveThinkingComponent()).toBe(false);
    expect(
      driver.state.transcriptContainer.children.filter(
        (child) => child instanceof ThinkingComponent,
      ),
    ).toHaveLength(0);

    driver.streamingUI.onThinkingUpdate('visible reasoning');
    driver.streamingUI.onThinkingEnd();

    expect(stripSgr(renderTranscript(driver))).toContain('visible reasoning');
  });

  it('keeps the waiting moon spinner while reasoning streams only empty (encrypted) thinking deltas', async () => {
    const { driver } = await makeDriver();

    driver.sessionEventHandler.handleEvent(
      {
        type: 'turn.started',
        agentId: 'main',
        sessionId: 'ses-1',
        turnId: 1,
      } as Event,
      vi.fn(),
    );
    expect(driver.state.appState.streamingPhase).toBe('waiting');
    expect(driver.state.livePane.mode).toBe('waiting');

    for (let i = 0; i < 3; i++) {
      driver.sessionEventHandler.handleEvent(
        {
          type: 'thinking.delta',
          agentId: 'main',
          sessionId: 'ses-1',
          delta: '',
        } as Event,
        vi.fn(),
      );
    }

    expect(driver.state.appState.streamingPhase).toBe('waiting');
    expect(driver.state.livePane.mode).toBe('waiting');
    expect(driver.streamingUI.hasActiveThinkingComponent()).toBe(false);
    const activity = stripSgr(renderActivity(driver));
    expect(MOON_SPINNER_FRAMES.some((frame) => activity.includes(frame))).toBe(true);

    driver.sessionEventHandler.handleEvent(
      {
        type: 'thinking.delta',
        agentId: 'main',
        sessionId: 'ses-1',
        delta: 'actual reasoning',
      } as Event,
      vi.fn(),
    );
    driver.streamingUI.flushNow();
    expect(driver.state.appState.streamingPhase).toBe('thinking');
    expect(driver.streamingUI.hasActiveThinkingComponent()).toBe(true);
  });

  it('finalizes an orphaned thinking component on turn end', async () => {
    const { driver } = await makeDriver();
    driver.state.appState.streamingPhase = 'thinking';
    driver.state.appState.streamingStartTime = 1;
    const sendQueued = vi.fn();

    driver.sessionEventHandler.handleEvent(
      {
        type: 'thinking.delta',
        agentId: 'main',
        sessionId: 'ses-1',
        delta: 'leaked',
      } as Event,
      vi.fn(),
    );
    driver.streamingUI.flushNow();
    expect(driver.streamingUI.hasActiveThinkingComponent()).toBe(true);

    driver.sessionEventHandler.handleEvent(
      {
        type: 'turn.ended',
        agentId: 'main',
        sessionId: 'ses-1',
        turnId: 1,
        reason: 'completed',
        continuation: 'none',
      } as Event,
      sendQueued,
    );

    expect(driver.streamingUI.hasActiveThinkingComponent()).toBe(false);
  });

  it('renders newly streamed thinking expanded when ctrl+o toggle was already active', async () => {
    const { driver } = await makeDriver();
    driver.state.transcriptContainer.toggleToolOutputExpansion();

    const longThinking = ['t1', 't2', 't3', 't4', 't5', 't6', 't7'].join('\n');
    driver.sessionEventHandler.handleEvent(
      {
        type: 'thinking.delta',
        agentId: 'main',
        sessionId: 'ses-1',
        delta: longThinking,
      } as Event,
      vi.fn(),
    );
    driver.streamingUI.flushNow();

    const streaming = stripSgr(renderTranscript(driver));
    expect(streaming).toContain('t1');
    expect(streaming).toContain('t7');

    driver.sessionEventHandler.handleEvent(
      {
        type: 'assistant.delta',
        agentId: 'main',
        sessionId: 'ses-1',
        delta: 'answer',
      } as Event,
      vi.fn(),
    );

    const transcript = stripSgr(renderTranscript(driver));
    expect(transcript).toContain('t1');
    expect(transcript).toContain('t7');
    expect(transcript).not.toContain('ctrl+o expand');
  });

  it('renders hook results without XML tags', async () => {
    const { driver } = await makeDriver();

    driver.sessionEventHandler.handleEvent(
      {
        type: 'hook.result',
        agentId: 'main',
        sessionId: 'ses-1',
        turnId: 1,
        hookEvent: 'UserPromptSubmit',
        content: '{}',
      } as Event,
      vi.fn(),
    );

    const transcript = stripSgr(renderTranscript(driver));
    expect(transcript).toContain('UserPromptSubmit hook');
    expect(transcript).toContain('{}');
    expect(transcript).not.toContain('<hook_result');
  });

  it('renders empty hook results as empty status text', async () => {
    const { driver } = await makeDriver();

    driver.sessionEventHandler.handleEvent(
      {
        type: 'hook.result',
        agentId: 'main',
        sessionId: 'ses-1',
        turnId: 1,
        hookEvent: 'UserPromptSubmit',
        content: '',
      } as Event,
      vi.fn(),
    );

    const transcript = stripSgr(renderTranscript(driver));
    expect(transcript).toContain('UserPromptSubmit hook');
    expect(transcript).toContain('(empty)');
    expect(transcript).not.toContain('<hook_result');
  });

});

describe('auto session title', () => {
  const flushAsync = () => new Promise((resolve) => setTimeout(resolve, 0));

  it('generates a session title after the first completed turn', async () => {
    const generateSessionTitle = vi.fn(async () => 'Generated Title');
    const { driver } = await makeDriver(makeSession(), { generateSessionTitle });

    emitTurn(driver, 1);

    await vi.waitFor(() => {
      expect(generateSessionTitle).toHaveBeenCalledWith({ id: 'ses-1', source: 'first_turn' });
    });
  });

  it('does not generate when autoSessionTitle is disabled', async () => {
    const generateSessionTitle = vi.fn(async () => 'Generated Title');
    const { driver } = await makeDriver(makeSession(), {
      generateSessionTitle,
      getConfig: vi.fn(async () => ({ models: {}, autoSessionTitle: false })),
    });

    emitTurn(driver, 1);
    await flushAsync();

    expect(generateSessionTitle).not.toHaveBeenCalled();
  });

  it('does not generate when the tui.toml auto_session_title toggle is off', async () => {
    const generateSessionTitle = vi.fn(async () => 'Generated Title');
    const startupInput: KimiTUIStartupInput = {
      ...makeStartupInput(),
      tuiConfig: { ...makeStartupInput().tuiConfig, autoSessionTitle: false },
    };
    const session = makeSession();
    const { driver } = await makeDriver(session, { generateSessionTitle }, startupInput);
    await driver.setSession(session);
    await driver.syncRuntimeState(session);

    emitTurn(driver, 1);
    await flushAsync();

    expect(generateSessionTitle).not.toHaveBeenCalled();
  });

  it('does not regenerate once a title was generated', async () => {
    const generateSessionTitle = vi.fn(async () => 'Generated Title');
    const { driver } = await makeDriver(makeSession(), { generateSessionTitle });

    emitTurn(driver, 1);
    await vi.waitFor(() => {
      expect(generateSessionTitle).toHaveBeenCalledTimes(1);
    });
    await flushAsync();

    emitTurn(driver, 2);
    await flushAsync();

    expect(generateSessionTitle).toHaveBeenCalledTimes(1);
  });

  it('stops retrying after three failed attempts', async () => {
    const generateSessionTitle = vi.fn(async (): Promise<string | undefined> => {
      throw new Error('unavailable');
    });
    const { driver } = await makeDriver(makeSession(), { generateSessionTitle });

    for (let turnId = 1; turnId <= 4; turnId += 1) {
      emitTurn(driver, turnId);
      await flushAsync();
    }

    expect(generateSessionTitle).toHaveBeenCalledTimes(3);
  });

  it('skips generation for turns that did not complete', async () => {
    const generateSessionTitle = vi.fn(async () => 'Generated Title');
    const { driver } = await makeDriver(makeSession(), { generateSessionTitle });

    driver.sessionEventHandler.handleEvent(
      { type: 'turn.started', agentId: 'main', turnId: 1, origin: { kind: 'user' } } as Event,
      () => {},
    );
    driver.sessionEventHandler.handleEvent(
      { type: 'turn.ended', agentId: 'main', turnId: 1, reason: 'cancelled', continuation: 'none' } as Event,
      () => {},
    );
    await flushAsync();

    expect(generateSessionTitle).not.toHaveBeenCalled();
  });
});

describe('/model status displayName override', () => {
  it('shows the overridden display name in the switch status', async () => {
    const session = makeSession();
    const setConfig = vi.fn(async () => ({ providers: {} }));
    const { driver } = await makeDriver(session, {
      getConfig: vi.fn(async () => ({
        models: {
          k2: {
            provider: 'managed:kimi-code',
            model: 'kimi-k2',
            maxContextSize: 100,
            displayName: 'Kimi K2',
            capabilities: ['thinking'],
          },
          turbo: {
            provider: 'managed:kimi-code',
            model: 'kimi-turbo',
            maxContextSize: 100,
            displayName: 'Remote Turbo',
            capabilities: ['thinking'],
            overrides: { displayName: 'Custom Turbo' },
          },
        },
        defaultModel: 'k2',
        thinking: { enabled: false },
      })),
      setConfig,
    });

    driver.handleUserInput('/model turbo');

    await vi.waitFor(() => {
      expect(driver.state.editorContainer.children[0]).toBeInstanceOf(TabbedModelSelectorComponent);
    });
    (driver.state.editorContainer.children[0] as TabbedModelSelectorComponent).handleInput('\r');

    await vi.waitFor(() => {
      expect(setConfig).toHaveBeenCalledWith({
        defaultModel: 'turbo',
        thinking: { enabled: true },
      });
    });

    expect(renderTranscript(driver)).toContain('Switched to Custom Turbo with thinking on.');
    expect(renderTranscript(driver)).not.toContain('Remote Turbo');
  });
});

describe('/effort support_efforts override', () => {
  it('warns and applies efforts hidden by an Anthropic support_efforts override', async () => {
    const session = makeSession();
    const { driver } = await makeDriver(session, {
      getConfig: vi.fn(async () => ({
        providers: {
          compatible: { type: 'kimi', apiKey: 'test-key' },
        },
        models: {
          k2: {
            provider: 'compatible',
            model: 'compatible-model',
            protocol: 'anthropic',
            maxContextSize: 100,
            displayName: 'Compatible Model',
            capabilities: ['thinking'],
            supportEfforts: ['low', 'high', 'max'],
            overrides: { supportEfforts: ['low', 'high'] },
          },
        },
        defaultModel: 'k2',
        thinking: { enabled: true, effort: 'low' },
      })),
    });

    driver.handleUserInput('/effort max');

    await vi.waitFor(() => {
      expect(session.setThinking).toHaveBeenCalledWith('max');
    });
    await vi.waitFor(() => {
      expect(renderTranscript(driver)).toContain('Thinking set to max.');
    });
    const transcript = renderTranscript(driver).replaceAll(/\s+/g, ' ');
    expect(transcript).toContain(
      'Thinking effort "max" is not listed for k2 (known: low, high). Sending "max" unchanged; the configured provider will validate it.',
    );
    expect(transcript).toContain('Thinking set to max.');
  });

  it('offers the latest Opus efforts for an unknown Claude-marked Anthropic-compatible model', async () => {
    const { driver } = await makeDriver(makeSession(), {
      getConfig: vi.fn(async () => ({
        providers: {
          compatible: { type: 'anthropic', apiKey: 'test-key' },
        },
        models: {
          k2: {
            provider: 'compatible',
            model: 'compatible-claude-model',
            maxContextSize: 100,
          },
        },
        defaultModel: 'k2',
      })),
    });

    driver.handleUserInput('/effort');

    await vi.waitFor(() => {
      expect(driver.state.editorContainer.children[0]).toBeInstanceOf(EffortSelectorComponent);
    });
    const picker = driver.state.editorContainer.children[0] as EffortSelectorComponent;
    expect(picker.render(80).join('\n')).toContain('Max');
  });

  it('offers no fallback efforts for a clearly non-Claude Anthropic-compatible model', async () => {
    const { driver } = await makeDriver(makeSession(), {
      getConfig: vi.fn(async () => ({
        providers: {
          compatible: { type: 'anthropic', apiKey: 'test-key' },
        },
        models: {
          k2: {
            provider: 'compatible',
            model: 'compatible-model',
            maxContextSize: 100,
          },
        },
        defaultModel: 'k2',
      })),
    });

    driver.handleUserInput('/effort');

    await vi.waitFor(() => {
      expect(driver.state.editorContainer.children[0]).toBeInstanceOf(EffortSelectorComponent);
    });
    const picker = driver.state.editorContainer.children[0] as EffortSelectorComponent;
    expect(picker.render(80).join('\n')).not.toContain('Max');
  });

  it('offers no fallback efforts for an unknown model on a Kimi provider using the Anthropic protocol', async () => {
    const { driver } = await makeDriver(makeSession(), {
      getConfig: vi.fn(async () => ({
        providers: {
          compatible: { type: 'kimi', apiKey: 'test-key' },
        },
        models: {
          k2: {
            provider: 'compatible',
            model: 'compatible-model',
            protocol: 'anthropic',
            maxContextSize: 100,
          },
        },
        defaultModel: 'k2',
      })),
    });

    driver.handleUserInput('/effort');

    await vi.waitFor(() => {
      expect(driver.state.editorContainer.children[0]).toBeInstanceOf(EffortSelectorComponent);
    });
    const picker = driver.state.editorContainer.children[0] as EffortSelectorComponent;
    expect(picker.render(80).join('\n')).not.toContain('Max');
  });

  it('offers the latest Opus efforts for a flat providerless Claude-marked Anthropic model', async () => {
    const { driver } = await makeDriver(makeSession(), {
      getConfig: vi.fn(async () => ({
        providers: {},
        models: {
          k2: {
            model: 'compatible-claude-model',
            baseUrl: 'https://anthropic.example.test',
            protocol: 'anthropic',
            maxContextSize: 100,
          },
        },
        defaultModel: 'k2',
      })),
    });

    driver.handleUserInput('/effort');

    await vi.waitFor(() => {
      expect(driver.state.editorContainer.children[0]).toBeInstanceOf(EffortSelectorComponent);
    });
    const picker = driver.state.editorContainer.children[0] as EffortSelectorComponent;
    expect(picker.render(80).join('\n')).toContain('Max');
  });

  it('keeps rejecting efforts hidden by a Kimi support_efforts override', async () => {
    const session = makeSession();
    const { driver } = await makeDriver(session, {
      getConfig: vi.fn(async () => ({
        providers: {
          kimi: { type: 'kimi', apiKey: 'test-key' },
        },
        models: {
          k2: {
            provider: 'kimi',
            model: 'kimi-model',
            maxContextSize: 100,
            capabilities: ['thinking'],
            supportEfforts: ['low', 'high'],
          },
        },
        defaultModel: 'k2',
        thinking: { enabled: true, effort: 'low' },
      })),
    });

    driver.handleUserInput('/effort max');

    await vi.waitFor(() => {
      expect(renderTranscript(driver)).toContain(
        'Unsupported thinking effort "max" for k2. Available: off, low, high',
      );
    });
    expect(session.setThinking).not.toHaveBeenCalled();
  });
});

describe('transcript step and assistant folding', () => {
  function driveSteps(driver: MessageDriver, cycles: number): void {
    for (let i = 0; i < cycles; i++) {
      driver.sessionEventHandler.handleEvent(
        {
          type: 'assistant.delta',
          agentId: 'main',
          sessionId: 'ses-1',
          turnId: 1,
          delta: `msg-${i} `,
        } as Event,
        vi.fn(),
      );
      driver.sessionEventHandler.handleEvent(
        {
          type: 'tool.call.started',
          agentId: 'main',
          sessionId: 'ses-1',
          turnId: 1,
          toolCallId: `call_${i}`,
          name: 'Bash',
          args: { command: 'ls' },
        } as Event,
        vi.fn(),
      );
      driver.sessionEventHandler.handleEvent(
        {
          type: 'tool.result',
          agentId: 'main',
          sessionId: 'ses-1',
          turnId: 1,
          toolCallId: `call_${i}`,
          output: 'ok',
          isError: undefined,
        } as Event,
        vi.fn(),
      );
    }
  }

  it('folds the oldest assistant messages and steps beyond their per-turn caps', async () => {
    const { driver } = await makeDriver();
    driver.handleUserInput('fold me');

    const cycles = Math.max(TRANSCRIPT_KEEP_RECENT_ASSISTANT, TRANSCRIPT_KEEP_RECENT_STEPS) + 7;
    driveSteps(driver, cycles);

    const children = driver.state.transcriptContainer.children;
    const assistantCount = children.filter(
      (child) => child instanceof AssistantMessageComponent,
    ).length;
    const toolCount = children.filter((child) => child instanceof ToolCallComponent).length;
    expect(assistantCount).toBe(TRANSCRIPT_KEEP_RECENT_ASSISTANT);
    expect(toolCount).toBe(TRANSCRIPT_KEEP_RECENT_STEPS);

    const summaries = children.filter((child) => child instanceof StepSummaryComponent);
    expect(summaries).toHaveLength(1);
    const summaryText = stripSgr(summaries[0]!.render(120).join('\n'));
    expect(summaryText).toContain(`call ${cycles - TRANSCRIPT_KEEP_RECENT_STEPS} tools`);
    expect(summaryText).toContain(`${cycles - TRANSCRIPT_KEEP_RECENT_ASSISTANT} messages`);

    const assistantEntries = driver.state.transcriptEntries.filter(
      (entry) => entry.kind === 'assistant',
    );
    expect(assistantEntries).toHaveLength(cycles);
  });

  async function makeGroupingDriver() {
    const base = makeStartupInput();
    const startup = {
      ...base,
      tuiConfig: { ...base.tuiConfig, tuiMode: 'fullscreen' as const },
    };
    const { driver, session } = await makeDriver(makeSession(), {}, startup);
    await driver.setSession(session);
    await driver.syncRuntimeState(session);
    return { driver };
  }

  it('keeps all assistant replies when transcript grouping is active', async () => {
    const { driver } = await makeGroupingDriver();
    driver.handleUserInput('fold me');
    const cycles = 10;
    driveSteps(driver, cycles);
    driver.sessionEventHandler.handleEvent(
      {
        type: 'turn.ended',
        agentId: 'main',
        sessionId: 'ses-1',
        turnId: 1,
        reason: 'completed',
        continuation: 'none',
      } as Event,
      vi.fn(),
    );

    const children = driver.state.transcriptContainer.children;
    expect(children.filter((child) => child instanceof AssistantMessageComponent)).toHaveLength(cycles);
    expect(children.filter((child) => child instanceof StepSummaryComponent)).toHaveLength(0);
  });

  it('does not destroy steps when transcript grouping is active', async () => {
    const { driver } = await makeGroupingDriver();
    expect(driver.state.ui.mode).toBe('fullscreen');
    driver.handleUserInput('keep every step');
    driveSteps(driver, 35);

    const children = driver.state.transcriptContainer.children;
    expect(children.filter((child) => child instanceof ToolCallComponent)).toHaveLength(35);
    expect(children.filter((child) => child instanceof StepSummaryComponent)).toHaveLength(0);
  });

  it('keeps thirty-step merging in fullscreen when every grouping option is off', async () => {
    const base = makeStartupInput();
    const startup = {
      ...base,
      tuiConfig: {
        ...base.tuiConfig,
        tuiMode: 'fullscreen' as const,
        transcript: { toolCallDensity: 'ungrouped' as const, thinking: 'ungrouped' as const },
      },
    };
    const { driver, session } = await makeDriver(makeSession(), {}, startup);
    await driver.setSession(session);
    await driver.syncRuntimeState(session);
    expect(driver.state.ui.mode).toBe('fullscreen');
    driver.handleUserInput('merge old steps');
    driveSteps(driver, 35);

    const children = driver.state.transcriptContainer.children;
    expect(children.filter((child) => child instanceof ToolCallComponent))
      .toHaveLength(TRANSCRIPT_KEEP_RECENT_STEPS);
    expect(children.filter((child) => child instanceof StepSummaryComponent)).toHaveLength(1);
  });

  it('reports transcript display settings at startup only in fullscreen', async () => {
    const base = makeStartupInput();
    const fullscreen = await makeDriver(makeSession(), {}, {
      ...base,
      tuiConfig: { ...base.tuiConfig, tuiMode: 'fullscreen' as const },
    });
    expect(fullscreen.harness.track).toHaveBeenCalledWith('transcript_display_settings', {
      tool_call_density: 'compact',
      thinking: 'grouped',
      source: 'startup',
    });

    const regular = await makeDriver();
    expect(regular.harness.track)
      .not.toHaveBeenCalledWith('transcript_display_settings', expect.anything());
  });

  it('does not fold a turn within the caps', async () => {
    const { driver } = await makeDriver();
    driver.handleUserInput('small turn');
    driveSteps(driver, 3);

    const children = driver.state.transcriptContainer.children;
    expect(children.filter((child) => child instanceof AssistantMessageComponent)).toHaveLength(3);
    expect(children.filter((child) => child instanceof ToolCallComponent)).toHaveLength(3);
    expect(children.filter((child) => child instanceof StepSummaryComponent)).toHaveLength(0);
  });

  it('keeps AskUserQuestion mounted after more than thirty later tool calls', async () => {
    const { driver } = await makeDriver();
    driver.handleUserInput('keep the question');
    driver.sessionEventHandler.handleEvent(
      {
        type: 'tool.call.started',
        agentId: 'main',
        sessionId: 'ses-1',
        turnId: 1,
        toolCallId: 'call_question',
        name: 'AskUserQuestion',
        args: { questions: [{ question: 'Which option?', options: ['A', 'B'] }] },
      } as Event,
      vi.fn(),
    );
    driver.sessionEventHandler.handleEvent(
      {
        type: 'tool.result',
        agentId: 'main',
        sessionId: 'ses-1',
        turnId: 1,
        toolCallId: 'call_question',
        output: JSON.stringify({ answers: { 'Which option?': 'Option A' } }),
        isError: false,
      } as Event,
      vi.fn(),
    );

    driveSteps(driver, TRANSCRIPT_KEEP_RECENT_STEPS + 5);

    const question = driver.state.transcriptContainer.children.find(
      (child) => child instanceof ToolCallComponent && child.toolCallView.id === 'call_question',
    );
    expect(question).toBeInstanceOf(ToolCallComponent);
    const rendered = stripSgr(question!.render(120).join('\n'));
    expect(rendered).toContain('Collected your answers');
    expect(rendered).toContain('Which option?');
    expect(rendered).toContain('Option A');
  });

  it('folds a completed turn down to its conclusion tail on turn end', async () => {
    const { driver } = await makeDriver();
    driver.handleUserInput('round one');
    const cycles = 10;
    driveSteps(driver, cycles);

    let children = driver.state.transcriptContainer.children;
    expect(
      children.filter((child) => child instanceof AssistantMessageComponent),
    ).toHaveLength(cycles);

    driver.sessionEventHandler.handleEvent(
      {
        type: 'turn.ended',
        agentId: 'main',
        sessionId: 'ses-1',
        turnId: 1,
        reason: 'completed',
        continuation: 'none',
      } as Event,
      vi.fn(),
    );

    children = driver.state.transcriptContainer.children;
    const assistants = children.filter((child) => child instanceof AssistantMessageComponent);
    expect(assistants).toHaveLength(TRANSCRIPT_KEEP_RECENT_ASSISTANT_COMPLETED);

    const summaries = children.filter((child) => child instanceof StepSummaryComponent);
    expect(summaries).toHaveLength(1);
    const summaryText = stripSgr(summaries[0]!.render(120).join('\n'));
    expect(summaryText).toContain(`${cycles - TRANSCRIPT_KEEP_RECENT_ASSISTANT_COMPLETED} messages`);

    expect(children.filter((child) => child instanceof ToolCallComponent)).toHaveLength(cycles);

    const lastAssistant = assistants.at(-1)!;
    expect(stripSgr(lastAssistant.render(120).join('\n'))).toContain(`msg-${cycles - 1}`);
  });
});

describe('footer ctrl+o hint', () => {
  function emitBashResult(driver: MessageDriver, toolCallId: string, output: string): void {
    driver.sessionEventHandler.handleEvent(
      {
        type: 'tool.call.started',
        agentId: 'main',
        sessionId: 'ses-1',
        turnId: 1,
        toolCallId,
        name: 'Bash',
        args: { command: 'pnpm test' },
      } as Event,
      vi.fn(),
    );
    driver.sessionEventHandler.handleEvent(
      {
        type: 'tool.result',
        agentId: 'main',
        sessionId: 'ses-1',
        turnId: 1,
        toolCallId,
        output,
        isError: undefined,
      } as Event,
      vi.fn(),
    );
  }

  function renderFooterLine1(driver: MessageDriver): string {
    return stripSgr(driver.state.footer.render(160)[0] ?? '');
  }

  it('stays silent when every card shows its whole output', async () => {
    const { driver } = await makeDriver();
    emitBashResult(driver, 'call_bash', ['line1', 'line2', 'line3'].join('\n'));
    expect(renderFooterLine1(driver)).not.toContain('ctrl+o');
  });

  it('hides the hint while transcript grouping is active and keeps it when grouping is off', async () => {
    async function fullscreenDriver(transcript: TranscriptConfig) {
      const base = makeStartupInput();
      const { driver, session } = await makeDriver(makeSession(), {}, {
        ...base,
        tuiConfig: { ...base.tuiConfig, tuiMode: 'fullscreen' as const, transcript },
      });
      await driver.setSession(session);
      await driver.syncRuntimeState(session);
      emitBashResult(driver, 'call_bash', ['line1', 'line2', 'line3', 'line4', 'Tests 5 passed'].join('\n'));
      return driver;
    }

    const grouped = await fullscreenDriver({ toolCallDensity: 'compact', thinking: 'grouped' });
    expect(stripSgr(renderTranscript(grouped))).not.toContain('line1');
    expect(renderFooterLine1(grouped)).not.toContain('ctrl+o');
    grouped.toggleToolOutputExpansion();
    expect(stripSgr(renderTranscript(grouped))).toContain('line1');
    expect(renderFooterLine1(grouped)).not.toContain('ctrl+o');

    const ungrouped = await fullscreenDriver({ toolCallDensity: 'ungrouped', thinking: 'ungrouped' });
    expect(renderFooterLine1(ungrouped)).toContain('ctrl+o expand');
  });
});

describe('activity bar Ctrl+B hint', () => {
  function taskUpdatedEvent(
    toolCallId: string,
    command: string,
    overrides: Record<string, unknown> = {},
  ): Event & Record<string, unknown> {
    return {
      agentId: 'main',
      sessionId: 'ses-1',
      origin: 'loop',
      turnId: 1,
      toolCallId,
      type: 'tool.updated',
      taskId: 'task-slow',
      status: 'running',
      detached: false,
      fields: {
        task: {
          kind: 'process',
          description: 'run a slow command',
          command,
          pid: 1234,
          exitCode: null,
        },
      },
      ...overrides,
    } as Event & Record<string, unknown>;
  }

  async function makeHintDriver(options: {
    readonly transcript?: TranscriptConfig;
    readonly session?: ReturnType<typeof makeSession>;
  } = {}) {
    const base = makeStartupInput();
    const session = options.session ?? makeSession();
    const { driver } = await makeDriver(session, {}, {
      ...base,
      tuiConfig: {
        ...base.tuiConfig,
        tuiMode: 'fullscreen' as const,
        ...(options.transcript === undefined ? {} : { transcript: options.transcript }),
      },
    });
    await driver.setSession(session);
    await driver.syncRuntimeState(session);
    return { driver, session };
  }

  it.each([false, true])('handles run_in_background=%s without changing the card hint contract', async (runInBackground) => {
    const base = makeStartupInput();
    const startup = {
      ...base,
      tuiConfig: { ...base.tuiConfig, tuiMode: 'fullscreen' as const },
    };
    const { driver, session } = await makeDriver(makeSession(), {}, startup);
    await driver.setSession(session);
    await driver.syncRuntimeState(session);
    const activityLine = (): string => stripSgr(driver.state.activityContainer.render(200).join('\n'));

    try {
      vi.useFakeTimers();
      driver.handleUserInput('run a slow command');
      driver.sessionEventHandler.handleEvent(
        {
          type: 'tool.call.started',
          agentId: 'main',
          sessionId: 'ses-1',
          turnId: 1,
          toolCallId: 'call_slow',
          name: 'Bash',
          args: { command: 'sleep 30', run_in_background: runInBackground },
        } as Event,
        vi.fn(),
      );
      driver.sessionEventHandler.handleEvent(
        taskUpdatedEvent('call_slow', 'sleep 30'),
        vi.fn(),
      );
      vi.advanceTimersByTime(9_999);
      expect(activityLine()).not.toContain('Press Ctrl+B to run in background');

      vi.advanceTimersByTime(1);
      if (runInBackground) {
        expect(activityLine()).not.toContain('Press Ctrl+B to run in background');
      } else {
        expect(activityLine()).toContain('Working… · Press Ctrl+B to run in background');
        expect(activityLine()).not.toContain('Tip: Press Ctrl+B');
        expect(stripSgr(driver.state.footer.render(200)[0] ?? ''))
          .not.toContain('Press Ctrl+B to run in background');
      }

      driver.sessionEventHandler.handleEvent(
        {
          type: 'tool.result',
          agentId: 'main',
          sessionId: 'ses-1',
          turnId: 1,
          toolCallId: 'call_slow',
          output: 'done',
          isError: false,
        } as Event,
        vi.fn(),
      );
      expect(activityLine()).not.toContain('Press Ctrl+B to run in background');
      driver.sessionEventHandler.handleEvent(
        {
          type: 'turn.ended',
          agentId: 'main',
          sessionId: 'ses-1',
          turnId: 1,
          reason: 'completed',
          continuation: 'none',
        } as Event,
        vi.fn(),
      );
    } finally {
      vi.useRealTimers();
      driver.state.transcriptContainer.clear();
    }
  });

  it('reports a still-starting command when Ctrl+B is pressed before the foreground task runs', async () => {
    const session = makeSession({ listBackgroundTasks: vi.fn(async () => []) });
    const { driver } = await makeDriver(session);
    try {
      vi.useFakeTimers();
      driver.sessionEventHandler.handleEvent(
        {
          type: 'tool.call.started',
          agentId: 'main',
          sessionId: 'ses-1',
          origin: 'loop',
          turnId: 1,
          toolCallId: 'call_slow',
          name: 'Bash',
          args: { command: 'sleep 30' },
        } as Event,
        vi.fn(),
      );
      await (driver as unknown as KimiTUI).detachCurrentForegroundTask();
      expect(driver.state.footer.getTransientHint()).toBe('Command is still starting — try again.');
    } finally {
      vi.useRealTimers();
      driver.state.transcriptContainer.clear();
    }
  });

  it('reports no foreground task for a tool argument preview before execution starts', async () => {
    const session = makeSession({ listBackgroundTasks: vi.fn(async () => []) });
    const { driver } = await makeHintDriver({ session });
    try {
      vi.useFakeTimers();
      emitSlowBash(driver, {
        type: 'tool.call.delta',
        name: 'Bash',
        argumentsPart: JSON.stringify({ command: 'sleep 30' }),
      });
      await (driver as unknown as KimiTUI).detachCurrentForegroundTask();
      expect(driver.state.footer.getTransientHint()).toBe('No foreground task running.');
    } finally {
      vi.useRealTimers();
      driver.state.transcriptContainer.clear();
    }
  });

  it('reports a still-starting task for a foreground Agent', async () => {
    const session = makeSession({ listBackgroundTasks: vi.fn(async () => []) });
    const { driver } = await makeHintDriver({ session });
    try {
      vi.useFakeTimers();
      emitSlowBash(driver, {
        type: 'tool.call.started',
        name: 'Agent',
        args: { description: 'explore' },
      });
      await (driver as unknown as KimiTUI).detachCurrentForegroundTask();
      expect(driver.state.footer.getTransientHint()).toBe('Task is still starting — try again.');
    } finally {
      vi.useRealTimers();
      driver.state.transcriptContainer.clear();
    }
  });

  it.each([
    ['detached', { detached: true }],
    ['finished', { status: 'success' }],
  ] as const)('does not report still starting after the foreground task was %s', async (_name, overrides) => {
    const session = makeSession({ listBackgroundTasks: vi.fn(async () => []) });
    const { driver } = await makeHintDriver({ session });
    try {
      vi.useFakeTimers();
      emitSlowBash(driver, { type: 'tool.call.started', name: 'Bash', args: { command: 'sleep 30' } });
      emitSlowBash(driver, taskUpdatedEvent('call_slow', 'sleep 30'));
      emitSlowBash(driver, taskUpdatedEvent('call_slow', 'sleep 30', overrides));
      await (driver as unknown as KimiTUI).detachCurrentForegroundTask();
      expect(driver.state.footer.getTransientHint()).toBe('No foreground task running.');
    } finally {
      vi.useRealTimers();
      driver.state.transcriptContainer.clear();
    }
  });

  it('does not report success when detach returns a task that is not detached', async () => {
    const task = {
      taskId: 'task-1',
      kind: 'process',
      description: 'run a slow command',
      status: 'running',
      detached: false,
      startedAt: 1,
      endedAt: null,
      command: 'sleep 30',
      pid: 1,
      exitCode: null,
    };
    const session = makeSession({
      listBackgroundTasks: vi.fn(async () => [task]),
      detachBackgroundTask: vi.fn(async () => task),
    });
    const { driver } = await makeHintDriver({ session });
    try {
      vi.useFakeTimers();
      await (driver as unknown as KimiTUI).detachCurrentForegroundTask();
      expect(driver.state.footer.getTransientHint()).toBe('Task cannot be moved to background.');
    } finally {
      vi.useRealTimers();
      driver.state.transcriptContainer.clear();
    }
  });

  it('rechecks a task missing a handler instead of reporting it finished', async () => {
    const task = {
      taskId: 'task-1',
      kind: 'agent',
      description: 'explore',
      status: 'running',
      detached: false,
      startedAt: 1,
      endedAt: null,
      agentId: 'agent-1',
    };
    const session = makeSession({
      listBackgroundTasks: vi.fn(async () => [task]),
      detachBackgroundTask: vi.fn(async () => undefined),
    });
    const { driver } = await makeHintDriver({ session });
    try {
      vi.useFakeTimers();
      await (driver as unknown as KimiTUI).detachCurrentForegroundTask();
      expect(driver.state.footer.getTransientHint()).toBe('Task cannot be moved to background.');
    } finally {
      vi.useRealTimers();
      driver.state.transcriptContainer.clear();
    }
  });

  it('reports a recheck failure instead of reporting tasks finished', async () => {
    const task = {
      taskId: 'task-1',
      kind: 'process',
      description: 'run a slow command',
      status: 'running',
      detached: false,
      startedAt: 1,
      endedAt: null,
      command: 'sleep 30',
      pid: 1,
      exitCode: null,
    };
    const session = makeSession({
      listBackgroundTasks: vi.fn()
        .mockResolvedValueOnce([task])
        .mockRejectedValueOnce(new Error('boom')),
      detachBackgroundTask: vi.fn(async () => undefined),
    });
    const { driver } = await makeHintDriver({ session });
    try {
      vi.useFakeTimers();
      await (driver as unknown as KimiTUI).detachCurrentForegroundTask();
      expect(stripSgr(renderTranscript(driver))).toContain('Error: Failed to list tasks: boom');
      expect(driver.state.footer.getTransientHint()).toBeNull();
    } finally {
      vi.useRealTimers();
      driver.state.transcriptContainer.clear();
    }
  });

  it('reports finished when a missing task is gone on recheck', async () => {
    const task = {
      taskId: 'task-1',
      kind: 'process',
      description: 'run a slow command',
      status: 'running',
      detached: false,
      startedAt: 1,
      endedAt: null,
      command: 'sleep 30',
      pid: 1,
      exitCode: null,
    };
    const session = makeSession({
      listBackgroundTasks: vi.fn()
        .mockResolvedValueOnce([task])
        .mockResolvedValueOnce([]),
      detachBackgroundTask: vi.fn(async () => undefined),
    });
    const { driver } = await makeHintDriver({ session });
    try {
      vi.useFakeTimers();
      await (driver as unknown as KimiTUI).detachCurrentForegroundTask();
      expect(driver.state.footer.getTransientHint()).toBe('Task already finished.');
    } finally {
      vi.useRealTimers();
      driver.state.transcriptContainer.clear();
    }
  });

  it('waits for engine task fields before starting the Bash hint timer', async () => {
    const { driver } = await makeHintDriver();
    try {
      vi.useFakeTimers();
      driver.handleUserInput('run a slow command');
      emitSlowBash(driver, { type: 'tool.call.started', name: 'Bash', args: { command: 'sleep 30' } });
      emitSlowBash(driver, {
        type: 'tool.updated',
        taskId: 'task-slow',
        status: 'running',
        detached: false,
        fields: {},
      });
      emitSlowBash(driver, {
        type: 'tool.updated',
        taskId: 'task-slow',
        status: 'running',
        detached: false,
        fields: { task: { kind: 'question', questionCount: 1 } },
      });
      vi.advanceTimersByTime(15_000);
      expect(hintCounts(driver)).toEqual({ transcript: 0, activity: 0 });

      emitSlowBash(driver, taskUpdatedEvent('call_slow', 'sleep 30'));
      vi.advanceTimersByTime(9_999);
      expect(hintCounts(driver)).toEqual({ transcript: 0, activity: 0 });
      vi.advanceTimersByTime(1);
      const counts = hintCounts(driver);
      expect(counts.transcript + counts.activity).toBe(1);
    } finally {
      vi.useRealTimers();
      driver.state.transcriptContainer.clear();
    }
  });

  it.each([
    ['detached', { detached: true }],
    ['success', { status: 'success' }],
    ['failed', { status: 'failed' }],
    ['aborted', { status: 'aborted' }],
    ['stopping', { status: 'stopping' }],
  ] as const)('clears the Bash hint on %s task updates before tool.result', async (_name, overrides) => {
    const { driver } = await makeHintDriver();
    try {
      vi.useFakeTimers();
      driver.handleUserInput('run a slow command');
      emitSlowBash(driver, { type: 'tool.call.started', name: 'Bash', args: { command: 'sleep 30' } });
      emitSlowBash(driver, taskUpdatedEvent('call_slow', 'sleep 30'));
      vi.advanceTimersByTime(10_000);
      const before = hintCounts(driver);
      expect(before.transcript + before.activity).toBe(1);

      emitSlowBash(driver, taskUpdatedEvent('call_slow', 'sleep 30', overrides));
      expect(hintCounts(driver)).toEqual({ transcript: 0, activity: 0 });
      vi.advanceTimersByTime(10_000);
      expect(hintCounts(driver)).toEqual({ transcript: 0, activity: 0 });
    } finally {
      vi.useRealTimers();
      driver.state.transcriptContainer.clear();
    }
  });

  it('does not reset the 10s timer on repeated task updates', async () => {
    const { driver } = await makeHintDriver({
      transcript: { toolCallDensity: 'ungrouped', thinking: 'grouped' },
    });
    try {
      vi.useFakeTimers();
      driver.handleUserInput('run a slow command');
      emitSlowBash(driver, { type: 'tool.call.started', name: 'Bash', args: { command: 'sleep 30' } });
      emitSlowBash(driver, taskUpdatedEvent('call_slow', 'sleep 30'));
      vi.advanceTimersByTime(5_000);
      emitSlowBash(driver, taskUpdatedEvent('call_slow', 'sleep 30', {
        output: { offset: 0, text: 'out-1\n' },
      }));
      vi.advanceTimersByTime(4_999);
      expect(hintCounts(driver)).toEqual({ transcript: 0, activity: 0 });
      vi.advanceTimersByTime(1);
      expect(hintCounts(driver)).toEqual({ transcript: 1, activity: 0 });
    } finally {
      vi.useRealTimers();
      driver.state.transcriptContainer.clear();
    }
  });

  it('applies a foreground task start that arrived before the Bash card', async () => {
    const { driver } = await makeHintDriver({
      transcript: { toolCallDensity: 'ungrouped', thinking: 'grouped' },
    });
    try {
      vi.useFakeTimers();
      driver.handleUserInput('run a slow command');
      emitSlowBash(driver, taskUpdatedEvent('call_slow', 'sleep 30'));
      vi.advanceTimersByTime(5_000);
      emitSlowBash(driver, { type: 'tool.call.started', name: 'Bash', args: { command: 'sleep 30' } });
      vi.advanceTimersByTime(4_999);
      expect(hintCounts(driver)).toEqual({ transcript: 0, activity: 0 });
      vi.advanceTimersByTime(1);
      expect(hintCounts(driver)).toEqual({ transcript: 1, activity: 0 });
    } finally {
      vi.useRealTimers();
      driver.state.transcriptContainer.clear();
    }
  });

  it('shows the Agent hint immediately after the engine reports the foreground agent task', async () => {
    const { driver } = await makeHintDriver({
      transcript: { toolCallDensity: 'ungrouped', thinking: 'grouped' },
    });
    try {
      vi.useFakeTimers();
      driver.handleUserInput('run an agent');
      emitSlowBash(driver, {
        type: 'tool.call.started',
        name: 'Agent',
        args: { description: 'explore' },
      });
      for (const fixtureEvent of subagentEvents('subagent.spawned', { parentToolCallId: 'call_slow', subagentId: 'agent-1', subagentName: 'explore', description: 'explore', runInBackground: false } as SubagentFixturePayload, { sessionId: 'ses-1', registry: registryFor(driver) })) {
        emitSlowBash(driver, fixtureEvent as unknown as Record<string, unknown>);
      }
      expect(hintCounts(driver)).toEqual({ transcript: 0, activity: 0 });

      emitSlowBash(driver, taskUpdatedEvent('call_slow', '', {
        fields: {
          task: {
            kind: 'agent',
            description: 'explore',
            agentId: 'agent-1',
            subagentType: 'explore',
            parentToolCallId: 'call_slow',
          },
        },
      }));
      expect(hintCounts(driver).transcript).toBe(1);

      emitSlowBash(driver, taskUpdatedEvent('call_slow', '', { detached: true }));
      expect(hintCounts(driver)).toEqual({ transcript: 0, activity: 0 });
    } finally {
      vi.useRealTimers();
      driver.state.transcriptContainer.clear();
    }
  });

  it('clears the hint when the tool UI resets without tool.result', async () => {
    const { driver } = await makeHintDriver({
      transcript: { toolCallDensity: 'ungrouped', thinking: 'grouped' },
    });
    try {
      vi.useFakeTimers();
      driver.handleUserInput('run a slow command');
      emitSlowBash(driver, { type: 'tool.call.started', name: 'Bash', args: { command: 'sleep 30' } });
      emitSlowBash(driver, taskUpdatedEvent('call_slow', 'sleep 30'));
      vi.advanceTimersByTime(10_000);
      expect(hintCounts(driver)).toEqual({ transcript: 1, activity: 0 });

      emitSlowBash(driver, {
        type: 'turn.ended',
        agentId: 'main',
        sessionId: 'ses-1',
        turnId: 1,
        reason: 'cancelled',
        continuation: 'none',
      });
      expect(hintCounts(driver)).toEqual({ transcript: 0, activity: 0 });
    } finally {
      vi.useRealTimers();
      driver.state.transcriptContainer.clear();
    }
  });

  it.each([
    [
      'step retry',
      {
        type: 'turn.step.retrying',
        agentId: 'main',
        sessionId: 'ses-1',
        turnId: 1,
        step: 1,
        failedAttempt: 1,
        nextAttempt: 2,
        maxAttempts: 6,
        delayMs: 30_000,
        errorName: 'RateLimitError',
        errorMessage: 'too many requests',
        statusCode: 429,
      } as Event,
      'Retrying (2/6) · RateLimitError',
    ],
    [
      'compaction',
      { type: 'compaction.started', agentId: 'main', sessionId: 'ses-1', trigger: 'auto' } as Event,
      'Compacting…',
    ],
  ])('keeps the %s label beside the hint', async (_mode, event, label) => {
    const base = makeStartupInput();
    const startup = {
      ...base,
      tuiConfig: { ...base.tuiConfig, tuiMode: 'fullscreen' as const },
    };
    const { driver, session } = await makeDriver(makeSession(), {}, startup);
    await driver.setSession(session);
    await driver.syncRuntimeState(session);
    const activityLine = (): string => stripSgr(driver.state.activityContainer.render(200).join('\n'));

    try {
      vi.useFakeTimers();
      driver.handleUserInput('run a slow command');
      driver.sessionEventHandler.handleEvent(
        {
          type: 'tool.call.started',
          agentId: 'main',
          sessionId: 'ses-1',
          turnId: 1,
          toolCallId: 'call_slow',
          name: 'Bash',
          args: { command: 'sleep 30' },
        } as Event,
        vi.fn(),
      );
      driver.sessionEventHandler.handleEvent(
        taskUpdatedEvent('call_slow', 'sleep 30'),
        vi.fn(),
      );
      driver.sessionEventHandler.handleEvent(event, vi.fn());
      vi.advanceTimersByTime(9_999);
      expect(activityLine()).toContain(label);
      expect(activityLine()).not.toContain('Press Ctrl+B to run in background');

      vi.advanceTimersByTime(1);
      const hinted = activityLine();
      expect(hinted).toContain(label);
      expect(hinted).toContain('Press Ctrl+B to run in background');
      expect(hinted).not.toContain('Working…');
    } finally {
      vi.useRealTimers();
      driver.state.transcriptContainer.clear();
    }
  });
  it('keeps the random tip when every grouping option is off', async () => {
    const base = makeStartupInput();
    const startup = {
      ...base,
      tuiConfig: {
        ...base.tuiConfig,
        tuiMode: 'fullscreen' as const,
        transcript: { toolCallDensity: 'ungrouped' as const, thinking: 'ungrouped' as const },
      },
    };
    const session = makeSession();
    const { driver } = await makeDriver(session, {}, startup);
    await driver.setSession(session);
    await driver.syncRuntimeState(session);
    const activityLine = (): string => stripSgr(driver.state.activityContainer.render(200).join('\n'));

    try {
      vi.useFakeTimers();
      driver.handleUserInput('run a slow command');
      driver.sessionEventHandler.handleEvent(
        {
          type: 'tool.call.started',
          agentId: 'main',
          sessionId: 'ses-1',
          turnId: 1,
          toolCallId: 'call_without_grouping',
          name: 'Bash',
          args: { command: 'sleep 30' },
        } as Event,
        vi.fn(),
      );
      driver.sessionEventHandler.handleEvent(
        taskUpdatedEvent('call_without_grouping', 'sleep 30'),
        vi.fn(),
      );
      vi.advanceTimersByTime(9_999);
      const randomTip = activityLine().split(' · Tip: ').at(-1);
      expect(randomTip).toBeTruthy();

      vi.advanceTimersByTime(1);
      expect(activityLine()).toContain(` · Tip: ${randomTip ?? ''}`);
      expect(activityLine()).not.toContain('Press Ctrl+B to run in background');

      driver.sessionEventHandler.handleEvent(
        {
          type: 'tool.result',
          agentId: 'main',
          sessionId: 'ses-1',
          turnId: 1,
          toolCallId: 'call_without_grouping',
          output: 'done',
          isError: false,
        } as Event,
        vi.fn(),
      );
      driver.sessionEventHandler.handleEvent(
        {
          type: 'turn.ended',
          agentId: 'main',
          sessionId: 'ses-1',
          turnId: 1,
          reason: 'completed',
          continuation: 'none',
        } as Event,
        vi.fn(),
      );
    } finally {
      vi.useRealTimers();
      driver.state.transcriptContainer.clear();
    }
  });

  const COMPACT_GROUPED: TranscriptConfig = { toolCallDensity: 'compact', thinking: 'grouped' };

  function hintCounts(driver: MessageDriver): { readonly transcript: number; readonly activity: number } {
    const hint = 'Press Ctrl+B to run in background';
    return {
      transcript: countOccurrences(stripSgr(renderTranscript(driver)), hint),
      activity: countOccurrences(stripSgr(driver.state.activityContainer.render(200).join('\n')), hint),
    };
  }

  function emitSlowBash(driver: MessageDriver, event: Record<string, unknown>): void {
    driver.sessionEventHandler.handleEvent(
      { agentId: 'main', sessionId: 'ses-1', turnId: 1, toolCallId: 'call_slow', ...event } as Event,
      vi.fn(),
    );
  }

  async function withTenSecondBash(
    transcript: TranscriptConfig,
    command: string,
    check: (driver: MessageDriver) => Promise<void> | void,
  ): Promise<void> {
    vi.stubEnv('KIMI_CODE_HOME', await makeTempHome());
    const base = makeStartupInput();
    const { driver, session } = await makeDriver(makeSession(), {}, {
      ...base,
      tuiConfig: { ...base.tuiConfig, tuiMode: 'fullscreen' as const, transcript },
    });
    await driver.setSession(session);
    await driver.syncRuntimeState(session);
    try {
      vi.useFakeTimers();
      driver.handleUserInput('run a slow command');
      for (const event of [
        { type: 'tool.call.started', name: 'Bash', args: { command } },
        {
          type: 'tool.updated',
          taskId: 'task-slow',
          status: 'running',
          detached: false,
          fields: {
            task: {
              kind: 'process',
              description: 'run a slow command',
              command,
              pid: 1234,
              exitCode: null,
            },
          },
          output: { offset: 0, text: 'out-1\nout-2\nout-3\n' },
        },
      ]) emitSlowBash(driver, event);
      vi.advanceTimersByTime(9_999);
      expect(hintCounts(driver)).toEqual({ transcript: 0, activity: 0 });
      vi.advanceTimersByTime(1);
      await check(driver);
    } finally {
      vi.useRealTimers();
      driver.state.transcriptContainer.clear();
    }
  }

  it('shows the hint once, in the card, when only thinking folds', async () => {
    await withTenSecondBash({ toolCallDensity: 'ungrouped', thinking: 'grouped' }, 'sleep 30', (driver) => {
      expect(hintCounts(driver)).toEqual({ transcript: 1, activity: 0 });
    });
  });

  it.each([
    ['npm install', false, { transcript: 1, activity: 0 }],
    ['ls -la', true, { transcript: 1, activity: 0 }],
  ] as const)('shows the hint for `%s` once in its card when only read-only tools fold', async (command, readonly, counts) => {
    expect(isReadonlyBash(command)).toBe(readonly);
    await withTenSecondBash({ toolCallDensity: 'detailed', thinking: 'grouped' }, command, (driver) => {
      expect(hintCounts(driver)).toEqual(counts);
    });
  });

  it.each([
    ['ctrl+o', (driver: MessageDriver) => {
      driver.toggleToolOutputExpansion();
    }],
    ['a click on the group', (driver: MessageDriver) => {
      clickTranscriptLine(driver, 'sleep 30');
    }],
  ])('keeps the hint only on the activity line after %s opens the group', async (_name, open) => {
    await withTenSecondBash(COMPACT_GROUPED, 'sleep 30', (driver) => {
      expect(hintCounts(driver)).toEqual({ transcript: 0, activity: 1 });
      expect(stripSgr(renderTranscript(driver))).not.toContain('out-1');

      open(driver);
      expect(stripSgr(renderTranscript(driver))).toContain('out-1');
      expect(hintCounts(driver)).toEqual({ transcript: 0, activity: 1 });
    });
  });

  it.each([
    ['a click', (driver: MessageDriver) => {
      clickTranscriptLine(driver, 'out-1');
    }],
    ['ctrl+o twice', (driver: MessageDriver) => {
      driver.toggleToolOutputExpansion();
      driver.toggleToolOutputExpansion();
    }],
  ])('moves the hint from an opened card to the activity line when %s folds the card', async (_name, close) => {
    await withTenSecondBash({ toolCallDensity: 'ungrouped', thinking: 'grouped' }, 'sleep 30', async (driver) => {
      expect(stripSgr(renderTranscript(driver))).not.toContain('out-1');
      clickTranscriptLine(driver, 'out-3');
      await applyTranscriptConfigChoice(driver as unknown as SlashCommandHost, COMPACT_GROUPED);
      expect(stripSgr(renderTranscript(driver))).toContain('out-1');
      expect(hintCounts(driver)).toEqual({ transcript: 1, activity: 0 });

      close(driver);
      expect(stripSgr(renderTranscript(driver))).not.toContain('out-1');
      expect(hintCounts(driver)).toEqual({ transcript: 0, activity: 1 });
    });
  });

  it.each([
    ['thinking still folds', { toolCallDensity: 'ungrouped', thinking: 'grouped' }],
    ['nothing folds', { toolCallDensity: 'ungrouped', thinking: 'ungrouped' }],
  ] as const)('moves the hint when /settings stops tool folding while %s, and back', async (_name, unfolded) => {
    await withTenSecondBash(COMPACT_GROUPED, 'sleep 30', async (driver) => {
      const host = driver as unknown as SlashCommandHost;
      expect(hintCounts(driver)).toEqual({ transcript: 0, activity: 1 });

      await applyTranscriptConfigChoice(host, unfolded);
      expect(hintCounts(driver)).toEqual({ transcript: 1, activity: 0 });

      await applyTranscriptConfigChoice(host, COMPACT_GROUPED);
      expect(hintCounts(driver)).toEqual({ transcript: 0, activity: 1 });
    });
  });

  it.each([
    ['only read-only tools fold', { toolCallDensity: 'detailed', thinking: 'grouped' }, { transcript: 1, activity: 0 }],
    ['every tool folds', COMPACT_GROUPED, { transcript: 0, activity: 1 }],
  ] as const)('shows one hint after an argument preview becomes a running `npm install` while %s', async (_name, transcript, counts) => {
    vi.stubEnv('KIMI_CODE_HOME', await makeTempHome());
    const base = makeStartupInput();
    const { driver, session } = await makeDriver(makeSession(), {}, {
      ...base,
      tuiConfig: { ...base.tuiConfig, tuiMode: 'fullscreen' as const, transcript },
    });
    await driver.setSession(session);
    await driver.syncRuntimeState(session);
    try {
      vi.useFakeTimers();
      driver.handleUserInput('run a slow command');
      emitSlowBash(driver, {
        type: 'tool.call.delta',
        name: 'Bash',
        argumentsPart: JSON.stringify({ command: 'npm install' }),
      });
      vi.advanceTimersByTime(15_000);
      expect(hintCounts(driver)).toEqual({ transcript: 0, activity: 0 });

      emitSlowBash(driver, { type: 'tool.call.started', name: 'Bash', args: { command: 'npm install' } });
      vi.advanceTimersByTime(15_000);
      expect(hintCounts(driver)).toEqual({ transcript: 0, activity: 0 });

      emitSlowBash(driver, {
        type: 'tool.updated',
        taskId: 'task-slow',
        status: 'running',
        detached: false,
        fields: {
          task: {
            kind: 'process',
            description: 'run a slow command',
            command: 'npm install',
            pid: 1234,
            exitCode: null,
          },
        },
      });
      vi.advanceTimersByTime(9_999);
      expect(hintCounts(driver)).toEqual({ transcript: 0, activity: 0 });
      vi.advanceTimersByTime(1);
      expect(hintCounts(driver)).toEqual(counts);
    } finally {
      vi.useRealTimers();
      driver.state.transcriptContainer.clear();
    }
  });

  it('keeps ctrl+o expansion to the last three turns when a session replays', async () => {
    const turns = [1, 2, 3, 4, 5];
    const replay = turns.flatMap((turn) => [
      { role: 'user', content: [{ type: 'text', text: `question ${turn}` }], toolCalls: [], origin: { kind: 'user' } },
      {
        role: 'assistant',
        content: [],
        toolCalls: [{ type: 'function', id: `call_${turn}`, name: 'Bash', arguments: JSON.stringify({ command: `echo ${turn}` }) }],
      },
      { role: 'tool', toolCallId: `call_${turn}`, content: [{ type: 'text', text: `output of turn ${turn}` }], toolCalls: [] },
      { role: 'assistant', content: [{ type: 'text', text: `answer ${turn}` }], toolCalls: [] },
    ]).map((message, index) => ({ type: 'message', time: index + 1, message }));
    const session = makeSession();
    (session.getResumeState as ReturnType<typeof vi.fn>).mockReturnValue({
      sessionMetadata: {},
      agents: {
        main: {
          config: { modelCapabilities: { max_context_tokens: 100 }, modelAlias: 'k2' },
          plan: null,
          permission: { mode: 'manual' },
          swarmMode: false,
          context: { history: [], tokenCount: 0 },
          background: [],
          toolStore: {},
          replay,
        },
      },
    });
    const base = makeStartupInput();
    const { driver } = await makeDriver(session, {}, {
      ...base,
      tuiConfig: { ...base.tuiConfig, tuiMode: 'fullscreen' as const, transcript: COMPACT_GROUPED },
    });
    try {
      driver.toggleToolOutputExpansion();
      await driver.switchToSession(session as unknown as Session, 'Resumed session.');

      const transcript = stripSgr(renderTranscript(driver));
      expect(turns.map((turn) => transcript.includes(`$ echo ${turn}`))).toEqual([true, true, true, true, true]);
      expect(turns.map((turn) => transcript.includes(`output of turn ${turn}`)))
        .toEqual([false, false, true, true, true]);
    } finally {
      driver.state.transcriptContainer.clear();
    }
  });
});

describe('activity bar', () => {
  const MOON_PHASE = /[🌑🌒🌓🌔🌕🌖🌗🌘]/u;

  async function makeActivityDriver(tuiMode: 'fullscreen' | 'regular', session = makeSession()) {
    const base = makeStartupInput();
    const { driver } = await makeDriver(session, {}, {
      ...base,
      tuiConfig: { ...base.tuiConfig, tuiMode },
    });
    await driver.setSession(session);
    await driver.syncRuntimeState(session);
    const emit = (event: Record<string, unknown>): void => {
      driver.sessionEventHandler.handleEvent(
        { agentId: 'main', sessionId: 'ses-1', turnId: 1, ...event } as Event,
        vi.fn(),
      );
    };
    const activityRows = (): string[] =>
      driver.state.activityContainer.render(200).map((line) => stripSgr(line).trim());
    return { driver, emit, activityRows, activity: () => activityRows().join('\n') };
  }

  async function withFixedClock(run: () => Promise<void>): Promise<void> {
    vi.stubEnv('TZ', 'UTC');
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-01-01T04:31:32Z'));
    try {
      await run();
    } finally {
      vi.useRealTimers();
      vi.unstubAllEnvs();
    }
  }

  it('counts the turn while the model writes, keeps the moon otherwise, and sums up the finished turn', async () => {
    await withFixedClock(async () => {
      const { driver, emit, activity, activityRows } = await makeActivityDriver('fullscreen');
      expect(activityRows()).toEqual(['']);

      driver.handleUserInput('hello');
      emit({ type: 'turn.started', origin: { kind: 'user' } });
      vi.advanceTimersByTime(4_000);
      expect(activity()).toMatch(MOON_PHASE);
      expect(activity()).not.toContain('Working');

      emit({ type: 'thinking.delta', delta: 'Plan the change.' });
      expect(activity()).toContain('Working for 4s');
      vi.advanceTimersByTime(8_000);
      expect(activity()).toContain('Working for 12s');

      emit({ type: 'tool.call.delta', toolCallId: 'call_read', name: 'Read', argumentsPart: '{"path":"a.ts"}' });
      expect(activity()).toMatch(MOON_PHASE);
      expect(activity()).not.toContain('Working');
      emit({ type: 'tool.call.started', toolCallId: 'call_read', name: 'Read', args: { path: 'a.ts' } });
      vi.advanceTimersByTime(6_000);
      expect(activity()).toMatch(MOON_PHASE);
      expect(activity()).not.toContain('Working');
      emit({ type: 'tool.result', toolCallId: 'call_read', output: 'content' });
      vi.advanceTimersByTime(2_000);
      expect(activity()).toMatch(MOON_PHASE);
      expect(activity()).not.toContain('Working');

      emit({ type: 'assistant.delta', delta: 'Done.' });
      expect(activity()).toContain('Working for 20s');
      vi.advanceTimersByTime(8_000);
      expect(activity()).toContain('Working for 28s');

      emit({ type: 'turn.ended', reason: 'completed', continuation: 'none', durationMs: 27_000 });
      expect(activityRows()).toEqual(['', 'Worked for 28s · done 4:32 AM']);
    });
  });

  it.each(['cancelled', 'failed', 'blocked'] as const)(
    'sums up no turn that ended %s, keeping the one blank row',
    async (reason) => {
      await withFixedClock(async () => {
        const { driver, emit, activityRows } = await makeActivityDriver('fullscreen');
        driver.handleUserInput('hello');
        emit({ type: 'turn.started', origin: { kind: 'user' } });
        emit({ type: 'assistant.delta', delta: 'Partly' });
        vi.advanceTimersByTime(5_000);

        emit({ type: 'turn.ended', reason, continuation: 'none' });

        expect(activityRows()).toEqual(['']);
      });
    },
  );

  it('sums up no turn whose prompt failed to send', async () => {
    const session = makeSession({
      prompt: vi.fn(async () => {
        throw new Error('session closed');
      }),
    });
    const { driver, activityRows } = await makeActivityDriver('fullscreen', session);

    driver.handleUserInput('hello');

    await vi.waitFor(() => {
      expect(driver.state.appState.streamingPhase).toBe('idle');
    });
    expect(activityRows()).toEqual(['']);
  });

  it('sums up a finished /init after its main-agent turn ends', async () => {
    const session = makeSession({ init: vi.fn(async () => {}) });
    const { driver, emit, activityRows } = await makeActivityDriver('fullscreen', session);

    driver.handleUserInput('/init');

    await vi.waitFor(() => {
      expect(session.init).toHaveBeenCalledTimes(1);
    });
    expect(driver.state.appState.streamingPhase).toBe('waiting');
    emit({ type: 'turn.started', origin: { kind: 'user' } });
    emit({ type: 'turn.ended', reason: 'completed', continuation: 'none' });
    await vi.waitFor(() => {
      expect(driver.state.appState.streamingPhase).toBe('idle');
    });
    expect(activityRows()[1]).toMatch(/^Worked for \d+s · done \d{1,2}:\d{2} [AP]M$/);
  });

  it('counts the turn and sums it up in regular mode too', async () => {
    await withFixedClock(async () => {
      const { driver, emit, activity, activityRows } = await makeActivityDriver('regular');
      expect(activityRows()).toEqual(['']);

      driver.handleUserInput('hello');
      emit({ type: 'turn.started', origin: { kind: 'user' } });
      vi.advanceTimersByTime(4_000);
      emit({ type: 'thinking.delta', delta: 'Plan the change.' });
      expect(activity()).toContain('Working for 4s');
      vi.advanceTimersByTime(8_000);
      expect(activity()).toContain('Working for 12s');
      emit({ type: 'assistant.delta', delta: 'Done.' });
      vi.advanceTimersByTime(3_000);
      expect(activity()).toContain('Working for 15s');

      emit({ type: 'turn.ended', reason: 'completed', continuation: 'none' });
      expect(activityRows()).toEqual(['', 'Worked for 15s · done 4:31 AM']);
    });
  });

  it('keeps the working row as tall as the finished-turn summary', async () => {
    await withFixedClock(async () => {
      const { driver, emit, activityRows } = await makeActivityDriver('fullscreen');
      driver.handleUserInput('hello');
      emit({ type: 'turn.started', origin: { kind: 'user' } });
      emit({ type: 'thinking.delta', delta: 'Plan the change.' });
      const working = activityRows().length;
      emit({ type: 'turn.ended', reason: 'completed', continuation: 'none' });
      expect(activityRows()).toHaveLength(working);
    });
  });

  it.each(['clear', 'switch'] as const)('drops the finished turn summary when the transcript is reset (%s)', async (action) => {
    await withFixedClock(async () => {
      const nextSession = makeSession({ id: 'ses-next' });
      const { driver, emit, activityRows } = await makeActivityDriver('fullscreen');
      driver.handleUserInput('hello');
      emit({ type: 'turn.started', origin: { kind: 'user' } });
      vi.advanceTimersByTime(3_000);
      emit({ type: 'turn.ended', reason: 'completed', continuation: 'none' });
      expect(activityRows()).toEqual(['', 'Worked for 3s · done 4:31 AM']);

      checkUserErrors(driver);
      if (action === 'clear') driver.handleUserInput('/clear');
      else await (
        driver as unknown as { switchToSession(s: unknown, status: string): Promise<void> }
      ).switchToSession(nextSession, 'Resumed session');
      await vi.waitFor(() => {
        expect(driver.streamingUI.timeline.turn()).toBeUndefined();
      });
      expect(activityRows()).toEqual(['']);
    });
  });

  it.each(['fullscreen', 'regular'] as const)(
    'shows the finished turn summary again after /sessions closes, even if the session was named while it was open (%s)',
    async (tuiMode) => {
      await withFixedClock(async () => {
        const { driver, emit, activityRows } = await makeActivityDriver(tuiMode);
        driver.handleUserInput('hello');
        emit({ type: 'turn.started', origin: { kind: 'user' } });
        vi.advanceTimersByTime(3_000);
        emit({ type: 'turn.ended', reason: 'completed', continuation: 'none' });
        expect(activityRows()).toEqual(['', 'Worked for 3s · done 4:31 AM']);

        await (driver as unknown as { showSessionPicker(): Promise<void> }).showSessionPicker();
        emit({ type: 'session.meta.updated', title: 'Parser walkthrough' });
        const { sessionPickerComponent: picker } = driver as unknown as {
          sessionPickerComponent: { handleInput(data: string): void };
        };
        picker.handleInput('\u001B');

        expect(driver.state.activeDialog).toBeNull();
        expect(activityRows()).toEqual(['', 'Worked for 3s · done 4:31 AM']);
      });
    },
  );
});

async function measureContext(session: ReturnType<typeof makeSession>, contextTokens: number): Promise<void> {
  const status = await session.getStatus();
  session.getStatus.mockResolvedValue({ ...status, contextTokens });
}

describe('KimiTUI session rating survey', () => {
  beforeEach(() => {
    vi.stubEnv('KIMI_DISABLE_TELEMETRY', undefined);
  });

  it.each(['startup', 'switch', 'reload'] as const)(
    'reports cumulative user turns after a %s mount',
    async (mount) => {
      vi.stubEnv('KIMI_CODE_HOME', await makeTempHome());
      vi.spyOn(Math, 'random').mockReturnValue(0);
      try {
        const session = makeSession();
        const resumeState = session.getResumeState();
        resumeState.agents.main.userTurnCount = 40;
        session.getResumeState.mockReturnValue(resumeState);
        const startup = makeStartupInput();
        startup.cliOptions.session = 'ses-1';
        const { driver, harness } = await makeDriver(
          session,
          { listSessions: vi.fn(async () => [{ id: 'ses-1', workDir: '/tmp/proj-a' }]) },
          mount === 'startup' ? startup : undefined,
        );
        checkUserErrors(driver);
        if (mount === 'switch') {
          emitTurn(driver, 1);
          await driver.switchToSession(session as unknown as Session, 'Resumed session.');
        } else if (mount === 'reload') {
          emitTurn(driver, 1);
          await driver.reloadCurrentSessionView(session as unknown as Session, 'Reloaded session.');
        }
        vi.useFakeTimers();
        harness.trackWithContext.mockClear();
        await measureContext(session, 205_000);
        emitTurn(driver, 41, () => {
          driver.sessionEventHandler.handleEvent(
            { type: 'agent.status.updated', agentId: 'main', contextTokens: 205_000 } as Event,
            () => {},
          );
        });
        await vi.advanceTimersByTimeAsync(2_000);

        expect(harness.trackWithContext).toHaveBeenCalledWith(
          'long_context_survey',
          expect.objectContaining({ event_type: 'appeared', user_turn_count: 41 }),
          { sessionId: 'ses-1' },
        );
      } finally {
        vi.useRealTimers();
        vi.restoreAllMocks();
      }
    },
  );

  it.each(['lazy', 'new-command'] as const)(
    'starts from zero when a new session is created through %s',
    async (creation) => {
      vi.stubEnv('KIMI_CODE_HOME', await makeTempHome());
      vi.spyOn(Math, 'random').mockReturnValue(0);
      try {
        const session = makeSession({ getResumeState: vi.fn(() => undefined) });
        const startup = makeStartupInput();
        startup.cliOptions.model = 'k2';
        const { driver, harness } = await makeDriver(session, {}, startup);
        if (creation === 'lazy') {
          driver.handleUserInput('first question');
          await vi.waitFor(() => {
            expect(session.prompt).toHaveBeenCalled();
          });
        } else {
          await driver.createNewSession();
        }
        vi.useFakeTimers();
        harness.trackWithContext.mockClear();
        await measureContext(session, 205_000);
        emitTurn(driver, 1, () => {
          driver.sessionEventHandler.handleEvent(
            { type: 'agent.status.updated', agentId: 'main', contextTokens: 205_000 } as Event,
            () => {},
          );
        });
        await vi.advanceTimersByTimeAsync(2_000);

        expect(harness.trackWithContext).toHaveBeenCalledWith(
          'long_context_survey',
          expect.objectContaining({ event_type: 'appeared', user_turn_count: 1 }),
          { sessionId: 'ses-1' },
        );
      } finally {
        vi.useRealTimers();
        vi.restoreAllMocks();
      }
    },
  );

  it('runs the end-to-end rating flow after five user turns', async () => {
    vi.useFakeTimers();
    const homeDir = await makeTempHome();
    vi.stubEnv('KIMI_CODE_HOME', homeDir);
    vi.spyOn(Math, 'random').mockReturnValue(0);
    try {
      const { driver, harness, session } = await makeDriver();
      vi.useRealTimers();
      await new Promise((resolve) => {
        setImmediate(resolve);
      });
      vi.useFakeTimers();
      harness.track.mockClear();

      for (let turn = 1; turn <= 4; turn++) emitTurn(driver, turn);
      vi.advanceTimersByTime(600_000);
      await vi.advanceTimersByTimeAsync(2_000);
      expect(driver.state.surveyContainer.children).toHaveLength(0);

      await measureContext(session, 4321);
      emitTurn(driver, 5, () => {
        driver.sessionEventHandler.handleEvent(
          {
            type: 'tool.call.started',
            agentId: 'main',
            sessionId: 'ses-1',
            turnId: 5,
            toolCallId: 'call_1',
            name: 'Read',
            args: { path: 'a.ts' },
          } as Event,
          () => {},
        );
        driver.sessionEventHandler.handleEvent(
          {
            type: 'agent.status.updated',
            agentId: 'main',
            sessionId: 'ses-1',
            contextTokens: 4321,
            usage: {
              total: { inputOther: 100, output: 20, inputCacheRead: 30, inputCacheCreation: 10 },
            },
          } as Event,
          () => {},
        );
      });
      await vi.advanceTimersByTimeAsync(2_000);
      const docked = stripSgr(driver.state.surveyContainer.render(120).join('\n'));
      expect(docked).toContain('How is Kimi doing this session? (optional)');
      expect(docked).toContain('1: Bad  2: Fine  3: Good  0: Dismiss');
      expect(harness.trackWithContext).toHaveBeenCalledTimes(1);
      expect(harness.trackWithContext).toHaveBeenCalledWith(
        'feedback_survey',
        {
          event_type: 'appeared',
          appearance_id: expect.any(String),
          appearance_index: 1,
          response: undefined,
          current_model: 'k2',
          user_turn_count: 5,
          cumulative_tokens: 160,
          virtual_context_tokens: 4321,
          tool_call_count: 1,
          compaction_count: 0,
          permission_mode: 'manual',
          thinking_effort: 'high',
          subagent_count: 0,
          swarm_run_count: 0,
          config_probability: 0.005,
          config_on_for_models: '*',
          config_min_time_before_feedback_ms: 600_000,
          config_min_user_turns_before_feedback: 5,
          config_min_time_between_feedback_ms: 3_600_000,
          config_min_user_turns_between_feedback: 10,
          config_min_time_between_global_feedback_ms: 100_000_000,
          config_long_context_survey_threshold: 200_000,
          config_long_context_probability: 0.2,
          config_long_context_trigger_mode: 'virtual_context',
        },
        { sessionId: 'ses-1' },
      );
      const appearanceId = (
        harness.trackWithContext.mock.calls[0]![1] as { appearance_id: string }
      ).appearance_id;

      driver.state.editor.handleInput('1');
      vi.advanceTimersByTime(400);
      expect(harness.trackWithContext).toHaveBeenCalledTimes(1);

      vi.advanceTimersByTime(600);
      driver.state.editor.setText('');
      driver.state.editor.handleInput('1');
      vi.advanceTimersByTime(400);
      expect(driver.state.editor.getText()).toBe('');
      expect(stripSgr(driver.state.surveyContainer.render(120).join('\n'))).toContain(
        'Feedback: Bad · [escape: undo]',
      );
      expect(harness.trackWithContext).toHaveBeenCalledTimes(1);

      driver.state.editor.handleInput('\u001B');
      vi.advanceTimersByTime(3_000);
      expect(harness.trackWithContext).toHaveBeenCalledTimes(1);
      expect(stripSgr(driver.state.surveyContainer.render(120).join('\n'))).toContain(
        'How is Kimi doing this session? (optional)',
      );

      driver.state.editor.setText('');
      driver.state.editor.handleInput('3');
      vi.advanceTimersByTime(400);
      vi.advanceTimersByTime(3_000);
      const responded = harness.trackWithContext.mock.calls
        .filter(
          (call) =>
            call[0] === 'feedback_survey' &&
            (call[1] as { event_type?: string }).event_type === 'responded',
        )
        .map((call) => call[1] as { response?: string; appearance_id: string });
      expect(responded.map((call) => call.response)).toEqual(['good']);
      expect(responded.map((call) => call.appearance_id)).toEqual([appearanceId]);

      expect(stripSgr(driver.state.surveyContainer.render(120).join('\n'))).toContain(
        'Thanks for your feedback!',
      );
      vi.advanceTimersByTime(5_000);
      expect(driver.state.surveyContainer.children).toHaveLength(0);

      vi.useRealTimers();
      const stateFile = join(homeDir, 'feedback-survey-state.json');
      await vi.waitFor(() => {
        expect(existsSync(stateFile)).toBe(true);
      });
      const persisted = JSON.parse(await readFile(stateFile, 'utf-8')) as {
        version: number;
        last_shown_time: number;
      };
      expect(persisted.version).toBe(1);
      expect(typeof persisted.last_shown_time).toBe('number');
    } finally {
      vi.useRealTimers();
      vi.restoreAllMocks();
    }
  });

  it('shows the long-context survey once the context window crosses the threshold', async () => {
    vi.useFakeTimers();
    const homeDir = await makeTempHome();
    vi.stubEnv('KIMI_CODE_HOME', homeDir);
    vi.spyOn(Math, 'random').mockReturnValue(0);
    try {
      const { driver, harness, session } = await makeDriver();
      vi.useRealTimers();
      await new Promise((resolve) => {
        setImmediate(resolve);
      });
      vi.useFakeTimers();
      harness.track.mockClear();

      await measureContext(session, 205_000);
      emitTurn(driver, 1, () => {
        driver.sessionEventHandler.handleEvent(
          {
            type: 'agent.status.updated',
            agentId: 'main',
            sessionId: 'ses-1',
            contextTokens: 205_000,
            usage: {
              total: {
                inputOther: 1_000,
                output: 500,
                inputCacheRead: 0,
                inputCacheCreation: 0,
              },
            },
          } as Event,
          () => {},
        );
      });
      await vi.advanceTimersByTimeAsync(2_000);

      expect(stripSgr(driver.state.surveyContainer.render(120).join('\n'))).toContain(
        'How is Kimi doing this session? (optional)',
      );
      expect(harness.trackWithContext).toHaveBeenCalledTimes(1);
      expect(harness.trackWithContext).toHaveBeenCalledWith(
        'long_context_survey',
        expect.objectContaining({
          event_type: 'appeared',
          appearance_index: 1,
          user_turn_count: 1,
          cumulative_tokens: 1500,
          virtual_context_tokens: 205_000,
          config_long_context_survey_threshold: 200_000,
          config_long_context_probability: 0.2,
          config_long_context_trigger_mode: 'virtual_context',
        }),
        { sessionId: 'ses-1' },
      );

      vi.useRealTimers();
      const stateFile = join(homeDir, 'feedback-survey-state.json');
      await vi.waitFor(() => {
        expect(existsSync(stateFile)).toBe(true);
      });
      const persisted = JSON.parse(await readFile(stateFile, 'utf-8')) as {
        version: number;
        last_shown_time: number;
      };
      expect(persisted.version).toBe(1);
      expect(typeof persisted.last_shown_time).toBe('number');
    } finally {
      vi.useRealTimers();
      vi.restoreAllMocks();
    }
  });

  it('ignores non-user turns for the survey warmup', async () => {
    vi.useFakeTimers();
    vi.stubEnv('KIMI_CODE_HOME', await makeTempHome());
    vi.spyOn(Math, 'random').mockReturnValue(0);
    try {
      const { driver } = await makeDriver();
      vi.useRealTimers();
      await new Promise((resolve) => {
        setImmediate(resolve);
      });
      vi.useFakeTimers();
      const emit = (event: Event) => {
        driver.sessionEventHandler.handleEvent(event, () => {});
      };
      const cronOrigin = {
        kind: 'cron_job',
        jobId: 'job-42',
        cron: '*/5 * * * *',
        recurring: true,
        coalescedCount: 1,
        stale: false,
      };

      vi.advanceTimersByTime(600_000);
      for (let turn = 1; turn <= 5; turn++) {
        emit({ type: 'turn.started', agentId: 'main', turnId: turn, origin: cronOrigin } as Event);
        emit({ type: 'turn.ended', agentId: 'main', turnId: turn, reason: 'completed', continuation: 'none' } as Event);
      }
      await vi.advanceTimersByTimeAsync(2_000);
      expect(driver.state.surveyContainer.children).toHaveLength(0);

      for (let turn = 6; turn <= 10; turn++) emitTurn(driver, turn);
      await vi.advanceTimersByTimeAsync(2_000);
      expect(driver.state.surveyContainer.children).not.toHaveLength(0);

      vi.useRealTimers();
      await vi.waitFor(() => {
        expect(existsSync(join(process.env['KIMI_CODE_HOME']!, 'feedback-survey-state.json'))).toBe(
          true,
        );
      });
    } finally {
      vi.useRealTimers();
      vi.restoreAllMocks();
    }
  });

  it('counts user-slash skill and plugin command turns toward the survey warmup', async () => {
    vi.useFakeTimers();
    vi.stubEnv('KIMI_CODE_HOME', await makeTempHome());
    vi.spyOn(Math, 'random').mockReturnValue(0);
    try {
      const { driver } = await makeDriver();
      vi.useRealTimers();
      await new Promise((resolve) => {
        setImmediate(resolve);
      });
      vi.useFakeTimers();
      const emit = (event: Event) => {
        driver.sessionEventHandler.handleEvent(event, () => {});
      };

      vi.advanceTimersByTime(600_000);
      for (let turn = 1; turn <= 5; turn++) {
        emit({
          type: 'turn.started',
          agentId: 'main',
          turnId: turn,
          origin: {
            kind: 'skill_activation',
            activationId: `a${turn}`,
            skillName: 'review',
            trigger: 'model-tool',
          },
        } as Event);
        emit({ type: 'turn.ended', agentId: 'main', turnId: turn, reason: 'completed', continuation: 'none' } as Event);
      }
      await vi.advanceTimersByTimeAsync(2_000);
      expect(driver.state.surveyContainer.children).toHaveLength(0);

      for (let turn = 6; turn <= 8; turn++) {
        emit({
          type: 'turn.started',
          agentId: 'main',
          turnId: turn,
          origin: {
            kind: 'skill_activation',
            activationId: `a${turn}`,
            skillName: 'review',
            trigger: 'user-slash',
          },
        } as Event);
        emit({ type: 'turn.ended', agentId: 'main', turnId: turn, reason: 'completed', continuation: 'none' } as Event);
      }
      for (let turn = 9; turn <= 10; turn++) {
        emit({
          type: 'turn.started',
          agentId: 'main',
          turnId: turn,
          origin: {
            kind: 'plugin_command',
            activationId: `p${turn}`,
            pluginId: 'fmt',
            commandName: 'fmt',
            trigger: 'user-slash',
          },
        } as Event);
        emit({ type: 'turn.ended', agentId: 'main', turnId: turn, reason: 'completed', continuation: 'none' } as Event);
      }
      await vi.advanceTimersByTimeAsync(2_000);
      expect(driver.state.surveyContainer.children).not.toHaveLength(0);

      vi.useRealTimers();
      await vi.waitFor(() => {
        expect(existsSync(join(process.env['KIMI_CODE_HOME']!, 'feedback-survey-state.json'))).toBe(
          true,
        );
      });
    } finally {
      vi.useRealTimers();
      vi.restoreAllMocks();
    }
  });

  it('mirrors disable_feedback_survey config changes into appState', async () => {
    let listener: ((change: { domain: string; value: unknown }) => void) | undefined;
    const unsubscribe = vi.fn();
    const { driver } = await makeDriver(makeSession(), {
      onConfigSectionChanged: vi.fn(
        (fn: (change: { domain: string; value: unknown }) => void) => {
          listener = fn;
          return unsubscribe;
        },
      ),
    });
    expect(listener).toBeDefined();
    expect(unsubscribe).not.toHaveBeenCalled();
    listener?.({ domain: 'disableFeedbackSurvey', value: true });
    expect(driver.state.appState.disableFeedbackSurvey).toBe(true);
    listener?.({ domain: 'disableFeedbackSurvey', value: false });
    expect(driver.state.appState.disableFeedbackSurvey).toBeUndefined();
    listener?.({ domain: 'telemetry', value: false });
    expect(driver.state.appState.disableFeedbackSurvey).toBeUndefined();
  });

  it('keeps showing config warnings that change after startup when reading them at startup failed', async () => {
    let listener: ((diagnostics: { warnings: readonly string[] }) => void) | undefined;
    const { driver } = await makeDriver(makeSession(), {
      getConfigDiagnostics: vi.fn(async () => {
        throw new Error('config service unavailable');
      }),
      onConfigDiagnosticsChanged: vi.fn((fn: (diagnostics: { warnings: readonly string[] }) => void) => {
        listener = fn;
        return vi.fn();
      }),
    });
    const tui = driver as unknown as {
      showStatus: (message: string, level?: string) => void;
      showConfigWarningsIfAny: () => Promise<void>;
    };
    const showStatus = vi.spyOn(tui, 'showStatus');

    await tui.showConfigWarningsIfAny();
    listener?.({ warnings: ['Ignored invalid config section [permission]: rules[0]: bad'] });

    expect(showStatus.mock.calls).toEqual([
      ['Ignored invalid config section [permission]: rules[0]: bad', 'warning'],
    ]);
  });

  it('shows each config warning that appears after startup once, and again after it was fixed and broken again', async () => {
    let listener: ((diagnostics: { warnings: readonly string[] }) => void) | undefined;
    const unsubscribe = vi.fn();
    const { driver } = await makeDriver(makeSession(), {
      getConfigDiagnostics: vi.fn(async () => ({ warnings: ['Ignored invalid config section [permission]: rules[0]: bad'] })),
      onConfigDiagnosticsChanged: vi.fn((fn: (diagnostics: { warnings: readonly string[] }) => void) => {
        listener = fn;
        return unsubscribe;
      }),
    });
    const tui = driver as unknown as {
      showStatus: (message: string, level?: string) => void;
      showConfigWarningsIfAny: () => Promise<void>;
    };
    const showStatus = vi.spyOn(tui, 'showStatus');

    listener?.({ warnings: ['Ignored invalid config section [permission]: rules[0]: bad'] });
    expect(showStatus).not.toHaveBeenCalled();

    await tui.showConfigWarningsIfAny();
    expect(showStatus.mock.calls).toEqual([
      ['Ignored invalid config section [permission]: rules[0]: bad', 'warning'],
    ]);

    showStatus.mockClear();
    listener?.({
      warnings: [
        'Ignored invalid config section [permission]: rules[0]: bad',
        'Ignored invalid config section [loop_control]: max_steps_per_turn: bad',
      ],
    });
    listener?.({
      warnings: [
        'Ignored invalid config section [permission]: rules[0]: bad',
        'Ignored invalid config section [loop_control]: max_steps_per_turn: bad',
      ],
    });
    expect(showStatus.mock.calls).toEqual([
      ['Ignored invalid config section [loop_control]: max_steps_per_turn: bad', 'warning'],
    ]);

    showStatus.mockClear();
    listener?.({ warnings: [] });
    listener?.({ warnings: ['Ignored invalid config section [loop_control]: max_steps_per_turn: bad'] });
    expect(showStatus.mock.calls).toEqual([
      ['Ignored invalid config section [loop_control]: max_steps_per_turn: bad', 'warning'],
    ]);
    expect(unsubscribe).not.toHaveBeenCalled();
  });

  it('refreshes experimental feature snapshot when the experimental config section changes', async () => {
    let listener: ((change: { domain: string; value: unknown }) => void) | undefined;
    let notifyUserEnabled = false;
    const getExperimentalFeatures = vi.fn(async () => [
      {
        id: 'notify_user',
        title: 'Notify user',
        description: 'Notify the user.',
        stage: 'experimental' as const,
        effectTiming: 'next-session' as const,
        env: 'KIMI_CODE_EXPERIMENTAL_NOTIFY_USER',
        enabled: notifyUserEnabled,
        active: notifyUserEnabled,
        source: notifyUserEnabled ? ('config' as const) : ('default' as const),
      },
    ]);
    try {
      await makeDriver(makeSession(), {
        getExperimentalFeatures,
        onConfigSectionChanged: vi.fn(
          (fn: (change: { domain: string; value: unknown }) => void) => {
            listener = fn;
            return vi.fn();
          },
        ),
      });
      expect(isExperimentalFlagEnabled('notify_user')).toBe(false);

      notifyUserEnabled = true;
      listener?.({ domain: 'experimental', value: { notify_user: true } });
      await vi.waitFor(() => expect(isExperimentalFlagEnabled('notify_user')).toBe(true));

      notifyUserEnabled = false;
      listener?.({ domain: 'experimental', value: { notify_user: false } });
      await vi.waitFor(() => expect(isExperimentalFlagEnabled('notify_user')).toBe(false));
    } finally {
      setExperimentalFeatures([]);
    }
  });

  it('tracks promptPrediction config enabled state and section change events', async () => {
    let listener: ((change: { domain: string; value: unknown }) => void) | undefined;
    const { driver } = await makeDriver(makeSession(), {
      getConfig: vi.fn(async () => ({ providers: {}, promptPrediction: { enabled: false } })),
      onConfigSectionChanged: vi.fn(
        (fn: (change: { domain: string; value: unknown }) => void) => {
          listener = fn;
          return vi.fn();
        },
      ),
    });
    await vi.waitFor(() => expect(driver.isPromptPredictionEnabled()).toBe(false));

    listener?.({ domain: 'promptPrediction', value: { enabled: true } });
    expect(driver.isPromptPredictionEnabled()).toBe(true);

    listener?.({ domain: 'promptPrediction', value: { enabled: false } });
    expect(driver.isPromptPredictionEnabled()).toBe(false);

    listener?.({ domain: 'promptPrediction', value: {} });
    expect(driver.isPromptPredictionEnabled()).toBe(true);
  });
});

describe('KimiTUI environment slot', () => {
  function environmentSession(overrides: Record<string, unknown> = {}) {
    return makeSession({
      getEnvironment: vi.fn(async () => ({
        environmentId: 'dev-box',
        cwd: '/home/me/projects',
      })),
      getEnvironmentState: vi.fn(async () => ({
        environmentId: 'dev-box',
        cwd: '/home/me/projects',
        type: 'ssh',
        status: 'ready',
      })),
      ...overrides,
    });
  }

  it('syncs the binding and connection status into appState', async () => {
    const { driver } = await makeDriver(environmentSession());
    await driver.refreshEnvironmentSlot();
    expect(driver.state.appState.environment).toEqual({
      environmentId: 'dev-box',
      type: 'ssh',
      status: 'ready',
      cwd: '/home/me/projects',
    });
  });

  it('refreshes the slot with the recorded reason on a environment.status.changed hint', async () => {
    const session = environmentSession({
      getEnvironmentState: vi.fn(async () => ({
        environmentId: 'dev-box',
        cwd: '/home/me/projects',
        type: 'ssh',
        status: 'disconnected',
        connectError: 'initialize timed out after 10000ms; executor stderr: Password:\nsecond line stays out',
      })),
    });
    const { driver } = await makeDriver(session);

    driver.sessionEventHandler.handleEvent(
      {
        type: 'environment.status.changed',
        environmentId: 'dev-box',
        status: 'disconnected',
        agentId: 'main',
        sessionId: 'ses-1',
      } as Event,
      () => {},
    );
    await vi.waitFor(() => {
      expect(driver.state.appState.environment?.status).toBe('disconnected');
    });

    expect(driver.state.appState.environment?.connectError).toContain('executor stderr: Password:');
  });

  it('surfaces the lazy creation failure and leaves the prompt for resubmission', async () => {
    const lazySession = environmentSession({ id: 'ses-lazy' });
    const startupInput: KimiTUIStartupInput = {
      ...makeStartupInput(),
      cliOptions: { ...makeStartupInput().cliOptions, model: 'k2', environment: 'dev-box' },
    };
    const createSession = vi.fn(async (): Promise<unknown> => {
      throw new Error('connect failed');
    });
    const { driver } = await makeDriver(
      lazySession,
      {
        createSession,
      },
      startupInput,
    );

    await vi.waitFor(() => {
      expect(stripSgr(renderTranscript(driver))).toContain('Failed to start a session: connect failed');
    });
    expect(driver.state.appState.environment).toBeUndefined();

    driver.handleUserInput('hello-remote-world');
    await vi.waitFor(() => {
      expect(createSession).toHaveBeenCalledTimes(2);
    });
    await vi.waitFor(() => {
      expect(driver.state.appState.environment).toBeUndefined();
    });
    expect(stripSgr(renderTranscript(driver))).toContain('Failed to start a session: connect failed');
    expect(stripSgr(renderTranscript(driver))).not.toContain('hello-remote-world');
    expect(driver.state.appState.streamingPhase).toBe('idle');
  });
});

describe('KimiTUI editor replacement disposal', () => {
  interface FakePanel {
    focused: boolean;
    dispose: ReturnType<typeof vi.fn>;
    handleInput: ReturnType<typeof vi.fn>;
    invalidate: ReturnType<typeof vi.fn>;
    render: ReturnType<typeof vi.fn>;
  }

  function makePanel(): FakePanel {
    return {
      focused: false,
      dispose: vi.fn(),
      handleInput: vi.fn(),
      invalidate: vi.fn(),
      render: vi.fn(() => ['panel']),
    };
  }

  function mountDriver(driver: MessageDriver): MessageDriver & {
    mountEditorReplacement(panel: FakePanel): void;
    restoreEditor(): void;
  } {
    return driver as unknown as MessageDriver & {
      mountEditorReplacement(panel: FakePanel): void;
      restoreEditor(): void;
    };
  }

  it('disposes the mounted replacement panel on restoreEditor', async () => {
    const { driver } = await makeDriver();
    const mounted = mountDriver(driver);
    const panel = makePanel();
    mounted.mountEditorReplacement(panel);
    expect(driver.state.editorContainer.children).toContain(panel);
    mounted.restoreEditor();
    expect(panel.dispose).toHaveBeenCalledOnce();
  });
});

describe('transcript fold block clicks', () => {
  function hiddenOutput(name: string): string {
    return [`${name}-body`, `${name}-mid`, `${name}-more`, `${name}-tail`].join('\n');
  }

  function emitBash(
    driver: MessageDriver,
    toolCallId: string,
    command: string,
    output: string,
  ): void {
    driver.sessionEventHandler.handleEvent(
      {
        type: 'tool.call.started',
        agentId: 'main',
        sessionId: 'ses-1',
        turnId: 1,
        toolCallId,
        name: 'Bash',
        args: { command },
      } as Event,
      vi.fn(),
    );
    driver.sessionEventHandler.handleEvent(
      {
        type: 'tool.result',
        agentId: 'main',
        sessionId: 'ses-1',
        turnId: 1,
        toolCallId,
        output,
        isError: undefined,
      } as Event,
      vi.fn(),
    );
  }

  function renderFooterLine1(driver: MessageDriver): string {
    return stripSgr(driver.state.footer.render(160)[0] ?? '');
  }

  it('opens only the clicked tool card while the footer still offers expand', async () => {
    const { driver } = await makeDriver();
    emitBash(driver, 'call_alpha', 'echo alpha', hiddenOutput('alpha'));
    emitBash(driver, 'call_beta', 'echo beta', hiddenOutput('beta'));

    const collapsed = stripSgr(renderTranscript(driver));
    expect(collapsed).toContain('alpha-tail');
    expect(collapsed).not.toContain('alpha-body');
    expect(collapsed).not.toContain('beta-body');
    expect(renderFooterLine1(driver)).toContain('ctrl+o expand');

    clickTranscriptLine(driver, 'alpha-tail');

    const opened = stripSgr(renderTranscript(driver));
    expect(opened).toContain('alpha-body');
    expect(opened).not.toContain('beta-body');
    expect(driver.state.transcriptContainer.toolOutputExpanded).toBe(false);
    expect(renderFooterLine1(driver)).toContain('ctrl+o expand');

    clickTranscriptLine(driver, 'alpha-body');

    const closed = stripSgr(renderTranscript(driver));
    expect(closed).not.toContain('alpha-body');
    expect(closed).not.toContain('beta-body');
    expect(driver.state.transcriptContainer.toolOutputExpanded).toBe(false);
    expect(renderFooterLine1(driver)).toContain('ctrl+o expand');
  });

  it('lets ctrl+o overwrite a clicked card and keeps a neighbor open', async () => {
    const { driver } = await makeDriver();
    emitBash(driver, 'call_alpha', 'echo alpha', hiddenOutput('alpha'));
    emitBash(driver, 'call_beta', 'echo beta', hiddenOutput('beta'));

    clickTranscriptLine(driver, 'alpha-tail');
    driver.toggleToolOutputExpansion();

    const expanded = stripSgr(renderTranscript(driver));
    expect(expanded).toContain('alpha-body');
    expect(expanded).toContain('beta-body');
    expect(driver.state.transcriptContainer.toolOutputExpanded).toBe(true);
    expect(renderFooterLine1(driver)).toContain('ctrl+o collapse');

    clickTranscriptLine(driver, 'alpha-body');

    const oneClosed = stripSgr(renderTranscript(driver));
    expect(oneClosed).not.toContain('alpha-body');
    expect(oneClosed).toContain('beta-body');
    expect(driver.state.transcriptContainer.toolOutputExpanded).toBe(true);
    expect(renderFooterLine1(driver)).toContain('ctrl+o collapse');

    driver.toggleToolOutputExpansion();

    const collapsed = stripSgr(renderTranscript(driver));
    expect(collapsed).not.toContain('alpha-body');
    expect(collapsed).not.toContain('beta-body');
    expect(driver.state.transcriptContainer.toolOutputExpanded).toBe(false);
    expect(renderFooterLine1(driver)).toContain('ctrl+o expand');
  });

  it('closes an aged-out open card and does not open it again', async () => {
    const { driver } = await makeDriver();
    emitBash(driver, 'call_old', 'echo old', hiddenOutput('old'));
    driver.toggleToolOutputExpansion();
    expect(stripSgr(renderTranscript(driver))).toContain('old-body');

    for (let i = 0; i < 4; i++) {
      driver.appendTranscriptEntry({
        id: `later-${String(i)}`,
        kind: 'user',
        renderMode: 'plain',
        content: `later turn ${String(i)}`,
      });
    }
    emitBash(driver, 'call_recent', 'echo recent', hiddenOutput('recent'));

    expect(stripSgr(renderTranscript(driver))).toContain('old-body');
    expect(stripSgr(renderTranscript(driver))).toContain('recent-body');

    clickTranscriptLine(driver, 'old-body');

    const oldClosed = stripSgr(renderTranscript(driver));
    expect(oldClosed).not.toContain('old-body');
    expect(oldClosed).toContain('recent-body');
    expect(driver.state.transcriptContainer.toolOutputExpanded).toBe(true);

    clickTranscriptLine(driver, 'old-tail');
    expect(stripSgr(renderTranscript(driver))).not.toContain('old-body');
    expect(stripSgr(renderTranscript(driver))).toContain('recent-body');

    driver.toggleToolOutputExpansion();
    expect(stripSgr(renderTranscript(driver))).not.toContain('old-body');
    expect(stripSgr(renderTranscript(driver))).not.toContain('recent-body');
    expect(driver.state.transcriptContainer.toolOutputExpanded).toBe(false);

    driver.toggleToolOutputExpansion();
    const reopened = stripSgr(renderTranscript(driver));
    expect(reopened).not.toContain('old-body');
    expect(reopened).toContain('recent-body');
    expect(renderFooterLine1(driver)).toContain('ctrl+o collapse');
  });

  it('does not change a fold block when the click lands on message text', async () => {
    const { driver } = await makeDriver();
    emitBash(driver, 'call_alpha', 'echo alpha', hiddenOutput('alpha'));
    driver.appendTranscriptEntry({
      id: 'user-plain',
      kind: 'user',
      renderMode: 'plain',
      content: 'plain user sentence',
    });

    clickTranscriptLine(driver, 'plain user sentence');

    const transcript = stripSgr(renderTranscript(driver));
    expect(transcript).toContain('plain user sentence');
    expect(transcript).not.toContain('alpha-body');
    expect(transcript).toContain('alpha-tail');
    expect(driver.state.transcriptContainer.toolOutputExpanded).toBe(false);
    expect(renderFooterLine1(driver)).toContain('ctrl+o expand');
  });

  it('toggles live and finalized thinking without advertising it in the footer', async () => {
    const { driver } = await makeDriver();
    const longThinking = ['think-one', 'think-two', 'think-three'].join('\n');
    driver.streamingUI.onThinkingUpdate(longThinking);
    const streaming = stripSgr(renderTranscript(driver));
    expect(streaming).toContain('think-three');
    expect(streaming).not.toContain('think-one');

    clickTranscriptLine(driver, 'think-three');
    expect(stripSgr(renderTranscript(driver))).toContain('think-one');

    clickTranscriptLine(driver, 'think-one');
    expect(stripSgr(renderTranscript(driver))).not.toContain('think-one');

    clickTranscriptLine(driver, 'think-three');
    expect(stripSgr(renderTranscript(driver))).toContain('think-one');

    driver.streamingUI.onThinkingUpdate(`${longThinking}\nthink-four`);
    const growing = stripSgr(renderTranscript(driver));
    expect(growing).toContain('think-one');
    expect(growing).toContain('think-four');

    driver.streamingUI.onThinkingEnd();
    const finalized = stripSgr(renderTranscript(driver));
    expect(finalized).toContain('think-one');
    expect(finalized).toContain('think-four');
    expect(renderFooterLine1(driver)).not.toContain('ctrl+o');

    clickTranscriptLine(driver, 'think-four');

    const collapsed = stripSgr(renderTranscript(driver));
    expect(collapsed).toContain('think-one');
    expect(collapsed).not.toContain('think-four');
    expect(renderFooterLine1(driver)).not.toContain('ctrl+o');

    clickTranscriptLine(driver, 'think-one');

    const opened = stripSgr(renderTranscript(driver));
    expect(opened).toContain('think-four');
    expect(renderFooterLine1(driver)).not.toContain('ctrl+o');

    clickTranscriptLine(driver, 'think-four');
    expect(stripSgr(renderTranscript(driver))).not.toContain('think-four');

    driver.toggleToolOutputExpansion();
    expect(stripSgr(renderTranscript(driver))).toContain('think-four');
    expect(renderFooterLine1(driver)).not.toContain('ctrl+o');
    expect(driver.state.transcriptContainer.toolOutputExpanded).toBe(true);

    driver.toggleToolOutputExpansion();
    expect(stripSgr(renderTranscript(driver))).not.toContain('think-four');
    expect(driver.state.transcriptContainer.toolOutputExpanded).toBe(false);
    expect(renderFooterLine1(driver)).not.toContain('ctrl+o');
  });

  it('keeps the expand hint when clicked cards are all open', async () => {
    const { driver } = await makeDriver();
    emitBash(driver, 'call_alpha', 'echo alpha', hiddenOutput('alpha'));
    emitBash(driver, 'call_beta', 'echo beta', hiddenOutput('beta'));

    clickTranscriptLine(driver, 'alpha-tail');
    clickTranscriptLine(driver, 'beta-tail');

    const opened = stripSgr(renderTranscript(driver));
    expect(opened).toContain('alpha-body');
    expect(opened).toContain('beta-body');
    expect(driver.state.transcriptContainer.toolOutputExpanded).toBe(false);
    expect(renderFooterLine1(driver)).toContain('ctrl+o expand');
  });

  it('drops the collapse hint after every open card is clicked shut', async () => {
    const { driver } = await makeDriver();
    emitBash(driver, 'call_alpha', 'echo alpha', hiddenOutput('alpha'));
    emitBash(driver, 'call_beta', 'echo beta', hiddenOutput('beta'));
    driver.toggleToolOutputExpansion();
    expect(renderFooterLine1(driver)).toContain('ctrl+o collapse');

    clickTranscriptLine(driver, 'alpha-body');
    clickTranscriptLine(driver, 'beta-body');

    const closed = stripSgr(renderTranscript(driver));
    expect(closed).not.toContain('alpha-body');
    expect(closed).not.toContain('beta-body');
    expect(driver.state.transcriptContainer.toolOutputExpanded).toBe(true);
    expect(renderFooterLine1(driver)).not.toContain('ctrl+o');
  });

  it('closes a wrapped ! card that was opened from its preview', async () => {
    const marker = 'shell-tail-marker';
    const stdout = `${'x'.repeat(4000)}${marker}`;
    const runShellCommand = vi.fn(async () => ({ stdout, stderr: '', isError: false }));
    const session = makeSession({ runShellCommand });
    const { driver } = await makeDriver(session);
    driver.state.appState.inputMode = 'bash';
    driver.state.editor.inputMode = 'bash';

    driver.handleUserInput('echo-shell');
    await vi.waitFor(() => {
      const transcript = stripSgr(renderTranscript(driver));
      expect(transcript).toContain('ctrl+o to expand');
      expect(transcript).not.toContain(marker);
    });

    clickTranscriptLine(driver, 'more lines');
    expect(stripSgr(renderTranscript(driver))).toContain(marker);

    clickTranscriptLine(driver, marker);
    const closed = stripSgr(renderTranscript(driver));
    expect(closed).not.toContain(marker);
    expect(closed).toContain('ctrl+o to expand');
    expect(driver.state.transcriptContainer.toolOutputExpanded).toBe(false);
  });

  it('closes a wide tool card that mounted while the transcript was expanded', async () => {
    const { driver } = await makeDriver();
    driver.toggleToolOutputExpansion();
    const output = `wide-head ${'w'.repeat(500)} wide-tail`;
    emitBash(driver, 'call_wide', 'echo wide', output);

    expect(stripSgr(renderTranscript(driver))).toContain('wide-tail');

    clickTranscriptLine(driver, 'echo wide');

    const closed = stripSgr(renderTranscript(driver));
    expect(closed).not.toContain('wide-tail');
    expect(closed).toContain('wide-head');
    expect(driver.state.transcriptContainer.toolOutputExpanded).toBe(true);
  });
});

describe('restoring how a turn ended after resume', () => {
  interface Ending {
    readonly reason: 'completed' | 'cancelled' | 'failed' | 'blocked';
    readonly error?: {
      readonly code: string;
      readonly message: string;
      readonly retryable: boolean;
      readonly details?: Record<string, unknown>;
    };
  }

  const refusal = {
    code: 'provider.api_error',
    message: 'The example service refused this request.',
    retryable: false,
  };
  const stepLimit = {
    code: 'loop.max_steps_exceeded',
    message: 'Turn exceeded maxSteps=3.',
    retryable: false,
  };
  const filtered = {
    code: 'provider.filtered',
    message: 'Provider safety policy blocked the response.',
    details: { finishReason: 'filtered' },
    retryable: false,
  };
  const loginRequired = {
    code: OAUTH_LOGIN_REQUIRED_CODE,
    message: 'The login expired.',
    retryable: false,
  };
  const membershipRevokedByCode = {
    code: 'provider.auth',
    message: 'Upstream 401 unauthorized',
    details: { providerErrorCode: 'REASON_BUSINESS_MEMBER_REMOVED' },
    retryable: false,
  };
  const membershipRevokedBySentinel = {
    code: 'provider.auth',
    message: BUSINESS_MEMBERSHIP_REVOKED_MESSAGE,
    retryable: false,
  };
  const hint = expect.stringContaining('If this persists, run `/export-debug-zip`');

  function liveTurnEndEvents({ reason, error }: Ending): Event[] {
    const base = { agentId: 'main', sessionId: 'ses-1', turnId: 1 };
    const events: Event[] = [];
    if (reason === 'cancelled') {
      events.push({ ...base, type: 'turn.step.interrupted', step: 1, reason: 'aborted' } as Event);
    }
    const failedInsideAStep =
      reason === 'failed' && error?.code !== stepLimit.code && error?.code !== filtered.code;
    if (failedInsideAStep) {
      events.push({
        ...base,
        type: 'turn.step.interrupted',
        step: 1,
        reason: 'error',
        message: error?.message,
      } as Event);
    }
    events.push({ ...base, type: 'turn.ended', reason, continuation: 'none', ...(error === undefined ? {} : { error }) } as Event);
    if (error !== undefined) events.push({ ...base, type: 'error', ...error } as Event);
    return events;
  }

  function statusLines(children: readonly Component[]): string[] {
    return children
      .filter((child) => child instanceof StatusMessageComponent)
      .map((child) => child.render(120).join('\n'));
  }

  function visible(lines: readonly string[]): string[] {
    return lines.map((line) => stripSgr(line).trim());
  }

  async function shownLive(ending: Ending): Promise<string[]> {
    const { driver } = await makeDriver();
    const before = driver.state.transcriptContainer.children.length;
    for (const event of liveTurnEndEvents(ending)) {
      driver.sessionEventHandler.handleEvent(event, vi.fn());
    }
    return statusLines(driver.state.transcriptContainer.children.slice(before));
  }

  async function resumeWith(replay: readonly Record<string, unknown>[]) {
    const session = makeSession();
    const { driver } = await makeDriver(session);
    (session.getResumeState as ReturnType<typeof vi.fn>).mockReturnValue({
      sessionMetadata: {},
      agents: {
        main: {
          config: { modelCapabilities: { max_context_tokens: 100 }, modelAlias: 'k2' },
          plan: null,
          permission: { mode: 'manual' },
          swarmMode: false,
          context: { history: [], tokenCount: 0 },
          background: [],
          toolStore: {},
          replay,
        },
      },
    });
    const before = driver.state.transcriptContainer.children.length;
    expect(await driver.sessionReplay.hydrateFromReplay(session as unknown as Session)).toBe(true);
    return { driver, lines: statusLines(driver.state.transcriptContainer.children.slice(before)) };
  }

  function prompt(text: string, time: number): Record<string, unknown> {
    return {
      type: 'message',
      time,
      message: { role: 'user', content: [{ type: 'text', text }], toolCalls: [], origin: { kind: 'user' } },
    };
  }

  function reply(text: string, time: number): Record<string, unknown> {
    return {
      type: 'message',
      time,
      message: { role: 'assistant', content: [{ type: 'text', text }], toolCalls: [] },
    };
  }

  function ended(turnId: number, { reason, error }: Ending, time: number): Record<string, unknown> {
    return { type: 'turn_ended', time, turnId, reason, ...(error === undefined ? {} : { error }) };
  }

  it.each<[string, Ending, unknown[]]>([
    [
      'a turn the model service refused',
      { reason: 'failed', error: refusal },
      ['Error: [provider.api_error] The example service refused this request.', hint],
    ],
    [
      'a turn that reached the step limit',
      { reason: 'failed', error: stepLimit },
      ['Error: [loop.max_steps_exceeded] Turn exceeded maxSteps=3.', hint],
    ],
    [
      'a turn the provider safety policy stopped',
      { reason: 'failed', error: filtered },
      [
        'Turn stopped: provider safety policy blocked the response.',
        expect.stringMatching(/^Error: \[provider\.filtered\] /),
        hint,
      ],
    ],
    [
      'a turn that needed a new login',
      { reason: 'failed', error: loginRequired },
      ['Error: OAuth login expired. Send /login to login.'],
    ],
    [
      'a turn stopped by revoked business membership code',
      { reason: 'failed', error: membershipRevokedByCode },
      [
        expect.stringMatching(
          /^Error: You have been removed from your business workspace\. Run \/login to sign in to another workspace, or contact your\s+workspace administrator\.$/,
        ),
      ],
    ],
    [
      'a turn stopped by revoked business membership sentinel',
      { reason: 'failed', error: membershipRevokedBySentinel },
      [
        expect.stringMatching(
          /^Error: You have been removed from your business workspace\. Run \/login to sign in to another workspace, or contact your\s+workspace administrator\.$/,
        ),
      ],
    ],
    ['a turn the user stopped', { reason: 'cancelled' }, ['Interrupted by user']],
    [
      'a turn a prompt hook blocked',
      { reason: 'blocked' },
      ['Turn stopped: prompt hook blocked the request.'],
    ],
    ['a turn that completed', { reason: 'completed' }, []],
  ])('shows %s as it was shown live', async (_name, ending, expected) => {
    const live = await shownLive(ending);
    const { lines } = await resumeWith([
      prompt('Summarise the deployment status.', 1),
      reply('Checking the deployment.', 2),
      ended(0, ending, 3),
    ]);

    expect(visible(live)).toEqual(expected);
    expect(lines).toEqual(live);
  });

  it('shows each failed or stopped turn under that turn, also when later turns completed', async () => {
    const { driver } = await resumeWith([
      prompt('Summarise the deployment status.', 1),
      ended(0, { reason: 'failed', error: refusal }, 2),
      prompt('Estimate the downtime.', 3),
      reply('Downtime is about five', 4),
      ended(1, { reason: 'cancelled' }, 5),
      prompt('Check the build.', 6),
      reply('The build passed.', 7),
      ended(2, { reason: 'completed' }, 8),
    ]);

    const transcript = stripSgr(renderTranscript(driver));
    const order = [
      'Summarise the deployment status.',
      'Error: [provider.api_error] The example service refused this request.',
      'Estimate the downtime.',
      'Downtime is about five',
      'Interrupted by user',
      'Check the build.',
      'The build passed.',
    ].map((text) => transcript.indexOf(text));
    expect(order.every((index) => index >= 0)).toBe(true);
    expect(order).toEqual(order.toSorted((a, b) => a - b));
    expect(transcript.split('Error: [provider.api_error]')).toHaveLength(2);

    const entries = driver.state.transcriptEntries;
    const turnOf = (text: string) => entries.find((entry) => entry.content.startsWith(text))?.turnId;
    expect(turnOf('Error: [provider.api_error]')).toBe(turnOf('Summarise the deployment status.'));
    expect(turnOf('Interrupted by user')).toBe(turnOf('Estimate the downtime.'));
    expect(turnOf('Summarise the deployment status.')).not.toBe(turnOf('Estimate the downtime.'));
  });
});
