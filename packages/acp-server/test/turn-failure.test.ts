import { writeFile } from 'node:fs/promises';
import { join } from 'node:path';

import type { ClientCapabilities, SessionNotification } from '@agentclientprotocol/sdk';
import { getLiveSessionById, IAgentGoalService, IAgentLifecycleService, IAgentLoopService, MAX_IMAGE_EDGE_PX, type IEventBus } from '@moonshot-ai/agent-core-v2';
import type { PromptOrigin } from '@moonshot-ai/agent-core-v2/agent/contextMemory/types';
import type { Klient, SessionHandle } from '@moonshot-ai/klient';
import { mergeKimiConfig, writeKimiConfig, type KimiConfig } from '@moonshot-ai/testkit/fixtures';
import { agent, call, fakeModelConfig, finishWith, held, httpError, read, say } from '@moonshot-ai/testkit/model';
import {
  homeFixtures,
  modelFixtures,
  useNetworkGuard,
  type HomeFixtures,
  type ModelFixtures,
} from '@moonshot-ai/testkit/vitest';
import { describe, expect, test as base, vi } from 'vitest';

import type { AcpClient } from '../src/acp-client';
import type { AcpTerminalCreatedEvent, IAcpConnection } from '../src/acp-fs';
import { retryingToSessionUpdate } from '../src/events-map';
import { AcpInteractionBridge } from '../src/interaction-bridge';
import { LiveToolOutput } from '../src/live-output';
import { AcpServer } from '../src/server';
import { AcpSession } from '../src/session';
import { createTestClient, type TestClient } from './_helpers/acpClient';
import { solidPngBase64 } from './_helpers/png';

useNetworkGuard();
type Fixtures = HomeFixtures & ModelFixtures;
const test = base.extend<Fixtures>({ ...homeFixtures(), ...modelFixtures() });

async function inAcpSession(
  fixtures: Fixtures,
  config: KimiConfig,
  run: (client: TestClient, sessionId: string) => Promise<void>,
  clientCapabilities: ClientCapabilities = {},
): Promise<void> {
  await fixtures.model.listen();
  await writeKimiConfig(fixtures.testHome.dataDir, mergeKimiConfig(fakeModelConfig(fixtures.model), config));
  const client = await createTestClient({ homeDir: fixtures.testHome.dataDir });
  try {
    await client.send('initialize', { protocolVersion: 1, clientCapabilities });
    const { sessionId } = (await client.send('session/new', {
      cwd: fixtures.testHome.workspace,
      mcpServers: [],
    })) as { sessionId: string };
    await run(client, sessionId);
  } finally {
    await client.close();
  }
}

function promptAnswer(client: TestClient, sessionId: string, text: string): Promise<unknown> {
  return client.send('session/prompt', { sessionId, prompt: [{ type: 'text', text }] }).then(
    (result) => ({ result }),
    (error: unknown) => ({ error: JSON.parse((error as Error).message) as unknown }),
  );
}

function agentText(client: TestClient, sessionId: string): string {
  return client
    .sessionUpdates()
    .map(
      (message) =>
        message.params as {
          sessionId: string;
          update: { sessionUpdate: string; content?: { text?: string } };
        },
    )
    .filter(
      (message) =>
        message.sessionId === sessionId && message.update.sessionUpdate === 'agent_message_chunk',
    )
    .map((message) => message.update.content?.text ?? '')
    .join('');
}

function updatesOf(
  client: TestClient,
  sessionId: string,
  kind: string,
): Array<{ sessionUpdate: string; description?: string }> {
  return client
    .sessionUpdates()
    .map(
      (message) =>
        message.params as {
          sessionId: string;
          update: { sessionUpdate: string; description?: string };
        },
    )
    .filter((message) => message.sessionId === sessionId && message.update.sessionUpdate === kind)
    .map((message) => message.update);
}

function goalStatus(client: TestClient, sessionId: string): string | undefined {
  const session = getLiveSessionById(client.server.core.accessor, sessionId);
  const handle = session?.accessor.get(IAgentLifecycleService).handleOf('main');
  return handle?.accessor.get(IAgentGoalService).getGoal().goal?.status;
}

async function startCronTurn(client: TestClient, sessionId: string, jobId: string, text: string): Promise<void> {
  const session = getLiveSessionById(client.server.core.accessor, sessionId);
  const handle = session?.accessor.get(IAgentLifecycleService).handleOf('main');
  const loop = handle?.accessor.get(IAgentLoopService);
  await loop?.ready();
  loop?.notify({
    message: {
      role: 'user',
      content: [{ type: 'text', text }],
      origin: {
        kind: 'cron_job',
        jobId,
        cron: '* * * * *',
        recurring: false,
        coalescedCount: 1,
        stale: false,
      },
    },
  });
}

describe('how session/prompt answers a turn that ended', () => {
  test('answers with the error when a model request fails, and takes the next prompt', { timeout: 30_000 }, async ({ model, testHome }) => {
    model.script(
      httpError(400, { message: 'The model service rejected the request.' }),
      say('Recovered.'),
    );
    await inAcpSession({ model, testHome }, {}, async (client, sessionId) => {
      expect(await promptAnswer(client, sessionId, 'Trigger a failure.')).toMatchObject({
        error: {
          code: -32603,
          message: expect.stringContaining('The model service rejected the request.'),
          data: { code: 'provider.api_error' },
        },
      });
      expect(await promptAnswer(client, sessionId, 'Try again.')).toMatchObject({
        result: { stopReason: 'end_turn' },
      });
      expect(agentText(client, sessionId)).toBe('Recovered.');
    });
    expect(model.requests('main').map((request) => request.state)).toEqual([
      'failed',
      'finished',
    ]);
  });

  test('answers with the error when a turn runs out of steps', { timeout: 30_000 }, async ({ model, testHome }) => {
    const notes = join(testHome.workspace, 'notes.txt');
    await writeFile(notes, 'Step one.\n');
    model.script(read(notes));
    await inAcpSession({ model, testHome }, { loopControl: { max_steps_per_turn: 1 } }, async (client, sessionId) => {
      expect(await promptAnswer(client, sessionId, 'Keep going.')).toMatchObject({
        error: {
          code: -32603,
          message: expect.stringContaining('max_steps_per_turn'),
          data: { code: 'loop.max_steps_exceeded' },
        },
      });
    });
    expect(model.requests('main')).toHaveLength(1);
  });

  test('answers with auth_required when the model service rejects the credentials', { timeout: 30_000 }, async ({ model, testHome }) => {
    model.script(httpError(401, { message: 'The credentials were rejected.' }));
    await inAcpSession({ model, testHome }, {}, async (client, sessionId) => {
      expect(await promptAnswer(client, sessionId, 'Hello.')).toMatchObject({
        error: { code: -32000, message: expect.stringContaining('The credentials were rejected.') },
      });
    });
  });

  test('ends with refusal when the model service filters the response', { timeout: 30_000 }, async ({ model, testHome }) => {
    model.script(finishWith('filtered', say('Partial.')));
    await inAcpSession({ model, testHome }, {}, async (client, sessionId) => {
      expect(await promptAnswer(client, sessionId, 'Hello.')).toMatchObject({
        result: { stopReason: 'refusal' },
      });
    });
  });
});

test('streams a background task notification between editor prompts', { timeout: 30_000 }, async ({ model, testHome }) => {
  const started = 'Started the count in the background.';
  const finished = 'The background count is done: 42 files.';
  const next = 'Here is the next answer.';
  const notes = join(testHome.workspace, 'notes.txt');
  await writeFile(notes, 'Example notes.\n');
  model.script(
    agent({ prompt: 'Count the files.', description: 'Count files', run_in_background: true }),
    say(started),
    held('report', read(notes, { id: 'notification_read' })),
    say(finished),
    say(next),
  );
  model.lane('subagent').script(held('counting', say('42 files')));

  await inAcpSession({ model, testHome }, {}, async (client, sessionId) => {
    const updates = () => client.sessionUpdates()
      .map(({ params }) => params as SessionNotification)
      .filter((params) => params.sessionId === sessionId)
      .map(({ update }) => update);

    expect(await promptAnswer(client, sessionId, 'Count the files in the background.')).toEqual({
      result: { stopReason: 'end_turn' },
    });
    await model.hold('counting').reached();
    expect(agentText(client, sessionId)).toBe(started);

    model.hold('counting').release();
    await model.hold('report').reached();
    model.hold('report').release();
    await expect.poll(() => agentText(client, sessionId)).toBe(started + finished);
    const readCallId = updates()
      .filter((update) => update.sessionUpdate === 'tool_call')
      .find((update) => update.toolCallId.endsWith(':notification_read'))?.toolCallId;
    expect(readCallId).toBeDefined();
    expect(updates()).toContainEqual(expect.objectContaining({
      sessionUpdate: 'tool_call_update',
      toolCallId: readCallId,
      status: 'completed',
    }));
    expect(model.requests('main')[2]?.texts('user').join('\n')).toContain('type="task.completed"');

    await expect.poll(() => updates().filter((update) => update.sessionUpdate === 'usage_update')).toHaveLength(2);
    expect(await promptAnswer(client, sessionId, 'What is next?')).toEqual({ result: { stopReason: 'end_turn' } });
    expect(agentText(client, sessionId)).toBe(started + finished + next);
  });
});

describe('engine-started turns between editor prompts', () => {
  test('cancels a background task notification turn and stops its in-flight model request', { timeout: 30_000 }, async ({ model, testHome }) => {
    model.script(
      agent({ prompt: 'Count the files.', description: 'Count files', run_in_background: true }),
      say('Counting in the background.'),
      held('report', say('The count is done.')),
      say('Next answer.'),
    );
    model.lane('subagent').script(held('counting', say('42 files')));

    await inAcpSession({ model, testHome }, {}, async (client, sessionId) => {
      expect(await promptAnswer(client, sessionId, 'Count the files.')).toEqual({
        result: { stopReason: 'end_turn' },
      });
      await model.hold('counting').reached();
      model.hold('counting').release();
      await model.hold('report').reached();

      client.notify('session/cancel', { sessionId });
      await expect.poll(() => model.requests('main')[2]?.state).toBe('aborted');
      expect(model.requests('main')).toHaveLength(3);

      expect(await promptAnswer(client, sessionId, 'What is next?')).toEqual({
        result: { stopReason: 'end_turn' },
      });
      expect(agentText(client, sessionId)).toBe('Counting in the background.Next answer.');
      expect(model.requests('main')).toHaveLength(4);
    });
  });

  test('preempts a background task notification turn when the editor sends a prompt', { timeout: 30_000 }, async ({ model, testHome }) => {
    const question = 'Answer this before the report finishes.';
    model.script(
      agent({ prompt: 'Count the files.', description: 'Count files', run_in_background: true }),
      say('Counting in the background.'),
      held('report', say('The count is done.')),
      say('Direct answer.'),
    );
    model.lane('subagent').script(held('counting', say('42 files')));

    await inAcpSession({ model, testHome }, {}, async (client, sessionId) => {
      expect(await promptAnswer(client, sessionId, 'Count the files.')).toEqual({
        result: { stopReason: 'end_turn' },
      });
      await model.hold('counting').reached();
      model.hold('counting').release();
      await model.hold('report').reached();

      expect(await promptAnswer(client, sessionId, question)).toEqual({
        result: { stopReason: 'end_turn' },
      });
      expect(model.requests('main')[2]?.state).toBe('aborted');
      expect(model.requests('main')[3]?.texts('user').join('\n')).toContain(question);
      expect(agentText(client, sessionId)).toBe('Counting in the background.Direct answer.');
      expect(model.requests('main')).toHaveLength(4);
    });
  });

  test('cancels a goal continuation turn and pauses the goal', { timeout: 30_000 }, async ({ model, testHome }) => {
    model.script(
      call('CreateGoal', { objective: 'Monitor the build until it passes.' }, { id: 'create_goal' }),
      say('Goal started.'),
      held('goal_poll', say('Checking the build again.')),
      say('Stopped polling.'),
    );

    await inAcpSession({ model, testHome }, { defaultPermissionMode: 'auto' }, async (client, sessionId) => {
      expect(await promptAnswer(client, sessionId, 'Monitor the build.')).toEqual({
        result: { stopReason: 'end_turn' },
      });
      await model.hold('goal_poll').reached();
      expect(goalStatus(client, sessionId)).toBe('active');

      client.notify('session/cancel', { sessionId });
      await expect.poll(() => model.requests('main')[2]?.state).toBe('aborted');
      await expect.poll(() => goalStatus(client, sessionId)).toBe('paused');
      expect(model.requests('main')).toHaveLength(3);

      expect(await promptAnswer(client, sessionId, 'Stop polling and report status.')).toEqual({
        result: { stopReason: 'end_turn' },
      });
      expect(agentText(client, sessionId)).toBe('Goal started.Stopped polling.');
      expect(goalStatus(client, sessionId)).toBe('paused');
      expect(model.requests('main')).toHaveLength(4);
    });
  });

  test('preempts a goal continuation turn when the editor sends a prompt', { timeout: 30_000 }, async ({ model, testHome }) => {
    const question = 'Pause the goal and answer me directly.';
    model.script(
      call('CreateGoal', { objective: 'Monitor the build until it passes.' }, { id: 'create_goal' }),
      say('Goal started.'),
      held('goal_poll', say('Checking the build again.')),
      say('Here is the direct answer.'),
    );

    await inAcpSession({ model, testHome }, { defaultPermissionMode: 'auto' }, async (client, sessionId) => {
      expect(await promptAnswer(client, sessionId, 'Monitor the build.')).toEqual({
        result: { stopReason: 'end_turn' },
      });
      await model.hold('goal_poll').reached();
      expect(goalStatus(client, sessionId)).toBe('active');

      expect(await promptAnswer(client, sessionId, question)).toEqual({
        result: { stopReason: 'end_turn' },
      });
      expect(model.requests('main')[2]?.state).toBe('aborted');
      expect(model.requests('main')[3]?.texts('user').join('\n')).toContain(question);
      expect(agentText(client, sessionId)).toBe('Goal started.Here is the direct answer.');
      expect(goalStatus(client, sessionId)).toBe('paused');
      expect(model.requests('main')).toHaveLength(4);
    });
  });

  test('preserves a goal continuation turn across session/resume and lets the resumed session cancel it', { timeout: 30_000 }, async ({ model, testHome }) => {
    model.script(
      call('CreateGoal', { objective: 'Monitor the build until it passes.' }, { id: 'create_goal' }),
      say('Goal started.'),
      held('goal_poll', say('Checking the build again.')),
      say('Stopped polling.'),
    );

    await inAcpSession({ model, testHome }, { defaultPermissionMode: 'auto' }, async (client, sessionId) => {
      expect(await promptAnswer(client, sessionId, 'Monitor the build.')).toEqual({
        result: { stopReason: 'end_turn' },
      });
      await model.hold('goal_poll').reached();
      expect(goalStatus(client, sessionId)).toBe('active');

      await client.send('session/resume', { sessionId, cwd: testHome.workspace, mcpServers: [] });
      expect(model.requests('main')[2]?.state).toBe('held');
      expect(goalStatus(client, sessionId)).toBe('active');

      client.notify('session/cancel', { sessionId });
      await expect.poll(() => model.requests('main')[2]?.state).toBe('aborted');
      await expect.poll(() => goalStatus(client, sessionId)).toBe('paused');
      expect(model.requests('main')).toHaveLength(3);

      expect(await promptAnswer(client, sessionId, 'Report status.')).toEqual({
        result: { stopReason: 'end_turn' },
      });
      expect(agentText(client, sessionId)).toBe('Goal started.Stopped polling.');
      expect(model.requests('main')).toHaveLength(4);
    });
  });

  test('carries tool-call argument deltas and live output across session/resume and session/load', { timeout: 30_000 }, async ({ model, testHome }) => {
    const command = "printf 'first\\n'; while [ ! -f .release ]; do sleep 0.05; done; printf 'second\\n'";
    const fullArgs = JSON.stringify({ command });
    model.script(
      agent({ prompt: 'Run the command.', description: 'Run command', run_in_background: true }),
      say('Running in the background.'),
      held('report_stream', call('Bash', { command }, { id: 'report_bash', argumentChunks: 3 }), 2),
      say('All output seen.'),
    );
    model.lane('subagent').script(held('subtask', say('subtask done')));

    await inAcpSession({ model, testHome }, { defaultPermissionMode: 'auto' }, async (client, sessionId) => {
      type ToolUpdate = {
        sessionUpdate: string;
        toolCallId?: string;
        status?: string;
        rawInput?: unknown;
        content?: Array<{ content?: { text?: string } }>;
      };
      let beforeLoad = 0;
      let afterLoad = 0;
      const liveToolUpdates = () => {
        const all = client.sessionUpdates().map(({ params }) => (params as SessionNotification).update as ToolUpdate);
        return [...all.slice(0, beforeLoad), ...all.slice(afterLoad)].filter((update) =>
          update.toolCallId?.endsWith(':report_bash'),
        );
      };
      const textsOf = () =>
        liveToolUpdates().map((update) => (update.content ?? []).map((part) => part.content?.text ?? '').join(''));
      const liveTextsOf = () =>
        liveToolUpdates()
          .filter((update) => update.status === undefined)
          .map((update) => (update.content ?? []).map((part) => part.content?.text ?? '').join(''));

      expect(await promptAnswer(client, sessionId, 'Run the command.')).toEqual({
        result: { stopReason: 'end_turn' },
      });
      await model.hold('subtask').reached();
      model.hold('subtask').release();
      await model.hold('report_stream').reached();
      await expect.poll(() => liveToolUpdates()).toHaveLength(2);
      expect(liveToolUpdates()[0]?.sessionUpdate).toBe('tool_call');
      expect(textsOf()[1]?.length).toBeGreaterThan(0);

      await client.send('session/resume', { sessionId, cwd: testHome.workspace, mcpServers: [] });
      model.hold('report_stream').release();

      await vi.waitFor(() => {
        expect(liveTextsOf()).toContain('first\n');
      });
      beforeLoad = client.sessionUpdates().length;
      await client.send('session/load', { sessionId, cwd: testHome.workspace, mcpServers: [] });
      afterLoad = client.sessionUpdates().length;
      const liveToolCallId = liveToolUpdates()[0]?.toolCallId;
      expect(liveToolCallId).toBeDefined();
      const replayedToolCallIds = client
        .sessionUpdates()
        .slice(beforeLoad, afterLoad)
        .map(({ params }) => (params as SessionNotification).update as ToolUpdate)
        .filter(
          (update) =>
            update.sessionUpdate === 'tool_call' && update.toolCallId?.endsWith(':report_bash'),
        )
        .map((update) => update.toolCallId);
      expect(replayedToolCallIds).toEqual([liveToolCallId]);
      await writeFile(join(testHome.workspace, '.release'), 'go');

      await expect.poll(() => liveTextsOf()).toContain('first\nsecond\n');
      await expect.poll(() => agentText(client, sessionId)).toContain('All output seen.');
      expect(liveToolUpdates().filter((update) => update.sessionUpdate === 'tool_call')).toHaveLength(1);
      expect(textsOf()).toContain(fullArgs);
      expect(liveToolUpdates().some((update) => update.status === 'in_progress' && update.rawInput !== undefined)).toBe(true);
      expect(liveToolUpdates().at(-1)?.status).toBe('completed');
      await expect.poll(() => updatesOf(client, sessionId, 'usage_update')).toHaveLength(2);
    });
  });

  test('keeps a goal continuation turn running when cancel aborts image prompt preparation', { timeout: 30_000 }, async ({ model, testHome }) => {
    model.script(
      call('CreateGoal', { objective: 'Monitor the build until it passes.' }, { id: 'create_goal' }),
      say('Goal started.'),
      held('goal_poll', say('Checking the build again.')),
    );

    await inAcpSession({ model, testHome }, { defaultPermissionMode: 'auto' }, async (client, sessionId) => {
      expect(await promptAnswer(client, sessionId, 'Monitor the build.')).toEqual({
        result: { stopReason: 'end_turn' },
      });
      await model.hold('goal_poll').reached();
      expect(goalStatus(client, sessionId)).toBe('active');

      const imagePrompt = client.send('session/prompt', {
        sessionId,
        prompt: [{ type: 'image', data: solidPngBase64(3600, 1800), mimeType: 'image/png' }],
      });
      client.notify('session/cancel', { sessionId });
      expect(await imagePrompt).toEqual({ stopReason: 'cancelled' });
      expect(model.requests('main')[2]?.state).toBe('held');
      expect(goalStatus(client, sessionId)).toBe('active');
      expect(model.requests('main')).toHaveLength(3);

      client.notify('session/cancel', { sessionId });
      await expect.poll(() => model.requests('main')[2]?.state).toBe('aborted');
      await expect.poll(() => goalStatus(client, sessionId)).toBe('paused');
    });
  });

  test('preserves a background task notification turn across session/load until it finishes', { timeout: 30_000 }, async ({ model, testHome }) => {
    model.script(
      agent({ prompt: 'Count the files.', description: 'Count files', run_in_background: true }),
      say('Counting in the background.'),
      held('report', say('The count is done.')),
    );
    model.lane('subagent').script(held('counting', say('42 files')));

    await inAcpSession({ model, testHome }, {}, async (client, sessionId) => {
      expect(await promptAnswer(client, sessionId, 'Count the files.')).toEqual({
        result: { stopReason: 'end_turn' },
      });
      await model.hold('counting').reached();
      model.hold('counting').release();
      await model.hold('report').reached();

      await client.send('session/load', { sessionId, cwd: testHome.workspace, mcpServers: [] });
      expect(model.requests('main')[2]?.state).toBe('held');

      model.hold('report').release();
      await expect.poll(() => model.requests('main')[2]?.state).toBe('finished');
      await expect.poll(() => updatesOf(client, sessionId, 'usage_update')).toHaveLength(2);
      expect(model.requests('main')).toHaveLength(3);
    });
  });

  test('does not prompt a second permission dialog when reattaching during a pending approval', { timeout: 30_000 }, async ({ model, testHome }) => {
    model.script(
      agent({ prompt: 'Check the deploy.', description: 'Check deploy', run_in_background: true }),
      say('Checking in the background.'),
      call('Bash', { command: 'printf approved > approval-reattach.txt' }, { id: 'report_bash_approval' }),
      say('Approval handled.'),
    );
    model.lane('subagent').script(held('subtask_approval', say('done')));

    await inAcpSession({ model, testHome }, {}, async (client, sessionId) => {
      const permissionRequests: unknown[] = [];
      let answerPermission!: (response: unknown) => void;
      client.onRequest('session/request_permission', (params) => {
        permissionRequests.push(params);
        return new Promise((resolve) => {
          answerPermission = resolve;
        });
      });

      expect(await promptAnswer(client, sessionId, 'Check the deploy.')).toEqual({
        result: { stopReason: 'end_turn' },
      });
      await model.hold('subtask_approval').reached();
      model.hold('subtask_approval').release();
      await expect.poll(() => permissionRequests).toHaveLength(1);

      await client.send('session/resume', { sessionId, cwd: testHome.workspace, mcpServers: [] });
      await client.send('session/load', { sessionId, cwd: testHome.workspace, mcpServers: [] });
      expect(permissionRequests).toHaveLength(1);

      answerPermission({ outcome: { outcome: 'selected', optionId: 'approve_once' } });
      await expect.poll(() => agentText(client, sessionId)).toContain('Approval handled.');
      expect(permissionRequests).toHaveLength(1);
    });
  });

  test('preempts an engine-started turn after session/resume when the editor sends a prompt', { timeout: 30_000 }, async ({ model, testHome }) => {
    const question = 'Answer this before the report finishes.';
    model.script(
      agent({ prompt: 'Count the files.', description: 'Count files', run_in_background: true }),
      say('Counting in the background.'),
      held('report', say('The count is done.')),
      say('Direct answer.'),
    );
    model.lane('subagent').script(held('counting', say('42 files')));

    await inAcpSession({ model, testHome }, {}, async (client, sessionId) => {
      expect(await promptAnswer(client, sessionId, 'Count the files.')).toEqual({
        result: { stopReason: 'end_turn' },
      });
      await model.hold('counting').reached();
      model.hold('counting').release();
      await model.hold('report').reached();

      await client.send('session/resume', { sessionId, cwd: testHome.workspace, mcpServers: [] });
      expect(model.requests('main')[2]?.state).toBe('held');

      expect(await promptAnswer(client, sessionId, question)).toEqual({
        result: { stopReason: 'end_turn' },
      });
      expect(model.requests('main')[2]?.state).toBe('aborted');
      expect(model.requests('main')[3]?.texts('user').join('\n')).toContain(question);
      expect(agentText(client, sessionId)).toBe('Counting in the background.Direct answer.');
      expect(model.requests('main')).toHaveLength(4);
    });
  });
});

test('streams the turn a blocking Stop hook continues between editor prompts', { timeout: 30_000 }, async ({ model, testHome }) => {
  const answer = 'The parser reads tokens.';
  const continued = 'I touched no files.';
  const reason = 'Also list the files you touched.';
  const decision = JSON.stringify({ hookSpecificOutput: { permissionDecision: 'deny', permissionDecisionReason: reason } });
  const stopHook = `node -e "console.log(JSON.stringify(${decision.replaceAll('"', "'")}))"`;
  model.script(say(answer), say(continued));

  await inAcpSession({ model, testHome }, { hooks: [{ event: 'Stop', command: stopHook }] }, async (client, sessionId) => {
    const usageUpdates = () => client.sessionUpdates()
      .map(({ params }) => params as SessionNotification)
      .filter((params) => params.sessionId === sessionId && params.update.sessionUpdate === 'usage_update');

    expect(await promptAnswer(client, sessionId, 'Describe the parser.')).toEqual({ result: { stopReason: 'end_turn' } });
    await expect.poll(() => usageUpdates()).toHaveLength(2);
    expect(agentText(client, sessionId)).toBe(answer + continued);
    expect(model.requests('main')).toHaveLength(2);
    expect(model.requests('main')[1]?.userTextsSinceReply.join('\n')).toContain(reason);
  });
});

describe('retry progress notifications', () => {
  test('sends live notices for each retry without adding assistant text', { timeout: 30_000 }, async ({ model, testHome }) => {
    const failure = httpError(429, {
      message: 'The example service is not ready yet.',
      retryAfterSeconds: 1,
    });
    model.script(failure, failure, say('Recovered.'));
    await inAcpSession(
      { model, testHome },
      {},
      async (client, sessionId) => {
        expect(await promptAnswer(client, sessionId, 'Trigger retries.')).toMatchObject({
          result: { stopReason: 'end_turn' },
        });
        const notices = updatesOf(client, sessionId, 'notice');
        expect(notices).toHaveLength(2);
        expect(notices[0]).toMatchObject({
          severity: 'warning',
          title: 'Model request failed; retrying (attempt 2)',
          description: expect.stringContaining('in 1s'),
        });
        expect(notices[0]?.description).toContain('429');
        expect(notices[0]?.description).toContain('The example service is not ready yet.');
        expect(notices[1]).toMatchObject({ title: 'Model request failed; retrying (attempt 3)' });
        expect(agentText(client, sessionId)).toBe('Recovered.');
      },
      { session: { notices: {} } },
    );
    expect(model.requests('main').map((request) => request.state)).toEqual([
      'failed',
      'failed',
      'finished',
    ]);
  });

  test('falls back to an assistant-visible message that stays out of model history', { timeout: 30_000 }, async ({ model, testHome }) => {
    model.script(
      httpError(429, { message: 'The example service is not ready yet.', retryAfterSeconds: 1 }),
      say('Recovered.'),
    );
    await inAcpSession({ model, testHome }, {}, async (client, sessionId) => {
      expect(await promptAnswer(client, sessionId, 'Trigger a retry.')).toMatchObject({
        result: { stopReason: 'end_turn' },
      });
      expect(updatesOf(client, sessionId, 'notice')).toHaveLength(0);
      const text = agentText(client, sessionId);
      expect(text).toContain('Model request failed; retrying (attempt 2)');
      expect(text).toContain('429');
      expect(text).toContain('The example service is not ready yet.');
      expect(text.endsWith('\n\nRecovered.')).toBe(true);
      expect(JSON.stringify(model.requests('main')[1]?.view.messages)).not.toContain(
        'Model request failed; retrying',
      );
    });
  });

  test('does not present an unbounded retry as exceeding a finite maximum', () => {
    const notification = retryingToSessionUpdate(
      'session-test',
      {
        failedAttempt: 10,
        nextAttempt: 11,
        maxAttempts: 10,
        delayMs: 0,
        errorName: 'rate_limit',
        errorMessage: 'Try again.',
        statusCode: 429,
      },
      true,
    );
    expect(notification).toMatchObject({
      update: {
        sessionUpdate: 'notice',
        title: 'Model request failed; retrying (attempt 11)',
        description: expect.stringContaining('immediately'),
      },
    });
  });
});

describe('a turn that fails after the editor asked to cancel it', () => {
  interface Launched {
    readonly turn_id: number;
  }

  interface PendingLaunch {
    resolve(launched: Launched): void;
    reject(error: unknown): void;
  }

  function cancellableSession(): {
    readonly session: AcpSession;
    readonly cancels: unknown[];
    readonly emitted: SessionNotification[];
    promptSent(): boolean;
    promptCalls(): number;
    startTaskNotification(turnId: number): void;
    launch(launched: Launched): void;
    rejectLaunch(error: unknown): void;
    turnId(): number | undefined;
    endTurn(turnId: number, reason: 'completed' | 'cancelled'): void;
    endTurnWithFailure(turnId: number): void;
  } {
    const cancels: unknown[] = [];
    const emitted: SessionNotification[] = [];
    const launches: PendingLaunch[] = [];
    const latestLaunch = (): PendingLaunch => {
      const pending = launches.at(-1);
      if (pending === undefined) throw new Error('the session has not launched a turn yet');
      return pending;
    };
    const session = Object.create(AcpSession.prototype) as AcpSession;
    const internals = session as unknown as {
      driver?: { turnId?: number };
      agentStartedTurnId?: number;
      onTurnEnded(event: unknown): void;
    };
    Object.assign(session as unknown as Record<string, unknown>, {
      sessionId: 'session-test',
      skills: [],
      hostCommands: [],
      session: { get: async () => ({ cwd: '/workspace' }) },
      pendingPromptAborts: new Set(),
      agentStartedToolCallIds: new Set(),
      seededToolCalls: new Map(),
      seededOutputOffsets: new Set(),
      agentStartedTurnWaiters: new Set(),
      terminalsAwaitingCall: [],
      conn: {
        sessionUpdate: async (update: SessionNotification) => {
          emitted.push(update);
        },
      },
      imageLimits: { maxEdgePx: () => MAX_IMAGE_EDGE_PX },
      klient: { global: { kosong: { listModels: async () => [] } } },
      agent: {
        prompt: () =>
          new Promise<Launched>((resolve, reject) => {
            launches.push({ resolve, reject });
          }),
        cancel: async (target?: unknown) => {
          cancels.push(target);
        },
      },
    });
    return {
      session,
      cancels,
      emitted,
      promptSent: () => launches.length > 0,
      promptCalls: () => launches.length,
      startTaskNotification: (turnId) => {
        internals.agentStartedTurnId = turnId;
      },
      launch: (launched) => {
        latestLaunch().resolve(launched);
      },
      rejectLaunch: (error) => {
        latestLaunch().reject(error);
      },
      turnId: () => internals.driver?.turnId,
      endTurn: (turnId, reason) => {
        internals.onTurnEnded({ turnId, reason });
      },
      endTurnWithFailure: (turnId) => {
        internals.onTurnEnded({
          turnId,
          reason: 'failed',
          error: { code: 'provider.api_error', message: 'The model service rejected the request.' },
        });
      },
    };
  }

  test('cancels an agent-started turn when no editor prompt is in flight', () => {
    const editor = cancellableSession();
    editor.startTaskNotification(7);
    editor.session.cancel();
    expect(editor.cancels).toEqual([{ turnId: 7 }]);
  });

  test('keeps an agent-started turn running when cancel only aborts prompt preparation', () => {
    const editor = cancellableSession();
    editor.startTaskNotification(7);
    const pending = { aborted: false };
    const internals = editor.session as unknown as { pendingPromptAborts: Set<{ aborted: boolean }> };
    internals.pendingPromptAborts.add(pending);
    editor.session.cancel();
    expect(pending.aborted).toBe(true);
    expect(editor.cancels).toEqual([]);
  });

  test('preempts an agent-started turn before launching an editor prompt', async () => {
    const editor = cancellableSession();
    editor.startTaskNotification(7);
    const answer = editor.session.prompt([{ type: 'text', text: 'Hello.' }]);
    const observed = answer.catch((error: unknown) => ({ error }));
    await vi.waitFor(() => {
      expect(editor.cancels).toEqual([{ turnId: 7 }]);
    });
    expect(editor.promptSent()).toBe(false);

    editor.endTurn(7, 'cancelled');
    await vi.waitFor(() => {
      expect(editor.promptSent()).toBe(true);
    });
    editor.launch({ turn_id: 8 });
    await vi.waitFor(() => {
      expect(editor.turnId()).toBe(8);
    });
    editor.endTurn(8, 'completed');

    await expect(answer).resolves.toEqual({ stopReason: 'end_turn' });
    await observed;
  });

  test('does not deadlock preemption when an unscoped event arrives before the agent-started turn ends', async () => {
    const editor = cancellableSession();
    editor.startTaskNotification(7);
    const answer = editor.session.prompt([{ type: 'text', text: 'Hello.' }]);
    const observed = answer.catch((error: unknown) => ({ error }));
    await vi.waitFor(() => {
      expect(editor.cancels).toEqual([{ turnId: 7 }]);
    });

    (editor.session as unknown as { dispatchUnscoped(dispatch: () => void): void }).dispatchUnscoped(() => {});
    editor.endTurn(7, 'cancelled');

    await vi.waitFor(() => {
      expect(editor.promptSent()).toBe(true);
    }, { timeout: 1_000 });
    editor.launch({ turn_id: 8 });
    await vi.waitFor(() => {
      expect(editor.turnId()).toBe(8);
    });
    editor.endTurn(8, 'completed');
    await expect(answer).resolves.toEqual({ stopReason: 'end_turn' });
    await observed;
  });

  test('rejects a second prompt while a local command is pending during an agent-started turn', async () => {
    const editor = cancellableSession();
    editor.startTaskNotification(7);
    let releaseStatus!: () => void;
    const statusGate = new Promise<{ cwd: string }>((resolve) => {
      releaseStatus = () => resolve({ cwd: '/workspace' });
    });
    (editor.session as unknown as { session: { get(): Promise<{ cwd: string }> } }).session = {
      get: () => statusGate,
    };

    const local = editor.session.prompt([{ type: 'text', text: '/status' }]);
    await expect(editor.session.prompt([{ type: 'text', text: 'Second.' }])).rejects.toMatchObject({
      data: { code: 'turn.agent_busy' },
    });
    expect(editor.cancels).toEqual([]);
    expect(editor.promptSent()).toBe(false);

    releaseStatus();
    await expect(local).resolves.toEqual({ stopReason: 'end_turn' });
    expect(editor.emitted.some((notification) =>
      notification.update.sessionUpdate === 'agent_message_chunk' &&
      notification.update.content.type === 'text' &&
      notification.update.content.text.includes('Session: session-test'),
    )).toBe(true);
    expect(editor.cancels).toEqual([]);
  });

  test('rejects a second prompt while image preparation is pending during an agent-started turn', async () => {
    const editor = cancellableSession();
    editor.startTaskNotification(7);
    let releasePut!: () => void;
    const putGate = new Promise<void>((resolve) => {
      releasePut = resolve;
    });
    (editor.session as unknown as { resolveMediaStore: unknown }).resolveMediaStore = () => ({
      put: () => putGate.then(() => 'ms://held'),
    });
    const preparing = editor.session.prompt([
      { type: 'image', data: solidPngBase64(8, 8), mimeType: 'image/png' },
    ]);
    await expect(editor.session.prompt([{ type: 'text', text: 'Second.' }])).rejects.toMatchObject({
      data: { code: 'turn.agent_busy' },
    });
    expect(editor.cancels).toEqual([]);
    expect(editor.promptSent()).toBe(false);

    editor.session.cancel();
    releasePut();
    await expect(preparing).resolves.toEqual({ stopReason: 'cancelled' });
    expect(editor.cancels).toEqual([]);
  });

  test('re-enters preemption when a busy launch coincides with a new agent-started turn', async () => {
    const editor = cancellableSession();
    const answer = editor.session.prompt([{ type: 'text', text: 'Hello.' }]);
    const observed = answer.catch((error: unknown) => ({ error }));
    await vi.waitFor(() => {
      expect(editor.promptCalls()).toBe(1);
    });

    editor.startTaskNotification(7);
    editor.rejectLaunch(
      Object.assign(new Error('another turn is already in progress'), { code: 'turn.agent_busy' }),
    );
    await vi.waitFor(() => {
      expect(editor.cancels).toEqual([{ turnId: 7 }]);
    });
    expect(editor.promptCalls()).toBe(1);

    editor.endTurn(7, 'cancelled');
    await vi.waitFor(() => {
      expect(editor.promptCalls()).toBe(2);
    });
    editor.launch({ turn_id: 8 });
    await vi.waitFor(() => {
      expect(editor.turnId()).toBe(8);
    });
    editor.endTurn(8, 'completed');

    await expect(answer).resolves.toEqual({ stopReason: 'end_turn' });
    await observed;
  });

  test('still rejects a busy launch when no agent-started turn is recorded', async () => {
    const editor = cancellableSession();
    const answer = editor.session.prompt([{ type: 'text', text: 'Hello.' }]);
    const observed = answer.catch((error: unknown) => ({ error }));
    await vi.waitFor(() => {
      expect(editor.promptCalls()).toBe(1);
    });

    editor.rejectLaunch(
      Object.assign(new Error('another turn is already in progress'), { code: 'turn.agent_busy' }),
    );
    await expect(answer).rejects.toMatchObject({ data: { code: 'turn.agent_busy' } });
    expect(editor.cancels).toEqual([]);
    expect(editor.promptCalls()).toBe(1);
    await observed;
  });

  test('settles as cancelled without cancelling a new agent-started turn when cancelled before a busy launch rejects', async () => {
    const editor = cancellableSession();
    const answer = editor.session.prompt([{ type: 'text', text: 'Hello.' }]);
    await vi.waitFor(() => {
      expect(editor.promptCalls()).toBe(1);
    });

    editor.startTaskNotification(7);
    editor.session.cancel();
    editor.rejectLaunch(
      Object.assign(new Error('another turn is already in progress'), { code: 'turn.agent_busy' }),
    );

    await expect(answer).resolves.toEqual({ stopReason: 'cancelled' });
    expect(editor.cancels).toEqual([]);
    expect(editor.promptCalls()).toBe(1);
  });

  test('rejects a second editor prompt while preemption waits for the agent-started turn to end', async () => {
    const editor = cancellableSession();
    editor.startTaskNotification(7);
    const first = editor.session.prompt([{ type: 'text', text: 'First.' }]);
    const observed = first.catch((error: unknown) => ({ error }));
    await vi.waitFor(() => {
      expect(editor.cancels).toEqual([{ turnId: 7 }]);
    });
    await expect(editor.session.prompt([{ type: 'text', text: 'Second.' }])).rejects.toMatchObject({
      data: { code: 'turn.agent_busy' },
    });

    editor.endTurn(7, 'cancelled');
    await vi.waitFor(() => {
      expect(editor.promptSent()).toBe(true);
    });
    editor.launch({ turn_id: 8 });
    await vi.waitFor(() => {
      expect(editor.turnId()).toBe(8);
    });
    editor.endTurn(8, 'completed');
    await expect(first).resolves.toEqual({ stopReason: 'end_turn' });
    await observed;
  });

  test('settles as cancelled without launching when cancelled while preempting an agent-started turn', async () => {
    const editor = cancellableSession();
    editor.startTaskNotification(7);
    const answer = editor.session.prompt([{ type: 'text', text: 'Hello.' }]);
    const observed = answer.catch((error: unknown) => ({ error }));
    await vi.waitFor(() => {
      expect(editor.cancels).toEqual([{ turnId: 7 }]);
    });
    editor.session.cancel();
    editor.endTurn(7, 'cancelled');

    await expect(answer).resolves.toEqual({ stopReason: 'cancelled' });
    expect(editor.promptSent()).toBe(false);
    await observed;
  });

  test('ends with cancelled when the cancel arrived before the turn started', async () => {
    const editor = cancellableSession();
    const answer = editor.session.prompt([{ type: 'text', text: 'Hello.' }]);
    await vi.waitFor(() => {
      expect(editor.promptSent()).toBe(true);
    });
    editor.session.cancel();
    editor.launch({ turn_id: 7 });
    await vi.waitFor(() => {
      expect(editor.turnId()).toBe(7);
    });
    expect(editor.cancels).toEqual([undefined, { turnId: 7 }]);
    editor.endTurnWithFailure(7);

    await expect(answer).resolves.toEqual({ stopReason: 'cancelled' });
  });

  test('ends with cancelled when the cancel arrived while the turn was running', async () => {
    const editor = cancellableSession();
    const answer = editor.session.prompt([{ type: 'text', text: 'Hello.' }]);
    await vi.waitFor(() => {
      expect(editor.promptSent()).toBe(true);
    });
    editor.launch({ turn_id: 7 });
    await vi.waitFor(() => {
      expect(editor.turnId()).toBe(7);
    });
    editor.session.cancel();
    expect(editor.cancels).toEqual([{ turnId: 7 }]);
    editor.endTurnWithFailure(7);

    await expect(answer).resolves.toEqual({ stopReason: 'cancelled' });
  });

  test('does not cancel a task notification while the editor prompt has no assigned turn', async () => {
    const editor = cancellableSession();
    const answer = editor.session.prompt([{ type: 'text', text: 'Hello.' }]);
    await vi.waitFor(() => {
      expect(editor.promptSent()).toBe(true);
    });
    editor.startTaskNotification(7);
    editor.session.cancel();
    expect(editor.cancels).toEqual([]);

    editor.endTurnWithFailure(7);
    editor.launch({ turn_id: 8 });
    await vi.waitFor(() => {
      expect(editor.turnId()).toBe(8);
    });
    expect(editor.cancels).toEqual([{ turnId: 8 }]);
    editor.endTurnWithFailure(8);
    await expect(answer).resolves.toEqual({ stopReason: 'cancelled' });
  });

  test('keeps an agent-started turn running when cancel aborts an in-flight builtin slash command', async () => {
    const editor = cancellableSession();
    editor.startTaskNotification(7);
    let releaseSummary!: (value: { cwd: string }) => void;
    const summary = new Promise<{ cwd: string }>((resolve) => {
      releaseSummary = resolve;
    });
    const getSpy = vi.fn(() => summary);
    (editor.session as unknown as { session: unknown }).session = { get: getSpy };

    const answer = editor.session.prompt([{ type: 'text', text: '/status' }]);
    await vi.waitFor(() => {
      expect(getSpy).toHaveBeenCalledTimes(1);
    });
    editor.session.cancel();
    expect(editor.cancels).toEqual([]);

    releaseSummary({ cwd: '/workspace' });
    await expect(answer).resolves.toEqual({ stopReason: 'cancelled' });
    expect(editor.emitted).toEqual([]);

    editor.session.cancel();
    expect(editor.cancels).toEqual([{ turnId: 7 }]);
  });

  test('keeps an agent-started turn running when the request AbortSignal fires during a builtin slash command', async () => {
    const editor = cancellableSession();
    editor.startTaskNotification(7);
    let releaseSummary!: (value: { cwd: string }) => void;
    const summary = new Promise<{ cwd: string }>((resolve) => {
      releaseSummary = resolve;
    });
    const getSpy = vi.fn(() => summary);
    (editor.session as unknown as { session: unknown }).session = { get: getSpy };
    const server = new AcpServer(
      { sessionUpdate: async () => {} } as unknown as AcpClient,
      {} as Klient,
      { onTerminalCreated: () => () => {} } as unknown as IAcpConnection,
      { resolveMainAgentBus: () => undefined },
    );
    (server as unknown as { sessions: Map<string, AcpSession> }).sessions.set(
      'session-test',
      editor.session,
    );
    const controller = new AbortController();

    const answer = server.prompt(
      { sessionId: 'session-test', prompt: [{ type: 'text', text: '/status' }] },
      controller.signal,
    );
    await vi.waitFor(() => {
      expect(getSpy).toHaveBeenCalledTimes(1);
    });
    controller.abort();
    expect(editor.cancels).toEqual([]);

    releaseSummary({ cwd: '/workspace' });
    await expect(answer).resolves.toEqual({ stopReason: 'cancelled' });
    expect(editor.emitted).toEqual([]);
  });

  test('keeps an agent-started turn running when cancel aborts an unknown slash command push', async () => {
    const editor = cancellableSession();
    editor.startTaskNotification(7);
    let releasePush!: () => void;
    const pushGate = new Promise<void>((resolve) => {
      releasePush = resolve;
    });
    const pushSpy = vi.fn(() => pushGate);
    (editor.session as unknown as { conn: unknown }).conn = {
      sessionUpdate: async (update: SessionNotification) => {
        editor.emitted.push(update);
        await pushSpy();
      },
    };

    const answer = editor.session.prompt([{ type: 'text', text: '/missing-command' }]);
    await vi.waitFor(() => {
      expect(pushSpy).toHaveBeenCalledTimes(1);
    });
    editor.session.cancel();
    expect(editor.cancels).toEqual([]);

    releasePush();
    await expect(answer).resolves.toEqual({ stopReason: 'cancelled' });
    expect(editor.cancels).toEqual([]);
  });
});

describe('AcpServer reattachment', () => {
  test('captures an autonomous turn that starts while a first session/load resolves host commands', { timeout: 30_000 }, async ({ model, testHome }) => {
    model.script(
      held('cron_turn', say('Cron finished.')),
      say('Direct answer.'),
    );
    await model.listen();
    await writeKimiConfig(testHome.dataDir, fakeModelConfig(model));
    let sessionId = '';
    const client = await createTestClient({
      homeDir: testHome.dataDir,
      slashCommands: async () => {
        const session = getLiveSessionById(client.server.core.accessor, sessionId);
        const handle = session?.accessor.get(IAgentLifecycleService).handleOf('main');
        handle?.accessor.get(IAgentLoopService).notify({
          message: {
            role: 'user',
            content: [{ type: 'text', text: 'Run the scheduled check.' }],
            origin: {
              kind: 'cron_job',
              jobId: 'job-load',
              cron: '* * * * *',
              recurring: false,
              coalescedCount: 1,
              stale: false,
            },
          },
        });
        await model.hold('cron_turn').reached();
        return [];
      },
    });
    try {
      await client.send('initialize', { protocolVersion: 1, clientCapabilities: {} });
      const meta = await client.server.klient.global.sessions.create({
        workDir: testHome.workspace,
        environmentId: 'local',
      });
      sessionId = meta.id;
      await client.server.klient.session(sessionId).agent('main').getModel();

      await client.send('session/load', { sessionId, cwd: testHome.workspace, mcpServers: [] });
      await model.hold('cron_turn').reached();

      expect(await promptAnswer(client, sessionId, 'Answer before the cron turn finishes.')).toEqual({
        result: { stopReason: 'end_turn' },
      });
      expect(model.requests('main')[0]?.state).toBe('aborted');
      expect(model.requests('main')[1]?.texts('user').join('\n')).toContain('Answer before the cron turn finishes.');
      expect(agentText(client, sessionId)).toBe('Direct answer.');
    } finally {
      await client.close();
    }
  });

  test('seeds an autonomous turn that started before a cold session/load subscribes', { timeout: 30_000 }, async ({ model, testHome }) => {
    model.script(
      held('restore_cron', say('Cron finished.')),
      say('Direct answer.'),
    );
    await model.listen();
    const config = fakeModelConfig(model);
    await writeKimiConfig(testHome.dataDir, config);
    const client = await createTestClient({ homeDir: testHome.dataDir });
    try {
      await client.send('initialize', { protocolVersion: 1, clientCapabilities: {} });
      const meta = await client.server.klient.global.sessions.create({
        workDir: testHome.workspace,
        environmentId: 'local',
      });
      const sessionId = meta.id;
      await client.server.klient.session(sessionId).restore();
      await client.server.klient.session(sessionId).agent('main').setModel(config.defaultModel!);
      await startCronTurn(client, sessionId, 'job-before-load', 'Run the restored check.');
      await model.hold('restore_cron').reached();

      await client.send('session/load', { sessionId, cwd: testHome.workspace, mcpServers: [] });
      await model.hold('restore_cron').reached();

      expect(await promptAnswer(client, sessionId, 'Answer before the restored cron turn finishes.')).toEqual({
        result: { stopReason: 'end_turn' },
      });
      expect(model.requests('main')[0]?.state).toBe('aborted');
      expect(model.requests('main')[1]?.texts('user').join('\n')).toContain('Answer before the restored cron turn finishes.');
      expect(agentText(client, sessionId)).toBe('Direct answer.');
    } finally {
      await client.close();
    }
  });

  test('does not seed a user turn that was already running before a cold session/load', { timeout: 30_000 }, async ({ model, testHome }) => {
    model.script(held('restore_user', say('User turn finished.')));
    await model.listen();
    const config = fakeModelConfig(model);
    await writeKimiConfig(testHome.dataDir, config);
    const client = await createTestClient({ homeDir: testHome.dataDir });
    try {
      await client.send('initialize', { protocolVersion: 1, clientCapabilities: {} });
      const meta = await client.server.klient.global.sessions.create({
        workDir: testHome.workspace,
        environmentId: 'local',
      });
      const sessionId = meta.id;
      await client.server.klient.session(sessionId).restore();
      const agentHandle = client.server.klient.session(sessionId).agent('main');
      await agentHandle.setModel(config.defaultModel!);
      const loop = getLiveSessionById(client.server.core.accessor, sessionId)
        ?.accessor.get(IAgentLifecycleService)
        .handleOf('main')
        ?.accessor.get(IAgentLoopService);
      const userTurn = agentHandle.prompt({
        input: [{ type: 'text', text: 'Keep this user turn running.' }],
      });
      await model.hold('restore_user').reached();

      await client.send('session/load', { sessionId, cwd: testHome.workspace, mcpServers: [] });
      client.notify('session/cancel', { sessionId });
      expect(await promptAnswer(client, sessionId, 'Try to interrupt.')).toMatchObject({
        error: { data: { code: 'turn.agent_busy' } },
      });
      expect(model.requests('main')[0]?.state).toBe('held');

      model.hold('restore_user').release();
      await userTurn;
      await loop?.settled();
      expect(model.requests('main')[0]?.state).toBe('finished');
    } finally {
      await client.close();
    }
  });

  test('creates tool cards for seeded autonomous tool calls after a cold session/resume', { timeout: 30_000 }, async ({ model, testHome }) => {
    const command = "printf 'seeded\\n'; while [ ! -f .release ]; do sleep 0.05; done";
    model.script(
      call('Bash', { command }, { id: 'resume_cron_bash' }),
      say('Cron tool finished.'),
    );
    await model.listen();
    const config = fakeModelConfig(model);
    await writeKimiConfig(testHome.dataDir, mergeKimiConfig(config, { defaultPermissionMode: 'auto' }));
    const client = await createTestClient({ homeDir: testHome.dataDir });
    try {
      await client.send('initialize', { protocolVersion: 1, clientCapabilities: {} });
      const meta = await client.server.klient.global.sessions.create({
        workDir: testHome.workspace,
        environmentId: 'local',
      });
      const sessionId = meta.id;
      await client.server.klient.session(sessionId).restore();
      await client.server.klient.session(sessionId).agent('main').setModel(config.defaultModel!);
      await startCronTurn(client, sessionId, 'job-resume-tool', 'Run the scheduled command.');
      await expect.poll(() => {
        const session = getLiveSessionById(client.server.core.accessor, sessionId);
        const snapshot = session?.accessor
          .get(IAgentLifecycleService)
          .handleOf('main')
          ?.accessor.get(IAgentLoopService)
          .snapshot();
        return snapshot?.turn?.activeToolCalls.some((tool) => tool.toolCallId === 'resume_cron_bash') ?? false;
      }).toBe(true);

      await client.send('session/resume', { sessionId, cwd: testHome.workspace, mcpServers: [] });
      await writeFile(join(testHome.workspace, '.release'), 'go');

      await expect.poll(() => agentText(client, sessionId)).toContain('Cron tool finished.');
      type ToolUpdate = Extract<SessionNotification['update'], { sessionUpdate: 'tool_call' | 'tool_call_update' }>;
      const toolUpdates = client.sessionUpdates()
        .map(({ params }) => (params as SessionNotification).update)
        .filter((update): update is ToolUpdate =>
          (update.sessionUpdate === 'tool_call' || update.sessionUpdate === 'tool_call_update') &&
          update.toolCallId.endsWith(':resume_cron_bash'),
        );
      expect(toolUpdates[0]).toMatchObject({
        sessionUpdate: 'tool_call',
        title: 'Bash',
        kind: 'execute',
        status: 'in_progress',
      });
      expect(toolUpdates.at(-1)).toMatchObject({
        sessionUpdate: 'tool_call_update',
        status: 'completed',
      });
      expect(toolUpdates.filter((update) => update.sessionUpdate === 'tool_call')).toHaveLength(1);
    } finally {
      await client.close();
    }
  });

  test('does not seed a detached Bash call from an earlier turn on cold session/load', { timeout: 30_000 }, async ({ model, testHome }) => {
    const command = "printf 'bg\\n'";
    model.script(
      call('Bash', { command, run_in_background: true, description: 'old background' }, { id: 'old_detached_bash' }),
      say('Background started.'),
      say('Acknowledged.'),
      held('restore_cron', say('Cron finished.')),
      say('Background done.'),
    );
    await model.listen();
    const config = fakeModelConfig(model);
    await writeKimiConfig(testHome.dataDir, mergeKimiConfig(config, { defaultPermissionMode: 'auto' }));
    const client = await createTestClient({ homeDir: testHome.dataDir });
    let releaseExit!: () => void;
    const exitGate = new Promise<void>((resolve) => { releaseExit = resolve; });
    client.onRequest('terminal/create', () => ({ terminalId: 'term-bg-1' }));
    client.onRequest('terminal/output', () => ({ output: '', truncated: false }));
    client.onRequest('terminal/wait_for_exit', async () => {
      await exitGate;
      return { exitCode: 0, signal: null };
    });
    client.onRequest('terminal/kill', () => ({}));
    client.onRequest('terminal/release', () => ({}));
    try {
      await client.send('initialize', { protocolVersion: 1, clientCapabilities: { terminal: true } });
      const meta = await client.server.klient.global.sessions.create({
        workDir: testHome.workspace,
        environmentId: 'local',
      });
      const sessionId = meta.id;
      await client.server.klient.session(sessionId).restore();
      const agentHandle = client.server.klient.session(sessionId).agent('main');
      await agentHandle.setModel(config.defaultModel!);
      const loop = getLiveSessionById(client.server.core.accessor, sessionId)
        ?.accessor.get(IAgentLifecycleService)
        .handleOf('main')
        ?.accessor.get(IAgentLoopService);
      await agentHandle.prompt({ input: [{ type: 'text', text: 'Start the background command.' }] });
      await loop?.settled();
      await agentHandle.prompt({ input: [{ type: 'text', text: 'Acknowledge it.' }] });
      await loop?.settled();

      await startCronTurn(client, sessionId, 'job-after-detached', 'Run the scheduled check.');
      await model.hold('restore_cron').reached();
      expect(loop).toBeDefined();
      const cronTurnId = loop!.snapshot().activeTurnId!;
      expect(loop!.snapshot().turn?.activeToolCalls ?? []).toEqual([]);

      await client.send('session/load', { sessionId, cwd: testHome.workspace, mcpServers: [] });
      type ToolUpdate = Extract<SessionNotification['update'], { sessionUpdate: 'tool_call' | 'tool_call_update' }>;
      const detachedUpdates = client.sessionUpdates()
        .map(({ params }) => (params as SessionNotification).update)
        .filter((update): update is ToolUpdate =>
          (update.sessionUpdate === 'tool_call' || update.sessionUpdate === 'tool_call_update') &&
          update.toolCallId.endsWith(':old_detached_bash'),
        );
      const createdCards = detachedUpdates.filter((update) => update.sessionUpdate === 'tool_call');
      expect(createdCards).toHaveLength(1);
      expect(createdCards[0]?.toolCallId.startsWith(`${cronTurnId}:`)).toBe(false);
      expect(detachedUpdates.some((update) =>
        JSON.stringify(update.content ?? []).includes('"terminalId":"term-bg-1"'),
      )).toBe(false);
      expect(detachedUpdates.at(-1)).toMatchObject({ sessionUpdate: 'tool_call_update', status: 'completed' });

      releaseExit();
      model.hold('restore_cron').release();
      await expect.poll(() => agentText(client, sessionId)).toContain('Background done.');
      await loop?.settled();
    } finally {
      model.hold('restore_cron').release();
      releaseExit();
      await client.close();
    }
  });

  test('seeds an autonomous turn in its pre-step gate instead of a queued user prompt', { timeout: 30_000 }, async ({ model, testHome }) => {
    model.script(say('Restored cron finished.'), say('Queued user finished.'));
    await model.listen();
    const config = fakeModelConfig(model);
    await writeKimiConfig(testHome.dataDir, config);
    const client = await createTestClient({ homeDir: testHome.dataDir });
    let enterGate!: () => void;
    const gateEntered = new Promise<void>((resolve) => { enterGate = resolve; });
    let openGate!: () => void;
    const gateReleased = new Promise<void>((resolve) => { openGate = resolve; });
    try {
      await client.send('initialize', { protocolVersion: 1, clientCapabilities: {} });
      const meta = await client.server.klient.global.sessions.create({
        workDir: testHome.workspace,
        environmentId: 'local',
      });
      const sessionId = meta.id;
      await client.server.klient.session(sessionId).restore();
      await client.server.klient.session(sessionId).agent('main').setModel(config.defaultModel!);
      const loop = getLiveSessionById(client.server.core.accessor, sessionId)
        ?.accessor.get(IAgentLifecycleService)
        .handleOf('main')
        ?.accessor.get(IAgentLoopService);
      expect(loop).toBeDefined();
      await loop!.ready();
      const cancelSpy = vi.spyOn(loop!, 'cancel');
      const goalContinuationOrigin: PromptOrigin = { kind: 'system_trigger', name: 'goal_continuation' };
      let heldOnce = false;
      const hook = loop!.hooks.onBeforeSubmitPrompt.register('hold-cron-gate', async (ctx, next) => {
        if (!heldOnce && ctx.promptMessage.origin?.kind === 'system_trigger') {
          heldOnce = true;
          enterGate();
          await gateReleased;
        }
        await next();
      });
      try {
        loop!.submit({
          role: 'user',
          content: [{ type: 'text', text: 'Run the gated cron turn.' }],
          attributes: { origin: goalContinuationOrigin },
        });
        await gateEntered;
        const cronTurnId = loop!.snapshot().activeTurnId!;
        loop!.submit({
          role: 'user',
          content: [{ type: 'text', text: 'Queued user prompt.' }],
          attributes: { origin: { kind: 'user' } },
        });
        expect(loop!.snapshot().activePromptId).toBeUndefined();
        expect(loop!.snapshot().queue[0]?.attributes?.origin).toMatchObject({ kind: 'user' });

        await client.send('session/load', { sessionId, cwd: testHome.workspace, mcpServers: [] });
        client.notify('session/cancel', { sessionId });
        await expect.poll(() => cancelSpy.mock.calls.some(([target]) => target?.turnId === cronTurnId)).toBe(true);
        openGate();
        await loop!.settled();

        expect(model.requests('main').map((request) => request.state)).toEqual(['finished', 'finished']);
      } finally {
        openGate();
        hook.dispose();
      }
    } finally {
      await client.close();
    }
  });

  test('does not seed a gated user turn when an autonomous prompt is queued behind it', { timeout: 30_000 }, async ({ model, testHome }) => {
    model.script(held('gated_user', say('User turn finished.')), say('Cron finished.'));
    await model.listen();
    const config = fakeModelConfig(model);
    await writeKimiConfig(testHome.dataDir, config);
    const client = await createTestClient({ homeDir: testHome.dataDir });
    let enterGate!: () => void;
    const gateEntered = new Promise<void>((resolve) => { enterGate = resolve; });
    let openGate!: () => void;
    const gateReleased = new Promise<void>((resolve) => { openGate = resolve; });
    try {
      await client.send('initialize', { protocolVersion: 1, clientCapabilities: {} });
      const meta = await client.server.klient.global.sessions.create({
        workDir: testHome.workspace,
        environmentId: 'local',
      });
      const sessionId = meta.id;
      await client.server.klient.session(sessionId).restore();
      const agentHandle = client.server.klient.session(sessionId).agent('main');
      await agentHandle.setModel(config.defaultModel!);
      const loop = getLiveSessionById(client.server.core.accessor, sessionId)
        ?.accessor.get(IAgentLifecycleService)
        .handleOf('main')
        ?.accessor.get(IAgentLoopService);
      expect(loop).toBeDefined();
      await loop!.ready();
      const goalContinuationOrigin: PromptOrigin = { kind: 'system_trigger', name: 'goal_continuation' };
      const hook = loop!.hooks.onBeforeSubmitPrompt.register('hold-user-gate', async (ctx, next) => {
        if (ctx.promptMessage.content.some((part) => part.type === 'text' && part.text === 'Gated user turn.')) {
          enterGate();
          await gateReleased;
        }
        await next();
      });
      try {
        const userTurn = agentHandle.prompt({ input: [{ type: 'text', text: 'Gated user turn.' }] });
        await gateEntered;
        loop!.submit({
          role: 'user',
          content: [{ type: 'text', text: 'Queued cron prompt.' }],
          attributes: { origin: goalContinuationOrigin },
        });
        expect(loop!.snapshot().activePromptId).toBeUndefined();
        expect(loop!.snapshot().queue[0]?.attributes?.origin).toMatchObject({ kind: 'system_trigger' });

        await client.send('session/load', { sessionId, cwd: testHome.workspace, mcpServers: [] });
        openGate();
        await model.hold('gated_user').reached();

        expect(await promptAnswer(client, sessionId, 'Try to interrupt.')).toMatchObject({
          error: { data: { code: 'turn.agent_busy' } },
        });
        expect(model.requests('main')[0]?.state).toBe('held');

        model.hold('gated_user').release();
        await userTurn;
        await loop!.settled();
        expect(model.requests('main')[0]?.state).toBe('finished');
      } finally {
        openGate();
        model.hold('gated_user').release();
        hook.dispose();
      }
    } finally {
      await client.close();
    }
  });

  test('attaches a pre-subscription terminal to a cold-seeded autonomous Bash call', { timeout: 30_000 }, async ({ model, testHome }) => {
    const command = "printf 'seeded\\n'";
    model.script(
      call('Bash', { command }, { id: 'resume_cron_terminal' }),
      say('Cron terminal finished.'),
    );
    await model.listen();
    const config = fakeModelConfig(model);
    await writeKimiConfig(testHome.dataDir, mergeKimiConfig(config, { defaultPermissionMode: 'auto' }));
    const client = await createTestClient({ homeDir: testHome.dataDir });
    let created = 0;
    let releaseExit!: () => void;
    const exitGate = new Promise<void>((resolve) => { releaseExit = resolve; });
    client.onRequest('terminal/create', () => {
      created += 1;
      return { terminalId: 'term-seeded-1' };
    });
    client.onRequest('terminal/output', () => ({ output: 'seeded\n', truncated: false }));
    client.onRequest('terminal/wait_for_exit', async () => {
      await exitGate;
      return { exitCode: 0, signal: null };
    });
    client.onRequest('terminal/kill', () => ({}));
    client.onRequest('terminal/release', () => ({}));
    try {
      await client.send('initialize', { protocolVersion: 1, clientCapabilities: { terminal: true } });
      const meta = await client.server.klient.global.sessions.create({
        workDir: testHome.workspace,
        environmentId: 'local',
      });
      const sessionId = meta.id;
      await client.server.klient.session(sessionId).restore();
      await client.server.klient.session(sessionId).agent('main').setModel(config.defaultModel!);
      await startCronTurn(client, sessionId, 'job-resume-terminal', 'Run the terminal command.');
      await expect.poll(() => {
        const snapshot = getLiveSessionById(client.server.core.accessor, sessionId)
          ?.accessor.get(IAgentLifecycleService)
          .handleOf('main')
          ?.accessor.get(IAgentLoopService)
          .snapshot();
        return created === 1 && (snapshot?.turn?.activeToolCalls.some((tool) => tool.toolCallId === 'resume_cron_terminal') ?? false);
      }).toBe(true);

      await client.send('session/resume', { sessionId, cwd: testHome.workspace, mcpServers: [] });
      type ToolUpdate = Extract<SessionNotification['update'], { sessionUpdate: 'tool_call' | 'tool_call_update' }>;
      const toolUpdates = () => client.sessionUpdates()
        .map(({ params }) => (params as SessionNotification).update)
        .filter((update): update is ToolUpdate =>
          (update.sessionUpdate === 'tool_call' || update.sessionUpdate === 'tool_call_update') &&
          update.toolCallId.endsWith(':resume_cron_terminal'),
        );
      expect(toolUpdates().slice(0, 2)).toEqual([
        expect.objectContaining({
          sessionUpdate: 'tool_call',
          title: 'Bash',
          status: 'in_progress',
        }),
        expect.objectContaining({
          sessionUpdate: 'tool_call_update',
          content: [{ type: 'terminal', terminalId: 'term-seeded-1' }],
        }),
      ]);
      releaseExit();

      await expect.poll(() => agentText(client, sessionId)).toContain('Cron terminal finished.');
      expect(toolUpdates().some((update) =>
        update.sessionUpdate === 'tool_call_update' &&
        JSON.stringify(update.content ?? []).includes('"terminalId":"term-seeded-1"'),
      )).toBe(true);
      expect(toolUpdates().at(-1)).toMatchObject({
        sessionUpdate: 'tool_call_update',
        status: 'completed',
        content: [{ type: 'terminal', terminalId: 'term-seeded-1' }],
      });
    } finally {
      releaseExit();
      await client.close();
    }
  });

  test('retains an exited terminal until the autonomous Bash result is dispatched on cold resume', { timeout: 30_000 }, async ({ model, testHome }) => {
    const command = "printf 'seeded\\n'";
    model.script(
      call('Bash', { command }, { id: 'resume_exited_terminal' }),
      held('after_exited_bash', say('Cron terminal finished.'), 0),
    );
    await model.listen();
    const config = fakeModelConfig(model);
    await writeKimiConfig(testHome.dataDir, mergeKimiConfig(config, { defaultPermissionMode: 'auto' }));
    const client = await createTestClient({ homeDir: testHome.dataDir });
    let allowRelease!: () => void;
    let markReleaseEntered!: () => void;
    const releaseGate = new Promise<void>((resolve) => { allowRelease = resolve; });
    const releaseEntered = new Promise<void>((resolve) => { markReleaseEntered = resolve; });
    client.onRequest('terminal/create', () => ({ terminalId: 'term-exited-1' }));
    client.onRequest('terminal/output', () => ({ output: 'seeded\n', truncated: false }));
    client.onRequest('terminal/wait_for_exit', async () => ({ exitCode: 0, signal: null }));
    client.onRequest('terminal/kill', () => ({}));
    client.onRequest('terminal/release', async () => {
      markReleaseEntered();
      await releaseGate;
      return {};
    });
    try {
      await client.send('initialize', { protocolVersion: 1, clientCapabilities: { terminal: true } });
      const meta = await client.server.klient.global.sessions.create({
        workDir: testHome.workspace,
        environmentId: 'local',
      });
      const sessionId = meta.id;
      await client.server.klient.session(sessionId).restore();
      await client.server.klient.session(sessionId).agent('main').setModel(config.defaultModel!);
      await startCronTurn(client, sessionId, 'job-resume-exited', 'Run the terminal command.');
      await releaseEntered;

      await client.send('session/resume', { sessionId, cwd: testHome.workspace, mcpServers: [] });
      allowRelease();
      await model.hold('after_exited_bash').reached();
      model.hold('after_exited_bash').release();

      await expect.poll(() => agentText(client, sessionId)).toContain('Cron terminal finished.');
      type ToolUpdate = Extract<SessionNotification['update'], { sessionUpdate: 'tool_call' | 'tool_call_update' }>;
      const toolUpdates = client.sessionUpdates()
        .map(({ params }) => (params as SessionNotification).update)
        .filter((update): update is ToolUpdate =>
          (update.sessionUpdate === 'tool_call' || update.sessionUpdate === 'tool_call_update') &&
          update.toolCallId.endsWith(':resume_exited_terminal'),
        );
      expect(toolUpdates.at(-1)).toMatchObject({
        sessionUpdate: 'tool_call_update',
        status: 'completed',
        content: [{ type: 'terminal', terminalId: 'term-exited-1' }],
      });
    } finally {
      allowRelease();
      model.hold('after_exited_bash').release();
      await client.close();
    }
  });

  test('does not bind a stale exited terminal to a repeated Bash command awaiting terminal/create on cold resume', { timeout: 30_000 }, async ({ model, testHome }) => {
    const command = "printf 'repeated\\n'";
    model.script(
      call('Bash', { command }, { id: 'first_repeated_bash' }),
      call('Bash', { command }, { id: 'second_repeated_bash' }),
      held('after_repeated_bash', say('Both terminals finished.'), 0),
    );
    await model.listen();
    const config = fakeModelConfig(model);
    await writeKimiConfig(testHome.dataDir, mergeKimiConfig(config, { defaultPermissionMode: 'auto' }));
    const client = await createTestClient({ homeDir: testHome.dataDir });
    let createCalls = 0;
    let secondCreateEntered!: () => void;
    let allowSecondCreate!: () => void;
    const secondCreateStarted = new Promise<void>((resolve) => { secondCreateEntered = resolve; });
    const secondCreateGate = new Promise<void>((resolve) => { allowSecondCreate = resolve; });
    client.onRequest('terminal/create', async () => {
      createCalls += 1;
      if (createCalls === 1) return { terminalId: 'term-first' };
      secondCreateEntered();
      await secondCreateGate;
      return { terminalId: 'term-second' };
    });
    client.onRequest('terminal/output', () => ({ output: 'repeated\n', truncated: false }));
    client.onRequest('terminal/wait_for_exit', async () => ({ exitCode: 0, signal: null }));
    client.onRequest('terminal/kill', () => ({}));
    client.onRequest('terminal/release', async () => ({}));
    try {
      await client.send('initialize', { protocolVersion: 1, clientCapabilities: { terminal: true } });
      const meta = await client.server.klient.global.sessions.create({
        workDir: testHome.workspace,
        environmentId: 'local',
      });
      const sessionId = meta.id;
      await client.server.klient.session(sessionId).restore();
      await client.server.klient.session(sessionId).agent('main').setModel(config.defaultModel!);
      await startCronTurn(client, sessionId, 'job-repeated-bash', 'Run the repeated command.');
      await secondCreateStarted;

      await client.send('session/resume', { sessionId, cwd: testHome.workspace, mcpServers: [] });
      allowSecondCreate();
      await model.hold('after_repeated_bash').reached();
      model.hold('after_repeated_bash').release();

      await expect.poll(() => agentText(client, sessionId)).toContain('Both terminals finished.');
      type ToolUpdate = Extract<SessionNotification['update'], { sessionUpdate: 'tool_call' | 'tool_call_update' }>;
      const toolUpdates = client.sessionUpdates()
        .map(({ params }) => (params as SessionNotification).update)
        .filter((update): update is ToolUpdate =>
          (update.sessionUpdate === 'tool_call' || update.sessionUpdate === 'tool_call_update') &&
          update.toolCallId.endsWith(':second_repeated_bash'),
        );
      expect(toolUpdates.at(-1)).toMatchObject({
        sessionUpdate: 'tool_call_update',
        status: 'completed',
        content: [{ type: 'terminal', terminalId: 'term-second' }],
      });
    } finally {
      allowSecondCreate();
      model.hold('after_repeated_bash').release();
      await client.close();
    }
  });

  test('mutes the replacement wrapper until handoff when an autonomous turn streams during session/resume', { timeout: 30_000 }, async ({ model, testHome }) => {
    model.script(held('reattach_cron', say('Cron streamed once.'), 1));
    await model.listen();
    await writeKimiConfig(testHome.dataDir, fakeModelConfig(model));
    let sessionId = '';
    let reattach = false;
    const client = await createTestClient({
      homeDir: testHome.dataDir,
      slashCommands: async () => {
        if (!reattach) return [];
        await startCronTurn(client, sessionId, 'job-reattach', 'Run the reattach check.');
        await model.hold('reattach_cron').reached();
        await expect.poll(() => agentText(client, sessionId).includes('Cron streamed once.')).toBe(true);
        return [];
      },
    });
    try {
      await client.send('initialize', { protocolVersion: 1, clientCapabilities: {} });
      const created = (await client.send('session/new', {
        cwd: testHome.workspace,
        mcpServers: [],
      })) as { sessionId: string };
      sessionId = created.sessionId;
      reattach = true;
      await client.send('session/resume', { sessionId, cwd: testHome.workspace, mcpServers: [] });

      expect(agentText(client, sessionId)).toBe('Cron streamed once.');
      client.notify('session/cancel', { sessionId });
      await expect.poll(() => model.requests('main')[0]?.state).toBe('aborted');
    } finally {
      await client.close();
    }
  });

  test('detaches a failed replacement wrapper without cancelling the autonomous turn owned by the previous wrapper', async () => {
    const disposable = { dispose: () => {} };
    const events = { on: () => disposable };
    const cancelSpy = vi.fn(async () => {});
    const agentHandle = {
      events,
      getModel: async () => 'test-model',
      getThinking: async () => 'off',
      cancel: cancelSpy,
    };
    const sessionHandle = {
      events,
      agent: () => agentHandle,
      interactions: { list: async () => [], respond: async () => {} },
      skills: { list: async () => [] },
      restore: async () => ({ id: 'session-test' }),
    };
    const klient = {
      session: () => sessionHandle,
      global: {
        auth: { ensureReady: async () => {} },
        config: { inspect: async () => ({ value: undefined }) },
        kosong: { listModels: async () => [] },
      },
    } as unknown as Klient;
    const acpConnection = {
      onTerminalCreated: () => () => {},
    } as unknown as IAcpConnection;
    let onTurnStarted: ((event: unknown) => void) | undefined;
    const bus = {
      subscribe: (type: unknown, handler: (event: unknown) => void) => {
        if (type === 'turn.started') onTurnStarted = handler;
        return disposable;
      },
    } as unknown as IEventBus;
    const conn = { sessionUpdate: async () => {} } as unknown as AcpClient;
    let failReattach = false;
    const server = new AcpServer(conn, klient, acpConnection, {
      resolveMainAgentBus: () => bus,
      slashCommands: async () => {
        if (!failReattach) return [];
        onTurnStarted?.({ turnId: 7, origin: { kind: 'cron_job' } });
        throw new Error('slash resolver failed');
      },
    });
    const params = { sessionId: 'session-test', cwd: '/workspace', mcpServers: [] };
    await server.resumeSession(params);
    const initial = server.getSession('session-test')!;
    (initial as unknown as HandoffInternals).agentStartedTurnId = 7;

    failReattach = true;
    await expect(server.resumeSession(params)).rejects.toThrow('slash resolver failed');

    expect(server.getSession('session-test')).toBe(initial);
    expect(cancelSpy).not.toHaveBeenCalled();

    await server.cancel({ sessionId: 'session-test' });
    expect(cancelSpy).toHaveBeenCalledWith({ turnId: 7 });
    initial.dispose();
  });

  test('detaches a failed cold resume without cancelling an autonomous turn captured during setup', async () => {
    const disposable = { dispose: () => {} };
    const events = { on: () => disposable };
    const cancelSpy = vi.fn(async () => {});
    const agentHandle = {
      events,
      getModel: async () => 'test-model',
      getThinking: async () => 'off',
      cancel: cancelSpy,
    };
    const sessionHandle = {
      events,
      agent: () => agentHandle,
      interactions: { list: async () => [], respond: async () => {} },
      skills: { list: async () => [] },
      restore: async () => ({ id: 'session-test' }),
    };
    const klient = {
      session: () => sessionHandle,
      global: {
        auth: { ensureReady: async () => {} },
        config: { inspect: async () => ({ value: undefined }) },
        kosong: { listModels: async () => [] },
      },
    } as unknown as Klient;
    const acpConnection = {
      onTerminalCreated: () => () => {},
    } as unknown as IAcpConnection;
    let onTurnStarted: ((event: unknown) => void) | undefined;
    const bus = {
      subscribe: (type: unknown, handler: (event: unknown) => void) => {
        if (type === 'turn.started') onTurnStarted = handler;
        return disposable;
      },
    } as unknown as IEventBus;
    const conn = { sessionUpdate: async () => {} } as unknown as AcpClient;
    const server = new AcpServer(conn, klient, acpConnection, {
      resolveMainAgentBus: () => bus,
      resolveMainAgentActiveTurn: () => ({ turnId: 7 }),
      slashCommands: async () => {
        onTurnStarted?.({ turnId: 7, origin: { kind: 'cron_job' } });
        throw new Error('slash resolver failed');
      },
    });
    const params = { sessionId: 'session-test', cwd: '/workspace', mcpServers: [] };

    await expect(server.resumeSession(params)).rejects.toThrow('slash resolver failed');

    expect(server.getSession('session-test')).toBeUndefined();
    expect(cancelSpy).not.toHaveBeenCalled();
  });

  test('keeps a cold session/resume muted until setup succeeds', async () => {
    const disposable = { dispose: () => {} };
    const emitted: SessionNotification[] = [];
    let onToolStarted: ((event: unknown) => void) | undefined;
    const events = {
      on: (type: string, handler: (event: unknown) => void) => {
        if (type === 'tool.call.started') onToolStarted = handler;
        return {
          dispose: () => {
            if (type === 'tool.call.started' && onToolStarted === handler) onToolStarted = undefined;
          },
        };
      },
    };
    const agentHandle = {
      events,
      getModel: async () => 'test-model',
      getThinking: async () => 'off',
      cancel: vi.fn(async () => {}),
    };
    const sessionHandle = {
      events,
      agent: () => agentHandle,
      interactions: { list: async () => [], respond: async () => {} },
      skills: { list: async () => [] },
      restore: async () => ({ id: 'session-test' }),
    };
    const klient = {
      session: () => sessionHandle,
      global: {
        auth: { ensureReady: async () => {} },
        config: { inspect: async () => ({ value: undefined }) },
        kosong: { listModels: async () => [] },
      },
    } as unknown as Klient;
    const acpConnection = { onTerminalCreated: () => () => {} } as unknown as IAcpConnection;
    const bus = { subscribe: () => disposable } as unknown as IEventBus;
    const conn = {
      sessionUpdate: async (update: SessionNotification) => {
        emitted.push(update);
      },
    } as unknown as AcpClient;
    let failSetup = true;
    let setupEntered = false;
    let releaseSetup!: () => void;
    const setupGate = new Promise<void>((resolve) => {
      releaseSetup = resolve;
    });
    const server = new AcpServer(conn, klient, acpConnection, {
      resolveMainAgentBus: () => bus,
      resolveMainAgentActiveTurn: () => ({ turnId: 7 }),
      slashCommands: async () => {
        if (!failSetup) return [];
        setupEntered = true;
        await setupGate;
        throw new Error('slash resolver failed');
      },
    });
    const params = { sessionId: 'session-test', cwd: '/workspace', mcpServers: [] };
    try {
      const failing = server.resumeSession(params);
      const observed = failing.catch((error: unknown) => error);
      await vi.waitFor(() => {
        expect(setupEntered).toBe(true);
      });
      onToolStarted?.({ turnId: 7, toolCallId: 'during_failed_init', name: 'Read', args: { path: 'a.ts' } });
      expect(emitted).toEqual([]);
      releaseSetup();
      await expect(observed).resolves.toBeInstanceOf(Error);
      await expect(failing).rejects.toThrow('slash resolver failed');
      expect(emitted).toEqual([]);

      failSetup = false;
      await server.resumeSession(params);
      onToolStarted?.({ turnId: 7, toolCallId: 'after_init', name: 'Read', args: { path: 'a.ts' } });
      expect(emitted.map((item) => item.update)).toEqual([
        expect.objectContaining({ sessionUpdate: 'tool_call', toolCallId: '7:after_init' }),
      ]);
    } finally {
      releaseSetup();
      server.getSession('session-test')?.dispose();
    }
  });

  test('defers cold resume interaction dispatch until setup succeeds and drops it on failure', async () => {
    const disposable = { dispose: () => {} };
    const events = { on: () => disposable };
    const respondSpy = vi.fn(async () => {});
    const permissionSpy = vi.fn(async () => ({
      outcome: { outcome: 'selected' as const, optionId: 'approve_once' },
    }));
    const pendingInteraction = {
      id: 'approval-cold',
      kind: 'approval',
      payload: {
        toolName: 'Bash',
        action: 'run `echo hi`',
        toolCallId: 'call_1',
        turnId: 7,
        display: { kind: 'command', command: 'echo hi' },
      },
      tags: { turnId: 7 },
      createdAt: 0,
    };
    const agentHandle = {
      events,
      getModel: async () => 'test-model',
      getThinking: async () => 'off',
      cancel: vi.fn(async () => {}),
    };
    const sessionHandle = {
      events,
      agent: () => agentHandle,
      interactions: { list: async () => [pendingInteraction], respond: respondSpy },
      skills: { list: async () => [] },
      restore: async () => ({ id: 'session-test' }),
    };
    const klient = {
      session: () => sessionHandle,
      global: {
        auth: { ensureReady: async () => {} },
        config: { inspect: async () => ({ value: undefined }) },
        kosong: { listModels: async () => [] },
      },
    } as unknown as Klient;
    const acpConnection = { onTerminalCreated: () => () => {} } as unknown as IAcpConnection;
    const bus = { subscribe: () => disposable } as unknown as IEventBus;
    const conn = {
      sessionUpdate: async () => {},
      requestPermission: permissionSpy,
    } as unknown as AcpClient;
    let setupEntered = false;
    let releaseSetup!: () => void;
    let failSetup = true;
    let setupGate = Promise.resolve();
    const server = new AcpServer(conn, klient, acpConnection, {
      resolveMainAgentBus: () => bus,
      resolveMainAgentActiveTurn: () => ({ turnId: 7 }),
      slashCommands: async () => {
        setupEntered = true;
        await setupGate;
        if (failSetup) throw new Error('slash resolver failed');
        return [];
      },
    });
    const params = { sessionId: 'session-test', cwd: '/workspace', mcpServers: [] };
    const initSpy = vi.spyOn(AcpSession.prototype, 'init');
    const waitForQueuedApproval = async (): Promise<void> => {
      await vi.waitFor(() => {
        expect(setupEntered).toBe(true);
        const current = initSpy.mock.contexts.at(-1) as AcpSession | undefined;
        expect(current?.dispatchedInteractionIds.has('approval-cold')).toBe(true);
      });
      expect(permissionSpy).not.toHaveBeenCalled();
    };
    try {
      setupGate = new Promise<void>((resolve) => {
        releaseSetup = resolve;
      });
      const failing = server.resumeSession(params);
      const observed = failing.catch((error: unknown) => error);
      await waitForQueuedApproval();
      releaseSetup();
      await expect(observed).resolves.toBeInstanceOf(Error);
      await expect(failing).rejects.toThrow('slash resolver failed');
      expect(permissionSpy).not.toHaveBeenCalled();
      expect(respondSpy).not.toHaveBeenCalled();

      failSetup = false;
      setupEntered = false;
      setupGate = new Promise<void>((resolve) => {
        releaseSetup = resolve;
      });
      const succeeding = server.resumeSession(params);
      await waitForQueuedApproval();
      releaseSetup();
      await succeeding;
      await vi.waitFor(() => {
        expect(respondSpy).toHaveBeenCalledWith('approval-cold', {
          decision: 'approved',
          selectedLabel: 'Approve once',
        });
      });
      expect(permissionSpy).toHaveBeenCalledTimes(1);
    } finally {
      releaseSetup();
      initSpy.mockRestore();
      server.getSession('session-test')?.dispose();
    }
  });

  test('serializes overlapping resume calls so the active wrapper keeps the autonomous turn', async () => {
    const disposable = { dispose: () => {} };
    const events = { on: () => disposable };
    const agentHandle = {
      events,
      getModel: async () => 'test-model',
      getThinking: async () => 'off',
      cancel: async () => {},
    };
    const sessionHandle = {
      events,
      agent: () => agentHandle,
      interactions: { list: async () => [], respond: async () => {} },
      skills: { list: async () => [] },
      restore: async () => ({ id: 'session-test' }),
    };
    let barrierArmed = false;
    let authCalls = 0;
    let releaseAuth!: () => void;
    const authBarrier = new Promise<void>((resolve) => {
      releaseAuth = resolve;
    });
    const klient = {
      session: () => sessionHandle,
      global: {
        auth: {
          ensureReady: async () => {
            if (!barrierArmed) return;
            authCalls += 1;
            if (authCalls === 2) releaseAuth();
            await authBarrier;
          },
        },
        config: { inspect: async () => ({ value: undefined }) },
        kosong: { listModels: async () => [] },
      },
    } as unknown as Klient;
    const acpConnection = {
      onTerminalCreated: () => () => {},
    } as unknown as IAcpConnection;
    const bus = { subscribe: () => disposable } as unknown as IEventBus;
    const conn = { sessionUpdate: async () => {} } as unknown as AcpClient;
    const server = new AcpServer(conn, klient, acpConnection, {
      resolveMainAgentBus: () => bus,
    });
    const params = { sessionId: 'session-test', cwd: '/workspace', mcpServers: [] };
    await server.resumeSession(params);
    const initial = server.getSession('session-test')!;
    (initial as unknown as HandoffInternals).agentStartedTurnId = 7;

    const disposeSpy = vi.spyOn(AcpSession.prototype, 'dispose');
    try {
      barrierArmed = true;
      await Promise.all([server.resumeSession(params), server.resumeSession(params)]);

      const active = server.getSession('session-test')!;
      expect((active as unknown as HandoffInternals).agentStartedTurnId).toBe(7);
      const disposed = new Set(disposeSpy.mock.contexts);
      expect(disposed.has(initial)).toBe(true);
      expect(disposed.has(active)).toBe(false);
      expect(disposed.size).toBe(2);
      const queues = server as unknown as { sessionReattachments: Map<string, Promise<void>> };
      expect(queues.sessionReattachments.size).toBe(0);
    } finally {
      disposeSpy.mockRestore();
      server.getSession('session-test')?.dispose();
    }
  });

  test('buffers live autonomous output while session/load awaits the session summary', async () => {
    const disposable = { dispose: () => {} };
    const events = { on: () => disposable };
    const emitted: SessionNotification[] = [];
    const history = [
      {
        role: 'assistant',
        content: [{ type: 'text', text: 'Committed during summary lookup.' }],
        toolCalls: [],
      },
    ];
    const agentHandle = {
      events,
      getModel: async () => 'test-model',
      getThinking: async () => 'off',
      getContext: async () => ({ tokenCount: 0, history }),
      cancel: async () => {},
    };
    const sessionHandle = {
      events,
      agent: () => agentHandle,
      interactions: { list: async () => [], respond: async () => {} },
      skills: { list: async () => [] },
      restore: async () => ({ id: 'session-test' }),
    };
    let resolveSummary!: (value: { cwd: string }) => void;
    let summaryRequested = false;
    const summaryGate = new Promise<{ cwd: string }>((resolve) => {
      resolveSummary = resolve;
    });
    const klient = {
      session: () => sessionHandle,
      global: {
        auth: { ensureReady: async () => {} },
        config: { inspect: async () => ({ value: undefined }) },
        kosong: { listModels: async () => [] },
        sessions: {
          get: async () => {
            summaryRequested = true;
            return summaryGate;
          },
        },
      },
    } as unknown as Klient;
    const acpConnection = { onTerminalCreated: () => () => {} } as unknown as IAcpConnection;
    const bus = { subscribe: () => disposable } as unknown as IEventBus;
    const conn = {
      sessionUpdate: async (update: SessionNotification) => {
        emitted.push(update);
      },
    } as unknown as AcpClient;
    const server = new AcpServer(conn, klient, acpConnection, {
      resolveMainAgentBus: () => bus,
    });
    const params = { sessionId: 'session-test', cwd: '/workspace', mcpServers: [] };
    await server.resumeSession(params);

    const loading = server.loadSession(params);
    await vi.waitFor(() => {
      expect(summaryRequested).toBe(true);
    });
    const active = server.getSession('session-test')! as unknown as HandoffInternals & {
      onStreamPart(event: unknown): void;
      onMessageAppended(event: unknown): void;
    };
    active.agentStartedTurnId = 7;
    active.onStreamPart({
      turnId: 7,
      step: 1,
      block: 0,
      part: { type: 'text', text: 'Committed during summary lookup.' },
    });
    active.onMessageAppended({
      turnId: 7,
      step: 1,
      source: 'llm',
      message: {
        role: 'assistant',
        content: [{ type: 'text', text: 'Committed during summary lookup.' }],
        toolCalls: [],
      },
    });
    expect(emitted.filter((update) => update.update.sessionUpdate === 'agent_message_chunk')).toEqual(
      [],
    );

    resolveSummary({ cwd: '/workspace' });
    await loading;

    const texts = emitted
      .filter((update) => update.update.sessionUpdate === 'agent_message_chunk')
      .map((update) => (update.update as { content: { text: string } }).content.text);
    expect(texts).toEqual(['Committed during summary lookup.']);
    server.getSession('session-test')?.dispose();
  });

  test('buffers autonomous output while a cold session/load awaits session setup', async () => {
    const disposable = { dispose: () => {} };
    const events = { on: () => disposable };
    const emitted: SessionNotification[] = [];
    const history = [
      {
        role: 'assistant',
        content: [{ type: 'text', text: 'Committed during setup.' }],
        toolCalls: [],
      },
    ];
    const agentHandle = {
      events,
      getModel: async () => 'test-model',
      getThinking: async () => 'off',
      getContext: async () => ({ tokenCount: 0, history }),
      cancel: async () => {},
    };
    const sessionHandle = {
      events,
      agent: () => agentHandle,
      interactions: { list: async () => [], respond: async () => {} },
      skills: { list: async () => [] },
      restore: async () => ({ id: 'session-test' }),
    };
    let setupEntered = false;
    let releaseSetup!: () => void;
    const setupGate = new Promise<void>((resolve) => {
      releaseSetup = resolve;
    });
    const klient = {
      session: () => sessionHandle,
      global: {
        auth: { ensureReady: async () => {} },
        config: { inspect: async () => ({ value: undefined }) },
        kosong: { listModels: async () => [] },
        sessions: { get: async () => ({ cwd: '/workspace' }) },
      },
    } as unknown as Klient;
    const acpConnection = { onTerminalCreated: () => () => {} } as unknown as IAcpConnection;
    const bus = { subscribe: () => disposable } as unknown as IEventBus;
    const conn = {
      sessionUpdate: async (update: SessionNotification) => {
        emitted.push(update);
      },
    } as unknown as AcpClient;
    const server = new AcpServer(conn, klient, acpConnection, {
      resolveMainAgentBus: () => bus,
      resolveMainAgentActiveTurn: () => ({ turnId: 7 }),
      slashCommands: async () => {
        setupEntered = true;
        await setupGate;
        return [];
      },
    });
    const initSpy = vi.spyOn(AcpSession.prototype, 'init');
    try {
      const loading = server.loadSession({ sessionId: 'session-test', cwd: '/workspace', mcpServers: [] });
      await vi.waitFor(() => {
        expect(setupEntered).toBe(true);
      });
      const initializing = initSpy.mock.contexts[0]! as unknown as HandoffInternals & {
        onStreamPart(event: unknown): void;
        onMessageAppended(event: unknown): void;
      };
      initializing.onStreamPart({
        turnId: 7,
        step: 1,
        block: 0,
        part: { type: 'text', text: 'Committed during setup.' },
      });
      initializing.onMessageAppended({
        turnId: 7,
        step: 1,
        source: 'llm',
        message: {
          role: 'assistant',
          content: [{ type: 'text', text: 'Committed during setup.' }],
          toolCalls: [],
        },
      });
      initializing.onStreamPart({
        turnId: 7,
        step: 2,
        block: 0,
        part: { type: 'text', text: 'Live tail.' },
      });
      expect(emitted.filter((update) => update.update.sessionUpdate === 'agent_message_chunk')).toEqual(
        [],
      );

      releaseSetup();
      await loading;

      const texts = emitted
        .filter((update) => update.update.sessionUpdate === 'agent_message_chunk')
        .map((update) => (update.update as { content: { text: string } }).content.text);
      expect(texts).toEqual(['Committed during setup.', 'Live tail.']);
    } finally {
      releaseSetup();
      initSpy.mockRestore();
      server.getSession('session-test')?.dispose();
    }
  });

  test('retains an attached terminal when cold session setup fails', async () => {
    const disposable = { dispose: () => {} };
    const events = { on: () => disposable };
    const emitted: SessionNotification[] = [];
    const agentHandle = {
      events,
      getModel: async () => 'test-model',
      getThinking: async () => 'off',
      getContext: async () => ({ tokenCount: 0, history: [] }),
      cancel: async () => {},
    };
    const sessionHandle = {
      events,
      agent: () => agentHandle,
      interactions: { list: async () => [], respond: async () => {} },
      skills: { list: async () => [] },
      restore: async () => ({ id: 'session-test' }),
    };
    const klient = {
      session: () => sessionHandle,
      global: {
        auth: { ensureReady: async () => {} },
        config: { inspect: async () => ({ value: undefined }) },
        kosong: { listModels: async () => [] },
        sessions: { get: async () => ({ cwd: '/workspace' }) },
      },
    } as unknown as Klient;
    const unattached = new Map<string, AcpTerminalCreatedEvent>([
      ['term-1', { sessionId: 'session-test', terminalId: 'term-1', shellCommand: 'bash -lc sleep 30' }],
    ]);
    const listeners = new Set<(event: AcpTerminalCreatedEvent) => void>();
    const released: string[] = [];
    const acpConnection = {
      unattachedTerminals: (sessionId: string) =>
        [...unattached.values()].filter((event) => event.sessionId === sessionId),
      releaseTerminal: (terminalId: string) => {
        released.push(terminalId);
        unattached.delete(terminalId);
      },
      onTerminalCreated: (listener: (event: AcpTerminalCreatedEvent) => void) => {
        listeners.add(listener);
        return () => {
          listeners.delete(listener);
        };
      },
    } as unknown as IAcpConnection;
    const bus = { subscribe: () => disposable } as unknown as IEventBus;
    const conn = {
      sessionUpdate: async (update: SessionNotification) => {
        emitted.push(update);
      },
    } as unknown as AcpClient;
    let failSetup = true;
    let setupEntered = false;
    let releaseSetup!: () => void;
    const setupGate = new Promise<void>((resolve) => {
      releaseSetup = resolve;
    });
    const server = new AcpServer(conn, klient, acpConnection, {
      resolveMainAgentBus: () => bus,
      resolveMainAgentActiveTurn: () => ({
        turnId: 7,
        toolCalls: [{ toolCallId: 'bash_1', name: 'Bash', command: 'sleep 30' }],
      }),
      slashCommands: async () => {
        if (failSetup) {
          setupEntered = true;
          await setupGate;
          throw new Error('setup failed');
        }
        return [];
      },
    });
    const params = { sessionId: 'session-test', cwd: '/workspace', mcpServers: [] };
    const initSpy = vi.spyOn(AcpSession.prototype, 'init');
    try {
      const firstLoad = server.loadSession(params);
      await vi.waitFor(() => {
        expect(setupEntered).toBe(true);
      });
      const initializing = initSpy.mock.contexts[0]! as unknown as HandoffInternals;
      initializing.onToolCallStarted({
        turnId: 7,
        toolCallId: 'bash_1',
        name: 'Bash',
        args: { command: 'sleep 30' },
      });
      expect(initializing.terminalBackedCalls.get('7:bash_1')).toBe('term-1');
      expect(released).toEqual([]);

      releaseSetup();
      await expect(firstLoad).rejects.toThrow('setup failed');
      expect(released).toEqual([]);
      expect(unattached.has('term-1')).toBe(true);
      expect(server.getSession('session-test')).toBeUndefined();

      failSetup = false;
      await server.loadSession(params);
      const active = server.getSession('session-test')! as unknown as HandoffInternals;
      active.onToolCallStarted({
        turnId: 7,
        toolCallId: 'bash_1',
        name: 'Bash',
        args: { command: 'sleep 30' },
      });
      expect(released).toEqual(['term-1']);
      active.onToolResult({
        turnId: 7,
        toolCallId: 'bash_1',
        output: [{ type: 'text', text: 'done' }],
      });

      const completion = emitted
        .map((notification) => notification.update)
        .find(
          (update) =>
            update.sessionUpdate === 'tool_call_update' &&
            update.toolCallId === '7:bash_1' &&
            update.status === 'completed',
        );
      expect(completion).toEqual(
        expect.objectContaining({
          content: [{ type: 'terminal', terminalId: 'term-1' }],
        }),
      );
    } finally {
      releaseSetup();
      initSpy.mockRestore();
      server.getSession('session-test')?.dispose();
    }
  });

  test('buffers previous wrapper output while a replacement session/load awaits session setup', async () => {
    const disposable = { dispose: () => {} };
    const events = { on: () => disposable };
    const emitted: SessionNotification[] = [];
    const history = [
      {
        role: 'assistant',
        content: [{ type: 'text', text: 'Committed during setup.' }],
        toolCalls: [],
      },
    ];
    const agentHandle = {
      events,
      getModel: async () => 'test-model',
      getThinking: async () => 'off',
      getContext: async () => ({ tokenCount: 0, history }),
      cancel: async () => {},
    };
    const sessionHandle = {
      events,
      agent: () => agentHandle,
      interactions: { list: async () => [], respond: async () => {} },
      skills: { list: async () => [] },
      restore: async () => ({ id: 'session-test' }),
    };
    let blockSetup = false;
    let setupEntered = false;
    let releaseSetup!: () => void;
    const setupGate = new Promise<void>((resolve) => {
      releaseSetup = resolve;
    });
    const klient = {
      session: () => sessionHandle,
      global: {
        auth: { ensureReady: async () => {} },
        config: { inspect: async () => ({ value: undefined }) },
        kosong: { listModels: async () => [] },
        sessions: { get: async () => ({ cwd: '/workspace' }) },
      },
    } as unknown as Klient;
    const acpConnection = { onTerminalCreated: () => () => {} } as unknown as IAcpConnection;
    const bus = { subscribe: () => disposable } as unknown as IEventBus;
    const conn = {
      sessionUpdate: async (update: SessionNotification) => {
        emitted.push(update);
      },
    } as unknown as AcpClient;
    const server = new AcpServer(conn, klient, acpConnection, {
      resolveMainAgentBus: () => bus,
      slashCommands: async () => {
        if (blockSetup) {
          setupEntered = true;
          await setupGate;
        }
        return [];
      },
    });
    const params = { sessionId: 'session-test', cwd: '/workspace', mcpServers: [] };
    try {
      await server.resumeSession(params);
      const previous = server.getSession('session-test')! as unknown as HandoffInternals & {
        onStreamPart(event: unknown): void;
        onMessageAppended(event: unknown): void;
      };
      previous.agentStartedTurnId = 7;

      blockSetup = true;
      const loading = server.loadSession(params);
      await vi.waitFor(() => {
        expect(setupEntered).toBe(true);
      });
      previous.onStreamPart({
        turnId: 7,
        step: 1,
        block: 0,
        part: { type: 'text', text: 'Committed during setup.' },
      });
      previous.onMessageAppended({
        turnId: 7,
        step: 1,
        source: 'llm',
        message: {
          role: 'assistant',
          content: [{ type: 'text', text: 'Committed during setup.' }],
          toolCalls: [],
        },
      });
      previous.onStreamPart({
        turnId: 7,
        step: 2,
        block: 0,
        part: { type: 'text', text: 'Live tail.' },
      });
      expect(emitted.filter((update) => update.update.sessionUpdate === 'agent_message_chunk')).toEqual(
        [],
      );

      releaseSetup();
      await loading;

      const texts = emitted
        .filter((update) => update.update.sessionUpdate === 'agent_message_chunk')
        .map((update) => (update.update as { content: { text: string } }).content.text);
      expect(texts).toEqual(['Committed during setup.', 'Live tail.']);
    } finally {
      releaseSetup();
      server.getSession('session-test')?.dispose();
    }
  });

  test('buffers previous wrapper output while a replacement session/load awaits restore', async () => {
    const disposable = { dispose: () => {} };
    const events = { on: () => disposable };
    const emitted: SessionNotification[] = [];
    const history = [
      {
        role: 'assistant',
        content: [{ type: 'text', text: 'Committed during restore.' }],
        toolCalls: [],
      },
    ];
    const agentHandle = {
      events,
      getModel: async () => 'test-model',
      getThinking: async () => 'off',
      getContext: async () => ({ tokenCount: 0, history }),
      cancel: async () => {},
    };
    let blockRestore = false;
    let failRestore = false;
    let restoreEntered = false;
    let releaseRestore = (): void => {};
    const sessionHandle = {
      events,
      agent: () => agentHandle,
      interactions: { list: async () => [], respond: async () => {} },
      skills: { list: async () => [] },
      restore: async () => {
        if (blockRestore) {
          restoreEntered = true;
          await new Promise<void>((resolve) => {
            releaseRestore = resolve;
          });
        }
        if (failRestore) throw new Error('restore failed');
        return { id: 'session-test' };
      },
    };
    const klient = {
      session: () => sessionHandle,
      global: {
        auth: { ensureReady: async () => {} },
        config: { inspect: async () => ({ value: undefined }) },
        kosong: { listModels: async () => [] },
        sessions: { get: async () => ({ cwd: '/workspace' }) },
      },
    } as unknown as Klient;
    const acpConnection = { onTerminalCreated: () => () => {} } as unknown as IAcpConnection;
    const bus = { subscribe: () => disposable } as unknown as IEventBus;
    const conn = {
      sessionUpdate: async (update: SessionNotification) => {
        emitted.push(update);
      },
    } as unknown as AcpClient;
    const server = new AcpServer(conn, klient, acpConnection, {
      resolveMainAgentBus: () => bus,
      slashCommands: async () => [],
    });
    const params = { sessionId: 'session-test', cwd: '/workspace', mcpServers: [] };
    const chunkTexts = () => emitted
      .filter((update) => update.update.sessionUpdate === 'agent_message_chunk')
      .map((update) => (update.update as { content: { text: string } }).content.text);
    try {
      await server.resumeSession(params);
      const previous = server.getSession('session-test')! as unknown as HandoffInternals & {
        onStreamPart(event: unknown): void;
        onMessageAppended(event: unknown): void;
      };
      previous.agentStartedTurnId = 7;

      blockRestore = true;
      const loading = server.loadSession(params);
      await vi.waitFor(() => {
        expect(restoreEntered).toBe(true);
      });
      previous.onStreamPart({
        turnId: 7,
        step: 1,
        block: 0,
        part: { type: 'text', text: 'Committed during restore.' },
      });
      previous.onMessageAppended({
        turnId: 7,
        step: 1,
        source: 'llm',
        message: {
          role: 'assistant',
          content: [{ type: 'text', text: 'Committed during restore.' }],
          toolCalls: [],
        },
      });
      previous.onStreamPart({
        turnId: 7,
        step: 2,
        block: 0,
        part: { type: 'text', text: 'Live tail.' },
      });
      expect(chunkTexts()).toEqual([]);

      releaseRestore();
      await loading;
      expect(chunkTexts()).toEqual(['Committed during restore.', 'Live tail.']);

      emitted.length = 0;
      restoreEntered = false;
      failRestore = true;
      const failing = server.loadSession(params);
      const observedFailure = failing.catch((error: unknown) => error);
      await vi.waitFor(() => {
        expect(restoreEntered).toBe(true);
      });
      const current = server.getSession('session-test')! as unknown as HandoffInternals & {
        onStreamPart(event: unknown): void;
      };
      current.onStreamPart({
        turnId: 7,
        step: 3,
        block: 0,
        part: { type: 'text', text: 'Before restore failure.' },
      });
      expect(chunkTexts()).toEqual([]);
      releaseRestore();
      await expect(observedFailure).resolves.toBeInstanceOf(Error);
      await expect(failing).rejects.toThrow('restore failed');
      expect(chunkTexts()).toEqual(['Before restore failure.']);
      expect(server.getSession('session-test')).toBe(current);
    } finally {
      releaseRestore();
      server.getSession('session-test')?.dispose();
    }
  });

  test('deduplicates content-only assistant commits observed by both wrappers during replacement load setup', async () => {
    const disposable = { dispose: () => {} };
    const events = { on: () => disposable };
    const emitted: SessionNotification[] = [];
    const history = [
      {
        role: 'assistant',
        content: [{ type: 'text', text: 'Committed during setup.' }],
        toolCalls: [],
      },
    ];
    const agentHandle = {
      events,
      getModel: async () => 'test-model',
      getThinking: async () => 'off',
      getContext: async () => ({ tokenCount: 0, history }),
      cancel: async () => {},
    };
    const sessionHandle = {
      events,
      agent: () => agentHandle,
      interactions: { list: async () => [], respond: async () => {} },
      skills: { list: async () => [] },
      restore: async () => ({ id: 'session-test' }),
    };
    let blockSetup = false;
    let setupEntered = false;
    let releaseSetup!: () => void;
    const setupGate = new Promise<void>((resolve) => {
      releaseSetup = resolve;
    });
    const klient = {
      session: () => sessionHandle,
      global: {
        auth: { ensureReady: async () => {} },
        config: { inspect: async () => ({ value: undefined }) },
        kosong: { listModels: async () => [] },
        sessions: { get: async () => ({ cwd: '/workspace' }) },
      },
    } as unknown as Klient;
    const acpConnection = { onTerminalCreated: () => () => {} } as unknown as IAcpConnection;
    const bus = { subscribe: () => disposable } as unknown as IEventBus;
    const conn = {
      sessionUpdate: async (update: SessionNotification) => {
        emitted.push(update);
      },
    } as unknown as AcpClient;
    const server = new AcpServer(conn, klient, acpConnection, {
      resolveMainAgentBus: () => bus,
      slashCommands: async () => {
        if (blockSetup) {
          setupEntered = true;
          await setupGate;
        }
        return [];
      },
    });
    const params = { sessionId: 'session-test', cwd: '/workspace', mcpServers: [] };
    const initSpy = vi.spyOn(AcpSession.prototype, 'init');
    try {
      await server.resumeSession(params);
      const previous = server.getSession('session-test')! as unknown as HandoffInternals & {
        onStreamPart(event: unknown): void;
        onMessageAppended(event: unknown): void;
      };
      previous.agentStartedTurnId = 7;

      blockSetup = true;
      const loading = server.loadSession(params);
      await vi.waitFor(() => {
        expect(setupEntered).toBe(true);
      });
      const replacement = initSpy.mock.contexts.at(-1)! as unknown as HandoffInternals & {
        onStreamPart(event: unknown): void;
        onMessageAppended(event: unknown): void;
      };
      const textChunk = {
        turnId: 7,
        step: 1,
        block: 0,
        part: { type: 'text', text: 'Committed during setup.' },
      };
      const appended = {
        turnId: 7,
        step: 1,
        source: 'llm',
        message: {
          role: 'assistant',
          content: [{ type: 'text', text: 'Committed during setup.' }],
          toolCalls: [],
        },
      };
      const tailChunk = {
        turnId: 7,
        step: 2,
        block: 0,
        part: { type: 'text', text: 'Live tail.' },
      };
      for (const wrapper of [previous, replacement]) {
        wrapper.onStreamPart(textChunk);
        wrapper.onMessageAppended(appended);
        wrapper.onStreamPart(tailChunk);
      }
      expect(emitted.filter((update) => update.update.sessionUpdate === 'agent_message_chunk')).toEqual(
        [],
      );

      releaseSetup();
      await loading;

      const texts = emitted
        .filter((update) => update.update.sessionUpdate === 'agent_message_chunk')
        .map((update) => (update.update as { content: { text: string } }).content.text);
      expect(texts).toEqual(['Committed during setup.', 'Live tail.']);
    } finally {
      releaseSetup();
      initSpy.mockRestore();
      server.getSession('session-test')?.dispose();
    }
  });

  test('flushes previous wrapper buffered output when replacement session/load setup fails', async () => {
    const disposable = { dispose: () => {} };
    const events = { on: () => disposable };
    const emitted: SessionNotification[] = [];
    const agentHandle = {
      events,
      getModel: async () => 'test-model',
      getThinking: async () => 'off',
      getContext: async () => ({ tokenCount: 0, history: [] }),
      cancel: async () => {},
    };
    const sessionHandle = {
      events,
      agent: () => agentHandle,
      interactions: { list: async () => [], respond: async () => {} },
      skills: { list: async () => [] },
      restore: async () => ({ id: 'session-test' }),
    };
    let blockSetup = false;
    let setupEntered = false;
    let releaseSetup!: () => void;
    const setupGate = new Promise<void>((resolve) => {
      releaseSetup = resolve;
    });
    const klient = {
      session: () => sessionHandle,
      global: {
        auth: { ensureReady: async () => {} },
        config: { inspect: async () => ({ value: undefined }) },
        kosong: { listModels: async () => [] },
        sessions: { get: async () => ({ cwd: '/workspace' }) },
      },
    } as unknown as Klient;
    const acpConnection = { onTerminalCreated: () => () => {} } as unknown as IAcpConnection;
    const bus = { subscribe: () => disposable } as unknown as IEventBus;
    const conn = {
      sessionUpdate: async (update: SessionNotification) => {
        emitted.push(update);
      },
    } as unknown as AcpClient;
    const server = new AcpServer(conn, klient, acpConnection, {
      resolveMainAgentBus: () => bus,
      slashCommands: async () => {
        if (blockSetup) {
          setupEntered = true;
          await setupGate;
          throw new Error('setup failed');
        }
        return [];
      },
    });
    const params = { sessionId: 'session-test', cwd: '/workspace', mcpServers: [] };
    try {
      await server.resumeSession(params);
      const initial = server.getSession('session-test')!;
      const previous = initial as unknown as HandoffInternals & {
        onStreamPart(event: unknown): void;
      };
      previous.agentStartedTurnId = 7;

      blockSetup = true;
      const loading = server.loadSession(params);
      await vi.waitFor(() => {
        expect(setupEntered).toBe(true);
      });
      previous.onStreamPart({
        turnId: 7,
        step: 1,
        block: 0,
        part: { type: 'text', text: 'Kept live on failure.' },
      });
      expect(emitted.filter((update) => update.update.sessionUpdate === 'agent_message_chunk')).toEqual(
        [],
      );

      releaseSetup();
      await expect(loading).rejects.toThrow('setup failed');

      expect(server.getSession('session-test')).toBe(initial);
      const texts = emitted
        .filter((update) => update.update.sessionUpdate === 'agent_message_chunk')
        .map((update) => (update.update as { content: { text: string } }).content.text);
      expect(texts).toEqual(['Kept live on failure.']);
    } finally {
      releaseSetup();
      server.getSession('session-test')?.dispose();
    }
  });

  test('serializes history replay with reattachment so an overlapping resume keeps buffered live output', async () => {
    const disposable = { dispose: () => {} };
    const events = { on: () => disposable };
    const emitted: SessionNotification[] = [];
    let restoreCalls = 0;
    const agentHandle = {
      events,
      getModel: async () => 'test-model',
      getThinking: async () => 'off',
      getContext: async () => ({
        tokenCount: 0,
        history: [
          { role: 'assistant', content: [{ type: 'text', text: 'Earlier reply.' }], toolCalls: [] },
        ],
      }),
      cancel: async () => {},
    };
    const sessionHandle = {
      events,
      agent: () => agentHandle,
      interactions: { list: async () => [], respond: async () => {} },
      skills: { list: async () => [] },
      restore: async () => {
        restoreCalls += 1;
        return { id: 'session-test' };
      },
    };
    let resolveSummary!: (value: { cwd: string }) => void;
    let summaryRequested = false;
    const summaryGate = new Promise<{ cwd: string }>((resolve) => {
      resolveSummary = resolve;
    });
    const klient = {
      session: () => sessionHandle,
      global: {
        auth: { ensureReady: async () => {} },
        config: { inspect: async () => ({ value: undefined }) },
        kosong: { listModels: async () => [] },
        sessions: {
          get: async () => {
            summaryRequested = true;
            return summaryGate;
          },
        },
      },
    } as unknown as Klient;
    const acpConnection = { onTerminalCreated: () => () => {} } as unknown as IAcpConnection;
    const bus = { subscribe: () => disposable } as unknown as IEventBus;
    const conn = {
      sessionUpdate: async (update: SessionNotification) => {
        emitted.push(update);
      },
    } as unknown as AcpClient;
    const server = new AcpServer(conn, klient, acpConnection, {
      resolveMainAgentBus: () => bus,
    });
    const params = { sessionId: 'session-test', cwd: '/workspace', mcpServers: [] };
    await server.resumeSession(params);
    expect(restoreCalls).toBe(1);

    const loading = server.loadSession(params);
    await vi.waitFor(() => {
      expect(summaryRequested).toBe(true);
    });
    expect(restoreCalls).toBe(2);
    const replaying = server.getSession('session-test')! as unknown as HandoffInternals & {
      onStreamPart(event: unknown): void;
    };
    replaying.agentStartedTurnId = 7;

    const resumed = server.resumeSession(params);
    await Promise.resolve();
    await Promise.resolve();
    expect(restoreCalls).toBe(2);

    replaying.onStreamPart({
      turnId: 7,
      step: 1,
      block: 0,
      part: { type: 'text', text: 'Buffered live tail.' },
    });
    resolveSummary({ cwd: '/workspace' });
    await Promise.all([loading, resumed]);

    expect(restoreCalls).toBe(3);
    const texts = emitted
      .filter((update) => update.update.sessionUpdate === 'agent_message_chunk')
      .map((update) => (update.update as { content: { text: string } }).content.text);
    expect(texts).toEqual(['Earlier reply.', 'Buffered live tail.']);
    const active = server.getSession('session-test')! as unknown as HandoffInternals;
    expect(active).not.toBe(replaying);
    expect(active.agentStartedTurnId).toBe(7);
    server.getSession('session-test')?.dispose();
  });

  test('buffers an autonomous turn that streams and finishes while a cold session/resume awaits restore', { timeout: 30_000 }, async ({ model, testHome }) => {
    model.script(say('Finished during restore.'));
    await model.listen();
    const config = fakeModelConfig(model);
    await writeKimiConfig(testHome.dataDir, config);
    const client = await createTestClient({ homeDir: testHome.dataDir });
    let restoreEntered!: () => void;
    let releaseRestore!: () => void;
    const restoreStarted = new Promise<void>((resolve) => { restoreEntered = resolve; });
    const restoreGate = new Promise<void>((resolve) => { releaseRestore = resolve; });
    const originalSession = client.server.klient.session.bind(client.server.klient);
    let armRestoreGate = false;
    const sessionSpy = vi.spyOn(client.server.klient, 'session').mockImplementation((id: string) => {
      const handle = originalSession(id);
      if (!armRestoreGate) return handle;
      return {
        ...handle,
        restore: async (opts?: Parameters<SessionHandle['restore']>[0]) => {
          restoreEntered();
          await restoreGate;
          return handle.restore(opts);
        },
      };
    });
    try {
      await client.send('initialize', { protocolVersion: 1, clientCapabilities: {} });
      const meta = await client.server.klient.global.sessions.create({
        workDir: testHome.workspace,
        environmentId: 'local',
      });
      const sessionId = meta.id;
      await client.server.klient.session(sessionId).restore();
      await client.server.klient.session(sessionId).agent('main').setModel(config.defaultModel!);
      const loop = getLiveSessionById(client.server.core.accessor, sessionId)
        ?.accessor.get(IAgentLifecycleService)
        .handleOf('main')
        ?.accessor.get(IAgentLoopService);
      await loop?.ready();

      armRestoreGate = true;
      const resuming = client.send('session/resume', { sessionId, cwd: testHome.workspace, mcpServers: [] });
      await restoreStarted;
      await startCronTurn(client, sessionId, 'job-during-cold-restore', 'Run while restore waits.');
      await loop?.settled();
      expect(agentText(client, sessionId)).toBe('');

      releaseRestore();
      await resuming;
      expect(agentText(client, sessionId)).toBe('Finished during restore.');
    } finally {
      releaseRestore();
      sessionSpy.mockRestore();
      await client.close();
    }
  });

  test('bridges approvals after cold session/resume restores a persisted session', { timeout: 30_000 }, async ({ model, testHome }) => {
    model.script(
      call('Bash', { command: 'printf approved > cold-restore-approval.txt' }, { id: 'cold_restore_bash' }),
      say('Cold restore approval handled.'),
    );
    await model.listen();
    await writeKimiConfig(testHome.dataDir, fakeModelConfig(model));

    const first = await createTestClient({ homeDir: testHome.dataDir });
    let sessionId!: string;
    try {
      await first.send('initialize', { protocolVersion: 1, clientCapabilities: {} });
      const created = (await first.send('session/new', {
        cwd: testHome.workspace,
        mcpServers: [],
      })) as { sessionId: string };
      sessionId = created.sessionId;
    } finally {
      await first.close();
    }

    const restarted = await createTestClient({ homeDir: testHome.dataDir });
    try {
      const permissionRequests: unknown[] = [];
      let answerPermission!: (response: unknown) => void;
      restarted.onRequest('session/request_permission', (params) => {
        permissionRequests.push(params);
        return new Promise((resolve) => {
          answerPermission = resolve;
        });
      });
      await restarted.send('initialize', { protocolVersion: 1, clientCapabilities: {} });
      expect(getLiveSessionById(restarted.server.core.accessor, sessionId)).toBeUndefined();
      await restarted.send('session/resume', { sessionId, cwd: testHome.workspace, mcpServers: [] });

      const prompting = promptAnswer(restarted, sessionId, 'Write the approval probe.');
      await expect.poll(() => permissionRequests, { timeout: 10_000 }).toHaveLength(1);
      answerPermission({ outcome: { outcome: 'selected', optionId: 'approve_once' } });
      await expect(prompting).resolves.toEqual({ result: { stopReason: 'end_turn' } });
      expect(agentText(restarted, sessionId)).toBe('Cold restore approval handled.');
    } finally {
      await restarted.close();
    }
  });

  test('gates direct skills and mode updates until setup succeeds and while a replacement is muted', async () => {
    const disposable = { dispose: () => {} };
    const handlers = new Map<string, Set<(event: unknown) => void>>();
    const events = {
      on: (type: string, handler: (event: unknown) => void) => {
        const set = handlers.get(type) ?? new Set();
        set.add(handler);
        handlers.set(type, set);
        return { dispose: () => { set.delete(handler); } };
      },
    };
    const emitEvent = (type: string, event: unknown = {}): void => {
      for (const handler of handlers.get(type) ?? []) handler(event);
    };
    const emitted: SessionNotification[] = [];
    const agentHandle = {
      events,
      getModel: async () => 'test-model',
      getThinking: async () => 'off',
      cancel: vi.fn(async () => {}),
    };
    const sessionHandle = {
      events,
      agent: () => agentHandle,
      interactions: { list: async () => [], respond: async () => {} },
      skills: { list: async () => [] },
      restore: async () => ({ id: 'session-test' }),
    };
    const klient = {
      session: () => sessionHandle,
      global: {
        auth: { ensureReady: async () => {} },
        config: { inspect: async () => ({ value: undefined }) },
        kosong: { listModels: async () => [] },
      },
    } as unknown as Klient;
    const acpConnection = { onTerminalCreated: () => () => {} } as unknown as IAcpConnection;
    const bus = { subscribe: () => disposable } as unknown as IEventBus;
    const conn = {
      sessionUpdate: async (update: SessionNotification) => {
        emitted.push(update);
      },
    } as unknown as AcpClient;
    let mode: 'default' | 'plan' | 'auto' = 'default';
    let failNextSetup = true;
    let setupEntered = false;
    let releaseSetup!: () => void;
    let setupGate = Promise.resolve();
    const server = new AcpServer(conn, klient, acpConnection, {
      resolveMainAgentBus: () => bus,
      resolveSessionMode: () => mode,
      slashCommands: async () => {
        setupEntered = true;
        await setupGate;
        if (failNextSetup) throw new Error('setup failed');
        return [];
      },
    });
    const params = { sessionId: 'session-test', cwd: '/workspace', mcpServers: [] };
    try {
      await expect(server.resumeSession(params)).rejects.toThrow('setup failed');
      emitted.length = 0;

      setupEntered = false;
      setupGate = new Promise<void>((resolve) => { releaseSetup = resolve; });
      const failing = server.resumeSession(params);
      const observed = failing.catch((error: unknown) => error);
      await vi.waitFor(() => {
        expect(setupEntered).toBe(true);
      });
      mode = 'plan';
      emitEvent('agent.status.updated', { planMode: true });
      emitEvent('skills.changed');
      await Promise.resolve();
      await Promise.resolve();
      expect(emitted).toEqual([]);
      releaseSetup();
      await expect(observed).resolves.toBeInstanceOf(Error);
      await Promise.resolve();
      expect(emitted).toEqual([]);

      failNextSetup = false;
      setupEntered = false;
      setupGate = new Promise<void>((resolve) => { releaseSetup = resolve; });
      const succeeding = server.resumeSession(params);
      await vi.waitFor(() => {
        expect(setupEntered).toBe(true);
      });
      mode = 'auto';
      emitEvent('agent.status.updated', { planMode: false });
      emitEvent('skills.changed');
      expect(emitted).toEqual([]);
      releaseSetup();
      await succeeding;
      const kinds = emitted.map((item) => item.update.sessionUpdate);
      expect(kinds).toContain('current_mode_update');
      expect(kinds).toContain('config_option_update');
      expect(kinds).toContain('available_commands_update');

      await vi.waitFor(() => {
        expect(
          emitted.filter((item) => item.update.sessionUpdate === 'available_commands_update'),
        ).toHaveLength(2);
      });
      emitted.length = 0;
      setupEntered = false;
      setupGate = new Promise<void>((resolve) => { releaseSetup = resolve; });
      const replacing = server.resumeSession(params);
      await vi.waitFor(() => {
        expect(setupEntered).toBe(true);
      });
      mode = 'plan';
      emitEvent('agent.status.updated', { planMode: true });
      emitEvent('skills.changed');
      await vi.waitFor(() => {
        const kinds = emitted.map((item) => item.update.sessionUpdate);
        expect(kinds.filter((kind) => kind === 'config_option_update')).toHaveLength(1);
        expect(kinds.filter((kind) => kind === 'available_commands_update')).toHaveLength(1);
      });
      releaseSetup();
      await replacing;
      await vi.waitFor(() => {
        expect(
          emitted.filter((item) => item.update.sessionUpdate === 'available_commands_update'),
        ).toHaveLength(2);
      });
    } finally {
      releaseSetup();
      server.getSession('session-test')?.dispose();
    }
  });

  test('does not bind an older turn running detached terminal to a cold-seeded Bash call', { timeout: 30_000 }, async ({ model, testHome }) => {
    const command = "printf 'same\\n'";
    model.script(
      call('Bash', { command, run_in_background: true, description: 'older background' }, { id: 'older_detached_bash' }),
      say('Background started.'),
      call('Bash', { command }, { id: 'current_foreground_bash' }),
      say('Foreground finished.'),
    );
    await model.listen();
    const config = fakeModelConfig(model);
    await writeKimiConfig(testHome.dataDir, mergeKimiConfig(config, { defaultPermissionMode: 'auto' }));
    const client = await createTestClient({ homeDir: testHome.dataDir });
    let releaseOldExit!: () => void;
    let releaseCurrentExit!: () => void;
    const oldExitGate = new Promise<void>((resolve) => { releaseOldExit = resolve; });
    const currentExitGate = new Promise<void>((resolve) => { releaseCurrentExit = resolve; });
    const createdIds: string[] = [];
    client.onRequest('terminal/create', () => {
      const id = createdIds.length === 0 ? 'term-old' : 'term-current';
      createdIds.push(id);
      return { terminalId: id };
    });
    client.onRequest('terminal/output', () => ({ output: 'same\n', truncated: false }));
    client.onRequest('terminal/wait_for_exit', (params) => {
      const { terminalId } = params as { terminalId: string };
      return (terminalId === 'term-old' ? oldExitGate : currentExitGate).then(() => ({ exitCode: 0, signal: null }));
    });
    client.onRequest('terminal/kill', () => ({}));
    client.onRequest('terminal/release', () => ({}));
    try {
      await client.send('initialize', { protocolVersion: 1, clientCapabilities: { terminal: true } });
      const meta = await client.server.klient.global.sessions.create({
        workDir: testHome.workspace,
        environmentId: 'local',
      });
      const sessionId = meta.id;
      await client.server.klient.session(sessionId).restore();
      const agentHandle = client.server.klient.session(sessionId).agent('main');
      await agentHandle.setModel(config.defaultModel!);
      const loop = getLiveSessionById(client.server.core.accessor, sessionId)
        ?.accessor.get(IAgentLifecycleService)
        .handleOf('main')
        ?.accessor.get(IAgentLoopService);
      await agentHandle.prompt({ input: [{ type: 'text', text: 'Start the background command.' }] });
      await loop?.settled();

      await startCronTurn(client, sessionId, 'job-same-command', 'Run the foreground command.');
      await expect.poll(() => {
        const active = loop?.snapshot().turn?.activeToolCalls ?? [];
        return createdIds.length === 2 && active.some((tool) => tool.toolCallId === 'current_foreground_bash');
      }).toBe(true);

      await client.send('session/resume', { sessionId, cwd: testHome.workspace, mcpServers: [] });
      type ToolUpdate = Extract<SessionNotification['update'], { sessionUpdate: 'tool_call' | 'tool_call_update' }>;
      const attachedUpdates = () => client.sessionUpdates()
        .map(({ params }) => (params as SessionNotification).update)
        .filter((update): update is ToolUpdate =>
          update.sessionUpdate === 'tool_call_update' &&
          update.toolCallId.endsWith(':current_foreground_bash') &&
          update.content?.some((item) => item.type === 'terminal') === true,
        );
      expect(attachedUpdates()[0]?.content).toEqual([{ type: 'terminal', terminalId: 'term-current' }]);

      releaseCurrentExit();
      await expect.poll(() => agentText(client, sessionId)).toContain('Foreground finished.');
      expect(attachedUpdates().at(-1)).toMatchObject({
        status: 'completed',
        content: [{ type: 'terminal', terminalId: 'term-current' }],
      });
    } finally {
      releaseOldExit();
      releaseCurrentExit();
      await client.close();
    }
  });

  test('reattaches to an in-flight tower inbox wake turn so a cold session/resume can cancel it', { timeout: 30_000 }, async ({ model, testHome }) => {
    model.script(held('tower_wake', say('Wake finished.')));
    await model.listen();
    const config = fakeModelConfig(model);
    await writeKimiConfig(testHome.dataDir, config);
    const client = await createTestClient({ homeDir: testHome.dataDir });
    try {
      await client.send('initialize', { protocolVersion: 1, clientCapabilities: {} });
      const meta = await client.server.klient.global.sessions.create({
        workDir: testHome.workspace,
        environmentId: 'local',
      });
      const sessionId = meta.id;
      await client.server.klient.session(sessionId).restore();
      await client.server.klient.session(sessionId).agent('main').setModel(config.defaultModel!);
      const loop = getLiveSessionById(client.server.core.accessor, sessionId)
        ?.accessor.get(IAgentLifecycleService)
        .handleOf('main')
        ?.accessor.get(IAgentLoopService);
      await loop?.ready();
      loop?.notify({
        message: {
          role: 'user',
          content: [{ type: 'text', text: '[tower inbox] check new messages' }],
          origin: { kind: 'injection', variant: 'tower_inbox' },
        },
      });
      await model.hold('tower_wake').reached();

      await client.send('session/resume', { sessionId, cwd: testHome.workspace, mcpServers: [] });
      client.notify('session/cancel', { sessionId });
      await expect.poll(() => model.requests('main')[0]?.state).toBe('aborted');
      await loop?.settled();
    } finally {
      model.hold('tower_wake').release();
      await client.close();
    }
  });

  test('preempts an in-flight tower inbox wake turn after a cold session/resume when the editor prompts', { timeout: 30_000 }, async ({ model, testHome }) => {
    model.script(
      held('tower_wake_preempt', say('Wake finished.')),
      say('Editor answer.'),
    );
    await model.listen();
    const config = fakeModelConfig(model);
    await writeKimiConfig(testHome.dataDir, config);
    const client = await createTestClient({ homeDir: testHome.dataDir });
    try {
      await client.send('initialize', { protocolVersion: 1, clientCapabilities: {} });
      const meta = await client.server.klient.global.sessions.create({
        workDir: testHome.workspace,
        environmentId: 'local',
      });
      const sessionId = meta.id;
      await client.server.klient.session(sessionId).restore();
      await client.server.klient.session(sessionId).agent('main').setModel(config.defaultModel!);
      const loop = getLiveSessionById(client.server.core.accessor, sessionId)
        ?.accessor.get(IAgentLifecycleService)
        .handleOf('main')
        ?.accessor.get(IAgentLoopService);
      await loop?.ready();
      loop?.notify({
        message: {
          role: 'user',
          content: [{ type: 'text', text: '[tower inbox] check new messages' }],
          origin: { kind: 'injection', variant: 'tower_inbox' },
        },
      });
      await model.hold('tower_wake_preempt').reached();

      await client.send('session/resume', { sessionId, cwd: testHome.workspace, mcpServers: [] });
      expect(await promptAnswer(client, sessionId, 'Take over from the editor.')).toEqual({
        result: { stopReason: 'end_turn' },
      });
      expect(model.requests('main')[0]?.state).toBe('aborted');
      expect(model.requests('main')[1]?.texts('user').join('\n')).toContain('Take over from the editor.');
      expect(agentText(client, sessionId)).toContain('Editor answer.');
    } finally {
      model.hold('tower_wake_preempt').release();
      await client.close();
    }
  });
});

interface HandoffInternals {
  agentStartedTurnId?: number;
  agentStartedToolCallIds: Set<string>;
  seededToolCalls: Map<string, string>;
  seededOutputOffsets: Set<string>;
  toolCallStreamArgs: Map<string, { args: string }>;
  bashCallsAwaitingTerminal: Map<string, string>;
  terminalBackedCalls: Map<string, string>;
  terminalsAwaitingCall: AcpTerminalCreatedEvent[];
  liveOutput: LiveToolOutput;
  onToolCallStarted(event: unknown): void;
  onToolCallDelta(event: unknown): void;
  onToolUpdated(event: unknown): void;
  onToolResult(event: unknown): void;
  onTurnEnded(event: unknown): void;
}

describe('agent-started turn handoff', () => {
  function handoffSession(): AcpSession {
    const session = Object.create(AcpSession.prototype) as AcpSession;
    const handle = {
      events: { on: () => ({ dispose: () => {} }) },
      interactions: { list: async () => [], respond: async () => {} },
    } as unknown as SessionHandle;
    const conn = { sessionUpdate: async () => {} } as unknown as AcpClient;
    Object.assign(session as unknown as Record<string, unknown>, {
      sessionId: 'session-test',
      conn,
      skills: [],
      hostCommands: [],
      klient: { global: { kosong: { listModels: async () => [] } } },
      pendingPromptAborts: new Set(),
      agentStartedTurnWaiters: new Set(),
      subscriptions: [],
      replayAppendedMessages: [],
      replayToolCallTurnIds: new Map(),
      agentStartedToolCallIds: new Set(),
      seededToolCalls: new Map(),
      seededOutputOffsets: new Set(),
      streamToolIds: new Map(),
      toolCallStreamArgs: new Map(),
      toolStatuses: new Map(),
      toolLocations: new Map(),
      bashCallsAwaitingTerminal: new Map(),
      terminalBackedCalls: new Map(),
      terminalsAwaitingCall: [],
      liveOutput: new LiveToolOutput(() => {}),
      interactionBridge: new AcpInteractionBridge(conn, handle, 'session-test'),
    });
    return session;
  }

  test('drops terminals already attached by the previous wrapper from the replacement queue', () => {
    const previous = handoffSession() as unknown as HandoffInternals;
    const next = handoffSession() as unknown as HandoffInternals;
    previous.agentStartedTurnId = 1;
    previous.terminalBackedCalls.set('1:first', 'term-1');
    next.terminalsAwaitingCall.push(
      { sessionId: 'session-test', terminalId: 'term-1', shellCommand: 'bash -lc echo same' },
      { sessionId: 'session-test', terminalId: 'term-2', shellCommand: 'bash -lc echo other' },
    );

    (previous as unknown as AcpSession).transferAgentStartedTurnTo(next as unknown as AcpSession);
    next.onToolCallStarted({
      turnId: 1,
      toolCallId: 'second',
      name: 'Bash',
      args: { command: 'echo same' },
    });

    expect(next.terminalBackedCalls.get('1:first')).toBe('term-1');
    expect(next.terminalBackedCalls.has('1:second')).toBe(false);
    expect(next.terminalsAwaitingCall.map((terminal) => terminal.terminalId)).toEqual(['term-2']);
  });

  test('deduplicates unmatched terminals observed by both wrappers during handoff', () => {
    const previous = handoffSession() as unknown as HandoffInternals;
    const next = handoffSession() as unknown as HandoffInternals;
    previous.agentStartedTurnId = 1;
    const terminal: AcpTerminalCreatedEvent = {
      sessionId: 'session-test',
      terminalId: 'term-shared',
      shellCommand: 'bash -lc echo same',
    };
    previous.terminalsAwaitingCall.push(terminal);
    next.terminalsAwaitingCall.push(terminal);

    (previous as unknown as AcpSession).transferAgentStartedTurnTo(next as unknown as AcpSession);
    expect(next.terminalsAwaitingCall.map((entry) => entry.terminalId)).toEqual(['term-shared']);

    next.onToolCallStarted({
      turnId: 1,
      toolCallId: 'first',
      name: 'Bash',
      args: { command: 'echo same' },
    });
    next.onToolCallStarted({
      turnId: 1,
      toolCallId: 'second',
      name: 'Bash',
      args: { command: 'echo same' },
    });

    expect(next.terminalBackedCalls.get('1:first')).toBe('term-shared');
    expect(next.terminalBackedCalls.has('1:second')).toBe(false);
    expect(next.terminalsAwaitingCall).toHaveLength(0);
  });

  test('keeps an autonomous turn captured by the replacement wrapper when the previous wrapper was idle', () => {
    const previous = handoffSession() as unknown as HandoffInternals;
    const next = handoffSession() as unknown as HandoffInternals;
    next.agentStartedTurnId = 9;
    next.agentStartedToolCallIds.add('live_call');

    (previous as unknown as AcpSession).transferAgentStartedTurnTo(next as unknown as AcpSession);

    expect(next.agentStartedTurnId).toBe(9);
    expect([...next.agentStartedToolCallIds]).toEqual(['live_call']);
  });

  test('clears replacement restore seeds for tool calls already emitted by the previous wrapper', () => {
    const previous = handoffSession() as unknown as HandoffInternals;
    const emitted: SessionNotification[] = [];
    const next = handoffSession() as unknown as HandoffInternals & {
      conn: { sessionUpdate(update: SessionNotification): Promise<void> };
    };
    next.conn = {
      sessionUpdate: async (update) => {
        emitted.push(update);
      },
    };
    previous.agentStartedTurnId = 7;
    previous.onToolCallStarted({
      turnId: 7,
      toolCallId: 'already_shown',
      name: 'Bash',
      args: { command: 'sleep 1' },
    });
    next.agentStartedTurnId = 7;
    next.seededToolCalls.set('7:already_shown', 'Bash');
    next.seededToolCalls.set('7:not_shown_yet', 'Read');

    (previous as unknown as AcpSession).transferAgentStartedTurnTo(next as unknown as AcpSession);

    expect(next.seededToolCalls.has('7:already_shown')).toBe(false);
    expect(next.seededToolCalls.get('7:not_shown_yet')).toBe('Read');

    next.onToolResult({
      turnId: 7,
      toolCallId: 'already_shown',
      output: [{ type: 'text', text: 'done' }],
    });

    expect(emitted.map((notification) => notification.update)).toEqual([
      expect.objectContaining({
        sessionUpdate: 'tool_call_update',
        toolCallId: '7:already_shown',
        status: 'completed',
      }),
    ]);
  });

  test('correlates tool calls that start or finish while session/load reads context history', async () => {
    const emitted: SessionNotification[] = [];
    const session = handoffSession() as unknown as HandoffInternals & {
      agent: { getContext(): Promise<{ history: unknown[]; tokenCount: number }> };
      conn: { sessionUpdate(update: SessionNotification): Promise<void> };
      replayHistory(cwd?: string): Promise<void>;
    };
    session.agentStartedTurnId = 7;
    session.conn = {
      sessionUpdate: async (update) => {
        emitted.push(update);
      },
    };
    session.agent = {
      getContext: async () => {
        session.onToolCallStarted({
          turnId: 7,
          toolCallId: 'started_during_read',
          name: 'Bash',
          args: { command: 'sleep 1' },
        });
        session.onToolCallStarted({
          turnId: 7,
          toolCallId: 'finished_during_read',
          name: 'Read',
          args: { path: 'a.ts' },
        });
        session.onToolResult({
          turnId: 7,
          toolCallId: 'finished_during_read',
          output: [{ type: 'text', text: 'file body' }],
        });
        return {
          tokenCount: 0,
          history: [
            {
              role: 'assistant',
              content: [],
              toolCalls: [
                { type: 'function', id: 'started_during_read', name: 'Bash', arguments: '{"command":"sleep 1"}' },
                { type: 'function', id: 'finished_during_read', name: 'Read', arguments: '{"path":"a.ts"}' },
              ],
            },
            {
              role: 'tool',
              toolCallId: 'finished_during_read',
              content: [{ type: 'text', text: 'file body' }],
            },
          ],
        };
      },
    };

    await session.replayHistory();
    const toolUpdates = emitted.filter(
      (update) =>
        update.update.sessionUpdate === 'tool_call' || update.update.sessionUpdate === 'tool_call_update',
    );
    const toolIds = toolUpdates.map((update) => (update.update as { toolCallId: string }).toolCallId);

    expect(toolIds).toEqual([
      '7:started_during_read',
      '7:finished_during_read',
      '7:finished_during_read',
    ]);
  });

  test('keeps replayed completed tools terminal when streamed updates finish during history read', async () => {
    const emitted: SessionNotification[] = [];
    const session = handoffSession() as unknown as HandoffInternals & {
      agent: { getContext(): Promise<{ history: unknown[]; tokenCount: number }> };
      conn: { sessionUpdate(update: SessionNotification): Promise<void> };
      replayHistory(cwd?: string): Promise<void>;
    };
    session.agentStartedTurnId = 7;
    session.agentStartedToolCallIds.add('finished_during_read');
    session.toolCallStreamArgs.set('7:finished_during_read', { args: '{"path":"a' });
    session.conn = {
      sessionUpdate: async (update) => {
        emitted.push(update);
      },
    };
    session.agent = {
      getContext: async () => {
        session.onToolCallStarted({
          turnId: 7,
          toolCallId: 'finished_during_read',
          name: 'Read',
          args: { path: 'a.ts' },
        });
        session.onToolResult({
          turnId: 7,
          toolCallId: 'finished_during_read',
          output: [{ type: 'text', text: 'file body' }],
        });
        return {
          tokenCount: 0,
          history: [
            {
              role: 'assistant',
              content: [],
              toolCalls: [
                { type: 'function', id: 'finished_during_read', name: 'Read', arguments: '{"path":"a.ts"}' },
              ],
            },
            {
              role: 'tool',
              toolCallId: 'finished_during_read',
              content: [{ type: 'text', text: 'file body' }],
            },
          ],
        };
      },
    };

    await session.replayHistory();

    const callUpdates = emitted
      .map((notification) => notification.update)
      .filter(
        (update) =>
          (update.sessionUpdate === 'tool_call' || update.sessionUpdate === 'tool_call_update') &&
          update.toolCallId === '7:finished_during_read',
      );
    expect(callUpdates).toEqual([
      expect.objectContaining({ sessionUpdate: 'tool_call', status: 'in_progress' }),
      expect.objectContaining({ sessionUpdate: 'tool_call_update', status: 'completed' }),
    ]);
  });

  test('recreates a seeded tool card before attaching a retained terminal', async () => {
    const emitted: SessionNotification[] = [];
    const session = handoffSession() as unknown as HandoffInternals & {
      conn: { sessionUpdate(update: SessionNotification): Promise<void> };
      acpConnection: { releaseTerminal(id: string): void };
      onTerminalCreated(event: AcpTerminalCreatedEvent): void;
    };
    session.agentStartedTurnId = 7;
    session.agentStartedToolCallIds.add('seeded_bash');
    session.seededToolCalls.set('7:seeded_bash', 'Bash');
    session.bashCallsAwaitingTerminal.set('7:seeded_bash', 'sleep 30');
    session.acpConnection = { releaseTerminal: () => {} };
    session.conn = {
      sessionUpdate: async (update) => {
        emitted.push(update);
      },
    };

    session.onTerminalCreated({
      sessionId: 'session-test',
      terminalId: 'term-1',
      shellCommand: 'bash -lc sleep 30',
    });

    expect(emitted.map((notification) => notification.update)).toEqual([
      expect.objectContaining({
        sessionUpdate: 'tool_call',
        toolCallId: '7:seeded_bash',
        title: 'Bash',
        kind: 'execute',
        status: 'in_progress',
      }),
      expect.objectContaining({
        sessionUpdate: 'tool_call_update',
        toolCallId: '7:seeded_bash',
        content: [{ type: 'terminal', terminalId: 'term-1' }],
      }),
    ]);
  });

  test('recreates a seeded tool card before forwarding its live completion', async () => {
    const emitted: SessionNotification[] = [];
    const session = handoffSession() as unknown as HandoffInternals & {
      conn: { sessionUpdate(update: SessionNotification): Promise<void> };
    };
    session.agentStartedTurnId = 7;
    session.agentStartedToolCallIds.add('seeded_call');
    session.seededToolCalls.set('7:seeded_call', 'Read');
    session.conn = {
      sessionUpdate: async (update) => {
        emitted.push(update);
      },
    };

    session.onToolResult({
      turnId: 7,
      toolCallId: 'seeded_call',
      output: [{ type: 'text', text: 'done' }],
    });

    expect(emitted.map((notification) => notification.update)).toEqual([
      expect.objectContaining({
        sessionUpdate: 'tool_call',
        toolCallId: '7:seeded_call',
        title: 'Read',
        kind: 'read',
        status: 'in_progress',
      }),
      expect.objectContaining({
        sessionUpdate: 'tool_call_update',
        toolCallId: '7:seeded_call',
        status: 'completed',
      }),
    ]);
  });

  test('buffers live autonomous updates until history replay finishes', async () => {
    const emitted: SessionNotification[] = [];
    const session = handoffSession() as unknown as HandoffInternals & {
      agent: { getContext(): Promise<{ history: unknown[]; tokenCount: number }> };
      conn: { sessionUpdate(update: SessionNotification): Promise<void> };
      onStreamPart(event: unknown): void;
      replayHistory(cwd?: string): Promise<void>;
    };
    session.agentStartedTurnId = 7;
    session.agentStartedToolCallIds.add('call_snapshot');
    let replayStarted = false;
    session.conn = {
      sessionUpdate: async (update) => {
        emitted.push(update);
        if (!replayStarted && update.update.sessionUpdate === 'user_message_chunk') {
          replayStarted = true;
          session.onStreamPart({
            turnId: 7,
            block: 0,
            part: { type: 'text', text: 'Live tail.' },
          });
          session.onToolResult({
            turnId: 7,
            toolCallId: 'call_snapshot',
            output: [{ type: 'text', text: 'done' }],
          });
        }
      },
    };
    session.agent = {
      getContext: async () => ({
        tokenCount: 0,
        history: [
          { role: 'assistant', content: [{ type: 'text', text: 'Earlier reply.' }], toolCalls: [] },
          { role: 'user', content: [{ type: 'text', text: 'Run the scheduled check.' }], toolCalls: [] },
          {
            role: 'assistant',
            content: [],
            toolCalls: [
              { type: 'function', id: 'call_snapshot', name: 'Bash', arguments: '{"command":"sleep 1"}' },
            ],
          },
        ],
      }),
    };

    await session.replayHistory();

    const texts = emitted
      .filter((update) => update.update.sessionUpdate === 'agent_message_chunk')
      .map((update) => (update.update as { content: { text: string } }).content.text);
    expect(texts).toEqual(['Earlier reply.', 'Live tail.']);

    const snapshotCallUpdates = emitted
      .filter(
        (update) =>
          (update.update.sessionUpdate === 'tool_call' || update.update.sessionUpdate === 'tool_call_update') &&
          (update.update as { toolCallId: string }).toolCallId === '7:call_snapshot',
      )
      .map((update) => update.update);
    expect(snapshotCallUpdates).toEqual([
      expect.objectContaining({ sessionUpdate: 'tool_call', status: 'in_progress' }),
      expect.objectContaining({ sessionUpdate: 'tool_call_update', status: 'completed' }),
    ]);
  });

  test('preserves engine tool IDs when the autonomous turn ends during history read', async () => {
    const emitted: SessionNotification[] = [];
    const session = handoffSession() as unknown as HandoffInternals & {
      agent: { getContext(): Promise<{ history: unknown[]; tokenCount: number }> };
      conn: { sessionUpdate(update: SessionNotification): Promise<void> };
      replayHistory(cwd?: string): Promise<void>;
    };
    session.agentStartedTurnId = 7;
    session.agentStartedToolCallIds.add('ended_call');
    session.toolCallStreamArgs.set('7:ended_call', { args: '{"path":"a.ts"}' });
    session.conn = {
      sessionUpdate: async (update) => {
        emitted.push(update);
      },
    };
    session.agent = {
      getContext: async () => {
        session.onToolResult({
          turnId: 7,
          toolCallId: 'ended_call',
          output: [{ type: 'text', text: 'file body' }],
        });
        session.onTurnEnded({ turnId: 7, reason: 'completed' });
        return {
          tokenCount: 0,
          history: [
            {
              role: 'assistant',
              content: [],
              toolCalls: [
                { type: 'function', id: 'ended_call', name: 'Read', arguments: '{"path":"a.ts"}' },
              ],
            },
            {
              role: 'tool',
              toolCallId: 'ended_call',
              content: [{ type: 'text', text: 'file body' }],
            },
          ],
        };
      },
    };

    await session.replayHistory();

    const toolUpdates = emitted
      .map((notification) => notification.update)
      .filter(
        (update) => update.sessionUpdate === 'tool_call' || update.sessionUpdate === 'tool_call_update',
      );
    expect(toolUpdates).toEqual([
      expect.objectContaining({ sessionUpdate: 'tool_call', toolCallId: '7:ended_call', status: 'in_progress' }),
      expect.objectContaining({ sessionUpdate: 'tool_call_update', toolCallId: '7:ended_call', status: 'completed' }),
    ]);
  });

  test('suppresses buffered assistant chunks already committed during history read', async () => {
    const emitted: SessionNotification[] = [];
    const session = handoffSession() as unknown as HandoffInternals & {
      agent: { getContext(): Promise<{ history: unknown[]; tokenCount: number }> };
      conn: { sessionUpdate(update: SessionNotification): Promise<void> };
      onStreamPart(event: unknown): void;
      onMessageAppended(event: unknown): void;
      replayHistory(cwd?: string): Promise<void>;
    };
    session.agentStartedTurnId = 7;
    session.conn = {
      sessionUpdate: async (update) => {
        emitted.push(update);
      },
    };
    session.agent = {
      getContext: async () => {
        session.onStreamPart({
          turnId: 7,
          step: 0,
          block: 0,
          part: { type: 'text', text: 'Committed reply.' },
        });
        session.onMessageAppended({
          turnId: 7,
          step: 0,
          source: 'llm',
          message: {
            role: 'assistant',
            content: [{ type: 'text', text: 'Committed reply.' }],
            toolCalls: [],
            attributes: { messageId: 'msg-committed' },
          },
        });
        session.onStreamPart({
          turnId: 7,
          step: 1,
          block: 0,
          part: { type: 'text', text: 'Live tail.' },
        });
        return {
          tokenCount: 0,
          history: [
            {
              role: 'assistant',
              content: [{ type: 'text', text: 'Committed reply.' }],
              toolCalls: [],
              providerMessageId: 'msg-committed',
            },
          ],
        };
      },
    };

    await session.replayHistory();

    const texts = emitted
      .filter((update) => update.update.sessionUpdate === 'agent_message_chunk')
      .map((update) => (update.update as { content: { text: string } }).content.text);
    expect(texts).toEqual(['Committed reply.', 'Live tail.']);
  });

  test('retains an unanchored post-snapshot step that repeats the snapshot tail', async () => {
    const emitted: SessionNotification[] = [];
    const session = handoffSession() as unknown as HandoffInternals & {
      agent: { getContext(): Promise<{ history: unknown[]; tokenCount: number }> };
      conn: { sessionUpdate(update: SessionNotification): Promise<void> };
      onStreamPart(event: unknown): void;
      onMessageAppended(event: unknown): void;
      replayHistory(cwd?: string): Promise<void>;
    };
    session.agentStartedTurnId = 7;
    session.conn = {
      sessionUpdate: async (update) => {
        emitted.push(update);
      },
    };
    session.agent = {
      getContext: async () => {
        const history = [
          { role: 'user', content: [{ type: 'text', text: 'Run the check.' }], id: 'prompt-1' },
          { role: 'assistant', content: [{ type: 'text', text: 'Done.' }], toolCalls: [] },
        ];
        session.onStreamPart({
          turnId: 7,
          step: 1,
          block: 0,
          part: { type: 'text', text: 'Done.' },
        });
        session.onMessageAppended({
          turnId: 7,
          step: 1,
          source: 'llm',
          message: {
            role: 'assistant',
            content: [{ type: 'text', text: 'Done.' }],
            toolCalls: [],
          },
        });
        return { tokenCount: 0, history };
      },
    };

    await session.replayHistory();

    const texts = emitted
      .filter((update) => update.update.sessionUpdate === 'agent_message_chunk')
      .map((update) => (update.update as { content: { text: string } }).content.text);
    expect(texts).toEqual(['Done.', 'Done.']);
  });

  test('suppresses an unanchored assistant commit recorded before the history read starts', async () => {
    const emitted: SessionNotification[] = [];
    const session = handoffSession() as unknown as HandoffInternals & {
      agent: { getContext(): Promise<{ history: unknown[]; tokenCount: number }> };
      conn: { sessionUpdate(update: SessionNotification): Promise<void> };
      onStreamPart(event: unknown): void;
      onMessageAppended(event: unknown): void;
      beginReplay(): void;
      replayHistory(cwd?: string): Promise<void>;
    };
    session.agentStartedTurnId = 7;
    session.conn = {
      sessionUpdate: async (update) => {
        emitted.push(update);
      },
    };
    session.agent = {
      getContext: async () => ({
        tokenCount: 0,
        history: [
          { role: 'assistant', content: [{ type: 'text', text: 'Committed reply.' }], toolCalls: [] },
        ],
      }),
    };
    session.beginReplay();
    session.onStreamPart({
      turnId: 7,
      step: 0,
      block: 0,
      part: { type: 'text', text: 'Committed reply.' },
    });
    session.onMessageAppended({
      turnId: 7,
      step: 0,
      source: 'llm',
      message: {
        role: 'assistant',
        content: [{ type: 'text', text: 'Committed reply.' }],
        toolCalls: [],
      },
    });

    await session.replayHistory();

    const texts = emitted
      .filter((update) => update.update.sessionUpdate === 'agent_message_chunk')
      .map((update) => (update.update as { content: { text: string } }).content.text);
    expect(texts).toEqual(['Committed reply.']);
  });

  test('retains only the post-snapshot step when identical unanchored replies straddle the history read', async () => {
    const emitted: SessionNotification[] = [];
    const session = handoffSession() as unknown as HandoffInternals & {
      agent: { getContext(): Promise<{ history: unknown[]; tokenCount: number }> };
      conn: { sessionUpdate(update: SessionNotification): Promise<void> };
      onStreamPart(event: unknown): void;
      onMessageAppended(event: unknown): void;
      beginReplay(): void;
      replayHistory(cwd?: string): Promise<void>;
    };
    session.agentStartedTurnId = 7;
    session.conn = {
      sessionUpdate: async (update) => {
        emitted.push(update);
      },
    };
    session.agent = {
      getContext: async () => {
        const history = [
          { role: 'assistant', content: [{ type: 'text', text: 'Done.' }], toolCalls: [] },
          { role: 'assistant', content: [{ type: 'text', text: 'Done.' }], toolCalls: [] },
        ];
        session.onStreamPart({
          turnId: 7,
          step: 1,
          block: 0,
          part: { type: 'text', text: 'Done.' },
        });
        session.onMessageAppended({
          turnId: 7,
          step: 1,
          source: 'llm',
          message: {
            role: 'assistant',
            content: [{ type: 'text', text: 'Done.' }],
            toolCalls: [],
          },
        });
        return { tokenCount: 0, history };
      },
    };
    session.beginReplay();
    session.onStreamPart({
      turnId: 7,
      step: 0,
      block: 0,
      part: { type: 'text', text: 'Done.' },
    });
    session.onMessageAppended({
      turnId: 7,
      step: 0,
      source: 'llm',
      message: {
        role: 'assistant',
        content: [{ type: 'text', text: 'Done.' }],
        toolCalls: [],
      },
    });

    await session.replayHistory();

    const texts = emitted
      .filter((update) => update.update.sessionUpdate === 'agent_message_chunk')
      .map((update) => (update.update as { content: { text: string } }).content.text);
    expect(texts).toEqual(['Done.', 'Done.', 'Done.']);
  });

  test('preserves terminal completion payloads covered by history replay', async () => {
    const emitted: SessionNotification[] = [];
    const session = handoffSession() as unknown as HandoffInternals & {
      agent: { getContext(): Promise<{ history: unknown[]; tokenCount: number }> };
      conn: { sessionUpdate(update: SessionNotification): Promise<void> };
      replayHistory(cwd?: string): Promise<void>;
    };
    session.agentStartedTurnId = 7;
    session.agentStartedToolCallIds.add('terminal_call');
    session.terminalBackedCalls.set('7:terminal_call', 'term-1');
    session.conn = {
      sessionUpdate: async (update) => {
        emitted.push(update);
      },
    };
    session.agent = {
      getContext: async () => {
        session.onToolResult({
          turnId: 7,
          toolCallId: 'terminal_call',
          output: [{ type: 'text', text: 'finished' }],
        });
        return {
          tokenCount: 0,
          history: [
            {
              role: 'assistant',
              content: [],
              toolCalls: [
                { type: 'function', id: 'terminal_call', name: 'Bash', arguments: '{"command":"sleep 1"}' },
              ],
            },
            {
              role: 'tool',
              toolCallId: 'terminal_call',
              content: [{ type: 'text', text: 'finished' }],
            },
          ],
        };
      },
    };

    await session.replayHistory();

    const callUpdates = emitted
      .map((notification) => notification.update)
      .filter(
        (update) =>
          update.sessionUpdate === 'tool_call_update' && update.toolCallId === '7:terminal_call',
      );
    expect(callUpdates).toEqual([
      expect.objectContaining({
        sessionUpdate: 'tool_call_update',
        toolCallId: '7:terminal_call',
        status: 'completed',
        content: [{ type: 'content', content: { type: 'text', text: 'finished' } }],
      }),
      expect.objectContaining({
        sessionUpdate: 'tool_call_update',
        toolCallId: '7:terminal_call',
        status: 'completed',
        content: [{ type: 'terminal', terminalId: 'term-1' }],
      }),
    ]);
  });

  test('retains assistant chunks committed after the history snapshot was captured', async () => {
    const emitted: SessionNotification[] = [];
    const session = handoffSession() as unknown as HandoffInternals & {
      agent: { getContext(): Promise<{ history: unknown[]; tokenCount: number }> };
      conn: { sessionUpdate(update: SessionNotification): Promise<void> };
      onStreamPart(event: unknown): void;
      onMessageAppended(event: unknown): void;
      replayHistory(cwd?: string): Promise<void>;
    };
    session.agentStartedTurnId = 7;
    session.conn = {
      sessionUpdate: async (update) => {
        emitted.push(update);
        if (update.update.sessionUpdate === 'user_message_chunk') {
          session.onStreamPart({
            turnId: 7,
            step: 1,
            block: 0,
            part: { type: 'text', text: 'Answer after snapshot.' },
          });
          session.onMessageAppended({
            turnId: 7,
            step: 1,
            source: 'llm',
            message: {
              role: 'assistant',
              content: [{ type: 'text', text: 'Answer after snapshot.' }],
              toolCalls: [],
              attributes: { messageId: 'msg-late' },
            },
          });
        }
      },
    };
    session.agent = {
      getContext: async () => ({
        tokenCount: 0,
        history: [
          { role: 'user', content: [{ type: 'text', text: 'Run the scheduled check.' }], toolCalls: [] },
          {
            role: 'assistant',
            content: [{ type: 'text', text: 'Before snapshot.' }],
            toolCalls: [],
            providerMessageId: 'msg-early',
          },
        ],
      }),
    };

    await session.replayHistory();

    const texts = emitted
      .filter((update) => update.update.sessionUpdate === 'agent_message_chunk')
      .map((update) => (update.update as { content: { text: string } }).content.text);
    expect(texts).toEqual(['Before snapshot.', 'Answer after snapshot.']);
  });

  test('retains a post-snapshot step that repeats older text under a different provider message ID', async () => {
    const emitted: SessionNotification[] = [];
    const session = handoffSession() as unknown as HandoffInternals & {
      agent: { getContext(): Promise<{ history: unknown[]; tokenCount: number }> };
      conn: { sessionUpdate(update: SessionNotification): Promise<void> };
      onStreamPart(event: unknown): void;
      onMessageAppended(event: unknown): void;
      replayHistory(cwd?: string): Promise<void>;
    };
    session.agentStartedTurnId = 7;
    session.conn = {
      sessionUpdate: async (update) => {
        emitted.push(update);
      },
    };
    session.agent = {
      getContext: async () => {
        const history = [
          { role: 'user', content: [{ type: 'text', text: 'Run the check.' }], id: 'prompt-1' },
          {
            role: 'assistant',
            content: [{ type: 'text', text: 'Done.' }],
            toolCalls: [],
            providerMessageId: 'msg-old',
          },
        ];
        session.onStreamPart({
          turnId: 7,
          step: 1,
          block: 0,
          part: { type: 'text', text: 'Done.' },
        });
        session.onMessageAppended({
          turnId: 7,
          step: 1,
          source: 'llm',
          message: {
            role: 'assistant',
            content: [{ type: 'text', text: 'Done.' }],
            toolCalls: [],
            attributes: { messageId: 'msg-new' },
          },
        });
        return { tokenCount: 0, history };
      },
    };

    await session.replayHistory();

    const texts = emitted
      .filter((update) => update.update.sessionUpdate === 'agent_message_chunk')
      .map((update) => (update.update as { content: { text: string } }).content.text);
    expect(texts).toEqual(['Done.', 'Done.']);
  });

  test('retains a post-snapshot text-only step that follows a newer live user prompt', async () => {
    const emitted: SessionNotification[] = [];
    const session = handoffSession() as unknown as HandoffInternals & {
      agent: { getContext(): Promise<{ history: unknown[]; tokenCount: number }> };
      conn: { sessionUpdate(update: SessionNotification): Promise<void> };
      onStreamPart(event: unknown): void;
      onMessageAppended(event: unknown): void;
      replayHistory(cwd?: string): Promise<void>;
    };
    session.agentStartedTurnId = 7;
    session.conn = {
      sessionUpdate: async (update) => {
        emitted.push(update);
      },
    };
    session.agent = {
      getContext: async () => {
        const history = [
          { role: 'user', content: [{ type: 'text', text: 'Earlier task.' }], id: 'prompt-1' },
          { role: 'assistant', content: [{ type: 'text', text: 'Done.' }], toolCalls: [] },
        ];
        session.onMessageAppended({
          turnId: 7,
          step: 0,
          source: 'normal',
          message: {
            role: 'user',
            content: [{ type: 'text', text: 'Follow-up task.' }],
            attributes: { promptId: 'prompt-2' },
          },
        });
        session.onStreamPart({
          turnId: 7,
          step: 1,
          block: 0,
          part: { type: 'text', text: 'Done.' },
        });
        session.onMessageAppended({
          turnId: 7,
          step: 1,
          source: 'llm',
          message: {
            role: 'assistant',
            content: [{ type: 'text', text: 'Done.' }],
            toolCalls: [],
          },
        });
        return { tokenCount: 0, history };
      },
    };

    await session.replayHistory();

    const texts = emitted
      .filter((update) => update.update.sessionUpdate === 'agent_message_chunk')
      .map((update) => (update.update as { content: { text: string } }).content.text);
    expect(texts).toEqual(['Done.', 'Done.']);
  });

  test('suppresses a pre-snapshot text-only step when a post-snapshot step repeats its text', async () => {
    const emitted: SessionNotification[] = [];
    const session = handoffSession() as unknown as HandoffInternals & {
      agent: { getContext(): Promise<{ history: unknown[]; tokenCount: number }> };
      conn: { sessionUpdate(update: SessionNotification): Promise<void> };
      onStreamPart(event: unknown): void;
      onMessageAppended(event: unknown): void;
      replayHistory(cwd?: string | (() => Promise<string | undefined>)): Promise<void>;
    };
    session.agentStartedTurnId = 7;
    session.conn = {
      sessionUpdate: async (update) => {
        emitted.push(update);
      },
    };
    session.agent = {
      getContext: async () => {
        const history = [
          { role: 'user', content: [{ type: 'text', text: 'Run the check.' }], id: 'prompt-1' },
          { role: 'assistant', content: [{ type: 'text', text: 'Done.' }], toolCalls: [] },
        ];
        session.onStreamPart({
          turnId: 7,
          step: 2,
          block: 0,
          part: { type: 'text', text: 'Done.' },
        });
        session.onMessageAppended({
          turnId: 7,
          step: 2,
          source: 'llm',
          message: {
            role: 'assistant',
            content: [{ type: 'text', text: 'Done.' }],
            toolCalls: [],
          },
        });
        return { tokenCount: 0, history };
      },
    };

    await session.replayHistory(async () => {
      session.onStreamPart({
        turnId: 7,
        step: 1,
        block: 0,
        part: { type: 'text', text: 'Done.' },
      });
      session.onMessageAppended({
        turnId: 7,
        step: 1,
        source: 'llm',
        message: {
          role: 'assistant',
          content: [{ type: 'text', text: 'Done.' }],
          toolCalls: [],
        },
      });
      return undefined;
    });

    const texts = emitted
      .filter((update) => update.update.sessionUpdate === 'agent_message_chunk')
      .map((update) => (update.update as { content: { text: string } }).content.text);
    expect(texts).toEqual(['Done.', 'Done.']);
  });

  test('suppresses a text-only step captured after its live user prompt in the snapshot', async () => {
    const emitted: SessionNotification[] = [];
    const session = handoffSession() as unknown as HandoffInternals & {
      agent: { getContext(): Promise<{ history: unknown[]; tokenCount: number }> };
      conn: { sessionUpdate(update: SessionNotification): Promise<void> };
      onStreamPart(event: unknown): void;
      onMessageAppended(event: unknown): void;
      replayHistory(cwd?: string): Promise<void>;
    };
    session.agentStartedTurnId = 7;
    session.conn = {
      sessionUpdate: async (update) => {
        emitted.push(update);
      },
    };
    session.agent = {
      getContext: async () => {
        session.onMessageAppended({
          turnId: 7,
          step: 0,
          source: 'normal',
          message: {
            role: 'user',
            content: [{ type: 'text', text: 'Follow-up task.' }],
            attributes: { promptId: 'prompt-2' },
          },
        });
        session.onStreamPart({
          turnId: 7,
          step: 1,
          block: 0,
          part: { type: 'text', text: 'Done.' },
        });
        session.onMessageAppended({
          turnId: 7,
          step: 1,
          source: 'llm',
          message: {
            role: 'assistant',
            content: [{ type: 'text', text: 'Done.' }],
            toolCalls: [],
          },
        });
        return {
          tokenCount: 0,
          history: [
            { role: 'user', content: [{ type: 'text', text: 'Earlier task.' }], id: 'prompt-1' },
            { role: 'assistant', content: [{ type: 'text', text: 'Done.' }], toolCalls: [] },
            { role: 'user', content: [{ type: 'text', text: 'Follow-up task.' }], id: 'prompt-2' },
            { role: 'assistant', content: [{ type: 'text', text: 'Done.' }], toolCalls: [] },
          ],
        };
      },
    };

    await session.replayHistory();

    const texts = emitted
      .filter((update) => update.update.sessionUpdate === 'agent_message_chunk')
      .map((update) => (update.update as { content: { text: string } }).content.text);
    expect(texts).toEqual(['Done.', 'Done.']);
    const userTexts = emitted
      .filter((update) => update.update.sessionUpdate === 'user_message_chunk')
      .map((update) => (update.update as { content: { text: string } }).content.text);
    expect(userTexts).toEqual(['Earlier task.', 'Follow-up task.']);
  });

  test('flushes buffered live updates when the pre-replay lookup rejects', async () => {
    const emitted: SessionNotification[] = [];
    const session = handoffSession() as unknown as HandoffInternals & {
      conn: { sessionUpdate(update: SessionNotification): Promise<void> };
      onStreamPart(event: unknown): void;
      replayHistory(cwd?: string | (() => Promise<string | undefined>)): Promise<void>;
    };
    session.agentStartedTurnId = 7;
    session.conn = {
      sessionUpdate: async (update) => {
        emitted.push(update);
      },
    };

    const replay = session.replayHistory(async () => {
      session.onStreamPart({
        turnId: 7,
        step: 1,
        block: 0,
        part: { type: 'text', text: 'Still live.' },
      });
      throw new Error('summary lookup failed');
    });

    await expect(replay).rejects.toThrow('summary lookup failed');
    session.onStreamPart({
      turnId: 7,
      step: 1,
      block: 0,
      part: { type: 'text', text: ' After failure.' },
    });
    await vi.waitFor(() => {
      const texts = emitted
        .filter((update) => update.update.sessionUpdate === 'agent_message_chunk')
        .map((update) => (update.update as { content: { text: string } }).content.text);
      expect(texts).toEqual(['Still live.', ' After failure.']);
    });
  });

  test('forwards live output once a cold-seeded tool card is materialized', () => {
    vi.useFakeTimers();
    const emitted: SessionNotification[] = [];
    const shown: Array<readonly [string, string]> = [];
    const session = handoffSession() as unknown as HandoffInternals & {
      conn: { sessionUpdate(update: SessionNotification): Promise<void> };
    };
    session.agentStartedTurnId = 7;
    session.agentStartedToolCallIds.add('seeded_call');
    session.seededToolCalls.set('7:seeded_call', 'Bash');
    session.liveOutput = new LiveToolOutput((toolCallId, text) => {
      shown.push([toolCallId, text]);
    });
    session.conn = {
      sessionUpdate: async (update) => {
        emitted.push(update);
      },
    };

    try {
      session.onToolUpdated({
        turnId: 7,
        toolCallId: 'seeded_call',
        fields: {},
        output: { offset: 4, text: 'hello\n' },
      });
      expect(emitted.map((notification) => notification.update)).toEqual([
        expect.objectContaining({
          sessionUpdate: 'tool_call',
          toolCallId: '7:seeded_call',
          title: 'Bash',
          status: 'in_progress',
        }),
      ]);
      expect(shown).toEqual([['7:seeded_call', 'hello\n']]);

      session.onToolUpdated({
        turnId: 7,
        toolCallId: 'seeded_call',
        fields: {},
        output: { offset: 10, text: 'world\n' },
      });
      vi.advanceTimersByTime(250);
      expect(shown).toEqual([
        ['7:seeded_call', 'hello\n'],
        ['7:seeded_call', 'hello\nworld\n'],
      ]);
    } finally {
      session.liveOutput.dispose();
      vi.useRealTimers();
    }
  });

  test('retains the cold-seeded output offset until the first output chunk arrives', () => {
    vi.useFakeTimers();
    const shown: Array<readonly [string, string]> = [];
    const session = handoffSession() as unknown as HandoffInternals;
    session.agentStartedTurnId = 7;
    session.agentStartedToolCallIds.add('status_first');
    session.agentStartedToolCallIds.add('delta_first');
    session.seededToolCalls.set('7:status_first', 'Read');
    session.seededToolCalls.set('7:delta_first', 'Read');
    session.liveOutput = new LiveToolOutput((toolCallId, text) => {
      shown.push([toolCallId, text]);
    });

    try {
      session.onToolUpdated({
        turnId: 7,
        toolCallId: 'status_first',
        fields: { status: 'running' },
        output: undefined,
      });
      session.onToolCallDelta({
        turnId: 7,
        toolCallId: 'delta_first',
        name: 'Read',
        argumentsPart: '{"path":"a.ts"}',
      });

      session.onToolUpdated({
        turnId: 7,
        toolCallId: 'status_first',
        fields: {},
        output: { offset: 12, text: 'late status\n' },
      });
      session.onToolUpdated({
        turnId: 7,
        toolCallId: 'delta_first',
        fields: {},
        output: { offset: 8, text: 'late delta\n' },
      });
      expect(shown).toEqual([
        ['7:status_first', 'late status\n'],
        ['7:delta_first', 'late delta\n'],
      ]);
    } finally {
      session.liveOutput.dispose();
      vi.useRealTimers();
    }
  });

  test('preserves live stream state when history replay consumes an active tool seed', async () => {
    vi.useFakeTimers();
    const emitted: SessionNotification[] = [];
    const shown: Array<readonly [string, string]> = [];
    const session = handoffSession() as unknown as HandoffInternals & {
      agent: { getContext(): Promise<{ history: unknown[]; tokenCount: number }> };
      conn: { sessionUpdate(update: SessionNotification): Promise<void> };
      replayHistory(cwd?: string): Promise<void>;
    };
    session.agentStartedTurnId = 7;
    session.agentStartedToolCallIds.add('running_call');
    session.seededToolCalls.set('7:running_call', 'Read');
    session.liveOutput = new LiveToolOutput((toolCallId, text) => {
      shown.push([toolCallId, text]);
    });
    session.conn = {
      sessionUpdate: async (update) => {
        emitted.push(update);
      },
    };
    session.agent = {
      getContext: async () => ({
        tokenCount: 0,
        history: [
          {
            role: 'assistant',
            content: [],
            toolCalls: [
              { type: 'function', id: 'running_call', name: 'Read', arguments: '{"path":"a.ts"}' },
            ],
          },
        ],
      }),
    };

    try {
      await session.replayHistory();
      session.onToolUpdated({
        turnId: 7,
        toolCallId: 'running_call',
        fields: {},
        output: { offset: 6, text: 'after replay\n' },
      });
      session.onToolCallStarted({
        turnId: 7,
        toolCallId: 'running_call',
        name: 'Read',
        args: { path: 'a.ts' },
      });

      expect(shown).toEqual([['7:running_call', 'after replay\n']]);
      expect(emitted.map((notification) => notification.update)).toEqual([
        expect.objectContaining({
          sessionUpdate: 'tool_call',
          toolCallId: '7:running_call',
          status: 'in_progress',
        }),
        expect.objectContaining({
          sessionUpdate: 'tool_call_update',
          toolCallId: '7:running_call',
          status: 'in_progress',
          rawInput: { path: 'a.ts' },
        }),
      ]);
    } finally {
      session.liveOutput.dispose();
      vi.useRealTimers();
    }
  });

  test('carries an unstarted cold-seeded output offset across handoff without a duplicate card', () => {
    vi.useFakeTimers();
    const previous = handoffSession() as unknown as HandoffInternals & {
      transferAgentStartedTurnTo(next: AcpSession): void;
      detach(): void;
    };
    const emitted: SessionNotification[] = [];
    const shown: Array<readonly [string, string]> = [];
    const next = handoffSession() as unknown as HandoffInternals & {
      muted: boolean;
      unmute(): void;
      detach(): void;
      conn: { sessionUpdate(update: SessionNotification): Promise<void> };
    };
    previous.agentStartedTurnId = 7;
    previous.agentStartedToolCallIds.add('seeded_call');
    previous.seededToolCalls.set('7:seeded_call', 'Read');
    previous.onToolUpdated({
      turnId: 7,
      toolCallId: 'seeded_call',
      fields: { status: 'running' },
      output: undefined,
    });

    next.muted = true;
    next.conn = {
      sessionUpdate: async (update) => {
        emitted.push(update);
      },
    };
    next.liveOutput = new LiveToolOutput((toolCallId, text) => {
      shown.push([toolCallId, text]);
    });

    try {
      previous.transferAgentStartedTurnTo(next as unknown as AcpSession);
      previous.detach();
      next.unmute();
      next.onToolUpdated({
        turnId: 7,
        toolCallId: 'seeded_call',
        fields: {},
        output: { offset: 5, text: 'after handoff\n' },
      });
      expect(emitted.filter((item) => item.update.sessionUpdate === 'tool_call')).toEqual([]);
      expect(shown).toEqual([['7:seeded_call', 'after handoff\n']]);
    } finally {
      next.detach();
      vi.useRealTimers();
    }
  });

  test('defers transferred throttled live output until the replacement wrapper is unmuted', () => {
    vi.useFakeTimers();
    const previous = handoffSession() as unknown as HandoffInternals & { detach(): void };
    const next = handoffSession() as unknown as HandoffInternals & {
      muted: boolean;
      unmute(): void;
      detach(): void;
    };
    const nextShown: Array<readonly [string, string]> = [];
    try {
      previous.agentStartedTurnId = 7;
      next.muted = true;
      next.liveOutput = new LiveToolOutput((toolCallId, text) => {
        if (!next.muted) nextShown.push([toolCallId, text]);
      });
      next.liveOutput.setPaused(true);

      previous.onToolCallStarted({
        turnId: 7,
        toolCallId: 'call',
        name: 'Read',
        args: { path: 'a.ts' },
      });
      previous.onToolUpdated({
        turnId: 7,
        toolCallId: 'call',
        fields: {},
        output: { offset: 0, text: 'one\n' },
      });
      previous.onToolUpdated({
        turnId: 7,
        toolCallId: 'call',
        fields: {},
        output: { offset: 4, text: 'two\n' },
      });

      (previous as unknown as AcpSession).transferAgentStartedTurnTo(next as unknown as AcpSession);
      previous.detach();
      vi.advanceTimersByTime(300);
      expect(nextShown).toEqual([]);

      next.unmute();
      expect(nextShown).toEqual([['7:call', 'one\ntwo\n']]);
    } finally {
      previous.detach();
      next.detach();
      vi.useRealTimers();
    }
  });

  test('returns cancelled for a pre-aborted prompt without cancelling the autonomous turn or launching', async () => {
    const promptSpy = vi.fn(async () => ({ stopReason: 'end_turn' as const }));
    const cancelSpy = vi.fn();
    const acpSession = { prompt: promptSpy, cancel: cancelSpy } as unknown as AcpSession;
    const server = new AcpServer(
      { sessionUpdate: async () => {} } as unknown as AcpClient,
      {} as Klient,
      { onTerminalCreated: () => () => {} } as unknown as IAcpConnection,
      { resolveMainAgentBus: () => undefined },
    );
    (server as unknown as { sessions: Map<string, AcpSession> }).sessions.set('session-test', acpSession);
    const controller = new AbortController();
    controller.abort();

    await expect(
      server.prompt(
        { sessionId: 'session-test', prompt: [{ type: 'text', text: 'Hello.' }] },
        controller.signal,
      ),
    ).resolves.toEqual({ stopReason: 'cancelled' });
    expect(cancelSpy).not.toHaveBeenCalled();
    expect(promptSpy).not.toHaveBeenCalled();
  });
});

describe('a turn the agent starts before the editor prompt learns its turn', () => {
  type SessionArgs = ConstructorParameters<typeof AcpSession>;

  async function sessionWithHeldLaunch(): Promise<{
    readonly session: AcpSession;
    promptSent(): boolean;
    launch(turnId: number): void;
    rejectLaunch(error: unknown): void;
    startTurn(turnId: number, origin: unknown): void;
    say(turnId: number, text: string): void;
    endTurn(turnId: number): void;
    agentText(): string;
  }> {
    const updates: SessionNotification[] = [];
    const agentListeners = new Map<string, (event: unknown) => void>();
    const busListeners: Array<(envelope: { event: unknown }) => void> = [];
    const unsubscribed = { dispose: () => {} };
    let launch: ((launched: { turn_id: number }) => void) | undefined;
    let rejectLaunch: ((error: unknown) => void) | undefined;
    const agent = {
      events: {
        on: (name: string, listener: (event: unknown) => void) => {
          agentListeners.set(name, listener);
          return unsubscribed;
        },
      },
      prompt: () =>
        new Promise<{ turn_id: number }>((resolve, reject) => {
          launch = resolve;
          rejectLaunch = reject;
        }),
      cancel: async () => {},
      getModel: async () => 'k2',
      getThinking: async () => 'off',
    };
    const handle = {
      agent: () => agent,
      events: { on: () => unsubscribed },
      interactions: { list: async () => [] },
      skills: { list: async () => [] },
    };
    const session = new AcpSession(
      { sessionUpdate: async (notification: SessionNotification) => { updates.push(notification); } } as unknown as SessionArgs[0],
      { session: () => handle, global: { kosong: { listModels: async () => [] } } } as unknown as SessionArgs[1],
      'session-test',
      { onTerminalCreated: () => () => {} } as unknown as SessionArgs[3],
      false,
      undefined,
      () => ({
        subscribe: (_event: unknown, listener: (envelope: { event: unknown }) => void) => {
          busListeners.push(listener);
          return unsubscribed;
        },
      }) as unknown as ReturnType<SessionArgs[6]>,
    );
    await session.init();
    const agentEvent = (name: string, event: unknown) => {
      agentListeners.get(name)?.(event);
    };
    return {
      session,
      promptSent: () => launch !== undefined,
      launch: (turnId) => {
        if (launch === undefined) throw new Error('the session has not launched a turn yet');
        launch({ turn_id: turnId });
      },
      rejectLaunch: (error) => {
        if (rejectLaunch === undefined) throw new Error('the session has not launched a turn yet');
        rejectLaunch(error);
      },
      startTurn: (turnId, origin) => {
        agentEvent('turn.started', { turnId, origin });
      },
      say: (turnId, text) => {
        for (const listener of busListeners) {
          listener({ event: { type: 'llm.delta.part', turnId, step: 1, block: 0, part: { type: 'text', text } } });
        }
      },
      endTurn: (turnId) => {
        agentEvent('turn.ended', { turnId, reason: 'completed' });
      },
      agentText: () =>
        updates
          .filter(({ update }) => update.sessionUpdate === 'agent_message_chunk')
          .map(({ update }) => (update as { content: { text: string } }).content.text)
          .join(''),
    };
  }

  test('streams the Stop hook continuation after the answer of the prompt it follows', async () => {
    const editor = await sessionWithHeldLaunch();
    const answer = editor.session.prompt([{ type: 'text', text: 'Describe the parser.' }]);
    await vi.waitFor(() => {
      expect(editor.promptSent()).toBe(true);
    });

    editor.startTurn(1, { kind: 'user' });
    editor.say(1, 'The parser reads tokens.');
    editor.endTurn(1);
    editor.startTurn(2, { kind: 'system_trigger', name: 'stop_hook' });
    editor.say(2, 'I touched no files.');
    expect(editor.agentText()).toBe('');

    editor.launch(1);
    await expect(answer).resolves.toEqual({ stopReason: 'end_turn' });
    expect(editor.agentText()).toBe('The parser reads tokens.I touched no files.');

    editor.say(2, ' Done.');
    editor.endTurn(2);
    expect(editor.agentText()).toBe('The parser reads tokens.I touched no files. Done.');
  });

  test('still streams an agent turn queued behind an editor prompt that is rejected', async () => {
    const editor = await sessionWithHeldLaunch();
    const answer = editor.session.prompt([{ type: 'text', text: 'Describe the parser.' }]);
    await vi.waitFor(() => {
      expect(editor.promptSent()).toBe(true);
    });

    editor.say(2, 'The task ');
    editor.startTurn(2, { kind: 'task' });
    editor.say(2, 'finished.');
    editor.endTurn(2);
    expect(editor.agentText()).toBe('');

    editor.rejectLaunch(Object.assign(new Error('another turn is already in progress'), { code: 'turn.agent_busy' }));
    await expect(answer).rejects.toMatchObject({ data: { code: 'turn.agent_busy' } });
    expect(editor.agentText()).toContain('finished.');
  });
});
