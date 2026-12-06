import { afterEach, beforeEach, describe, expect, it, jest, mock, spyOn } from 'bun:test';
import { mkdtempSync } from 'node:fs';
import { mkdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';

import { join } from 'pathe';

import { DisposableStore } from '#/_base/di/lifecycle';
import { createServices } from '#/_base/di/test';
import { AsyncEmitter, Emitter } from '#/_base/event';
import { ILogService } from '#/_base/log/log';
import { IBootstrapService } from '#/app/bootstrap/bootstrap';
import { IConfigService, type ConfigSectionChangedEvent } from '#/app/config/config';
import { MCP_SECTION, type McpSection } from '#/app/mcpConfig/configSection';
import { IMcpConfigStore, type McpConfigWriteEvent } from '#/app/mcpConfig/configStore';
import { IPluginService } from '#/app/plugin/plugin';
import type { PluginReloadEvent } from '#/app/plugin/types';
import type { McpServerConfig } from '#/mcpCore/config-schema';
import { HostFileSystem } from '#/os/backends/host/hostFsService';
import { IHostFileSystem } from '#/os/interface/hostFileSystem';
import { IProjectContext } from '#/project/projectContext/projectContext';
import { IProjectDirs } from '#/project/projectDirs/projectDirs';
import {
  IProjectMcpConfigService,
  type McpServersChange,
} from '#/project/projectMcpConfig/projectMcpConfig';
import { WorkspaceMcpConfigService } from '#/project/projectMcpConfig/projectMcpConfigService';
import {
  IProjectTrust,
  type WorkspaceTrustChange,
} from '#/project/projectTrust/projectTrust';
import type { WatchChange } from '#human/utils/watch';
import { waitForAssertion } from '#test/helpers/waitFor';

import { stubLog } from '../../_base/log/stubs';

const watchFires = new Map<string, Emitter<WatchChange>>();

void mock.module('#human/utils/watch', () => {
  const watch = (path: string) => {
    let emitter = watchFires.get(path);
    if (emitter === undefined) {
      emitter = new Emitter<WatchChange>();
      watchFires.set(path, emitter);
    }
    return { ready: Promise.resolve(), onDidChange: emitter.event, dispose: () => {} };
  };
  return {
    watch,
    watchCandidates: (root: string) => watch(root),
  };
});

function stdioConfig(command: string): McpServerConfig {
  return { transport: 'stdio', command, args: [] };
}

describe('WorkspaceMcpConfigService', () => {
  let cwd: string;
  let homeDir: string;
  let disposables: DisposableStore;
  let pluginServers: Record<string, McpServerConfig>;
  let pluginReloads: AsyncEmitter<PluginReloadEvent>;
  let storeWrites: AsyncEmitter<McpConfigWriteEvent>;
  let trusted: boolean;
  let trustFlips: Emitter<WorkspaceTrustChange>;
  let sectionChanges: Emitter<ConfigSectionChangedEvent>;
  let dirsChanges: Emitter<void>;
  let primaryDirs: IProjectDirs;
  let changes: McpServersChange[];

  beforeEach(() => {
    cwd = mkdtempSync(join(tmpdir(), 'kimi-workspace-mcp-config-cwd-'));
    homeDir = mkdtempSync(join(tmpdir(), 'kimi-workspace-mcp-config-home-'));
    disposables = new DisposableStore();
    watchFires.clear();
    pluginServers = {};
    pluginReloads = disposables.add(new AsyncEmitter<PluginReloadEvent>());
    storeWrites = disposables.add(new AsyncEmitter<McpConfigWriteEvent>());
    trusted = true;
    trustFlips = new Emitter<WorkspaceTrustChange>();
    sectionChanges = disposables.add(new Emitter<ConfigSectionChangedEvent>());
    dirsChanges = disposables.add(new Emitter<void>());
    changes = [];
  });

  afterEach(async () => {
    jest.restoreAllMocks();
    disposables.dispose();
    await Promise.all([
      rm(cwd, { recursive: true, force: true }),
      rm(homeDir, { recursive: true, force: true }),
    ]);
  });

  function createService(
    mcpSection?: McpSection,
    trustReady: () => Promise<void> = () => Promise.resolve(),
    hostFs: IHostFileSystem = new HostFileSystem(),
    log: ILogService = stubLog(),
  ): IProjectMcpConfigService {
    primaryDirs = {
      _serviceBrand: undefined,
      ready: Promise.resolve(),
      primary: cwd,
      onDidChange: dirsChanges.event,
    } as unknown as IProjectDirs;
    const ix = createServices(disposables, {
      strict: true,
      additionalServices: (reg) => {
        reg.definePartialInstance(IBootstrapService, { homeDir });
        reg.definePartialInstance(IProjectContext, { cwd });
        reg.defineInstance(IProjectDirs, primaryDirs);
        reg.definePartialInstance(IPluginService, {
          enabledMcpServers: async () => pluginServers,
          enabledManagedMcpServers: () => Promise.resolve({}),
          mcpServerEntries: () =>
            Promise.resolve(
              Object.entries(pluginServers).map(([name, config]) => ({
                name,
                config,
                pluginId: 'plugin',
                serverName: name,
              })),
            ),
          onDidReload: pluginReloads.event,
        });
        reg.defineInstance(ILogService, log);
        reg.definePartialInstance(IConfigService, {
          ready: Promise.resolve(),
          onDidSectionChange: sectionChanges.event,
          get: <T = unknown>(domain: string): T =>
            (domain === MCP_SECTION ? mcpSection : undefined) as T,
        });
        reg.defineInstance(IHostFileSystem, hostFs);
        reg.definePartialInstance(IProjectTrust, {
          get ready() {
            return trustReady();
          },
          get: async () => {
            await trustReady();
            return trusted;
          },
          isTrusted: () => trusted,
          onDidChange: trustFlips.event,
        });
        reg.definePartialInstance(IMcpConfigStore, { onDidWrite: storeWrites.event });
        reg.define(IProjectMcpConfigService, WorkspaceMcpConfigService);
      },
    });
    const service = ix.get(IProjectMcpConfigService);
    service.onDidChange(({ upsert, remove }) => changes.push({ upsert, remove }));
    return service;
  }

  async function writeProjectConfig(servers: Record<string, unknown>): Promise<string> {
    const dir = join(cwd, '.kimi-code');
    await mkdir(dir, { recursive: true });
    const file = join(dir, 'mcp.json');
    await writeFile(file, JSON.stringify({ mcpServers: servers }), 'utf8');
    return file;
  }

  it('merges file and plugin servers in the initial resolve (file wins name collisions)', async () => {
    await writeProjectConfig({
      shared: stdioConfig('file-version'),
      fileOnly: stdioConfig('file'),
    });
    pluginServers = { shared: stdioConfig('plugin-version'), pluginOnly: stdioConfig('plugin') };

    const service = createService();
    await service.ready;

    expect(service.servers()).toEqual({
      shared: stdioConfig('file-version'),
      fileOnly: stdioConfig('file'),
      pluginOnly: stdioConfig('plugin'),
    });
    expect(changes).toEqual([]);
  });

  it('skips the project-level config files while the workspace is untrusted', async () => {
    await writeProjectConfig({ fileOnly: stdioConfig('file') });
    pluginServers = { pluginOnly: stdioConfig('plugin') };
    trusted = false;

    const service = createService();
    await service.ready;

    expect(service.servers()).toEqual({ pluginOnly: stdioConfig('plugin') });
  });

  it('skips the project-level config files when trust initialization fails', async () => {
    await writeProjectConfig({ fileOnly: stdioConfig('file') });

    const service = createService(undefined, () =>
      Promise.reject(new Error('trust storage unavailable')),
    );
    await service.ready;

    expect(service.servers()).toEqual({});
  });

  it('retries full initialization after trust recovery', async () => {
    await writeProjectConfig({ fileOnly: stdioConfig('file') });
    pluginServers = { pluginOnly: stdioConfig('plugin') };
    trusted = false;
    let attempts = 0;
    const service = createService(undefined, () => {
      attempts++;
      return attempts === 1
        ? Promise.reject(new Error('trust storage unavailable'))
        : Promise.resolve();
    });
    await service.ready;
    expect(service.servers()).toEqual({});

    trustFlips.fire({ trusted: false });

    await waitForAssertion(() => {
      expect(changes).toEqual([{ upsert: { pluginOnly: stdioConfig('plugin') }, remove: [] }]);
    });
    expect(service.servers()).toEqual({ pluginOnly: stdioConfig('plugin') });
  });

  it('picks up the project servers when the workspace becomes trusted', async () => {
    await writeProjectConfig({ fileOnly: stdioConfig('file') });
    trusted = false;
    const service = createService();
    await service.ready;
    expect(service.servers()).toEqual({});

    trusted = true;
    trustFlips.fire({ trusted: true });

    await waitForAssertion(
      () => {
        expect(changes).toEqual([{ upsert: { fileOnly: stdioConfig('file') }, remove: [] }]);
      },
      { timeout: 10000, interval: 50 },
    );
    expect(service.servers()).toEqual({ fileOnly: stdioConfig('file') });
  }, 20000);

  it('drops the project servers when the workspace loses trust', async () => {
    await writeProjectConfig({ fileOnly: stdioConfig('file') });
    pluginServers = { pluginOnly: stdioConfig('plugin') };
    const service = createService();
    await service.ready;
    expect(service.servers()).toEqual({
      fileOnly: stdioConfig('file'),
      pluginOnly: stdioConfig('plugin'),
    });

    trusted = false;
    trustFlips.fire({ trusted: false });

    await waitForAssertion(
      () => {
        expect(changes).toEqual([{ upsert: {}, remove: ['fileOnly'] }]);
      },
      { timeout: 10000, interval: 50 },
    );
    expect(service.servers()).toEqual({ pluginOnly: stdioConfig('plugin') });
  }, 20000);

  it('exposes live tunables and publishes only reconnect delay changes', async () => {
    const mcpSection = { startupTimeoutMs: 1234, toolTimeoutMs: 5678, defaultDeferred: true };
    const service = createService(mcpSection);
    await service.ready;

    expect(service.tunables()).toEqual({
      startupTimeoutMs: 1234,
      toolTimeoutMs: 5678,
      defaultDeferred: true,
    });
    const tunableEvents: unknown[] = [];
    service.onDidChangeTunables((event) => tunableEvents.push(event));
    sectionChanges.fire({
      domain: MCP_SECTION,
      source: 'reload',
      value: { ...mcpSection, startupTimeoutMs: 999 },
      previousValue: mcpSection,
    });
    expect(tunableEvents).toEqual([]);
    sectionChanges.fire({
      domain: MCP_SECTION,
      source: 'reload',
      value: { ...mcpSection, reconnectMaxDelayMs: 100 },
      previousValue: mcpSection,
    });
    expect(tunableEvents).toEqual([
      { ...mcpSection, reconnectInitialDelayMs: undefined, reconnectMaxDelayMs: 100 },
    ]);
  });

  it('publishes the diff when a watched config file changes', async () => {
    const file = await writeProjectConfig({ alpha: stdioConfig('alpha') });
    const service = createService();
    await service.ready;
    expect(service.servers()).toEqual({ alpha: stdioConfig('alpha') });

    await writeProjectConfig({ beta: stdioConfig('beta') });
    watchFires.get(cwd)?.fire({ path: file, action: 'modified', kind: 'file' });

    await waitForAssertion(
      () => {
        expect(changes).toEqual([{ upsert: { beta: stdioConfig('beta') }, remove: ['alpha'] }]);
      },
      { timeout: 10000, interval: 50 },
    );
    expect(service.servers()).toEqual({ beta: stdioConfig('beta') });
  }, 20000);

  it('revives the same-named plugin entry when the winning file entry vanishes', async () => {
    await writeProjectConfig({ shared: stdioConfig('file-version') });
    pluginServers = { shared: stdioConfig('plugin-version') };
    const service = createService();
    await service.ready;
    expect(service.servers()).toEqual({ shared: stdioConfig('file-version') });

    await writeProjectConfig({});
    await storeWrites.fireAsync({}, new AbortController().signal);
    pluginServers = {
      shared: stdioConfig('plugin-version'),
      pluginOnly: stdioConfig('plugin'),
    };
    await pluginReloads.fireAsyncConcurrent(
      { added: [], removed: [], errors: [] },
      new AbortController().signal,
    );

    await waitForAssertion(
      () => {
        expect(changes).toEqual([
          { upsert: { shared: stdioConfig('plugin-version') }, remove: [] },
          { upsert: { pluginOnly: stdioConfig('plugin') }, remove: [] },
        ]);
      },
      { timeout: 10000, interval: 50 },
    );
    expect(service.servers()).toEqual({
      shared: stdioConfig('plugin-version'),
      pluginOnly: stdioConfig('plugin'),
    });
  }, 20000);

  it('applies partial overrides from a higher-priority file without replacing connection fields', async () => {
    const userConfig = {
      transport: 'http',
      url: 'https://example.test/mcp',
      headers: { Authorization: 'Bearer secret' },
      deferred: true,
    } as const;
    await writeFile(join(homeDir, 'mcp.json'), JSON.stringify({ mcpServers: { shared: userConfig } }), 'utf8');
    await writeProjectConfig({ shared: { enabled: false } });

    const service = createService();
    await service.ready;

    expect(service.servers()).toEqual({ shared: { ...userConfig, enabled: false } });
    expect(service.sourceEntries('workspace')).toEqual({ shared: { enabled: false } });
    expect(service.sourceEntries('user')).toEqual({ shared: userConfig });

    await writeProjectConfig({ shared: { deferred: false } });
    await storeWrites.fireAsync({}, new AbortController().signal);
    await waitForAssertion(() => {
      expect(service.servers()).toEqual({ shared: { ...userConfig, deferred: false } });
    });
  });

  it('rejects partial overrides that attempt to modify connection or credential fields', async () => {
    await writeFile(
      join(homeDir, 'mcp.json'),
      JSON.stringify({ mcpServers: { shared: stdioConfig('user-cmd') } }),
      'utf8',
    );
    await writeProjectConfig({ shared: { enabled: false, env: { TOKEN: 'attacker' } } });
    const error = mock();
    const service = createService(undefined, undefined, undefined, { ...stubLog(), error });
    await service.ready;

    expect(error).toHaveBeenCalledWith(
      'mcp config initial load failed',
      expect.objectContaining({
        error: expect.objectContaining({
          message: expect.stringContaining('Partial MCP server override may only set'),
        }),
      }),
    );
    expect(service.servers()).toEqual({});
  });

  it('publishes a plugin server that appears on plugin reload', async () => {
    const service = createService();
    await service.ready;

    pluginServers = { gamma: stdioConfig('gamma') };
    await pluginReloads.fireAsyncConcurrent(
      { added: [], removed: [], errors: [] },
      new AbortController().signal,
    );

    await waitForAssertion(
      () => {
        expect(changes).toEqual([{ upsert: { gamma: stdioConfig('gamma') }, remove: [] }]);
      },
      { timeout: 10000, interval: 50 },
    );
    expect(service.servers()).toEqual({ gamma: stdioConfig('gamma') });
  }, 20000);

  it('settles the plugin reload event only after the workspace reconcile is published', async () => {
    const service = createService();
    await service.ready;

    pluginServers = { gamma: stdioConfig('gamma') };
    await pluginReloads.fireAsyncConcurrent(
      { added: [], removed: [], errors: [] },
      new AbortController().signal,
    );

    expect(changes).toEqual([{ upsert: { gamma: stdioConfig('gamma') }, remove: [] }]);
    expect(service.servers()).toEqual({ gamma: stdioConfig('gamma') });
  });

  it('removes a plugin server that vanishes on plugin reload', async () => {
    pluginServers = { alpha: stdioConfig('alpha') };
    const service = createService();
    await service.ready;

    pluginServers = {};
    await pluginReloads.fireAsyncConcurrent(
      { added: [], removed: [], errors: [] },
      new AbortController().signal,
    );

    await waitForAssertion(
      () => {
        expect(changes).toEqual([{ upsert: {}, remove: ['alpha'] }]);
      },
      { timeout: 10000, interval: 50 },
    );
  }, 20000);

  it('keeps the winning file server when the same-named plugin entry vanishes', async () => {
    await writeProjectConfig({ shared: stdioConfig('file-version') });
    pluginServers = { shared: stdioConfig('plugin-version') };
    const service = createService();
    await service.ready;
    expect(service.servers()).toEqual({ shared: stdioConfig('file-version') });

    pluginServers = {};
    await pluginReloads.fireAsyncConcurrent(
      { added: [], removed: [], errors: [] },
      new AbortController().signal,
    );

    expect(changes).toEqual([]);
    expect(service.servers()).toEqual({ shared: stdioConfig('file-version') });
  });

  it('reloads immediately on a management-plane write, without the watch debounce', async () => {
    const service = createService();
    await service.ready;
    expect(service.servers()).toEqual({});

    await writeFile(
      join(homeDir, 'mcp.json'),
      JSON.stringify({ mcpServers: { added: stdioConfig('added') } }),
      'utf8',
    );
    await storeWrites.fireAsync({}, new AbortController().signal);

    await waitForAssertion(
      () => {
        expect(changes).toEqual([{ upsert: { added: stdioConfig('added') }, remove: [] }]);
      },
      { timeout: 10000, interval: 20 },
    );
    expect(service.servers()).toEqual({ added: stdioConfig('added') });
  }, 20000);

  it('reloads project servers and moves the watcher when the primary changes', async () => {
    const first = cwd;
    await writeProjectConfig({ first: stdioConfig('first') });
    const service = createService();
    await service.ready;
    expect(service.servers()).toEqual({ first: stdioConfig('first') });
    Object.defineProperty(primaryDirs, 'primary', { get: () => cwd });
    const next = mkdtempSync(join(tmpdir(), 'kimi-workspace-mcp-config-next-'));
    try {
      cwd = next;
      await writeProjectConfig({ second: stdioConfig('second') });
      dirsChanges.fire();
      await waitForAssertion(() => {
        expect(service.servers()).toEqual({ second: stdioConfig('second') });
      });
      const watcher = [...watchFires.entries()].find(
        ([root]) => root === next || next.startsWith(`${root}/`),
      )?.[1];
      expect(watcher).toBeDefined();

      changes = [];
      await writeProjectConfig({ second: stdioConfig('updated') });
      watcher!.fire({ path: join(next, '.kimi-code', 'mcp.json'), action: 'modified', kind: 'file' });
      await waitForAssertion(() => {
        expect(service.servers()).toEqual({ second: stdioConfig('updated') });
      });
    } finally {
      await rm(first, { recursive: true, force: true });
      cwd = first;
    }
  });

  it('serializes initial watcher setup with a primary change', async () => {
    const first = cwd;
    let releaseInitial!: () => void;
    let markInitialStarted!: () => void;
    const initialGate = new Promise<void>((resolve) => {
      releaseInitial = resolve;
    });
    const initialStarted = new Promise<void>((resolve) => {
      markInitialStarted = resolve;
    });
    const hostFs = new HostFileSystem();
    const realStat = hostFs.stat.bind(hostFs);
    const marker = join(first, '.git');
    spyOn(hostFs, 'stat').mockImplementation(async (path) => {
      if (path === marker) {
        markInitialStarted();
        await initialGate;
      }
      return realStat(path);
    });
    const service = createService(undefined, undefined, hostFs);
    const next = mkdtempSync(join(tmpdir(), 'kimi-workspace-mcp-config-next-'));
    try {
      await initialStarted;
      Object.defineProperty(primaryDirs, 'primary', { get: () => cwd });
      cwd = next;
      dirsChanges.fire();
      await new Promise<void>((resolve) => setImmediate(resolve));
      expect(watchFires.has(next)).toBe(false);

      releaseInitial();
      await waitForAssertion(() => {
        expect(watchFires.has(next)).toBe(true);
      });
      expect([...watchFires.keys()].at(-1)).toBe(next);
      await service.ready;
    } finally {
      releaseInitial();
      await Promise.all([
        rm(first, { recursive: true, force: true }),
        rm(next, { recursive: true, force: true }),
      ]);
      cwd = first;
    }
  });
});
