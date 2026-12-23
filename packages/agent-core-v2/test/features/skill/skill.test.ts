import { held, say, skill } from '@moonshot-ai/testkit/model';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { IAgentLoopService } from '#/agent/loop/loop';
import { IAgentScopeContext } from '#/agent/scopeContext/scopeContext';
import { InMemorySkillCatalog } from '#/features/skill/catalog/registry';
import { SkillDisablePolicy } from '#/features/skill/catalog/skillDisablePolicy';
import { summarizeSkill } from '#/features/skill/catalog/types';
import { IAgentSkillService } from '#/features/skill/skillService';
import { IFileSystemStorageService } from '#/persistence/interface/storage';
import { ISessionContext } from '#/session/sessionContext/sessionContext';
import { DEFAULT_TOOL_RESULT_MAX_CHARS } from '#/tool/toolContract';
import {
  ISkillTool,
  SkillToolInputSchema,
} from '#/features/skill/tools/skill';
import { executeTool, toolResultText } from '../../tools/fixtures/execute-tool';
import { stubSkill } from './catalog/stubs';
import {
  InMemoryWireRecordPersistence,
  openTestAgent,
  skillServices,
  useTestkitModel,
  type TestAgentContext,
} from '../../harness';

const COMMIT_SKILL = stubSkill('commit', {
  description: 'commit changes',
  path: '/skills/commit/SKILL.md',
  dir: '/skills/commit',
  content: '# Commit',
  metadata: {},
  source: 'user',
});

function catalogWithCommit(): InMemorySkillCatalog {
  const skills = new InMemorySkillCatalog();
  skills.register(COMMIT_SKILL);
  return skills;
}

describe('model calls to skills disabled by name', () => {
  const model = useTestkitModel();
  const project = stubSkill('dispatch', { source: 'project', dir: '/project/.kimi-code/skills/dispatch', content: 'Choose the river crossing.' });
  const shared = stubSkill('dispatch', { source: 'extra', dir: '/project/team/dispatch', content: 'Choose the mountain pass.' });
  const note = stubSkill('dispatch-note', { dir: '/project/team/dispatch-note', content: 'Add the yellow label.' });

  it.each([
    { target: 'by name', input: 'dispatch' },
    { target: 'by project path', input: { skill: 'dispatch', path: project.path } },
    { target: 'by extra directory path', input: { skill: 'dispatch', path: shared.path } },
  ])('rejects a call $target without exposing either copy', async ({ input }) => {
    const catalog = new InMemorySkillCatalog(new SkillDisablePolicy({ config: [{ name: 'DisPatch', enabled: false }] }));
    catalog.applyContribution({ skills: [project, note], variants: [project, shared, note] });
    const ctx = await openTestAgent(skillServices(catalog), { model: model() });
    try {
      model().script(skill(input), skill('dispatch-note'), say('Done.'));
      await ctx.rpc.prompt({ input: [{ type: 'text', text: 'Check the route and prepare the slip.' }] });
      await ctx.untilTurnEnd();
      const requests = model().requests('main');
      expect(requests).toHaveLength(3);
      expect(requests[1]?.texts('tool').at(-1)).toContain('Skill "dispatch" is disabled');
      expect(requests[1]?.userTextsSinceReply.join('\n')).not.toMatch(/river crossing|mountain pass/);
      expect(requests[2]?.userTextsSinceReply.join('\n')).toContain(note.content);
    } finally {
      await ctx.dispose();
    }
  });
});

describe('AgentSkillService', () => {
  const model = useTestkitModel();
  let ctx: TestAgentContext;

  afterEach(async () => {
    await ctx.dispose();
  });

  it('activate prompts with the rendered skill for a known skill', async () => {
    ctx = await openTestAgent(skillServices(catalogWithCommit()), { model: model() });
    model().script(say('done'));

    const launched = await ctx.get(IAgentSkillService).activate({ name: 'commit' });
    expect(launched.prompt_id).toBeTruthy();
    await ctx.untilTurnEnd();

    const activation = ctx.context.history().find((m) => m.origin?.kind === 'skill_activation');
    expect(activation?.role).toBe('user');
    expect(activation?.origin).toMatchObject({
      kind: 'skill_activation',
      skillName: 'commit',
    });
  });

  it('activate throws for an unknown skill', async () => {
    ctx = await openTestAgent(skillServices(catalogWithCommit()));

    await expect(ctx.get(IAgentSkillService).activate({ name: 'missing' })).rejects.toThrow(
      /not found/i,
    );
  });

  it('activate rejects a disabled skill without launching a turn', async () => {
    const skills = new InMemorySkillCatalog(
      new SkillDisablePolicy({ config: [{ name: 'commit', enabled: false }] }),
    );
    skills.register(COMMIT_SKILL);
    ctx = await openTestAgent(skillServices(skills), { model: model() });

    await expect(ctx.get(IAgentSkillService).activate({ name: 'commit' })).rejects.toThrow(
      'Skill "commit" is disabled',
    );
    expect(model().requests()).toHaveLength(0);
    expect(ctx.context.history()).toHaveLength(0);
  });

  it('activate waits for the catalog to be ready before resolving', async () => {
    let resolveReady!: () => void;
    const ready = new Promise<void>((resolve) => {
      resolveReady = resolve;
    });
    const skills = catalogWithCommit();
    ctx = await openTestAgent(
      skillServices({
        _serviceBrand: undefined,
        catalog: skills,
        ready,
        onDidChange: () => ({ dispose: () => {} }),
        load: async () => {},
        reload: async () => {},
        list: async () => skills.listSkills().map(summarizeSkill),
      }),
      { model: model() },
    );
    model().script(say('done'));

    let finished = false;
    const activation = ctx
      .get(IAgentSkillService)
      .activate({ name: 'commit' })
      .then(() => {
        finished = true;
      });

    await Promise.resolve();
    expect(finished).toBe(false);

    resolveReady();
    await activation;

    expect(finished).toBe(true);
    await ctx.untilTurnEnd();
    expect(ctx.context.history().some((m) => m.origin?.kind === 'skill_activation')).toBe(true);
  });
});

describe('SkillTool', () => {
  let ctx: TestAgentContext;
  let skills: InMemorySkillCatalog;

  beforeEach(async () => {
    skills = catalogWithCommit();
    ctx = await openTestAgent(skillServices(skills));
  });

  afterEach(async () => {
    await ctx.dispose();
  });

  function toolContext(args: { readonly skill: string; readonly args?: string }) {
    return {
      turnId: 0,
      toolCallId: 'call_skill',
      args,
      signal: new AbortController().signal,
    };
  }

  it('exposes metadata and schema for model-invoked skills', () => {
    const tool = ctx.get(ISkillTool);

    expect(tool.name).toBe('Skill');
    expect(tool.parameters).toMatchObject({
      type: 'object',
      required: ['skill'],
      additionalProperties: false,
      properties: {
        skill: { type: 'string' },
        args: { type: 'string' },
      },
    });
    expect(SkillToolInputSchema.safeParse({ skill: 'commit' }).success).toBe(true);
    expect(SkillToolInputSchema.safeParse({ skill: 'commit', args: '-m fix' }).success).toBe(true);
    expect(SkillToolInputSchema.safeParse({}).success).toBe(false);
  });

  it('renders arguments and session context through the model-tool path', async () => {
    skills.register(
      stubSkill('rename-session', {
        content: 'Run "$ARGUMENTS" with "${KIMI_SESSION_ID}"',
      }),
    );

    const result = await executeTool(
      ctx.get(ISkillTool),
      toolContext({ skill: 'rename-session', args: 'Tokenizer Myths' }),
    );
    await ctx.restorePersisted();
    ctx.get(IAgentLoopService).flushReminders();
    const text = ctx.context.history().flatMap((message) => message.content).map((part) => part.type === 'text' ? part.text : '').join('\n');
    const sessionId = ctx.get(ISessionContext).sessionId;

    expect(text).toContain('Tokenizer Myths');
    expect(text).toContain(sessionId);
    expect(text).not.toContain('${KIMI_SESSION_ID}');
    expect(text).toContain('dir="/skills/rename-session"');
    expect(text).not.toContain('Tool output exceeded');
  });

  it('returns a tool error when the skill is unknown', async () => {
    const result = await executeTool(
      ctx.get(ISkillTool),
      toolContext({ skill: 'missing' }),
    );

    expect(result.outcome).toMatchObject({
      type: 'failed',
      error: { reason: 'Skill "missing" not found in the current skill listing.' },
    });
    expect(toolResultText(result)).toBe('Skill "missing" not found in the current skill listing.');
  });

  it('returns a tool error when the skill is disabled by config', async () => {
    const disabled = new InMemorySkillCatalog(
      new SkillDisablePolicy({ config: [{ name: 'commit', enabled: false }] }),
    );
    disabled.register(COMMIT_SKILL);
    await ctx.dispose();
    ctx = await openTestAgent(skillServices(disabled));

    const result = await executeTool(
      ctx.get(ISkillTool),
      toolContext({ skill: 'commit' }),
    );

    expect(result.outcome).toMatchObject({
      type: 'failed',
      error: { reason: 'Skill "commit" is disabled.' },
    });
    expect(toolResultText(result)).toBe('Skill "commit" is disabled.');
    expect(ctx.context.history()).toHaveLength(0);
  });

  it('rejects skills that disable model invocation', async () => {
    skills.register(stubSkill('private', { metadata: { disableModelInvocation: true } }));

    const result = await executeTool(
      ctx.get(ISkillTool),
      toolContext({ skill: 'private' }),
    );

    expect(result.outcome).toMatchObject({
      type: 'failed',
      error: { reason: 'Skill "private" can only be triggered by the user (model invocation is disabled).' },
    });
    expect(toolResultText(result)).toBe(
      'Skill "private" can only be triggered by the user (model invocation is disabled).',
    );
  });

  it('rejects non-inline skill types in the current v1 runtime', async () => {
    skills.register(stubSkill('flow-only', { metadata: { type: 'flow' } }));

    const result = await executeTool(
      ctx.get(ISkillTool),
      toolContext({ skill: 'flow-only' }),
    );

    expect(result.outcome).toMatchObject({
      type: 'failed',
      error: { reason: 'Skill "flow-only" is not an inline skill and cannot be invoked by the model in v1.' },
    });
    expect(toolResultText(result)).toBe(
      'Skill "flow-only" is not an inline skill and cannot be invoked by the model in v1.',
    );
  });

  it('loads inline skills through the model-tool wrapper and truncates oversized content', async () => {
    const bulk = `${'x'.repeat(99)}\n`.repeat(Math.ceil(DEFAULT_TOOL_RESULT_MAX_CHARS / 100) + 1);
    const skillContent = `HEAD_MARKER\n${bulk}TAIL_MARKER`;
    const renderedSkillContent = `${skillContent}\n\nARGUMENTS: src/app.ts`;
    skills.register(stubSkill('oversized', { content: skillContent }));

    const result = await executeTool(
      ctx.get(ISkillTool),
      toolContext({ skill: 'oversized', args: 'src/app.ts' }),
    );

    expect(result.outcome).toEqual({ type: 'success' });
    expect(toolResultText(result)).toBe('Skill "oversized" loaded inline. Follow its instructions.');
    expect(toolResultText(result)).not.toContain('HEAD_MARKER');
    expect(ctx.context.history()).toHaveLength(0);

    await ctx.restorePersisted();
    ctx.get(IAgentLoopService).flushReminders();
    const [reminder] = ctx.context.history();
    expect(reminder?.origin).toMatchObject({
      kind: 'skill_activation',
      skillName: 'oversized',
      trigger: 'model-tool',
    });
    const reminderPart = reminder?.content[0];
    expect(reminderPart).toMatchObject({
      type: 'text',
      text: expect.stringContaining(
        '<skill-loaded name="oversized" trigger="model-tool" source="user" dir="/skills/oversized" args="src/app.ts">',
      ),
    });
    const reminderText = reminderPart?.type === 'text' ? reminderPart.text : '';
    expect(reminderText).toContain('Tool output exceeded 50000 characters');
    expect(reminderText).toContain('tool_call_id: call_skill');
    expect(reminderText).toContain('HEAD_MARKER');
    expect(reminderText).toContain('TAIL_MARKER');
    expect(reminderText).toContain('ARGUMENTS: src/app.ts');
    expect(reminderText.length).toBeLessThan(DEFAULT_TOOL_RESULT_MAX_CHARS);

    const outputPath = /^output_path: (.+)$/m.exec(reminderText)?.[1];
    expect(outputPath).toBeDefined();
    if (outputPath === undefined) throw new Error('expected a spill output path');
    const taskId = /\/tasks\/(skill-result-[0-9a-z]{8})\/output\.log$/.exec(outputPath)?.[1];
    expect(taskId).toBeDefined();
    const storage = ctx.get(IFileSystemStorageService);
    const scope = `${ctx.get(IAgentScopeContext).scope()}/tasks/${taskId ?? ''}`;
    const saved = await storage.read(scope, 'output.log');
    expect(saved).toBeDefined();
    if (saved === undefined) throw new Error('expected saved skill content');
    expect(new TextDecoder().decode(saved)).toBe(renderedSkillContent);
  });

});

describe('AgentSkillService busy delivery (harness)', () => {
  const model = useTestkitModel();
  let ctx: TestAgentContext;

  afterEach(async () => {
    await ctx.dispose();
  });

  it('launches a busy activation in the next turn and an idle activation immediately', async () => {
    const catalog = new InMemorySkillCatalog();
    catalog.register(
      stubSkill('tower', {
        content: 'Tower mission: $ARGUMENTS',
        metadata: {},
      }),
    );

    model().script(held('first-turn', say('response-1')), say('response-2'), say('response-3'));

    const persistence = new InMemoryWireRecordPersistence();
    ctx = await openTestAgent(skillServices(catalog), { model: model(), persistence });

    const promptPromise = ctx.rpc.prompt({ input: [{ type: 'text', text: 'start' }] });
    const firstTurn = model().hold('first-turn');
    await firstTurn.reached();

    const busyPromise = ctx.get(IAgentSkillService).activate({ name: 'tower', args: 'mission-1' });
    firstTurn.release();
    const busyResult = await busyPromise;
    expect(busyResult.prompt_id).toBeTruthy();

    await promptPromise;
    await ctx.get(IAgentLoopService).settled();

    const idleResult = await ctx.get(IAgentSkillService).activate({ name: 'tower', args: 'mission-2' });
    expect(idleResult.prompt_id).toBeTruthy();
    await ctx.get(IAgentLoopService).settled();
    expect(model().requests()).toHaveLength(3);

    const activations = ctx
      .contextData()
      .history.filter((m) => m.role === 'user' && m.origin?.kind === 'skill_activation');
    expect(activations.map((m) => (m.origin?.kind === 'skill_activation' ? m.origin.skillArgs : ''))).toEqual([
      'mission-1',
      'mission-2',
    ]);

    const types = persistence.records.map((record) => record.type);
    expect(types.filter((type) => type === 'turn.prompt')).toHaveLength(3);
    expect(types.filter((type) => type === 'turn.steer')).toHaveLength(0);
    const busyPrompt = persistence.records.find((record) => record.type === 'turn.prompt' && record['turnId'] === 1);
    expect(busyPrompt).toMatchObject({ turnId: 1, origin: { kind: 'skill_activation', skillArgs: 'mission-1' } });
  });

  it('tracks each user activation as the parent in the same running turn', async () => {
    const catalog = new InMemorySkillCatalog();
    catalog.register(stubSkill('tower'));
    model().script(held('first-turn', say('done')), say('done'));
    ctx = await openTestAgent(skillServices(catalog), { model: model() });
    const promptPromise = ctx.rpc.prompt({ input: [{ type: 'text', text: 'start' }] });
    const firstTurn = model().hold('first-turn');
    await firstTurn.reached();
    const service = ctx.get(IAgentSkillService);

    const one = service.activate({ name: 'tower', args: 'one' });
    const two = service.activate({ name: 'tower', args: 'two' });
    const three = service.activate({ name: 'tower', args: 'three' });

    firstTurn.release();
    await Promise.all([one, two, three]);
    await promptPromise;
    expect(service.modelToolContext()).toEqual({ workspaceDir: undefined });
    await ctx.get(IAgentLoopService).settled();
  });
});
