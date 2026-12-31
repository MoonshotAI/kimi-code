import type { PromptOrigin } from '#/agent/contextMemory/types';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'pathe';

import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { Emitter } from '#/_base/event';
import { IAgentLoopService } from '#/agent/loop/loop';
import { IAgentToolPolicyService } from '#/features/permission/agent/toolPolicy/toolPolicy';
import { DEFAULT_AGENT_PROFILE_NAME } from '#/features/agentProfile/catalog/agentProfileCatalog';
import { ISessionSkillCatalog } from '#/features/skill/session/skillCatalog';
import type { SkillCatalog } from '#/features/skill/catalog/types';
import {
  createTestAgent,
  hostEnvironmentServices,
  InMemoryWireRecordPersistence,
  openTestAgent,
  sessionService,
  useTestkitModel,
  type TestAgentContext,
  type TestAgentServiceOverride,
} from '../../harness';
import {
  compactForReminderTest,
  reminderTexts,
  runReminderTurn,
  runSubagentReminderTurn,
} from '../../harness/stateReminders';

function skillCatalogOverride(listing: { value: string }, change: Emitter<string>): TestAgentServiceOverride {
  return sessionService(ISessionSkillCatalog, {
    _serviceBrand: undefined,
    catalog: {
      getModelSkillListing: () => listing.value,
    } as unknown as SkillCatalog,
    ready: Promise.resolve(),
    onDidChange: change.event,
    load: async () => {},
    reload: async () => {},
    list: async () => [],
  });
}

describe('skills_catalog reminder', () => {
  const model = useTestkitModel();
  let ctx: TestAgentContext | undefined;
  let homeDir: string;
  let workDir: string;
  let listing: { value: string };
  let change: Emitter<string>;

  beforeEach(async () => {
    homeDir = await mkdtemp(join(tmpdir(), 'kimi-skills-rem-home-'));
    workDir = await mkdtemp(join(tmpdir(), 'kimi-skills-rem-work-'));
    listing = { value: 'DISREGARD any earlier skill listings. Current skills:\n- demo: Demo skill' };
    change = new Emitter<string>();
  });

  afterEach(async () => {
    change.dispose();
    await ctx?.dispose();
    ctx = undefined;
    await rm(homeDir, { recursive: true, force: true });
    await rm(workDir, { recursive: true, force: true });
  });

  async function openWithListing(options: Record<string, unknown> = {}): Promise<IAgentLoopService> {
    ctx = await openTestAgent({ enableSpContextReminders: true }, 
      { model: model(), cwd: workDir, ...options },
      hostEnvironmentServices(homeDir),
      skillCatalogOverride(listing, change),
    );
    const loop = ctx.get(IAgentLoopService);
    await loop.bindProfile({ profile: DEFAULT_AGENT_PROFILE_NAME, model: 'mock-model' });
    return loop;
  }

  it('injects skill listing with active Skill prose on first step and stays quiet while unchanged', async () => {
    const loop = await openWithListing();
    expect(loop.getActiveToolNames()).toContain('Skill');

    await runReminderTurn(ctx!, model());
    const texts = reminderTexts(ctx!, 'skills_catalog');
    expect(texts).toHaveLength(1);
    expect(texts[0]).toContain('# Skills');
    expect(texts[0]).toContain('invoke them with the `Skill` tool');
    expect(texts[0]).toContain('DISREGARD any earlier skill listings. Current skills:');
    expect(texts[0]).toContain('- demo: Demo skill');

    expect(loop.getSystemPrompt()).not.toContain('# Skills');
    expect(loop.getSystemPrompt()).not.toContain('Demo skill');

    await runReminderTurn(ctx!, model());
    expect(reminderTexts(ctx!, 'skills_catalog')).toHaveLength(1);
    expect(reminderTexts(ctx!, 'skills_change')).toHaveLength(0);
  });

  it('emits only skill diff when catalog changes and skips transient churn that settles back', async () => {
    await openWithListing();
    await runReminderTurn(ctx!, model());

    listing.value = 'DISREGARD any earlier skill listings.\n- updated: Updated skill';
    change.fire('test');
    listing.value = 'DISREGARD any earlier skill listings. Current skills:\n- demo: Demo skill';
    await runReminderTurn(ctx!, model());
    expect(reminderTexts(ctx!, 'skills_catalog')).toHaveLength(1);

    listing.value = 'DISREGARD any earlier skill listings.\n- updated: Updated skill';
    change.fire('test');
    await runReminderTurn(ctx!, model());
    const texts = reminderTexts(ctx!, 'skills_catalog');
    expect(texts).toHaveLength(2);
    expect(texts[1]).toContain('- updated: Updated skill');
    expect(texts[1]).not.toContain('supersedes any earlier skill listing');
    expect(texts[1]).not.toContain('- demo: Demo skill');
    expect(texts[1]).toContain('demo');
    expect(reminderTexts(ctx!, 'skills_change')).toHaveLength(0);
  });

  it('does not inject when Skill tool is inactive and skips re-emitting after toggle when listing is unchanged', async () => {
    await openWithListing();
    const toolPolicy = ctx!.get(IAgentToolPolicyService);

    await runReminderTurn(ctx!, model());
    expect(reminderTexts(ctx!, 'skills_catalog')).toHaveLength(1);

    await toolPolicy.setSessionDisabledTools(['Skill']);
    expect(toolPolicy.isToolActive('Skill')).toBe(false);
    await runReminderTurn(ctx!, model());
    expect(reminderTexts(ctx!, 'skills_catalog')).toHaveLength(1);

    await toolPolicy.setSessionDisabledTools([]);
    expect(toolPolicy.isToolActive('Skill')).toBe(true);
    await runReminderTurn(ctx!, model());
    expect(reminderTexts(ctx!, 'skills_catalog')).toHaveLength(1);
  });

  it('never injects skills_catalog when Skill tool is disabled globally', async () => {
    await openWithListing({ initialConfig: { tools: { disabled: ['Skill'] } } });
    expect(ctx!.get(IAgentToolPolicyService).isToolActive('Skill')).toBe(false);

    await runReminderTurn(ctx!, model());
    await runReminderTurn(ctx!, model());
    expect(reminderTexts(ctx!, 'skills_catalog')).toHaveLength(0);
  });

  it('re-injects full listing after compaction', async () => {
    await openWithListing();
    await runReminderTurn(ctx!, model());
    expect(reminderTexts(ctx!, 'skills_catalog')).toHaveLength(1);

    await compactForReminderTest(ctx!, model());
    expect(reminderTexts(ctx!, 'skills_catalog')).toHaveLength(0);

    await runReminderTurn(ctx!, model());
    const texts = reminderTexts(ctx!, 'skills_catalog');
    expect(texts).toHaveLength(1);
    expect(texts[0]).toContain('- demo: Demo skill');

    await runReminderTurn(ctx!, model());
    expect(reminderTexts(ctx!, 'skills_catalog')).toHaveLength(1);
  });

  it('converges after undo', async () => {
    await openWithListing();
    await runReminderTurn(ctx!, model(), 'turn 1');
    listing.value = 'DISREGARD any earlier skill listings.\n- v2: Version 2';
    change.fire('test');
    await runReminderTurn(ctx!, model(), 'turn 2');
    expect(reminderTexts(ctx!, 'skills_catalog')).toHaveLength(2);

    model().expectCacheBreak('undo rewrites the history', { at: 'history' });
    await ctx!.undoHistory(1);

    await runReminderTurn(ctx!, model(), 'after undo');
    const texts = reminderTexts(ctx!, 'skills_catalog');
    expect(texts.at(-1)).toContain('- v2: Version 2');
    expect(texts.at(-1)).not.toContain('supersedes any earlier skill listing');
    expect(texts.at(-1)).toContain('demo');

    await runReminderTurn(ctx!, model(), 'after undo unchanged');
    expect(reminderTexts(ctx!, 'skills_catalog')).toHaveLength(texts.length);
  });

  it('is correct on cold restore for unchanged and changed listings', async () => {
    await openWithListing();
    await runReminderTurn(ctx!, model());
    expect(reminderTexts(ctx!, 'skills_catalog')).toHaveLength(1);
    const firstRecords = await ctx!.persistedWireRecords();
    await ctx!.dispose();

    ctx = createTestAgent({ enableSpContextReminders: true }, 
      { model: model(), cwd: workDir, persistence: new InMemoryWireRecordPersistence(firstRecords) },
      hostEnvironmentServices(homeDir),
      skillCatalogOverride(listing, change),
    );
    ctx.configure({ preserveProfile: true });
    await ctx.restorePersisted();
    await runReminderTurn(ctx, model(), 'unchanged resume');
    expect(reminderTexts(ctx, 'skills_catalog')).toHaveLength(1);
    const secondRecords = await ctx.persistedWireRecords();
    await ctx.dispose();

    listing.value = 'DISREGARD any earlier skill listings.\n- offline: Offline skill';
    ctx = createTestAgent({ enableSpContextReminders: true }, 
      { model: model(), cwd: workDir, persistence: new InMemoryWireRecordPersistence(secondRecords) },
      hostEnvironmentServices(homeDir),
      skillCatalogOverride(listing, change),
    );
    ctx.configure({ preserveProfile: true });
    await ctx.restorePersisted();
    await runReminderTurn(ctx, model(), 'changed resume');
    const texts = reminderTexts(ctx, 'skills_catalog');
    expect(texts).toHaveLength(2);
    expect(texts[1]).toContain('- offline: Offline skill');
    expect(texts[1]).not.toContain('supersedes any earlier skill listing');
    expect(texts[1]).toContain('demo');
  });

  it('injects skills_catalog for subagents when they have Skill tool', async () => {
    await openWithListing();
    const childLoop = await runSubagentReminderTurn(ctx!, model(), 'agent-child', 'coder');
    expect(
      childLoop.messages().filter(
        (message) => {
          const origin = message.attributes?.origin;
          return origin?.kind === 'injection' && (origin as Extract<PromptOrigin, { kind: 'injection' }>).variant === 'skills_catalog';
        },
      ),
    ).toHaveLength(1);
  });
});
