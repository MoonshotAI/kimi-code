import { writeSync } from 'node:fs';
import { fork } from 'node:child_process';
import { chmod, mkdir, symlink, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

import { VirtualTerminal } from '@moonshot-ai/pi-tui/testing';
import {
  createTestHome,
  childProcessTree,
  FAKE_MCP_SERVER,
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

function note(line: string): void {
  writeSync(2, `${line}\n`);
}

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

test.for([
  { via: 'script', code: 'before' }, { via: 'script', code: 'after' },
  { via: 'npx', code: 'before' }, { via: 'npx', code: 'after' },
  { via: 'npx', code: 'before again' }, { via: 'npx', code: 'after again' },
  { via: 'npx', code: 'before, server quits by itself' },
])('PROBE $via $code', { timeout: 3 * TIMEOUTS.server }, async ({ via, code }, { model }) => {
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
    await writeKimiConfig(home.dataDir, fakeModelConfig(model));
    await writeFile(join(home.dataDir, 'tui.toml'), 'disable_paste_burst = true\n');
    await writeMcpConfig(join(home.dataDir, 'mcp.json'), {
      probe: { ...server, command: join(binDir, process.platform === 'win32' ? `${server.command}.cmd` : server.command) },
    });

    if (via === 'npx') {
      const plain = fakeMcpServer('probe', { tools: [{ name: 'ping' }], startLog, outliveStdin: !code.includes('quits') });
      const pack = join(home.workspace, 'node_modules', 'acme-mcp');
      const bin = join(home.workspace, 'node_modules', '.bin');
      await mkdir(pack, { recursive: true });
      await mkdir(bin, { recursive: true });
      await writeFile(join(home.workspace, 'package.json'), '{"name":"acme-app","version":"1.0.0"}');
      await writeFile(join(pack, 'package.json'), '{"name":"acme-mcp","version":"1.0.0","bin":"index.mjs"}');
      await writeFile(join(pack, 'index.mjs'), `#!/usr/bin/env node\nprocess.argv[2] = ${JSON.stringify(plain.args.at(-1))};\nawait import(${JSON.stringify(pathToFileURL(FAKE_MCP_SERVER).href)});\n`);
      if (process.platform === 'win32') await writeFile(join(bin, 'acme-mcp.cmd'), '@ECHO off\r\nnode "%~dp0\\..\\acme-mcp\\index.mjs" %*\r\n');
      else {
        await chmod(join(pack, 'index.mjs'), 0o755);
        await symlink('../acme-mcp/index.mjs', join(bin, 'acme-mcp'));
      }
      await writeMcpConfig(join(home.dataDir, 'mcp.json'), { probe: { command: 'npx', args: ['-y', 'acme-mcp'] } });
    }

    const cli = kimiCliCommand();
    const imports = [...(cli.imports ?? []), NETWORK_GUARD_PRELOAD.href].flatMap((specifier) => ['--import', specifier]);
    const options: TerminalWindowOptions = {
      file: process.execPath,
      args: [...imports, cli.entry],
      cwd: home.workspace,
      cols: COLUMNS,
      rows: ROWS,
      env: { ...kimiCliEnv(home), PROBE_BEFORE: code.startsWith('before') ? '1' : '0', ...cli.env, ...networkGuardEnv(join(home.root, 'network.log'), kimiServiceStubs()) },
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
      note(`PROBE ${via} ${code} tree ${JSON.stringify((await childProcessTree(window.pid!)).map((entry) => `${entry.pid}<${entry.parent} ${entry.command.slice(0, 130)}`))}`);
    } finally {
      window.kill('SIGKILL');
    }
const closedAt = Date.now();
    while (isRunning(pid) && Date.now() - closedAt < 10_000) await new Promise((resolve) => setTimeout(resolve, 20));
    note(`PROBE ${via} ${code} server ${pid} ${isRunning(pid) ? 'STILL RUNNING' : 'ended'} after ${Date.now() - closedAt}ms`);
  } finally {
    if (pid > 1 && isRunning(pid)) process.kill(pid, 'SIGKILL');
    await home.remove();
  }
});
