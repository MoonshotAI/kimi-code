import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';

import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { Service } from '@moonshot-ai/agent-core-v2/_base/di/service';
import { CommandContribution } from '@moonshot-ai/agent-core-v2/agent/command/commandContribution';
import { ToolResultEvent } from '@moonshot-ai/agent-core-v2/agent/toolExecutor/toolExecutorEvents';
import { IBootstrapService } from '@moonshot-ai/agent-core-v2/app/bootstrap/bootstrap';
import { IEventBus, ISessionEventBus } from '@moonshot-ai/agent-core-v2/app/event/eventBus';
import type { EventBusService } from '@moonshot-ai/agent-core-v2/app/event/eventBusService';
import { IFeatureManager } from '@moonshot-ai/agent-core-v2/app/feature/featureManager';
import { getLiveSessionById } from '@moonshot-ai/agent-core-v2/app/sessionManager/sessionLookup';
import { ITelemetryService } from '@moonshot-ai/agent-core-v2/app/telemetry/telemetry';
import { IAgentLoopService } from '@moonshot-ai/agent-core-v2/agent/loop/loop';
import { ISessionSkillCatalog } from '@moonshot-ai/agent-core-v2/features/skill/session/skillCatalog';
import { IAgentLifecycleService } from '@moonshot-ai/agent-core-v2/session/agentLifecycle/agentLifecycle';
import { IWireService } from '@moonshot-ai/agent-core-v2/wire/wire';
import { streamLlmRequest } from '@moonshot-ai/core/llm/stream';
import { LOOP_EMITTED_TYPES } from '@moonshot-ai/core/loop/index';
import { createModelCatalog, startModelCatalog } from '@moonshot-ai/testkit/services';
import { deferred, slashPathOf } from '@moonshot-ai/testkit/fixtures';
import {
  askUserQuestion,
  bash,
  call,
  createFakeModel,
  held,
  reply,
  say,
  think,
  write,
  type FakeModel,
  type ScriptedStep,
} from '@moonshot-ai/testkit/model';
import {
  resetModelsDevUpstreamForTest,
  setModelsDevUpstreamForTest,
} from '@moonshot-ai/agent-core-v2/features/providerCatalog/config/modelsDevUpstream';

import type { Klient } from '../../src/index.js';
import type { KlientChannel } from '../../src/core/channel.js';
import type { TestEngine } from './engine.js';
import { IProviderCatalogService } from '@moonshot-ai/agent-core-v2/features/providerCatalog/catalog/providerCatalogService';

export interface KlientConformanceTarget {
  readonly klient: Klient;
  readonly app: TestEngine['app'];
  readonly call: KlientChannel['call'];
  readonly stream: KlientChannel['stream'];
  readonly listen: KlientChannel['listen'];
  cleanup(): Promise<void>;
}

async function createConfSkillWorkDir(prefix: string): Promise<string> {
  const workDir = await mkdtemp(join(tmpdir(), prefix));
  const skillDir = join(workDir, '.kimi-code', 'skills', 'conf-skill');
  await mkdir(skillDir, { recursive: true });
  await writeFile(
    join(skillDir, 'SKILL.md'),
    '---\nname: conf-skill\ndescription: conformance fixture skill\n---\n\n# Conf body\n',
  );
  return workDir;
}

async function waitFor(predicate: () => boolean, timeoutMs: number): Promise<void> {
  const start = Date.now();
  while (Date.now() - start < timeoutMs) {
    if (predicate()) return;
    await new Promise((resolve) => {
      setTimeout(resolve, 25);
    });
  }
  throw new Error(`waitFor timed out after ${timeoutMs}ms`);
}

async function startScriptedEventsSession(
  target: KlientConformanceTarget,
  modelId: string,
  script: readonly ScriptedStep[],
  workDir: string = process.cwd(),
): Promise<{ readonly model: FakeModel; readonly sessionId: string }> {
  await target.klient.global.kosong.addProvider({
    id: modelId,
    model: modelId,
    protocol: 'openai',
    baseUrl: 'http://127.0.0.1:1',
    auth: { method: 'api-key', apiKey: 'conf-key' },
    maxContextSize: 128_000,
  });
  const model = createFakeModel();
  model.route(modelId, () => true).script(...script);
  vi.stubGlobal('fetch', model.fetch);
  const created = await target.klient.global.sessions.create({ workDir });
  const agent = target.klient.session(created.id).agent('main');
  await agent.setModel(modelId);
  return { model, sessionId: created.id };
}

async function closeScriptedEventsSession(
  target: KlientConformanceTarget,
  modelId: string,
  model: FakeModel,
  sessionId: string,
): Promise<void> {
  vi.unstubAllGlobals();
  await model.close();
  await target.klient.session(sessionId).close();
  await target.klient.global.kosong.removeProvider(modelId);
}

function recordAgentEvents(
  agent: ReturnType<ReturnType<Klient['session']>['agent']>,
  errors: Error[],
): { readonly seen: Array<Record<string, unknown>>; readonly dispose: () => void } {
  const seen: Array<Record<string, unknown>> = [];
  const subs = [
    agent.events.onError((error) => errors.push(error)),
    ...LOOP_EMITTED_TYPES.map((type) =>
      agent.events.on(type, (event) => {
        seen.push(event as unknown as Record<string, unknown>);
      }),
    ),
  ];
  return {
    seen,
    dispose: () => {
      for (const sub of subs) sub.dispose();
    },
  };
}

function partDeltasOf(seen: readonly Record<string, unknown>[], partType: 'text' | 'think'): unknown[] {
  return seen
    .filter((event) => event['type'] === 'llm.delta.part')
    .map((event) => event['part'] as { type: string; text?: string; think?: string })
    .filter((part) => part.type === partType)
    .map((part) => (partType === 'text' ? part.text : part.think));
}

function toolArgumentDeltasOf(seen: readonly Record<string, unknown>[]): Array<Record<string, unknown>> {
  return seen
    .filter((event) => event['type'] === 'llm.delta.part')
    .map((event) => event['part'] as Record<string, unknown>)
    .filter((part) => part['type'] === 'function' || part['type'] === 'tool_call_part')
    .map((part) => ({
      ...part,
      toolCallId: part['id'] ?? part['toolCallId'],
      argumentsPart: part['arguments'] ?? part['argumentsPart'],
    }));
}

function mainAgentLoop(target: KlientConformanceTarget, sessionId: string): IAgentLoopService {
  const live = getLiveSessionById(target.app.accessor, sessionId)!;
  return live.accessor.get(IAgentLifecycleService).handleOf('main')!.accessor.get(IAgentLoopService);
}

async function settleTurnEvents(
  loop: IAgentLoopService,
  seen: readonly Record<string, unknown>[],
): Promise<void> {
  await loop.settled();
  await waitFor(() => seen.some((event) => event['type'] === 'turn.ended'), 5_000);
}

async function modelSections(config: Klient['global']['config']): Promise<Record<string, unknown>> {
  const domains = ['providers', 'providerRegistries', 'models', 'defaultModel', 'defaultProvider', 'thinking'];
  return Object.fromEntries(
    await Promise.all(domains.map(async (domain) => [domain, (await config.inspect(domain)).userValue])),
  );
}

export function defineKlientConformance(
  transport: string,
  makeTarget: () => Promise<KlientConformanceTarget>,
): void {
  describe(`klient conformance: ${transport}`, () => {
    let target: KlientConformanceTarget;

    beforeAll(async () => {
      target = await makeTarget();
    });

    afterAll(async () => {
      await target.cleanup();
    });

    it('env() aggregates the host snapshot', async () => {
      const env = await target.klient.global.env();
      expect(env.platform).toBe(process.platform);
      expect(env.homeDir.length).toBeGreaterThan(0);
      expect(env.clientVersion.length).toBeGreaterThan(0);
    });

    it('workspaces round-trip through resolve/get/update/list/delete', async () => {
      const root = await mkdtemp(join(tmpdir(), 'klient-workspace-root-'));
      const additionalDir = await mkdtemp(join(tmpdir(), 'klient-workspace-extra-'));
      try {
        const workspaces = target.klient.global.workspaces;
        const created = await workspaces.resolveImplicit(root);
        expect(created).toMatchObject({ root: slashPathOf(root), kind: 'implicit' });

        const fetched = await workspaces.get(created.id);
        expect(fetched).toEqual(created);

        const updated = await workspaces.update({ id: created.id, patch: { name: 'conformance-2' } });
        expect(updated?.name).toBe('conformance-2');

        const withAdditionalDirs = await workspaces.update({
          id: created.id,
          patch: { additionalDirs: [additionalDir] },
        });
        expect(withAdditionalDirs?.additionalDirs).toEqual([slashPathOf(additionalDir)]);

        const cleared = await workspaces.update({
          id: created.id,
          patch: { additionalDirs: [] },
        });
        expect(cleared?.additionalDirs).toEqual([]);

        const list = await workspaces.list();
        expect(list.some((w) => w.id === created.id)).toBe(true);

        await workspaces.delete(created.id);
        expect(await workspaces.get(created.id)).toBeUndefined();
      } finally {
        await rm(root, { recursive: true, force: true });
        await rm(additionalDir, { recursive: true, force: true });
      }
    });

    it('sessions index responds with a page shape', async () => {
      const page = await target.klient.global.sessions.list({});
      expect(Array.isArray(page.items)).toBe(true);
      const count = await target.klient.global.sessions.countActive(['no-such-workspace']);
      expect(typeof count).toBe('number');
    });

    it('creates a titled session through implicit workspace materialization', async () => {
      const renamed: Record<string, unknown>[] = [];
      const telemetrySub = target.app.accessor.get(ITelemetryService).addAppender({
        track: (record) => {
          if (record.event === 'session_renamed') renamed.push({ ...record.properties });
        },
      });
      const created = await target.klient.global.sessions.create({
        workDir: process.cwd(),
        title: 'conformance session',
      });

      try {
        expect(created).toMatchObject({
          title: 'conformance session',
          titleKind: 'custom',
          cwd: slashPathOf(process.cwd()),
          archived: false,
        });
        expect(created.id.length).toBeGreaterThan(0);
        expect(renamed).toEqual([]);
        expect(await target.klient.global.sessions.get(created.id)).toMatchObject({
          id: created.id,
          title: 'conformance session',
        });
        const context = await target.klient.session(created.id).agent('main').getContext();
        expect(context.history).toEqual([]);
        expect(typeof context.tokenCount).toBe('number');
        await target.klient.session(created.id).setTitle('renamed conformance session');
        expect(renamed).toEqual([{ sessionId: created.id }]);
      } finally {
        telemetrySub.dispose();
        await target.klient.session(created.id).close();
      }
    });

    it('session createChild tags child markers while fork stays untagged', async () => {
      const parent = await target.klient.global.sessions.create({
        workDir: process.cwd(),
        title: 'conformance parent',
      });
      try {
        const parentHandle = getLiveSessionById(target.app.accessor, parent.id)!;
        const main = await parentHandle.accessor
          .get(IAgentLifecycleService)
          .create({ agentId: 'main' });
        const mainHandle = parentHandle.accessor.get(IAgentLifecycleService).handleOf(main.agentId)!;
        const loop = mainHandle.accessor.get(IAgentLoopService);
        loop.submit({
          role: 'user',
          content: [{ type: 'text', text: 'fork through this turn' }],
          attributes: { origin: { kind: 'user' } },
        });
        await loop.settled();
        await mainHandle.accessor.get(IWireService).flush();

        const child = await target.klient.session(parent.id).createChild();
        try {
          expect(child.custom?.['parent_session_id']).toBe(parent.id);
          expect(child.custom?.['child_session_kind']).toBe('child');
          expect(child.title).toBe('Child: conformance parent');
        } finally {
          await target.klient.session(child.id).close();
        }
        const forked = await target.klient.session(parent.id).fork({ turnIndex: 0 });
        try {
          expect(forked.custom?.['parent_session_id']).toBeUndefined();
          expect(forked.custom?.['child_session_kind']).toBeUndefined();
          expect(forked.lastPrompt).toBe('fork through this turn');
        } finally {
          await target.klient.session(forked.id).close();
        }
      } finally {
        await target.klient.session(parent.id).close();
      }
    });

    it('session skills.list returns the workspace skills as summaries', async () => {
      const workDir = await mkdtemp(join(tmpdir(), 'klient-conf-skills-'));
      try {
        await mkdir(join(workDir, '.kimi-code', 'skills', 'conf-skill'), { recursive: true });
        await writeFile(
          join(workDir, '.kimi-code', 'skills', 'conf-skill', 'SKILL.md'),
          '---\nname: conf-skill\ndescription: conformance fixture skill\n---\n\n# Conf\n',
        );
        const created = await target.klient.global.sessions.create({ workDir });
        try {
          const skills = await target.klient.session(created.id).skills.list();
          expect(skills.find((skill) => skill.name === 'conf-skill')).toMatchObject({
            name: 'conf-skill',
            description: 'conformance fixture skill',
            source: 'project',
          });
        } finally {
          await target.klient.session(created.id).close();
        }
      } finally {
        await rm(workDir, { recursive: true, force: true });
      }
    });

    it('stops a skill prompt by prompt id while the session skill catalog is still loading without queueing it', async () => {
      const workDir = await createConfSkillWorkDir('klient-conf-skill-cancel-');
      try {
        const created = await target.klient.global.sessions.create({ workDir });
        try {
          const agent = target.klient.session(created.id).agent('main');
          await agent.getContext();
          const live = getLiveSessionById(target.app.accessor, created.id)!;
          const catalog = live.accessor.get(ISessionSkillCatalog);
          await catalog.ready;
          const loaded = catalog.ready;
          const entered = deferred();
          const release = deferred();
          Object.defineProperty(catalog, 'ready', {
            get: () => {
              entered.resolve();
              return release.promise;
            },
            configurable: true,
          });
          try {
            const launching = agent.promptWithSkills({
              input: [{ type: 'text', text: 'Run the fixture skill.' }],
              skills: [{ name: 'conf-skill' }],
              promptId: 'conf-skill-cancelled',
            });
            await entered.promise;
            await agent.cancel({ promptId: 'conf-skill-cancelled' });
            release.resolve();
            await expect(launching).rejects.toThrow();
            const loop = live.accessor.get(IAgentLifecycleService).handleOf('main')!.accessor.get(IAgentLoopService);
            expect(loop.promptSnapshot('conf-skill-cancelled')).toBeUndefined();
          } finally {
            release.resolve();
            Object.defineProperty(catalog, 'ready', { value: loaded, configurable: true, writable: true });
          }
        } finally {
          await target.klient.session(created.id).close();
        }
      } finally {
        await rm(workDir, { recursive: true, force: true });
      }
    });

    it('promptWithSkills submits skills, args, and steerIfActive on every transport', async () => {
      const workDir = await mkdtemp(join(tmpdir(), 'klient-conf-skill-submit-'));
      try {
        await mkdir(join(workDir, '.kimi-code', 'skills', 'conf-skill'), { recursive: true });
        await writeFile(
          join(workDir, '.kimi-code', 'skills', 'conf-skill', 'SKILL.md'),
          '---\nname: conf-skill\ndescription: conformance fixture skill\n---\n\n# Conf body\n',
        );
        const created = await target.klient.global.sessions.create({ workDir });
        try {
          const agent = target.klient.session(created.id).agent('main');

          await expect(
            agent.promptWithSkills({
              input: [{ type: 'text', text: 'Run the fixture skill.' }],
              skills: [{ name: 'missing-skill' }],
            }),
          ).rejects.toThrow(/not found/i);

          const launched = await agent.promptWithSkills({
            input: [{ type: 'text', text: 'Run the fixture skill.' }],
            skills: [{ name: 'conf-skill', args: 'src/app.ts' }],
            steerIfActive: true,
          });
          expect(launched).toMatchObject({ state: 'running', steered: false });
          expect(launched).not.toHaveProperty('turn_id');
          expect(launched.prompt_id.length).toBeGreaterThan(0);
          expect(launched.created_at.length).toBeGreaterThan(0);

          await vi.waitFor(async () => {
            const { history } = await agent.getContext();
            const bundled = history.find(
              (message) => message.role === 'user' && message.origin?.kind === 'user',
            );
            expect(bundled?.origin).toMatchObject({
              kind: 'user',
              skillActivations: [{ skillName: 'conf-skill', skillArgs: 'src/app.ts' }],
            });
            const texts = bundled?.content
              .filter((part) => part.type === 'text')
              .map((part) => part.text);
            expect(texts?.[0]).toContain('# Conf body');
            expect(texts?.[0]).toContain('ARGUMENTS: src/app.ts');
            expect(texts?.[1]).toBe('Run the fixture skill.');
          });
        } finally {
          await target.klient.session(created.id).close();
        }
      } finally {
        await rm(workDir, { recursive: true, force: true });
      }
    });

    it('providers.set/get/delete works and emits kosong.providers.changed', async () => {
      const events: Array<{
        added: readonly string[];
        removed: readonly string[];
        changed: readonly string[];
      }> = [];
      const errors: Error[] = [];
      target.klient.events.onError((error) => {
        errors.push(error);
      });
      const sub = target.klient.events.on('kosong.providers.changed', (event) => {
        events.push(event);
      });
      await new Promise((resolve) => {
        setTimeout(resolve, 300);
      });

      const name = '__klient_conformance__';
      try {
        await target.call({}, 'providerService', 'set', [
          name,
          { type: 'openai', apiKey: 'conf-key' },
        ]);
        await expect(target.call({}, 'providerService', 'get', [name])).resolves.toMatchObject({
          type: 'openai',
          apiKey: 'conf-key',
        });
        const configured = (await target.call({}, 'providerService', 'list', [])) as Record<
          string,
          unknown
        >;
        expect(configured[name]).toMatchObject({ type: 'openai', apiKey: 'conf-key' });
        const got = (await target.call({}, 'modelResolver', 'getProvider', [name])) as {
          has_api_key: boolean;
        };
        expect(got.has_api_key).toBe(true);

        await waitFor(
          () => events.some((event) => [...event.added, ...event.changed].includes(name)),
          5_000,
        );
      } finally {
        await target.call({}, 'providerService', 'delete', [name]);
        sub.dispose();
      }
      await expect(target.call({}, 'providerService', 'get', [name])).resolves.toBeUndefined();
      expect(errors).toEqual([]);
    });

    it('config reads respond', async () => {
      const all = await target.klient.global.config.getAll();
      expect(typeof all).toBe('object');
      expect(Array.isArray(await target.klient.global.config.diagnostics())).toBe(true);
    });

    it('config.diagnosticsChanged reports a section that breaks, the list once it is fixed, and stops after dispose', async () => {
      const config = target.klient.global.config;
      const configPath = target.app.accessor.get(IBootstrapService).configPath;
      const original = await readFile(configPath, 'utf8').catch(() => '');
      expect(original).not.toContain('[permission]');
      const baseline = await config.diagnostics();
      const broken = `${original}\n[permission]\nrules = "deny everything"\n`;
      const warning = {
        domain: 'permission',
        severity: 'warning',
        message: 'Ignored invalid config section [permission]: rules[0]: Invalid input: expected object, received string',
      };
      const seen: (readonly unknown[])[] = [];
      const kept: (readonly unknown[])[] = [];
      const sub = target.klient.events.on('config.diagnosticsChanged', (diagnostics) => {
        seen.push(diagnostics);
      });
      const keptSub = target.klient.events.on('config.diagnosticsChanged', (diagnostics) => {
        kept.push(diagnostics);
      });
      try {
        await writeFile(configPath, broken);
        await config.reload();
        await waitFor(() => seen.some((list) => list.some((item) => JSON.stringify(item) === JSON.stringify(warning))), 5_000);

        await writeFile(configPath, original);
        await config.reload();
        await waitFor(() => JSON.stringify(seen.at(-1)) === JSON.stringify(baseline), 5_000);

        sub.dispose();
        const seenBeforeDispose = seen.length;
        const keptBeforeBreak = kept.length;
        await writeFile(configPath, broken);
        await config.reload();
        await waitFor(() => kept.length > keptBeforeBreak, 5_000);
        expect(seen).toHaveLength(seenBeforeDispose);
      } finally {
        sub.dispose();
        keptSub.dispose();
        await writeFile(configPath, original);
        await config.reload();
      }
      expect(await config.diagnostics()).toEqual(baseline);
    });

    it('config replaceSections writes several domains and clears undefined ones', async () => {
      const config = target.klient.global.config;
      const beforeProviders = await config.inspect<Record<string, unknown>>('providers');
      const beforeModels = await config.inspect<Record<string, unknown>>('models');
      try {
        await config.replaceSections({
          sections: {
            providers: {
              ...beforeProviders.userValue,
              'conf-provider': { type: 'openai', baseUrl: 'http://127.0.0.1:1', apiKey: 'k' },
            },
            models: {
              ...beforeModels.userValue,
              'conf-provider/m1': { provider: 'conf-provider', model: 'm1', maxContextSize: 100 },
            },
            defaultModel: 'conf-provider/m1',
          },
        });
        expect((await config.inspect<string>('defaultModel')).userValue).toBe('conf-provider/m1');

        await config.replaceSections({ sections: { defaultModel: undefined } });
        expect((await config.inspect<string>('defaultModel')).userValue).toBeUndefined();
        const providers = await config.inspect<Record<string, unknown>>('providers');
        expect(providers.userValue?.['conf-provider']).toBeDefined();
      } finally {
        await config.replaceSections({
          sections: { providers: beforeProviders.userValue, models: beforeModels.userValue },
        });
      }
    });

    it('keeps a registry credential edited while the registry response is in flight', async () => {
      const { config, kosong } = target.klient.global;
      const before = await modelSections(config);
      const catalog = createModelCatalog();
      const url = catalog.url;
      const baseUrl = 'https://owned.example.test/v1';
      catalog.providers({
        owned: { id: 'owned', name: 'Owned', type: 'openai', api: baseUrl, models: { m1: { id: 'm1' } } },
      });
      try {
        await config.replaceSections({
          sections: {
            providerRegistries: { owned: { url, apiKey: 'first-example-key' } },
            providers: { owned: { type: 'openai', baseUrl, registry: 'owned' } },
            models: {},
            defaultModel: undefined,
            defaultProvider: undefined,
            thinking: undefined,
          },
        });
        setModelsDevUpstreamForTest({
          fetchImpl: async (input, init) => {
            await config.set({
              domain: 'providerRegistries',
              patch: { owned: { apiKey: 'second-example-key' } },
            });
            return catalog.fetch(input, init);
          },
        });
        await kosong.importCustomRegistry({ url, setDefaultWhenUnset: false });
        catalog.verify();
        await config.reload();
        const registries = await config.inspect<Record<string, { apiKey?: string }>>('providerRegistries');
        expect(registries.userValue?.['owned']?.apiKey).toBe('second-example-key');
      } finally {
        resetModelsDevUpstreamForTest();
        await catalog.close();
        await config.replaceSections({ sections: before });
      }
    });

    it('kosong.model.retired names the retired model and its declared replacement', async () => {
      const { config, kosong } = target.klient.global;
      const before = await modelSections(config);
      const catalog = await startModelCatalog();
      const baseUrl = 'https://retiring.example.test/v1';
      catalog.providers({
        retiring: { id: 'retiring', name: 'Retiring', type: 'openai', api: baseUrl, models: { next: { id: 'next' } } },
      });
      const retired: unknown[] = [];
      const errors: Error[] = [];
      const subscriptions = [
        target.klient.events.on('kosong.model.retired', (event) => retired.push(event)),
        target.klient.events.onError((error) => errors.push(error)),
      ];
      try {
        await config.replaceSections({
          sections: {
            providerRegistries: { retiring: { url: catalog.url, apiKey: 'example-key' } },
            providers: { retiring: { type: 'openai', baseUrl, registry: 'retiring' } },
            models: {
              'retiring/old': {
                provider: 'retiring', model: 'old', maxContextSize: 1000, displayName: 'Old Model', upgrade: { model: 'retiring/next', migrationMarkdown: 'Use next' },
              },
              'retiring/next': { provider: 'retiring', model: 'next', maxContextSize: 1000 },
            },
            defaultModel: 'retiring/old',
            defaultProvider: undefined,
            thinking: undefined,
          },
        });
        await kosong.refreshProviders({ scope: 'all' });
        await vi.waitFor(() => {
          expect(retired).toEqual([{ from: 'retiring/old', to: 'retiring/next', fromDisplayName: 'Old Model' }]);
        }, { timeout: 5_000 });
        expect(errors).toEqual([]);
      } finally {
        for (const subscription of subscriptions) subscription.dispose();
        await catalog.close();
        await config.replaceSections({ sections: before });
      }
    });

    it('hostFs.home() returns the host home and recent roots', async () => {
      const home = await target.klient.global.hostFs.home();
      expect(home.home.length).toBeGreaterThan(0);
      expect(Array.isArray(home.recent_roots)).toBe(true);

      const browse = await target.klient.global.hostFs.browse(home.home);
      expect(browse.path).toBe(home.home);
      expect(Array.isArray(browse.entries)).toBe(true);
    });

    it('files save/get/delete round-trips bytes through the file store', async () => {
      const files = target.klient.global.files;
      const bytes = new Uint8Array([0, 1, 127, 128, 254, 255]);
      const meta = await files.save({
        data: bytes,
        filename: 'conformance.bin',
        mimeType: 'application/octet-stream',
        expiresInSec: 3600,
      });
      expect(meta.id.startsWith('f_')).toBe(true);
      expect(meta.name).toBe('conformance.bin');
      expect(meta.media_type).toBe('application/octet-stream');
      expect(meta.size).toBe(bytes.length);
      expect(typeof meta.expires_at).toBe('string');

      const downloaded = await files.get(meta.id);
      expect(downloaded.meta).toEqual(meta);
      expect([...downloaded.data]).toEqual([...bytes]);

      await files.delete(meta.id);
      await expect(files.get(meta.id)).rejects.toMatchObject({ name: 'RPCError', code: 40404 });
    });

    it('kosong lists models/providers and preserves generation contracts', async () => {
      const kosong = target.klient.global.kosong;
      expect(Array.isArray(await target.call({}, 'modelResolver', 'listModels', []))).toBe(true);
      expect(Array.isArray(await target.call({}, 'modelResolver', 'listProviders', []))).toBe(true);

      const events: Array<{
        added: readonly string[];
        removed: readonly string[];
        changed: readonly string[];
      }> = [];
      const sub = target.klient.events.on('kosong.models.changed', (event) => {
        events.push(event);
      });
      await new Promise((resolve) => {
        setTimeout(resolve, 300);
      });

      const id = '__klient_conformance__';
      try {
        await kosong.addProvider({
          id,
          model: 'conf-model',
          protocol: 'openai',
          baseUrl: 'http://127.0.0.1:1',
          auth: { method: 'api-key', apiKey: 'conf-key' },
        });

        await waitFor(
          () => events.some((event) => [...event.added, ...event.changed].includes(id)),
          5_000,
        );
      } finally {
        await kosong.removeProvider(id);
        sub.dispose();
      }

      const kimiId = '__klient_kimi_thinking__';
      const kimiProviderId = '__klient_kimi_provider__';
      await kosong.addProvider(kimiProviderId, {
        type: 'kimi',
        baseUrl: 'https://example.test/v1',
        auth: { method: 'api-key', apiKey: 'conf-key' },
      });
      const catalog = target.app.accessor.get(IProviderCatalogService);
      const previousDefaultModel = catalog.getDefaultModelId();
      await target.call({}, 'modelService', 'set', [
        kimiId,
        {
          provider: kimiProviderId,
          model: 'conf-kimi',
          maxContextSize: 4096,
          capabilities: ['thinking'],
          supportEfforts: ['low', 'high'],
          defaultEffort: 'high',
        },
      ]);
      await expect(target.call({}, 'modelService', 'get', [kimiId])).resolves.toMatchObject({
        provider: kimiProviderId,
        model: 'conf-kimi',
      });
      const configuredModels = (await target.call({}, 'modelService', 'list', [])) as Record<
        string,
        unknown
      >;
      expect(configuredModels[kimiId]).toMatchObject({ provider: kimiProviderId, model: 'conf-kimi' });
      await expect(
        target.call({}, 'modelResolver', 'setDefaultModel', [kimiId]),
      ).resolves.toMatchObject({ default_model: kimiId });
      const model = createFakeModel();
      model.route('kosong', () => true).script(say('ok'), say('ok'), say('ok'), say('ok'));
      vi.stubGlobal('fetch', model.fetch);
      const consume = async (stream: AsyncIterable<unknown>): Promise<unknown[]> => {
        const events: unknown[] = [];
        for await (const event of stream) events.push(event);
        expect(events).toContainEqual(expect.objectContaining({ type: 'llm.ended' }));
        return events;
      };
      const publicInput = {
        systemPrompt: '',
        tools: [],
        messages: [
          {
            role: 'user' as const,
            content: [
              { type: 'text' as const, text: 'hi' },
              {
                type: 'image_url' as const,
                imageUrl: { url: 'data:image/png;base64,QUJD', id: 'image-1' },
              },
            ],
          },
        ],
      };
      const coreInput = {
        systemPrompt: '',
        tools: [],
        messages: [
          {
            role: 'user' as const,
            content: [
              { type: 'text' as const, text: 'hi' },
              {
                type: 'image_url' as const,
                imageUrl: { url: 'data:image/png;base64,QUJD', id: 'image-1' },
              },
            ],
          },
        ],
      };
      try {
        const responseEvents = await consume(
          kosong.generate(kimiId, publicInput, { model: { thinking: { effort: 'on' } } }),
        );
        await consume(target.stream({}, 'modelResolver', 'generate', [
          kimiId,
          publicInput,
          { model: { thinking: { effort: 'max' } } },
        ]));
        const registry = target.app.accessor.get(IProviderCatalogService);
        const directGenerate = (effort: string) => {
          const requester = registry.createRequester(catalog.get(kimiId), {
            model: { thinking: { effort } },
          });
          return streamLlmRequest(
            requester.request({
              profile: { systemPrompt: coreInput.systemPrompt, tools: coreInput.tools },
              content: { messages: coreInput.messages },
            }),
            { signal: new AbortController().signal },
          );
        };
        await consume(directGenerate('on'));
        await consume(directGenerate('max'));
        const bodies = model.requests().map((request) => request.body as Record<string, unknown>);
        expect(bodies.map((body) => body['thinking'])).toEqual([
          { type: 'enabled' },
          { type: 'enabled', effort: 'max' },
          { type: 'enabled' },
          { type: 'enabled', effort: 'max' },
        ]);
        const expectedMessages = [
          {
            role: 'user',
            content: [
              { type: 'text', text: 'hi' },
              {
                type: 'image_url',
                image_url: { url: 'data:image/png;base64,QUJD', id: 'image-1' },
              },
            ],
          },
        ];
        expect(bodies).toHaveLength(4);
        for (const body of bodies) {
          expect(body['messages']).toEqual(expectedMessages);
        }

        const responsePart = { type: 'text' as const, text: 'ok' };
        expect(responseEvents).toContainEqual(
          expect.objectContaining({ type: 'llm.delta.part', part: responsePart }),
        );
        expect(responseEvents).toContainEqual(
          expect.objectContaining({
            type: 'llm.ended',
            outcome: expect.objectContaining({
              type: 'done',
              message: expect.objectContaining({
                role: 'assistant',
                content: [responsePart],
                toolCalls: [],
              }),
            }),
          }),
        );
        model.verify();
      } finally {
        vi.unstubAllGlobals();
        await model.close();
        await catalog.setDefaultModelId(previousDefaultModel);
        await target.call({}, 'modelService', 'delete', [kimiId]);
        await kosong.removeProvider(kimiProviderId);
      }
      await expect(target.call({}, 'modelService', 'get', [kimiId])).resolves.toBeUndefined();
    });

    it('flags / plugins / auth read models respond', async () => {
      expect(Array.isArray(await target.klient.global.flags.list())).toBe(true);
      expect(Array.isArray(await target.klient.global.flags.enabledIds())).toBe(true);
      expect(typeof await target.klient.global.flags.snapshot()).toBe('object');
      expect(Array.isArray(await target.klient.global.plugins.list())).toBe(true);
      const status = await target.klient.global.auth.status();
      expect(typeof status.loggedIn).toBe('boolean');
    });

    it('global mcp round-trips user-level server CRUD', async () => {
      const mcp = target.klient.global.mcp;
      const cwd = await mkdtemp(join(tmpdir(), 'klient-conf-mcp-crud-'));
      try {
        expect(await mcp.list({ cwd })).toEqual([]);

        const added = await mcp.add({
          cwd,
          server: {
            name: 'conf-mcp',
            transport: 'stdio',
            command: 'conf-command',
            env: { TOKEN: 'secret' },
          },
        });
        const entry = added.find((server) => server.name === 'conf-mcp');
        expect(entry).toMatchObject({
          name: 'conf-mcp',
          source: 'global',
          mutable: true,
          config: { transport: 'stdio', command: 'conf-command', env: { TOKEN: 'secret' } },
        });

        await mcp.update({
          cwd,
          server: { name: 'conf-mcp', transport: 'stdio', command: 'conf-command-2' },
        });
        expect((await mcp.get({ name: 'conf-mcp', cwd })).config).toMatchObject({
          command: 'conf-command-2',
        });

        await mcp.remove({ name: 'conf-mcp', cwd });
        expect(await mcp.list({ cwd })).toEqual([]);
        await expect(mcp.get({ name: 'conf-mcp', cwd })).rejects.toMatchObject({
          name: 'RPCError',
          code: 40408,
        });
      } finally {
        await rm(cwd, { recursive: true, force: true });
      }
    });

    it('global mcp probes an inline server config without persisting it', async () => {
      const mcp = target.klient.global.mcp;
      const probeCwd = await mkdtemp(join(tmpdir(), 'klient-conf-mcp-probe-'));
      try {
        const probe = await mcp.test({
          server: {
            name: 'conf-probe',
            transport: 'stdio',
            command: process.execPath,
            args: ['--version'],
            startupTimeoutMs: 10_000,
          },
          cwd: probeCwd,
        });
        expect(probe.success).toBe(false);
        expect(typeof probe.output).toBe('string');
      } finally {
        await rm(probeCwd, { recursive: true, force: true });
      }
      expect(await mcp.list()).toEqual([]);
    });

    it('global mcp resolves locators and classifies auth offline', async () => {
      const mcp = target.klient.global.mcp;
      await mcp.add({
        server: { name: 'conf-mcp', transport: 'stdio', command: 'conf-command' },
      });
      try {
        expect(await mcp.resolveByName({ name: 'conf-mcp' })).toEqual({
          source: 'global',
          name: 'conf-mcp',
        });
        expect(await mcp.inspect({ targets: [] })).toEqual([]);
        expect((await mcp.inspect({})).map((i) => i.runtimeName)).toContain('conf-mcp');
        await expect(
          mcp.inspect({ targets: [{ source: 'global', name: 'conf-missing' }] }),
        ).rejects.toMatchObject({ name: 'RPCError', code: 40408 });

        expect(await mcp.authStatuses()).toEqual([
          { name: 'conf-mcp', authStatus: 'not-applicable' },
        ]);
        await expect(
          mcp.beginAuth({ locator: { source: 'global', name: 'conf-mcp' } }),
        ).rejects.toMatchObject({ name: 'RPCError', code: 40001 });
      } finally {
        await mcp.remove({ name: 'conf-mcp' });
      }
    });

    it('global mcp completeAuth rejects an unknown flowId with 40001', async () => {
      const mcp = target.klient.global.mcp;
      await expect(mcp.completeAuth({ flowId: 'conf-unknown-flow' })).rejects.toMatchObject({
        name: 'RPCError',
        code: 40001,
      });
    });

    it('global mcp OAuth failures map to the 40929 wire code on every transport', async () => {
      const mcp = target.klient.global.mcp;
      await mcp.add({
        server: {
          name: 'conf-oauth-failure',
          transport: 'http',
          url: 'http://127.0.0.1:1/mcp',
          auth: 'oauth',
        },
      });
      try {
        await expect(
          mcp.beginAuth({ locator: { source: 'global', name: 'conf-oauth-failure' } }),
        ).rejects.toMatchObject({ name: 'RPCError', code: 40929 });
      } finally {
        await mcp.remove({ name: 'conf-oauth-failure' });
      }
    });

    it('global mcp cancelAuth ignores an unknown flowId', async () => {
      const mcp = target.klient.global.mcp;
      await expect(mcp.cancelAuth({ flowId: 'conf-unknown-flow' })).resolves.toBeUndefined();
    });

    it('global mcp resetAuth clears a remote oauth server through the transport', async () => {
      const mcp = target.klient.global.mcp;
      await mcp.add({
        server: {
          name: 'conf-oauth',
          transport: 'http',
          url: 'https://example.com/mcp',
          auth: 'oauth',
        },
      });
      try {
        await expect(
          mcp.resetAuth({ locator: { source: 'global', name: 'conf-oauth' } }),
        ).resolves.toBeUndefined();
      } finally {
        await mcp.remove({ name: 'conf-oauth' });
      }
    });

    it('global mcp resetAuth rejects a stdio locator with 40001', async () => {
      const mcp = target.klient.global.mcp;
      await mcp.add({
        server: { name: 'conf-stdio', transport: 'stdio', command: 'conf-command' },
      });
      try {
        await expect(
          mcp.resetAuth({ locator: { source: 'global', name: 'conf-stdio' } }),
        ).rejects.toMatchObject({ name: 'RPCError', code: 40001 });
      } finally {
        await mcp.remove({ name: 'conf-stdio' });
      }
    });

    it('agent environment binding and media events are available through every transport', async () => {
      const workDir = await mkdtemp(join(tmpdir(), 'klient-conf-environment-'));
      const created = await target.klient.global.sessions.create({
        workDir,
        title: 'conformance environment',
      });
      try {
        const agent = target.klient.session(created.id).agent('main');
        const binding = await agent.getEnvironment();
        expect(binding.environmentId).toBe('local');
        expect(binding).toEqual({ environmentId: 'local' });
        expect(await agent.getEnvironment()).toEqual(binding);

        const seen: unknown[] = [];
        const sub = agent.events.on('tool.result', (event) => seen.push(event));
        await new Promise((resolve) => {
          setTimeout(resolve, 300);
        });
        try {
          const live = getLiveSessionById(target.app.accessor, created.id);
          if (live === undefined) throw new Error('expected a live session');
          const main = live.accessor.get(IAgentLifecycleService).handleOf('main');
          if (main === undefined) throw new Error('expected the main agent');
          main.accessor.get(IEventBus).publish(
            new ToolResultEvent({
              agentId: 'main',
              origin: 'loop',
              turnId: 1,
              toolCallId: 'call-media',
              output: [
                { type: 'text', text: 'media' },
                { type: 'image_url', imageUrl: { url: 'data:image/png;base64,QUJD' } },
              ],
            }),
          );
          await waitFor(() => seen.length === 1, 2_000);
          expect(seen[0]).toMatchObject({
            output: [
              { type: 'text', text: 'media' },
              {
                type: 'image_url',
                imageUrl: expect.objectContaining({ url: 'data:image/png;base64,QUJD' }),
              },
            ],
          });
        } finally {
          sub.dispose();
        }
      } finally {
        await target.klient.session(created.id).close();
        await rm(workDir, { recursive: true, force: true });
      }
    });

    it('streams flat core loop events with agentId and time without envelope wrapping', async () => {
      const modelId = '__klient_events_model__';
      const { model, sessionId } = await startScriptedEventsSession(target, modelId, [
        reply(
          think(['plan ', 'steps']),
          bash({ command: 'echo hi' }, { id: 'call_events_1', argumentChunks: 2 }),
        ),
        say('done after tool'),
      ]);
      const errors: Error[] = [];
      let seen: Array<Record<string, unknown>> = [];
      try {
        const agent = target.klient.session(sessionId).agent('main');
        const recording = recordAgentEvents(agent, errors);
        seen = recording.seen;
        try {
          await agent.prompt({ input: [{ type: 'text', text: 'stream events' }], promptId: 'p-events' });
          await settleTurnEvents(mainAgentLoop(target, sessionId), seen);
        } finally {
          recording.dispose();
        }

        expect(errors).toEqual([]);
        expect(seen.length).toBeGreaterThan(0);
        expect(seen.every((event) => event['agentId'] === 'main' && typeof event['time'] === 'number')).toBe(true);
        expect(seen.every((event) => !('event' in event) && !String(event['type']).startsWith('agent.loop'))).toBe(true);
        expect(seen.find((event) => event['type'] === 'prompt.submitted')).toMatchObject({
          type: 'prompt.submitted',
          agentId: 'main',
          time: expect.any(Number),
        });
        expect(seen.find((event) => event['type'] === 'turn.starting')).toMatchObject({
          type: 'turn.starting',
          turnId: 0,
          agentId: 'main',
          time: expect.any(Number),
        });
        expect(seen.find((event) => event['type'] === 'turn.started')).toMatchObject({
          type: 'turn.started',
          turnId: 0,
          trigger: 'normal',
          promptIds: ['p-events'],
          agentId: 'main',
          time: expect.any(Number),
        });
        expect(seen.find((event) => event['type'] === 'step.started')).toMatchObject({
          type: 'step.started',
          turnId: 0,
          step: 1,
          agentId: 'main',
          time: expect.any(Number),
        });
        expect(partDeltasOf(seen, 'think')).toEqual(['plan ', 'steps']);
        const toolDeltas = toolArgumentDeltasOf(seen);
        expect(toolDeltas.length).toBeGreaterThanOrEqual(2);
        expect(toolDeltas.every((event) => event['toolCallId'] === 'call_events_1')).toBe(true);
        expect(
          toolDeltas
            .map((event) => (typeof event['argumentsPart'] === 'string' ? event['argumentsPart'] : ''))
            .join(''),
        ).toContain('echo hi');
        expect(partDeltasOf(seen, 'text').join('')).toBe('done after tool');
        expect(seen.at(-1)).toMatchObject({
          type: 'turn.ended',
          turnId: 0,
          outcome: { type: 'done' },
          continuation: 'none',
          durationMs: expect.any(Number),
        });
        model.verify();
      } finally {
        await closeScriptedEventsSession(target, modelId, model, sessionId);
      }
    });

    it('streams deltas and turn.ended to a client subscribing mid-turn without a spurious turn.started', async () => {
      const modelId = '__klient_mid_turn_events_model__';
      const { model, sessionId } = await startScriptedEventsSession(target, modelId, [
        held(
          'mid-step1',
          reply(
            think(['mid-plan ', 'steps']),
            call(
              'TodoList',
              { todos: [{ title: 'mid-turn check', status: 'in_progress' }] },
              { id: 'call_mid_todo', argumentChunks: 2 },
            ),
          ),
        ),
        say('mid-turn final reply'),
      ]);
      const errors: Error[] = [];
      let seen: Array<Record<string, unknown>> = [];
      try {
        const agent = target.klient.session(sessionId).agent('main');
        await agent.prompt({ input: [{ type: 'text', text: 'stream mid-turn' }], promptId: 'p-mid-events' });
        await model.hold('mid-step1').reached();

        const live = getLiveSessionById(target.app.accessor, sessionId)!;
        const sessionBus = live.accessor.get(ISessionEventBus) as EventBusService;
        const baselineListeners = sessionBus.listenerCounts().perAgent['main'] ?? 0;
        const recording = recordAgentEvents(agent, errors);
        seen = recording.seen;
        try {
          await waitFor(
            () => (sessionBus.listenerCounts().perAgent['main'] ?? 0) > baselineListeners,
            5_000,
          );
          model.hold('mid-step1').release();
          await settleTurnEvents(mainAgentLoop(target, sessionId), seen);
        } finally {
          recording.dispose();
        }

        expect(errors).toEqual([]);
        expect(seen.some((event) => event['type'] === 'turn.started')).toBe(false);
        expect(partDeltasOf(seen, 'think')).toEqual(['mid-plan ', 'steps']);
        const toolDeltas = toolArgumentDeltasOf(seen);
        expect(toolDeltas.length).toBeGreaterThanOrEqual(2);
        expect(toolDeltas.every((event) => event['toolCallId'] === 'call_mid_todo')).toBe(true);
        expect(partDeltasOf(seen, 'text').join('')).toBe('mid-turn final reply');
        expect(seen.filter((event) => event['type'] === 'turn.ended')).toHaveLength(1);
        expect(seen.at(-1)).toMatchObject({ type: 'turn.ended', turnId: 0, outcome: { type: 'done' } });
        model.verify();
      } finally {
        await closeScriptedEventsSession(target, modelId, model, sessionId);
      }
    });

    it('delivers flat prompt.submitted and prompt.canceled in order without synthetic prompt.aborted or envelope frames', async () => {
      const modelId = '__klient_cancel_events_model__';
      const { model, sessionId } = await startScriptedEventsSession(target, modelId, [say('first done')]);
      const errors: Error[] = [];
      const lifecycle: string[] = [];
      const flatFrames: Array<Record<string, unknown>> = [];
      const gate = deferred();
      const loop = mainAgentLoop(target, sessionId);
      const hold = loop.addLoopHook({
        id: `conf-cancel-gate-${transport}`,
        point: 'turn.starting',
        hook: () => gate.promise,
      });
      try {
        const agent = target.klient.session(sessionId).agent('main');
        const subs = [
          agent.events.onError((error) => errors.push(error)),
          agent.events.on('prompt.submitted', (event) => {
            lifecycle.push(event.type);
            flatFrames.push(event as unknown as Record<string, unknown>);
          }),
          agent.events.on('prompt.canceled', (event) => {
            lifecycle.push(event.type);
            flatFrames.push(event as unknown as Record<string, unknown>);
          }),
        ];
        try {
          await agent.prompt({ input: [{ type: 'text', text: 'first' }], promptId: 'p-first-conf' });
          await vi.waitFor(() => expect(lifecycle).toContain('prompt.submitted'), { timeout: 5_000 });
          const queued = await agent.prompt({ input: [{ type: 'text', text: 'queued' }], promptId: 'p-queued-conf' });
          expect(queued.accepted_as).toBe('queue');
          await vi.waitFor(() => expect(flatFrames).toHaveLength(2), { timeout: 5_000 });
          await agent.cancel({ promptId: 'p-queued-conf' });
          await vi.waitFor(() => expect(lifecycle).toContain('prompt.canceled'), { timeout: 5_000 });
        } finally {
          for (const sub of subs) sub.dispose();
        }

        expect(errors).toEqual([]);
        expect(lifecycle).toEqual(['prompt.submitted', 'prompt.submitted', 'prompt.canceled']);
        expect(flatFrames[0]).toMatchObject({ type: 'prompt.submitted', agentId: 'main', time: expect.any(Number) });
        expect(flatFrames[2]).toMatchObject({
          type: 'prompt.canceled',
          agentId: 'main',
          time: expect.any(Number),
          promptId: 'p-queued-conf',
          canceled: true,
        });
        expect(flatFrames.every((event) => !('event' in event) && !String(event['type']).startsWith('agent.loop') && event['type'] !== 'prompt.aborted' && event['type'] !== 'prompt.completed')).toBe(true);
      } finally {
        gate.resolve();
        hold.dispose();
        await loop.settled();
        await closeScriptedEventsSession(target, modelId, model, sessionId);
      }
    });

    it('agent commands list and run a contributed command', async () => {
      const created = await target.klient.global.sessions.create({
        workDir: process.cwd(),
        title: 'conformance commands',
      });
      const calls: string[] = [];

      class ConformanceCommands extends Service {
        static override readonly name = 'klient-conformance-commands';
        constructor() {
          super();
          this.provide(CommandContribution, {
            name: 'conformance-echo',
            description: 'records its args',
            run: (ctx) => {
              calls.push(ctx.args);
            },
          });
        }
      }

      const featureManager = target.app.accessor.get(IFeatureManager);
      const handle = featureManager.provideUnit(ConformanceCommands);
      try {
        const agent = target.klient.session(created.id).agent('main');

        let infos = await agent.listCommands();
        const deadline = Date.now() + 5_000;
        while (!infos.some((command) => command.name === 'conformance-echo')) {
          if (Date.now() > deadline) break;
          await new Promise((resolve) => {
            setTimeout(resolve, 25);
          });
          infos = await agent.listCommands();
        }
        expect(infos.map((command) => command.name)).toContain('conformance-echo');
        const echo = infos.find((command) => command.name === 'conformance-echo');
        expect(echo).toMatchObject({ name: 'conformance-echo', description: 'records its args' });
        expect(typeof echo?.source).toBe('string');

        await agent.runCommand({ name: 'conformance-echo', args: 'hello commands' });
        expect(calls).toEqual(['hello commands']);

        await expect(agent.runCommand({ name: 'conformance-missing' })).rejects.toThrow(
          /Unknown command/,
        );
      } finally {
        await handle.dispose();
        await target.klient.session(created.id).close();
      }
    });

    it('returns the same busy error on every transport when a prompt opts out of queueing', async () => {
      const created = await target.klient.global.sessions.create({ workDir: process.cwd() });
      const session = target.klient.session(created.id);
      const agent = session.agent('main');
      const sessionHandle = getLiveSessionById(target.app.accessor, created.id)!;
      const lifecycle = sessionHandle.accessor.get(IAgentLifecycleService);
      const { agentId } = await lifecycle.create({ agentId: 'main' });
      const loop = lifecycle.handleOf(agentId)!.accessor.get(IAgentLoopService);
      const entered = deferred();
      const release = deferred();
      const hold = loop.addLoopHook({
        id: 'hold-test-prompt',
        point: 'turn.starting',
        hook: async () => {
          entered.resolve();
          await release.promise;
        },
      });
      const first = agent.prompt({ input: [{ type: 'text', text: 'Start a turn.' }] });
      try {
        await entered.promise;
        await expect(agent.prompt({
          input: [{ type: 'text', text: 'Reject this while active.' }],
          rejectIfBusy: true,
        })).rejects.toMatchObject({ code: 40001, details: { code: 'turn.agent_busy' } });
        expect(loop.canDispatchImmediately()).toBe(false);
      } finally {
        hold.dispose();
        release.resolve();
        try {
          await first;
        } finally {
          await session.close();
        }
      }
    });

    it('treats a client-chosen promptId as a pure correlation id', async () => {
      const created = await target.klient.global.sessions.create({
        workDir: process.cwd(),
        title: 'conformance prompt correlation',
      });
      try {
        const agent = target.klient.session(created.id).agent('main');
        const first = await agent.prompt({
          input: [{ type: 'text', text: 'first' }],
          promptId: 'submission-1',
        });
        expect(first).toEqual({ prompt_id: 'submission-1', submitted: true, accepted_as: 'turn' });
        const second = await agent.prompt({
          input: [{ type: 'text', text: 'duplicate' }],
          promptId: 'submission-1',
        });
        expect(second.submitted).toBe(true);
        expect(typeof second.prompt_id).toBe('string');
      } finally {
        await target.klient.session(created.id).close();
      }
    });

    it('lists, announces and settles an approval and two questions, and reports what the session waits for', async () => {
      const modelId = 'conf-interactions-model';
      const workDir = await mkdtemp(join(tmpdir(), `klient-conf-interactions-${transport}-`));
      const question = { question: 'Which color?', header: 'Color', options: [{ label: 'Red', description: 'warm' }, { label: 'Blue', description: 'cold' }] };
      const { model, sessionId } = await startScriptedEventsSession(
        target,
        modelId,
        [
          write({ path: join(workDir, 'note.txt'), content: 'approved text' }),
          askUserQuestion({ questions: [question] }),
          askUserQuestion({ questions: [question] }),
          say('done'),
        ],
        workDir,
      );
      const session = target.klient.session(sessionId);
      const agent = session.agent('main');
      const pending: string[][] = [];
      const resolved: Array<{ id: string; response: unknown }> = [];
      const heardBeforeLeaving: string[] = [];
      const ended = deferred();
      const leaving = session.events.on('interactions.resolved', ({ id }) => heardBeforeLeaving.push(id));
      const subscriptions = [
        leaving,
        session.events.on('interactions.changed', (list) => pending.push(list.map(({ kind }) => kind))),
        session.events.on('interactions.resolved', ({ id, response }) => resolved.push({ id, response })),
        agent.events.on('turn.ended', () => {
          ended.resolve();
        }),
      ];
      const nextOf = async <T>(list: () => Promise<readonly T[]>): Promise<T> => {
        let items: readonly T[] = [];
        await vi.waitFor(async () => {
          items = await list();
          expect(items).toHaveLength(1);
        }, { timeout: 5_000 });
        return items[0]!;
      };
      try {
        await agent.setPermission('manual');
        expect(await session.status()).toBe('idle');
        await agent.prompt({ input: [{ type: 'text', text: 'write it' }] });

        const approval = await nextOf(() => session.approvals.list()) as { id: string; toolName: string };
        expect(approval.toolName).toBe('Write');
        expect(await session.status()).toBe('awaiting_approval');
        expect(await session.questions.list()).toEqual([]);
        await session.approvals.decide('not-a-pending-id', { decision: 'approved' });
        expect(await session.approvals.list()).toHaveLength(1);
        await session.approvals.decide(approval.id, { decision: 'approved' });

        const first = await nextOf(() => session.questions.list()) as { id: string; questions: readonly { question: string }[] };
        expect(first.questions.map((item) => item.question)).toEqual(['Which color?']);
        await vi.waitFor(() => expect(heardBeforeLeaving).toEqual([approval.id]));
        leaving.dispose();
        expect(await session.status()).toBe('awaiting_question');
        expect(await session.approvals.list()).toEqual([]);
        expect((await session.interactions.list('question')).map(({ id }) => id)).toEqual([first.id]);
        expect(await session.interactions.list('approval')).toEqual([]);
        await session.questions.answer(first.id, { answers: { 'Which color?': 'Blue' } });

        const second = await nextOf(async () => (await session.questions.list() as readonly { id: string }[]).filter(({ id }) => id !== first.id));
        await session.questions.dismiss(second.id);
        await ended.promise;

        expect(await readFile(join(workDir, 'note.txt'), 'utf8')).toBe('approved text');
        expect(model.request(2).texts('tool').at(-1)).toContain('Blue');
        expect(resolved.map(({ id }) => id)).toEqual([approval.id, first.id, second.id]);
        expect(heardBeforeLeaving).toEqual([approval.id]);
        expect(resolved[0]?.response).toMatchObject({ decision: 'approved' });
        expect(resolved[2]?.response).toBeNull();
        expect(pending).toEqual([['approval'], [], ['question'], [], ['question'], []]);
        await vi.waitFor(async () => {
          expect(await session.status()).toBe('idle');
        }, { timeout: 5_000 });
        expect(Object.keys(await session.agents())).toEqual(['main']);
      } finally {
        for (const subscription of subscriptions) subscription.dispose();
        await closeScriptedEventsSession(target, modelId, model, sessionId);
        await rm(workDir, { recursive: true, force: true });
      }
    }, 20_000);

    it('announces an archived and a restored session to a client that only follows the application', async () => {
      const created = await target.klient.global.sessions.create({ workDir: process.cwd(), title: 'conformance archive' });
      const session = target.klient.session(created.id);
      const seen: string[] = [];
      const subscriptions = [
        target.klient.events.on('session.archived', ({ sessionId }) => seen.push(`archived ${sessionId}`)),
        target.klient.events.on('session.restored', ({ sessionId }) => seen.push(`restored ${sessionId}`)),
      ];
      try {
        await session.archive();
        await vi.waitFor(() => expect(seen).toEqual([`archived ${created.id}`]));
        expect(await target.klient.global.sessions.get(created.id)).toMatchObject({ archived: true });

        expect(await session.restore()).toBe(true);
        await vi.waitFor(() => expect(seen).toEqual([`archived ${created.id}`, `restored ${created.id}`]));
        expect(await session.get()).toMatchObject({ archived: false, title: 'conformance archive' });
      } finally {
        for (const subscription of subscriptions) subscription.dispose();
        await session.close();
      }
    });

    it('replaces and clears one config domain and explains an experimental flag', async () => {
      const { config, flags } = target.klient.global;
      try {
        await config.replace({ domain: 'thinking', value: { enabled: true, effort: 'low' } });
        await config.replace({ domain: 'thinking', value: { effort: 'high' } });
        expect(await config.get('thinking')).toEqual({ effort: 'high' });
      } finally {
        await config.replace({ domain: 'thinking', value: undefined });
      }
      expect(await config.get('thinking')).not.toMatchObject({ effort: 'high' });

      const [feature] = await flags.list();
      expect(await flags.explain(feature!.id)).toEqual(feature);
      expect(await flags.enabled(feature!.id)).toBe(feature!.enabled);
      expect(await flags.explain('no-such-flag')).toBeUndefined();
    });

    it('rejects a scope, service or event that does not exist with the same wire code', async () => {
      const created = await target.klient.global.sessions.create({ workDir: process.cwd() });
      const sessionScope = { sessionId: created.id };
      try {
        await expect(target.call({ sessionId: 'no-such-session' }, 'sessionMetadata', 'read', [])).rejects.toMatchObject({ name: 'RPCError', code: 40404 });
        await expect(target.call({ ...sessionScope, agentId: 'no-such-agent' }, 'agentProfileService', 'getModel', [])).rejects.toMatchObject({ name: 'RPCError', code: 40404 });
        for (const [scope, service, method] of [
          [{}, 'sessionApprovalService', 'listPending'],
          [sessionScope, 'agentSkillService', 'activate'],
          [sessionScope, 'agentLoopService', 'submit'],
          [sessionScope, 'agentProfileService', 'getModel'],
        ] as const) {
          await expect(target.call(scope, service, method, [])).rejects.toMatchObject({ name: 'RPCError', code: 40001, message: expect.stringContaining(service) });
        }

        const failures: string[] = [];
        const listen = (scope: Parameters<KlientChannel['listen']>[0], source: Parameters<KlientChannel['listen']>[1]) =>
          target.listen(scope, source, () => undefined, (error) => failures.push(error.message));
        const subscriptions = [
          listen({ sessionId: 'no-such-session' }, { kind: 'stream', name: 'interactions' }),
          listen({}, { kind: 'stream', name: 'interactions' }),
          listen({}, { kind: 'emitter', service: 'configService', event: 'reload' }),
          listen({}, { kind: 'emitter', service: 'configService', event: 'onNothing' }),
        ];
        await vi.waitFor(() => expect(failures).toHaveLength(4), { timeout: 5_000 });
        expect(failures.toSorted()).toEqual([
          'event not found: configService.onNothing',
          'not an event property: reload',
          'session not found: no-such-session',
          'unknown event stream: interactions (core)',
        ]);
        for (const subscription of subscriptions) subscription.dispose();
      } finally {
        await target.klient.session(created.id).close();
      }
    });
  });
}
