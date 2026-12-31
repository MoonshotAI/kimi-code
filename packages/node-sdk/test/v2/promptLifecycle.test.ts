import type { UserMessage } from '@moonshot-ai/core/llm/message';
import type { UserPromptOrigin } from '@moonshot-ai/core/llm/origin';
import type { LoopEmitted } from '@moonshot-ai/core/loop/index';
import { describe, expect, it } from 'vitest';

import {
  createPromptLifecycleProjector,
  promptAdmissionFacts,
  type ProjectedPromptLifecycleEvent,
  type PromptAdmissionLoop,
} from '#/v2/promptLifecycle';

function userMessage(promptId: string, text = promptId): UserMessage {
  return {
    role: 'user',
    content: [{ type: 'text', text }],
    attributes: { promptId, userMessageId: promptId, origin: { kind: 'user' }, createdAt: '2026-01-01T00:00:00.000Z' },
  };
}

function stubLoop(overrides: {
  readonly normal?: readonly UserMessage[];
  readonly notify?: readonly UserMessage[];
  readonly headPromptId?: string;
  readonly settled?: ReadonlySet<string>;
} = {}): PromptAdmissionLoop {
  const normal = overrides.normal ?? [];
  const notify = overrides.notify ?? [];
  const live = overrides.headPromptId === undefined
    ? undefined
    : { id: 4, promptIds: [overrides.headPromptId], headPromptId: overrides.headPromptId, pending: [] };
  return {
    loop: {
      state: {
        status: live === undefined ? 'idle' : 'running',
        turn: live,
        inbox: { normal, notify, remind: [] },
      },
    },
    snapshot: () => ({ queue: normal, activeTurnId: live?.id }) as ReturnType<PromptAdmissionLoop['snapshot']>,
    promptSnapshot: (id: string) => {
      if (overrides.settled?.has(id) === true) {
        return { id, userMessageId: id, createdAt: '', state: 'completed', message: userMessage(id) };
      }
      const message = [...normal, ...notify].find((entry) => entry.attributes?.promptId === id);
      return message === undefined ? undefined : { id, userMessageId: id, createdAt: '', state: 'pending', message };
    },
  } as unknown as PromptAdmissionLoop;
}

describe('createPromptLifecycleProjector', () => {
  it('counts the notified prompt itself in queueLength when sendNow/notify queues behind a running turn with empty normal inbox', () => {
    const incoming = userMessage('steer-1', 'change of plan');
    const loop = stubLoop({ notify: [incoming], headPromptId: 'active' });
    const event: LoopEmitted = { type: 'prompt.notified', message: incoming };
    expect(promptAdmissionFacts(event, loop)).toMatchObject({ promptId: 'steer-1', status: 'queued', queueLength: 1 });

    const seen: ProjectedPromptLifecycleEvent[] = [];
    const projector = createPromptLifecycleProjector({ agentId: 'main', loop, onEvent: (e) => seen.push(e) });
    projector.observe(event, 1000);
    expect(seen.map((e) => e.type)).toEqual(['prompt.submitted', 'prompt.queued', 'prompt.steered']);
    expect(seen[1]).toMatchObject({ type: 'prompt.queued', promptId: 'steer-1', queueLength: 1 });
    expect(seen[2]).toMatchObject({ type: 'prompt.steered', promptIds: ['steer-1'], activePromptId: 'active' });
  });

  it('does not report an idle notify or promptOnly notify as queued', () => {
    const idle = userMessage('idle-note');
    expect(promptAdmissionFacts({ type: 'prompt.notified', message: idle }, stubLoop())?.status).toBe('running');
    const promptOnly: UserMessage = { ...idle, attributes: { ...idle.attributes, promptOnly: true } };
    expect(promptAdmissionFacts({ type: 'prompt.notified', message: promptOnly }, stubLoop({ notify: [promptOnly], headPromptId: 'active' }))?.status).toBe('running');
  });

  it('seeds restored queued prompts once, strips bundled skill blocks, and dedupes their subsequent live admission', () => {
    const skillOrigin: UserPromptOrigin = {
      kind: 'user',
      skillActivations: [{ activationId: 'act-1', skillName: 'secret' }],
    };
    const restored: UserMessage = {
      role: 'user',
      content: [{ type: 'text', text: '<skill>secret</skill>' }, { type: 'text', text: 'real question' }],
      attributes: {
        promptId: 'restored-queued',
        origin: skillOrigin,
      },
    };
    const loop = stubLoop({ normal: [restored], headPromptId: 'active' });
    const seen: ProjectedPromptLifecycleEvent[] = [];
    const projector = createPromptLifecycleProjector({ agentId: 'main', loop, onEvent: (e) => seen.push(e) });
    projector.seed(100);
    projector.seed(200);
    projector.observe({ type: 'prompt.submitted', message: restored }, 300);
    expect(seen).toHaveLength(1);
    expect(seen[0]).toMatchObject({ type: 'prompt.submitted', promptId: 'restored-queued', status: 'running' });
    expect(JSON.stringify(seen[0])).not.toContain('secret</skill>');
  });

  it('does not project prompt.steered for a notify arriving before turn.started announces the starting turn', () => {
    const incoming = userMessage('during-starting');
    const loop = stubLoop({ notify: [incoming], headPromptId: 'active' });
    const seen: ProjectedPromptLifecycleEvent[] = [];
    const projector = createPromptLifecycleProjector({
      agentId: 'main',
      loop: { ...loop, snapshot: () => ({ queue: [], activeTurnId: undefined }) as unknown as ReturnType<PromptAdmissionLoop['snapshot']> },
      onEvent: (e) => seen.push(e),
    });
    projector.observe({ type: 'turn.starting', turnId: 4, trigger: 'normal', promptIds: ['active'] }, 100);
    projector.observe({ type: 'prompt.notified', message: incoming }, 200);
    expect(seen.some((e) => e.type === 'prompt.steered')).toBe(false);
    projector.observe({ type: 'turn.started', turnId: 4, trigger: 'normal', promptIds: ['active'] }, 300);
    projector.observe({ type: 'prompt.notified', message: userMessage('after-started') }, 400);
    expect(seen.filter((e) => e.type === 'prompt.steered')).toHaveLength(1);
  });

  it('delivers terminal prompt events after synchronous turn.ended error reporting (turn.ended -> error -> prompt.completed)', async () => {
    const order: string[] = [];
    const projector = createPromptLifecycleProjector({ agentId: 'main', onEvent: (e) => order.push(e.type) });
    projector.observe({ type: 'turn.ended', turnId: 0, outcome: { type: 'failed', error: new Error('boom') }, promptIds: ['p1'], continuation: 'none' }, 100);
    order.push('error');
    expect(order).toEqual(['error']);
    await Promise.resolve();
    expect(order).toEqual(['error', 'prompt.completed']);
  });

  it('emits prompt.canceled aborts synchronously, defers turn.ended terminals to a microtask, dedupes, and drops pending terminals on dispose', async () => {
    const seen: ProjectedPromptLifecycleEvent[] = [];
    const projector = createPromptLifecycleProjector({ agentId: 'main', onEvent: (e) => seen.push(e) });
    projector.observe({ type: 'prompt.canceled', promptId: 'p1', canceled: false }, 100);
    expect(seen).toEqual([]);
    projector.observe({ type: 'prompt.canceled', promptId: 'p1', canceled: true }, 200);
    expect(seen).toMatchObject([{ type: 'prompt.aborted', promptId: 'p1' }]);
    projector.observe({ type: 'turn.ended', turnId: 0, outcome: { type: 'aborted', reason: 'user_cancelled' }, promptIds: ['p1', 'p2'], continuation: 'none' }, 300);
    projector.observe({ type: 'turn.ended', turnId: 1, outcome: { type: 'blocked', at: 'turn.starting', cause: { by: 'hook', reason: 'blocked', message: 'no' } }, promptIds: ['p3'], continuation: 'none' }, 400);
    expect(seen).toHaveLength(1);
    await Promise.resolve();
    expect(seen).toMatchObject([
      { type: 'prompt.aborted', promptId: 'p1' },
      { type: 'prompt.aborted', promptId: 'p2' },
      { type: 'prompt.completed', promptId: 'p3', reason: 'blocked' },
    ]);
    projector.observe({ type: 'prompt.canceled', promptId: 'p4', canceled: true }, 500);
    projector.dispose();
    await Promise.resolve();
    expect(seen).toHaveLength(4);
  });
});
