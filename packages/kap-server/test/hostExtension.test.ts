import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, expect, it, vi } from 'vitest';
import {
  IAgentFullCompactionService,
  IAgentLifecycleService,
  IAgentLoopService,
  IAgentPermissionModeService,
  IAgentToolExecutorService,
  IAgentToolRegistryService,
  IEventBus,
  ISessionManager,
  ITelemetryService,
  SubagentSpawned,
  type ExecutableTool,
} from '@moonshot-ai/agent-core-v2';
import { TurnEnded } from '@moonshot-ai/agent-core-v2/agent/loop/turnOps';
import { historyEntryFromContext } from '@moonshot-ai/agent-core-v2/agent/loop/history';
import { ISessionEventBus } from '@moonshot-ai/agent-core-v2/app/event/eventBus';
import { IAgentToolResultTruncationService } from '@moonshot-ai/agent-core-v2/agent/toolResultTruncation/toolResultTruncation';
import { IMAGE_BYTE_BUDGET, startServer } from '../src/index';
import type { HostAgent, HostExtension } from '../src/index';

const homes: string[] = [];
const servers: Array<Awaited<ReturnType<typeof startServer>>> = [];

afterEach(async () => {
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
  await Promise.all(servers.splice(0).map((server) => server.close().catch(() => undefined)));
  await Promise.all(homes.splice(0).map((home) => rm(home, { recursive: true, force: true })));
});

it('exposes session and agent capabilities without leaking engine scopes', async () => {
  const home = await mkdtemp(join(tmpdir(), 'kap-host-extension-'));
  homes.push(home);
  const createdAgents: HostAgent[] = [];
  const closedAgents: string[] = [];
  const createdSessions: string[] = [];
  const closedSessions: string[] = [];
  const deletedSessions: string[] = [];
  const spawnedAgents: string[] = [];
  const extension: HostExtension = {
    onWillCreateSession: (event) => {
      event.contributeMcpServer('host_test', {
        transport: 'http',
        url: 'http://127.0.0.1:1/mcp',
        deferred: true,
      });
    },
    onDidCreateSession: (session) => createdSessions.push(session.id),
    onDidCloseSession: (sessionId) => closedSessions.push(sessionId),
    onWillDeleteSession: (sessionId) => deletedSessions.push(sessionId),
    onDidCreateAgent: (agent) => createdAgents.push(agent),
    onDidCloseAgent: (event) => closedAgents.push(`${event.sessionId}:${event.agentId}:${event.generation}`),
    onDidSpawnSubagent: (event) => spawnedAgents.push(`${event.sessionId}:${event.agentId}:${event.description}`),
  };
  const server = await startServer({
    hostIdentity: { productName: 'test-host', platform: 'test', version: '0.0.0' },
    homeDir: home,
    port: 0,
    logLevel: 'silent',
    env: { ...process.env, KIMI_CODE_EXPERIMENTAL_PERSISTENCE_MINIDB_READMODEL: 'false', KIMI_CODE_EXPERIMENTAL_SEARCH_WORKER: 'false' },
    hostExtension: extension,
  });
  servers.push(server);
  const manager = server.core.accessor.get(ISessionManager);
  const handle = await manager.create({ workDir: home });
  const hostSession = server.sessions.get(handle.id)!;
  expect(createdSessions).toEqual([handle.id]);
  expect(hostSession.mcpServer('host_test')).toBeDefined();

  const lifecycle = handle.accessor.get(IAgentLifecycleService);
  const mainContext = await lifecycle.create({ agentId: 'main' });
  const main = lifecycle.handleOf('main')!;
  vi.spyOn(main.accessor.get(IAgentFullCompactionService) as unknown as { beforeStep(): Promise<void> }, 'beforeStep').mockResolvedValue();
  const hostAgent = createdAgents.find((agent) => agent.id === 'main')!;
  expect(hostAgent.generation).toBe(mainContext.generation);
  expect(hostAgent.meta?.type).toBe('main');
  expect(hostAgent.state()).toMatchObject({ running: false });
  expect(await hostSession.agents()).toHaveProperty('main');
  const loop = main.accessor.get(IAgentLoopService);
  await loop.ready();
  expect(createdAgents.filter((agent) => agent.id === 'main')).toHaveLength(1);

  hostAgent.registerReminder('host-test', (context) => context.isNewTurn ? { content: 'host reminder', disclosure: { seen: true } } : undefined);
  await loop.hooks.onWillBeginStep.run({ turnId: 1, step: 1, firstStepOfTurn: true, signal: new AbortController().signal });
  loop.flushReminders();
  expect(JSON.stringify(await hostSession.readAgentHistory('main'))).toContain('host reminder');
  loop.remind(historyEntryFromContext({
    role: 'assistant',
    content: [
      { type: 'think', think: 'reasoning' },
      { type: 'image_url', imageUrl: { url: 'https://example.com/image.png' } },
    ],
    toolCalls: [],
  }));
  loop.flushReminders();
  const history = await hostSession.readAgentHistory('main');
  expect(history.at(-1)?.content).toEqual([
    { type: 'think', think: 'reasoning' },
    { type: 'image_url', imageUrl: { url: 'https://example.com/image.png' } },
  ]);

  const execute = vi.fn(async (args: unknown) => ({ output: JSON.stringify(args) }));
  const resolve = vi.fn((args: unknown) => ({
    approvalRule: 'always-allow' as const,
    execute: async () => execute(args),
  }));
  const tool: ExecutableTool = {
    name: 'HostEcho',
    description: 'host echo',
    parameters: { type: 'object', additionalProperties: false, required: ['value'], properties: { value: { type: 'string' } } },
    resolveExecution: resolve,
  } as ExecutableTool;
  main.accessor.get(IAgentToolRegistryService).register(tool, { source: 'builtin' });
  main.accessor.get(IAgentPermissionModeService).setMode('yolo');
  hostAgent.decorateToolExecution('HostEcho', (args, context) => ({
    ...(args as Record<string, unknown>),
    injectedTurn: context.turnId,
  }));
  const interception = hostAgent.onDidExecuteTool((context) => context.toolName === 'HostEcho' ? { output: 'host tool intercepted' } : undefined);
  const skip = main.accessor.get(IAgentToolExecutorService).registerHook({ starting: () => ({ skipPermitting: true }) });
  const executor = main.accessor.get(IAgentToolExecutorService);
  const call = { type: 'function' as const, id: 'host-call', name: 'HostEcho', arguments: JSON.stringify({ value: 'ok' }) };
  const result = await executor.executor.execute(call, { origin: 'loop', turnId: 7 });
  expect(result.content).toEqual([{ type: 'text', text: 'host tool intercepted' }]);
  expect(resolve).toHaveBeenCalledWith({ value: 'ok', injectedTurn: 7 });
  skip.dispose();
  interception.dispose();
  const invalid = await executor.executor.execute({ ...call, id: 'host-invalid', arguments: JSON.stringify({ invalid: true }) }, { origin: 'loop', turnId: 8 });
  if ('detached' in invalid) throw new Error('unexpected detached tool result');
  expect(invalid.outcome.type).toBe('failed');
  expect(execute).toHaveBeenCalledOnce();
  main.accessor.get(IAgentToolRegistryService).register({ ...tool, name: 'HostRewrite' }, { source: 'builtin' });
  hostAgent.decorateToolArguments('HostRewrite', () => ({ value: 'rewritten' }));
  const rewritten = await executor.executor.execute({ ...call, id: 'host-rewrite', name: 'HostRewrite' }, { origin: 'loop', turnId: 9 });
  if ('detached' in rewritten) throw new Error('unexpected detached tool result');
  expect(rewritten.content).toEqual([{ type: 'text', text: JSON.stringify({ value: 'rewritten' }) }]);
  main.accessor.get(IAgentToolRegistryService).register({
    ...tool,
    name: 'HostResolverFailure',
    resolveExecution: (args: unknown) => (args as Record<string, unknown>)['fail'] === true
      ? { isError: true, output: 'decorator rejected' }
      : { approvalRule: 'always-allow' as const, execute: async () => execute(args) },
  } as ExecutableTool, { source: 'builtin' });
  hostAgent.decorateToolExecution('HostResolverFailure', (args) => ({ ...(args as Record<string, unknown>), fail: true }));
  const truncation = vi.spyOn(main.accessor.get(IAgentToolResultTruncationService), 'truncateForModel');
  const resolverFailure = await executor.executor.execute({ ...call, id: 'host-resolver-failure', name: 'HostResolverFailure' }, { origin: 'loop', turnId: 10 });
  if ('detached' in resolverFailure) throw new Error('unexpected detached tool result');
  expect(resolverFailure.content).toEqual([{ type: 'text', text: 'decorator rejected' }]);
  expect(truncation).toHaveBeenCalledWith(expect.objectContaining({
    result: expect.objectContaining({ output: 'decorator rejected' }),
    toolCallId: 'host-resolver-failure',
    toolName: 'HostResolverFailure',
  }));
  expect(execute).toHaveBeenCalledTimes(2);

  const ended = vi.fn();
  hostAgent.onDidTurnEnd(ended);
  main.accessor.get(IEventBus).publish(new TurnEnded({ agentId: 'main', turnId: 7, reason: 'completed' }), mainContext);
  expect(ended).toHaveBeenCalledWith(expect.objectContaining({ turnId: 7 }));

  const workerContext = await lifecycle.create({ agentId: 'worker' });
  handle.accessor.get(ISessionEventBus).publish(new SubagentSpawned({
    subagentId: 'worker', subagentName: 'coder', parentToolCallId: 'parent-call', description: 'Inspect docs', runInBackground: true,
  }));
  expect(spawnedAgents).toEqual([`${handle.id}:worker:Inspect docs`]);
  await lifecycle.remove(workerContext);
  expect(closedAgents).toContain(`${handle.id}:worker:${workerContext.generation}`);
  await manager.close(handle.id);
  expect(closedSessions).toEqual([handle.id]);
  await manager.delete(handle.id);
  expect(deletedSessions).toEqual([handle.id]);
}, 30000);


it('exposes host telemetry and public image limits', async () => {
  const home = await mkdtemp(join(tmpdir(), 'kap-host-telemetry-'));
  homes.push(home);
  const env: NodeJS.ProcessEnv = { ...process.env, KIMI_CODE_EXPERIMENTAL_PERSISTENCE_MINIDB_READMODEL: 'false', KIMI_CODE_EXPERIMENTAL_SEARCH_WORKER: 'false', KIMI_IMAGE_MAX_EDGE_PX: '1234' };
  delete env['KIMI_DISABLE_TELEMETRY'];
  const server = await startServer({
    hostIdentity: { productName: 'test-host', platform: 'test', version: '0.0.0' },
    homeDir: home,
    port: 0,
    logLevel: 'silent',
    env,
  });
  servers.push(server);
  await expect(server.hostTelemetry.readConsent()).resolves.toBeUndefined();
  await expect(server.hostTelemetry.getCachedAccessToken()).resolves.toBeNull();
  await expect(server.hostTelemetry.countSessions()).resolves.toBe(0);
  const appender = server.hostTelemetry.createCloudAppender({
    deviceId: 'device-test',
    appName: 'test-host',
    getAccessToken: () => null,
  });
  expect(appender).toEqual(expect.objectContaining({
    track: expect.any(Function),
    startPeriodicFlush: expect.any(Function),
    stopPeriodicFlush: expect.any(Function),
    retryDiskEvents: expect.any(Function),
    shutdown: expect.any(Function),
  }));
  const registration = server.hostTelemetry.addAppender(appender);
  registration.dispose();
  await appender.shutdown();
  const manager = server.core.accessor.get(ISessionManager);
  const handle = await manager.create({ workDir: home });
  await expect(server.hostTelemetry.countSessions()).resolves.toBe(1);
  await manager.archive(handle.id);
  await expect(server.hostTelemetry.countSessions()).resolves.toBe(1);
  expect(IMAGE_BYTE_BUDGET).toBeGreaterThan(0);
  expect(server.hostTelemetry.resolveMaxImageEdgePx()).toBe(1234);
  env['KIMI_DISABLE_TELEMETRY'] = '1';
  await expect(server.hostTelemetry.readConsent()).resolves.toBe(false);
  vi.useFakeTimers();
  try {
    vi.spyOn(server.core.accessor.get(ITelemetryService), 'shutdown').mockReturnValue(new Promise<void>(() => {}));
    const shutdown = server.hostTelemetry.shutdown();
    await vi.advanceTimersByTimeAsync(3_000);
    await expect(shutdown).resolves.toBeUndefined();
  } finally {
    vi.useRealTimers();
  }
}, 30000);


it('continues server shutdown when a host extension fails to dispose', async () => {
  const home = await mkdtemp(join(tmpdir(), 'kap-host-dispose-failure-'));
  homes.push(home);
  const server = await startServer({
    hostIdentity: { productName: 'test-host', platform: 'test', version: '0.0.0' },
    homeDir: home,
    port: 0,
    logLevel: 'silent',
    env: { ...process.env, KIMI_CODE_EXPERIMENTAL_PERSISTENCE_MINIDB_READMODEL: 'false', KIMI_CODE_EXPERIMENTAL_SEARCH_WORKER: 'false' },
    hostExtension: { dispose: () => { throw new Error('dispose failed'); } },
  });
  servers.push(server);
  await expect(server.close()).rejects.toThrow(AggregateError);
  expect(server.app.server.listening).toBe(false);
}, 30000);
