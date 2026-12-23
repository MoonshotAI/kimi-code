import { queryObjects } from 'node:v8';
import { expect, it } from 'vitest';
import { createLoopProjection, restoreLoopJournal } from '#/agent/loop/journal';
import { createUndoProjection, projectActiveUndo } from '#/agent/undo/turnUndo';
import { isHumanRecordType } from '#/wire/human';
import type { WireRecord } from '#/wire/record';
import { buildUndoSwitchRecords, parseTree, restorableChain } from '#/wire/tree/index';

const text = (value: string) => [{ type: 'text', text: value }];
const prompt = (id: string): WireRecord => ({ type: 'turn.prompt', promptId: id, input: text(id) });
const message = (id: string, origin: unknown = { kind: 'user' }): WireRecord => ({
  type: 'context.append_message', message: { role: 'user', id, content: text(id), origin },
});
const event = (value: object): WireRecord => ({ type: 'context.append_loop_event', event: value });
const undo = (count: number): WireRecord => ({ type: 'context.undo', count });
const compact = { type: 'context.apply_compaction', summary: 'summary', compactedCount: 3, keptUserMessageCount: 0 };
const records: WireRecord[] = [
  { type: 'profile.bind', agentId: 'main', thinkingEffort: 'off', systemPrompt: 'system', disallowedTools: [] },
  { type: 'tools.settled', agentId: 'main', tools: [{ name: 'read', description: 'read', parameters: {} }] },
  { ...prompt('first'), turnId: 3 }, message('first'),
  { type: 'turn.cancel', turnId: 5, target: 'queued' },
  message('steer'), { type: 'turn.steer', turnId: 3, messageId: 'steer', input: text('steer') },
  { type: 'tools.set_active_tools', names: ['read'] },
  { type: 'config.update', agentId: 'main', systemPrompt: 'edited' },
  message('injected', { kind: 'injection', ownerPromptId: 'first' }),
  message('removed', { kind: 'injection', ownerPromptId: 'steer' }),
  message('free', { kind: 'injection' }), undo(0), undo(100), undo(1),
  { ...prompt('continued'), trigger: 'continue' },
  event({ type: 'step.begin', uuid: 's', turnId: '3', step: 4 }),
  ...[1, 0].map((callIndex) => event({ type: 'tool.call', name: 'read', stepUuid: 's', toolCallId: `c${callIndex}`, callIndex, args: {} })),
  event({ type: 'tool.result', toolCallId: 'c1', result: { output: 'second', note: 'note' } }),
  message('deferred'), event({ type: 'tool.result', toolCallId: 'c0', result: { output: 'first' } }),
  event({ type: 'step.end', uuid: 's', llmStreamDurationMs: 12 }),
  event({ type: 'step.begin', uuid: 'next', turnId: '3', step: 9 }), compact,
  event({ type: 'content.part', stepUuid: 'next', part: text('after')[0] }),
  event({ type: 'step.end', uuid: 'next' }), { type: 'turn.ended', turnId: 3 },
  { type: 'tools.reset_active_tools' }, undo(1),
  message('owned', { kind: 'injection', ownerPromptId: 'last' }),
  { type: 'turn.cancel', turnId: 12, target: 'queued' }, message('last'), prompt('last'),
  { type: 'turn.steer', turnId: 3, promptIds: ['legacy'], input: text('legacy') },
  undo(2), { type: 'context.clear' }, prompt('fresh'), message('fresh'), undo(1),
];
const lines = records.map((record, i) => ({ record, line: 3 * i + 1 }));

it('restores the same model input, profile and clock across every append and resume boundary', () => {
  const expected = Array.from({ length: lines.length + 1 }, (_, i) => restoreLoopJournal(records.slice(0, i)));
  for (let start = 0; start <= lines.length; start++) {
    const loop = createLoopProjection(lines.slice(0, start));
    const snapshots = [loop.snapshot()];
    for (const line of lines.slice(start)) {
      loop.append(line);
      snapshots.push(loop.snapshot());
    }
    expect(snapshots).toStrictEqual(expected.slice(start));
  }
});

it('preserves undo inputs and global cuts including paired legacy undo after a branch switch', () => {
  const human = lines.filter(({ record }) => isHumanRecordType(record.type));
  const branch = buildUndoSwitchRecords({ agentId: 'main', branch: 'b1', base: { branch: 'main', line: 12 }, reason: 'undo', turns: 1, edgeLine: 201, time: 1 });
  const switched = [...human, { line: 201, record: branch.switched }];
  const tail = [branch.legacyUndo, branch.undone, prompt('branch'), message('branch'), undo(1)].map((record, i) => ({ record, line: 202 + i }));
  for (const [seed, rest] of [[[], human], [switched, tail]] as const) {
    const projection = createUndoProjection(seed);
    const history = [...seed];
    const snapshots = [projection.snapshot()];
    const expected = [projectActiveUndo(history)];
    for (const line of rest) {
      history.push(line);
      projection.append(line);
      snapshots.push(projection.snapshot());
      expected.push(projectActiveUndo(history));
    }
    expect(snapshots).toStrictEqual(expected);
  }
  const all = [...switched, ...tail];
  const chain = restorableChain(all, parseTree(all, 206));
  expect(createLoopProjection(chain).snapshot()).toStrictEqual(restoreLoopJournal(chain.map(({ record }) => record)));
});

it('requests replay when an owned message makes an undo cut precede clear', () => {
  const history = [message('keep'), message('owned'), { type: 'context.clear' }, prompt('owned'), undo(1)];
  const rows = history.map((record, i) => ({ record, line: i + 1 }));
  const projection = createLoopProjection(rows.slice(0, -1));
  expect(projection.requiresReplay(rows.at(-1)!)).toBe(true);
  expect(() => projection.append(rows.at(-1)!)).toThrow(/replay/i);
  const result = createLoopProjection(rows).snapshot();
  expect(result).toStrictEqual(restoreLoopJournal(history));
  expect(result.input.messages).toMatchObject([{ content: text('keep') }]);
});

it('requests replay if a later id-less steer changes an earlier prompt position', () => {
  const history = ['a', 'b'].map((id) => ({ type: 'context.append_message', message: { role: 'user', content: text(id) } }));
  const rows = [...history, { type: 'turn.steer', input: text('b') }].map((record, line) => ({ record, line: line + 1 }));
  const late = { line: 4, record: { type: 'turn.steer', input: text('a') } };
  expect(createLoopProjection(rows).requiresReplay(late)).toBe(true);
  const restored = createLoopProjection([...rows, late]);
  restored.append({ line: 5, record: undo(2) });
  expect(restored.snapshot().input.messages).toMatchObject([{ content: text('a') }]);
});

it('releases source rows and expired prompt bodies while projections stay live', () => {
  class Body { readonly type = 'text'; readonly text = 'expired'; }
  class Row { constructor(readonly record: WireRecord, readonly line: number) {} }
  function load() {
    const input = [new Body()];
    const source = [new Row({ ...prompt('old'), input }, 3), new Row({ type: 'context.append_message', message: { role: 'user', content: input } }, 4)];
    const loop = createLoopProjection(source);
    const turns = createUndoProjection(source);
    expect(queryObjects(Row)).toBe(2);
    expect(queryObjects(Body)).toBe(1);
    for (const row of [new Row({ type: 'context.clear' }, 5), new Row({ ...prompt('compact'), input: [new Body()] }, 6), new Row({ ...compact, compactedCount: 0 }, 7), new Row(prompt('live'), 9)]) {
      loop.append(row);
      turns.append(row);
    }
    return { loop, turns };
  }
  const { loop, turns } = load();
  expect(queryObjects(Row)).toBe(0);
  expect(queryObjects(Body)).toBe(0);
  expect(loop.snapshot().input.nextTurnId).toBe(3);
  expect(turns.snapshot().anchors.map((a) => a.cutLine)).toEqual([8]);
});
