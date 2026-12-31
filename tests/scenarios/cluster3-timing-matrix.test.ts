import { existsSync } from 'node:fs';
import { readdir, readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';

import { createTestHome, kimiCliCommand, until, writeKimiConfig, type TestHome, mergeKimiConfig } from '@moonshot-ai/testkit/fixtures';
import { KapProcess } from '@moonshot-ai/testkit/kap';
import {
  agent as subagent,
  batch,
  call,
  disconnect,
  fakeModelConfig,
  held,
  httpError,
  say,
  type FakeModel,
} from '@moonshot-ai/testkit/model';
import { modelFixtures, type ModelFixtures } from '@moonshot-ai/testkit/vitest';
import { expect, test as base } from 'vitest';

const test = base.extend<ModelFixtures>(modelFixtures());
const cliCommand = kimiCliCommand();
/** The models of Kimi think before every reply. */
const THOUGHT = { type: 'reasoning' };

async function mainWire(home: TestHome, id: string): Promise<string> {
  const sessions = join(home.dataDir, 'sessions');
  for (const directory of await readdir(sessions)) {
    const wire = join(sessions, directory, id, 'agents', 'main', 'wire.jsonl');
    if (existsSync(wire)) return wire;
  }
  throw new Error(`Missing main session history for ${id}`);
}

async function readWireRecords(wire: string): Promise<Record<string, unknown>[]> {
  const text = await readFile(wire, 'utf8');
  return text.trim().split('\n').filter(Boolean).map((line) => JSON.parse(line) as Record<string, unknown>);
}

async function keepWireUpToThePrompt(wire: string): Promise<void> {
  const lines = (await readFile(wire, 'utf8')).split('\n');
  const prompt = lines.findIndex((line) => line.includes('"type":"context.append_message"'));
  expect(prompt, 'the prompt is on disk before the first model request').toBeGreaterThan(0);
  await writeFile(wire, `${lines.slice(0, prompt + 1).join('\n')}\n`);
}

function loopEventType(record: Record<string, unknown>): string | undefined {
  if (record['type'] === 'context.append_loop_event') return (record['event'] as { type: string }).type;
  return typeof record['type'] === 'string' ? record['type'] : undefined;
}

function summarizeMessages(model: FakeModel): string[] {
  return model.requests('main').flatMap((request, reqIndex) =>
    request.view.messages
      .filter((message) => !(message.role === 'user' && message.text.startsWith('<system-reminder>')))
      .map((message) => {
        const calls = (message.calls ?? []).map((c) => c.name).join(',');
        const text = message.text
          .replace(/<system-reminder>[\s\S]*?<\/system-reminder>/g, '<reminder>')
          .replace(/Wall time: [0-9.]+ seconds/g, 'Wall time: <s> seconds')
          .replace(/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/g, '<uuid>')
          .replace(/agent-[a-z0-9]+/g, 'agent-<id>')
          .replace(/\s+/g, ' ')
          .trim();
        return `req${reqIndex}:${message.role}${calls ? `[${calls}]` : ''}:${text.slice(0, 90)}`;
      }),
  );
}

async function summarizeKapTurns(kap: KapProcess, id: string): Promise<unknown[]> {
  const turns = await kap.turns(id);
  return turns.map((turn) => ({
    ordinal: turn.ordinal,
    outcome: turn['outcome'],
    endReason: turn['end_reason'] ?? null,
    turnNumber: turn['turn_number'],
    retry: turn['retry'] ?? null,
    items: turn.items.map((item) => ({
      type: item.type,
      text: typeof item['text'] === 'string' ? (item['text'] as string).slice(0, 60) : undefined,
    })),
  }));
}

function gateNodeScript(startFile: string, gateFile: string, output: string): string {
  return [
    "const fs=require('fs');",
    `fs.writeFileSync(${JSON.stringify(startFile)},'1');`,
    `const done=()=>{if(fs.existsSync(${JSON.stringify(gateFile)})){console.log(${JSON.stringify(output)});process.exit(0);}};`,
    "fs.watch('.',done);",
    'done();',
  ].join('');
}

const HOOK_GATE_SOURCE = [
  "const fs=require('fs');",
  "const input=JSON.parse(fs.readFileSync(0,'utf8'));",
  "const cmd=(input.tool_input&&input.tool_input.command)||'';",
  "const tag=cmd.includes('FAST_A')?'A':'B';",
  "if(tag==='A'){",
  "  fs.writeFileSync('hook-a-entered','1');",
  "  const done=()=>{if(fs.existsSync('hook-gate-a')){process.stdout.write(JSON.stringify({hookSpecificOutput:{hookEventName:'PostToolUse',appendToolOutput:' <hook-A>'}}));process.exit(0);}};",
  "  fs.watch('.',done);done();",
  "}else{",
  "  process.stdout.write(JSON.stringify({hookSpecificOutput:{hookEventName:'PostToolUse',appendToolOutput:' <hook-B>'}}));",
  "}",
].join('');

async function writeConfig(home: TestHome, model: FakeModel, withGateHook = false): Promise<void> {
  const hooks = withGateHook
    ? [{ event: 'PostToolUse' as const, matcher: 'Bash', command: `"${process.execPath}" -e ${JSON.stringify(HOOK_GATE_SOURCE)}`, timeout: 20 }]
    : [];
  await writeKimiConfig(home.dataDir, mergeKimiConfig(fakeModelConfig(model), { defaultPermissionMode: 'yolo', loopControl: { maxAttemptsPerStep: 3 }, hooks, promptPrediction: { enabled: false } }));
}

function parallelPair(): ReturnType<typeof batch> {
  const slowB = `${JSON.stringify(process.execPath)} -e ${JSON.stringify(gateNodeScript('b-started', 'b-gate', 'SLOW_B_DONE'))}`;
  return batch(
    call('Bash', { command: 'echo FAST_A' }, { id: 'call_a' }),
    call('Bash', { command: slowB }, { id: 'call_b' }),
  );
}

async function untilShown(kap: KapProcess, id: string, text: string): Promise<void> {
  await until(`the answer shows ${JSON.stringify(text)}`, async () => (await kap.turns(id)).some((turn) => turn.items.some((item) => item.type === 'assistant_message' && item['text'] === text)));
}

async function waitToolAPersistedBeforeStepEnd(home: TestHome, id: string, wireRef: { path: string }): Promise<string> {
  await until('tool B started', () => existsSync(join(home.workspace, 'b-started')));
  const wire = await mainWire(home, id);
  wireRef.path = wire;
  await until('tool.result for A persisted while step.end is still absent', async () => {
    const records = await readWireRecords(wire);
    return records.some((r) => JSON.stringify(r).includes('FAST_A') && loopEventType(r) === 'tool.result')
      && !records.some((r) => loopEventType(r) === 'step.end');
  });
  return readFile(wire, 'utf8');
}

test('mid-stream session ESC keeps the streamed prefix, drops the unsent tail, and leaves the next turn clean', { timeout: 60_000 }, async ({ model }) => {
  await model.listen();
  const home = await createTestHome('c3-1a-esc');
  await writeConfig(home, model);
  const kap = await KapProcess.start({ home, command: cliCommand });
  try {
    const id = (await kap.createSession()).id;
    model.script(held('s1', say(['alpha ', 'beta']), 1), say('after esc reply'));
    await kap.prompt(id, 'stream then esc', { promptId: 'p1' });
    await untilShown(kap, id, 'alpha ');
    await kap.rest.post(`/api/v1/sessions/${id}:cancel`, {});
    model.hold('s1').release();
    await kap.waitIdle(id);
    await kap.prompt(id, 'follow up after esc', { promptId: 'p2' });
    await kap.waitIdle(id);

    expect(summarizeMessages(model)).toEqual([
      'req0:user:stream then esc',
      'req1:user:stream then esc',
      'req1:assistant:alpha',
      'req1:user:follow up after esc',
    ]);
    expect(await summarizeKapTurns(kap, id)).toMatchObject([
      { outcome: 'interrupted', endReason: 'user_cancelled', items: [{ type: 'user_message', text: 'stream then esc' }, THOUGHT, { type: 'assistant_message', text: 'alpha ' }] },
      { outcome: 'completed', items: [{ type: 'user_message', text: 'follow up after esc' }, THOUGHT, { type: 'assistant_message', text: 'after esc reply' }] },
    ]);
  } finally {
    model.hold('s1').release();
    await kap.close();
  }
});

test('mid-stream steer interrupts the stream and consumes the steered input exactly once', { timeout: 60_000 }, async ({ model }) => {
  await model.listen();
  const home = await createTestHome('c3-1b-now');
  await writeConfig(home, model);
  const kap = await KapProcess.start({ home, command: cliCommand });
  try {
    const id = (await kap.createSession()).id;
    model.script(held('s1', say(['alpha ', 'beta']), 1), say('steered reply'));
    await kap.prompt(id, 'stream then steer now', { promptId: 'p1' });
    await untilShown(kap, id, 'alpha ');
    await kap.steer(id, 'interrupt now', { promptId: 'p_now' });
    model.hold('s1').release();
    await kap.waitIdle(id);

    const messages = summarizeMessages(model);
    expect(messages.filter((line) => line.includes('interrupt now'))).toEqual(['req1:user:interrupt now']);
    expect(messages).toEqual([
      'req0:user:stream then steer now',
      'req1:user:stream then steer now',
      'req1:assistant:alpha',
      'req1:user:interrupt now',
    ]);
    expect(await summarizeKapTurns(kap, id)).toMatchObject([
      { outcome: 'completed', items: [{ type: 'user_message', text: 'stream then steer now' }, THOUGHT, { type: 'assistant_message', text: 'alpha ' }] },
      { outcome: 'completed', items: [{ type: 'user_message', text: 'interrupt now' }, THOUGHT, { type: 'assistant_message', text: 'steered reply' }] },
    ]);
  } finally {
    model.hold('s1').release();
    await kap.close();
  }
});

test('a prompt queued at the tail waits for the full stream to finish before running', { timeout: 60_000 }, async ({ model }) => {
  await model.listen();
  const home = await createTestHome('c3-1c-tail');
  await writeConfig(home, model);
  const kap = await KapProcess.start({ home, command: cliCommand });
  try {
    const id = (await kap.createSession()).id;
    model.script(held('s1', say(['alpha ', 'beta']), 1), say('queued tail reply'));
    await kap.prompt(id, 'stream then queue tail', { promptId: 'p1' });
    await model.hold('s1').reached();
    await kap.prompt(id, 'queued at tail', { promptId: 'p_tail' });
    model.hold('s1').release();
    await kap.waitIdle(id);

    expect(summarizeMessages(model)).toEqual([
      'req0:user:stream then queue tail',
      'req1:user:stream then queue tail',
      'req1:assistant:alpha beta',
      'req1:user:queued at tail',
    ]);
    expect(await summarizeKapTurns(kap, id)).toMatchObject([
      { outcome: 'completed', items: [{ type: 'user_message', text: 'stream then queue tail' }, THOUGHT, { type: 'assistant_message', text: 'alpha beta' }] },
      { outcome: 'completed', items: [{ type: 'user_message', text: 'queued at tail' }, THOUGHT, { type: 'assistant_message', text: 'queued tail reply' }] },
    ]);
  } finally {
    model.hold('s1').release();
    await kap.close();
  }
});

test('SIGKILL before wire flush rolls back the unflushed draft and cold restart continues cleanly', { timeout: 60_000 }, async ({ model }) => {
  await model.listen();
  const home = await createTestHome('c3-1d-crash');
  await writeConfig(home, model);
  let kap = await KapProcess.start({ home, command: cliCommand });
  try {
    const id = (await kap.createSession()).id;
    model.script(held('s1', say(['alpha ', 'beta']), 1));
    await kap.prompt(id, 'stream then crash', { promptId: 'p1' });
    await model.hold('s1').reached();
    await kap.crash();
    model.hold('s1').release();
    await keepWireUpToThePrompt(await mainWire(home, id));
    model.expectCacheBreak('SIGKILL before wire flush drops the reminders sent after the prompt', { at: 'history' });

    model.script(say('after crash reply'));
    kap = await KapProcess.start({ home, command: cliCommand });
    await kap.prompt(id, 'follow up after crash', { promptId: 'p2' });
    await kap.waitIdle(id);

    expect(summarizeMessages(model)).toEqual([
      'req0:user:stream then crash',
      'req1:user:stream then crash',
      'req1:user:follow up after crash',
    ]);
    expect(await summarizeKapTurns(kap, id)).toMatchObject([
      { outcome: 'interrupted', endReason: 'aborted' },
      { outcome: 'completed', items: [{ type: 'user_message', text: 'follow up after crash' }, THOUGHT, { type: 'assistant_message', text: 'after crash reply' }] },
    ]);
  } finally {
    model.hold('s1').release();
    await kap.close();
  }
});

test('ESC during llm.retry backoff aborts without issuing a second request', { timeout: 60_000 }, async ({ model }) => {
  await model.listen();
  const home = await createTestHome('c3-2a-retry-esc');
  await writeConfig(home, model);
  const kap = await KapProcess.start({ home, command: cliCommand });
  try {
    const id = (await kap.createSession()).id;
    const socket = await kap.connect();
    await socket.subscribe(id);
    model.script(httpError(429, { message: 'rate limited', retryAfterMs: 3000, requestId: 'req_429_1' }));
    await kap.prompt(id, 'hit 429 then esc', { promptId: 'p1' });
    await socket.waitFor((frame) => frame.type === 'turn.updated' && frame['session_id'] === id && frame['retry'] !== null && frame['retry'] !== undefined);
    await kap.rest.post(`/api/v1/sessions/${id}:cancel`, {});
    await kap.waitIdle(id);

    expect(model.requests('main')).toHaveLength(1);
    expect(await summarizeKapTurns(kap, id)).toMatchObject([
      { outcome: 'interrupted', endReason: 'user_cancelled' },
    ]);
  } finally {
    await kap.close();
  }
});

test('a stream disconnect retries from a clean request and settles the turn once', { timeout: 60_000 }, async ({ model }) => {
  await model.listen();
  const home = await createTestHome('c3-2b-retry-ok');
  await writeConfig(home, model);
  const kap = await KapProcess.start({ home, command: cliCommand });
  try {
    const id = (await kap.createSession()).id;
    model.script(disconnect(say(['dropped partial '])), say('recovered after retry'));
    await kap.prompt(id, 'drop stream then retry', { promptId: 'p1' });
    await kap.waitIdle(id);

    expect(model.requests('main')).toHaveLength(2);
    expect(await summarizeKapTurns(kap, id)).toMatchObject([
      { outcome: 'completed', items: [{ type: 'user_message', text: 'drop stream then retry' }, THOUGHT, { type: 'assistant_message', text: 'recovered after retry' }] },
    ]);
  } finally {
    await kap.close();
  }
});

test('a non-retryable 400 after a 429 surfaces a terminal failure with attribution', { timeout: 60_000 }, async ({ model }) => {
  await model.listen();
  const home = await createTestHome('c3-2c-retry-fail');
  await writeConfig(home, model);
  const kap = await KapProcess.start({ home, command: cliCommand });
  try {
    const id = (await kap.createSession()).id;
    const socket = await kap.connect();
    await socket.subscribe(id);
    model.script(
      httpError(429, { message: 'rate limited', retryAfterMs: 100, requestId: 'req_429' }),
      httpError(400, { message: 'terminal bad request', requestId: 'req_400' }),
    );
    await kap.prompt(id, '429 then fatal 400', { promptId: 'p1' });
    await socket.waitFor((frame) => frame.type === 'turn.updated' && frame['session_id'] === id && frame['retry'] !== null && frame['retry'] !== undefined);
    await kap.waitIdle(id);
    const wire = await mainWire(home, id);

    expect(model.requests('main')).toHaveLength(2);
    const turnEnd = (await readWireRecords(wire)).find((r) => r['type'] === 'turn.ended');
    expect(turnEnd).toMatchObject({ reason: 'failed' });
    expect(await summarizeKapTurns(kap, id)).toMatchObject([
      { outcome: 'failed', endReason: 'error' },
    ]);
  } finally {
    await kap.close();
  }
});

test('a successful retry after 429 records the second request id on step.end and turn.ended', { timeout: 60_000 }, async ({ model }) => {
  await model.listen();
  const home = await createTestHome('c3-2d-429-ok');
  await writeConfig(home, model);
  const kap = await KapProcess.start({ home, command: cliCommand });
  try {
    const id = (await kap.createSession()).id;
    const socket = await kap.connect();
    await socket.subscribe(id);
    model.script(
      httpError(429, { message: 'Slow down.', retryAfterMs: 100, requestId: 'req_429_first', traceId: 'req_429_first' }),
      { ...say('recovered from 429'), headers: { 'x-request-id': 'req_ok_second', 'x-trace-id': 'req_ok_second' } },
    );
    await kap.prompt(id, '429 then retry success', { promptId: 'p1' });
    await socket.waitFor((frame) => frame.type === 'turn.updated' && frame['session_id'] === id && frame['retry'] !== null && frame['retry'] !== undefined);
    await kap.waitIdle(id);
    const wire = await mainWire(home, id);

    expect(model.requests('main')).toHaveLength(2);
    const records = await readWireRecords(wire);
    const stepEndRecord = records.find((r) => loopEventType(r) === 'step.end');
    const stepEnd = (stepEndRecord?.['event'] ?? stepEndRecord) as Record<string, unknown> | undefined;
    const turnEnd = records.find((r) => r['type'] === 'turn.ended');
    expect(stepEnd?.['requestId']).toBe('req_ok_second');
    expect(turnEnd?.['requestId']).toBe('req_ok_second');
    expect(await summarizeKapTurns(kap, id)).toMatchObject([
      { outcome: 'completed', items: [{ type: 'user_message', text: '429 then retry success' }, THOUGHT, { type: 'assistant_message', text: 'recovered from 429' }] },
    ]);
  } finally {
    await kap.close();
  }
});

test('ESC with parallel tool A persisted and tool B suspended synthesizes B cancellation and keeps tool pairing', { timeout: 60_000 }, async ({ model }) => {
  await model.listen();
  const home = await createTestHome('c3-3a-par-esc');
  await writeConfig(home, model);
  const kap = await KapProcess.start({ home, command: cliCommand });
  try {
    const id = (await kap.createSession()).id;
    model.script(parallelPair(), say('after parallel cancel reply'));
    await kap.prompt(id, 'run parallel tools then esc', { promptId: 'p1' });
    const wireRef = { path: '' };
    await waitToolAPersistedBeforeStepEnd(home, id, wireRef);
    await kap.rest.post(`/api/v1/sessions/${id}:cancel`, {});
    await kap.waitIdle(id);
    await kap.prompt(id, 'follow up after parallel cancel', { promptId: 'p2' });
    await kap.waitIdle(id);

    const messages = summarizeMessages(model);
    expect(messages.filter((line) => line.startsWith('req1:tool:'))).toEqual([
      'req1:tool:Wall time: <s> seconds FAST_A',
      'req1:tool:Wall time: <s> seconds <system>ERROR: Tool execution failed.</system> Interrupted by user',
    ]);
    expect(await summarizeKapTurns(kap, id)).toMatchObject([
      { outcome: 'interrupted', endReason: 'user_cancelled' },
      { outcome: 'completed', items: [{ type: 'user_message', text: 'follow up after parallel cancel' }, THOUGHT, { type: 'assistant_message', text: 'after parallel cancel reply' }] },
    ]);
  } finally {
    await writeFile(join(home.workspace, 'b-gate'), 'open').catch(() => undefined);
    await kap.close();
  }
});

test('parallel tools settle in call order even when B returns while A is held in a PostToolUse hook', { timeout: 60_000 }, async ({ model }) => {
  await model.listen();
  const home = await createTestHome('c3-3b-hook-order');
  await writeConfig(home, model, true);
  const kap = await KapProcess.start({ home, command: cliCommand });
  try {
    const id = (await kap.createSession()).id;
    model.script(parallelPair(), say('both tools settled'));
    await kap.prompt(id, 'run parallel tools with gated hook on A', { promptId: 'p1' });
    await until('PostToolUse hook for A entered', () => existsSync(join(home.workspace, 'hook-a-entered')));
    await until('tool B started', () => existsSync(join(home.workspace, 'b-started')));
    await writeFile(join(home.workspace, 'b-gate'), 'open');
    const wire = await mainWire(home, id);
    await until('tool B result persisted while A hook still gated', async () => {
      const text = await readFile(wire, 'utf8');
      return text.includes('SLOW_B_DONE') && !text.includes('<hook-A>');
    });
    await writeFile(join(home.workspace, 'hook-gate-a'), 'open');
    await kap.waitIdle(id);

    expect(summarizeMessages(model)).toEqual([
      'req0:user:run parallel tools with gated hook on A',
      'req1:user:run parallel tools with gated hook on A',
      'req1:assistant[Bash,Bash]:',
      'req1:tool:Wall time: <s> seconds FAST_A <hook-A>',
      'req1:tool:Wall time: <s> seconds SLOW_B_DONE <hook-B>',
    ]);
    expect(await summarizeKapTurns(kap, id)).toMatchObject([
      { outcome: 'completed', items: [{ type: 'user_message', text: 'run parallel tools with gated hook on A' }, THOUGHT, { type: 'tool_call' }, { type: 'tool_call' }, THOUGHT, { type: 'assistant_message', text: 'both tools settled' }] },
    ]);
  } finally {
    await writeFile(join(home.workspace, 'b-gate'), 'open').catch(() => undefined);
    await writeFile(join(home.workspace, 'hook-gate-a'), 'open').catch(() => undefined);
    await kap.close();
  }
});

test('a background subagent notification arriving during a gated parallel tool is delivered in the next turn', { timeout: 90_000 }, async ({ model }) => {
  await model.listen();
  const home = await createTestHome('c3-3c-bg-notify');
  await writeConfig(home, model);
  const kap = await KapProcess.start({ home, command: cliCommand });
  try {
    const id = (await kap.createSession()).id;
    const socket = await kap.connect();
    await socket.subscribe(id);
    model.lane('subagent').script(say('BG_SUBAGENT_DONE'));
    model.script(
      batch(
        subagent({ description: 'background lookup', prompt: 'Return BG_SUBAGENT_DONE', run_in_background: true }, { id: 'call_bg' }),
        call('Bash', { command: 'echo FAST_A' }, { id: 'call_a' }),
        call('Bash', { command: `${JSON.stringify(process.execPath)} -e ${JSON.stringify(gateNodeScript('b-started', 'b-gate', 'SLOW_B_DONE'))}` }, { id: 'call_b' }),
      ),
      say('main step after tools'),
    );
    await kap.prompt(id, 'run background subagent and gated tool B', { promptId: 'p1' });
    await until('tool B started', () => existsSync(join(home.workspace, 'b-started')));
    await until('background subagent LLM finished while B still gated', () => model.requests('subagent').length === 1);
    await socket.waitFor((frame) =>
      frame.type === 'task' && frame['session_id'] === id &&
      frame['kind'] === 'subagent' && frame['status'] === 'ended' && frame['outcome'] === 'completed');
    expect(model.requests('main')).toHaveLength(1);
    await writeFile(join(home.workspace, 'b-gate'), 'open');
    await kap.waitIdle(id);

    const messages = summarizeMessages(model);
    expect(messages.filter((line) => line.startsWith('req1:tool:') && line.includes('Wall time:'))).toEqual([
      'req1:tool:Wall time: <s> seconds FAST_A',
      'req1:tool:Wall time: <s> seconds SLOW_B_DONE',
    ]);
    expect(messages.some((line) => line.includes('type=\\"task.completed\\"') || line.includes('type="task.completed"'))).toBe(true);
    expect(await summarizeKapTurns(kap, id)).toMatchObject([
      { outcome: 'completed', items: [{ type: 'user_message', text: 'run background subagent and gated tool B' }, THOUGHT, { type: 'tool_call' }, { type: 'tool_call' }, { type: 'tool_call' }] },
      { outcome: 'completed', items: [{ type: 'notification' }, THOUGHT, { type: 'assistant_message', text: 'main step after tools' }] },
    ]);
  } finally {
    await writeFile(join(home.workspace, 'b-gate'), 'open').catch(() => undefined);
    await kap.close();
  }
});

test('SIGKILL after tool.result but before step.end restores both tool results on cold restart without cache break', { timeout: 60_000 }, async ({ model }) => {
  await model.listen();
  const home = await createTestHome('c3-4-crash-no-stepend');
  await writeConfig(home, model);
  let kap = await KapProcess.start({ home, command: cliCommand });
  try {
    const id = (await kap.createSession()).id;
    model.script(parallelPair());
    await kap.prompt(id, 'crash after tool.result before step.end', { promptId: 'p1' });
    const wireRef = { path: '' };
    await waitToolAPersistedBeforeStepEnd(home, id, wireRef);
    await kap.crash();
    await writeFile(join(home.workspace, 'b-gate'), 'open').catch(() => undefined);

    model.script(say('cold restart recovered reply'));
    kap = await KapProcess.start({ home, command: cliCommand });
    await kap.prompt(id, 'follow up after cold restart', { promptId: 'p2' });
    await kap.waitIdle(id);

    const toolLines = summarizeMessages(model).filter((line) => line.startsWith('req1:tool:'));
    expect(toolLines[0]).toBe('req1:tool:Wall time: <s> seconds FAST_A');
    expect(toolLines[1]).toContain('Tool execution was interrupted');
    expect(await summarizeKapTurns(kap, id)).toMatchObject([
      { outcome: 'interrupted', endReason: 'aborted', items: [{ type: 'user_message', text: 'crash after tool.result before step.end' }, THOUGHT, { type: 'tool_call' }, { type: 'tool_call' }] },
      { outcome: 'completed', items: [{ type: 'user_message', text: 'follow up after cold restart' }, THOUGHT, { type: 'assistant_message', text: 'cold restart recovered reply' }] },
    ]);
  } finally {
    await writeFile(join(home.workspace, 'b-gate'), 'open').catch(() => undefined);
    await kap.close();
  }
});
