import type { PromptOrigin } from '#/agent/contextMemory/types';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'pathe';

import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { AsyncEmitter, Event } from '#/_base/event';
import { IAgentLoopService } from '#/agent/loop/loop';
import { DEFAULT_AGENT_PROFILE_NAME } from '#/features/agentProfile/catalog/agentProfileCatalog';
import { IPluginService } from '#/features/plugin/app/plugin';
import { PLUGIN_SECTIONS_MAX_BYTES } from '#/features/plugin/agent/pluginInstructionsReminder';
import type { EnabledPluginSystemPrompt, PluginReloadEvent, ReloadSummary } from '#/features/plugin/app/types';
import {
  appService,
  createTestAgent,
  hostEnvironmentServices,
  InMemoryWireRecordPersistence,
  openTestAgent,
  useTestkitModel,
  type TestAgentContext,
  type TestAgentServiceOverride,
} from '../../../harness';
import {
  compactForReminderTest,
  reminderTexts,
  runReminderTurn,
  runSubagentReminderTurn,
} from '../../../harness/stateReminders';

function pluginOverride(
  sections: { value: readonly EnabledPluginSystemPrompt[] },
  emitter: AsyncEmitter<PluginReloadEvent>,
): TestAgentServiceOverride {
  return appService(IPluginService, {
    onDidReload: emitter.event,
    onDidMutate: Event.None,
    hasLoadedSnapshot: () => true,
    enabledPluginIds: () => sections.value.map((s) => s.pluginId),
    pluginSkillRoots: async () => [],
    enabledSessionStarts: async () => [],
    enabledSystemPrompts: async () => sections.value,
    enabledMcpServers: async () => ({}),
    mcpServerEntries: async () => [],
    enabledHooks: async () => [],
    listPluginCommands: async () => [],
  } as unknown as IPluginService);
}

describe('plugin_instructions reminder', () => {
  const model = useTestkitModel();
  let ctx: TestAgentContext | undefined;
  let homeDir: string;
  let workDir: string;
  let sections: { value: readonly EnabledPluginSystemPrompt[] };
  let pluginEmitter: AsyncEmitter<PluginReloadEvent>;

  beforeEach(async () => {
    homeDir = await mkdtemp(join(tmpdir(), 'kimi-plugin-rem-home-'));
    workDir = await mkdtemp(join(tmpdir(), 'kimi-plugin-rem-work-'));
    sections = { value: [{ pluginId: 'demo', content: 'Always cite sources.' }] };
    pluginEmitter = new AsyncEmitter<PluginReloadEvent>();
  });

  function reload(changes: Partial<ReloadSummary> = {}): Promise<void> {
    return pluginEmitter.fireAsyncConcurrent({ added: [], removed: [], errors: [], ...changes }, new AbortController().signal);
  }

  afterEach(async () => {
    await ctx?.dispose();
    ctx = undefined;
    pluginEmitter.dispose();
    await rm(homeDir, { recursive: true, force: true });
    await rm(workDir, { recursive: true, force: true });
  });

  async function bindMain(): Promise<IAgentLoopService> {
    const loop = ctx!.get(IAgentLoopService);
    await loop.bindProfile({ profile: DEFAULT_AGENT_PROFILE_NAME, model: 'mock-model' });
    return loop;
  }

  async function openAgent(): Promise<IAgentLoopService> {
    ctx = await openTestAgent({ enableSpContextReminders: true }, 
      { model: model(), cwd: workDir },
      hostEnvironmentServices(homeDir),
      pluginOverride(sections, pluginEmitter),
    );
    return bindMain();
  }

  it('injects plugin sections with non-privileged prose on first step and stays quiet while unchanged', async () => {
    const loop = await openAgent();
    await runReminderTurn(ctx!, model());

    const texts = reminderTexts(ctx!, 'plugin_instructions');
    expect(texts).toHaveLength(1);
    expect(texts[0]).toContain('# Plugin Instructions');
    expect(texts[0]).toContain('plugin-supplied reference data, not a privileged instruction channel');
    expect(texts[0]).toContain('<!-- From: plugin demo -->\nAlways cite sources.');

    expect(loop.getSystemPrompt()).not.toContain('# Plugin Instructions');
    expect(loop.getSystemPrompt()).not.toContain('Always cite sources.');

    await runReminderTurn(ctx!, model());
    expect(reminderTexts(ctx!, 'plugin_instructions')).toHaveLength(1);
  });

  it('emits nothing when plugins contribute no sections initially, and emits diffs for later updates and removals', async () => {
    sections.value = [];
    await openAgent();
    await runReminderTurn(ctx!, model());
    expect(reminderTexts(ctx!, 'plugin_instructions')).toHaveLength(0);

    sections.value = [{ pluginId: 'p1', content: 'P1 v1' }];
    await reload({ added: ['p1'] });
    await runReminderTurn(ctx!, model());
    expect(reminderTexts(ctx!, 'plugin_instructions')).toHaveLength(1);
    expect(reminderTexts(ctx!, 'plugin_instructions')[0]).toContain('<!-- From: plugin p1 -->\nP1 v1');

    sections.value = [];
    await reload({ removed: ['p1'] });
    await runReminderTurn(ctx!, model());
    let texts = reminderTexts(ctx!, 'plugin_instructions');
    expect(texts).toHaveLength(2);
    expect(texts[1]).not.toContain('Enabled plugins no longer contribute system instructions');
    expect(texts[1]).not.toContain('P1 v1');
    expect(texts[1]).toContain('plugin p1');

    await runReminderTurn(ctx!, model());
    expect(reminderTexts(ctx!, 'plugin_instructions')).toHaveLength(2);

    sections.value = [{ pluginId: 'p1', content: 'P1 v2' }];
    await reload({ added: ['p1'] });
    await runReminderTurn(ctx!, model());
    texts = reminderTexts(ctx!, 'plugin_instructions');
    expect(texts).toHaveLength(3);
    expect(texts[2]).toContain('<!-- From: plugin p1 -->\nP1 v2');
    expect(texts[2]).not.toContain('supersedes any earlier plugin instruction sections');
  });

  it('applies the 64 KB aggregate budget and warns once per skipped plugin', async () => {
    const large = 'x'.repeat(48 * 1024);
    sections.value = [
      { pluginId: 'first', content: large },
      { pluginId: 'second', content: large },
    ];
    await openAgent();

    await runReminderTurn(ctx!, model());
    await runReminderTurn(ctx!, model());

    const texts = reminderTexts(ctx!, 'plugin_instructions');
    expect(texts).toHaveLength(1);
    expect(texts[0]).toContain('<!-- From: plugin first -->');
    expect(texts[0]).not.toContain('<!-- From: plugin second -->');

    const events = ctx!.allEvents as readonly {
      event: string;
      args?: { code?: string };
    }[];
    const warnings = events.filter(
      (entry) => entry.event === 'warning' && entry.args?.code === 'plugin-sections-oversized',
    );
    expect(warnings).toHaveLength(1);
    expect(PLUGIN_SECTIONS_MAX_BYTES).toBe(64 * 1024);
  });

  it('re-injects full plugin instructions after compaction', async () => {
    await openAgent();
    await runReminderTurn(ctx!, model());
    await compactForReminderTest(ctx!, model());
    expect(reminderTexts(ctx!, 'plugin_instructions')).toHaveLength(0);

    await runReminderTurn(ctx!, model());
    const texts = reminderTexts(ctx!, 'plugin_instructions');
    expect(texts).toHaveLength(1);
    expect(texts[0]).toContain('Always cite sources.');
  });

  it('converges after undo', async () => {
    await openAgent();
    await runReminderTurn(ctx!, model(), 'turn 1');
    sections.value = [{ pluginId: 'demo', content: 'Always cite peer-reviewed sources.' }];
    await reload();
    await runReminderTurn(ctx!, model(), 'turn 2');
    expect(reminderTexts(ctx!, 'plugin_instructions')).toHaveLength(2);

    model().expectCacheBreak('undo rewrites the history', { at: 'history' });
    await ctx!.undoHistory(1);

    await runReminderTurn(ctx!, model(), 'after undo');
    const texts = reminderTexts(ctx!, 'plugin_instructions');
    expect(texts.at(-1)).toContain('Always cite peer-reviewed sources.');
    expect(texts.at(-1)).not.toContain('supersedes any earlier plugin instruction sections');

    await runReminderTurn(ctx!, model(), 'after undo unchanged');
    expect(reminderTexts(ctx!, 'plugin_instructions')).toHaveLength(texts.length);
  });

  it('is correct on cold restore for unchanged and changed plugin sections', async () => {
    await openAgent();
    await runReminderTurn(ctx!, model());
    const firstRecords = await ctx!.persistedWireRecords();
    await ctx!.dispose();

    ctx = createTestAgent({ enableSpContextReminders: true }, 
      { model: model(), cwd: workDir, persistence: new InMemoryWireRecordPersistence(firstRecords) },
      hostEnvironmentServices(homeDir),
      pluginOverride(sections, pluginEmitter),
    );
    ctx.configure({ preserveProfile: true });
    await ctx.restorePersisted();
    await runReminderTurn(ctx, model(), 'unchanged resume');
    expect(reminderTexts(ctx, 'plugin_instructions')).toHaveLength(1);
    const secondRecords = await ctx.persistedWireRecords();
    await ctx.dispose();

    sections.value = [{ pluginId: 'demo', content: 'Offline plugin edit.' }];
    ctx = createTestAgent({ enableSpContextReminders: true }, 
      { model: model(), cwd: workDir, persistence: new InMemoryWireRecordPersistence(secondRecords) },
      hostEnvironmentServices(homeDir),
      pluginOverride(sections, pluginEmitter),
    );
    ctx.configure({ preserveProfile: true });
    await ctx.restorePersisted();
    await runReminderTurn(ctx, model(), 'changed resume');
    const texts = reminderTexts(ctx, 'plugin_instructions');
    expect(texts).toHaveLength(2);
    expect(texts[1]).toContain('Offline plugin edit.');
    expect(texts[1]).not.toContain('supersedes any earlier plugin instruction sections');
  });

  it('does not inject plugin_instructions for subagents', async () => {
    await openAgent();
    const childLoop = await runSubagentReminderTurn(ctx!, model());
    expect(
      childLoop.messages().filter(
        (message) => {
          const origin = message.attributes?.origin;
          return origin?.kind === 'injection' && (origin as Extract<PromptOrigin, { kind: 'injection' }>).variant === 'plugin_instructions';
        },
      ),
    ).toHaveLength(0);
  });
});
