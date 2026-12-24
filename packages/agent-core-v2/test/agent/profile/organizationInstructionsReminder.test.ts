import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'pathe';

import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { IAgentLoopService } from '#/agent/loop/loop';
import { DEFAULT_AGENT_PROFILE_NAME } from '#/app/agentProfileCatalog/agentProfileCatalog';
import { ORGANIZATION_INSTRUCTIONS_HINT } from '#/app/agentProfileCatalog/organizationInstructions';
import { ISessionSnapshotService } from '#/session/sessionSnapshot/sessionSnapshot';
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
  loopReminderTexts,
  reminderTexts,
  runReminderTurn,
  runSubagentReminderTurn,
} from '../../harness/stateReminders';

function snapshotOverride(org: { value: string | null }): TestAgentServiceOverride {
  return sessionService(ISessionSnapshotService, {
    _serviceBrand: undefined,
    ready: Promise.resolve(),
    get: async (key: string) => (key === 'organizationInstructions' ? org.value : undefined),
    initializeOnce: async (_key: string, initializer: () => Promise<unknown>) => initializer(),
  } as unknown as ISessionSnapshotService);
}

describe('organization_instructions reminder', () => {
  const model = useTestkitModel();
  let ctx: TestAgentContext | undefined;
  let homeDir: string;
  let workDir: string;
  let org: { value: string | null };

  beforeEach(async () => {
    homeDir = await mkdtemp(join(tmpdir(), 'kimi-org-rem-home-'));
    workDir = await mkdtemp(join(tmpdir(), 'kimi-org-rem-work-'));
    org = { value: 'ORGANIZATION v1' };
  });

  afterEach(async () => {
    await ctx?.dispose();
    ctx = undefined;
    await rm(homeDir, { recursive: true, force: true });
    await rm(workDir, { recursive: true, force: true });
  });

  async function openAgent(): Promise<IAgentLoopService> {
    ctx = await openTestAgent({ enableSpContextReminders: true }, 
      { model: model(), cwd: workDir },
      hostEnvironmentServices(homeDir),
      snapshotOverride(org),
    );
    const loop = ctx.get(IAgentLoopService);
    await loop.bindProfile({ profile: DEFAULT_AGENT_PROFILE_NAME, model: 'mock-model' });
    return loop;
  }

  it('injects organization instructions on first step for main and subagents and keeps them out of SP', async () => {
    const loop = await openAgent();
    const childLoop = await runSubagentReminderTurn(ctx!, model());
    await runReminderTurn(ctx!, model());

    expect(reminderTexts(ctx!, 'organization_instructions')).toHaveLength(1);
    const text = reminderTexts(ctx!, 'organization_instructions')[0]!;
    expect(text).toContain('# Organization Instructions');
    expect(text).toContain(ORGANIZATION_INSTRUCTIONS_HINT);
    expect(text).toContain('<organizationInstructions>\nORGANIZATION v1\n</organizationInstructions>');

    expect(loop.getSystemPrompt()).not.toContain(ORGANIZATION_INSTRUCTIONS_HINT);
    expect(loop.getSystemPrompt()).not.toContain('ORGANIZATION v1');
    expect(childLoop.getSystemPrompt()).not.toContain(ORGANIZATION_INSTRUCTIONS_HINT);

    const childTexts = loopReminderTexts(childLoop, 'organization_instructions');
    expect(childTexts).toHaveLength(1);
    expect(childTexts[0]).toContain('ORGANIZATION v1');
  });

  it('escapes XML characters in organization content and emits updated content on change', async () => {
    await openAgent();
    await runReminderTurn(ctx!, model());
    expect(reminderTexts(ctx!, 'organization_instructions')).toHaveLength(1);

    org.value = 'A & B < C > D';
    await runReminderTurn(ctx!, model());
    const texts = reminderTexts(ctx!, 'organization_instructions');
    expect(texts).toHaveLength(2);
    expect(texts[1]).toContain('A &amp; B &lt; C &gt; D');
  });

  it('emits nothing when organization instructions are empty and stays silent on repeat', async () => {
    org.value = null;
    await openAgent();
    await runReminderTurn(ctx!, model());
    await runReminderTurn(ctx!, model());
    expect(reminderTexts(ctx!, 'organization_instructions')).toHaveLength(0);
  });

  it('re-injects full organization instructions after compaction', async () => {
    await openAgent();
    await runReminderTurn(ctx!, model());
    await compactForReminderTest(ctx!, model());
    expect(reminderTexts(ctx!, 'organization_instructions')).toHaveLength(0);

    await runReminderTurn(ctx!, model());
    const texts = reminderTexts(ctx!, 'organization_instructions');
    expect(texts).toHaveLength(1);
    expect(texts[0]).toContain('ORGANIZATION v1');
  });

  it('converges after undo', async () => {
    await openAgent();
    await runReminderTurn(ctx!, model(), 'turn 1');
    org.value = 'ORGANIZATION v2';
    await runReminderTurn(ctx!, model(), 'turn 2');
    expect(reminderTexts(ctx!, 'organization_instructions')).toHaveLength(2);

    model().expectCacheBreak('undo rewrites the history', { at: 'history' });
    await ctx!.undoHistory(1);

    await runReminderTurn(ctx!, model(), 'after undo');
    const texts = reminderTexts(ctx!, 'organization_instructions');
    expect(texts.at(-1)).toContain('ORGANIZATION v2');

    await runReminderTurn(ctx!, model(), 'after undo unchanged');
    expect(reminderTexts(ctx!, 'organization_instructions')).toHaveLength(texts.length);
  });

  it('is correct on cold restore for unchanged and changed values', async () => {
    await openAgent();
    await runReminderTurn(ctx!, model());
    const firstRecords = await ctx!.persistedWireRecords();
    await ctx!.dispose();

    ctx = createTestAgent({ enableSpContextReminders: true }, 
      { model: model(), cwd: workDir, persistence: new InMemoryWireRecordPersistence(firstRecords) },
      hostEnvironmentServices(homeDir),
      snapshotOverride(org),
    );
    ctx.configure({ preserveProfile: true });
    await ctx.restorePersisted();
    await runReminderTurn(ctx, model(), 'unchanged resume');
    expect(reminderTexts(ctx, 'organization_instructions')).toHaveLength(1);
    const secondRecords = await ctx.persistedWireRecords();
    await ctx.dispose();

    org.value = 'ORGANIZATION v3';
    ctx = createTestAgent({ enableSpContextReminders: true }, 
      { model: model(), cwd: workDir, persistence: new InMemoryWireRecordPersistence(secondRecords) },
      hostEnvironmentServices(homeDir),
      snapshotOverride(org),
    );
    ctx.configure({ preserveProfile: true });
    await ctx.restorePersisted();
    await runReminderTurn(ctx, model(), 'changed resume');
    const texts = reminderTexts(ctx, 'organization_instructions');
    expect(texts).toHaveLength(2);
    expect(texts[1]).toContain('ORGANIZATION v3');
  });
});
