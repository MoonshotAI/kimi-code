import { writeFile } from 'node:fs/promises';
import { join } from 'node:path';

import { VirtualTerminal } from '@moonshot-ai/pi-tui/testing';
import { kimiCliEnv, TIMEOUTS } from '@moonshot-ai/testkit/fixtures';
import { homeFixtures, type HomeFixtures } from '@moonshot-ai/testkit/vitest';
import { afterEach, expect, test as base, vi } from 'vitest';

import { runImportSessionsCommand } from '#/session-import/command';
import { DEFAULT_LOCALE, setLocale } from '#/tui/i18n';

const shown = vi.hoisted(() => ({ terminal: undefined as VirtualTerminal | undefined }));

vi.mock('@moonshot-ai/pi-tui', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@moonshot-ai/pi-tui')>()),
  ProcessTerminal: function ProcessTerminal() {
    return shown.terminal;
  },
}));

const test = base.extend<HomeFixtures>(homeFixtures());

afterEach(() => {
  setLocale(DEFAULT_LOCALE);
  vi.restoreAllMocks();
});

test.for([
  { toml: 'language = "zh"\n', text: '天没有可导入的会话。' },
  { toml: 'language = \n', text: 'days to import.' },
])('kimi import-sessions follows tui.toml: $toml', async ({ toml, text }, { testHome }) => {
  for (const [key, value] of Object.entries(kimiCliEnv(testHome))) vi.stubEnv(key, value);
  await writeFile(join(testHome.dataDir, 'tui.toml'), toml);
  for (const name of ['stdin', 'stdout'] as const) {
    vi.spyOn(process, name, 'get').mockReturnValue(Object.create(process[name], { isTTY: { value: true } }));
  }
  const terminal = new VirtualTerminal(80, 24);
  shown.terminal = terminal;

  const exitCode = runImportSessionsCommand();
  const screen = async () => (await terminal.flushAndGetViewport()).join('\n');
  await expect.poll(screen, { timeout: TIMEOUTS.server }).toContain(text);
  terminal.sendInput('\r');

  expect(await exitCode).toBe(0);
});
