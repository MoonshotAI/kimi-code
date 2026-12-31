import { performance as hostPerformance } from 'node:perf_hooks';

import type { Event } from '@moonshot-ai/kimi-code-sdk';
import { expandSubagentFixture as expandSubagentFixturesImpl } from '../subagent-fixture';
import { setCapabilities, Spacer, type Component, type Terminal } from '@moonshot-ai/pi-tui';
import { VirtualTerminal } from '@moonshot-ai/pi-tui/testing';
import chalk from 'chalk';
import { vi } from 'vitest';

import { setExperimentalFeatures } from '#/tui/commands/experimental-flags';
import { Markdown } from '#/tui/components/markdown/markdown';
import {
  GoalSetMessageComponent,
  UpcomingGoalAddedMessageComponent,
} from '#/tui/components/messages/goal-panel';
import { SwarmModeMarkerComponent } from '#/tui/components/messages/swarm-markers';
import { UsagePanelComponent } from '#/tui/components/messages/usage-panel';
import { ReplayTurnBoundaryComponent } from '#/tui/components/messages/user-message';
import { WorktreeProgressComponent } from '#/tui/components/messages/worktree-progress';
import { KimiTUI, type KimiTUIStartupInput, type TUIState } from '#/tui/kimi-tui';
import { createMarkdownTheme } from '#/tui/theme/pi-tui-theme';
import { mountFooter, setEditorSlot } from '#/tui/tui-state';
import { installInputLatencyProbe } from '#/tui/utils/input-latency';
import { createMarkdownOptions } from '#/tui/utils/markdown-options';

import { baseAgentState } from '../../helpers/resume-agent';

export type Host = 'main' | 'alt' | 'dom';
type TranscriptConfig = KimiTUIStartupInput['tuiConfig']['transcript'];
type SessionEvent = Record<string, unknown> & { readonly type: string };

export const WIDTHS = [80, 120, 40] as const;

const FIXED_NOW = Date.UTC(2026, 0, 2, 3, 4, 5);
const SETTLE_MS = 400;
const MAIN_SCROLLBACK = 10_000;
const SGR_UNDERLINE = 0x10000000;
const CHECK_LINK = 'https://example.com/screen-diff-check';

interface TuiInternals {
  readonly state: TUIState;
  readonly sessionEventHandler: { startSubscription(): void };
  init(): Promise<boolean>;
  setSession(session: unknown): Promise<void>;
  syncRuntimeState(session: unknown): Promise<void>;
  persistInputHistory(text: string): Promise<void>;
  renderWelcome(): void;
  renderBanner(): void;
  showStatus(message: string, color?: string): void;
  showNotice(title: string, detail?: string): void;
  showProgressSpinner(label: string): { dismiss(): void };
  showLoginAuthorizationPrompt(auth: {
    verificationUriComplete: string;
    userCode: string;
  }): unknown;
  appendTranscriptEntry(entry: Record<string, unknown>): void;
}

export interface Cell {
  readonly chars: string;
  readonly width: number;
  readonly style: string;
}

export interface Screen {
  readonly tui: TuiInternals;
  readonly state: TUIState;
  readonly session: Record<string, unknown>;
  readonly columns: number;
  emit(...events: SessionEvent[]): Promise<void>;
  type(text: string): Promise<void>;
  press(keys: string): Promise<void>;
  submit(text: string): Promise<void>;
  add(component: Component): Promise<void>;
  click(text: string): Promise<void>;
  hover(text: string): Promise<void>;
  wheel(direction: 'up' | 'down', notches: number): Promise<void>;
  drag(from: string, to: string): Promise<void>;
  resize(columns: number): Promise<void>;
  checkpoint(label: string): Promise<void>;
  rows(): string[];
  cells(): Cell[][];
}

export interface Scenario {
  readonly name: string;
  readonly transcript?: TranscriptConfig;
  readonly session?: () => Record<string, unknown>;
  readonly experimental?: readonly string[];
  readonly rows?: number;
  play(screen: Screen): Promise<void>;
}

interface PlayOptions {
  readonly host: Host;
  readonly columns: number;
  readonly rows?: number;
  onCheckpoint(label: string, screen: Screen): void | Promise<void>;
}

const COMPACT: TranscriptConfig = { toolCallDensity: 'compact', thinking: 'grouped' };
const BALANCED: TranscriptConfig = { toolCallDensity: 'balanced', thinking: 'grouped' };
const DETAILED: TranscriptConfig = { toolCallDensity: 'detailed', thinking: 'ungrouped' };
const UNGROUPED: TranscriptConfig = { toolCallDensity: 'ungrouped', thinking: 'ungrouped' };

const KEY = {
  enter: '\r',
  ctrlO: '\u000F',
  previousMessage: '\u001B[1;5A',
  nextMessage: '\u001B[1;5B',
} as const;

function startupInput(host: Host, transcript: TranscriptConfig): KimiTUIStartupInput {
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
      disablePasteBurst: true,
      editorCommand: null,
      notifications: { enabled: true, condition: 'always' },
      upgrade: { autoInstall: true },
      transcript,
      statusLine: { items: null, command: null },
      tuiMode: host === 'main' ? 'regular' : 'fullscreen',
    },
    tuiDom: host === 'dom',
    version: '0.0.0-test',
    workDir: '/tmp/proj-a',
  };
}

function fakeSession(overrides: Record<string, unknown>) {
  const listeners = new Set<(event: Event) => void>();
  return {
    id: 'ses-1',
    workDir: '/tmp/proj-a',
    model: 'k2',
    summary: { title: null },
    listeners,
    onEvent: (listener: (event: Event) => void) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    prompt: async () => {},
    predictNextPrompt: async () => null,
    getStatus: async () => ({
      model: 'k2',
      thinkingEffort: 'off',
      permission: 'manual',
      planMode: false,
      contextTokens: 0,
      maxContextTokens: 100,
      contextUsage: 0,
    }),
    getGoal: async () => ({ goal: null }),
    getCronTasks: async () => ({ tasks: [] }),
    getEnvironment: async () => ({ environmentId: 'local' }),
    listEnvironments: async () => ({ environments: [] }),
    getEnvironmentState: async () => ({ environmentId: 'local', type: 'local', status: 'ready' }),
    getResumeState: () => ({
      sessionMetadata: {},
      agents: { main: { ...baseAgentState([]), userTurnCount: 0 } },
    }),
    getPlan: async (): Promise<unknown> => null,
    listMcpServers: async (): Promise<unknown[]> => [],
    listSkills: async () => [],
    listPlugins: async () => [],
    setApprovalHandler: () => {},
    setQuestionHandler: () => {},
    setStaleReloadHandler: () => {},
    setPermission: async () => {},
    setPlanMode: async () => {},
    close: async () => {},
    ...overrides,
  };
}

function fakeHarness(session: unknown, experimental: readonly string[]) {
  return {
    getConfig: async () => ({ models: { k2: { model: 'moonshot-v1', maxContextSize: 100 } }, promptPrediction: { enabled: false } }),
    resolveSessionEnvironment: async () => ({ environmentId: 'local', cwd: undefined }),
    resolveWorkLocation: async (cwd: string) => ({ cwd, projectRoot: cwd, isGitRepo: true }),
    getWorkspaceAdditionalDirs: async () => [],
    getGitStatus: async () => null,
    getGitPullRequest: async () => null,
    onConfigSectionChanged: () => () => {},
    onConfigDiagnosticsChanged: () => () => {},
    createSession: async () => session,
    listSessions: async () => [],
    listSessionsPage: async () => ({ items: [], nextCursor: undefined }),
    close: async () => {},
    track: () => {},
    trackWithContext: () => {},
    setTelemetryContext: () => {},
    interactiveAgentId: 'main',
    withInteractiveAgent: (_agentId: string, run: () => unknown) => run(),
    getExperimentalFeatures: async () => experimental.map((id) => ({ id, enabled: true })),
    auth: {
      status: async () => ({ providers: [{ providerName: 'managed:kimi-code', hasToken: true }] }),
    },
  };
}

interface XtermCell {
  getChars(): string;
  getWidth(): number;
  getFgColorMode(): number;
  getFgColor(): number;
  getBgColorMode(): number;
  getBgColor(): number;
  isBold(): number;
  isDim(): number;
  isItalic(): number;
  isUnderline(): number;
  isBlink(): number;
  isInverse(): number;
  isInvisible(): number;
  isStrikethrough(): number;
  readonly fg: number;
  readonly extended: { readonly urlId: number };
}

interface XtermBuffer {
  readonly length: number;
  readonly viewportY: number;
  getLine(
    y: number,
  ): { readonly length: number; getCell(x: number): XtermCell | undefined } | undefined;
}

interface HeadlessXterm {
  readonly options: { scrollback: number };
  readonly buffer: { readonly active: XtermBuffer };
  readonly _core: {
    readonly _oscLinkService: {
      getLinkData(urlId: number): { readonly uri: string } | undefined;
    };
  };
}

function headless(terminal: VirtualTerminal): HeadlessXterm {
  return (terminal as unknown as { xterm: HeadlessXterm }).xterm;
}

function activeBuffer(terminal: VirtualTerminal): XtermBuffer {
  return headless(terminal).buffer.active;
}

function linkOf(terminal: VirtualTerminal, cell: XtermCell): string {
  const { urlId } = cell.extended;
  if (urlId === 0) return '';
  const link = headless(terminal)._core._oscLinkService.getLinkData(urlId);
  return link === undefined ? '' : `link=${link.uri}`;
}

function styleOf(cell: XtermCell, link: string): string {
  const flags = [
    cell.isBold() ? 'bold' : '',
    cell.isDim() ? 'dim' : '',
    cell.isItalic() ? 'italic' : '',
    cell.fg & SGR_UNDERLINE ? 'underline' : '',
    cell.isBlink() ? 'blink' : '',
    cell.isInverse() ? 'inverse' : '',
    cell.isInvisible() ? 'invisible' : '',
    cell.isStrikethrough() ? 'strikethrough' : '',
  ].filter(Boolean);
  return [
    colorOf('fg', cell.getFgColorMode(), cell.getFgColor()),
    colorOf('bg', cell.getBgColorMode(), cell.getBgColor()),
    ...flags,
    link,
  ]
    .filter(Boolean)
    .join(' ');
}

function colorOf(layer: 'fg' | 'bg', mode: number, value: number): string {
  switch (mode >>> 24) {
    case 1:
      return `${layer}=16:${value}`;
    case 2:
      return `${layer}=256:${value}`;
    case 3:
      return `${layer}=#${value.toString(16).padStart(6, '0')}`;
    default:
      return '';
  }
}

function readCells(terminal: VirtualTerminal, from: number, to: number): Cell[][] {
  const buffer = activeBuffer(terminal);
  const rows: Cell[][] = [];
  for (let y = from; y < to; y++) {
    const line = buffer.getLine(y);
    const row: Cell[] = [];
    for (let x = 0; x < (line?.length ?? 0); x++) {
      const cell = line?.getCell(x);
      if (cell === undefined) break;
      const width = cell.getWidth();
      row.push({
        chars: cell.getChars() || (width === 0 ? '' : ' '),
        width,
        style: styleOf(cell, linkOf(terminal, cell)),
      });
    }
    rows.push(row);
  }
  return rows;
}

export async function checkCellReads(): Promise<void> {
  const terminal = new VirtualTerminal(4, 2);
  terminal.write(`\u001B[4mU\u001B[24m\r\n\u001B]8;;${CHECK_LINK}\u0007L\u001B]8;;\u0007`);
  await terminal.flush();
  const reads = [
    { what: 'an SGR underlined cell, read from cell.fg', row: 0, style: 'underline' },
    {
      what: 'a cell in an OSC 8 link, read from _oscLinkService.getLinkData',
      row: 1,
      style: `link=${CHECK_LINK}`,
    },
  ];
  const problems = reads.flatMap(({ what, row, style }) => {
    let read: string;
    try {
      read = readCells(terminal, row, row + 1)[0]?.[0]?.style ?? '';
    } catch (error) {
      read = String(error);
    }
    return read === style ? [] : [`${what}: expected "${style}", read "${read}"`];
  });
  if (problems.length > 0) {
    throw new Error(
      `the screen diff cannot read underline and links from the xterm in this checkout:\n${problems.join('\n')}`,
    );
  }
}

function rowText(row: readonly Cell[]): string {
  return row.map((cell) => cell.chars).join('');
}

function locate(
  rows: readonly (readonly Cell[])[],
  text: string,
): { x: number; y: number } | undefined {
  for (const [y, row] of rows.entries()) {
    let line = '';
    const columns: number[] = [];
    for (const [x, cell] of row.entries()) {
      for (let index = 0; index < cell.chars.length; index++) columns.push(x);
      line += cell.chars;
    }
    const at = line.indexOf(text);
    if (at !== -1) return { x: columns[at] ?? 0, y };
  }
  return undefined;
}

export async function playScenario(scenario: Scenario, options: PlayOptions): Promise<void> {
  vi.useFakeTimers({ now: FIXED_NOW });
  const hostClock = vi
    .spyOn(hostPerformance, 'now')
    .mockImplementation(performance.now.bind(performance));
  const random = vi.spyOn(Math, 'random').mockReturnValue(0);
  const previousLevel = chalk.level;
  chalk.level = 3;
  setCapabilities({ images: null, trueColor: true, hyperlinks: true });
  const session = fakeSession(scenario.session?.() ?? {});
  const tui = new KimiTUI(
    fakeHarness(session, scenario.experimental ?? []) as never,
    startupInput(options.host, scenario.transcript ?? COMPACT),
  ) as unknown as TuiInternals;
  const { state } = tui;
  let columns = options.columns;
  const rowCount = options.rows ?? scenario.rows ?? 30;
  const terminal = new VirtualTerminal(columns, rowCount);
  headless(terminal).options.scrollback = MAIN_SCROLLBACK;
  (state.ui as { terminal: Terminal }).terminal = terminal;
  for (const method of ['write', 'setProgress', 'setTitle'] as const) {
    vi.spyOn(state.terminal, method).mockImplementation(() => {});
  }
  tui.persistInputHistory = async () => {};
  const mouse = options.host !== 'main';

  const settle = async (ms = SETTLE_MS): Promise<void> => {
    await vi.advanceTimersByTimeAsync(ms);
    const flushed = terminal.flush();
    await vi.advanceTimersByTimeAsync(1);
    await flushed;
  };
  const cells = (): Cell[][] => {
    const buffer = activeBuffer(terminal);
    if (mouse) return readCells(terminal, buffer.viewportY, buffer.viewportY + rowCount);
    if (buffer.length >= rowCount + MAIN_SCROLLBACK) {
      throw new Error(
        `the scrollback is full at ${buffer.length} lines, so its oldest lines may be gone; raise MAIN_SCROLLBACK`,
      );
    }
    return readCells(terminal, 0, buffer.length);
  };
  const viewport = (): Cell[][] => {
    const buffer = activeBuffer(terminal);
    return readCells(terminal, buffer.viewportY, buffer.viewportY + rowCount);
  };
  const target = (text: string): { x: number; y: number } => {
    const found = locate(viewport(), text);
    if (found === undefined) {
      throw new Error(`"${text}" is not on screen:\n${viewport().map(rowText).join('\n')}`);
    }
    return found;
  };
  const send = async (data: string): Promise<void> => {
    terminal.sendInput(data);
    await settle();
  };
  const sgr = (button: number, x: number, y: number, release = false): string =>
    `\u001B[<${button};${x + 1};${y + 1}${release ? 'm' : 'M'}`;

  const registry = new Map<string, Record<string, unknown>>();

  const screen: Screen = {
    tui,
    state,
    session,
    get columns() {
      return columns;
    },
    emit: async (...events) => {
      for (const event of events) {
        const expanded = expandSubagentFixtures(event, registry, session.id);
        for (const next of expanded) {
          for (const listener of session.listeners) {
            listener({ agentId: 'main', sessionId: session.id, ...next } as unknown as Event);
          }
        }
      }
      await settle();
    },
    type: (text) => send(text),
    press: (keys) => send(keys),
    submit: async (text) => {
      terminal.sendInput(text);
      await send(KEY.enter);
    },
    add: async (component) => {
      state.transcriptContainer.addChild(component);
      state.ui.requestRender();
      await settle();
    },
    click: async (text) => {
      if (!mouse) return;
      const { x, y } = target(text);
      terminal.sendInput(sgr(0, x, y));
      await send(sgr(0, x, y, true));
    },
    hover: async (text) => {
      if (!mouse) return;
      const { x, y } = target(text);
      await send(sgr(35, x, y));
    },
    wheel: async (direction, notches) => {
      if (!mouse) return;
      for (let notch = 0; notch < notches; notch++)
        terminal.sendInput(sgr(direction === 'up' ? 64 : 65, 2, 2));
      await settle();
    },
    drag: async (from, to) => {
      if (!mouse) return;
      const start = target(from);
      const end = target(to);
      terminal.sendInput(sgr(0, start.x, start.y));
      await settle();
      terminal.sendInput(sgr(32, end.x + to.length - 1, end.y));
      await settle();
      await send(sgr(0, end.x + to.length - 1, end.y, true));
    },
    resize: async (next) => {
      columns = next;
      terminal.resize(next, rowCount);
      await settle();
    },
    checkpoint: async (label) => {
      state.ui.requestRender();
      await settle();
      await options.onCheckpoint(label, screen);
    },
    rows: () => viewport().map((row) => rowText(row).trimEnd()),
    cells,
  };

  try {
    state.ui.start();
    await tui.init();
    await tui.setSession(session);
    await tui.syncRuntimeState(session);
    state.appState.sessionId = session.id;
    tui.sessionEventHandler.startSubscription();
    mountFooter(state);
    setEditorSlot(state, state.editor);
    state.ui.setFocus(state.editor);
    await settle();
    await scenario.play(screen);
  } finally {
    state.ui.stop();
    setExperimentalFeatures([]);
    chalk.level = previousLevel;
    random.mockRestore();
    hostClock.mockRestore();
    vi.clearAllTimers();
    vi.useRealTimers();
  }
}

const turn = (turnId: number, origin: Record<string, unknown> = { kind: 'user' }) => [
  { type: 'turn.started', turnId, origin },
  { type: 'turn.step.started', turnId, step: 1 },
];
const endTurn = (turnId: number) => [
  { type: 'turn.step.completed', turnId, step: 1 },
  { type: 'turn.ended', turnId, reason: 'completed', continuation: 'none' },
];
const think = (turnId: number, delta: string) => ({ type: 'thinking.delta', turnId, delta });
const say = (turnId: number, delta: string) => ({ type: 'assistant.delta', turnId, delta });
const call = (
  turnId: number,
  toolCallId: string,
  name: string,
  args: Record<string, unknown> = {},
  extra: Record<string, unknown> = {},
) => ({
  type: 'tool.call.started',
  turnId,
  toolCallId,
  name,
  args,
  ...extra,
});
const result = (turnId: number, toolCallId: string, output: string, isError = false) => ({
  type: 'tool.result',
  turnId,
  toolCallId,
  output,
  isError,
});
const progress = (
  turnId: number,
  toolCallId: string,
  fields: Record<string, unknown>,
  output?: string,
) => ({
  type: 'tool.updated',
  turnId,
  toolCallId,
  status: 'running',
  detached: false,
  fields,
  ...(output === undefined ? {} : { output: { text: output } }),
});
const lines = (count: number, line: (index: number) => string): string =>
  Array.from({ length: count }, (_, index) => line(index)).join('\n');

const MARKDOWN = [
  '# Heading',
  '',
  'Some **bold** text, `code`, and a [link](https://example.com).',
  '',
  '- item one',
  '- item two',
  '',
  '> a quote',
  '',
  '```ts',
  'const x: number = 1;',
  '```',
  '',
  '| a | b |',
  '|---|---|',
  '| 1 | 2 |',
  '',
  '```mermaid',
  'graph TD',
  '  A --> B',
  '```',
  '',
  'Done.',
].join('\n');

const GOAL = {
  goalId: 'g1',
  objective: 'Fix the parser',
  status: 'active',
  turnsUsed: 2,
  tokensUsed: 1500,
  wallClockMs: 65_000,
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

type ToolCase = (turnId: number) => SessionEvent[];

const subagent = (
  turnId: number,
  parent: string,
  id: string,
  description: string,
): SessionEvent[] => [
  call(turnId, parent, 'Agent', { description, prompt: 'review', subagent_type: 'coder' }),
  {
    type: 'subagent.spawned',
    subagentId: id,
    subagentName: 'coder',
    parentToolCallId: parent,
    description,
    runInBackground: false,
  },
  { type: 'subagent.started', subagentId: id },
];

const FINISHED_TOOLS: Readonly<Record<string, ToolCase>> = {
  bash: (t) => [
    call(t, 'bash', 'Bash', { command: 'seq 3' }),
    progress(t, 'bash', {}, '1\n2\n'),
    result(t, 'bash', '1\n2\n3'),
  ],
  'bash error': (t) => [
    call(t, 'bash-error', 'Bash', { command: 'false' }),
    result(t, 'bash-error', 'boom\nexit 1', true),
  ],
  read: (t) => [call(t, 'read', 'Read', { path: 'a.ts' }), result(t, 'read', '1\tone\n2\ttwo')],
  'read three': (t) => [
    call(t, 'read-a', 'Read', { path: 'a.ts' }),
    call(t, 'read-b', 'Read', { path: 'b.ts' }),
    call(t, 'read-c', 'Read', { path: 'c.ts' }),
    result(t, 'read-a', '1\tone'),
    result(t, 'read-b', 'no such file', true),
    result(t, 'read-c', '1\ttwo'),
  ],
  grep: (t) => [
    call(t, 'grep', 'Grep', { pattern: 'foo' }),
    result(t, 'grep', 'a.ts:1:foo\nb.ts:2:foo'),
  ],
  glob: (t) => [call(t, 'glob', 'Glob', { pattern: '*.ts' }), result(t, 'glob', 'a.ts\nb.ts')],
  fetch: (t) => [
    call(t, 'fetch', 'FetchURL', { url: 'https://example.com' }),
    result(t, 'fetch', 'Example Domain\nbody'),
  ],
  search: (t) => [
    call(t, 'search', 'WebSearch', { query: 'kimi' }),
    result(t, 'search', '1. result one\n2. result two'),
  ],
  think: (t) => [call(t, 'think', 'Think', { thought: 'pondering' }), result(t, 'think', 'ok')],
  edit: (t) => [
    call(t, 'edit', 'Edit', {
      file_path: 'a.ts',
      old_string: 'const a = 1;\nconst b = 2;',
      new_string: 'const a = 2;\nconst b = 2;\nconst c = 3;',
    }),
    result(t, 'edit', 'Edited a.ts'),
  ],
  write: (t) => [
    call(t, 'write', 'Write', {
      file_path: 'b.ts',
      content: lines(12, (index) => `line ${index}`),
    }),
    result(t, 'write', 'Wrote b.ts'),
  ],
  'create goal': (t) => [
    call(t, 'create-goal', 'CreateGoal', { objective: 'Ship it' }),
    result(t, 'create-goal', 'Goal created'),
  ],
  'goal budget': (t) => [
    call(t, 'budget', 'SetGoalBudget', { value: 10, unit: 'turns' }),
    result(t, 'budget', 'ok'),
  ],
  'wait for': (t) => [
    call(t, 'wait', 'WaitFor', { task_id: 'task-1' }),
    result(t, 'wait', 'status: completed\noutput'),
  ],
  'read media': (t) => [
    call(t, 'media', 'ReadMediaFile', { path: 'a.png' }),
    result(t, 'media', 'image/png 10x10'),
  ],
  todo: (t) => [
    call(t, 'todo', 'TodoList', {
      todos: [
        { title: 'one', status: 'done' },
        { title: 'two', status: 'in_progress' },
      ],
    }),
    result(t, 'todo', 'ok'),
  ],
  question: (t) => [
    call(t, 'question', 'AskUserQuestion', {
      questions: [{ question: 'Which?', options: [{ label: 'A' }, { label: 'B' }] }],
    }),
    result(t, 'question', JSON.stringify({ answers: { 'Which?': 'A' } })),
  ],
  notify: (t) => [
    call(t, 'notify', 'NotifyUser', { message: 'Hello **user**' }),
    result(t, 'notify', 'displayed'),
  ],
  'enter plan': (t) => [call(t, 'enter-plan', 'EnterPlanMode', {}), result(t, 'enter-plan', 'ok')],
  'exit plan': (t) => [
    call(t, 'exit-plan', 'ExitPlanMode', { plan: '# Plan\n\n- step one\n- step two' }),
    result(t, 'exit-plan', 'Plan approved'),
  ],
  'agent done': (t) => [
    ...subagent(t, 'agent-done', 'sub-done', 'Review A'),
    { type: 'subagent.completed', subagentId: 'sub-done', resultSummary: 'All good.' },
    result(t, 'agent-done', 'agent_id: sub-done\nAll good.'),
  ],
  mcp: (t) => [
    call(t, 'mcp', 'mcp__docs__search', { q: 'x' }),
    result(
      t,
      'mcp',
      lines(20, (index) => `row ${index}`),
    ),
  ],
};

const LIVE_TOOLS: Readonly<Record<string, ToolCase>> = {
  'bash live': (t) => [
    call(t, 'bash-live', 'Bash', { command: 'seq 30' }),
    progress(t, 'bash-live', {}, '1\n2\n3\n'),
  ],
  'write streaming': (t) => [
    {
      type: 'tool.call.delta',
      turnId: t,
      toolCallId: 'write-live',
      name: 'Write',
      argumentsPart: '{"file_path":"b.ts","content":"line 1\\nline 2\\nline',
    },
  ],
  progress: (t) => [
    call(t, 'deploy', 'Deploy', {}),
    progress(t, 'deploy', { status: 'Uploading files' }),
  ],
  'truncated args': (t) => [call(t, 'truncated', 'Write', {}, { truncated: true })],
  agent: (t) => [
    ...subagent(t, 'agent-live', 'sub-live', 'Review B'),
    { agentId: 'sub-live', turnId: 1, type: 'thinking.delta', delta: 'Which file first?' },
    { agentId: 'sub-live', turnId: 1, type: 'assistant.delta', delta: 'Running the tests.' },
    {
      agentId: 'sub-live',
      turnId: 1,
      type: 'tool.call.started',
      toolCallId: 'sub-bash',
      name: 'Bash',
      args: { command: 'npm test' },
    },
    {
      agentId: 'sub-live',
      turnId: 1,
      type: 'tool.result',
      toolCallId: 'sub-bash',
      output: '3 passed',
      isError: false,
    },
    {
      agentId: 'sub-live',
      type: 'hook.result',
      hookEvent: 'PostToolUse',
      content: 'Formatting fixed.',
    },
  ],
  'two agents': (t) => [
    ...subagent(t, 'agent-c', 'sub-c', 'Review C'),
    ...subagent(t, 'agent-d', 'sub-d', 'Review D'),
  ],
};

interface ToolClicks {
  readonly finished: readonly string[];
  readonly live: readonly string[];
}

function playTools(clicks: ToolClicks): (screen: Screen) => Promise<void> {
  const finished = Object.entries(FINISHED_TOOLS);
  const half = Math.ceil(finished.length / 2);
  return async (screen) => {
    let turnId = 0;
    const phase = async (
      name: string,
      cases: [string, ToolCase][],
      live: boolean,
      targets: readonly string[],
    ) => {
      for (const [label, events] of cases) {
        turnId++;
        await screen.emit(
          ...turn(turnId),
          say(turnId, `Checking ${label}.`),
          ...events(turnId),
          ...endTurn(turnId),
        );
      }
      if (live) {
        turnId++;
        await screen.emit(
          ...turn(turnId),
          say(turnId, 'Still running.'),
          ...Object.values(LIVE_TOOLS).flatMap((events) => events(turnId)),
        );
      }
      await screen.checkpoint(`${name} cards`);
      for (const text of targets) {
        await screen.click(text);
        await screen.checkpoint(`${name} clicked ${text}`);
      }
      await screen.press(KEY.ctrlO);
      await screen.checkpoint(`${name} expanded`);
      for (let page = 1; page <= 8; page++) {
        await screen.wheel('up', 10);
        await screen.checkpoint(`${name} scrolled ${page}`);
      }
      await screen.press(KEY.ctrlO);
      await screen.checkpoint(`${name} collapsed`);
      await screen.wheel('down', 200);
    };
    await phase('finished', finished.slice(0, half), false, clicks.finished);
    await phase('live', finished.slice(half), true, clicks.live);
  };
}

async function playLongHistory(screen: Screen): Promise<void> {
  for (let index = 1; index <= 3; index++) {
    await screen.submit(`question number ${index} with enough words`);
    await screen.emit(
      ...turn(index),
      say(
        index,
        lines(12, (line) => `answer ${index} line ${line}`),
      ),
      ...endTurn(index),
    );
  }
  await screen.checkpoint('bottom');
  await screen.wheel('up', 6);
  await screen.checkpoint('scrolled up');
  await screen.drag('answer 2 line 9', 'answer 3 line 1');
  await screen.checkpoint('selected');
  await screen.click('Jump to bottom');
  await screen.checkpoint('jumped');
  await screen.resize(screen.columns + 30);
  await screen.checkpoint('wider');
  await screen.resize(Math.max(30, screen.columns - 50));
  await screen.checkpoint('narrower');
}

async function playMessageJumps(screen: Screen): Promise<void> {
  for (let index = 1; index <= 4; index++) {
    await screen.submit(`question number ${index} with enough words`);
    await screen.emit(
      ...turn(index),
      think(index, `Thinking about question ${index}.`),
      call(index, `seq-${index}`, 'Bash', { command: `seq ${index + 2}` }),
      result(
        index,
        `seq-${index}`,
        lines(index + 2, (line) => String(line + 1)),
      ),
      say(
        index,
        lines(6, (line) => `answer ${index} line ${line}`),
      ),
      ...endTurn(index),
    );
  }
  await screen.type('draft');
  for (const [key, name] of [
    [KEY.previousMessage, 'previous'],
    [KEY.nextMessage, 'next'],
  ] as const) {
    for (let press = 1; press <= 9; press++) {
      await screen.press(key);
      await screen.checkpoint(`${name} ${press}`);
    }
  }
}

export const SCENARIOS: readonly Scenario[] = [
  {
    name: 'startup',
    async play(screen) {
      await screen.checkpoint('idle');
    },
  },
  {
    name: 'input latency',
    async play(screen) {
      installInputLatencyProbe(screen.state.ui);
      await screen.type('a');
      await screen.checkpoint('typed');
    },
  },
  {
    name: 'welcome and banner',
    async play(screen) {
      screen.tui.renderWelcome();
      screen.state.appState.banner = {
        tag: 'New',
        mainText: 'Banner main text',
        subText: 'Banner sub text',
      } as never;
      screen.tui.renderBanner();
      await screen.checkpoint('startup');
      await screen.resize(screen.columns + 30);
      await screen.checkpoint('wider');
      await screen.resize(Math.max(30, screen.columns - 50));
      await screen.checkpoint('narrower');
    },
  },
  {
    name: 'conversation',
    async play(screen) {
      await screen.submit('hello **world** from the user');
      await screen.emit(
        ...turn(1),
        think(1, 'Thinking about **it**.\nSecond line of thought.\nThird line.'),
      );
      await screen.checkpoint('thinking live');
      await screen.emit(say(1, MARKDOWN));
      await screen.checkpoint('streaming');
      await screen.emit(...endTurn(1));
      await screen.checkpoint('turn ended');
      await screen.press(KEY.ctrlO);
      await screen.checkpoint('ctrl-o');
      await screen.press(KEY.ctrlO);
      await screen.hover('Copy Source');
      await screen.checkpoint('hover');
      await screen.wheel('up', 5);
      await screen.checkpoint('scrolled up');
      await screen.wheel('up', 40);
      await screen.checkpoint('scrolled to the top');
      await screen.wheel('down', 50);
      await screen.resize(screen.columns + 30);
      await screen.checkpoint('wider');
      await screen.resize(Math.max(30, screen.columns - 50));
      await screen.checkpoint('narrower');
    },
  },
  {
    name: 'thinking ungrouped',
    transcript: UNGROUPED,
    async play(screen) {
      await screen.submit('think it through');
      await screen.emit(
        ...turn(1),
        think(1, 'Thinking about **it**.\nSecond line of thought.\nThird line.\nFourth line.'),
      );
      await screen.checkpoint('thinking live');
      await screen.press(KEY.ctrlO);
      await screen.checkpoint('thinking live expanded');
      await screen.press(KEY.ctrlO);
      await screen.emit(say(1, 'Just a plain reply.'), ...endTurn(1));
      await screen.checkpoint('turn ended');
      await screen.press(KEY.ctrlO);
      await screen.checkpoint('thinking expanded');
    },
  },
  {
    name: 'mermaid next to prose',
    transcript: UNGROUPED,
    async play(screen) {
      await screen.emit(
        ...turn(1),
        say(1, 'Before the chart\n```mermaid\ngraph TD\n  A --> B\n```\nAfter the chart'),
        ...endTurn(1),
      );
      await screen.checkpoint('rendered');
      await screen.click('Copy Source');
      await screen.checkpoint('copied');
    },
  },
  {
    name: 'tools compact',
    experimental: ['notify_user'],
    rows: 40,
    play: playTools({
      finished: ['Read 3 files', 'Edit a.ts'],
      live: ['Running 1 command', 'Bash seq 30', 'Deploy'],
    }),
  },
  {
    name: 'tools balanced',
    transcript: BALANCED,
    experimental: ['notify_user'],
    rows: 40,
    play: playTools({
      finished: ['Read 3 files', 'Edit a.ts'],
      live: ['Bash seq 30', 'docs: search'],
    }),
  },
  {
    name: 'tools detailed',
    transcript: DETAILED,
    experimental: ['notify_user'],
    rows: 40,
    play: playTools({
      finished: ['Search web', 'Used Write'],
      live: ['Running a command', 'Using Deploy'],
    }),
  },
  {
    name: 'tools ungrouped',
    transcript: UNGROUPED,
    experimental: ['notify_user'],
    rows: 40,
    play: playTools({
      finished: ['Used WebSearch', 'Used Write'],
      live: ['Running a command', 'Using Deploy'],
    }),
  },
  {
    name: 'step summary',
    transcript: UNGROUPED,
    async play(screen) {
      await screen.submit('do many steps');
      const events: SessionEvent[] = [...turn(1)];
      for (let step = 1; step <= 34; step++) {
        events.push(
          { type: 'turn.step.started', turnId: 1, step },
          call(1, `step-${step}`, 'Think', { thought: `t${step}` }),
          result(1, `step-${step}`, 'ok'),
        );
      }
      await screen.emit(...events);
      await screen.checkpoint('folded');
      await screen.wheel('up', 40);
      await screen.checkpoint('scrolled to the summary');
    },
  },
  {
    name: 'notices',
    transcript: UNGROUPED,
    async play(screen) {
      await screen.emit(
        { type: 'warning', message: 'A warning.' },
        { type: 'error', code: 'internal', message: 'Something broke.' },
      );
      screen.tui.showNotice('Notice title', 'Notice detail');
      screen.tui.showStatus('Plain status', 'success');
      await screen.emit(
        ...turn(1),
        { type: 'hook.result', turnId: 1, hookEvent: 'PostToolUse', content: 'Formatting fixed.' },
        {
          type: 'hook.result',
          turnId: 1,
          hookEvent: 'Stop',
          content: 'Run tests first.',
          blocked: true,
        },
        {
          type: 'mcp.server.status',
          server: { name: 'docs', transport: 'stdio', status: 'pending', toolCount: 0 },
        },
      );
      await screen.checkpoint('mcp connecting');
      await screen.emit({
        type: 'mcp.server.status',
        server: { name: 'docs', transport: 'stdio', status: 'connected', toolCount: 1 },
      });
      await screen.checkpoint('mcp connected');
      await screen.emit({
        type: 'skill.activated',
        activationId: 'act-1',
        skillName: 'review',
        skillArgs: 'src/',
        trigger: 'model-tool',
      });
      await screen.checkpoint('skill');
      await screen.emit({ type: 'compaction.started', trigger: 'manual' });
      await screen.checkpoint('compacting');
      await screen.emit({
        type: 'compaction.completed',
        result: {
          summary: 'What happened so far.',
          compactedCount: 3,
          tokensBefore: 5000,
          tokensAfter: 1000,
        },
      });
      await screen.checkpoint('compacted');
      await screen.resize(screen.columns + 30);
      await screen.checkpoint('wider');
    },
  },
  {
    name: 'activity',
    async play(screen) {
      await screen.emit({
        type: 'skill.activated',
        activationId: 'act-1',
        skillName: 'review',
        skillArgs: 'src/',
        trigger: 'user-slash',
      });
      await screen.emit(
        ...turn(1),
        {
          type: 'plugin_command.activated',
          activationId: 'act-2',
          pluginId: 'demo',
          commandName: 'deploy',
          commandArgs: 'to staging',
          trigger: 'user-slash',
        },
        call(1, 'bg', 'Agent', {
          description: 'Bg review',
          prompt: 'a',
          subagent_type: 'coder',
          run_in_background: true,
        }),
        {
          type: 'subagent.spawned',
          subagentId: 'sub-bg',
          subagentName: 'coder',
          parentToolCallId: 'bg',
          description: 'Bg review',
          runInBackground: true,
          taskId: 'task-bg',
        },
        result(1, 'bg', 'task_id: task-bg\nstatus: running'),
        { type: 'subagent.completed', subagentId: 'sub-bg', resultSummary: 'Background done.' },
        {
          type: 'background.task.started',
          info: {
            kind: 'process',
            taskId: 't1',
            status: 'running',
            description: 'job t1',
            startedAt: 0,
            endedAt: null,
            exitCode: null,
          },
        },
        {
          type: 'background.task.terminated',
          info: {
            kind: 'process',
            taskId: 't1',
            status: 'completed',
            description: 'job t1',
            startedAt: 0,
            endedAt: 1,
            exitCode: 0,
          },
        },
        ...endTurn(1),
      );
      const cron = {
        kind: 'cron_job',
        jobId: 'deadbeef',
        cron: '* * * * *',
        recurring: true,
        coalescedCount: 1,
        stale: false,
      };
      await screen.emit(...turn(2, cron), {
        type: 'cron.fired',
        origin: cron,
        prompt: 'Remind me',
      });
      await screen.checkpoint('events');
      await screen.click('Bg review');
      await screen.checkpoint('clicked');
    },
  },
  {
    name: 'swarm',
    async play(screen) {
      await screen.add(new SwarmModeMarkerComponent('active'));
      await screen.emit(
        ...turn(1),
        {
          turnId: 1,
          toolCallId: 'swarm',
          name: 'AgentSwarm',
          type: 'tool.call.delta',
          argumentsPart: '{"description":"Review files","items":["a.ts",',
        },
        call(1, 'swarm', 'AgentSwarm', {
          description: 'Review files',
          prompt_template: 'Review {{item}}',
          items: ['a.ts', 'b.ts'],
        }),
        ...[1, 2].flatMap((index) => [
          {
            type: 'subagent.spawned',
            subagentId: `swarm-${index}`,
            subagentName: 'coder',
            parentToolCallId: 'swarm',
            description: 'Review',
            swarmIndex: index,
            runInBackground: false,
          },
          { type: 'subagent.started', subagentId: `swarm-${index}` },
        ]),
        { type: 'subagent.completed', subagentId: 'swarm-1', resultSummary: 'Nothing wrong in a.' },
      );
      await screen.checkpoint('running');
      await screen.emit(
        { type: 'subagent.completed', subagentId: 'swarm-2', resultSummary: 'Nothing wrong in b.' },
        result(1, 'swarm', 'done'),
        ...endTurn(1),
      );
      await screen.checkpoint('done');
    },
  },
  {
    name: 'goal',
    session: () => ({ getGoal: async () => ({ goal: GOAL }) }),
    async play(screen) {
      await screen.add(new GoalSetMessageComponent());
      await screen.add(new UpcomingGoalAddedMessageComponent());
      await screen.emit(
        {
          type: 'goal.updated',
          snapshot: { ...GOAL, status: 'paused' },
          change: { kind: 'lifecycle', status: 'paused', actor: 'user' },
        },
        {
          type: 'goal.updated',
          snapshot: GOAL,
          change: { kind: 'lifecycle', status: 'active', actor: 'user' },
        },
        {
          type: 'goal.updated',
          snapshot: { ...GOAL, status: 'complete' },
          change: { kind: 'completion', status: 'complete' },
        },
        { type: 'goal.updated', snapshot: null },
      );
      screen.tui.appendTranscriptEntry({
        id: 'goal-complete',
        kind: 'assistant',
        renderMode: 'plain',
        content: '✓ Goal complete\nWorked 2 turns',
        goalData: { kind: 'completion' },
      });
      await screen.submit('/goal');
      await screen.checkpoint('markers and status');
    },
  },
  {
    name: 'commands',
    async play(screen) {
      await screen.add(
        new UsagePanelComponent(
          () => ['demo  1.0.0  enabled', 'other 2.0.0  disabled'],
          'primary',
          ' Plugins ',
        ),
      );
      await screen.add(new Spacer(1));
      await screen.add(
        new Markdown(
          '## Kimi WebBridge\n\nInstalled. Run `kimi-webbridge` to start.',
          2,
          0,
          createMarkdownTheme(),
          undefined,
          { ...createMarkdownOptions(), copySource: true },
        ),
      );
      const progressBlock = new WorktreeProgressComponent(() => screen.state.ui.requestRender());
      await screen.add(progressBlock);
      progressBlock.update({
        phase: 'creating',
        name: 'feat',
        rows: [
          { step: 'check', status: 'done', sourceDir: '/tmp/proj-a' },
          { step: 'add', status: 'running', path: '/tmp/wt', head: 'abc123' },
        ],
      });
      await screen.checkpoint('worktree creating');
      progressBlock.update({
        phase: 'entered',
        name: 'feat',
        sourceDir: '/tmp/proj-a',
        sourceDirty: false,
      });
      const spinner = screen.tui.showProgressSpinner('Preparing…');
      screen.tui.showLoginAuthorizationPrompt({
        verificationUriComplete: 'https://example.com/device',
        userCode: 'ABCD-1234',
      });
      await screen.add(new ReplayTurnBoundaryComponent());
      await screen.checkpoint('login');
      spinner.dismiss();
      await screen.checkpoint('spinner dismissed');
    },
  },
  {
    name: 'shell command',
    session: () => {
      const shell = { commandId: '', finish: (_result: unknown) => {} };
      return {
        shell,
        runShellCommand: (_command: string, options: { commandId: string }) => {
          shell.commandId = options.commandId;
          return new Promise((resolve) => (shell.finish = resolve));
        },
        cancelShellCommand: async () => {},
      };
    },
    async play(screen) {
      const { shell } = screen.session as {
        shell: { commandId: string; finish(result: unknown): void };
      };
      await screen.type('!');
      await screen.submit('ls');
      await screen.checkpoint('started');
      await screen.emit({
        type: 'shell.output',
        commandId: shell.commandId,
        update: { kind: 'stdout', text: 'a.ts\nb.ts\n' },
      });
      await screen.checkpoint('output');
      shell.finish({ stdout: 'a.ts\nb.ts\n', stderr: '', isError: false, backgrounded: false });
      await screen.checkpoint('finished');
    },
  },
  { name: 'long history', rows: 20, play: playLongHistory },
  { name: 'message jumps', rows: 20, play: playMessageJumps },
];

function expandSubagentFixtures(
  event: SessionEvent,
  registry: Map<string, Record<string, unknown>>,
  sessionId: string,
): SessionEvent[] {
  return expandSubagentFixturesImpl(event, registry as never, sessionId) as unknown as SessionEvent[];
}
