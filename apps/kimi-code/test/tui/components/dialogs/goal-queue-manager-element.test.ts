import { TuiDomScreen } from '@moonshot-ai/pi-tui';
import { DOM_ELEMENT, TextArea } from '@moonshot-ai/pi-tui/dom';
import chalk from 'chalk';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import {
  GoalQueueEditDialogComponent,
  GoalQueueManagerComponent,
  type GoalQueueEditResult,
  type GoalQueueManagerAction,
} from '#/tui/components/dialogs/goal-queue-manager';
import type { GoalQueueSnapshot, UpcomingGoal } from '#/tui/goal-queue-store';
import { currentTheme } from '#/tui/theme';
import { darkColors, lightColors } from '#/tui/theme/colors';
import { invalidateThemedContent } from '#/tui/tui-state';

import {
  asLines,
  blurToEditor,
  click,
  copyRows,
  expectElementsSameAsLines,
  key,
  pastClickGuard,
  pointer,
  settle,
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

const UP = '\u001B[A';
const DOWN = '\u001B[B';
const RIGHT = '\u001B[C';

function goal(id: string, objective: string): UpcomingGoal {
  return { id, objective, createdAt: '2026-06-03T00:00:00.000Z', updatedAt: '2026-06-03T00:00:00.000Z' };
}

const GOALS = [
  goal('g1', 'Ship the release notes'),
  goal('g2', 'Fix the flaky\nimage paste test'),
  goal('g3', 'Write the migration guide for the new configuration format and link it from the README'),
];

const MANY = Array.from({ length: 13 }, (_, index) => goal(`m${String(index)}`, `Queued goal ${String(index + 1)}`));

function manager(goals: readonly UpcomingGoal[], record: (action: string) => void, pageSize?: number) {
  let queue = [...goals];
  return new GoalQueueManagerComponent({
    goals: queue,
    pageSize,
    onAction: (action: GoalQueueManagerAction): GoalQueueSnapshot | void => {
      record(`${action.kind} ${action.goalId}${action.kind === 'move' ? ` ${action.direction}` : ''}`);
      if (action.kind === 'edit') return undefined;
      const index = queue.findIndex((item) => item.id === action.goalId);
      if (action.kind === 'delete') {
        queue = queue.filter((item) => item.id !== action.goalId);
      } else {
        const target = action.direction === 'up' ? index - 1 : index + 1;
        if (target < 0 || target >= queue.length) return { goals: queue };
        queue = [...queue];
        [queue[index], queue[target]] = [queue[target]!, queue[index]!];
      }
      return { goals: queue };
    },
    onCancel: () => record('cancel'),
  });
}

function expectSameAsLines(
  goals: readonly UpcomingGoal[],
  steps: readonly Step[] = [],
  pageSize?: number,
): Promise<readonly string[]> {
  return expectElementsSameAsLines<string>((record) => manager(goals, record, pageSize), steps, { width: 120 });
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

describe('GoalQueueManagerComponent on the new host', () => {
  it('draws the goals, moves one and deletes one as the lines did', async () => {
    const picked = await expectSameAsLines(GOALS, [key(DOWN), key(' '), key(DOWN), key(UP), key(' '), key('e'), key('d')]);
    expect(picked).toEqual(['move g2 down', 'move g2 up', 'edit g2', 'delete g2']);
    await expectSameAsLines([]);
  });

  it('shows how many goals are below the page as the lines did', async () => {
    await expectSameAsLines(MANY, [key(RIGHT), key(DOWN), key(DOWN)], 5);
  });

  it('marks the goal being moved and fades nothing without the focus, as the lines did', async () => {
    await expectSameAsLines(GOALS, [key(DOWN), key(DOWN), key(' '), blurToEditor]);
  });

  it('follows a theme switch as the lines did', async () => {
    await expectSameAsLines(GOALS, [
      (screen) => {
        currentTheme.setPalette(lightColors);
        invalidateThemedContent(screen.state);
        screen.state.ui.requestRender(true);
      },
    ]);
  });

  it('selects the goal under the pointer and picks it up on a click, where the lines did not react', async () => {
    const shown = await Promise.all(
      [false, true].map(async (asElements) => {
        const picked: string[] = [];
        const panel = manager(GOALS, (action) => picked.push(action));
        if (asElements) Object.assign(panel, { handleMouse: () => undefined });
        const screen = await showOnDomHost(asElements ? panel : asLines(panel), { width: 72 });
        const pointed = (): string[] =>
          screen.vt.getViewport().filter((row) => row.includes('❯')).map((row) => row.trim());
        try {
          pointer(35, 'Fix the flaky')(screen);
          await screen.vt.waitForRender();
          const hovered = pointed();
          pastClickGuard(screen);
          click('Write the migration')(screen);
          await screen.vt.waitForRender();
          const moving = pointed();
          pointer(35, 'Ship the release')(screen);
          await screen.vt.waitForRender();
          const hoveredWhileMoving = pointed();
          click('Write the migration')(screen);
          await screen.vt.waitForRender();
          return { hovered, moving, hoveredWhileMoving, dropped: pointed(), picked };
        } finally {
          screen.state.ui.stop();
        }
      }),
    );
    expect(shown[0]).toEqual({
      hovered: ['❯ 1. Ship the release notes'],
      moving: ['❯ 1. Ship the release notes'],
      hoveredWhileMoving: ['❯ 1. Ship the release notes'],
      dropped: ['❯ 1. Ship the release notes'],
      picked: [],
    });
    expect(shown[1]).toEqual({
      hovered: ['❯ 2. Fix the flaky image paste test'],
      moving: ['❯ 3. Write the migration guide for the new configuration…  selected'],
      hoveredWhileMoving: ['❯ 3. Write the migration guide for the new configuration…  selected'],
      dropped: ['❯ 3. Write the migration guide for the new configuration format an…'],
      picked: [],
    });
  });

  it('cuts a long goal and the hint at the same columns as the lines did', async () => {
    expect(DOM_ELEMENT in manager(GOALS, vi.fn()), 'drawn as elements').toBe(true);
    for (const width of [40, 72]) {
      const shown = await Promise.all(
        [false, true].map(async (asElements) => {
          const panel = manager(GOALS, vi.fn());
          const screen = await showOnDomHost(asElements ? panel : asLines(panel), { width });
          try {
            const rows = (): string[] => screen.vt.getViewport().map((row) => row.trimEnd());
            const still = rows();
            for (const step of [key(DOWN), key(DOWN), key(' ')]) step(screen);
            await screen.vt.waitForRender();
            return [...still, ...rows()];
          } finally {
            screen.state.ui.stop();
          }
        }),
      );
      expect(shown[1], `at ${String(width)} columns`).toEqual(shown[0]);
      expect(shown[1]!.join('\n')).toContain('…');
    }
  });

  it('copies the goals without the pointer, the numbers or the indentation', async () => {
    const screen = await showOnDomHost(manager(GOALS, vi.fn()), { width: 100 });
    try {
      expect(await copyRows(screen, copies, 'Upcoming goals', 'Write the migration')).toBe(
        [
          'Upcoming goals',
          '↑↓ navigate · Space select · E edit · D delete · Esc cancel',
          '',
          'Ship the release notes',
          'Fix the flaky image paste test',
          'Write the migration guide for the new configuration format and link it from the README',
        ].join('\n'),
      );
    } finally {
      screen.state.ui.stop();
    }
  });
});

describe('GoalQueueEditDialogComponent on TuiDomScreen', () => {
  it('mounts a native TextArea with IME cursor progression across empty, ASCII, and CJK, multiline editing, undo/redo, and clean submit', async () => {
    const results: GoalQueueEditResult[] = [];
    const dialog = new GoalQueueEditDialogComponent({
      goal: goal('g-edit', ''),
      onDone: (res) => results.push(res),
    });
    expect(DOM_ELEMENT in dialog).toBe(true);

    const screen = await showOnDomHost(dialog, { width: 72, height: 26 });
    try {
      screen.state.ui.setShowHardwareCursor(true);
      screen.state.ui.requestRender(true);
      await settle(screen);
      const dom = screen.state.ui as TuiDomScreen;
      const area = dom.document.activeElement as TextArea;
      expect(area).toBeInstanceOf(TextArea);

      const startCursor = screen.vt.getCursorPosition()!;
      expect(startCursor.x).toBeGreaterThan(0);

      screen.vt.sendInput('\r');
      await settle(screen);
      expect(results).toEqual([]);
      expect(screen.vt.getViewport().join('\n')).toContain('Goal objective cannot be empty.');

      screen.vt.sendInput('fix ');
      await settle(screen);
      expect(screen.vt.getCursorPosition()).toEqual({
        x: startCursor.x + 4,
        y: startCursor.y,
      });

      screen.vt.sendInput('你好');
      await settle(screen);
      expect(screen.vt.getCursorPosition()).toEqual({
        x: startCursor.x + 8,
        y: startCursor.y,
      });

      for (let col = 0; col < screen.vt.columns; col++) {
        expect(screen.vt.getCell(col, startCursor.y).inverse).toBe(false);
      }

      screen.vt.sendInput('\u001B[106;5u');
      screen.vt.sendInput('line2');
      await settle(screen);
      const secondLineY = screen.vt.getViewport().findIndex((r) => r.includes('line2'));
      expect(secondLineY).toBeGreaterThan(0);
      expect(screen.vt.getCursorPosition()).toEqual({
        x: startCursor.x + 5,
        y: secondLineY,
      });

      screen.vt.sendInput('\u001Bz');
      await settle(screen);
      expect(area.value).toBe('fix 你好\n');
      screen.vt.sendInput('\u001BZ');
      await settle(screen);
      expect(area.value).toBe('fix 你好\nline2');

      screen.vt.sendInput('\u001B[97;9u');
      await settle(screen);
      screen.vt.sendInput('\u0003');
      await settle(screen);
      expect(copies).toEqual(['fix 你好\nline2']);
      expect(results).toEqual([]);

      screen.vt.sendInput('\u001B');
      await settle(screen);
      expect(results).toEqual([]);

      const titleY = screen.vt
        .getViewport()
        .findIndex((r) => r.includes('Edit upcoming goal'));
      const titleX = screen.vt.getViewport()[titleY]!.indexOf('Edit');
      const focusedCell = screen.vt.getCell(titleX, titleY);
      blurToEditor(screen);
      await settle(screen);
      const fadedCell = screen.vt.getCell(titleX, titleY);
      expect(fadedCell.dim || fadedCell.fg !== focusedCell.fg).toBe(true);

      screen.state.ui.setFocus(dialog);
      await settle(screen);
      screen.vt.sendInput('\r');
      await settle(screen);
      expect(results).toEqual([
        { kind: 'save', goalId: 'g-edit', objective: 'fix 你好\nline2' },
      ]);
    } finally {
      screen.state.ui.stop();
    }
  });
});
