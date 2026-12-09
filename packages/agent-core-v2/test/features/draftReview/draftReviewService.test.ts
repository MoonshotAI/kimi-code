import { describe, expect, it } from 'bun:test';

import { userCancellationReason } from '#/_base/utils/abort';
import { DraftReviewService } from '#/features/draftReview/draftReviewService';

interface RecordedEvent {
  readonly type: string;
  readonly subagentId?: string;
  readonly parentToolCallId?: string;
  readonly runInBackground?: boolean;
  readonly subagentName?: string;
}

const VALID_VERDICT = '{"ok":true,"summary":"ready","findings":[],"checked":[]}';

function harness(options: {
  readonly completions?: readonly string[];
  readonly abortCompletionOnSignal?: boolean;
  readonly timeoutMs?: number;
}) {
  const events: RecordedEvent[] = [];
  let runIndex = 0;
  const subagents = {
    planSpawn: () =>
      Promise.resolve({
        profileName: 'draft-reviewer',
        model: 'model-x',
        modelSource: 'inherited' as const,
        thinking: 'max',
      }),
    spawn: () =>
      Promise.resolve({
        agentId: 'agent-r',
        profileName: 'draft-reviewer',
        model: 'model-x',
        modelSource: 'inherited' as const,
        promptText: 'PROMPT',
      }),
    run: (
      _agent: unknown,
      _request: unknown,
      opts: { readonly signal: AbortSignal },
    ) => {
      const summary =
        options.completions?.[Math.min(runIndex, (options.completions.length ?? 1) - 1)] ??
        VALID_VERDICT;
      runIndex += 1;
      const completion = options.abortCompletionOnSignal === true
        ? new Promise<never>((_resolve, reject) => {
            const abort = (): void => {
              const reason = opts.signal.reason;
              reject(reason instanceof Error ? reason : new Error(String(reason)));
            };
            if (opts.signal.aborted) abort();
            else opts.signal.addEventListener('abort', abort, { once: true });
          })
        : Promise.resolve({ summary });
      return Promise.resolve({
        agentId: 'agent-r',
        turn: {},
        completion,
        partialOutput: () => summary,
      });
    },
  };
  const removedIds: string[] = [];
  const handle = { accessor: { get: () => ({ agentContext: {} }) } };
  const lifecycle = {
    handleOf: () => handle,
    removeById: (id: string) => {
      removedIds.push(id);
      return Promise.resolve();
    },
  };
  const scope = { agentId: 'agent-main' };
  const context = { get: () => [] };
  const log = { debug: () => {} };
  const config = {
    get: () => (options.timeoutMs === undefined ? undefined : { timeoutMs: options.timeoutMs }),
  };
  const dispatcher = {
    dispatch: (event: RecordedEvent) => {
      events.push(event);
      return Promise.resolve();
    },
  };
  const service = new DraftReviewService(
    subagents as never,
    lifecycle as never,
    scope as never,
    context as never,
    log as never,
    config as never,
    dispatcher as never,
  );
  return { service, events, removedIds };
}

function request(signal?: AbortSignal) {
  return { kind: 'plan' as const, draft: '# plan', draftSha256: 'hash', signal };
}

describe('DraftReviewService', () => {
  it('emits spawned, started and completed for a successful review', async () => {
    const { service, events } = harness({ completions: [VALID_VERDICT] });
    const verdict = await service.review(request());

    expect(verdict.ok).toBe(true);
    expect(events.map((event) => event.type)).toEqual([
      'subagent.spawned',
      'subagent.started',
      'subagent.completed',
    ]);
    const spawned = events[0];
    expect(spawned?.subagentName).toBe('draft-reviewer');
    expect(spawned?.runInBackground).toBe(false);
    expect(spawned?.parentToolCallId).toBe('draft-review:agent-r');
  });

  it('emits started twice and completed once when the first answer is not JSON', async () => {
    const { service, events } = harness({ completions: ['not json', VALID_VERDICT] });
    await service.review(request());

    expect(events.map((event) => event.type)).toEqual([
      'subagent.spawned',
      'subagent.started',
      'subagent.started',
      'subagent.completed',
    ]);
  });

  it('reports a timeout as a failed subagent', async () => {
    const { service, events } = harness({
      abortCompletionOnSignal: true,
      timeoutMs: 20,
    });
    const error = await service.review(request()).then(
      () => undefined,
      (error: unknown) => error,
    );

    expect(error).toBeInstanceOf(Error);
    expect(String(error)).toContain('timed out');
    expect(events.map((event) => event.type)).toEqual([
      'subagent.spawned',
      'subagent.started',
      'subagent.failed',
    ]);
  });

  it('emits cancelled when the request signal is aborted', async () => {
    const { service, events } = harness({ abortCompletionOnSignal: true });
    const controller = new AbortController();
    const review = service.review(request(controller.signal));
    setTimeout(() => {
      controller.abort(userCancellationReason());
    }, 0);
    const error = await review.then(
      () => undefined,
      (error: unknown) => error,
    );

    expect(error).toBeDefined();
    expect(events.map((event) => event.type)).toEqual([
      'subagent.spawned',
      'subagent.started',
      'subagent.cancelled',
    ]);
  });

  it('removes external abort listeners and ephemeral subagent handles in finally', async () => {
    const { service, removedIds } = harness({ completions: [VALID_VERDICT] });
    const controller = new AbortController();
    let listeners = 0;
    const origAdd = controller.signal.addEventListener.bind(controller.signal);
    const origRemove = controller.signal.removeEventListener.bind(controller.signal);
    controller.signal.addEventListener = ((...args: Parameters<AbortSignal['addEventListener']>) => {
      listeners += 1;
      origAdd(...args);
    }) as AbortSignal['addEventListener'];
    controller.signal.removeEventListener = ((
      ...args: Parameters<AbortSignal['removeEventListener']>
    ) => {
      listeners -= 1;
      origRemove(...args);
    }) as AbortSignal['removeEventListener'];

    await service.review(request(controller.signal));

    expect(listeners).toBe(0);
    expect(removedIds).toEqual(['agent-r']);
  });
});
