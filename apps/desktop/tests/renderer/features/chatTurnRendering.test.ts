import { describe, expect, it } from 'vitest';
import type { ChatTurn } from '../../../src/renderer/core/client/types';

import {
  activityRunTailIndex,
  assistantRenderBlocks,
  canCopyUserTurn,
  continuationChains,
  estimateUserTurnHeight,
  latestNotifyToolCallId,
  latestSettledDaemonTurnIds,
  mergeChainFileChanges,
  splitAssistantFold,
  streamingTailIndex,
  turnBlocks,
  turnToMarkdown,
  userTurnDisplayText,
} from '../../../src/renderer/features/chatTurnRendering';

function turn(over: Partial<ChatTurn> = {}): ChatTurn {
  return {
    id: 'u1',
    role: 'user',
    no: 1,
    text: '',
    ...over,
  } as ChatTurn;
}

describe('userTurnDisplayText', () => {
  it('shows the synthesized pill + args for a bundled activation with empty user text', () => {
    const t = turn({ skillActivations: [{ name: 'deploy', args: 'to prod' }] });
    expect(userTurnDisplayText(t)).toBe('[deploy](kimi-code://skill/deploy) to prod');
    expect(canCopyUserTurn(t)).toBe(true);
  });

  it('hides copy only when the projected user text is empty', () => {
    expect(canCopyUserTurn(turn())).toBe(false);
    expect(canCopyUserTurn(turn({ text: '  ' }))).toBe(false);
  });

  it('keeps the raw text for plain turns and for a skill whose arguments carry its pill', () => {
    expect(userTurnDisplayText(turn({ text: 'plain' }))).toBe('plain');
    const args = 'ship [deploy](kimi-code://skill/deploy) to prod';
    expect(userTurnDisplayText(turn({ text: args, skillActivation: { name: 'deploy', args } }))).toBe(args);
  });

  it('puts the pill of a lone skill before its arguments, so copying names the skill and a skill without arguments can be copied', () => {
    const withArgs = turn({ text: 'to prod', skillActivation: { name: 'deploy', args: 'to prod' } });
    expect(userTurnDisplayText(withArgs)).toBe('[deploy](kimi-code://skill/deploy) to prod');
    const bare = turn({ skillActivation: { name: 'deploy', path: '/skills/deploy/SKILL.md' } });
    expect(userTurnDisplayText(bare)).toBe('[deploy](kimi-code://skill/deploy?path=%2Fskills%2Fdeploy%2FSKILL.md)');
    expect(canCopyUserTurn(withArgs)).toBe(true);
    expect(canCopyUserTurn(bare)).toBe(true);
  });

  it('leaves already-visible args of an in-text pill untouched', () => {
    const t = turn({
      text: 'ship [deploy](kimi-code://skill/deploy) carefully',
      skillActivations: [{ name: 'deploy' }],
    });
    expect(userTurnDisplayText(t)).toBe('ship [deploy](kimi-code://skill/deploy) carefully');
  });
});

describe('turnBlocks / turnToMarkdown for bundled user turns', () => {
  it('emits the display text block even when turn.text is empty', () => {
    const t = turn({ skillActivations: [{ name: 'deploy' }, { name: 'review' }] });
    expect(turnBlocks(t)).toEqual([
      {
        kind: 'text',
        text: '[deploy](kimi-code://skill/deploy) [review](kimi-code://skill/review)',
      },
    ]);
    expect(turnToMarkdown(t)).toBe('[deploy](kimi-code://skill/deploy) [review](kimi-code://skill/review)');
  });

  it('copies the visible args that the bubble shows next to the pill', () => {
    const t = turn({
      text: 'ship it [deploy](kimi-code://skill/deploy)',
      skillActivations: [{ name: 'deploy', args: 'to prod' }],
    });
    expect(turnToMarkdown(t)).toBe('ship it [deploy](kimi-code://skill/deploy) to prod');
  });

  it('keeps the plain user turn unchanged', () => {
    expect(turnToMarkdown(turn({ text: 'hello there' }))).toBe('hello there');
  });
});

describe('estimateUserTurnHeight', () => {
  it.each([null, '', 'short'])('keeps a minimum text line for %s', (text) => {
    expect(estimateUserTurnHeight(text, 0, false, 10)).toBe(84);
  });

  it('caps an unmeasured long message at its default collapsed height', () => {
    expect(estimateUserTurnHeight('x'.repeat(100_000), 0, false, 10)).toBe(300);
    expect(estimateUserTurnHeight('x'.repeat(51), 0, false, 10)).toBe(108);
  });

  it('keeps the full text estimate after explicit expansion', () => {
    expect(estimateUserTurnHeight('x'.repeat(100_000), 0, true, 10)).toBe(48_060);
  });

  it('counts attachment height independently of the collapsed text limit', () => {
    expect(estimateUserTurnHeight('x'.repeat(100_000), 2, false, 10)).toBe(364);
    expect(estimateUserTurnHeight('x'.repeat(100_000), 2, true, 10)).toBe(48_124);
  });
});

describe('latestSettledDaemonTurnIds', () => {
  const settled = () => true;

  function group(daemonTurnId: number | undefined, daemonTurnContinuation?: ChatTurn['daemonTurnContinuation']): ChatTurn[] {
    return [turn({ role: 'assistant', daemonTurnId, daemonTurnContinuation })];
  }

  it('returns the newest settled turn ids first, capped at the limit', () => {
    const chains = [[group(1)], [group(2)], [group(3)], [group(4)], [group(5)]];
    expect(latestSettledDaemonTurnIds(chains, settled, 3)).toEqual([5, 4, 3]);
  });

  it('skips groups without a daemon turn id or that are not settled', () => {
    const chains = [[group(1)], [group(undefined)], [group(3)], [group(4)]];
    const isSettled = (g: readonly ChatTurn[]) => g[0]?.daemonTurnId !== 3;
    expect(latestSettledDaemonTurnIds(chains, isSettled, 3)).toEqual([4, 1]);
  });

  it('keeps scanning older groups until the limit is filled', () => {
    const chains = [[group(1)], [group(2)], [group(undefined)]];
    expect(latestSettledDaemonTurnIds(chains, settled, 3)).toEqual([2, 1]);
    expect(latestSettledDaemonTurnIds([], settled, 3)).toEqual([]);
  });

  it('includes every segment of a settled continuous chain and skips chains still handing off', () => {
    const chains = [
      [group(1, 'none')],
      [group(2, 'turn'), group(3, 'turn'), group(4, 'none')],
      [group(5, 'turn'), group(6, 'turn')],
      [group(7, 'background')],
    ];
    expect(latestSettledDaemonTurnIds(chains, settled, 2)).toEqual([7, 4, 3, 2]);
  });
});

describe('continuationChains', () => {
  it('links consecutive assistant groups only while the previous tail continues with a turn', () => {
    const a = [turn({ id: 'a1', role: 'assistant', daemonTurnId: 1, daemonTurnContinuation: 'turn' })];
    const b = [turn({ id: 'a2', role: 'assistant', daemonTurnId: 2, daemonTurnContinuation: 'background' })];
    const c = [turn({ id: 'a3', role: 'assistant', daemonTurnId: 3, daemonTurnContinuation: 'turn' })];
    const d = [turn({ id: 'a4', role: 'assistant', daemonTurnId: 4 })];
    expect(continuationChains([a, b, c, d]).map((chain) => chain.map((g) => g[0]!.id))).toEqual([
      ['a1', 'a2'],
      ['a3', 'a4'],
    ]);
  });
});

describe('mergeChainFileChanges', () => {
  it('keeps the latest segment record per normalized path and tags each file with its source turn', () => {
    const changes = mergeChainFileChanges([
      {
        turnId: 7,
        changes: [
          { path: '/work/a.ts', status: 'modified', additions: 2, deletions: 1 },
          { path: '/work/shared.ts', status: 'added', additions: 5, deletions: 0 },
        ],
      },
      {
        turnId: 8,
        changes: [
          { path: '/work/shared.ts', status: 'modified', additions: 3, deletions: 2 },
          { path: '/work/b.ts', status: 'deleted', additions: 0, deletions: 9 },
        ],
      },
    ]);
    expect(changes).toEqual([
      { path: '/work/a.ts', status: 'modified', added: 2, removed: 1, binary: undefined, oversize: undefined, daemonTurnId: 7 },
      { path: '/work/shared.ts', status: 'modified', added: 3, removed: 2, binary: undefined, oversize: undefined, daemonTurnId: 8 },
      { path: '/work/b.ts', status: 'deleted', added: 0, removed: 9, binary: undefined, oversize: undefined, daemonTurnId: 8 },
    ]);
  });
});

describe('assistantRenderBlocks progress updates', () => {
  function tool(id: string, name: string, status: 'ok' | 'running' | 'error' = 'ok') {
    return { kind: 'tool' as const, tool: { id, name, arg: '{}', status } };
  }

  function assistant(blocks: NonNullable<ChatTurn['blocks']>): ChatTurn {
    return turn({ id: 'a1', role: 'assistant', blocks });
  }

  it('gives a progress update its own row between activity runs', () => {
    const rendered = assistantRenderBlocks(
      assistant([
        tool('read-1', 'Read'),
        tool('read-2', 'Read'),
        tool('notify-1', 'NotifyUser'),
        tool('edit-1', 'Edit'),
        tool('edit-2', 'Edit'),
      ]),
    );
    expect(rendered.map((block) => block.kind)).toEqual(['activity-run', 'tool', 'activity-run']);
    expect(rendered[1]).toMatchObject({ kind: 'tool', tool: { id: 'notify-1' } });
  });

  it('keeps an update that is still being posted on its own row', () => {
    const rendered = assistantRenderBlocks(
      assistant([tool('read-1', 'Read'), tool('notify-1', 'NotifyUser', 'running')]),
    );
    expect(rendered.map((block) => block.kind)).toEqual(['activity-run', 'tool']);
  });

  it('leaves a failed update call inside the activity run', () => {
    const rendered = assistantRenderBlocks(
      assistant([tool('read-1', 'Read'), tool('notify-1', 'NotifyUser', 'error'), tool('read-2', 'Read')]),
    );
    expect(rendered).toHaveLength(1);
    expect(rendered[0]).toMatchObject({ kind: 'activity-run' });
  });

  it('keeps a progress row inside the activity run when NotifyUser is disabled', () => {
    const rendered = assistantRenderBlocks(
      assistant([tool('read-1', 'Read'), tool('notify-1', 'NotifyUser'), tool('read-2', 'Read')]),
      { notifyUserEnabled: false },
    );
    expect(rendered.map((block) => block.kind)).toEqual(['activity-run']);
    expect(rendered[0]).toMatchObject({ kind: 'activity-run' });
  });

  it('does not reuse a fold computed with a different NotifyUser flag', () => {
    const t = assistant([tool('read-1', 'Read'), tool('notify-1', 'NotifyUser'), tool('read-2', 'Read')]);
    expect(splitAssistantFold(t, { notifyUserEnabled: false }).folded.map((block) => block.kind)).toEqual([
      'activity-run',
    ]);
    expect(splitAssistantFold(t, { notifyUserEnabled: true }).folded.map((block) => block.kind)).toEqual([
      'activity-run',
      'tool',
      'activity-run',
    ]);
  });

  it('keeps each NotifyUser flag fold cached while callers alternate', () => {
    const t = assistant([tool('read-1', 'Read'), tool('notify-1', 'NotifyUser'), tool('read-2', 'Read')]);
    const off = splitAssistantFold(t, { notifyUserEnabled: false });
    const on = splitAssistantFold(t, { notifyUserEnabled: true });
    expect(splitAssistantFold(t, { notifyUserEnabled: false })).toBe(off);
    expect(splitAssistantFold(t)).toBe(on);
  });

  it('folds progress rows with the work before the reply', () => {
    const fold = splitAssistantFold(
      assistant([
        tool('read-1', 'Read'),
        tool('notify-1', 'NotifyUser'),
        tool('read-2', 'Read'),
        { kind: 'text', text: 'Fixed it.' },
      ]),
    );
    expect(fold.folded.map((block) => block.kind)).toEqual(['activity-run', 'tool', 'activity-run']);
    expect(fold.visible.map((block) => block.kind)).toEqual(['text']);
  });

  it('does not treat a progress row as the fold boundary of a turn without a reply', () => {
    const fold = splitAssistantFold(
      assistant([tool('read-1', 'Read'), tool('notify-1', 'NotifyUser'), tool('read-2', 'Read')]),
    );
    expect(fold.visible).toEqual([]);
    expect(fold.folded).toHaveLength(3);
  });

  it('keeps subagent cards standalone while bash joins activity runs', () => {
    const rendered = assistantRenderBlocks(
      assistant([
        tool('read-1', 'Read'),
        tool('bash-1', 'shell'),
        tool('read-2', 'Read'),
        tool('agent-1', 'Agent'),
        tool('read-3', 'Read'),
        tool('bash-2', 'Bash'),
        tool('read-4', 'Read'),
        tool('agent-2', 'Subagent'),
      ]),
    );
    expect(rendered.map((block) => block.kind)).toEqual(['activity-run', 'tool', 'activity-run', 'tool']);
    const foldedToolIds = rendered.flatMap((block) =>
      block.kind === 'activity-run'
        ? block.items.flatMap((item) => item.kind === 'tool' ? [item.tool.id] : [])
        : [],
    );
    expect(foldedToolIds).toEqual(['read-1', 'bash-1', 'read-2', 'read-3', 'bash-2', 'read-4']);
    const standaloneToolIds = rendered.flatMap((block) => block.kind === 'tool' ? [block.tool.id] : []);
    expect(standaloneToolIds).toEqual(['agent-1', 'agent-2']);
  });

  it('keeps swarm cards standalone, even next to other tool calls', () => {
    const rendered = assistantRenderBlocks(
      assistant([
        tool('read-1', 'Read'),
        tool('swarm-1', 'AgentSwarm'),
        tool('read-2', 'Read'),
        tool('swarm-2', 'AgentSwarm'),
      ]),
    );
    expect(rendered.map((block) => block.kind)).toEqual(['activity-run', 'tool', 'activity-run', 'tool']);
    const standaloneToolIds = rendered.flatMap((block) => block.kind === 'tool' ? [block.tool.id] : []);
    expect(standaloneToolIds).toEqual(['swarm-1', 'swarm-2']);
  });
});

describe('latestNotifyToolCallId', () => {
  function tool(id: string, name: string, status: 'ok' | 'running' | 'error' = 'ok') {
    return { kind: 'tool' as const, tool: { id, name, arg: '{}', status } };
  }

  function assistant(blocks: NonNullable<ChatTurn['blocks']>): ChatTurn {
    return turn({ id: 'a1', role: 'assistant', blocks });
  }

  it('returns the newest non-error NotifyUser call across turns', () => {
    const first = assistant([tool('n1', 'NotifyUser')]);
    const second = assistant([tool('n2', 'NotifyUser')]);
    expect(latestNotifyToolCallId([first, second])).toBe('n2');
  });

  it('skips failed NotifyUser calls and turns without one', () => {
    const first = assistant([tool('n1', 'NotifyUser')]);
    const second = assistant([tool('n2', 'NotifyUser', 'error')]);
    expect(latestNotifyToolCallId([first, second])).toBe('n1');
    expect(latestNotifyToolCallId([assistant([tool('r1', 'Read')])])).toBeUndefined();
  });
});

describe('streamingTailIndex', () => {
  function assistant(blocks: NonNullable<ChatTurn['blocks']>): ChatTurn {
    return turn({ id: 'a1', role: 'assistant', blocks });
  }

  it('does not infer a streaming tail from block position', () => {
    const t = assistant([{ kind: 'text', text: 'Previous response' }]);
    expect(streamingTailIndex(t, 'a1')).toBeNull();
  });

  it('selects the tail explicitly marked by the running step', () => {
    const t = assistant([
      { kind: 'text', text: 'Previous response' },
      { kind: 'thinking', thinking: 'Current step', streaming: true },
    ]);
    expect(streamingTailIndex(t, 'a1')).toBe(1);
    expect(streamingTailIndex(t, 'other-turn')).toBeNull();
  });

  it('does not fall back to an earlier streaming block behind a settled tail', () => {
    const t = assistant([
      { kind: 'text', text: 'Current step', streaming: true },
      { kind: 'text', text: 'Next step' },
    ]);
    expect(streamingTailIndex(t, 'a1')).toBeNull();
  });

  it('keeps completed thinking and pending tool interactions parked', () => {
    const thinking = assistant([{ kind: 'thinking', thinking: 'Done', durationMs: 1, streaming: true }]);
    expect(streamingTailIndex(thinking, 'a1')).toBeNull();

    const tool = assistant([{
      kind: 'tool',
      tool: { id: 'call-1', name: 'Read', arg: '{}', status: 'running' },
      streaming: true,
    }]);
    expect(streamingTailIndex(tool, 'a1')).toBe(0);
    expect(streamingTailIndex(tool, 'a1', [{ toolCallId: 'call-1' }])).toBeNull();
    expect(streamingTailIndex(tool, 'a1', [], [{ toolCallId: 'call-1' }])).toBeNull();
  });
});

describe('activityRunTailIndex', () => {
  function assistant(blocks: NonNullable<ChatTurn['blocks']>): ChatTurn {
    return turn({ id: 'a1', role: 'assistant', blocks });
  }

  it('keeps the activity tail live between settled streaming steps', () => {
    const thinking = assistant([{ kind: 'thinking', thinking: 'Done', durationMs: 1 }]);
    expect(streamingTailIndex(thinking, 'a1')).toBeNull();
    expect(activityRunTailIndex(thinking, 'a1')).toBe(0);
    expect(activityRunTailIndex(thinking, 'other-turn')).toBeNull();
  });

  it('settles the activity tail behind text and parks pending interactions', () => {
    const text = assistant([{ kind: 'text', text: 'Response', streaming: true }]);
    expect(activityRunTailIndex(text, 'a1')).toBeNull();

    const thinking = assistant([{ kind: 'thinking', thinking: 'Done', durationMs: 1 }]);
    expect(activityRunTailIndex(thinking, 'a1', [{ toolCallId: 'call-1' }])).toBeNull();
    expect(activityRunTailIndex(thinking, 'a1', [], [{ toolCallId: 'call-1' }])).toBeNull();

    const tool = assistant([{
      kind: 'tool',
      tool: { id: 'call-1', name: 'Read', arg: '{}', status: 'running' },
    }]);
    expect(activityRunTailIndex(tool, 'a1')).toBe(0);
    expect(activityRunTailIndex(tool, 'a1', [{ toolCallId: 'call-1' }])).toBeNull();
    expect(activityRunTailIndex(tool, 'a1', [], [{ toolCallId: 'call-1' }])).toBeNull();
  });

  it('keeps the activity tail live on a notification so its run does not fold before the model continues', () => {
    const notified = assistant([
      { kind: 'tool', tool: { id: 'call-1', name: 'Bash', arg: '{}', status: 'ok' } },
      {
        kind: 'notification',
        notification: { id: 'n1', type: 'task.completed', sourceKind: 'background_task', sourceId: 'n1', title: 'task', severity: 'info', body: 'done', raw: '{}' },
      },
    ]);
    expect(activityRunTailIndex(notified, 'a1')).toBe(1);
    expect(activityRunTailIndex(notified, 'other-turn')).toBeNull();
  });
});
