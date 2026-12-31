import { readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';

import { CLI_BUILD_ENV, CLI_ENTRY_ENV, createTestHome, isolateProcessEnv, solidPng, writeKimiConfig } from '@moonshot-ai/testkit/fixtures';
import { createFakeModel, fakeModelConfig } from '@moonshot-ai/testkit/model';
import { expect, test } from '@playwright/test';

import { StartupFailure } from '../support/verbs';
import { hostedClipboard } from '../surfaces/clipboard';
import { windowsProfileEnv } from '../surfaces/environment';
import { loadNodePty } from '../surfaces/terminal-process';
import { startTui, TuiDriver } from '../surfaces/tui';
import { typedCommand, windowsLauncher } from '../surfaces/windows-console';

const marker = 'PROBE_EXIT=';

async function withTerminal(program: string, wrapped: boolean, check: (driver: TuiDriver, exited: Promise<number>) => Promise<void>, terminalLagMs?: number): Promise<void> {
  const { spawn } = await loadNodePty();
  const pty = spawn(process.execPath, ['-e', program], { cols: 120, rows: 40 });
  const driver = new TuiDriver(pty, '', wrapped ? marker : undefined, {
    workspace: process.cwd(), size: 'normal', models: [], fullscreen: true, kitty: false, floatingMenu: false,
    lastPrompt: undefined, account: undefined, browser: undefined, clipboard: undefined,
    terminalLagMs, cast: undefined, castFile: '',
  });
  const exited = new Promise<number>(resolve => pty.onExit(event => resolve(event.exitCode)));
  try {
    await check(driver, exited);
  } finally {
    await driver.kill();
  }
}

for (const status of [0, 7]) {
  test(`a launcher that exits ${status} without a marker leaves the CLI status unknown`, async () => {
    await withTerminal(`process.exit(${status})`, true, async (driver, exited) => {
      expect(await exited).toBe(status);
      const session = (await driver.diagnostics()).find(item => item.name === 'tui-session');
      expect(session).toMatchObject({ body: expect.stringContaining(`unknown (launcher exit ${status}, missing CLI exit marker)`) });
      await expect(driver.ready()).rejects.toThrow(/^The launcher exited without reporting the CLI exit code\./);
      await expect(driver.close()).rejects.toThrow(/^The launcher exited without reporting the CLI exit code\./);
    });
  });
}

test('a direct terminal reports its own exit code', async () => {
  await withTerminal('process.exit(7)', false, async (driver, exited) => {
    expect(await exited).toBe(7);
    await expect(driver.ready()).rejects.toThrow(/The CLI exited\.[\s\S]*Exit status: 7/);
  });
});

test('the CLI marker takes precedence over the shell exit code', async () => {
  await withTerminal("console.log('PROBE_EXIT=9')", true, async (driver, exited) => {
    expect(await exited).toBe(0);
    await expect(driver.ready()).rejects.toThrow(/The CLI exited\.[\s\S]*Exit status: 9/);
  });
});

function trust(reply: string): string {
  return `
    process.stdin.setRawMode(true);
    process.stdin.once('data', data => {
      if (!data.includes(27)) throw new Error('Expected Escape');
      process.stdin.pause();
      ${reply}
    });
    console.log('Trust this project?');
    console.log('Trust and continue');
  `;
}

test('requesting a clean exit still requires the launcher to report the CLI result', async () => {
  await withTerminal(trust(''), true, async driver => {
    await expect(driver.ready('exit')).rejects.toThrow(/^The launcher exited without reporting the CLI exit code\./);
  });
});

test('a zero marker in queued terminal output completes the requested exit after the output drains', async () => {
  await withTerminal(trust("console.log('PROBE_EXIT=0')"), true, async (driver, exited) => {
    await driver.ready('exit');
    expect(await exited).toBe(0);
    await driver.close();
  }, 0);
});

test('an unsuccessful CLI exit cannot be hidden by a successful shell', async () => {
  await withTerminal(trust("console.log('PROBE_EXIT=7')"), true, async driver => {
    await expect(driver.ready('exit')).rejects.toThrow('The CLI exited with status 7.');
  });
});

test('a damaged marker starting with zero is not proof of a successful CLI exit', async () => {
  await withTerminal(trust("console.log('PROBE_EXIT=0broken')"), true, async driver => {
    await expect(driver.ready('exit')).rejects.toThrow(/^The launcher exited without reporting the CLI exit code\./);
  });
});

test('a Windows crash code stays signed and distinct from the launcher status', async () => {
  await withTerminal("console.log('PROBE_EXIT=-1073741819 modes=7,7.')", true, async (driver, exited) => {
    expect(await exited).toBe(0);
    await expect(driver.ready()).rejects.toThrow('Exit status: -1073741819 (launcher exit 0)');
  });
});

test('a partial startup trace records only known phases and stays with its own launch', async () => {
  const home = await createTestHome('tui-startup');
  try {
    const { startup } = await windowsLauncher(home, [], marker, { image: undefined, readsConsole: true });
    const next = await windowsLauncher(home, [], marker, { image: undefined, readsConsole: true });
    const now = Date.now();
    await Promise.all([
      writeFile(startup.shellLog, [`${now} entered`, `${now + 1} waiting-for-clipboard`, 'secret', `${now + 2} cli-st`].join('\r\n')),
      writeFile(startup.cliLog, [
        `--- ${new Date(now + 100).toISOString()} pid=123 ---`,
        '   42ms main:enter', '48ms preflight:begin', '49ms secret', '50ms preflight:end secret',
        `--- ${new Date().toISOString()} pid=456 ---`, '70ms finishStartup:end',
      ].join('\n')),
    ]);
    startup.mark('first PTY output');
    const timeline = await startup.describe();
    expect(timeline).toContain('PowerShell waiting-for-clipboard');
    expect(timeline).toContain('driver first PTY output');
    expect(timeline).toContain('CLI main:enter');
    expect(timeline).toContain('CLI preflight:begin');
    const time = (phase: string) => Number(timeline.split('\n').find(line => line.endsWith(phase))?.split('ms ')[0]);
    expect(time('CLI main:enter') - time('PowerShell entered')).toBe(100);
    expect(time('CLI preflight:begin') - time('CLI main:enter')).toBe(6);
    expect(timeline).not.toMatch(/secret|cli-st|preflight:end|finishStartup:end/);
    expect(timeline).toContain('Not observed: first nonblank screen, editor and model ready');
    expect(await next.startup.describe()).toContain('Not observed: PowerShell trace, CLI trace, first PTY output');
  } finally {
    await home.remove();
  }
});

test('on Windows the product gets the profile variables a signed-in user has, and no HOME', () => {
  expect(windowsProfileEnv('D:\\a\\_temp\\home of 用户')).toEqual({ HOME: undefined, HOMEDRIVE: 'D:', HOMEPATH: '\\a\\_temp\\home of 用户' });
});

test('the launcher types the command by name in PowerShell when the installed command is under test, and starts node itself otherwise', async () => {
  const home = await createTestHome('tui-typed');
  try {
    const typed = typedCommand('C:\\Program Files\\nodejs\\kimi.cmd', ['file:///guard.mjs', 'file:///stall.mjs'], '--max-old-space-size=4096');
    const { file } = await windowsLauncher(home, ["it's", '--yolo'], marker, { image: undefined, readsConsole: false, typed });
    const script = await readFile(file, 'utf8');
    expect(script).toContain('& kimi.cmd @typedArgs');
    expect(script).toContain('$command = Get-Command kimi.cmd -ErrorAction Stop');
    expect(script).toContain("if ($command.Source -match '\\.(cmd|bat)$') { & $env:ComSpec /d /c 'exit 0' }");
    expect(script).toContain("$typedArgs = @('it''s', '--yolo')");
    expect(script).toContain("$env:Path = 'C:\\Program Files\\nodejs' + ';' + $env:Path");
    expect(script).toContain("$env:NODE_OPTIONS = '--max-old-space-size=4096 --import file:///guard.mjs --import file:///stall.mjs'");
    expect(script).toContain('$code = $LASTEXITCODE');
    expect(script).not.toContain('ProcessStartInfo');
    const direct = await readFile((await windowsLauncher(home, ['main.mjs'], marker, { image: undefined, readsConsole: false })).file, 'utf8');
    expect(direct).toContain('ProcessStartInfo');
    expect(direct).not.toContain('typedArgs');
    expect(typedCommand('', [], undefined)).toBeUndefined();
    expect(typedCommand(undefined, [], undefined)).toBeUndefined();
  } finally {
    await home.remove();
  }
});

if (process.platform === 'win32' && process.env['E2E_EXPECT_NO_GIT_BASH'] === '1') {
  test('on a Windows host without Git Bash the terminal UI exits and says to install Git for Windows or set KIMI_SHELL_PATH', async () => {
    const home = await createTestHome('tui-no-git-bash');
    const model = createFakeModel();
    try {
      await model.listen();
      await writeKimiConfig(home.dataDir, fakeModelConfig(model));
      const failure = await startTui({ home }).then(
        async driver => {
          await driver.kill();
          throw new Error('The terminal UI reached the editor on a host that should have no Git Bash');
        },
        (error: unknown) => {
          if (!(error instanceof StartupFailure)) throw error;
          return error;
        },
      );
      const shown = failure.message.replace(/\s+/g, '');
      const hint = 'Git Bash was not found on this Windows host. Install Git for Windows from https://gitforwindows.org/ or set KIMI_SHELL_PATH to a bash.exe.';
      expect(shown).toContain(hint.replace(/\s+/g, ''));
      expect(failure.message).toContain('Exit status: 1');
      expect(model.requests('main'), 'no request reaches the model before the shell is found').toHaveLength(0);
      model.verify();
    } finally {
      await model.close();
      await home.remove();
    }
  });
}

if (process.platform === 'win32') {
  test('a Windows startup failure preserves the CLI status and both traces before cleanup', async () => {
    const home = await createTestHome('tui-startup');
    const entry = join(home.root, 'stop-at-preflight.mjs');
    const restore = isolateProcessEnv({ set: { [CLI_ENTRY_ENV]: entry, [CLI_BUILD_ENV]: undefined } });
    try {
      await writeFile(entry, `
        import { writeFileSync } from 'node:fs';
        if (process.env.KIMI_STARTUP_TRACE !== '1') throw new Error('Missing startup trace flag');
        writeFileSync(process.env.KIMI_STARTUP_TRACE_LOG, '--- ' + new Date().toISOString() + ' pid=' + process.pid + ' ---\\n  0ms main:enter\\n  5ms preflight:begin\\n');
        process.exitCode = 7;
      `);
      const image = hostedClipboard() ? 'clip.png' : undefined;
      if (image) await writeFile(join(home.workspace, image), solidPng(3, 2));
      const failure = await startTui({ home, windowsConsole: true, windowsClipboard: image }).then(
        async driver => {
          await driver.kill();
          throw new Error('The preflight failure unexpectedly reached the editor');
        },
        (error: unknown) => {
          if (!(error instanceof StartupFailure)) throw error;
          return error;
        },
      );
      expect(failure.message).toContain('Exit status: 7');
      expect(failure.cause).toBeInstanceOf(Error);
      const trace = failure.diagnostics.find(item => item.name === 'tui-startup');
      if (!trace || !('body' in trace)) throw new Error('Missing startup timeline');
      expect(failure.message).toContain(trace.body);
      expect(trace.body).toMatch(/PowerShell entered[\s\S]*PowerShell console-loaded[\s\S]*PowerShell cli-started/);
      if (image) expect(trace.body).toMatch(/waiting-for-clipboard[\s\S]*clipboard-acquired[\s\S]*setting-image[\s\S]*image-set/);
      expect(trace.body).toContain('driver first PTY output');
      expect(trace.body).toContain('CLI preflight:begin');
      expect(trace.body).not.toContain('driver editor and model ready');
    } finally {
      restore();
      await home.remove();
    }
  });
}
