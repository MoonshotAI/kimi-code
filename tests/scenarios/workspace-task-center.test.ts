import { existsSync } from 'node:fs';
import { mkdir, readFile, realpath, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { slashPathOf, startFakeMcpHttpServer, until, writeKimiConfig, type TestHome } from '@moonshot-ai/testkit/fixtures';
import { KapClient, KapProcess } from '@moonshot-ai/testkit/kap';
import { bash, call, fakeModelConfig, held, httpError, say, type FakeModel } from '@moonshot-ai/testkit/model';
import { homeFixtures, modelFixtures, type HomeFixtures, type ModelFixtures } from '@moonshot-ai/testkit/vitest';
import { expect, test as base } from 'vitest';

import { scenarioFixtures, type ScenarioFixtures } from './support/scenario';

const test = base.extend<HomeFixtures & ModelFixtures>({ ...homeFixtures(), ...modelFixtures() });
const instruction = 'Summarize the project notes.';
const env = { KIMI_CODE_PERSISTENCE_MINIDB_READMODEL: undefined, KIMI_CODE_EXPERIMENTAL_WORKSPACE_TASK_CENTER: '1',
  KIMI_CRON_NO_JITTER: '1', KIMI_CRON_POLL_INTERVAL_MS: '20' };
interface Task { task_id: string; session_id: string; next_fire_at: number; task: { prompt: string } }
interface Run { execution_id: string; prompt_id: string; state: string; trigger: string; turn_numbers: number[] }
interface RecordOnDisk {
  type: string; executionId?: string; promptId?: string; taskId?: string; turnId?: number; state?: string;
  ids?: string[]; reason?: string; origin?: { executionId: string; jobId: string; trigger: string }; message?: { id: string }; event?: { type: string; turnId: string };
}
async function records(wire: string) {
  const content = await readFile(wire, 'utf8');
  return content.slice(0, content.lastIndexOf('\n')).trimStart().split('\n').filter(Boolean).map(line => JSON.parse(line) as RecordOnDisk);
}
async function setup(home: TestHome, model: FakeModel) {
  await model.listen();
  await writeKimiConfig(home.dataDir, { ...fakeModelConfig(model, { type: 'openai' }), defaultPermissionMode: 'yolo' });
  const clock = join(home.home, 'cron-clock');
  await writeFile(clock, String(Date.UTC(2030, 0, 1, 0, 0, 15)));
  const options = { home, env: { ...env, KIMI_CRON_CLOCK: 'file:' + clock } };
  const server = await KapProcess.start(options);
  return { server, options, clock };
}
async function schedule(server: KapProcess, home: TestHome, model: FakeModel, extra = false) {
  const session = await server.createSession();
  model.script(call('CronCreate', { cron: '* * * * *', prompt: instruction, recurring: false }),
    ...extra ? [call('CronCreate', { cron: '0 1 * * *', prompt: 'A later reminder.' })] : [], say('Scheduled.'));
  await server.prompt(session.id, 'Schedule the reminder.');
  await server.waitIdle(session.id);
  expect(session.cwd).toBe(slashPathOf(home.workspace));
  const list = `/api/v1/workspaces/${session.workspace_id}/scheduled-tasks`;
  const tasks = (await server.rest.get<{ items: Task[] }>(list)).items;
  const task = tasks.find(item => item.task.prompt === instruction)!;
  expect(task.session_id).toBe(session.id);
  const resource = (item: Task) => list + '/sessions/' + session.id + '/tasks/' + item.task_id;
  const wire = join(home.dataDir, 'sessions', session.workspace_id, session.id, 'agents', 'main', 'wire.jsonl');
  return { session, list, task, path: resource(task), other: tasks.find(item => item !== task), resource, wire };
}

test('keeps separate manual and one-shot executions across a hard restart and reads cold history without waking the source', { timeout: 120_000 }, async ({ testHome, model }) => {
  const { server, clock } = await setup(testHome, model);
  try {
    const { session, list, task, path, other, resource, wire } = await schedule(server, testHome, model, true);
    const second = new KapClient({ origin: () => server.origin, token: () => server.token });
    const run = (client: KapClient) => client.rest.post<Run>(path + ':run', { idempotency_key: 'same-request' });
    model.script(say('Manual report.'), say('Scheduled report.'));
    const [a, b] = await Promise.all([run(server), run(second)]);
    expect(b.execution_id).toBe(a.execution_id);
    await until('manual completion on disk', async () => (await records(wire)).some(r => r.type === 'cron.execution_finished' && r.executionId === a.execution_id && r.state === 'finished'));
    expect((await run(second)).execution_id).toBe(a.execution_id);
    expect(await server.rest.get(path)).toMatchObject({ plan_state: 'active', next_fire_at: task.next_fire_at });
    await writeFile(clock, String(task.next_fire_at));
    const history = await until('both runs finished', async () => {
      const { items } = await server.rest.get<{ items: Run[] }>(path + '/runs');
      return items.length === 2 && items.every(item => item.state === 'finished') && items;
    });
    const scheduled = history.find(item => item.trigger === 'scheduled')!;
    expect(history.find(item => item.trigger === 'manual')?.execution_id).toBe(a.execution_id);
    expect(scheduled.execution_id).not.toBe(a.execution_id);
    await until('scheduled turn, execution and one-shot removal on disk', async () => {
      const rows = await records(wire);
      return rows.some(r => r.type === 'cron.execution_finished' && r.executionId === scheduled.execution_id && r.state === 'finished') &&
        rows.some(r => r.type === 'turn.ended' && r.turnId === scheduled.turn_numbers[0]) &&
        rows.some(r => r.type === 'cron.delete' && r.reason === 'one_shot_fired' && r.ids?.includes(task.task_id));
    });
    expect(model.requests('main').slice(-2).map(r => r.texts('user').at(-1))).toEqual([expect.stringContaining(instruction), expect.stringContaining(instruction)]);
    const before = await readFile(wire);
    const count = model.requests('main').length;
    const pid = server.pid;
    const tasksBefore = await second.rest.get(list);
    for (const _ of [1, 2]) {
      const socket = await second.connect();
      try {
        await socket.subscribe(session.id);
        const snapshot = socket.frames.find(frame => frame.type === 'turns' && frame['session_id'] === session.id);
        for (const run of history) {
          expect(snapshot?.['turns']).toContainEqual(expect.objectContaining({
            turn_number: run.turn_numbers[0],
            items: expect.arrayContaining([expect.objectContaining({ type: 'user_message', origin: expect.objectContaining({
              kind: 'cron', job_id: task.task_id, trigger: run.trigger, execution_id: run.execution_id,
            }) })]),
          }));
        }
        expect(await second.rest.get(path + '/runs')).toMatchObject({ items: history });
        expect(await second.rest.get(list)).toEqual(tasksBefore);
      } finally { await socket.close(); }
    }
    expect(server.pid).toBe(pid);
    expect(await readFile(wire)).toEqual(before);
    expect(model.requests('main')).toHaveLength(count);
    await server.restart('crash');
    expect(server.pid).not.toBe(pid);
    for (const _ of [1, 2]) {
      expect(await server.rest.get(list)).toMatchObject({ items: expect.arrayContaining([expect.objectContaining({ task_id: task.task_id, run_condition: 'unloaded' })]) });
      expect(await server.rest.get(path)).toMatchObject({ plan_state: 'one_shot_fired', run_condition: 'unloaded' });
      expect(await server.rest.get(path + '/runs/' + scheduled.execution_id)).toEqual(scheduled);
    }
    await expect(server.rest.post(resource(other!) + ':run', { idempotency_key: 'cold' })).rejects.toMatchObject({ code: 40945 });
    expect(await readFile(wire)).toEqual(before);
    expect(model.requests('main')).toHaveLength(count);
    await server.close();
    await writeFile(wire, '\uFEFF' + before.toString('utf8').replaceAll('\n', '\r\n'));
    const reopened = await KapProcess.start({ home: testHome, env: { ...env, KIMI_CRON_CLOCK: 'file:' + clock } });
    try {
      expect(await reopened.rest.get(path + '/runs')).toMatchObject({ items: history });
      const channel = await reopened.connect();
      await channel.subscribe(session.id);
      const turns = await reopened.turns(session.id);
      expect(turns.at(-1)?.items).toContainEqual(expect.objectContaining({ text: 'Scheduled report.' }));
      const fork = await reopened.fork(session.id);
      expect((await reopened.rest.get<{ items: Task[] }>(list)).items.every(item => item.session_id !== fork.id)).toBe(true);
      const removed = await reopened.undo(session.id, turns[0]!.turn_id);
      expect(removed.removed_turn_ids).toEqual(turns.map(turn => turn.turn_id));
      expect(await reopened.turns(session.id)).toEqual([]);
      expect(await reopened.rest.get(path + '/runs')).toMatchObject({ items: history });
      await reopened.rest.post('/api/v1/sessions/' + session.id + ':delete');
      expect((await reopened.rest.get<{ items: Task[] }>(list)).items).toEqual([]);
      await expect(reopened.rest.get(path)).rejects.toMatchObject({ code: 40401 });
      expect(existsSync(wire)).toBe(false);
    } finally { await reopened.close(); }
  } finally { await server.close(); }
});

test.for(['0', '1'])('reconciles a killed scheduled turn from its persisted handoff after restart with flag %s', { timeout: 120_000 }, async (flag, { testHome, model }) => {
  const { server, options, clock } = await setup(testHome, model);
  try {
    const { session, path, task, wire } = await schedule(server, testHome, model);
    model.script(held('scheduled-request', say('Unsent report.')));
    await writeFile(clock, String(task.next_fire_at));
    await model.hold('scheduled-request').reached();
    const run = (await server.rest.get<{ items: Run[] }>(path + '/runs')).items[0]!;
    await until('in-flight request and observed execution persisted', async () => {
      const rows = await records(wire);
      const turn = rows.find(r => r.type === 'turn.prompt' && r.promptId === run.prompt_id && r.origin?.executionId === run.execution_id);
      return turn?.origin?.jobId === task.task_id && turn.origin.trigger === 'scheduled' &&
        rows.some(r => r.type === 'cron.execution_queued' && r.taskId === task.task_id && r.executionId === run.execution_id && r.promptId === run.prompt_id) &&
        rows.some(r => r.type === 'cron.execution_handing_off' && r.executionId === run.execution_id) &&
        rows.some(r => r.type === 'context.append_message' && r.message?.id === run.prompt_id) &&
        rows.some(r => r.type === 'context.append_loop_event' && r.event?.type === 'step.begin' && r.event.turnId === String(turn.turnId)) &&
        rows.some(r => r.type === 'cron.execution_observed' && r.executionId === run.execution_id);
    });
    expect((await records(wire)).some(r => r.type === 'cron.execution_finished' && r.executionId === run.execution_id)).toBe(false);
    await server.crash();
    await until('killed model request disconnected', () => model.requests('main').at(-1)?.state === 'aborted');
    model.hold('scheduled-request').release();
    const recovered = await KapProcess.start({ ...options, env: { ...options.env, KIMI_CODE_EXPERIMENTAL_WORKSPACE_TASK_CENTER: flag } });
    try {
      const meta = await recovered.rest.get<{ capabilities: Record<string, boolean> }>('/api/v1/meta');
      const enabled = flag === '1';
      expect(meta.capabilities['workspace_task_center'] === true).toBe(enabled);
      const taskEnvelope = await (await recovered.rest.raw(path)).json();
      const runEnvelope = await (await recovered.rest.raw(path + '/runs/' + run.execution_id)).json();
      expect(taskEnvelope).toMatchObject(enabled ? { code: 0, data: { run_condition: 'unloaded', source_loaded: false } } : { code: 40418 });
      expect(runEnvelope).toMatchObject(enabled ? { code: 0, data: { state: 'running', prompt_id: run.prompt_id } } : { code: 40418 });
      expect(model.requests('main')).toHaveLength(3);
      await (await recovered.connect()).subscribe(session.id);
      await until('interrupted handoff reconciled from disk', async () => (await records(wire)).some(r =>
        r.type === 'cron.execution_finished' && r.executionId === run.execution_id && r.state === 'needs_review'));
      const afterRecovery = await (await recovered.rest.raw(path + '/runs/' + run.execution_id)).json();
      expect(afterRecovery).toMatchObject(enabled ? { code: 0, data: { state: 'needs_review' } } : { code: 40418 });
      const reconciled = await records(wire);
      expect(reconciled.filter(r => r.type === 'turn.prompt' && r.origin?.jobId === task.task_id)).toMatchObject([{ promptId: run.prompt_id }]);
      expect(reconciled.filter(r => r.type === 'cron.execution_queued' && r.taskId === task.task_id)).toMatchObject([{ executionId: run.execution_id }]);
      expect(model.requests('main')).toHaveLength(3);
    } finally { await recovered.close(); }
  } finally { model.hold('scheduled-request').release(); await server.close(); }
});

test('exposes original-session approval before writing and reports a quota failure without retrying', { timeout: 120_000 }, async ({ testHome, model }) => {
  const { server } = await setup(testHome, model);
  try {
    const { session, path, wire } = await schedule(server, testHome, model);
    model.script(say('Ready.'), bash("printf 'approved\n' >> approved.txt"), say('Saved.'),
      httpError(429, { code: 'insufficient_quota', message: 'Example quota exhausted.' }));
    await server.prompt(session.id, 'Confirm manual approvals.', { permissionMode: 'manual' });
    await server.waitIdle(session.id);
    const observer = new KapClient({ origin: () => server.origin, token: () => server.token });
    const socket = await observer.connect();
    await socket.subscribe(session.id);
    const accepted = await server.rest.post<Run>(path + ':run', { idempotency_key: 'approve' });
    const approval = await observer.waitForInteraction(session.id);
    expect(approval).toMatchObject({ kind: 'approval', request: { tool_name: 'Bash' } });
    await socket.waitFor(f => f.type === 'interaction' && f['interaction_id'] === approval.interaction_id && f['status'] === 'pending');
    const readRun = (id: string) => observer.rest.get<Run>(path + '/runs/' + id);
    await until('task waiting for the same approval', async () => (await readRun(accepted.execution_id)).state === 'waiting_approval');
    const artifact = join(testHome.workspace, 'approved.txt');
    expect(existsSync(artifact)).toBe(false);
    await observer.answer(session.id, approval.interaction_id, { kind: 'approval', decision: 'approved' });
    await until('approved run finished', async () => (await readRun(accepted.execution_id)).state === 'finished');
    expect(await readFile(artifact, 'utf8')).toBe('approved\n');
    const before = model.requests('main').length;
    const quota = await server.rest.post<Run>(path + ':run', { idempotency_key: 'quota' });
    await until('quota failure persisted', async () => (await records(wire)).some(r => r.type === 'cron.execution_finished' && r.executionId === quota.execution_id && r.state === 'failed'));
    expect(await readRun(quota.execution_id)).toMatchObject({ failure_kind: 'quota', state: 'failed' });
    expect(model.requests('main')).toHaveLength(before + 1);
    await socket.close();
  } finally { await server.close(); }
});

const live = base.extend<ScenarioFixtures>(scenarioFixtures({ provider: 'openai', env: { ...env, KIMI_CRON_MANUAL_TICK: '1' } }));
live('attributes an empty datasource refresh to this execution and preserves the last successful quote and CSV', { timeout: 60_000 }, async ({ kap, model }) => {
  const csv = 'thscode,stock_code,listed_mkt,security_type,listed_status,time,currency,close\r\nEX.O,EX,美国NASDAQ证券交易所,海外普通股,正常上市,20201207,USD,10.00\r\n';
  let empty = false;
  const mcp = await startFakeMcpHttpServer({
    tools: [{ name: 'call_data_source_tool', reply: {
      text: '[kimi-datasource] request-id: example-request · tool-call-id: example-call',
      files: [{ pathArgument: ['params', 'file_path'], allowedRoot: await realpath(tmpdir()), content: csv }],
    } }],
    intercept(request) {
      if (!empty || !request.rpcMethods.includes('tools/call')) return;
      const call = JSON.parse(request.body) as { id: number; params: { arguments: { api_name: string } } };
      if (call.params.arguments.api_name !== 'stock_finance_data_get_price') return;
      return { status: 200, json: { jsonrpc: '2.0', id: call.id, result: { isError: true, content: [
        { type: 'text', text: 'Tool API returned an error: EMPTY_DATA - Response data is empty' },
      ] } } };
    },
  });
  try {
    const session = await kap.createSession();
    const root = '/api/v1/workspaces/' + session.workspace_id;
    await kap.rest.post(root + '/trust');
    const plugin = join(kap.home.root, 'datasource-plugin');
    await mkdir(plugin);
    await writeFile(join(plugin, 'kimi.plugin.json'), JSON.stringify({ name: 'kimi-datasource', mcpServers: { data: { url: mcp.url } } }));
    await kap.rest.post('/api/v1/plugins', { source: plugin });
    const created = await kap.rest.post<{ run_id: string; card: { card_id: string } }>(root + '/market-cards', {
      security_code: 'EX.O', requested_date: '2020-12-07', adjustment: 'unadjusted', idempotency_key: 'initial',
    });
    const card = root + '/market-cards/' + created.card.card_id;
    const artifact = card + '/runs/' + created.run_id + '/artifacts/raw';
    const getCard = () => kap.rest.get<{ last_attempt: { state: string; run_id: string }; last_success?: { run_id: string; quote: { close: string; trade_date: string } } }>(card);
    const initial = await until('first quote committed', async () => (await getCard()).last_success);
    expect(initial).toMatchObject({ run_id: created.run_id, quote: { close: '10.00', trade_date: '2020-12-07' } });
    expect(await (await kap.rest.raw(artifact)).text()).toBe(csv);
    empty = true;
    model.script(call('CronCreate', { cron: '0 1 * * *', prompt: 'Refresh the saved quote.' }), say('Scheduled.'),
      call('RefreshMarketCard', { card_id: created.card.card_id }), say('Refresh submitted.'));
    await kap.prompt(session.id, 'Schedule a refresh.');
    await kap.waitIdle(session.id);
    const plans = root + '/scheduled-tasks';
    const { items: [task] } = await kap.rest.get<{ items: Task[] }>(plans);
    const path = plans + '/sessions/' + session.id + '/tasks/' + task!.task_id;
    const accepted = await kap.rest.post<Run>(path + ':run', { idempotency_key: 'extra' });
    const run = await until('Cron observes the actual market outcome', async () => {
      const current = await kap.rest.get<Run & { result_refs: unknown[] }>(path + '/runs/' + accepted.execution_id);
      return current.state === 'failed' && current;
    });
    const final = await getCard();
    expect(final.last_attempt.state).toBe('empty');
    expect(final.last_attempt.run_id).not.toBe(initial.run_id);
    expect(run).toMatchObject({ failure_kind: 'other', error: 'EMPTY_DATA', result_refs: expect.arrayContaining([{
      kind: 'market', card_id: created.card.card_id, workspace_id: session.workspace_id, run_id: final.last_attempt.run_id,
    }]) });
    expect(final.last_success).toEqual(initial);
    expect(await (await kap.rest.raw(artifact)).text()).toBe(csv);
  } finally { await mcp.close(); }
});
