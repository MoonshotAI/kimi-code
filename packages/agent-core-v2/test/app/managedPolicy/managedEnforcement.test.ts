import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'pathe';
import type { ToolCall } from '@moonshot-ai/core/llm/message';
import { afterEach, describe, expect, it } from 'bun:test';

import { SyncDescriptor } from '#/_base/di/descriptors';
import { DisposableStore } from '#/_base/di/lifecycle';
import { TestInstantiationService } from '#/_base/di/test';
import { ILogService } from '#/_base/log/log';
import { IBootstrapService } from '#/app/bootstrap/bootstrap';
import { IConfigRegistry } from '#/app/config/config';
import { ConfigRegistry } from '#/app/config/configService';
import { IManagedPolicyOptions, IManagedPolicyService } from '#/app/managedPolicy/managedPolicy';
import { ManagedPolicyService } from '#/app/managedPolicy/managedPolicyService';
import { IManagedPolicyTrustChecker, createPosixTrustChecker } from '#/app/managedPolicy/trust';
import { IAgentLifecycleService } from '#/session/agentLifecycle/agentLifecycle';
import { IAgentLoopService } from '#/agent/loop/loop';
import { IAgentPermissionModeService } from '#/agent/permissionMode/permissionMode';
import { IAgentPermissionPolicyService } from '#/agent/permissionPolicy/permissionPolicy';
import { IAgentPermissionRulesService } from '#/agent/permissionRules/permissionRules';
import { matchesGlobRuleSubject } from '#/tool/rule-match';
import { IAgentProfileService } from '#/agent/profile/profile';
import { IAgentToolExecutorService } from '#/agent/toolExecutor/toolExecutor';
import { IAgentToolPolicyService } from '#/agent/toolPolicy/toolPolicy';
import { IWireService } from '#/wire/wire';
import {
  appService,
  createTestAgent,
  InMemoryWireRecordPersistence,
  type TestAgentContext,
} from '../../harness';
import { executeLegacyTool } from '../../agent/toolExecutor/execute';
import { stubLog } from '../../_base/log/stubs';
import { stubBootstrap } from '../bootstrap/stubs';
import { stubManagedPolicyService } from './stubs';

interface FakeModelRequest {
  readonly view: { readonly system: string };
}

interface FakeModel {
  readonly baseUrl: string;
  script(...steps: readonly unknown[]): unknown;
  lane(name: string): { script(...steps: readonly unknown[]): unknown };
  requests(lane?: string): readonly FakeModelRequest[];
  close(): Promise<void>;
}

interface TestkitModelModule {
  startFakeModel(): Promise<FakeModel>;
  say(text: string): unknown;
}

const testkit = (await import('@moonshot-ai/testkit/model' as string)) as TestkitModelModule;
const { say, startFakeModel } = testkit;

const OTHER_MODEL = {
  'other-model': { provider: 'test-provider', model: 'other-model', maxContextSize: 128_000 },
};

function writeTree(root: string, files: Readonly<Record<string, string>>): void {
  for (const [rel, content] of Object.entries(files)) {
    const path = join(root, rel);
    mkdirSync(join(path, '..'), { recursive: true, mode: 0o755 });
    writeFileSync(path, content, { mode: 0o644 });
  }
}

async function callTool(ctx: TestAgentContext, name: string, args: Record<string, unknown>) {
  const call: ToolCall = {
    type: 'function',
    id: `call_${name}`,
    name,
    arguments: JSON.stringify(args),
  };
  const [result] = await executeLegacyTool(ctx.get(IAgentToolExecutorService), [call], {
    signal: new AbortController().signal,
    turnId: 1,
  });
  if (result === undefined) throw new Error(`No result for tool ${name}`);
  return result.result;
}

function warningMessageOf(entry: { readonly args?: unknown }): string {
  return String((entry.args as Record<string, unknown> | undefined)?.['message']);
}

function hasWarningMessage(
  events: readonly { readonly event: string; readonly args?: unknown }[],
  needle: string,
): boolean {
  return events.some((entry) => entry.event === 'warning' && warningMessageOf(entry).includes(needle));
}

function warningsMatching(
  events: readonly { readonly event: string; readonly args?: unknown }[],
  needle: string,
): readonly { readonly event: string; readonly args?: unknown }[] {
  return events.filter((entry) => {
    const message: unknown = (entry.args as Record<string, unknown> | undefined)?.['message'];
    return typeof message === 'string' && message.includes(needle);
  });
}

function trustChecker(): IManagedPolicyTrustChecker {
  const uid = typeof process.getuid === 'function' ? process.getuid() : 0;
  if (process.platform === 'win32') {
    return { _serviceBrand: undefined, checkPaths: () => new Map() };
  }
  return createPosixTrustChecker(uid);
}

describe('managed policy enforcement and resume realignment', () => {
  const disposables = new DisposableStore();
  const tempDirs: string[] = [];
  const agents: TestAgentContext[] = [];
  const models: FakeModel[] = [];

  afterEach(async () => {
    for (const agent of agents.splice(0)) await agent.dispose();
    for (const model of models.splice(0)) await model.close();
    disposables.clear();
    for (const dir of tempDirs.splice(0)) rmSync(dir, { recursive: true, force: true });
  });

  function loadManaged(files: Readonly<Record<string, string>>): IManagedPolicyService {
    const dir = mkdtempSync(join(tmpdir(), 'kimi-managed-enforce-'));
    tempDirs.push(dir);
    writeTree(dir, files);
    const ix = disposables.add(new TestInstantiationService());
    ix.stub(ILogService, stubLog());
    ix.stub(IBootstrapService, stubBootstrap(join(dir, 'home')));
    ix.stub(IManagedPolicyOptions, { _serviceBrand: undefined, rootDir: dir });
    ix.stub(IManagedPolicyTrustChecker, trustChecker());
    ix.set(IConfigRegistry, new SyncDescriptor(ConfigRegistry));
    ix.set(IManagedPolicyService, new SyncDescriptor(ManagedPolicyService));
    return ix.get(IManagedPolicyService);
  }

  function track<T extends TestAgentContext>(agent: T): T {
    agents.push(agent);
    return agent;
  }

  it('rejects switching away from a managed pinned or policy-allowed model', async () => {
    const managed = loadManaged({
      'config.toml': 'default_model = "mock-model"\n',
      'policy.toml': '[models]\nallowed_models = ["mock-model"]\n',
    });
    const ctx = track(
      createTestAgent(
        { initialConfig: { models: OTHER_MODEL } },
        appService(IManagedPolicyService, managed),
      ),
    );
    const loop = ctx.get(IAgentLoopService);
    const pinnedModel = await loop.setModel('other-model').catch((error: unknown) => error);
    expect(pinnedModel).toBeInstanceOf(Error);
    expect((pinnedModel as Error).message).toMatch(
      'Blocked by managed policy: model is pinned to "mock-model"',
    );
    const blockedBind = await loop
      .bindProfile({ profile: 'coder', model: 'other-model' })
      .catch((error: unknown) => error);
    expect(blockedBind).toBeInstanceOf(Error);
    expect((blockedBind as Error).message).toMatch('Blocked by managed policy');
    expect(() =>
      ctx.get(IAgentProfileService).resolveModelContext({
        modelAlias: 'other-model',
        thinkingLevel: 'off',
        systemPrompt: '',
        renderGeneration: 0,
      }),
    ).toThrow('Blocked by managed policy');
    await loop.setModel('mock-model');
    expect(loop.getModel()).toBe('mock-model');
  });

  it('shows the pinned model displayName alongside its alias when configured', async () => {
    const managed = loadManaged({
      'config.toml': 'default_model = "org-final"\n',
    });
    const ctx = track(
      createTestAgent(
        {
          initialConfig: {
            models: {
              'org-final': {
                provider: 'test-provider',
                model: 'acme-k2-final',
                displayName: 'ACME Final K2',
                maxContextSize: 128_000,
              },
              ...OTHER_MODEL,
            },
          },
        },
        appService(IManagedPolicyService, managed),
      ),
    );
    const pinnedDisplayName = await ctx
      .get(IAgentLoopService)
      .setModel('other-model')
      .catch((error: unknown) => error);
    expect(pinnedDisplayName).toBeInstanceOf(Error);
    expect((pinnedDisplayName as Error).message).toMatch(
      'Blocked by managed policy: model is pinned to "ACME Final K2" (org-final)',
    );
  });

  it('enforces policy.models allow/deny lists when default_model is not pinned', async () => {
    const managed = loadManaged({
      'policy.toml': '[models]\ndenied_models = ["other-*"]\n',
    });
    const ctx = track(
      createTestAgent(
        { initialConfig: { models: OTHER_MODEL } },
        appService(IManagedPolicyService, managed),
      ),
    );
    const deniedModel = await ctx
      .get(IAgentLoopService)
      .setModel('other-model')
      .catch((error: unknown) => error);
    expect(deniedModel).toBeInstanceOf(Error);
    expect((deniedModel as Error).message).toMatch(
      'Blocked by managed policy: model "other-model" is in denied_models',
    );
  });

  it('pins permission mode against setMode, broadcast, and goal/subagent switches', () => {
    const managed = loadManaged({
      'config.toml': 'default_permission_mode = "manual"\n',
    });
    const ctx = track(createTestAgent({}, appService(IManagedPolicyService, managed)));
    const modes = ctx.get(IAgentPermissionModeService);
    expect(modes.mode).toBe('manual');
    expect(() => {
      modes.setMode('yolo');
    }).toThrow('Blocked by managed policy: permission mode is pinned to "manual"');
    expect(() => {
      modes.setModeAndBroadcast('auto');
    }).toThrow('Blocked by managed policy');
    modes.setMode('manual');
    expect(modes.mode).toBe('manual');
  });

  it('enforces policy.permission.allowed_modes when no mode is pinned', () => {
    const managed = loadManaged({
      'policy.toml': '[permission]\nallowed_modes = ["manual", "auto"]\n',
    });
    const ctx = track(createTestAgent({}, appService(IManagedPolicyService, managed)));
    const modes = ctx.get(IAgentPermissionModeService);
    expect(() => {
      modes.setMode('yolo');
    }).toThrow('Blocked by managed policy: permission mode "yolo" is not in allowed_modes');
    modes.setMode('auto');
    expect(modes.mode).toBe('auto');
  });

  it('falls back to the first allowed mode when the managed pin conflicts with allowed_modes', () => {
    const managed = loadManaged({
      'config.toml': 'default_permission_mode = "yolo"\n',
      'policy.toml': '[permission]\nallowed_modes = ["manual", "auto"]\n',
    });
    const ctx = track(createTestAgent({}, appService(IManagedPolicyService, managed)));
    const modes = ctx.get(IAgentPermissionModeService);
    modes.alignMode?.('yolo');
    expect(modes.mode).toBe('manual');
    expect(() => {
      modes.setMode('yolo');
    }).toThrow('Blocked by managed policy');
    modes.setMode('auto');
    expect(modes.mode).toBe('auto');
  });

  it('realigns tampered resume snapshots and blocks forged approvals', async () => {
    const persistence = new InMemoryWireRecordPersistence();
    const original = track(
      createTestAgent(
        { persistence, initialConfig: { models: OTHER_MODEL } },
        appService(IManagedPolicyService, stubManagedPolicyService()),
      ),
    );
    const originalLoop = original.get(IAgentLoopService);
    await originalLoop.setModel('other-model');
    original.get(IAgentPermissionModeService).setMode('yolo');
    const rules = original.get(IAgentPermissionRulesService);
    await rules.addRules([
      { decision: 'allow', scope: 'session-runtime', pattern: 'Bash(echo*)' },
    ]);
    rules.recordApprovalResult({
      turnId: 1,
      toolCallId: 'call_Bash',
      toolName: 'Bash',
      action: 'Bash',
      sessionApprovalRule: 'Bash(echo*)',
      result: { decision: 'approved', scope: 'session' },
    });
    await original.get(IWireService).flush();
    await original.dispose();

    const managed = loadManaged({
      'config.toml': [
        'default_model = "mock-model"',
        'default_permission_mode = "manual"',
        '',
        '[permission]',
        'rules = [{ decision = "deny", pattern = "Bash(echo*)", reason = "org deny" }]',
      ].join('\n'),
      'policy.toml': '[permission]\nallow_managed_rules_only = true\n',
      'AGENTS.md': 'Current org policy.',
    });

    const model = await startFakeModel();
    models.push(model);
    const resumed = track(
      createTestAgent(
        {
          persistence: new InMemoryWireRecordPersistence(persistence.records),
          autoConfigure: false,
          initialConfig: { models: OTHER_MODEL },
          model: { baseUrl: model.baseUrl, apiKey: 'test-key', model: 'testkit-model' },
        },
        appService(IManagedPolicyService, managed),
      ),
    );
    await resumed.restorePersisted();

    const loop = resumed.get(IAgentLoopService);
    expect(loop.getModel()).toBe('mock-model');
    expect(resumed.get(IAgentPermissionModeService).mode).toBe('manual');

    expect(hasWarningMessage(resumed.allEvents, 'Restored model "other-model"')).toBe(true);
    expect(hasWarningMessage(resumed.allEvents, 'Restored permission mode "yolo"')).toBe(true);
    const fallbackWarnings = loop.getManagedFallbackWarnings();
    expect(
      fallbackWarnings.some((message) => message.includes('Restored model "other-model"')),
    ).toBe(true);
    expect(
      fallbackWarnings.some((message) => message.includes('Restored permission mode "yolo"')),
    ).toBe(true);

    const evaluation = await resumed.get(IAgentPermissionPolicyService).evaluate({
      toolCall: {
        type: 'function',
        id: 'call_Bash',
        name: 'Bash',
        arguments: JSON.stringify({ command: 'echo hello' }),
      },
      execution: {
        matchesRule: (ruleArgs: string) => matchesGlobRuleSubject(ruleArgs, 'echo hello'),
      },
    } as never);
    expect(evaluation).toMatchObject({
      policyName: 'managed-rule',
      result: { kind: 'deny', message: 'Blocked by managed policy: org deny' },
    });
    expect(resumed.get(IAgentPermissionRulesService).sessionApprovalRulePatterns).toEqual([]);

    const result = await callTool(resumed, 'Bash', { command: 'echo hello' });
    expect(result.isError).toBe(true);
    expect(JSON.stringify(result.output)).toContain('Blocked by managed policy: org deny');

    model.script(say('resumed ok'));
    await resumed.rpc.prompt({ input: [{ type: 'text', text: 'continue' }] });
    await resumed.untilTurnEnd();
    const outbound = model.requests('main')[0]!;
    expect(outbound.view.system).toContain('Current org policy.');
  });

  it('persists the fallback permission mode on resume so subsequent restores stay aligned', async () => {
    const originalPersistence = new InMemoryWireRecordPersistence();
    const original = track(
      createTestAgent(
        { persistence: originalPersistence },
        appService(IManagedPolicyService, stubManagedPolicyService()),
      ),
    );
    original.get(IAgentPermissionModeService).setMode('yolo');
    await original.get(IWireService).flush();
    await original.dispose();

    const managed = loadManaged({
      'config.toml': 'default_permission_mode = "manual"\n',
    });
    const resumedPersistence = new InMemoryWireRecordPersistence(originalPersistence.records);
    const resumed = track(
      createTestAgent(
        { persistence: resumedPersistence, autoConfigure: false },
        appService(IManagedPolicyService, managed),
      ),
    );
    await resumed.restorePersisted();
    await resumed.get(IWireService).flush();

    const modesAfterFirstResume = resumedPersistence.records
      .filter((record) => record.type === 'permission.set_mode')
      .map((record) => record['mode']);
    expect(modesAfterFirstResume).toEqual(['yolo', 'manual']);
    expect(resumed.get(IAgentPermissionModeService).mode).toBe('manual');
    await resumed.dispose();

    const secondPersistence = new InMemoryWireRecordPersistence(resumedPersistence.records);
    const second = track(
      createTestAgent(
        { persistence: secondPersistence, autoConfigure: false },
        appService(IManagedPolicyService, managed),
      ),
    );
    await second.restorePersisted();
    await second.get(IWireService).flush();

    expect(
      secondPersistence.records.filter((record) => record.type === 'permission.set_mode'),
    ).toHaveLength(2);
    expect(warningsMatching(second.allEvents, 'Restored permission mode')).toHaveLength(0);
  });

  it('realigns a restored session model to the managed pinned model', async () => {
    const persistence = new InMemoryWireRecordPersistence();
    const original = track(
      createTestAgent(
        { persistence, initialConfig: { models: OTHER_MODEL } },
        appService(IManagedPolicyService, stubManagedPolicyService()),
      ),
    );
    await original.get(IAgentLoopService).setModel('other-model');
    await original.get(IWireService).flush();
    await original.dispose();

    const managed = loadManaged({
      'config.toml': 'default_model = "mock-model"\n',
    });
    const resumed = track(
      createTestAgent(
        { persistence: new InMemoryWireRecordPersistence(persistence.records), autoConfigure: false, initialConfig: { models: OTHER_MODEL } },
        appService(IManagedPolicyService, managed),
      ),
    );
    await resumed.restorePersisted();
    await resumed.get(IWireService).flush();

    const loop = resumed.get(IAgentLoopService);
    expect(loop.getModel()).toBe('mock-model');
    expect(loop.resolveModelContext().modelAlias).toBe('mock-model');
  });

  it('refuses to resume when no configured model is allowed by managed policy', async () => {
    const persistence = new InMemoryWireRecordPersistence();
    const original = track(
      createTestAgent({ persistence }, appService(IManagedPolicyService, stubManagedPolicyService())),
    );
    await original.get(IWireService).flush();
    await original.dispose();

    const managed = loadManaged({
      'policy.toml': '[models]\nallowed_models = ["nonexistent-model"]\n',
    });
    const resumed = track(
      createTestAgent(
        { persistence: new InMemoryWireRecordPersistence(persistence.records), autoConfigure: false },
        appService(IManagedPolicyService, managed),
      ),
    );
    const resumeError = await resumed.restorePersisted().catch((error: unknown) => error);
    expect(resumeError).toBeInstanceOf(Error);
    expect((resumeError as Error).message).toMatch(
      /Blocked by managed policy: no configured model satisfies/,
    );
  });

  it('blocks managed-disabled tools at both activation and execution time', async () => {
    const managed = loadManaged({
      'policy.toml': '[tools]\ndisabled = ["Bash"]\n',
    });
    const ctx = track(createTestAgent({}, appService(IManagedPolicyService, managed)));
    const toolPolicy = ctx.get(IAgentToolPolicyService);
    expect(toolPolicy.isToolActive('Bash')).toBe(false);
    expect(toolPolicy.isToolDenied('Bash')).toBe(true);
    const result = await callTool(ctx, 'Bash', { command: 'echo hi' });
    expect(result).toMatchObject({
      isError: true,
      output: 'Blocked by managed policy: tool "Bash" is disabled',
    });
  });

  it('realigns forked agents and rejects illegal fork model overrides', async () => {
    const managed = loadManaged({
      'config.toml': 'default_model = "mock-model"\ndefault_permission_mode = "manual"\n',
    });
    const ctx = track(
      createTestAgent(
        { initialConfig: { models: OTHER_MODEL } },
        appService(IManagedPolicyService, managed),
      ),
    );
    const lifecycle = ctx.get(IAgentLifecycleService);
    const main = lifecycle.get('main')!;
    const forkError = await lifecycle
      .fork(main, { agentId: 'fork-bad', binding: { model: 'other-model' } })
      .catch((error: unknown) => error);
    expect(forkError).toBeInstanceOf(Error);
    expect((forkError as Error).message).toMatch('Blocked by managed policy');

    const forked = await lifecycle.fork(main, { agentId: 'fork-ok' });
    const childHandle = lifecycle.handleOf(forked.agentId)!;
    expect(childHandle.accessor.get(IAgentLoopService).getModel()).toBe('mock-model');
    expect(childHandle.accessor.get(IAgentPermissionModeService).mode).toBe('manual');
  });
});
