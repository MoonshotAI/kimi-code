import { mkdir } from 'node:fs/promises';
import { join } from 'node:path';
import {
  CronAdd, CronExecutionQueued, CronExecutionObserved, CronExecutionHandingOff, ensureMainAgent, IAgentLifecycleService, IEventDispatcher, IProjectAliases, IProjectService,
  ISessionManager, MAIN_AGENT_ID,
} from '@moonshot-ai/agent-core-v2';
import { createTestHome, writeKimiConfig } from '@moonshot-ai/testkit/fixtures';
import { call, held, say } from '@moonshot-ai/testkit/model';
import { kapFixtures, type KapFixtures } from '@moonshot-ai/testkit/vitest';
import { expect, it, vi } from 'vitest';
import { startServer, type RunningServer } from '../src/start';
import { authHeaders } from './helpers/auth';
import { TEST_HOST_IDENTITY } from './helpers/hostIdentity';
import { PRODUCT_DEFAULT_READ_MODEL, settleSessionIndexReadModel } from './helpers/readModel';

it.each([undefined, false])('exposes the task center with retired configuration %s', async (legacyValue) => {
  for (const [key, value] of Object.entries(PRODUCT_DEFAULT_READ_MODEL)) vi.stubEnv(key, value);
  vi.stubEnv('KIMI_CODE_EXPERIMENTAL_WORKSPACE_TASK_CENTER', legacyValue === false ? '0' : undefined);
  const home = await createTestHome('task-center-default');
  if (legacyValue !== undefined) {
    await writeKimiConfig(home.dataDir, { extra: { experimental: {
      cli: { workspace_task_center: legacyValue }, desktop: { workspace_task_center: legacyValue },
    } } });
  }
  const server = await startServer({ homeDir: home.home, host: '127.0.0.1', port: 0, logLevel: 'silent', hostIdentity: TEST_HOST_IDENTITY });
  try {
    const base = `http://127.0.0.1:${server.port}/api/v1`;
    const response = await fetch(base + '/meta', { headers: authHeaders(server) });
    const meta = await response.json() as { data: { capabilities: Record<string, boolean>; experimental_flags: Record<string, boolean>; experimental_features: { id: string }[] } };
    expect(meta.data.capabilities['workspace_task_center']).toBe(true);
    expect(meta.data.experimental_flags).not.toHaveProperty('workspace_task_center');
    expect(meta.data.experimental_features.some((feature) => feature.id === 'workspace_task_center')).toBe(false);
    const project = await server.core.accessor.get(IProjectService).create({ root: home.workspace });
    const tasks = await fetch(base + `/workspaces/${project.id}/scheduled-tasks`, { headers: authHeaders(server) });
    expect(await tasks.json()).toMatchObject({ code: 0, data: { items: [] } });
  } finally {
    await server.close();
    await home.remove();
  }
});

it('manages only the visible source session, retains accepted manual runs and reads unloaded history', async () => {
  for (const [key, value] of Object.entries(PRODUCT_DEFAULT_READ_MODEL)) vi.stubEnv(key, value);
  vi.stubEnv('KIMI_CRON_MANUAL_TICK', '1');
  const home = await createTestHome('workspace-tasks');
  const server = await startServer({ homeDir: home.home, host: '127.0.0.1', port: 0, logLevel: 'silent', hostIdentity: TEST_HOST_IDENTITY });
  try {
    const projects = server.core.accessor.get(IProjectService);
    const project = await projects.create({ root: home.workspace });
    const otherRoot = join(home.workspace, 'other');
    await mkdir(otherRoot);
    const other = await projects.create({ root: otherRoot });
    const base = `http://127.0.0.1:${server.port}/api/v1`;
    const request = async (path: string, body?: object, caller?: string) => {
      const response = await fetch(base + path, { headers: authHeaders(server, { ...body && { 'content-type': 'application/json' }, ...caller && { 'x-kimi-caller-client-kind': caller } }),
        method: body ? 'POST' : 'GET', body: body && JSON.stringify(body) });
      expect(response.status).toBe(200);
      return response.json() as Promise<{ code: number; details?: { reason: string }; data: {
        execution_id: string; items: unknown[]; plan_state: string; state: string; capabilities: Record<string, boolean>;
      } }>;
    };
    const list = (id: string) => `/workspaces/${id}/scheduled-tasks`;
    expect(await request(list(project.id))).toMatchObject({ code: 0, data: { items: [], incomplete_session_ids: [] } });
    expect((await request('/meta')).data.capabilities['workspace_task_center']).toBe(true);
    const manager = server.core.accessor.get(ISessionManager);
    const taskId = 'ab1200ef';
    const sessions = ['session-a', 'session-b'];
    const createdAt = Date.now();
    for (const sessionId of sessions) {
      const handle = await manager.create({ sessionId, workspaceId: project.id, workDir: home.workspace, clientKind: sessionId === 'session-b' ? 'acp' : 'cli' });
      await ensureMainAgent(handle);
      const dispatcher = handle.accessor.get(IAgentLifecycleService).handleOf(MAIN_AGENT_ID)!.accessor.get(IEventDispatcher);
      await dispatcher.dispatch(new CronAdd({ task: { id: taskId, createdAt, cron: '0 1 * * *', prompt: sessionId } }));
      await dispatcher.flush();
    }
    await settleSessionIndexReadModel(server);
    const resource = (workspace: string, session: string) => list(workspace) + `/sessions/${session}/tasks/${taskId}`;
    const a = resource(project.id, 'session-a');
    const b = resource(project.id, 'session-b');
    expect((await request(list(project.id))).data.items).toHaveLength(2);
    expect((await request(list(project.id) + '?limit=1', undefined, 'cli')).data).toMatchObject({
      items: [{ session_id: 'session-a', has_unresolved_execution: false, stale_threshold_at: createdAt + 604800000 }], incomplete_session_ids: [],
    });
    expect(await request(b + ':cancel', {}, 'cli')).toMatchObject({ code: 40401 });
    const aliases = server.core.accessor.get(IProjectAliases);
    const original = aliases.resolveAliasIds.bind(aliases);
    vi.spyOn(aliases, 'resolveAliasIds').mockImplementation(async id =>
      id === project.id || id === 'wd_example_123456789abc' ? [project.id, 'wd_example_123456789abc'] : original(id));
    expect(await request(resource('wd_example_123456789abc', 'session-a'))).toMatchObject({ code: 0, data: { task: { prompt: 'session-a' } } });
    expect(await request(resource(other.id, 'session-a') + ':cancel', {})).toMatchObject({ code: 40410 });
    expect(await request(resource(project.id, 'missing'))).toMatchObject({ code: 40401 });
    const run = () => request(a + ':run', { idempotency_key: 'example' });
    const [first, retried] = await Promise.all([run(), run()]);
    expect(first).toMatchObject({ code: 0, data: { execution_id: expect.any(String) } });
    expect(retried.data.execution_id).toBe(first.data.execution_id);
    expect(await request(a + ':cancel', {})).toMatchObject({ code: 0 });
    expect((await run()).data.execution_id).toBe(first.data.execution_id);
    expect(await request(a + ':run', { idempotency_key: 'another' })).toMatchObject({ code: 40946, details: { reason: 'plan_ended' } });
    expect((await request(a + '/runs')).data.items).toHaveLength(1);
    expect((await request(a + '/runs/' + first.data.execution_id)).data.state).not.toBe('cancelled');
    expect((await request(b)).data.plan_state).toBe('active');
    const dispatcher = manager.get('session-b')!.accessor.get(IAgentLifecycleService).handleOf(MAIN_AGENT_ID)!.accessor.get(IEventDispatcher);
    const due = Date.now();
    for (const executionId of ['handed', 'queued']) {
      await dispatcher.dispatch(new CronExecutionQueued({
        executionId, taskId, trigger: 'scheduled', idempotencyKey: executionId, promptId: executionId,
        requestedAt: due, scheduledAt: due, occurrenceEnd: due, coalescedCount: 1,
      }));
    }
    await dispatcher.dispatch(new CronExecutionHandingOff({ executionId: 'handed', handedOffAt: due }));
    await dispatcher.flush();
    expect(await request(b)).toMatchObject({ data: { has_unresolved_execution: true, stale_threshold_at: createdAt + 604800000 } });
    expect(await request(b + ':run', { idempotency_key: 'conflict' })).toMatchObject({ code: 40946, details: { reason: 'execution_unresolved' } });
    expect(await request(b + ':cancel', {})).toMatchObject({ code: 0 });
    expect((await request(b + '/runs/handed')).data.state).toBe('handing_off');
    expect((await request(b + '/runs/queued')).data.state).toBe('cancelled');
    for (const [index, invalid] of ['', 't_not_a_number', '9007199254740992'].entries()) {
      const executionId = 'invalid-' + index;
      await dispatcher.dispatch(new CronExecutionQueued({ executionId, taskId, trigger: 'manual', idempotencyKey: executionId,
        promptId: executionId, requestedAt: due + index + 1 }));
      await dispatcher.dispatch(new CronExecutionHandingOff({ executionId, handedOffAt: due }));
      await dispatcher.dispatch(new CronExecutionObserved({ executionId, state: 'running',
        ...(index === 0 ? { resultRefs: [{ kind: 'session', turnId: invalid }] } : { turnIds: [invalid] }) }));
    }
    await dispatcher.flush();
    expect(await request(b)).toMatchObject({ code: 50001, msg: 'Session task history is incomplete' });
    expect(await request(list(project.id))).toMatchObject({ data: { incomplete_session_ids: ['session-b'], items: [{ session_id: 'session-a' }] } });
    for (let index = 0; index < 3; index++) {
      expect(await request(b + '/runs/invalid-' + index)).toMatchObject({ code: 50001, msg: 'Session task history is incomplete' });
    }
    expect(await request(b + '/runs?limit=1')).toMatchObject({ code: 0, data: { items: [], next_cursor: expect.any(String), incomplete_session_ids: ['session-b'] } });
    expect(await request(b + '/runs')).toMatchObject({ code: 0, data: { items: expect.arrayContaining([expect.objectContaining({ execution_id: 'handed' })]), incomplete_session_ids: ['session-b'] } });
    await manager.close('session-b');
    expect(await request(b + ':run', { idempotency_key: 'cold' })).toMatchObject({ code: 40945, details: { reason: 'source_session_unavailable' } });
    expect(manager.get('session-b')).toBeUndefined();
  } finally {
    await server.close();
    await home.remove();
  }
});

const kapTest = it.extend<KapFixtures<RunningServer>>(kapFixtures({
  startServer,
  env: { ...PRODUCT_DEFAULT_READ_MODEL, KIMI_CRON_MANUAL_TICK: '1' },
  config: { defaultPermissionMode: 'yolo' },
}));

kapTest('accepts a manual run during a foreground turn and returns the completed run after plan cancellation', async ({ kap, model }) => {
  model.script(call('CronCreate', { cron: '0 1 * * *', prompt: 'scheduled report', recurring: true }),
    say('planned'), held('foreground', say('answered')), held('manual', say('report ready')));
  const session = await kap.createSession();
  await kap.prompt(session.id, 'Schedule a report');
  await kap.waitIdle(session.id);
  const list = `/api/v1/workspaces/${session.workspace_id}/scheduled-tasks`;
  const page = await kap.rest.get<{ items: { task_id: string }[] }>(list);
  expect(page.items).toHaveLength(1);
  const taskId = page.items[0]!.task_id;
  expect(taskId).toHaveLength(26);
  const task = list + `/sessions/${session.id}/tasks/${taskId}`;
  await kap.prompt(session.id, 'A foreground question');
  await model.hold('foreground').reached();
  try {
    expect(await kap.rest.get(task)).toMatchObject({ run_condition: 'busy', source_loaded: true, has_unresolved_execution: false });
    const accepted = await kap.rest.post<{ execution_id: string }>(task + ':run', { idempotency_key: 'extra' });
    const execution = task + '/runs/' + accepted.execution_id;
    await kap.rest.post(task + ':cancel', {});
    expect(await kap.rest.get(execution)).toMatchObject({ state: 'queued', trigger: 'manual' });
    model.hold('foreground').release();
    await model.hold('manual').reached();
    model.hold('manual').release();
    await kap.waitIdle(session.id);
    const history = await kap.turns(session.id);
    const source = history.find(turn => turn.items.some(item => item.type === 'assistant_message' && item['text'] === 'report ready'));
    expect(source?.turn_id).toMatch(/^t_/);
    const turnNumber = source?.['turn_number'];
    expect(Number.isSafeInteger(turnNumber)).toBe(true);
    const ref = { kind: 'session', turn_number: turnNumber };
    await vi.waitFor(async () => {
      expect(await kap.rest.get(execution)).toMatchObject({ state: 'finished', turn_numbers: [turnNumber], result_refs: [ref] });
    });
    expect(await kap.rest.get(task)).toMatchObject({ latest_execution: { turn_numbers: [turnNumber], result_refs: [ref] } });
    expect(await kap.rest.get(task + '/runs')).toMatchObject({ items: [{ turn_numbers: [turnNumber], result_refs: [ref] }] });
  } finally {
    model.hold('foreground').release();
    model.hold('manual').release();
  }
});
