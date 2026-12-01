import { describe, expect, it } from 'bun:test';
import { EventEmitter } from 'node:events';

import {
  promptForForcedUpgradeChoice,
  remainingSkipSeconds,
} from '#/cli/update/forced-prompt';
import {
  createInstallPromptChoices,
  getDefaultInstallPromptSelection,
  moveInstallPromptSelection,
  promptForInstallChoice,
} from '#/cli/update/prompt';

describe('install prompt helpers', () => {
  it('defaults the selection to "Install update now"', () => {
    const choices = createInstallPromptChoices({
      kind: 'upgrade',
      target: { channel: 'stable', version: '0.0.2-beta.1' },
    });

    expect(getDefaultInstallPromptSelection(choices)).toBe(0);
    expect(choices[0]).toEqual({
      value: 'install',
      label: 'Install update now (0.0.2-beta.1)',
    });
    expect(choices[1]).toEqual({
      value: 'skip',
      label: 'Continue with current version',
    });
  });

  it('offers a bidirectional channel switch without calling it a downgrade', () => {
    const choices = createInstallPromptChoices({
      kind: 'switch-channel',
      sourceChannel: 'stable',
      target: { channel: 'canary', version: '0.0.0-canary.42' },
    });

    expect(choices).toEqual([
      { value: 'install', label: 'Switch to canary now (0.0.0-canary.42)' },
      { value: 'skip', label: 'Stay on stable' },
    ]);
  });

  it('moves selection with arrow directions and clamps at the edges', () => {
    expect(moveInstallPromptSelection(1, 'up', 2)).toBe(0);
    expect(moveInstallPromptSelection(0, 'up', 2)).toBe(0);
    expect(moveInstallPromptSelection(0, 'down', 2)).toBe(1);
    expect(moveInstallPromptSelection(1, 'down', 2)).toBe(1);
  });
});

describe('promptForInstallChoice', () => {
  it('renders the changelog, source channel, target channel, and versions', async () => {
    const CHANGELOG_URL = 'https://moonshotai.github.io/kimi-code/en/release-notes/changelog.html';

    const input = Object.assign(new EventEmitter(), {
      isRaw: false,
      setRawMode: () => {},
      resume: () => {},
      off: () => {},
    }) as unknown as NodeJS.ReadStream;

    const outputChunks: string[] = [];
    const output = {
      write: (chunk: string) => {
        outputChunks.push(chunk);
        return true;
      },
    } as NodeJS.WriteStream;

    const promptPromise = promptForInstallChoice({
      currentVersion: '2.3.3',
      plan: {
        kind: 'switch-channel',
        sourceChannel: 'stable',
        target: { channel: 'canary', version: '0.0.0-canary.42' },
      },
      installCommand: 'npm install -g @moonshot-ai/kimi-code@0.0.0-canary.42',
      installSource: 'npm-global',
      input,
      output,
    });

    input.emit('keypress', '', { name: 'escape' });
    await promptPromise;

    const rendered = outputChunks.join('');
    expect(rendered).toContain(CHANGELOG_URL);
    expect(rendered).toContain('View changelog');
    expect(rendered).toContain('stable -> canary');
    expect(rendered).toContain('2.3.3');
    expect(rendered).toContain('0.0.0-canary.42');
  });

  it('settles as skip when stdin ends before an answer', async () => {
    const input = Object.assign(new EventEmitter(), {
      isRaw: false,
      setRawMode: () => {},
      resume: () => {},
    }) as unknown as NodeJS.ReadStream;
    const output = { write: () => true } as unknown as NodeJS.WriteStream;

    const promptPromise = promptForInstallChoice({
      currentVersion: '2.3.3',
      plan: { kind: 'upgrade', target: { channel: 'stable', version: '2.4.0' } },
      installCommand: 'npm install -g @moonshot-ai/kimi-code@2.4.0',
      installSource: 'npm-global',
      input,
      output,
    });

    input.emit('end');
    expect(await promptPromise).toBe('skip');
  });

  it('settles once when a keypress and a closed stdin race', async () => {
    const input = Object.assign(new EventEmitter(), {
      isRaw: false,
      setRawMode: () => {},
      resume: () => {},
    }) as unknown as NodeJS.ReadStream;
    const writes: string[] = [];
    const output = {
      write: (chunk: string) => {
        writes.push(chunk);
        return true;
      },
    } as unknown as NodeJS.WriteStream;

    const promptPromise = promptForInstallChoice({
      currentVersion: '2.3.3',
      plan: { kind: 'upgrade', target: { channel: 'stable', version: '2.4.0' } },
      installCommand: 'npm install -g @moonshot-ai/kimi-code@2.4.0',
      installSource: 'npm-global',
      input,
      output,
    });

    input.emit('keypress', '', { name: 'return' });
    input.emit('end');
    expect(await promptPromise).toBe('install');
    expect(input.listenerCount('keypress')).toBe(0);
    expect(input.listenerCount('end')).toBe(0);
  });
});

describe('promptForForcedUpgradeChoice', () => {
  function createPromptInputs(): {
    input: NodeJS.ReadStream;
    output: NodeJS.WriteStream;
  } {
    const input = Object.assign(new EventEmitter(), {
      isRaw: false,
      setRawMode: () => {},
      resume: () => {},
    }) as unknown as NodeJS.ReadStream;
    const output = { write: () => true } as unknown as NodeJS.WriteStream;
    return { input, output };
  }

  it('enables skip only after the countdown', async () => {
    let now = 0;
    const { input, output } = createPromptInputs();
    const promise = promptForForcedUpgradeChoice({
      currentVersion: '0.5.0',
      minimumVersion: '0.6.0',
      targetVersion: '0.6.0',
      canInstall: true,
      skipAvailableAt: 10_000,
      input,
      output,
      now: () => now,
    });
    let settled = false;
    void promise.then(() => {
      settled = true;
    });

    input.emit('keypress', '', { name: 'down' });
    input.emit('keypress', '', { name: 'enter' });
    await Promise.resolve();
    expect(settled).toBe(false);
    expect(remainingSkipSeconds(now, 10_000)).toBe(10);

    now = 10_000;
    input.emit('keypress', '', { name: 'enter' });
    await expect(promise).resolves.toBe('skip');
  });

  it('does not treat Escape as an immediate skip', async () => {
    const { input, output } = createPromptInputs();
    const promise = promptForForcedUpgradeChoice({
      currentVersion: '0.5.0',
      minimumVersion: '0.6.0',
      canInstall: true,
      skipAvailableAt: 0,
      input,
      output,
    });
    input.emit('keypress', '', { name: 'escape' });
    input.emit('keypress', '', { name: 'c', ctrl: true });
    await expect(promise).resolves.toBe('exit');
  });

  it('exits instead of hanging when stdin ends before an answer', async () => {
    const { input, output } = createPromptInputs();
    const promise = promptForForcedUpgradeChoice({
      currentVersion: '0.5.0',
      minimumVersion: '0.6.0',
      targetVersion: '0.6.0',
      canInstall: true,
      skipAvailableAt: 10_000,
      input,
      output,
    });

    input.emit('end');
    expect(await promise).toBe('exit');
    expect(input.listenerCount('keypress')).toBe(0);
  });
});
