import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'pathe';

import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { Emitter, Event } from '#/_base/event';
import { IHostEnvironment } from '#/os/interface/hostEnvironment';
import { IAgentEnvironmentSnapshotReminderService } from '#/agent/environmentBinding/environmentSnapshotReminder';
import { IAgentLoopService } from '#/agent/loop/loop';
import { appService, createTestAgent, hostEnvironmentServices, InMemoryWireRecordPersistence, openTestAgent, sessionService, useTestkitModel, type TestAgentContext, type TestAgentServiceOverride } from '../../harness';
import {
  compactForReminderTest,
  reminderTexts,
  runReminderTurn,
  runSubagentReminderTurn,
} from '../../harness/stateReminders';
import { DEFAULT_AGENT_PROFILE_NAME } from '#/app/agentProfileCatalog/agentProfileCatalog';
import { ISessionProjectInfo } from '#/session/projectInfo/projectInfo';

function projectInfoOverride(additionalDirs: string[] = [], onDidChange?: Event<void>): TestAgentServiceOverride {
  return sessionService(ISessionProjectInfo, {
    _serviceBrand: undefined,
    ready: Promise.resolve(),
    get additionalDirs() {
      return additionalDirs;
    },
    primaryByWorkspace: {},
    onDidChange: onDidChange ?? (Event.None as Event<void>),
  });
}

describe('environment_snapshot reminder', () => {
  const model = useTestkitModel();
  let ctx: TestAgentContext | undefined;
  let homeDir: string;
  let workDir: string;
  let extraDir: string;

  beforeEach(async () => {
    homeDir = await mkdtemp(join(tmpdir(), 'kimi-env-snap-home-'));
    workDir = await mkdtemp(join(tmpdir(), 'kimi-env-snap-work-'));
    extraDir = await mkdtemp(join(tmpdir(), 'kimi-env-snap-extra-'));
  });

  afterEach(async () => {
    await ctx?.dispose();
    ctx = undefined;
    await rm(homeDir, { recursive: true, force: true });
    await rm(workDir, { recursive: true, force: true });
    await rm(extraDir, { recursive: true, force: true });
  });

  async function bindMain(): Promise<IAgentLoopService> {
    const loop = ctx!.get(IAgentLoopService);
    await loop.bindProfile({ profile: DEFAULT_AGENT_PROFILE_NAME, model: 'mock-model' });
    return loop;
  }

  it('injects environment, two-level listing, and additional dirs once on first step while keeping SP static', async () => {
    await mkdir(join(workDir, '.git', 'objects'), { recursive: true });
    await mkdir(join(workDir, 'node_modules', '.bin'), { recursive: true });
    await mkdir(join(workDir, 'src'), { recursive: true });
    await writeFile(join(workDir, 'src', 'index.ts'), 'export {};\n', 'utf-8');
    await writeFile(join(workDir, 'src', '.DS_Store'), '', 'utf-8');
    await writeFile(join(workDir, 'package.json'), '{"name":"demo"}\n', 'utf-8');
    await writeFile(join(extraDir, 'extra.txt'), 'extra', 'utf-8');

    const projectInfo = sessionService(ISessionProjectInfo, {
      _serviceBrand: undefined,
      ready: Promise.resolve(),
      additionalDirs: [extraDir],
      primaryByWorkspace: {},
      onDidChange: Event.None as Event<void>,
    });
    ctx = await openTestAgent({ enableSpContextReminders: true }, 
      { model: model(), cwd: workDir },
      hostEnvironmentServices(homeDir),
      projectInfo,
    );
    const loop = await bindMain();

    await runReminderTurn(ctx, model(), 'first');
    const texts = reminderTexts(ctx, 'environment_snapshot');
    expect(texts).toHaveLength(1);
    expect(texts[0]).toContain('<system-reminder>');
    expect(texts[0]).toContain('You are running on **Linux**; the Bash tool executes commands using **bash (`/bin/bash`)**.');
    expect(texts[0]).toContain(`The current working directory is \`${workDir}\`.`);
    expect(texts[0]).toContain('src/');
    expect(texts[0]).toContain('index.ts');
    expect(texts[0]).not.toContain('objects/');
    expect(texts[0]).not.toContain('.bin/');
    expect(texts[0]).not.toContain('.DS_Store');
    expect(texts[0]).toContain('## Additional Directories');
    expect(texts[0]).toContain(`### ${extraDir}`);
    expect(texts[0]).toContain('extra.txt');

    const sp = loop.getSystemPrompt();
    expect(sp).not.toContain('# Environment');
    expect(sp).not.toContain(workDir);
    expect(sp).not.toContain('src/');
    expect(sp).not.toContain('## Additional Directories');
    expect(sp).toContain('secret files such as `.env`');
    expect(sp).toContain('The current date is disclosed through reminders');

    await runReminderTurn(ctx, model(), 'second');
    expect(reminderTexts(ctx, 'environment_snapshot')).toHaveLength(1);
    expect(ctx.get(IAgentEnvironmentSnapshotReminderService)).toBeDefined();
  });

  it('includes Windows notes on Windows hosts', async () => {
    ctx = await openTestAgent({ enableSpContextReminders: true }, 
      { model: model(), cwd: workDir },
      appService(IHostEnvironment, {
        _serviceBrand: undefined,
        osKind: 'Windows',
        osArch: 'x64',
        osVersion: 'test',
        shellName: 'bash',
        shellPath: 'C:/Git/bin/bash.exe',
        pathClass: 'posix',
        homeDir,
        ready: Promise.resolve(),
      }),
      projectInfoOverride(),
    );
    await bindMain();

    await runReminderTurn(ctx, model());
    const texts = reminderTexts(ctx, 'environment_snapshot');
    expect(texts).toHaveLength(1);
    expect(texts[0]).toContain('IMPORTANT: You are on Windows');
    expect(texts[0]).toContain('bash (`C:/Git/bin/bash.exe`)');
  });

  it('updates when additional dirs or directory listing change and never emits workspace_dirs_change', async () => {
    const change = new Emitter<void>();
    const dirs: string[] = [];
    ctx = await openTestAgent({ enableSpContextReminders: true }, 
      { model: model(), cwd: workDir },
      hostEnvironmentServices(homeDir),
      sessionService(ISessionProjectInfo, {
        _serviceBrand: undefined,
        ready: Promise.resolve(),
        get additionalDirs() {
          return dirs;
        },
        primaryByWorkspace: {},
        onDidChange: change.event,
      }),
    );
    await bindMain();

    await runReminderTurn(ctx, model());
    expect(reminderTexts(ctx, 'environment_snapshot')).toHaveLength(1);
    expect(reminderTexts(ctx, 'environment_snapshot')[0]).not.toContain('Additional Directories');

    await writeFile(join(extraDir, 'new-extra.txt'), 'x', 'utf-8');
    dirs.push(extraDir);
    change.fire();
    await runReminderTurn(ctx, model());

    let texts = reminderTexts(ctx, 'environment_snapshot');
    expect(texts).toHaveLength(2);
    expect(texts[1]).toContain(`### ${extraDir}`);

    const secondDir = await mkdtemp(join(tmpdir(), 'kimi-env-snap-extra2-'));
    try {
      await writeFile(join(secondDir, 'second-extra.txt'), 'x', 'utf-8');
      dirs.push(secondDir);
      change.fire();
      await runReminderTurn(ctx, model());
      texts = reminderTexts(ctx, 'environment_snapshot');
      expect(texts).toHaveLength(3);
      expect(texts[2]).toContain(`### ${secondDir}`);
      expect(texts[2]).toContain('second-extra.txt');
      expect(reminderTexts(ctx, 'workspace_dirs_change')).toHaveLength(0);
    } finally {
      await rm(secondDir, { recursive: true, force: true });
    }
  });

  it('re-injects full snapshot after compaction drops it', async () => {
    await writeFile(join(workDir, 'a.txt'), 'a', 'utf-8');
    ctx = await openTestAgent({ enableSpContextReminders: true }, { model: model(), cwd: workDir }, hostEnvironmentServices(homeDir));
    await bindMain();

    await runReminderTurn(ctx, model());
    expect(reminderTexts(ctx, 'environment_snapshot')).toHaveLength(1);

    await compactForReminderTest(ctx, model());
    expect(reminderTexts(ctx, 'environment_snapshot')).toHaveLength(0);

    await runReminderTurn(ctx, model());
    const texts = reminderTexts(ctx, 'environment_snapshot');
    expect(texts).toHaveLength(1);
    expect(texts[0]).toContain('a.txt');

    await runReminderTurn(ctx, model());
    expect(reminderTexts(ctx, 'environment_snapshot')).toHaveLength(1);
  });

  it('converges after undo to the fold of visible history and current snapshot', async () => {
    ctx = await openTestAgent({ enableSpContextReminders: true }, { model: model(), cwd: workDir }, hostEnvironmentServices(homeDir));
    await bindMain();

    await runReminderTurn(ctx, model(), 'turn 1');
    await writeFile(join(workDir, 'added-after-undo-check.txt'), 'x', 'utf-8');
    await runReminderTurn(ctx, model(), 'turn 2');
    expect(reminderTexts(ctx, 'environment_snapshot')).toHaveLength(2);

    model().expectCacheBreak('undo rewrites the history', { at: 'history' });
    await ctx.undoHistory(1);

    await runReminderTurn(ctx, model(), 'turn after undo');
    const texts = reminderTexts(ctx, 'environment_snapshot');
    expect(texts.length).toBeGreaterThan(0);
    expect(texts.at(-1)).toContain('added-after-undo-check.txt');

    await runReminderTurn(ctx, model(), 'next unchanged turn');
    expect(reminderTexts(ctx, 'environment_snapshot')).toHaveLength(texts.length);
  });

  it('folds persisted disclosures on cold restore without duplicating unchanged snapshot, and catches changes made while closed', async () => {
    ctx = await openTestAgent({ enableSpContextReminders: true }, 
      { model: model(), cwd: workDir },
      hostEnvironmentServices(homeDir),
    );
    await bindMain();
    await runReminderTurn(ctx, model(), 'seed turn');
    expect(reminderTexts(ctx, 'environment_snapshot')).toHaveLength(1);
    const firstRecords = await ctx.persistedWireRecords();
    await ctx.dispose();

    ctx = createTestAgent({ enableSpContextReminders: true }, 
      { model: model(), cwd: workDir, persistence: new InMemoryWireRecordPersistence(firstRecords) },
      hostEnvironmentServices(homeDir),
    );
    ctx.configure({ preserveProfile: true });
    await ctx.restorePersisted();
    await runReminderTurn(ctx, model(), 'resume unchanged');
    expect(reminderTexts(ctx, 'environment_snapshot')).toHaveLength(1);
    const secondRecords = await ctx.persistedWireRecords();
    await ctx.dispose();

    await writeFile(join(workDir, 'offline-change.txt'), 'x', 'utf-8');
    ctx = createTestAgent({ enableSpContextReminders: true }, 
      { model: model(), cwd: workDir, persistence: new InMemoryWireRecordPersistence(secondRecords) },
      hostEnvironmentServices(homeDir),
    );
    ctx.configure({ preserveProfile: true });
    await ctx.restorePersisted();
    await runReminderTurn(ctx, model(), 'resume changed');
    const texts = reminderTexts(ctx, 'environment_snapshot');
    expect(texts).toHaveLength(2);
    expect(texts[1]).toContain('offline-change.txt');
  });

  it('does not inject environment snapshot for subagents', async () => {
    ctx = await openTestAgent({ enableSpContextReminders: true }, { model: model(), cwd: workDir }, hostEnvironmentServices(homeDir));
    await bindMain();
    await runReminderTurn(ctx, model(), 'main turn');
    expect(reminderTexts(ctx, 'environment_snapshot')).toHaveLength(1);

    const childLoop = await runSubagentReminderTurn(ctx, model());
    expect(
      childLoop.history().filter(
        (message) =>
          message.origin?.kind === 'injection' && message.origin.variant === 'environment_snapshot',
      ),
    ).toHaveLength(0);
  });
});
