import { describe, expect, it } from 'vitest';

import { analyzeWireLine } from '../../src/search/wireExtract';

const line = (value: unknown): string => JSON.stringify(value);

function userRecord(text: string, time: number, origin?: unknown): string {
  return line({
    type: 'context.append_message',
    time,
    message: { role: 'user', content: [{ type: 'text', text }], origin },
  });
}

describe('analyzeWireLine messages', () => {
  it('extracts user text messages', () => {
    const out = analyzeWireLine(
      userRecord('帮我重构搜索模块', 1_700_000_000_000, { kind: 'user' }),
    ).messages;
    expect(out).toEqual([{ role: 'user', text: '帮我重构搜索模块', time: 1_700_000_000_000 }]);
  });

  it('keeps user messages without an origin', () => {
    const out = analyzeWireLine(userRecord('hello world', 1_700_000_000_000)).messages;
    expect(out).toHaveLength(1);
    expect(out[0]?.role).toBe('user');
  });

  it('joins multiple text parts of one user message', () => {
    const out = analyzeWireLine(
      line({
        type: 'context.append_message',
        time: 1_700_000_000_000,
        message: {
          role: 'user',
          content: [
            { type: 'text', text: 'first part ' },
            { type: 'image', url: 'data:...' },
            { type: 'text', text: 'second part' },
          ],
          origin: { kind: 'user' },
        },
      }),
    ).messages;
    expect(out).toEqual([
      { role: 'user', text: 'first part second part', time: 1_700_000_000_000 },
    ]);
  });

  it.each(['injection', 'system_trigger', 'retry', 'compaction_summary', 'plugin_command'])(
    'filters out origin kind %s',
    (kind) => {
      expect(
        analyzeWireLine(userRecord('not user input', 1_700_000_000_000, { kind })).messages,
      ).toEqual([]);
    },
  );

  it('filters out subagent system triggers even though they open transcript turns', () => {
    expect(
      analyzeWireLine(
        userRecord('scan the repo', 1_700_000_000_000, { kind: 'system_trigger', name: 'subagent' }),
      ).messages,
    ).toEqual([]);
  });

  it.each(['skill_activation', 'plugin_command'])(
    'keeps %s messages the user typed as a slash command',
    (kind) => {
      const out = analyzeWireLine(
        userRecord('/commit 整理提交', 1_700_000_000_000, {
          kind,
          trigger: 'user-slash',
          skillName: 'commit',
        }),
      ).messages;
      expect(out).toEqual([{ role: 'user', text: '/commit 整理提交', time: 1_700_000_000_000 }]);
    },
  );

  it.each(['model-tool', 'nested-skill'])(
    'filters out skill activations triggered by %s',
    (trigger) => {
      expect(
        analyzeWireLine(
          userRecord('skill body', 1_700_000_000_000, { kind: 'skill_activation', trigger }),
        ).messages,
      ).toEqual([]);
    },
  );

  it('ignores non-user append_message roles', () => {
    const out = analyzeWireLine(
      line({
        type: 'context.append_message',
        time: 1_700_000_000_000,
        message: { role: 'assistant', content: [{ type: 'text', text: 'assistant as message' }] },
      }),
    ).messages;
    expect(out).toEqual([]);
  });

  it('indexes only the real text of an upload-carrying user message', () => {
    const uploadRef = {
      type: 'image_url',
      imageUrl: { url: 'kimi-file://f_1?path=%2FUsers%2Falice%2Fmedia%2Ff_1.png' },
    };
    const record = (content: unknown[]): string =>
      line({
        type: 'context.append_message',
        time: 1_700_000_000_000,
        message: { role: 'user', content, origin: { kind: 'user' } },
      });

    expect(analyzeWireLine(record([uploadRef])).messages).toEqual([]);
    expect(
      analyzeWireLine(record([{ type: 'text', text: 'what is this? ' }, uploadRef])).messages,
    ).toEqual([{ role: 'user', text: 'what is this?', time: 1_700_000_000_000 }]);
  });

  it('never indexes a standalone <media path> tag, paired or not', () => {
    const legacyPair = [
      { type: 'text', text: '<image path="/Users/alice/media/f_1.png"></image>' },
      {
        type: 'image_url',
        imageUrl: { url: 'kimi-file://f_1?path=%2FUsers%2Falice%2Fmedia%2Ff_1.png' },
      },
    ];
    const record = (content: unknown[]): string =>
      line({
        type: 'context.append_message',
        time: 1_700_000_000_000,
        message: { role: 'user', content, origin: { kind: 'user' } },
      });

    expect(analyzeWireLine(record(legacyPair)).messages).toEqual([]);
    expect(
      analyzeWireLine(userRecord('<image path="/tmp/shot.png">', 1_700_000_000_000, { kind: 'user' })).messages,
    ).toEqual([]);
    expect(
      analyzeWireLine(
        userRecord('open <image path="/tmp/shot.png"> please', 1_700_000_000_000, { kind: 'user' }),
      ).messages,
    ).toEqual([
      { role: 'user', text: 'open <image path="/tmp/shot.png"> please', time: 1_700_000_000_000 },
    ]);
  });

  it('extracts assistant text content parts from loop events', () => {
    const out = analyzeWireLine(
      line({
        type: 'context.append_loop_event',
        time: 1_700_000_000_000,
        event: { type: 'content.part', part: { type: 'text', text: 'Here is the refactor plan.' } },
      }),
    ).messages;
    expect(out).toEqual([
      { role: 'assistant', text: 'Here is the refactor plan.', time: 1_700_000_000_000 },
    ]);
  });

  it('ignores thinking parts and tool events', () => {
    expect(
      analyzeWireLine(
        line({
          type: 'context.append_loop_event',
          time: 1,
          event: { type: 'content.part', part: { type: 'thinking', thinking: 'hmm' } },
        }),
      ).messages,
    ).toEqual([]);
    expect(
      analyzeWireLine(
        line({
          type: 'context.append_loop_event',
          time: 1,
          event: { type: 'tool.call', name: 'Bash', args: { command: 'ls' } },
        }),
      ).messages,
    ).toEqual([]);
    expect(
      analyzeWireLine(
        line({
          type: 'context.append_loop_event',
          time: 1,
          event: { type: 'tool.result', result: { output: 'file list' } },
        }),
      ).messages,
    ).toEqual([]);
  });

  it('ignores other record types, blank lines and unparseable JSON', () => {
    expect(analyzeWireLine(line({ type: 'metadata', protocol_version: '1.4' })).messages).toEqual([]);
    expect(analyzeWireLine(line({ type: 'turn_begin', time: 1 })).messages).toEqual([]);
    expect(analyzeWireLine('').messages).toEqual([]);
    expect(analyzeWireLine('   ').messages).toEqual([]);
    expect(analyzeWireLine('{not json').messages).toEqual([]);
    expect(analyzeWireLine('[1,2,3]').messages).toEqual([]);
  });

  it('drops messages whose text is empty after trimming', () => {
    expect(analyzeWireLine(userRecord('   ', 1_700_000_000_000, { kind: 'user' })).messages).toEqual([]);
  });

  it('normalizes second-based timestamps to epoch ms', () => {
    const out = analyzeWireLine(userRecord('seconds time', 1_700_000_000, { kind: 'user' })).messages;
    expect(out[0]?.time).toBe(1_700_000_000_000);
  });

  it('omits time when the record has no usable timestamp', () => {
    const out = analyzeWireLine(
      line({
        type: 'context.append_message',
        message: { role: 'user', content: [{ type: 'text', text: 'no time' }] },
      }),
    ).messages;
    expect(out[0]?.time).toBeUndefined();
  });
});

describe('analyzeWireLine turn effects', () => {
  const turnOf = (jsonl: string) => analyzeWireLine(jsonl).turn;

  it('user messages without an origin open an anchor turn', () => {
    expect(turnOf(userRecord('hi', 1))).toEqual({ kind: 'open', anchor: true });
    expect(turnOf(userRecord('hi', 1, { kind: 'user' }))).toEqual({ kind: 'open', anchor: true });
  });

  it('text-less user messages still open a turn (counting is index-independent)', () => {
    expect(
      turnOf(
        line({
          type: 'context.append_message',
          message: {
            role: 'user',
            content: [{ type: 'image', source: { kind: 'url', url: 'x' } }],
          },
        }),
      ),
    ).toEqual({ kind: 'open', anchor: true });
  });

  it('hidden origins do not open turns, except turn-opening system triggers', () => {
    expect(turnOf(userRecord('x', 1, { kind: 'injection', variant: 'v' }))).toEqual({
      kind: 'none',
    });
    expect(turnOf(userRecord('x', 1, { kind: 'retry' }))).toEqual({ kind: 'none' });
    expect(turnOf(userRecord('x', 1, { kind: 'system_trigger', name: 'reminder' }))).toEqual({
      kind: 'none',
    });
    expect(
      turnOf(userRecord('x', 1, { kind: 'system_trigger', name: 'goal_continuation' })),
    ).toEqual({ kind: 'open', anchor: false });
    expect(turnOf(userRecord('x', 1, { kind: 'system_trigger', name: 'subagent' }))).toEqual({
      kind: 'open',
      anchor: false,
    });
  });

  it('marker origins open a turn only for user-slash prompts', () => {
    expect(
      turnOf(userRecord('/s', 1, { kind: 'skill_activation', trigger: 'user-slash' })),
    ).toEqual({ kind: 'open', anchor: true });
    expect(turnOf(userRecord('/s', 1, { kind: 'plugin_command', trigger: 'user-slash' }))).toEqual({
      kind: 'open',
      anchor: true,
    });
    expect(turnOf(userRecord('s', 1, { kind: 'skill_activation', trigger: 'model-tool' }))).toEqual(
      {
        kind: 'none',
      },
    );
    expect(turnOf(userRecord('sum', 1, { kind: 'compaction_summary' }))).toEqual({ kind: 'none' });
  });

  it('cron / task / hook / shell_command origins open non-anchor turns', () => {
    expect(turnOf(userRecord('cron', 1, { kind: 'cron_job', jobId: 'j' }))).toEqual({
      kind: 'open',
      anchor: false,
    });
    expect(turnOf(userRecord('t', 1, { kind: 'task', taskId: 't1' }))).toEqual({
      kind: 'open',
      anchor: false,
    });
    expect(turnOf(userRecord('h', 1, { kind: 'hook_result', event: 'stop' }))).toEqual({
      kind: 'open',
      anchor: false,
    });
    expect(turnOf(userRecord('!', 1, { kind: 'shell_command', phase: 'input' }))).toEqual({
      kind: 'open',
      anchor: false,
    });
  });

  it('assistant-surviving loop events ensure a turn; tool results and bare steps do not', () => {
    expect(
      turnOf(
        line({
          type: 'context.append_message',
          message: { role: 'assistant', content: [{ type: 'text', text: 'a' }] },
        }),
      ),
    ).toEqual({ kind: 'ensure' });
    expect(
      turnOf(
        line({
          type: 'context.append_loop_event',
          event: { type: 'content.part', part: { type: 'text', text: 'a' } },
        }),
      ),
    ).toEqual({ kind: 'ensure' });
    expect(
      turnOf(
        line({
          type: 'context.append_loop_event',
          event: { type: 'tool.call', name: 'Bash', args: {} },
        }),
      ),
    ).toEqual({ kind: 'ensure' });
    expect(
      turnOf(
        line({
          type: 'context.append_loop_event',
          event: { type: 'tool.result', result: { output: 'ok' } },
        }),
      ),
    ).toEqual({ kind: 'none' });
    expect(
      turnOf(line({ type: 'context.append_loop_event', event: { type: 'step.begin' } })),
    ).toEqual({ kind: 'none' });
    expect(
      turnOf(
        line({
          type: 'context.append_loop_event',
          event: { type: 'content.part', part: { type: 'text', text: '   ' } },
        }),
      ),
    ).toEqual({ kind: 'none' });
    expect(
      turnOf(
        line({
          type: 'context.append_loop_event',
          event: { type: 'content.part', part: { type: 'think', think: 'reasoning' } },
        }),
      ),
    ).toEqual({ kind: 'ensure' });
    expect(
      turnOf(
        line({
          type: 'context.append_loop_event',
          event: { type: 'content.part', part: { type: 'think', think: '  ' } },
        }),
      ),
    ).toEqual({ kind: 'none' });
    expect(
      turnOf(
        line({
          type: 'context.append_loop_event',
          event: { type: 'content.part', part: { type: 'think', think: '', encrypted: 'sig' } },
        }),
      ),
    ).toEqual({ kind: 'ensure' });
  });

  it('system-role and tool-role messages have no effect', () => {
    expect(
      turnOf(line({ type: 'context.append_message', message: { role: 'system', content: [] } })),
    ).toEqual({ kind: 'none' });
    expect(
      turnOf(
        line({
          type: 'context.append_message',
          message: { role: 'tool', content: [{ type: 'text', text: 'out' }] },
        }),
      ),
    ).toEqual({ kind: 'none' });
  });

  it('compaction and clear do NOT renumber; undo carries its count; invalid undo is none', () => {
    expect(
      turnOf(line({ type: 'context.apply_compaction', summary: 's', compactedCount: 2 })),
    ).toEqual({ kind: 'none' });
    expect(turnOf(line({ type: 'context.clear' }))).toEqual({ kind: 'none' });
    expect(turnOf(line({ type: 'context.undo', count: 2 }))).toEqual({ kind: 'undo', count: 2 });
    expect(turnOf(line({ type: 'context.undo', count: 0 }))).toEqual({ kind: 'none' });
    expect(turnOf(line({ type: 'context.undo' }))).toEqual({ kind: 'none' });
  });

  it('other record types have no effect', () => {
    expect(turnOf(line({ type: 'metadata', protocol_version: '1.4' }))).toEqual({ kind: 'none' });
    expect(analyzeWireLine('{not json').turn).toEqual({ kind: 'none' });
  });
});

describe('analyzeWireLine step effects', () => {
  const stepOf = (jsonl: string) => analyzeWireLine(jsonl).step;

  it('step.begin maps its uuid to the wire-carried ordinal', () => {
    expect(
      stepOf(
        line({
          type: 'context.append_loop_event',
          event: { type: 'step.begin', uuid: 'u1', turnId: '0', step: 2 },
        }),
      ),
    ).toEqual({ kind: 'begin', uuid: 'u1', ordinal: 2 });
  });

  it('step.begin without a step field leaves the ordinal to the fallback counter', () => {
    expect(
      stepOf(
        line({ type: 'context.append_loop_event', event: { type: 'step.begin', uuid: 'u1' } }),
      ),
    ).toEqual({ kind: 'begin', uuid: 'u1', ordinal: undefined });
  });

  it('step.begin without a usable uuid or with an invalid ordinal degrades cleanly', () => {
    expect(
      stepOf(line({ type: 'context.append_loop_event', event: { type: 'step.begin' } })),
    ).toEqual({ kind: 'none' });
    expect(
      stepOf(
        line({
          type: 'context.append_loop_event',
          event: { type: 'step.begin', uuid: 'u1', step: -1 },
        }),
      ),
    ).toEqual({ kind: 'begin', uuid: 'u1', ordinal: undefined });
  });

  it('step.end and other loop events have no step effect', () => {
    expect(
      stepOf(line({ type: 'context.append_loop_event', event: { type: 'step.end', uuid: 'u1' } })),
    ).toEqual({ kind: 'none' });
    expect(
      stepOf(
        line({
          type: 'context.append_loop_event',
          event: { type: 'tool.call', stepUuid: 'u1', name: 'Bash', args: {} },
        }),
      ),
    ).toEqual({ kind: 'none' });
  });

  it('assistant text carries the content.part stepUuid; user text does not', () => {
    const assistant = analyzeWireLine(
      line({
        type: 'context.append_loop_event',
        time: 1_700_000_000_000,
        event: { type: 'content.part', stepUuid: 'u1', part: { type: 'text', text: 'plan' } },
      }),
    );
    expect(assistant.messages).toEqual([
      { role: 'assistant', text: 'plan', time: 1_700_000_000_000, stepUuid: 'u1' },
    ]);

    const user = analyzeWireLine(userRecord('hi', 1));
    expect(user.messages[0]?.stepUuid).toBeUndefined();
    expect(user.step).toEqual({ kind: 'none' });
  });
});
