import { Text } from '@moonshot-ai/pi-tui';
import chalk from 'chalk';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { HelpPanelComponent, keyboardShortcuts, type HelpPanelCommand } from '#/tui/components/dialogs/help-panel';
import { currentTheme } from '#/tui/theme';
import { darkColors, lightColors } from '#/tui/theme/colors';
import { invalidateThemedContent, setEditorSlot } from '#/tui/tui-state';

import {
  asLines,
  copyRows,
  dragRows,
  expectElementsSameAsLines,
  key,
  showOnDomHost,
  wheel,
  type Screen,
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

const UP = '\u001B[A';
const DOWN = '\u001B[B';
const PAGE_UP = '\u001B[5~';
const PAGE_DOWN = '\u001B[6~';

const COMMANDS: readonly HelpPanelCommand[] = [
  { name: 'model', aliases: [], description: 'Switch the model' },
  { name: 'sessions', aliases: ['resume', 'history'], description: 'Browse and resume earlier sessions' },
  { name: 'skill:review', aliases: [], description: 'Review the current change' },
  { name: 'theme', aliases: [], description: 'Switch the terminal UI theme' },
  { name: 'help', aliases: ['h'], description: 'Show commands' },
];

const SHORTCUTS = keyboardShortcuts('queue', true, 'fullscreen');

function panel(maxVisible?: number): HelpPanelComponent {
  return new HelpPanelComponent({ commands: COMMANDS, shortcuts: SHORTCUTS, maxVisible, onClose: vi.fn() });
}

function expectSameAsLines(maxVisible: number | undefined, steps: readonly Step[] = []): Promise<readonly never[]> {
  return expectElementsSameAsLines<never>(() => panel(maxVisible), steps, { width: 90 });
}

function panelRows(screen: Screen): string[] {
  const rows = screen.vt.getViewport();
  const top = rows.findIndex((row) => row.includes('─'));
  const bottom = rows.findLastIndex((row) => row.includes('─'));
  return rows.slice(top, bottom + 1).map((row) => row.trimEnd());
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

describe('HelpPanelComponent on the new host', () => {
  it('draws the shortcuts and the commands as the lines did', async () => {
    await expectSameAsLines(undefined);
  });

  it('scrolls with the keys and shows which rows it shows, as the lines did', async () => {
    await expectSameAsLines(8, [key(DOWN), key(DOWN), key(PAGE_DOWN), key(PAGE_DOWN), key(UP), key(PAGE_UP)]);
  });

  it('follows a theme switch as the lines did', async () => {
    await expectSameAsLines(8, [
      (screen) => {
        currentTheme.setPalette(lightColors);
        invalidateThemedContent(screen.state);
        screen.state.ui.requestRender(true);
      },
    ]);
  });

  it('scrolls itself with the wheel, where the wheel went past the lines to the conversation', async () => {
    expect('handleMouse' in panel(8)).toBe(false);
    const shown = await Promise.all(
      [false, true].map(async (asElements) => {
        const help = panel(8);
        const screen = await showOnDomHost(asElements ? help : asLines(help), { width: 90 });
        try {
          wheel('Ctrl-G', true)(screen);
          await screen.vt.waitForRender();
          const scrolledDown = panelRows(screen);
          wheel('Ctrl-G', false)(screen);
          await screen.vt.waitForRender();
          return { scrolledDown, scrolledBack: panelRows(screen) };
        } finally {
          screen.state.ui.stop();
        }
      }),
    );
    expect(shown[0]!.scrolledDown.slice(1, 3)).toEqual(['  help · Esc / Enter / q to cancel · ↑↓ scroll', '']);
    expect(shown[0]!.scrolledDown.at(-2)).toBe('  showing 1-8 of 26');
    expect(shown[1]!.scrolledDown.slice(1, 3)).toEqual(['', '   Sure, Kimi is ready to help! Just send a message to get started.']);
    expect(shown[1]!.scrolledDown.at(-2)).toBe('  showing 2-9 of 26');
    expect(shown[1]!.scrolledBack).toEqual(shown[0]!.scrolledDown);

    const whole = await showOnDomHost(panel(30), {
      width: 90,
      mount: (state, help) => {
        for (let line = 3; line < 60; line++) state.transcriptContainer.addChild(new Text(`transcript line ${line}`, 0, 0));
        setEditorSlot(state, help);
      },
    });
    try {
      const top = whole.vt.getViewport()[0];
      wheel('Ctrl-G', false)(whole);
      await whole.vt.waitForRender();
      expect(whole.vt.getViewport()[0], 'the conversation scrolls when the whole panel shows').not.toBe(top);
    } finally {
      whole.state.ui.stop();
    }
  });

  it('ends a cut row with one …, where the lines ended it with ...', async () => {
    const shown = await Promise.all(
      [false, true].map(async (asElements) => {
        const help = panel();
        const screen = await showOnDomHost(asElements ? help : asLines(help), { width: 40 });
        try {
          return screen.vt.getViewport().find((row) => row.includes('Ctrl-G'))?.trimEnd();
        } finally {
          screen.state.ui.stop();
        }
      }),
    );
    expect(shown).toEqual(['     Ctrl-G                Edit in e...', '     Ctrl-G                Edit in ext…']);
  });

  it('copies the shortcuts and the commands without the title row of keys, the indentation or the padding', async () => {
    const screen = await showOnDomHost(panel(), { width: 90 });
    try {
      for (const start of ['help ·', 'Esc / Enter']) {
        expect(await dragRows(screen, copies, start, 'Ctrl-O'), start).toEqual({ copied: undefined, highlighted: [] });
      }
      expect(await copyRows(screen, copies, 'Sure, Kimi', 'Ctrl-O')).toBe(
        [
          'Sure, Kimi is ready to help! Just send a message to get started.',
          '',
          'Keyboard shortcuts',
          'Shift-Tab\tToggle plan mode',
          'Ctrl-F\tSearch conversation',
          'Ctrl-G\tEdit in external editor ($VISUAL / $EDITOR)',
          'Ctrl-O\tToggle tool output / compaction summary expansion',
        ].join('\n'),
      );
    } finally {
      screen.state.ui.stop();
    }
  });

  it('selects nothing from a drag that starts on how far it is scrolled, and copies the rows above without it', async () => {
    const screen = await showOnDomHost(panel(8), { width: 90 });
    try {
      expect(await dragRows(screen, copies, 'showing 1-8 of 26', 'showing 1-8 of 26')).toEqual({ copied: undefined, highlighted: [] });
      const across = await dragRows(screen, copies, 'Sure, Kimi', 'showing 1-8 of 26');
      expect(across.copied?.startsWith('Sure, Kimi is ready to help!')).toBe(true);
      expect(across.copied).not.toContain('showing');
      expect(across.highlighted.join('\n')).not.toContain('showing');
    } finally {
      screen.state.ui.stop();
    }
  });
});
