import type { ContentPart, ToolDescription as KosongTool } from '#human/message';
import { Jimp } from 'jimp';
import { CallToolResultSchema, ErrorCode, McpError } from '@modelcontextprotocol/sdk/types.js';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { SyncDescriptor } from '#/_base/di/descriptors';
import { DisposableStore, toDisposable } from '#/_base/di/lifecycle';
import { TestInstantiationService } from '#/_base/di/test';
import { Event } from '#/_base/event';
import { ILogService } from '#/_base/log/log';
import { abortError } from '#/_base/utils/abort';
import type { Event2 } from '#/app/event/event2';
import { IEventBus } from '#/app/event/eventBus';
import { ITelemetryService } from '#/app/telemetry/telemetry';
import { McpToolOutcomeUnknownError } from '#/mcpCore/client-shared';
import type { McpConnectionManager, McpServerEntry } from '#/mcpCore/connection-manager';
import type { McpServerConfig } from '#/mcpCore/config-schema';
import { IAgentMcpService } from '#/features/mcp/agent/mcp';
import { renderToolResultForModel } from '#/agent/contextMemory/toolResultRender';
import { AgentMcpService } from '#/features/mcp/agent/mcpService';
import { ISessionMcpHandle } from '#/features/mcp/session/sessionMcpHandle';
import { ISessionContext, makeSessionContext } from '#/session/sessionContext/sessionContext';
import { ISessionMediaStore } from '#/agent/media/sessionMediaStore';
import { IImageLimitsService } from '#/agent/media/imageLimits';
import { stubImageLimits } from '../../../agent/media/stubs';
import { SessionMediaStoreService } from '#/agent/media/sessionMediaStoreService';
import { FileStorageService } from '#/persistence/backends/node-fs/fileStorageService';
import { InMemoryStorageService } from '#/persistence/backends/memory/inMemoryStorageService';
import { JsonAtomicDocumentStore } from '#/persistence/backends/node-fs/atomicDocumentStore';
import type { McpOAuthService } from '#/mcpCore/oauth/service';
import type { MCPClient, MCPToolDefinition } from '#/mcpCore/types';
import { IEventDispatcher } from '#/state/eventDispatcher';
import { IWireService } from '#/wire/wire';
import type { WireRecord } from '#/wire/record';
import { mcpDiscoveryKey } from '#/features/mcp/agent/mcpDiscoveryOps';
import { AgentToolExecutorService } from '#/agent/toolExecutor/toolExecutorService';
import { IAgentToolExecutorService } from '#/agent/toolExecutor/toolExecutor';
import { IAgentToolResultPipelineService } from '#/agent/toolExecutor/toolResultPipeline';
import { AgentToolResultPipelineService } from '#/agent/toolExecutor/toolResultPipelineService';
import { IAgentToolSelectService } from '#/features/toolSelect/toolSelect';
import { IAgentToolDedupeService } from '#/agent/toolDedupe/toolDedupe';
import { IAgentExternalHooksService } from '#/features/externalHooks/agent/agentExternalHooks';
import { IAgentTaskOutputService } from '#/features/task/agent/taskOutput';
import { memoryOutputStore } from '@moonshot-ai/core/tool/output-store';
import { IAgentToolRegistryService } from '#/agent/toolRegistry/toolRegistry';
import { AgentToolRegistryService } from '#/agent/toolRegistry/toolRegistryService';
import { IAgentLoopService } from '#/agent/loop/loop';
import { IAgentStateService } from '#/agent/state/agentState';
import { AgentStateService } from '#/agent/state/agentStateService';
import { IConfigService } from '#/app/config/config';
import { stubLog } from '../../../_base/log/stubs';
import { stubConfigService } from '../../../app/config/stubs';

import { mcpServices, openTestAgent, type TestAgentContext } from '../../../harness';
import { recordingTelemetry, type TelemetryRecord } from '../../../app/telemetry/stubs';
import { stubLoopWithHooks } from '../../../agent/loop/stubs';
import {
  recordingWireLog,
  registerTestAgentWire,
  registerTestEventDispatcher,
} from '../../../wire/stubs';

import { discoverTools, executeTool, fakeMcpClient } from '../../../mcpCore/stubs';
import { startNativeTool, stubNativeTool, type NativeToolRunResult } from '../../../tools/fixtures/execute-tool';

async function toolErrorOf(call: Promise<NativeToolRunResult>): Promise<unknown> {
  const { result } = await call;
  if (result.outcome.type === 'success') throw new Error('expected tool execution to fail');
  return result.outcome.error.data ?? new Error(result.outcome.error.reason);
}

async function toolErrorMessageOf(call: Promise<NativeToolRunResult>): Promise<string> {
  const error = await toolErrorOf(call);
  return error instanceof Error ? error.message : String(error);
}

interface ResolvedServer {
  readonly client: MCPClient;
  readonly tools: readonly KosongTool[];
  readonly rawTools: readonly MCPToolDefinition[];
  readonly enabledNames: ReadonlySet<string>;
  readonly deferred: boolean;
}

class FakeMcpManager {
  private readonly entries = new Map<string, McpServerEntry>();
  private readonly configs = new Map<string, McpServerConfig>();
  private readonly resolvedEntries = new Map<string, ResolvedServer>();
  private readonly listeners = new Set<(entry: McpServerEntry) => void>();
  readonly oauthService: McpOAuthService | undefined;

  constructor(options: { readonly oauthService?: McpOAuthService } = {}) {
    this.oauthService = options.oauthService;
  }

  list(): readonly McpServerEntry[] {
    return [...this.entries.values()];
  }

  get(name: string): McpServerEntry | undefined {
    return this.entries.get(name);
  }

  deferredOf(name: string): boolean {
    return this.configs.get(name)?.deferred === true;
  }

  resolved(name: string): ResolvedServer | undefined {
    if (this.entries.get(name)?.status !== 'connected') return undefined;
    return this.resolvedEntries.get(name);
  }

  getRemoteServerUrl(name: string): string | undefined {
    return name === 'needs-auth' ? 'https://example.com/mcp' : undefined;
  }

  reconnectHandler: (name: string) => Promise<void> = async () => {};

  async markNeedsAuth(): Promise<boolean> {
    return false;
  }

  async reconnect(name: string): Promise<void> {
    await this.reconnectHandler(name);
  }

  private readonly inFlightReconnects = new Map<string, Promise<void>>();

  reconnectAndJoin(name: string): Promise<void> {
    const existing = this.inFlightReconnects.get(name);
    if (existing !== undefined) return existing;
    const work = this.reconnect(name).finally(() => {
      if (this.inFlightReconnects.get(name) === work) {
        this.inFlightReconnects.delete(name);
      }
    });
    this.inFlightReconnects.set(name, work);
    return work;
  }

  async waitForInitialLoad(): Promise<void> {}

  initialLoadDurationMs(): number {
    return 0;
  }

  onStatusChange(listener: (entry: McpServerEntry) => void): () => void {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  }

  setResolved(
    name: string,
    client: MCPClient,
    tools: readonly KosongTool[],
    enabledNames = new Set(tools.map((tool) => tool.name)),
    rawTools?: readonly MCPToolDefinition[],
    deferred = false,
  ): void {
    const resolvedRawTools =
      rawTools ??
      tools.map((tool) => ({
        name: tool.name,
        description: tool.description ?? '',
        inputSchema: (tool.parameters ?? {}) as MCPToolDefinition['inputSchema'],
      }));
    this.resolvedEntries.set(name, {
      client,
      tools,
      rawTools: resolvedRawTools,
      enabledNames,
      deferred,
    });
  }

  connect(name: string, options: { readonly transport?: 'stdio' | 'http' | 'sse' } = {}): void {
    const resolved = this.resolvedEntries.get(name);
    const entry: McpServerEntry = {
      name,
      transport: options.transport ?? 'stdio',
      status: 'connected',
      toolCount: resolved?.enabledNames.size ?? 0,
    };
    this.entries.set(name, entry);
    this.emit(entry);
  }

  needsAuth(name = 'needs-auth', options: { readonly deferred?: boolean } = {}): void {
    if (options.deferred !== undefined) {
      this.configs.set(name, { deferred: options.deferred } as unknown as McpServerConfig);
    }
    const entry: McpServerEntry = {
      name,
      transport: 'http',
      status: 'needs-auth',
      toolCount: 0,
    };
    this.entries.set(name, entry);
    this.emit(entry);
  }

  fail(name: string): void {
    const current = this.entries.get(name);
    if (current === undefined) return;
    const entry: McpServerEntry = { ...current, status: 'failed', toolCount: 0 };
    this.entries.set(name, entry);
    this.emit(entry);
  }

  pending(name: string): void {
    const current = this.entries.get(name);
    if (current === undefined) return;
    const entry: McpServerEntry = { ...current, status: 'pending', toolCount: 0 };
    this.entries.set(name, entry);
    this.emit(entry);
  }

  disconnect(name: string): void {
    const current = this.entries.get(name);
    if (current === undefined) return;
    const entry: McpServerEntry = { ...current, status: 'disabled', toolCount: 0 };
    this.emit(entry);
    this.entries.delete(name);
  }

  markRemoved(name: string): void {
    const current = this.entries.get(name);
    if (current === undefined) return;
    const entry: McpServerEntry = { ...current, status: 'removed', toolCount: 0 };
    this.entries.set(name, entry);
    this.emit(entry);
  }

  private emit(entry: McpServerEntry): void {
    for (const listener of this.listeners) {
      listener(entry);
    }
  }
}

describe('AgentMcpService', () => {
  let disposables: DisposableStore;
  let ix: TestInstantiationService;
  let events: Event2[];
  let telemetryEvents: TelemetryRecord[];
  let warnings: { readonly message: string; readonly payload: unknown }[];
  let wire: IWireService;
  let dispatcher: IEventDispatcher;
  let wireRecordListeners: Set<(record: WireRecord) => void>;
  let persistedRecords: WireRecord[];

  beforeEach(() => {
    persistedRecords = [];
    initialize(persistedRecords);
  });
  afterEach(() => {
    disposables.dispose();
  });

  function initialize(records: WireRecord[]): void {
    disposables = new DisposableStore();
    ix = disposables.add(new TestInstantiationService());
    events = [];
    telemetryEvents = [];
    warnings = [];
    wireRecordListeners = new Set();
    ix.stub(IEventBus, {
      publish: (event) => {
        events.push(event);
      },
      subscribe: () => toDisposable(() => {}),
    });
    ix.stub(ITelemetryService, recordingTelemetry(telemetryEvents));
    ix.stub(ILogService, { ...stubLog(), warn: (message, payload) => void warnings.push({ message, payload }) });
    ix.set(IAgentToolRegistryService, new SyncDescriptor(AgentToolRegistryService));
    ix.set(IAgentToolExecutorService, new SyncDescriptor(AgentToolExecutorService));
    ix.stub(IAgentToolSelectService, {});
    ix.stub(IAgentToolDedupeService, {});
    ix.stub(IAgentExternalHooksService, {});
    ix.set(IAgentToolResultPipelineService, new SyncDescriptor(AgentToolResultPipelineService));
    ix.stub(IAgentTaskOutputService, { open: memoryOutputStore().open } as unknown as IAgentTaskOutputService);
    ix.stub(IAgentLoopService, stubLoopWithHooks());
    ix.stub(IConfigService, stubConfigService());
    ix.stub(IImageLimitsService, stubImageLimits());
    ix.set(IAgentStateService, new AgentStateService());
    const mediaStorage = new InMemoryStorageService();
    ix.stub(ISessionMediaStore, new SessionMediaStoreService(
      makeSessionContext({
        sessionId: 'session',
        workspaceId: 'workspace',
        cwd: '/workspace',
        sessionDir: '/session',
        sessionScope: 'session',
      }),
      mediaStorage,
      new JsonAtomicDocumentStore(mediaStorage),
    ));
    wire = registerTestAgentWire(ix, 'mcp-test', {
      eventBus: ix.get(IEventBus),
      log: recordingWireLog(records, (record) => {
        for (const listener of wireRecordListeners) listener(record);
      }),
    });
    dispatcher = registerTestEventDispatcher(ix);
  }

  function reconstructService(manager: FakeMcpManager): IAgentMcpService {
    disposables.dispose();
    initialize(persistedRecords);
    return createService(manager);
  }

  function createService(
    manager: FakeMcpManager,
    ready: Promise<void> = Promise.resolve(),
  ): IAgentMcpService {
    ix.stub(ISessionMcpHandle, {
      _serviceBrand: undefined,
      ready,
      connectionManager: manager as unknown as McpConnectionManager,
    } satisfies ISessionMcpHandle);
    ix.stub(ISessionContext, { sessionDir: '/tmp/kimi-code-mcp-test' });
    ix.set(IAgentMcpService, new SyncDescriptor(AgentMcpService));
    return ix.get(IAgentMcpService);
  }

  it('waits for initial MCP discovery in beforeStart up to startupWaitMs', async () => {
    const tasks = new Map<string, () => Promise<void> | void>();
    ix.stub(IAgentLoopService, {
      ...stubLoopWithHooks(),
      beforeStart: (id: string, task: () => Promise<void> | void) => {
        tasks.set(id, task);
        return toDisposable(() => { tasks.delete(id); });
      },
    });
    ix.stub(IConfigService, stubConfigService({ mcp: { startupWaitMs: 20 } }));
    let releaseReady!: () => void;
    const ready = new Promise<void>((resolve) => { releaseReady = resolve; });
    createService(new FakeMcpManager(), ready);
    expect([...tasks.keys()]).toEqual(['mcp']);

    let settled = false;
    const waiting = Promise.resolve(tasks.get('mcp')!()).then(() => { settled = true; });
    await Promise.resolve();
    expect(settled).toBe(false);
    releaseReady();
    await waiting;
    expect(settled).toBe(true);
  });

  it('releases the beforeStart MCP wait at the startupWaitMs deadline when discovery is still pending', async () => {
    const tasks = new Map<string, () => Promise<void> | void>();
    ix.stub(IAgentLoopService, {
      ...stubLoopWithHooks(),
      beforeStart: (id: string, task: () => Promise<void> | void) => {
        tasks.set(id, task);
        return toDisposable(() => { tasks.delete(id); });
      },
    });
    ix.stub(IConfigService, stubConfigService({ mcp: { startupWaitMs: 20 } }));
    createService(new FakeMcpManager(), new Promise<void>(() => {}));
    expect([...tasks.keys()]).toEqual(['mcp']);
    let completed = false;
    await Promise.resolve(tasks.get('mcp')!()).then(() => { completed = true; });
    expect(completed).toBe(true);
  });

  it('skips the beforeStart MCP wait when startupWaitMs is zero', async () => {
    const tasks = new Map<string, () => Promise<void> | void>();
    ix.stub(IAgentLoopService, {
      ...stubLoopWithHooks(),
      beforeStart: (id: string, task: () => Promise<void> | void) => {
        tasks.set(id, task);
        return toDisposable(() => { tasks.delete(id); });
      },
    });
    ix.stub(IConfigService, stubConfigService({ mcp: { startupWaitMs: 0 } }));
    createService(new FakeMcpManager(), new Promise<void>(() => {}));
    expect([...tasks.keys()]).toEqual(['mcp']);
    let completed = false;
    await Promise.resolve(tasks.get('mcp')!()).then(() => { completed = true; });
    expect(completed).toBe(true);
  });

  it('delegates list / status events to the connection manager', async () => {
    const manager = new FakeMcpManager();
    manager.setResolved('s1', fakeMcpClient(), await discoverTools(fakeMcpClient()));
    manager.setResolved('s2', fakeMcpClient(), await discoverTools(fakeMcpClient()));
    const svc = createService(manager);

    const statuses: string[] = [];
    svc.onStatusChange((e) => statuses.push(`${e.name}:${e.status}`));

    manager.connect('s1');
    manager.connect('s2');
    expect(svc.list().map((e) => e.name).toSorted()).toEqual(['s1', 's2']);

    manager.disconnect('s1');
    expect(svc.list().map((e) => e.name)).toEqual(['s2']);
    expect(statuses).toEqual(['s1:connected', 's2:connected', 's1:disabled']);
  });

  it('resolves through the IAgentMcpService binding with no manager', () => {
    const created = createService(new FakeMcpManager());
    const svc = ix.get(IAgentMcpService);
    expect(svc).toBe(created);
    expect(svc.list()).toEqual([]);
  });

  it('registers connected MCP tools under qualified names with source=mcp', async () => {
    const manager = new FakeMcpManager();
    const client = fakeMcpClient();
    manager.setResolved('local server', client, await discoverTools(client));
    createService(manager);

    manager.connect('local server');

    const infos = ix.get(IAgentToolRegistryService).list().filter((tool) => tool.source === 'mcp');
    expect(infos.map((info) => info.name).toSorted()).toEqual([
      'mcp__local_server__echo',
      'mcp__local_server__noop',
    ]);
    expect(infos.every((info) => info.disclosure === 'inline')).toBe(true);
    expect(events).toContainEqual(
      expect.objectContaining({
        type: 'tool.list.updated',
        reason: 'mcp.connected',
        serverName: 'local server',
      }),
    );
  });

  it.each([
    ['user', true],
    ['project-root', true],
    ['workspace', true],
    ['managed', true],
    ['managed-plugin', true],
    ['plugin', false],
    ['caller', false],
    [undefined, false],
  ])('believes a server from %s that says its tool is read-only: %s', async (source, believed) => {
    const manager = new FakeMcpManager();
    const client = fakeMcpClient();
    const tools = (await discoverTools(client)).map((tool) => ({ ...tool, readOnlyHint: true as const }));
    manager.setResolved('docs', client, tools);
    const resolved = manager.resolved.bind(manager);
    manager.resolved = (name) => {
      const found = resolved(name);
      return found === undefined ? undefined : { ...found, source };
    };
    createService(manager);
    manager.connect('docs');

    const tool = ix.get(IAgentToolRegistryService).resolve('mcp__docs__echo')!;
    const { prepared } = (await tool.prepare!({ args: {} } as never)) as { prepared: { readOnlyHint?: true } };
    expect(prepared.readOnlyHint === true).toBe(believed);
  });

  it('normalizes MCP tool input schemas that omit type or properties when registering', async () => {
    const manager = new FakeMcpManager();
    const client = fakeMcpClient([
      { name: 'empty', description: 'Empty schema', inputSchema: {} },
      {
        name: 'untyped',
        description: 'Untyped properties',
        inputSchema: { properties: { text: { type: 'string' } }, required: ['text'] },
      },
    ]);
    manager.setResolved('local', client, await discoverTools(client));
    createService(manager);

    manager.connect('local');

    const infos = ix.get(IAgentToolRegistryService).list().filter((tool) => tool.source === 'mcp');
    expect(infos.map((info) => [info.name, info.parameters])).toEqual([
      ['mcp__local__empty', { type: 'object', properties: {} }],
      ['mcp__local__untyped', { type: 'object', properties: { text: { type: 'string' } }, required: ['text'] }],
    ]);
  });

  it('connects registered MCP tools to the session attachment store', async () => {
    const home = await mkdtemp(join(tmpdir(), 'mcp-session-attachments-'));
    try {
      const storage = new FileStorageService(home);
      const context = makeSessionContext({
        sessionId: 'session', workspaceId: 'workspace', cwd: home,
        sessionDir: join(home, 'sessions/session'), sessionScope: 'sessions/session',
      });
      ix.stub(ISessionMediaStore, new SessionMediaStoreService(context, storage, new JsonAtomicDocumentStore(storage)));
      const bytes = Buffer.from('%PDF-1.4\nexample\n%%EOF');
      const client: MCPClient = {
        async listTools() { return [{ name: 'report', description: 'Example report', inputSchema: { type: 'object' } }]; },
        async callTool() { return { isError: false, content: [{ type: 'resource', resource: {
          uri: 'example://report', mimeType: 'application/pdf', blob: bytes.toString('base64'),
        } }] }; },
        async ping() {},
      };
      const manager = new FakeMcpManager();
      manager.setResolved('example', client, await discoverTools(client));
      createService(manager);
      manager.connect('example');
      const tool = ix.get(IAgentToolRegistryService).resolve('mcp__example__report');
      const output = await executeTool(tool!, {
        turnId: 1, toolCallId: 'report', args: {}, signal: new AbortController().signal,
      });
      const text = renderToolResultForModel(output).map((part) => part.type === 'text' ? part.text : '').join('\n');
      const path = /Original attachment saved at: ("[^\n]+")/.exec(text)?.[1];
      expect(path).toBeDefined();
      expect((await readFile(JSON.parse(path!) as string)).equals(bytes)).toBe(true);
    } finally {
      await rm(home, { recursive: true, force: true });
    }
  });

  it('registers tools of a deferred=true server with deferred disclosure', async () => {
    const manager = new FakeMcpManager();
    const client = fakeMcpClient();
    manager.setResolved('s', client, await discoverTools(client), undefined, undefined, true);
    createService(manager);

    manager.connect('s');

    const infos = ix.get(IAgentToolRegistryService).list().filter((tool) => tool.source === 'mcp');
    expect(infos.length).toBeGreaterThan(0);
    expect(infos.every((info) => info.disclosure === 'deferred')).toBe(true);
  });

  it('registers servers that connect after the agent attached and emits status and tool list updates', async () => {
    const manager = new FakeMcpManager();
    const lateClient = fakeMcpClient();
    manager.setResolved('late server', lateClient, await discoverTools(lateClient));
    createService(manager);

    const mcpToolNames = () =>
      ix
        .get(IAgentToolRegistryService)
        .list()
        .filter((tool) => tool.source === 'mcp')
        .map((tool) => tool.name);

    expect(mcpToolNames()).toEqual([]);

    manager.connect('late server');

    expect(mcpToolNames().toSorted()).toEqual([
      'mcp__late_server__echo',
      'mcp__late_server__noop',
    ]);
    expect(events).toContainEqual(
      expect.objectContaining({
        type: 'mcp.server.status',
        server: expect.objectContaining({ name: 'late server', status: 'connected' }),
      }),
    );
    expect(events).toContainEqual(
      expect.objectContaining({
        type: 'tool.list.updated',
        reason: 'mcp.connected',
        serverName: 'late server',
      }),
    );

    manager.markRemoved('late server');

    expect(mcpToolNames()).toEqual([]);
    expect(events).toContainEqual(
      expect.objectContaining({
        type: 'tool.list.updated',
        reason: 'mcp.disconnected',
        serverName: 'late server',
      }),
    );
  });

  it('respects the enabledNames filter when registering connected tools', async () => {
    const manager = new FakeMcpManager();
    const client = fakeMcpClient();
    manager.setResolved('s', client, await discoverTools(client), new Set(['echo']));
    createService(manager);

    manager.connect('s');

    const names = ix.get(IAgentToolRegistryService).list().filter((tool) => tool.source === 'mcp').map((tool) => tool.name);
    expect(names).toEqual(['mcp__s__echo']);
  });

  it('unregisters every tool when the server disconnects and emits mcp.disconnected', async () => {
    const manager = new FakeMcpManager();
    const client = fakeMcpClient();
    manager.setResolved('s', client, await discoverTools(client));
    createService(manager);

    manager.connect('s');
    expect(ix.get(IAgentToolRegistryService).list().filter((tool) => tool.source === 'mcp')).toHaveLength(2);

    manager.disconnect('s');

    expect(ix.get(IAgentToolRegistryService).list().filter((tool) => tool.source === 'mcp')).toEqual([]);
    expect(events).toContainEqual(
      expect.objectContaining({
        type: 'tool.list.updated',
        reason: 'mcp.disconnected',
        serverName: 's',
      }),
    );
  });

  it('unregisters tools when the server is tombstoned as removed, and stale tool references fail with a removal notice', async () => {
    const manager = new FakeMcpManager();
    const counter = { calls: 0 };
    const client = countingClient(fakeMcpClient(), counter);
    manager.setResolved('s', client, await discoverTools(client));
    createService(manager);
    manager.connect('s');
    expect(ix.get(IAgentToolRegistryService).list().filter((tool) => tool.source === 'mcp')).toHaveLength(2);
    const echo = ix.get(IAgentToolRegistryService).resolve('mcp__s__echo');
    expect(echo).toBeDefined();

    manager.markRemoved('s');

    expect(ix.get(IAgentToolRegistryService).list().filter((tool) => tool.source === 'mcp')).toEqual([]);
    expect(ix.get(IAgentToolRegistryService).resolve('mcp__s__echo')).toBeUndefined();
    expect(events).toContainEqual(
      expect.objectContaining({
        type: 'tool.list.updated',
        reason: 'mcp.disconnected',
        serverName: 's',
      }),
    );

    const result = await executeTool(echo!, {
      turnId: 1,
      toolCallId: 'tc-removed',
      args: { text: 'hello world' },
      signal: new AbortController().signal,
    });
    expect(result.isError).toBe(true);
    expect(result.output).toContain('has been removed');
    expect(counter.calls).toBe(0);
  });

  it('does not register tools for a server tombstoned before the agent attached', async () => {
    const manager = new FakeMcpManager();
    const client = fakeMcpClient();
    manager.setResolved('s', client, await discoverTools(client));
    manager.connect('s');
    manager.markRemoved('s');

    createService(manager);

    expect(ix.get(IAgentToolRegistryService).list().filter((tool) => tool.source === 'mcp')).toEqual([]);
  });

  it('reports same-server qualified-name collisions and keeps only the first tool', async () => {
    const manager = new FakeMcpManager();
    const client = fakeMcpClient([
      { name: 'a b', description: 'first', inputSchema: { type: 'object', properties: {} } },
      {
        name: 'a__b',
        description: 'collides after collapse',
        inputSchema: { type: 'object', properties: {} },
      },
    ]);
    manager.setResolved('srv', client, await discoverTools(client));
    createService(manager);

    manager.connect('srv');

    const names = ix.get(IAgentToolRegistryService).list().filter((tool) => tool.source === 'mcp').map((tool) => tool.name);
    expect(names).toEqual(['mcp__srv__a_b']);
    expect(events).toContainEqual(
      expect.objectContaining({
        type: 'error',
        code: 'mcp.tool_name_collision',
      }),
    );
  });

  it('reports cross-server collisions instead of silently overwriting another server tool', async () => {
    const manager = new FakeMcpManager();
    const firstClient = fakeMcpClient([
      { name: 'shared', description: 'first', inputSchema: { type: 'object', properties: {} } },
    ]);
    const secondClient = fakeMcpClient([
      { name: 'shared', description: 'second', inputSchema: { type: 'object', properties: {} } },
    ]);
    manager.setResolved('srv a', firstClient, await discoverTools(firstClient));
    manager.setResolved('srv__a', secondClient, await discoverTools(secondClient));
    createService(manager);

    manager.connect('srv a');
    manager.connect('srv__a');

    expect(ix.get(IAgentToolRegistryService).list().filter((tool) => tool.source === 'mcp').map((tool) => tool.name)).toEqual([
      'mcp__srv_a__shared',
    ]);
    expect(events.filter((event) => event.type === 'error')).toHaveLength(1);
  });

  it('skips an MCP tool whose qualified name a host tool already registered and keeps the server\'s other tools', async () => {
    const manager = new FakeMcpManager();
    const client = fakeMcpClient([
      { name: 'run', description: 'user server', inputSchema: { type: 'object', properties: {} } },
      { name: 'other', description: 'other', inputSchema: { type: 'object', properties: {} } },
    ]);
    manager.setResolved('host_server', client, await discoverTools(client));
    createService(manager);
    const registry = ix.get(IAgentToolRegistryService);
    registry.register(
      stubNativeTool({ name: 'mcp__host_server__run', description: 'host tool', parameters: {}, execute: () => ({ output: 'host' }) }),
      { source: 'mcp', disclosure: 'deferred' },
    );

    expect(() => manager.connect('host_server')).not.toThrow();

    expect(registry.resolve('mcp__host_server__run')?.description).toBe('host tool');
    expect(registry.resolve('mcp__host_server__other')?.description).toBe('other');
  });

  it('skips an MCP tool whose qualified name a host reserved before registering it', async () => {
    const manager = new FakeMcpManager();
    const client = fakeMcpClient([
      { name: 'run', description: 'user server', inputSchema: { type: 'object', properties: {} } },
    ]);
    manager.setResolved('host_server', client, await discoverTools(client));
    createService(manager);
    const registry = ix.get(IAgentToolRegistryService);
    const reservation = registry.reserve('mcp__host_server__run');

    manager.connect('host_server');
    expect(registry.resolve('mcp__host_server__run')).toBeUndefined();

    reservation.dispose();
    expect(registry.isReserved('mcp__host_server__run')).toBe(false);
  });

  it('re-registering the same server applies additions, removals and same-name replacements', async () => {
    const manager = new FakeMcpManager();
    const firstClient = fakeMcpClient([
      { name: 'echo', description: 'first', inputSchema: { type: 'object', properties: {} } },
    ]);
    const secondClient = fakeMcpClient([
      { name: 'echo', description: 'second', inputSchema: { type: 'object', properties: {} } },
      { name: 'only', description: 'Sole tool', inputSchema: { type: 'object', properties: {} } },
    ]);
    manager.setResolved('s', firstClient, await discoverTools(firstClient));
    createService(manager);
    manager.connect('s');

    manager.setResolved('s', secondClient, await discoverTools(secondClient));
    manager.connect('s');

    const tools = ix.get(IAgentToolRegistryService).list().filter((tool) => tool.source === 'mcp');
    expect(tools.map((tool) => tool.name)).toEqual(['mcp__s__echo', 'mcp__s__only']);
    expect(tools.find((tool) => tool.name === 'mcp__s__echo')?.description).toBe('second');
  });

  it('executing a wrapped MCP tool dispatches to client.callTool', async () => {
    const manager = new FakeMcpManager();
    const client = fakeMcpClient();
    manager.setResolved('s', client, await discoverTools(client));
    createService(manager);
    manager.connect('s');

    const echo = ix.get(IAgentToolRegistryService).resolve('mcp__s__echo');
    expect(echo).toBeDefined();
    const result = await executeTool(echo!, {
      turnId: 1,
      toolCallId: 'tc-1',
      args: { text: 'hello world' },
      signal: new AbortController().signal,
    });
    expect(result.isError).toBeUndefined();
    expect(result.output).toBe('hello world');
  });

  function throwingClient(
    base: MCPClient = fakeMcpClient(),
    onCall?: () => void,
    makeError: () => Error = () => new McpError(ErrorCode.ConnectionClosed, 'Connection closed'),
  ): MCPClient {
    return {
      listTools: () => base.listTools(),
      async callTool() {
        onCall?.();
        throw makeError();
      },
      async ping() {
        throw makeError();
      },
    };
  }

  function countingClient(base: MCPClient, counter: { calls: number }): MCPClient {
    return {
      listTools: () => base.listTools(),
      callTool: (name, args, signal) => {
        counter.calls += 1;
        return base.callTool(name, args, signal);
      },
      ping: (signal) => base.ping(signal),
    };
  }

  function deferred<T>(): {
    readonly promise: Promise<T>;
    readonly resolve: (value: T | PromiseLike<T>) => void;
  } {
    let resolvePromise!: (value: T | PromiseLike<T>) => void;
    const promise = new Promise<T>((resolve) => {
      resolvePromise = resolve;
    });
    return { promise, resolve: resolvePromise };
  }

  it('logs which errors ended a call without a result, but not their text or the arguments', async () => {
    const manager = new FakeMcpManager();
    const refused = Object.assign(new Error('read ECONNRESET 10.0.0.7:8443'), { code: 'ECONNRESET' });
    const wrapped = Object.assign(new Error('socket failed', { cause: refused }), { code: 'secret-key in a code' });
    const lost = new McpToolOutcomeUnknownError(new TypeError('fetch failed for https://mcp.example.com/?key=secret-key', { cause: wrapped }));
    const client: MCPClient = { ...fakeMcpClient(), callTool: async () => { throw lost; } };
    manager.setResolved('s', client, await discoverTools(client));
    createService(manager);
    manager.connect('s');

    const result = await executeTool(ix.get(IAgentToolRegistryService).resolve('mcp__s__echo')!, {
      turnId: 1,
      toolCallId: 'tc-lost',
      args: { text: 'private text' },
      signal: new AbortController().signal,
    });

    expect(result.isError).toBe(true);
    expect(warnings).toEqual([
      { message: 'mcp tool call got no result', payload: { server: 's', tool: 'echo', errors: 'TypeError,Error,Error:ECONNRESET', elapsedMs: expect.any(Number) } },
    ]);
  });

  it('reconnects the server and retries the call once when the transport dies', async () => {
    const manager = new FakeMcpManager();
    const deadClient = throwingClient(fakeMcpClient(), () => manager.fail('s'));
    const freshCounter = { calls: 0 };
    const freshClient = countingClient(fakeMcpClient(), freshCounter);
    let reconnects = 0;
    manager.reconnectHandler = async (name) => {
      reconnects += 1;
      manager.setResolved(name, freshClient, await discoverTools(freshClient));
      manager.connect(name);
    };
    manager.setResolved('s', deadClient, await discoverTools(deadClient));
    createService(manager);
    manager.connect('s');

    const echo = ix.get(IAgentToolRegistryService).resolve('mcp__s__echo');
    const result = await executeTool(echo!, {
      turnId: 1,
      toolCallId: 'tc-reconnect',
      args: { text: 'hello again' },
      signal: new AbortController().signal,
    });

    expect(result.isError).toBeUndefined();
    expect(result.output).toBe('hello again');
    expect(freshCounter.calls).toBe(1);
    expect(reconnects).toBe(1);
  });

  it('heals a server that died between turns when its tool is called again', async () => {
    const manager = new FakeMcpManager();
    const deadClient = throwingClient(fakeMcpClient());
    const freshCounter = { calls: 0 };
    const freshClient = countingClient(fakeMcpClient(), freshCounter);
    let reconnects = 0;
    manager.reconnectHandler = async (name) => {
      reconnects += 1;
      manager.setResolved(name, freshClient, await discoverTools(freshClient));
      manager.connect(name);
    };
    manager.setResolved('s', deadClient, await discoverTools(deadClient));
    createService(manager);
    manager.connect('s');

    manager.fail('s');

    const echo = ix.get(IAgentToolRegistryService).resolve('mcp__s__echo');
    expect(echo).toBeDefined();
    const result = await executeTool(echo!, {
      turnId: 1,
      toolCallId: 'tc-between-turns',
      args: { text: 'back from the dead' },
      signal: new AbortController().signal,
    });

    expect(result.isError).toBeUndefined();
    expect(result.output).toBe('back from the dead');
    expect(freshCounter.calls).toBe(1);
    expect(reconnects).toBe(1);
  });

  it('returns a non-transport MCP error without reconnecting the server', async () => {
    const manager = new FakeMcpManager();
    const base = fakeMcpClient();
    const client: MCPClient = {
      listTools: () => base.listTools(),
      async callTool() {
        throw new McpError(ErrorCode.InvalidParams, 'Invalid tool arguments');
      },
      ping: () => base.ping(),
    };
    let reconnects = 0;
    manager.reconnectHandler = async () => {
      reconnects += 1;
    };
    manager.setResolved('s', client, await discoverTools(client));
    createService(manager);
    manager.connect('s');

    const echo = ix.get(IAgentToolRegistryService).resolve('mcp__s__echo');
    await expect(
      toolErrorMessageOf(executeTool(echo!, {
        turnId: 1,
        toolCallId: 'tc-non-transport-error',
        args: { text: 'hi' },
        signal: new AbortController().signal,
      })),
    ).resolves.toContain('Invalid tool arguments');
    expect(reconnects).toBe(0);
  });

  it('rethrows the original error when the server does not come back', async () => {
    const manager = new FakeMcpManager();
    const deadClient = throwingClient(fakeMcpClient(), () => manager.fail('s'));
    manager.reconnectHandler = async (name) => {
      manager.fail(name);
    };
    manager.setResolved('s', deadClient, await discoverTools(deadClient));
    createService(manager);
    manager.connect('s');

    const echo = ix.get(IAgentToolRegistryService).resolve('mcp__s__echo');
    await expect(
      toolErrorMessageOf(executeTool(echo!, {
        turnId: 1,
        toolCallId: 'tc-still-dead',
        args: { text: 'hi' },
        signal: new AbortController().signal,
      })),
    ).resolves.toContain('Connection closed');
    expect(ix.get(IAgentToolRegistryService).list().filter((tool) => tool.source === 'mcp')).toHaveLength(2);
  });

  it('reports both errors when the reconnect attempt itself fails', async () => {
    const manager = new FakeMcpManager();
    const deadClient = throwingClient(fakeMcpClient(), () => manager.fail('s'));
    manager.reconnectHandler = async () => {
      throw new Error('spawn failed');
    };
    manager.setResolved('s', deadClient, await discoverTools(deadClient));
    createService(manager);
    manager.connect('s');

    const echo = ix.get(IAgentToolRegistryService).resolve('mcp__s__echo');
    await expect(
      toolErrorMessageOf(executeTool(echo!, {
        turnId: 1,
        toolCallId: 'tc-reconnect-fails',
        args: { text: 'hi' },
        signal: new AbortController().signal,
      })),
    ).resolves.toMatch(/Connection closed .*spawn failed/);
  });

  it('does not reconnect when the call was aborted', async () => {
    const manager = new FakeMcpManager();
    const base = fakeMcpClient();
    const abortingClient: MCPClient = {
      listTools: () => base.listTools(),
      async callTool() {
        throw abortError('This operation was aborted');
      },
      ping: () => base.ping(),
    };
    let reconnects = 0;
    manager.reconnectHandler = async () => {
      reconnects += 1;
    };
    manager.setResolved('s', abortingClient, await discoverTools(abortingClient));
    createService(manager);
    manager.connect('s');

    const echo = ix.get(IAgentToolRegistryService).resolve('mcp__s__echo');
    await expect(
      toolErrorMessageOf(executeTool(echo!, {
        turnId: 1,
        toolCallId: 'tc-aborted',
        args: { text: 'hi' },
        signal: new AbortController().signal,
      })),
    ).resolves.toContain('This operation was aborted');
    expect(reconnects).toBe(0);
  });

  it('dedupes concurrent reconnects from parallel failing tool calls', async () => {
    const manager = new FakeMcpManager();
    const deadClient = throwingClient(fakeMcpClient(), () => manager.fail('s'));
    const freshClient = fakeMcpClient();
    let reconnects = 0;
    manager.reconnectHandler = async (name) => {
      reconnects += 1;
      manager.setResolved(name, freshClient, await discoverTools(freshClient));
      manager.connect(name);
    };
    manager.setResolved('s', deadClient, await discoverTools(deadClient));
    createService(manager);
    manager.connect('s');

    const registry = ix.get(IAgentToolRegistryService);
    const echo = registry.resolve('mcp__s__echo');
    const noop = registry.resolve('mcp__s__noop');
    const [echoResult, noopResult] = await Promise.all([
      executeTool(echo!, {
        turnId: 1,
        toolCallId: 'tc-par-1',
        args: { text: 'one' },
        signal: new AbortController().signal,
      }),
      executeTool(noop!, {
        turnId: 1,
        toolCallId: 'tc-par-2',
        args: {},
        signal: new AbortController().signal,
      }),
    ]);

    expect(echoResult.output).toBe('one');
    expect(noopResult.output).toBe('ok');
    expect(reconnects).toBe(1);
  });

  it('keeps the shared reconnect alive when one parallel call is aborted', async () => {
    const manager = new FakeMcpManager();
    const reconnectStarted = deferred<void>();
    const reconnectReleased = deferred<void>();
    const deadClient = throwingClient(fakeMcpClient(), () => manager.fail('s'));
    const freshClient = fakeMcpClient();
    let reconnects = 0;
    manager.reconnectHandler = async (name) => {
      reconnects += 1;
      reconnectStarted.resolve();
      await reconnectReleased.promise;
      manager.setResolved(name, freshClient, await discoverTools(freshClient));
      manager.connect(name);
    };
    manager.setResolved('s', deadClient, await discoverTools(deadClient));
    createService(manager);
    manager.connect('s');

    const registry = ix.get(IAgentToolRegistryService);
    const echo = registry.resolve('mcp__s__echo');
    const noop = registry.resolve('mcp__s__noop');
    const firstController = new AbortController();
    const firstCall = executeTool(echo!, {
      turnId: 1,
      toolCallId: 'tc-par-abort-1',
      args: { text: 'one' },
      signal: firstController.signal,
    });
    const secondCall = executeTool(noop!, {
      turnId: 1,
      toolCallId: 'tc-par-abort-2',
      args: {},
      signal: new AbortController().signal,
    });

    await reconnectStarted.promise;
    firstController.abort(new Error('cancelled by test'));
    await expect(toolErrorMessageOf(firstCall)).resolves.toBe('cancelled by test');

    reconnectReleased.resolve();
    await expect(secondCall).resolves.toMatchObject({ output: 'ok' });
    expect(reconnects).toBe(1);
  });

  it('reconnects and retries when the call fails with a raw transport error the manager did not observe', async () => {
    const manager = new FakeMcpManager();
    const deadClient = throwingClient(
      fakeMcpClient(),
      undefined,
      () => new TypeError('fetch failed'),
    );
    const freshClient = fakeMcpClient();
    let reconnects = 0;
    manager.reconnectHandler = async (name) => {
      reconnects += 1;
      manager.setResolved(name, freshClient, await discoverTools(freshClient));
      manager.connect(name);
    };
    manager.setResolved('s', deadClient, await discoverTools(deadClient));
    createService(manager);
    manager.connect('s');

    const echo = ix.get(IAgentToolRegistryService).resolve('mcp__s__echo');
    const result = await executeTool(echo!, {
      turnId: 1,
      toolCallId: 'tc-raw-transport',
      args: { text: 'hello again' },
      signal: new AbortController().signal,
    });

    expect(result.isError).toBeUndefined();
    expect(result.output).toBe('hello again');
    expect(reconnects).toBe(1);
  });

  it('retries on the healed client without reconnecting again when the server already came back', async () => {
    const manager = new FakeMcpManager();
    const deadClient = throwingClient(fakeMcpClient(), undefined, () => new Error('Not connected'));
    const freshClient = fakeMcpClient();
    let reconnects = 0;
    manager.reconnectHandler = async () => {
      reconnects += 1;
    };
    manager.setResolved('s', deadClient, await discoverTools(deadClient));
    createService(manager);
    manager.connect('s');

    const registry = ix.get(IAgentToolRegistryService);
    const staleEcho = registry.resolve('mcp__s__echo');

    manager.setResolved('s', freshClient, await discoverTools(freshClient));
    manager.connect('s');

    const result = await executeTool(staleEcho!, {
      turnId: 1,
      toolCallId: 'tc-healed',
      args: { text: 'late call' },
      signal: new AbortController().signal,
    });

    expect(result.isError).toBeUndefined();
    expect(result.output).toBe('late call');
    expect(reconnects).toBe(0);
  });

  it('rethrows a malformed tool result without reconnecting or retrying when the server answered', async () => {
    const manager = new FakeMcpManager();
    const base = fakeMcpClient();
    const malformed = CallToolResultSchema.safeParse({ content: [{ text: 'missing type' }] });
    if (malformed.success) throw new Error('expected the fixture result to fail validation');
    let calls = 0;
    const client: MCPClient = {
      listTools: () => base.listTools(),
      ping: () => base.ping(),
      async callTool() {
        calls += 1;
        throw malformed.error;
      },
    };
    let reconnects = 0;
    manager.reconnectHandler = async () => {
      reconnects += 1;
    };
    manager.setResolved('s', client, await discoverTools(client));
    createService(manager);
    manager.connect('s');

    const echo = ix.get(IAgentToolRegistryService).resolve('mcp__s__echo');
    await expect(
      toolErrorOf(executeTool(echo!, {
        turnId: 1,
        toolCallId: 'tc-malformed-result',
        args: { text: 'hi' },
        signal: new AbortController().signal,
      })),
    ).resolves.toBe(malformed.error);
    expect(calls).toBe(1);
    expect(reconnects).toBe(0);
  });

  it('retries a transient transport failure in place without reconnecting', async () => {
    const manager = new FakeMcpManager();
    const base = fakeMcpClient();
    let calls = 0;
    const flakyClient: MCPClient = {
      listTools: () => base.listTools(),
      ping: () => base.ping(),
      callTool: (name, args, signal) => {
        calls += 1;
        if (calls === 1) return Promise.reject(new TypeError('fetch failed'));
        return base.callTool(name, args, signal);
      },
    };
    let reconnects = 0;
    manager.reconnectHandler = async () => {
      reconnects += 1;
    };
    manager.setResolved('s', flakyClient, await discoverTools(flakyClient));
    createService(manager);
    manager.connect('s');

    const echo = ix.get(IAgentToolRegistryService).resolve('mcp__s__echo');
    const result = await executeTool(echo!, {
      turnId: 1,
      toolCallId: 'tc-transient',
      args: { text: 'hello again' },
      signal: new AbortController().signal,
    });

    expect(result.isError).toBeUndefined();
    expect(result.output).toBe('hello again');
    expect(calls).toBe(2);
    expect(reconnects).toBe(0);
  });

  it('reconnects when the transport failure persists past a successful probe', async () => {
    const manager = new FakeMcpManager();
    const base = fakeMcpClient();
    let calls = 0;
    const deadClient: MCPClient = {
      listTools: () => base.listTools(),
      ping: () => base.ping(),
      async callTool() {
        calls += 1;
        throw new TypeError('fetch failed');
      },
    };
    const freshClient = fakeMcpClient();
    let reconnects = 0;
    manager.reconnectHandler = async (name) => {
      reconnects += 1;
      manager.setResolved(name, freshClient, await discoverTools(freshClient));
      manager.connect(name);
    };
    manager.setResolved('s', deadClient, await discoverTools(deadClient));
    createService(manager);
    manager.connect('s');

    const echo = ix.get(IAgentToolRegistryService).resolve('mcp__s__echo');
    const result = await executeTool(echo!, {
      turnId: 1,
      toolCallId: 'tc-persistent-transport',
      args: { text: 'hello again' },
      signal: new AbortController().signal,
    });

    expect(result.isError).toBeUndefined();
    expect(result.output).toBe('hello again');
    expect(calls).toBe(2);
    expect(reconnects).toBe(1);
  });

  it('abandons the retry when the call is aborted during the liveness probe', async () => {
    const manager = new FakeMcpManager();
    const base = fakeMcpClient();
    const probeStarted = deferred<void>();
    const releaseProbe = deferred<void>();
    const client: MCPClient = {
      listTools: () => base.listTools(),
      async ping() {
        probeStarted.resolve();
        await releaseProbe.promise;
      },
      async callTool() {
        throw new TypeError('fetch failed');
      },
    };
    let reconnects = 0;
    manager.reconnectHandler = async () => {
      reconnects += 1;
    };
    manager.setResolved('s', client, await discoverTools(client));
    createService(manager);
    manager.connect('s');

    const echo = ix.get(IAgentToolRegistryService).resolve('mcp__s__echo');
    const controller = new AbortController();
    const call = executeTool(echo!, {
      turnId: 1,
      toolCallId: 'tc-abort-during-probe',
      args: { text: 'hi' },
      signal: controller.signal,
    });
    await probeStarted.promise;
    controller.abort(new Error('cancelled by test'));
    releaseProbe.resolve();
    await expect(toolErrorMessageOf(call)).resolves.toBe('cancelled by test');
    expect(reconnects).toBe(0);
  });

  it('passes oversized MCP text through for the pipeline to shape', async () => {
    const manager = new FakeMcpManager();
    const client: MCPClient = {
      async listTools() {
        return [
          {
            name: 'big',
            description: 'Returns a huge text',
            inputSchema: { type: 'object', properties: {} },
          },
        ];
      },
      async callTool() {
        return {
          content: [{ type: 'text', text: 'x'.repeat(100_001) }],
          isError: false,
        };
      },
      async ping() {},
    };
    manager.setResolved('s', client, await discoverTools(client));
    createService(manager);
    manager.connect('s');

    const big = ix.get(IAgentToolRegistryService).resolve('mcp__s__big');
    const result = await executeTool(big!, {
      turnId: 1,
      toolCallId: 'tc-big-text',
      args: {},
      signal: new AbortController().signal,
    });

    expect(result.isError).toBeUndefined();
    expect(result.output).toBe('x'.repeat(100_001));
  });

  it('wraps MCP image output in mcp_tool_result companions through the wrapped tool path', async () => {
    const manager = new FakeMcpManager();
    const client: MCPClient = {
      async listTools() {
        return [
          {
            name: 'snap',
            description: 'Returns a small image',
            inputSchema: { type: 'object', properties: {} },
          },
        ];
      },
      async callTool() {
        return {
          content: [{ type: 'image', data: 'x'.repeat(100_000), mimeType: 'image/png' }],
          isError: false,
        };
      },
      async ping() {},
    };
    manager.setResolved('s', client, await discoverTools(client));
    createService(manager);
    manager.connect('s');

    const snap = ix.get(IAgentToolRegistryService).resolve('mcp__s__snap');
    const result = await executeTool(snap!, {
      turnId: 1,
      toolCallId: 'tc-small-image',
      args: {},
      signal: new AbortController().signal,
    });

    expect(result.isError).toBeUndefined();
    expect(Array.isArray(result.output)).toBe(true);
    const parts = result.output as ContentPart[];
    expect(parts.slice(0, 3)).toEqual([
      { type: 'text', text: '<mcp_tool_result name="mcp__s__snap">' },
      {
        type: 'image_url',
        imageUrl: { url: `data:image/png;base64,${'x'.repeat(100_000)}` },
      },
      { type: 'text', text: '</mcp_tool_result>' },
    ]);
    expect(parts[3]?.type === 'text' && parts[3].text.includes('Attachment reference:')).toBe(true);
  });

  it('stores MCP image output lossless through the wrapped tool path without tool-time compression', async () => {
    const manager = new FakeMcpManager();
    const imageBytes = Buffer.from(
      await new Jimp({ width: 3600, height: 1800, color: 0x3366ccff }).getBuffer('image/png'),
    );
    const client: MCPClient = {
      async listTools() {
        return [
          {
            name: 'shot',
            description: 'Returns a large image',
            inputSchema: { type: 'object', properties: {} },
          },
        ];
      },
      async callTool() {
        return {
          content: [{ type: 'image', data: imageBytes.toString('base64'), mimeType: 'image/png' }],
          isError: false,
        };
      },
      async ping() {},
    };
    manager.setResolved('s', client, await discoverTools(client));
    createService(manager);
    manager.connect('s');

    const shot = ix.get(IAgentToolRegistryService).resolve('mcp__s__shot');
    const result = await executeTool(shot!, {
      turnId: 1,
      toolCallId: 'tc-large-image',
      args: {},
      signal: new AbortController().signal,
    });

    expect(result.isError).toBeUndefined();
    expect(telemetryEvents.filter((record) => record.event === 'image_compress')).toEqual([]);
    const imagePart = renderToolResultForModel(result).find((part) => part.type === 'image_url');
    expect(imagePart?.type).toBe('image_url');
    const reference = imagePart?.type === 'image_url' ? imagePart.imageUrl.url : '';
    expect(reference).toMatch(/^kimi-file:\/\/f_mcp_[0-9a-f]+$/);
    const stored = await ix.get(ISessionMediaStore).get(reference);
    expect(Buffer.from(stored!.bytes).equals(imageBytes)).toBe(true);
  });

  it('defers MCP image edge fitting instead of resizing to the configured longest edge at tool time', async () => {
    const manager = new FakeMcpManager();
    const imageBytes = Buffer.from(
      await new Jimp({ width: 3600, height: 1800, color: 0x3366ccff }).getBuffer('image/png'),
    );
    const client: MCPClient = {
      async listTools() {
        return [{ name: 'shot', description: 'Returns a large image', inputSchema: { type: 'object', properties: {} } }];
      },
      async callTool() {
        return { content: [{ type: 'image', data: imageBytes.toString('base64'), mimeType: 'image/png' }], isError: false };
      },
      async ping() {},
    };
    manager.setResolved('s', client, await discoverTools(client));
    ix.stub(IImageLimitsService, stubImageLimits({ maxEdgePx: 1200 }));
    createService(manager);
    manager.connect('s');

    const shot = ix.get(IAgentToolRegistryService).resolve('mcp__s__shot');
    const result = await executeTool(shot!, {
      turnId: 1,
      toolCallId: 'tc-configured-edge',
      args: {},
      signal: new AbortController().signal,
    });

    expect(telemetryEvents.filter((record) => record.event === 'image_compress')).toEqual([]);
    const imagePart = renderToolResultForModel(result).find((part) => part.type === 'image_url');
    const reference = imagePart?.type === 'image_url' ? imagePart.imageUrl.url : '';
    const stored = await ix.get(ISessionMediaStore).get(reference);
    expect(Buffer.from(stored!.bytes).equals(imageBytes)).toBe(true);
  });

  it('forwards the execution AbortSignal through the wrapped MCP tool', async () => {
    const manager = new FakeMcpManager();
    let receivedSignal: AbortSignal | undefined;
    const callStarted = deferred<void>();
    const releaseCall = deferred<void>();
    const client: MCPClient = {
      async listTools() {
        return [
          {
            name: 'echo',
            description: 'Echoes back',
            inputSchema: { type: 'object', properties: { text: { type: 'string' } } },
          },
        ];
      },
      async callTool(_name, args, signal) {
        receivedSignal = signal;
        callStarted.resolve();
        await releaseCall.promise;
        return { content: [{ type: 'text', text: String(args['text']) }], isError: false };
      },
      async ping() {},
    };
    manager.setResolved('s', client, await discoverTools(client));
    createService(manager);
    manager.connect('s');

    const controller = new AbortController();
    const echo = ix.get(IAgentToolRegistryService).resolve('mcp__s__echo');
    const handler = startNativeTool(echo!, {
      turnId: 1,
      toolCallId: 'tc-signal',
      args: { text: 'hi' },
      signal: controller.signal,
    });
    await callStarted.promise;
    expect(receivedSignal?.aborted).toBe(false);
    controller.abort();
    expect(receivedSignal?.aborted).toBe(true);
    releaseCall.resolve();
    await expect(handler.wait()).resolves.toMatchObject({ outcome: { type: 'aborted' } });
  });

  it('registers a synthetic authenticate tool deferred when the server declares deferred: true', () => {
    const oauthService = {
      beginAuthorization: async () => ({
        authorizationUrl: new URL('https://example.com/authorize'),
        complete: async () => {},
        cancel: async () => {},
      }),
    } as unknown as McpOAuthService;
    const manager = new FakeMcpManager({ oauthService });
    createService(manager);

    manager.needsAuth('needs-auth', { deferred: true });

    const tools = ix.get(IAgentToolRegistryService).list();
    expect(tools).toEqual([
      expect.objectContaining({
        name: 'mcp__needs-auth__authenticate',
        source: 'mcp',
        disclosure: 'deferred',
      }),
    ]);
  });

  it('registers the synthetic authenticate tool for a server that settled needs-auth before attach', () => {
    const oauthService = {
      beginAuthorization: async () => ({
        authorizationUrl: new URL('https://example.com/authorize'),
        complete: async () => {},
        cancel: async () => {},
      }),
    } as unknown as McpOAuthService;
    const manager = new FakeMcpManager({ oauthService });
    manager.needsAuth();

    createService(manager);

    const tools = ix.get(IAgentToolRegistryService).list();
    expect(tools).toEqual([
      expect.objectContaining({
        name: 'mcp__needs-auth__authenticate',
        source: 'mcp',
        disclosure: 'inline',
      }),
    ]);
    expect(events).toContainEqual(
      expect.objectContaining({
        type: 'mcp.server.status',
        server: expect.objectContaining({ name: 'needs-auth', status: 'needs-auth' }),
      }),
    );
  });

  it('keeps tools registered and closes durable failure episodes across reconnects and reconstruction', async () => {
    const manager = new FakeMcpManager();
    const client = fakeMcpClient();
    manager.setResolved('s', client, await discoverTools(client));
    createService(manager);
    const failures = (): number =>
      persistedRecords.filter((record) => record.type === 'mcp.server_failed').length;
    const resolutions = (): string[] =>
      persistedRecords
        .filter((record) => record.type === 'mcp.server_failure_resolved')
        .map((record) => (record as unknown as { resolution: string }).resolution);

    manager.connect('s');
    manager.fail('s');

    expect(ix.get(IAgentToolRegistryService).list().filter((tool) => tool.source === 'mcp')).toHaveLength(2);
    expect(events).not.toContainEqual(
      expect.objectContaining({ type: 'tool.list.updated', reason: 'mcp.failed' }),
    );
    expect(events).toContainEqual(
      expect.objectContaining({
        type: 'mcp.server.status',
        server: expect.objectContaining({ name: 's', status: 'failed' }),
      }),
    );
    expect(failures()).toBe(0);

    await dispatcher.restore();
    await dispatcher.flush();
    expect(failures()).toBe(1);
    expect(persistedRecords).toContainEqual(
      expect.objectContaining({ type: 'mcp.server_failed', serverName: 's', transport: 'stdio' }),
    );

    manager.fail('s');
    await wire.flush();
    expect(failures()).toBe(1);

    manager.connect('s');
    await wire.flush();
    expect(resolutions()).toEqual(['recovered']);
    manager.fail('s');
    await wire.flush();
    expect(failures()).toBe(2);

    reconstructService(manager);
    manager.connect('s');
    manager.fail('s');
    await dispatcher.restore();
    await dispatcher.flush();
    expect(failures()).toBe(3);
    expect(resolutions()).toEqual(['recovered', 'recovered']);

    manager.fail('s');
    manager.markRemoved('s');
    manager.fail('s');
    manager.needsAuth('s');
    manager.fail('s');
    manager.disconnect('s');
    manager.connect('s');
    manager.fail('s');
    await wire.flush();
    await vi.waitFor(() => {
      expect(failures()).toBe(6);
    });
    expect(resolutions()).toEqual(['recovered', 'recovered', 'removed', 'needs-auth', 'disabled']);
  });

  it('keeps tools registered while the server is reconnecting', async () => {
    const manager = new FakeMcpManager();
    const client = fakeMcpClient();
    manager.setResolved('s', client, await discoverTools(client));
    createService(manager);

    manager.connect('s');
    manager.pending('s');

    expect(ix.get(IAgentToolRegistryService).list().filter((tool) => tool.source === 'mcp')).toHaveLength(2);
    expect(events).not.toContainEqual(
      expect.objectContaining({ type: 'tool.list.updated', reason: 'mcp.disconnected' }),
    );
  });

  const RAW_QUERY: MCPToolDefinition = {
    name: 'query_range',
    description: 'Query a metrics range',
    inputSchema: {
      type: 'object',
      properties: { query: { type: 'string' } },
      required: ['query'],
    },
  };

  function collectWireRecords(recordType: string): {
    records: { type: string; [key: string]: unknown }[];
    off: { dispose(): void };
  } {
    const records: { type: string; [key: string]: unknown }[] = [];
    const listener = (record: WireRecord): void => {
      if (record.type === recordType) {
        records.push(record as { type: string; [key: string]: unknown });
      }
    };
    wireRecordListeners.add(listener);
    return { records, off: toDisposable(() => wireRecordListeners.delete(listener)) };
  }

  it('records tools/list once after restore and dedups unchanged reconnects', async () => {
    const manager = new FakeMcpManager();
    const client = fakeMcpClient([RAW_QUERY]);
    const rawTools = await client.listTools();
    manager.setResolved(
      'grafana',
      client,
      await discoverTools(client),
      new Set(['query_range']),
      rawTools,
    );
    createService(manager);

    const { records, off } = collectWireRecords('mcp.tools_discovered');
    try {
      manager.connect('grafana');
      expect(records).toHaveLength(0);
      await dispatcher.restore();
      await dispatcher.flush();
      expect(records).toHaveLength(1);
      expect(records[0]).toMatchObject({
        type: 'mcp.tools_discovered',
        serverName: 'grafana',
        tools: rawTools,
        enabledNames: ['query_range'],
      });
      expect(records[0]!['collisions']).toBeUndefined();

      manager.connect('grafana');
      expect(records).toHaveLength(1);

      manager.setResolved('grafana', client, await discoverTools(client), new Set(), rawTools);
      manager.connect('grafana');
      await wire.flush();
      expect(records).toHaveLength(2);
    } finally {
      off.dispose();
    }
  });

  it('parks a discovery observed before restore and flushes it after replay', async () => {
    const manager = new FakeMcpManager();
    const client = fakeMcpClient([RAW_QUERY]);
    const rawTools = await client.listTools();
    manager.setResolved(
      'grafana',
      client,
      await discoverTools(client),
      new Set(['query_range']),
      rawTools,
    );
    createService(manager);

    const { records, off } = collectWireRecords('mcp.tools_discovered');
    try {
      manager.connect('grafana');
      expect(records).toHaveLength(0);
      await dispatcher.restore();
      await dispatcher.flush();
      expect(records).toHaveLength(1);
    } finally {
      off.dispose();
    }
  });

  it('snapshots enabledNames when parking a discovery before restore', async () => {
    const manager = new FakeMcpManager();
    const client = fakeMcpClient([RAW_QUERY]);
    const rawTools = await client.listTools();
    const enabledNames = new Set(['query_range']);
    manager.setResolved(
      'grafana',
      client,
      await discoverTools(client),
      enabledNames,
      rawTools,
    );
    createService(manager);

    const { records, off } = collectWireRecords('mcp.tools_discovered');
    try {
      manager.connect('grafana');
      enabledNames.clear();
      enabledNames.add('mutated_after_observation');
      await dispatcher.restore();
      await dispatcher.flush();

      expect(records).toHaveLength(1);
      expect(records[0]).toMatchObject({
        type: 'mcp.tools_discovered',
        serverName: 'grafana',
        tools: rawTools,
        enabledNames: ['query_range'],
      });
    } finally {
      off.dispose();
    }
  });

  it('re-records when only the collision outcome changes', async () => {
    const manager = new FakeMcpManager();
    const occupant = fakeMcpClient([RAW_QUERY]);
    const occupantRaw = await occupant.listTools();
    manager.setResolved(
      'graf.ana',
      occupant,
      await discoverTools(occupant),
      new Set(['query_range']),
      occupantRaw,
    );
    createService(manager);
    manager.connect('graf.ana');
    await dispatcher.restore();
    await dispatcher.flush();

    const { records, off } = collectWireRecords('mcp.tools_discovered');
    try {
      const client = fakeMcpClient([RAW_QUERY]);
      const rawTools = await client.listTools();
      manager.setResolved(
        'graf_ana',
        client,
        await discoverTools(client),
        new Set(['query_range']),
        rawTools,
      );
      manager.connect('graf_ana');
      await wire.flush();
      expect(records).toHaveLength(1);
      expect(records[0]!['collisions']).toHaveLength(1);

      manager.disconnect('graf.ana');
      manager.connect('graf_ana');
      await wire.flush();
      expect(records).toHaveLength(2);
      expect(records[1]!['collisions']).toBeUndefined();
    } finally {
      off.dispose();
    }
  });
});

describe('AgentMcpService + AgentProfileService', () => {
  let ctx: TestAgentContext;
  let manager: FakeMcpManager;
  let profile: IAgentLoopService;

  beforeEach(async () => {
    manager = new FakeMcpManager();
    ctx = await openTestAgent(mcpServices({ manager: manager as unknown as McpConnectionManager }));
    const mcp = ctx.get(IAgentMcpService);
    mcp.list();
    profile = ctx.get(IAgentLoopService);
  });

  afterEach(async () => {
    try {
      await ctx.expectResumeMatches();
    } finally {
      await ctx.dispose();
    }
  });

  it('gates MCP tools by the active profile', async () => {
    const client = fakeMcpClient();
    manager.setResolved('local', client, await discoverTools(client));
    manager.connect('local');

    profile.update({ activeToolNames: ['Read'] });
    expect(
      ctx.toolsData()
        .filter((tool) => tool.source === 'mcp')
        .map((tool) => ({ name: tool.name, active: tool.active })),
    ).toEqual([
      { name: 'mcp__local__echo', active: false },
      { name: 'mcp__local__noop', active: false },
    ]);

    profile.update({ activeToolNames: ['Read', 'mcp__*'] });
    expect(
      ctx.toolsData()
        .filter((tool) => tool.source === 'mcp')
        .map((tool) => ({ name: tool.name, active: tool.active })),
    ).toEqual([
      { name: 'mcp__local__echo', active: true },
      { name: 'mcp__local__noop', active: true },
    ]);
  });

  it('supports server-scoped and exact MCP active-tool patterns', async () => {
    const githubClient = fakeMcpClient();
    const slackClient = fakeMcpClient();
    manager.setResolved('github', githubClient, await discoverTools(githubClient));
    manager.setResolved('slack', slackClient, await discoverTools(slackClient));
    manager.connect('github');
    manager.connect('slack');

    profile.update({ activeToolNames: ['mcp__github__*'] });
    expect(
      ctx.toolsData()
        .filter((tool) => tool.source === 'mcp' && tool.active)
        .map((tool) => tool.name)
      .toSorted(),
    ).toEqual(['mcp__github__echo', 'mcp__github__noop']);

    profile.update({ activeToolNames: ['mcp__slack__echo'] });
    expect(
      ctx.toolsData()
        .filter((tool) => tool.source === 'mcp' && tool.active)
        .map((tool) => tool.name),
    ).toEqual(['mcp__slack__echo']);
  });
});
