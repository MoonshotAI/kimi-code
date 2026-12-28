import type { ExperimentalFeatureState, ManagedWorkspace, ProviderConfig } from '@moonshot-ai/kimi-code-sdk';
import { visibleWidth, type TUI } from '@moonshot-ai/pi-tui';
import { Box, DOM_ELEMENT, TextBlock } from '@moonshot-ai/pi-tui/dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { ChoicePickerComponent } from '#/tui/components/dialogs/choice-picker';
import { ExperimentsSelectorComponent } from '#/tui/components/dialogs/experiments-selector';
import { HintRow, hintRows, inlineHint, KeyHints } from '#/tui/components/dialogs/key-hints';
import { ProviderManagerComponent } from '#/tui/components/dialogs/provider-manager';
import { QuestionDialogComponent } from '#/tui/components/dialogs/question-dialog';
import { SessionPickerComponent } from '#/tui/components/dialogs/session-picker';
import { WorkspaceSelectorComponent } from '#/tui/components/dialogs/workspace-selector';
import { WorktreePanelComponent } from '#/tui/components/dialogs/worktree-panel';
import { setEditorSlot } from '#/tui/tui-state';

import { drag, dragRows, renderFrameNow, showOnDomHost, type Screen, type Shown } from '../../../helpers/element-parity';
import {
  apiKeyDialog,
  approvalPanel,
  cacheHint,
  choicePicker,
  effortSelector,
  experiments,
  feedbackDialog,
  goalDialog,
  goalManager,
  goalStart,
  helpPanel,
  mcpSelector,
  pluginsPanel,
  previewPicker,
  providerManager,
  questionDialog,
  queuePane,
  registryDialog,
  sessionPicker,
  trustPrompt,
  undoSelector,
  workspaceSelector,
  worktreeForm,
  worktreePanel,
} from '../../../helpers/panels';

const copies = vi.hoisted(() => [] as string[]);

vi.mock('#/utils/clipboard/clipboard-text', async (importOriginal) => ({
  ...(await importOriginal<typeof import('#/utils/clipboard/clipboard-text')>()),
  copyTextToClipboard: async (text: string) => {
    copies.push(text);
    return 'native' as const;
  },
}));

const HEIGHT = 34;
const TAB = '\t';
const SHIFT_TAB = '\u001B[Z';
const DOWN = '\u001B[B';

const activeScreens: Screen[] = [];

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'] });
});

afterEach(() => {
  while (activeScreens.length > 0) activeScreens.pop()?.state.ui.stop();
  copies.length = 0;
  vi.useRealTimers();
});

async function show(make: (ui: TUI) => Shown, width: number, height = HEIGHT): Promise<Screen> {
  let shown!: Shown;
  const screen = await showOnDomHost({ render: () => [], invalidate: () => {}, focused: false }, {
    width,
    height,
    mount: (state) => {
      shown = make(state.ui);
      setEditorSlot(state, shown);
    },
  });
  activeScreens.push(screen);
  screen.state.ui.setFocus(shown);
  await renderFrameNow(screen);
  return screen;
}

function contentRows(screen: Screen): string[] {
  return screen.vt.getViewport().map((row) => row.replaceAll('│', ' ').trim());
}

function rowsAfter(screen: Screen, start: string, count: number): string[] {
  const rows = contentRows(screen);
  const at = rows.findIndex((row) => row.startsWith(start)) + 1;
  return rows.slice(at, at + count);
}

async function resize(screen: Screen, width: number): Promise<void> {
  screen.vt.resize(width, screen.vt.rows);
  await renderFrameNow(screen);
}

async function press(screen: Screen, key: string): Promise<void> {
  screen.vt.sendInput(key);
  await renderFrameNow(screen);
}

interface HintedPanel {
  readonly panel: string;
  readonly make: (ui: TUI) => Shown;
  readonly keys?: readonly string[];
  readonly hint: string;
  readonly title?: string;
  readonly beside: number;
}

const PANELS: readonly HintedPanel[] = [
  {
    panel: '/feedback, the first field',
    make: feedbackDialog,
    hint: 'Enter next · Tab/↑↓ switch field · Shift-Enter/Ctrl-J newline · Esc cancel',
    beside: 3,
  },
  {
    panel: '/feedback, the contact',
    make: feedbackDialog,
    keys: [TAB],
    hint: 'Enter submit · Tab/↑↓ switch field · Shift-Enter/Ctrl-J newline · Esc cancel',
    beside: 3,
  },
  { panel: 'the API key', make: apiKeyDialog, hint: 'Enter to submit  ·  Esc to cancel', beside: 6 },
  {
    panel: 'the registry import',
    make: registryDialog,
    hint: 'Tab / ↑↓ to switch  ·  Enter for next field  ·  Esc to cancel',
    beside: 6,
  },
  {
    panel: 'the goal editor',
    make: goalDialog,
    hint: 'Enter submit · Shift-Enter/Ctrl-J newline · Esc cancel',
    beside: 6,
  },
  {
    panel: 'the queued goals',
    make: goalManager,
    hint: '↑↓ navigate · Space select · E edit · D delete · Esc cancel',
    beside: 3,
  },
  {
    panel: 'the plugins panel',
    make: pluginsPanel,
    hint: 'Tab switch · ↑↓ navigate · Space toggle · D remove · M MCP · Enter details · I details · R reload · Esc cancel',
    beside: 3,
  },
  {
    panel: 'the MCP servers of a plugin',
    make: mcpSelector,
    hint: '↑↓ navigate · Enter/Space enable/disable · Esc cancel',
    beside: 3,
  },
  {
    panel: 'the worktree form, a text field',
    make: worktreeForm,
    hint: 'Tab next field · Enter create · Esc cancel',
    beside: 3,
  },
  {
    panel: 'the worktree form, the session',
    make: worktreeForm,
    keys: [SHIFT_TAB],
    hint: '←→ choose · Tab next field · Enter create · Esc cancel',
    beside: 3,
  },
  {
    panel: 'the worktrees',
    make: worktreePanel,
    hint: '↑↓ navigate · Enter open · Ctrl+N new · Ctrl+X delete · Esc cancel',
    beside: 3,
  },
  { panel: 'the workspaces', make: workspaceSelector, hint: '↑↓ navigate · Enter select · Esc cancel', beside: 3 },
  { panel: 'the trust prompt', make: trustPrompt, hint: '↑↓ navigate · Enter select · Esc exit', beside: 3 },
  { panel: 'the start of a goal', make: goalStart, hint: '↑↓ navigate · Enter select · Esc cancel', beside: 3 },
  { panel: 'a dialog with aligned choices', make: cacheHint, hint: '↑↓ navigate · Enter select · Esc cancel', beside: 3 },
  { panel: 'the providers', make: providerManager, hint: '↑↓ navigate · D delete · Esc cancel', beside: 3 },
  { panel: '/undo', make: undoSelector, hint: '↑↓ navigate · Enter select · Esc cancel', beside: 3 },
  {
    panel: 'a choice picker',
    make: choicePicker,
    hint: '↑↓ navigate · ←→ page · Enter select · Esc cancel',
    beside: 3,
  },
  {
    panel: 'a choice picker with a preview',
    make: previewPicker,
    hint: '↑↓ navigate · Enter select · Esc cancel · ←→ page',
    beside: 3,
  },
  {
    panel: '/sessions',
    make: sessionPicker,
    hint: '↑↓ navigate · Tab switch · Ctrl+A all · Ctrl+X delete · Enter select · Esc cancel',
    beside: 2,
  },
  {
    panel: '/effort',
    make: effortSelector,
    hint: '←→ switch · Enter select · Alt+S session-only · Esc cancel',
    beside: 3,
  },
  { panel: '/lab', make: experiments, hint: '↑↓ navigate · Space toggle · Enter apply · Esc cancel', beside: 3 },
  { panel: '/help', make: helpPanel, hint: 'help · Esc / Enter / q to cancel · ↑↓ scroll', title: 'help', beside: 3 },
  {
    panel: 'a question',
    make: questionDialog,
    hint: '↑↓ select  1-2 / ↵ choose  ←/→/tab switch  esc cancel',
    beside: 4,
  },
  {
    panel: 'an answer to a question',
    make: questionDialog,
    keys: ['2'],
    hint: 'type answer  ↵ save  tab switch  esc cancel',
    beside: 4,
  },
  {
    panel: 'an approval',
    make: approvalPanel,
    hint: '↑/↓ select · 1/2 choose · ↵ confirm · ctrl+e preview · shift+↑/↓ scroll',
    beside: 4,
  },
  { panel: 'the queued messages', make: queuePane, hint: '5 queued · ↑ to edit · ctrl-s to steer immediately', beside: 4 },
];

const longQuestion = (): Shown =>
  new QuestionDialogComponent(
    {
      data: {
        id: 'question',
        tool_call_id: 'call',
        questions: [
          {
            header: 'Plan',
            question: 'Which plan?',
            body: Array.from({ length: 20 }, (_, index) => `Step ${String(index + 1)}`).join('\n'),
            multi_select: false,
            options: [{ label: 'Ship it' }],
          },
        ],
      },
    },
    vi.fn(),
  );

const searchablePicker = (): Shown =>
  new ChoicePickerComponent({
    title: 'Pick one',
    options: [{ value: 'a', label: 'Choice a' }],
    searchable: true,
    onSelect: vi.fn(),
    onCancel: vi.fn(),
  });

const pagedSessions = (): Shown =>
  new SessionPickerComponent({
    sessions: ['First', 'Second', 'Third'].map((title) => ({
      id: title,
      title,
      last_prompt: 'hello',
      work_dir: '/tmp/project',
      updated_at: 0,
    })),
    loading: false,
    currentSessionId: 'First',
    hasMore: true,
    layout: { maxBodyRows: 8 },
    onSelect: vi.fn(),
    onCancel: vi.fn(),
    onDeleteRequest: vi.fn(),
  });

const longLab = (): Shown =>
  new ExperimentsSelectorComponent({
    features: Array.from({ length: 10 }, (_, index): ExperimentalFeatureState => ({
      id: `feature-${String(index)}`,
      title: `Feature ${String(index)}`,
      description: 'Coordinate multiple agents.',
      stage: 'experimental',
      effectTiming: 'restart',
      env: 'KIMI_CODE_EXPERIMENTAL_TOWER',
      enabled: false,
      active: false,
      source: 'default',
    })),
    onApply: vi.fn(),
    onCancel: vi.fn(),
  });

const missingWorktree = (): Shown =>
  new WorktreePanelComponent({
    repoName: 'repo',
    rows: [
      {
        kind: 'worktree',
        worktree: { path: '/srv/worktrees/gone', name: 'gone', head: 'abc1234', branch: undefined, missing: true, managed: true },
        current: false,
      },
    ],
    layout: { maxBodyRows: 8 },
    onOpen: vi.fn(),
    onNew: vi.fn(),
    onDelete: vi.fn(),
    onCancel: vi.fn(),
  });

const manyWorkspaces = (): Shown =>
  new WorkspaceSelectorComponent({
    workspaces: Array.from({ length: 12 }, (_, index): ManagedWorkspace => ({
      kind: 'personal',
      key: 'personal',
      target: { kind: 'personal' },
      name: `Team ${String(index)}`,
      kindLabel: 'Personal workspace',
      current: false,
      disabled: false,
      switchable: true,
      roles: [],
    })),
    onSelect: vi.fn(),
    onCancel: vi.fn(),
  });

const manyProviders = (): Shown =>
  new ProviderManagerComponent({
    providers: Object.fromEntries(
      Array.from({ length: 9 }, (_, index): [string, ProviderConfig] => [
        `team-${String(index)}`,
        { type: 'openai', baseUrl: `https://team-${String(index)}.test` },
      ]),
    ),
    onAdd: vi.fn(),
    onDeleteSource: vi.fn(),
    onClose: vi.fn(),
  });

interface HintedText {
  readonly panel: string;
  readonly make: (ui: TUI) => Shown;
  readonly height?: number;
  readonly keys?: readonly string[];
  readonly from: string;
  readonly hint: string;
}

const HINT_TEXTS: readonly HintedText[] = [
  { panel: 'a question with a long body', make: longQuestion, from: 'Which plan?', hint: '… 8 more lines' },
  { panel: 'the queued goals past one page', make: goalManager, from: 'Upcoming goals', hint: '▼ 4 more' },
  { panel: '/lab past one page', make: longLab, from: 'Lab', hint: '▼ 3 more' },
  { panel: '/lab while searching', make: experiments, keys: ['tower'], from: 'Lab', hint: '2 / 4' },
  { panel: '/sessions with more to load', make: pagedSessions, from: 'Sessions', hint: '3 loaded · scroll for more' },
  { panel: 'a choice picker', make: searchablePicker, from: 'Pick one', hint: '(type to search)' },
  { panel: 'a choice picker past one page', make: choicePicker, from: 'Pick one', hint: 'Page 1/2' },
  { panel: 'the providers past one page', make: manyProviders, from: 'Providers', hint: 'Page 1/2' },
  { panel: 'the workspaces', make: workspaceSelector, from: 'Switch workspace', hint: '(type to search)' },
  { panel: 'the workspaces past one page', make: manyWorkspaces, from: 'Switch workspace', hint: '▼ 4 more' },
  { panel: 'the workspaces while searching', make: manyWorkspaces, keys: ['1'], from: 'Switch workspace', hint: '3 / 12' },
  { panel: 'the worktrees', make: worktreePanel, from: 'Worktrees', hint: '(type to search)' },
  { panel: 'the worktrees past the rows shown', make: worktreePanel, from: 'wt-0', hint: '1 / 12' },
  { panel: '/sessions', make: sessionPicker, from: 'Sessions', hint: '(type to search)' },
  { panel: '/lab', make: experiments, from: 'Lab', hint: '(type to search)' },
  {
    panel: 'a missing worktree',
    make: missingWorktree,
    keys: ['\r'],
    from: "This worktree's directory is missing.",
    hint: 'Press Ctrl+X to remove the git record.',
  },
  { panel: 'the trust prompt in a short terminal', make: trustPrompt, height: 8, from: 'Enlarge terminal', hint: 'Esc exit.' },
  { panel: 'the trust prompt with more sources than fit', make: trustPrompt, from: '/tmp/example', hint: '←→ page' },
  { panel: '/plugins', make: pluginsPanel, from: 'Alpha Plugin', hint: '2 installed' },
  { panel: '/plugins past the rows shown', make: pluginsPanel, height: 16, from: 'Alpha Plugin', hint: '1 / 2 installed' },
];

const NOTHING = { copied: undefined, highlighted: [] };

const oneSpaced = (text: string): string => text.replaceAll(/\s+/g, ' ');

const keysOf = (hint: string): string[] => hint.split(/ +· +| {2,}/);

function hintAt(screen: Screen, hint: string): { first: number; last: number } {
  const keys = keysOf(hint);
  const rows = contentRows(screen);
  const first = rows.findIndex((row) => row.startsWith(keys[0]!));
  const last = rows.findIndex((row, index) => index >= first && row.endsWith(keys.at(-1)!));
  if (first < 0 || last < 0) throw new Error(`"${hint}" is not on the screen:\n${rows.join('\n')}`);
  return { first, last };
}

function hintOn(screen: Screen, hint: string): readonly string[] {
  const { first, last } = hintAt(screen, hint);
  return contentRows(screen).slice(first, last + 1);
}

async function showPanel({ make, keys = [] }: HintedPanel, width: number): Promise<Screen> {
  const screen = await show(make, width);
  for (const key of keys) await press(screen, key);
  return screen;
}

describe('key hints on the new fullscreen host', () => {
  it.each(PANELS)('keeps every key of $panel whole on a narrow screen', async (panel) => {
    const { hint, beside } = panel;
    const screen = await showPanel(panel, 40);
    for (const width of [40, 44, 60]) {
      await resize(screen, width);
      const rows = hintOn(screen, hint);
      expect(rows.length > 1, `more than one row at ${String(width)} columns`).toBe(visibleWidth(hint) + beside > width);
      expect(oneSpaced(rows.join(' ')), `at ${String(width)} columns`).toBe(oneSpaced(hint));
      for (const key of keysOf(hint)) {
        expect(rows.some((row) => row.includes(key)), `"${key}" on one row at ${String(width)} columns`).toBe(true);
      }
      expect(rows.filter((row) => row.startsWith('·'))).toEqual([]);
    }
  });

  it.each(PANELS)('shows the keys of $panel on one row as soon as they fit', async (panel) => {
    const { hint, beside } = panel;
    const fits = visibleWidth(hint) + beside;
    const screen = await showPanel(panel, 120);
    expect(hintOn(screen, hint)).toEqual([hint]);

    await resize(screen, fits);
    expect(hintOn(screen, hint)).toEqual([hint]);

    await resize(screen, fits - 1);
    expect(hintOn(screen, hint).length).toBeGreaterThan(1);
  });
});

describe('key hints, which no drag selects', () => {
  it.each(PANELS)('copies $panel without its keys, and selects nothing from a drag that starts on them', async (panel) => {
    const keys = keysOf(panel.hint);
    const screen = await showPanel(panel, 120);
    const { first, last } = hintAt(screen, panel.hint);
    const rows = screen.vt.getViewport();
    expect(await drag(screen, copies, { x: rows[first]!.indexOf(keys[0]!), y: first }, { x: 0, y: last + 1 })).toEqual(NOTHING);

    const across = await drag(screen, copies, { x: 0, y: 0 }, { x: 119, y: rows.length - 1 });
    expect(across.copied).toBeDefined();
    for (const key of keys.filter((key) => key !== panel.title)) {
      expect(across.copied, key).not.toContain(key);
      expect(across.highlighted.join('\n'), key).not.toContain(key);
    }
  });

  it.each(HINT_TEXTS)('copies $panel without "$hint", and selects nothing from a drag that starts on it', async (panel) => {
    const { make, height, keys = [], from, hint } = panel;
    const screen = await show(make, 80, height);
    for (const key of keys) await press(screen, key);
    expect(await dragRows(screen, copies, hint, hint)).toEqual(NOTHING);
    const across = await dragRows(screen, copies, from, hint);
    expect(across.copied?.slice(0, from.length)).toBe(from);
    expect(across.copied).not.toContain(hint.trim());
    expect(across.highlighted.join('\n')).not.toContain(hint.trim());
  });

  it('leaves out a hint made the usual way, which takes no option to be selected', async () => {
    const title = new TextBlock('Pick a file');
    title.style.textWrap = 'nowrap';
    title.style.textOverflow = 'ellipsis';
    title.append(inlineHint('  (ctrl+o)'));
    const end = new TextBlock('The end.');
    end.style.textWrap = 'nowrap';
    end.style.textOverflow = 'ellipsis';
    // @ts-expect-error an inline hint has no userSelect to set
    end.append(inlineHint('  (esc)', { userSelect: 'text' }));
    const spacer = new Box();
    spacer.style.height = 1;
    const root = new Box();
    root.append(
      title,
      new KeyHints('textMuted', {}, '↑↓ navigate · Esc cancel').element,
      new HintRow({}, {}, '… 3 more lines').element,
      // @ts-expect-error a key hint has no userSelect to set
      new KeyHints('textMuted', { userSelect: 'text' }, 'Enter select').element,
      // @ts-expect-error a hint row has no userSelect to set
      new HintRow({ userSelect: 'text' }, { userSelect: 'text' }, '… 4 more lines').element,
      end,
      spacer,
    );
    const screen = await show(() => ({ [DOM_ELEMENT]: () => root, render: () => [], invalidate: () => {}, focused: false }), 60);

    expect(await dragRows(screen, copies, 'Pick a file', 'The end.')).toEqual({
      copied: 'Pick a file\nThe end.',
      highlighted: ['Pick a file', 'The end.'],
    });
    for (const start of ['↑↓ navigate', 'Esc cancel', '… 3 more lines', 'Enter select', '… 4 more lines']) {
      expect(await dragRows(screen, copies, start, 'The end.'), start).toEqual(NOTHING);
    }
  });
});

it.each([
  '↑↓ navigate · Enter select · Esc cancel',
  'type answer  ↵ save  tab switch  esc cancel',
  'Enter to submit  ·  Esc to cancel',
])('counts the rows that the layout gives "%s"', async (text) => {
  const hints = new KeyHints('textMuted', {}, text);
  const screen = await show(() => ({ [DOM_ELEMENT]: () => hints.element, render: () => [], invalidate: () => {}, focused: false }), 60);
  for (let width = 60; width >= 6; width--) {
    await resize(screen, width);
    const laidOut = hints.element.getBoundingClientRect();
    expect(hintRows(text, laidOut.width), `in ${String(laidOut.width)} columns`).toBe(laidOut.height);
  }
});

describe('panels in a terminal too short for their list', () => {
  it.each([
    { panel: 'the queued goals', make: goalManager, moves: 9 },
    { panel: 'the MCP servers of a plugin', make: mcpSelector, moves: 6 },
    { panel: 'the providers', make: providerManager, moves: 6 },
    { panel: 'a choice picker', make: choicePicker, moves: 7 },
    { panel: '/lab', make: experiments, moves: 2 },
    { panel: 'the plugins panel', make: pluginsPanel, moves: 1 },
    { panel: '/sessions', make: sessionPicker, moves: 2 },
    { panel: '/undo', make: undoSelector, moves: 0 },
    { panel: 'the worktrees', make: worktreePanel, moves: 9 },
    { panel: 'a dialog with aligned choices', make: cacheHint, moves: 1 },
  ])('keep the selected row and the first keys of $panel on the screen', async ({ panel, make, moves }) => {
    const firstKey = PANELS.find((entry) => entry.panel === panel)!.hint.split(' · ')[0]!;
    for (const [width, height] of [[40, 14], [36, 12]] as const) {
      const screen = await show(make, width, height);
      const check = (step: string): void => {
        const rows = contentRows(screen);
        const at = `${step}, ${String(width)}x${String(height)}`;
        expect(rows.some((row) => row.startsWith('❯')), at).toBe(true);
        expect(rows.some((row) => row.startsWith(firstKey)), at).toBe(true);
      };
      check('opened');
      for (let move = 1; move <= moves; move++) {
        await press(screen, DOWN);
        check(`after ${String(move)} moves`);
      }
    }
  });
});

describe('texts of the panels on the new fullscreen host', () => {
  it('wraps the help and the error of the worktree form between words', async () => {
    const form = worktreeForm();
    const screen = await show(() => form, 44);
    expect(rowsAfter(screen, 'Esc cancel', 3)).toEqual([
      'Leave Name empty for a generated name.',
      'Base takes a branch, tag, or commit.',
      expect.stringContaining('test-model'),
    ]);

    form.showError('A worktree named feature-x already exists in this repository.');
    await renderFrameNow(screen);
    expect(rowsAfter(screen, 'Esc cancel', 3)).toEqual([
      'A worktree named feature-x already exists',
      'in this repository.',
      expect.stringContaining('test-model'),
    ]);
  });
});
