import { describe, expect, it, vi } from 'vitest';
import type { UIQuestion } from '../../../src/renderer/core/client/types';
import { answerRecord, questionDraft, replyToQuestion } from '../../../src/renderer/features/projects/projectQuestion';

const asked: UIQuestion = {
  questionId: 'q1',
  sessionId: 's1',
  questions: [
    { id: 'when', question: 'How often?', options: [{ id: 'daily', label: 'Every morning' }] },
    { id: 'where', question: 'Where?', options: [{ id: 'web', label: 'On the web' }] },
    { id: 'who', question: 'For whom?', options: [{ id: 'team', label: 'The team' }] },
  ],
};

describe('answering a project question with a chat message', () => {
  it('sends the message once, as the reply to the open questions, with the answers already chosen', async () => {
    questionDraft('q1').answers = { when: { kind: 'single', optionId: 'daily' } };
    const respond = vi.fn(async () => 'answered' as const);
    expect(await replyToQuestion(asked, { text: ' Only for me, by mail ', attachments: [] }, respond)).toBe('answered');
    expect(respond).toHaveBeenCalledTimes(1);
    expect(respond).toHaveBeenCalledWith('q1', {
      answers: {
        when: { kind: 'single', optionId: 'daily' },
        where: { kind: 'other', text: 'Only for me, by mail' },
        who: { kind: 'other', text: 'Answered together with "Where?" in the same reply.' },
      },
      method: 'enter',
    });
  });

  it('leaves files and empty messages to the ordinary send', async () => {
    const respond = vi.fn(async () => 'answered' as const);
    expect(await replyToQuestion(asked, { text: 'see this', attachments: [{}] }, respond)).toBe('skipped');
    expect(await replyToQuestion(asked, { text: '  ', attachments: [] }, respond)).toBe('skipped');
    expect(respond).not.toHaveBeenCalled();
  });

  it('shows one typed message once in the record, without the note meant for the model', () => {
    expect(answerRecord([
      { question: 'How often?', answer: 'Every morning' },
      { question: 'Where?', answer: 'Only for me, by mail' },
      { question: 'For whom?', answer: 'Answered together with "Where?" in the same reply.' },
    ])).toEqual([
      { questions: ['How often?'], answer: 'Every morning' },
      { questions: ['Where?', 'For whom?'], answer: 'Only for me, by mail' },
    ]);
  });
});
