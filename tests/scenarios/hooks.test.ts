import { existsSync } from 'node:fs';
import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';

import { until } from '@moonshot-ai/testkit/fixtures';
import { bash, held, say } from '@moonshot-ai/testkit/model';
import { test as base, describe, expect } from 'vitest';

import { scenarioFixtures, type ScenarioFixtures } from './support/scenario';

const BLOCK_REASON = 'forbidden by policy';
const GATE_HOOK_SOURCE = [
  "const fs=require('fs');",
  "const input=JSON.parse(fs.readFileSync(0,'utf8'));",
  "const parts=Array.isArray(input.prompt)?input.prompt:[];",
  "const text=parts.map((part)=>part&&part.text||'').join('');",
  "if(!text.includes('hold-at-gate'))process.exit(0);",
  "fs.writeFileSync('hook-entered','1');",
  "const done=()=>{if(fs.existsSync('gate')){watcher.close();process.exit(0);}};",
  "const watcher=fs.watch('.',done);",
  'done();',
].join('');

const VERDICT_HOOK_SOURCE = [
  "const fs=require('fs');",
  "if(!JSON.parse(fs.readFileSync(0,'utf8')).is_steer)process.exit(0);",
  "const done=()=>{const code=fs.existsSync('verdict')?fs.readFileSync('verdict','utf8'):'';if(code)process.exit(Number(code));};",
  "fs.watchFile('verdict',{interval:20},done);",
  "fs.stat('verdict',done);",
].join('');

const STOPPED_TEXT = 'hold-at-gate and stop me while I am prepared';
const STOPPED_SKILL = 'stopped-early';
const STOPPED_EARLY: ReadonlyArray<readonly [string, (kap: ScenarioFixtures['kap'], sessionId: string) => Promise<unknown>]> = [
  ['a prompt', (kap, sessionId) => kap.prompt(sessionId, STOPPED_TEXT, { promptId: 'p_stopped_early' })],
  ['a prompt with a skill', (kap, sessionId) => kap.rest.post(`/api/v1/sessions/${sessionId}/prompts`, { prompt_id: 'p_stopped_early', content: [{ type: 'text', text: STOPPED_TEXT }], skills: [{ name: STOPPED_SKILL }] })],
];

const test = base.extend<ScenarioFixtures>(
  scenarioFixtures({
    config: {
      hooks: [
        {
          event: 'UserPromptSubmit',
          matcher: 'forbidden',
          command: `"${process.execPath}" -e "process.stderr.write('${BLOCK_REASON}'); process.exit(2)"`,
        },
      ],
    },
  }),
);

const gateTest = base.extend<ScenarioFixtures>(
  scenarioFixtures({
    config: {
      hooks: [{ event: 'UserPromptSubmit', command: `"${process.execPath}" -e ${JSON.stringify(GATE_HOOK_SOURCE)}`, timeout: 10 }],
    },
  }),
);

const QUIET_HOOK = `"${process.execPath}" -e "process.exit(0)"`;
const OTHER_QUIET_HOOK = `"${process.execPath}" -e "process.exitCode = 0"`;
const NEVER_MATCHED_HOOK = `"${process.execPath}" -e "process.exit(1)"`;

const countedTest = base.extend<ScenarioFixtures>(
  scenarioFixtures({
    config: {
      hooks: [
        { event: 'PreToolUse', matcher: '^Bash$', command: QUIET_HOOK },
        { event: 'PreToolUse', matcher: '^Bash$', command: OTHER_QUIET_HOOK },
        { event: 'PreToolUse', matcher: '^Write$', command: NEVER_MATCHED_HOOK },
        { event: 'Stop', command: QUIET_HOOK },
      ],
    },
  }),
);

const verdictTest = base.extend<ScenarioFixtures>(
  scenarioFixtures({
    config: {
      hooks: [{ event: 'UserPromptSubmit', command: `"${process.execPath}" -e ${JSON.stringify(VERDICT_HOOK_SOURCE)}`, timeout: 60 }],
    },
  }),
);

describe('hooks over KAP', () => {
  countedTest('lists on each turn the hooks it ran with how often, keeping hooks that differ only by command apart, streams them as turn updates also after the turn ended, and keeps them across a restart', async ({ kap, model }) => {
    model.script(bash('echo one'), bash('echo two'), say('done'), say('nothing to run'));
    const socket = await kap.connect();
    const session = await kap.createSession();
    await socket.subscribe(session.id);
    const preToolUse = { event: 'PreToolUse', source: 'command', command: QUIET_HOOK, matcher: '^Bash$' };
    const otherPreToolUse = { ...preToolUse, command: OTHER_QUIET_HOOK };
    const stop = { event: 'Stop', source: 'command', command: QUIET_HOOK };
    const hooksOf = (frame: Readonly<Record<string, unknown>>): unknown => frame['hooks'];

    await kap.prompt(session.id, 'run two commands');
    const stopped = await socket.waitFor((frame) => frame.type === 'turn.updated' && JSON.stringify(hooksOf(frame) ?? []).includes('"Stop"'));
    await kap.waitIdle(session.id);
    expect(hooksOf(stopped)).toEqual([{ ...preToolUse, count: 2 }, { ...otherPreToolUse, count: 2 }, { ...stop, count: 1 }]);
    const frames = socket.conversation(session.id);
    expect(frames.filter((frame) => frame.type === 'turn.updated' && hooksOf(frame) !== undefined).map(hooksOf)).toEqual([
      [{ ...preToolUse, count: 1 }, { ...otherPreToolUse, count: 1 }],
      [{ ...preToolUse, count: 2 }, { ...otherPreToolUse, count: 2 }],
      [{ ...preToolUse, count: 2 }, { ...otherPreToolUse, count: 2 }, { ...stop, count: 1 }],
    ]);
    expect(frames.filter((frame) => frame.type === 'turn.ended')).toHaveLength(1);
    expect(frames.findIndex((frame) => frame.type === 'turn.ended')).toBeLessThan(frames.indexOf(stopped));

    await kap.prompt(session.id, 'just answer');
    await socket.waitFor((frame) => frame.type === 'turn.updated' && JSON.stringify(hooksOf(frame) ?? []).includes('"Stop"'), { after: socket.frames.indexOf(stopped) + 1 });
    await kap.waitIdle(session.id);
    const turns = await kap.turns(session.id);
    expect(turns.map((turn) => turn['hooks'])).toEqual([
      [{ ...preToolUse, count: 2 }, { ...otherPreToolUse, count: 2 }, { ...stop, count: 1 }],
      [{ ...stop, count: 1 }],
    ]);

    await kap.restart();
    expect(await kap.turns(session.id)).toEqual(turns);
  });

  for (const [code, left] of [['0', []], ['2', [{ prompt_id: 'p_steer', steer: 'refused' }]]] as const) {
    verdictTest(`tells every client, also one that connects later, that a script checks a steered message, and what became of it (exit code ${code})`, async ({ kap, model }) => {
      model.script(held('stream', say(['part one ', 'part two']), 1), ...(code === '0' ? [say('steered reply')] : []));
      const session = await kap.createSession();
      const early = await kap.connect();
      await early.subscribe(session.id);
      const queueWith = (inputs: readonly object[]) => (frame: { readonly type: string; readonly [key: string]: unknown }) =>
        frame.type === 'queue' && frame['session_id'] === session.id && JSON.stringify((frame['inputs'] as Record<string, unknown>[]).map(({ prompt_id, steer }) => ({ prompt_id, steer }))) === JSON.stringify(inputs);
      await kap.prompt(session.id, 'question', { promptId: 'p_question' });
      await model.hold('stream').reached();
      try {
        await kap.steer(session.id, 'steer it', { promptId: 'p_steer' });
        await early.waitFor(queueWith([{ prompt_id: 'p_steer', steer: 'checking' }]));
        const late = await kap.connect();
        await late.subscribe(session.id);
        await late.waitFor(queueWith([{ prompt_id: 'p_steer', steer: 'checking' }]));
        const marks = [early, late].map((socket) => ({ socket, after: socket.mark() }));
        await writeFile(join(kap.home.workspace, 'verdict'), code);
        for (const { socket, after } of marks) await socket.waitFor(queueWith(left), { after });
      } finally {
        model.hold('stream').release();
      }
      await kap.waitIdle(session.id);
      expect(model.requests('main').length).toBe(code === '0' ? 2 : 1);
    });
  }

  test('ends a prompt that a UserPromptSubmit hook blocks as a failed turn with the reason, without asking the model, and runs the next prompt', async ({ kap, model }) => {
    model.script(say('allowed answer'));
    const socket = await kap.connect();
    const session = await kap.createSession();
    await socket.subscribe(session.id);

    expect(await kap.prompt(session.id, 'say the forbidden word')).toMatchObject({ submitted: true, accepted_as: 'turn' });
    await kap.waitIdle(session.id);
    expect(model.requests()).toEqual([]);
    const [blocked] = await kap.turns(session.id);
    expect(blocked).toMatchObject({ status: 'ended', outcome: 'failed', end_reason: 'blocked', items: [] });
    expect(blocked?.['error']).toMatchObject({ code: 'prompt.blocked', message: expect.stringContaining(BLOCK_REASON) });

    await kap.prompt(session.id, 'say something allowed');
    await kap.waitIdle(session.id);
    const turns = await kap.turns(session.id);
    expect(turns.map((turn) => turn['outcome'])).toEqual(['failed', 'completed']);
    expect(turns[1]?.items.at(-1)).toMatchObject({ type: 'assistant_message', text: 'allowed answer' });
  });

  test('keeps the blocked prompt and its hook reason out of the next request without marking the held loop busy', async ({ kap, model }) => {
    model.script(say('answer after block'));
    const session = await kap.createSession();

    expect(await kap.prompt(session.id, 'say the forbidden word')).toMatchObject({ submitted: true, accepted_as: 'turn' });
    await kap.waitIdle(session.id);
    expect(model.requests('main')).toEqual([]);

    await kap.prompt(session.id, 'say something allowed');
    await kap.waitIdle(session.id);
    const [request] = model.requests('main');
    expect(request?.view.messages.some((message) => message.text.includes(BLOCK_REASON))).toBe(false);
    expect(request?.view.messages.some((message) => message.text.includes('say the forbidden word'))).toBe(false);
    expect(request?.userTextsSinceReply).toEqual(['say something allowed']);
  });

  test('allows manual compaction after a blocked prompt without sending the blocked prompt or its hook reason', async ({ kap, model }) => {
    model.script(say('first answer'));
    model.script(say('answer after compaction'));
    model.lane('compaction').script(say('compacted summary'));
    const session = await kap.createSession();

    await kap.prompt(session.id, 'say something allowed first');
    await kap.waitIdle(session.id);
    expect(await kap.prompt(session.id, 'say the forbidden word')).toMatchObject({ submitted: true, accepted_as: 'turn' });
    await kap.waitIdle(session.id);

    await kap.compact(session.id);
    await kap.waitIdle(session.id);
    const [compactionRequest] = model.requests('compaction');
    expect(compactionRequest?.view.messages.some((message) => message.text.includes('say something allowed first'))).toBe(true);
    expect(compactionRequest?.view.messages.some((message) => message.text.includes(BLOCK_REASON))).toBe(false);
    expect(compactionRequest?.view.messages.some((message) => message.text.includes('say the forbidden word'))).toBe(false);

    await kap.prompt(session.id, 'say something allowed');
    await kap.waitIdle(session.id);
    const turns = await kap.turns(session.id);
    expect(turns.at(-1)).toMatchObject({ outcome: 'completed' });
    expect(turns.at(-1)?.items.at(-1)).toMatchObject({ type: 'assistant_message', text: 'answer after compaction' });
  });

  gateTest.for(STOPPED_EARLY)('retracts %s aborted while the server still prepares it, so the model never sees it and it leaves no turn', async ([, submit], { kap, model }) => {
    model.script(say('answer to the next prompt'));
    const skillDir = join(kap.home.workspace, '.agents', 'skills', STOPPED_SKILL);
    await mkdir(skillDir, { recursive: true });
    await writeFile(join(skillDir, 'SKILL.md'), `---\nname: ${STOPPED_SKILL}\ndescription: Stopped right after it is sent\n---\n\n${STOPPED_TEXT}\n`);
    const session = await kap.createSession();

    const stopped = submit(kap, session.id);
    const abortAck = await kap.rest.post<{ readonly aborted: boolean }>(
      `/api/v1/sessions/${session.id}/prompts/p_stopped_early:abort`,
      {},
    );
    expect(abortAck).toEqual({ aborted: true });
    await stopped;
    await kap.waitIdle(session.id);
    expect(model.requests('main')).toEqual([]);

    await kap.prompt(session.id, 'the next prompt');
    await kap.waitIdle(session.id);
    const turns = await kap.turns(session.id);
    expect(turns.map((turn) => [turn.ordinal, turn['outcome']])).toEqual([[0, 'completed']]);
    expect(turns[0]?.items.at(-1)).toMatchObject({ type: 'assistant_message', text: 'answer to the next prompt' });
    expect(model.requests('main')).toHaveLength(1);
    expect(JSON.stringify(model.requests('main'))).not.toContain(STOPPED_TEXT);
  });

  gateTest('retracts a prompt aborted during UserPromptSubmit, reuses turn number zero, and keeps numbering across steer and restart', async ({ kap, model }) => {
    model.script(
      held('survivor-stream', say(['survivor part one ', 'survivor part two']), 1),
      say('survivor steered reply'),
    );
    const session = await kap.createSession();
    const enteredPath = join(kap.home.workspace, 'hook-entered');
    const gatePath = join(kap.home.workspace, 'gate');

    const retractedPrompt = kap.prompt(session.id, 'hold-at-gate and retract me', { promptId: 'p_retracted' });
    await until('UserPromptSubmit hook entered', () => existsSync(enteredPath));
    const abortAck = await kap.rest.post<{ readonly aborted: boolean }>(
      `/api/v1/sessions/${session.id}/prompts/p_retracted:abort`,
      {},
    );
    expect(abortAck).toEqual({ aborted: true });
    await writeFile(gatePath, 'open\n');
    await retractedPrompt;
    await kap.waitIdle(session.id);
    expect(model.requests('main')).toEqual([]);

    await kap.prompt(session.id, 'surviving question', { promptId: 'p_survivor' });
    await model.hold('survivor-stream').reached();
    try {
      await kap.steer(session.id, 'steer the survivor', { promptId: 'p_steer' });
    } finally {
      model.hold('survivor-stream').release();
    }
    await kap.waitIdle(session.id);

    const turns = await kap.turns(session.id);
    expect(turns.map((turn) => [turn.ordinal, turn['turn_number']])).toEqual([
      [0, 0],
      [1, 1],
    ]);
    expect(turns.at(-1)).toMatchObject({ outcome: 'completed' });
    const requests = model.requests('main');
    expect(requests).toHaveLength(2);
    expect(JSON.stringify(requests)).not.toContain('hold-at-gate and retract me');
    expect(requests[1]?.userTextsSinceReply.at(-1)).toBe('steer the survivor');

    await kap.restart();
    expect(await kap.turns(session.id)).toEqual(turns);
  });
});
