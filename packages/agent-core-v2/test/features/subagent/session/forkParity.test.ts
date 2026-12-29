import { appendContext, compactContext } from '../../../agent/contextMemory/stubs';
import type { LoopHookRegistry } from '@moonshot-ai/core/hook/loop/registry';
import { runStepStarting } from '@moonshot-ai/core/hook/loop/run';
import { afterEach, describe, expect, it, vi, type TestContext } from 'vitest';

import { userCancellationReason } from '#/_base/utils/abort';
import { type CollectionView } from '#/_base/di/collection';
import { SyncDescriptor } from '#/_base/di/descriptors';
import { IInstantiationService } from '#/_base/di/instantiation';
import { ScopedAppendLogStore } from '../../../session/scopedAppendLogStore';
import type { IAgentScopeHandle } from '#/_base/di/scope';
import { Event } from '#/_base/event';
import type { ContextMessage } from '#/agent/contextMemory/types';
import { IAgentLoopService } from '#/agent/loop/loop';
import { AgentLoopService } from '#/agent/loop/loopService';
import { onCoreLoopEvent } from '#/agent/loop/coreLoopEvent';
import { IAgentPermissionModeService } from '#/agent/permissionMode/permissionMode';
import { IAgentTaskService } from '#/features/task/agent/task';
import { IHostEnvironment } from '#/os/interface/hostEnvironment';
import { IHostFileSystem } from '#/os/interface/hostFileSystem';
import { IHostProcessService } from '#/os/interface/hostProcess';
import { IAppendLogStore } from '#/persistence/interface/appendLogStore';
import { LocalEnvironment } from '#/environment/localEnvironment';
import type {
  Environment,
  EnvironmentBinding,
  EnvironmentCapability,
  EnvironmentLease,
} from '#/environment/environment';
import { IAgentLifecycleService } from '#/session/agentLifecycle/agentLifecycle';
import { DEFAULT_SUBAGENT_PROFILE } from '#/session/agentLifecycle/profile/profiles';
import { AgentToolContribution } from '#/agent/toolRegistry/toolContribution';
import { IAgentToolActivationService } from '#/agent/toolActivation/toolActivation';
import { IAgentToolRegistryService } from '#/agent/toolRegistry/toolRegistry';
import { IAgentToolPolicyService } from '#/agent/toolPolicy/toolPolicy';
import { IWebSearchProviderService } from '#/features/web/app/webSearch/webSearch';
import { ISessionEventBus } from '#/app/event/eventBus';
import { IFlagService } from '#/app/flag/flag';
import { AUTO_REVIEW_FLAG_ID } from '#/features/autoReview/flag';
import { PROMPT_PREDICTION_FLAG_ID } from '#/features/promptPrediction/promptPrediction';
import { ISessionNotify } from '#/features/notify/sessionNotify';
import { ISessionBtwService } from '#/features/btw/btw';
import { TOWER_WORKER_PROFILE } from '#/features/tower/tower';
import { IAgentReminderService } from '#/features/reminder/reminderService';
import { waitForPrompt } from '../../../agent/loop/stubs';
const SUBAGENT_BACKGROUND_TASK_NOTICE =
  'You are running as a subagent: ending your turn is your final hand-off to the parent agent, and completion notifications that arrive after it reach no one. Do not end your turn while a background task whose result you need is still running. Keep waiting for it with TaskOutput(task_id=..., timeout=...), calling it again after a timeout if needed, or run the command in the foreground with a suitable timeout instead. Still use the waiting time for other useful work on your task when you can.';
import { wrapSystemReminder } from '#/features/reminder/systemReminder';
import { AGENT_WIRE_RECORD_KEY } from '#/wire/record';
import { IProjectInstanceManager, type ProjectInstanceChange } from '#/project/projectInstance/projectInstanceManager';
import { IEnvironmentService, type EnvironmentResolver } from '#/app/environment/environment';

import {
  appService,
  mcpServices,
  permissionModeServices,
  sessionServices,
  telemetryServices,
  openTestAgent,
  testkitAgentFixtures,
  useTestkitModel,
  type TestAgentContext,
} from '../../../harness';
import { McpConnectionManager } from '#/mcpCore/connection-manager';
import { startEchoHttpMcpServer } from '../../../mcpCore/stubs';
import { call, held, reply, say, type ModelRequest, type ViewMessage } from '@moonshot-ai/testkit/model';
import { shapeTool, toolResultCombinations } from '../../../harness/toolResultShapes';
import { stubFlag } from '../../../app/flag/stubs';
import { recordingTelemetry, type TelemetryRecord } from '../../../app/telemetry/stubs';

class TestEnvironmentResolver implements EnvironmentResolver {
  readonly onDidChange = () => ({ dispose: () => {} });
  declare readonly _serviceBrand: undefined;
  private readonly environment: LocalEnvironment;

  constructor(
    @IHostEnvironment environment: IHostEnvironment,
    @IHostFileSystem fs: IHostFileSystem,
    @IHostProcessService processes: IHostProcessService,
  ) {
    this.environment = new LocalEnvironment(environment, fs, processes);
  }

  inspect(_binding: EnvironmentBinding): Environment {
    return this.environment;
  }

  acquire(_binding: EnvironmentBinding, _required?: readonly EnvironmentCapability[]): EnvironmentLease {
    return { environment: this.environment, track: (resource) => resource, dispose: () => {} };
  }

  acquireWhenReady(_binding: EnvironmentBinding, _required?: readonly EnvironmentCapability[]): Promise<EnvironmentLease> {
    return Promise.resolve({ environment: this.environment, track: (resource) => resource, dispose: () => {} });
  }
}

class ToolContributions {
  constructor(@AgentToolContribution readonly view: CollectionView<AgentToolContribution>) {}
}

const CHILD_FINAL_TEXT = 'The inherited task is done.';

function taskReminders(history: readonly (Pick<ContextMessage, 'content'> | Pick<ViewMessage, 'parts'>)[]): string[] {
  return history.flatMap((message) => {
    const parts = 'parts' in message ? message.parts : message.content;
    return parts.flatMap((part) =>
      part.type === 'text' && part.text.includes(SUBAGENT_BACKGROUND_TASK_NOTICE) ? [part.text] : [],
    );
  });
}

const STOPPED_CHILD_PROMPT = 'Find why the parser never terminates.';
const STOPPED_CHILD_FINDING = '已定位 src/parser.ts:42 的循环条件，尚未执行验证。';
const STOPPED_CHILD_DRAFT = 'Drafting the report: the loop never advances 🔁';

function requestTexts(request: ModelRequest, role?: string): string[] {
  return request.view.messages
    .filter((message) => role === undefined || message.role === role)
    .flatMap((message) => message.parts)
    .flatMap((part) => (part.type === 'text' ? [part.text] : []));
}

describe('subagent task reminders and btw request parity', () => {
  const model = useTestkitModel();
  let ctx: TestAgentContext;
  let store: ScopedAppendLogStore;

  afterEach(async () => {
    await ctx.dispose();
  });

  function childWrote(text: string): Promise<void> {
    return new Promise((resolve) => {
      const subscription = onCoreLoopEvent(ctx.get(ISessionEventBus), 'llm.delta.part', (event) => {
        if (event.part.type !== 'text' || !event.part.text.includes(text)) return;
        subscription.dispose();
        resolve();
      });
    });
  }

  async function createSubagentTestCtx(
    flags: IFlagService = stubFlag(true),
    telemetry: TelemetryRecord[] = [],
  ): Promise<void> {
    store = new ScopedAppendLogStore();
    ctx = await openTestAgent(
      { model: model() },
      appService(IAppendLogStore, store),
      appService(IFlagService, {
        ...flags,
        enabled: (id) => id !== AUTO_REVIEW_FLAG_ID && id !== PROMPT_PREDICTION_FLAG_ID && flags.enabled(id),
      }),
      appService(IWebSearchProviderService, {
        _serviceBrand: undefined,
        hasWebSearchProvider: () => true,
        getWebSearchProvider: () => ({ search: () => Promise.resolve([]) }),
      }),
      telemetryServices(recordingTelemetry(telemetry)),
      sessionServices((reg) => {
        reg.defineDescriptor(IEnvironmentService, new SyncDescriptor(TestEnvironmentResolver));
        reg.definePartialInstance(IProjectInstanceManager, {
          onDidChange: Event.None as Event<ProjectInstanceChange>,
          get: () => undefined,
        });
        reg.defineInstance(ISessionNotify, {
          _serviceBrand: undefined,
          ready: Promise.resolve(),
          enabled: true,
        });
      }),
    );
  }

  async function createDirectChild(profile = 'subagent'): Promise<IAgentScopeHandle> {
    const lifecycle = ctx.get(IAgentLifecycleService);
    const childContext = await lifecycle.create({
      agentId: 'direct-child',
      binding: {
        profile,
        ...(profile === 'subagent' ? { resolvedProfile: DEFAULT_SUBAGENT_PROFILE } : {}),
        model: 'mock-model',
      },
    });
    const child = lifecycle.handleOf(childContext.agentId)!;
    await child.accessor.get(IAgentLoopService).ready();
    return child;
  }

  async function runPrompt(agent: IAgentScopeHandle, text = 'continue the task'): Promise<void> {
    const lane = agent.id === 'main' ? model() : model().lane('subagent');
    lane.script(say(CHILD_FINAL_TEXT));
    const loop = agent.accessor.get(IAgentLoopService);
    const { id } = loop.submit({
      role: 'user',
      content: [{ type: 'text', text }],
      attributes: { origin: { kind: 'user' } },
    });
    expect((await waitForPrompt(loop, id, 'settled')).state).toBe('completed');
  }

  function contributedToolNames(): string[] {
    return ctx
      .get(IInstantiationService)
      .createInstance<ToolContributions>(new SyncDescriptor(ToolContributions))
      .view.items.map((contribution) => contribution.options.name);
  }

  it.each(['subagent', TOWER_WORKER_PROFILE])(
    'keeps guidance across steps and turns for a directly created %s',
    async (profile) => {
      await createSubagentTestCtx();
      const child = await createDirectChild(profile);
      child.accessor.get(IAgentPermissionModeService).setMode('yolo');
      model().lane('subagent').script(call('TaskOutput', { timeout: 1 }, { id: 'call_wait' }));

      await runPrompt(child);
      await runPrompt(child);

      expect(model().requests()).toHaveLength(3);
      for (const request of model().requests()) {
        expect(request.view.tools.some((tool) => tool.name === 'TaskOutput')).toBe(true);
        expect(taskReminders(request.view.messages)).toEqual([wrapSystemReminder(SUBAGENT_BACKGROUND_TASK_NOTICE)]);
      }
      expect(taskReminders(child.accessor.get(IAgentLoopService).history())).toHaveLength(1);
    },
  );

  it.each([false, true])(
    'restores a child with a persisted reminder=%s without losing or duplicating guidance',
    async (hasReminder) => {
      await createSubagentTestCtx();
      const original = await createDirectChild();
      appendContext(original.accessor.get(IAgentLoopService),{
        role: 'user',
        content: [{ type: 'text', text: 'task from the previous session' }],
        origin: { kind: 'user' },
      });
      if (hasReminder) {
        original.accessor.get(IAgentReminderService).notify(SUBAGENT_BACKGROUND_TASK_NOTICE, {
          variant: 'subagent_background_task',
        });
      }
      const lifecycle = ctx.get(IAgentLifecycleService);
      const originalContext = lifecycle.get(original.id)!;
      await lifecycle.remove(originalContext);
      expect(
        store
          .recordsFor('sessions/test-workspace/test-session/agents/direct-child', AGENT_WIRE_RECORD_KEY)
          .some((record) =>
            record.type === 'context.append_message' &&
            JSON.stringify(record).includes(SUBAGENT_BACKGROUND_TASK_NOTICE)
          ),
      ).toBe(hasReminder);
      const restoredContext = await lifecycle.create({ agentId: original.id });
      const restored = lifecycle.handleOf(restoredContext.agentId)!;
      expect(restoredContext.generation).not.toBe(originalContext.generation);
      expect(restored.accessor.get(IAgentLoopService).data().profileName).toBe('subagent');
      const history = restored.accessor.get(IAgentLoopService).history();
      expect(taskReminders(history)).toHaveLength(hasReminder ? 1 : 0);

      await runPrompt(restored);

      expect(taskReminders(model().request(0).view.messages)).toHaveLength(1);
      expect(restored.accessor.get(IAgentLoopService).history().slice(0, history.length)).toEqual(history);
    },
  );

  it('sends a restored child the history the live child sent, background task guidance included', async () => {
    await createSubagentTestCtx();
    const original = await createDirectChild();
    await runPrompt(original, 'start the task');
    const lifecycle = ctx.get(IAgentLifecycleService);
    await lifecycle.remove(lifecycle.get(original.id)!);
    const restoredContext = await lifecycle.create({ agentId: original.id });
    await runPrompt(lifecycle.handleOf(restoredContext.agentId)!);

    const [live, resumed] = model().requests();
    expect(taskReminders(live!.view.messages)).toHaveLength(1);
    expect(resumed!.view.messages.slice(0, live!.view.messages.length)).toEqual(live!.view.messages);
  });

  it.each([false, true])(
    're-injects after compaction, including inside the next step hook chain=%s',
    async (insideStep) => {
      await createSubagentTestCtx();
      if (insideStep) {
        const addLoopHook = AgentLoopService.prototype.addLoopHook;
        const spy = vi.spyOn(AgentLoopService.prototype, 'addLoopHook').mockImplementation(function (this: AgentLoopService, registration) {
          if (registration.point !== 'step.starting' || registration.id !== 'context-injector') {
            return addLoopHook.call(this, registration);
          }
          spy.mockRestore();
          const loop = this as unknown as IAgentLoopService;
          addLoopHook.call(this, {
            id: 'test-compaction',
            point: 'step.starting',
            hook: () => {
              compactContext(loop, {
                summary: 'The child still needs to finish the task.',
                compactedCount: loop.history().length,
                tokensBefore: 1000,
              });
            },
          });
          return addLoopHook.call(this, registration);
        });
      }
      const child = await createDirectChild();
      const context = child.accessor.get(IAgentLoopService);
      await runPrompt(child);
      expect(taskReminders(context.history())).toHaveLength(1);
      if (!insideStep) {
        compactContext(context,{
          summary: 'The child still needs to finish the task.',
          compactedCount: context.history().length,
          tokensBefore: 1000,
        });
      }
      expect(taskReminders(context.history())).toHaveLength(insideStep ? 1 : 0);

      await runPrompt(child, 'finish the task');

      expect(model().requests()).toHaveLength(2);
      expect(taskReminders(model().request(1).view.messages)).toHaveLength(1);
      expect(taskReminders(context.history())).toHaveLength(1);
    },
  );

  it.each(['profile', 'session'] as const)(
    'omits guidance when the registered TaskOutput tool is disabled by %s',
    async (restriction) => {
      await createSubagentTestCtx();
      const child = await createDirectChild();
      expect(child.accessor.get(IAgentToolRegistryService).resolve('TaskOutput')).toBeDefined();
      if (restriction === 'profile') {
        child.accessor.get(IAgentLoopService).update({ disallowedTools: ['TaskOutput'] });
      } else {
        await child.accessor.get(IAgentToolPolicyService).setSessionDisabledTools(['TaskOutput']);
      }

      await runPrompt(child);

      expect(taskReminders(model().request(0).view.messages)).toHaveLength(0);
    },
  );

  it('re-evaluates TaskOutput availability when session-disabled tools change after creation', async () => {
    await createSubagentTestCtx();
    const child = await createDirectChild();
    expect(child.accessor.get(IAgentToolRegistryService).resolve('TaskOutput')).toBeDefined();
    await child.accessor.get(IAgentToolPolicyService).setSessionDisabledTools(['TaskOutput']);
    expect(child.accessor.get(IAgentToolPolicyService).isToolActive('TaskOutput')).toBe(false);

    await runPrompt(child);

    expect(taskReminders(model().request(0).view.messages)).toHaveLength(0);
    await child.accessor.get(IAgentToolPolicyService).setSessionDisabledTools([]);
    expect(child.accessor.get(IAgentToolPolicyService).isToolActive('TaskOutput')).toBe(true);
    await child.accessor.get(IAgentToolActivationService).activate();
    await runPrompt(child);
    expect(taskReminders(model().request(1).view.messages)).toHaveLength(1);
  });

  it('does not depend on unrelated tool descriptions when checking TaskOutput availability', async () => {
    await createSubagentTestCtx();
    const child = await createDirectChild();
    const list = vi.spyOn(child.accessor.get(IAgentToolRegistryService), 'list').mockImplementation(() => {
      throw new Error('unexpected unrelated tool description evaluation');
    });

    const loop = child.accessor.get(IAgentLoopService);
    const registry = Reflect.get(loop, 'loopHooks') as LoopHookRegistry;
    const injector = registry.list().find((entry) => entry.id === 'context-injector');
    if (injector === undefined) throw new Error('expected context-injector hook');
    await runStepStarting(
      registry.hook,
      { turnId: 0, step: 2, messages: loop.rawHistory(), profile: {}, append: () => {} },
      new AbortController().signal,
    );
    loop.flushReminders();

    expect(list).toHaveBeenCalled();
    expect(taskReminders(child.accessor.get(IAgentLoopService).history())).toHaveLength(1);
  });

  it('keeps btw system, tools and inherited history identical to main', async () => {
    await createSubagentTestCtx();
    await ctx.get(IAgentLoopService).bindProfile({ profile: 'agent', model: 'mock-model' });
    ctx.get(IAgentLoopService).update({ activeToolNames: contributedToolNames() });
    const lifecycle = ctx.get(IAgentLifecycleService);
    const main = lifecycle.handleOf('main')!;
    main.accessor.get(IAgentPermissionModeService).setMode('yolo');
    model().script(call('Write', { path: '/tmp/fork-tool-result-note.txt', content: 'probe' }, { id: 'call_write' }));
    await runPrompt(main);
    const projectedToolResult = main.accessor.get(IAgentLoopService).history()
      .find((message) => message.role === 'tool' && message.toolCallId === 'call_write');
    expect(projectedToolResult?.note).toBeDefined();
    expect(projectedToolResult?.content.some((part) => part.type === 'text' && part.text.includes('<system>'))).toBe(false);
    main.accessor.get(IAgentLoopService).update({ activeToolNames: ['Read', 'Grep', 'Glob'] });
    const childId = await ctx.get(ISessionBtwService).start();
    const child = lifecycle.handleOf(childId)!;

    await runPrompt(child);

    const childToolResult = child.accessor.get(IAgentLoopService).history()
      .find((message) => message.role === 'tool' && message.toolCallId === 'call_write');
    expect(childToolResult?.note).toBeDefined();
    expect(childToolResult?.content.some((part) => part.type === 'text' && part.text.includes('<system>'))).toBe(false);

    const parentReq = model().request(1).view;
    const childReq = model().request(2).view;
    expect(parentReq.tools.some((tool) => tool.name === 'TaskOutput')).toBe(true);
    const parentToolResult = parentReq.messages.find((message) => message.role === 'tool' && message.callId === 'call_write');
    expect(parentToolResult?.parts.some((part) => part.type === 'text' && part.text.includes('<system>'))).toBe(true);
    expect(childReq.tools).toEqual(parentReq.tools);
    expect(childReq.system).toBe(parentReq.system);
    expect(childReq.messages.slice(0, parentReq.messages.length)).toEqual(parentReq.messages);
    expect(model().requests()).toHaveLength(3);
  });

  async function expectForkBaselineParity(timing: 'startup' | 'runtime', context: TestContext): Promise<void> {
    const server = await startEchoHttpMcpServer();
    const manager = new McpConnectionManager();
    const fixtures = testkitAgentFixtures(
      mcpServices({ manager }),
      appService(IFlagService, stubFlag(true)),
    );
    try {
      await fixtures.model(context, async (model) => {
        await fixtures.agent({ model }, async (agent) => {
          agent.configure({ tools: ['Read', 'mcp__*'] });
          const config = { srv: { transport: 'http' as const, url: server.url, deferred: false } };
          if (timing === 'startup') await manager.connectAll(config);
          await agent.restorePersisted();
          await agent.rpc.setPermission({ mode: 'yolo' });
          if (timing === 'runtime') await manager.connectAll(config);

          const childId = await agent.get(ISessionBtwService).start();
          const child = agent.get(IAgentLifecycleService).handleOf(childId)!;
          const childLoop = child.accessor.get(IAgentLoopService);
          expect(childLoop.baselineTools()).toEqual(agent.get(IAgentLoopService).baselineTools());
          expect(child.accessor.get(IAgentToolRegistryService).resolve('mcp__srv__echo')).toBeDefined();

          model.lane('subagent').script(say('child'));
          const prompt = childLoop.submit({ role: 'user', content: [{ type: 'text', text: 'side question' }] });
          expect((await waitForPrompt(childLoop, prompt.id, 'settled')).state).toBe('completed');

          model.script(say('first'));
          await agent.rpc.prompt({ input: [{ type: 'text', text: 'start' }] });
          await agent.untilTurnEnd();
          model.script(say('second'));
          await agent.rpc.prompt({ input: [{ type: 'text', text: 'continue' }] });
          await agent.untilTurnEnd();

          const parentTools = model.requests('main')[1]!.view.tools.map((tool) => tool.name);
          expect(parentTools).toEqual(timing === 'startup' ? ['mcp__srv__echo', 'Read'] : ['Read']);
          expect(model.requests('main')[0]!.view.tools.map((tool) => tool.name)).toEqual(parentTools);
          expect(model.requests('subagent')[0]!.view.tools.map((tool) => tool.name)).toEqual(parentTools);
        });
      });
    } finally {
      await manager.shutdown();
      await server.close();
    }
  }

  it('keeps the fork baseline identical after startup MCP discovery', (context) => expectForkBaselineParity('startup', context));

  it('keeps the fork baseline identical after runtime MCP discovery', (context) => expectForkBaselineParity('runtime', context));

  it('keeps btw cache probes usage-driven when main compacts', async () => {
    const telemetry: TelemetryRecord[] = [];
    await createSubagentTestCtx(stubFlag(true), telemetry);
    await ctx.get(IAgentLoopService).bindProfile({ profile: 'agent', model: 'mock-model' });
    ctx.get(IAgentLoopService).update({ activeToolNames: contributedToolNames() });
    const lifecycle = ctx.get(IAgentLifecycleService);
    const main = lifecycle.handleOf('main')!;
    await runPrompt(main);

    const beforeCompaction = await ctx.get(ISessionBtwService).start();
    await runPrompt(lifecycle.handleOf(beforeCompaction)!);
    const context = main.accessor.get(IAgentLoopService);
    compactContext(context,{
      summary: 'The main agent still needs to finish the task.',
      compactedCount: context.history().length,
      tokensBefore: 1000,
    });
    const afterCompaction = await ctx.get(ISessionBtwService).start();
    await runPrompt(lifecycle.handleOf(afterCompaction)!);

    const probes = telemetry
      .filter((record) => record.event === 'prompt_cache_probe')
      .map((record) => record.properties ?? {});
    expect(probes.map((probe) => probe['agent_id'])).toEqual([beforeCompaction, afterCompaction]);
    for (const probe of probes) {
      expect(probe).toMatchObject({ source: 'fork' });
      expect(probe['tools_match']).toBeUndefined();
      expect(probe['system_prompt_match']).toBeUndefined();
      expect(probe['parent_input_tokens']).toBeUndefined();
      expect(probe['parent_request_gap_ms']).toBeUndefined();
    }
  });

  it('hands a stopped background subagent its run text back through TaskStop without extra requests', async () => {
    await createSubagentTestCtx();
    const childWroteDraft = childWrote(STOPPED_CHILD_DRAFT);
    const profile = ctx.get(IAgentLoopService);
    await ctx.get(IAgentLoopService).bindProfile({ profile: 'agent', model: 'mock-model' });
    profile.update({ activeToolNames: contributedToolNames() });
    ctx.get(IAgentPermissionModeService).setMode('yolo');
    model().script(
      call('Agent', { description: 'trace parser loop', prompt: STOPPED_CHILD_PROMPT, run_in_background: true }, { id: 'call_agent' }),
      async (request) => {
        await model().hold('child-draft').reached();
        await childWroteDraft;
        const taskId = /task_id: (agent-[0-9a-z]+)/.exec(requestTexts(request).join('\n'))?.[1];
        return call('TaskStop', { task_id: taskId }, { id: 'call_stop' });
      },
      say('Stopped the subagent.'),
    );
    model().lane('subagent').script(
      reply(say(STOPPED_CHILD_FINDING), call('Read', { path: 'src/parser.ts' }, { id: 'call_read' })),
      held('child-draft', reply(say(STOPPED_CHILD_DRAFT), say(' unfinished')), 1),
    );

    const loop = ctx.get(IAgentLoopService);
    const { id } = loop.submit({
      role: 'user',
      content: [{ type: 'text', text: 'investigate the parser loop in the background' }],
      attributes: { origin: { kind: 'user' } },
    });
    expect((await waitForPrompt(loop, id, 'settled')).state).toBe('completed');
    await loop.settled();

    expect(model().requests('main')).toHaveLength(3);
    expect(model().requests('subagent')).toHaveLength(2);
    const stopResult = model().requests('main')[2]!.view.messages
      .filter((message) => message.role === 'tool' && message.callId === 'call_stop')
      .flatMap((message) => message.parts)
      .map((part) => (part.type === 'text' ? part.text : ''))
      .join('\n');
    expect(stopResult).toContain('status: killed');
    expect(stopResult).not.toContain(STOPPED_CHILD_PROMPT);
    expect(JSON.stringify(model().requests('main')[2]!.view.messages)).toContain('<notification id=');

    const tasks = ctx.get(IAgentTaskService);
    const [task] = tasks.list(false);
    expect(task).toMatchObject({ kind: 'agent', status: 'killed' });
    const output = await tasks.getOutputSnapshot(task!.taskId, 64 * 1024);
    expect(output.preview.indexOf(STOPPED_CHILD_FINDING)).toBeLessThan(
      output.preview.indexOf(STOPPED_CHILD_DRAFT),
    );
    expect(output.preview.split(STOPPED_CHILD_DRAFT)).toHaveLength(2);
  });

  it('records the text a foreground subagent wrote when the user interrupts the parent turn', async () => {
    await createSubagentTestCtx();
    const childWroteFinding = childWrote(STOPPED_CHILD_FINDING);
    const profile = ctx.get(IAgentLoopService);
    await ctx.get(IAgentLoopService).bindProfile({ profile: 'agent', model: 'mock-model' });
    profile.update({ activeToolNames: contributedToolNames() });
    ctx.get(IAgentPermissionModeService).setMode('yolo');
    model().script(call('Agent', { description: 'trace parser loop', prompt: STOPPED_CHILD_PROMPT }, { id: 'call_agent' }));
    model().lane('subagent').script(held('child-finding', reply(say(STOPPED_CHILD_FINDING), say(' unfinished')), 1));

    const loop = ctx.get(IAgentLoopService);
    const { id } = loop.submit({
      role: 'user',
      content: [{ type: 'text', text: 'investigate the parser loop' }],
      attributes: { origin: { kind: 'user' } },
    });
    await model().hold('child-finding').reached();
    await childWroteFinding;
    loop.cancel(undefined, userCancellationReason());
    expect((await waitForPrompt(loop, id, 'settled')).state).toBe('cancelled');

    expect(model().requests('main')).toHaveLength(1);
    expect(model().requests('subagent')).toHaveLength(1);
    const agentResult = ctx
      .get(IAgentLoopService)
      .history()
      .filter((message) => message.role === 'tool' && message.toolCallId === 'call_agent')
      .flatMap((message) => message.content)
      .map((part) => (part.type === 'text' ? part.text : ''))
      .join('\n');
    expect(agentResult).toContain('stop_reason: cancelled');
    expect(agentResult).toContain('[partial output]');
    expect(agentResult).toContain(STOPPED_CHILD_FINDING);
  });

  it('forwards resolvedProfile when forking with an explicit binding override', async () => {
    await createSubagentTestCtx();
    const lifecycle = ctx.get(IAgentLifecycleService);
    const mainContext = lifecycle.get('main')!;
    const forked = await lifecycle.fork(mainContext, {
      agentId: 'forked-subagent',
      binding: {
        profile: 'subagent',
        resolvedProfile: DEFAULT_SUBAGENT_PROFILE,
      },
    });
    const forkedLoop = lifecycle.handleOf(forked.agentId)!.accessor.get(IAgentLoopService);
    expect(forkedLoop.data().profileName).toBe('subagent');
  });
});

describe('btw inherited tool results', () => {
  it('hands a btw child every combination of tool result exactly as main sent it', async (context) => {
    const fixtures = testkitAgentFixtures(permissionModeServices('yolo'), appService(IAppendLogStore, new ScopedAppendLogStore()));
    await fixtures.model(context, async (model) => {
      await fixtures.agent({ model }, async (agent) => {
        const combinations = toolResultCombinations();
        agent.get(IAgentToolRegistryService).register(shapeTool('Shape', combinations));
        await agent.restorePersisted();
        const shapes = Object.keys(combinations);
        model.script(
          ...shapes.map((shape, index) => call('Shape', { shape }, { id: `call_${String(index)}` })),
          say('Every combination came back.'),
        );
        await agent.rpc.prompt({ input: [{ type: 'text', text: 'Return every combination.' }] });
        await agent.untilTurnEnd();

        const childId = await agent.get(ISessionBtwService).start();
        const childLoop = agent.get(IAgentLifecycleService).handleOf(childId)!.accessor.get(IAgentLoopService);
        model.lane('subagent').script(say('child'));
        const prompt = childLoop.submit({ role: 'user', content: [{ type: 'text', text: 'side question' }] });
        expect((await waitForPrompt(childLoop, prompt.id, 'completed')).state).toBe('completed');

        const sentByMain = sentToolMessages(model.requests('main').at(-1)!);
        expect(sentByMain).toHaveLength(shapes.length);
        expect(sentToolMessages(model.requests('subagent')[0]!)).toEqual(sentByMain);
      });
    });
  });
});

function sentToolMessages(request: ModelRequest): readonly unknown[] {
  const { messages } = request.body as { readonly messages: readonly { readonly role: string }[] };
  return messages.filter((message) => message.role === 'tool');
}
