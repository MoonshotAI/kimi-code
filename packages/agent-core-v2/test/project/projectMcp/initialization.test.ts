import { mkdtempSync } from 'node:fs';
import { mkdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { setTimeout as sleep } from 'node:timers/promises';
import { join } from 'pathe';

import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { DisposableStore } from '#/_base/di/lifecycle';
import { createServices } from '#/_base/di/test';
import { Event } from '#/_base/event';
import { ILogService } from '#/_base/log/log';
import { MCP_SECTION, type McpSection } from '#/features/mcp/app/mcpConfig/configSection';
import { IMcpOAuthService } from '#/features/mcp/app/mcpConfig/oauthService';
import { IMcpConfigStore, type McpConfigWriteEvent } from '#/features/mcp/app/mcpConfig/configStore';
import { McpOAuthService } from '#/mcpCore/oauth/service';
import { IBootstrapService } from '#/app/bootstrap/bootstrap';
import { ICapabilityService } from '#/app/capability/capability';
import { IConfigService } from '#/app/config/config';
import { IPluginService } from '#/features/plugin/app/plugin';
import type { PluginReloadEvent } from '#/features/plugin/app/types';
import { ITelemetryService, noopTelemetryService } from '#/app/telemetry/telemetry';
import { HostFileSystem } from '#/os/backends/node-local/hostFsService';
import { HostProcessService } from '#/os/backends/node-local/hostProcessService';
import { IHostFileSystem } from '#/os/interface/hostFileSystem';
import { IProjectContext } from '#/project/projectContext/projectContext';
import { IProjectDirs } from '#/project/projectDirs/projectDirs';
import { IEnvironmentService, type EnvironmentResolver } from '#/app/environment/environment';
import { FakeEnvironment } from '#/environment/fakeEnvironment';
import { IProjectTrust } from '#/project/projectTrust/projectTrust';
import { IProjectMcpConfigService } from '#/project/projectMcpConfig/projectMcpConfig';
import { ProjectMcpConfigService } from '#/project/projectMcpConfig/projectMcpConfigService';
import { IProjectMcpService } from '#/project/projectMcp/projectMcp';
import { ProjectMcpService } from '#/project/projectMcp/projectMcpService';
import { SessionMcpService } from '#/features/mcp/session/sessionMcpService';
import { makeSessionContext } from '#/session/sessionContext/sessionContext';

import { stubLog } from '../../_base/log/stubs';
import { registerAgentIdentityStub, stubAgentIdentity } from '../../app/agentIdentity/stubs';
import {
  createMemoryMcpOAuthStore,
  hostPathClass,
  mockStdioServer,
  slowToolStdioServer,
} from '../../mcpCore/stubs';

describe('Workspace MCP initialization', () => {
  let cwd: string;
  let homeDir: string;
  let disposables: DisposableStore;
  let service: ProjectMcpService | undefined;
  let sessions: SessionMcpService[];
  let sessionConfigs: IConfigService[];
  let environmentServices: IEnvironmentService;
  let oauthService: McpOAuthService | undefined;

  beforeEach(() => {
    cwd = mkdtempSync(join(tmpdir(), 'kimi-session-mcp-cwd-'));
    homeDir = mkdtempSync(join(tmpdir(), 'kimi-session-mcp-home-'));
    disposables = new DisposableStore();
    service = undefined;
    sessions = [];
    sessionConfigs = [];
    oauthService = undefined;
  });

  afterEach(async () => {
    await Promise.all(sessions.map((session) => session.disposeAsync()));
    await service?.disposeAsync();
    disposables.dispose();
    await Promise.all([
      rm(cwd, { recursive: true, force: true }),
      rm(homeDir, { recursive: true, force: true }),
    ]);
  });

  function createWorkspaceMcpService(ready: Promise<void>, mcpSection?: McpSection) {
    const ix = createServices(disposables, {
      strict: true,
      additionalServices: (reg) => {
        reg.definePartialInstance(IBootstrapService, { homeDir });
        reg.definePartialInstance(IProjectContext, { cwd, workspaceId: 'test-workspace' });
        reg.definePartialInstance(IProjectDirs, {
          ready: Promise.resolve(),
          primary: cwd,
          additionalDirs: [],
          sharedAdditionalDirs: [],
          primaryByWorkspace: {},
          onDidChange: Event.None as Event<void>,
        });
        reg.definePartialInstance(IPluginService, {
          enabledMcpServers: async () => ({}),
          enabledManagedMcpServers: async () => ({}),
          mcpServerEntries: async () => [],
          onDidReload: Event.None as Event<PluginReloadEvent>,
        });
        reg.definePartialInstance(ICapabilityService, {
          onDidChangeInstall: Event.None as ICapabilityService['onDidChangeInstall'],
          describeCapabilities: () => [],
        });
        oauthService = new McpOAuthService({ store: createMemoryMcpOAuthStore() });
        reg.definePartialInstance(IMcpOAuthService, oauthService);
        reg.definePartialInstance(IMcpConfigStore, {
          onDidWrite: Event.None as Event<McpConfigWriteEvent>,
        });
        reg.defineInstance(ILogService, stubLog());
        reg.defineInstance(ITelemetryService, noopTelemetryService);
        const environment = Object.assign(
          new FakeEnvironment({ environmentId: 'local', generation: 'test-generation' }, { capabilities: ['process'], pathClass: hostPathClass }),
          { process: new HostProcessService() },
        );
        environmentServices = { _serviceBrand: undefined, inspect: () => environment, acquire: () => ({ environment, track: <T,>(resource: T): T => resource, dispose: () => {} }), acquireWhenReady: async () => ({ environment, track: <T,>(resource: T): T => resource, dispose: () => {} }) } as unknown as IEnvironmentService;
        reg.defineInstance(IEnvironmentService, environmentServices);
        const configStub: IConfigService = {
          ready,
          onDidSectionChange: Event.None as IConfigService['onDidSectionChange'],
          get: (<T = unknown>(domain: string): T =>
            (domain === MCP_SECTION ? mcpSection : undefined) as T),
        } as unknown as IConfigService;
        reg.defineInstance(IConfigService, configStub);
        sessionConfigs.push(configStub);
        reg.defineInstance(IHostFileSystem, new HostFileSystem());
        reg.definePartialInstance(IProjectTrust, {
          ready: Promise.resolve(),
          get: async () => true,
          isTrusted: () => true,
          onDidChange: Event.None as IProjectTrust['onDidChange'],
        });
        reg.define(IProjectMcpConfigService, ProjectMcpConfigService);
        registerAgentIdentityStub(reg);
        reg.define(IProjectMcpService, ProjectMcpService);
      },
    });
    service = ix.get(IProjectMcpService) as ProjectMcpService;
    const sessionId = `init-${sessions.length}`;
    sessions.push(
      new SessionMcpService(
        makeSessionContext({ sessionId, workspaceId: 'test-workspace', sessionDir: cwd, sessionScope: 'ws', cwd }),
        {},
        service.sources(),
        [],
        sessionConfigs[sessionConfigs.length - 1]!,
        oauthService!,
        environmentServices,
        stubAgentIdentity(),
        stubLog(),
      ),
    );
    return service;
  }

  it('exposes the connection manager before config is ready and starts connecting once ready', async () => {
    let resolveConfigReady!: () => void;
    const ready = new Promise<void>((resolve) => {
      resolveConfigReady = resolve;
    });
    await writeProjectMcpJson(cwd, {
      alpha: {
        transport: 'stdio',
        ...mockStdioServer(),
        environment_id: 'local',
      },
    });
    const created = createWorkspaceMcpService(ready);
    const session = sessions[sessions.length - 1]!;
    const view = session.connectionManager;
    expect(view.list()).toEqual([]);

    await sleep(50);
    expect(view.list()).toEqual([]);

    resolveConfigReady();
    await created.ready;
    await session.ready;
    expect(view.get('alpha')?.status).toBe('connected');
  }, 15000);

  it('times out tool calls using the session MCP timeout preference', async () => {
    await writeProjectMcpJson(cwd, {
      slowTool: {
        transport: 'stdio',
        ...slowToolStdioServer(300),
        environment_id: 'local',
      },
    });
    const created = createWorkspaceMcpService(Promise.resolve(), { toolTimeoutMs: 1 });
    const session = sessions[sessions.length - 1]!;
    await created.ready;
    await session.ready;
    const client = session.connectionManager.resolved('slowTool')?.client;
    if (client === undefined) throw new Error('expected a connected client');
    await expect(client.callTool('slow_echo', { text: 'hi' })).rejects.toThrow(/timed out/i);
  }, 15000);
});

async function writeProjectMcpJson(
  cwd: string,
  servers: Record<string, unknown>,
): Promise<void> {
  await mkdir(join(cwd, '.kimi-code'), { recursive: true });
  await writeFile(
    join(cwd, '.kimi-code', 'mcp.json'),
    JSON.stringify({ mcpServers: servers }),
    'utf8',
  );
}
