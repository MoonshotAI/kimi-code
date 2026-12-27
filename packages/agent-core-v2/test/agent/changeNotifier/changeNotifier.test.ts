import type { PromptOrigin } from '#/agent/contextMemory/types';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'pathe';

import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { Draft } from 'immer';

import { createHash } from 'node:crypto';
import { Emitter } from '#/_base/event';
import { DEFAULT_AGENT_PROFILE_NAME } from '#/app/agentProfileCatalog/agentProfileCatalog';
import {
  ChangeNotifierSnapshotEvent,
  changeNotifierSnapshotKey,
  type ChangeNotifierSnapshotState,
} from '#/agent/changeNotifier/changeNotifierOps';
import { IAgentChangeNotifierService } from '#/agent/changeNotifier/changeNotifier';
import { ContextApplyCompaction, ContextClear } from '#/agent/contextMemory/contextEvents';
import type { FoldContext } from '#/state/state';
import { IAgentStateService } from '#/agent/state/agentState';
import { IAgentLoopService } from '#/agent/loop/loop';
import { ISessionProjectInfo } from '#/session/projectInfo/projectInfo';
import { ISessionSkillCatalog } from '#/features/skill/session/skillCatalog';
import type { SkillCatalog } from '#/features/skill/catalog/types';
import {
  hostEnvironmentServices,
  openTestAgent,
  sessionService,
  useTestkitModel,
  type TestAgentContext,
} from '../../harness';
import { runReminderTurn } from '../../harness/stateReminders';

function sha256(text: string): string {
  return createHash('sha256').update(text).digest('hex');
}

const contextFold: FoldContext = {
  silent: false,
  checkpoint() {},
  clearCheckpoints() {},
  undoToCheckpoint() {},
  emit() {},
};

describe('AgentChangeNotifierService (retired injections, belief sync, and wire compatibility)', () => {
  const model = useTestkitModel();
  let ctx: TestAgentContext | undefined;
  let homeDir: string;
  let workDir: string;

  beforeEach(async () => {
    homeDir = await mkdtemp(join(tmpdir(), 'kimi-cn-home-'));
    workDir = await mkdtemp(join(tmpdir(), 'kimi-cn-work-'));
  });

  afterEach(async () => {
    await ctx?.dispose();
    ctx = undefined;
    await rm(homeDir, { recursive: true, force: true });
    await rm(workDir, { recursive: true, force: true });
  });

  it('seeds and syncs agentsMdFiles beliefs without emitting AGENTS.md reminders, and replays them after cold restore', async () => {
    await writeFile(join(workDir, 'AGENTS.md'), 'project instructions', 'utf-8');
    ctx = await openTestAgent({ enableSpContextReminders: true }, { model: model(), cwd: workDir }, hostEnvironmentServices(homeDir));
    const loop = ctx.get(IAgentLoopService);
    await loop.bindProfile({ profile: DEFAULT_AGENT_PROFILE_NAME, model: 'mock-model' });

    const notifier = ctx.get(IAgentChangeNotifierService);
    const states = ctx.get(IAgentStateService);
    const path = join(workDir, 'AGENTS.md');
    const expectedHash = sha256('project instructions');

    expect(states.get(changeNotifierSnapshotKey).agentsMdFiles?.[path]).toBe(expectedHash);
    expect(reminderTextsByVariant(ctx, 'agents_md_change')).toHaveLength(0);

    await notifier.syncAgentsMdSnapshot({
      content: 'changed',
      warning: undefined,
      paths: [path],
      files: new Map([[path, 'synced content']]),
      personal: { content: '', paths: [] },
    });
    expect(states.get(changeNotifierSnapshotKey).agentsMdFiles?.[path]).toBe(
      sha256('synced content'),
    );
    expect(reminderTextsByVariant(ctx, 'agents_md_change')).toHaveLength(0);
    await ctx.expectResumeMatches();
  });

  it('honors mute during seedBeliefs while keeping syncAgentsMdSnapshot available and restores unmute on reload failure', async () => {
    ctx = await openTestAgent({ enableSpContextReminders: true }, { model: model(), cwd: workDir }, hostEnvironmentServices(homeDir));
    const notifier = ctx.get(IAgentChangeNotifierService);
    const states = ctx.get(IAgentStateService);
    const path = join(workDir, 'AGENTS.md');

    notifier.mute();
    await notifier.seedBeliefs({ agentsMd: `<!-- From: ${path} -->\nseeded`, agentsMdPaths: [path], skillsListing: '' });
    expect(states.get(changeNotifierSnapshotKey).agentsMdFiles?.[path]).toBeUndefined();

    await notifier.syncAgentsMdSnapshot({
      content: '',
      warning: undefined,
      paths: [path],
      files: new Map([[path, 'relocated']]),
      personal: { content: '', paths: [] },
    });
    expect(states.get(changeNotifierSnapshotKey).agentsMdFiles?.[path]).toBe(sha256('relocated'));

    const guard = notifier.prepareForReload();
    await guard.restoreAfterFailure();
    await notifier.seedBeliefs({ agentsMd: `<!-- From: ${path} -->\nunmuted`, agentsMdPaths: [path], skillsListing: '' });
    expect(states.get(changeNotifierSnapshotKey).agentsMdFiles?.[path]).toBe(sha256('unmuted'));
  });

  it('never injects retired changeNotifier variants even when workspace dirs, instructions, and skills change', async () => {
    await writeFile(join(workDir, 'AGENTS.md'), 'initial rules', 'utf-8');
    const projectEmitter = new Emitter<void>();
    const skillEmitter = new Emitter<string>();
    let additionalDirs: string[] = [];
    let listing = '- skillA: listing v1';

    ctx = await openTestAgent({ enableSpContextReminders: true }, 
      { model: model(), cwd: workDir },
      hostEnvironmentServices(homeDir),
      sessionService(ISessionProjectInfo, {
        _serviceBrand: undefined,
        ready: Promise.resolve(),
        get additionalDirs() {
          return additionalDirs;
        },
        primaryByWorkspace: {},
        onDidChange: projectEmitter.event,
      }),
      sessionService(ISessionSkillCatalog, {
        _serviceBrand: undefined,
        catalog: { getModelSkillListing: () => listing } as unknown as SkillCatalog,
        ready: Promise.resolve(),
        onDidChange: skillEmitter.event,
        load: async () => {},
        reload: async () => {},
        list: async () => [],
      }),
    );
    await ctx.get(IAgentLoopService).bindProfile({
      profile: DEFAULT_AGENT_PROFILE_NAME,
      model: 'mock-model',
    });

    await runReminderTurn(ctx, model(), 'turn 1');
    await writeFile(join(workDir, 'AGENTS.md'), 'updated rules', 'utf-8');
    additionalDirs = [join(workDir, 'extra')];
    listing = '- skillB: listing v2';
    projectEmitter.fire();
    skillEmitter.fire('test');
    await runReminderTurn(ctx, model(), 'turn 2');

    for (const retired of [
      'agents_md_change',
      'skills_change',
      'workspace_dirs_change',
      'restored_changes',
    ]) {
      expect(reminderTextsByVariant(ctx, retired)).toHaveLength(0);
    }
    const lastAgentsMdContext = reminderTextsByVariant(ctx, 'agents_md_context').at(-1) ?? '';
    expect(lastAgentsMdContext).not.toContain('updated rules');
    expect(lastAgentsMdContext).toContain(join(workDir, 'AGENTS.md'));
    const lastSkillsCatalog = reminderTextsByVariant(ctx, 'skills_catalog').at(-1) ?? '';
    expect(lastSkillsCatalog).toContain('listing v2');
    expect(lastSkillsCatalog).not.toContain('supersedes any earlier skill listing');
    projectEmitter.dispose();
    skillEmitter.dispose();
  });

  it('keeps legacy wire schema fields and variants parseable and foldable', () => {
    for (const variant of ['agents_md_change', 'subagents_change', 'workspace_dirs_change'] as const) {
      const parsed = ChangeNotifierSnapshotEvent.schema.parse({
        agentId: 'main',
        agentsMdHash: 'abc',
        skillsHash: null,
        subagentNames: null,
        pendingChange: { id: 'chg-1', variant, content: 'legacy change' },
      });
      expect(parsed.pendingChange?.variant).toBe(variant);
    }

    const minimal = ChangeNotifierSnapshotEvent.schema.parse({
      agentId: 'main',
      agentsMdHash: null,
      skillsHash: null,
      subagentNames: null,
    });
    expect(minimal.pendingChange).toBeUndefined();

    const key = changeNotifierSnapshotKey;
    const foldClear = key.replayable.folds.get(ContextClear)!;
    const seedState: ChangeNotifierSnapshotState = {
      agentsMdFiles: { '/a/AGENTS.md': 'hash' },
      workspacePrimaryByWorkspace: { ws1: '/a' },
      workspaceAdditionalDirs: ['/b'],
      subagentNames: ['coder'],
    };
    const afterClear = foldClear(
      seedState as Draft<ChangeNotifierSnapshotState>,
      new ContextClear({ agentId: 'main' }),
      contextFold,
    );
    expect(afterClear).toEqual({
      workspacePrimaryByWorkspace: { ws1: '/a' },
      workspaceAdditionalDirs: ['/b'],
    });

    const foldCompaction = key.replayable.folds.get(ContextApplyCompaction)!;
    const afterCompaction = foldCompaction(
      seedState as Draft<ChangeNotifierSnapshotState>,
      new ContextApplyCompaction({ agentId: 'main', summary: 's', compactedCount: 1 }),
      contextFold,
    );
    expect(afterCompaction).toEqual({
      workspacePrimaryByWorkspace: { ws1: '/a' },
      workspaceAdditionalDirs: ['/b'],
    });
  });
});

function reminderTextsByVariant(ctx: TestAgentContext, variant: string): string[] {
  return ctx
    .get(IAgentLoopService)
    .messages()
    .filter((m) => {
              const origin = m.attributes?.origin;
              return origin?.kind === 'injection' && (origin as Extract<PromptOrigin, { kind: 'injection' }>).variant === variant;
            })
    .map((m) => m.content.map((part) => (part.type === 'text' ? part.text : '')).join(''));
}
