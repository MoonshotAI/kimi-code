import { existsSync } from 'node:fs';
import { writeFile } from 'node:fs/promises';
import { join } from 'node:path';

import { until } from '@moonshot-ai/testkit/fixtures';
import { bash, held, say } from '@moonshot-ai/testkit/model';
import { test as base, describe, expect } from 'vitest';

import { scenarioFixtures } from './support/scenario';
import { withoutThinkingTime } from './support/turns';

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

const POST_TOOL_HOOK_SOURCE = [
  "process.stdout.write(JSON.stringify({hookSpecificOutput:{hookEventName:'PostToolUse',appendToolOutput:'\\n<post-tool-hook>checked</post-tool-hook>'}}));",
].join('');

const PROMPT_CONTEXT_HOOK_SOURCE = [
  "const fs=require('fs');",
  "const input=JSON.parse(fs.readFileSync(0,'utf8'));",
  "const parts=Array.isArray(input.prompt)?input.prompt:[];",
  "const text=parts.map((part)=>part&&part.text||'').join('');",
  "if(text.includes('branch'))process.stdout.write(JSON.stringify({hookSpecificOutput:{hookEventName:'UserPromptSubmit',additionalContext:'Org rule: keep changes local.'}}));",
].join('');

const test = base.extend(
  scenarioFixtures({
    config: {
      promptPrediction: { enabled: false },
      hooks: [
        { event: 'UserPromptSubmit', command: `"${process.execPath}" -e ${JSON.stringify(GATE_HOOK_SOURCE)}`, timeout: 15 },
        { event: 'UserPromptSubmit', command: `"${process.execPath}" -e ${JSON.stringify(PROMPT_CONTEXT_HOOK_SOURCE)}`, timeout: 10 },
        { event: 'PostToolUse', matcher: 'Bash', command: `"${process.execPath}" -e ${JSON.stringify(POST_TOOL_HOOK_SOURCE)}`, timeout: 10 },
      ],
    },
  }),
);

function conversationMessages(request: { view: { messages: readonly { role: string; text: string; calls?: readonly unknown[] }[] } }) {
  return request.view.messages.filter((message) => !(message.role === 'user' && message.text.startsWith('<system-reminder>')));
}

function messageDigest(request: { view: { messages: readonly { role: string; text: string }[] } }): string[] {
  return conversationMessages(request).map((message) => `${message.role}:${message.text}`);
}

describe('lineA core live loop -> event -> journal oracle', () => {
  test('keeps PostToolUse hook mutations and mid-stream steer in causal order for the next model request', async ({ kap, model }) => {
    model.script(
      bash('echo base'),
      say('base ready'),
      held('steer-step', bash('echo ship'), 1),
      say('steered and kept local'),
    );
    const session = await kap.createSession();

    await kap.prompt(session.id, 'branch baseline', { promptId: 'p_base' });
    await kap.waitIdle(session.id);

    await kap.prompt(session.id, 'ship the report', { promptId: 'p_ship' });
    await model.hold('steer-step').reached();
    try {
      await kap.steer(session.id, 'do not upload it', { promptId: 'p_steer' });
    } finally {
      model.hold('steer-step').release();
    }
    await kap.waitIdle(session.id);

    const requests = model.requests('main');
    expect(requests).toHaveLength(4);

    const secondStep = requests[1]!;
    const stepMessages = conversationMessages(secondStep);
    expect(stepMessages.map((message) => message.role)).toEqual(['user', 'assistant', 'tool']);
    expect(stepMessages[0]!.text).toContain('Org rule: keep changes local.');
    expect(stepMessages[0]!.text).toContain('branch baseline');
    expect(stepMessages[1]!.calls).toHaveLength(1);
    const toolMessage = stepMessages[2]!;
    expect(toolMessage.text).toContain('base');
    expect(toolMessage.text).toContain('<post-tool-hook>checked</post-tool-hook>');
    expect(toolMessage.text.indexOf('base')).toBeLessThan(toolMessage.text.indexOf('<post-tool-hook>checked</post-tool-hook>'));

    const steeredTurn = requests[3]!;
    const steeredMessages = conversationMessages(steeredTurn);
    expect(steeredMessages.at(-1)).toMatchObject({ role: 'user', text: 'do not upload it' });
    expect(steeredMessages.filter((message) => message.role === 'assistant' && (message.calls?.length ?? 0) > 0)).toHaveLength(2);
    const lastToolIndex = steeredMessages.findLastIndex((message) => message.role === 'tool');
    expect(steeredMessages[lastToolIndex]!.text).toContain('ship');
    expect(steeredMessages[lastToolIndex]!.text).not.toContain('<post-tool-hook>');
    expect(lastToolIndex).toBe(steeredMessages.length - 2);
    expect(JSON.stringify(steeredTurn.rawBody).split('do not upload it')).toHaveLength(2);

    const turns = await kap.turns(session.id);
    expect(turns.map((turn) => turn['outcome'])).toEqual(['completed', 'completed', 'completed']);
  });

  test('session-level ESC during UserPromptSubmit gate keeps the canceled prompt out of the model and runs the next turn cleanly', async ({ kap, model }) => {
    model.script(say('clean follow-up answer'));
    const session = await kap.createSession();
    const enteredPath = join(kap.home.workspace, 'hook-entered');
    const gatePath = join(kap.home.workspace, 'gate');

    const pending = kap.prompt(session.id, 'hold-at-gate secret draft', { promptId: 'p_gate_esc' });
    await until('UserPromptSubmit hook entered', () => existsSync(enteredPath));
    await kap.rest.post(`/api/v1/sessions/${session.id}:cancel`, {});
    await writeFile(gatePath, 'open\n');
    await pending;
    await kap.waitIdle(session.id);
    expect(model.requests('main')).toEqual([]);

    await kap.prompt(session.id, 'fresh question after esc', { promptId: 'p_after_esc' });
    await kap.waitIdle(session.id);

    const requests = model.requests('main');
    expect(requests).toHaveLength(1);
    expect(JSON.stringify(requests)).not.toContain('hold-at-gate secret draft');
    expect(messageDigest(requests[0]!).at(-1)).toBe('user:fresh question after esc');
    const turns = await kap.turns(session.id);
    expect(turns.filter((turn) => turn['outcome'] === 'running')).toEqual([]);
    expect(turns.at(-1)).toMatchObject({ outcome: 'completed' });
  });

  test('targeted abort at UserPromptSubmit gate while a follow-up is queued never leaks the canceled prompt into the follow-up request', async ({ kap, model }) => {
    model.script(say('queued follow-up answer'));
    const session = await kap.createSession();
    const enteredPath = join(kap.home.workspace, 'hook-entered');
    const gatePath = join(kap.home.workspace, 'gate');

    const pending = kap.prompt(session.id, 'hold-at-gate targeted draft', { promptId: 'p_gate_target' });
    await until('UserPromptSubmit hook entered', () => existsSync(enteredPath));
    await kap.prompt(session.id, 'queued survivor', { promptId: 'p_queued_survivor' });
    const abortAck = await kap.rest.post<{ readonly aborted: boolean }>(
      `/api/v1/sessions/${session.id}/prompts/p_gate_target:abort`,
      {},
    );
    expect(abortAck).toEqual({ aborted: true });
    await writeFile(gatePath, 'open\n');
    await pending;
    await kap.waitIdle(session.id);

    const requests = model.requests('main');
    expect(JSON.stringify(requests)).not.toContain('hold-at-gate targeted draft');
    expect(requests.at(-1)).toBeDefined();
    expect(messageDigest(requests.at(-1)!).at(-1)).toBe('user:queued survivor');
    const turns = await kap.turns(session.id);
    expect(turns.at(-1)).toMatchObject({ outcome: 'completed' });
  });

  test('session cancel during an LLM stream keeps partial assistant text out of the next turn and survives KAP restart with monotonic turn numbers', async ({ kap, model }) => {
    model.script(
      say('first complete answer'),
      held('cancel-stream', say(['partial one ', 'partial two']), 1),
      say('answer after cancel'),
      say('answer after restart'),
    );
    const session = await kap.createSession();

    await kap.prompt(session.id, 'first question', { promptId: 'p_first' });
    await kap.waitIdle(session.id);

    await kap.prompt(session.id, 'stream then cancel', { promptId: 'p_cancel_stream' });
    await model.hold('cancel-stream').reached();
    try {
      await kap.rest.post(`/api/v1/sessions/${session.id}:cancel`, {});
    } finally {
      model.hold('cancel-stream').release();
    }
    await kap.waitIdle(session.id);

    await kap.prompt(session.id, 'question after cancel', { promptId: 'p_after_cancel' });
    await kap.waitIdle(session.id);

    const afterCancel = model.requests('main').at(-1)!;
    expect(conversationMessages(afterCancel).map((message) => `${message.role}:${message.text}`)).toEqual([
      'user:first question',
      'assistant:first complete answer',
      'user:stream then cancel',
      'assistant:partial one ',
      'user:question after cancel',
    ]);
    expect(JSON.stringify(afterCancel.rawBody)).not.toContain('partial two');

    const beforeRestart = await kap.turns(session.id);
    expect(beforeRestart.at(-1)).toMatchObject({ outcome: 'completed' });
    const maxTurnNumber = Math.max(...beforeRestart.map((turn) => Number(turn['turn_number'])));

    await kap.restart();
    const semanticTurns = (turns: readonly unknown[]) => JSON.parse(JSON.stringify(turns, (key, value) =>
      key === 'timing' || (key === 'usage' && typeof value === 'object' && value !== null && 'input_other' in value) ? undefined : value));
    // A running server goes on showing the thought of a stopped reply; a restarted one only shows the text, as the model gets it, so the text gets another id and time.
    const kept = (turns: Awaited<ReturnType<typeof kap.turns>>) => withoutThinkingTime(turns).map((turn) => (turn['outcome'] === 'interrupted'
      ? { ...turn, items: turn.items.filter((item) => item.type !== 'reasoning').map((item) => (item.type === 'assistant_message' ? { ...item, item_id: undefined, created_at: undefined } : item)) }
      : turn));
    expect(semanticTurns(kept(await kap.turns(session.id)))).toEqual(semanticTurns(kept(beforeRestart)));

    await kap.prompt(session.id, 'question after restart', { promptId: 'p_after_restart' });
    await kap.waitIdle(session.id);

    const afterRestart = model.requests('main').at(-1)!;
    expect(conversationMessages(afterRestart).map((message) => `${message.role}:${message.text}`)).toEqual([
      'user:first question',
      'assistant:first complete answer',
      'user:stream then cancel',
      'assistant:partial one ',
      'user:question after cancel',
      'assistant:answer after cancel',
      'user:question after restart',
    ]);
    expect(JSON.stringify(afterRestart.rawBody)).not.toContain('partial two');
    expect(Number((await kap.turns(session.id)).at(-1)!['turn_number'])).toBe(maxTurnNumber + 1);
  });
});
