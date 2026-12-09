import { spawn as nodeSpawn } from 'node:child_process';
import { appendFile, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

import { afterEach, describe, expect, it, vi } from 'vitest';

import { HostProcessService } from '#/os/backends/node-local/hostProcessService';
import type { IHostEnvironment } from '#/os/interface/hostEnvironment';
import type { IConfigService } from '#/app/config/config';
import type { IAgentToolPolicyService } from '#/agent/toolPolicy/toolPolicy';
import { BashTool } from '#/agent/tools/os/bash/bashTool';
import { TaskOutputTool } from '#/agent/tools/task/task-output/taskOutputTool';
import { LOCAL_ENVIRONMENT_ID } from '#/environment/environment';
import { FakeEnvironment } from '#/environment/fakeEnvironment';
import { makeSessionContext } from '#/session/sessionContext/sessionContext';
import {
  isToolDetachAck,
  LegacyExecutableToolAdapter,
  type ToolExecutionResponse,
  type ToolResult,
} from '#/tool/executor';
import { stubAgentEnvironment } from '../../../../environment/stubs';
import { stubWorkspaceContext } from '../../../../session/workspaceContext/stub-workspace-context';
import { createAgentTaskPersistence, createTaskChannel } from '../../../../agent/task/stubs';
import { executeTool } from '../../../../tools/fixtures/execute-tool';

const tempDirs: string[] = [];

async function makeTempDir(prefix: string): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

function shellQuote(value: string): string {
  return `'${value.replaceAll("'", "'\\''")}'`;
}

async function writeScript(dir: string, name: string, source: string): Promise<string> {
  const path = join(dir, name);
  await writeFile(path, source, 'utf8');
  return path;
}

afterEach(async () => {
  await Promise.all(
    tempDirs.splice(0).map(async (dir) => {
      await rm(dir, { recursive: true, force: true });
    }),
  );
});

function localHostEnv(workDir: string): IHostEnvironment {
  return {
    _serviceBrand: undefined,
    osKind: process.platform === 'win32' ? 'Windows' : process.platform === 'darwin' ? 'macOS' : 'Linux',
    osArch: process.arch,
    osVersion: 'test',
    shellPath: '/bin/bash',
    shellName: 'bash',
    pathClass: process.platform === 'win32' ? 'win32' : 'posix',
    homeDir: workDir,
    ready: Promise.resolve(),
  };
}

function createHarness(
  workDir: string,
  sessionDir: string,
  configOverrides: { readonly bashAutoBackgroundOnTimeout?: boolean } = {},
) {
  const persistence = createAgentTaskPersistence(sessionDir);
  const channel = createTaskChannel({ persistence });
  const processService = new HostProcessService();
  const host = localHostEnv(workDir);
  const backend = Object.assign(
    new FakeEnvironment(
      { environmentId: LOCAL_ENVIRONMENT_ID, generation: 'local-1' },
      { capabilities: ['process'], pathClass: host.pathClass },
    ),
    { host, process: processService },
  );
  const environment = stubAgentEnvironment(backend, { workDir });
  const ctx = makeSessionContext({
    sessionId: 'sess-sigpipe',
    workspaceId: 'ws-sigpipe',
    sessionScope: 'sessions/sess-sigpipe',
    cwd: workDir,
    sessionDir,
  });
  const toolPolicy: IAgentToolPolicyService = {
    _serviceBrand: undefined,
    isToolActive: () => true,
  } as unknown as IAgentToolPolicyService;
  const configValues: Record<string, unknown> = {
    task: {
      bashAutoBackgroundOnTimeout: configOverrides.bashAutoBackgroundOnTimeout ?? false,
    },
  };
  const config: IConfigService = {
    _serviceBrand: undefined,
    get: (section: string) => configValues[section],
  } as unknown as IConfigService;
  const bashTool = new BashTool(
    environment,
    ctx,
    stubWorkspaceContext(workDir),
    channel.toolExecutor,
    channel.outputs,
    toolPolicy,
    config,
  );
  channel.raw.addExecute(new LegacyExecutableToolAdapter(bashTool));
  const taskOutputTool = new TaskOutputTool(channel.toolExecutor, channel.history, channel.outputs);

  const runBash = (callId: string, args: Record<string, unknown>) => {
    const handler = channel.raw.execute(
      { id: callId, type: 'function', name: 'Bash', arguments: JSON.stringify(args) },
      { origin: 'loop', turnId: 1 },
    );
    channel.handlers.set(handler.taskId, handler);
    return handler;
  };

  return { persistence, channel, bashTool, taskOutputTool, runBash };
}

function textFromResult(result: { readonly output: string | readonly unknown[] }): string {
  return typeof result.output === 'string' ? result.output : JSON.stringify(result.output);
}

function asToolResult(response: ToolExecutionResponse): ToolResult {
  if (isToolDetachAck(response)) {
    throw new Error('Expected foreground ToolResult, received ToolDetachAck');
  }
  return response;
}

describe.skipIf(process.platform === 'win32')('Bash unified file output and SIGPIPE-free process handling', () => {
  it('streams local run_in_background direct-fd output, caps live readOutput to 1MiB, avoids duplicate disk writes, and cleans up watchers on close', async () => {
    const workDir = await makeTempDir('kimi-bash-bg-work-');
    const sessionDir = await makeTempDir('kimi-bash-bg-session-');
    const releaseFile = join(workDir, 'release');
    const { persistence, channel, taskOutputTool, runBash } = createHarness(workDir, sessionDir);

    const scriptPath = await writeScript(
      workDir,
      'bg-direct.cjs',
      `const fs = require('node:fs');
process.stdout.write('HEAD-MARKER\\n');
process.stdout.write('x'.repeat(1100 * 1024));
process.stdout.write('LIVE-TAIL-MARKER\\n');
const timer = setInterval(() => {
  if (!fs.existsSync(${JSON.stringify(releaseFile)})) return;
  clearInterval(timer);
  process.stderr.write('FINAL-STDERR-LINE\\n');
  process.exit(0);
}, 20);
`,
    );

    const handler = runBash('call_bg_direct', {
      command: `${shellQuote(process.execPath)} ${shellQuote(scriptPath)}`,
      run_in_background: true,
      description: 'direct fd background job',
    });

    const liveChunks: Array<{ readonly offset: number; readonly text: string }> = [];
    const unobserve = handler.observe((event) => {
      if (event.type === 'output') {
        liveChunks.push({ offset: event.offset, text: event.text });
      }
    });

    const response = await handler;
    expect(isToolDetachAck(response)).toBe(true);
    const taskId = handler.taskId;
    const expectedPath = persistence.taskOutputFile(taskId);
    const expectedLiveBytes =
      Buffer.byteLength('HEAD-MARKER\n') + 1100 * 1024 + Buffer.byteLength('LIVE-TAIL-MARKER\n');

    await vi.waitFor(() => {
      expect(liveChunks.map((chunk) => chunk.text).join('')).toContain('LIVE-TAIL-MARKER\n');
    });

    const liveTaskOutput = textFromResult(
      await executeTool(taskOutputTool, {
        turnId: 1,
        toolCallId: 'call_to_live',
        args: { task_id: taskId },
        signal: new AbortController().signal,
      }),
    );
    expect(liveTaskOutput).toContain('status: running');
    expect(liveTaskOutput).toContain(`output_path: ${expectedPath}`);
    expect(liveTaskOutput).toContain(`output_size_bytes: ${String(expectedLiveBytes)}`);
    expect(liveTaskOutput).toContain('LIVE-TAIL-MARKER');
    expect(liveTaskOutput).not.toContain('HEAD-MARKER');

    const liveFullWindow = await channel.service.readOutput(taskId);
    expect(Buffer.byteLength(liveFullWindow, 'utf8')).toBe(1024 * 1024);
    expect(liveFullWindow.endsWith('LIVE-TAIL-MARKER\n')).toBe(true);
    expect(liveFullWindow).not.toContain('HEAD-MARKER');

    await writeFile(releaseFile, 'finish');
    const finalResult = await handler.wait();
    expect(finalResult.outcome.type).toBe('success');

    const expectedTotalBytes = expectedLiveBytes + Buffer.byteLength('FINAL-STDERR-LINE\n');
    const rawDisk = await readFile(expectedPath, 'utf8');
    expect(Buffer.byteLength(rawDisk, 'utf8')).toBe(expectedTotalBytes);
    expect(rawDisk.startsWith('HEAD-MARKER\n')).toBe(true);
    expect(rawDisk.endsWith('LIVE-TAIL-MARKER\nFINAL-STDERR-LINE\n')).toBe(true);

    let contiguousOffset = 0;
    for (const chunk of liveChunks) {
      expect(chunk.offset).toBe(contiguousOffset);
      contiguousOffset += Buffer.byteLength(chunk.text, 'utf8');
    }
    expect(contiguousOffset).toBe(expectedTotalBytes);

    const completedTaskOutput = textFromResult(
      await executeTool(taskOutputTool, {
        turnId: 1,
        toolCallId: 'call_to_done',
        args: { task_id: taskId },
        signal: new AbortController().signal,
      }),
    );
    expect(completedTaskOutput).toContain('status: completed');
    expect(completedTaskOutput).toContain(`output_path: ${expectedPath}`);
    expect(completedTaskOutput).toContain(`output_size_bytes: ${String(expectedTotalBytes)}`);
    expect(completedTaskOutput).toContain('FINAL-STDERR-LINE');

    const info = channel.service.getTask(taskId);
    expect(info).toBeDefined();
    const completionMessage = await channel.outputs.createCompletion(info!, 'call_bg_direct');
    const completionText =
      typeof completionMessage.content === 'string'
        ? completionMessage.content
        : completionMessage.content
            .filter((part) => part.type === 'text')
            .map((part) => part.text)
            .join('');
    expect(completionText).toContain(`path="${expectedPath}"`);
    expect(completionText).toContain(`bytes="${String(expectedTotalBytes)}"`);

    const countAtCompletion = liveChunks.length;
    await appendFile(expectedPath, 'post-close-write\n');
    await channel.outputs.readTaskOutputTail(taskId, 64);
    expect(liveChunks).toHaveLength(countAtCompletion);
    unobserve();
  });

  it('enforces the 16MiB output limit on local run_in_background direct-fd tasks', async () => {
    const workDir = await makeTempDir('kimi-bash-bg-limit-work-');
    const sessionDir = await makeTempDir('kimi-bash-bg-limit-session-');
    const { runBash } = createHarness(workDir, sessionDir);

    const scriptPath = await writeScript(
      workDir,
      'bg-limit.cjs',
      `const chunk = 'a'.repeat(1024 * 1024);
for (let i = 0; i < 18; i += 1) process.stdout.write(chunk);
setInterval(() => {}, 1000);
`,
    );

    const handler = runBash('call_bg_limit', {
      command: `${shellQuote(process.execPath)} ${shellQuote(scriptPath)}`,
      run_in_background: true,
      description: 'noisy background job',
    });
    const response = await handler;
    expect(isToolDetachAck(response)).toBe(true);

    const finalResult = await handler.wait();
    expect(finalResult.outcome.type).toBe('failed');
    const text = finalResult.content
      .filter((part) => part.type === 'text')
      .map((part) => part.text)
      .join('\n');
    expect(text).toContain('Output limit exceeded');
  });

  it('preserves foreground sync output, >50k spill output_path, autoBackgroundOnTimeout, and manual detach', async () => {
    const workDir = await makeTempDir('kimi-bash-fg-work-');
    const sessionDir = await makeTempDir('kimi-bash-fg-session-');
    const { persistence, taskOutputTool, runBash } = createHarness(workDir, sessionDir, {
      bashAutoBackgroundOnTimeout: true,
    });

    const syncHandler = runBash('call_fg_sync', { command: 'printf "hello-fg\\n"' });
    const syncResponse = await syncHandler;
    expect(isToolDetachAck(syncResponse)).toBe(false);
    const syncResult = asToolResult(syncResponse);
    expect(syncResult.outcome.type).toBe('success');
    const syncText = syncResult.content.filter((p) => p.type === 'text').map((p) => p.text).join('');
    expect(syncText).toContain('hello-fg');

    const largeScript = await writeScript(workDir, 'fg-large.cjs', "process.stdout.write('L'.repeat(60000));\n");
    const largeHandler = runBash('call_fg_large', {
      command: `${shellQuote(process.execPath)} ${shellQuote(largeScript)}`,
    });
    const largeResponse = await largeHandler;
    expect(isToolDetachAck(largeResponse)).toBe(false);
    const largeSnapshot = await persistence.readTaskOutputSnapshot(largeHandler.taskId, 0);
    expect(largeSnapshot?.outputSizeBytes).toBe(60000);
    expect(largeSnapshot?.outputPath).toBe(persistence.taskOutputFile(largeHandler.taskId));

    const releaseTimeoutFile = join(workDir, 'release-timeout');
    const timeoutScript = await writeScript(
      workDir,
      'fg-timeout.cjs',
      `const fs = require('node:fs');
process.stdout.write('before-timeout\\n');
const timer = setInterval(() => {
  if (!fs.existsSync(${JSON.stringify(releaseTimeoutFile)})) return;
  clearInterval(timer);
  process.stdout.write('after-timeout\\n');
  process.exit(0);
}, 20);
`,
    );
    const autoBgHandler = runBash('call_fg_timeout', {
      command: `${shellQuote(process.execPath)} ${shellQuote(timeoutScript)}`,
      timeout: 1,
    });
    const autoBgAck = await autoBgHandler;
    expect(isToolDetachAck(autoBgAck)).toBe(true);
    await writeFile(releaseTimeoutFile, 'go');
    await autoBgHandler.wait();
    const autoBgOutput = textFromResult(
      await executeTool(taskOutputTool, {
        turnId: 1,
        toolCallId: 'call_to_autobg',
        args: { task_id: autoBgHandler.taskId },
        signal: new AbortController().signal,
      }),
    );
    expect(autoBgOutput).toContain('before-timeout');
    expect(autoBgOutput).toContain('after-timeout');

    const releaseManualFile = join(workDir, 'release-manual');
    const manualScript = await writeScript(
      workDir,
      'fg-manual.cjs',
      `const fs = require('node:fs');
process.stdout.write('before-detach\\n');
const timer = setInterval(() => {
  if (!fs.existsSync(${JSON.stringify(releaseManualFile)})) return;
  clearInterval(timer);
  process.stdout.write('after-detach\\n');
  process.exit(0);
}, 20);
`,
    );
    const manualHandler = runBash('call_fg_manual', {
      command: `${shellQuote(process.execPath)} ${shellQuote(manualScript)}`,
      timeout: 30,
    });
    await vi.waitFor(() => {
      expect(manualHandler.output().preview).toContain('before-detach');
    });
    const manualAck = manualHandler.detach('user');
    expect(manualAck?.detached).toBe(true);
    await writeFile(releaseManualFile, 'go');
    await manualHandler.wait();
    const manualOutput = textFromResult(
      await executeTool(taskOutputTool, {
        turnId: 1,
        toolCallId: 'call_to_manual',
        args: { task_id: manualHandler.taskId },
        signal: new AbortController().signal,
      }),
    );
    expect(manualOutput).toContain('before-detach');
    expect(manualOutput).toContain('after-detach');
  });

  it('keeps a run_in_background service alive and writing stdout without SIGPIPE after the parent host receives SIGKILL', async () => {
    const dir = await makeTempDir('kimi-sigpipe-scenario-a-');
    const outputFile = join(dir, 'tasks', 'bash-sigkill1', 'output.log');
    const serviceInfoFile = join(dir, 'service-info.json');
    const parentReadyFile = join(dir, 'parent-ready.json');
    const afterKillTriggerFile = join(dir, 'after-kill-trigger');
    const afterKillResultFile = join(dir, 'after-kill-result.json');

    const serviceScriptPath = await writeScript(
      dir,
      'service.cjs',
      `const fs = require('node:fs');
let writeError = null;
process.stdout.on('error', (err) => { writeError ??= err.code || err.message; });
process.stderr.on('error', (err) => { writeError ??= err.code || err.message; });
process.stdout.write('heartbeat-before-kill\\n');
fs.writeFileSync(${JSON.stringify(serviceInfoFile)}, JSON.stringify({ pid: process.pid }));
const timer = setInterval(() => {
  if (!fs.existsSync(${JSON.stringify(afterKillTriggerFile)})) return;
  clearInterval(timer);
  process.stdout.write('heartbeat-after-kill-1\\n', (stdoutErr) => {
    if (stdoutErr) writeError ??= stdoutErr.code || stdoutErr.message;
    process.stderr.write('heartbeat-after-kill-2\\n', (stderrErr) => {
      if (stderrErr) writeError ??= stderrErr.code || stderrErr.message;
      fs.writeFileSync(${JSON.stringify(afterKillResultFile)}, JSON.stringify({ alive: true, writeError }));
      process.exit(0);
    });
  });
}, 20);
`,
    );

    const testDir = dirname(fileURLToPath(import.meta.url));
    const hostProcessServicePath = resolve(testDir, '../../../../../src/os/backends/node-local/hostProcessService.ts');
    const parentLauncherPath = await writeScript(
      dir,
      'parent-launcher.mjs',
      `import { writeFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';
const { HostProcessService } = await import(pathToFileURL(${JSON.stringify(hostProcessServicePath)}).href);
const service = new HostProcessService();
const proc = await service.spawn(process.execPath, [${JSON.stringify(serviceScriptPath)}], {
  outputFile: ${JSON.stringify(outputFile)},
});
proc.stdin.end();
writeFileSync(${JSON.stringify(parentReadyFile)}, JSON.stringify({ parentPid: process.pid, childPid: proc.pid }));
setInterval(() => {}, 1000);
`,
    );

    const fakeParent = nodeSpawn(process.execPath, ['--import', 'tsx', parentLauncherPath], {
      cwd: resolve(testDir, '../../../../..'),
      stdio: 'ignore',
    });
    let servicePid: number | undefined;
    try {
      await vi.waitFor(async () => {
        const raw = await readFile(serviceInfoFile, 'utf8').catch(() => '');
        expect(raw.length).toBeGreaterThan(0);
      });
      servicePid = (JSON.parse(await readFile(serviceInfoFile, 'utf8')) as { readonly pid: number }).pid;
      expect(await readFile(outputFile, 'utf8')).toContain('heartbeat-before-kill\n');

      const parentExit = new Promise<NodeJS.Signals | null>((resolve) => {
        fakeParent.once('exit', (_code, signal) => resolve(signal));
      });
      process.kill(fakeParent.pid!, 'SIGKILL');
      expect(await parentExit).toBe('SIGKILL');

      expect(() => process.kill(servicePid!, 0)).not.toThrow();
      await writeFile(afterKillTriggerFile, 'write');

      await vi.waitFor(async () => {
        const raw = await readFile(afterKillResultFile, 'utf8').catch(() => '');
        expect(raw.length).toBeGreaterThan(0);
      });
      const result = JSON.parse(await readFile(afterKillResultFile, 'utf8')) as {
        readonly alive: boolean;
        readonly writeError: string | null;
      };
      expect(result).toEqual({ alive: true, writeError: null });
      const logContent = await readFile(outputFile, 'utf8');
      expect(logContent).toContain('heartbeat-before-kill\n');
      expect(logContent).toContain('heartbeat-after-kill-1\n');
      expect(logContent).toContain('heartbeat-after-kill-2\n');
    } finally {
      try {
        if (fakeParent.exitCode === null) process.kill(fakeParent.pid!, 'SIGKILL');
      } catch {
      }
      if (servicePid !== undefined) {
        try {
          process.kill(servicePid, 'SIGKILL');
        } catch {
        }
      }
    }
  });

  it('keeps foreground backgrounded grandchildren alive without SIGPIPE after Bash returns past drain grace', async () => {
    const workDir = await makeTempDir('kimi-sigpipe-scenario-b-work-');
    const sessionDir = await makeTempDir('kimi-sigpipe-scenario-b-session-');
    const pidFile = join(workDir, 'grandchild.pid');
    const triggerFile = join(workDir, 'grandchild-trigger');
    const resultFile = join(workDir, 'grandchild-result.json');
    const { runBash } = createHarness(workDir, sessionDir);

    const grandchildScriptPath = await writeScript(
      workDir,
      'grandchild.cjs',
      `const fs = require('node:fs');
fs.writeFileSync(${JSON.stringify(pidFile)}, String(process.pid));
let writeError = null;
process.stdout.on('error', (err) => { writeError ??= err.code || err.message; });
process.stderr.on('error', (err) => { writeError ??= err.code || err.message; });
const timer = setInterval(() => {
  if (!fs.existsSync(${JSON.stringify(triggerFile)})) return;
  clearInterval(timer);
  process.stdout.write('grandchild-post-return-stdout\\n' + 'z'.repeat(65536) + '\\n', (stdoutErr) => {
    if (stdoutErr) writeError ??= stdoutErr.code || stdoutErr.message;
    process.stderr.write('grandchild-post-return-stderr\\n', (stderrErr) => {
      if (stderrErr) writeError ??= stderrErr.code || stderrErr.message;
      fs.writeFileSync(${JSON.stringify(resultFile)}, JSON.stringify({ survived: true, writeError }));
      process.exit(0);
    });
  });
}, 20);
`,
    );

    let grandchildPid: number | undefined;
    try {
      const command = `${shellQuote(process.execPath)} ${shellQuote(grandchildScriptPath)} & echo shell-done`;
      const handler = runBash('call_fg_grandchild', { command });
      const response = await handler;
      expect(isToolDetachAck(response)).toBe(false);
      const fgResult = asToolResult(response);
      expect(fgResult.outcome.type).toBe('success');
      const fgText = fgResult.content.filter((p) => p.type === 'text').map((p) => p.text).join('');
      expect(fgText).toContain('shell-done');

      await vi.waitFor(async () => {
        const raw = await readFile(pidFile, 'utf8').catch(() => '');
        expect(Number(raw.trim())).toBeGreaterThan(0);
      });
      grandchildPid = Number((await readFile(pidFile, 'utf8')).trim());
      expect(() => process.kill(grandchildPid!, 0)).not.toThrow();

      await writeFile(triggerFile, 'go');
      await vi.waitFor(async () => {
        const raw = await readFile(resultFile, 'utf8').catch(() => '');
        expect(raw.length).toBeGreaterThan(0);
      });
      const result = JSON.parse(await readFile(resultFile, 'utf8')) as {
        readonly survived: boolean;
        readonly writeError: string | null;
      };
      expect(result).toEqual({ survived: true, writeError: null });
    } finally {
      if (grandchildPid !== undefined) {
        try {
          process.kill(grandchildPid, 'SIGKILL');
        } catch {
        }
      }
    }
  });
});
