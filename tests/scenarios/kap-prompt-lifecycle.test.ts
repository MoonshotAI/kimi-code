import { existsSync, globSync, mkdtempSync } from 'node:fs';
import { mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { until } from '@moonshot-ai/testkit/fixtures';
import { bash, held, say } from '@moonshot-ai/testkit/model';
import { afterAll, expect, test as base } from 'vitest';

import { scenarioFixtures, type ScenarioFixtures } from './support/scenario';

const HOOK_SCRIPT = `
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
const [gateDir] = process.argv.slice(2);
const input = JSON.parse(readFileSync(0, 'utf8'));
const event = input.hook_event_name ?? input.event;
const texts = (Array.isArray(input.prompt) ? input.prompt : (typeof input.prompt === 'string' ? [{ text: input.prompt }] : []))
  .map((p) => (p && p.type === 'text' ? p.text : (typeof p?.text === 'string' ? p.text : '')))
  .join('\\n');
if (event === 'UserPromptSubmit' && texts.includes('BLOCK_ME')) {
  process.stderr.write('blocked by scenario hook');
  process.exit(2);
}
if (event === 'UserPromptSubmit' && texts.includes('HOOK_FAIL')) {
  process.stderr.write('hook crashed');
  process.exit(1);
}
const slow = texts.match(/SLOW_HOOK:([a-zA-Z0-9_-]+)/);
if (event === 'UserPromptSubmit' && slow) {
  const tag = slow[1];
  writeFileSync(join(gateDir, tag + '.entered'), '1');
  const deadline = Date.now() + 15000;
  while (!existsSync(join(gateDir, tag + '.release')) && Date.now() < deadline) {
    Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 10);
  }
}
process.exit(0);
`;

const hookRoot = mkdtempSync(join(tmpdir(), 'linec-kap-gates-'));
const gateDir = join(hookRoot, 'gates');
const hookFile = join(hookRoot, 'hook.mjs');
await mkdir(gateDir, { recursive: true });
await writeFile(hookFile, HOOK_SCRIPT, 'utf8');
afterAll(async () => {
  await rm(hookRoot, { recursive: true, force: true });
});

const test = base.extend<ScenarioFixtures>(
  scenarioFixtures({
    config: {
      promptPrediction: { enabled: false },
      hooks: [{ event: 'UserPromptSubmit', command: `${JSON.stringify(process.execPath)} ${JSON.stringify(hookFile)} ${JSON.stringify(gateDir)}`, timeout: 15 }],
    },
  }),
);

test('legacy POST /prompts settles as running when released from a gated starting hook', async ({ kap, model }) => {
  const { id } = await kap.createSession();
  model.script(say('c1-ok'));
  const pending = kap.rest.post<{ status: string }>(`/api/v1/sessions/${id}/prompts`, {
    content: [{ type: 'text', text: 'SLOW_HOOK:linec_c1 hello' }],
  });
  await until('starting hook entered', () => existsSync(join(gateDir, 'linec_c1.entered')) || undefined);
  const during = await kap.prompts(id);
  expect(during.queued.map((q) => q.status)).toEqual(['queued']);

  await writeFile(join(gateDir, 'linec_c1.release'), '1');
  await expect(pending).resolves.toMatchObject({ status: 'running' });
  const idle = await kap.waitIdle(id);
  expect(idle.last_turn_outcome).toBe('completed');
});

test('legacy POST /prompts distinguishes start-blocked exit 2 from hook crash exit 1', async ({ kap, model }) => {
  const { id } = await kap.createSession();
  model.script(say('after-hook-crash'));
  await expect(
    kap.rest.post<{ status: string }>(`/api/v1/sessions/${id}/prompts`, { content: [{ type: 'text', text: 'BLOCK_ME now' }] }),
  ).resolves.toMatchObject({ status: 'blocked' });
  await expect(
    kap.rest.post<{ status: string }>(`/api/v1/sessions/${id}/prompts`, { content: [{ type: 'text', text: 'HOOK_FAIL now' }] }),
  ).resolves.toMatchObject({ status: 'running' });
  await kap.waitIdle(id);
  const turns = await kap.turns(id);
  expect(turns.map((t) => t['outcome'])).toEqual(['failed', 'completed']);
  expect(turns[0]?.items).toEqual([]);
  expect(await kap.prompts(id)).toEqual({ active: null, queued: [] });
});

test('queued prompt projection preserves metadata and attachments while :wait drains all turns', async ({ kap, model }) => {
  const { id } = await kap.createSession();
  model.script(held('linec_c3', say('head-ok')), say('q1-ok'), say('q2-ok'));
  void kap.prompt(id, 'head', { promptId: 'p_head' }).catch(() => undefined);
  await model.hold('linec_c3').reached();

  const waiting = kap.wait(id, 15_000);
  await kap.prompt(id, 'q1', { promptId: 'p_q1' });
  await kap.prompt(
    id,
    [
      { type: 'text', text: 'q2' },
      { type: 'image', source: { kind: 'base64', media_type: 'image/png', data: 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==' } },
    ],
    { promptId: 'p_q2' },
  );
  const queue = await kap.prompts(id);
  expect(queue.active?.status).toBe('running');
  expect(queue.queued.map((q) => q.prompt_id)).toEqual(['p_q1', 'p_q2']);
  expect(queue.queued[1]?.['content']).toMatchObject([expect.anything(), { type: 'image', source: { kind: 'session_media' } }]);

  model.hold('linec_c3').release();
  const settled = await waiting;
  expect(settled.timed_out).toBe(false);
  expect(settled.session.activity).toBe('idle');
  await kap.waitIdle(id);
  expect((await kap.turns(id)).map((t) => t['outcome'])).toEqual(['completed', 'completed', 'completed']);
});

test('POST /steer during held streaming settles cleanly without dropping the follow-up turn', async ({ kap, model }) => {
  const { id } = await kap.createSession();
  model.script(held('linec_c4', say(['chunk-one', 'chunk-two']), 1), say('steered-ok'));
  void kap.prompt(id, 'head', { promptId: 'p_c4_head' }).catch(() => undefined);
  await model.hold('linec_c4').reached();

  await expect(
    kap.rest.post(`/api/v1/sessions/${id}/steer`, { content: [{ type: 'text', text: 'steer body' }], prompt_id: 'p_c4_steer' }),
  ).resolves.toMatchObject({ prompt_id: 'p_c4_steer' });
  model.hold('linec_c4').release();
  await kap.waitIdle(id);
  const turns = await kap.turns(id);
  expect(turns).toHaveLength(2);
  expect(turns[1]?.items.at(-1)).toMatchObject({ type: 'assistant_message', text: 'steered-ok' });
});

test('cancel during gated turn.starting leaves no ghost queue entry and the next prompt wakes once', async ({ kap, model }) => {
  const { id } = await kap.createSession();
  model.script(say('after-esc-ok'));
  const starting = kap.rest.put(`/api/v1/sessions/${id}/prompts/p_esc`, {
    content: [{ type: 'text', text: 'SLOW_HOOK:linec_c5 cancel me' }],
  });
  await until('starting hook entered', () => existsSync(join(gateDir, 'linec_c5.entered')) || undefined);
  await expect(kap.cancel(id)).resolves.toEqual({ cancelled: true });
  await writeFile(join(gateDir, 'linec_c5.release'), '1');
  await starting;
  await kap.wait(id, 3_000);
  expect(await kap.prompts(id)).toEqual({ active: null, queued: [] });

  await kap.prompt(id, 'wake up', { promptId: 'p_wake' });
  await kap.waitIdle(id);
  expect(model.requests('main')).toHaveLength(1);
});

test('cold reload after a crash-tail wire resumes the unfinished tool turn and settles legacy POST /prompts', async ({ kap, model }) => {
  const { id } = await kap.createSession();
  model.script(bash('echo crash-tail', { id: 'call_crash_tail' }), say('before-truncate'));
  await kap.prompt(id, 'original prompt', { promptId: 'p_crash' });
  await kap.waitIdle(id);
  const home = kap.home;

  const [wireRel] = globSync(`sessions/*/${id}/agents/main/wire.jsonl`, { cwd: home.dataDir });
  expect(wireRel).toBeDefined();
  const wirePath = join(home.dataDir, wireRel!);
  const records = (await readFile(wirePath, 'utf8')).split('\n').filter(Boolean);
  let stepBegins = 0;
  let cut = -1;
  for (let i = 0; i < records.length; i++) {
    const rec = JSON.parse(records[i]!);
    const eventType = rec.type === 'context.append_loop_event' ? rec.event?.type : rec.type;
    if (eventType === 'step.begin') {
      stepBegins++;
      if (stepBegins === 2) { cut = i; break; }
    }
  }
  expect(cut).toBeGreaterThan(0);
  await writeFile(wirePath, records.slice(0, cut).join('\n') + '\n', 'utf8');

  await kap.restart();
  model.script(held('linec_c6_resume', say('resumed-ok')));
  const followUp = kap.rest.post<{ status: string }>(`/api/v1/sessions/${id}/prompts`, {
    content: [{ type: 'text', text: 'follow up after reload' }],
  });
  await model.hold('linec_c6_resume').reached();
  model.hold('linec_c6_resume').release();
  await expect(followUp).resolves.toMatchObject({ status: 'running' });
  await kap.waitIdle(id);
  expect((await kap.turns(id)).map((t) => t['outcome'])).toEqual(['interrupted', 'completed']);
});

test('cold reload preserves persisted blocked turn error code and details through restoredTurnError', async ({ kap, model }) => {
  const { id } = await kap.createSession();
  model.script(say('seed-ok'));
  await kap.prompt(id, 'seed', { promptId: 'p_seed' });
  await kap.waitIdle(id);
  const home = kap.home;
  const [wireRel] = globSync(`sessions/*/${id}/agents/main/wire.jsonl`, { cwd: home.dataDir });
  expect(wireRel).toBeDefined();
  const wirePath = join(home.dataDir, wireRel!);
  const records = (await readFile(wirePath, 'utf8')).split('\n').filter(Boolean);
  const firstTurnId = JSON.parse(records.find((line) => line.includes('"turn.ended"'))!)['turnId'] as number;
  const persistedError = { code: 'prompt.blocked', message: 'denied by policy', details: { rule: 'custom-gate' } };
  records.push(
    JSON.stringify({ type: 'turn.prompt', turnId: firstTurnId + 1, promptId: 'p_blocked', input: [{ type: 'text', text: 'blocked' }], origin: { kind: 'user' }, trigger: 'normal', time: Date.now() + 1 }),
    JSON.stringify({ type: 'turn.ended', turnId: firstTurnId + 1, reason: 'blocked', promptIds: ['p_blocked'], error: persistedError, time: Date.now() + 2 }),
  );
  await writeFile(wirePath, records.join('\n') + '\n', 'utf8');

  await kap.restart();
  const turns = await kap.turns(id);
  const blocked = turns.find((turn) => turn['end_reason'] === 'blocked');
  expect(blocked).toBeDefined();
  expect(blocked?.['outcome']).toBe('failed');
  expect(blocked?.['error']).toMatchObject({ code: 'prompt.blocked', message: 'denied by policy' });

});
