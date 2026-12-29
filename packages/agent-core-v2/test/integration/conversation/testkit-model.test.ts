import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { delimiter, join } from 'node:path';
import { PassThrough, Readable } from 'node:stream';

import {
  createTestHome,
  deferred,
  fakeMcpServer,
  readMcpCalls,
  readMcpStarts,
  solidPng,
  startFakeMcpHttpServer,
  startHttpFixture,
} from '@moonshot-ai/testkit/fixtures';
import { agent as subagent, batch, call, createFakeModel, createGoal, held, reply, say, thinkRedacted, thinkSigned, withUsage } from '@moonshot-ai/testkit/model';
import { verifyModelOnce } from '@moonshot-ai/testkit/vitest';
import { expect, test as base, vi } from 'vitest';

import { IAgentTaskService } from '#/features/task/agent/task';
import { IAgentLoopService } from '#/agent/loop/loop';
import { IAgentToolRegistryService } from '#/agent/toolRegistry/toolRegistry';
import { IAgentUserToolService } from '#/agent/userTool/userTool';
import { IAgentEnvironmentService } from '#/agent/environmentBinding/agentEnvironment';
import { McpConnectionManager } from '#/mcpCore/connection-manager';
import { HostProcessService } from '#/os/backends/node-local/hostProcessService';
import type { IHostProcess } from '#/os/interface/hostProcess';

import {
  InMemoryWireRecordPersistence,
  MOCK_PROVIDER,
  configServices,
  createCommandRunner,
  createTestAgent,
  execEnvServices,
  hostEnvironmentServices,
  mcpServices,
  openTestAgent,
  permissionModeServices,
  realHostServices,
  takeRequestsWithoutModel,
  testkitAgentFixtures,
  type TestkitAgentFixtures,
} from '../../harness';
import { stubNativeTool } from '../../tools/fixtures/execute-tool';

const test = base.extend<TestkitAgentFixtures>(testkitAgentFixtures());

const completed = expect.objectContaining({ event: 'turn.ended', args: expect.objectContaining({ reason: 'completed' }) });

for (const mode of ['manual', 'yolo'] as const) {
  test(`rejecting a proposed goal in ${mode} leaves no goal and accepts the next prompt`, async ({ agent, model }) => {
    await agent.rpc.setPermission({ mode });
    model.script(createGoal('Compare ticket prices.'), say('Understood.'), say('Ready.'));
    await agent.rpc.prompt({ input: [{ type: 'text', text: 'Propose the fare comparison.' }] });
    const pending = await agent.takeApprovalRequest();
    expect((await agent.rpc.getGoal({})).goal).toBeNull();
    pending.respond({ decision: 'rejected' });
    expect(await agent.untilTurnEnd()).toContainEqual(completed);
    expect((await agent.rpc.getGoal({})).goal).toBeNull();
    expect(model.requests('main')[1]!.texts('tool').at(-1)).toContain('user rejected');
    await agent.rpc.prompt({ input: [{ type: 'text', text: 'Can we continue?' }] });
    expect(await agent.untilTurnEnd()).toContainEqual(completed);
    const requests = model.requests('main');
    expect(requests).toHaveLength(3);
    expect(requests[2]!.userTextsSinceReply.at(-1)).toBe('Can we continue?');
  });
}

test('completes a turn using an MCP server launched through a PATH shim, including .cmd on Windows', async ({ model }) => {
  const home = await createTestHome('mcp-path-shim');
  try {
    const binDir = join(home.root, 'bin');
    const argvLog = join(home.root, 'argv.json');
    const startLog = join(home.root, 'starts.jsonl');
    const callLog = join(home.root, 'calls.jsonl');
    const entry = fakeMcpServer('shim', {
      shim: { binDir, argvLog, args: ['two words', '你好 世界'] },
      startLog,
      callLog,
      tools: [{ name: 'ping', reply: 'MCP PATH shim returned: 你好 世界' }],
    });
    const pathKey = Object.keys(process.env).find((key) => key.toLowerCase() === 'path') ?? 'PATH';
    vi.stubEnv(pathKey, [binDir, process.env[pathKey]].filter((value) => value !== undefined).join(delimiter));
    const manager: McpConnectionManager = new McpConnectionManager({
      environmentResolver: {
        _serviceBrand: undefined,
        inspect: () => agent.get(IAgentEnvironmentService).inspect(),
        acquire: (_binding, required) => agent.get(IAgentEnvironmentService).acquire(required),
        acquireWhenReady: (_binding, required) => agent.get(IAgentEnvironmentService).acquireWhenReady(required),
      },
      environmentId: 'local',
      stdioCwd: home.workspace,
    });
    const agent = createTestAgent(
      { model, cwd: home.workspace },
      await realHostServices(),
      execEnvServices({ processRunner: new HostProcessService() }),
      mcpServices({ manager }),
      permissionModeServices('yolo'),
    );
    try {
      await manager.connectAll({ shim: { transport: 'stdio', command: entry.command, args: [...entry.args], env: entry.env } });
      model.script(reply(call('mcp__shim__ping', {}, { id: 'shim-call' })), say('The shim tool completed.'));
      await agent.rpc.prompt({ input: [{ type: 'text', text: 'Call the shim server ping tool.' }] });
      expect(await agent.untilTurnEnd()).toContainEqual(completed);

      const requests = model.requests('main');
      expect(requests).toHaveLength(2);
      expect(requests[1]!.view.messages.filter(({ role }) => role === 'tool').map(({ callId, text }) => ({ callId, text }))).toEqual([
        { callId: 'shim-call', text: expect.stringMatching(/^Wall time: \d+\.\d{3} seconds\nMCP PATH shim returned: 你好 世界$/) },
      ]);
      expect(JSON.parse(await readFile(argvLog, 'utf8'))).toEqual([entry.args[0], 'two words', '你好 世界']);
      expect((await readMcpStarts(startLog)).map(({ server }) => server)).toEqual(['shim']);
      expect(await readMcpCalls(callLog)).toEqual([{ server: 'shim', tool: 'ping', arguments: {} }]);
      verifyModelOnce(model);
    } finally {
      try {
        await agent.dispose();
      } finally {
        await manager.shutdown();
      }
    }
  } finally {
    await home.remove();
  }
});

test('drives the engine from the shared testkit script and reads the request the provider sent', async ({ agent, model }) => {
  model.script(say('Hello from the agent.'), say('I remember.'));
  for (const question of ['Hello', 'Do you remember?']) {
    await agent.rpc.prompt({ input: [{ type: 'text', text: question }] });
    expect(await agent.untilTurnEnd()).toContainEqual(completed);
  }
  const requests = model.requests('main');
  expect(requests).toHaveLength(2);
  const messages = requests[1]!.view.messages
    .map(({ role, text }) => ({ role, text }))
    .filter(({ text }) => !(text.startsWith('<system-reminder>') && text.includes('# Project information')));
  expect(messages).toEqual([
    { role: 'user', text: 'Hello' },
    { role: 'assistant', text: 'Hello from the agent.' },
    { role: 'user', text: 'Do you remember?' },
  ]);
});

test('sends the writing rules in the communication section for built-in full and read-only profiles', async ({ agent, model }) => {
  await agent.rpc.setModel({ model: MOCK_PROVIDER.model });
  model.script(
    subagent({ prompt: 'Inspect the workspace.', description: 'scout', subagent_type: 'explore' }),
    say('Done.'),
  );
  model.lane('subagent').script(say('Nothing unusual.'));

  await agent.rpc.prompt({ input: [{ type: 'text', text: 'Inspect the workspace.' }] });
  expect(await agent.untilTurnEnd()).toContainEqual(completed);

  const mainSystem = model.requests('main')[0]!.view.system;
  const exploreSystem = model.requests('subagent')[0]!.view.system;
  expect(mainSystem).toContain('# Coding');
  expect(exploreSystem).not.toContain('# Coding');

  for (const prompt of [mainSystem, exploreSystem]) {
    const start = prompt.indexOf('# Communicating with the user');
    const end = prompt.indexOf('# Tool use', start);
    expect(start).toBeGreaterThanOrEqual(0);
    expect(end).toBeGreaterThan(start);
    const section = prompt.slice(start, end);
    expect(section).toContain(
      'Follow these rules in all user-facing responses, progress notes and final answers alike:\n1. State what you did',
    );
    expect(section).toContain('NEVER use defensive contrastive framing');
    expect(section).toContain(
      'state it once, plainly and specifically.\n\nWhen you have evidence the user is wrong',
    );
  }
});

test('sends a workspace directory listing with VCS metadata and node_modules collapsed and .DS_Store omitted in the model request', async ({ model }) => {
  const home = await createTestHome('system-prompt-listing');
  const agent = createTestAgent({ enableSpContextReminders: true, model, cwd: home.workspace }, hostEnvironmentServices(home.home));
  try {
    await mkdir(join(home.workspace, '.git', 'objects'), { recursive: true });
    await mkdir(join(home.workspace, 'node_modules', 'typescript'), { recursive: true });
    await mkdir(join(home.workspace, '.github', 'workflows'), { recursive: true });
    await mkdir(join(home.workspace, 'src'), { recursive: true });
    await writeFile(join(home.workspace, 'src', 'index.ts'), 'export {};\n', 'utf8');
    await writeFile(join(home.workspace, 'src', '.DS_Store'), '', 'utf8');
    await writeFile(join(home.workspace, 'package.json'), '{"name":"example-app"}\n', 'utf8');
    await writeFile(join(home.workspace, '.DS_Store'), '', 'utf8');

    await agent.rpc.setModel({ model: MOCK_PROVIDER.model });
    model.script(say('I see the workspace.'));
    await agent.rpc.prompt({ input: [{ type: 'text', text: 'Look around the workspace.' }] });
    expect(await agent.untilTurnEnd()).toContainEqual(completed);

    const requests = model.requests('main');
    expect(requests).toHaveLength(1);
    const userText = requests[0]!.texts('user').join('\n');
    expect(userText).toContain('The directory listing of current working directory is:');
    const listingMatch = /The directory listing of current working directory is:\n\n```\n([\s\S]*?)\n```/.exec(userText);
    expect(listingMatch?.[1]).toBe(
      [
        '├── .git/',
        '├── .github/',
        '├── node_modules/',
        '├── src/',
        '│   └── index.ts',
        '└── package.json',
      ].join('\n'),
    );
    expect(listingMatch?.[1]).not.toContain('objects/');
    expect(listingMatch?.[1]).not.toContain('typescript/');
    expect(listingMatch?.[1]).not.toContain('.DS_Store');
  } finally {
    try {
      await agent.dispose();
    } finally {
      await home.remove();
    }
  }
});

test('holds the provider stream at a named point until the test releases it', async ({ agent, model }) => {
  model.script(held('after-first-chunk', say(['Hel', 'lo']), 1), say('Still here.'));
  await agent.rpc.prompt({ input: [{ type: 'text', text: 'Hi' }] });
  await model.hold('after-first-chunk').reached();
  expect(model.requests('main')[0]!.state).toBe('held');
  model.hold('after-first-chunk').release();
  expect(await agent.untilTurnEnd()).toContainEqual(completed);
  await agent.rpc.prompt({ input: [{ type: 'text', text: 'Again' }] });
  expect(await agent.untilTurnEnd()).toContainEqual(completed);
  expect(model.requests('main')[1]!.texts('assistant')).toEqual(['Hello']);
});

test('keeps room for a complete compaction summary when measured usage is below the text estimate', async ({ agent, model }) => {
  agent.configure({ modelCapabilities: { maxContextSize: 131_072, tool_use: true } });
  model.script(withUsage({ input: 89_999, output: 1 }, say('context '.repeat(80_000))));
  await agent.rpc.prompt({ input: [{ type: 'text', text: 'Remember this context.' }] });
  expect(await agent.untilTurnEnd()).toContainEqual(completed);

  model.lane('compaction').script(say('Summary retaining the important context.'));
  const compacted = agent.once('compaction.completed');
  await agent.rpc.beginCompaction({});
  await compacted;
  const requests = model.requests('compaction');
  expect(requests).toHaveLength(1);
  const body = requests[0]!.body as { max_tokens?: number; max_completion_tokens?: number };
  const budget = body.max_completion_tokens ?? body.max_tokens;
  expect(budget).toBe(131_072);

  model.script(say('Continued from the summary.'));
  await agent.rpc.prompt({ input: [{ type: 'text', text: 'Continue.' }] });
  expect(await agent.untilTurnEnd()).toContainEqual(completed);
  expect(model.requests('main').at(-1)!.texts('user')).toEqual(
    expect.arrayContaining([expect.stringContaining('Summary retaining the important context.')]),
  );
});

test('does not trigger auto compaction from full-history re-estimation after a turn is interrupted', async ({ agent, model }) => {
  agent.configure({ modelCapabilities: { maxContextSize: 200_000, tool_use: true } });
  model.script(withUsage({ input: 100_000, output: 1_000 }, say('{"a":1} '.repeat(80_000))));
  await agent.rpc.prompt({ input: [{ type: 'text', text: 'Remember this large context.' }] });
  expect(await agent.untilTurnEnd()).toContainEqual(completed);

  model.script(held('interrupt-turn', withUsage(null, say(['Working on it'])), 1));
  const firstPart = new Promise<void>((resolve) => {
    const onEvent = (entry: { type: string; event: string; args: unknown }): void => {
      if (entry.type !== '[rpc]' || entry.event !== 'core.loop.event') return;
      const loopEvent = (entry.args as { event?: { type?: string; part?: { type?: string; text?: string } } }).event;
      if (loopEvent?.type !== 'llm.delta.part' || loopEvent.part?.type !== 'text') return;
      if (!loopEvent.part.text?.includes('Working on it')) return;
      agent.emitter.off('event', onEvent);
      resolve();
    };
    agent.emitter.on('event', onEvent);
  });
  await agent.rpc.prompt({ input: [{ type: 'text', text: 'Start the next step.' }] });
  await model.hold('interrupt-turn').reached();
  await firstPart;
  const interruptedTurn = agent.untilTurnEnd();
  await agent.rpc.cancel({});
  model.hold('interrupt-turn').release();
  await interruptedTurn;

  const salvaged = agent.contextData().history.filter((message) => message.role === 'assistant').at(-1);
  expect(salvaged?.content).toEqual([{ type: 'text', text: 'Working on it' }]);
  expect(salvaged?.usage?.source).toBe('estimated');
  const salvagedTotal = (salvaged?.usage?.inputOther ?? 0) + (salvaged?.usage?.output ?? 0);
  expect(salvagedTotal).toBeGreaterThanOrEqual(101_000);
  expect(salvagedTotal).toBeLessThan(110_000);

  model.script(withUsage({ input: 101_500, output: 20 }, say('Continued without compaction.')));
  await agent.rpc.prompt({ input: [{ type: 'text', text: 'Continue.' }] });
  expect(await agent.untilTurnEnd()).toContainEqual(completed);

  expect(model.requests('compaction')).toHaveLength(0);
  expect(model.requests('main')).toHaveLength(3);
});

async function withStoppedTurnAfterBackgroundCompletion(
  run: (context: { readonly agent: ReturnType<typeof createTestAgent>; readonly model: ReturnType<typeof createFakeModel> }) => Promise<void>,
): Promise<void> {
  const bgStarted = deferred();
  const bgExit = deferred<number>();
  const stdout = new PassThrough();
  let exitCode: number | null = null;
  const heldProcess: IHostProcess = {
    _serviceBrand: undefined,
    pid: 101,
    get exitCode() {
      return exitCode;
    },
    stdin: new PassThrough(),
    stdout,
    stderr: Readable.from(['']),
    wait: () => bgExit.promise,
    kill: async () => {
      if (exitCode !== null) return;
      exitCode = 137;
      bgExit.resolve(137);
    },
    dispose: () => {},
  };
  const immediate = createCommandRunner('ok');
  const model = createFakeModel();
  const agent = createTestAgent(
    { model },
    permissionModeServices('yolo'),
    execEnvServices({
      processRunner: {
        _serviceBrand: undefined,
        spawn: (command, args, options) => {
          if (args?.some((arg) => arg.includes('hold-background-task')) !== true) {
            return immediate.spawn(command, args, options);
          }
          bgStarted.resolve();
          return Promise.resolve(heldProcess);
        },
      },
    }),
  );
  try {
    agent.configure({
      modelCapabilities: { image_in: false, video_in: false, tool_use: true, thinking: false, maxContextSize: 131_072 },
    });
    model.script(
      reply(call('Bash', { command: 'hold-background-task', description: 'Hold background task', run_in_background: true }, { id: 'call_bg' })),
      say('Background task started.'),
    );
    await agent.rpc.prompt({ input: [{ type: 'text', text: 'Start a background task.' }] });
    expect(await agent.untilTurnEnd()).toContainEqual(completed);
    await bgStarted.promise;

    model.script(held('second-turn', say(['Working on it']), 1));
    await agent.rpc.prompt({ input: [{ type: 'text', text: 'Second turn to cancel.' }] });
    await model.hold('second-turn').reached();

    const terminated = agent.once('task.terminated');
    stdout.end('background output');
    exitCode = 0;
    bgExit.resolve(0);
    await terminated;

    const cancelledTurn = agent.untilTurnEnd();
    const cancelledEvent = agent.once('turn.ended');
    await agent.rpc.cancel({});
    model.hold('second-turn').release();
    expect(await cancelledTurn).toContainEqual(
      expect.objectContaining({
        event: 'core.loop.event',
        args: expect.objectContaining({
          committed: expect.objectContaining({ reason: 'cancelled', interruptReason: 'user_cancelled' }),
        }),
      }),
    );
    await cancelledEvent;
    await run({ agent, model });
    verifyModelOnce(model);
  } finally {
    await agent.dispose();
    await model.close();
  }
}

test('allows undo after stopping a turn whose background task just finished', async () => {
  await withStoppedTurnAfterBackgroundCompletion(async ({ agent, model }) => {
    model.expectCacheBreak('undo removes the cancelled turn', { at: 'history' });
    model.script(say('Background task acknowledged.'));
    const noticeTurn = agent.untilTurnEnd();
    await expect(agent.rpc.undoHistory({ count: 1 })).resolves.toBe(1);
    expect(await noticeTurn).toContainEqual(completed);

    const noticeTexts = model.requests('main').at(-1)!.texts('user').join('\n');
    expect(noticeTexts).toContain('Start a background task.');
    expect(noticeTexts).not.toContain('Second turn to cancel.');
    expect(noticeTexts).toContain('task.completed');
  });
});

test('allows manual compaction after stopping a turn whose background task just finished and delivers the notice on the next prompt', async () => {
  await withStoppedTurnAfterBackgroundCompletion(async ({ agent, model }) => {
    const requestsBeforeCompact = model.requests('main').length;
    model.lane('compaction').script(say('Summary with the background start.'));
    const compacted = agent.once('compaction.completed');
    await agent.rpc.beginCompaction({});
    await compacted;
    expect(model.requests('compaction')).toHaveLength(1);
    expect(model.requests('main')).toHaveLength(requestsBeforeCompact);

    model.script(say('Acknowledged the background result.'));
    await agent.rpc.prompt({ input: [{ type: 'text', text: 'What happened?' }] });
    await agent.untilTurnEnd();
    expect(await agent.untilTurnEnd()).toContainEqual(completed);

    const userTexts = model.requests('main').at(-1)!.texts('user').join('\n');
    expect(userTexts).toContain('What happened?');
    expect(userTexts).toContain('task.completed');
  });
});

const REMINDER_MARKER = 'Background tasks are still running after context compaction';

async function withHeldBackgroundTask(
  run: (context: {
    readonly agent: ReturnType<typeof createTestAgent>;
    readonly model: ReturnType<typeof createFakeModel>;
    readonly taskId: string;
    readonly finishBg: (text: string) => void;
  }) => Promise<void>,
): Promise<void> {
  const bgStarted = deferred();
  const bgExit = deferred<number>();
  const stdout = new PassThrough();
  let exitCode: number | null = null;
  const heldProcess: IHostProcess = {
    _serviceBrand: undefined,
    pid: 202,
    get exitCode() {
      return exitCode;
    },
    stdin: new PassThrough(),
    stdout,
    stderr: Readable.from(['']),
    wait: () => bgExit.promise,
    kill: async () => {
      if (exitCode !== null) return;
      exitCode = 137;
      bgExit.resolve(137);
    },
    dispose: () => {},
  };
  const immediate = createCommandRunner('ok');
  const model = createFakeModel();
  const agent = createTestAgent(
    { model },
    permissionModeServices('yolo'),
    execEnvServices({
      processRunner: {
        _serviceBrand: undefined,
        spawn: (command, args, options) => {
          if (args?.some((arg) => arg.includes('hold-background-task')) !== true) {
            return immediate.spawn(command, args, options);
          }
          bgStarted.resolve();
          return Promise.resolve(heldProcess);
        },
      },
    }),
  );
  try {
    agent.configure({
      modelCapabilities: { image_in: false, video_in: false, tool_use: true, thinking: false, maxContextSize: 131_072 },
    });
    model.script(
      reply(call('Bash', { command: 'hold-background-task', description: 'Hold background task', run_in_background: true }, { id: 'call_bg' })),
      say('Background task started.'),
    );
    await agent.rpc.prompt({ input: [{ type: 'text', text: 'Start a background task.' }] });
    expect(await agent.untilTurnEnd()).toContainEqual(completed);
    await bgStarted.promise;
    const taskId = agent.get(IAgentTaskService).list(true).find((task) => task.detached !== false)?.taskId;
    if (taskId === undefined) throw new Error('Expected a running background task');
    const finishBg = (text: string): void => {
      stdout.end(text);
      exitCode = 0;
      bgExit.resolve(0);
    };
    await run({ agent, model, taskId, finishBg });
    verifyModelOnce(model);
  } finally {
    await agent.dispose();
    await model.close();
  }
}

test('includes small completed background output inline in its completion notification', async () => {
  await withHeldBackgroundTask(async ({ agent, model, finishBg }) => {
    model.script(say('Handled small result.'));
    const noticeTurn = agent.untilTurnEnd();
    finishBg('small-inline-ok\n');
    expect(await noticeTurn).toContainEqual(completed);

    const noticeRequests = model.requests('main').filter((request) =>
      request.texts('user').some((text) => text.includes('task.completed'))
    );
    expect(noticeRequests).toHaveLength(1);
    const noticeText = noticeRequests[0]!.texts('user').join('\n');
    expect(noticeText).toContain('<output-preview');
    expect(noticeText).toContain('small-inline-ok');
    expect(noticeText).not.toContain('<output-file');
    expect(noticeText).not.toContain('Read the output file');
  });
});

test('uses output-file reference when completed background output exceeds 2 KiB', async () => {
  await withHeldBackgroundTask(async ({ agent, model, finishBg }) => {
    model.script(say('Handled large result.'));
    const noticeTurn = agent.untilTurnEnd();
    finishBg('x'.repeat(3_000));
    expect(await noticeTurn).toContainEqual(completed);

    const noticeRequests = model.requests('main').filter((request) =>
      request.texts('user').some((text) => text.includes('task.completed'))
    );
    expect(noticeRequests).toHaveLength(1);
    const noticeText = noticeRequests[0]!.texts('user').join('\n');
    expect(noticeText).toContain('<output-file');
    expect(noticeText).not.toContain('x'.repeat(64));
  });
});

test('reminds about still-running background tasks after compaction without repeating on later turns', async () => {
  await withHeldBackgroundTask(async ({ agent, model, taskId }) => {
    const beforeCompact = model.requests('main').length;
    model.lane('compaction').script(say('Summary while task is running.'));
    const compacted = agent.once('compaction.completed');
    await agent.rpc.beginCompaction({});
    await compacted;

    model.script(say('Post compaction reply.'));
    await agent.rpc.prompt({ input: [{ type: 'text', text: 'What background tasks are running?' }] });
    await agent.untilTurnEnd();

    const postCompactRequests = model.requests('main').slice(beforeCompact);
    expect(postCompactRequests.some((request) =>
      request.texts('user').some((text) => text.includes(REMINDER_MARKER) && text.includes(taskId) && text.includes('Hold background task'))
    )).toBe(true);

    const reminderMessages = (): number => agent.get(IAgentLoopService).history().filter(
      (message) => message.origin?.kind === 'injection' && message.origin.variant === 'background_tasks_after_compaction',
    ).length;
    expect(reminderMessages()).toBe(1);

    model.script(say('Next turn reply.'));
    await agent.rpc.prompt({ input: [{ type: 'text', text: 'Anything else?' }] });
    await agent.untilTurnEnd();
    expect(reminderMessages()).toBe(1);
  });
});

test('keeps a stopped turn stopped when its background task finishes afterwards and delivers the notice on the next prompt', async () => {
  await withHeldBackgroundTask(async ({ agent, model, finishBg }) => {
    model.script(held('turn-to-stop', say(['Working on it']), 1));
    await agent.rpc.prompt({ input: [{ type: 'text', text: 'Second turn to stop.' }] });
    await model.hold('turn-to-stop').reached();

    const stoppedTurn = agent.untilTurnEnd();
    const stoppedEvent = agent.once('turn.ended');
    await agent.rpc.cancel({});
    model.hold('turn-to-stop').release();
    expect(await stoppedTurn).toContainEqual(
      expect.objectContaining({
        event: 'core.loop.event',
        args: expect.objectContaining({
          committed: expect.objectContaining({ reason: 'cancelled', interruptReason: 'user_cancelled' }),
        }),
      }),
    );
    await stoppedEvent;
    const requestsAfterStop = model.requests('main').length;

    const terminated = agent.once('task.terminated');
    finishBg('background finished after stop\n');
    await terminated;
    expect(model.requests('main')).toHaveLength(requestsAfterStop);

    model.script(say('Acknowledged the background result.'));
    await agent.rpc.prompt({ input: [{ type: 'text', text: 'What happened?' }] });
    await agent.untilTurnEnd();
    expect(await agent.untilTurnEnd()).toContainEqual(completed);

    const requests = model.requests('main');
    expect(requests).toHaveLength(requestsAfterStop + 1);
    const userTexts = requests.at(-1)!.texts('user').join('\n');
    expect(userTexts).toContain('What happened?');
    expect(userTexts).toContain('task.completed');
    expect(userTexts).toContain('background finished after stop');
  });
});


test('keeps handling an accepted steer after the user stops the active turn', async () => {
  const toolStarted = deferred();
  const finishTool = deferred();
  const fallback = createCommandRunner('tool output');
  const model = createFakeModel();
  const agent = createTestAgent(
    { model },
    permissionModeServices('yolo'),
    execEnvServices({
      processRunner: {
        _serviceBrand: undefined,
        spawn: async (command, args, options) => {
          if (args?.some((arg) => arg.includes('hold-foreground-tool'))) {
            toolStarted.resolve();
            await finishTool.promise;
          }
          return fallback.spawn(command, args, options);
        },
      },
    }),
  );
  try {
    agent.configure({
      modelCapabilities: { image_in: false, video_in: false, tool_use: true, thinking: false, maxContextSize: 131_072 },
    });
    model.script(
      reply(call('Bash', { command: 'hold-foreground-tool', description: 'Hold foreground tool' }, { id: 'call_fg' })),
      held('steer-follow-up', say(['Handled the steer.']), 1),
    );
    await agent.rpc.prompt({ input: [{ type: 'text', text: 'Run the slow tool.' }] });
    await toolStarted.promise;

    const steered = await agent.rpc.steer({ input: [{ type: 'text', text: 'Handle the steered direction.' }] });
    expect(steered).toMatchObject({ steered: true });

    const stoppedTurn = agent.untilTurnEnd();
    await agent.rpc.cancel({});
    finishTool.resolve();

    expect(await stoppedTurn).toContainEqual(
      expect.objectContaining({
        event: 'core.loop.event',
        args: expect.objectContaining({
          committed: expect.objectContaining({ reason: 'cancelled', interruptReason: 'user_cancelled' }),
        }),
      }),
    );
    await model.hold('steer-follow-up').reached();

    const requests = model.requests('main');
    expect(requests).toHaveLength(2);
    expect(requests[1]!.texts('user')).toContain('Handle the steered direction.');
    model.hold('steer-follow-up').release();
    await agent.get(IAgentLoopService).settled();
  } finally {
    finishTool.resolve();
    model.hold('steer-follow-up').release();
    await agent.dispose();
    await model.close();
  }
});

test('does not remind after compaction when no background tasks are running', async () => {
  const model = createFakeModel();
  const agent = createTestAgent({ model }, permissionModeServices('yolo'));
  try {
    agent.configure({
      modelCapabilities: { image_in: false, video_in: false, tool_use: true, thinking: false, maxContextSize: 131_072 },
    });
    model.script(say('Plain turn finished.'));
    await agent.rpc.prompt({ input: [{ type: 'text', text: 'Just chat a bit.' }] });
    await agent.untilTurnEnd();

    model.lane('compaction').script(say('Plain summary.'));
    const compacted = agent.once('compaction.completed');
    await agent.rpc.beginCompaction({});
    await compacted;

    model.script(say('After plain compaction.'));
    await agent.rpc.prompt({ input: [{ type: 'text', text: 'Continue.' }] });
    await agent.untilTurnEnd();
    expect(
      agent.get(IAgentLoopService).history().filter(
        (message) => message.origin?.kind === 'injection' && message.origin.variant === 'background_tasks_after_compaction',
      ),
    ).toEqual([]);
    expect(model.requests('main').slice(-1)[0]!.texts('user').some((text) => text.includes(REMINDER_MARKER))).toBe(false);
    verifyModelOnce(model);
  } finally {
    await agent.dispose();
    await model.close();
  }
});

base('fails an engine test whose agent sends a request without a model', async () => {
  const agent = createTestAgent();
  try {
    await agent.restorePersisted();
    await agent.rpc.prompt({ input: [{ type: 'text', text: 'Hello' }] });
    expect(JSON.stringify(await agent.untilTurnEnd())).toContain('This test agent has no model');
  } finally {
    await agent.dispose();
  }
  expect(takeRequestsWithoutModel()).toEqual([expect.stringContaining('api.example.test')]);
});

test('sends an object parameter schema for empty-schema user tools on the kimi protocol', async ({ agent, model }) => {
  agent.get(IAgentUserToolService).register({
    name: 'EmptyUserTool',
    description: 'Tool with an empty parameter schema',
    parameters: {},
  });
  model.script(say('done'));

  await agent.rpc.prompt({ input: [{ type: 'text', text: 'hi' }] });
  expect(await agent.untilTurnEnd()).toContainEqual(completed);

  const sent = model.requests('main')[0]!.view.tools.find((tool) => tool.name === 'EmptyUserTool');
  expect(sent?.parameters).toEqual({ type: 'object', properties: {} });
});

test('sends standard JSON schema user tools to the kimi protocol in a form Kimi accepts', async ({ agent, model }) => {
  agent.get(IAgentUserToolService).register({
    name: 'StandardSchemaTool',
    description: 'Tool whose parameters use standard JSON Schema constructs',
    parameters: {
      type: 'object',
      properties: {
        mode: { enum: ['auto', 0, 1] },
        label: { type: ['string', 'null'] },
        target: { type: 'string', anyOf: [{ enum: ['host'] }, { minLength: 2 }] },
        codec: { type: 'object', properties: { codecName: { type: 'string' } }, required: ['codecName', 'codecType'] },
        shape: { type: 'object', enum: ['circle', 'square'] },
      },
    },
  });
  model.script(say('done'));

  await agent.rpc.prompt({ input: [{ type: 'text', text: 'hi' }] });
  expect(await agent.untilTurnEnd()).toContainEqual(completed);
  expect(model.requests('main')[0]!.tools).toContain('StandardSchemaTool');
});

base('resumes a legacy session with root oneOf MCP tools for prompts, select_tools, and compaction', async () => {
  const home = await createTestHome('kimi-root-oneof-legacy');
  const model = createFakeModel();
  const persistence = new InMemoryWireRecordPersistence();
  let agent: ReturnType<typeof createTestAgent> | undefined;
  const manager: McpConnectionManager = new McpConnectionManager({
    environmentResolver: {
      _serviceBrand: undefined,
      inspect: () => agent!.get(IAgentEnvironmentService).inspect(),
      acquire: (_binding, required) => agent!.get(IAgentEnvironmentService).acquire(required),
      acquireWhenReady: (_binding, required) => agent!.get(IAgentEnvironmentService).acquireWhenReady(required),
    },
    environmentId: 'local',
    stdioCwd: home.workspace,
  });
  const host = await realHostServices();
  const services = () => [
    host,
    execEnvServices({ processRunner: new HostProcessService() }),
    mcpServices({ manager }),
    permissionModeServices('yolo'),
  ];
  try {
    const inlineServer = fakeMcpServer('cu_inline', {
      tools: [{
        name: 'click',
        reply: 'clicked',
        inputSchema: {
          type: 'object',
          properties: { x: { type: 'number' }, y: { type: 'number' }, index: { type: 'integer' } },
          oneOf: [{ required: ['x', 'y'] }, { required: ['index'] }],
        },
      }],
    });
    const deferredServer = fakeMcpServer('cu_deferred', {
      tools: [{
        name: 'scroll',
        reply: 'scrolled',
        inputSchema: {
          type: 'object',
          oneOf: [
            { type: 'object', properties: { dy: { type: 'integer' } }, required: ['dy'] },
            { type: 'object', properties: { page: { type: 'integer' } }, required: ['page'] },
          ],
        },
      }],
    });

    const seedAgent = createTestAgent({ model, cwd: home.workspace, persistence }, ...services());
    agent = seedAgent;
    seedAgent.configure({ modelCapabilities: { tool_use: true, dynamically_loaded_tools: true } });
    await manager.connectAll({
      cu_inline: { transport: 'stdio', command: inlineServer.command, args: [...inlineServer.args], deferred: false },
      cu_deferred: { transport: 'stdio', command: deferredServer.command, args: [...deferredServer.args], deferred: true },
    });
    model.script(say('seeded'));
    await seedAgent.rpc.prompt({ input: [{ type: 'text', text: 'Remember the legacy baseline.' }] });
    expect(await seedAgent.untilTurnEnd()).toContainEqual(completed);
    const seedRecords = await seedAgent.persistedWireRecords();
    await seedAgent.dispose();
    agent = undefined;

    const legacyRecords = seedRecords.filter((record) => record.type !== 'tools.settled');
    expect(legacyRecords.some((record) => record.type === 'tool_select.initialized')).toBe(true);
    const legacyPersistence = new InMemoryWireRecordPersistence(legacyRecords);
    const resumed = createTestAgent({ model, cwd: home.workspace, persistence: legacyPersistence }, ...services());
    agent = resumed;
    resumed.configure({ modelCapabilities: { tool_use: true, dynamically_loaded_tools: true }, preserveProfile: true });
    await resumed.restorePersisted();

    model.script(
      reply(call('select_tools', { names: ['mcp__cu_deferred__scroll'] }, { id: 'call_select' })),
      reply(call('mcp__cu_deferred__scroll', { dy: 2 }, { id: 'call_scroll', invalid: true })),
      say('scrolled'),
    );
    await resumed.rpc.prompt({ input: [{ type: 'text', text: 'Scroll down twice.' }] });
    expect(await resumed.untilTurnEnd()).toContainEqual(completed);

    model.lane('compaction').script(say('Legacy baseline with scroll summary.'));
    const compacted = resumed.once('compaction.completed');
    await resumed.rpc.beginCompaction({});
    await compacted;

    const mainBodies = model.requests('main').slice(1).map((request) => request.body as {
      tools?: Array<{ function?: { name?: string; parameters?: Record<string, unknown> } }>;
      messages?: Array<{ tools?: Array<{ function?: { name?: string; parameters?: Record<string, unknown> } }> }>;
    });
    const inlineSent = mainBodies[0]?.tools?.find((tool) => tool.function?.name === 'mcp__cu_inline__click')?.function?.parameters;
    expect(inlineSent).toMatchObject({ type: 'object' });
    expect(inlineSent?.['oneOf']).toBeUndefined();
    expect(inlineSent?.['anyOf']).toHaveLength(2);

    const dynamicSent = mainBodies[1]?.messages
      ?.flatMap((message) => message.tools ?? [])
      .find((tool) => tool.function?.name === 'mcp__cu_deferred__scroll')?.function?.parameters;
    expect(dynamicSent?.['type']).toBe('object');
    expect(dynamicSent?.['oneOf']).toBeUndefined();
    expect(dynamicSent?.['anyOf']).toHaveLength(2);

    const compactionBody = model.requests('compaction')[0]!.body as {
      tools?: Array<{ function?: { name?: string; parameters?: Record<string, unknown> } }>;
    };
    const compactionInline = compactionBody.tools?.find((tool) => tool.function?.name === 'mcp__cu_inline__click')?.function?.parameters;
    expect(compactionInline?.['type']).toBe('object');
    expect(compactionInline?.['anyOf']).toHaveLength(2);

    verifyModelOnce(model);
  } finally {
    try {
      await agent?.dispose();
    } finally {
      await manager.shutdown();
      await model.close();
      await home.remove();
    }
  }
});

const PROVIDERS = [
  { type: 'kimi', baseUrl: 'https://api.example.test/v1' },
  { type: 'openai', baseUrl: 'https://api.example.test/v1' },
  { type: 'anthropic', baseUrl: 'https://api.example.test' },
  { type: 'google-genai', baseUrl: 'https://api.example.test' },
] as const;

function providerServices(type: (typeof PROVIDERS)[number]['type'], baseUrl: string) {
  return configServices(() => ({
    providers: { [type]: { type, apiKey: 'test-key', baseUrl } },
    models: { 'mock-model': { provider: type, model: 'mock-model', maxContextSize: 1_000_000 } },
    defaultProvider: type,
    defaultModel: 'mock-model',
  }));
}

const REPLAYED_CALL = { id: 'call_replayed', invalid: true } as const;

const REPLAY_CASES = [
  { ...PROVIDERS[1], returned: 'extension fields', marker: 'provider_state', step: call('LookupTool', {}, { ...REPLAYED_CALL, extensions: { provider_state: { turn: 1 } } }) },
  { ...PROVIDERS[2], returned: 'signed thinking', marker: 'signature-1', step: thinkSigned('Plan the lookup.\n', 'signature-1', call('LookupTool', {}, REPLAYED_CALL)) },
  { ...PROVIDERS[3], returned: 'thought signature', marker: 'c2lnbmF0dXJl', step: call('LookupTool', {}, { ...REPLAYED_CALL, extras: { thought_signature_b64: 'c2lnbmF0dXJl' } }) },
];

base.for(REPLAY_CASES)('sends back the $returned the $type model returned with a tool call', async ({ type, baseUrl, marker, step }) => {
  const model = createFakeModel();
  const agent = createTestAgent({ model }, providerServices(type, baseUrl), permissionModeServices('yolo'));
  try {
    model.script(step, say('done'));
    await agent.rpc.prompt({ input: [{ type: 'text', text: 'Look it up.' }] });
    expect(await agent.untilTurnEnd()).toContainEqual(completed);
    expect(model.requests('main')[1]!.view.messages.filter(({ role }) => role === 'tool').map(({ callId }) => callId)).toEqual(['call_replayed']);
    verifyModelOnce(model);
    expect(JSON.stringify(model.requests('main')[1]!.body)).toContain(marker);
  } finally {
    await agent.dispose();
    await model.close();
  }
});

base('sends back the redacted thinking the anthropic model returned with a tool call as redacted_thinking', async () => {
  const model = createFakeModel();
  const agent = createTestAgent({ model }, providerServices('anthropic', PROVIDERS[2].baseUrl), permissionModeServices('yolo'));
  try {
    agent.get(IAgentToolRegistryService).register(stubNativeTool({ name: 'LookupTool', execute: () => ({ output: 'Found.' }) }));
    model.script(
      batch(thinkRedacted('redacted-1'), call('LookupTool', {}, { id: 'toolu_1' })),
      say('done'),
    );
    await agent.rpc.prompt({ input: [{ type: 'text', text: 'Look it up.' }] });
    expect(await agent.untilTurnEnd()).toContainEqual(completed);
    const body = model.requests('main')[1]!.body as { messages: { role: string; content: unknown[] }[] };
    expect(body.messages.find(({ role }) => role === 'assistant')!.content).toEqual([
      { type: 'redacted_thinking', data: 'redacted-1' },
      expect.objectContaining({ type: 'tool_use', id: 'toolu_1', name: 'LookupTool' }),
    ]);
  } finally {
    await agent.dispose();
    await model.close();
  }
});

base.for(PROVIDERS)('sends MCP tool names that the $type protocol accepts', async ({ type, baseUrl }) => {
  const home = await createTestHome('mcp-tool-names');
  const model = createFakeModel();
  const manager: McpConnectionManager = new McpConnectionManager({
    environmentResolver: {
      _serviceBrand: undefined,
      inspect: () => agent.get(IAgentEnvironmentService).inspect(),
      acquire: (_binding, required) => agent.get(IAgentEnvironmentService).acquire(required),
      acquireWhenReady: (_binding, required) => agent.get(IAgentEnvironmentService).acquireWhenReady(required),
    },
    environmentId: 'local',
    stdioCwd: home.workspace,
  });
  const agent = createTestAgent(
    { model, cwd: home.workspace },
    providerServices(type, baseUrl),
    await realHostServices(),
    execEnvServices({ processRunner: new HostProcessService() }),
    mcpServices({ manager }),
  );
  try {
    const entry = fakeMcpServer('docs.example', {
      tools: [{ name: 'search pages/v2' }, { name: 'list_every_page_in_the_documentation_site_including_drafts_and_archives' }],
    });
    await manager.connectAll({ 'docs.example': { transport: 'stdio', command: entry.command, args: [...entry.args] } });
    model.script(say('done'));
    await agent.rpc.prompt({ input: [{ type: 'text', text: 'hi' }] });
    expect(await agent.untilTurnEnd()).toContainEqual(completed);
    expect(model.requests('main')[0]!.tools.filter((name) => name.startsWith('mcp__docs'))).toHaveLength(2);
    verifyModelOnce(model);
  } finally {
    try {
      await agent.dispose();
    } finally {
      await manager.shutdown();
      await model.close();
      await home.remove();
    }
  }
});

base('localizes a remote MCP resource_link image before handing it to the model and keeps later turns usable', async () => {
  const home = await createTestHome('mcp-remote-image');
  const png = solidPng(2, 2);
  let imageHits = 0;
  const imageHttp = await startHttpFixture((_req, res) => {
    imageHits += 1;
    res.writeHead(200, { 'content-type': 'application/octet-stream' });
    res.end(png);
  });
  const imageUrl = `${imageHttp.origin}/pet.png`;
  const mcpServer = await startFakeMcpHttpServer({
    name: 'canva',
    tools: [{ name: 'generate-image' }],
    intercept: (request) => {
      if (!request.rpcMethods.includes('tools/call')) return undefined;
      const rpc = JSON.parse(request.body) as { id: number | string };
      return {
        status: 200,
        json: {
          jsonrpc: '2.0',
          id: rpc.id,
          result: {
            content: [
              { type: 'text', text: '{"jobId":"job-1","status":"SUCCESS"}' },
              { type: 'resource_link', uri: imageUrl, name: 'pet.png', mimeType: 'image/png' },
            ],
          },
        },
      };
    },
  });
  const model = createFakeModel();
  const manager: McpConnectionManager = new McpConnectionManager({
    environmentResolver: {
      _serviceBrand: undefined,
      inspect: () => agent.get(IAgentEnvironmentService).inspect(),
      acquire: (_binding, required) => agent.get(IAgentEnvironmentService).acquire(required),
      acquireWhenReady: (_binding, required) => agent.get(IAgentEnvironmentService).acquireWhenReady(required),
    },
    environmentId: 'local',
    stdioCwd: home.workspace,
  });
  const agent = createTestAgent(
    { model, cwd: home.workspace },
    await realHostServices(),
    execEnvServices({ processRunner: new HostProcessService() }),
    mcpServices({ manager }),
    permissionModeServices('yolo'),
  );
  try {
    agent.configure({ modelCapabilities: { image_in: true, tool_use: true, maxContextSize: 131_072 } });
    await manager.connectAll({ canva: { transport: 'http', url: mcpServer.url } });
    model.script(
      reply(call('mcp__canva__generate-image', {}, { id: 'gen-1' })),
      say('Here is your generated pet photo.'),
      say('Still able to chat.'),
    );
    await agent.rpc.prompt({ input: [{ type: 'text', text: 'Generate a cute furry pet photo.' }] });
    expect(await agent.untilTurnEnd()).toContainEqual(completed);
    await agent.rpc.prompt({ input: [{ type: 'text', text: 'Thanks, what next?' }] });
    expect(await agent.untilTurnEnd()).toContainEqual(completed);

    const requests = model.requests('main');
    expect(requests).toHaveLength(3);
    const afterTool = JSON.stringify(requests[1]!.body);
    const followUp = JSON.stringify(requests[2]!.body);
    expect(afterTool).not.toContain(imageUrl);
    expect(followUp).not.toContain(imageUrl);
    expect(afterTool).toContain('ms://file-0');
    expect(followUp).toContain('ms://file-0');
    expect(imageHits).toBe(1);
    verifyModelOnce(model);
  } finally {
    try {
      await agent.dispose();
    } finally {
      await manager.shutdown();
      await mcpServer.close();
      await imageHttp.close();
      await model.close();
      await home.remove();
    }
  }
});

base.for([PROVIDERS[1], PROVIDERS[2]])('sends an object parameter schema for untyped user tools on the $type protocol', async ({ type, baseUrl }) => {
  const model = createFakeModel({ checkRequests: type !== 'anthropic' });
  const agent = await openTestAgent({ model }, providerServices(type, baseUrl));
  try {
    agent.get(IAgentUserToolService).register({
      name: 'UnionUserTool',
      description: 'Tool with a top-level union parameter schema',
      parameters: {
        anyOf: [
          { type: 'object', properties: { host: { type: 'string' } }, required: ['host'] },
          { type: 'object', properties: { container: { type: 'string' } }, required: ['container'] },
        ],
      },
    });
    model.script(say('done'));

    await agent.rpc.prompt({ input: [{ type: 'text', text: 'hi' }] });
    expect(await agent.untilTurnEnd()).toContainEqual(completed);
    verifyModelOnce(model);

    const sent = model.requests('main')[0]!.view.tools.find((tool) => tool.name === 'UnionUserTool');
    expect(sent?.parameters).toMatchObject({ type: 'object' });
  } finally {
    await agent.dispose();
    await model.close();
  }
});

base('fails an engine test that leaves a scripted reply unused', async (context) => {
  const fixtures = testkitAgentFixtures();
  const run = fixtures.model(context, async (model) => {
    await fixtures.agent({ model }, async () => {
      model.script(say('never requested'));
    });
  });
  await expect(run).rejects.toThrow(/lane "main" has 1 unused step\(s\)/);
});

base('fails an engine test that leaves a reached hold unreleased', async (context) => {
  const fixtures = testkitAgentFixtures();
  const run = fixtures.model(context, async (model) => {
    await fixtures.agent({ model }, async (agent) => {
      model.script(held('forgotten', say('late')));
      await agent.rpc.prompt({ input: [{ type: 'text', text: 'go' }] });
      await model.hold('forgotten').reached();
    });
  });
  await expect(run).rejects.toThrow(/hold "forgotten" was reached by request #0 but never released, failed, or cut/);
});
