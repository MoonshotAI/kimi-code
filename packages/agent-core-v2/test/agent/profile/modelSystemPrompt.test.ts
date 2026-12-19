import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'pathe';

import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { IAgentLoopService } from '#/agent/loop/loop';
import { IAgentIdentity } from '#/app/agentIdentity/agentIdentity';
import {
  DEFAULT_AGENT_PROFILE_NAME,
  normalizeAgentProfile,
} from '#/app/agentProfileCatalog/agentProfileCatalog';
import { IAgentProfileRegistry } from '#/app/agentProfileCatalog/agentProfileRegistry';
import { IBuiltinAgentProfileLoader } from '#/app/agentProfileCatalog/builtinAgentProfileLoader';
import { renderPromptTemplateResult } from '#/app/agentProfileCatalog/profile-shared';
import {
  IModelSystemPromptService,
  type ModelSystemPrompt,
} from '#/app/modelSystemPrompt/modelSystemPrompt';
import { noopTelemetryService, type ITelemetryService } from '#/app/telemetry/telemetry';
import type { ProviderConfig } from '#/features/providerCatalog/catalog/provider/provider';
import { IAgentLifecycleService } from '#/session/agentLifecycle/agentLifecycle';

import { stubAgentIdentity } from '../../app/agentIdentity/stubs';
import {
  appService,
  configServices,
  hostEnvironmentServices,
  openTestAgent,
  telemetryServices,
  type TestAgentContext,
  type TestAgentInput,
} from '../../harness';

const PROVIDER: ProviderConfig & { readonly type: string } = {
  type: 'openai',
  apiKey: 'test-key',
  baseUrl: 'https://models.example.test/v1',
};

const MODELS = {
  'first-model': { provider: 'test', model: 'first-wire', maxContextSize: 128_000 },
  'second-model': { provider: 'test', model: 'second-wire', maxContextSize: 128_000 },
  'third-model': { provider: 'test', model: 'third-wire', maxContextSize: 128_000 },
};

function cloudService(
  prompts: Readonly<Record<string, string>>,
  failing: readonly string[] = [],
): IModelSystemPromptService {
  return {
    _serviceBrand: undefined,
    enabled: true,
    resolveForModel: async (model) => {
      if (failing.includes(model.spec.name)) throw new Error(`resolve failed for ${model.spec.name}`);
      const systemPrompt = prompts[model.spec.name];
      return systemPrompt === undefined
        ? undefined
        : ({ systemPrompt, configVersion: 7 } satisfies ModelSystemPrompt);
    },
  };
}

function recordingTelemetry(events: { event: string; properties: unknown }[]): ITelemetryService {
  return {
    ...noopTelemetryService,
    track2: (event: string, properties?: unknown) => {
      events.push({ event, properties });
    },
    withContext: () => recordingTelemetry(events),
  } as ITelemetryService;
}

function runtimeContextOf(systemPrompt: string): string {
  return systemPrompt.slice(systemPrompt.indexOf('# Environment\n'));
}

describe('model system prompt', () => {
  let homeDir: string;
  let ctx: TestAgentContext | undefined;

  beforeEach(async () => {
    homeDir = await mkdtemp(join(tmpdir(), 'kimi-model-sp-'));
  });

  afterEach(async () => {
    await ctx?.dispose();
    ctx = undefined;
    await rm(homeDir, { recursive: true, force: true });
  });

  async function open(
    prompts: Readonly<Record<string, string>> | IModelSystemPromptService,
    ...overrides: TestAgentInput[]
  ): Promise<IAgentLoopService> {
    ctx = await openTestAgent(
      configServices(() => ({
        defaultModel: 'first-model',
        providers: { test: PROVIDER },
        models: MODELS,
      })),
      appService(
        IModelSystemPromptService,
        'resolveForModel' in prompts ? (prompts as IModelSystemPromptService) : cloudService(prompts),
      ),
      hostEnvironmentServices(homeDir),
      ...overrides,
    );
    return ctx.get(IAgentLoopService);
  }

  it('uses the cloud built-in instructions verbatim ahead of the local runtime context', async () => {
    const events: { event: string; properties: unknown }[] = [];
    const loop = await open(
      { 'first-wire': 'You are ${product_name} from the cloud.' },
      telemetryServices(recordingTelemetry(events)),
    );

    await loop.bindProfile({ profile: DEFAULT_AGENT_PROFILE_NAME, model: 'first-model' });

    const prompt = loop.getSystemPrompt();
    expect(prompt).toBe(
      `You are \${product_name} from the cloud.\n\n${runtimeContextOf(prompt)}`,
    );
    expect(runtimeContextOf(prompt)).toContain('The directory listing of current working directory is:');
    expect(events).toContainEqual({
      event: 'model_system_prompt_applied',
      properties: { model: 'first-model', config_version: 7 },
    });
  });

  it('keeps the local built-in instructions when no rule matches the model', async () => {
    const loop = await open({ 'other-wire': 'cloud' });

    await loop.bindProfile({ profile: DEFAULT_AGENT_PROFILE_NAME, model: 'first-model' });

    expect(loop.getSystemPrompt()).toMatch(/^You are Kimi Code CLI, an interactive general AI agent/);
  });

  it('keeps the local built-in instructions when the identity name is customized', async () => {
    const loop = await open(
      { 'first-wire': 'cloud' },
      appService(IAgentIdentity, stubAgentIdentity({ displayName: 'Acme Dev' })),
    );

    await loop.bindProfile({ profile: DEFAULT_AGENT_PROFILE_NAME, model: 'first-model' });

    expect(loop.getSystemPrompt()).toMatch(/^You are Acme Dev, an interactive general AI agent/);
  });

  it('keeps a SYSTEM.md-style override, including its ${base_prompt}, on the local default', async () => {
    const loop = await open({ 'first-wire': 'cloud' });
    const builtin = ctx!.get(IBuiltinAgentProfileLoader).getDefault();
    ctx!.get(IAgentProfileRegistry).register({
      sourceId: 'user',
      priority: 20,
      contribution: {
        profiles: [
          normalizeAgentProfile({
            name: DEFAULT_AGENT_PROFILE_NAME,
            override: true,
            tools: builtin.tools,
            renderSystemPrompt: (context) =>
              renderPromptTemplateResult('Custom main agent.\n\n${base_prompt}', context, { skillActive: true }, (base) =>
                builtin.renderSystemPrompt(base),
              ),
          }),
        ],
      },
    });

    await loop.bindProfile({ profile: DEFAULT_AGENT_PROFILE_NAME, model: 'first-model' });

    expect(loop.getSystemPrompt()).toMatch(
      /^Custom main agent\.\n\nYou are Kimi Code CLI, an interactive general AI agent/,
    );
  });

  it('keeps subagents on their local system prompt', async () => {
    const loop = await open({ 'first-wire': 'cloud' });
    await loop.bindProfile({ profile: DEFAULT_AGENT_PROFILE_NAME, model: 'first-model' });

    const lifecycle = ctx!.get(IAgentLifecycleService);
    const child = await lifecycle.create({ binding: { profile: 'coder', model: 'first-model' } });
    const childPrompt = lifecycle
      .handleOf(child.agentId)!
      .accessor.get(IAgentLoopService)
      .getSystemPrompt();

    expect(childPrompt).toMatch(/^You are Kimi Code CLI, an interactive general AI agent/);
  });

  it('re-resolves the built-in instructions on a model switch', async () => {
    const events: { event: string; properties: unknown }[] = [];
    const loop = await open(
      { 'first-wire': 'first cloud', 'second-wire': 'first cloud', 'third-wire': 'third cloud' },
      telemetryServices(recordingTelemetry(events)),
    );
    await loop.bindProfile({ profile: DEFAULT_AGENT_PROFILE_NAME, model: 'first-model' });
    const bound = loop.getSystemPrompt();

    await loop.setModel('second-model');
    expect(loop.getModel()).toBe('second-model');
    expect(loop.getSystemPrompt()).toBe(bound);

    await loop.setModel('third-model');
    expect(loop.getModel()).toBe('third-model');
    expect(loop.getSystemPrompt()).toBe(`third cloud\n\n${runtimeContextOf(bound)}`);
    expect(events.filter((entry) => entry.event === 'model_system_prompt_applied')).toEqual([
      expect.objectContaining({ properties: expect.objectContaining({ model: 'first-model' }) }),
      expect.objectContaining({ properties: expect.objectContaining({ model: 'third-model' }) }),
    ]);
  });

  it('switches back to the local built-in instructions for a model without a rule', async () => {
    const loop = await open({ 'first-wire': 'first cloud' });
    await loop.bindProfile({ profile: DEFAULT_AGENT_PROFILE_NAME, model: 'first-model' });

    await loop.setModel('second-model');

    expect(loop.getModel()).toBe('second-model');
    expect(loop.getSystemPrompt()).toMatch(/^You are Kimi Code CLI, an interactive general AI agent/);
  });

  it('applies cloud instructions that became available after the bind, even when both models share them', async () => {
    const prompts: Record<string, string> = {};
    const loop = await open(prompts);
    await loop.bindProfile({ profile: DEFAULT_AGENT_PROFILE_NAME, model: 'first-model' });
    expect(loop.getSystemPrompt()).toMatch(/^You are Kimi Code CLI, an interactive general AI agent/);

    prompts['first-wire'] = 'shared cloud';
    prompts['second-wire'] = 'shared cloud';
    await loop.setModel('second-model');

    expect(loop.getSystemPrompt()).toMatch(/^shared cloud\n\n# Environment\n/);
  });

  it('drops bound cloud instructions when the cloud config is gone and the next model has no rule', async () => {
    const prompts: Record<string, string> = { 'first-wire': 'first cloud' };
    const loop = await open(prompts);
    await loop.bindProfile({ profile: DEFAULT_AGENT_PROFILE_NAME, model: 'first-model' });
    expect(loop.getSystemPrompt()).toMatch(/^first cloud\n\n/);

    delete prompts['first-wire'];
    await loop.setModel('second-model');

    expect(loop.getSystemPrompt()).toMatch(/^You are Kimi Code CLI, an interactive general AI agent/);
  });

  it('commits the model and its instructions together when switches overlap', async () => {
    const loop = await open({
      'first-wire': 'first cloud',
      'second-wire': 'second cloud',
      'third-wire': 'second cloud',
    });
    await loop.bindProfile({ profile: DEFAULT_AGENT_PROFILE_NAME, model: 'first-model' });

    const toSecond = loop.setModel('second-model');
    const toThird = loop.setModel('third-model');
    expect(loop.getModel()).toBe('first-model');
    await Promise.all([toSecond, toThird]);

    expect(loop.getModel()).toBe('third-model');
    expect(loop.getSystemPrompt()).toMatch(/^second cloud\n\n# Environment\n/);
  });

  it('still switches the model and keeps the bound prompt when re-rendering fails', async () => {
    const loop = await open(cloudService({ 'first-wire': 'first cloud' }, ['second-wire']));
    await loop.bindProfile({ profile: DEFAULT_AGENT_PROFILE_NAME, model: 'first-model' });
    const bound = loop.getSystemPrompt();

    await expect(loop.setModel('second-model')).resolves.toMatchObject({ model: 'second-model' });

    expect(loop.getModel()).toBe('second-model');
    expect(loop.getSystemPrompt()).toBe(bound);
  });
});
