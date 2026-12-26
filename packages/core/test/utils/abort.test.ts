import { getEventListeners } from 'node:events';
import { runInNewContext } from 'node:vm';
import { setFlagsFromString } from 'node:v8';
import { MessageChannel } from 'node:worker_threads';

import { describe, expect, it } from 'vitest';

import { createActor } from '#/actor/actor';
import { createUserMessage } from '#/llm/message';
import { createLoop } from '#/loop/index';
import { ToolExecutor } from '#/tool/tool-executor';
import { onAbort } from '#/utils/abort';
import { waitEvent } from '#/utils/wait';
import { done, fullRequester } from '../loop/helpers';

type GcFunction = (options?: { execution?: 'async' }) => Promise<void>;

function createGc(): GcFunction {
  setFlagsFromString('--expose-gc');
  return runInNewContext('gc') as GcFunction;
}

function nextMacrotask(): Promise<void> {
  const { port1, port2 } = new MessageChannel();
  return new Promise<void>((resolve) => {
    port1.once('message', () => {
      port1.close();
      port2.close();
      resolve();
    });
    port2.postMessage(undefined);
  });
}

async function expectWeakRefsCollected(gc: GcFunction, ...groups: readonly (readonly WeakRef<object>[])[]): Promise<void> {
  const all = groups.flat();
  for (let attempt = 0; attempt < 8 && all.some((ref) => ref.deref() !== undefined); attempt += 1) {
    await nextMacrotask();
    await gc({ execution: 'async' });
  }
  for (const group of groups) {
    expect(group.filter((ref) => ref.deref() !== undefined)).toHaveLength(0);
  }
}

describe('onAbort', () => {
  it('invokes synchronously once when the signal is already aborted and returns a safe disposable', () => {
    const controller = new AbortController();
    controller.abort('already');
    let calls = 0;
    const disposable = onAbort(controller.signal, () => {
      calls += 1;
    });
    expect(calls).toBe(1);
    disposable[Symbol.dispose]();
    disposable[Symbol.dispose]();
    expect(calls).toBe(1);
  });

  it('invokes once on abort and removes the listener on dispose', () => {
    const controller = new AbortController();
    let calls = 0;
    const disposable = onAbort(controller.signal, () => {
      calls += 1;
    });
    disposable[Symbol.dispose]();
    disposable[Symbol.dispose]();
    controller.abort();
    expect(calls).toBe(0);

    const live = onAbort(controller.signal, () => {
      calls += 1;
    });
    controller.abort('done');
    expect(calls).toBe(1);
    live[Symbol.dispose]();
    expect(calls).toBe(1);
  });

  it('works with using to detach listeners when leaving the block scope', () => {
    const controller = new AbortController();
    let calls = 0;
    {
      using _listener = onAbort(controller.signal, () => {
        calls += 1;
      });
      expect(calls).toBe(0);
    }
    controller.abort();
    expect(calls).toBe(0);
  });

  it('keeps waitEvent from leaving abort listeners after the event resolves', async () => {
    const controller = new AbortController();
    let emit!: (value: string) => void;
    let active = false;
    const pending = waitEvent<string>((handler) => {
      active = true;
      emit = handler;
      return () => {
        active = false;
      };
    }, { signal: controller.signal });
    expect(active).toBe(true);
    expect(getEventListeners(controller.signal, 'abort')).toHaveLength(1);

    emit('hello');
    expect(await pending).toBe('hello');
    expect(active).toBe(false);
    expect(getEventListeners(controller.signal, 'abort')).toHaveLength(0);
  });
});

describe('AbortSignal.any garbage collection', () => {
  it('collects derived turn and step signals after turns finish without retained listeners', async () => {
    const gc = createGc();
    const turnRefs: WeakRef<AbortSignal>[] = [];
    const stepRefs: WeakRef<AbortSignal>[] = [];
    const executor = new ToolExecutor([]);

    const loop = createLoop({
      requester: fullRequester(() => done('ok')),
      executor,
      hook: {
        'turn.starting': (_event, signal) => {
          using _listener = onAbort(signal, () => undefined);
          turnRefs.push(new WeakRef(signal));
        },
        'step.starting': (_event, signal) => {
          using _listener = onAbort(signal, () => undefined);
          stepRefs.push(new WeakRef(signal));
        },
      },
    });
    for (let index = 0; index < 40; index += 1) {
      const outcome = await loop.runTurn(createUserMessage(`turn ${index}`));
      expect(outcome.type).toBe('done');
    }
    await loop.close();
    expect(turnRefs).toHaveLength(40);
    expect(stepRefs).toHaveLength(40);

    await expectWeakRefsCollected(gc, turnRefs, stepRefs);
  });

  it('collects derived process and actor-step signals from createActor withAbort scopes', async () => {
    const gc = createGc();
    const procRefs: WeakRef<AbortSignal>[] = [];
    const stepRefs: WeakRef<AbortSignal>[] = [];
    await (async () => {
      const actor = createActor<{ step: number }>({ initial: { step: 0 } });
      for (let index = 0; index < 50; index += 1) {
        const done = actor.act((ctrl) => {
          const handle = ctrl.spawn(async (proc) => {
            procRefs.push(new WeakRef(proc.signal));
            for (let s = 0; s < 4; s += 1) {
              await proc.step((signal) => {
                using _listener = onAbort(signal, () => undefined);
                stepRefs.push(new WeakRef(signal));
              });
            }
          });
          return handle.done;
        });
        await done;
      }
      await actor.close();
    })();
    expect(procRefs).toHaveLength(50);
    expect(stepRefs).toHaveLength(200);

    await expectWeakRefsCollected(gc, procRefs, stepRefs);
  });

  it('keeps heap growth bounded across many turns and steps with paired listener disposal', async () => {
    const gc = createGc();
    const executor = new ToolExecutor([]);
    const loop = createLoop({
      requester: fullRequester(() => done('ok')),
      executor,
      hook: {
        'turn.starting': (_event, signal) => {
          using _listener = onAbort(signal, () => undefined);
        },
        'step.starting': (_event, signal) => {
          using _listener = onAbort(signal, () => undefined);
        },
      },
    });
    const runBatch = async (count: number): Promise<void> => {
      for (let index = 0; index < count; index += 1) {
        await loop.runTurn(createUserMessage(`batch ${index}`));
      }
    };
    await runBatch(50);
    await nextMacrotask();
    await gc({ execution: 'async' });
    const baseline = process.memoryUsage().heapUsed;
    await runBatch(1_000);
    await nextMacrotask();
    await gc({ execution: 'async' });
    await gc({ execution: 'async' });
    const growth = process.memoryUsage().heapUsed - baseline;
    await loop.close();
    expect(growth).toBeLessThan(8 * 1024 * 1024);
  }, 30_000);
});
