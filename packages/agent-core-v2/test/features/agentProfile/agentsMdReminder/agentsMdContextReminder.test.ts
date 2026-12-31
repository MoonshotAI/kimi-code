import type { PromptOrigin } from '#/agent/contextMemory/types';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'pathe';

import { afterEach, beforeEach, describe, expect, it, onTestFinished, vi } from 'vitest';

import { HostFileSystem } from '#/os/backends/node-local/hostFsService';
import { Emitter } from '#/_base/event';
import { DEFAULT_AGENT_PROFILE_NAME } from '#/features/agentProfile/catalog/agentProfileCatalog';
import { IAgentLoopService } from '#/agent/loop/loop';
import { registerAgentsMdContextReminder } from '#/features/agentProfile/agentsMdReminder/agentsMdContextReminder';
import type { StateReminderCompute } from '#/features/reminder/types';
import { ISessionInstructionsProvider } from '#/session/sessionInstructions/instructionsProvider';
import { createTestAgent, hostEnvironmentServices, InMemoryWireRecordPersistence, openTestAgent, sessionService, useTestkitModel, type TestAgentContext, type TestAgentServiceOverride } from '../../../harness';
import {
  compactForReminderTest,
  reminderTexts,
  runReminderTurn,
  runSubagentReminderTurn,
} from '../../../harness/stateReminders';
import { createReminderStub } from '../../reminder/stubs';

describe('agents_md_context reminder', () => {
  const model = useTestkitModel();
  let ctx: TestAgentContext | undefined;
  let homeDir: string;
  let workDir: string;
  let instructionsEmitter: Emitter<unknown>;

  beforeEach(async () => {
    homeDir = await mkdtemp(join(tmpdir(), 'kimi-agents-md-home-'));
    workDir = await mkdtemp(join(tmpdir(), 'kimi-agents-md-work-'));
    instructionsEmitter = new Emitter();
  });

  afterEach(async () => {
    await ctx?.dispose();
    ctx = undefined;
    instructionsEmitter.dispose();
    await rm(homeDir, { recursive: true, force: true });
    await rm(workDir, { recursive: true, force: true });
  });

  function instructionsOverride(): TestAgentServiceOverride {
    return sessionService(ISessionInstructionsProvider, {
      _serviceBrand: undefined,
      ready: Promise.resolve(),
      get agentsMd() {
        return '';
      },
      get agentsMdWarning() {
        return undefined;
      },
      get agentsMdPaths() {
        return [];
      },
      onDidChange: instructionsEmitter.event as ISessionInstructionsProvider['onDidChange'],
    });
  }

  async function bindMain(): Promise<IAgentLoopService> {
    const loop = ctx!.get(IAgentLoopService);
    await loop.bindProfile({ profile: DEFAULT_AGENT_PROFILE_NAME, model: 'mock-model' });
    return loop;
  }

  it('injects full AGENTS.md wrapped in project-information prose on first step and stays quiet while unchanged', async () => {
    const filePath = join(workDir, 'AGENTS.md');
    await writeFile(filePath, 'v1 project rules', 'utf-8');
    ctx = await openTestAgent({ enableSpContextReminders: true }, { model: model(), cwd: workDir }, hostEnvironmentServices(homeDir), instructionsOverride());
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
    ctx = await openTestAgent({ enableSpContextReminders: true }, { model: model(), cwd: workDir }, hostEnvironmentServices(homeDir), instructionsOverride());
    await bindMain();

    await runReminderTurn(ctx, model());
    await runReminderTurn(ctx, model());
    expect(reminderTexts(ctx, 'agents_md_context')).toHaveLength(0);
  });

  it('emits only path updates on subsequent changes and never emits agents_md_change', async () => {
    const filePath = join(workDir, 'AGENTS.md');
    await writeFile(filePath, 'version one', 'utf-8');
    ctx = await openTestAgent({ enableSpContextReminders: true }, { model: model(), cwd: workDir }, hostEnvironmentServices(homeDir), instructionsOverride());
    await bindMain();

    await runReminderTurn(ctx, model());
    await writeFile(filePath, 'version two', 'utf-8');
    instructionsEmitter.fire([{ path: filePath, action: 'modified' }]);
    await runReminderTurn(ctx, model());

    const texts = reminderTexts(ctx, 'agents_md_context');
    expect(texts).toHaveLength(2);
    expect(texts[0]).toContain('version one');
    expect(texts[1]).not.toContain('version two');
    expect(texts[1]).toContain(filePath);
    expect(texts[1]).toContain('Read them');
    expect(reminderTexts(ctx, 'agents_md_change')).toHaveLength(0);

    await writeFile(filePath, 'version three', 'utf-8');
    instructionsEmitter.fire([{ path: filePath, action: 'modified' }]);
    await runReminderTurn(ctx, model());
    const afterThird = reminderTexts(ctx, 'agents_md_context');
    expect(afterThird).toHaveLength(3);
    expect(afterThird[2]).not.toContain('version three');
    expect(afterThird[2]).toContain(filePath);

    await runReminderTurn(ctx, model());
    expect(reminderTexts(ctx, 'agents_md_context')).toHaveLength(3);
  });

  it('announces a change that arrives while the previous one is being read', async () => {
    const filePath = join(workDir, 'AGENTS.md');
    const change = async (text: string): Promise<void> => {
      await writeFile(filePath, text, 'utf-8');
      instructionsEmitter.fire([{ path: filePath, action: 'modified' }]);
    };
    await writeFile(filePath, 'version one', 'utf-8');
    ctx = await openTestAgent({ enableSpContextReminders: true }, { model: model(), cwd: workDir }, hostEnvironmentServices(homeDir), instructionsOverride());
    await bindMain();
    await runReminderTurn(ctx, model());
    await change('version two');

    const readText = HostFileSystem.prototype.readText;
    let changedDuringRead = false;
    const spy = vi.spyOn(HostFileSystem.prototype, 'readText').mockImplementation(async function (this: HostFileSystem, ...args) {
      const text = await readText.apply(this, args);
      if (!changedDuringRead && text === 'version two') {
        changedDuringRead = true;
        await change('version three');
      }
      return text;
    });
    onTestFinished(() => { spy.mockRestore(); });

    await runReminderTurn(ctx, model());
    expect(changedDuringRead).toBe(true);
    expect(reminderTexts(ctx, 'agents_md_context')).toHaveLength(2);
    await runReminderTurn(ctx, model());
    expect(reminderTexts(ctx, 'agents_md_context')).toHaveLength(3);
    await runReminderTurn(ctx, model());
    expect(reminderTexts(ctx, 'agents_md_context')).toHaveLength(3);
  });

  function changedReminder() {
    const fs = new HostFileSystem();
    const host = { homeDir } as Parameters<typeof registerAgentsMdContextReminder>[0]['localEnvironment'];
    const environment = {
      isAvailable: vi.fn(() => true),
      acquire: () => ({ environment: { identity: { environmentId: 'local' }, fs, host }, dispose: () => {} }),
      workspaceRoots: () => ({ workDir }),
    };
    let compute: StateReminderCompute<unknown> | undefined;
    const registration = registerAgentsMdContextReminder({
      reminder: createReminderStub({
        registerState: (_variant, _fold, registered) => {
          compute = registered as StateReminderCompute<unknown>;
          return { dispose: () => {} };
        },
      }),
      environment: environment as unknown as Parameters<typeof registerAgentsMdContextReminder>[0]['environment'],
      localFs: fs,
      localEnvironment: host,
      bootstrap: { homeDir } as Parameters<typeof registerAgentsMdContextReminder>[0]['bootstrap'],
      sessionContext: { cwd: workDir } as Parameters<typeof registerAgentsMdContextReminder>[0]['sessionContext'],
      seedKnownPaths: () => {},
      instructionsOnDidChange: instructionsEmitter.event,
    });
    onTestFinished(() => { registration.dispose(); });
    const disclosed = { fullHash: 'earlier', lastHash: 'earlier', paths: [join(workDir, 'AGENTS.md')] };
    return { environment, step: async (signal = new AbortController().signal) => compute!(disclosed, { signal }) };
  }

  it('announces a change whose read was interrupted at the next step', async () => {
    await writeFile(join(workDir, 'AGENTS.md'), 'changed rules', 'utf-8');
    const { step } = changedReminder();

    await expect(step(AbortSignal.abort())).rejects.toMatchObject({ name: 'AbortError' });
    expect(await step()).toMatchObject({ content: expect.stringContaining(join(workDir, 'AGENTS.md')) });
    expect(await step()).toBeUndefined();
  });

  it('announces a change that arrived while the environment was unavailable once it is back', async () => {
    await writeFile(join(workDir, 'AGENTS.md'), 'changed rules', 'utf-8');
    const { environment, step } = changedReminder();

    environment.isAvailable.mockReturnValue(false);
    expect(await step()).toBeUndefined();
    environment.isAvailable.mockReturnValue(true);
    expect(await step()).toMatchObject({ content: expect.stringContaining(join(workDir, 'AGENTS.md')) });
    expect(await step()).toBeUndefined();
  });

  it('re-injects full AGENTS.md after compaction drops the previous copy', async () => {
    await writeFile(join(workDir, 'AGENTS.md'), 'durable rules', 'utf-8');
    ctx = await openTestAgent({ enableSpContextReminders: true }, { model: model(), cwd: workDir }, hostEnvironmentServices(homeDir), instructionsOverride());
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
    ctx = await openTestAgent({ enableSpContextReminders: true }, { model: model(), cwd: workDir }, hostEnvironmentServices(homeDir), instructionsOverride());
    await bindMain();

    await runReminderTurn(ctx, model(), 'turn 1');
    await writeFile(filePath, 'rules v2', 'utf-8');
    instructionsEmitter.fire([{ path: filePath, action: 'modified' }]);
    await runReminderTurn(ctx, model(), 'turn 2');
    expect(reminderTexts(ctx, 'agents_md_context')).toHaveLength(2);

    model().expectCacheBreak('undo rewrites the history', { at: 'history' });
    await ctx.undoHistory(1);

    await runReminderTurn(ctx, model(), 'after undo');
    const afterUndo = reminderTexts(ctx, 'agents_md_context');
    expect(afterUndo.length).toBeGreaterThan(0);
    expect(afterUndo.at(-1)).not.toContain('rules v2');
    expect(afterUndo.at(-1)).toContain(filePath);

    await runReminderTurn(ctx, model(), 'after undo unchanged');
    expect(reminderTexts(ctx, 'agents_md_context')).toHaveLength(afterUndo.length);
  });

  it('folds persisted hash on cold restore without repeating unchanged AGENTS.md, and re-injects when changed offline', async () => {
    const filePath = join(workDir, 'AGENTS.md');
    await writeFile(filePath, 'cold v1', 'utf-8');
    ctx = await openTestAgent({ enableSpContextReminders: true }, 
      { model: model(), cwd: workDir },
      hostEnvironmentServices(homeDir),
      instructionsOverride(),
    );
    await bindMain();
    await runReminderTurn(ctx, model());
    expect(reminderTexts(ctx, 'agents_md_context')).toHaveLength(1);
    const firstRecords = await ctx.persistedWireRecords();
    await ctx.dispose();

    ctx = createTestAgent({ enableSpContextReminders: true }, 
      { model: model(), cwd: workDir, persistence: new InMemoryWireRecordPersistence(firstRecords) },
      hostEnvironmentServices(homeDir),
      instructionsOverride(),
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
      instructionsOverride(),
    );
    ctx.configure({ preserveProfile: true });
    await ctx.restorePersisted();
    await runReminderTurn(ctx, model(), 'resume changed');
    const texts = reminderTexts(ctx, 'agents_md_context');
    expect(texts).toHaveLength(2);
    expect(texts[1]).not.toContain('cold v2 while closed');
    expect(texts[1]).toContain(filePath);
  });

  it('injects AGENTS.md context reminder for subagents', async () => {
    await writeFile(join(workDir, 'AGENTS.md'), 'subagent AGENTS.md content', 'utf-8');
    ctx = await openTestAgent({ enableSpContextReminders: true }, { model: model(), cwd: workDir }, hostEnvironmentServices(homeDir), instructionsOverride());
    await bindMain();

    const childLoop = await runSubagentReminderTurn(ctx, model());
    expect(
      childLoop.messages().filter(
        (message) =>
          {
          const origin = message.attributes?.origin;
          return origin?.kind === 'injection' && (origin as Extract<PromptOrigin, { kind: 'injection' }>).variant === 'agents_md_context';
        },
      ),
    ).toHaveLength(1);
    expect(childLoop.messages().some((message) =>
      message.content.some((part) => part.type === 'text' && part.text.includes('subagent AGENTS.md content'))
    )).toBe(true);
  });
});
