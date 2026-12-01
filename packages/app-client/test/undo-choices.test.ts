import { describe, expect, it } from 'vitest';
import { createKimiI18n } from '@moonshot-ai/app-i18n';
import type { ChatTurn } from '@moonshot-ai/app-core/client/types';
import type { Translator } from '@moonshot-ai/app-core/contracts';
import { undoChoicesOf } from '../src/lib/undoChoices';

const i18n = createKimiI18n({ locale: 'en' });
const t: Translator = (key, params) => (params === undefined ? i18n.global.t(key) : i18n.global.t(key, params));

function userTurn(overrides: Partial<ChatTurn> & { id: string }): ChatTurn {
  return { role: 'user', no: 1, text: '', ...overrides };
}

describe('undoChoicesOf', () => {
  it('offers one row per undoable turn after the last compaction, oldest first', () => {
    const choices = undoChoicesOf(
      [
        userTurn({ id: 'a', text: 'first', undoTurnId: 'turn-a' }),
        userTurn({ id: 'b', text: 'second', undoTurnId: 'turn-b' }),
        { role: 'compaction', id: 'c', no: 3, text: '' } as ChatTurn,
        userTurn({ id: 'd', text: 'third', undoTurnId: 'turn-d' }),
        userTurn({ id: 'e', text: 'fourth', undoTurnId: 'turn-e' }),
      ],
      { t },
    );
    expect(choices.map((choice) => choice.turnId)).toEqual(['turn-d', 'turn-e']);
    expect(choices.map((choice) => choice.label)).toEqual(['third', 'fourth']);
  });

  it('leaves out turns the per-turn undo cannot reach', () => {
    const choices = undoChoicesOf(
      [
        userTurn({ id: 'a', text: 'plain', undoTurnId: 'turn-a' }),
        userTurn({ id: 'b', text: 'steered', undoTurnId: 'turn-b', steered: true }),
        userTurn({ id: 'c', text: 'plugin', undoTurnId: 'turn-c', pluginCommand: { pluginId: 'p', commandName: 'c' } }),
        { role: 'assistant', id: 'd', no: 4, text: 'answer' } as ChatTurn,
        userTurn({ id: 'e', text: 'no anchor' }),
      ],
      { t },
    );
    expect(choices.map((choice) => choice.turnId)).toEqual(['turn-a']);
  });

  it('labels a message by its single-line text, its slash form, or its images', () => {
    const choices = undoChoicesOf(
      [
        userTurn({ id: 'a', text: 'multi\n   line   text', undoTurnId: 'turn-a' }),
        userTurn({
          id: 'b',
          text: '',
          undoTurnId: 'turn-b',
          skillActivation: { name: 'review', args: 'src/index.ts' },
        }),
        userTurn({ id: 'c', text: '', undoTurnId: 'turn-c', skillActivation: { name: 'review' } }),
        userTurn({
          id: 'd',
          text: '',
          undoTurnId: 'turn-d',
          attachments: [{ kind: 'image', url: '/a.png' }, { kind: 'image', url: '/b.png' }, { kind: 'file', name: 'x' }],
        }),
        userTurn({ id: 'e', text: '   ', undoTurnId: 'turn-e' }),
      ],
      { t },
    );
    expect(choices.map((choice) => choice.label)).toEqual([
      'multi line text',
      '/review src/index.ts',
      '/review',
      'User message (2 images)',
      'User message',
    ]);
  });

  it('carries the composer payload the per-turn undo restores', () => {
    const [choice] = undoChoicesOf(
      [
        userTurn({
          id: 'a',
          text: 'look at this',
          undoTurnId: 'turn-a',
          attachments: [{ kind: 'image', url: '/a.png' }],
        }),
      ],
      { t },
    );
    expect(choice?.text).toBe('look at this');
    expect(choice?.attachments).toEqual([{ kind: 'image', url: '/a.png' }]);
    expect(choice?.snapshot).toBeUndefined();
  });

  it('returns nothing when no turn can be undone', () => {
    expect(undoChoicesOf([], { t })).toEqual([]);
    expect(undoChoicesOf([userTurn({ id: 'a', text: 'x' })], { t })).toEqual([]);
  });
});
