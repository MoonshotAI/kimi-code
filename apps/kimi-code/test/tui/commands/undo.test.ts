import { describe, expect, it, vi } from 'vitest';

import { handleUndoCommand } from '#/tui/commands/undo';
import type { SlashCommandHost } from '#/tui/commands/dispatch';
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

