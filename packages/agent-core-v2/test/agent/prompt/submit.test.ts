import { held, say } from '@moonshot-ai/testkit/model';
import { describe, expect, it as base } from 'vitest';

import { IAgentLoopService } from '#/agent/loop/loop';

import { testkitAgentFixtures, type TestkitAgentFixtures } from '../../harness';

const it = base.extend<TestkitAgentFixtures>(testkitAgentFixtures());

describe('prompt submit', () => {
  it('submits a user message and launches it as a turn', async ({ agent: ctx, model }) => {
    model.script(say('hi'));
    await ctx.restorePersisted();

    const loop = ctx.get(IAgentLoopService);
    const { id, acceptedAs } = await loop.submit({
      role: 'user',
      content: [{ type: 'text', text: 'hello' }],
      attributes: { promptId: 'submit-plain', origin: { kind: 'user' } },
    });
    expect(acceptedAs).toBe('turn');
    await loop.settled();

    expect(loop.promptSnapshot(id)).toMatchObject({ id: 'submit-plain', state: 'completed', turnId: 0 });
    expect(loop.messages().filter((message) => message.role === 'user')).toHaveLength(1);
    await ctx.expectResumeMatches();
  });

  it('queues a second prompt submitted while busy and runs it after the active turn', async ({ agent: ctx, model }) => {
    model.script(held('submit-first', say('first answer')), say('second answer'));
    await ctx.restorePersisted();

    const loop = ctx.get(IAgentLoopService);
    const first = await loop.submit({
      role: 'user',
      content: [{ type: 'text', text: 'first prompt' }],
      attributes: { promptId: 'submit-first', origin: { kind: 'user' } },
    });
    expect(first.acceptedAs).toBe('turn');
    await model.hold('submit-first').reached();

    const second = await loop.submit({
      role: 'user',
      content: [{ type: 'text', text: 'second prompt' }],
      attributes: { promptId: 'submit-second', origin: { kind: 'user' } },
    });
    expect(second).toMatchObject({ id: 'submit-second', acceptedAs: 'queue' });
    expect(loop.promptSnapshot('submit-second')?.state).toBe('pending');
    expect(model.requests('main')).toHaveLength(1);

    model.hold('submit-first').release();
    await loop.settled();

    expect(loop.promptSnapshot('submit-first')?.state).toBe('completed');
    expect(loop.promptSnapshot('submit-second')).toMatchObject({ state: 'completed', turnId: 1 });
    expect(model.requests('main')).toHaveLength(2);
    await ctx.expectResumeMatches();
  });

  it('uses the caller promptId in attributes as the prompt identity', async ({ agent: ctx, model }) => {
    model.script(say('hi'));
    await ctx.restorePersisted();

    const loop = ctx.get(IAgentLoopService);
    const { id } = await loop.submit({
      role: 'user',
      content: [{ type: 'text', text: 'hello named' }],
      attributes: { promptId: 'prompt-named', origin: { kind: 'user' } },
    });
    expect(id).toBe('prompt-named');
    await loop.settled();

    expect(loop.promptSnapshot('prompt-named')?.id).toBe('prompt-named');
    await ctx.expectResumeMatches();
  });
});
