import { TIMEOUTS } from '@moonshot-ai/testkit/fixtures';
import { expect, test } from '@playwright/test';

import { loadNodePty } from '../surfaces/terminal-process';
import { TuiDriver } from '../surfaces/tui';

test.describe.configure({ timeout: TIMEOUTS.server * 2 });

const MODES = [
  { mode: 'full-screen', fullscreen: true, clear: String.raw`\x1b[2J\x1b[H` },
  { mode: 'main-screen', fullscreen: false, clear: String.raw`\x1b[2J\x1b[H\x1b[3J` },
];

function inputBox(label: string): string {
  return `['╭' + '─'.repeat(116) + '╮', '│ > ' + '${label}'.padEnd(113) + '│', '╰' + '─'.repeat(116) + '╯'].join('\\r\\n')`;
}

function program(onResize: string): string {
  return `
    process.stdin.setRawMode(true);
    process.stdin.resume();
    process.stdout.on('resize', () => { ${onResize} });
    process.stdout.write(${inputBox('before')});
  `;
}

async function withTerminal(source: string, fullscreen: boolean, check: (driver: TuiDriver) => Promise<void>): Promise<void> {
  const { spawn } = await loadNodePty();
  const pty = spawn(process.execPath, ['-e', source], { cols: 120, rows: 40 });
  const driver = new TuiDriver(pty, '', undefined, {
    workspace: process.cwd(), size: 'normal', models: [], fullscreen, kitty: false, floatingMenu: false,
    lastPrompt: undefined, account: undefined, browser: undefined, clipboard: undefined,
    terminalLagMs: undefined, cast: undefined, castFile: '',
  });
  const shown = async (): Promise<string> => JSON.stringify(await driver.diagnostics());
  try {
    await expect.poll(shown).toContain('╯');
    await check(driver);
  } finally {
    await driver.kill();
  }
}

test('output after a resize does not count as a redraw while the CLI has not cleared the screen', async () => {
  await withTerminal(program(`process.stdout.write('\\x1b[H' + ${inputBox('after')});`), true, async (driver) => {
    await expect(driver.resize('tall')).rejects.toThrow(/^Timed out after \d+ ms waiting for the CLI to redraw [\s\S]*│ > after/);
  });
});

for (const { mode, fullscreen, clear } of MODES) {
  test(`${mode}: a resize is over once the CLI has cleared the screen and drawn it again`, async () => {
    const source = program(`process.stdout.write('\\x1b[?2026h${clear}' + ${inputBox('after')} + '\\x1b[?2026l');`);
    await withTerminal(source, fullscreen, async (driver) => {
      await driver.resize('tall');
    });
  });
}
