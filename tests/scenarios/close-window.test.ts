import { fork } from 'node:child_process';
import { readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';

import { childProcessTree, createTestHome, describeProcess, FAKE_MCP_SERVER, fakeMcpServer, kimiCliCommand, kimiCliEnv, mergeKimiConfig, repoPath, TIMEOUTS, writeKimiConfig, writeMcpConfig } from '@moonshot-ai/testkit/fixtures';
import { bash, fakeModelConfig, say } from '@moonshot-ai/testkit/model';
import { modelFixtures, type ModelFixtures } from '@moonshot-ai/testkit/vitest';
import { expect, test as base } from 'vitest';

const test = base.extend<ModelFixtures>(modelFixtures());

const alive = (pid: number): boolean => {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
};

const TICKER = `const fs = require('node:fs'); fs.writeFileSync('ticker.pid', String(process.pid)); setInterval(() => fs.writeFileSync('last-tick', String(Date.now())), 100);`;

test.for([
  { how: 'closing the window', hup: '' },
  { how: 'closing the window', hup: '1' },
  { how: 'closing the window again', hup: '' },
  { how: 'closing the window again', hup: '1' },
  { how: '/exit', hup: '' },
] as const)('PROBE $how hup=$hup', { timeout: 6 * TIMEOUTS.server }, async ({ how, hup }, { model }) => {
  await model.listen();
  const home = await createTestHome('close-window');
  let pid = 0;
  let mcp = 0;
  try {
    await writeKimiConfig(home.dataDir, mergeKimiConfig(fakeModelConfig(model), { defaultPermissionMode: 'yolo' }));
    await writeMcpConfig(join(home.dataDir, 'mcp.json'), { probe: fakeMcpServer('probe', { tools: [{ name: 'ping' }], outliveStdin: true }) });
    await writeFile(join(home.workspace, 'ticker.cjs'), TICKER);
    model.script(
      bash({ command: `"${process.execPath.replaceAll('\\', '/')}" ticker.cjs`, run_in_background: true, description: 'Start the dev server' }),
      say('Started it.'),
    );
    const cli = kimiCliCommand();
    const args = [...(cli.imports ?? []).flatMap((specifier) => ['--import', specifier]), cli.entry];
    const window = fork(repoPath('tests/scenarios/support/terminal-window.cjs'), [
      repoPath('tests/e2e/package.json'),
      JSON.stringify({ file: process.execPath, args, cwd: home.workspace, env: { ...kimiCliEnv(home), ...cli.env, PROBE_HUP: hup, PROBE_LOG: join(home.root, 'probe.log') } }),
    ], { execArgv: [], stdio: ['ignore', 'inherit', 'inherit', 'ipc'] });
    let screen = '';
    let cliPid = 0;
    window.on('message', (message: { data?: string; pid?: number; exit?: unknown }) => {
      screen += message.data ?? '';
      cliPid = message.pid ?? cliPid;
      if (message.exit !== undefined) screen += `\n[exit ${JSON.stringify(message.exit)}]`;
    });
    const tick = async (): Promise<number> => Number(await readFile(join(home.workspace, 'last-tick'), 'utf8').catch(() => '0'));
    try {
      await expect.poll(() => screen.includes('\u001B[?2004h'), { timeout: 60_000 }).toBe(true);
      await new Promise((resolve) => setTimeout(resolve, 3000));
      window.send('Start the dev server');
      await expect.poll(() => screen.includes('dev server'), { timeout: 20_000 }).toBe(true);
      await new Promise((resolve) => setTimeout(resolve, 1000));
      window.send('\r');
      await expect.poll(tick, { timeout: 15_000 }).toBeGreaterThan(1);
      pid = Number(await readFile(join(home.workspace, 'ticker.pid'), 'utf8'));
      await new Promise((resolve) => setTimeout(resolve, 2000));
      if (cliPid <= 0) cliPid = Number(/pid=(\d+)/.exec(await readFile(join(home.root, 'probe.log'), 'utf8').catch(() => ''))?.[1] ?? 0);
      mcp = Number(/mcp=(\d+)/.exec(screen)?.[1] ?? 0);
    } catch (error) {
      process.stderr.write(`PROBE failed ${how} ${String(error).slice(0, 300)}\n${JSON.stringify(screen.slice(-3000))}\n`);
      window.kill('SIGKILL');
      throw error;
    }
    const tree = await childProcessTree(window.pid);
    const closedAt = Date.now();
    if (how === '/exit') {
      window.send('/exit');
      await new Promise((resolve) => setTimeout(resolve, 1000));
      window.send('\r');
    } else window.kill('SIGKILL');
    let cliGone = -1;
    let commandGone = -1;
    while (Date.now() - closedAt < 20_000) {
      if (cliGone < 0 && !alive(cliPid)) cliGone = Date.now() - closedAt;
      if (commandGone < 0 && !alive(pid)) commandGone = Date.now() - closedAt;
      if (cliGone >= 0 && commandGone >= 0) break;
      await new Promise((resolve) => setTimeout(resolve, 50));
    }
    const left = tree.filter((entry) => alive(entry.pid)).map(describeProcess);
    process.stderr.write(`PROBE before ${JSON.stringify(tree.map(describeProcess))}\nPROBE left after ${Date.now() - closedAt}ms ${JSON.stringify(left)}\n`);
    const log = await readFile(join(home.root, 'probe.log'), 'utf8').catch(() => '(none)');
    process.stderr.write(`PROBE result ${how} hup=${hup || 'no'} cliPid=${cliPid} cliGoneMs=${cliGone} commandGoneMs=${commandGone} lastTickAfterCloseMs=${(await tick()) - closedAt} mcp=${mcp} log=${JSON.stringify(log)}\n`);
    if (window.exitCode === null) window.kill('SIGKILL');
  } finally {
    if (pid > 1 && alive(pid)) process.kill(pid, 'SIGKILL');
    await home.remove();
  }
});
void FAKE_MCP_SERVER;
