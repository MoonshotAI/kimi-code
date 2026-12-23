// @vitest-environment jsdom
import { ref } from 'vue';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const editGoalObjective = vi.hoisted(() => vi.fn<(objective: string) => Promise<boolean>>());

vi.mock('../../../src/renderer/client/composables', async (importOriginal) => {
  const vue = await import('vue');
  return {
    ...(await importOriginal<typeof import('../../../src/renderer/client/composables')>()),
    useConversationStatus: () => ({ status: vue.ref({ cwd: '/work' }) }),
  };
});
vi.mock('../../../src/renderer/client/client', () => ({ useKimiWebClient: () => ({ editGoalObjective }) }));

vi.mock('../../../src/renderer/markdown', async () => {
  const vue = await import('vue');
  return {
    Markdown: vue.defineComponent({ props: ['text'], setup: (props) => () => vue.h('div', String(props.text ?? '')) }),
  };
});

import type { AppGoal } from '../../../src/renderer/core/api';
import GoalPanel from '../../../src/renderer/features/chat/dock/GoalPanel.vue';
import { cleanup, msg, press, render, screen, settle } from './helpers/dom';

const goal: AppGoal = {
  goalId: 'g1',
  objective: 'Ship the settings page',
  status: 'active',
  turnsUsed: 1,
  tokensUsed: 100,
  wallClockMs: 1000,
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

const editing = ref(true);
const editor = (): HTMLTextAreaElement => {
  const found = document.querySelector('textarea');
  if (found === null) throw new Error('The goal editor is closed');
  return found;
};
const button = (name: string): HTMLElement => screen.getByRole('button', { name });

async function openEditorWith(objective: string): Promise<void> {
  const openedAt = Date.now();
  editing.value = true;
  render(GoalPanel, () => ({
    goal,
    editing: editing.value,
    'onUpdate:editing': (value: boolean) => {
      editing.value = value;
    },
  }));
  await settle();
  expect(editor().value).toBe('Ship the settings page');
  editor().value = objective;
  editor().dispatchEvent(new Event('input', { bubbles: true }));
  await vi.waitFor(() => expect(Date.now()).toBeGreaterThan(openedAt));
}

beforeEach(() => {
  vi.stubGlobal('ResizeObserver', class {
    observe(): void {}
    disconnect(): void {}
  });
  editGoalObjective.mockReset().mockResolvedValue(true);
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe('editing the goal of a session', () => {
  it('saves the new goal and closes the editor', async () => {
    await openEditorWith('Ship the settings page and its tests');

    button(msg('status.goalEditSave')).click();
    await settle();
    expect(editGoalObjective).toHaveBeenCalledExactlyOnceWith('Ship the settings page and its tests');
    expect(editing.value).toBe(false);
  });

  it('saves with Enter and leaves Shift+Enter for a new line', async () => {
    await openEditorWith('Ship it today');

    editor().dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', shiftKey: true, bubbles: true, cancelable: true }));
    await settle();
    expect(editGoalObjective).not.toHaveBeenCalled();
    press(editor(), 'Enter');
    await settle();
    expect(editGoalObjective).toHaveBeenCalledExactlyOnceWith('Ship it today');
  });

  it('keeps the editor open with the typed goal when saving fails, so it can be retried', async () => {
    editGoalObjective.mockResolvedValue(false);
    await openEditorWith('Ship it today');

    button(msg('status.goalEditSave')).click();
    await settle();
    expect(editing.value).toBe(true);
    expect(editor().value).toBe('Ship it today');

    editGoalObjective.mockResolvedValue(true);
    button(msg('status.goalEditSave')).click();
    await settle();
    expect(editGoalObjective).toHaveBeenLastCalledWith('Ship it today');
    expect(editing.value).toBe(false);
  });

  it.each([
    ['Discard', () => button(msg('status.goalEditDiscard')).click()],
    ['Escape', () => press(editor(), 'Escape')],
  ])('closes without saving on %s', async (_name, dismiss) => {
    await openEditorWith('A goal I changed my mind about');

    dismiss();
    await settle();
    expect(editing.value).toBe(false);
    expect(editGoalObjective).not.toHaveBeenCalled();
  });
});
