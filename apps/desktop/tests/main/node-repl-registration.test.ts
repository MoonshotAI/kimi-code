import { mkdtemp, realpath, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, expect, it, vi } from 'vitest';
import {
  IAgentLifecycleService,
  IAgentLoopService,
  IAgentMcpService,
  IAgentPermissionModeService,
  IAgentProfileService,
  IAgentToolApprovalService,
  IAgentToolExecutorService,
  IAgentToolRegistryService,
  IAgentToolSelectService,
  ISessionManager,
  ISessionMcpHandle,
  MAIN_AGENT_ID,
} from '@moonshot-ai/agent-core-v2';
import { startServer } from '@moonshot-ai/kap-server';
import {
  DESKTOP_NODE_REPL_DIRECT_REMINDER,
  DESKTOP_NODE_REPL_REMINDER_VARIANT,
  DESKTOP_NODE_REPL_TOOL_NAME,
  registerDesktopNodeRepl,
} from '../../src/engine/node-repl/node-repl-registration';
import { NodeReplProcess, NodeReplSessions } from '../../src/engine/node-repl/node-repl';

const workerPath = fileURLToPath(new URL('../../src/engine/node-repl/node-repl-worker.ts', import.meta.url));

type Session = Awaited<ReturnType<ISessionManager['create']>>;
type Agent = NonNullable<ReturnType<IAgentLifecycleService['handleOf']>>;

interface StepStartingHooksView {
  list(): readonly { readonly id: string }[];
  readonly hook: {
    readonly 'step.starting'?: (
      event: { turnId: number; step: number; messages: readonly unknown[]; profile: object },
      signal: AbortSignal,
    ) => unknown;
  };
}

async function agentOf(session: Session, agentId = MAIN_AGENT_ID, dynamic = true): Promise<Agent> {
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

async function runReminderStep(agent: Agent): Promise<void> {
  const loop = agent.accessor.get(IAgentLoopService);
  await loop.ready();
  const registry = Reflect.get(loop, 'loopHooks') as StepStartingHooksView;
  const injector = registry.list().find((entry) => entry.id === 'context-injector');
  if (injector === undefined) throw new Error('expected context-injector hook');
  await registry.hook['step.starting']?.(
    { turnId: 0, step: 2, messages: loop.rawHistory(), profile: {} },
    new AbortController().signal,
  );
  loop.flushReminders();
}

function reminders(agent: Agent): string[] {
  return agent.accessor.get(IAgentLoopService).history()
    .filter((message) => message.origin?.kind === 'injection' && message.origin.variant === DESKTOP_NODE_REPL_REMINDER_VARIANT)
    .map((message) => JSON.stringify(message.content));
}

function alive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
});

it('offers a deferred REPL to the main agent only, follows permission mode and cleans up on session close', async () => {
  vi.stubEnv('KIMI_CODE_PERSISTENCE_MINIDB_READMODEL', 'false');
  vi.stubEnv('KIMI_CODE_SEARCH_WORKER', 'false');
  const home = await realpath(await mkdtemp(join(tmpdir(), 'desktop-node-repl-registration-')));
  const server = await startServer({
    hostIdentity: { productName: 'test-host', platform: 'test_platform', version: '0.0.0' },
    homeDir: home,
    port: 0,
    logLevel: 'silent',
    env: { ...process.env },
  });
  const created: NodeReplProcess[] = [];
  const repls = new NodeReplSessions((_sessionId, cwd) => {
    const repl = new NodeReplProcess({ cwd, workerPath, execPath: process.execPath });
    created.push(repl);
    return repl;
  });
  const registration = registerDesktopNodeRepl(server.core, repls);
  const name = DESKTOP_NODE_REPL_TOOL_NAME;
  let directSession: Session | undefined;
  try {
    const sessions = server.core.accessor.get(ISessionManager);
    const session = await sessions.create({ workDir: home });
    const main = await agentOf(session, MAIN_AGENT_ID, true);
    const worker = await agentOf(session, 'worker', true);
    const directDir = await realpath(await mkdtemp(join(tmpdir(), 'desktop-node-repl-direct-')));
    try {
      directSession = await sessions.create({ workDir: directDir });
      const directMain = await agentOf(directSession, MAIN_AGENT_ID, false);

      const registry = main.accessor.get(IAgentToolRegistryService);
      expect(registry.list().find((tool) => tool.name === name)).toMatchObject({ source: 'mcp', disclosure: 'deferred' });
      expect(worker.accessor.get(IAgentToolRegistryService).resolve(name)).toBeUndefined();
      expect(repls.peek(session.id)).toBeUndefined();

      const selection = main.accessor.get(IAgentToolSelectService);
      await selection.prepareForRequest();
      expect(selection.enabled()).toBe(true);
      expect(selection.shapeTools(registry.list()).map((tool) => tool.name)).not.toContain(name);
      expect(selection.loadableToolsAnnouncement()?.content[0]).toMatchObject({ text: expect.stringContaining(name) });
      expect(selection.load([name]).toLoad).toEqual([name]);

      await runReminderStep(main);
      expect(reminders(main)).toHaveLength(1);
      expect(reminders(main)[0]).toContain(`select_tools with \`${name}\``);

      await runReminderStep(directMain);
      expect(reminders(directMain)).toHaveLength(1);
      expect(reminders(directMain)[0]).toContain('call `mcp__desktop_node__repl`');
      expect(reminders(directMain)[0]).not.toContain('select_tools');
      expect(DESKTOP_NODE_REPL_DIRECT_REMINDER).toContain(name);

      vi.spyOn(main.accessor.get(IAgentProfileService), 'getModelCapabilities').mockReturnValue({
        image_in: true, video_in: false, audio_in: false, thinking: false, tool_use: true,
        max_context_tokens: 128000, dynamically_loaded_tools: false,
      });

      const approval = main.accessor.get(IAgentToolApprovalService);
      const asked = vi.spyOn(approval, 'requestToolApproval').mockResolvedValue(undefined);
      let turnId = 0;
      const call = async (args: Record<string, unknown>) => {
        turnId += 1;
        const toolCall = { type: 'function' as const, id: `call-${turnId}`, name, arguments: JSON.stringify(args) };
        const result = await main.accessor.get(IAgentToolExecutorService).executor.execute(toolCall, { origin: 'loop', turnId });
        if ('detached' in result) throw new Error('unexpected detached tool result');
        return {
          output: result.content.map((part) => (part.type === 'text' ? part.text : '')).join(''),
          isError: result.outcome.type === 'success' ? undefined : true,
        };
      };

      expect(await call({ code: 'let x = 41; x + 1' })).toMatchObject({ output: '42' });
      expect(asked).toHaveBeenCalledTimes(1);
      expect(asked.mock.calls[0]![0].execution.display).toEqual({ kind: 'command', command: 'let x = 41; x + 1', cwd: home });

      expect(await call({})).toMatchObject({ isError: true, output: expect.stringContaining('Provide `code` to run') });
      expect(await call({ code: '1', timeout: 0 })).toMatchObject({ isError: true });
      expect(asked).toHaveBeenCalledTimes(1);

      main.accessor.get(IAgentPermissionModeService).setMode('yolo');
      expect(await call({ code: 'x' })).toMatchObject({ output: '41' });
      expect(asked).toHaveBeenCalledTimes(1);
      expect(await call({ code: 'while (true) {}', timeout: 1 })).toMatchObject({ isError: true, output: expect.stringContaining('Timed out after 1s') });
      expect(await call({ code: 'typeof x' })).toMatchObject({ output: expect.stringContaining("'undefined'") });
      expect(await call({ code: 'let x = 2; x', reset: true })).toMatchObject({ output: expect.stringContaining('The REPL was reset before running this code') });
      expect(await call({ reset: true })).toMatchObject({ output: expect.stringContaining('The REPL was reset') });

      const pidAfterReset = repls.peek(session.id)?.pid;
      expect(pidAfterReset).toBeUndefined();
      expect(await call({ code: '1' })).toMatchObject({ output: '1' });
      const pid = repls.peek(session.id)?.pid;
      expect(pid).toBeTypeOf('number');
      expect(repls.peek(directSession.id)).toBeUndefined();
      await sessions.close(session.id);
      expect(repls.peek(session.id)).toBeUndefined();
      if (pid !== undefined) await expect.poll(() => alive(pid)).toBe(false);
    } finally {
      if (directSession !== undefined) await sessions.close(directSession.id).catch(() => {});
      await rm(directDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
    }
  } finally {
    registration.dispose();
    for (const repl of created) repl.dispose();
    await server.close();
    await rm(home, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
  }
}, 60_000);
