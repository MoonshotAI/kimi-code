// @vitest-environment jsdom
import { h } from 'vue';
import { describe, expect, it } from 'vitest';

import type { AppGoal } from '../../src/renderer/core/api';
import ChatDock from '../../src/renderer/components/chat/ChatDock.vue';
import { ConfirmDialogHost } from '../../src/renderer/features';
import { settle, useLiveUi, type Screen } from './support/liveUi';

const activeGoal: AppGoal = {
  goalId: 'g1',
  objective: 'Tag the release in git',
  status: 'active',
  turnsUsed: 1,
  tokensUsed: 0,
  wallClockMs: 0,
  budget: {
    tokenBudget: null,
    remainingTokens: null,
    turnBudget: null,
    remainingTurns: null,
    wallClockBudgetMs: null,
    remainingWallClockMs: null,
    overBudget: false,
  },
};

const ui = useLiveUi({ sessions: [{ id: 's1' }] });

async function openGoalPanel(): Promise<Screen> {
  await ui.openSession('s1');
  ui.server.onAgentGoal!('s1', 'main', activeGoal);
  const { screen } = await ui.mount(() => [
    h(ChatDock, {
      dockPanel: 'goal',
      bashTasks: [],
      subagentTasks: [],
      bashRunning: 0,
      subagentRunning: 0,
      todoDoneCount: 0,
      hasDockWork: true,
      todos: [],
    }),
    h(ConfirmDialogHost),
  ]);
  return screen;
}

async function cancelGoalAndAnswer(screen: Screen, answer: 'Yes' | 'No'): Promise<void> {
  screen.getByRole('button', { name: 'Cancel' }).click();
  await settle();
  const dialog = screen.getByRole('dialog');
  expect(dialog.textContent).toContain('Cancel this goal? It cannot be resumed afterwards.');
  const buttons = [...dialog.querySelectorAll('button')].map(button => button.textContent?.trim());
  expect(buttons).toEqual(expect.arrayContaining(['Yes', 'No']));
  [...dialog.querySelectorAll('button')].find(button => button.textContent?.trim() === answer)!.click();
  await settle();
}

describe('desktop ChatDock goal cancel', () => {
  it('asks before cancelling and keeps the goal when the user answers No', async () => {
    const screen = await openGoalPanel();

    await cancelGoalAndAnswer(screen, 'No');

    expect(ui.sent('updateSession')).toEqual([]);
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(screen.getByText('Tag the release in git')).toBeTruthy();
  });

  it('cancels the goal once the user answers Yes', async () => {
    const screen = await openGoalPanel();

    await cancelGoalAndAnswer(screen, 'Yes');

    expect(ui.sent('updateSession')).toEqual([['s1', { goalControl: 'cancel' }]]);
  });
});
