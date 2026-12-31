import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { resolve } from 'node:path';
import { join } from 'pathe';

import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { Emitter, Event } from '#/_base/event';
import { DEFAULT_AGENT_PROFILE_NAME } from '#/features/agentProfile/catalog/agentProfileCatalog';
import { IAgentLoopService } from '#/agent/loop/loop';
import { ISessionProjectInfo } from '#/session/projectInfo/projectInfo';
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

function projectInfoOverride(dirs: string[], onDidChange?: Event<void>): TestAgentServiceOverride {
  return sessionService(ISessionProjectInfo, {
    _serviceBrand: undefined,
    ready: Promise.resolve(),
    get additionalDirs() {
      return dirs;
    },
    primaryByWorkspace: {},
    onDidChange: onDidChange ?? (Event.None as Event<void>),
  });
}

describe('workspace_dirs reminder', () => {
  const model = useTestkitModel();
  let ctx: TestAgentContext | undefined;
  let homeDir: string;
  let workDir: string;
  let firstDir: string;
  let secondDir: string;

  beforeEach(async () => {
    homeDir = await mkdtemp(join(tmpdir(), 'kimi-ws-dirs-home-'));
    workDir = await mkdtemp(join(tmpdir(), 'kimi-ws-dirs-work-'));
    firstDir = await mkdtemp(join(tmpdir(), 'kimi-ws-dirs-first-'));
    secondDir = await mkdtemp(join(tmpdir(), 'kimi-ws-dirs-second-'));
  });

  afterEach(async () => {
    await ctx?.dispose();
    ctx = undefined;
    for (const dir of [homeDir, workDir, firstDir, secondDir]) {
      await rm(dir, { recursive: true, force: true });
    }
  });

  async function bindMain(): Promise<IAgentLoopService> {
    const loop = ctx!.get(IAgentLoopService);
    await loop.bindProfile({ profile: DEFAULT_AGENT_PROFILE_NAME, model: 'mock-model' });
    return loop;
  }

  it('stays silent while environment_snapshot seeds the baseline, then reports added and removed dirs once each', async () => {
    const change = new Emitter<void>();
    const dirs: string[] = [];
    ctx = await openTestAgent(
      { enableSpContextReminders: true },
      { model: model(), cwd: workDir },
      hostEnvironmentServices(homeDir),
      projectInfoOverride(dirs, change.event),
    );
    await bindMain();

    await runReminderTurn(ctx, model(), 'turn 1');
    expect(reminderTexts(ctx, 'environment_snapshot')).toHaveLength(1);
    expect(reminderTexts(ctx, 'workspace_dirs')).toHaveLength(0);

    dirs.push(firstDir);
    change.fire();
    await runReminderTurn(ctx, model(), 'turn 2');
    const afterAdd = reminderTexts(ctx, 'workspace_dirs');
    expect(afterAdd).toHaveLength(1);
    expect(afterAdd[0]).toContain(`Added directories: ${firstDir}.`);
    expect(afterAdd[0]).toContain(`Effective directories: ${workDir}, ${firstDir}.`);
    expect(reminderTexts(ctx, 'environment_snapshot')).toHaveLength(1);

    await runReminderTurn(ctx, model(), 'turn 3 unchanged');
    expect(reminderTexts(ctx, 'workspace_dirs')).toHaveLength(1);

    dirs.splice(0, 1, secondDir);
    change.fire();
    await runReminderTurn(ctx, model(), 'turn 4 replaced');
    const afterReplace = reminderTexts(ctx, 'workspace_dirs');
    expect(afterReplace).toHaveLength(2);
    expect(afterReplace[1]).toContain(`Added directories: ${secondDir}.`);
    expect(afterReplace[1]).toContain(`Removed directories: ${firstDir}.`);
    expect(reminderTexts(ctx, 'workspace_dirs_change')).toHaveLength(0);
    change.dispose();
  });

  it('re-baselines from the post-compaction environment_snapshot without emitting a spurious delta', async () => {
    const change = new Emitter<void>();
    const dirs: string[] = [];
    ctx = await openTestAgent(
      { enableSpContextReminders: true },
      { model: model(), cwd: workDir },
      hostEnvironmentServices(homeDir),
      projectInfoOverride(dirs, change.event),
    );
    await bindMain();

    await runReminderTurn(ctx, model(), 'turn 1');
    dirs.push(firstDir);
    change.fire();
    await runReminderTurn(ctx, model(), 'turn 2');
    expect(reminderTexts(ctx, 'workspace_dirs')).toHaveLength(1);

    await compactForReminderTest(ctx, model());
    await runReminderTurn(ctx, model(), 'after compaction');
    expect(reminderTexts(ctx, 'environment_snapshot').at(-1)).toContain(resolve(firstDir));
    expect(reminderTexts(ctx, 'workspace_dirs')).toHaveLength(0);

    dirs.push(secondDir);
    change.fire();
    await runReminderTurn(ctx, model(), 'after compaction changed');
    const texts = reminderTexts(ctx, 'workspace_dirs');
    expect(texts).toHaveLength(1);
    expect(texts[0]).toContain(`Added directories: ${secondDir}.`);
    expect(texts[0]).not.toContain(`Added directories: ${firstDir}`);
    expect(texts[0]).toContain(`Effective directories: ${workDir}, ${firstDir}, ${secondDir}.`);
    change.dispose();
  });

  it('reports directories added while the session was closed and stays quiet when unchanged', async () => {
    const dirs: string[] = [];
    ctx = await openTestAgent(
      { enableSpContextReminders: true },
      { model: model(), cwd: workDir },
      hostEnvironmentServices(homeDir),
      projectInfoOverride(dirs),
    );
    await bindMain();
    await runReminderTurn(ctx, model(), 'seed turn');
    const firstRecords = await ctx.persistedWireRecords();
    await ctx.dispose();

    ctx = createTestAgent(
      { enableSpContextReminders: true },
      { model: model(), cwd: workDir, persistence: new InMemoryWireRecordPersistence(firstRecords) },
      hostEnvironmentServices(homeDir),
      projectInfoOverride(dirs),
    );
    ctx.configure({ preserveProfile: true });
    await ctx.restorePersisted();
    await runReminderTurn(ctx, model(), 'resume unchanged');
    expect(reminderTexts(ctx, 'workspace_dirs')).toHaveLength(0);
    const secondRecords = await ctx.persistedWireRecords();
    await ctx.dispose();

    dirs.push(firstDir);
    ctx = createTestAgent(
      { enableSpContextReminders: true },
      { model: model(), cwd: workDir, persistence: new InMemoryWireRecordPersistence(secondRecords) },
      hostEnvironmentServices(homeDir),
      projectInfoOverride(dirs),
    );
    ctx.configure({ preserveProfile: true });
    await ctx.restorePersisted();
    await runReminderTurn(ctx, model(), 'resume changed');
    const texts = reminderTexts(ctx, 'workspace_dirs');
    expect(texts).toHaveLength(1);
    expect(texts[0]).toContain(`Added directories: ${firstDir}.`);
  });

  it('seeds each subagent baseline from its own snapshot and reports directory deltas against that baseline', async () => {
    const change = new Emitter<void>();
    const dirs: string[] = [];
    ctx = await openTestAgent(
      { enableSpContextReminders: true },
      { model: model(), cwd: workDir },
      hostEnvironmentServices(homeDir),
      projectInfoOverride(dirs, change.event),
    );
    await bindMain();
    await runReminderTurn(ctx, model(), 'main turn 1');
    expect(reminderTexts(ctx, 'environment_snapshot')).toHaveLength(1);
    expect(reminderTexts(ctx, 'workspace_dirs')).toHaveLength(0);

    dirs.push(firstDir);
    change.fire();
    const childLoop = await runSubagentReminderTurn(ctx, model(), 'agent-child');
    expect(loopReminderTexts(childLoop, 'environment_snapshot')).toHaveLength(1);
    expect(loopReminderTexts(childLoop, 'environment_snapshot')[0]).toContain(resolve(firstDir));
    expect(loopReminderTexts(childLoop, 'workspace_dirs')).toHaveLength(0);

    dirs.push(secondDir);
    change.fire();
    await runSubagentReminderTurn(ctx, model(), 'agent-child');
    const childDeltas = loopReminderTexts(childLoop, 'workspace_dirs');
    expect(childDeltas).toHaveLength(1);
    expect(childDeltas[0]).toContain(`Added directories: ${secondDir}.`);
    expect(childDeltas[0]).not.toContain(`Added directories: ${firstDir}`);
    expect(childDeltas[0]).toContain(`Effective directories: ${workDir}, ${firstDir}, ${secondDir}.`);
    expect(loopReminderTexts(childLoop, 'environment_snapshot')).toHaveLength(1);

    await runReminderTurn(ctx, model(), 'main turn 2');
    const mainDeltas = reminderTexts(ctx, 'workspace_dirs');
    expect(mainDeltas).toHaveLength(1);
    expect(mainDeltas[0]).toContain(`Added directories: ${firstDir}, ${secondDir}.`);
    change.dispose();
  });
});
