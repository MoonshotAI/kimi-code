import { visibleWidth, type TUI } from '@moonshot-ai/pi-tui';
import { DOM_ELEMENT } from '@moonshot-ai/pi-tui/dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { hintRows, KeyHints } from '#/tui/components/dialogs/key-hints';
import { setEditorSlot } from '#/tui/tui-state';

import { renderFrameNow, showOnDomHost, type Screen, type Shown } from '../../../helpers/element-parity';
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
  { panel: '/help', make: helpPanel, hint: 'help · Esc / Enter / q to cancel · ↑↓ scroll', beside: 3 },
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

const oneSpaced = (text: string): string => text.replaceAll(/\s+/g, ' ');

function hintOn(screen: Screen, hint: string): readonly string[] {
  const keys = hint.split(/ +· +| {2,}/);
  const rows = contentRows(screen);
  const first = rows.findIndex((row) => row.startsWith(keys[0]!));
  const last = rows.findIndex((row, index) => index >= first && row.endsWith(keys.at(-1)!));
  if (first < 0 || last < 0) throw new Error(`"${hint}" is not on the screen:\n${rows.join('\n')}`);
  return rows.slice(first, last + 1);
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
      for (const key of hint.split(/ +· +| {2,}/)) {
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
