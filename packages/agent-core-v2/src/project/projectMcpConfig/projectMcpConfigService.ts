import { dirname } from 'pathe';

import { Disposable, type IDisposable } from '#/_base/di/lifecycle';
import { AsyncEmitter, Emitter } from '#/_base/event';
import { ILogService } from '#/_base/log/log';
import { subtreeWatchFilter } from '#/_base/utils/paths';
import { TimeoutTimer } from '#/_base/utils/timer';
import { IBootstrapService } from '#/app/bootstrap/bootstrap';
import { IConfigService } from '#/app/config/config';
import { loadMcpServers, resolveMcpJsonPaths } from '#/app/mcpConfig/configLoader';
import { MCP_SECTION, type McpSection } from '#/app/mcpConfig/configSection';
import { IMcpConfigStore } from '#/app/mcpConfig/configStore';
import { IPluginService } from '#/app/plugin/plugin';
import type { McpServerConfig } from '#/mcpCore/config-schema';
import { IHostFileSystem } from '#/os/interface/hostFileSystem';
import { IProjectDirs } from '#/project/projectDirs/projectDirs';
import { IProjectTrust } from '#/project/projectTrust/projectTrust';
import { watch, watchCandidates } from '#human/utils/watch';

import {
  IProjectMcpConfigService,
  type McpServersChangeEvent,
  type McpTunables,
} from './projectMcpConfig';

const WATCH_DEBOUNCE_MS = 200;

export class WorkspaceMcpConfigService extends Disposable implements IProjectMcpConfigService {
  declare readonly _serviceBrand: undefined;

  readonly ready: Promise<void>;
  private mutationTail: Promise<void> = Promise.resolve();
  private fileServers = new Map<string, McpServerConfig>();
  private pluginServers = new Map<string, McpServerConfig>();
  private current: Readonly<Record<string, McpServerConfig>> = {};
  private initializationComplete = false;
  private readonly watchDebounce = this._register(new TimeoutTimer());
  private readonly changeEmitter = this._register(new AsyncEmitter<McpServersChangeEvent>());
  private readonly tunablesEmitter = this._register(new Emitter<McpTunables>());
  readonly onDidChange = this.changeEmitter.event;
  readonly onDidChangeTunables = this.tunablesEmitter.event;
  private projectWatcher?: IDisposable;
  private watchedPrimary?: string;
  private primaryReloadTail: Promise<void> = Promise.resolve();

  constructor(
    @IProjectDirs private readonly dirs: IProjectDirs,
    @IBootstrapService private readonly bootstrap: IBootstrapService,
    @IPluginService private readonly plugins: IPluginService,
    @ILogService private readonly log: ILogService,
    @IConfigService private readonly config: IConfigService,
    @IHostFileSystem private readonly fs: IHostFileSystem,
    @IProjectTrust private readonly trust: IProjectTrust,
    @IMcpConfigStore mcpConfigStore: IMcpConfigStore,
  ) {
    super();
    this.ready = this.initialize().catch((error: unknown) => {
      this.log.error('mcp config initial load failed', { error });
    });
    this._register(
      this.plugins.onDidReload((event) => {
        event.waitUntil(
          this.reloadPluginServers().catch((error) => {
            this.log.warn(`mcp plugin reload failed: ${String(error)}`);
          }),
        );
      }),
    );
    this._register(
      this.trust.onDidChange(() => {
        void this.reloadAfterTrustChange().catch((error) => {
          this.log.warn(`mcp trust reload failed: ${String(error)}`);
        });
      }),
    );
    this._register(
      mcpConfigStore.onDidWrite((event) => {
        event.waitUntil(
          this.reloadFileServers().catch((error) => {
            this.log.warn(`mcp config reload after management write failed: ${String(error)}`);
          }),
        );
      }),
    );
    this._register(
      this.config.onDidSectionChange((event) => {
        if (event.domain !== MCP_SECTION) return;
        const value = toMcpTunables(event.value as McpSection | undefined);
        const previous = toMcpTunables(event.previousValue as McpSection | undefined);
        if (
          value.reconnectInitialDelayMs === previous.reconnectInitialDelayMs &&
          value.reconnectMaxDelayMs === previous.reconnectMaxDelayMs
        ) {
          return;
        }
        this.tunablesEmitter.fire(value);
      }),
    );
    this._register({ dispose: () => this.projectWatcher?.dispose() });
    this.primaryReloadTail = this.watchConfigFiles();
    this._register(
      this.dirs.onDidChange(() => {
        this.primaryReloadTail = this.primaryReloadTail.then(
          () => this.refreshPrimary(),
          () => this.refreshPrimary(),
        );
        void this.primaryReloadTail.catch((error) => {
          this.log.warn(`mcp primary reload failed: ${String(error)}`);
        });
      }),
    );
  }

  servers(): Readonly<Record<string, McpServerConfig>> {
    return this.current;
  }

  tunables(): McpTunables {
    return toMcpTunables(this.config.get<McpSection | undefined>(MCP_SECTION));
  }

  private mutate(work: () => Promise<void>): Promise<void> {
    const tail = this.mutationTail.catch(() => undefined).then(work);
    this.mutationTail = tail;
    return tail;
  }

  private async initialize(publish = false): Promise<void> {
    await this.config.ready;
    const trusted = await this.trust.get();
    const [fileServers, pluginServers] = await Promise.all([
      loadMcpServers({
        fs: this.fs,
        cwd: this.dirs.primary,
        homeDir: this.bootstrap.homeDir,
        includeProject: trusted,
      }),
      this.plugins.enabledMcpServers(),
    ]);
    this.fileServers = new Map(Object.entries(fileServers));
    this.pluginServers = new Map(Object.entries(pluginServers));
    this.initializationComplete = true;
    if (publish) {
      await this.publishIfChanged();
    } else {
      this.current = this.merged();
    }
  }

  private async reloadAfterTrustChange(): Promise<void> {
    await this.ready;
    await this.mutate(async () => {
      if (!this.initializationComplete) {
        await this.initialize(true);
      } else {
        const fresh = await loadMcpServers({
          fs: this.fs,
          cwd: this.dirs.primary,
          homeDir: this.bootstrap.homeDir,
          includeProject: this.trust.isTrusted(),
        });
        this.fileServers = new Map(Object.entries(fresh));
      }
      await this.publishIfChanged();
    });
  }

  private merged(): Record<string, McpServerConfig> {
    return { ...Object.fromEntries(this.pluginServers), ...Object.fromEntries(this.fileServers) };
  }

  private async refreshPrimary(): Promise<void> {
    await this.dirs.ready;
    if (this.watchedPrimary === this.dirs.primary) return;
    await Promise.all([this.reloadFileServers(), this.refreshProjectConfigWatcher()]);
  }

  private async watchConfigFiles(): Promise<void> {
    const paths = await resolveMcpJsonPaths({
      fs: this.fs,
      cwd: this.dirs.primary,
      homeDir: this.bootstrap.homeDir,
    });
    this.watchPaths([paths.user]);
    await this.refreshProjectConfigWatcher();
  }

  private async refreshProjectConfigWatcher(): Promise<void> {
    const primary = this.dirs.primary;
    if (this.watchedPrimary === primary) return;
    const paths = await resolveMcpJsonPaths({
      fs: this.fs,
      cwd: primary,
      homeDir: this.bootstrap.homeDir,
    });
    const projectRoot = dirname(paths.projectRoot);
    const handle = watchCandidates(projectRoot, [paths.projectRoot, paths.project], {
      ignored: subtreeWatchFilter(projectRoot, [paths.projectRoot, paths.project]),
    });
    const subscription = handle.onDidChange(() => {
      this.scheduleFileReload();
    });
    this.projectWatcher?.dispose();
    this.projectWatcher = {
      dispose: () => {
        subscription.dispose();
        handle.dispose();
      },
    };
    this.watchedPrimary = primary;
  }

  private watchPaths(paths: readonly string[]): void {
    for (const path of paths) {
      const handle = watch(path);
      this._register(handle);
      this._register(
        handle.onDidChange(() => {
          this.scheduleFileReload();
        }),
      );
    }
  }

  private scheduleFileReload(): void {
    this.watchDebounce.cancelAndSet(() => {
      void this.reloadFileServers().catch((error) => {
        this.log.warn(`mcp config reload failed: ${String(error)}`);
      });
    }, WATCH_DEBOUNCE_MS);
  }

  private async reloadFileServers(): Promise<void> {
    await this.ready;
    await this.mutate(async () => {
      const fresh = await loadMcpServers({
        fs: this.fs,
        cwd: this.dirs.primary,
        homeDir: this.bootstrap.homeDir,
        includeProject: this.trust.isTrusted(),
      });
      this.fileServers = new Map(Object.entries(fresh));
      await this.publishIfChanged();
    });
  }

  private async reloadPluginServers(): Promise<void> {
    await this.ready;
    await this.mutate(async () => {
      const fresh = await this.plugins.enabledMcpServers();
      this.pluginServers = new Map(Object.entries(fresh));
      await this.publishIfChanged();
    });
  }

  private async publishIfChanged(): Promise<void> {
    const next = this.merged();
    const upsert: Record<string, McpServerConfig> = Object.create(null);
    const remove: string[] = [];
    for (const [name, config] of Object.entries(next)) {
      const previous = this.current[name];
      if (previous === undefined || fingerprintConfig(previous) !== fingerprintConfig(config)) {
        upsert[name] = config;
      }
    }
    for (const name of Object.keys(this.current)) {
      if (!Object.hasOwn(next, name)) remove.push(name);
    }
    this.current = next;
    if (Object.keys(upsert).length === 0 && remove.length === 0) return;
    await this.changeEmitter.fireAsync({ upsert, remove }, NO_ABORT);
  }
}

const NO_ABORT = new AbortController().signal;

function fingerprintConfig(config: McpServerConfig): string {
  return JSON.stringify(sortKeysDeep(config));
}

function sortKeysDeep(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(sortKeysDeep);
  if (value !== null && typeof value === 'object') {
    return Object.fromEntries(
      Object.entries(value)
        .toSorted(([a], [b]) => a.localeCompare(b))
        .map(([key, nested]) => [key, sortKeysDeep(nested)]),
    );
  }
  return value;
}

function toMcpTunables(section: McpSection | undefined): McpTunables {
  return {
    startupTimeoutMs: section?.startupTimeoutMs,
    startupWaitMs: section?.startupWaitMs,
    toolTimeoutMs: section?.toolTimeoutMs,
    defaultDeferred: section?.defaultDeferred,
    autoDeferToolThreshold: section?.autoDeferToolThreshold,
    compactToolSchemas: section?.compactToolSchemas,
    reconnectInitialDelayMs: section?.reconnectInitialDelayMs,
    reconnectMaxDelayMs: section?.reconnectMaxDelayMs,
  };
}
