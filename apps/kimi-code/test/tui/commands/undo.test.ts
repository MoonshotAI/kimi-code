import { ErrorCodes, KimiError } from '@moonshot-ai/kimi-code-sdk';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { handleUndoCommand } from '#/tui/commands/undo';
import type { SlashCommandHost } from '#/tui/commands/dispatch';
import { setLocale } from '#/tui/i18n';
import type { TranscriptEntry } from '#/tui/types';
import type { UndoSelectorOptions } from '#/tui/components/dialogs/undo-selector';

function entry(partial: Partial<TranscriptEntry> & Pick<TranscriptEntry, 'kind' | 'content'>): TranscriptEntry {
  return {
    id: `t-${Math.random().toString(36).slice(2, 10)}`,
    turnId: undefined,
    renderMode: 'plain',
    ...partial,
  };
}

function hostWith(entries: TranscriptEntry[]): SlashCommandHost {
  return {
    session: { undoHistory: vi.fn(async () => {}) },
    state: {
      transcriptEntries: entries,
      transcriptContainer: { children: [], addChild: vi.fn() },
      ui: { requestRender: vi.fn() },
      appState: { streamingPhase: 'idle' },
    },
    showError: vi.fn(),
  } as unknown as SlashCommandHost;
}

afterEach(() => {
  setLocale('en');
});

describe('/undo with bundled prompts', () => {
  it('removes the bundle cards with their prompt, keeping a standalone skill card before them', async () => {
    const entries: TranscriptEntry[] = [
      entry({ kind: 'user', content: 'earlier question' }),
      entry({
        kind: 'skill_activation',
        content: 'Activated skill: review',
        skillTrigger: 'user-slash',
      }),
      entry({ kind: 'user', content: 'prompt one' }),
      entry({ kind: 'assistant', content: 'answer one' }),
      entry({
        kind: 'skill_activation',
        content: 'Activated skill: security',
        skillTrigger: 'user-slash',
        bundledWithPrompt: true,
      }),
      entry({ kind: 'user', content: 'prompt two' }),
      entry({ kind: 'assistant', content: 'answer two' }),
    ];
    const host = hostWith(entries);

    await handleUndoCommand(host, '1');

    expect(host.session?.undoHistory).toHaveBeenCalledWith(1);
    expect(entries.map((item) => item.content)).toEqual([
      'earlier question',
      'Activated skill: review',
      'prompt one',
      'answer one',
    ]);
  });

  it('removes bundle cards around an interleaved hook result and keeps the hook result', async () => {
    const entries: TranscriptEntry[] = [
      entry({
        kind: 'skill_activation',
        content: 'Activated skill: review',
        skillTrigger: 'user-slash',
        bundledWithPrompt: true,
      }),
      entry({ kind: 'assistant', content: 'hook note', hookResult: true }),
      entry({ kind: 'user', content: 'bundled prompt' }),
      entry({ kind: 'assistant', content: 'bundled answer' }),
    ];
    const host = hostWith(entries);

    await handleUndoCommand(host, '1');

    expect(host.session?.undoHistory).toHaveBeenCalledWith(1);
    expect(entries.map((item) => item.content)).toEqual(['hook note']);
  });

  it('does not count bundle cards as undo anchors of their own', async () => {
    const entries: TranscriptEntry[] = [
      entry({ kind: 'user', content: 'prompt one' }),
      entry({ kind: 'assistant', content: 'answer one' }),
      entry({
        kind: 'skill_activation',
        content: 'Activated skill: review',
        skillTrigger: 'user-slash',
        bundledWithPrompt: true,
      }),
      entry({ kind: 'user', content: 'prompt two' }),
      entry({ kind: 'assistant', content: 'answer two' }),
    ];
    const host = hostWith(entries);

    await handleUndoCommand(host, '2');

    expect(host.session?.undoHistory).toHaveBeenCalledWith(2);
    expect(entries).toHaveLength(0);
  });

  it('restores the selected skill activation metadata with the undone prompt', async () => {
    const activations = [{ skillName: 'review', path: '/work/B/review/SKILL.md' }];
    const entries = [
      entry({ kind: 'assistant', content: 'earlier answer' }),
      entry({
        kind: 'user',
        content: '/skill:review',
        skillNames: ['review'],
        inlineSkillActivations: activations,
      }),
    ];
    const host = hostWith(entries);
    const restoreInputText = vi.fn();
    let options: UndoSelectorOptions | undefined;
    host.restoreInputText = restoreInputText;
    host.mountEditorReplacement = vi.fn((component) => {
      options = (component as unknown as { opts: UndoSelectorOptions }).opts;
    });

    await handleUndoCommand(host);

    expect(options?.choices).toHaveLength(1);
    const selector = options as UndoSelectorOptions;
    selector.onSelect(selector.choices[0]!);
    await vi.waitFor(() => {
      expect(restoreInputText).toHaveBeenCalledWith('/skill:review', activations);
    });
  });

  it('lists a skill the user ran as the command that ran it, in Chinese too', async () => {
    setLocale('zh');
    const entries = [
      entry({
        kind: 'skill_activation',
        content: '已激活技能：review',
        skillName: 'review',
        skillArgs: 'src/a.ts',
        skillTrigger: 'user-slash',
      }),
      entry({ kind: 'assistant', content: 'review result' }),
    ];
    const host = hostWith(entries);
    const restoreInputText = vi.fn();
    let options: UndoSelectorOptions | undefined;
    host.restoreInputText = restoreInputText;
    host.mountEditorReplacement = vi.fn((component) => {
      options = (component as unknown as { opts: UndoSelectorOptions }).opts;
    });

    await handleUndoCommand(host);

    const selector = options as UndoSelectorOptions;
    expect(selector.choices.map((choice) => choice.label)).toEqual(['/review src/a.ts']);
    selector.onSelect(selector.choices[0]!);
    await vi.waitFor(() => {
      expect(restoreInputText).toHaveBeenCalledWith('/review src/a.ts', undefined);
    });
  });

  it.each([
    { args: undefined, typed: '/release-kit:notes' },
    { args: 'v2.0 only', typed: '/release-kit:notes v2.0 only' },
  ])('puts an undone plugin command back as $typed', async ({ args, typed }) => {
    const entries = [
      entry({ kind: 'user', content: 'earlier question' }),
      entry({ kind: 'assistant', content: 'earlier answer' }),
      entry({
        kind: 'plugin_command',
        content: '/release-kit:notes',
        pluginCommandData: {
          activationId: 'activation-1',
          pluginId: 'release-kit',
          commandName: 'notes',
          args,
          trigger: 'user-slash',
        },
      }),
      entry({ kind: 'assistant', content: 'command answer' }),
    ];
    const host = hostWith(entries);
    const restoreInputText = vi.fn();
    let options: UndoSelectorOptions | undefined;
    host.restoreInputText = restoreInputText;
    host.mountEditorReplacement = vi.fn((component) => {
      options = (component as unknown as { opts: UndoSelectorOptions }).opts;
    });

    await handleUndoCommand(host);

    const selector = options as UndoSelectorOptions;
    expect(selector.choices.map((choice) => choice.label)).toEqual(['earlier question', typed]);
    selector.onSelect(selector.choices.at(-1)!);
    await vi.waitFor(() => {
      expect(restoreInputText).toHaveBeenCalledWith(typed, undefined);
    });
    expect(host.session?.undoHistory).toHaveBeenCalledWith(1);
    expect(entries.map((item) => item.content)).toEqual(['earlier question', 'earlier answer']);
  });
});

describe('/undo limits', () => {
  const asked = () => [
    entry({ kind: 'user', content: 'prompt one' }),
    entry({ kind: 'assistant', content: 'answer one' }),
    entry({ kind: 'user', content: 'prompt two' }),
    entry({ kind: 'assistant', content: 'answer two' }),
  ];
  const prompt = { role: 'user', origin: { kind: 'user' } };
  const answer = { role: 'assistant' };

  function hostWithContext(getContext: () => Promise<unknown>, undoHistory = vi.fn(async () => {})) {
    const entries = asked();
    const host = hostWith(entries);
    Object.assign(host.session!, { getContext, undoHistory });
    host.appendTranscriptEntry = (added) => { entries.push(added); };
    return { host, undoHistory, texts: () => entries.map((item) => item.content) };
  }

  it.each([
    { name: 'a prompt without an origin', history: [prompt, answer, { role: 'user' }, answer] },
    { name: 'a skill the user ran', history: [prompt, answer, { role: 'user', origin: { kind: 'skill_activation', trigger: 'user-slash' } }, answer] },
    { name: 'a plugin command the user ran', history: [{ role: 'user', origin: { kind: 'plugin_command', trigger: 'user-slash' } }, prompt, answer] },
  ])('counts $name', async ({ history }) => {
    const { host, undoHistory, texts } = hostWithContext(async () => ({ history }));

    await handleUndoCommand(host, '2');

    expect(undoHistory).toHaveBeenCalledWith(2);
    expect(texts()).toEqual([]);
  });

  it.each([
    { name: 'text the app added', history: [prompt, answer, { role: 'user', origin: { kind: 'injection' } }], reason: '' },
    { name: 'an empty engine wake-up', history: [prompt, answer, { role: 'user', content: [], origin: { kind: 'user' } }], reason: '' },
    { name: 'a skill the model ran', history: [prompt, { role: 'user', origin: { kind: 'skill_activation', trigger: 'model-tool' } }], reason: '' },
    { name: 'a background result', history: [prompt, { role: 'user', origin: { kind: 'background_task' } }], reason: '' },
    { name: 'a prompt before the last compaction', history: [prompt, { role: 'user', origin: { kind: 'compaction_summary' } }, prompt, answer], reason: ' after the last compaction' },
  ])('does not count $name', async ({ history, reason }) => {
    const { host, undoHistory, texts } = hostWithContext(async () => ({ history }));

    await handleUndoCommand(host, '2');

    expect(undoHistory).not.toHaveBeenCalled();
    expect(texts()).toEqual([
      'prompt one',
      'answer one',
      'prompt two',
      'answer two',
      `Cannot undo 2 prompts; only 1 prompt can be undone in the active context${reason}.`,
    ]);
  });

  it('goes by the messages on screen when the conversation cannot be read', async () => {
    const { host, undoHistory } = hostWithContext(async () => { throw new Error('not ready'); });

    await handleUndoCommand(host, '2');

    expect(undoHistory).toHaveBeenCalledWith(2);
  });

  it('keeps the messages and says who has the conversation open', async () => {
    const occupied = new KimiError(ErrorCodes.SESSION_OCCUPIED, 'This session is open in Kimi Desktop.');
    const { host, texts } = hostWithContext(async () => ({ history: [prompt] }), vi.fn(async () => { throw occupied; }));

    await handleUndoCommand(host, '1');

    expect(host.showError).toHaveBeenCalledExactlyOnceWith(expect.stringContaining('This session is open in Kimi Desktop.'));
    expect(host.showError).not.toHaveBeenCalledWith(expect.stringContaining('Failed to undo'));
    expect(texts()).toEqual(['prompt one', 'answer one', 'prompt two', 'answer two']);
  });
});
