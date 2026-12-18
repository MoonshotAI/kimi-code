import { existsSync, mkdtempSync, readFileSync, rmSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { call, reply, say } from '@moonshot-ai/testkit/model';
import { verifyModelOnce } from '@moonshot-ai/testkit/vitest';
import { expect, test as base, vi } from 'vitest';

import { ISessionEventBus } from '#/app/event/eventBus';
import { IAgentTaskOutputService } from '#/features/task/agent/taskOutput';
import { ToolResultEvent, ToolUpdated } from '#/agent/toolExecutor/toolExecutorEvents';
import { HostEnvironmentService } from '#/os/backends/node-local/hostEnvironmentService';
import { IHostEnvironment } from '#/os/interface/hostEnvironment';

import { appService, createTestAgent, permissionModeServices, type AgentTestContext } from '../../harness/agent';
import { testkitAgentFixtures, type TestkitAgentFixtures } from '../../harness/testkit';

interface DirectOutputFixtures extends TestkitAgentFixtures {
  agent: AgentTestContext & { readonly workDir: string };
}

const test = base.extend<DirectOutputFixtures>({
  ...testkitAgentFixtures(),
  agent: async ({ model }, use) => {
    const workDir = mkdtempSync(join(tmpdir(), 'bash-direct-output-'));
    const host = new HostEnvironmentService();
    await host.ready;
    const agent = Object.assign(
      createTestAgent({ cwd: workDir, model }, permissionModeServices('yolo'), appService(IHostEnvironment, host)),
      { workDir },
    );
    try {
      agent.configure({
        modelCapabilities: {
          image_in: false,
          video_in: false,
          tool_use: true,
          thinking: false,
          maxContextSize: 1_000_000,
        },
      });
      await use(agent);
      verifyModelOnce(model);
    } finally {
      await agent.dispose();
      rmSync(workDir, { recursive: true, force: true });
    }
  },
});

const completed = expect.objectContaining({ event: 'turn.ended', args: expect.objectContaining({ reason: 'completed' }) });

function toolOutput(agentRequests: ReturnType<TestkitAgentFixtures['model']['requests']>, index: number, toolCallId: string): string {
  const body = agentRequests[index]!.body as {
    readonly messages: ReadonlyArray<{
      readonly role: string;
      readonly tool_call_id?: string;
      readonly content?: string | ReadonlyArray<{ readonly type: string; readonly text?: string }>;
    }>;
  };
  const content = body.messages.find((message) => message.role === 'tool' && message.tool_call_id === toolCallId)?.content;
  if (typeof content === 'string') return content;
  return content?.map((part) => part.text ?? '').join('\n') ?? '';
}

function singleQuoted(value: string): string {
  return `'${value.replaceAll("'", "'\\''")}'`;
}

test('streams foreground Bash output with contiguous offsets while the child writes output.log directly', async ({ agent, model }) => {
  const probeFile = join(agent.workDir, 'fds.json');
  const script =
    'const fs=require("node:fs");' +
    'process.stdout.write("alpha\\n");' +
    'process.stderr.write("beta\\n");' +
    'process.stdout.write("世界😀\\n");' +
    'fs.writeFileSync(process.argv[1], JSON.stringify({ out: fs.fstatSync(1).isFile(), err: fs.fstatSync(2).isFile() }))';
  const deltas: { readonly offset: number; readonly text: string }[] = [];
  let taskId: string | undefined;
  const subscription = agent.get(ISessionEventBus).subscribe(ToolUpdated, (event) => {
    if (event.toolCallId !== 'call_fg') return;
    taskId = event.taskId;
    if (event.output !== undefined) deltas.push(event.output);
  });
  try {
    model.script(
      reply(call('Bash', { command: `node -e ${singleQuoted(script)} ${singleQuoted(probeFile)}` }, { id: 'call_fg' })),
      say('done'),
    );

    await agent.rpc.prompt({ input: [{ type: 'text', text: 'Run the probe.' }] });
    expect(await agent.untilTurnEnd()).toContainEqual(completed);

    expect(JSON.parse(readFileSync(probeFile, 'utf8'))).toEqual({ out: true, err: true });
    const expected = 'alpha\nbeta\n世界😀\n';
    expect(toolOutput(model.requests('main'), 1, 'call_fg')).toContain(expected);
    expect(deltas.length).toBeGreaterThan(0);
    let nextOffset = 0;
    for (const delta of deltas) {
      expect(delta.offset).toBe(nextOffset);
      nextOffset += Buffer.byteLength(delta.text);
    }
    expect(deltas.map((delta) => delta.text).join('')).toBe(expected);
    expect(taskId).toBeDefined();
    const logPath = agent.get(IAgentTaskOutputService).taskOutputPhysicalPath(taskId!);
    expect(readFileSync(logPath, 'utf8')).toBe(expected);
  } finally {
    subscription.dispose();
  }
});

test.skipIf(process.platform === 'win32')('keeps a background command alive past 16 MiB of output and reads its log from disk', async ({ agent, model }) => {
  const probeFile = join(agent.workDir, 'bg.json');
  const script =
    'const fs=require("node:fs");' +
    'const chunk="x".repeat(1024*1024)+"\\n";' +
    'for(let i=0;i<17;i++) process.stdout.write(chunk);' +
    'process.stdout.write("TAIL_MARKER\\n");' +
    'fs.writeFileSync(process.argv[1], JSON.stringify({ out: fs.fstatSync(1).isFile(), fifo: fs.fstatSync(1).isFIFO() }))';
  let taskId: string | undefined;
  const subscription = agent.get(ISessionEventBus).subscribe(ToolUpdated, (event) => {
    if (event.toolCallId === 'call_bg') taskId = event.taskId;
  });
  try {
    model.script(
      reply(call('Bash', {
        command: `node -e ${singleQuoted(script)} ${singleQuoted(probeFile)}`,
        description: 'Write 17 MiB to stdout',
        run_in_background: true,
      }, { id: 'call_bg' })),
      say('started'),
    );

    await agent.rpc.prompt({ input: [{ type: 'text', text: 'Start the large output task.' }] });
    expect(await agent.untilTurnEnd()).toContainEqual(completed);

    model.script(say('acknowledged'));
    await vi.waitFor(() => {
      expect(existsSync(probeFile)).toBe(true);
    });
    const noticeTurn = agent.untilTurnEnd();
    expect(await noticeTurn).toContainEqual(completed);

    expect(JSON.parse(readFileSync(probeFile, 'utf8'))).toEqual({ out: true, fifo: false });
    expect(taskId).toBeDefined();
    const outputs = agent.get(IAgentTaskOutputService);
    const logPath = outputs.taskOutputPhysicalPath(taskId!);
    const expectedBytes = 17 * (1024 * 1024 + 1) + 'TAIL_MARKER\n'.length;
    expect(statSync(logPath).size).toBe(expectedBytes);

    const snapshot = await outputs.readTaskOutputSnapshot(taskId!, 64);
    expect(snapshot?.outputSizeBytes).toBe(expectedBytes);
    expect(snapshot?.truncated).toBe(true);
    expect(snapshot?.preview.endsWith('TAIL_MARKER\n')).toBe(true);

    const noticeText = model.requests('main').at(-1)!.texts('user').join('\n');
    expect(noticeText).toContain('task.completed');
  } finally {
    subscription.dispose();
  }
});

test.skipIf(process.platform === 'win32')('moves a timed-out foreground command to the background without pipe errors', async ({ agent, model }) => {
  const probeFile = join(agent.workDir, 'detach.json');
  const script =
    'const fs=require("node:fs");' +
    'fs.writeFileSync(process.argv[1], JSON.stringify({ out: fs.fstatSync(1).isFile(), err: fs.fstatSync(2).isFile() }));' +
    'console.log("before-detach");' +
    'setTimeout(() => { console.log("finished-after-detach"); }, 1200)';
  let taskId: string | undefined;
  const results: { readonly toolCallId: string; readonly output?: unknown }[] = [];
  const bus = agent.get(ISessionEventBus);
  const subscription = bus.subscribe(ToolUpdated, (event) => {
    if (event.toolCallId === 'call_detach') taskId = event.taskId;
  });
  const resultSub = bus.subscribe(ToolResultEvent, (event) => {
    if (event.toolCallId === 'call_detach') results.push(event);
  });
  try {
    model.script(
      reply(call('Bash', {
        command: `node -e ${singleQuoted(script)} ${singleQuoted(probeFile)}`,
        timeout: 1,
      }, { id: 'call_detach' })),
      say('detached'),
    );

    await agent.rpc.prompt({ input: [{ type: 'text', text: 'Run a command that moves to background.' }] });
    expect(await agent.untilTurnEnd()).toContainEqual(completed);

    model.script(say('acknowledged'));
    const noticeTurn = agent.untilTurnEnd();
    expect(await noticeTurn).toContainEqual(completed);

    expect(JSON.parse(readFileSync(probeFile, 'utf8'))).toEqual({ out: true, err: true });
    expect(taskId).toBeDefined();
    const logPath = agent.get(IAgentTaskOutputService).taskOutputPhysicalPath(taskId!);
    expect(readFileSync(logPath, 'utf8')).toBe('before-detach\nfinished-after-detach\n');
    const terminalResult = results.find((event) => event.toolCallId === 'call_detach');
    expect(JSON.stringify(terminalResult?.output)).toContain('finished-after-detach');
  } finally {
    resultSub.dispose();
    subscription.dispose();
  }
});
