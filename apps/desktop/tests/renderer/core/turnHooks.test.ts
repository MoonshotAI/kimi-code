import { describe, expect, it } from 'vitest';
import {
  conversationToTurns,
  createConversationProjector,
  mergeTurnHookRuns,
  totalTurnHookRuns,
  turnHookRows,
  type ChatTurn,
} from '../../../src/renderer/core/client';
import {
  applyConversationFrame,
  type AssistantMessageItem,
  type ConversationItem,
  type ConversationTurn,
  type ConversationTurnHeader,
  type ConversationTurnHook,
  type ConversationView,
  type UserMessageItem,
} from '../../../src/renderer/core/conversation';

const AT = '2026-01-01T00:00:00.000Z';

const header = (ordinal: number, extra: Partial<ConversationTurnHeader> = {}): ConversationTurnHeader => ({
  turn_id: `t${ordinal}`,
  ordinal,
  turn_number: ordinal + 1,
  kind: 'agent',
  status: 'ended',
  outcome: 'completed',
  started_at: AT,
  steps: [],
  ...extra,
});

const turn = (ordinal: number, items: ConversationItem[], extra: Partial<ConversationTurnHeader> = {}): ConversationTurn => ({
  ...header(ordinal, extra),
  items,
});

const user = (id: string, text: string, placement: 'opener' | 'steer' = 'opener'): UserMessageItem => ({
  type: 'user_message',
  item_id: id,
  status: 'ended',
  outcome: 'completed',
  created_at: AT,
  prompt_ids: [id],
  placement,
  origin: { kind: 'user' },
  text,
  attachments: [],
  skills: [],
});

const answer = (id: string, text: string): AssistantMessageItem => ({
  type: 'assistant_message',
  item_id: id,
  status: 'ended',
  outcome: 'completed',
  step_index: 1,
  created_at: AT,
  text,
});

const preToolUse: ConversationTurnHook = { event: 'PreToolUse', source: 'command', command: 'echo pre', matcher: 'Bash', count: 2 };
const stop: ConversationTurnHook = { event: 'Stop', source: 'command', command: 'echo stop', count: 1 };
const pluginHook: ConversationTurnHook = { event: 'PreToolUse', source: 'plugin', plugin_id: 'acme.guard', count: 1 };

const project = (turns: ConversationTurn[]): ChatTurn[] => conversationToTurns(turns, { sessionId: 'session-1' });

describe('turn hooks in the conversation view', () => {
  it('takes the hooks of a turn from turn.updated and keeps them when a later update names none', () => {
    let view: ConversationView = { turns: [turn(0, [user('p0', 'go'), answer('a0', 'done')], { status: 'running', outcome: undefined })], hasMore: false };

    view = applyConversationFrame(view, { type: 'turn.updated', turn_id: 't0', hooks: [{ ...preToolUse, count: 1 }] });
    expect(view.turns[0]?.hooks).toEqual([{ ...preToolUse, count: 1 }]);

    const retry = { attempt: 1, max_attempts: 3, delay_ms: 1000, error: { code: 'overloaded', message: 'busy' } };
    view = applyConversationFrame(view, { type: 'turn.updated', turn_id: 't0', retry } as never);
    expect(view.turns[0]?.hooks).toEqual([{ ...preToolUse, count: 1 }]);
    expect(view.turns[0]?.retry).toEqual(retry);

    view = applyConversationFrame(view, { type: 'turn.updated', turn_id: 't0', hooks: [preToolUse, stop] });
    expect(view.turns[0]?.hooks).toEqual([preToolUse, stop]);
    expect(view.turns[0]?.retry).toBeUndefined();
  });

  it('takes the hooks carried by turn headers and updates a turn that already ended', () => {
    let view: ConversationView = { turns: [], hasMore: false };
    view = applyConversationFrame(view, { type: 'turn.started', turn: header(0, { status: 'running', outcome: undefined, hooks: [{ ...preToolUse, count: 1 }] }) });
    expect(view.turns[0]?.hooks).toEqual([{ ...preToolUse, count: 1 }]);

    view = applyConversationFrame(view, { type: 'turn.ended', turn: header(0, { hooks: [preToolUse] }) });
    view = applyConversationFrame(view, { type: 'turn.updated', turn_id: 't0', hooks: [preToolUse, stop] });
    expect(view.turns[0]).toMatchObject({ status: 'ended', hooks: [preToolUse, stop] });
  });
});

describe('turn hooks in the projected reply', () => {
  it('puts the hooks of a turn on its reply and leaves a turn without hooks alone', () => {
    const turns = project([
      turn(0, [user('p0', 'first'), answer('a0', 'one')], { hooks: [preToolUse, pluginHook] }),
      turn(1, [user('p1', 'second'), answer('a1', 'two')]),
    ]);

    expect(turns[1]?.hooks).toEqual([
      { event: 'PreToolUse', source: 'command', command: 'echo pre', pluginId: undefined, matcher: 'Bash', count: 2 },
      { event: 'PreToolUse', source: 'plugin', command: undefined, pluginId: 'acme.guard', matcher: undefined, count: 1 },
    ]);
    expect(turns[0]?.hooks).toBeUndefined();
    expect(turns[3]?.hooks).toBeUndefined();
  });

  it('adds up the hooks of every turn a reply spans', () => {
    const [, reply] = project([
      turn(0, [user('p0', 'go'), answer('a0', 'first')], { hooks: [preToolUse, stop] }),
      turn(1, [answer('a1', 'more')], { hooks: [{ ...preToolUse, count: 3 }] }),
    ]);

    expect(reply?.hooks?.map((hook) => [hook.event, hook.command, hook.count])).toEqual([
      ['PreToolUse', 'echo pre', 5],
      ['Stop', 'echo stop', 1],
    ]);
  });

  it('puts the hooks on the part of the reply that follows a steer', () => {
    const turns = project([
      turn(0, [user('p0', 'go'), answer('a0', 'working'), user('s0', 'also this', 'steer'), answer('a1', 'done')], { hooks: [stop] }),
    ]);

    expect(turns.map((chatTurn) => [chatTurn.role, chatTurn.hooks?.length])).toEqual([
      ['user', undefined],
      ['assistant', undefined],
      ['user', undefined],
      ['assistant', 1],
    ]);
  });

  it('projects the reply again when only the hooks of its turn changed', () => {
    const projector = createConversationProjector();
    const options = { sessionId: 's' };
    const items = [user('p0', 'go'), answer('a0', 'done')];
    const before = projector([turn(0, items)], options);
    const after = projector([turn(0, items, { hooks: [stop] })], options);

    expect(before[1]?.hooks).toBeUndefined();
    expect(after[1]?.hooks).toHaveLength(1);
  });
});

describe('turn hook summaries', () => {
  const runs = mergeTurnHookRuns([
    [
      { event: 'PreToolUse', source: 'command', command: 'echo pre', matcher: 'Bash', count: 1 },
      { event: 'Stop', source: 'command', command: 'echo stop', count: 1 },
    ],
    undefined,
    [
      { event: 'PreToolUse', source: 'command', command: 'echo pre', matcher: 'Bash', count: 2 },
      { event: 'PreToolUse', source: 'command', command: 'echo other', matcher: 'Bash', count: 2 },
      { event: 'PreToolUse', source: 'command', command: 'echo pre', matcher: 'Edit', count: 1 },
      { event: 'PreToolUse', source: 'plugin', pluginId: 'acme.guard', count: 4 },
      { event: 'PreToolUse', source: 'plugin', pluginId: 'acme.guard', matcher: 'Bash', count: 1 },
    ],
  ]);

  it('counts the same hook once and keeps hooks that differ by command, matcher, source or plugin apart', () => {
    expect(runs.map((hook) => [hook.event, hook.source, hook.command, hook.matcher, hook.pluginId, hook.count])).toEqual([
      ['PreToolUse', 'command', 'echo pre', 'Bash', undefined, 3],
      ['Stop', 'command', 'echo stop', undefined, undefined, 1],
      ['PreToolUse', 'command', 'echo other', 'Bash', undefined, 2],
      ['PreToolUse', 'command', 'echo pre', 'Edit', undefined, 1],
      ['PreToolUse', 'plugin', undefined, undefined, 'acme.guard', 4],
      ['PreToolUse', 'plugin', undefined, 'Bash', 'acme.guard', 1],
    ]);
    expect(totalTurnHookRuns(runs)).toBe(12);
  });

  it('shows one row per event with the counts of all its hooks added up, events in the order they first ran', () => {
    const rows = turnHookRows(runs);

    expect(rows).toEqual([
      { event: 'PreToolUse', count: 11 },
      { event: 'Stop', count: 1 },
    ]);
    expect(totalTurnHookRuns(rows)).toBe(totalTurnHookRuns(runs));
  });

  it('puts command hooks and plugin hooks of one event on the same row', () => {
    expect(
      turnHookRows([
        { event: 'Stop', source: 'command', command: 'echo stop', count: 1 },
        { event: 'PreToolUse', source: 'plugin', pluginId: 'acme.guard', matcher: 'Bash', count: 1 },
        { event: 'Stop', source: 'plugin', pluginId: 'acme.guard', count: 2 },
        { event: 'Stop', source: 'plugin', pluginId: 'acme.audit', count: 3 },
      ]),
    ).toEqual([
      { event: 'Stop', count: 6 },
      { event: 'PreToolUse', count: 1 },
    ]);
  });
});
