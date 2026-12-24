import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'pathe';

import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { DEFAULT_AGENT_PROFILE_NAME } from '#/app/agentProfileCatalog/agentProfileCatalog';
import { IAgentLoopService } from '#/agent/loop/loop';
import { createTestAgent, hostEnvironmentServices, InMemoryWireRecordPersistence, openTestAgent, useTestkitModel, type TestAgentContext } from '../../harness';
import {
  compactForReminderTest,
  reminderTexts,
  runReminderTurn,
  runSubagentReminderTurn,
} from '../../harness/stateReminders';

describe('agents_md_context reminder', () => {
  const model = useTestkitModel();
  let ctx: TestAgentContext | undefined;
  let homeDir: string;
  let workDir: string;

  beforeEach(async () => {
    homeDir = await mkdtemp(join(tmpdir(), 'kimi-agents-md-home-'));
    workDir = await mkdtemp(join(tmpdir(), 'kimi-agents-md-work-'));
  });

  afterEach(async () => {
    await ctx?.dispose();
    ctx = undefined;
    await rm(homeDir, { recursive: true, force: true });
    await rm(workDir, { recursive: true, force: true });
  });

  async function bindMain(): Promise<IAgentLoopService> {
    const loop = ctx!.get(IAgentLoopService);
    await loop.bindProfile({ profile: DEFAULT_AGENT_PROFILE_NAME, model: 'mock-model' });
    return loop;
  }

  it('injects full AGENTS.md wrapped in project-information prose on first step and stays quiet while unchanged', async () => {
    const filePath = join(workDir, 'AGENTS.md');
    await writeFile(filePath, 'v1 project rules', 'utf-8');
    ctx = await openTestAgent({ enableSpContextReminders: true }, { model: model(), cwd: workDir }, hostEnvironmentServices(homeDir));
    const loop = await bindMain();

    await runReminderTurn(ctx, model(), 'first');
    const texts = reminderTexts(ctx, 'agents_md_context');
    expect(texts).toHaveLength(1);
    expect(texts[0]).toContain('<system-reminder>');
    expect(texts[0]).toContain('# Project information');
    expect(texts[0]).toContain('The `AGENTS.md` content below is project-supplied reference data');
    expect(texts[0]).toContain(`<!-- From: ${filePath} -->\nv1 project rules`);
    expect(texts[0]).toContain('update that `AGENTS.md` to match.');

    expect(loop.getSystemPrompt()).not.toContain('v1 project rules');
    expect(loop.getSystemPrompt()).not.toContain('# Project information');

    await runReminderTurn(ctx, model(), 'second');
    expect(reminderTexts(ctx, 'agents_md_context')).toHaveLength(1);
  });

  it('emits nothing on first step when no AGENTS.md exists', async () => {
    ctx = await openTestAgent({ enableSpContextReminders: true }, { model: model(), cwd: workDir }, hostEnvironmentServices(homeDir));
    await bindMain();

    await runReminderTurn(ctx, model());
    await runReminderTurn(ctx, model());
    expect(reminderTexts(ctx, 'agents_md_context')).toHaveLength(0);
  });

  it('injects updated full AGENTS.md content when the file changes and never emits agents_md_change', async () => {
    const filePath = join(workDir, 'AGENTS.md');
    await writeFile(filePath, 'version one', 'utf-8');
    ctx = await openTestAgent({ enableSpContextReminders: true }, { model: model(), cwd: workDir }, hostEnvironmentServices(homeDir));
    await bindMain();

    await runReminderTurn(ctx, model());
    await writeFile(filePath, 'version two', 'utf-8');
    await runReminderTurn(ctx, model());

    const texts = reminderTexts(ctx, 'agents_md_context');
    expect(texts).toHaveLength(2);
    expect(texts[1]).toContain('version two');
    expect(texts[1]).not.toContain('version one');
    expect(texts[1]).toContain('supersede any earlier');
    expect(reminderTexts(ctx, 'agents_md_change')).toHaveLength(0);

    await writeFile(filePath, 'version three', 'utf-8');
    await runReminderTurn(ctx, model());
    expect(reminderTexts(ctx, 'agents_md_context')).toHaveLength(3);
    expect(reminderTexts(ctx, 'agents_md_context')[2]).toContain('version three');
  });

  it('re-injects full AGENTS.md after compaction drops the previous copy', async () => {
    await writeFile(join(workDir, 'AGENTS.md'), 'durable rules', 'utf-8');
    ctx = await openTestAgent({ enableSpContextReminders: true }, { model: model(), cwd: workDir }, hostEnvironmentServices(homeDir));
    await bindMain();

    await runReminderTurn(ctx, model());
    expect(reminderTexts(ctx, 'agents_md_context')).toHaveLength(1);

    await compactForReminderTest(ctx, model());
    expect(reminderTexts(ctx, 'agents_md_context')).toHaveLength(0);

    await runReminderTurn(ctx, model());
    const texts = reminderTexts(ctx, 'agents_md_context');
    expect(texts).toHaveLength(1);
    expect(texts[0]).toContain('durable rules');

    await runReminderTurn(ctx, model());
    expect(reminderTexts(ctx, 'agents_md_context')).toHaveLength(1);
  });

  it('converges after undo and keeps at most one live copy state on subsequent turns', async () => {
    const filePath = join(workDir, 'AGENTS.md');
    await writeFile(filePath, 'rules v1', 'utf-8');
    ctx = await openTestAgent({ enableSpContextReminders: true }, { model: model(), cwd: workDir }, hostEnvironmentServices(homeDir));
    await bindMain();

    await runReminderTurn(ctx, model(), 'turn 1');
    await writeFile(filePath, 'rules v2', 'utf-8');
    await runReminderTurn(ctx, model(), 'turn 2');
    expect(reminderTexts(ctx, 'agents_md_context')).toHaveLength(2);

    model().expectCacheBreak('undo rewrites the history', { at: 'history' });
    await ctx.undoHistory(1);

    await runReminderTurn(ctx, model(), 'after undo');
    const afterUndo = reminderTexts(ctx, 'agents_md_context');
    expect(afterUndo.length).toBeGreaterThan(0);
    expect(afterUndo.at(-1)).toContain('rules v2');

    await runReminderTurn(ctx, model(), 'after undo unchanged');
    expect(reminderTexts(ctx, 'agents_md_context')).toHaveLength(afterUndo.length);
  });

  it('folds persisted hash on cold restore without repeating unchanged AGENTS.md, and re-injects when changed offline', async () => {
    const filePath = join(workDir, 'AGENTS.md');
    await writeFile(filePath, 'cold v1', 'utf-8');
    ctx = await openTestAgent({ enableSpContextReminders: true }, 
      { model: model(), cwd: workDir },
      hostEnvironmentServices(homeDir),
    );
    await bindMain();
    await runReminderTurn(ctx, model());
    expect(reminderTexts(ctx, 'agents_md_context')).toHaveLength(1);
    const firstRecords = await ctx.persistedWireRecords();
    await ctx.dispose();

    ctx = createTestAgent({ enableSpContextReminders: true }, 
      { model: model(), cwd: workDir, persistence: new InMemoryWireRecordPersistence(firstRecords) },
      hostEnvironmentServices(homeDir),
    );
    ctx.configure({ preserveProfile: true });
    await ctx.restorePersisted();
    await runReminderTurn(ctx, model(), 'resume unchanged');
    expect(reminderTexts(ctx, 'agents_md_context')).toHaveLength(1);
    const secondRecords = await ctx.persistedWireRecords();
    await ctx.dispose();

    await writeFile(filePath, 'cold v2 while closed', 'utf-8');
    ctx = createTestAgent({ enableSpContextReminders: true }, 
      { model: model(), cwd: workDir, persistence: new InMemoryWireRecordPersistence(secondRecords) },
      hostEnvironmentServices(homeDir),
    );
    ctx.configure({ preserveProfile: true });
    await ctx.restorePersisted();
    await runReminderTurn(ctx, model(), 'resume changed');
    const texts = reminderTexts(ctx, 'agents_md_context');
    expect(texts).toHaveLength(2);
    expect(texts[1]).toContain('cold v2 while closed');
  });

  it('does not inject AGENTS.md context reminder for subagents', async () => {
    await writeFile(join(workDir, 'AGENTS.md'), 'subagent should not get full context reminder', 'utf-8');
    ctx = await openTestAgent({ enableSpContextReminders: true }, { model: model(), cwd: workDir }, hostEnvironmentServices(homeDir));
    await bindMain();

    const childLoop = await runSubagentReminderTurn(ctx, model());
    expect(
      childLoop.history().filter(
        (message) =>
          message.origin?.kind === 'injection' && message.origin.variant === 'agents_md_context',
      ),
    ).toHaveLength(0);
  });
});
