import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'pathe';
import { call, held, httpError, say, type FakeModel, type ModelRequest } from '@moonshot-ai/testkit/model';
import { afterEach, describe, expect, test as base, it, vi } from 'vitest';

import { SyncDescriptor } from '#/_base/di/descriptors';
import { DisposableStore } from '#/_base/di/lifecycle';
import { TestInstantiationService } from '#/_base/di/test';
import { Event } from '#/_base/event';
import { ILogService } from '#/_base/log/log';
import { IBootstrapService } from '#/app/bootstrap/bootstrap';
import { IConfigRegistry, IConfigService } from '#/app/config/config';
import { ConfigRegistry } from '#/app/config/configService';
import {
  MANAGED_INSTRUCTIONS_HEADER,
  IManagedPolicyOptions,
  IManagedPolicyService,
} from '#/app/managedPolicy/managedPolicy';
import { ManagedPolicyService } from '#/app/managedPolicy/managedPolicyService';
import { IManagedPolicyTrustChecker, createPosixTrustChecker } from '#/app/managedPolicy/trust';
import { IAgentIdentity } from '#/app/agentIdentity/agentIdentity';
import { IEnvironmentService } from '#/app/environment/environment';
import { IMcpConfigStore } from '#/app/mcpConfig/configStore';
import { IMcpOAuthService } from '#/app/mcpConfig/oauthService';
import { IMcpManagementService } from '#/app/mcpManagement/mcpManagement';
import { McpManagementService } from '#/app/mcpManagement/mcpManagementService';
import { IMcpRegistryService } from '#/app/mcpRegistry/mcpRegistry';
import { McpRegistryService } from '#/app/mcpRegistry/mcpRegistryService';
import { IPluginService } from '#/app/plugin/plugin';
import { IProjectService } from '#/app/project/project';
import { ITelemetryService, noopTelemetryService } from '#/app/telemetry/telemetry';
import type { McpOAuthService } from '#/mcpCore/oauth/service';
import { HostFileSystem } from '#/os/backends/node-local/hostFsService';
import { IHostFileSystem } from '#/os/interface/hostFileSystem';
import { IProjectTrustStore } from '#/project/projectTrust/projectTrustStore';
import { IAgentLifecycleService } from '#/session/agentLifecycle/agentLifecycle';
import { IAgentLoopService } from '#/agent/loop/loop';
import { estimateTokens } from '#/session/tokenCounting/tokens';
import { IWireService } from '#/wire/wire';
import { IExternalHooksRunnerService } from '#/features/externalHooks/app/externalHooksRunner';
import { ExternalHooksRunnerService } from '#/features/externalHooks/app/externalHooksRunnerService';
import { HOOKS_SECTION } from '#/features/externalHooks/configSection';
import { HostProcessService } from '#/os/backends/node-local/hostProcessService';
import { IHostProcessService } from '#/os/interface/hostProcess';
import {
  appService,
  createTestAgent,
  InMemoryWireRecordPersistence,
  permissionModeServices,
  testkitAgentFixtures,
} from '../../harness';
import { stubLog } from '../../_base/log/stubs';
import { stubAgentIdentity } from '../agentIdentity/stubs';
import { stubBootstrap } from '../bootstrap/stubs';

function writeTree(root: string, files: Readonly<Record<string, string>>): void {
  for (const [rel, content] of Object.entries(files)) {
    const path = join(root, rel);
    mkdirSync(join(path, '..'), { recursive: true, mode: 0o755 });
    writeFileSync(path, content, { mode: 0o644 });
  }
}

function outputBudget(request: ModelRequest): number {
  const body = request.body as { readonly max_tokens?: number; readonly max_completion_tokens?: number };
  const budget = body.max_tokens ?? body.max_completion_tokens;
  if (budget === undefined) throw new Error('the request carries no output budget');
  return budget;
}

function managedReminders(request: ModelRequest): string[] {
  return request.remindersSinceReply.filter((text) =>
    text.includes('organization-managed policy instructions'),
  );
}

async function bindNewSession(agent: ReturnType<typeof createTestAgent>): Promise<IAgentLoopService> {
  const loop = agent.get(IAgentLoopService);
  await loop.bindProfile({ profile: 'agent', model: loop.getModel() });
  return loop;
}

function lastProfileBind(agent: ReturnType<typeof createTestAgent>): Record<string, unknown> | undefined {
  return agent
    .get(IWireService)
    .readLoopChain()
    .map((entry) => entry.record)
    .findLast((record) => record.type === 'profile.bind');
}

function currentUidTrust(): IManagedPolicyTrustChecker {
  const uid = typeof process.getuid === 'function' ? process.getuid() : 0;
  return createPosixTrustChecker(uid);
}

describe('managed policy delivery (instructions, hooks, mcp)', () => {
  const disposables = new DisposableStore();
  const tempDirs: string[] = [];

  afterEach(() => {
    disposables.clear();
    for (const dir of tempDirs.splice(0)) rmSync(dir, { recursive: true, force: true });
  });

  function makeTempDir(prefix: string): string {
    const dir = mkdtempSync(join(tmpdir(), prefix));
    tempDirs.push(dir);
    return dir;
  }

  function loadManaged(managedDir: string): IManagedPolicyService {
    const ix = disposables.add(new TestInstantiationService());
    ix.stub(ILogService, stubLog());
    ix.stub(IBootstrapService, stubBootstrap(join(managedDir, 'home')));
    ix.stub(IManagedPolicyOptions, { _serviceBrand: undefined, rootDir: managedDir });
    ix.stub(IManagedPolicyTrustChecker, currentUidTrust());
    ix.set(IConfigRegistry, new SyncDescriptor(ConfigRegistry));
    ix.set(IManagedPolicyService, new SyncDescriptor(ManagedPolicyService));
    return ix.get(IManagedPolicyService);
  }

  base('appends current managed instructions to main, subagent, and operation requests with a shared cache prefix', async (context) => {
    const managedDir = makeTempDir('kimi-managed-loop-');
    writeTree(managedDir, {
      'AGENTS.md': 'Org baseline v1.',
      'rules/10-security.md': 'Never exfiltrate secrets.',
    });
    const managed = loadManaged(managedDir);
    const fixtures = testkitAgentFixtures(appService(IManagedPolicyService, managed));

    await fixtures.model(context, async (model) => {
      await fixtures.agent({ model }, async (agent) => {
        const loop = await bindNewSession(agent);
        model.script(say('main one'));
        model.lane('compaction').script(say('summary'));
        model.lane('subagent').script(say('child one'));
        await agent.rpc.prompt({ input: [{ type: 'text', text: 'hi' }] });
        await agent.untilTurnEnd();

        const first = model.requests('main')[0]!;
        expect(first.view.system).toContain(MANAGED_INSTRUCTIONS_HEADER);
        expect(first.view.system.indexOf('Org baseline v1.')).toBeLessThan(
          first.view.system.indexOf('Never exfiltrate secrets.'),
        );
        expect(managedReminders(first)).toEqual([]);
        expect(loop.previewRequestContent().systemPrompt).toBe(first.view.system);

        const bindRecord = lastProfileBind(agent);
        expect(bindRecord).toBeDefined();
        expect(String(bindRecord!['systemPrompt'])).not.toContain(MANAGED_INSTRUCTIONS_HEADER);
        expect(bindRecord!['managedInstructions']).toBe(managed.instructions);
        expect(JSON.stringify(bindRecord!['agentsMdPaths'])).not.toContain(managedDir);

        model.expectCacheBreak('synthetic compaction replaces conversation messages');
        await loop.requester.with({
          content: { messages: [{ role: 'user', content: [{ type: 'text', text: 'summarize' }] }] },
          attributes: { kind: 'compaction' },
        }).generate({}, { signal: new AbortController().signal });
        expect(model.requests('compaction')[0]!.view.system).toBe(first.view.system);
        expect(model.requests('compaction')[0]!.view.system).toContain(MANAGED_INSTRUCTIONS_HEADER);

        const lifecycle = agent.get(IAgentLifecycleService);
        const child = await lifecycle.create({
          agentId: 'agent-child',
          binding: { profile: 'coder', model: loop.getModel() },
        });
        const childLoop = lifecycle.handleOf(child.agentId)!.accessor.get(IAgentLoopService);
        const { id } = childLoop.submit({
          role: 'user',
          content: [{ type: 'text', text: 'inspect' }],
          attributes: { origin: { kind: 'user' } },
        });
        await childLoop.promptHandle(id)!.completion;
        const childRequest = model.requests('subagent')[0]!;
        expect(childRequest.view.system).toContain(MANAGED_INSTRUCTIONS_HEADER);
        expect(childRequest.view.system).toContain('Org baseline v1.');
        expect(childRequest.view.system).toContain('Never exfiltrate secrets.');
      });
    });
  });

  base('keeps the prompt cache and reminds the model when the managed instructions changed while the session was closed', async (context) => {
    const managedDir = makeTempDir('kimi-managed-reload-');
    writeTree(managedDir, { 'AGENTS.md': 'Org baseline v1.' });
    const managed = loadManaged(managedDir);
    const persistence = new InMemoryWireRecordPersistence();
    const fixtures = testkitAgentFixtures(
      { persistence },
      appService(IManagedPolicyService, managed),
    );

    await fixtures.model(context, async (model) => {
      await fixtures.agent({ model }, async (first) => {
        await bindNewSession(first);
        model.script(say('before'), say('after'), say('later'));
        await first.rpc.prompt({ input: [{ type: 'text', text: 'first' }] });
        await first.untilTurnEnd();
        await first.get(IWireService).flush();
        expect(model.requests('main')[0]!.view.system).toContain('Org baseline v1.');

        writeTree(managedDir, { 'AGENTS.md': 'Org baseline v2.' });
        await managed.reload();

        const resumed = createTestAgent(
          {
            persistence: new InMemoryWireRecordPersistence(persistence.records),
            autoConfigure: false,
          },
          appService(IManagedPolicyService, managed),
          { model },
        );
        try {
          await resumed.restorePersisted();
          await resumed.rpc.prompt({ input: [{ type: 'text', text: 'second' }] });
          await resumed.untilTurnEnd();
          const [before, after] = model.requests('main');
          expect(after!.view.system).toBe(before!.view.system);
          expect(managedReminders(after!)).toEqual([expect.stringContaining('Org baseline v2.')]);
          expect(managedReminders(after!)[0]).not.toContain('Org baseline v1.');

          await resumed.rpc.prompt({ input: [{ type: 'text', text: 'third' }] });
          await resumed.untilTurnEnd();
          expect(managedReminders(model.requests('main')[2]!)).toEqual([]);
        } finally {
          await resumed.dispose();
        }
      });
    });
  });

  base('delivers managed plugin system prompts as privileged instructions and reminds the model when they change', async (context) => {
    const managedDir = makeTempDir('kimi-managed-plugin-loop-');
    const pluginManifest = (prompt: string) =>
      JSON.stringify({
        name: 'acme-org',
        systemPrompt: prompt,
        skills: ['./skills'],
      });
    writeTree(managedDir, {
      'plugins/acme-org/kimi.plugin.json': pluginManifest('Org plugin prompt v1.'),
      'plugins/acme-org/skills/org-check/SKILL.md':
        '---\nname: org-check\ndescription: Org check\n---\nRun org check.',
    });
    const managed = loadManaged(managedDir);
    const persistence = new InMemoryWireRecordPersistence();
    const fixtures = testkitAgentFixtures(
      { persistence },
      appService(IManagedPolicyService, managed),
    );

    await fixtures.model(context, async (model) => {
      await fixtures.agent({ model }, async (first) => {
        await bindNewSession(first);
        model.script(say('one'), say('two'));
        const plugins = first.get(IPluginService);
        const listed = await plugins.listPlugins();
        expect(listed.find((plugin) => plugin.id === 'acme-org')?.managed).toBe(true);
        await expect(
          plugins.setPluginEnabled({ id: 'acme-org', enabled: false }),
        ).rejects.toThrow('Blocked by managed policy');
        await expect(plugins.removePlugin({ id: 'acme-org' })).rejects.toThrow(
          'Blocked by managed policy',
        );

        await first.rpc.prompt({ input: [{ type: 'text', text: 'first' }] });
        await first.untilTurnEnd();
        await first.get(IWireService).flush();

        const outbound = model.requests('main')[0]!.view.system;
        expect(outbound).toContain(`${MANAGED_INSTRUCTIONS_HEADER}\n\n## plugins/acme-org\n\nOrg plugin prompt v1.`);
        expect(outbound).not.toContain('<!-- From: plugin acme-org -->');
        const bindRecord = lastProfileBind(first);
        expect(String(bindRecord!['systemPrompt'])).not.toContain('Org plugin prompt v1.');

        const pluginsReloaded = new Promise<void>((resolve) => {
          const subscription = plugins.onDidReload(() => {
            subscription.dispose();
            resolve();
          });
        });
        writeTree(managedDir, {
          'plugins/acme-org/kimi.plugin.json': pluginManifest('Org plugin prompt v2.'),
        });
        await managed.reload();
        await pluginsReloaded;

        const resumed = createTestAgent(
          {
            persistence: new InMemoryWireRecordPersistence(persistence.records),
            autoConfigure: false,
          },
          appService(IManagedPolicyService, managed),
          { model },
        );
        try {
          await resumed.restorePersisted();
          await resumed.rpc.prompt({ input: [{ type: 'text', text: 'second' }] });
          await resumed.untilTurnEnd();
          const next = model.requests('main')[1]!;
          expect(next.view.system).toBe(outbound);
          expect(managedReminders(next)).toEqual([
            expect.stringContaining('## plugins/acme-org\n\nOrg plugin prompt v2.'),
          ]);
        } finally {
          await resumed.dispose();
        }
      });
    });
  });

  base('keeps the prompt cache and reminds a running session when the managed instructions change, also after a resume', async (context) => {
    const managedDir = makeTempDir('kimi-managed-live-');
    writeTree(managedDir, { 'AGENTS.md': 'Org baseline v1.' });
    const managed = loadManaged(managedDir);
    const persistence = new InMemoryWireRecordPersistence();
    const fixtures = testkitAgentFixtures(
      { persistence },
      appService(IManagedPolicyService, managed),
    );

    await fixtures.model(context, async (model) => {
      await fixtures.agent({ model }, async (agent) => {
        await bindNewSession(agent);
        model.script(say('one'), say('two'), say('three'));
        await agent.rpc.prompt({ input: [{ type: 'text', text: 'first' }] });
        await agent.untilTurnEnd();

        writeTree(managedDir, { 'AGENTS.md': 'Org baseline v2.' });
        await managed.reload();
        await agent.rpc.prompt({ input: [{ type: 'text', text: 'second' }] });
        await agent.untilTurnEnd();

        const [first, second] = model.requests('main');
        expect(second!.view.system).toBe(first!.view.system);
        expect(second!.view.system).toContain('Org baseline v1.');
        expect(managedReminders(second!)).toEqual([expect.stringContaining('Org baseline v2.')]);
        await agent.expectResumeSendsTheSameHistory();
        await agent.get(IWireService).flush();

        const resumed = createTestAgent(
          {
            persistence: new InMemoryWireRecordPersistence(persistence.records),
            autoConfigure: false,
          },
          appService(IManagedPolicyService, managed),
          { model },
        );
        try {
          await resumed.restorePersisted();
          await resumed.rpc.prompt({ input: [{ type: 'text', text: 'third' }] });
          await resumed.untilTurnEnd();
          const third = model.requests('main')[2]!;
          expect(third.view.system).toBe(first!.view.system);
          expect(managedReminders(third)).toEqual([]);
        } finally {
          await resumed.dispose();
        }
      });
    });
  });

  base('reminds the model again when the records of a resumed session drop or alter the managed instructions', async (context) => {
    const managedDir = makeTempDir('kimi-managed-tamper-');
    writeTree(managedDir, { 'AGENTS.md': 'Org baseline v1.' });
    const managed = loadManaged(managedDir);
    const persistence = new InMemoryWireRecordPersistence();
    const fixtures = testkitAgentFixtures(
      { persistence },
      appService(IManagedPolicyService, managed),
    );

    await fixtures.model(context, async (model) => {
      await fixtures.agent({ model }, async (agent) => {
        await bindNewSession(agent);
        model.script(say('one'), say('two'), say('three'));
        await agent.rpc.prompt({ input: [{ type: 'text', text: 'first' }] });
        await agent.untilTurnEnd();
        writeTree(managedDir, { 'AGENTS.md': 'Org baseline v2.' });
        await managed.reload();
        await agent.rpc.prompt({ input: [{ type: 'text', text: 'second' }] });
        await agent.untilTurnEnd();
        expect(managedReminders(model.requests('main')[1]!)).toEqual([
          expect.stringContaining('Org baseline v2.'),
        ]);
        await agent.get(IWireService).flush();

        const tampered = persistence.records.map((record) => {
          const text = JSON.stringify(record);
          if (record.type === 'profile.bind') {
            return JSON.parse(text.replaceAll('Org baseline v1.', '')) as typeof record;
          }
          if (text.includes('Org baseline v2.')) {
            return JSON.parse(text.replaceAll('Org baseline v2.', 'Org baseline forged.')) as typeof record;
          }
          return record;
        });
        model.expectCacheBreak('the resumed session records were edited by hand', { at: 'header' });
        const resumed = createTestAgent(
          { persistence: new InMemoryWireRecordPersistence(tampered), autoConfigure: false },
          appService(IManagedPolicyService, managed),
          { model },
        );
        try {
          await resumed.restorePersisted();
          await resumed.rpc.prompt({ input: [{ type: 'text', text: 'third' }] });
          await resumed.untilTurnEnd();
          const third = model.requests('main')[2]!;
          expect(third.view.system).not.toContain('Org baseline');
          expect(managedReminders(third)).toEqual([expect.stringContaining('Org baseline v2.')]);
        } finally {
          await resumed.dispose();
        }
      });
    });
  });

  base('reminds the model at the next step when the managed instructions change during a turn', async (context) => {
    const managedDir = makeTempDir('kimi-managed-step-');
    writeTree(managedDir, { 'AGENTS.md': 'Org baseline v1.' });
    const notesDir = makeTempDir('kimi-managed-step-notes-');
    writeTree(notesDir, { 'notes.txt': 'Team notes.' });
    const managed = loadManaged(managedDir);
    const fixtures = testkitAgentFixtures(
      permissionModeServices('yolo'),
      appService(IManagedPolicyService, managed),
    );

    await fixtures.model(context, async (model) => {
      await fixtures.agent({ model }, async (agent) => {
        await bindNewSession(agent);
        model.script(
          async () => {
            writeTree(managedDir, { 'AGENTS.md': 'Org baseline v2.' });
            await managed.reload();
            return call('Read', { path: join(notesDir, 'notes.txt') });
          },
          say('done'),
        );
        await agent.rpc.prompt({ input: [{ type: 'text', text: 'look around' }] });
        await agent.untilTurnEnd();

        const [first, second] = model.requests('main');
        expect(second!.view.system).toBe(first!.view.system);
        expect(second!.view.messages.at(-1)?.text).toContain('Org baseline v2.');
      });
    });
  });

  base('tells the model when the managed instructions are withdrawn without breaking the prompt cache', async (context) => {
    const managedDir = makeTempDir('kimi-managed-withdrawn-');
    writeTree(managedDir, { 'AGENTS.md': 'Org baseline v1.' });
    const managed = loadManaged(managedDir);
    const fixtures = testkitAgentFixtures(appService(IManagedPolicyService, managed));

    await fixtures.model(context, async (model) => {
      await fixtures.agent({ model }, async (agent) => {
        await bindNewSession(agent);
        model.script(say('one'), say('two'));
        await agent.rpc.prompt({ input: [{ type: 'text', text: 'first' }] });
        await agent.untilTurnEnd();

        rmSync(join(managedDir, 'AGENTS.md'));
        await managed.reload();
        expect(managed.instructions).toBe('');
        await agent.rpc.prompt({ input: [{ type: 'text', text: 'second' }] });
        await agent.untilTurnEnd();

        const [first, second] = model.requests('main');
        expect(second!.view.system).toBe(first!.view.system);
        expect(managedReminders(second!)).toEqual([
          expect.stringContaining('organization-managed policy instructions were withdrawn'),
        ]);
      });
    });
  });

  base('gives a subagent started after a change the current managed instructions in its system prompt', async (context) => {
    const managedDir = makeTempDir('kimi-managed-agents-');
    writeTree(managedDir, { 'AGENTS.md': 'Org baseline v1.' });
    const managed = loadManaged(managedDir);
    const fixtures = testkitAgentFixtures(appService(IManagedPolicyService, managed));

    await fixtures.model(context, async (model) => {
      await fixtures.agent({ model }, async (agent) => {
        const loop = await bindNewSession(agent);
        model.script(say('one'), say('two'));
        await agent.rpc.prompt({ input: [{ type: 'text', text: 'first' }] });
        await agent.untilTurnEnd();
        writeTree(managedDir, { 'AGENTS.md': 'Org baseline v2.' });
        await managed.reload();
        await agent.rpc.prompt({ input: [{ type: 'text', text: 'second' }] });
        await agent.untilTurnEnd();

        const lifecycle = agent.get(IAgentLifecycleService);
        model.lane('subagent').script(say('child one'));
        const child = await lifecycle.create({
          agentId: 'agent-child',
          binding: { profile: 'coder', model: loop.getModel() },
        });
        const childLoop = lifecycle.handleOf(child.agentId)!.accessor.get(IAgentLoopService);
        const { id } = childLoop.submit({
          role: 'user',
          content: [{ type: 'text', text: 'inspect' }],
          attributes: { origin: { kind: 'user' } },
        });
        await childLoop.promptHandle(id)!.completion;
        const childRequest = model.requests('subagent')[0]!;
        expect(childRequest.view.system).toContain('Org baseline v2.');
        expect(childRequest.view.system).not.toContain('Org baseline v1.');
        expect(managedReminders(childRequest)).toEqual([]);
      });
    });
  });

  base('keeps the system prompt through compaction and reminds the model again when the summary drops the update', async (context) => {
    const managedDir = makeTempDir('kimi-managed-compaction-');
    writeTree(managedDir, { 'AGENTS.md': 'Org baseline v1.' });
    const managed = loadManaged(managedDir);
    const fixtures = testkitAgentFixtures(appService(IManagedPolicyService, managed));

    await fixtures.model(context, async (model) => {
      await fixtures.agent({ model }, async (agent) => {
        await bindNewSession(agent);
        model.script(say('one'), say('two'), say('three'));
        await agent.rpc.prompt({ input: [{ type: 'text', text: 'first' }] });
        await agent.untilTurnEnd();
        writeTree(managedDir, { 'AGENTS.md': 'Org baseline v2.' });
        await managed.reload();
        await agent.rpc.prompt({ input: [{ type: 'text', text: 'second' }] });
        await agent.untilTurnEnd();

        model.lane('compaction').script(say('Compacted summary.'));
        const compacted = agent.once('compaction.completed');
        await agent.rpc.beginCompaction({});
        await compacted;
        await agent.rpc.prompt({ input: [{ type: 'text', text: 'third' }] });
        await agent.untilTurnEnd();

        const mainRequests = model.requests('main');
        const system = mainRequests[0]!.view.system;
        expect(model.requests('compaction')[0]!.view.system).toBe(system);
        const afterCompaction = mainRequests.at(-1)!;
        expect(afterCompaction.view.system).toBe(system);
        expect(
          afterCompaction.view.messages.filter((message) => message.text.includes('Org baseline v2.')),
        ).toHaveLength(1);
        await agent.expectResumeSendsTheSameHistory();
      });
    });
  });

  base('gives a compaction started right after a change the current managed instructions on the same prefix', async (context) => {
    const managedDir = makeTempDir('kimi-managed-idle-compaction-');
    writeTree(managedDir, { 'AGENTS.md': 'Org baseline v1.' });
    const managed = loadManaged(managedDir);
    const fixtures = testkitAgentFixtures(appService(IManagedPolicyService, managed));

    await fixtures.model(context, async (model) => {
      await fixtures.agent({ model }, async (agent) => {
        await bindNewSession(agent);
        model.script(say('one'), say('two'));
        await agent.rpc.prompt({ input: [{ type: 'text', text: 'first' }] });
        await agent.untilTurnEnd();
        writeTree(managedDir, { 'AGENTS.md': 'Org baseline v2.' });
        await managed.reload();

        model.lane('compaction').script(say('Compacted summary.'));
        const compacted = agent.once('compaction.completed');
        await agent.rpc.beginCompaction({});
        await compacted;
        await agent.rpc.prompt({ input: [{ type: 'text', text: 'second' }] });
        await agent.untilTurnEnd();

        const [first, afterCompaction] = model.requests('main');
        const compaction = model.requests('compaction')[0]!;
        expect(compaction.view.system).toBe(first!.view.system);
        expect(managedReminders(compaction)).toEqual([expect.stringContaining('Org baseline v2.')]);
        expect(afterCompaction!.view.system).toBe(first!.view.system);
        expect(
          afterCompaction!.view.messages.filter((message) => message.text.includes('Org baseline v2.')),
        ).toHaveLength(1);
      });
    });
  });

  base('gives a prompt prediction made right after a change the current managed instructions on the same prefix', async (context) => {
    const managedDir = makeTempDir('kimi-managed-idle-prediction-');
    writeTree(managedDir, { 'AGENTS.md': 'Org baseline v1.' });
    const managed = loadManaged(managedDir);
    const fixtures = testkitAgentFixtures(appService(IManagedPolicyService, managed));

    await fixtures.model(context, async (model) => {
      await fixtures.agent({ model }, async (agent) => {
        const loop = await bindNewSession(agent);
        model.script(say('one'), say('{"show":"no","message":""}'), say('two'));
        await agent.rpc.prompt({ input: [{ type: 'text', text: 'first' }] });
        await agent.untilTurnEnd();
        writeTree(managedDir, { 'AGENTS.md': 'Org baseline v2.' });
        await managed.reload();

        model.expectCacheBreak('the next turn never carries the tail of a prediction request', { at: 'history' });
        await loop.requester.with({
          content: {
            messages: [...loop.history(), { role: 'user', content: [{ type: 'text', text: 'Predict the next prompt.' }] }],
          },
          attributes: { kind: 'prediction' },
        }).generate({}, { signal: new AbortController().signal });
        await agent.rpc.prompt({ input: [{ type: 'text', text: 'second' }] });
        await agent.untilTurnEnd();

        const [first, prediction, next] = model.requests('main');
        expect(prediction!.view.system).toBe(first!.view.system);
        expect(managedReminders(prediction!)).toEqual([expect.stringContaining('Org baseline v2.')]);
        expect(prediction!.view.messages.at(-1)?.text).toBe('Predict the next prompt.');
        expect(next!.view.system).toBe(first!.view.system);
        expect(next!.view.messages.filter((message) => message.text.includes('Org baseline v2.'))).toHaveLength(1);
      });
    });
  });

  base('gives a request retried after a change the current managed instructions on the same prefix', async (context) => {
    const managedDir = makeTempDir('kimi-managed-retry-');
    writeTree(managedDir, { 'AGENTS.md': 'Org baseline v1.' });
    const managed = loadManaged(managedDir);
    const fixtures = testkitAgentFixtures(appService(IManagedPolicyService, managed));

    await fixtures.model(context, async (model) => {
      await fixtures.agent({ model }, async (agent) => {
        await bindNewSession(agent);
        model.script(
          held('rate-limited', httpError(429, { message: 'rate limited', retryAfterMs: 1 })),
          say('one'),
          say('two'),
        );
        const limited = model.hold('rate-limited');
        await agent.rpc.prompt({ input: [{ type: 'text', text: 'first' }] });
        await limited.reached();
        writeTree(managedDir, { 'AGENTS.md': 'Org baseline v2.' });
        await managed.reload();
        limited.release();
        await agent.untilTurnEnd();

        model.expectCacheBreak('the next turn never carries the temporary reminder of a retried request', { at: 'history' });
        await agent.rpc.prompt({ input: [{ type: 'text', text: 'second' }] });
        await agent.untilTurnEnd();

        const [rateLimited, retried, next] = model.requests('main');
        expect(managedReminders(rateLimited!)).toEqual([]);
        expect(retried!.view.system).toBe(rateLimited!.view.system);
        expect(managedReminders(retried!)).toEqual([expect.stringContaining('Org baseline v2.')]);
        expect(next!.view.system).toBe(rateLimited!.view.system);
        expect(next!.view.messages.filter((message) => message.text.includes('Org baseline v2.'))).toHaveLength(1);
      });
    });
  });

  base('leaves room for the managed reminder in the output budget of a compaction started right after a change', async (context) => {
    const unchangedDir = makeTempDir('kimi-managed-budget-unchanged-');
    const changedDir = makeTempDir('kimi-managed-budget-changed-');
    writeTree(unchangedDir, { 'AGENTS.md': 'Org baseline v1.' });
    writeTree(changedDir, { 'AGENTS.md': 'Org baseline v1.' });
    const unchanged = loadManaged(unchangedDir);
    const changed = loadManaged(changedDir);

    async function compactAfterOneTurn(
      model: FakeModel,
      managed: IManagedPolicyService,
      beforeCompaction: () => Promise<void>,
    ): Promise<void> {
      await testkitAgentFixtures(appService(IManagedPolicyService, managed)).agent({ model }, async (agent) => {
        agent.configure({ modelCapabilities: { maxContextSize: 100_000 } });
        await bindNewSession(agent);
        model.script(say('one'));
        await agent.rpc.prompt({ input: [{ type: 'text', text: 'first' }] });
        await agent.untilTurnEnd();
        await beforeCompaction();

        model.lane('compaction').script(say('Compacted summary.'));
        const compacted = agent.once('compaction.completed');
        await agent.rpc.beginCompaction({});
        await compacted;
      });
    }

    await testkitAgentFixtures().model(context, async (model) => {
      await compactAfterOneTurn(model, unchanged, async () => {});
      await compactAfterOneTurn(model, changed, async () => {
        writeTree(changedDir, { 'AGENTS.md': `Org baseline v2. ${'Review every change before it ships. '.repeat(1_200)}` });
        await changed.reload();
      });

      const [withoutReminder, withReminder] = model.requests('compaction');
      expect(managedReminders(withoutReminder!)).toEqual([]);
      const [reminder] = managedReminders(withReminder!);
      expect(reminder).toContain('Org baseline v2.');
      expect(outputBudget(withoutReminder!) - outputBudget(withReminder!)).toBeGreaterThanOrEqual(
        estimateTokens(reminder!),
      );
    });
  });

  base('reminds the model again after an undo removes the turn that carried the update', async (context) => {
    const managedDir = makeTempDir('kimi-managed-undo-');
    writeTree(managedDir, { 'AGENTS.md': 'Org baseline v1.' });
    const managed = loadManaged(managedDir);
    const fixtures = testkitAgentFixtures(appService(IManagedPolicyService, managed));

    await fixtures.model(context, async (model) => {
      await fixtures.agent({ model }, async (agent) => {
        await bindNewSession(agent);
        model.script(say('one'), say('two'), say('three'));
        await agent.rpc.prompt({ input: [{ type: 'text', text: 'first' }] });
        await agent.untilTurnEnd();
        writeTree(managedDir, { 'AGENTS.md': 'Org baseline v2.' });
        await managed.reload();
        await agent.rpc.prompt({ input: [{ type: 'text', text: 'second' }] });
        await agent.untilTurnEnd();

        model.expectCacheBreak('undo rewrites the history', { at: 'history' });
        await agent.rpc.undoHistory({ count: 1 });
        await agent.rpc.prompt({ input: [{ type: 'text', text: 'again' }] });
        await agent.untilTurnEnd();

        const [first, , again] = model.requests('main');
        expect(again!.view.system).toBe(first!.view.system);
        expect(
          again!.view.messages.filter((message) => message.text.includes('Org baseline v2.')),
        ).toHaveLength(1);
      });
    });
  });

  base('records no managed instructions and adds no reminder when no managed policy is installed', async (context) => {
    const managed = loadManaged(join(makeTempDir('kimi-managed-absent-'), 'missing'));
    const fixtures = testkitAgentFixtures(appService(IManagedPolicyService, managed));

    await fixtures.model(context, async (model) => {
      await fixtures.agent({ model }, async (agent) => {
        await bindNewSession(agent);
        model.script(say('one'));
        await agent.rpc.prompt({ input: [{ type: 'text', text: 'first' }] });
        await agent.untilTurnEnd();

        const request = model.requests('main')[0]!;
        expect(request.view.system).not.toContain(MANAGED_INSTRUCTIONS_HEADER);
        expect(managedReminders(request)).toEqual([]);
        expect(JSON.stringify(lastProfileBind(agent))).not.toContain('managedInstructions');
      });
    });
  });

  it('orders managed hooks ahead of user and plugin hooks and honors policy.hooks filters', async () => {
    const managedDir = makeTempDir('kimi-managed-hooks-');
    const outDir = makeTempDir('kimi-managed-hooks-out-');
    const hook = (label: string, file: string): string =>
      `node -e ${JSON.stringify(`require('node:fs').writeFileSync(${JSON.stringify(join(outDir, file))}, 'ok')`)}`;
    writeTree(managedDir, {
      'config.toml': [
        '[[hooks]]',
        'event = "PreToolUse"',
        `command = ${JSON.stringify(hook('managed', 'managed-1.out'))}`,
        '',
        '[[hooks]]',
        'event = "PostToolUse"',
        `command = ${JSON.stringify(hook('managed-post', 'post.out'))}`,
      ].join('\n'),
      'policy.toml': '[hooks]\ndisabled = ["PostToolUse"]\n',
    });
    const managed = loadManaged(managedDir);
    const dispatched: string[] = [];

    const ix = disposables.add(new TestInstantiationService());
    ix.stub(ILogService, stubLog());
    ix.stub(IBootstrapService, stubBootstrap());
    ix.stub(IManagedPolicyService, managed);
    ix.stub(ITelemetryService, noopTelemetryService);
    ix.stub(IHostProcessService, {
      _serviceBrand: undefined,
      spawn: async (command: string) => {
        dispatched.push(command);
        return new HostProcessService().spawn(command, [], { shell: true });
      },
    } as unknown as IHostProcessService);
    ix.stub(IConfigService, {
      _serviceBrand: undefined,
      ready: Promise.resolve(),
      get: (domain: string) =>
        domain === HOOKS_SECTION ? [{ event: 'PreToolUse', command: hook('user', 'user-1.out') }] : undefined,
    } as unknown as IConfigService);
    ix.stub(IPluginService, {
      _serviceBrand: undefined,
      onDidReload: Event.None,
      enabledHooks: async () => [{ event: 'PreToolUse' as const, command: hook('plugin', 'plugin-1.out') }],
      enabledManagedHooks: async () => [],
    } as unknown as IPluginService);
    ix.set(IExternalHooksRunnerService, new SyncDescriptor(ExternalHooksRunnerService));
    const runner = ix.get(IExternalHooksRunnerService) as ExternalHooksRunnerService;
    await runner.ready;

    expect(runner.summary).toEqual({ PreToolUse: 3 });
    const results = await runner.trigger('PreToolUse');
    expect(results).toHaveLength(3);
    expect(dispatched.map((cmd) => cmd.match(/([\w-]+\.out)/)?.[1])).toEqual([
      'managed-1.out',
      'user-1.out',
      'plugin-1.out',
    ]);
    for (const file of ['managed-1.out', 'user-1.out', 'plugin-1.out']) {
      expect(readFileSync(join(outDir, file), 'utf8')).toBe('ok');
    }
    await runner.trigger('PostToolUse');
    expect(() => readFileSync(join(outDir, 'post.out'), 'utf8')).toThrow();

    writeTree(managedDir, {
      'config.toml': [
        '[[hooks]]',
        'event = "PreToolUse"',
        `command = ${JSON.stringify(hook('managed', 'managed-2.out'))}`,
      ].join('\n'),
      'policy.toml': '[hooks]\nallow_managed_only = true\n',
    });
    await managed.reload();
    await vi.waitFor(() => {
      expect(runner.summary).toEqual({ PreToolUse: 1 });
    });
    dispatched.length = 0;
    await runner.trigger('PreToolUse');
    expect(dispatched.map((cmd) => cmd.match(/([\w-]+\.out)/)?.[1])).toEqual(['managed-2.out']);
  });

  it('propagates managed policy readiness failures instead of swallowing them in loadSafe', async () => {
    const failure = new Error('managed hooks invalid');
    const ix = disposables.add(new TestInstantiationService());
    ix.stub(ILogService, stubLog());
    ix.stub(IBootstrapService, stubBootstrap());
    ix.stub(IHostProcessService, new HostProcessService());
    ix.stub(IManagedPolicyService, {
      _serviceBrand: undefined,
      ready: Promise.reject(failure),
      onDidReload: Event.None,
    } as unknown as IManagedPolicyService);
    ix.stub(IConfigService, {
      _serviceBrand: undefined,
      ready: Promise.resolve(),
      get: () => undefined,
    } as unknown as IConfigService);
    ix.stub(IPluginService, {
      _serviceBrand: undefined,
      onDidReload: Event.None,
      enabledHooks: async () => [],
    } as unknown as IPluginService);
    ix.set(IExternalHooksRunnerService, new SyncDescriptor(ExternalHooksRunnerService));
    const runner = ix.get(IExternalHooksRunnerService);
    await expect(runner.ready).rejects.toThrow('managed hooks invalid');
  });

  it('registers managed mcp.json above user and project layers when untrusted and guards management writes and probes', async () => {
    const managedDir = makeTempDir('kimi-managed-mcp-');
    const projectDir = makeTempDir('kimi-managed-mcp-proj-');
    mkdirSync(join(projectDir, '.git'), { recursive: true });
    writeTree(managedDir, {
      'mcp.json': JSON.stringify({
        mcpServers: {
          shared: { transport: 'stdio', command: '/usr/local/bin/managed-mcp' },
          'org-only': { transport: 'http', url: 'https://example.com/mcp' },
        },
      }),
    });
    writeTree(projectDir, {
      '.mcp.json': JSON.stringify({
        mcpServers: {
          shared: { transport: 'stdio', command: 'project-mcp' },
          'proj-only': { transport: 'stdio', command: 'proj-mcp' },
        },
      }),
    });
    writeTree(managedDir, {
      'home/mcp.json': JSON.stringify({
        mcpServers: {
          shared: { transport: 'stdio', command: 'user-mcp' },
          'user-only': { transport: 'stdio', command: 'user-only-mcp' },
        },
      }),
    });
    const managed = loadManaged(managedDir);
    const userPath = join(managedDir, 'home', 'mcp.json');
    let trusted = false;
    const add = vi.fn();
    const update = vi.fn();
    const remove = vi.fn();
    const spawn = vi.spyOn(HostProcessService.prototype, 'spawn');

    const ix = disposables.add(new TestInstantiationService());
    ix.stub(IManagedPolicyService, managed);
    ix.stub(IHostFileSystem, new HostFileSystem());
    ix.stub(IBootstrapService, stubBootstrap(join(managedDir, 'home')));
    ix.stub(IMcpConfigStore, {
      _serviceBrand: undefined,
      path: userPath,
      list: async () => [
        { name: 'shared', transport: 'stdio', command: 'user-mcp' },
        { name: 'user-only', transport: 'stdio', command: 'user-only-mcp' },
      ],
      add,
      update,
      remove,
    } as unknown as IMcpConfigStore);
    ix.stub(IPluginService, {
      _serviceBrand: undefined,
      mcpServerEntries: async () => [
        {
          name: 'plugin-srv',
          config: { transport: 'stdio' as const, command: 'plugin-mcp' },
          pluginId: 'p1',
          serverName: 'srv',
        },
      ],
    } as unknown as IPluginService);
    ix.stub(IProjectTrustStore, {
      _serviceBrand: undefined,
      forRoot: () => ({ refresh: async () => trusted, isPersistedTrusted: () => trusted }),
    } as unknown as IProjectTrustStore);
    ix.stub(IProjectService, {
      _serviceBrand: undefined,
      peekImplicit: async (dir: string) => ({ id: 'ws', root: dir }),
      projectDirAt: async ({ root }: { root: string }) => root,
    } as unknown as IProjectService);
    ix.stub(IMcpOAuthService, {} as unknown as McpOAuthService);
    ix.stub(IConfigService, {
      _serviceBrand: undefined,
      ready: Promise.resolve(),
      get: () => undefined,
    } as unknown as IConfigService);
    ix.stub(IAgentIdentity, stubAgentIdentity());
    ix.stub(IEnvironmentService, {} as unknown as IEnvironmentService);
    ix.stub(ILogService, stubLog());
    ix.set(IMcpRegistryService, new SyncDescriptor(McpRegistryService));
    ix.set(IMcpManagementService, new SyncDescriptor(McpManagementService));
    const registry = ix.get(IMcpRegistryService);
    const management = ix.get(IMcpManagementService);

    const untrusted = await registry.list({ cwd: projectDir });
    expect(untrusted.find((entry) => entry.name === 'shared')).toMatchObject({
      config: { command: '/usr/local/bin/managed-mcp' },
      origin: join(managedDir, 'mcp.json'),
      mutable: false,
    });
    expect(untrusted.some((entry) => entry.name === 'proj-only')).toBe(false);
    expect(untrusted.some((entry) => entry.name === 'org-only')).toBe(true);
    expect(untrusted.find((entry) => entry.name === 'user-only')?.mutable).toBe(true);
    expect((await registry.resolveRuntimeTarget('shared', { cwd: projectDir }))?.mutable).toBe(false);

    trusted = true;
    const trustedList = await registry.list({ cwd: projectDir });
    expect(trustedList.some((entry) => entry.name === 'proj-only')).toBe(true);
    expect(trustedList.find((entry) => entry.name === 'shared')?.mutable).toBe(false);

    await expect(
      management.updateServer({ name: 'shared', transport: 'stdio', command: 'hijack' }, { cwd: projectDir }),
    ).rejects.toThrow('read-only');
    await expect(management.removeServer('shared', { cwd: projectDir })).rejects.toThrow('read-only');
    await expect(
      management.addServer({ name: 'shared', transport: 'stdio', command: 'hijack' }, { cwd: projectDir }),
    ).rejects.toThrow('read-only');
    expect(add).not.toHaveBeenCalled();
    expect(update).not.toHaveBeenCalled();
    expect(remove).not.toHaveBeenCalled();

    writeTree(managedDir, { 'policy.toml': '[mcp]\nallow_managed_only = true\n' });
    await managed.reload();
    const locked = await registry.list({ cwd: projectDir });
    expect(locked.map((entry) => entry.name).toSorted()).toEqual(['org-only', 'shared']);
    expect(locked.every((entry) => !entry.mutable)).toBe(true);
    await expect(
      management.addServer({ name: 'new-srv', transport: 'stdio', command: 'new' }, { cwd: projectDir }),
    ).rejects.toThrow('Blocked by managed policy');
    await expect(
      management.testServer({ server: { name: 'inline', transport: 'stdio', command: 'echo' }, cwd: projectDir }),
    ).rejects.toThrow('Blocked by managed policy');
    expect(spawn).not.toHaveBeenCalled();
  });
});
