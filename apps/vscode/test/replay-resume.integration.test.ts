/**
 * Scenario: persisted Node SDK sessions are reopened and rendered by the VS Code replay adapter.
 * Responsibilities: restored tool displays, tool results, and child-agent steps through the public resume state.
 * Wiring: Node SDK, core, storage, and HTTP provider adapter are real; only the remote provider is local.
 * Run: cd apps/vscode && bun test --isolate test/replay-resume.integration.test.ts
 */

import { afterEach, describe, expect, it } from 'bun:test';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';

import {
  createKimiHarness,
  type Event,
  type KimiHarness,
  type Session,
} from '@moonshot-ai/kimi-code-sdk';

import {
  createFakeProviderHarness,
  type FakeProviderHarness,
} from '../../../packages/kosong/test/e2e/fake-provider-harness';
import { Events } from '../shared/bridge';
import type { UIStreamEvent } from '../shared/types';
import { replaySessionToWebviewEvents } from '../src/runtime/replay-adapter';
import { SessionRuntime } from '../src/runtime/session-runtime';

const MODEL_ALIAS = 'vscode-replay-test';

interface ReplayRig {
  readonly rootDir: string;
  readonly workDir: string;
  readonly harness: KimiHarness;
  readonly provider: FakeProviderHarness;
}

const cleanups: Array<() => Promise<void>> = [];

afterEach(async () => {
  while (cleanups.length > 0) await cleanups.pop()?.();
});

async function createReplayRig(): Promise<ReplayRig> {
  const rootDir = await mkdtemp(join(tmpdir(), 'kimi-vscode-replay-'));
  const homeDir = join(rootDir, 'home');
  const workDir = join(rootDir, 'workspace');
  await Promise.all([mkdir(homeDir), mkdir(workDir)]);
  const provider = await createFakeProviderHarness();
  const harness = createKimiHarness({
    homeDir,
    identity: { productName: 'kimi-code-vscode', version: 'test', platform: 'kimi_code_vscode' },
  });
  await harness.setConfig({
    providers: {
      local: {
        type: 'kimi',
        baseUrl: `${provider.baseUrl}/v1`,
        apiKey: 'sk-test',
      },
    },
    models: {
      [MODEL_ALIAS]: {
        provider: 'local',
        model: 'mock-model',
        maxContextSize: 128_000,
      },
    },
    defaultModel: MODEL_ALIAS,
  });
  cleanups.push(async () => {
    try {
      await harness.close();
    } finally {
      try {
        await provider.close();
      } finally {
        await removeTempDir(rootDir);
      }
    }
  });
  return { rootDir, workDir, harness, provider };
}

async function removeTempDir(dir: string): Promise<void> {
  for (let attempt = 0; attempt < 10; attempt += 1) {
    try {
      await rm(dir, { recursive: true, force: true });
      return;
    } catch (error) {
      const code = (error as NodeJS.ErrnoException).code;
      if (code !== 'ENOTEMPTY' && code !== 'EBUSY' && code !== 'EPERM') {
        throw error;
      }
      await delay(10);
    }
  }

  await rm(dir, { recursive: true, force: true });
}

function completionChunk(
  delta: Record<string, unknown>,
  finishReason: string | null = null,
): Record<string, unknown> {
  return {
    id: 'chatcmpl-vscode-replay',
    object: 'chat.completion.chunk',
    created: 1,
    model: 'mock-model',
    choices: [{ index: 0, delta, finish_reason: finishReason }],
  };
}

async function runPrompt(session: Session, prompt: string): Promise<void> {
  const ended = waitForEvent(
    session,
    (event) => event.type === 'turn.ended' && event.agentId === 'main',
  );
  await session.prompt(prompt);
  await ended;
}

function waitForEvent(session: Session, predicate: (event: Event) => boolean): Promise<Event> {
  return new Promise((resolve, reject) => {
    const timeout = setTimeout(() => {
      unsubscribe();
      reject(new Error('Timed out waiting for session event'));
    }, 5_000);
    const unsubscribe = session.onEvent((event) => {
      if (!predicate(event)) return;
      clearTimeout(timeout);
      unsubscribe();
      resolve(event);
    });
  });
}

function watchLive(session: Session): { runtime: SessionRuntime; streamed: unknown[] } {
  const streamed: unknown[] = [];
  const runtime = new SessionRuntime({
    session,
    legacyApproval: { yolo: true, afk: false },
    broadcast: (event, data) => {
      if (event === Events.StreamEvent) streamed.push(data);
    },
    captureBaseline: () => undefined,
    log: () => undefined,
  });
  runtime.subscribe('view-1');
  return { runtime, streamed };
}

function turnOutcomes(events: readonly unknown[]): unknown[] {
  return events.filter((event) => {
    const type = (event as UIStreamEvent).type;
    return type === 'stream_complete' || type === 'error';
  });
}

async function replayAfterResume(rig: ReplayRig, sessionId: string): Promise<UIStreamEvent[]> {
  const resumed = await rig.harness.resumeSession({ id: sessionId, includeSubagents: true });
  const state = resumed.getResumeState();
  if (state === undefined) throw new Error('Expected public resume state');
  return replaySessionToWebviewEvents(state, resumed.id);
}

describe('VS Code replay from a public Node SDK resume state', () => {
  it('restores the same inline error that the live failed turn showed', async () => {
    const rig = await createReplayRig();
    rig.provider.route('POST', '/v1/chat/completions', async (_request, reply) => {
      await reply.json(400, {
        error: {
          message: 'The example service refused this request.',
          type: 'invalid_request_error',
        },
      });
    });
    const session = await rig.harness.createSession({
      id: 'ses_vscode_replay_failed_turn',
      workDir: rig.workDir,
      model: MODEL_ALIAS,
    });
    const live = watchLive(session);

    expect(await live.runtime.prompt('Summarize the deploy.')).toEqual({ status: 'failed' });
    await live.runtime.close();
    const restored = await replayAfterResume(rig, session.id);

    expect(turnOutcomes(live.streamed)).toEqual([
      expect.objectContaining({ type: 'error', code: 'provider.api_error', phase: 'runtime' }),
    ]);
    expect(turnOutcomes(restored)).toEqual(turnOutcomes(live.streamed));
  });

  it('restores the same completion that the live stopped turn emitted', async () => {
    const rig = await createReplayRig();
    let markStarted!: () => void;
    let release!: () => void;
    const started = new Promise<void>((resolve) => {
      markStarted = resolve;
    });
    const held = new Promise<void>((resolve) => {
      release = resolve;
    });
    rig.provider.route('POST', '/v1/chat/completions', async (_request, reply) => {
      markStarted();
      await held;
      await reply.sseJson(200, [
        completionChunk({ content: 'Partial answer' }),
        completionChunk({}, 'stop'),
      ]);
    });
    const session = await rig.harness.createSession({
      id: 'ses_vscode_replay_stopped_turn',
      workDir: rig.workDir,
      model: MODEL_ALIAS,
    });
    const live = watchLive(session);

    const completion = live.runtime.prompt('Write a long answer.');
    await started;
    await live.runtime.cancel();
    expect(await completion).toEqual({ status: 'cancelled' });
    release();
    await live.runtime.close();
    const restored = await replayAfterResume(rig, session.id);

    expect(turnOutcomes(live.streamed)).toEqual([
      { type: 'stream_complete', result: { status: 'cancelled' }, _sessionId: session.id },
    ]);
    expect(turnOutcomes(restored)).toEqual(turnOutcomes(live.streamed));
  });

  it('restores persisted file and todo displays', async () => {
    const rig = await createReplayRig();
    const filePath = join(rig.workDir, 'sample.txt');
    await writeFile(filePath, 'before\n', 'utf8');
    let requestCount = 0;
    rig.provider.route('POST', '/v1/chat/completions', async (_request, reply) => {
      requestCount += 1;
      if (requestCount === 1) {
        await reply.sseJson(200, [
          completionChunk({
            tool_calls: [
              {
                index: 0,
                id: 'read-call-1',
                type: 'function',
                function: {
                  name: 'Read',
                  arguments: JSON.stringify({
                    path: 'sample.txt',
                  }),
                },
              },
            ],
          }),
          completionChunk({}, 'tool_calls'),
        ]);
        return;
      }
      if (requestCount === 2) {
        await reply.sseJson(200, [
          completionChunk({
            tool_calls: [
              {
                index: 0,
                id: 'edit-call-1',
                type: 'function',
                function: {
                  name: 'Edit',
                  arguments: JSON.stringify({
                    path: 'sample.txt',
                    old_string: 'before',
                    new_string: 'after',
                  }),
                },
              },
              {
                index: 1,
                id: 'write-call-1',
                type: 'function',
                function: {
                  name: 'Write',
                  arguments: JSON.stringify({
                    path: 'created.txt',
                    content: 'created content\n',
                  }),
                },
              },
              {
                index: 2,
                id: 'todo-call-1',
                type: 'function',
                function: {
                  name: 'TodoList',
                  arguments: JSON.stringify({
                    todos: [
                      {
                        title: 'Verify resume',
                        status: 'done',
                      },
                    ],
                  }),
                },
              },
            ],
          }),
          completionChunk({}, 'tool_calls'),
        ]);
        return;
      }
      await reply.sseJson(200, [
        completionChunk({ content: 'Changes complete.' }),
        completionChunk({}, 'stop'),
      ]);
    });
    const session = await rig.harness.createSession({
      id: 'ses_vscode_replay_displays',
      workDir: rig.workDir,
      model: MODEL_ALIAS,
    });
    await session.setPermission('yolo');
    await runPrompt(session, 'Update the file and checklist');
    await session.close();

    const resumed = await rig.harness.resumeSession({
      id: session.id,
      includeSubagents: true,
    });
    const state = resumed.getResumeState();
    if (state === undefined) throw new Error('Expected public resume state');
    const events = replaySessionToWebviewEvents(state, resumed.id);

    expect(events).toContainEqual(
      expect.objectContaining({
        type: 'ToolResult',
        payload: expect.objectContaining({
          tool_call_id: 'write-call-1',
          return_value: expect.objectContaining({
            display: [
              {
                type: 'diff',
                path: join(rig.workDir, 'created.txt').replaceAll('\\', '/'),
                old_text: '',
                new_text: 'created content\n',
              },
            ],
            output: [{ type: 'text', text: 'Wrote 16 bytes to created.txt' }],
          }),
        }),
      }),
    );
    expect(events).toContainEqual(
      expect.objectContaining({
        type: 'ToolResult',
        payload: expect.objectContaining({
          tool_call_id: 'edit-call-1',
          return_value: expect.objectContaining({
            display: [
              {
                type: 'diff',
                path: filePath.replaceAll('\\', '/'),
                old_text: 'before',
                new_text: 'after',
              },
            ],
            output: [{ type: 'text', text: 'Replaced 1 occurrence in sample.txt' }],
          }),
        }),
      }),
    );
    expect(events).toContainEqual(
      expect.objectContaining({
        type: 'ToolResult',
        payload: expect.objectContaining({
          tool_call_id: 'todo-call-1',
          return_value: expect.objectContaining({
            display: [
              {
                type: 'todo',
                items: [{ title: 'Verify resume', status: 'done' }],
              },
            ],
            output: [{ type: 'text', text: expect.stringContaining('Todo list updated.') }],
          }),
        }),
      }),
    );
  });

  it('restores a child step under its original Agent tool call', async () => {
    const rig = await createReplayRig();
    const childAnswer = `Subagent restored evidence. ${'Detailed persisted finding. '.repeat(10)}`;
    let requestCount = 0;
    rig.provider.route('POST', '/v1/chat/completions', async (_request, reply) => {
      requestCount += 1;
      if (requestCount === 1) {
        await reply.sseJson(200, [
          completionChunk({
            tool_calls: [
              {
                index: 0,
                id: 'agent-call-1',
                type: 'function',
                function: {
                  name: 'Agent',
                  arguments: JSON.stringify({
                    prompt: 'Inspect the workspace and report one finding.',
                    description: 'inspect workspace',
                    subagent_type: 'coder',
                    run_in_background: false,
                  }),
                },
              },
            ],
          }),
          completionChunk({}, 'tool_calls'),
        ]);
        return;
      }
      if (requestCount === 2) {
        await reply.sseJson(200, [
          completionChunk({ content: childAnswer }),
          completionChunk({}, 'stop'),
        ]);
        return;
      }
      await reply.sseJson(200, [
        completionChunk({ content: 'Parent received the finding.' }),
        completionChunk({}, 'stop'),
      ]);
    });
    const session = await rig.harness.createSession({
      id: 'ses_vscode_replay_subagent',
      workDir: rig.workDir,
      model: MODEL_ALIAS,
    });
    await session.setPermission('yolo');
    await runPrompt(session, 'Delegate this inspection');
    await session.close();

    const resumed = await rig.harness.resumeSession({
      id: session.id,
      includeSubagents: true,
    });
    const state = resumed.getResumeState();
    if (state === undefined) throw new Error('Expected public resume state');
    const events = replaySessionToWebviewEvents(state, resumed.id);

    expect(events).toContainEqual(
      expect.objectContaining({
        type: 'SubagentEvent',
        payload: {
          parent_tool_call_id: 'agent-call-1',
          event: { type: 'StepBegin', payload: { n: 1 } },
        },
      }),
    );
    expect(events).toContainEqual(
      expect.objectContaining({
        type: 'SubagentEvent',
        payload: {
          parent_tool_call_id: 'agent-call-1',
          event: { type: 'ContentPart', payload: { type: 'text', text: childAnswer } },
        },
      }),
    );
  });
});
