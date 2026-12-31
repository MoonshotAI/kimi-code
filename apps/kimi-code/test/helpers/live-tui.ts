import { stripVTControlCharacters } from 'node:util';

import type { Event } from '@moonshot-ai/kimi-code-sdk';
import { vi, type Mock } from 'vitest';

import type { SessionEventHandler } from '#/tui/controllers/session-event-handler';
import type { StreamingUIController } from '#/tui/controllers/streaming-ui';
import { KimiTUI, type KimiTUIStartupInput, type TUIState } from '#/tui/kimi-tui';

import { SESSION_EFFORT, SESSION_MODEL } from './kimi-models';
import { baseAgentState } from './resume-agent';

interface TuiInternals {
  readonly state: TUIState;
  readonly sessionEventHandler: SessionEventHandler;
  readonly streamingUI: StreamingUIController;
  init(): Promise<boolean>;
  setSession(session: unknown): Promise<void>;
  syncRuntimeState(session: unknown): Promise<void>;
  createNewSession(): Promise<void>;
  handleUserInput(text: string): void;
  applyLanguage: KimiTUI['applyLanguage'];
  toggleToolOutputExpansion(): void;
  persistInputHistory(text: string): Promise<void>;
}

type TranscriptConfig = KimiTUIStartupInput['tuiConfig']['transcript'];
type TuiMode = KimiTUIStartupInput['tuiConfig']['tuiMode'];
type EmittedEvent = Record<string, unknown> & { readonly type: Event['type'] };

export interface LiveTui {
  readonly tui: TuiInternals;
  readonly state: TUIState;
  readonly session: FakeSession;
  emit(...events: EmittedEvent[]): void;
  screen(): string;
  activity(): string;
  statusLine(): string;
  notices(): string[];
}

export interface FakeSession {
  readonly id: string;
  readonly summary: { readonly title: string | null; readonly sessionDir?: string };
  readonly listeners: Set<(event: Event) => void>;
  readonly prompt: Mock<(input: unknown, options?: unknown) => Promise<void>>;
}

const UNFOLDED: TranscriptConfig = { toolCallDensity: 'ungrouped', thinking: 'ungrouped' };

const startup = (transcript: TranscriptConfig, tuiMode: TuiMode, tuiDom?: boolean): KimiTUIStartupInput => ({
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
    notifications: { enabled: true, condition: 'always' },
    upgrade: { autoInstall: true },
    transcript,
    tuiMode,
    statusLine: { items: null, command: null },
  },
  version: '0.0.0-test',
  workDir: '/tmp/proj-a',
  tuiDom,
});

function fakeSession(id: string, overrides: Record<string, unknown>): FakeSession {
  const listeners = new Set<(event: Event) => void>();
  const session = {
    id,
    workDir: '/tmp/proj-a',
    model: 'k2',
    summary: { title: null },
    listeners,
    onEvent: (listener: (event: Event) => void) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    prompt: vi.fn(async (_input: unknown, _options?: unknown) => {}),
    predictNextPrompt: vi.fn(async () => null),
    getStatus: async () => ({
      model: 'k2',
      thinkingEffort: SESSION_EFFORT,
      permission: 'manual',
      planMode: false,
      contextTokens: 0,
      maxContextTokens: SESSION_MODEL.maxContextSize,
      contextUsage: 0,
    }),
    getGoal: async () => ({ goal: null }),
    getCronTasks: async () => ({ tasks: [] }),
    getEnvironment: async () => ({ environmentId: 'local' }),
    listEnvironments: async () => ({ environments: [] }),
    getEnvironmentState: async () => ({ environmentId: 'local', type: 'local', status: 'ready' }),
    getResumeState: () => ({ sessionMetadata: {}, agents: { main: { ...baseAgentState([]), userTurnCount: 0 } } }),
    getPlan: async (): Promise<unknown> => null,
    listMcpServers: async (): Promise<unknown[]> => [],
    listSkills: async () => [],
    listPlugins: async () => [],
    setApprovalHandler: vi.fn(),
    setQuestionHandler: vi.fn(),
    setStaleReloadHandler: vi.fn(),
    setPermission: async () => {},
    setPlanMode: async () => {},
    close: async () => {},
    ...overrides,
  };
  return session;
}

function fakeHarness(createSession: () => FakeSession) {
  return {
    getConfig: async () => ({ models: { k2: SESSION_MODEL }, promptPrediction: { enabled: false } }),
    resolveSessionEnvironment: async () => ({ environmentId: 'local', cwd: undefined }),
    resolveWorkLocation: async (cwd: string) => ({ cwd, projectRoot: cwd, isGitRepo: true }),
    getWorkspaceAdditionalDirs: async () => [],
    getGitStatus: async () => null,
    getGitPullRequest: async () => null,
    onConfigSectionChanged: () => () => {},
    onConfigDiagnosticsChanged: () => () => {},
    createSession: async () => createSession(),
    listSessions: async () => [],
    listSessionsPage: async () => ({ items: [], nextCursor: undefined }),
    close: async () => {},
    track: () => {},
    trackWithContext: () => {},
    setTelemetryContext: () => {},
    interactiveAgentId: 'main',
    withInteractiveAgent: (_agentId: string, run: () => unknown) => run(),
    getExperimentalFeatures: async () => [],
    auth: { status: async () => ({ providers: [{ providerName: 'managed:kimi-code', hasToken: true }] }) },
  };
}

function plain(lines: readonly string[]): string {
  return lines
    .map((line) => stripVTControlCharacters(line).trimEnd())
    .filter((line) => line !== '')
    .join('\n');
}

export async function startLiveTui(
  sessionOverrides: Record<string, unknown> = {},
  transcript: TranscriptConfig = UNFOLDED,
  tuiMode?: TuiMode,
  tuiDom?: boolean,
): Promise<LiveTui> {
  let created = 0;
  let session = fakeSession('ses-1', sessionOverrides);
  const nextSession = (): FakeSession => {
    created += 1;
    session = fakeSession(`ses-${String(created + 1)}`, sessionOverrides);
    return session;
  };
  const tui = new KimiTUI(fakeHarness(nextSession) as never, startup(transcript, tuiMode, tuiDom)) as unknown as TuiInternals;
  const { state } = tui;
  vi.spyOn(state.ui, 'requestRender').mockImplementation(() => {});
  for (const method of ['setProgress', 'setTitle', 'hideCursor', 'showCursor'] as const) {
    vi.spyOn(state.terminal, method).mockImplementation(() => {});
  }
  const write = vi.spyOn(state.terminal, 'write').mockImplementation(() => {});
  tui.persistInputHistory = async () => {};
  await tui.init();
  await tui.setSession(session);
  await tui.syncRuntimeState(session);
  state.appState.sessionId = session.id;
  state.terminalState.supportsOsc9 = true;
  state.terminalState.insideTmux = false;
  tui.sessionEventHandler.startSubscription();

  return {
    tui,
    state,
    get session() {
      return session;
    },
    emit: (...events) => {
      for (const event of events) {
        for (const listener of session.listeners) {
          listener({ agentId: 'main', sessionId: session.id, ...event } as unknown as Event);
        }
      }
    },
    screen: () => plain(state.transcriptContainer.render(120)),
    activity: () => plain(state.activityContainer.render(200)),
    statusLine: () => plain(state.footer.render(200)),
    notices: () =>
      write.mock.calls.flatMap(([data]) =>
        [...data.matchAll(/\u001B\]9;(?!4;)([^\u0007]*)\u0007/g)].map((match) => match[1] ?? ''),
      ),
  };
}
