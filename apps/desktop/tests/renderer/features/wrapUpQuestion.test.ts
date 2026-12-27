import { describe, expect, it } from 'vitest';

import type { ToolCall } from '../../../src/renderer/core/client/types';
import { canChoose, choiceText, openWrapUpQuestion, takesRecommended, wrapUpQuestion } from '../../../src/renderer/features/chat/projectTools';
import { assistantRenderBlocks } from '../../../src/renderer/features/chatTurnRendering';
import { assistant, incoming, tool, user } from './fixtures/projectTurns';

const wrapUp = (ask?: string, options?: unknown, overrides: Partial<ToolCall> = {}) =>
  tool('WrapUp', { recap: 'Both are ready.', ask, options }, { ok: true, recap: 'Both are ready.', ask, options }, overrides);
const choice = (ask = 'Merge now?') => wrapUp(ask, ['Merge PR 12 into main', 'Wait']);

describe('which wrap-up shows buttons', () => {
  it('takes the last one, also with text or a compaction after it', () => {
    const open = choice();
    const turns = [user('Go'), assistant([choice('Earlier?')]), user('Next'), assistant(['Ready.', open, 'Over to you.'], { daemonTurnId: 2 })];
    expect(openWrapUpQuestion(turns)).toEqual({ toolId: open.id, ask: 'Merge now?', options: ['Merge PR 12 into main', 'Wait'] });
    expect(openWrapUpQuestion([...turns, { ...user(''), role: 'compaction' }])?.toolId).toBe(open.id);
  });

  it('takes none once the user wrote after it', () => {
    const turns = [user('Go'), assistant([choice()], { daemonTurnId: 1 })];
    expect(openWrapUpQuestion([...turns, user('Something else')])).toBeUndefined();
    expect(openWrapUpQuestion([...turns, user('Thanks'), assistant(['Welcome.'], { daemonTurnId: 2 })])).toBeUndefined();
  });

  it('keeps it through reports of sub-sessions, until a newer question with options', () => {
    const open = choice();
    const report = (id: number, ...parts: (string | ToolCall)[]) => [incoming(`m${id}`, 'Done.', { fromAgentId: 'tests' }), assistant(parts, { daemonTurnId: id })];
    const turns = [user('Go'), assistant([open], { daemonTurnId: 1 }), ...report(2, 'Tests pass.'), ...report(3, 'All in.', wrapUp()), ...report(4, 'So far so good.')];
    expect(openWrapUpQuestion(turns)?.toolId).toBe(open.id);
    const newer = choice('Release now?');
    expect(openWrapUpQuestion([...turns, ...report(5, 'Ready.', newer)])?.toolId).toBe(newer.id);
  });

  it('does not go back to a question that a later wrap-up of the turn left out', () => {
    expect(openWrapUpQuestion([user('Go'), assistant([choice(), wrapUp()])])).toBeUndefined();
    const kept = choice();
    expect(openWrapUpQuestion([user('Go'), assistant([kept, { ...choice(), status: 'error' }])])?.toolId).toBe(kept.id);
  });

  it('needs a question, two options and an accepted call', () => {
    for (const call of [wrapUp('Merge now?'), wrapUp(undefined, ['A', 'B']), wrapUp('Merge now?', ['A']), wrapUp('Merge now?', ['A', 2]), wrapUp('Merge now?', ['A', 'B'], { status: 'error' }), wrapUp('Merge now?', ['A', 'B'], { status: 'running' })]) {
      expect(wrapUpQuestion(call)).toBeUndefined();
    }
  });
});

describe('a question about several things', () => {
  const call = (items: unknown, echoed: unknown = items) => {
    const base = { recap: 'All three are ready.', ask: 'Which ones?', options: ['Add to main', 'Leave'] };
    return wrapUpQuestion(tool('WrapUp', { ...base, items }, { ok: true, ...base, items: echoed }));
  };

  it('lists them once each, also when only the call has them', () => {
    expect(call(['Fix login', ' Faster search ', 'Fix login'])?.items).toEqual(['Fix login', 'Faster search']);
    expect(call(['Fix login'], undefined)?.items).toEqual(['Fix login']);
    for (const items of [undefined, [], ['Fix login', 2], 'Fix login']) expect(call(items)).not.toHaveProperty('items');
  });

  it('sends what the button says, for at least one of them', () => {
    const question = call(['Fix login', 'Faster search'])!;
    expect(choiceText('Add to main', ['Fix login', 'Faster search'])).toBe('Add to main: Fix login, Faster search');
    expect(choiceText('Add to main', [])).toBe('Add to main');
    expect(canChoose(question, 'Add to main', ['Fix login'])).toBe(true);
    expect(canChoose(question, 'Add to main', [])).toBe(false);
    expect(canChoose(question, 'Add to main', ['Something else'])).toBe(false);
    expect(canChoose(wrapUpQuestion(choice())!, 'Wait', [])).toBe(true);
    const long = Array.from({ length: 10 }, (_, index) => `${index} ${'x'.repeat(900)}`);
    expect(canChoose(call(long)!, 'Leave', long.slice(0, 8))).toBe(true);
    expect(canChoose(call(long)!, 'Leave', long)).toBe(false);
  });
});

describe('the recommended answer', () => {
  const advised = (recommended: unknown) => {
    const base = { recap: 'Both are ready.', ask: 'Merge now?', options: ['Merge PR 12 into main', 'Wait'] };
    return wrapUpQuestion(tool('WrapUp', { ...base, recommended }, { ok: true, ...base, recommended }));
  };
  const key = (overrides: Partial<Record<'key' | 'metaKey' | 'ctrlKey' | 'altKey' | 'shiftKey' | 'repeat' | 'defaultPrevented', unknown>> = {}) =>
    ({ key: 'Enter', metaKey: true, ctrlKey: false, altKey: false, shiftKey: false, repeat: false, defaultPrevented: false, ...overrides }) as KeyboardEvent;

  it('is one of the options, and a card without one has none', () => {
    expect(advised('Wait')?.recommended).toBe('Wait');
    for (const recommended of [undefined, 'Merge', 2]) expect(advised(recommended)).not.toHaveProperty('recommended');
    expect(wrapUpQuestion(choice())).not.toHaveProperty('recommended');
  });

  it('is taken with Command+Enter, or Ctrl+Enter off Apple, where the key would send nothing else', () => {
    expect(takesRecommended(key(), 'nothing', true)).toBe(true);
    expect(takesRecommended(key(), 'empty-message-box', true)).toBe(true);
    expect(takesRecommended(key({ metaKey: false, ctrlKey: true }), 'nothing', false)).toBe(true);
    expect(takesRecommended(key(), 'message-box', true)).toBe(false);
    expect(takesRecommended(key(), 'elsewhere', true)).toBe(false);
    for (const overrides of [{ key: 'a' }, { metaKey: false }, { ctrlKey: true }, { altKey: true }, { shiftKey: true }, { repeat: true }, { defaultPrevented: true }]) {
      expect(takesRecommended(key(overrides), 'nothing', true)).toBe(false);
    }
    expect(takesRecommended(key(), 'nothing', false)).toBe(false);
  });
});

describe('the question in the answer', () => {
  const drawn = (parts: (string | ToolCall)[], state: 'completed' | 'running' = 'completed') =>
    assistantRenderBlocks(assistant(parts, { daemonTurnState: state }), { project: {} }).map((block) => (block.kind === 'project' ? block.question : block.kind));

  it('stands last, without the recap when the turn has text, and only once the turn has ended', () => {
    expect(drawn([choice(), 'Ready.'])).toEqual(['text', 'alone']);
    expect(drawn([choice()])).toEqual(['after-recap']);
    expect(drawn(['Ready.', choice(), choice()])).toEqual(['text', 'alone']);
    expect(drawn(['Ready.', choice()], 'running')).toEqual(['text']);
    expect(drawn(['Ready.', wrapUp('Merge now?')])).toEqual(['text']);
  });
});
