import { EventEmitter } from 'node:events';

import { afterEach, describe, expect, it, vi } from 'vitest';

import { npmInstallCommand } from '../../../scripts/postinstall/reach.mjs';
import { writePromptFrame } from '#/cli/update/prompt-frame';
import { promptForForcedUpgradeChoice, remainingSkipSeconds } from '#/cli/update/forced-prompt';

import {
  createInstallPromptChoices,
  getDefaultInstallPromptSelection,
  moveInstallPromptSelection,
  promptForInstallChoice,
} from '#/cli/update/prompt';

describe('install prompt helpers', () => {
  it('redraws from the top after the npm command wraps or recovery instructions use several lines', () => {
    const writes: string[] = [];
    const output = {
      columns: 80,
      write: (chunk: string) => { writes.push(chunk); return true; },
    } as NodeJS.WriteStream;
    const command = npmInstallCommand('@moonshot-ai/kimi-code@2.10.1', 'linux');
    const height = writePromptFrame(output, ['Update', `Command  ${command}`, '', 'Install now'], 0);
    expect(height).toBe(3 + Math.ceil((command.length + 9) / 80));
    expect(writes.join('')).toContain(command);
    writes.length = 0;
    expect(writePromptFrame(output, ['Could not switch\nRun the new command directly'], height)).toBe(2);
    expect(writes[0]).toBe(`\u001B[${height - 1}A`);
  });

  it('defaults the selection to "Install update now"', () => {
    const choices = createInstallPromptChoices({
      kind: 'upgrade',
      target: { channel: 'latest', version: '0.0.2-beta.1' },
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
      sourceChannel: 'latest',
      target: { channel: 'canary', version: '2.3.3-canary.20261028012345-0123456' },
    });

    expect(choices).toEqual([
      { value: 'install', label: 'Switch to canary now (2.3.3-canary.20261028012345-0123456)' },
      { value: 'skip', label: 'Stay on latest' },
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
        sourceChannel: 'latest',
        target: { channel: 'canary', version: '2.3.3-canary.20261028012345-0123456' },
      },
      installCommand: npmInstallCommand('@moonshot-ai/kimi-code@2.3.3-canary.20261028012345-0123456'),
      installSource: 'npm-global',
      input,
      output,
    });

    input.emit('keypress', '', { name: 'escape' });
    await promptPromise;

    const rendered = outputChunks.join('');
    expect(rendered).toContain(CHANGELOG_URL);
    expect(rendered).toContain('View changelog');
    expect(rendered).toContain('latest -> canary');
    expect(rendered).toContain('2.3.3');
    expect(rendered).toContain('2.3.3-canary.20261028012345-0123456');
    expect(rendered).toContain('@moonshot-ai/kimi-code');
    expect(rendered).toContain(process.platform === 'win32' ? 'npm install -g' : 'kimi-legacy');
    expect(rendered).not.toContain('npm prefix -g');
  });
});


describe('promptForForcedUpgradeChoice', () => {
  afterEach(() => { vi.useRealTimers(); });

  it('enables skip only after the countdown', async () => {
    vi.useFakeTimers();
    let now = 0;
    const input = Object.assign(new EventEmitter(), {
      isRaw: false,
      setRawMode: () => {},
      resume: () => {},
    }) as unknown as NodeJS.ReadStream;
    const output = { write: () => true } as unknown as NodeJS.WriteStream;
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
    void promise.then(() => { settled = true; });

    input.emit('keypress', '', { name: 'down' });
    input.emit('keypress', '', { name: 'enter' });
    await Promise.resolve();
    expect(settled).toBe(false);
    expect(remainingSkipSeconds(now, 10_000)).toBe(10);

    now = 10_000;
    await vi.advanceTimersByTimeAsync(250);
    input.emit('keypress', '', { name: 'enter' });
    await expect(promise).resolves.toBe('skip');
  });

  it('does not treat Escape as an immediate skip', async () => {
    const input = Object.assign(new EventEmitter(), {
      isRaw: false,
      setRawMode: () => {},
      resume: () => {},
    }) as unknown as NodeJS.ReadStream;
    const output = { write: () => true } as unknown as NodeJS.WriteStream;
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
});
