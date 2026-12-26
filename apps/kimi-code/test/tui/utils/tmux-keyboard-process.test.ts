import { spawn } from 'node:child_process';
import { EventEmitter } from 'node:events';

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import {
  detectTmuxKeyboardWarning,
  TMUX_EXTENDED_KEYS_FORMAT_XTERM_WARNING,
  TMUX_EXTENDED_KEYS_OFF_WARNING,
} from '#/tui/utils/tmux-keyboard';

vi.mock('node:child_process', async (importOriginal) => ({
  ...(await importOriginal<typeof import('node:child_process')>()),
  spawn: vi.fn(),
}));

const INSIDE_TMUX = { TMUX: '/tmp/tmux-501/default,1,0' };

type Answer = { readonly prints: readonly string[]; readonly exits: number } | 'missing' | 'hangs';

function answerWith(answers: Record<string, Answer>) {
  const killed: string[] = [];
  vi.mocked(spawn).mockImplementation(((_command: string, args: readonly string[]) => {
    const option = args.at(-1) ?? '';
    const stdout = new EventEmitter();
    const child = Object.assign(new EventEmitter(), { stdout, kill: () => killed.push(option) });
    const answer = answers[option];
    queueMicrotask(() => {
      if (answer === 'missing') child.emit('error', new Error('spawn tmux ENOENT'));
      if (answer === undefined || typeof answer === 'string') return;
      for (const chunk of answer.prints) stdout.emit('data', Buffer.from(chunk));
      child.emit('close', answer.exits);
    });
    return child;
  }) as never);
  return { killed };
}

describe('the keyboard check inside tmux', () => {
  beforeEach(() => {
    vi.mocked(spawn).mockReset();
    vi.useFakeTimers();
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it.each<[string, Record<string, Answer>, string | undefined]>([
    [
      'warns when modified Enter keys are off',
      { 'extended-keys': { prints: ['of', 'f\n'], exits: 0 }, 'extended-keys-format': { prints: ['csi-u\n'], exits: 0 } },
      TMUX_EXTENDED_KEYS_OFF_WARNING.en,
    ],
    [
      'warns about the xterm format',
      { 'extended-keys': { prints: ['on\n'], exits: 0 }, 'extended-keys-format': { prints: ['xterm\n'], exits: 0 } },
      TMUX_EXTENDED_KEYS_FORMAT_XTERM_WARNING.en,
    ],
    [
      'accepts a tmux that is too old to know the format',
      { 'extended-keys': { prints: ['on\n'], exits: 0 }, 'extended-keys-format': { prints: ['xterm'], exits: 1 } },
      undefined,
    ],
    ['stays quiet when tmux cannot be started', { 'extended-keys': 'missing', 'extended-keys-format': 'missing' }, undefined],
  ])('%s', async (_case, answers, warning) => {
    answerWith(answers);

    await expect(detectTmuxKeyboardWarning(INSIDE_TMUX)).resolves.toBe(warning);

    expect(vi.mocked(spawn).mock.calls.map(([command, args]) => [command, ...args])).toEqual([
      ['tmux', 'show', '-gv', 'extended-keys'],
      ['tmux', 'show', '-gv', 'extended-keys-format'],
    ]);
    expect(vi.getTimerCount()).toBe(0);
  });

  it('gives up on a tmux that does not answer within two seconds and stops it', async () => {
    const { killed } = answerWith({
      'extended-keys': 'hangs',
      'extended-keys-format': { prints: ['xterm\n'], exits: 0 },
    });
    const settled = vi.fn();
    void detectTmuxKeyboardWarning(INSIDE_TMUX).then(settled);

    await vi.advanceTimersByTimeAsync(1999);
    expect(settled).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(1);

    expect(settled).toHaveBeenCalledWith(undefined);
    expect(killed).toEqual(['extended-keys']);
  });
});
