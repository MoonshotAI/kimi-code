import { say } from '@moonshot-ai/testkit/model';
import { describe, expect, it as base } from 'vitest';

import { IEventService } from '#/app/event/event';
import { ISessionMetadata } from '#/session/sessionMetadata/sessionMetadata';

import { testkitAgentFixtures, type TestkitAgentFixtures } from '../../harness';

const it = base.extend<TestkitAgentFixtures>(testkitAgentFixtures());

describe('prompt submit', () => {
  it('submits a prompt and returns the turn id', async ({ agent: ctx, model }) => {
    model.script(say('hi'));

    const launched = await ctx.rpc.prompt({ input: [{ type: 'text', text: 'hello' }] });
    expect(launched?.turn_id).toBe(0);
    await ctx.untilTurnEnd();
    await ctx.expectResumeMatches();
  });

  it('derives the session title and lastPrompt from the first prompt', async ({ agent: ctx, model }) => {
    model.script(say('hi'));

    const events: { type: string; payload?: unknown }[] = [];
    const sub = ctx.get(IEventService).subscribe((event) => events.push(event));

    const launched = await ctx.rpc.prompt({ input: [{ type: 'text', text: 'hello title' }] });
    expect(launched?.turn_id).toBe(0);
    sub.dispose();

    const metadata = await ctx.get(ISessionMetadata).read();
    expect(metadata.title).toBe('hello title');
    expect(metadata.lastPrompt).toBe('hello title');

    const updated = events.find((event) => event.type === 'session.meta.updated');
    expect(updated).toBeDefined();
    const payload = updated?.payload as
      | { title?: string; patch?: { lastPrompt?: string } }
      | undefined;
    expect(payload?.title).toBe('hello title');
    expect(payload?.patch?.lastPrompt).toBe('hello title');

    await ctx.untilTurnEnd();
    await ctx.expectResumeMatches();
  });

  it('keeps a custom title and only refreshes lastPrompt on a later prompt', async ({ agent: ctx, model }) => {
    model.script(say('hi'));

    await ctx.get(ISessionMetadata).setTitle('keep-me');

    const launched = await ctx.rpc.prompt({
      input: [{ type: 'text', text: 'should not become the title' }],
    });
    expect(launched?.turn_id).toBe(0);

    const metadata = await ctx.get(ISessionMetadata).read();
    expect(metadata.title).toBe('keep-me');
    expect(metadata.lastPrompt).toBe('should not become the title');

    await ctx.untilTurnEnd();
    await ctx.expectResumeMatches();
  });
});
