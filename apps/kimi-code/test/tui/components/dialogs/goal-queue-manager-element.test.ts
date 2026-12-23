import { Text, TuiDomScreen } from '@moonshot-ai/pi-tui';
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

  it('cuts a long goal at the same column as the lines did', async () => {
    expect(DOM_ELEMENT in manager(GOALS, vi.fn()), 'drawn as elements').toBe(true);
    for (const width of [40, 72]) {
      const shown = await Promise.all(
        [false, true].map(async (asElements) => {
          const panel = manager(GOALS, vi.fn());
          const screen = await showOnDomHost(asElements ? panel : asLines(panel), { width });
          try {
            const rows = (): string[] =>
              screen.vt
                .getViewport()
                .filter((row) => /\d\. /.test(row))
                .map((row) => row.trimEnd());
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

async function withGoalEditor(
  results: GoalQueueEditResult[],
  run: (editor: {
    readonly screen: Screen;
    readonly dialog: GoalQueueEditDialogComponent;
    readonly area: TextArea;
  }) => Promise<void>,
  objective = '',
): Promise<void> {
  const dialog = new GoalQueueEditDialogComponent({
    goal: goal('g-edit', objective),
    onDone: (res) => results.push(res),
  });
  expect(DOM_ELEMENT in dialog).toBe(true);
  const screen = await showOnDomHost(dialog, { width: 72, height: 26 });
  try {
    screen.state.ui.setShowHardwareCursor(true);
    screen.state.ui.requestRender(true);
    await settle(screen);
    const area = (screen.state.ui as TuiDomScreen).document.activeElement as TextArea;
    await run({ screen, dialog, area });
  } finally {
    screen.state.ui.stop();
  }
}

describe('GoalQueueEditDialogComponent on TuiDomScreen', () => {
  it.each(['\u001B[13;2~', '\u001B\r', '\u001B[13;2u', '\u001B[106;5u', '\n'])(
    'adds a line for %j and saves with Enter',
    async (key) => {
      const results: GoalQueueEditResult[] = [];
      const screen = await showOnDomHost(
        new GoalQueueEditDialogComponent({
          goal: goal('g-edit', 'one'),
          onDone: (result) => results.push(result),
        }),
        { width: 72, height: 26 },
      );
      try {
        for (const data of [key, 'two']) screen.vt.sendInput(data);
        await settle(screen);
        expect(results).toEqual([]);
        screen.vt.sendInput('\r');
        await settle(screen);
        expect(results).toEqual([{ kind: 'save', goalId: 'g-edit', objective: 'one\ntwo' }]);
      } finally {
        screen.state.ui.stop();
      }
    },
  );

  it('says that an empty goal cannot be saved', async () => {
    const results: GoalQueueEditResult[] = [];
    await withGoalEditor(results, async ({ screen, area }) => {
      expect(area).toBeInstanceOf(TextArea);
      screen.vt.sendInput('\r');
      await settle(screen);
      expect(results).toEqual([]);
      expect(screen.vt.getViewport().join('\n')).toContain('Goal objective cannot be empty.');
    });
  });

  it('shows 8 lines of a longer goal, with the title and the keys around them', async () => {
    const lines = Array.from({ length: 20 }, (_, index) => `step ${String(index + 1)}`);
    await withGoalEditor(
      [],
      async ({ screen, area }) => {
        const shown = screen.vt.getViewport().join('\n');
        expect(shown.match(/step \d+/g)).toEqual(lines.slice(-8));
        expect(shown).toContain('Edit upcoming goal');
        expect(shown).toContain('Enter submit');

        for (let row = 1; row < lines.length; row++) screen.vt.sendInput(UP);
        await settle(screen);
        expect(area.scrollTop).toBe(0);
        expect(screen.vt.getViewport().join('\n').match(/step \d+/g)).toEqual(lines.slice(0, 8));
      },
      lines.join('\n'),
    );
  });

  it('moves the cursor with PageUp and PageDown, and leaves the conversation where it is', async () => {
    const lines = Array.from({ length: 20 }, (_, index) => `step ${String(index + 1)}`);
    await withGoalEditor(
      [],
      async ({ screen, area }) => {
        const conversationTop = (): number => (screen.state.ui as TuiDomScreen).viewportTop;
        screen.state.transcriptContainer.addChild(new Text('answer\n'.repeat(60), 0, 0));
        screen.state.ui.requestRender();
        await settle(screen);
        const top = conversationTop();
        expect(top).toBeGreaterThan(0);
        const end = area.selectionStart;

        screen.vt.sendInput('\u001B[5~');
        await settle(screen);
        expect(area.selectionStart).toBeLessThan(end);
        expect(conversationTop()).toBe(top);

        screen.vt.sendInput('\u001B[6~');
        await settle(screen);
        expect(area.selectionStart).toBe(end);
        expect(conversationTop()).toBe(top);
      },
      lines.join('\n'),
    );
  });

  it('says why a goal of more than 4000 characters is not saved', async () => {
    const results: GoalQueueEditResult[] = [];
    await withGoalEditor(
      results,
      async ({ screen }) => {
        screen.vt.sendInput('\r');
        await settle(screen);
        expect(results).toEqual([]);
        expect(screen.vt.getViewport().join('\n')).toContain('Goal objective cannot exceed 4000 characters');
      },
      'word '.repeat(801),
    );
  });

  it('keeps the tabs and the lines of a pasted text, without its terminal colors', async () => {
    await withGoalEditor([], async ({ screen, area }) => {
      screen.vt.sendInput('\u001B[200~\u001B[31mred\u001B[0m\r\n\tindented\u0007\u001B[201~');
      await settle(screen);
      expect(area.value).toBe('red\n\tindented');
    });
  });

  it('moves the cursor to the line Ctrl+J adds, and undoes the text on it first', async () => {
    const results: GoalQueueEditResult[] = [];
    await withGoalEditor(results, async ({ screen, area }) => {
      const start = screen.vt.getCursorPosition()!;
      for (const data of ['fix ', '你好', '\u001B[106;5u', 'line2']) screen.vt.sendInput(data);
      await settle(screen);
      const secondLineY = screen.vt.getViewport().findIndex((r) => r.includes('line2'));
      expect(secondLineY).toBeGreaterThan(0);
      expect(screen.vt.getCursorPosition()).toEqual({ x: start.x + 5, y: secondLineY });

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
    });
  });

  it('keeps its colors without the focus, and saves once it has it again', async () => {
    const results: GoalQueueEditResult[] = [];
    await withGoalEditor(results, async ({ screen, dialog }) => {
      screen.vt.sendInput('fix 你好');
      await settle(screen);
      const rows = screen.vt.getViewport();
      const titleY = rows.findIndex((r) => r.includes('Edit upcoming goal'));
      const titleX = rows[titleY]!.indexOf('Edit');
      const focusedCell = screen.vt.getCell(titleX, titleY);
      blurToEditor(screen);
      await settle(screen);
      expect(screen.vt.getCell(titleX, titleY)).toEqual(focusedCell);

      screen.state.ui.setFocus(dialog);
      await settle(screen);
      screen.vt.sendInput('\r');
      await settle(screen);
      expect(results).toEqual([{ kind: 'save', goalId: 'g-edit', objective: 'fix 你好' }]);
    });
  });
});
