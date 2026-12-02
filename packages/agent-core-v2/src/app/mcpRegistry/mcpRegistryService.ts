import { LifecycleScope } from '#/app/scopes';
import { ScopeActivation, registerScopedService } from '#/_base/di/scope';
import { canonicalProjectRoot } from '#/_base/utils/paths';

import { ErrorCodes, Error2 } from '#/errors';
import { IBootstrapService } from '#/app/bootstrap/bootstrap';
import {
  IManagedPolicyService,
  isMcpServerAllowedByPolicy,
  MANAGED_MCP_SOURCE_ID,
} from '#/app/managedPolicy/managedPolicy';
import { loadMcpServersDetailed, mergeMcpServerEntries } from '#/app/mcpConfig/configLoader';
import { IMcpConfigStore } from '#/app/mcpConfig/configStore';
import { IPluginService } from '#/app/plugin/plugin';
import { IProjectService } from '#/app/project/project';
import type { McpServerConfig } from '#/mcpCore/config-schema';
import type { McpServerConfigEntry } from '#/mcpCore/config-override';
import { IHostFileSystem } from '#/os/interface/hostFileSystem';
import { IProjectTrustStore } from '#/project/projectTrust/projectTrustStore';

import {
  IMcpRegistryService,
  type McpRegistryEntry,
  type McpRegistryQuery,
} from './mcpRegistry';

export class McpRegistryService implements IMcpRegistryService {
  declare readonly _serviceBrand: undefined;

  constructor(
    @IMcpConfigStore private readonly store: IMcpConfigStore,
    @IPluginService private readonly plugins: IPluginService,
    @IHostFileSystem private readonly fs: IHostFileSystem,
    @IBootstrapService private readonly bootstrap: IBootstrapService,
    @IProjectTrustStore private readonly trust: IProjectTrustStore,
    @IProjectService private readonly projects: IProjectService,
    @IManagedPolicyService private readonly managedPolicy?: IManagedPolicyService,
  ) {}

  async list(query: McpRegistryQuery = {}): Promise<readonly McpRegistryEntry[]> {
    const out: McpRegistryEntry[] = [];
    const policy = this.managedPolicy?.policy.mcp ?? {};
    const managedPath = this.managedPolicy?.mcpPath;
    const dir = query.cwd === undefined ? undefined : await this.trustedProjectDir(canonicalProjectRoot(query.cwd));

    if (dir === undefined) {
      const userServers: Record<string, McpServerConfig> = {};
      if (policy.allowManagedOnly !== true) {
        for (const server of await this.store.list()) {
          if (!isMcpServerAllowedByPolicy(policy, server.name, false)) continue;
          const { name, ...config } = server;
          userServers[name] = config;
        }
      }
      const origins: Record<string, string> = {};
      for (const name of Object.keys(userServers)) origins[name] = this.store.path;
      const layers: Record<string, McpServerConfigEntry>[] = [userServers];
      if (managedPath !== undefined) {
        const managedServers = Object.fromEntries(
          Object.entries(this.managedPolicy?.mcpServers ?? {}).filter(([name]) =>
            isMcpServerAllowedByPolicy(policy, name, true),
          ),
        );
        for (const name of Object.keys(managedServers)) origins[name] = managedPath;
        layers.push(managedServers);
      }
      for (const [name, config] of Object.entries(mergeMcpServerEntries(layers))) {
        const origin = origins[name] ?? this.store.path;
        out.push({
          name,
          config,
          source: 'global',
          origin,
          mutable: origin === this.store.path,
          definitionLayer: origin === this.store.path ? 'user' : MANAGED_MCP_SOURCE_ID,
        });
      }
    } else {
      const detailed = await loadMcpServersDetailed({
        fs: this.fs,
        cwd: dir,
        homeDir: this.bootstrap.homeDir,
        managed:
          managedPath === undefined
            ? undefined
            : { path: managedPath, servers: this.managedPolicy?.mcpServers ?? {} },
        policy,
      });
      for (const [name, config] of Object.entries(detailed.servers)) {
        const origin = detailed.origins[name] ?? this.store.path;
        out.push({
          name,
          config,
          source: 'global',
          origin,
          mutable: origin === this.store.path,
          definitionLayer: detailed.definitionSources[name] ?? 'user',
        });
      }
    }

    for (const entry of await this.plugins.mcpServerEntries()) {
      if (!isMcpServerAllowedByPolicy(policy, entry.name, entry.managed === true)) continue;
      out.push({
        name: entry.name,
        config: entry.config,
        source: 'plugin',
        origin: entry.pluginId,
        mutable: false,
        definitionLayer: 'plugin',
        plugin: { id: entry.pluginId, name: entry.serverName },
      });
    }

    return out;
  }

  async get(name: string, query: McpRegistryQuery = {}): Promise<McpRegistryEntry> {
    const entry = (await this.list(query)).find((candidate) => candidate.name === name);
    if (entry !== undefined) return entry;
    throw new Error2(ErrorCodes.MCP_SERVER_NOT_FOUND, `MCP server "${name}" was not found`);
  }

  async resolveRuntimeTarget(
    name: string,
    query: McpRegistryQuery = {},
  ): Promise<McpRegistryEntry | undefined> {
    const matches = (await this.list(query)).filter((entry) => entry.name === name);
    const file = matches.find((entry) => entry.source === 'global');
    if (file !== undefined) return file;
    return matches.find((entry) => entry.source === 'plugin' && entry.config.enabled !== false);
  }

  private async trustedProjectDir(cwd: string): Promise<string | undefined> {
    const own = this.trust.forRoot(cwd);
    await own.refresh();
    if (own.isPersistedTrusted()) return cwd;
    const { root } = await this.projects.peekImplicit(cwd);
    if (!(await this.trust.forRoot(root).refresh())) return undefined;
    return (await this.projects.projectDirAt({ root }, cwd)) ?? root;
  }
}

registerScopedService(
  LifecycleScope.App,
  IMcpRegistryService,
  McpRegistryService,
  ScopeActivation.OnDemand,
  'mcpRegistry',
);
