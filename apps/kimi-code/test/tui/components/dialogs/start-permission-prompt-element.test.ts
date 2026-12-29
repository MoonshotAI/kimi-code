import chalk from 'chalk';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import type { DockPart } from '#/tui/components/chrome/dock-section';
import {
  GoalStartPermissionPromptComponent,
  type GoalStartPermissionChoice,
  type GoalStartPermissionPromptOptions,
} from '#/tui/components/dialogs/goal-start-permission-prompt';
import { setLocale } from '#/tui/i18n';
import { currentTheme } from '#/tui/theme';
import { darkColors, lightColors } from '#/tui/theme/colors';

import {
  blurToEditor,
  click,
  expectDrawnByElements,
  expectSameBothWays,
  key,
  pastClickGuard,
  pointer,
  settle,
  showOnDomHost,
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
const SHIFT_DOWN = '\u001B[1;2B';
const WIDE = { width: 80 };

class LineGoalPrompt extends GoalStartPermissionPromptComponent {
  protected override partElement(_part: DockPart): undefined {
    return undefined;
  }
}

interface Setup {
  readonly mode: 'manual' | 'yolo';
  readonly maxBodyRows?: number;
}

function goalOptions(
  setup: Setup,
  onSelect: (choice: GoalStartPermissionChoice) => void = vi.fn(),
): GoalStartPermissionPromptOptions {
  return { mode: setup.mode, onSelect, onCancel: vi.fn(), layout: { maxBodyRows: setup.maxBodyRows ?? 6 } };
}

async function expectSameAsLines(
  setup: Setup,
  steps: readonly Step[] = [],
): Promise<readonly GoalStartPermissionChoice[]> {
  await expectDrawnByElements(
    new GoalStartPermissionPromptComponent(goalOptions(setup)),
    [
      'Start a goal',
      setup.mode === 'yolo'
        ? 'Switch to Never Ask if you want questions skipped during goal work.'
        : 'You can go back without losing your command.',
      'Switch to Never Ask and start',
    ],
    WIDE,
  );
  return expectSameBothWays<GoalStartPermissionChoice>(
    (record, linesOnly) => {
      const all = goalOptions(setup, record);
      return linesOnly ? new LineGoalPrompt(all) : new GoalStartPermissionPromptComponent(all);
    },
    steps,
    WIDE,
  );
}

function rowIndex(screen: Screen, text: string): number {
  return screen.vt.getViewport().findIndex((row) => row.includes(text));
}

function rowOf(screen: Screen, text: string): string {
  return screen.vt.getViewport()[rowIndex(screen, text)]!.trimEnd();
}

async function drag(screen: Screen, from: readonly [number, number], to: readonly [number, number]): Promise<void> {
  const copied = copies.length;
  screen.vt.sendInput(`\u001B[<0;${String(from[0] + 1)};${String(from[1] + 1)}M`);
  screen.vt.sendInput(`\u001B[<32;${String(to[0] + 1)};${String(to[1] + 1)}M`);
  screen.vt.sendInput(`\u001B[<0;${String(to[0] + 1)};${String(to[1] + 1)}m`);
  for (let frame = 0; frame < 20 && copies.length === copied; frame++) await screen.vt.waitForRender();
}

function textStart(screen: Screen, text: string): [number, number] {
  const y = rowIndex(screen, text);
  return [screen.vt.getViewport()[y]!.indexOf(text), y];
}

function textEnd(screen: Screen, text: string): [number, number] {
  const [x, y] = textStart(screen, text);
  return [x + text.length - 1, y];
}

function backgrounds(screen: Screen, text: string): string[] {
  const y = rowIndex(screen, text);
  return Array.from({ length: screen.vt.columns }, (_, x) => String(screen.vt.getCell(x, y).bg));
}

let chalkLevel = chalk.level;

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'] });
  chalkLevel = chalk.level;
  chalk.level = 3;
});

afterEach(() => {
  setLocale('en');
  copies.length = 0;
  vi.useRealTimers();
  chalk.level = chalkLevel;
  currentTheme.setPalette(darkColors);
  currentTheme.setTerminalBackground(undefined);
});

describe('StartPermissionPromptComponent on the new host', () => {
  it('draws its head and foot as elements, as the lines did while the choice moves', async () => {
    const picked = await expectSameAsLines({ mode: 'manual' }, [
      key(DOWN),
      key(DOWN),
      key(UP),
      key(DOWN),
      key(DOWN),
      key('\r'),
    ]);
    expect(picked).toEqual(['cancel']);
    await expectSameAsLines({ mode: 'yolo' }, [key(DOWN), key(DOWN)]);
  });

  it('makes the names of the permission modes stand out in Chinese, the same way in both renderers', async () => {
    setLocale('zh');
    const lines = new GoalStartPermissionPromptComponent(goalOptions({ mode: 'manual' }))
      .render(80)
      .join('\n');
    for (const name of ['始终询问', '必要时询问']) {
      expect(lines).toContain(currentTheme.boldFg('textStrong', name));
    }

    await expectSameBothWays<GoalStartPermissionChoice>(
      (record, linesOnly) => {
        const all = goalOptions({ mode: 'manual' }, record);
        return linesOnly ? new LineGoalPrompt(all) : new GoalStartPermissionPromptComponent(all);
      },
      [key(DOWN), key(DOWN)],
      WIDE,
    );
  });

  it('offers to scroll a notice taller than its rows and scrolls it, as the lines did', async () => {
    await expectSameAsLines({ mode: 'manual', maxBodyRows: 2 }, [key(SHIFT_DOWN), key(SHIFT_DOWN), key(DOWN)]);
  });

  it('keeps its colors without the focus and follows a theme switch, as the lines did', async () => {
    await expectSameAsLines({ mode: 'manual' }, [
      blurToEditor,
      (screen) => {
        currentTheme.setPalette(lightColors);
        screen.state.ui.requestRender();
      },
    ]);
  });

  it('moves the choice and its description to the option under the pointer without a hover background, and picks it on a click', async () => {
    currentTheme.setTerminalBackground('#282C34');
    const onSelect = vi.fn();
    const screen = await showOnDomHost(
      new GoalStartPermissionPromptComponent(goalOptions({ mode: 'manual' }, onSelect)),
      WIDE,
    );
    try {
      pointer(35, 'Start in Always Ask')(screen);
      await settle(screen);
      expect(rowOf(screen, 'Start in Always Ask')).toBe('   ❯ Start in Always Ask');
      expect(rowOf(screen, 'Switch to Never Ask and start')).toBe('     Switch to Never Ask and start');
      expect(rowIndex(screen, 'Keep approvals on. Kimi Code will ask before risky actions')).toBeGreaterThan(0);
      expect(rowIndex(screen, 'Best if you want Kimi Code')).toBe(-1);
      expect(backgrounds(screen, 'Start in Always Ask')).toEqual(backgrounds(screen, 'Do not start'));

      click('Start in Always Ask')(screen);
      await settle(screen);
      expect(onSelect).not.toHaveBeenCalled();
      pastClickGuard(screen);
      click('Start in Always Ask')(screen);
      await settle(screen);
      expect(onSelect).toHaveBeenCalledExactlyOnceWith('manual');

      blurToEditor(screen);
      pointer(35, 'Do not start')(screen);
      await settle(screen);
      expect(rowOf(screen, 'Start in Always Ask')).toBe('   ❯ Start in Always Ask');
      click('Do not start')(screen);
      await settle(screen);
      expect(onSelect).toHaveBeenLastCalledWith('cancel');
    } finally {
      screen.state.ui.stop();
    }
  });

  it('copies its title, notice, options and description without the keys, the pointer or the indentation', async () => {
    const screen = await showOnDomHost(new GoalStartPermissionPromptComponent(goalOptions({ mode: 'yolo' })), WIDE);
    try {
      await drag(screen, textStart(screen, 'Start a goal'), textEnd(screen, 'mode?'));
      await drag(screen, textStart(screen, 'Ask When Needed mode approves'), textEnd(screen, 'during goal work.'));
      await drag(screen, textEnd(screen, 'wait for your review.'), [0, rowIndex(screen, 'Switch to Never Ask and start') - 1]);
      expect(copies).toEqual([
        'Start a goal in Ask When Needed mode?',
        [
          'Ask When Needed mode approves tools automatically, but can still stop for questions.',
          '',
          'Switch to Never Ask if you want questions skipped during goal work.',
        ].join('\n'),
        [
          'Switch to Never Ask and start',
          'Keep Ask When Needed and start',
          'Do not start',
          '',
          'Best if you want Kimi Code to keep working while you are away. Tools are',
          'approved automatically and questions are skipped; only plans in Plan mode',
          'wait for your review.',
        ].join('\n'),
      ]);
    } finally {
      screen.state.ui.stop();
    }
  });
});
