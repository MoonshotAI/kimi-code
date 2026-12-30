import { fork } from 'node:child_process';
import { writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

import { VirtualTerminal } from '@moonshot-ai/pi-tui/testing';
import {
  createTestHome,
  fakeMcpServer,
  kimiCliCommand,
  kimiCliEnv,
  kimiServiceStubs,
  NETWORK_GUARD_PRELOAD,
  networkGuardEnv,
  readMcpStarts,
  TIMEOUTS,
  writeKimiConfig,
  writeMcpConfig,
} from '@moonshot-ai/testkit/fixtures';
import { fakeModelConfig, say } from '@moonshot-ai/testkit/model';
import { modelFixtures, type ModelFixtures } from '@moonshot-ai/testkit/vitest';
import { expect, test as base } from 'vitest';

import type { TerminalWindowOptions } from './fixtures/terminal-window';

const test = base.extend<ModelFixtures>(modelFixtures());

const COLUMNS = 120;
const ROWS = 40;
const TERMINAL_WINDOW = fileURLToPath(new URL('./fixtures/terminal-window.ts', import.meta.url));

function isRunning(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}

test('closing the terminal window ends an MCP server that a script started', { timeout: 3 * TIMEOUTS.server }, async ({ model }) => {
  await model.listen();
  const home = await createTestHome('close-terminal-window');
  const binDir = join(home.root, 'bin');
  const startLog = join(home.root, 'mcp-starts.jsonl');
  let pid = 0;
  try {
    const server = fakeMcpServer('probe', {
      tools: [{ name: 'ping' }],
      startLog,
      outliveStdin: true,
      shim: { binDir, args: [], argvLog: join(home.root, 'mcp-argv.json') },
    });
    await writeKimiConfig(home.dataDir,{ ...fakeModelConfig(model), promptPrediction: { enabled: false } });
    await writeFile(join(home.dataDir, 'tui.toml'), 'disable_paste_burst = true\n');
    await writeMcpConfig(join(home.dataDir, 'mcp.json'), {
      probe: { ...server, command: join(binDir, process.platform === 'win32' ? `${server.command}.cmd` : server.command) },
    });

    const cli = kimiCliCommand();
    const imports = [...(cli.imports ?? []), NETWORK_GUARD_PRELOAD.href].flatMap((specifier) => ['--import', specifier]);
    const options: TerminalWindowOptions = {
      file: process.execPath,
      args: [...imports, cli.entry],
      cwd: home.workspace,
      cols: COLUMNS,
      rows: ROWS,
      env: { ...kimiCliEnv(home), ...cli.env, ...networkGuardEnv(join(home.root, 'network.log'), kimiServiceStubs()) },
    };
    const terminal = new VirtualTerminal(COLUMNS, ROWS);
    const screen = async (): Promise<string> => {
      await terminal.flush();
      return terminal.getViewport().join('\n');
    };
    const window = fork(TERMINAL_WINDOW, [JSON.stringify(options)], { execArgv: [] });
    window.on('message', (text: string) => {
      terminal.write(text);
    });
    try {
      await expect.poll(screen, { timeout: TIMEOUTS.server }).toMatch(/│ > +│/);
      model.script(say('Hello.'));
      window.send('Hi there');
      await expect.poll(screen, { timeout: TIMEOUTS.server }).toContain('> Hi there');
      window.send('\r');
      await expect.poll(screen, { timeout: TIMEOUTS.server }).toContain('Hello.');
      await expect.poll(async () => readMcpStarts(startLog), { timeout: TIMEOUTS.server }).toHaveLength(1);
      pid = (await readMcpStarts(startLog))[0]!.pid;
      expect(isRunning(pid)).toBe(true);
    } finally {
      window.kill('SIGKILL');
    }
    await expect.poll(() => isRunning(pid), { timeout: TIMEOUTS.server, message: 'the MCP server ends with the window' }).toBe(false);
  } finally {
    if (pid > 1 && isRunning(pid)) process.kill(pid, 'SIGKILL');
    await home.remove();
  }
});
