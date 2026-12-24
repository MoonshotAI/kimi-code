import { describe, expect, it } from 'vitest';

import { createLoopHookRegistry } from '#/hook/loop/registry';
import { createUserMessage, extractText } from '#/llm/message';
import { createLoop, type LoopEmitted, type LoopHooks } from '#/loop/index';
import { ToolExecutor } from '#/tool/tool-executor';
import { deferred, done, fullRequester } from './helpers';

function loopWith(hook: Partial<LoopHooks>) {
  return createLoop({
    requester: fullRequester(() => done('answer')),
    executor: new ToolExecutor([]),
    hook,
  });
}

describe('turn.starting prepend', () => {
  it('commits reminders in hook order before the original prompt and queued reminders', async () => {
    const registry = createLoopHookRegistry();
    const first = createUserMessage('first');
    const second = createUserMessage('second');
    const queued = createUserMessage('queued');
    const origin = { kind: 'user' };
    const prompt = createUserMessage('task', { promptId: 'task-id', origin });
    for (const message of [first, second]) {
      registry.addLoopHook({ point: 'turn.starting', hook: (event) => event.prepend?.(message) });
    }
    const loop = loopWith(registry.hook);
    const events: LoopEmitted[] = [];
    loop.subscribe((event) => events.push(event));
    loop.remind(queued);
    loop.submit(prompt);
    await loop.waitForIdle();

    expect(events.find((event) => event.type === 'turn.started')).toMatchObject({
      promptId: 'task-id', promptIds: ['task-id'], message: prompt, origin,
    });
    expect(events.filter((event) => event.type === 'message.appended' && event.step === undefined)).toMatchObject([
      { source: 'remind', message: first },
      { source: 'remind', message: second },
      { source: 'normal', message: prompt },
      { source: 'remind', message: queued },
    ]);
    expect(loop.state.messages.slice(0, 4)).toEqual([first, second, prompt, queued]);
    await loop.close();
  });

  it('omits prepend on prompt-only turns', async () => {
    const seen: unknown[] = [];
    const loop = loopWith({ 'turn.starting': (event) => { seen.push(event.prepend); } });
    const prompt = createUserMessage('only', { promptOnly: true });
    loop.submit(prompt);
    await loop.waitForIdle();
    expect(seen).toEqual([undefined]);
    expect(loop.state.messages).toEqual([prompt]);
    await loop.close();
  });

  it('discards reminders when a later hook blocks the turn', async () => {
    const registry = createLoopHookRegistry();
    registry.addLoopHook({
      point: 'turn.starting',
      hook: (event) => { if (event.turnId === 0) event.prepend?.(createUserMessage('discard')); },
    });
    registry.addLoopHook({
      point: 'turn.starting',
      hook: (event) => event.turnId === 0 ? { type: 'blocked', cause: { by: 'guard', reason: 'blocked' } } : undefined,
    });
    const loop = loopWith(registry.hook);
    loop.submit(createUserMessage('blocked', { promptId: 'p1' }));
    await loop.waitForIdle();
    expect(loop.state.messages).toEqual([]);
    expect(loop.state.inbox.remind).toEqual([]);
    loop.submit(createUserMessage('next', { promptId: 'p2' }));
    await loop.waitForIdle();
    expect(loop.state.messages.map((message) => extractText(message))).toEqual(['next', 'answer']);
    await loop.close();
  });

  it.each(['abort', 'cancel'])('discards pending prepends on %s while a hook is awaiting', async (action) => {
    const entered = deferred();
    const release = deferred();
    const loop = loopWith({
      'turn.starting': async (event) => {
        event.prepend?.(createUserMessage('discard'));
        entered.resolve();
        await release.promise;
      },
    });
    loop.submit(createUserMessage('task', { promptId: 'p1' }));
    await entered.promise;
    if (action === 'abort') loop.abort('stop');
    else loop.cancel('p1', { includeStarting: true });
    release.resolve();
    await loop.waitForIdle();
    expect(loop.state.messages).toEqual([]);
    expect(loop.state.inbox.remind).toEqual([]);
    await loop.close();
  });
});
