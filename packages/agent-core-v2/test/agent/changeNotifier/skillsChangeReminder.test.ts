import { say } from '@moonshot-ai/testkit/model';
import { afterEach, describe, expect, it } from 'vitest';

import { Emitter } from '#/_base/event';
import { IAgentLoopService } from '#/agent/loop/loop';
import { DEFAULT_AGENT_PROFILE_NAME } from '#/app/agentProfileCatalog/agentProfileCatalog';
import { IWireService } from '#/wire/wire';
import { IEventDispatcher } from '#/state/eventDispatcher';
import { ContextApplyCompaction } from '#/agent/contextMemory/contextEvents';
import { InMemorySkillCatalog } from '#/features/skill/catalog/registry';
import { summarizeSkill, type SkillDefinition } from '#/features/skill/catalog/types';
import { ISessionSkillCatalog } from '#/features/skill/session/skillCatalog';

import { openTestAgent, skillServices, useTestkitModel, type TestAgentContext } from '../../harness';
import { compactContext } from '../contextMemory/stubs';

function userSkill(name: string): SkillDefinition {
  return {
    name,
    description: `Does ${name}`,
    path: `/skills/${name}/SKILL.md`,
    dir: `/skills/${name}`,
    content: `Use ${name}.`,
    metadata: {},
    source: 'user',
  };
}

function catalogWith(...names: readonly string[]): InMemorySkillCatalog {
  const catalog = new InMemorySkillCatalog();
  for (const name of names) catalog.register(userSkill(name));
  return catalog;
}

describe('skills_change reminder delivery', () => {
  let ctx: TestAgentContext | undefined;
  const model = useTestkitModel();

  afterEach(async () => {
    if (ctx !== undefined) await ctx.dispose();
    ctx = undefined;
  });

  it('skips transient catalog churn between turns and reminds once for the settled change', async () => {
    let catalog = catalogWith('alpha');
    const change = new Emitter<string>();
    const skillCatalog: ISessionSkillCatalog = {
      _serviceBrand: undefined,
      get catalog() {
        return catalog;
      },
      ready: Promise.resolve(),
      onDidChange: change.event,
      load: async () => {},
      reload: async () => {},
      list: async () => catalog.listSkills().map(summarizeSkill),
    };

    ctx = await openTestAgent({ autoConfigure: true, model: model() }, skillServices(skillCatalog));
    await ctx.restorePersisted();
    await ctx.get(IAgentLoopService).bindProfile({ profile: DEFAULT_AGENT_PROFILE_NAME, model: 'mock-model' });

    model().script(say('first'));
    await ctx.rpc.prompt({ input: [{ type: 'text', text: 'hi' }] });
    await ctx.untilTurnEnd();

    const withBeta = catalogWith('alpha', 'beta');
    catalog = withBeta;
    change.fire('user');
    await ctx.get(IWireService).flush();
    catalog = catalogWith('alpha');
    change.fire('user');
    await ctx.get(IWireService).flush();

    model().script(say('second'));
    await ctx.rpc.prompt({ input: [{ type: 'text', text: 'again' }] });
    await ctx.untilTurnEnd();

    expect(model().requests()).toHaveLength(2);
    expect(model().requests()[1]!.texts('user').join('\n')).not.toContain('The skill catalog changed');

    catalog = withBeta;
    change.fire('user');
    model().script(say('third'));
    await ctx.rpc.prompt({ input: [{ type: 'text', text: 'once more' }] });
    await ctx.untilTurnEnd();

    expect(model().requests()).toHaveLength(3);
    const thirdRequest = model().requests()[2]!.texts('user').join('\n');
    expect(thirdRequest.match(/The skill catalog changed/g)).toHaveLength(1);
    expect(thirdRequest).toContain('- beta: Does beta');

    catalog = catalogWith('alpha', 'gamma');
    change.fire('user');
    model().script(say('fourth'));
    await ctx.rpc.prompt({ input: [{ type: 'text', text: 'delta please' }] });
    await ctx.untilTurnEnd();

    expect(model().requests()).toHaveLength(4);
    const reminders = ctx.contextData().history.filter(
      (message) => message.origin?.kind === 'injection' && message.origin.variant === 'skills_change',
    );
    expect(reminders).toHaveLength(2);
    expect(JSON.stringify(reminders[0]!.origin)).not.toContain('Does alpha');
    const deltaText = reminders[1]!.content.map((part) => (part.type === 'text' ? part.text : '')).join('');
    expect(deltaText).toContain('- gamma: Does gamma');
    expect(deltaText).toContain('beta');
    expect(deltaText).not.toContain('Does alpha');
    expect(deltaText).not.toContain('Does beta');
    expect(deltaText.length).toBeLessThan(400);
    model().verify();
  });

  it('re-sends the full listing after compaction drops the full baseline but keeps a delta', async () => {
    let catalog = catalogWith('alpha');
    const change = new Emitter<string>();
    const skillCatalog: ISessionSkillCatalog = {
      _serviceBrand: undefined,
      get catalog() {
        return catalog;
      },
      ready: Promise.resolve(),
      onDidChange: change.event,
      load: async () => {},
      reload: async () => {},
      list: async () => catalog.listSkills().map(summarizeSkill),
    };

    ctx = await openTestAgent({ autoConfigure: true, model: model() }, skillServices(skillCatalog));
    await ctx.restorePersisted();
    const loop = ctx.get(IAgentLoopService);
    await loop.bindProfile({ profile: DEFAULT_AGENT_PROFILE_NAME, model: 'mock-model' });

    catalog = catalogWith('alpha', 'beta');
    change.fire('user');
    model().script(say('one'));
    await ctx.rpc.prompt({ input: [{ type: 'text', text: 'first' }] });
    await ctx.untilTurnEnd();

    const cutIndex = loop.history().length;

    catalog = catalogWith('alpha', 'beta', 'gamma');
    change.fire('user');
    model().script(say('two'));
    await ctx.rpc.prompt({ input: [{ type: 'text', text: 'second' }] });
    await ctx.untilTurnEnd();

    await ctx.get(IEventDispatcher).dispatch(
      new ContextApplyCompaction({
        agentId: 'main',
        summary: 'Earlier conversation summary.',
        compactedCount: cutIndex,
      }),
    );
    compactContext(loop, {
      summary: 'Earlier conversation summary.',
      compactedCount: cutIndex,
      tokensBefore: 1000,
      legacyTail: true,
    });
    await ctx.get(IWireService).flush();

    model().expectCacheBreak('compaction replaces history with summary');
    model().script(say('three'));
    await ctx.rpc.prompt({ input: [{ type: 'text', text: 'third' }] });
    await ctx.untilTurnEnd();

    const afterSummary = loop.history().slice(1);
    const hasFullListing = afterSummary.some((message) =>
      message.content.some((part) => part.type === 'text' && part.text.includes('The skill catalog changed')),
    );
    expect(hasFullListing).toBe(true);
    expect(model().requests().at(-1)!.texts('user').join('\n')).toContain('- beta: Does beta');
    model().verify();
  });
});
