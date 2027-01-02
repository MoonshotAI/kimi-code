import { visibleWidth } from '@moonshot-ai/pi-tui';
import chalk from 'chalk';
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';

import {
  buildGoalReportLines,
  GoalCompletionMessageComponent,
  GoalSetMessageComponent,
  GoalStatusMessageComponent,
  UpcomingGoalAddedMessageComponent,
  goalPanelTitle,
} from '#/tui/components/messages/goal-panel';
import { buildGoalToolHeader } from '#/tui/components/messages/tool-renderers/goal';
import { STATUS_BULLET } from '#/tui/constant/symbols';
import { setLocale } from '#/tui/i18n';
import { darkColors } from '#/tui/theme/colors';
import type { GoalSnapshot } from '@moonshot-ai/kimi-code-sdk';

const previousChalkLevel = chalk.level;
beforeAll(() => {
  chalk.level = 3;
});
afterAll(() => {
  chalk.level = previousChalkLevel;
});
afterEach(() => {
  setLocale('en');
});

const ANSI_SGR = /\u001B\[[0-9;]*m/g;
function strip(lines: string[]): string {
  return lines.join('\n').replaceAll(ANSI_SGR, '');
}

function goal(overrides: Partial<GoalSnapshot> = {}): GoalSnapshot {
  return {
    goalId: 'g1',
    objective: 'Ship the goal status box',
    status: 'active',
    turnsUsed: 7,
    tokensUsed: 128_400,
    wallClockMs: 252_000,
    budget: {
      turnBudget: null,
      tokenBudget: null,
      wallClockBudgetMs: null,
    },
    ...overrides,
  } as GoalSnapshot;
}

function lines(g: GoalSnapshot): string {
  return strip(buildGoalReportLines(g));
}

describe('buildGoalReportLines', () => {
  it('renders the objective as a blockquote and key counters for an active goal', () => {
    const out = lines(goal());
    expect(out).toContain('▌ Ship the goal status box');
    expect(out).toContain('Running');
    expect(out).toContain('4m 12s');
    expect(out).toContain('Turns');
    expect(out).toContain('125k');
  });

  it('shows a no-stop-condition note for an unbounded active goal', () => {
    expect(lines(goal())).toContain('No stop condition — runs until evaluated complete.');
  });

  it('shows a Stop row with progress when a turn budget is set', () => {
    const out = lines(goal({ budget: { turnBudget: 20, tokenBudget: null, wallClockBudgetMs: null } } as Partial<GoalSnapshot>));
    expect(out).toContain('Stop');
    expect(out).toContain('after 20 turns (7/20)');
    expect(out).not.toContain('No stop condition');
  });

  it('includes the completion criterion when present', () => {
    const out = lines(goal({ completionCriterion: 'tests pass' }));
    expect(out).toContain('✓ tests pass');
  });

  it('renders a terminal goal with a Status row and no Stop row', () => {
    const out = lines(goal({ status: 'complete', terminalReason: 'all done' }));
    expect(out).toContain('Status');
    expect(out).toContain('complete — all done');
    expect(out).not.toContain('No stop condition');
    expect(out).not.toMatch(/^Stop/m);
  });

  it('shows the reason for a paused goal when one exists', () => {
    const out = lines(goal({ status: 'paused', terminalReason: 'Paused after provider rate limit' }));
    expect(out).toContain('Status');
    expect(out).toContain('paused — Paused after provider rate limit');
  });

  it('starts every value in the same column when the labels are Chinese', () => {
    setLocale('zh');
    const rows = lines(
      goal({
        status: 'paused',
        terminalReason: 'Paused after provider rate limit',
        budget: { turnBudget: 20, tokenBudget: 500_000, wallClockBudgetMs: 3_600_000 },
      } as Partial<GoalSnapshot>),
    ).split('\n');

    for (const value of ['已暂停：Paused', '4m 12s', '125k', '满 20 轮（7/20），或满']) {
      const row = rows.find((line) => line.includes(value))!;
      expect(visibleWidth(row.slice(0, row.indexOf(value))), value).toBe(11);
    }
  });

  it('titles the box with the status', () => {
    expect(goalPanelTitle(goal())).toBe(' Goal · active ');
    expect(goalPanelTitle(goal({ status: 'complete' }))).toBe(' Goal · complete ');
  });

  it('truncates a very long objective with an ellipsis', () => {
    const long = 'word '.repeat(200).trim();
    const out = lines(goal({ objective: long }));
    expect(out).toContain('…');
  });
});

describe('buildGoalToolHeader', () => {
  const header = (name: string, args: Record<string, unknown>) =>
    strip([
      buildGoalToolHeader({
        toolCall: { id: 'call_goal', name, args },
        result: { tool_call_id: 'call_goal', output: '', is_error: false },
        bullet: '',
        chip: '',
      })!,
    ]);

  it('drops the plural of a budget unit only in English', () => {
    const oneTurn = { value: 1, unit: 'turns' };
    const halfAnHour = { value: 30, unit: 'minutes' };
    expect(header('SetGoalBudget', oneTurn)).toBe('Set goal budget (1 turn)');
    expect(header('SetGoalBudget', halfAnHour)).toBe('Set goal budget (30 minutes)');

    setLocale('zh');
    expect(header('SetGoalBudget', oneTurn)).toBe('已设置目标预算（1 轮）');
    expect(header('SetGoalBudget', halfAnHour)).toBe('已设置目标预算（30 分钟）');
  });

  it('names the reported status in Chinese, and keeps one it does not know', () => {
    setLocale('zh');
    expect(header('UpdateGoal', { status: 'blocked' })).toBe('已将目标标为「已阻塞」');
    expect(header('UpdateGoal', { status: 'archived' })).toBe('已将目标标为「archived」');
    expect(header('UpdateGoal', {})).toBe('已更新目标状态');
  });
});

describe('GoalSetMessageComponent', () => {
  it('renders a marker-style lifecycle line without repeating the objective', () => {
    const rendered = new GoalSetMessageComponent().render(60);
    expect(rendered[0]).toBe('');
    expect(strip(rendered)).toBe('\n● Goal set');
  });

  it('renders the marker and label in the primary accent', () => {
    const rendered = new GoalSetMessageComponent().render(60);

    expect(rendered[1]).toBe(
      chalk.hex(darkColors.primary).bold(STATUS_BULLET) +
        chalk.hex(darkColors.primary).bold('Goal set'),
    );
  });

  it('keeps the lifecycle line within narrow widths', () => {
    for (const width of [39, 20, 10, 4]) {
      for (const line of new GoalSetMessageComponent().render(width)) {
        expect(visibleWidth(line)).toBeLessThanOrEqual(width);
      }
    }
  });
});

describe('UpcomingGoalAddedMessageComponent', () => {
  it('renders the upcoming-goal confirmation like the goal-set lifecycle line', () => {
    const rendered = new UpcomingGoalAddedMessageComponent().render(80);

    expect(strip(rendered)).toBe(
      '\n● Upcoming goal added. It will start after the current goal is complete.',
    );
    expect(rendered[1]).toBe(
      chalk.hex(darkColors.primary).bold(STATUS_BULLET) +
        chalk.hex(darkColors.primary).bold(
          'Upcoming goal added. It will start after the current goal is complete.',
        ),
    );
  });

  it('wraps the upcoming-goal confirmation within narrow widths', () => {
    for (const width of [39, 20, 10, 4]) {
      for (const line of new UpcomingGoalAddedMessageComponent().render(width)) {
        expect(visibleWidth(line)).toBeLessThanOrEqual(width);
      }
    }
  });
});

describe('GoalStatusMessageComponent', () => {
  it('adds a blank line before the status box', () => {
    const rendered = new GoalStatusMessageComponent(goal()).render(80);

    expect(rendered[0]).toBe('');
    expect(strip([rendered[1]!])).toContain('╭ Goal · active ');
  });

  it('wraps objective blockquotes without clipping them at 80 columns', () => {
    const rendered = new GoalStatusMessageComponent(
      goal({ objective: 'word '.repeat(30).trim() }),
    ).render(80);

    expect(strip(rendered)).not.toContain('...');
  });

  it('keeps the status box within narrow widths', () => {
    const rendered = new GoalStatusMessageComponent(goal({ objective: '管理飞书日历的技能描述 '.repeat(4).trim() }));

    for (const width of [39, 24, 20, 10]) {
      for (const line of rendered.render(width)) {
        expect(visibleWidth(line)).toBeLessThanOrEqual(width);
      }
    }
  });
});

describe('GoalCompletionMessageComponent', () => {
  it('renders the completion headline in green and keeps the stats line indented', () => {
    const message = '✓ Goal complete.\nWorked 1 turn over 2m28s, using 766.9k tokens.';
    const rendered = new GoalCompletionMessageComponent(message).render(80);

    expect(rendered[0]).toBe('');
    expect(rendered[1]?.trimEnd()).toBe(
      chalk.hex(darkColors.success).bold(STATUS_BULLET) +
        chalk.hex(darkColors.success).bold('✓ Goal complete.'),
    );
    expect(strip([rendered[2]!]).trimEnd()).toBe(
      '  Worked 1 turn over 2m28s, using 766.9k tokens.',
    );
  });
});
