import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { decode1xRecords } from '@moonshot-ai/agent-core-v2/wire/v1x';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { foldAgentWireReplay } from '../src/v2/resume-replay';

const meta = { type: 'metadata', protocol_version: '1.5', min_protocol_version: '1.5', created_at: 1000 };
const user = (id: string, text: string) => ({
  role: 'user', content: [{ type: 'text', text }], toolCalls: [], id, origin: { kind: 'user' },
});
const asst = (text: string, toolCalls: unknown[] = []) => ({
  role: 'assistant', content: [{ type: 'text', text }], toolCalls,
});
const tool = (id: string, out: string) => ({
  role: 'tool', content: [{ type: 'text', text: out }], toolCalls: [], toolCallId: id,
});

function lines(records: readonly unknown[]): string {
  return records.map((r) => (typeof r === 'string' ? r : JSON.stringify(r))).join('\n') + '\n';
}

describe('SDK foldAgentWireReplay (decode1x parity)', () => {
  let dir = '';

  beforeEach(async () => {
    dir = await mkdtemp(join(tmpdir(), 'linec-sdk-replay-'));
  });

  afterEach(async () => {
    await rm(dir, { recursive: true, force: true });
  });

  async function replayOf(name: string, content: string, turnLimit?: number) {
    const path = join(dir, `${name}.jsonl`);
    await writeFile(path, content, 'utf8');
    return foldAgentWireReplay(path, turnLimit);
  }

  it('bounds steer + compaction + tool-store history by user turn limit', async () => {
    const fixture = lines([
      meta,
      { type: 'turn.prompt', turnId: 0, promptId: 'p1', input: [{ type: 'text', text: 'first' }], origin: { kind: 'user' }, trigger: 'normal', time: 1001 },
      { type: 'context.append_message', message: user('p1', 'first'), time: 1002 },
      { type: 'context.append_loop_event', event: { type: 'step.begin', uuid: 's0-1', turnId: '0', step: 1 }, time: 1003 },
      { type: 'context.append_message', message: asst('partial', [{ type: 'function', id: 'c1', name: 'Bash', arguments: '{"command":"echo 1"}' }]), time: 1004 },
      { type: 'context.append_message', message: tool('c1', '1'), time: 1005 },
      { type: 'context.append_loop_event', event: { type: 'step.end', uuid: 's0-1', turnId: '0', step: 1, finishReason: 'tool_use', usage: { inputOther: 10, output: 5 } }, time: 1006 },
      { type: 'turn.ended', turnId: 0, reason: 'completed', time: 1007 },
      { type: 'turn.prompt', turnId: 1, promptId: 's1', input: [{ type: 'text', text: 'steered' }], origin: { kind: 'user' }, trigger: 'notify', time: 1008 },
      { type: 'context.append_message', message: user('s1', 'steered'), time: 1009 },
      { type: 'context.append_message', message: asst('after steer'), time: 1010 },
      { type: 'turn.ended', turnId: 1, reason: 'completed', requestId: 'req-1', replyModel: { provider: 'openai', model: 'mock', requestId: 'req-1' }, time: 1011 },
      { type: 'context.apply_compaction', summary: user('sum', 'summary'), compactedCount: 4, tokensAfter: 20, keptUserMessageCount: 0, time: 1012 },
      { type: 'turn.prompt', turnId: 2, promptId: 'p2', input: [{ type: 'text', text: 'second' }], origin: { kind: 'user' }, trigger: 'normal', time: 1013 },
      { type: 'context.append_message', message: user('p2', 'second'), time: 1014 },
      { type: 'context.append_message', message: asst('second reply'), time: 1015 },
      { type: 'turn.ended', turnId: 2, reason: 'completed', durationMs: 42, time: 1016 },
      { type: 'tools.update_store', key: 'todo', value: [{ title: 't1', status: 'pending' }], time: 1017 },
    ]);

    const full = await replayOf('steer-compact', fixture);
    expect(full.error).toBeUndefined();
    expect(full.toolStore['todo']).toEqual([{ title: 't1', status: 'pending' }]);
    expect(full.replay.filter((r) => r.type === 'turn_ended')).toHaveLength(3);

    const one = await replayOf('steer-compact', fixture, 1);
    expect(one.error).toBeUndefined();
    expect(one.replay.filter((r) => r.type === 'turn_ended')).toHaveLength(1);
    expect(JSON.stringify(one.replay)).toContain('second reply');

    const two = await replayOf('steer-compact', fixture, 2);
    expect(two.error).toBeUndefined();
    expect(two.replay.filter((r) => r.type === 'turn_ended')).toHaveLength(2);
  });

  it('salvages past a corrupt middle line with a line-number warning', async () => {
    const fixture = lines([
      meta,
      { type: 'turn.prompt', turnId: 0, promptId: 'p1', input: [{ type: 'text', text: 'ok0' }], origin: { kind: 'user' }, trigger: 'normal', time: 1001 },
      { type: 'context.append_message', message: user('p1', 'ok0'), time: 1002 },
      { type: 'context.append_message', message: asst('reply0'), time: 1003 },
      { type: 'turn.ended', turnId: 0, reason: 'completed', time: 1004 },
      '{"type":"turn.prompt",BROKEN',
      { type: 'turn.prompt', turnId: 1, promptId: 'p2', input: [{ type: 'text', text: 'ok1' }], origin: { kind: 'user' }, trigger: 'normal', time: 1006 },
      { type: 'context.append_message', message: user('p2', 'ok1'), time: 1007 },
      { type: 'context.append_message', message: asst('reply1'), time: 1008 },
      { type: 'turn.ended', turnId: 1, reason: 'completed', time: 1009 },
    ]);
    const folded = await replayOf('corrupt-middle', fixture);
    expect(folded.error).toBeUndefined();
    expect(folded.warning).toContain('line 6');
    expect(folded.replay.filter((r) => r.type === 'message' && r.message.role === 'user').map((r) => r.type === 'message' ? r.message.content.map((p) => p.type === 'text' ? p.text : '').join('') : '')).toEqual(['ok0', 'ok1']);
    expect(folded.replay.filter((r) => r.type === 'turn_ended')).toHaveLength(2);
  });

  it('ignores an unflushed partial JSON tail without dropping completed turns', async () => {
    const fixture =
      lines([
        meta,
        { type: 'turn.prompt', turnId: 0, promptId: 'p1', input: [{ type: 'text', text: 'done0' }], origin: { kind: 'user' }, trigger: 'normal', time: 1001 },
        { type: 'context.append_message', message: user('p1', 'done0'), time: 1002 },
        { type: 'context.append_message', message: asst('r0'), time: 1003 },
        { type: 'turn.ended', turnId: 0, reason: 'completed', time: 1004 },
      ]) + '{"type":"turn.prompt","turnId":1,"promptId":"p2"';
    const folded = await replayOf('truncated-tail', fixture);
    expect(folded.error).toBeUndefined();
    expect(folded.replay.map((r) => r.type)).toEqual(['message', 'message', 'turn_ended']);
  });

  it('salvages raw records without double hydration when a non-standard function part precedes valid partial text', async () => {
    const fixture = lines([
      meta,
      { type: 'turn.prompt', turnId: 0, promptId: 'p1', input: [{ type: 'text', text: 'run' }], origin: { kind: 'user' }, trigger: 'normal', time: 1001 },
      { type: 'context.append_message', message: user('p1', 'run'), time: 1002 },
      { type: 'context.append_loop_event', event: { type: 'step.begin', uuid: 's0-1', turnId: '0', step: 1 }, time: 1003 },
      { type: 'context.append_loop_event', event: { type: 'content.part', uuid: 'cp1', turnId: '0', step: 1, stepUuid: 's0-1', block: 0, part: { type: 'function', id: 'call_open', name: 'Bash', arguments: '{"command":"sleep 9"}', _streamIndex: 0 }, startedAt: '2026-01-01T00:00:00.000Z' }, time: 1004 },
      { type: 'context.append_loop_event', event: { type: 'content.part', uuid: 'cp2', turnId: '0', step: 1, stepUuid: 's0-1', block: 1, part: { type: 'text', text: 'partial reply' }, startedAt: '2026-01-01T00:00:01.000Z' }, time: 1005 },
      { type: 'turn.cancel', turnId: 0, time: 1006 },
    ]);
    const folded = await replayOf('unclosed-tool', fixture);
    expect(folded.error).toBeUndefined();
    expect(folded.replay).toMatchObject([
      { type: 'message', message: { role: 'user', content: [{ type: 'text', text: 'run' }] } },
      { type: 'message', message: { role: 'assistant', content: [{ type: 'text', text: 'partial reply' }] } },
    ]);
  });

  it('emits the canonical prompt.blocked code in SDK replay while decode1x turnErrors keep persisted details', async () => {
    const records = [
      meta,
      { type: 'turn.prompt', turnId: 0, promptId: 'pb', input: [{ type: 'text', text: 'blocked' }], origin: { kind: 'user' }, trigger: 'normal', time: 1001 },
      { type: 'turn.ended', turnId: 0, reason: 'blocked', promptIds: ['pb'], error: { code: 'prompt.blocked', message: 'denied by policy', details: { rule: 'custom-gate' } }, time: 1002 },
    ];
    const folded = await replayOf('blocked-at-start', lines(records));
    expect(folded.error).toBeUndefined();
    expect(folded.replay[0]).toMatchObject({
      type: 'turn_ended',
      reason: 'blocked',
      error: { code: 'prompt.blocked', message: 'denied by policy', retryable: false },
    });
    const decoded = decode1xRecords(records as unknown as Parameters<typeof decode1xRecords>[0]);
    expect(decoded.turnErrors[0]).toEqual({
      code: 'prompt.blocked',
      message: 'denied by policy',
      details: { rule: 'custom-gate' },
    });
  });
});
