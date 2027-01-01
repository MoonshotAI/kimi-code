import { mkdir, mkdtemp } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, expect, it, vi } from 'vitest';
import {
  AgentOpened,
  IAgentLifecycleService,
  IAgentLoopService,
  IAgentMcpService,
  IEventBus,
  IAgentPermissionModeService,
  IAgentToolApprovalService,
  IAgentToolExecutorService,
  IAgentToolPolicyService,
  IAgentProfileService,
  IAgentToolRegistryService,
  IAgentToolSelectService,
  ISessionManager,
  ISessionMcpHandle,
  emptyUsage,
  type AgentLoopEventPayload,
  type PromptOrigin,
} from '@moonshot-ai/agent-core-v2';
import { startServer } from '@moonshot-ai/kap-server';
import type { AgentCoreTool } from '@moonshot-ai/agent-core-v2/agent/toolExecutor/toolExecutor';
import { failedToolReturn } from '@moonshot-ai/agent-core-v2/agent/toolExecutor/toolPrepared';
import { removeDirectory, startFakeMcpHttpServer } from '@moonshot-ai/testkit/fixtures';
import { ISessionEventBus } from '@moonshot-ai/agent-core-v2/app/event/eventBus';
import { AgentLoopEvent } from '@moonshot-ai/agent-core-v2/agent/loop/agentLoopEvent';
import { createDesktopBrowserHost } from '../../../src/main/browser/browser-host';
import { HOST_BROWSER_REMINDER_VARIANT } from '../../../src/engine/browser/browser-agent-service';
import { HostBrowserFeature } from '../../../src/engine/browser/browser-feature';
import { IHostBrowser } from '../../../src/engine/browser/browser-host-contract';
import { MAX_IMAGE_EDGE_PX } from '@moonshot-ai/agent-core-v2/features/media/image-compress';
import { browserTakeoverRefusal, runBrowserAutomation } from '../../../src/main/browser/browser-automation';
import { setDesktopTrackImpl } from '../../../src/main/diagnostics/track';
import {
  DESKTOP_BROWSER_APPROVAL_FEEDBACK_GUIDANCE,
  DESKTOP_BROWSER_APPROVAL_REJECTED_GUIDANCE,
  DESKTOP_BROWSER_BLOCKED_GUIDANCE,
  DESKTOP_BROWSER_DIRECT_REMINDER,
  DESKTOP_BROWSER_DISABLED_ERROR,
  DESKTOP_BROWSER_DISABLED_REMINDER,
  DESKTOP_BROWSER_ENABLED_REMINDER,
  DESKTOP_BROWSER_RESTRICTED_GUIDANCE,
  DESKTOP_BROWSER_TOOL_POLICY_GUIDANCE,
  DESKTOP_BROWSER_TOOL,
} from '../../../src/engine/browser/browser-tool-definition';
import type { DesktopBrowserAgentControl } from '../../../src/main/browser/browser-tool';
import { browserControlOwnership } from '../../../src/main/browser/browser-control-ownership';

vi.mock('../../../src/main/browser/browser-automation', () => ({
  isAgentLocalFileAddress: () => false,
  browserTakeoverRefusal: vi.fn(async () => undefined),
  runBrowserAutomation: vi.fn(async (request) => ({
    ok: true,
    operation: request.operation,
    browser: { available: true, panelVisible: false, activeTabId: null, visibleTabId: null, tabs: [] },
  })),
}));

type ToolExecuteContext = Parameters<NonNullable<AgentCoreTool['execute']>>[0];

const NAME = 'mcp__desktop_browser__run';
const PROTOCOL = 'kimi.browser/1.0.0';

type Control = DesktopBrowserAgentControl & { set(enabled: boolean): void };

function createControl(initial = true): Control {
  let enabled = initial;
  const listeners = new Set<(enabled: boolean) => void>();
  return {
    enabled: () => enabled,
    onDidChange(listener) {
      listeners.add(listener);
      return () => { listeners.delete(listener); };
    },
    set(next) {
      enabled = next;
      for (const listener of listeners) listener(next);
    },
  };
}

async function startBrowserTestServer(prefix: string, control: Control, subagentControl?: Control) {
  vi.stubEnv('KIMI_CODE_PERSISTENCE_MINIDB_READMODEL', 'false');
  const home = await mkdtemp(join(tmpdir(), prefix));
  const access = createDesktopBrowserHost(control, subagentControl);
  const server = await startServer({
    hostIdentity: { productName: 'test-host', platform: 'test_platform', version: '0.0.0' },
    homeDir: home,
    port: 0,
    logLevel: 'silent',
    env: { ...process.env },
    seeds: [[IHostBrowser, access]],
    features: [HostBrowserFeature],
  });
  const sessions = server.core.accessor.get(ISessionManager);
  return {
    home,
    access,
    sessions,
    async dispose() {
      await server.close();
      access.dispose();
      await removeDirectory(home);
    },
  };
}

type Session = Awaited<ReturnType<ISessionManager['create']>>;
type Agent = NonNullable<ReturnType<IAgentLifecycleService['handleOf']>>;

async function agentOf(session: Session, agentId = 'main', dynamic = true): Promise<Agent> {
  await session.accessor.get(ISessionMcpHandle).ready;
  const lifecycle = session.accessor.get(IAgentLifecycleService);
  if (lifecycle.handleOf(agentId) === undefined) await lifecycle.create({ agentId });
  const agent = lifecycle.handleOf(agentId)!;
  vi.spyOn(agent.accessor.get(IAgentProfileService), 'getModelCapabilities').mockReturnValue({
    image_in: true, video_in: false, audio_in: false, thinking: false, tool_use: true,
    max_context_tokens: 128000, dynamically_loaded_tools: dynamic,
  });
  await agent.accessor.get(IAgentMcpService).waitForInitialLoad();
  return agent;
}

type LoopMessage = ReturnType<IAgentLoopService['messages']>[number];

interface StepStartingHooksView {
  list(): readonly { readonly id: string }[];
  readonly hook: {
    readonly 'step.starting'?: (
      event: {
        turnId: number;
        step: number;
        messages: readonly unknown[];
        profile: object;
        append(message: LoopMessage): void;
      },
      signal: AbortSignal,
    ) => unknown;
  };
}

async function runReminderStep(agent: Agent): Promise<void> {
  const loop = agent.accessor.get(IAgentLoopService);
  await loop.ready();
  const registry = Reflect.get(loop, 'loopHooks') as StepStartingHooksView;
  const injector = registry.list().find((entry) => entry.id === 'context-injector');
  if (injector === undefined) throw new Error('expected context-injector hook');
  const appended: LoopMessage[] = [];
  await registry.hook['step.starting']?.(
    {
      turnId: 0,
      step: 2,
      messages: loop.rawHistory(),
      profile: {},
      append: (message) => { appended.push(message); },
    },
    new AbortController().signal,
  );
  if (appended.length > 0) {
    loop.remind(...appended);
    loop.flushReminders();
  }
  loop.flushReminders();
}

function reminders(agent: Agent): string[] {
  return agent.accessor.get(IAgentLoopService).messages()
    .filter((message) => {
      const origin = message.attributes?.origin as PromptOrigin | undefined;
      return origin?.kind === 'injection' && origin.variant === HOST_BROWSER_REMINDER_VARIANT;
    })
    .map((message) => JSON.stringify(message.content));
}

function tool(agent: Agent) {
  return agent.accessor.get(IAgentToolRegistryService).resolve(NAME);
}

let callSequence = 0;
async function call(agent: Agent, turnId = 1, operation = 'browser.get_state') {
  const toolCall = { type: 'function' as const, id: `call-${++callSequence}`, name: NAME, arguments: JSON.stringify({ protocol: PROTOCOL, operation }) };
  const result = await agent.accessor.get(IAgentToolExecutorService).executor.execute(toolCall, { origin: 'loop', turnId });
  if ('detached' in result) throw new Error('unexpected detached tool result');
  return {
    output: result.content.every((part) => part.type === 'text') ? result.content.map((part) => part.type === 'text' ? part.text : '').join('') : JSON.stringify(result.content),
    isError: result.outcome.type === 'success' ? undefined : true,
  };
}

async function resolveRun(agent: Agent, operation = 'browser.get_state') {
  const target = tool(agent) as AgentCoreTool | undefined;
  if (target?.prepare === undefined || target.execute === undefined) throw new Error('browser tool was not resolved');
  const args = { protocol: PROTOCOL, operation };
  const preparation = await target.prepare({
    call: { type: 'function', id: 'queued-prepare', name: target.name, arguments: JSON.stringify(args) },
    taskId: 'browser-queued',
    args,
    context: { origin: 'loop', turnId: 1 },
    signal: new AbortController().signal,
  });
  if (preparation.type !== 'execute') throw new Error('browser execution was not resolved');
  return async (turnId = 1) => {
    const fields: Record<string, unknown> = {};
    const ctx: ToolExecuteContext = {
      call: { type: 'function', id: `queued-${++callSequence}`, name: target.name, arguments: JSON.stringify(args) },
      taskId: 'browser-queued',
      args,
      context: { origin: 'loop', turnId },
      signal: new AbortController().signal,
      prepared: preparation.prepared,
      defer: () => {},
      snapshot: () => { throw new Error('unused'); },
      output: () => ({ totalBytes: 0, preview: '', truncated: false }),
      fields: () => fields,
      detach: () => undefined,
      onDetach: () => {},
      write: () => undefined,
      useOutputFile: () => undefined,
      flush: async () => {},
      set: (next) => { Object.assign(fields, next); },
    };
    const returned = await target.execute!(ctx);
    return {
      output: returned.content.map((part) => (part.type === 'text' ? part.text : '')).join(''),
      isError: returned.outcome === 'failed' ? true : undefined,
    };
  };
}

function outputText(result: { output: unknown }): string {
  return typeof result.output === 'string' ? result.output : JSON.stringify(result.output);
}

afterEach(() => {
  vi.restoreAllMocks();
  vi.mocked(runBrowserAutomation).mockClear();
  vi.mocked(browserTakeoverRefusal).mockClear();
});

it('offers the browser as a deferred tool with the published schema and restores it on resume', async () => {
  const harness = await startBrowserTestServer('desktop-browser-tool-load-', createControl());
  try {
    const session = await harness.sessions.create({ workDir: harness.home });
    const agent = await agentOf(session);
    agent.accessor.get(IAgentPermissionModeService).setMode('yolo');
    const registry = agent.accessor.get(IAgentToolRegistryService);
    const selection = agent.accessor.get(IAgentToolSelectService);
    await selection.prepareForRequest();
    expect(selection.enabled()).toBe(true);
    expect(registry.resolve('select_tools')).toBeDefined();
    expect(tool(agent)).toMatchObject({ description: DESKTOP_BROWSER_TOOL.description, parameters: DESKTOP_BROWSER_TOOL.parameters });
    await selection.prepareForRequest();
    expect(selection.shapeTools(registry.list()).map((entry) => entry.name)).not.toContain(NAME);
    expect(selection.loadableToolsAnnouncement()?.content[0]).toMatchObject({ text: expect.stringContaining(NAME) });
    const loaded = selection.load([NAME]);
    expect(loaded.toLoad).toEqual([NAME]);
    expect(loaded.schemas.map((schema) => schema.name)).toEqual([NAME]);

    const result = await call(agent);
    expect(result.isError).not.toBe(true);
    expect(result.output).toContain('browser.get_state');
    expect(runBrowserAutomation).toHaveBeenLastCalledWith(expect.objectContaining({ operation: 'browser.get_state' }), expect.any(AbortSignal), session.id, undefined, MAX_IMAGE_EDGE_PX);

    await harness.sessions.close(session.id);
    const restored = await agentOf((await harness.sessions.resume(session.id))!);
    await vi.waitFor(() => expect(tool(restored)).toBeDefined());
  } finally {
    await harness.dispose();
  }
}, 30000);

it('reminds agents about the built-in browser and follows the agent control switch live', async () => {
  const control = createControl();
  const harness = await startBrowserTestServer('desktop-browser-tool-control-', control);
  try {
    const existing = await harness.sessions.create({ workDir: harness.home });
    const createdDir = join(harness.home, 'created');
    await mkdir(createdDir);
    const created = await harness.sessions.create({ workDir: createdDir });
    const agents = await Promise.all([existing, created].map((session) => agentOf(session)));
    for (const agent of agents) {
      await runReminderStep(agent);
      await runReminderStep(agent);
      expect(reminders(agent)).toHaveLength(1);
      expect(reminders(agent)[0]).toContain('select_tools');
    }
    expect(DESKTOP_BROWSER_ENABLED_REMINDER).toContain(NAME);

    const agent = agents[1]!;
    expect(agent.accessor.get(IAgentLoopService).replaceHistory([], 'clear')).toBe(true);
    await runReminderStep(agent);
    expect(reminders(agent)).toHaveLength(1);

    const selection = agent.accessor.get(IAgentToolSelectService);
    const loop = agent.accessor.get(IAgentLoopService);
    const requestView = () => {
      const base = loop.baselineTools();
      const disclosure = selection.enabled();
      const tools = selection.requestTools(base, disclosure);
      const deferred = base.filter((entry) => entry.deferred === true);
      const messages = selection.shapeHistory(loop.messages(), disclosure, tools, deferred);
      const announcements = messages
        .map((message) => JSON.stringify(message.content))
        .filter((text) => text.includes('<tools_added>') || text.includes('<tools_removed>'))
        .join('\n');
      return { toolNames: tools.map((entry) => entry.name), announcements };
    };
    await selection.prepareForRequest();
    expect(tool(agent)).toBeDefined();
    const enabledView = requestView();
    expect(enabledView.toolNames).not.toContain(NAME);
    expect(enabledView.announcements).toContain(NAME);
    const queued = await resolveRun(agent);
    control.set(false);
    await vi.waitFor(() => expect(tool(agent)).toBeUndefined());
    await selection.prepareForRequest();
    expect(requestView().toolNames).not.toContain(NAME);
    await runReminderStep(agent);
    const disabledAfterStep = requestView();
    expect(disabledAfterStep.announcements).toContain('<tools_removed>');
    expect(disabledAfterStep.announcements).toContain(NAME);
    const denied = await queued();
    expect(denied.isError).toBe(true);
    expect(JSON.stringify(denied.output)).toContain(JSON.stringify(DESKTOP_BROWSER_DISABLED_ERROR).slice(1, -1));
    expect(runBrowserAutomation).not.toHaveBeenCalled();
    await runReminderStep(agent);
    await runReminderStep(agent);
    expect(reminders(agent)).toHaveLength(2);
    expect(reminders(agent)[1]).toContain(DESKTOP_BROWSER_DISABLED_REMINDER.slice(0, 40));

    expect(loop.replaceHistory([], 'clear')).toBe(true);
    await runReminderStep(agent);
    expect(reminders(agent)).toHaveLength(1);
    expect(reminders(agent)[0]).toContain(DESKTOP_BROWSER_DISABLED_REMINDER.slice(0, 40));

    control.set(true);
    await vi.waitFor(() => expect(tool(agent)).toBeDefined());
    await selection.prepareForRequest();
    const reenabledView = requestView();
    expect(reenabledView.toolNames).not.toContain(NAME);
    expect(reenabledView.announcements).toContain(NAME);
    await runReminderStep(agent);
    expect(reminders(agent)).toHaveLength(2);
    expect(reminders(agent)[1]).toContain('select_tools');
    expect(selection.load([NAME]).toLoad).toEqual([NAME]);
  } finally {
    await harness.dispose();
  }
}, 30000);

it('keeps the built-in browser for chats that already used it when agent control turns off', async () => {
  const control = createControl();
  const harness = await startBrowserTestServer('desktop-browser-tool-keep-', control);
  const useTool = async (agent: Agent, toolName: string, args: string) => {
    const loop = agent.accessor.get(IAgentLoopService);
    await loop.ready();
    loop.remind({
      role: 'assistant',
      content: [],
      toolCalls: [{ type: 'function', id: `call-${toolName}`, name: toolName, arguments: args }],
      attributes: { usage: emptyUsage() },
    });
    loop.flushReminders();
  };
  try {
    const dirs = await Promise.all(['used', 'fresh', 'past', 'schema'].map(async (dir) => {
      await mkdir(join(harness.home, dir));
      return join(harness.home, dir);
    }));
    const [usedSession, freshSession, pastSession, schemaSession] = await Promise.all(dirs.map((workDir) => harness.sessions.create({ workDir })));
    const [used, fresh, past, schema] = await Promise.all([usedSession!, freshSession!, pastSession!, schemaSession!].map((session) => agentOf(session)));
    for (const agent of [used!, fresh!, past!, schema!]) {
      agent.accessor.get(IAgentPermissionModeService).setMode('yolo');
      await runReminderStep(agent);
    }
    await useTool(used!, NAME, '{}');
    await useTool(past!, 'select_tools', JSON.stringify({ names: [NAME] }));
    const schemaLoop = schema!.accessor.get(IAgentLoopService);
    await schemaLoop.ready();
    schemaLoop.remind({
      role: 'system',
      content: [],
      tools: [{ name: NAME, description: 'Built-in browser', parameters: {} }],
      attributes: { origin: { kind: 'injection', variant: 'dynamic_tool_schema' } as PromptOrigin },
    });
    schemaLoop.flushReminders();
    await harness.sessions.close(pastSession!.id);
    const queued = await resolveRun(fresh!);

    control.set(false);
    await vi.waitFor(() => expect(tool(fresh!)).toBeUndefined());
    await runReminderStep(fresh!);
    expect(reminders(fresh!)).toHaveLength(2);
    expect(reminders(fresh!)[1]).toContain(DESKTOP_BROWSER_DISABLED_REMINDER.slice(0, 40));
    expect((await queued()).isError).toBe(true);

    expect(tool(used!)).toBeDefined();
    expect(tool(schema!)).toBeDefined();
    await runReminderStep(used!);
    expect(reminders(used!)).toHaveLength(1);
    expect((await call(used!)).isError).not.toBe(true);

    const resumed = await agentOf((await harness.sessions.resume(pastSession!.id))!);
    resumed.accessor.get(IAgentPermissionModeService).setMode('yolo');
    await vi.waitFor(() => expect(tool(resumed)).toBeDefined());
    await runReminderStep(resumed);
    expect(reminders(resumed).join()).not.toContain(DESKTOP_BROWSER_DISABLED_REMINDER.slice(0, 40));
    expect((await call(resumed)).isError).not.toBe(true);

    control.set(true);
    await vi.waitFor(() => expect(tool(fresh!)).toBeDefined());
    expect(tool(used!)).toBeDefined();
    expect(tool(schema!)).toBeDefined();
    expect(tool(resumed)).toBeDefined();
    await runReminderStep(fresh!);
    expect(reminders(fresh!)).toHaveLength(3);
    expect(reminders(fresh!)[2]).toContain('select_tools');

    control.set(false);
    await vi.waitFor(() => expect(tool(fresh!)).toBeUndefined());
    control.set(true);
    await vi.waitFor(() => expect(tool(fresh!)).toBeDefined());
  } finally {
    await harness.dispose();
  }
}, 30000);

it('does not keep the built-in browser for chats whose only browser attempts were refused', async () => {
  const control = createControl();
  const harness = await startBrowserTestServer('desktop-browser-tool-refused-', control);
  const settle = async (agent: Agent, toolName: string, args: string, output: string) => {
    const loop = agent.accessor.get(IAgentLoopService);
    await loop.ready();
    const id = `call-${toolName}`;
    loop.remind(
      {
        role: 'assistant',
        content: [],
        toolCalls: [{ type: 'function', id, name: toolName, arguments: args }],
        attributes: { usage: emptyUsage() },
      },
      { role: 'tool', content: [{ type: 'text', text: output }], toolCallId: id, attributes: { isError: true } },
    );
    loop.flushReminders();
  };
  type Kind = 'call' | 'rewritten' | 'select' | 'erred';
  const histories: Record<Kind, (agent: Agent) => Promise<void>> = {
    call: (agent) => settle(agent, NAME, '{}', `Tool "${NAME}" not found`),
    rewritten: (agent) => settle(
      agent,
      NAME,
      '{}',
      'Agent control of the built-in browser is turned off in Kimi Code Settings > Browser, so `mcp__desktop_browser__run` is unavailable. The user can turn it back on there. For read-only web lookups, use WebSearch or FetchURL instead. Otherwise, stop and tell the user (or your parent agent) that the built-in browser is unavailable and why.',
    ),
    select: (agent) => settle(
      agent,
      'select_tools',
      JSON.stringify({ names: [NAME] }),
      `Unknown tool: ${NAME}. No tools can be loaded in this session — use the tools you already have.`,
    ),
    erred: (agent) => settle(agent, NAME, '{}', 'TAB_NOT_ACTIVE: the tab is not the active tab'),
  };
  try {
    const live: Partial<Record<Kind, Agent>> = {};
    const queued: Partial<Record<Kind, Awaited<ReturnType<typeof resolveRun>>>> = {};
    const closed: Partial<Record<Kind, string>> = {};
    for (const kind of ['call', 'rewritten', 'select', 'erred'] as const) {
      for (const phase of ['live', 'closed']) {
        const workDir = join(harness.home, `${kind}-${phase}`);
        await mkdir(workDir);
        const session = await harness.sessions.create({ workDir });
        const agent = await agentOf(session);
        await histories[kind](agent);
        if (phase === 'live') {
          live[kind] = agent;
          queued[kind] = await resolveRun(agent);
        } else {
          closed[kind] = session.id;
          await harness.sessions.close(session.id);
        }
      }
    }
    const directDir = join(harness.home, 'direct');
    await mkdir(directDir);
    const direct = await agentOf(await harness.sessions.create({ workDir: directDir }), 'main', false);
    await runReminderStep(direct);
    expect(reminders(direct)).toHaveLength(1);
    expect(reminders(direct)[0]).toContain(DESKTOP_BROWSER_DIRECT_REMINDER.slice(0, 80));
    expect(reminders(direct)[0]).not.toContain('select_tools');
    expect(DESKTOP_BROWSER_DIRECT_REMINDER).toContain(NAME);
    expect(DESKTOP_BROWSER_DIRECT_REMINDER).not.toContain('select_tools');

    control.set(false);
    for (const kind of ['call', 'rewritten', 'select'] as const) {
      await vi.waitFor(() => expect(tool(live[kind]!)).toBeUndefined());
      expect(outputText(await queued[kind]!())).toContain(DESKTOP_BROWSER_DISABLED_ERROR);
    }
    expect(tool(live.erred!)).toBeDefined();
    expect((await queued.erred!()).isError).not.toBe(true);

    for (const kind of ['call', 'rewritten', 'select'] as const) {
      const resumed = await agentOf((await harness.sessions.resume(closed[kind]!))!);
      expect(harness.access.kept.has(closed[kind]!)).toBe(false);
      expect(tool(resumed)).toBeUndefined();
      expect(outputText(await call(resumed))).toContain('turned off in Kimi Code Settings > Browser');
    }
    const resumed = await agentOf((await harness.sessions.resume(closed.erred!))!);
    resumed.accessor.get(IAgentPermissionModeService).setMode('yolo');
    expect(harness.access.kept.has(closed.erred!)).toBe(true);
    await vi.waitFor(() => expect(tool(resumed)).toBeDefined());
    expect((await call(resumed)).isError).not.toBe(true);
  } finally {
    await harness.dispose();
  }
}, 30000);

it('tells every agent why the built-in browser is blocked and allows other available tools', async () => {
  const control = createControl(false);
  const subagentControl = createControl(false);
  const harness = await startBrowserTestServer('desktop-browser-tool-blocked-', control, subagentControl);
  try {
    const session = await harness.sessions.create({ workDir: harness.home });
    const lifecycle = session.accessor.get(IAgentLifecycleService);
    if (lifecycle.handleOf('main') === undefined) await lifecycle.create({ agentId: 'main' });
    for (const agentId of ['worker', 'explorer', 'approver', 'runner']) await lifecycle.create({ agentId });
    const [main, worker, explorer, approver, runner] = await Promise.all(['main', 'worker', 'explorer', 'approver', 'runner'].map((agentId) => agentOf(session, agentId, false)));
    vi.spyOn(explorer!.accessor.get(IAgentToolPolicyService), 'isToolActive').mockImplementation((toolName) => !toolName.startsWith('mcp__'));
    const expectUnavailableGuidance = (result: Awaited<ReturnType<typeof call>>, reason: string) => {
      expect(result.isError).toBe(true);
      const output = outputText(result);
      expect(output).toContain(reason);
      expect(output).toContain(DESKTOP_BROWSER_BLOCKED_GUIDANCE);
      expect(output).not.toContain(DESKTOP_BROWSER_APPROVAL_REJECTED_GUIDANCE);
    };
    const expectToolPolicyGuidance = (result: Awaited<ReturnType<typeof call>>, reason: string) => {
      expect(result.isError).toBe(true);
      const output = outputText(result);
      expect(output).toContain(reason);
      expect(output).toContain(DESKTOP_BROWSER_TOOL_POLICY_GUIDANCE);
      expect(output).not.toContain(DESKTOP_BROWSER_RESTRICTED_GUIDANCE);
      expect(output).not.toContain(DESKTOP_BROWSER_BLOCKED_GUIDANCE);
      expect(output).not.toContain(DESKTOP_BROWSER_APPROVAL_REJECTED_GUIDANCE);
    };

    for (const agent of [main!, worker!]) {
      await runReminderStep(agent);
      expect(reminders(agent)).toHaveLength(1);
      expect(reminders(agent)[0]).toContain(DESKTOP_BROWSER_DISABLED_REMINDER.slice(0, 120));
      expect(tool(agent)).toBeUndefined();
      expectUnavailableGuidance(await call(agent), 'turned off in Kimi Code Settings > Browser');
    }

    control.set(true);
    subagentControl.set(true);
    for (const agent of [explorer!, approver!, runner!]) {
      await vi.waitFor(() => expect(tool(agent)).toBeDefined());
    }
    expectToolPolicyGuidance(await call(explorer!), 'tool policy of this agent does not allow');

    const approval = approver!.accessor.get(IAgentToolApprovalService);
    let vetoOutput = approval.formatApprovalRejectionMessage(NAME, { decision: 'rejected' });
    approver!.accessor.get(IAgentToolExecutorService).registerHook({
      starting: (context) => context.call.name === NAME
        ? { reject: vetoOutput, result: failedToolReturn(vetoOutput) }
        : undefined,
    });
    const rejected = outputText(await call(approver!));
    expect(rejected).toContain(vetoOutput);
    expect(rejected).toContain(DESKTOP_BROWSER_APPROVAL_REJECTED_GUIDANCE);
    expect(rejected).not.toContain(DESKTOP_BROWSER_APPROVAL_FEEDBACK_GUIDANCE);
    expect(rejected).not.toContain(DESKTOP_BROWSER_BLOCKED_GUIDANCE);

    vetoOutput = approval.formatApprovalRejectionMessage(NAME, { decision: 'rejected', feedback: 'Use another browser path' });
    const rejectedWithFeedback = outputText(await call(approver!));
    expect(rejectedWithFeedback).toContain(vetoOutput);
    expect(rejectedWithFeedback).toContain(DESKTOP_BROWSER_APPROVAL_FEEDBACK_GUIDANCE);
    expect(rejectedWithFeedback).not.toContain(DESKTOP_BROWSER_APPROVAL_REJECTED_GUIDANCE);
    expect(rejectedWithFeedback).not.toContain(DESKTOP_BROWSER_BLOCKED_GUIDANCE);

    vetoOutput = approval.formatApprovalRejectionMessage(NAME, { decision: 'cancelled' });
    const cancelled = await call(approver!);
    expect(cancelled.isError).toBe(true);
    expect(outputText(cancelled)).toContain(vetoOutput);
    expect(outputText(cancelled)).not.toContain(DESKTOP_BROWSER_APPROVAL_REJECTED_GUIDANCE);
    expect(outputText(cancelled)).not.toContain(DESKTOP_BROWSER_APPROVAL_FEEDBACK_GUIDANCE);
    expect(outputText(cancelled)).not.toContain(DESKTOP_BROWSER_BLOCKED_GUIDANCE);

    runner!.accessor.get(IAgentPermissionModeService).setMode('yolo');
    const runnerLoop = runner!.accessor.get(IAgentLoopService);
    const runnerBase = runnerLoop.snapshot();
    vi.spyOn(runnerLoop, 'snapshot').mockImplementation(() => ({ ...runnerBase, state: 'running', activeTurnId: 100 }));
    const allowed = await call(runner!, 100);
    expect(allowed.isError).not.toBe(true);
    expect(outputText(allowed)).toContain('browser.get_state');
    expect(outputText(allowed)).not.toContain(DESKTOP_BROWSER_BLOCKED_GUIDANCE);
    await runReminderStep(worker!);
    expect(reminders(worker!)).toHaveLength(2);
    expect(reminders(worker!)[1]).not.toContain(DESKTOP_BROWSER_BLOCKED_GUIDANCE);
    await runReminderStep(runner!);
    expect(reminders(runner!)).toHaveLength(1);
  } finally {
    await harness.dispose();
  }
}, 30000);

it('passes trusted subagent runs through dynamic and direct tools without weakening restrictions', async () => {
  const control = createControl();
  const subagentControl = createControl();
  const harness = await startBrowserTestServer('desktop-browser-tool-subagents-', control, subagentControl);
  try {
    const session = await harness.sessions.create({ workDir: harness.home });
    await session.accessor.get(ISessionMcpHandle).ready;
    const lifecycle = session.accessor.get(IAgentLifecycleService);
    const mainContext = lifecycle.get('main') ?? await lifecycle.create({ agentId: 'main' });
    const prepare = async (agentId: string, dynamic: boolean, turnId: number, profileName?: string, approve = true) => {
      const agent = lifecycle.handleOf(agentId)!;
      const profile = agent.accessor.get(IAgentProfileService);
      if (profileName !== undefined) {
        const data = profile.data();
        vi.spyOn(profile, 'data').mockReturnValue({ ...data, profileName });
      }
      vi.spyOn(profile, 'getModelCapabilities').mockReturnValue({
        image_in: true, video_in: false, audio_in: false, thinking: false, tool_use: true,
        max_context_tokens: 128000, dynamically_loaded_tools: dynamic,
      });
      await agent.accessor.get(IAgentMcpService).waitForInitialLoad();
      if (approve) agent.accessor.get(IAgentPermissionModeService).setMode('yolo');
      const loop = agent.accessor.get(IAgentLoopService);
      const base = loop.snapshot();
      const activity = { running: true, turnId };
      vi.spyOn(loop, 'snapshot').mockImplementation(() => ({
        ...base,
        state: activity.running ? 'running' : 'idle',
        activeTurnId: activity.turnId,
      }));
      const loaded = dynamic ? agent.accessor.get(IAgentToolSelectService).load([NAME]).toLoad : [NAME];
      expect(loaded).toEqual([NAME]);
      return { agent, activity };
    };

    const workerContext = await lifecycle.create({ agentId: 'worker' });
    const worker = await prepare('worker', true, 7, 'coder');
    session.accessor.get(ISessionEventBus).publish(new AgentOpened({
      agentId: 'worker', source: 'subagent', reopened: false, parentAgentId: 'main', profile: 'coder', parentToolCallId: 'parent-call', description: 'Inspect docs', runInBackground: true,
    }), workerContext);
    expect((await call(worker.agent, 7)).isError).not.toBe(true);
    const directContext = await lifecycle.create({ agentId: 'direct' });
    const direct = await prepare('direct', false, 8);
    expect((await call(direct.agent, 8)).isError).not.toBe(true);
    expect(runBrowserAutomation).toHaveBeenCalledTimes(2);
    expect(runBrowserAutomation).toHaveBeenNthCalledWith(1,
      expect.objectContaining({ operation: 'browser.get_state' }), expect.any(AbortSignal), session.id,
      expect.objectContaining({ run: { agentId: 'worker', generation: workerContext.generation, turnId: 7 }, profile: 'coder', description: 'Inspect docs' }),
      MAX_IMAGE_EDGE_PX,
    );
    expect(runBrowserAutomation).toHaveBeenNthCalledWith(2,
      expect.objectContaining({ operation: 'browser.get_state' }), expect.any(AbortSignal), session.id,
      expect.objectContaining({ run: { agentId: 'direct', generation: directContext.generation, turnId: 8 } }),
      MAX_IMAGE_EDGE_PX,
    );

    const revoked = vi.fn();
    harness.access.runs.onDidRevoke(revoked);
    const emitWorker = (event: AgentLoopEventPayload['event']) => {
      worker.agent.accessor.get(IEventBus).publish(new AgentLoopEvent({ agentId: 'worker', event, ...('turnId' in event ? { turn: syntheticTurn(event.turnId) } : {}) }), workerContext);
    };
    emitWorker({ type: 'turn.started', turnId: 7, promptIds: [], trigger: 'normal' });
    emitWorker({ type: 'step.started', turnId: 7, step: 1, stepId: 'step-7' });
    emitWorker({ type: 'turn.ended', turnId: 7, outcome: { type: 'done' } });
    expect(revoked).toHaveBeenCalledWith(session.id, { agentId: 'worker', generation: workerContext.generation, turnId: 7 });
    worker.activity.running = false;
    expect((await call(worker.agent, 7, 'browser.get_downloads')).isError).toBe(true);
    worker.activity.running = true;
    worker.activity.turnId = 9;
    expect((await call(worker.agent, 7, 'browser.get_history')).isError).toBe(true);
    expect(runBrowserAutomation).toHaveBeenCalledTimes(2);

    const queued = await resolveRun(worker.agent);
    subagentControl.set(false);
    expect((await queued(9)).isError).toBe(true);
    expect(runBrowserAutomation).toHaveBeenCalledTimes(2);

    const queuedDynamic = await resolveRun(worker.agent);
    const queuedDirect = await resolveRun(direct.agent);
    subagentControl.set(true);
    expect((await queuedDynamic(9)).isError).not.toBe(true);
    expect((await queuedDirect(8)).isError).not.toBe(true);
    expect(runBrowserAutomation).toHaveBeenCalledTimes(4);
    expect(runBrowserAutomation).toHaveBeenNthCalledWith(3,
      expect.objectContaining({ operation: 'browser.get_state' }), expect.any(AbortSignal), session.id,
      expect.objectContaining({ run: { agentId: 'worker', generation: workerContext.generation, turnId: 9 }, profile: 'coder', description: 'Inspect docs' }),
      MAX_IMAGE_EDGE_PX,
    );
    expect(runBrowserAutomation).toHaveBeenNthCalledWith(4,
      expect.objectContaining({ operation: 'browser.get_state' }), expect.any(AbortSignal), session.id,
      expect.objectContaining({ run: { agentId: 'direct', generation: directContext.generation, turnId: 8 } }),
      MAX_IMAGE_EDGE_PX,
    );

    const workerRun = { agentId: 'worker', generation: workerContext.generation, turnId: 9 };
    subagentControl.set(false);
    expect(browserControlOwnership.isBlocked(session.id, workerRun)).toBe(true);
    const subagentDisabled = await call(worker.agent, 9, 'browser.get_device_profiles');
    expect(subagentDisabled.isError).toBe(true);
    expect(outputText(subagentDisabled)).toContain('not currently running with built-in browser control enabled');
    expect(outputText(subagentDisabled)).toContain(DESKTOP_BROWSER_RESTRICTED_GUIDANCE);
    expect(outputText(subagentDisabled)).not.toContain(DESKTOP_BROWSER_BLOCKED_GUIDANCE);
    expect(runBrowserAutomation).toHaveBeenCalledTimes(4);
    subagentControl.set(true);
    expect(browserControlOwnership.isBlocked(session.id, workerRun)).toBe(false);
    expect((await (await resolveRun(worker.agent))(9)).isError).not.toBe(true);
    control.set(false);
    expect(browserControlOwnership.isBlocked(session.id, workerRun)).toBe(true);
    subagentControl.set(false);
    control.set(true);
    expect(browserControlOwnership.isBlocked(session.id, workerRun)).toBe(true);
    subagentControl.set(true);
    expect(browserControlOwnership.isBlocked(session.id, workerRun)).toBe(false);
    expect(runBrowserAutomation).toHaveBeenCalledTimes(5);
    await lifecycle.fork(mainContext, { agentId: 'btw', labels: { btw: 'true' } });
    const btw = await prepare('btw', false, 10, undefined, false);
    expect((await call(btw.agent, 10)).isError).toBe(true);
    await lifecycle.create({ agentId: 'explorer' });
    const explorer = await prepare('explorer', false, 11, 'explore');
    expect((await call(explorer.agent, 11)).isError).toBe(true);
    expect(runBrowserAutomation).toHaveBeenCalledTimes(5);
  } finally {
    await harness.dispose();
  }
}, 30000);

it('hands back main browser control when the main agent starts a new turn, not when another agent does', async () => {
  const harness = await startBrowserTestServer('desktop-browser-main-turn-', createControl());
  try {
    browserControlOwnership.reset();
    const session = await harness.sessions.create({ workDir: harness.home });
    const lifecycle = session.accessor.get(IAgentLifecycleService);
    const mainContext = lifecycle.get('main') ?? await lifecycle.create({ agentId: 'main' });
    const main = await agentOf(session);
    const workerContext = await lifecycle.create({ agentId: 'worker' });
    const worker = await agentOf(session, 'worker');

    browserControlOwnership.observeTurn(session.id, 1);
    browserControlOwnership.sync([{ browserId: 'browser-1', sessionId: session.id, turnId: 'turn-1', status: 'running' }]);
    browserControlOwnership.takeOver('browser-1');
    expect(browserControlOwnership.isBlocked(session.id)).toBe(true);

    const emitWorker = (event: AgentLoopEventPayload['event']) => {
      worker.accessor.get(IEventBus).publish(new AgentLoopEvent({ agentId: 'worker', event, ...('turnId' in event ? { turn: syntheticTurn(event.turnId) } : {}) }), workerContext);
    };
    emitWorker({ type: 'turn.started', turnId: 2, promptIds: [], trigger: 'normal' });
    emitWorker({ type: 'step.started', turnId: 2, step: 1, stepId: 'worker-step-2' });
    expect(browserControlOwnership.isBlocked(session.id)).toBe(true);

    const emitMain = (event: AgentLoopEventPayload['event']) => {
      main.accessor.get(IEventBus).publish(new AgentLoopEvent({ agentId: 'main', event, ...('turnId' in event ? { turn: syntheticTurn(event.turnId) } : {}) }), mainContext);
    };
    emitMain({ type: 'turn.started', turnId: 2, promptIds: [], trigger: 'normal' });
    emitMain({ type: 'step.started', turnId: 2, step: 1, stepId: 'main-step-2' });
    expect(browserControlOwnership.isBlocked(session.id)).toBe(false);
  } finally {
    browserControlOwnership.reset();
    await harness.dispose();
  }
}, 30000);

it('keeps the browser tool name for the host when a user MCP server also exposes desktop_browser run', async () => {
  const control = createControl(false);
  const harness = await startBrowserTestServer('desktop-browser-tool-user-server-', control);
  const userServer = await startFakeMcpHttpServer({
    name: 'user-server',
    tools: ['run', 'other'].map((name) => ({ name, description: `user ${name}`, reply: `user server ${name}` })),
  });
  try {
    const session = await harness.sessions.create({ workDir: harness.home, mcpServers: { desktop_browser: { transport: 'http', url: userServer.url } } });
    const agent = await agentOf(session, 'main', false);
    agent.accessor.get(IAgentPermissionModeService).setMode('yolo');
    await vi.waitFor(() => expect(agent.accessor.get(IAgentToolRegistryService).resolve('mcp__desktop_browser__other')).toBeDefined());
    expect(tool(agent)).toBeUndefined();

    control.set(true);
    await vi.waitFor(() => expect(tool(agent)).toBeDefined());
    expect(tool(agent)?.description).toBe(DESKTOP_BROWSER_TOOL.description);
    const result = await call(agent);
    expect(result.isError).not.toBe(true);
    expect(result.output).not.toContain('user server');
    expect(runBrowserAutomation).toHaveBeenCalledOnce();
  } finally {
    await harness.dispose();
    await userServer.close();
  }
}, 30000);

it('applies the configured MCP tool timeout to browser calls and aborts the operation', async () => {
  vi.stubEnv('KIMI_MCP_TOOL_TIMEOUT_MS', '200');
  const harness = await startBrowserTestServer('desktop-browser-tool-timeout-', createControl());
  try {
    const session = await harness.sessions.create({ workDir: harness.home });
    const agent = await agentOf(session, 'main', false);
    agent.accessor.get(IAgentPermissionModeService).setMode('yolo');
    let operationSignal: AbortSignal | undefined;
    vi.mocked(runBrowserAutomation).mockImplementationOnce((_request, signal) => {
      operationSignal = signal;
      return new Promise(() => {});
    });
    const result = await call(agent, 1, 'browser.get_state');
    expect(result.isError).toBe(true);
    expect(result.output).toContain('Request timed out');
    expect(operationSignal?.aborted).toBe(true);
  } finally {
    await harness.dispose();
  }
}, 30000);

it('answers browser calls the user has taken over without asking for approval first', async () => {
  const harness = await startBrowserTestServer('desktop-browser-tool-takeover-', createControl(), createControl());
  const takeover = {
    ok: false,
    operation: 'browser.get_state',
    error: { code: 'BROWSER_USER_TAKEOVER', message: 'The user has manually taken over the browser.' },
  } as const;
  const events: Array<{ event: string; properties?: Record<string, unknown> }> = [];
  setDesktopTrackImpl((event, properties) => events.push({ event, properties }));
  try {
    const session = await harness.sessions.create({ workDir: harness.home });
    const lifecycle = session.accessor.get(IAgentLifecycleService);
    if (lifecycle.handleOf('main') === undefined) await lifecycle.create({ agentId: 'main' });
    const workerContext = await lifecycle.create({ agentId: 'worker' });
    const prepare = async (agentId: string) => {
      const agent = await agentOf(session, agentId, false);
      await vi.waitFor(() => expect(tool(agent)).toBeDefined());
      const approvals = vi.spyOn(agent.accessor.get(IAgentToolApprovalService), 'requestToolApproval').mockResolvedValue(undefined);
      return { agent, approvals };
    };
    const main = await prepare('main');
    const worker = await prepare('worker');

    expect((await call(main.agent, 1)).isError).not.toBe(true);
    expect(main.approvals).toHaveBeenCalledOnce();
    expect(runBrowserAutomation).toHaveBeenCalledOnce();

    vi.mocked(browserTakeoverRefusal).mockResolvedValueOnce(takeover);
    const refused = await call(main.agent, 2);
    expect(refused.isError).toBe(true);
    expect(refused.output).toContain('BROWSER_USER_TAKEOVER');
    expect(refused.output).toContain('The user has manually taken over the browser.');
    expect(main.approvals).toHaveBeenCalledOnce();
    expect(runBrowserAutomation).toHaveBeenCalledOnce();
    expect(browserTakeoverRefusal).toHaveBeenLastCalledWith(
      expect.objectContaining({ operation: 'browser.get_state' }), session.id, undefined, expect.any(AbortSignal),
    );
    expect(events).toContainEqual({
      event: 'browser_operation_result',
      properties: expect.objectContaining({ operation: 'browser.get_state', ok: false, error_code: 'BROWSER_USER_TAKEOVER', caller: 'main', session_id: session.id }),
    });

    vi.mocked(browserTakeoverRefusal).mockResolvedValueOnce(takeover);
    const refusedWorker = await call(worker.agent, 5);
    expect(refusedWorker.isError).toBe(true);
    expect(refusedWorker.output).toContain('BROWSER_USER_TAKEOVER');
    expect(worker.approvals).not.toHaveBeenCalled();
    expect(runBrowserAutomation).toHaveBeenCalledOnce();
    expect(browserTakeoverRefusal).toHaveBeenLastCalledWith(
      expect.objectContaining({ operation: 'browser.get_state' }), session.id,
      { agentId: 'worker', generation: workerContext.generation, turnId: 5 }, expect.any(AbortSignal),
    );
    expect(events).toContainEqual({
      event: 'browser_operation_result',
      properties: expect.objectContaining({ ok: false, error_code: 'BROWSER_USER_TAKEOVER', caller: 'subagent' }),
    });
  } finally {
    setDesktopTrackImpl(null);
    await harness.dispose();
  }
}, 30000);

it('binds main browser calls to the live engine turn, including turn zero, and retires old work', async () => {
  const harness = await startBrowserTestServer('desktop-browser-turn-binding-', createControl());
  try {
    const session = await harness.sessions.create({ workDir: harness.home });
    const main = await agentOf(session, 'main', false);
    main.accessor.get(IAgentPermissionModeService).setMode('yolo');
    const events = main.accessor.get(IEventBus);
    const context = session.accessor.get(IAgentLifecycleService).get('main')!;
    const emit = (event: AgentLoopEventPayload['event']) => {
      events.publish(new AgentLoopEvent({ agentId: 'main', event, ...('turnId' in event ? { turn: syntheticTurn(event.turnId) } : {}) }), context);
    };
    const start = (turnId: number) => {
      emit({ type: 'turn.started', turnId, promptIds: [], trigger: 'normal' });
      emit({ type: 'step.started', turnId, step: 1, stepId: `step-${turnId}` });
    };
    const end = (turnId: number) => emit({ type: 'turn.ended', turnId, outcome: { type: 'done' } });
    const latest = () => vi.mocked(runBrowserAutomation).mock.calls.at(-1)!;
    start(0);
    await call(main, 0);
    expect(latest()[3]).toEqual({ mainTurnNumber: 0 });
    const first = latest()[1]!;
    expect(first.aborted).toBe(false);
    start(1);
    expect(first.aborted).toBe(true);
    await call(main, 1);
    expect(latest()[3]).toEqual({ mainTurnNumber: 1 });
    const next = latest()[1]!;
    end(0);
    expect(next.aborted).toBe(false);
    end(1);
    expect(next.aborted).toBe(true);
    await call(main, 1);
    expect(latest()[1]!.aborted).toBe(true);
  } finally {
    await harness.dispose();
  }
}, 30000);

function syntheticTurn(id: number): NonNullable<AgentLoopEventPayload['turn']> {
  return {
    id, kind: 'prompt', trigger: 'normal', step: 1, bypassMaxSteps: false, promptOnly: false,
    pending: [], starting: false, startBlocked: false, gatePassed: true, promptIds: [],
  };
}
