import { afterEach, describe, expect, it, vi } from 'vitest';
import { deferred } from '@moonshot-ai/testkit/fixtures';

import { IAgentLoopService } from '#/agent/loop/loop';
import { subscribeLegacyTurnEvents } from '#/agent/loop/legacyTurnEventProjector';
import { IEventBus } from '#/app/event/eventBus';
import type { PromptOrigin } from '#/agent/contextMemory/types';
import { PromptCompleted, PromptStarted, PromptSubmitted } from '#/agent/prompt/promptEvents';
import { InMemorySkillCatalog } from '#/features/skill/catalog/registry';
import { ISessionSkillCatalog } from '#/features/skill/session/skillCatalog';
import { IAgentSkillService } from '#/features/skill/skillService';
import { ISessionMetadata } from '#/session/sessionMetadata/sessionMetadata';

import { call, reply, say } from '@moonshot-ai/testkit/model';

import { stubSkill } from './catalog/stubs';
import {
  openTestAgent,
  skillServices,
  testkitAgentFixtures,
  useTestkitModel,
  type TestAgentContext,
  type TestkitAgentFixtures,
} from '../../harness';
import { waitForPrompt } from '../../agent/loop/stubs';

const testWithSkills = it.extend<TestkitAgentFixtures>(
  testkitAgentFixtures(
    skillServices(
      (() => {
        const catalog = new InMemorySkillCatalog();
        catalog.register(stubSkill('review', { content: '# Review body' }));
        return catalog;
      })(),
    ),
  ),
);

describe('activateSkill', () => {
  const model = useTestkitModel();
  let ctx: TestAgentContext;

  afterEach(async () => {
    try {
      await ctx.expectResumeMatches();
    } finally {
      await ctx.dispose();
    }
  });

  async function agentWithCommitSkill(): Promise<TestAgentContext> {
    const catalog = new InMemorySkillCatalog();
    catalog.register(stubSkill('commit', { content: '# Commit body' }));
    return openTestAgent(skillServices(catalog), { model: model() });
  }

  it('launches a turn with the rendered skill prompt and returns its id', async () => {
    ctx = await agentWithCommitSkill();
    model().script(say('committed'));

    const launched = await ctx.rpc.activateSkill({ name: 'commit', args: '-m fix' });
    expect(launched.prompt_id).toBeTruthy();

    await ctx.untilTurnEnd();
    const llmInput = JSON.stringify(model().requests().map((request) => request.view));
    expect(llmInput).toContain('skill-loaded');
    expect(llmInput).toContain('# Commit body');
    expect(llmInput).toContain('ARGUMENTS: -m fix');
  });

  it('rejects for an unknown skill instead of failing silently', async () => {
    ctx = await agentWithCommitSkill();

    await expect(ctx.rpc.activateSkill({ name: 'missing' })).rejects.toThrow(/not found/i);
  });

  it('keeps the caller prompt id on the activation message', async () => {
    ctx = await agentWithCommitSkill();
    model().script(say('committed'));

    await ctx.rpc.activateSkill({ name: 'commit', promptId: 'msg_activation' });
    await ctx.untilTurnEnd();

    const activation = ctx.context.history().find((message) => message.origin?.kind === 'skill_activation');
    expect(activation?.id).toBe('msg_activation');
  });
});

describe('promptWithSkills', () => {
  const model = useTestkitModel();
  let ctx: TestAgentContext;

  afterEach(async () => {
    try {
      await ctx.expectResumeMatches();
    } finally {
      await ctx.dispose();
    }
  });

  async function agentWithSkills(): Promise<TestAgentContext> {
    const catalog = new InMemorySkillCatalog();
    catalog.register(stubSkill('review', { content: '# Review body' }));
    catalog.register(stubSkill('security', { content: '# Security body' }));
    return openTestAgent(skillServices(catalog), { model: model() });
  }

  function holdFirstStep(): { readonly started: Promise<void>; readonly release: () => void } {
    let releaseGate!: () => void;
    let markStarted!: () => void;
    const started = new Promise<void>((resolve) => {
      markStarted = resolve;
    });
    const gate = new Promise<void>((resolve) => {
      releaseGate = resolve;
    });
    let armed = true;
    ctx.get(IAgentLoopService).addLoopHook({
      id: 'test-hold-step',
      point: 'step.starting',
      hook: async () => {
        if (!armed) return;
        armed = false;
        markStarted();
        await gate;
      },
    });
    return { started, release: releaseGate };
  }

  it('bundles every skill into the prompt message and launches exactly one turn', async () => {
    ctx = await agentWithSkills();
    const startedPrompts: Array<string | undefined> = [];
    subscribeLegacyTurnEvents(ctx.get(IEventBus), {
      agentId: 'main',
      onEvent: (event) => {
        if (event.type === 'turn.started') startedPrompts.push(event.prompt);
      },
    });
    model().script(say('done'));

    const launched = await ctx.rpc.promptWithSkills({
      input: [{ type: 'text', text: 'Review this change.' }],
      skills: [{ name: 'review' }, { name: 'security' }],
    });
    expect(launched).not.toHaveProperty('turn_id');
    expect(launched.prompt_id).toBeTruthy();
    expect(launched.state).toBe('running');
    await ctx.untilTurnEnd();

    expect(model().requests()).toHaveLength(1);
    const llmInput = JSON.stringify(model().requests().map((request) => request.view));
    expect(llmInput).toContain('# Review body');
    expect(llmInput).toContain('# Security body');
    expect(llmInput).toContain('Review this change.');

    const messages = ctx.context.history();
    const promptMessage = messages.find((message) => message.origin?.kind === 'user');
    expect(messages.filter((message) => message.origin?.kind === 'skill_activation')).toHaveLength(
      0,
    );
    expect(promptMessage?.origin).toMatchObject({
      kind: 'user',
      skillActivations: [{ skillName: 'review' }, { skillName: 'security' }],
    });
    const texts = promptMessage?.content
      .filter((part) => part.type === 'text')
      .map((part) => part.text);
    expect(texts?.[0]).toContain('# Review body');
    expect(texts?.[1]).toContain('# Security body');
    expect(texts?.[2]).toContain('Review this change.');

    const events = ctx.allEvents.filter(
      (event) =>
        (event.type === '[rpc]' && event.event === 'skill.activated') ||
        (event.type === '[wire]' && event.event === 'turn.prompt'),
    );
    expect(events.map((event) => event.event)).toEqual([
      'skill.activated',
      'skill.activated',
      'turn.prompt',
    ]);
    expect(
      events
        .slice(0, 2)
        .map((event) => (event.args as { readonly skillName?: string }).skillName),
    ).toEqual(['review', 'security']);
    expect(startedPrompts).toEqual(['Review this change.']);
  });

  it('uses the caller prompt id for the bundled submission', async () => {
    ctx = await agentWithSkills();
    model().script(say('done'));

    const launched = await ctx.rpc.promptWithSkills({
      input: [{ type: 'text', text: 'Review this change.' }],
      promptId: 'msg_bundled',
      skills: [{ name: 'review' }],
    });
    await ctx.untilTurnEnd();

    expect(launched.prompt_id).toBe('msg_bundled');
    expect(ctx.context.history().find((message) => message.origin?.kind === 'user')?.id).toBe('msg_bundled');
  });

  it('hands off a goal-originated active step to a bundled submission in a new turn', async () => {
    ctx = await agentWithSkills();
    await ctx.restorePersisted();
    model().script(say('second reply'));
    const loop = ctx.get(IAgentLoopService);
    const promptLifecycle: string[] = [];
    const eventBus = ctx.get(IEventBus);
    eventBus.subscribe(PromptSubmitted, (event) => promptLifecycle.push(`submitted:${event.promptId}`));
    eventBus.subscribe(PromptStarted, (event) => promptLifecycle.push(`started:${event.promptId}`));
    eventBus.subscribe(PromptCompleted, (event) => promptLifecycle.push(`completed:${event.promptId}`));
    const hold = holdFirstStep();
    const active = loop.submit({
      role: 'user',
      content: [{ type: 'text', text: 'goal continuation' }],
      attributes: {
        promptId: 'goal-continuation',
        origin: { kind: 'system_trigger', name: 'goal_continuation' } as PromptOrigin,
      },
    });
    await hold.started;
    expect(loop.snapshot()).toMatchObject({ activeTurnId: 0, activePromptId: active.id });

    const steeredPromise = ctx.rpc.promptWithSkills({
      input: [{ type: 'text', text: '/review src/app.ts' }],
      skills: [{ name: 'review', args: 'src/app.ts' }],
      steerIfActive: true,
    });
    await vi.waitFor(() => {
      expect(loop.loop.state.inbox.notify.some((entry) =>
        entry.content.some((part) => part.type === 'text' && part.text.includes('/review src/app.ts')),
      )).toBe(true);
    });
    hold.release();
    const steered = await steeredPromise;
    expect(steered).not.toHaveProperty('turn_id');
    expect(steered.state).toBe('running');
    expect(steered.steered).toBe(true);
    expect(steered.prompt_id).toBeTruthy();

    await expect(waitForPrompt(loop, active.id, 'settled')).resolves.toMatchObject({ state: 'completed' });
    await loop.settled();

    expect(model().requests()).toHaveLength(1);
    const llmInput = JSON.stringify(model().requests().map((request) => request.view));
    expect(llmInput).toContain('# Review body');
    expect(llmInput).toContain('ARGUMENTS: src/app.ts');
    expect(llmInput).toContain('/review src/app.ts');

    const bundled = ctx.context
      .history()
      .find(
        (message) =>
          message.origin?.kind === 'user' && message.origin.skillActivations !== undefined,
      );
    expect(bundled?.origin).toMatchObject({
      kind: 'user',
      skillActivations: [{ skillName: 'review', skillArgs: 'src/app.ts' }],
    });
    const texts = bundled?.content
      .filter((part) => part.type === 'text')
      .map((part) => part.text);
    expect(texts?.[0]).toContain('# Review body');
    expect(texts?.[1]).toBe('/review src/app.ts');
    expect(promptLifecycle.filter((entry) => entry.endsWith(`:${active.id}`))).toEqual([
      `submitted:${active.id}`,
      `started:${active.id}`,
      `completed:${active.id}`,
    ]);

    const events = ctx.allEvents.filter(
      (event) =>
        (event.type === '[rpc]' && event.event === 'skill.activated') ||
        (event.type === '[wire]' && event.event === 'turn.prompt'),
    );
    expect(events.map((event) => event.event)).toEqual(['turn.prompt', 'skill.activated', 'turn.prompt']);
  });

  it('clears a previous parent workspace when a multi-skill bundle steers into the turn', async () => {
    const parentA = stubSkill('parent', { path: '/work/A/parent/SKILL.md', dir: '/work/A/parent', content: 'parent from A', workspaceDir: '/work/A' });
    const parentB = stubSkill('parent', { path: '/work/B/parent/SKILL.md', dir: '/work/B/parent', content: 'parent from B', workspaceDir: '/work/B' });
    const childA = stubSkill('child', { path: '/work/A/child/SKILL.md', dir: '/work/A/child', content: 'child from A', workspaceDir: '/work/A' });
    const childB = stubSkill('child', { path: '/work/B/child/SKILL.md', dir: '/work/B/child', content: 'child from B', workspaceDir: '/work/B' });
    const catalog = new InMemorySkillCatalog();
    catalog.register(parentA);
    catalog.register(childA);
    catalog.register(stubSkill('other'));
    catalog.registerVariants([parentA, parentB, childA, childB, stubSkill('other')], { replace: true });
    ctx = await openTestAgent(skillServices(catalog), { model: model() });
    model().script(reply(say('Load child.'), call('Skill', { skill: 'child' }, { id: 'call_child' })));
    model().script(say('Done.'));
    const hold = holdFirstStep();
    const promptPromise = ctx.rpc.prompt({ input: [{ type: 'text', text: 'start' }] });
    await hold.started;
    const parentSteer = ctx.rpc.promptWithSkills({
      input: [{ type: 'text', text: 'Use parent B' }],
      skills: [{ name: 'parent', path: parentB.path }],
      steerIfActive: true,
    });
    const multipleSteer = ctx.rpc.promptWithSkills({
      input: [{ type: 'text', text: 'Use multiple skills' }],
      skills: [{ name: 'parent', path: parentB.path }, { name: 'other' }],
      steerIfActive: true,
    });
    hold.release();
    await parentSteer;
    const steered = await multipleSteer;
    expect(steered.steered).toBe(true);
    await promptPromise;
    await ctx.get(IAgentLoopService).settled();

    const nested = ctx.context.history().filter((message) =>
      message.origin?.kind === 'skill_activation' && message.origin.skillName === 'child'
    );
    expect(nested).toHaveLength(1);
    expect(JSON.stringify(nested[0])).toContain('child from A');
    expect(JSON.stringify(nested[0])).toContain('/work/A/child/SKILL.md');
    expect(JSON.stringify(nested[0])).toContain('model-tool');
    expect(JSON.stringify(nested[0])).not.toContain('nested-skill');
  });

  it.each([{ steerIfActive: undefined }, { steerIfActive: false }])(
    'queues the bundled submission behind the running turn with steerIfActive $steerIfActive',
    async ({ steerIfActive }) => {
      ctx = await agentWithSkills();
      model().script(say('first done'));
      model().script(say('second done'));
      const hold = holdFirstStep();

      const promptPromise = ctx.rpc.prompt({ input: [{ type: 'text', text: 'start' }] });
      await hold.started;

      const queued = await ctx.rpc.promptWithSkills({
        input: [{ type: 'text', text: '/review src/app.ts' }],
        skills: [{ name: 'review', args: 'src/app.ts' }],
        steerIfActive,
      });
      expect(queued.state).toBe('queued');
      expect(queued.steered).toBe(false);
      expect(queued).not.toHaveProperty('turn_id');

      hold.release();
      await promptPromise;
      await ctx.untilTurnEnd();
      await ctx.untilTurnEnd();

      expect(model().requests()).toHaveLength(2);
      const firstInput = JSON.stringify(model().requests()[0]!.view);
      expect(firstInput).toContain('start');
      expect(firstInput).not.toContain('# Review body');
      const secondInput = JSON.stringify(model().requests()[1]!.view);
      expect(secondInput).toContain('# Review body');
      expect(secondInput).toContain('/review src/app.ts');

      const started = ctx.allEvents.filter(
        (event) => event.type === '[wire]' && event.event === 'turn.prompt',
      );
      expect(started).toHaveLength(2);
    },
  );

  it('keeps the bundled parent workspace when a queued submission launches', async () => {
    const catalog = new InMemorySkillCatalog();
    catalog.registerVariants([
      { ...stubSkill('parent'), path: '/work/A/parent/SKILL.md', dir: '/work/A/parent', content: 'parent from A', workspaceDir: '/work/A' },
      { ...stubSkill('parent'), path: '/work/B/parent/SKILL.md', dir: '/work/B/parent', content: 'parent from B', workspaceDir: '/work/B' },
      { ...stubSkill('child'), path: '/work/A/child/SKILL.md', dir: '/work/A/child', content: 'child from A', workspaceDir: '/work/A' },
      { ...stubSkill('child'), path: '/work/B/child/SKILL.md', dir: '/work/B/child', content: 'child from B', workspaceDir: '/work/B' },
    ], { replace: true });
    ctx = await openTestAgent(skillServices(catalog), { model: model() });
    model().script(say('first done'));
    model().script(reply(say('Load child.'), call('Skill', { skill: 'child' }, { id: 'call_child' })));
    model().script(say('Done.'));
    const hold = holdFirstStep();
    const promptPromise = ctx.rpc.prompt({ input: [{ type: 'text', text: 'start' }] });
    await hold.started;

    const queued = await ctx.rpc.promptWithSkills({
      input: [{ type: 'text', text: 'Use the parent skill' }],
      skills: [{ name: 'parent', path: '/work/B/parent/SKILL.md' }],
    });
    expect(queued.state).toBe('queued');

    hold.release();
    await promptPromise;
    await ctx.untilTurnEnd();
    await ctx.untilTurnEnd();

    const nested = ctx.context.history().filter((message) =>
      message.origin?.kind === 'skill_activation' && message.origin.skillName === 'child'
    );
    expect(nested).toHaveLength(1);
    expect(JSON.stringify(nested[0])).toContain('child from B');
    expect(JSON.stringify(nested[0])).toContain('/work/B/child/SKILL.md');
    expect(JSON.stringify(nested[0])).toContain('model-tool');
    expect(JSON.stringify(nested[0])).not.toContain('nested-skill');
    expect(JSON.stringify(nested[0])).not.toContain('child from A');
  });

  it('launches a new turn when idle even with the steer option', async () => {
    ctx = await agentWithSkills();
    model().script(say('done'));

    const launched = await ctx.rpc.promptWithSkills({
      input: [{ type: 'text', text: '/review src/app.ts' }],
      skills: [{ name: 'review', args: 'src/app.ts' }],
      steerIfActive: true,
    });
    expect(launched).not.toHaveProperty('turn_id');
    expect(launched.state).toBe('running');
    await ctx.untilTurnEnd();

    expect(model().requests()).toHaveLength(1);
    const llmInput = JSON.stringify(model().requests().map((request) => request.view));
    expect(llmInput).toContain('# Review body');
    expect(llmInput).toContain('ARGUMENTS: src/app.ts');
    expect(llmInput).toContain('/review src/app.ts');
  });

  it('rejects the whole submission when any skill is unknown', async () => {
    ctx = await agentWithSkills();

    await expect(
      ctx.rpc.promptWithSkills({
        input: [{ type: 'text', text: 'Review this change.' }],
        skills: [{ name: 'review' }, { name: 'missing' }],
      }),
    ).rejects.toThrow(/not found/i);

    expect(model().requests()).toHaveLength(0);
    expect(ctx.context.history()).toHaveLength(0);
    expect(
      ctx.allEvents.some((event) => event.type === '[rpc]' && event.event === 'skill.activated'),
    ).toBe(false);
  });

  it('rejects a grouped submission with an empty prompt message', async () => {
    ctx = await agentWithSkills();

    await expect(
      ctx.rpc.promptWithSkills({
        input: [],
        skills: [{ name: 'review' }],
      }),
    ).rejects.toThrow(/non-empty prompt/i);

    expect(model().requests()).toHaveLength(0);
    expect(ctx.context.history()).toHaveLength(0);
    expect(
      ctx.allEvents.some((event) => event.type === '[rpc]' && event.event === 'skill.activated'),
    ).toBe(false);
  });

  it('rejects a grouped submission without any skills', async () => {
    ctx = await agentWithSkills();

    await expect(
      ctx.rpc.promptWithSkills({
        input: [{ type: 'text', text: 'Review this change.' }],
        skills: [],
      }),
    ).rejects.toThrow(/at least one skill/i);

    expect(model().requests()).toHaveLength(0);
    expect(ctx.context.history()).toHaveLength(0);
    expect(
      ctx.allEvents.some((event) => event.type === '[rpc]' && event.event === 'skill.activated'),
    ).toBe(false);
  });

  it('undoes the bundled prompt as a single anchor', async () => {
    ctx = await agentWithSkills();
    await ctx.restorePersisted();
    model().script(say('done'));
    await ctx.rpc.promptWithSkills({
      input: [{ type: 'text', text: 'Review this change.' }],
      skills: [{ name: 'review' }, { name: 'security' }],
    });
    await ctx.untilTurnEnd();
    expect(ctx.context.history().length).toBeGreaterThan(0);

    const undone = await ctx.rpc.undoHistory({ count: 1 });
    expect(undone).toBe(1);
    expect(ctx.context.history()).toHaveLength(0);
  });

  it('accepts later prompt_id reuse of a bundled prompt id as a pure correlation id', async () => {
    ctx = await agentWithSkills();
    model().script(say('done'));
    const launched = await ctx.rpc.promptWithSkills({
      input: [{ type: 'text', text: 'Review this change.' }],
      skills: [{ name: 'review' }],
    });
    await ctx.untilTurnEnd();

    model().script(say('again done'));
    const reused = await ctx.rpc.prompt({
      input: [{ type: 'text', text: 'again' }],
      promptId: launched.prompt_id,
    });
    expect(reused).toEqual({ id: launched.prompt_id, acceptedAs: 'turn' });
    await ctx.untilTurnEnd();
  });
});

describe('skill session title metadata', () => {
  const catalog = new InMemorySkillCatalog();
  catalog.register(stubSkill('commit', { content: '# Commit body' }));
  catalog.register(stubSkill('review', { content: '# Review body' }));
  catalog.register(stubSkill('security', { content: '# Security body' }));
  const testWithSkills = it.extend<TestkitAgentFixtures>(
    testkitAgentFixtures(skillServices(catalog)),
  );

  testWithSkills('writes a non-empty initial title when the activation display text is empty', async ({ agent, model }) => {
    model.script(say('committed'));

    await agent.rpc.activateSkill({
      name: 'commit',
      args: '-m fix',
      clientMetadata: [{ display_text: '' }],
    });
    await agent.untilTurnEnd();

    await expect(agent.get(ISessionMetadata).read()).resolves.toMatchObject({
      title: '/commit -m fix',
      lastPrompt: '/commit -m fix',
      titleKind: 'replaceable',
    });
  });

  testWithSkills('writes skill labels as the initial title when the bundled prompt has no usable text', async ({ agent, model }) => {
    model.script(say('done'));

    await agent.rpc.promptWithSkills({
      input: [{ type: 'text', text: '   ' }],
      skills: [{ name: 'review', args: 'src' }, { name: 'security' }],
    });
    await agent.untilTurnEnd();

    await expect(agent.get(ISessionMetadata).read()).resolves.toMatchObject({
      title: '/review src /security',
      lastPrompt: '/review src /security',
      titleKind: 'replaceable',
    });
  });
});

describe('promptWithSkills caller cancellation', () => {
  testWithSkills('never queues a bundled skill prompt whose caller stops it while the skill catalog is loading', async ({ agent, model }) => {
    await agent.restorePersisted();
    const loop = agent.get(IAgentLoopService);
    const catalog = agent.get(ISessionSkillCatalog);
    await catalog.ready;
    const loaded = catalog.ready;
    const entered = deferred();
    const release = deferred();
    Object.defineProperty(catalog, 'ready', {
      get: () => {
        entered.resolve();
        return release.promise;
      },
      configurable: true,
    });
    try {
      const caller = new AbortController();
      const launching = agent.get(IAgentSkillService).promptWithSkills({
        input: [{ type: 'text', text: 'Review this.' }],
        skills: [{ name: 'review' }],
        promptId: 'skill-stopped',
      }, { signal: caller.signal });
      await entered.promise;
      expect(loop.promptSnapshot('skill-stopped')).toBeUndefined();

      caller.abort();
      release.resolve();
      await expect(launching).rejects.toThrow();
      expect(loop.promptSnapshot('skill-stopped')).toBeUndefined();

      model.script(say('kept'));
      const next = loop.submit({ role: 'user', content: [{ type: 'text', text: 'Keep this.' }], attributes: { promptId: 'next-prompt', origin: { kind: 'user' } } });
      expect(next).toMatchObject({ id: 'next-prompt', acceptedAs: 'turn' });
      await expect(waitForPrompt(loop, 'next-prompt', 'settled')).resolves.toMatchObject({ state: 'completed' });
      expect(model.requests('main').map((request) => request.firstUserText)).toEqual(['Keep this.']);
      await agent.expectResumeMatches();
    } finally {
      release.resolve();
      Object.defineProperty(catalog, 'ready', { value: loaded, configurable: true, writable: true });
    }
  });
});
