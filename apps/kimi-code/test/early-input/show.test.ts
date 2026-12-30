import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { expect, it, onTestFinished, vi } from 'vitest';

import { showEarlyInput } from '#/early-input/show';
import { getEarlyInput } from '#/early-input/slot';
import { DEFAULT_LOCALE, setLocale } from '#/tui/i18n';

import { useFakeStdio } from './fake-stdio';

vi.mock('#/utils/flow-control', () => ({ disableFlowControl: () => undefined }));

it('speaks the language saved in tui.toml without drawing an early input box', async () => {
  const home = await mkdtemp(join(tmpdir(), 'early-input-'));
  await writeFile(join(home, 'tui.toml'), 'language = "zh"\n');
  vi.stubEnv('KIMI_CODE_HOME', home);
  vi.stubEnv('TERM', 'xterm-256color');
  vi.stubEnv('OSC7577_TOKEN', undefined);
  const { argv } = process;
  process.argv = argv.slice(0, 2);
  const exit = vi.spyOn(process, 'exit').mockImplementation((() => {}) as unknown as typeof process.exit);
  const stdio = useFakeStdio();
  onTestFinished(async () => {
    getEarlyInput()?.withdraw();
    setLocale(DEFAULT_LOCALE);
    exit.mockRestore();
    process.argv = argv;
    vi.unstubAllEnvs();
    await rm(home, { recursive: true, force: true });
  });

  await showEarlyInput();

  const early = getEarlyInput()!;
  expect(early.isShown).toBe(true);
  expect(stdio.isRaw()).toBe(true);
  stdio.type('中文');
  stdio.type('\r');
  await early.drawWaitingKeys();
  expect(stdio.output()).not.toContain('中文');
  expect(stdio.output()).not.toContain('\u001B[?1049h');
  expect(stdio.output()).not.toMatch(/[╭╰]/u);

  stdio.type('\u0003');
  await early.drawWaitingKeys();
  expect(exit).not.toHaveBeenCalled();
  stdio.type('\u0003');
  expect(exit).toHaveBeenCalledWith(0);
  expect(stdio.isRaw()).toBe(false);
  expect(stdio.output()).toContain('再见！');
});
