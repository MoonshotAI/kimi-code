import { Text, type TUI } from '@moonshot-ai/pi-tui';
import type { GoalChange, GoalSnapshot } from '@moonshot-ai/kimi-code-sdk';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { AgentGroupComponent } from '#/tui/components/messages/agent-group';
import { buildGoalMarker } from '#/tui/components/messages/goal-markers';
import { GoalStatusMessageComponent } from '#/tui/components/messages/goal-panel';
import { ReadGroupComponent } from '#/tui/components/messages/read-group';
import { ShellRunComponent } from '#/tui/components/messages/shell-run';
import { ThinkingComponent } from '#/tui/components/messages/thinking';
import { ToolCallComponent } from '#/tui/components/messages/tool-call';
import { TruncatedHeaderLine } from '#/tui/components/messages/truncated-header-line';
import { UsagePanelComponent, usageBar } from '#/tui/components/messages/usage-panel';
import { UserMessageComponent } from '#/tui/components/messages/user-message';
import { setEditorSlot } from '#/tui/tui-state';

import { drag, settle, showOnDomHost, type Screen, type Shown } from '../../helpers/element-parity';
import { showMessages } from '../../helpers/message-parity';
import {
  approvalPanel,
  choicePicker,
  effortSelector,
  experiments,
  feedbackDialog,
  goalManager,
  questionDialog,
  queuePane,
  registryDialog,
  sessionPicker,
  undoSelector,
  worktreeForm,
  worktreePanel,
} from '../../helpers/panels';

const copies = vi.hoisted(() => [] as string[]);

vi.mock('#/utils/clipboard/clipboard-text', async (importOriginal) => ({
  ...(await importOriginal<typeof import('#/utils/clipboard/clipboard-text')>()),
  copyTextToClipboard: async (text: string) => {
    copies.push(text);
    return 'native' as const;
  },
}));

const activeScreens: Screen[] = [];

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'] });
});

afterEach(() => {
  while (activeScreens.length > 0) activeScreens.pop()?.state.ui.stop();
  copies.length = 0;
  vi.useRealTimers();
});

async function showPanel(make: (ui: TUI) => Shown): Promise<Screen> {
  let shown!: Shown;
  const screen = await showOnDomHost({ render: () => [], invalidate: () => {}, focused: false }, {
    width: 80,
    mount: (state) => {
      shown = make(state.ui);
      setEditorSlot(state, shown);
    },
  });
  activeScreens.push(screen);
  screen.state.ui.setFocus(shown);
  await settle(screen);
  return screen;
}

async function showTranscript(): Promise<Screen> {
  const thinking = new ThinkingComponent('Check how the app starts.\nThen run the tests.');
  thinking.finalize({ known: true, ms: 3_000 });
  const goal = buildGoalMarker({ kind: 'lifecycle', status: 'active' } as GoalChange, false, 'user')!;
  const status = new GoalStatusMessageComponent({
    goalId: 'g1',
    objective: 'Ship the goal status box',
    status: 'active',
    turnsUsed: 7,
    tokensUsed: 128_400,
    wallClockMs: 252_000,
    budget: { turnBudget: null, tokenBudget: null, wallClockBudgetMs: null },
  } as GoalSnapshot);
  const messages = [new Text('Before.', 0, 0), new UserMessageComponent('the question'), thinking, goal, status];
  const screen = await showMessages(messages, { width: 80 });
  activeScreens.push(screen);
  return screen;
}

function readCall(id: string, path: string, output: string): ToolCallComponent {
  const call = new ToolCallComponent({ id, name: 'Read', args: { path } }, undefined);
  call.setResult({ tool_call_id: id, output, is_error: false }, { known: false });
  return call;
}

function agentCall(id: string, description: string, agentName: string): ToolCallComponent {
  const call = new ToolCallComponent({ id, name: 'Agent', args: { description } }, undefined);
  call.onSubagentSpawned({ agentId: `sub_${id}`, agentName, runInBackground: false });
  call.onSubagentStarted({ agentId: `sub_${id}`, agentName, runInBackground: false });
  return call;
}

async function showCards(): Promise<Screen> {
  const reads = new ReadGroupComponent(undefined);
  reads.attach('r1', readCall('r1', 'src/alpha.ts', '1\tone\n2\ttwo\n3\tthree'));
  reads.attach('r2', readCall('r2', 'src/beta.ts', '1\tonly line'));
  const agents = new AgentGroupComponent(undefined);
  const coder = agentCall('b', 'write tests', 'coder');
  coder.onSubagentFailed({ error: 'Model overloaded' });
  agents.attach('a', agentCall('a', 'inspect', 'explore'));
  agents.attach('b', coder);
  const run = new ShellRunComponent(() => {});
  run.appendOutput('built a.js\n');
  const screen = await showMessages([reads, agents, run], { width: 80 });
  activeScreens.push(screen);
  reads.setExpanded(true);
  await settle(screen);
  return screen;
}

async function showToolRows(): Promise<Screen> {
  const screen = await showMessages([new UserMessageComponent('run the checks')], { width: 80 });
  activeScreens.push(screen);
  const { transcriptContainer } = screen.state;
  transcriptContainer.setPresentationOptions({ fullscreen: true, toolCallDensity: 'balanced', thinking: 'grouped' });
  transcriptContainer.addChild(
    new ToolCallComponent(
      { id: 'ls', name: 'Bash', args: { command: 'ls -la' } },
      { tool_call_id: 'ls', output: 'no such file', is_error: true },
      undefined,
      '/work',
    ),
  );
  await settle(screen);
  return screen;
}

async function showSilentAgent(): Promise<Screen> {
  const call = agentCall('s', 'inspect', 'explore');
  call.onSubagentCompleted({ resultSummary: '' });
  const screen = await showMessages([new Text('Before.', 0, 0), call, new Text('After.', 0, 0)], { width: 80 });
  activeScreens.push(screen);
  return screen;
}

async function showBlankHeader(): Promise<Screen> {
  const messages = [new Text('Before.', 0, 0), new TruncatedHeaderLine(''), new Text('After.', 0, 0)];
  const screen = await showMessages(messages, { width: 80 });
  activeScreens.push(screen);
  return screen;
}

async function showUsageBar(): Promise<Screen> {
  const usage = new UsagePanelComponent(() => [[' 5h limit  ', usageBar(0.85), '  85% used']], 'primary');
  const screen = await showMessages([usage], { width: 80 });
  activeScreens.push(screen);
  return screen;
}

function find(screen: Screen, text: string): { x: number; y: number } {
  const rows = screen.vt.getViewport();
  const y = rows.findIndex((row) => row.includes(text));
  if (y < 0) throw new Error(`no "${text}" on the screen:\n${rows.join('\n')}`);
  return { x: rows[y]!.indexOf(text), y };
}

interface Decorated {
  readonly what: string;
  readonly show: () => Promise<Screen>;
  readonly decoration: string;
  readonly text: string;
}

const DECORATED: readonly Decorated[] = [
  { what: 'the marker of a user message', show: showTranscript, decoration: '❯ ', text: 'the question' },
  { what: 'the marker of a thought', show: showTranscript, decoration: '● ', text: 'Check how the app starts.' },
  { what: 'the marker of a goal', show: showTranscript, decoration: '● ', text: 'Goal resumed by the user.' },
  { what: 'the bar in front of a goal objective', show: showTranscript, decoration: '▌ ', text: 'Ship the goal status box' },
  { what: 'the ▶ in front of the title of an approval', show: () => showPanel(approvalPanel), decoration: '▶ ', text: 'Write this file?' },
  { what: 'a line number of a file an approval shows', show: () => showPanel(approvalPanel), decoration: '1  ', text: 'const v0 = 1;' },
  { what: 'the pointer at a choice', show: () => showPanel(choicePicker), decoration: '❯ ', text: 'Choice 0' },
  { what: 'the ? in front of a question', show: () => showPanel(questionDialog), decoration: '? ', text: 'Which runtime?' },
  { what: 'the arrow and the number in front of an answer', show: () => showPanel(questionDialog), decoration: '→ [1] ', text: 'Node' },
  { what: 'the pointer and the number of a queued goal', show: () => showPanel(goalManager), decoration: '❯ 1. ', text: 'Queued goal 1' },
  { what: 'the pointer at a session', show: () => showPanel(sessionPicker), decoration: '❯ ', text: 'First' },
  { what: 'the › in front of the last prompt of a session', show: () => showPanel(sessionPicker), decoration: '› ', text: 'hello' },
  { what: 'the brackets around the current effort', show: () => showPanel(effortSelector), decoration: '[ ', text: 'High' },
  { what: 'the pointer at a worktree', show: () => showPanel(worktreePanel), decoration: '❯ ', text: 'wt-0' },
  { what: 'the pointer at a feature of /lab', show: () => showPanel(experiments), decoration: '❯ ', text: 'Enable all Beta features' },
  { what: 'the pointer at a message to undo', show: () => showPanel(undoSelector), decoration: '❯ ', text: 'hello' },
  { what: 'the pointer at a queued message', show: () => showPanel(queuePane), decoration: '❯ ', text: 'queued 0' },
  { what: 'the marker of a group of file reads', show: showCards, decoration: '● ', text: 'Read 2 files · 4 lines' },
  { what: 'the branch in front of a file a group read', show: showCards, decoration: '├─ ', text: 'src/alpha.ts · 3 lines' },
  { what: 'the marker of a group of agents', show: showCards, decoration: '● ', text: 'Running 2 agents' },
  { what: 'the branch in front of an agent', show: showCards, decoration: '├─ ', text: 'explore · inspect' },
  { what: 'the mark in front of the outcome of an agent', show: showCards, decoration: '✗ ', text: 'Failed' },
];

interface Labeled {
  readonly what: string;
  readonly show: () => Promise<Screen>;
  readonly label: string;
  readonly toward: string;
}

const LABELED: readonly Labeled[] = [
  { what: 'the mark of the current session', show: () => showPanel(sessionPicker), label: '← current', toward: 'Sessions' },
  { what: 'the Apply button of /lab', show: () => showPanel(experiments), label: '[ Apply changes and reload ]', toward: 'Enable all Beta features' },
  { what: 'the title of the worktree form', show: () => showPanel(worktreeForm), label: 'New worktree', toward: 'Leave Name empty' },
  { what: 'a field name of the worktree form', show: () => showPanel(worktreeForm), label: 'Base', toward: 'Leave Name empty' },
  { what: 'a session button of the worktree form', show: () => showPanel(worktreeForm), label: 'Start new', toward: 'Leave Name empty' },
  { what: 'a field name of the registry import', show: () => showPanel(registryDialog), label: 'Bearer token (optional)', toward: 'Paste an api.json URL' },
  { what: 'a field name of the feedback form', show: () => showPanel(feedbackDialog), label: 'Contact (optional)', toward: 'Send feedback' },
  { what: 'the question of the feedback form', show: () => showPanel(feedbackDialog), label: "Tell us what's working", toward: 'Send feedback' },
  { what: 'the tool name of a tool row', show: showToolRows, label: 'Bash', toward: 'run the checks' },
  { what: 'the status of a tool row', show: showToolRows, label: '· failed', toward: 'run the checks' },
  { what: 'the time of a running ! command', show: showCards, label: '(0s)', toward: 'built a.js' },
  { what: 'the hint of a running ! command', show: showCards, label: '(ctrl+b to run in background)', toward: 'built a.js' },
  { what: 'the path in the footer', show: () => showPanel(choicePicker), label: '/tmp/kimi-test', toward: 'Choice 0' },
];

interface Filler {
  readonly what: string;
  readonly show: () => Promise<Screen>;
  readonly at: (screen: Screen) => { x: number; y: number };
  readonly toward: string;
}

function beside(text: string, columns: number, rows = 0): (screen: Screen) => { x: number; y: number } {
  return (screen) => {
    const { x, y } = find(screen, text);
    return { x: x + columns, y: y + rows };
  };
}

const FILLERS: readonly Filler[] = [
  { what: 'the blank preview of an agent that reported nothing', show: showSilentAgent, at: beside('│', 3), toward: 'After.' },
  { what: 'a header line with nothing in it', show: showBlankHeader, at: beside('Before.', 0, 1), toward: 'After.' },
  {
    what: 'the space between the session buttons of the worktree form',
    show: () => showPanel(worktreeForm),
    at: beside('[ Move current ]', '[ Move current ]'.length),
    toward: 'Leave Name empty',
  },
  { what: 'the space after a bar of /usage', show: showUsageBar, at: beside('85% used', -1), toward: '85% used' },
];

describe('decorations, which a drag starts beside', () => {
  it.each(DECORATED)('selects from the text next to $what, without it', async ({ show, decoration, text }) => {
    const screen = await show();
    const { x, y } = find(screen, `${decoration}${text}`);
    const end = { x: x + decoration.length + text.length - 1, y };
    expect(await drag(screen, copies, { x, y }, end)).toEqual({ copied: text, highlighted: [text] });
  });
});

describe('labels and buttons, which no drag starts from', () => {
  it.each(LABELED)('copies nothing from a drag that starts on $what', async ({ show, label, toward }) => {
    const screen = await show();
    expect((await drag(screen, copies, find(screen, label), find(screen, toward))).copied).toBeUndefined();
  });
});

describe('blank fillers, which a press goes through', () => {
  it.each(FILLERS)('starts a selection at the nearest text from a press on $what', async ({ show, at, toward }) => {
    const screen = await show();
    const { x, y } = find(screen, toward);
    const end = { x: x + toward.length - 1, y };
    expect(await drag(screen, copies, at(screen), end)).toEqual({ copied: toward, highlighted: [toward] });
  });
});
