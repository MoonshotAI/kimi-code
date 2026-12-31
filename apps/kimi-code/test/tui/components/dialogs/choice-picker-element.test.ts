import { join } from 'node:path';

import { DOM_ELEMENT } from '@moonshot-ai/pi-tui/dom';
import chalk from 'chalk';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import {
  ChoicePickerComponent,
  PreviewChoicePickerComponent,
  type ChoicePickerOptions,
  type ChoicePreview,
  type PreviewChoicePickerOptions,
} from '#/tui/components/dialogs/choice-picker';
import { promptFeedbackAttachment, type FeedbackSessionPreview } from '#/tui/commands/prompts';
import type { SlashCommandHost } from '#/tui/commands/dispatch';
import type { DockPart } from '#/tui/components/chrome/dock-section';
import {
  ThinkingDisplaySelectorComponent,
  ToolCallDensitySelectorComponent,
} from '#/tui/components/dialogs/settings-selector';
import { createWorktreeDeletePrompt } from '#/tui/components/dialogs/worktree-choices';
import { setLocale } from '#/tui/i18n';
import { currentTheme } from '#/tui/theme';
import { darkColors, lightColors } from '#/tui/theme/colors';
import { invalidateThemedContent } from '#/tui/tui-state';

import {
  asLines,
  blurToEditor,
  click,
  copyRows,
  dragRows,
  expectSameBothWays,
  key,
  PARITY_WIDTH,
  pastClickGuard,
  pointer,
  settle,
  showOnDomHost,
  wheel,
  type Shown,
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
  setLocale('en');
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

  it('shows the current choice and its description whole beside the scroll bar of a list that does not fit', async () => {
    const description = 'abcdefghij'.repeat(12);
    const picker = new ChoicePickerComponent({
      title: 'Fruit',
      options: FRUITS.map((fruit) => ({ ...fruit, description })),
      currentValue: 'grape',
      onSelect: vi.fn(),
      onCancel: vi.fn(),
    });
    const screen = await showOnDomHost(picker, { height: 24 });
    try {
      const barColumn = PARITY_WIDTH - 2;
      const rows = screen.vt.getViewport();
      const chosen = rows.findIndex((row) => row.includes('❯ Grape'));
      expect(rows[chosen]?.[barColumn]).toBe('┃');
      const shown = rows.slice(chosen + 1, chosen + 4).map((row) => row.slice(0, barColumn).trim());
      expect(shown.join('')).toBe(description);
    } finally {
      screen.state.ui.stop();
    }
  });

  it('copies its rows without the pointer, the current mark or the indentation', async () => {
    const onSelect = vi.fn();
    const picker = new ChoicePickerComponent({
      title: 'Fruit',
      options: FRUITS.slice(0, 3),
      currentValue: 'banana',
      onSelect,
      onCancel: vi.fn(),
    });
    const screen = await showOnDomHost(picker);
    try {
      pastClickGuard(screen);
      const rows = screen.vt.getViewport();
      const top = rows.findIndex((row) => row.includes('Fruit'));
      const banana = rows.findIndex((row) => row.includes('Banana'));
      const below = rows.findIndex((row) => row.includes('Cherry')) + 1;
      const from = rows[top]!.indexOf('Fruit') + 1;
      screen.vt.sendInput(`\u001B[<0;${String(from)};${String(top + 1)}M`);
      screen.vt.sendInput(`\u001B[<32;1;${String(below + 1)}M`);
      screen.vt.sendInput(`\u001B[<0;1;${String(below + 1)}m`);
      for (let frame = 0; frame < 20 && copies.length === 0; frame++) await screen.vt.waitForRender();
      expect(copies).toEqual(['Fruit\n\nApple\nBanana\nCherry']);
      expect(onSelect).not.toHaveBeenCalled();

      const bananaStart = rows[banana]!.indexOf('Banana') + 1;
      screen.vt.sendInput(`\u001B[<0;${String(bananaStart)};${String(banana + 1)}M`);
      screen.vt.sendInput(`\u001B[<32;${String(bananaStart + 5)};${String(banana + 1)}M`);
      screen.vt.sendInput(`\u001B[<0;${String(bananaStart + 5)};${String(banana + 1)}m`);
      for (let frame = 0; frame < 20 && copies.length < 2; frame++) await screen.vt.waitForRender();
      expect(copies[1]).toBe('Banana');
      expect(onSelect).not.toHaveBeenCalled();

      blurToEditor(screen);
      await settle(screen);
      click('Banana')(screen);
      await settle(screen);
      expect(onSelect).not.toHaveBeenCalled();
      expect(screen.state.ui.getFocusedComponent()).toBe(picker);
      click('Banana')(screen);
      await settle(screen);
      expect(onSelect).toHaveBeenCalledExactlyOnceWith('banana');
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

  it('scrolls the preview with the wheel and by dragging the ScrollView thumb', async () => {
    const picker = new PreviewChoicePickerComponent({
      title: 'Fruit',
      options: fruits,
      preview: numberedPreview(() => 12),
      layout: { maxBodyRows: 4 },
      onSelect: vi.fn(),
      onCancel: vi.fn(),
    });
    const screen = await showOnDomHost(picker, { width: 80 });
    try {
      expect(DOM_ELEMENT in picker).toBe(true);
      wheel('apple row 1', true)(screen);
      await settle(screen);
      expect(screen.vt.getViewport().some((row) => row.includes('apple row 0'))).toBe(false);
      expect(screen.vt.getViewport().some((row) => row.includes('apple row 4'))).toBe(true);

      const barY = screen.vt.getViewport().findIndex((row) => row.includes('apple row 1'));
      const barX = screen.vt.columns;
      screen.vt.sendInput(`\u001B[<0;${String(barX)};${String(barY + 1)}M`);
      screen.vt.sendInput(`\u001B[<32;${String(barX)};${String(barY + 4)}M`);
      screen.vt.sendInput(`\u001B[<0;${String(barX)};${String(barY + 4)}m`);
      await settle(screen);
      expect(screen.vt.getViewport().some((row) => row.includes('apple row 11'))).toBe(true);
    } finally {
      screen.state.ui.stop();
    }
  });

  it('draws transcript setting previews as elements and copies them without indentation or decorations', async () => {
    const current = { toolCallDensity: 'compact' as const, thinking: 'grouped' as const };
    const density = new ToolCallDensitySelectorComponent({
      current,
      layout: { maxBodyRows: 12 },
      onSelect: vi.fn(),
      onCancel: vi.fn(),
    });
    const densityScreen = await showOnDomHost(density, { width: 80 });
    try {
      density.handleInput('\u001B[B');
      density.handleInput('\u001B[B');
      densityScreen.state.ui.requestRender();
      await settle(densityScreen);
      const copied = await copyRows(densityScreen, copies, 'Thought for 3s', '12 tests passed');
      expect(copied).toContain('Thought for 3s');
      expect(copied).toContain('start()');
      expect(copied).toContain('start(port = 3000)');
      expect(copied).toContain('12 tests passed');
      expect(copied).not.toMatch(/^[▸●⎿ ]/m);
      expect(copied).not.toMatch(/1 [+-] /);
    } finally {
      densityScreen.state.ui.stop();
      density.dispose();
    }

    const thinking = new ThinkingDisplaySelectorComponent({
      current,
      layout: { maxBodyRows: 10 },
      onSelect: vi.fn(),
      onCancel: vi.fn(),
    });
    const thinkingScreen = await showOnDomHost(thinking, { width: 80 });
    try {
      thinking.handleInput('\u001B[B');
      thinkingScreen.state.ui.requestRender();
      await settle(thinkingScreen);
      const copied = await copyRows(thinkingScreen, copies, 'Check how the app starts', 'Read 1 file');
      expect(copied).toBe(
        [
          'Check how the app starts before changing it.',
          'start() in src/app.ts takes no arguments, so the port is fixed.',
          '',
          'Read 1 file, ran 1 command, edited 1 file +1 -1',
        ].join('\n'),
      );
    } finally {
      thinkingScreen.state.ui.stop();
      thinking.dispose();
    }
  });

  it('copies the Chinese thinking preview without the line that says how much is folded', async () => {
    setLocale('zh');
    const picker = new ThinkingDisplaySelectorComponent({
      current: { toolCallDensity: 'compact', thinking: 'ungrouped' },
      layout: { maxBodyRows: 10 },
      onSelect: vi.fn(),
      onCancel: vi.fn(),
    });
    const screen = await showOnDomHost(picker, { width: 80 });
    try {
      const copied = await copyRows(screen, copies, '先看看应用是怎么启动的', 'ctrl+o');
      expect(copied.trimEnd()).toBe(
        '先看看应用是怎么启动的，再动手改。\nsrc/app.ts 里的 start() 没有参数，端口是写死的。',
      );
    } finally {
      screen.state.ui.stop();
      picker.dispose();
    }
  });

  it('draws the feedback attachment preview as elements, and copies its files without the counts or the page keys, which no drag selects', async () => {
    const session: FeedbackSessionPreview = {
      sessionId: 'ses_feedback',
      sessionDir: '/tmp/sessions/ses_feedback',
      files: ['a.jsonl', 'b.jsonl', 'c.jsonl', 'd.jsonl', 'e.jsonl', 'f.jsonl'],
    };
    const filePath = (name: string) => join(session.sessionDir, name);
    const notice = 'session.zip also includes the application log, which may mention other sessions.';
    let mounted: Shown | undefined;
    const host = {
      state: { dockContainer: {} },
      mountEditorReplacement: (panel: Shown) => {
        mounted = panel;
      },
      restoreEditor: vi.fn(),
    } as unknown as SlashCommandHost;
    void promptFeedbackAttachment(host, false, session);
    const screen = await showOnDomHost(mounted!, { width: 90 });
    try {
      const firstFiles = ['a.jsonl', 'b.jsonl', 'c.jsonl', 'd.jsonl', 'e.jsonl'].map(filePath);
      for (const [hint, through] of [
        ['6 session files · showing 1–5', filePath('a.jsonl')],
        ['1 more files · → next page', 'application log'],
      ] as const) {
        expect(await dragRows(screen, copies, hint, through), hint).toEqual({ copied: undefined, highlighted: [] });
      }
      expect(await dragRows(screen, copies, filePath('a.jsonl'), '1 more files')).toEqual({
        copied: firstFiles.join('\n'),
        highlighted: firstFiles,
      });
      expect(await copyRows(screen, copies, filePath('a.jsonl'), 'application log')).toBe(
        [...firstFiles, '', notice].join('\n'),
      );
      screen.vt.sendInput('\u001B[C');
      await settle(screen);
      expect(await dragRows(screen, copies, '← previous page', 'application log')).toEqual({
        copied: undefined,
        highlighted: [],
      });
      expect(await copyRows(screen, copies, filePath('b.jsonl'), 'application log')).toBe(
        [...['b.jsonl', 'c.jsonl', 'd.jsonl', 'e.jsonl', 'f.jsonl'].map(filePath), '', notice].join('\n'),
      );
    } finally {
      screen.state.ui.stop();
    }
  });

  it('does not commit an option after dragging outside the picker and returning directly to the pressed cell', async () => {
    const onSelect = vi.fn();
    const picker = new ChoicePickerComponent({
      title: 'Fruit',
      options: fruits,
      onSelect,
      onCancel: vi.fn(),
    });
    const screen = await showOnDomHost(picker, { width: 80 });
    try {
      pastClickGuard(screen);
      const row = screen.vt.getViewport().findIndex((line) => line.includes('Apple'));
      expect(row).toBeGreaterThan(0);
      const col = 8;
      screen.vt.sendInput(`\u001B[<0;${String(col)};${String(row + 1)}M`);
      screen.vt.sendInput(`\u001B[<32;${String(col)};1M`);
      screen.vt.sendInput(`\u001B[<32;${String(col)};${String(row + 1)}M`);
      screen.vt.sendInput(`\u001B[<0;${String(col)};${String(row + 1)}m`);
      await settle(screen);
      expect(onSelect).not.toHaveBeenCalled();
    } finally {
      screen.state.ui.stop();
    }
  });
});
