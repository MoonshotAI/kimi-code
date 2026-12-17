import { TIMEOUTS, WaitTimeoutError } from '@moonshot-ai/testkit/fixtures';
import { expect, test } from '@playwright/test';
import { terminalPrompt, waitForTerminalEcho } from '../surfaces/terminal-echo';

const prompt = 'runner@runnervm5g69j:/tmp/e2e-desktop 测-2UDAOI/workspace$';
const command = 'echo shown-in-the-terminal';
const output = 'shown-in-the-terminal';
const corrupted = ['minal' + prompt.slice(5) + ' echo shown-in-the-ter', output, prompt];

test('a correct output and a new prompt cannot hide an overwritten command echo', async () => {
  const error = await waitForTerminalEcho(command, [prompt], async () => corrupted, 0).catch((cause: unknown) => cause);
  expect(error).toBeInstanceOf(Error);
  expect(String(error)).toContain('command tail overwrote the start of the row (5 characters)');
  expect(String(error)).toContain('additional exact output line=true');
  expect(String(error)).toContain('prompt visible=true');
  expect(String(error)).not.toContain('runnervm5g69j');
});

test('a real wrap may complete on the last read after an incomplete frame', async () => {
  const frames = [corrupted, [prompt + ' echo shown-in-the-ter', 'minal', output, prompt], ['later']];
  await waitForTerminalEcho(command, [prompt], async () => frames.shift()!, TIMEOUTS.wait);
  expect(frames).toEqual([['later']]);
  await waitForTerminalEcho(command, [prompt], async () => [prompt + ' ' + command], 0);
});

test('an unchanged screen with old output cannot establish new output', async () => {
  const old = ['sensitive scrollback', output, prompt];
  const error = await waitForTerminalEcho(command, old, async () => old, 0).catch((cause: unknown) => cause);
  expect(String(error)).toContain('screen changed=false');
  expect(String(error)).toContain('additional exact output line=false');
  expect(String(error)).not.toContain('sensitive scrollback');
});

test('a missing prompt, closed page and failed terminal read remain distinct', async () => {
  expect(terminalPrompt([prompt, 'still running', ''])).toBeUndefined();
  expect(terminalPrompt([prompt, ''])).toBe(prompt);
  await expect(waitForTerminalEcho(command, [prompt], async () => [], 0)).rejects.toThrow('prompt visible=false');
  await expect(waitForTerminalEcho(command, [prompt], async () => 'closed', 0)).rejects.toThrow(/^The page closed/);
  await expect(waitForTerminalEcho(command, [prompt], async () => { throw new Error('detached'); }, 0)).rejects.toBeInstanceOf(WaitTimeoutError);
});

test('output from a different command does not count as its echo', async () => {
  await expect(waitForTerminalEcho('cat notes.txt', [prompt], async () =>
    ['unrelated content', output, prompt], 0)).rejects.toThrow(/did not find the complete command echo/);
});
