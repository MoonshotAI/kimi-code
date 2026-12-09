import { readdir, readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';

import {
  childProcessTree,
  createTestHome,
  describeProcess,
  FAKE_MCP_SERVER,
  fakeMcpServer,
  mergeKimiConfig,
  TIMEOUTS,
  writeKimiConfig,
  writeMcpConfig,
  type ProcessEntry,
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

function shellQuote(value: string): string {
  return `'${value.replaceAll("'", "'\\''")}'`;
}

async function findTaskOutputLogs(rootDir: string): Promise<string[]> {
  const results: string[] = [];
  const visit = async (dir: string): Promise<void> => {
    const entries = await readdir(dir, { withFileTypes: true }).catch(() => []);
    for (const entry of entries) {
      const fullPath = join(dir, entry.name);
      if (entry.isDirectory()) {
        await visit(fullPath);
      } else if (entry.name === 'output.log') {
        results.push(fullPath);
      }
    }
  };
  await visit(rootDir);
  return results;
}

function killPidBestEffort(pid: number | undefined): void {
  if (pid === undefined || pid <= 0) return;
  try {
    process.kill(-pid, 'SIGKILL');
  } catch {
  }
  try {
    process.kill(pid, 'SIGKILL');
  } catch {
  }
}

test('closing the server mid-turn ends an MCP server that outlives its input, the background command and the command a subagent is running', { timeout: 3 * TIMEOUTS.server }, async ({ model }) => {
  await model.listen();
  const home = await createTestHome('process-cleanup');
  try {
    await writeKimiConfig(home.dataDir, mergeKimiConfig(fakeModelConfig(model), { defaultPermissionMode: 'yolo' }));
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

test.skipIf(process.platform === 'win32')(
  'keeps a run_in_background Bash service alive and writing stdout/stderr without SIGPIPE after the KAP server is force-killed',
  { timeout: 3 * TIMEOUTS.server },
  async ({ model }) => {
    await model.listen();
    const home = await createTestHome('kap-sigkill-bg-service');
    let servicePid: number | undefined;
    try {
      await writeKimiConfig(home.dataDir, mergeKimiConfig(fakeModelConfig(model), { defaultPermissionMode: 'yolo' }));
      const readyFile = join(home.workspace, 'service-ready.json');
      const triggerFile = join(home.workspace, 'service-trigger');
      const resultFile = join(home.workspace, 'service-result.json');
      const serviceScript = join(home.workspace, 'service.cjs');
      await writeFile(
        serviceScript,
        `const fs = require('node:fs');
let writeError = null;
process.stdout.on('error', (err) => { writeError ??= err.code || err.message; });
process.stderr.on('error', (err) => { writeError ??= err.code || err.message; });
process.stdout.write('kap-before-crash\\n', (err) => {
  if (err) writeError ??= err.code || err.message;
  fs.writeFileSync(${JSON.stringify(readyFile)}, JSON.stringify({ pid: process.pid }));
});
const timer = setInterval(() => {
  if (!fs.existsSync(${JSON.stringify(triggerFile)})) return;
  clearInterval(timer);
  process.stdout.write('kap-after-crash-stdout\\n', (stdoutErr) => {
    if (stdoutErr) writeError ??= stdoutErr.code || stdoutErr.message;
    process.stderr.write('kap-after-crash-stderr\\n', (stderrErr) => {
      if (stderrErr) writeError ??= stderrErr.code || stderrErr.message;
      fs.writeFileSync(${JSON.stringify(resultFile)}, JSON.stringify({ alive: true, writeError }));
      process.exit(0);
    });
  });
}, 20);
`,
        'utf8',
      );

      const server = await KapProcess.start({ home });
      let crashed = false;
      try {
        const { id } = await server.createSession();
        model.script(
          bash({
            command: `${shellQuote(process.execPath)} ${shellQuote(serviceScript)}`,
            run_in_background: true,
            description: 'persistent service across host crash',
          }),
          say('Started the background service.'),
        );
        await server.prompt(id, 'Start the persistent background service.');
        await expect
          .poll(async () => {
            const session = await server.session(id);
            return { activity: session.activity, outcome: session.last_turn_outcome };
          }, { timeout: TIMEOUTS.server, interval: 50 })
          .toEqual({ activity: 'background', outcome: 'completed' });

        await expect
          .poll(async () => readFile(readyFile, 'utf8').catch(() => ''), { timeout: TIMEOUTS.server, interval: 50 })
          .not.toBe('');
        servicePid = (JSON.parse(await readFile(readyFile, 'utf8')) as { readonly pid: number }).pid;
        expect(() => process.kill(servicePid!, 0)).not.toThrow();

        await server.crash();
        crashed = true;

        expect(() => process.kill(servicePid!, 0)).not.toThrow();
        await writeFile(triggerFile, 'go');
        await expect
          .poll(async () => readFile(resultFile, 'utf8').catch(() => ''), { timeout: TIMEOUTS.server, interval: 50 })
          .not.toBe('');
        const result = JSON.parse(await readFile(resultFile, 'utf8')) as {
          readonly alive: boolean;
          readonly writeError: string | null;
        };
        expect(result).toEqual({ alive: true, writeError: null });

        const logPaths = await findTaskOutputLogs(join(home.dataDir, 'sessions'));
        const logs = await Promise.all(logPaths.map((path) => readFile(path, 'utf8').catch(() => '')));
        const matchingLog = logs.find((content) => content.includes('kap-before-crash\n'));
        expect(matchingLog).toBeDefined();
        expect(matchingLog).toContain('kap-after-crash-stdout\n');
        expect(matchingLog).toContain('kap-after-crash-stderr\n');
      } finally {
        if (!crashed) await server.crash();
      }
    } finally {
      killPidBestEffort(servicePid);
      await home.remove();
    }
  },
);

test.skipIf(process.platform === 'win32')(
  'keeps a foreground backgrounded grandchild alive without SIGPIPE through the real KAP environment registry',
  { timeout: 3 * TIMEOUTS.server },
  async ({ model }) => {
    await model.listen();
    const home = await createTestHome('kap-fg-grandchild-sigpipe');
    let grandchildPid: number | undefined;
    try {
      await writeKimiConfig(home.dataDir, mergeKimiConfig(fakeModelConfig(model), { defaultPermissionMode: 'yolo' }));
      const pidFile = join(home.workspace, 'grandchild.pid');
      const triggerFile = join(home.workspace, 'grandchild-trigger');
      const resultFile = join(home.workspace, 'grandchild-result.json');
      const grandchildScript = join(home.workspace, 'grandchild.cjs');
      await writeFile(
        grandchildScript,
        `const fs = require('node:fs');
fs.writeFileSync(${JSON.stringify(pidFile)}, String(process.pid));
let writeError = null;
process.stdout.on('error', (err) => { writeError ??= err.code || err.message; });
process.stderr.on('error', (err) => { writeError ??= err.code || err.message; });
const timer = setInterval(() => {
  if (!fs.existsSync(${JSON.stringify(triggerFile)})) return;
  clearInterval(timer);
  process.stdout.write('kap-grandchild-stdout\\n' + 'z'.repeat(65536) + '\\n', (stdoutErr) => {
    if (stdoutErr) writeError ??= stdoutErr.code || stdoutErr.message;
    process.stderr.write('kap-grandchild-stderr\\n', (stderrErr) => {
      if (stderrErr) writeError ??= stderrErr.code || stderrErr.message;
      fs.writeFileSync(${JSON.stringify(resultFile)}, JSON.stringify({ survived: true, writeError }));
      process.exit(0);
    });
  });
}, 20);
`,
        'utf8',
      );

      const server = await KapProcess.start({ home });
      try {
        const { id } = await server.createSession();
        model.script(
          bash({
            command: `${shellQuote(process.execPath)} ${shellQuote(grandchildScript)} & echo kap-fg-done`,
          }),
          say('Foreground command finished.'),
        );
        await server.prompt(id, 'Start a backgrounded grandchild from a foreground shell.');
        await server.waitIdle(id);

        await expect
          .poll(async () => Number((await readFile(pidFile, 'utf8').catch(() => '')).trim()), {
            timeout: TIMEOUTS.server,
            interval: 50,
          })
          .toBeGreaterThan(0);
        grandchildPid = Number((await readFile(pidFile, 'utf8')).trim());
        expect(() => process.kill(grandchildPid!, 0)).not.toThrow();

        await writeFile(triggerFile, 'go');
        await expect
          .poll(async () => readFile(resultFile, 'utf8').catch(() => ''), { timeout: TIMEOUTS.server, interval: 50 })
          .not.toBe('');
        const result = JSON.parse(await readFile(resultFile, 'utf8')) as {
          readonly survived: boolean;
          readonly writeError: string | null;
        };
        expect(result).toEqual({ survived: true, writeError: null });
        await expect
          .poll(
            () => {
              try {
                process.kill(grandchildPid!, 0);
                return true;
              } catch {
                return false;
              }
            },
            { timeout: TIMEOUTS.wait, interval: 50 },
          )
          .toBe(false);
        grandchildPid = undefined;
      } finally {
        killPidBestEffort(grandchildPid);
        await server.close();
      }
    } finally {
      killPidBestEffort(grandchildPid);
      await home.remove();
    }
  },
);
