import { readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';

import {
  childProcessTree,
  createTestHome,
  describeProcess,
  FAKE_MCP_SERVER,
  fakeMcpServer,
  kimiCliCommand,
  kimiCliEnv,
  kimiServiceStubs,
  mergeKimiConfig,
  TestProcess,
  TIMEOUTS,
  writeKimiConfig,
  writeMcpConfig,
  type ProcessEntry,
  type TestHome,
} from '@moonshot-ai/testkit/fixtures';
import { KapProcess } from '@moonshot-ai/testkit/kap';
import { agent, bash, fakeModelConfig, say } from '@moonshot-ai/testkit/model';
import { modelFixtures, type ModelFixtures } from '@moonshot-ai/testkit/vitest';
import { expect, test as base } from 'vitest';

const test = base.extend<ModelFixtures>(modelFixtures());

const BACKGROUND_COMMAND = 'sleep 600';
const SUBAGENT_COMMAND = 'sleep 601';
const EXPECTED = {
  'the MCP server': FAKE_MCP_SERVER,
  "the agent's background command": BACKGROUND_COMMAND,
  "the subagent's running command": SUBAGENT_COMMAND,
};

function missingFrom(tree: readonly ProcessEntry[]): readonly string[] {
  return Object.entries(EXPECTED).flatMap(([what, text]) => (tree.some((entry) => entry.command.includes(text)) ? [] : [what]));
}

test('closing the server mid-turn ends an MCP server that outlives its input, the background command and the command a subagent is running', { timeout: 3 * TIMEOUTS.server }, async ({ model }) => {
  await model.listen();
  const home = await createTestHome('process-cleanup');
  try {
    await writeKimiConfig(home.dataDir, { ...mergeKimiConfig(fakeModelConfig(model), { defaultPermissionMode: 'yolo' }), promptPrediction: { enabled: false } });
    await writeMcpConfig(join(home.dataDir, 'mcp.json'), { probe: fakeMcpServer('probe', { tools: [{ name: 'ping' }], outliveStdin: true }) });
    const server = await KapProcess.start({ home });
    try {
      const { id } = await server.createSession();
      model.script(
        bash({ command: BACKGROUND_COMMAND, run_in_background: true, description: 'Keep a server running' }),
        agent({ prompt: 'Run the long command.', description: 'runner' }),
      );
      model.lane('subagent').script(bash(SUBAGENT_COMMAND));
      await server.prompt(id, 'Start the long commands.');
      await expect
        .poll(
          async () => {
            const tree = await childProcessTree(server.pid);
            return { missing: missingFrom(tree), processes: tree.map(describeProcess) };
          },
          { timeout: TIMEOUTS.server, interval: 200 },
        )
        .toMatchObject({ missing: [] });
    } finally {
      await server.close();
    }
  } finally {
    await home.remove();
  }
});

const isRunning = (pid: number): boolean => {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
};

async function endCommand(home: TestHome, pid: number): Promise<void> {
  if (pid <= 1 || !isRunning(pid)) return;
  await writeFile(join(home.workspace, 'stop'), '');
  await expect.poll(() => isRunning(pid), { timeout: TIMEOUTS.server, message: 'the command ends once its stop file exists' }).toBe(false);
}

const WRITE_SYSTEM_PID = '(cat /proc/$$/winpid 2>/dev/null || echo $$) > server.pid';
const LEFTOVER_SERVER = `sh -c '${WRITE_SYSTEM_PID}; until [ -e stop ]; do echo served >> requests.log; sleep 0.2; done' > server.log 2>&1 &`;
const WAIT_FOR_NEXT_REQUEST = 'n=$(wc -l < requests.log); until [ "$(wc -l < requests.log)" -gt "$n" ]; do sleep 0.1; done; echo still up';

const systemTracksLeftoversByProcessGroup = process.platform !== 'win32';

test.for(([
  { ending: 'deleting the session', keepAlive: false },
  { ending: 'closing the server', keepAlive: false },
  { ending: 'closing the server', keepAlive: true },
] as const).filter(({ keepAlive }) => keepAlive || systemTracksLeftoversByProcessGroup))('a server started with & stays up between turns, and after $ending with keep_alive_on_exit=$keepAlive', { timeout: 3 * TIMEOUTS.server }, async ({ ending, keepAlive }, { model }) => {
  await model.listen();
  const home = await createTestHome('leftover-processes');
  const pidFile = join(home.workspace, 'server.pid');
  let pid = 0;
  try {
    await writeKimiConfig(home.dataDir, { ...mergeKimiConfig(fakeModelConfig(model), {
      defaultPermissionMode: 'yolo',
      extra: { task: { keep_alive_on_exit: keepAlive } },
    }), promptPrediction: { enabled: false } });
    const server = await KapProcess.start({ home });
    try {
      const { id } = await server.createSession();
      model.script(bash(LEFTOVER_SERVER), say('Started.'));
      await server.prompt(id, 'Start the server.');
      await server.waitIdle(id);
      await expect.poll(async () => Number(await readFile(pidFile, 'utf8').catch(() => '0')), { timeout: TIMEOUTS.server }).toBeGreaterThan(1);
      pid = Number(await readFile(pidFile, 'utf8'));

      model.script(bash(WAIT_FOR_NEXT_REQUEST), say('It is up.'));
      await server.prompt(id, 'Is it up?');
      await server.waitIdle(id);
      expect(model.requests('main').at(-1)?.view.messages.findLast((message) => message.role === 'tool')?.text).toContain('still up');

      const ends = ending === 'deleting the session';
      if (ends) await server.rest.post(`/api/v1/sessions/${id}:delete`, {});
      await expect.poll(() => isRunning(pid), { timeout: TIMEOUTS.server }).toBe(!ends);
    } finally {
      await server.close({ keepsRunning: keepAlive ? [pid] : [] });
    }
    expect(isRunning(pid)).toBe(keepAlive);
  } finally {
    await endCommand(home, pid);
    await home.remove();
  }
});

test.runIf(systemTracksLeftoversByProcessGroup)('a server started with & stays up when its session is reloaded, and ends with the session after that', { timeout: 3 * TIMEOUTS.server }, async ({ model }) => {
  await model.listen();
  const home = await createTestHome('reloaded-leftover-process');
  let pid = 0;
  try {
    await writeKimiConfig(home.dataDir, { ...mergeKimiConfig(fakeModelConfig(model), { defaultPermissionMode: 'yolo' }), promptPrediction: { enabled: false } });
    const server = await KapProcess.start({ home });
    try {
      const { id } = await server.createSession();
      model.script(bash(LEFTOVER_SERVER), say('Started.'));
      await server.prompt(id, 'Start the server.');
      await server.waitIdle(id);
      const pidFile = join(home.workspace, 'server.pid');
      await expect.poll(async () => Number(await readFile(pidFile, 'utf8').catch(() => '0')), { timeout: TIMEOUTS.server }).toBeGreaterThan(1);
      pid = Number(await readFile(pidFile, 'utf8'));

      await server.rest.post(`/api/v1/sessions/${id}:reload`, {});
      expect(isRunning(pid), 'the server is still running after the reload').toBe(true);

      await server.rest.post(`/api/v1/sessions/${id}:delete`, {});
      await expect.poll(() => isRunning(pid), { timeout: TIMEOUTS.server }).toBe(false);
    } finally {
      await server.close();
    }
  } finally {
    await endCommand(home, pid);
    await home.remove();
  }
});

const TICKING_COMMAND = `${WRITE_SYSTEM_PID}; i=0; until [ -e stop ]; do i=$((i+1)); echo "request $i" || exit 1; echo $i > ticks; sleep 0.2; done`;

async function withTickingCommand(
  model: ModelFixtures['model'],
  keepAlive: boolean,
  run: (running: { readonly home: TestHome; readonly server: KapProcess; readonly id: string; readonly pid: number; readonly ticks: () => Promise<number> }) => Promise<void>,
  command = TICKING_COMMAND,
): Promise<void> {
  await model.listen();
  const home = await createTestHome('background-command');
  const numberIn = async (name: string): Promise<number> => Number(await readFile(join(home.workspace, name), 'utf8').catch(() => '0'));
  const ticks = (): Promise<number> => numberIn('ticks');
  let pid = 0;
  try {
    await writeKimiConfig(home.dataDir, { ...mergeKimiConfig(fakeModelConfig(model), {
      defaultPermissionMode: 'yolo',
      extra: { task: { keep_alive_on_exit: keepAlive } },
    }), promptPrediction: { enabled: false } });
    const server = await KapProcess.start({ home });
    try {
      const { id } = await server.createSession();
      model.script(bash({ command, run_in_background: true, description: 'Serve requests' }), say('Started.'));
      await server.prompt(id, 'Start the server.');
      await expect.poll(ticks, { timeout: TIMEOUTS.server }).toBeGreaterThan(1);
      pid = await numberIn('server.pid');
      await run({ home, server, id, pid, ticks });
    } finally {
      await server.close({ keepsRunning: keepAlive ? [pid] : [] });
    }
  } finally {
    await endCommand(home, pid);
    await home.remove();
  }
}

test('a background command ends with its session by default', { timeout: 3 * TIMEOUTS.server }, async ({ model }) => {
  await withTickingCommand(model, false, async ({ server, id, pid }) => {
    await server.rest.post(`/api/v1/sessions/${id}:delete`, {});
    await expect.poll(() => isRunning(pid), { timeout: TIMEOUTS.server }).toBe(false);
  });
});

test.for(['deleting the session', 'closing the server'] as const)('with keep_alive_on_exit a background command keeps working after %s', { timeout: 3 * TIMEOUTS.server }, async (ending, { model }) => {
  await withTickingCommand(model, true, async ({ server, id, pid, ticks }) => {
    if (ending === 'deleting the session') await server.rest.post(`/api/v1/sessions/${id}:delete`, {});
    await server.close({ keepsRunning: [pid] });
    const printed = await ticks();
    await expect.poll(ticks, { timeout: TIMEOUTS.server }).toBeGreaterThan(printed + 2);
  });
});

test('a reopened session tells the model which kept command is still running', { timeout: 3 * TIMEOUTS.server }, async ({ model }) => {
  await withTickingCommand(model, true, async ({ home, server, id, pid }) => {
    await server.close({ keepsRunning: [pid] });
    const reopened = await KapProcess.start({ home });
    try {
      model.script(say('It is still up.'));
      await reopened.prompt(id, 'Is the server still up?');
      await reopened.waitIdle(id);
    } finally {
      await reopened.close();
    }
    const seen = model.requests('main').at(-1)?.view.messages.map((message) => message.text).join('\n');
    expect(seen).toContain('Background process lost');
    expect(seen).toContain(process.platform === 'win32' ? 'left this command running. It is no longer tracked.' : `left this command running (pid ${pid})`);
  });
});

test.skipIf(process.platform === 'win32').for([false, true])('stopping the server with a signal waits for a background command to end and saves how it ended, with keep_alive_on_exit=%s', { timeout: 3 * TIMEOUTS.server }, async (keepAlive, { model }) => {
  const cleansUp = `trap 'echo done > cleanup; exit 0' TERM; ${TICKING_COMMAND}`;
  await withTickingCommand(model, keepAlive, async ({ home, server, id, pid }) => {
    await expect.poll(async () => (await server.session(id)).last_turn_outcome, { timeout: TIMEOUTS.server }).toBe('completed');
    await server.close({ signal: 'SIGTERM', keepsRunning: keepAlive ? [pid] : [] });
    expect(await readFile(join(home.workspace, 'cleanup'), 'utf8').catch(() => 'not run')).toBe(keepAlive ? 'not run' : 'done\n');
    const reopened = await KapProcess.start({ home });
    try {
      model.script(say('Checked.'));
      await reopened.prompt(id, 'What happened to the server?');
      await reopened.waitIdle(id);
    } finally {
      await reopened.close();
    }
    const seen = model.requests('main').at(-1)?.view.messages.map((message) => message.text).join('\n');
    expect(seen).toContain(keepAlive ? `left this command running (pid ${pid})` : 'Background process killed');
  }, cleansUp);
});

test.for([true, false])('a background command after kimi -p exits without waiting for it, with keep_alive_on_exit=%s', { timeout: 3 * TIMEOUTS.server }, async (keepAlive, { model }) => {
  await model.listen();
  const home = await createTestHome('kept-by-print');
  const pidFile = join(home.workspace, 'server.pid');
  let pid = 0;
  try {
    await writeKimiConfig(home.dataDir, { ...mergeKimiConfig(fakeModelConfig(model), {
      defaultPermissionMode: 'yolo',
      extra: { task: { keep_alive_on_exit: keepAlive, print_background_mode: 'exit' } },
    }), promptPrediction: { enabled: false } });
    model.script(
      bash({ command: `${WRITE_SYSTEM_PID}; until [ -e stop ]; do sleep 0.2; done`, run_in_background: true, description: 'Serve requests' }),
      bash('until [ -s server.pid ]; do sleep 0.1; done'),
      say('Started.'),
    );
    const cli = TestProcess.start({
      label: 'kimi -p',
      command: kimiCliCommand(),
      args: ['-p', 'Start the server.'],
      cwd: home.workspace,
      env: kimiCliEnv(home),
      logDir: home.root,
      fetchStubs: kimiServiceStubs(),
    });
    try {
      expect(await cli.closed, cli.describe()).toEqual({ code: 0, signal: null });
    } finally {
      await cli.forceKill();
    }
    pid = Number(await readFile(pidFile, 'utf8'));
    expect(isRunning(pid)).toBe(keepAlive);
  } finally {
    await endCommand(home, pid);
    await home.remove();
  }
});
