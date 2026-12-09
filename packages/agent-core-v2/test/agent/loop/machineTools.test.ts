import { describe, expect, it } from 'vitest';

import { createUserMessage, extractText, type ToolMessage } from '@moonshot-ai/core/llm/message';
import { batch, call, say } from '@moonshot-ai/testkit/model';
import { testkitRequester, useTestkitModel } from '../../harness';
import { createTestLoop as createLoop } from './core/factory';
import { executorFrom } from './core/executor';

function prompt() {
  return createUserMessage('work');
}

describe('handler tool execution', () => {
  const model = useTestkitModel({ checkCalls: false });

  it('executes duplicate calls independently and preserves model result order', async () => {
    let bashCalls = 0;
    const executor = executorFrom(['Bash', 'Read'], async (context) => {
      if (context.call.name === 'Read') return { content: [{ type: 'text', text: 'read' }] };
      bashCalls += 1;
      return bashCalls === 2
        ? { content: [{ type: 'text', text: 'second failed' }], outcome: 'failed', reason: 'second failed' }
        : { content: [{ type: 'text', text: 'first ok' }] };
    });
    model().script(
      batch(call('Bash', {}, { id: 't1' }), call('Bash', {}, { id: 't1' }), call('Read', {}, { id: 't2' })),
      say('final'),
    );
    const loop = createLoop({
      requester: testkitRequester(model()),
      executor,
    });

    expect((await loop.runTurn(prompt())).type).toBe('done');
    const entries = loop.state.messages.filter((entry): entry is ToolMessage => entry.role === 'tool');
    expect(entries.map((entry) => extractText(entry))).toEqual(['first ok', 'second failed', 'read']);
    expect(entries.map((entry) => entry.attributes?.isError)).toEqual([undefined, true, undefined]);
    expect(bashCalls).toBe(2);
    await loop.close();
  });

  it('contains one tool failure without failing its sibling or the step', async () => {
    const executor = executorFrom(['Bash', 'Read'], async (context) => {
      if (context.call.name === 'Bash') throw new Error('executor exploded');
      return { content: [{ type: 'text', text: 'read ok' }] };
    });
    model().script(batch(call('Bash', {}, { id: 't1' }), call('Read', {}, { id: 't2' })), say('final'));
    const loop = createLoop({
      requester: testkitRequester(model()),
      executor,
    });

    expect((await loop.runTurn(prompt())).type).toBe('done');
    const entries = loop.state.messages.filter((entry): entry is ToolMessage => entry.role === 'tool');
    expect(entries).toHaveLength(2);
    expect(entries[0]?.attributes?.isError).toBe(true);
    expect(entries[1]?.attributes?.isError).toBeUndefined();
    expect(extractText(entries[1]!)).toBe('read ok');
    await loop.close();
  });
});
