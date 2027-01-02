import { describe, expect, it } from 'vitest';

import { ToolScheduler, type ToolCallTask } from '#/agent/toolExecutor/toolScheduler';

describe('ToolScheduler', () => {
  it('starts consecutive concurrency-safe tasks concurrently', async () => {
    const started: string[] = [];
    const drained: string[] = [];
    const scheduler = makeScheduler(drained);
    const first = makeControlledTask('first', true, started);
    const second = makeControlledTask('second', true, started);

    scheduler.add(first.task);
    scheduler.add(second.task);

    expect(started).toEqual(['first', 'second']);
    second.resolve();
    first.resolve();
    await scheduler.collectResults();
    expect(drained).toEqual(['first', 'second']);
  });

  it('waits for all active safe tasks before starting an exclusive task', async () => {
    const started: string[] = [];
    const drained: string[] = [];
    const scheduler = makeScheduler(drained);
    const firstReader = makeControlledTask('first-reader', true, started);
    const secondReader = makeControlledTask('second-reader', true, started);
    const writer = makeControlledTask('writer', false, started);

    scheduler.add(firstReader.task);
    scheduler.add(secondReader.task);
    scheduler.add(writer.task);
    await waitOneMacrotask();

    expect(started).toEqual(['first-reader', 'second-reader']);
    firstReader.resolve();
    await waitOneMacrotask();
    expect(started).toEqual(['first-reader', 'second-reader']);

    secondReader.resolve();
    await waitOneMacrotask();
    expect(started).toEqual(['first-reader', 'second-reader', 'writer']);

    writer.resolve();
    await scheduler.collectResults();
    expect(drained).toEqual(['first-reader', 'second-reader', 'writer']);
  });

  it('serializes exclusive tasks one at a time', async () => {
    const started: string[] = [];
    const drained: string[] = [];
    const scheduler = makeScheduler(drained);
    const firstWriter = makeControlledTask('first-writer', false, started);
    const secondWriter = makeControlledTask('second-writer', false, started);

    scheduler.add(firstWriter.task);
    scheduler.add(secondWriter.task);
    await waitOneMacrotask();

    expect(started).toEqual(['first-writer']);
    firstWriter.resolve();
    await waitOneMacrotask();
    expect(started).toEqual(['first-writer', 'second-writer']);

    secondWriter.resolve();
    await scheduler.collectResults();
    expect(drained).toEqual(['first-writer', 'second-writer']);
  });

  it('holds later safe tasks behind a queued exclusive barrier', async () => {
    const started: string[] = [];
    const drained: string[] = [];
    const scheduler = makeScheduler(drained);
    const firstReader = makeControlledTask('first-reader', true, started);
    const writer = makeControlledTask('writer', false, started);
    const secondReader = makeControlledTask('second-reader', true, started);

    scheduler.add(firstReader.task);
    scheduler.add(writer.task);
    scheduler.add(secondReader.task);
    await waitOneMacrotask();

    expect(started).toEqual(['first-reader']);
    firstReader.resolve();
    await waitOneMacrotask();
    expect(started).toEqual(['first-reader', 'writer']);

    writer.resolve();
    await waitOneMacrotask();
    expect(started).toEqual(['first-reader', 'writer', 'second-reader']);

    secondReader.resolve();
    await scheduler.collectResults();
    expect(drained).toEqual(['first-reader', 'writer', 'second-reader']);
  });

  it('holds safe tasks while an exclusive task is active, then runs them concurrently', async () => {
    const started: string[] = [];
    const drained: string[] = [];
    const scheduler = makeScheduler(drained);
    const writer = makeControlledTask('writer', false, started);
    const firstReader = makeControlledTask('first-reader', true, started);
    const secondReader = makeControlledTask('second-reader', true, started);

    scheduler.add(writer.task);
    scheduler.add(firstReader.task);
    scheduler.add(secondReader.task);
    await waitOneMacrotask();

    expect(started).toEqual(['writer']);
    writer.resolve();
    await waitOneMacrotask();
    expect(started).toEqual(['writer', 'first-reader', 'second-reader']);

    secondReader.resolve();
    firstReader.resolve();
    await scheduler.collectResults();
    expect(drained).toEqual(['writer', 'first-reader', 'second-reader']);
  });

  it('releases the barrier when an exclusive task rejects', async () => {
    const started: string[] = [];
    const drained: string[] = [];
    const scheduler = makeScheduler(drained);
    const writer = makeControlledTask('writer', false, started);
    const reader = makeControlledTask('reader', true, started);

    scheduler.add(writer.task);
    scheduler.add(reader.task);
    await waitOneMacrotask();

    expect(started).toEqual(['writer']);
    writer.reject(new Error('boom'));
    await waitOneMacrotask();
    expect(started).toEqual(['writer', 'reader']);

    reader.resolve();
    await scheduler.allSettled();
  });

  it('lets a later safe task start as soon as a queued exclusive task is aborted', async () => {
    const started: string[] = [];
    const drained: string[] = [];
    const scheduler = makeScheduler(drained);
    const controller = new AbortController();
    const firstReader = makeControlledTask('first-reader', true, started);
    const writer = makeControlledTask('writer', false, started, controller.signal);
    const secondReader = makeControlledTask('second-reader', true, started);

    scheduler.add(firstReader.task);
    scheduler.add(writer.task);
    scheduler.add(secondReader.task);
    await waitOneMacrotask();
    expect(started).toEqual(['first-reader']);

    controller.abort(new Error('cancelled'));
    await waitOneMacrotask();
    expect(started).toEqual(['first-reader', 'second-reader']);

    secondReader.resolve();
    firstReader.resolve();
    await scheduler.allSettled();
  });

  it('dispatches submitted results in provider order', async () => {
    const started: string[] = [];
    const drained: string[] = [];
    const scheduler = makeScheduler(drained);
    const first = makeControlledTask('first', true, started);
    const second = makeControlledTask('second', true, started);

    scheduler.add(first.task);
    scheduler.add(second.task);
    second.resolve();
    first.resolve();
    await scheduler.collectResults();

    expect(drained).toEqual(['first', 'second']);
  });
});

interface ControlledTask {
  readonly task: ToolCallTask<string>;
  readonly resolve: () => void;
  readonly reject: (error: Error) => void;
}

function makeScheduler(drained: string[]): {
  readonly add: (task: ToolCallTask<string>) => void;
  readonly collectResults: () => Promise<void>;
  readonly allSettled: () => Promise<void>;
} {
  const scheduler = new ToolScheduler<string>();
  const results: Array<Promise<string>> = [];
  return {
    add: (task) => {
      results.push(scheduler.add(task));
    },
    collectResults: async () => {
      for (const task of results) {
        drained.push(await task);
      }
    },
    allSettled: async () => {
      await Promise.allSettled(results);
    },
  };
}

function makeControlledTask(
  name: string,
  concurrencySafe: boolean,
  startedNames: string[],
  signal?: AbortSignal,
): ControlledTask {
  let resolveResult: (value: string) => void = () => {};
  let rejectResult: (error: Error) => void = () => {};
  const result = new Promise<string>((resolve, reject) => {
    resolveResult = resolve;
    rejectResult = reject;
  });

  return {
    task: {
      concurrencySafe,
      signal,
      start: async () => {
        startedNames.push(name);
        return { result };
      },
    },
    resolve: () => {
      resolveResult(name);
    },
    reject: (error) => {
      rejectResult(error);
    },
  };
}

async function waitOneMacrotask(): Promise<void> {
  await new Promise((resolve) => setTimeout(resolve, 0));
}
