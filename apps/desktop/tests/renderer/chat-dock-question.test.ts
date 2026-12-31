// @vitest-environment jsdom
import { h, ref } from 'vue';
import { describe, expect, it } from 'vitest';

import type { UIQuestion } from '../../src/renderer/core/client/types';
import ChatDock from '../../src/renderer/components/chat/ChatDock.vue';
import { pressKey, settle, typeInto, useLiveUi } from './support/liveUi';

const OTHER_TEXT = 'Ship it behind a feature flag';
const question: UIQuestion = {
  questionId: 'question-1',
  sessionId: 'session-1',
  toolCallId: 'call-1',
  questions: [
    {
      id: 'framework',
      question: 'Which framework should we use?',
      options: [
        { id: 'vue', label: 'Vue' },
        { id: 'react', label: 'React' },
      ],
      multiSelect: false,
      allowOther: true,
    },
    {
      id: 'release',
      question: 'How should we release it?',
      options: [
        { id: 'all', label: 'All at once' },
        { id: 'canary', label: 'Canary first' },
      ],
      multiSelect: false,
      allowOther: true,
    },
  ],
};

const ui = useLiveUi();

describe('ChatDock pending questions', () => {
  it('preserves the current step and answers when the same question is replayed after a reset', async () => {
    const current = ref<UIQuestion | undefined>(question);
    const answers: unknown[][] = [];
    const { screen } = await ui.mount(() => h(ChatDock, {
      dockPanel: null,
      bashTasks: [],
      subagentTasks: [],
      bashRunning: 0,
      subagentRunning: 0,
      todoDoneCount: 0,
      hasDockWork: false,
      todos: [],
      pendingQuestion: current.value,
      onAnswer: (...args: unknown[]) => answers.push(args),
    }));
    const button = (name: string) => screen.getByRole('button', { name }) as HTMLButtonElement;
    const otherAnswer = () => screen.getByRole('textbox') as HTMLInputElement;

    screen.getByText('Vue').click();
    await settle();
    button('Next question').click();
    await settle();
    expect(screen.getByText('How should we release it?')).toBeTruthy();
    typeInto(otherAnswer(), OTHER_TEXT);
    await settle();
    expect(button('Submit').disabled).toBe(false);

    current.value = undefined;
    await settle();
    expect(screen.queryByText('How should we release it?')).toBeNull();
    expect(screen.queryByRole('button', { name: 'Submit' })).toBeNull();
    pressKey('Enter');
    await settle();
    expect(answers, 'a question that left the screen no longer reacts to the keyboard').toEqual([]);

    current.value = { ...question };
    await settle();
    expect(screen.getByText('How should we release it?')).toBeTruthy();
    expect(button('Previous question').disabled).toBe(false);
    expect(button('Submit').disabled).toBe(false);

    button('Previous question').click();
    await settle();
    expect(screen.getByText('Which framework should we use?')).toBeTruthy();
    button('Next question').click();
    await settle();
    expect(otherAnswer().value).toBe(OTHER_TEXT);

    pressKey('Enter');
    await settle();
    expect(answers, 'both answers survived the replay and Enter submits them once').toEqual([['question-1', expect.objectContaining({
      answers: {
        framework: { kind: 'single', optionId: 'vue' },
        release: { kind: 'other', text: OTHER_TEXT },
      },
    })]]);

    current.value = { ...question, questionId: 'question-2' };
    await settle();
    expect(screen.getByText('Which framework should we use?')).toBeTruthy();
    expect(otherAnswer().value).toBe('');
    expect(button('Next question').disabled).toBe(true);
    pressKey('Enter');
    await settle();
    expect(answers).toHaveLength(1);
  });
});
