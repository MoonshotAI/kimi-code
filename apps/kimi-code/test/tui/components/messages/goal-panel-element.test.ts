import type { GoalSnapshot } from '@moonshot-ai/kimi-code-sdk';
import { afterEach, describe, expect, it, vi } from 'vitest';

import {
  GoalCompletionMessageComponent,
  GoalSetMessageComponent,
  GoalStatusMessageComponent,
  UpcomingGoalAddedMessageComponent,
} from '#/tui/components/messages/goal-panel';

import { copyRows } from '../../../helpers/element-parity';
import { expectMessagesDrawnAsLines, findOnScreen, withMessages } from '../../../helpers/message-parity';

const copies = vi.hoisted(() => [] as string[]);

vi.mock('#/utils/clipboard/clipboard-text', async (importOriginal) => ({
  ...(await importOriginal<typeof import('#/utils/clipboard/clipboard-text')>()),
  copyTextToClipboard: async (text: string) => {
    copies.push(text);
    return 'native' as const;
  },
}));

const OBJECTIVE =
  'Move the report generator to the new storage API, keep the public output unchanged, and remove the old client once no caller is left.';

const COLORED_OBJECTIVE = OBJECTIVE.replace('report', '\u001B[31mreport').replace('client', 'client\u001B[39m');

function goal(overrides: Partial<GoalSnapshot> = {}): GoalStatusMessageComponent {
  return new GoalStatusMessageComponent({
    goalId: 'g1',
    objective: 'Ship it',
    status: 'active',
    turnsUsed: 7,
    tokensUsed: 128_400,
    wallClockMs: 252_000,
    budget: { turnBudget: null, tokenBudget: null, wallClockBudgetMs: null },
    ...overrides,
  } as GoalSnapshot);
}

afterEach(() => {
  copies.length = 0;
});

describe('goal message elements', () => {
  it('look like their rendered lines', async () => {
    await expectMessagesDrawnAsLines(() => [
      new GoalSetMessageComponent(),
      new UpcomingGoalAddedMessageComponent(),
      new GoalCompletionMessageComponent('✓ Goal complete.'),
      new GoalCompletionMessageComponent(`Goal complete.\r\n\n${OBJECTIVE}\n- first\n- second`),
      new GoalCompletionMessageComponent('  '),
    ]);
  });

  it('look like the rendered status box', async () => {
    await expectMessagesDrawnAsLines(() => [
      goal(),
      goal({
        objective: OBJECTIVE,
        completionCriterion: `Every test passes. ${OBJECTIVE}`,
        budget: { turnBudget: 20, tokenBudget: 500_000, wallClockBudgetMs: 3_600_000 },
      } as Partial<GoalSnapshot>),
      goal({ objective: `${OBJECTIVE} `.repeat(6), completionCriterion: '测试全部通过 '.repeat(40) }),
      goal({ objective: COLORED_OBJECTIVE, completionCriterion: `${COLORED_OBJECTIVE} `.repeat(5) }),
      goal({ status: 'paused', terminalReason: OBJECTIVE } as Partial<GoalSnapshot>),
      goal({ status: 'blocked' }),
      goal({ status: 'complete', terminalReason: 'all done' } as Partial<GoalSnapshot>),
    ]);
  });

  it('copy without the border, the quote bar and the bullet', async () => {
    const status = goal({ objective: OBJECTIVE, completionCriterion: 'Every test passes.' });
    await withMessages([new GoalSetMessageComponent(), status], async (screen) => {
      expect(await copyRows(screen, copies, '● Goal set', 'No stop condition')).toBe(
        [
          'Goal set',
          '',
          'Goal · active',
          OBJECTIVE,
          '✓ Every test passes.',
          '',
          'Running    4m 12s',
          'Turns      7',
          'Tokens     125k',
          'No stop condition — runs until evaluated complete.',
        ].join('\n'),
      );
      expect(await findOnScreen(screen, 'Goal · active')).toBe('1/1');
    });
  });

  it('copy the notices around a goal without the bullet and the indentation', async () => {
    const messages = [
      new UpcomingGoalAddedMessageComponent(),
      new GoalCompletionMessageComponent(`Goal complete.\n${OBJECTIVE}`),
    ];
    await withMessages(messages, async (screen) => {
      expect(await copyRows(screen, copies, '● Upcoming', 'caller is left.')).toBe(
        `Upcoming goal added. It will start after the current goal is complete.\n\nGoal complete.\n${OBJECTIVE}`,
      );
    });
  });

  it('keep every word of a colored objective that wraps', async () => {
    await withMessages(
      [goal({ objective: COLORED_OBJECTIVE })],
      async (screen) => {
        expect(await copyRows(screen, copies, 'Move the', 'caller is left.')).toBe(OBJECTIVE);
      },
      { width: 44 },
    );
  });
});
