import { afterEach, beforeEach, describe, expect, it, vi, type TestContext } from 'vitest';
import { appendContext } from '../../agent/contextMemory/stubs';
import { createControlledPromise } from '@antfu/utils';
import { call, say, type FakeModel, type ModelRequest } from '@moonshot-ai/testkit/model';

import { IAgentConversationUndoService } from '#/agent/undo/undo';
import type { ContextMessage, PromptOrigin } from '#/agent/contextMemory/types';
import { IAgentLoopService } from '#/agent/loop/loop';
import type { AgentCoreTool } from '#/agent/toolExecutor/toolExecutor';
import { textToolReturn, type AgentToolPrepared } from '#/agent/toolExecutor/toolPrepared';
import type { ToolPreparation, ToolReturn } from '@moonshot-ai/core/tool/types';
import { IAgentToolExecutorService } from '#/agent/toolExecutor/toolExecutor';
import { IAgentToolRegistryService } from '#/agent/toolRegistry/toolRegistry';
import { IAgentStateService } from '#/agent/state/agentState';
import { IAgentToolSelectService } from '#/features/toolSelect/toolSelect';
import { IAgentToolSelectAnnouncementsService } from '#/features/toolSelect/toolSelectAnnouncements';
import { isToolSelectAnnouncementDisclosure, LOADABLE_TOOLS_VARIANT } from '#/features/toolSelect/dynamicTools';
import { toolSelectKey } from '#/features/toolSelect/toolSelectOps';
import { IAgentUserToolService } from '#/agent/userTool/userTool';
import { McpConnectionManager } from '#/mcpCore/connection-manager';
import { McpOAuthService } from '#/mcpCore/oauth/service';
import { ISessionMcpHandle } from '#/features/mcp/session/sessionMcpHandle';
import { IConfigService } from '#/app/config/config';
import { MCP_SECTION } from '#/features/mcp/app/mcpConfig/configSection';
import '#/features/toolSelect/tools/select-tools/selectToolsTool';

import {
  InMemoryWireRecordPersistence,
  createTestAgent,
  mcpServices,
  openTestAgent,
  sessionService,
  testkitAgentFixtures,
  useTestkitModel,
  useTestkitModels,
  wireRecordPersistenceServices,
  type TestAgentContext,
  type TestkitAgentFixtures,
} from '../../harness';
import { createMemoryMcpOAuthStore, startEchoHttpMcpServer } from '../../mcpCore/stubs';
import type { Message } from '@moonshot-ai/core/llm/message';
import { waitForPrompt } from '../../agent/loop/stubs';

function toolsOf(message: Message | undefined) {
  return message?.role === 'system' ? message.tools : undefined;
}

interface WireMessage {
  readonly role: string;
  readonly tools?: readonly {
    readonly function: {
      readonly name: string;
      readonly description?: string;
      readonly parameters?: unknown;
    };
  }[];
}

function messagesOf(request: ModelRequest): readonly WireMessage[] {
  return (request.body as { readonly messages: readonly WireMessage[] }).messages;
}

function schemaToolsOf(message: WireMessage | undefined) {
  return message?.role === 'system' ? message.tools?.map((tool) => tool.function) : undefined;
}

const MCP_ALPHA = 'mcp__srv__alpha';
const DASHBOARD_TOOL = 'dashboard_create';

const DISCLOSURE_CAPABILITIES = {
  image_in: false,
  video_in: false,
  audio_in: false,
  thinking: false,
  tool_use: true,
  maxContextSize: 128_000,
  dynamically_loaded_tools: true,
} as const;

class StubMcpTool implements AgentCoreTool<Record<string, unknown>> {
  description: string;
  readonly parameters: Record<string, unknown>;
  calls = 0;

  constructor(readonly name: string, parameters?: Record<string, unknown>) {
    this.description = `${name} desc`;
    this.parameters = parameters ?? {
      type: 'object',
      properties: { query: { type: 'string' } },
      additionalProperties: false,
    };
  }

  prepare(): ToolPreparation<AgentToolPrepared> {
    return { type: 'execute', prepared: { description: `stub ${this.name}`, approvalRule: this.name } };
  }

  execute(): ToolReturn {
    this.calls += 1;
    return textToolReturn('mcp ok');
  }
}

function selectToolsCall(id: string, names: readonly string[]) {
  return call('select_tools', { names }, { id });
}

function toolNames(tools: readonly { readonly name: string }[]): string[] {
  return tools.map((tool) => tool.name);
}

function historyText(history: readonly ContextMessage[]): string {
  return history
    .flatMap((message) => message.content)
    .map((part) => (part.type === 'text' ? part.text : ''))
    .join('\n');
}

function viewText(request: { readonly view: { readonly messages: readonly { readonly text: string }[] } }): string {
  return request.view.messages.map((message) => message.text).join('\n');
}

async function withTestkitMcpAgent(
  context: TestContext,
  mcp: { readonly ready: Promise<void>; readonly onWait: () => void },
  body: (agent: TestkitAgentFixtures['agent'], model: TestkitAgentFixtures['model']) => Promise<void>,
): Promise<void> {
  const startedAt = Date.now();
  let settledAt: number | undefined;
  void mcp.ready.then(
    () => { settledAt = Date.now(); },
    () => { settledAt = Date.now(); },
  );
  const connectionManager = new McpConnectionManager();
  vi.spyOn(connectionManager, 'initialLoadDurationMs').mockImplementation(
    () => Math.max(0, (settledAt ?? Date.now()) - startedAt),
  );
  const fixtures = testkitAgentFixtures(sessionService(ISessionMcpHandle, {
    _serviceBrand: undefined,
    get ready() {
      mcp.onWait();
      return mcp.ready;
    },
    connectionManager,
  }));
  await fixtures.model(context, async (model) => {
    await fixtures.agent({ model }, async (agent) => body(agent, model));
  });
}

describe('progressive tool disclosure end-to-end', () => {
  const newModel = useTestkitModels();
  let model: FakeModel;
  let ctx: TestAgentContext;
  let alpha: StubMcpTool;
  let registration: { dispose(): void } | undefined;
  let mcpReady: Promise<void>;
  let onMcpWait: () => void;

  beforeEach(async () => {
    model = newModel();
    mcpReady = Promise.resolve();
    onMcpWait = () => {};
    ctx = createTestAgent({ model }, sessionService(ISessionMcpHandle, {
      _serviceBrand: undefined,
      get ready() {
        onMcpWait();
        return mcpReady;
      },
      connectionManager: new McpConnectionManager(),
    }));
    await ctx.open();
    ctx.get(IAgentToolSelectService);
    ctx.get(IAgentToolSelectAnnouncementsService);
    ctx.get(IAgentToolExecutorService);
    ctx.configure({ modelCapabilities: DISCLOSURE_CAPABILITIES });
    await ctx.restorePersisted();
    await ctx.rpc.setPermission({ mode: 'yolo' });
    alpha = new StubMcpTool(MCP_ALPHA);
    registration = ctx
      .get(IAgentToolRegistryService)
      .register(alpha, { source: 'mcp', disclosure: 'deferred' });
  });

  afterEach(async () => {
    registration?.dispose();
    await ctx.dispose();
  });

  it('announces MCP tools discovered during startup in the first model request', async (context) => {
    const ready = createControlledPromise<void>();
    const waiting = createControlledPromise<void>();
    await withTestkitMcpAgent(context, { ready, onWait: waiting.resolve }, async (agent, model) => {
      agent.get(IAgentToolSelectService);
      agent.get(IAgentToolSelectAnnouncementsService);
      agent.get(IAgentToolExecutorService);
      agent.configure({ modelCapabilities: DISCLOSURE_CAPABILITIES });

      const restored = agent.restorePersisted();
      await waiting;
      expect(model.requests('main')).toHaveLength(0);
      registration = agent.get(IAgentToolRegistryService)
        .register(alpha, { source: 'mcp', disclosure: 'deferred' });
      ready.resolve();
      await restored;
      await agent.rpc.setPermission({ mode: 'yolo' });
      model.script(say('done'));
      await agent.rpc.prompt({ input: [{ type: 'text', text: 'use the server tool' }] });
      await agent.untilTurnEnd();

      const firstWire = model.requests('main')[0]!;
      expect(firstWire.view.tools.map((tool) => tool.name)).not.toContain(MCP_ALPHA);
      expect(firstWire.view.tools.map((tool) => tool.name)).toContain('select_tools');
      expect(agent.get(IAgentStateService).get(toolSelectKey).initial?.map((tool) => tool.name))
        .toContain(MCP_ALPHA);
      expect(viewText(firstWire)).toContain(MCP_ALPHA);
    });
  });

  it('announces the current loadable catalog in one delta on the first request after compaction', async (context) => {
    await withTestkitMcpAgent(context, { ready: Promise.resolve(), onWait: () => {} }, async (agent, model) => {
      agent.get(IAgentToolSelectService);
      agent.get(IAgentToolSelectAnnouncementsService);
      agent.get(IAgentToolExecutorService);
      agent.configure({ modelCapabilities: DISCLOSURE_CAPABILITIES });
      await agent.restorePersisted();
      const registry = agent.get(IAgentToolRegistryService);
      const toolSelect = agent.get(IAgentToolSelectService);
      const initial = registry.register(new StubMcpTool('mcp__srv__initial'), { source: 'mcp', disclosure: 'deferred' });
      model.script(say('first reply'));
      await agent.rpc.prompt({ input: [{ type: 'text', text: 'first' }] });
      await agent.untilTurnEnd();
      const transient = registry.register(new StubMcpTool('mcp__srv__transient'), { source: 'mcp', disclosure: 'deferred' });
      await toolSelect.prepareForRequest();
      transient.dispose();
      await toolSelect.prepareForRequest();
      registry.register(new StubMcpTool('mcp__srv__kept'), { source: 'mcp', disclosure: 'deferred' });
      await toolSelect.prepareForRequest();
      initial.dispose();
      model.lane('compaction').script(say('Compacted summary.'));
      const compacted = agent.once('compaction.completed');
      await agent.rpc.beginCompaction({});
      await compacted;

      model.script(say('after compaction'));
      await agent.rpc.prompt({ input: [{ type: 'text', text: 'next' }] });
      await agent.untilTurnEnd();

      const announcements = model.requests('main').at(-1)!.view.messages
        .map((message) => message.text)
        .filter((text) => text.includes('<tools_added>') || text.includes('<tools_removed>'));
      expect(announcements).toHaveLength(1);
      expect(announcements[0]).toContain('<tools_removed>\nmcp__srv__initial\n</tools_removed>');
      expect(announcements[0]).toContain('<tools_added>\nmcp__srv__kept\n</tools_added>');
      expect(announcements[0]).not.toContain('mcp__srv__transient');
      await agent.expectResumeMatches();
    });
  });

  async function expectStartupToolExposed(
    context: TestContext,
    disclosure: 'inline' | 'deferred',
    dynamicallyLoaded: boolean,
  ): Promise<void> {
    const ready = createControlledPromise<void>();
    const waiting = createControlledPromise<void>();
    await withTestkitMcpAgent(context, { ready, onWait: waiting.resolve }, async (agent, model) => {
      agent.get(IAgentToolSelectService);
      agent.get(IAgentToolSelectAnnouncementsService);
      agent.get(IAgentToolExecutorService);
      agent.configure({
        modelCapabilities: { ...DISCLOSURE_CAPABILITIES, dynamically_loaded_tools: dynamicallyLoaded },
      });

      const restored = agent.restorePersisted();
      await waiting;
      expect(model.requests('main')).toHaveLength(0);
      registration = agent.get(IAgentToolRegistryService)
        .register(alpha, { source: 'mcp', disclosure });
      ready.resolve();
      await restored;
      await agent.rpc.setPermission({ mode: 'yolo' });
      model.script(say('done'));
      await agent.rpc.prompt({ input: [{ type: 'text', text: 'use the server tool' }] });
      await agent.untilTurnEnd();

      const firstWire = model.requests('main')[0]!;
      expect(firstWire.view.tools.map((tool) => tool.name)).toContain(MCP_ALPHA);
      expect(agent.get(IAgentStateService).get(toolSelectKey).initial?.map((tool) => tool.name))
        .toContain(MCP_ALPHA);
      const schema = firstWire.view.tools.find((tool) => tool.name === MCP_ALPHA);
      expect(schema?.parameters).toEqual(alpha.parameters);
      expect(schema).not.toHaveProperty('deferred', true);
    });
  }

  it('exposes inline MCP tools discovered during startup in the first request tools (dynamic: true)', (context) =>
    expectStartupToolExposed(context, 'inline', true));

  it('exposes inline MCP tools discovered during startup in the first request tools (dynamic: false)', (context) =>
    expectStartupToolExposed(context, 'inline', false));

  it('exposes deferred MCP tools discovered during startup in the first request tools (dynamic: false)', (context) =>
    expectStartupToolExposed(context, 'deferred', false));

  it('cancels a prompt queued while startup MCP discovery is pending without sending a request', async (context) => {
    const ready = createControlledPromise<void>();
    const waiting = createControlledPromise<void>();
    await withTestkitMcpAgent(context, { ready, onWait: waiting.resolve }, async (agent, model) => {
      agent.configure({ modelCapabilities: DISCLOSURE_CAPABILITIES });

      const loop = agent.get(IAgentLoopService);
      const { id } = loop.submit({
        role: 'user',
        content: [{ type: 'text', text: 'use the server tool' }],
      });
      await waiting;
      expect(model.requests('main')).toHaveLength(0);
      loop.cancel({ promptId: id });
      ready.resolve();
      await agent.restorePersisted();
      await waitForPrompt(loop, id, 'settled');

      expect(loop.promptSnapshot(id)?.state).toBe('cancelled');
      expect(model.requests('main')).toHaveLength(0);
    });
  });

  it('caps the startup MCP wait at 2s without cancelling, then announces and calls late deferred tools', async (context) => {
    const ready = createControlledPromise<void>();
    const waiting = createControlledPromise<void>();
    await withTestkitMcpAgent(context, { ready, onWait: waiting.resolve }, async (agent, model) => {
      vi.useFakeTimers();
      try {
        agent.get(IAgentToolSelectService);
        agent.get(IAgentToolSelectAnnouncementsService);
        agent.get(IAgentToolExecutorService);
        agent.configure({ modelCapabilities: DISCLOSURE_CAPABILITIES });

        let restoredSettled = false;
        const restored = agent.restorePersisted().then(() => {
          restoredSettled = true;
        });
        await waiting;
        await vi.advanceTimersByTimeAsync(1_999);
        expect(restoredSettled).toBe(false);
        await vi.advanceTimersByTimeAsync(1);
        expect(restoredSettled).toBe(true);
        await restored;

        await agent.rpc.setPermission({ mode: 'yolo' });
        model.script(say('first reply'));
        await agent.rpc.prompt({ input: [{ type: 'text', text: 'start while the server is still booting' }] });
        await agent.untilTurnEnd();
        expect(toolNames(model.requests('main')[0]!.view.tools)).not.toContain(MCP_ALPHA);

        registration = agent.get(IAgentToolRegistryService)
          .register(alpha, { source: 'mcp', disclosure: 'deferred' });
        ready.resolve();

        model.script(
          call('select_tools', { names: [MCP_ALPHA] }, { id: 'call_select_late' }),
          call(MCP_ALPHA, { query: 'moon' }, { id: 'call_alpha_late', invalid: true }),
          say('done'),
        );
        await agent.rpc.prompt({ input: [{ type: 'text', text: 'use the late server tool' }] });
        await agent.untilTurnEnd();

        const requests = model.requests('main');
        expect(viewText(requests[1]!)).toContain(`<tools_added>\n${MCP_ALPHA}\n</tools_added>`);
        expect(viewText(requests[2]!)).toContain(`Loaded: ${MCP_ALPHA}`);
        const body = requests[2]!.body as {
          readonly messages?: readonly {
            readonly tools?: readonly {
              readonly function?: { readonly name?: string; readonly parameters?: unknown };
            }[];
          }[];
        };
        const loadedSchema = (body.messages ?? [])
          .flatMap((message) => message.tools ?? [])
          .find((tool) => tool.function?.name === MCP_ALPHA);
        expect(loadedSchema?.function?.parameters).toEqual(alpha.parameters);
        expect(alpha.calls).toBe(1);
        expect(agent.get(IAgentLoopService).baselineTools().map((tool) => tool.name)).not.toContain(MCP_ALPHA);
      } finally {
        vi.useRealTimers();
      }
    });
  });

  it.for(['deferred', 'inline'] as const)(
    'keeps late-connected %s MCP tools out of top-level tools when dynamic loading is unsupported',
    async (disclosure, context) => {
      const ready = createControlledPromise<void>();
      const waiting = createControlledPromise<void>();
      await withTestkitMcpAgent(context, { ready, onWait: waiting.resolve }, async (agent, model) => {
        vi.useFakeTimers();
        try {
          agent.get(IAgentToolSelectService);
          agent.get(IAgentToolSelectAnnouncementsService);
          agent.get(IAgentToolExecutorService);
          agent.configure({ modelCapabilities: { ...DISCLOSURE_CAPABILITIES, dynamically_loaded_tools: false } });

          const restored = agent.restorePersisted();
          await waiting;
          await vi.advanceTimersByTimeAsync(2_000);
          await restored;

          await agent.rpc.setPermission({ mode: 'yolo' });
          model.script(say('first reply'));
          await agent.rpc.prompt({ input: [{ type: 'text', text: 'first turn' }] });
          await agent.untilTurnEnd();
          const firstTools = model.requests('main')[0]!.view.tools;
          expect(toolNames(firstTools)).not.toContain(MCP_ALPHA);

          registration = agent.get(IAgentToolRegistryService)
            .register(alpha, { source: 'mcp', disclosure });
          ready.resolve();

          model.script(say('done'));
          await agent.rpc.prompt({ input: [{ type: 'text', text: 'check the late server tool' }] });
          await agent.untilTurnEnd();

          const secondWire = model.requests('main')[1]!;
          expect(secondWire.view.tools).toEqual(firstTools);
          expect(toolNames(secondWire.view.tools)).not.toContain('select_tools');
          expect(viewText(secondWire)).toContain(`<tools_unavailable>\n${MCP_ALPHA}\n</tools_unavailable>`);
          expect(viewText(secondWire)).not.toContain('<tools_added>');
          expect(viewText(secondWire)).toContain('The available tools changed during this session.');
          expect(viewText(secondWire)).not.toContain('Use the select_tools tool');
        } finally {
          vi.useRealTimers();
        }
      });
    },
  );

  it('does not wait for pending startup MCP discovery when KIMI_MCP_STARTUP_WAIT_MS is 0', async (context) => {
    vi.stubEnv('KIMI_MCP_STARTUP_WAIT_MS', '0');
    const ready = createControlledPromise<void>();
    const waiting = createControlledPromise<void>();
    await withTestkitMcpAgent(context, { ready, onWait: waiting.resolve }, async (agent, model) => {
      agent.get(IAgentToolSelectService);
      agent.get(IAgentToolSelectAnnouncementsService);
      agent.get(IAgentToolExecutorService);
      agent.configure({ modelCapabilities: DISCLOSURE_CAPABILITIES });

      await agent.restorePersisted();
      await agent.rpc.setPermission({ mode: 'yolo' });
      model.script(say('immediate'));
      await agent.rpc.prompt({ input: [{ type: 'text', text: 'go' }] });
      await agent.untilTurnEnd();
      expect(model.requests('main')).toHaveLength(1);
      ready.resolve();
    });
  });

  it('batches simultaneous inline tool parameter updates into one reminder and keeps the frozen baseline', async () => {
    const registry = ctx.get(IAgentToolRegistryService);
    const firstRegistration = registry.register(new StubMcpTool('mcp__srv__first'), { source: 'mcp', disclosure: 'inline' });
    const secondRegistration = registry.register(new StubMcpTool('mcp__srv__second'), { source: 'mcp', disclosure: 'inline' });
    const reorderedRegistration = registry.register(
      new StubMcpTool('mcp__srv__reordered', {
        type: 'object',
        properties: { beta: { type: 'number', description: 'b' }, alpha: { type: 'string', description: 'a' } },
        required: ['alpha'],
      }),
      { source: 'mcp', disclosure: 'inline' },
    );
    try {
      model.script(say('seeded'));
      await ctx.rpc.prompt({ input: [{ type: 'text', text: 'seed baseline' }] });
      await ctx.untilTurnEnd();
      const frozenTools = model.requests('main')[0]!.view.tools;
      const initialSelectTools = ctx.get(IAgentStateService).get(toolSelectKey).initial ?? [];
      expect(toolNames(initialSelectTools)).toEqual(expect.arrayContaining(['mcp__srv__first', 'mcp__srv__second', 'mcp__srv__reordered']));

      firstRegistration.dispose();
      secondRegistration.dispose();
      reorderedRegistration.dispose();
      registry.register(
        new StubMcpTool('mcp__srv__first', { type: 'object', properties: { firstId: { type: 'string' } } }),
        { source: 'mcp', disclosure: 'inline' },
      );
      registry.register(
        new StubMcpTool('mcp__srv__second', { type: 'object', properties: { secondId: { type: 'string' } } }),
        { source: 'mcp', disclosure: 'inline' },
      );
      registry.register(
        new StubMcpTool('mcp__srv__reordered', {
          required: ['alpha'],
          properties: { alpha: { description: 'a', type: 'string' }, beta: { description: 'b', type: 'number' } },
          type: 'object',
        }),
        { source: 'mcp', disclosure: 'inline' },
      );

      model.script(say('after updates'));
      await ctx.rpc.prompt({ input: [{ type: 'text', text: 'continue after updates' }] });
      await ctx.untilTurnEnd();

      const pending = () => ctx.get(IAgentLoopService).messages().filter((message) => {
        const origin = message.attributes?.origin as PromptOrigin | undefined;
        return origin?.kind === 'injection' && origin.variant === 'tool_update_pending';
      });
      expect(pending()).toHaveLength(1);
      expect(historyText(pending())).toContain(
        'Tools "mcp__srv__first", "mcp__srv__second" have updates, but the updates are not applied in this session. Continue using the currently registered versions.',
      );
      expect(historyText(pending())).not.toContain('mcp__srv__reordered');
      const origin = pending()[0]!.attributes?.origin as Extract<PromptOrigin, { kind: 'injection' }>;
      expect(origin.disclosure).toEqual({
        signatures: [expect.stringMatching(/^[0-9a-f]{64}$/), expect.stringMatching(/^[0-9a-f]{64}$/)],
      });
      const secondWire = model.requests('main')[1]!;
      expect(secondWire.view.tools).toEqual(frozenTools);
      expect(viewText(secondWire)).toContain('Tools "mcp__srv__first", "mcp__srv__second" have updates');

      model.script(say('no repeat'));
      await ctx.rpc.prompt({ input: [{ type: 'text', text: 'continue without changes' }] });
      await ctx.untilTurnEnd();
      expect(pending()).toHaveLength(1);
      expect(model.requests('main')[2]!.view.tools).toEqual(frozenTools);
    } finally {
      registry.unregister('mcp__srv__first');
      registry.unregister('mcp__srv__second');
      registry.unregister('mcp__srv__reordered');
    }
  });

  it('announces, loads, preserves schemas through replacements and restore, and keeps the baseline stable', async () => {
    const inlineName = 'mcp__srv__inline';
    const inlineTool = new StubMcpTool(inlineName);
    const inlineRegistration = ctx.get(IAgentToolRegistryService).register(inlineTool, {
      source: 'mcp',
      disclosure: 'deferred',
    });
    model.script(selectToolsCall('call_select_1', [MCP_ALPHA, inlineName]));
    model.script(call(MCP_ALPHA, { query: 'moon' }, { id: 'call_alpha_1', invalid: true }));
    model.script(say('done'));

    await ctx.rpc.prompt({ input: [{ type: 'text', text: 'try the srv alpha tool' }] });
    await ctx.untilTurnEnd();
    const initialTools = ctx.get(IAgentStateService).get(toolSelectKey).initial;
    const initialAnnouncements = ctx.get(IAgentLoopService).messages().filter(
      (message) => {
        const origin = message.attributes?.origin;
        return origin?.kind === 'injection' && (origin as Extract<PromptOrigin, { kind: 'injection' }>).variant === LOADABLE_TOOLS_VARIANT;
      },
    );
    expect(initialAnnouncements).toHaveLength(1);
    expect(initialAnnouncements[0]).toMatchObject({
      attributes: {
        origin: {
          disclosure: { kind: 'delta', added: [
            { name: MCP_ALPHA },
            { name: inlineName },
          ] },
        },
      },
    });

    inlineRegistration.dispose();
    const updatedInlineTool = new StubMcpTool(inlineName);
    updatedInlineTool.description = `${inlineName} updated desc`;
    ctx.get(IAgentToolRegistryService).register(updatedInlineTool, { source: 'mcp', disclosure: 'inline' });
    model.script(call(inlineName, { query: 'moon' }, { id: 'call_inline_1', invalid: true }));
    model.script(say('after inline replacement'));
    await ctx.rpc.prompt({ input: [{ type: 'text', text: 'try the replacement inline tool' }] });
    await ctx.untilTurnEnd();

    const runtimeTool = 'mcp__srv__runtime';
    const runtimeRegistration = ctx.get(IAgentToolRegistryService).register(new StubMcpTool(runtimeTool), {
      source: 'mcp',
      disclosure: 'deferred',
    });
    model.script(say('runtime added'));
    await ctx.rpc.prompt({ input: [{ type: 'text', text: 'announce the runtime addition' }] });
    await ctx.untilTurnEnd();
    runtimeRegistration.dispose();
    model.script(say('runtime removed'));
    await ctx.rpc.prompt({ input: [{ type: 'text', text: 'announce the runtime removal' }] });
    await ctx.untilTurnEnd();

    ctx.configure({
      provider: { type: 'kimi', model: 'no-dynamic-tools' },
      modelCapabilities: { ...DISCLOSURE_CAPABILITIES, dynamically_loaded_tools: false },
    });
    model.script(say('after switch'));
    await ctx.rpc.prompt({ input: [{ type: 'text', text: 'continue after the model switch' }] });
    await ctx.untilTurnEnd();
    ctx.configure({ provider: { type: 'kimi', model: 'mock-model' }, modelCapabilities: DISCLOSURE_CAPABILITIES });
    model.script(say('dynamic again'));
    await ctx.rpc.prompt({ input: [{ type: 'text', text: 'switch back to dynamic tools' }] });
    await ctx.untilTurnEnd();

    expect(model.requests()).toHaveLength(9);
    const previous = ctx;
    const priorCalls = [...model.requests()];
    const previousRegistry = previous.get(IAgentToolRegistryService);
    const previousToolSelect = previous.get(IAgentToolSelectService);
    const previousLoop = previous.get(IAgentLoopService);
    const records = await previous.persistedWireRecords();
    await previous.dispose();
    registration = undefined;
    model = newModel();
    ctx = createTestAgent({ model }, wireRecordPersistenceServices(new InMemoryWireRecordPersistence(records)));
    await ctx.restorePersisted();
    await ctx.rpc.setPermission({ mode: 'yolo' });
    expect(ctx.get(IAgentStateService).get(toolSelectKey).initial).toEqual(initialTools);
    expect(ctx.get(IAgentToolRegistryService).resolve(MCP_ALPHA)).toBeUndefined();
    ctx.configure({ provider: { type: 'kimi', model: 'mock-model' }, modelCapabilities: DISCLOSURE_CAPABILITIES });
    model.script(say('after restore'));
    await ctx.rpc.prompt({ input: [{ type: 'text', text: 'continue after restore' }] });
    await ctx.untilTurnEnd();
    await ctx.dispatcher.flush();
    expect(model.requests()).toHaveLength(1);

    const firstWire = priorCalls[0]!;
    expect(toolNames(firstWire.view.tools)).not.toContain(MCP_ALPHA);
    expect(toolNames(firstWire.view.tools)).not.toContain(inlineName);
    expect(toolNames(firstWire.view.tools)).toContain('select_tools');
    expect(viewText(firstWire)).toContain('<tools_added>');
    expect(viewText(firstWire)).toContain(MCP_ALPHA);

    const secondWire = priorCalls[1]!;
    const schemaMessages = messagesOf(secondWire).filter(
      (message) => schemaToolsOf(message)?.some((tool) => tool.name === MCP_ALPHA),
    );
    expect(schemaMessages).toHaveLength(1);
    const alphaFromSchema = schemaToolsOf(schemaMessages[0])!.find((tool) => tool.name === MCP_ALPHA)!;
    expect(alphaFromSchema.parameters).toEqual(alpha.parameters);
    expect(secondWire.view.tools).toEqual(firstWire.view.tools);
    expect(priorCalls[2]!.view.tools).toEqual(firstWire.view.tools);

    const beforeInlineCall = priorCalls[3]!;
    const afterInlineCall = priorCalls[4]!;
    for (const wire of [beforeInlineCall, afterInlineCall]) {
      expect(wire.view.tools).toEqual(firstWire.view.tools);
      expect(toolNames(wire.view.tools)).not.toContain(inlineName);
      const historical = messagesOf(wire).flatMap((message) => schemaToolsOf(message) ?? [])
        .filter((tool) => tool.name === inlineName);
      expect(historical).toHaveLength(1);
      expect(historical[0]?.description).toBe(`${inlineName} desc`);
    }
    expect(viewText(beforeInlineCall)).not.toContain('has an updated description');
    expect(viewText(beforeInlineCall)).not.toContain(`${inlineName} updated desc`);
    expect(previousRegistry.resolve(inlineName)).toBe(updatedInlineTool);
    const currentInlineSchema = previousToolSelect.shapeTools(previousRegistry.list())
      .find((tool) => tool.name === inlineName);
    expect(currentInlineSchema?.description).toBe(`${inlineName} updated desc`);
    expect(currentInlineSchema).not.toHaveProperty('deferred');
    expect(previousLoop.messages().filter(
      (message) => {
        const origin = message.attributes?.origin;
        return origin?.kind === 'injection' && (origin as Extract<PromptOrigin, { kind: 'injection' }>).variant === 'tool_update_pending';
      },
    )).toHaveLength(0);

    const addedWire = priorCalls[5]!;
    const removedWire = priorCalls[6]!;
    expect(addedWire.view.tools).toEqual(firstWire.view.tools);
    expect(removedWire.view.tools).toEqual(firstWire.view.tools);
    expect(viewText(addedWire)).toContain(`<tools_added>\n${runtimeTool}\n</tools_added>`);
    expect(viewText(removedWire)).toContain(`<tools_removed>\n${runtimeTool}\n</tools_removed>`);
    const runtimeHistory = historyText(previousLoop.messages());
    const addedIndex = runtimeHistory.indexOf(`<tools_added>\n${runtimeTool}\n</tools_added>`);
    const removedIndex = runtimeHistory.indexOf(`<tools_removed>\n${runtimeTool}\n</tools_removed>`);
    expect(addedIndex).toBeGreaterThanOrEqual(0);
    expect(removedIndex).toBeGreaterThan(addedIndex);

    const switchWire = priorCalls[7]!;
    expect(ctx.get(IAgentLoopService).data().activeToolNames).toBeUndefined();
    expect(ctx.get(IAgentToolSelectService).defaultTools(false).map((tool) => tool.name))
      .toContain(MCP_ALPHA);
    expect(toolNames(switchWire.view.tools)).not.toContain(MCP_ALPHA);
    expect(toolNames(switchWire.view.tools)).not.toContain(inlineName);
    expect(toolNames(switchWire.view.tools)).not.toContain(runtimeTool);
    expect(toolNames(switchWire.view.tools)).not.toContain('select_tools');
    expect(viewText(switchWire)).toContain(runtimeTool);
    expect(viewText(switchWire)).toContain('The available tools changed during this session.');
    expect(viewText(switchWire)).not.toContain('Use the select_tools tool');
    const isLifecyclePart = (part: ContextMessage['content'][number]) =>
      part.type === 'text' && part.meta?.kind === 'tool_lifecycle';
    expect(previousLoop.messages().flatMap((message) => message.content).some(isLifecyclePart)).toBe(true);
    expect(previousToolSelect.shapeHistory(previousLoop.messages(), false)
      .flatMap((message) => message.content).some(isLifecyclePart)).toBe(false);

    const dynamicAgainWire = priorCalls[8]!;
    expect(toolNames(dynamicAgainWire.view.tools)).toContain('select_tools');
    expect(toolNames(dynamicAgainWire.view.tools)).not.toContain(MCP_ALPHA);
    expect(toolNames(dynamicAgainWire.view.tools)).not.toContain(inlineName);
    expect(toolNames(dynamicAgainWire.view.tools)).not.toContain(runtimeTool);
    expect(messagesOf(dynamicAgainWire).flatMap((message) => schemaToolsOf(message) ?? [])
      .filter((tool) => tool.name === inlineName)).toHaveLength(1);

    const restoredWire = model.requests()[0]!;
    expect(toolNames(restoredWire.view.tools)).toContain('select_tools');
    expect(toolNames(restoredWire.view.tools)).not.toContain(MCP_ALPHA);
    expect(messagesOf(restoredWire).flatMap((message) => schemaToolsOf(message) ?? [])
      .filter((tool) => tool.name === inlineName)).toHaveLength(1);
    expect(viewText(restoredWire)).toContain(`<tools_removed>\n${MCP_ALPHA}\n${inlineName}\n</tools_removed>`);

    const restoredRecords = await ctx.persistedWireRecords();
    const snapshotHashes = new Set([...records, ...restoredRecords].flatMap((record) =>
      record.type === 'llm.tools_snapshot' ? [record['hash'] as string] : []));
    expect(snapshotHashes.size).toBe(2);
    expect(ctx.get(IAgentLoopService).messages().some((message) =>
      {
                                                        const origin = message.attributes?.origin;
                                                        return origin?.kind === 'injection' && (origin as Extract<PromptOrigin, { kind: 'injection' }>).variant === LOADABLE_TOOLS_VARIANT;
                                                      })).toBe(true);
    expect(ctx.get(IAgentLoopService).messages().flatMap((message) => message.content)).toContainEqual(
      expect.objectContaining({
        type: 'text',
        meta: expect.objectContaining({ kind: 'tool_lifecycle', removed: [runtimeTool] }),
      }),
    );

    expect(alpha.calls).toBe(1);
    expect(inlineTool.calls).toBe(0);
    expect(updatedInlineTool.calls).toBe(1);
  });

  it('loads and dispatches a user tool registered through the domain service', async () => {
    ctx.get(IAgentUserToolService).register({
      name: DASHBOARD_TOOL,
      description: 'Create a dashboard.',
      parameters: {
        type: 'object',
        properties: { title: { type: 'string' } },
        required: ['title'],
        additionalProperties: false,
      },
      disclosure: 'deferred',
    });
    model.script(selectToolsCall('call_select_1', [DASHBOARD_TOOL]));
    model.script(call(DASHBOARD_TOOL, { title: 'Operations' }, { id: 'call_dashboard_1', invalid: true }));
    model.script(say('done'));

    await ctx.rpc.prompt({ input: [{ type: 'text', text: 'create a dashboard' }] });
    await ctx.untilToolCall({ output: 'dashboard-created' });
    await ctx.untilTurnEnd();

    const firstWire = model.requests()[0]!;
    expect(toolNames(firstWire.view.tools)).not.toContain(DASHBOARD_TOOL);
    expect(viewText(firstWire)).toContain(DASHBOARD_TOOL);

    const secondWire = model.requests()[1]!;
    const injected = messagesOf(secondWire).find((message) =>
      schemaToolsOf(message)?.some((tool) => tool.name === DASHBOARD_TOOL),
    );
    expect(schemaToolsOf(injected)?.find((tool) => tool.name === DASHBOARD_TOOL)?.parameters).toEqual({
      type: 'object',
      properties: { title: { type: 'string' } },
      required: ['title'],
      additionalProperties: false,
    });
    expect(secondWire.view.tools).toEqual(firstWire.view.tools);
    expect(historyText(ctx.get(IAgentLoopService).messages())).toContain(
      `Loaded: ${DASHBOARD_TOOL}`,
    );
    expect(historyText(ctx.get(IAgentLoopService).messages())).toContain(
      'dashboard-created',
    );
  });

  it('keeps the selected schema across undo and reports it as already available on reselect', async () => {
    appendContext(ctx.get(IAgentLoopService),{
      role: 'user',
      content: [{ type: 'text', text: 'earlier question' }],
      origin: { kind: 'user' },
    });

    model.script(selectToolsCall('call_select_1', [MCP_ALPHA]));
    model.script(say('alpha is loaded'));
    await ctx.rpc.prompt({ input: [{ type: 'text', text: 'load alpha' }] });
    await ctx.untilTurnEnd();

    model.expectCacheBreak('undo rewrites the history', { at: 'history' });
    await ctx.get(IAgentConversationUndoService).undo(1);
    const afterUndo = ctx.get(IAgentLoopService).messages();
    expect(afterUndo.some((message) => toolsOf(message)?.some((tool) => tool.name === MCP_ALPHA))).toBe(
      true,
    );

    model.script(selectToolsCall('call_select_2', [MCP_ALPHA]));
    model.script(say('reloaded'));
    await ctx.rpc.prompt({ input: [{ type: 'text', text: 'load alpha again' }] });
    await ctx.untilTurnEnd();

    const afterReload = ctx.get(IAgentLoopService).messages();
    expect(
      afterReload.some((message) => toolsOf(message)?.some((tool) => tool.name === MCP_ALPHA)),
    ).toBe(true);
    expect(historyText(afterReload)).toContain('Already available: mcp__srv__alpha');
    expect(historyText(afterReload)).not.toContain('Loaded: mcp__srv__alpha');
  });

  it('reports select_tools as callable despite a profile allowlist omission, but respects an explicit deny', async () => {
    ctx.get(IAgentLoopService).update({ activeToolNames: ['Read'] });
    model.script(selectToolsCall('call_select_self', ['select_tools']));
    model.script(say('done'));
    await ctx.rpc.prompt({ input: [{ type: 'text', text: 'select the selection tool' }] });
    await ctx.untilTurnEnd();

    const text = historyText(ctx.get(IAgentLoopService).messages());
    expect(text).toContain('"select_tools" is already available — call it directly;');
    expect(text).not.toContain('disabled by the current tool policy');
    expect(text).not.toContain('Unknown tool: select_tools');
    expect(ctx.get(IAgentToolSelectService).load(['select_tools'])).toMatchObject({
      alreadyCallable: ['select_tools'],
      consecutiveFailures: 0,
    });

    ctx.get(IAgentLoopService).update({ disallowedTools: ['select_tools'] });
    expect(ctx.get(IAgentToolSelectService).load(['select_tools'])).toMatchObject({
      alreadyCallable: [],
      policyDenied: ['select_tools'],
    });
  });

  it('answers not-available-in-this-session for a host-denied name', async () => {
    ctx.get(IAgentLoopService).update({ disallowedTools: ['Automation'] });

    model.script(selectToolsCall('call_select_1', ['Automation']));
    model.script(say('ok'));
    await ctx.rpc.prompt({ input: [{ type: 'text', text: 'select automation' }] });
    await ctx.untilTurnEnd();

    const text = historyText(ctx.get(IAgentLoopService).messages());
    expect(text).toContain(
      '"Automation" is disabled by the current tool policy. select_tools cannot enable it. ' +
        'Do not retry unless the policy changes; use an available tool instead.',
    );
  });

  it('loads an announced user tool with an MCP-like name despite an MCP deny glob', async () => {
    registration?.dispose();
    registration = ctx.get(IAgentToolRegistryService).register(alpha, {
      source: 'user',
      disclosure: 'deferred',
    });
    ctx.get(IAgentLoopService).update({ disallowedTools: ['mcp__srv__*'] });
    model.script(selectToolsCall('call_select_1', [MCP_ALPHA]));
    model.script(say('done'));
    await ctx.rpc.prompt({ input: [{ type: 'text', text: 'load the announced tool' }] });
    await ctx.untilTurnEnd();

    const text = historyText(ctx.get(IAgentLoopService).messages());
    expect(text).toContain(`<tools_added>\n${MCP_ALPHA}\n</tools_added>`);
    expect(text).toContain(`Loaded: ${MCP_ALPHA}`);
    expect(text).not.toContain('disabled by the current tool policy');
  });

  it('reports a loaded MCP tool as currently unavailable after its server disconnects', async () => {
    model.script(selectToolsCall('call_select_1', [MCP_ALPHA]));
    model.script(say('loaded'));
    await ctx.rpc.prompt({ input: [{ type: 'text', text: 'load alpha' }] });
    await ctx.untilTurnEnd();
    expect(historyText(ctx.get(IAgentLoopService).messages())).toContain(
      `Loaded: ${MCP_ALPHA}`,
    );

    registration?.dispose();
    registration = undefined;

    model.script(selectToolsCall('call_select_2', [MCP_ALPHA]));
    model.script(say('ok'));
    await ctx.rpc.prompt({ input: [{ type: 'text', text: 'select alpha again' }] });
    await ctx.untilTurnEnd();

    const text = historyText(ctx.get(IAgentLoopService).messages());
    expect(text).toContain(
      `"${MCP_ALPHA}" was previously selected or loaded but is no longer registered. ` +
        'select_tools cannot restore it. Do not select it again unless a new <tools_added> announcement lists it.',
    );
    expect(text).not.toContain(`Already available: ${MCP_ALPHA}`);
  });

  it('resets the call streak on success but preserves unrelated name failures in the same turn', async () => {
    model.script(selectToolsCall('guess_1', ['Automation']));
    model.script(selectToolsCall('guess_2', ['AutomationList']));
    model.script(selectToolsCall('guess_3', ['mcp__example__automation']));
    model.script(selectToolsCall('load_alpha', [MCP_ALPHA]));
    model.script(selectToolsCall('guess_4', ['Automation']));
    model.script(say('done'));
    await ctx.rpc.prompt({ input: [{ type: 'text', text: 'select a tool' }] });
    await ctx.untilTurnEnd();

    const text = historyText(ctx.get(IAgentLoopService).messages());
    expect(text).toContain('Unknown tool: mcp__example__automation.');
    expect(text.match(/3 consecutive select_tools calls/g)).toHaveLength(1);
    expect(text).toContain(`Loaded: ${MCP_ALPHA}`);
    expect(text).not.toContain('4 consecutive select_tools calls');
    expect(text).toContain('"Automation" has already failed selection 2 times');
  });

  it('escalates to stop-retry wording when the same unknown name is selected twice', async () => {
    model.script(selectToolsCall('call_select_1', ['mcp__srv__ghost']));
    model.script(say('ok'));
    await ctx.rpc.prompt({ input: [{ type: 'text', text: 'load ghost' }] });
    await ctx.untilTurnEnd();
    expect(historyText(ctx.get(IAgentLoopService).messages())).toContain(
      'Unknown tool: mcp__srv__ghost.',
    );

    model.script(selectToolsCall('call_select_2', ['mcp__srv__ghost']));
    model.script(say('ok'));
    await ctx.rpc.prompt({ input: [{ type: 'text', text: 'load ghost again' }] });
    await ctx.untilTurnEnd();
    expect(historyText(ctx.get(IAgentLoopService).messages())).toContain(
      '"mcp__srv__ghost" has already failed selection 2 times. ' +
        'Stop retrying this name until its availability changes.',
    );
  });
});

describe('same-turn MCP tool replacement', () => {
  const model = useTestkitModel();
  it.each([true, false])('authenticates and calls the replacement tool with deferred=%s', async (deferred) => {
    const server = await startEchoHttpMcpServer({ bearerToken: 'test-token' });
    const oauthService = new McpOAuthService({ store: createMemoryMcpOAuthStore() });
    const authenticating = createControlledPromise<void>();
    const authorized = createControlledPromise<void>();
    vi.spyOn(oauthService, 'beginAuthorization').mockResolvedValue({
      waitId: 'tool-select-auth-wait',
      authorizationUrl: new URL('https://example.test/authorize'),
      complete: async () => {
        authenticating.resolve();
        await authorized;
        await oauthService.getProvider('srv', server.url).saveTokens({
          access_token: 'test-token',
          token_type: 'Bearer',
        });
      },
      cancel: async () => {},
    });
    const manager = new McpConnectionManager({ oauthService });
    const ctx = await openTestAgent({ model: model() }, mcpServices({ manager }));
    const authenticate = 'mcp__srv__authenticate';
    const echo = 'mcp__srv__echo';
    try {
      ctx.get(IAgentToolSelectService);
      ctx.get(IAgentToolSelectAnnouncementsService);
      ctx.get(IAgentToolExecutorService);
      ctx.configure({ modelCapabilities: DISCLOSURE_CAPABILITIES });
      await ctx.restorePersisted();
      await ctx.rpc.setPermission({ mode: 'yolo' });
      await manager.connectAll({ srv: { transport: 'http', url: server.url, deferred } });
      expect(manager.get('srv')?.status).toBe('needs-auth');
      expect(ctx.get(IAgentToolRegistryService).resolve(authenticate)).toBeDefined();

      if (deferred) model().script(selectToolsCall('select_authenticate', [authenticate]));
      model().script(call(authenticate, {}, { id: 'authenticate', invalid: true }));
      model().script(selectToolsCall('select_echo', [echo]));
      model().script(call(echo, { text: 'authorized echo' }, { id: 'echo', invalid: true }));
      model().script(say('done'));

      await ctx.rpc.prompt({ input: [{ type: 'text', text: 'authenticate and echo' }] });
      await authenticating;
      expect(model().requests()).toHaveLength(deferred ? 2 : 1);
      authorized.resolve();
      await ctx.untilTurnEnd();

      expect(manager.get('srv')?.status).toBe('connected');
      expect(ctx.get(IAgentToolRegistryService).resolve(authenticate)).toBeUndefined();
      expect(ctx.get(IAgentToolRegistryService).resolve(echo)).toBeDefined();
      expect(model().requests()).toHaveLength(deferred ? 5 : 4);
      const afterAuthentication = model().requests()[deferred ? 2 : 1]!;
      const beforeEcho = model().requests()[deferred ? 3 : 2]!;
      const context = ctx.get(IAgentLoopService).messages();
      expect(context.filter((message) => message.attributes?.origin?.kind === 'user')).toHaveLength(1);
      expect(context.some((message) => message.role === 'tool' &&
        message.content.some((part) => part.type === 'text' && part.text === 'authorized echo'))).toBe(true);
      const announcements = context.filter((message) =>
        {
                                             const origin = message.attributes?.origin;
                                             return origin?.kind === 'injection' && (origin as Extract<PromptOrigin, { kind: 'injection' }>).variant === LOADABLE_TOOLS_VARIANT;
                                           });
      const catalog = viewText(afterAuthentication);
      expect([...catalog.matchAll(/<tools_added>\n([\s\S]*?)\n<\/tools_added>/g)]
        .map((match) => match[1])).toEqual(deferred ? [authenticate, echo] : [echo]);
      expect([...catalog.matchAll(/<tools_removed>\n([\s\S]*?)\n<\/tools_removed>/g)]
        .map((match) => match[1])).toEqual([authenticate]);
      expect(announcements).toHaveLength(deferred ? 2 : 1);
      expect(announcements.every((message) => {
  const origin = message.attributes?.origin as Extract<PromptOrigin, { kind: 'injection' }> | undefined;
  return origin?.kind === 'injection'
    && isToolSelectAnnouncementDisclosure(origin.disclosure)
    && origin.disclosure.kind === 'delta';
})).toBe(true);
      expect(messagesOf(afterAuthentication).flatMap((message) => schemaToolsOf(message) ?? [])
        .some((tool) => tool.name === echo)).toBe(false);
      const schema = messagesOf(beforeEcho).flatMap((message) => schemaToolsOf(message) ?? [])
        .find((tool) => tool.name === echo);
      expect(schema).toBeDefined();
      expect(schema!.parameters).toEqual(manager.resolved('srv')?.tools[0]?.parameters);
      expect(toolNames(beforeEcho.view.tools)).not.toContain(echo);
      expect(model().requests().every((call) => JSON.stringify(call.view.tools) ===
        JSON.stringify(model().requests()[0]!.view.tools))).toBe(true);
    } finally {
      authorized.resolve();
      await ctx.dispose();
      await manager.shutdown();
      await oauthService.shutdown();
      await server.close();
      vi.restoreAllMocks();
    }
  });
});

const correctionTest = it.extend<TestkitAgentFixtures>(testkitAgentFixtures());

describe('deferred tool argument validation', () => {
  correctionTest('returns schema-invalid deferred tool arguments as a tool result without executing', async ({ agent, model }) => {
    agent.configure({ modelCapabilities: DISCLOSURE_CAPABILITIES });
    const weather = new StubMcpTool('deferred_weather');
    const registration = agent.get(IAgentToolRegistryService).register(weather, {
      source: 'mcp',
      disclosure: 'deferred',
    });
    try {
      await agent.restorePersisted();
      await agent.rpc.setPermission({ mode: 'yolo' });
      model.script(
        call('select_tools', { names: ['deferred_weather'] }, { id: 'select-weather', invalid: true }),
        call('deferred_weather', {}, { id: 'rejected-deferred', rawArguments: '{"query":42}', invalid: true }),
        call('deferred_weather', { query: 'sf' }, { id: 'valid-deferred', invalid: true }),
        say('done'),
      );

      await agent.rpc.prompt({ input: [{ type: 'text', text: 'load and call the deferred weather tool' }] });
      await agent.untilTurnEnd();

      expect(model.requests('main')).toHaveLength(4);
      const followUp = model.requests('main')[2]!;
      expect(followUp.view.system).not.toContain('was not executed because its arguments were invalid');
      const serialized = JSON.stringify(followUp.view.messages);
      expect(serialized).toContain('rejected-deferred');
      expect(serialized).toContain('Invalid args for tool');
      expect(weather.calls).toBe(1);
    } finally {
      registration.dispose();
    }
  });
});

const restoreMcpTest = it.extend<TestkitAgentFixtures>(testkitAgentFixtures());

describe('MCP startup reconciliation on session restore', () => {
  const ECHO = 'mcp__srv__echo';

  async function seedPersistedSession(
    model: TestkitAgentFixtures['model'],
    server: { readonly url: string },
    deferred: boolean,
  ): Promise<InMemoryWireRecordPersistence> {
    const manager = new McpConnectionManager();
    const ctx = await openTestAgent(mcpServices({ manager }), { model });
    try {
      ctx.get(IAgentToolSelectService);
      ctx.get(IAgentToolSelectAnnouncementsService);
      ctx.configure({ modelCapabilities: DISCLOSURE_CAPABILITIES });
      await ctx.restorePersisted();
      await manager.connectAll({ srv: { transport: 'http', url: server.url, deferred } });
      model.script(say('seed'));
      await ctx.rpc.prompt({ input: [{ type: 'text', text: 'seed' }] });
      await ctx.untilTurnEnd();
      return new InMemoryWireRecordPersistence(await ctx.persistedWireRecords());
    } finally {
      await ctx.dispose();
      await manager.shutdown();
    }
  }

  restoreMcpTest.for([false, true] as const)(
    'waits for initial MCP within the startup budget before the first resumed request (deferred=%s)',
    async (deferred, { model }) => {
      let holdInitialize = false;
      const initializeStarted = createControlledPromise<void>();
      const releaseInitialize = createControlledPromise<void>();
      const server = await startEchoHttpMcpServer({
        intercept: async (request) => {
          if (!holdInitialize || !request.rpcMethods.includes('initialize')) return undefined;
          initializeStarted.resolve();
          await releaseInitialize;
          return undefined;
        },
      });
      let manager: McpConnectionManager | undefined;
      let resumed: TestAgentContext | undefined;
      try {
        const persistence = await seedPersistedSession(model, server, deferred);
        expect(model.requests('main')).toHaveLength(1);
        holdInitialize = true;
        const nextManager = new McpConnectionManager();
        manager = nextManager;
        resumed = createTestAgent(
          wireRecordPersistenceServices(persistence),
          sessionService(ISessionMcpHandle, {
            _serviceBrand: undefined,
            get ready() {
              return nextManager.waitForInitialLoad();
            },
            connectionManager: nextManager,
          }),
          { model },
        );
        await resumed.wire.open();
        resumed.get(IAgentToolSelectService);
        resumed.get(IAgentToolSelectAnnouncementsService);
        resumed.configure({ modelCapabilities: DISCLOSURE_CAPABILITIES });
        const connecting = nextManager.connectAll({ srv: { transport: 'http', url: server.url, deferred } });
        await initializeStarted;
        expect(nextManager.get('srv')?.status).toBe('pending');

        model.script(say('resumed'));
        const prompted = resumed.rpc.prompt({ input: [{ type: 'text', text: 'continue' }] });
        expect(nextManager.get('srv')?.status).toBe('pending');
        expect(model.requests('main')).toHaveLength(1);

        releaseInitialize.resolve();
        await connecting;
        await prompted;
        await resumed.untilTurnEnd();

        expect(model.requests('main')).toHaveLength(2);
        const state = resumed.get(IAgentStateService).get(toolSelectKey);
        expect(state.current.some((tool) => tool.name === ECHO)).toBe(true);
        expect(state.changes.flatMap((change) => change.removed.map((tool) => tool.name))).not.toContain(ECHO);
      } finally {
        releaseInitialize.resolve();
        if (resumed !== undefined) await resumed.dispose();
        if (manager !== undefined) await manager.shutdown();
        await server.close();
      }
    },
  );

  restoreMcpTest.for(['connects-without-tool', 'fails'] as const)(
    'keeps restored MCP tools while their server is pending past the startup wait and removes them once settled (%s)',
    async (outcome, { model }) => {
      let holdInitialize = false;
      let failInitialize = false;
      const initializeStarted = createControlledPromise<void>();
      const releaseInitialize = createControlledPromise<void>();
      const server = await startEchoHttpMcpServer({
        intercept: async (request) => {
          if (failInitialize) return { status: 403, json: { error: 'startup rejected' } };
          if (!holdInitialize || !request.rpcMethods.includes('initialize')) return undefined;
          initializeStarted.resolve();
          await releaseInitialize;
          return failInitialize ? { status: 403, json: { error: 'startup rejected' } } : undefined;
        },
      });
      let manager: McpConnectionManager | undefined;
      let resumed: TestAgentContext | undefined;
      try {
        const persistence = await seedPersistedSession(model, server, true);
        holdInitialize = true;
        const nextManager = new McpConnectionManager();
        manager = nextManager;
        resumed = createTestAgent(
          wireRecordPersistenceServices(persistence),
          sessionService(ISessionMcpHandle, {
            _serviceBrand: undefined,
            get ready() {
              return nextManager.waitForInitialLoad();
            },
            connectionManager: nextManager,
          }),
          { model },
        );
        await resumed.wire.open();
        resumed.get(IAgentToolSelectService);
        resumed.get(IAgentToolSelectAnnouncementsService);
        resumed.configure({ modelCapabilities: DISCLOSURE_CAPABILITIES });
        await resumed.get(IConfigService).set(MCP_SECTION, { startupWaitMs: 0 });
        const connecting = nextManager.connectAll({ srv: { transport: 'http', url: server.url, deferred: true } });
        await initializeStarted;
        expect(nextManager.get('srv')?.status).toBe('pending');

        model.script(say('while pending'));
        await resumed.rpc.prompt({ input: [{ type: 'text', text: 'continue while pending' }] });
        await resumed.untilTurnEnd();
        expect(nextManager.get('srv')?.status).toBe('pending');
        const pendingState = resumed.get(IAgentStateService).get(toolSelectKey);
        expect(pendingState.current.some((tool) => tool.name === ECHO)).toBe(true);
        expect(pendingState.changes.flatMap((change) => change.removed.map((tool) => tool.name))).not.toContain(ECHO);

        if (outcome === 'connects-without-tool') server.removeTool('echo');
        else failInitialize = true;
        releaseInitialize.resolve();
        await connecting;
        expect(nextManager.get('srv')?.status).toBe(outcome === 'fails' ? 'failed' : 'connected');

        model.script(say('after settle'));
        await resumed.rpc.prompt({ input: [{ type: 'text', text: 'continue after settle' }] });
        await resumed.untilTurnEnd();
        const settledState = resumed.get(IAgentStateService).get(toolSelectKey);
        expect(settledState.current.some((tool) => tool.name === ECHO)).toBe(false);
        expect(settledState.changes.flatMap((change) => change.removed.map((tool) => tool.name))).toContain(ECHO);
      } finally {
        releaseInitialize.resolve();
        if (resumed !== undefined) await resumed.dispose();
        if (manager !== undefined) await manager.shutdown();
        await server.close();
      }
    },
  );
});

describe('runtime MCP server lifecycle', () => {
  restoreMcpTest(
    'announces, loads, calls, and removes a server added after the session baseline froze',
    async ({ model }) => {
      const server = await startEchoHttpMcpServer();
      const manager = new McpConnectionManager();
      const ctx = await openTestAgent(mcpServices({ manager }), { model });
      try {
        ctx.get(IAgentToolSelectService);
        ctx.get(IAgentToolSelectAnnouncementsService);
        ctx.get(IAgentToolExecutorService);
        ctx.configure({ modelCapabilities: DISCLOSURE_CAPABILITIES });
        await ctx.restorePersisted();
        await ctx.rpc.setPermission({ mode: 'yolo' });

        model.script(say('boot'));
        await ctx.rpc.prompt({ input: [{ type: 'text', text: 'hello' }] });
        await ctx.untilTurnEnd();
        const frozenTools = model.requests('main')[0]!.view.tools;
        expect(toolNames(frozenTools)).toContain('select_tools');
        expect(toolNames(frozenTools)).not.toContain('mcp__late__echo');

        await manager.connectAll({ late: { transport: 'http', url: server.url, deferred: true } });

        model.script(
          selectToolsCall('select-late', ['mcp__late__echo']),
          call('mcp__late__echo', { text: 'runtime-hit' }, { id: 'call-late', invalid: true }),
          say('called late'),
        );
        await ctx.rpc.prompt({ input: [{ type: 'text', text: 'use the late server' }] });
        await ctx.untilTurnEnd();

        const announceRequest = model.requests('main')[1]!;
        expect(announceRequest.view.tools).toEqual(frozenTools);
        expect(viewText(announceRequest)).toContain('<tools_added>\nmcp__late__echo\n</tools_added>');
        const echoCalls = () => server.requests.filter((request) => request.rpcMethods.includes('tools/call'));
        expect(echoCalls()).toHaveLength(1);

        await manager.markRemoved('late');

        model.script(
          call('mcp__late__echo', { text: 'after-remove' }, { id: 'call-removed', invalid: true }),
          say('done'),
        );
        await ctx.rpc.prompt({ input: [{ type: 'text', text: 'call the removed tool again' }] });
        await ctx.untilTurnEnd();

        const removalRequest = model.requests('main')[4]!;
        expect(removalRequest.view.tools).toEqual(frozenTools);
        expect(viewText(removalRequest)).toContain('<tools_removed>\nmcp__late__echo\n</tools_removed>');
        const finalRequest = model.requests('main').at(-1)!;
        const blockedResult = finalRequest.view.messages.find(
          (message) => message.role === 'tool' && message.callId === 'call-removed',
        );
        expect(blockedResult?.text).toContain('has been removed');
        expect(blockedResult?.text).not.toContain('after-remove');
        expect(echoCalls()).toHaveLength(1);
      } finally {
        await ctx.dispose();
        await manager.shutdown();
        await server.close();
      }
    },
  );

  restoreMcpTest(
    'keeps top-level tools frozen for a static model when runtime servers are added and removed',
    async ({ model }) => {
      const bootServer = await startEchoHttpMcpServer();
      const lateServer = await startEchoHttpMcpServer();
      const manager = new McpConnectionManager();
      await manager.connectAll({ boot: { transport: 'http', url: bootServer.url, deferred: false } });
      const ctx = await openTestAgent(mcpServices({ manager }), { model });
      try {
        ctx.get(IAgentToolSelectService);
        ctx.get(IAgentToolSelectAnnouncementsService);
        ctx.get(IAgentToolExecutorService);
        ctx.configure({
          modelCapabilities: { ...DISCLOSURE_CAPABILITIES, dynamically_loaded_tools: false },
        });
        await ctx.restorePersisted();
        await ctx.rpc.setPermission({ mode: 'yolo' });

        model.script(say('boot'));
        await ctx.rpc.prompt({ input: [{ type: 'text', text: 'hello' }] });
        await ctx.untilTurnEnd();
        const frozenTools = model.requests('main')[0]!.view.tools;
        expect(toolNames(frozenTools)).toContain('mcp__boot__echo');
        expect(toolNames(frozenTools)).not.toContain('select_tools');

        await manager.connectAll({ late: { transport: 'http', url: lateServer.url, deferred: false } });

        model.script(say('noted'));
        await ctx.rpc.prompt({ input: [{ type: 'text', text: 'what tools do you have?' }] });
        await ctx.untilTurnEnd();

        const staticRequest = model.requests('main')[1]!;
        expect(staticRequest.view.tools).toEqual(frozenTools);
        expect(toolNames(staticRequest.view.tools)).not.toContain('mcp__late__echo');
        expect(viewText(staticRequest)).toContain('<tools_unavailable>\nmcp__late__echo\n</tools_unavailable>');
        expect(viewText(staticRequest)).not.toContain('<tools_added>');
        expect(viewText(staticRequest)).toContain('Do not call select_tools.');

        await manager.markRemoved('boot');

        model.script(
          call('mcp__boot__echo', { text: 'should-not-reach-boot' }, { id: 'call-boot-removed' }),
          say('done'),
        );
        await ctx.rpc.prompt({ input: [{ type: 'text', text: 'call the boot echo tool' }] });
        await ctx.untilTurnEnd();

        const finalRequest = model.requests('main').at(-1)!;
        expect(finalRequest.view.tools).toEqual(frozenTools);
        expect(
          bootServer.requests.filter((request) => request.rpcMethods.includes('tools/call')),
        ).toHaveLength(0);
        const blockedResult = finalRequest.view.messages.find(
          (message) => message.role === 'tool' && message.callId === 'call-boot-removed',
        );
        expect(blockedResult?.text).toContain('has been removed');
        expect(blockedResult?.text).not.toContain('should-not-reach-boot');
      } finally {
        await ctx.dispose();
        await manager.shutdown();
        await bootServer.close();
        await lateServer.close();
      }
    },
  );
});
