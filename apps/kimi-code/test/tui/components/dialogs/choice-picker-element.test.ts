import chalk from 'chalk';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import {
  ChoicePickerComponent,
  PreviewChoicePickerComponent,
  type ChoicePickerOptions,
  type ChoicePreview,
  type PreviewChoicePickerOptions,
} from '#/tui/components/dialogs/choice-picker';
import type { DockPart } from '#/tui/components/chrome/dock-section';
import { createWorktreeDeletePrompt } from '#/tui/components/dialogs/worktree-choices';
import { currentTheme } from '#/tui/theme';
import { darkColors, lightColors } from '#/tui/theme/colors';
import { invalidateThemedContent } from '#/tui/tui-state';

import {
  asLines,
  blurToEditor,
  click,
  expectSameBothWays,
  key,
  pastClickGuard,
  pointer,
  showOnDomHost,
  type Step,
} from '../../../helpers/element-parity';

const copies = vi.hoisted(() => [] as string[]);

vi.mock('#/utils/clipboard/clipboard-text', async (importOriginal) => ({
  ...(await importOriginal<typeof import('#/utils/clipboard/clipboard-text')>()),
  copyTextToClipboard: async (text: string) => {
    copies.push(text);
    return 'native' as const;
  },
}));

function expectSameAsLines(
  options: Omit<ChoicePickerOptions, 'onSelect' | 'onCancel'>,
  steps: readonly Step[] = [],
): Promise<readonly string[]> {
  return expectSameBothWays<string>((onSelect, linesOnly) => {
    const picker = new ChoicePickerComponent({ ...options, onSelect, onCancel: vi.fn() });
    return linesOnly ? asLines(picker) : picker;
  }, steps);
}

class LinePreviewPicker extends PreviewChoicePickerComponent {
  protected override partElement(_part: DockPart): undefined {
    return undefined;
  }
}

function expectPreviewSameAsLines(
  options: Omit<PreviewChoicePickerOptions, 'onSelect' | 'onCancel'>,
  steps: readonly Step[] = [],
): Promise<readonly string[]> {
  return expectSameBothWays<string>(
    (onSelect, linesOnly) => {
      const all = { ...options, onSelect, onCancel: vi.fn() };
      return linesOnly ? new LinePreviewPicker(all) : new PreviewChoicePickerComponent(all);
    },
    steps,
    { width: 80 },
  );
}

function numberedPreview(rows: (value: string) => number): ChoicePreview {
  return {
    render: (value, width) =>
      Array.from({ length: rows(value) }, (_, row) => currentTheme.fg('text', `${value} row ${String(row)}`.slice(0, width))),
    invalidate: () => {},
    dispose: () => {},
  };
}

let chalkLevel = chalk.level;

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'] });
  chalkLevel = chalk.level;
  chalk.level = 3;
});

afterEach(() => {
  copies.length = 0;
  vi.useRealTimers();
  chalk.level = chalkLevel;
  currentTheme.setPalette(darkColors);
});

const FRUITS = ['Apple', 'Banana', 'Cherry', 'Durian', 'Elderberry', 'Fig', 'Grape'].map((label) => ({
  value: label.toLowerCase(),
  label,
}));

describe('ChoicePickerComponent on the new host', () => {
  it('draws a plain list, its descriptions, the current mark and a danger option as the lines did', async () => {
    await expectSameAsLines(
      {
        title: 'Pick one',
        options: [
          { value: 'a', label: 'Alpha', description: 'First choice, with a description long enough to wrap twice in a narrow list' },
          { value: 'b', label: 'Beta' },
          { value: 'c', label: 'Remove everything', tone: 'danger', description: 'Cannot be undone', descriptionTone: 'error' },
        ],
        currentValue: 'b',
      },
      [key('\u001B[B'), key('\u001B[A'), key('\u001B[A')],
    );
  });

  it('draws each kind of notice and a custom hint as the lines did', async () => {
    await expectSameAsLines({ title: 'Plain', notice: 'Saved.\nA second line of the notice that is long enough to wrap', options: FRUITS.slice(0, 2) });
    await expectSameAsLines({
      title: 'Toned',
      notice: { lines: [{ text: 'Careful', tone: 'warning' }, { text: 'Fine', tone: 'success' }] },
      hint: 'Enter apply\nEsc back',
      options: FRUITS.slice(0, 2),
    });
    await expectSameAsLines({
      title: 'Markdown',
      notice: { markdown: 'Read **this** and `that`.' },
      options: FRUITS.slice(0, 2),
    });
  });

  it('pages, searches and finds nothing as the lines did', async () => {
    await expectSameAsLines({ title: 'Fruit', options: FRUITS, pageSize: 3 }, [key('\u001B[C'), key('\u001B[B'), key('\u001B[D')]);
    await expectSameAsLines({ title: 'Fruit', options: FRUITS, searchable: true }, [
      key('e'),
      key('r'),
      key('\u001B[B'),
      key('z'),
      key('\u007F'),
      key('\u001B'),
    ]);
  });

  it('selects the row under the pointer and picks it on a click, as the lines did', async () => {
    const picked = await expectSameAsLines({ title: 'Fruit', options: FRUITS, pageSize: 4 }, [
      pointer(35, 'Cherry'),
      pointer(35, 'Banana'),
      pointer(65, 'Banana'),
      pointer(64, 'Fig'),
      pastClickGuard,
      click('Durian'),
    ]);
    expect(picked).toEqual(['durian']);
  });

  it('ends a cut row with one … and breaks a word too long for a row, where the lines cut both', async () => {
    const options = [{ value: 'long', label: `Long ${'l'.repeat(70)}`, description: `See ${'p'.repeat(70)}` }];
    const shown = await Promise.all(
      [true, false].map((linesOnly) => {
        const picker = new ChoicePickerComponent({ title: 'Fruit', options, onSelect: vi.fn(), onCancel: vi.fn() });
        return showOnDomHost(linesOnly ? asLines(picker) : picker);
      }),
    );
    try {
      const [before, after] = shown.map((screen) =>
        screen.vt.getViewport().filter((row) => row.includes('Long') || row.includes('See') || row.includes('pp')),
      );
      expect(before).toEqual([
        `   ❯ Long ${'l'.repeat(46)}...`,
        '     See',
        `     ${'p'.repeat(53)}…`,
      ]);
      expect(after).toEqual([
        `   ❯ Long ${'l'.repeat(48)}…`,
        '     See',
        `     ${'p'.repeat(54)}`,
        `     ${'p'.repeat(16)}`,
      ]);
    } finally {
      for (const screen of shown) screen.state.ui.stop();
    }
  });

  it('shows all of a list that breaks a word onto more rows than its lines take, down to its bottom border', async () => {
    const prompt = createWorktreeDeletePrompt({
      removal: {
        repoRoot: '/work/kimi-code',
        path: '/work/kimi-code/.worktrees/a-long-feature-branch-name/with-a-nested-directory',
        name: 'a-long-feature-branch-name',
        branch: undefined,
        uncommittedFiles: 0,
        commitsLostWithWorktree: 0,
        commitsLostWithBranch: 0,
        openSessionIds: [],
        closedSessionCount: 0,
      },
      onChoose: vi.fn(),
    });
    const screen = await showOnDomHost(prompt);
    try {
      const rows = screen.vt.getViewport().map((row) => row.trimEnd());
      const top = rows.findIndex((row) => row.includes('Delete worktree a-long-feature-branch-name?')) - 1;
      expect(rows.slice(top, top + 11)).toEqual([
        ` ${'─'.repeat(58)}`,
        '  Delete worktree a-long-feature-branch-name?',
        '  ↑↓ navigate · Enter select · Esc cancel',
        '',
        '  /work/kimi-code/.worktrees/a-long-feature-branch-name/wit',
        '  h-a-nested-directory',
        '',
        '   ❯ Keep it',
        '     Delete worktree',
        '',
        ` ${'─'.repeat(58)}`,
      ]);
    } finally {
      screen.state.ui.stop();
    }
  });

  it('copies its rows without the pointer, the current mark or the indentation', async () => {
    const picker = new ChoicePickerComponent({
      title: 'Fruit',
      options: FRUITS.slice(0, 3),
      currentValue: 'banana',
      onSelect: vi.fn(),
      onCancel: vi.fn(),
    });
    const screen = await showOnDomHost(picker);
    try {
      const rows = screen.vt.getViewport();
      const top = rows.findIndex((row) => row.includes('Fruit'));
      const below = rows.findIndex((row) => row.includes('Cherry')) + 1;
      const from = rows[top]!.indexOf('Fruit') + 1;
      screen.vt.sendInput(`\u001B[<0;${String(from)};${String(top + 1)}M`);
      screen.vt.sendInput(`\u001B[<32;1;${String(below + 1)}M`);
      screen.vt.sendInput(`\u001B[<0;1;${String(below + 1)}m`);
      for (let frame = 0; frame < 20 && copies.length === 0; frame++) await screen.vt.waitForRender();
      expect(copies).toEqual(['Fruit\n↑↓ navigate · Enter select · Esc cancel\n\nApple\nBanana\nCherry']);
    } finally {
      screen.state.ui.stop();
    }
  });

  it('fades without the focus, as the lines did', async () => {
    await expectSameAsLines({ title: 'Fruit', options: FRUITS, pageSize: 4 }, [
      blurToEditor,
    ]);
  });

  it('recolors a Markdown notice after a theme switch as the lines did', async () => {
    await expectSameAsLines(
      { title: 'Markdown', notice: { markdown: 'Read **this** and `that`.' }, options: FRUITS.slice(0, 2) },
      [
        (screen) => {
          currentTheme.setPalette(lightColors);
          invalidateThemedContent(screen.state);
          screen.state.ui.requestRender(true);
        },
      ],
    );
  });

  it('follows a theme switch as the lines did', async () => {
    await expectSameAsLines({ title: 'Fruit', options: FRUITS.slice(0, 3) }, [
      (screen) => {
        currentTheme.setPalette(lightColors);
        screen.state.ui.requestRender();
      },
    ]);
  });
});

describe('PreviewChoicePickerComponent on the new host', () => {
  const fruits = FRUITS.slice(0, 4);

  it('draws the list, the label, the preview and the page as the lines did while the choice moves', async () => {
    await expectPreviewSameAsLines(
      { title: 'Fruit', options: fruits, preview: numberedPreview(() => 2), layout: { maxBodyRows: 6 } },
      [key('\u001B[B'), key('\u001B[B'), key('\u001B[A')],
    );
    await expectPreviewSameAsLines(
      {
        title: 'Fruit',
        options: FRUITS,
        pageSize: 3,
        previewLabel: ' Sample',
        preview: numberedPreview(() => 1),
        layout: { maxBodyRows: 4 },
      },
      [key('\u001B[B'), key('\u001B[C')],
    );
  });

  it('offers to scroll a preview taller than its rows and scrolls it as the lines did', async () => {
    await expectPreviewSameAsLines(
      {
        title: 'Fruit',
        options: fruits,
        preview: numberedPreview((value) => (value === 'banana' ? 3 : 9)),
        layout: { maxBodyRows: 4 },
      },
      [key('\u001B[1;2B'), key('\u001B[1;2B'), key('\u001B[B'), key('\u001B[A')],
    );
  });

  it('pages the preview with the arrows when it can, as the lines did', async () => {
    const scrolled: number[] = [];
    await expectPreviewSameAsLines(
      {
        title: 'Fruit',
        options: fruits,
        preview: numberedPreview(() => 2),
        layout: { maxBodyRows: 6 },
        onPreviewScroll: (direction) => scrolled.push(direction),
      },
      [key('\u001B[C'), key('\u001B[D')],
    );
    expect(scrolled).toEqual([1, 1, -1, -1]);
  });

  it('selects the option under the pointer and picks it on a click, as the lines did', async () => {
    const picked = await expectPreviewSameAsLines(
      { title: 'Fruit', options: fruits, preview: numberedPreview(() => 2), layout: { maxBodyRows: 6 } },
      [pointer(35, 'Cherry'), pastClickGuard, click('Banana')],
    );
    expect(picked).toEqual(['banana']);
  });

  it('fades without the focus, as the lines did', async () => {
    await expectPreviewSameAsLines(
      { title: 'Fruit', options: fruits, preview: numberedPreview(() => 2), layout: { maxBodyRows: 6 } },
      [blurToEditor],
    );
  });

  it('follows a theme switch as the lines did', async () => {
    await expectPreviewSameAsLines(
      { title: 'Fruit', options: fruits, preview: numberedPreview(() => 2), layout: { maxBodyRows: 6 } },
      [
        (screen) => {
          currentTheme.setPalette(lightColors);
          screen.state.ui.requestRender(true);
        },
      ],
    );
  });
});
