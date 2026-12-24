import { stripVTControlCharacters } from 'node:util';

import type { Component } from '@moonshot-ai/pi-tui';
import { describe, expect, it, vi } from 'vitest';

import type { SlashCommandHost } from '#/tui/commands/dispatch';
import { promptSshPassword } from '#/tui/commands/prompts';

const paste = (text: string) => `\u001B[200~${text}\u001B[201~`;

function ask() {
  const release = vi.fn();
  const restoreEditor = vi.fn();
  let dialog: Component | undefined;
  let replaced: (() => void) | undefined;
  const answer = promptSshPassword({
    beginAuthBlock: () => release,
    restoreEditor,
    mountEditorReplacement: (component: Component, _options: unknown, onReplaced: () => void) => {
      dialog = component;
      replaced = onReplaced;
    },
  } as unknown as SlashCommandHost, 'build-box');
  return {
    answer,
    release,
    restoreEditor,
    replace: () => replaced?.(),
    type: (...keys: string[]) => { for (const key of keys) dialog?.handleInput?.(key); },
    shown: () => stripVTControlCharacters(dialog?.render(100).join('\n') ?? ''),
  };
}

describe('asking for an SSH password', () => {
  it('uses the password exactly as typed, spaces included, and never shows it', async () => {
    const { answer, release, restoreEditor, type, shown } = ask();
    expect(shown()).toContain('Enter SSH password for build-box');
    expect(shown()).toContain('The password is used only in this process and is never saved.');

    type('\r');
    expect(shown()).toContain('SSH password cannot be empty.');
    type(paste(' secret '));
    expect(shown()).not.toContain('secret');
    expect(release).not.toHaveBeenCalled();
    type('\r');

    expect(await answer).toBe(' secret ');
    expect(restoreEditor).toHaveBeenCalledOnce();
    expect(release).toHaveBeenCalledOnce();
  });

  it.each([
    { name: 'the user presses Esc', leave: (prompt: ReturnType<typeof ask>) => { prompt.type(paste('secret'), '\u001B'); } },
    { name: 'another panel takes its place', leave: (prompt: ReturnType<typeof ask>) => { prompt.replace(); } },
  ])('gives up without a password when $name', async ({ leave }) => {
    const prompt = ask();

    leave(prompt);

    expect(await prompt.answer).toBeUndefined();
    expect(prompt.release).toHaveBeenCalledOnce();
  });
});
