import type { PromptOrigin } from '#/agent/contextMemory/types';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'pathe';

import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { IAgentLoopService } from '#/agent/loop/loop';
import { IAgentLifecycleService } from '#/session/agentLifecycle/agentLifecycle';
import { DEFAULT_AGENT_PROFILE_NAME } from '#/features/agentProfile/catalog/agentProfileCatalog';
import { ORGANIZATION_INSTRUCTIONS_HINT } from '#/features/agentProfile/catalog/organizationInstructions';
import { ISessionSnapshotService } from '#/session/sessionSnapshot/sessionSnapshot';
import {
  hostEnvironmentServices,
  openTestAgent,
  sessionService,
  useTestkitModel,
  type TestAgentContext,
  type TestAgentServiceOverride,
} from '../../../harness';

function snapshotOverride(org: { value: string | null }): TestAgentServiceOverride {
  return sessionService(ISessionSnapshotService, {
    _serviceBrand: undefined,
    ready: Promise.resolve(),
    get: async (key: string) => (key === 'organizationInstructions' ? org.value : undefined),
    initializeOnce: async (_key: string, initializer: () => Promise<unknown>) => initializer(),
  } as unknown as ISessionSnapshotService);
}

describe('organization instructions in system prompt', () => {
  const model = useTestkitModel();
  let ctx: TestAgentContext | undefined;
  let homeDir: string;
  let workDir: string;
  let org: { value: string | null };

  beforeEach(async () => {
    homeDir = await mkdtemp(join(tmpdir(), 'kimi-org-sp-home-'));
    workDir = await mkdtemp(join(tmpdir(), 'kimi-org-sp-work-'));
    org = { value: 'ORGANIZATION v1' };
  });

  afterEach(async () => {
    await ctx?.dispose();
    ctx = undefined;
    await rm(homeDir, { recursive: true, force: true });
    await rm(workDir, { recursive: true, force: true });
  });

  async function openLoop(profile = DEFAULT_AGENT_PROFILE_NAME): Promise<IAgentLoopService> {
    ctx = await openTestAgent(
      { model: model(), cwd: workDir },
      hostEnvironmentServices(homeDir),
      snapshotOverride(org),
    );
    const loop = ctx.get(IAgentLoopService);
    await loop.bindProfile({ profile, model: 'mock-model' });
    return loop;
  }

  it('puts organization instructions in system prompt instead of a reminder', async () => {
    const loop = await openLoop();
    const systemPrompt = loop.data().systemPrompt;
    expect(systemPrompt).toContain(ORGANIZATION_INSTRUCTIONS_HINT);
    expect(systemPrompt).toContain('<organizationInstructions>\nORGANIZATION v1\n</organizationInstructions>');
    expect(loop.messages().some((m) => {
                                  const origin = m.attributes?.origin;
                                  return origin?.kind === 'injection' && (origin as Extract<PromptOrigin, { kind: 'injection' }>).variant === 'organization_instructions';
                                })).toBe(false);
  });

  it('escapes angle brackets in organization instructions', async () => {
    org.value = 'use <tag> & "quote"';
    const loop = await openLoop();
    expect(loop.data().systemPrompt).toContain('use &lt;tag&gt; &amp; "quote"');
  });

  it('omits organization section when organization instructions are empty', async () => {
    org.value = '   ';
    const loop = await openLoop();
    expect(loop.data().systemPrompt).not.toContain('organizationInstructions');
    expect(loop.data().systemPrompt).not.toContain('# Organization Instructions');
  });

  it('includes organization instructions in subagent system prompt as well', async () => {
    await openLoop();
    const lifecycle = ctx!.get(IAgentLifecycleService);
    await lifecycle.create({ agentId: 'agent-child-org', binding: { profile: 'explore', model: 'mock-model' } });
    const childLoop = lifecycle.handleOf('agent-child-org')!.accessor.get(IAgentLoopService);
    expect(childLoop.data().systemPrompt).toContain('<organizationInstructions>\nORGANIZATION v1\n</organizationInstructions>');
  });
});
