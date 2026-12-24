import { dirname, join } from 'pathe';
import { parseTree, type ParseError } from 'jsonc-parser';

import { createDecorator, type ServiceIdentifier } from '#/_base/di/instantiation';
import { Disposable } from '#/_base/di/lifecycle';
import { IBootstrapService } from '#/app/bootstrap/bootstrap';
import {
  blockedErrorMessage,
  IManagedPolicyService,
  isMcpServerAllowedByPolicy,
} from '#/app/managedPolicy/managedPolicy';
import { IMcpManagementService } from '#/features/mcp/app/mcpManagement/mcpManagement';
import { IPluginService } from '#/features/plugin/app/plugin';
import { IProjectService } from '#/app/project/project';
import { ErrorCodes, Error2 } from '#/errors';
import {
  isMcpServerConfig,
  McpServerConfigEntrySchema,
  type McpServerConfigEntry,
} from '#/mcpCore/config-override';
import { McpServerConfigSchema, type McpServerConfig } from '#/mcpCore/config-schema';
import { IHostFileSystem } from '#/os/interface/hostFileSystem';
import { HostFsError, OsFsErrors } from '#/os/interface/hostFsErrors';
import { IProjectTrustStore } from '#/project/projectTrust/projectTrustStore';

import { readMcpJson, resolveMcpJsonPaths } from './configLoader';
import { IMcpConfigStore } from './configStore';
import { McpJsonFile, type McpJsonFileIo, type McpJsonSnapshot } from './mcpJsonFile';

export type McpEntrySource = 'custom' | 'plugin' | 'managed';
export type McpEntryScope = 'global' | 'project';

export interface McpConfigProject {
  readonly id: string;
  readonly root: string;
  readonly additionalDirs: readonly string[];
}

export type McpEditTarget =
  | { readonly scope: 'global' }
  | { readonly scope: 'project'; readonly project: McpConfigProject };

export interface McpOverride {
  readonly source: 'managed';
}

export interface McpEntry {
  readonly name: string;
  readonly source: McpEntrySource;
  readonly scope: McpEntryScope;
  readonly configPath?: string;
  readonly projectId?: string;
  readonly projectDir?: string;
  readonly plugin?: { readonly id: string; readonly name: string };
  readonly description?: string;
  readonly transport: McpServerTransport;
  readonly summary: string;
  readonly enabled: boolean;
  readonly editable: boolean;
  readonly managed: boolean;
  readonly overriddenBy?: McpOverride;
}

export type McpEntryConfig = Readonly<Record<string, unknown>>;

export type McpServerTransport = McpServerConfig['transport'];

export interface McpParsedServer {
  readonly name: string;
  readonly transport: McpServerTransport;
  readonly entry: McpEntryConfig;
}

export type McpParseErrorCode =
  | 'invalid-json'
  | 'empty'
  | 'missing-name'
  | 'missing-field'
  | 'unknown-type'
  | 'unsupported-type'
  | 'invalid-value';

export interface McpParseError {
  readonly server?: string;
  readonly code: McpParseErrorCode;
  readonly field?: string;
  readonly message: string;
}

export interface McpParseResult {
  readonly servers: readonly McpParsedServer[];
  readonly errors: readonly McpParseError[];
  readonly duplicates?: readonly string[];
}

export interface McpEntryTestResult {
  readonly status: 'connected' | 'needs-auth' | 'failed';
  readonly message: string;
  readonly toolCount?: number;
}

export interface McpEntryContent {
  readonly name: string;
  readonly scope: 'global' | 'project';
  readonly configPath: string;
  readonly entry: McpEntryConfig;
}

export interface McpServerConflict {
  readonly name: string;
  readonly source: McpEntrySource;
  readonly scope: McpEntryScope;
  readonly configPath?: string;
  readonly projectId?: string;
}

export interface McpListQuery {
  readonly sources?: readonly McpEntrySource[];
  readonly scopes?: readonly McpEntryScope[];
  readonly projectId?: string;
}

export interface IMcpConfigEditor {
  readonly _serviceBrand: undefined;
  list(query?: McpListQuery): Promise<readonly McpEntry[]>;
  read(target: McpEditTarget, name: string): Promise<McpEntryContent>;
  parse(text: string): McpParseResult;
  test(
    input: { readonly name: string; readonly entry: McpEntryConfig; readonly cwd?: string },
    options?: { readonly signal?: AbortSignal },
  ): Promise<McpEntryTestResult>;
  save(
    target: McpEditTarget,
    mode: 'create' | 'update',
    servers: readonly { readonly name: string; readonly entry: McpEntryConfig }[],
    options?: { readonly overwrite?: boolean },
  ): Promise<readonly McpEntry[]>;
  setEnabled(target: McpEditTarget, name: string, enabled: boolean): Promise<McpEntry>;
  remove(target: McpEditTarget, name: string): Promise<void>;
}

export const IMcpConfigEditor: ServiceIdentifier<IMcpConfigEditor> =
  createDecorator<IMcpConfigEditor>('mcpConfigEditor');

const SECRET_QUERY_KEY = /token|key|secret|password|passwd|auth|sig|credential/i;
const REDACTED = '***';

export class McpConfigEditor extends Disposable implements IMcpConfigEditor {
  declare readonly _serviceBrand: undefined;

  private readonly files = new Map<string, McpJsonFile>();

  constructor(
    @IMcpConfigStore private readonly store: IMcpConfigStore,
    @IMcpManagementService private readonly management: IMcpManagementService,
    @IPluginService private readonly plugins: IPluginService,
    @IProjectService private readonly projects: IProjectService,
    @IProjectTrustStore private readonly trust: IProjectTrustStore,
    @IHostFileSystem private readonly fs: IHostFileSystem,
    @IBootstrapService private readonly bootstrap: IBootstrapService,
    @IManagedPolicyService private readonly managedPolicy?: IManagedPolicyService,
  ) {
    super();
  }

  async list(query: McpListQuery = {}): Promise<readonly McpEntry[]> {
    const projects =
      includes(query.sources, 'custom') && includes(query.scopes, 'project')
        ? await this.projectsFor(query.projectId)
        : [];
    return (await this.collect(projects)).filter(
      (entry) => includes(query.sources, entry.source) && includes(query.scopes, entry.scope),
    );
  }

  private async projectsFor(projectId: string | undefined): Promise<readonly McpConfigProject[]> {
    if (projectId === undefined) return this.registeredProjects();
    const project = await this.projects.get(projectId);
    if (project === undefined) {
      throw new Error2(ErrorCodes.WORKSPACE_NOT_FOUND, `project ${projectId} does not exist`);
    }
    return [{ id: project.id, root: project.root, additionalDirs: project.additionalDirs }];
  }

  private async registeredProjects(): Promise<readonly McpConfigProject[]> {
    return (await this.projects.list()).map((project) => ({
      id: project.id,
      root: project.root,
      additionalDirs: project.additionalDirs,
    }));
  }

  private async collect(projects: readonly McpConfigProject[]): Promise<readonly McpEntry[]> {
    const policy = this.managedPolicy?.policy.mcp ?? {};
    const entries: McpEntry[] = [];
    const managedEntries = Object.entries(this.managedPolicy?.mcpServers ?? {}).filter(
      (pair): pair is [string, McpServerConfig] =>
        isMcpServerConfig(pair[1]) && isMcpServerAllowedByPolicy(policy, pair[0], true),
    );
    const managedNames = new Set(managedEntries.map(([name]) => name));
    const overrideOf = (name: string): { readonly overriddenBy?: McpOverride } =>
      managedNames.has(name) ? { overriddenBy: { source: 'managed' } } : {};

    for (const server of await this.store.list()) {
      if (!isMcpServerAllowedByPolicy(policy, server.name, false)) continue;
      const { name, ...config } = server;
      entries.push(
        toEntry(name, config, {
          source: 'custom',
          scope: 'global',
          configPath: this.store.path,
          editable: true,
          managed: false,
          ...overrideOf(name),
        }),
      );
    }

    for (const project of projects) {
      if (!(await this.isTrusted(project))) continue;
      const layers = await this.readProjectLayers(project);
      const merged = mergeProjectLayers(layers);
      for (const [name, { config, definedIn }] of merged) {
        if (!isMcpServerAllowedByPolicy(policy, name, false)) continue;
        entries.push(
          toEntry(name, config, {
            source: 'custom',
            scope: 'project',
            configPath: definedIn,
            projectId: project.id,
            projectDir: project.root,
            editable: true,
            managed: false,
            ...overrideOf(name),
          }),
        );
      }
    }

    const pluginNames = new Map(
      (await this.plugins.listPlugins()).map((plugin) => [plugin.id, plugin.displayName]),
    );
    for (const server of await this.plugins.mcpServerEntries()) {
      if (!isMcpServerAllowedByPolicy(policy, server.name, server.managed === true)) continue;
      entries.push(
        toEntry(server.name, server.config, {
          source: 'plugin',
          scope: 'global',
          plugin: { id: server.pluginId, name: pluginNames.get(server.pluginId) ?? server.pluginId },
          ...(server.description === undefined ? {} : { description: server.description }),
          editable: false,
          managed: server.managed === true,
        }),
      );
    }

    for (const [name, entry] of managedEntries) {
      entries.push(
        toEntry(name, entry, { source: 'managed', scope: 'global', editable: false, managed: true }),
      );
    }

    return entries;
  }

  async read(target: McpEditTarget, name: string): Promise<McpEntryContent> {
    if (target.scope === 'global') {
      const document = await this.store.file.read();
      const entry = document.rawServers[name];
      if (!isRecord(entry)) throw await this.missingServer(name);
      return { name, scope: 'global', configPath: this.store.path, entry };
    }
    await this.assertTrusted(target.project);
    const file = await this.definingFile(target.project, name);
    const entry = (await file.read()).rawServers[name];
    if (!isRecord(entry)) throw await this.missingServer(name);
    return { name, scope: 'project', configPath: file.path, entry };
  }

  parse(text: string): McpParseResult {
    const trimmed = text.trim();
    if (trimmed.length === 0) {
      return { servers: [], errors: [{ code: 'empty', message: 'No MCP server configuration was provided' }] };
    }
    const data = parseJsonLoosely(trimmed);
    if (!data.ok) {
      return { servers: [], errors: [{ code: 'invalid-json', message: data.message }] };
    }
    if (!isRecord(data.value)) {
      return {
        servers: [],
        errors: [{ code: 'invalid-json', message: 'Expected a JSON object of MCP servers' }],
      };
    }
    const candidates = serverCandidates(data.value);
    if (candidates === undefined) {
      return {
        servers: [],
        errors: [{ code: 'missing-name', message: 'The MCP server entry has no name' }],
      };
    }
    if (candidates.length === 0) {
      return { servers: [], errors: [{ code: 'empty', message: 'No MCP servers were found' }] };
    }
    const servers: McpParsedServer[] = [];
    const errors: McpParseError[] = [];
    for (const [name, entry] of candidates) {
      const result = validateServer(name, entry);
      if ('error' in result) errors.push(result.error);
      else servers.push(result.server);
    }
    const duplicates = duplicateMcpNames(trimmed);
    return { servers, errors, ...(duplicates.length > 0 ? { duplicates } : {}) };
  }

  async test(
    input: { readonly name: string; readonly entry: McpEntryConfig; readonly cwd?: string },
    options: { readonly signal?: AbortSignal } = {},
  ): Promise<McpEntryTestResult> {
    const config = requireValidServer(input.name, input.entry);
    const result = await this.management.probeServer(
      { name: input.name.trim(), ...config },
      { ...(input.cwd === undefined ? {} : { cwd: input.cwd }), ...(options.signal === undefined ? {} : { signal: options.signal }) },
    );
    const secrets = secretValues(config);
    if (result.status === 'connected') {
      const toolCount = result.toolCount ?? 0;
      return {
        status: 'connected',
        message: `Connected to MCP server "${input.name}" with ${toolCount} tool${toolCount === 1 ? '' : 's'}`,
        toolCount,
      };
    }
    if (result.status === 'needs-auth') {
      return {
        status: 'needs-auth',
        message: redactMessage(
          result.error ?? `MCP server "${input.name}" requires authorization`,
          secrets,
        ),
      };
    }
    return {
      status: 'failed',
      message: redactMessage(result.error ?? `MCP server "${input.name}" failed to connect`, secrets),
    };
  }

  async save(
    target: McpEditTarget,
    mode: 'create' | 'update',
    servers: readonly { readonly name: string; readonly entry: McpEntryConfig }[],
    options?: { readonly overwrite?: boolean },
  ): Promise<readonly McpEntry[]> {
    if (servers.length === 0) {
      throw new Error2(ErrorCodes.REQUEST_INVALID, 'At least one MCP server is required');
    }
    if (mode === 'update' && servers.length !== 1) {
      throw new Error2(ErrorCodes.REQUEST_INVALID, 'Update one MCP server at a time');
    }
    const validated = servers.map((server) => {
      requireValidServer(server.name, server.entry);
      return { name: server.name.trim(), entry: server.entry };
    });
    const names = validated.map((server) => server.name);
    const repeated = names.find((name, index) => names.indexOf(name) !== index);
    if (repeated !== undefined) {
      throw new Error2(ErrorCodes.REQUEST_INVALID, `MCP server "${repeated}" is listed more than once`);
    }
    this.assertAllowedByPolicy(names);
    if (target.scope === 'project') await this.assertTrusted(target.project);

    if (mode === 'create') {
      const overwrite = options?.overwrite === true;
      const conflicts = await this.targetConflicts(target, names);
      if (conflicts.length > 0 && !overwrite) {
        throw new Error2(
          ErrorCodes.MCP_SERVER_CONFLICT,
          `MCP server ${conflicts.map((conflict) => `"${conflict.name}"`).join(', ')} already exists`,
          { details: { conflicts } },
        );
      }
      if (target.scope === 'global') {
        await this.writeCreated(this.store.file, 'global', undefined, validated, overwrite);
      } else {
        await this.writeProjectCreated(target.project, validated, overwrite);
      }
    } else {
      const [server] = validated as [{ name: string; entry: McpEntryConfig }];
      const file =
        target.scope === 'global' ? this.store.file : await this.definingFile(target.project, server.name);
      await file.mutate(async () => {
        const document = await file.read();
        if (!isRecord(document.rawServers[server.name])) throw await this.missingServer(server.name);
        await file.write(document, { ...document.rawServers, [server.name]: server.entry });
      });
    }

    const saved = await this.collect(target.scope === 'project' ? [target.project] : []);
    return names.map((name) => findEntry(saved, target, name));
  }

  async setEnabled(target: McpEditTarget, name: string, enabled: boolean): Promise<McpEntry> {
    this.assertAllowedByPolicy([name]);
    if (target.scope === 'global') {
      await this.toggleIn(this.store.file, name, enabled);
      return findEntry(await this.collect([]), target, name);
    }
    await this.assertTrusted(target.project);
    const local = this.localFile(target.project);
    const defining = await this.definingFile(target.project, name);
    await this.toggleIn(defining, name, enabled);
    if (enabled && defining !== local) await this.clearLocalDisable(local, name);
    return findEntry(await this.collect([target.project]), target, name);
  }

  async remove(target: McpEditTarget, name: string): Promise<void> {
    this.assertAllowedByPolicy([name]);
    if (target.scope === 'global') {
      await this.removeFrom(this.store.file, name);
      return;
    }
    await this.assertTrusted(target.project);
    const local = this.localFile(target.project);
    const defining = await this.definingFile(target.project, name);
    await this.removeFrom(defining, name);
    if (defining !== local) await this.clearLocalDisable(local, name);
  }

  private async removeFrom(file: McpJsonFile, name: string): Promise<void> {
    await file.mutate(async () => {
      const document = await file.read();
      if (!isRecord(document.rawServers[name])) throw await this.missingServer(name);
      const nextServers = Object.fromEntries(Object.entries(document.rawServers).filter(([key]) => key !== name));
      await file.write(document, nextServers);
    });
  }

  private async toggleIn(file: McpJsonFile, name: string, enabled: boolean): Promise<void> {
    await file.mutate(async () => {
      const document = await file.read();
      const entry = document.rawServers[name];
      if (!isRecord(entry)) throw await this.missingServer(name);
      await file.write(document, { ...document.rawServers, [name]: withEnabled(entry, enabled) });
    });
  }

  private async clearLocalDisable(file: McpJsonFile, name: string): Promise<void> {
    await file.mutate(async () => {
      const document = await file.read();
      const entry = document.rawServers[name];
      if (!isRecord(entry) || entry['enabled'] !== false || isFullEntry(entry)) return;
      const { enabled: _enabled, ...rest } = entry;
      const nextServers =
        Object.keys(rest).length === 0
          ? Object.fromEntries(Object.entries(document.rawServers).filter(([key]) => key !== name))
          : { ...document.rawServers, [name]: rest };
      await file.write(document, nextServers);
    });
  }

  private assertAllowedByPolicy(names: readonly string[]): void {
    const policy = this.managedPolicy?.policy.mcp;
    if (policy === undefined) return;
    const blocked = names.filter((name) => !isMcpServerAllowedByPolicy(policy, name, false));
    if (blocked.length === 0) return;
    throw new Error2(
      ErrorCodes.REQUEST_INVALID,
      blockedErrorMessage(`MCP server ${blocked.map((name) => `"${name}"`).join(', ')} cannot be modified`),
    );
  }

  private async targetConflicts(
    target: McpEditTarget,
    names: readonly string[],
  ): Promise<readonly McpServerConflict[]> {
    if (target.scope === 'global') {
      const document = await this.store.file.read();
      return names
        .filter((name) => Object.hasOwn(document.rawServers, name))
        .map((name) => ({ name, source: 'custom', scope: 'global', configPath: this.store.path }));
    }
    const conflicts: McpServerConflict[] = [];
    for (const name of names) {
      const file = await this.findDefiningFile(target.project, name);
      if (file !== undefined) {
        conflicts.push({ name, source: 'custom', scope: 'project', configPath: file.path, projectId: target.project.id });
      }
    }
    return conflicts;
  }

  private async writeCreated(
    file: McpJsonFile,
    scope: McpEntryScope,
    projectId: string | undefined,
    servers: readonly { readonly name: string; readonly entry: McpEntryConfig }[],
    overwrite: boolean,
  ): Promise<void> {
    await file.mutate(async () => {
      const document = await file.read();
      const existing = overwrite
        ? undefined
        : servers.find((server) => Object.hasOwn(document.rawServers, server.name));
      if (existing !== undefined) {
        throw createConflictError(existing.name, scope, file.path, projectId);
      }
      const added = Object.fromEntries(servers.map((server) => [server.name, server.entry]));
      await file.write(document, { ...document.rawServers, ...added });
    });
  }

  private async writeProjectCreated(
    project: McpConfigProject,
    servers: readonly { readonly name: string; readonly entry: McpEntryConfig }[],
    overwrite: boolean,
  ): Promise<void> {
    const local = this.localFile(project);
    const grouped = new Map<McpJsonFile, { name: string; entry: McpEntryConfig }[]>();
    for (const server of servers) {
      const file = (overwrite ? await this.findDefiningFile(project, server.name) : undefined) ?? local;
      const batch = grouped.get(file);
      if (batch === undefined) grouped.set(file, [server]);
      else batch.push(server);
    }
    const files = [...grouped.keys()].toSorted((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0));
    const commit = async (): Promise<void> => {
      const staged: { file: McpJsonFile; snapshot: McpJsonSnapshot; nextServers: Record<string, unknown> }[] = [];
      for (const file of files) {
        const snapshot = await file.readSnapshot();
        const batch = grouped.get(file) ?? [];
        const existing = overwrite
          ? undefined
          : batch.find((server) => Object.hasOwn(snapshot.document.rawServers, server.name));
        if (existing !== undefined) {
          throw createConflictError(existing.name, 'project', file.path, project.id);
        }
        staged.push({
          file,
          snapshot,
          nextServers: {
            ...snapshot.document.rawServers,
            ...Object.fromEntries(batch.map((server) => [server.name, server.entry])),
          },
        });
      }
      const written: typeof staged = [];
      try {
        for (const item of staged) {
          await item.file.write(item.snapshot.document, item.nextServers);
          written.push(item);
        }
      } catch (error) {
        const rollbackFailures: string[] = [];
        for (const item of written.toReversed()) {
          try {
            await item.file.restore(item.snapshot);
          } catch (rollbackError) {
            rollbackFailures.push(`${item.file.path}: ${describeError(rollbackError)}`);
          }
        }
        if (rollbackFailures.length > 0) {
          throw new Error2(
            ErrorCodes.CONFIG_INVALID,
            `Failed to save MCP servers (${describeError(error)}) and failed to roll back ${rollbackFailures.join('; ')}`,
            { cause: error },
          );
        }
        throw error;
      }
    };
    const lockFrom = (index: number): Promise<void> => {
      const file = files[index];
      return file === undefined ? commit() : file.mutate(() => lockFrom(index + 1));
    };
    await lockFrom(0);
  }

  private async readProjectLayers(project: McpConfigProject): Promise<{
    readonly root: { readonly path: string; readonly servers: Record<string, McpServerConfigEntry> };
    readonly local: { readonly path: string; readonly servers: Record<string, McpServerConfigEntry> };
  }> {
    const paths = await resolveMcpJsonPaths({
      fs: this.fs,
      cwd: project.root,
      homeDir: this.bootstrap.homeDir,
    });
    const [root, local] = await Promise.all([
      readMcpJson(this.fs, paths.projectRoot, { stdioCwdBase: dirname(paths.projectRoot) }),
      readMcpJson(this.fs, paths.project),
    ]);
    return {
      root: { path: paths.projectRoot, servers: root },
      local: { path: paths.project, servers: local },
    };
  }

  private async definingFile(project: McpConfigProject, name: string): Promise<McpJsonFile> {
    const file = await this.findDefiningFile(project, name);
    if (file !== undefined) return file;
    throw await this.missingServer(name);
  }

  private async findDefiningFile(project: McpConfigProject, name: string): Promise<McpJsonFile | undefined> {
    const local = this.localFile(project);
    if (isFullEntry((await local.read()).rawServers[name])) return local;
    const paths = await resolveMcpJsonPaths({
      fs: this.fs,
      cwd: project.root,
      homeDir: this.bootstrap.homeDir,
    });
    const rootFile = this.file(paths.projectRoot);
    if (isFullEntry((await rootFile.read()).rawServers[name])) return rootFile;
    return undefined;
  }

  private localFile(project: McpConfigProject): McpJsonFile {
    return this.file(join(project.root, '.kimi-code', 'mcp.json'));
  }

  private file(path: string): McpJsonFile {
    const existing = this.files.get(path);
    if (existing !== undefined) return existing;
    const file = this._register(new McpJsonFile(path, hostFileIo(this.fs, path)));
    this.files.set(path, file);
    return file;
  }

  private async isTrusted(project: McpConfigProject): Promise<boolean> {
    return this.trust.forProject(project).get();
  }

  private async assertTrusted(project: McpConfigProject): Promise<void> {
    if (await this.isTrusted(project)) return;
    throw new Error2(
      ErrorCodes.MCP_PROJECT_UNTRUSTED,
      `Project ${project.root} is not trusted; trust it before editing its MCP servers`,
    );
  }

  private async missingServer(name: string): Promise<Error2> {
    const readOnly = (await this.plugins.mcpServerEntries()).some((entry) => entry.name === name) ||
      isMcpServerConfigEntry(this.managedPolicy?.mcpServers[name]);
    return readOnly
      ? new Error2(
          ErrorCodes.MCP_SERVER_READ_ONLY,
          `MCP server "${name}" is provided by a plugin or managed policy and cannot be edited`,
        )
      : new Error2(ErrorCodes.MCP_SERVER_NOT_FOUND, `MCP server "${name}" was not found`);
  }
}

function hostFileIo(fs: IHostFileSystem, path: string): McpJsonFileIo {
  const isNotFound = (error: unknown): boolean =>
    error instanceof HostFsError && error.code === OsFsErrors.codes.OS_FS_NOT_FOUND;
  return {
    read: async () => {
      try {
        return await fs.readBytes(path);
      } catch (error) {
        if (isNotFound(error)) {
          return undefined;
        }
        throw error;
      }
    },
    write: async (bytes) => {
      await fs.mkdir(dirname(path), { recursive: true });
      if (fs.rename === undefined) {
        await fs.writeBytes(path, bytes);
        return;
      }
      const temp = `${path}.${process.pid}.${Date.now()}.tmp`;
      await fs.writeBytes(temp, bytes);
      try {
        await fs.rename(temp, path);
      } catch (error) {
        await fs.remove(temp).catch(() => undefined);
        throw error;
      }
    },
    remove: async () => {
      try {
        await fs.remove(path);
      } catch (error) {
        if (!isNotFound(error)) throw error;
      }
    },
  };
}

function createConflictError(
  name: string,
  scope: McpEntryScope,
  configPath: string,
  projectId: string | undefined,
): Error2 {
  return new Error2(ErrorCodes.MCP_SERVER_CONFLICT, `MCP server "${name}" already exists`, {
    details: {
      conflicts: [
        {
          name,
          source: 'custom',
          scope,
          configPath,
          ...(projectId === undefined ? {} : { projectId }),
        },
      ],
    },
  });
}

function mergeProjectLayers(layers: {
  readonly root: { readonly path: string; readonly servers: Record<string, McpServerConfigEntry> };
  readonly local: { readonly path: string; readonly servers: Record<string, McpServerConfigEntry> };
}): Map<string, { readonly config: McpServerConfig; readonly definedIn: string }> {
  const merged = new Map<string, { config: McpServerConfig; definedIn: string }>();
  for (const layer of [layers.root, layers.local]) {
    for (const [name, entry] of Object.entries(layer.servers)) {
      if (isMcpServerConfig(entry)) {
        merged.set(name, { config: entry, definedIn: layer.path });
        continue;
      }
      const previous = merged.get(name);
      if (previous !== undefined) merged.set(name, { ...previous, config: { ...previous.config, ...entry } });
    }
  }
  return merged;
}

function toEntry(
  name: string,
  config: McpServerConfig,
  meta: Omit<McpEntry, 'name' | 'transport' | 'summary' | 'enabled'>,
): McpEntry {
  return {
    name,
    ...meta,
    transport: config.transport,
    summary: summarize(config),
    enabled: config.enabled !== false,
  };
}

function summarize(config: McpServerConfig): string {
  if (config.transport === 'stdio') return [config.command, ...(config.args ?? [])].join(' ');
  return redactUrl(config.url);
}

function redactUrl(raw: string): string {
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    return raw;
  }
  if (url.password !== '') url.password = REDACTED;
  for (const key of new Set(url.searchParams.keys())) {
    if (SECRET_QUERY_KEY.test(key)) url.searchParams.set(key, REDACTED);
  }
  return url.toString().replaceAll(encodeURIComponent(REDACTED), REDACTED);
}

function secretValues(config: McpServerConfig): readonly string[] {
  const values =
    config.transport === 'stdio'
      ? Object.values(config.env ?? {})
      : Object.values(config.headers ?? {});
  if (config.transport !== 'stdio') {
    const url = safeUrl(config.url);
    if (url !== undefined) {
      if (url.password !== '') values.push(url.password);
      for (const [key, value] of url.searchParams) {
        if (SECRET_QUERY_KEY.test(key)) values.push(value);
      }
    }
  }
  return values.filter((value) => value.length >= 4);
}

function redactMessage(message: string, secrets: readonly string[]): string {
  let out = message.replaceAll(/(bearer\s+)[^\s"',]+/gi, `$1${REDACTED}`);
  for (const secret of secrets) out = out.replaceAll(secret, REDACTED);
  return out;
}

function safeUrl(raw: string): URL | undefined {
  try {
    return new URL(raw);
  } catch {
    return undefined;
  }
}

function withEnabled(entry: Record<string, unknown>, enabled: boolean): Record<string, unknown> {
  if (!enabled) return { ...entry, enabled: false };
  const { enabled: _enabled, ...rest } = entry;
  return rest;
}

function findEntry(entries: readonly McpEntry[], target: McpEditTarget, name: string): McpEntry {
  const entry = entries.find(
    (candidate) =>
      candidate.name === name &&
      candidate.source === 'custom' &&
      candidate.scope === target.scope &&
      (target.scope === 'global' || candidate.projectId === target.project.id),
  );
  if (entry !== undefined) return entry;
  throw new Error2(ErrorCodes.MCP_SERVER_NOT_FOUND, `MCP server "${name}" was not found`);
}

function includes<T>(wanted: readonly T[] | undefined, value: T): boolean {
  return wanted === undefined || wanted.length === 0 || wanted.includes(value);
}

function isFullEntry(value: unknown): boolean {
  const parsed = McpServerConfigEntrySchema.safeParse(value);
  return parsed.success && isMcpServerConfig(parsed.data);
}

function isMcpServerConfigEntry(value: McpServerConfigEntry | undefined): boolean {
  return value !== undefined && isMcpServerConfig(value);
}

type LooseJson = { readonly ok: true; readonly value: unknown } | { readonly ok: false; readonly message: string };

function parseJsonLoosely(text: string): LooseJson {
  try {
    return { ok: true, value: JSON.parse(text) as unknown };
  } catch (error) {
    if (!text.startsWith('"')) return { ok: false, message: describeError(error) };
    try {
      return { ok: true, value: JSON.parse(`{${text.replace(/,\s*$/, '')}}`) as unknown };
    } catch {
      return { ok: false, message: describeError(error) };
    }
  }
}

function duplicateMcpNames(text: string): string[] {
  const errors: ParseError[] = [];
  const root = parseTree(text, errors, { disallowComments: true, allowTrailingComma: false });
  if (root?.type !== 'object' || errors.length > 0) return [];
  let container = root;
  const servers = root.children?.find((node) => node.type === 'property' && node.children?.[0]?.value === 'mcpServers');
  if (servers !== undefined) {
    const value = servers.children?.[1];
    if (value?.type !== 'object') return [];
    container = value;
  }
  const seen = new Set<string>();
  const duplicates: string[] = [];
  for (const property of container.children ?? []) {
    if (property.type !== 'property') continue;
    const name = property.children?.[0]?.value;
    if (typeof name !== 'string') continue;
    if (seen.has(name) && !duplicates.includes(name)) duplicates.push(name);
    seen.add(name);
  }
  return duplicates;
}

const ENTRY_KEYS = new Set(['command', 'url', 'type', 'transport', 'args', 'env', 'headers']);

function serverCandidates(data: Record<string, unknown>): readonly [string, unknown][] | undefined {
  if (Object.hasOwn(data, 'mcpServers')) {
    const servers = data['mcpServers'];
    return isRecord(servers) ? Object.entries(servers) : [['mcpServers', servers]];
  }
  if (Object.keys(data).some((key) => ENTRY_KEYS.has(key))) return undefined;
  return Object.entries(data);
}

type ValidatedServer =
  | { readonly server: McpParsedServer; readonly config: McpServerConfig }
  | { readonly error: McpParseError };

function validateServer(rawName: string, entry: unknown): ValidatedServer {
  const name = rawName.trim();
  if (name.length === 0) {
    return { error: { code: 'missing-name', message: 'An MCP server has an empty name' } };
  }
  if (!isRecord(entry)) {
    return {
      error: { server: name, code: 'invalid-value', message: `MCP server "${name}" must be a JSON object` },
    };
  }
  const transport = resolveTransport(name, entry);
  if ('error' in transport) return transport;
  const parsed = McpServerConfigSchema.safeParse({ ...entry, transport: transport.value });
  if (!parsed.success) {
    const issue = parsed.error.issues[0];
    const field = issue?.path.map(String).join('.') ?? '';
    const missing = issue?.code === 'invalid_type' && issue.input === undefined;
    return {
      error: {
        server: name,
        code: missing ? 'missing-field' : 'invalid-value',
        ...(field.length === 0 ? {} : { field }),
        message: `MCP server "${name}": ${issue?.message ?? parsed.error.message}`,
      },
    };
  }
  return { server: { name, transport: transport.value, entry }, config: parsed.data };
}

function resolveTransport(
  name: string,
  entry: Record<string, unknown>,
): { readonly value: McpServerTransport } | { readonly error: McpParseError } {
  const explicit = entry['transport'];
  if (explicit !== undefined) {
    if (explicit === 'stdio' || explicit === 'http' || explicit === 'sse') return { value: explicit };
    return unknownType(name, 'transport', explicit);
  }
  const inferred = entry['command'] !== undefined ? 'stdio' : entry['url'] !== undefined ? 'http' : undefined;
  const type = entry['type'];
  if (type !== undefined) return transportForType(name, type, inferred);
  if (inferred !== undefined) return { value: inferred };
  return missingField(name, 'command', `MCP server "${name}" needs a "command" or a "url"`);
}

const TRANSPORT_BY_TYPE: Readonly<Record<string, 'stdio' | 'http'>> = {
  stdio: 'stdio',
  http: 'http',
  'streamable-http': 'http',
};

function transportForType(
  name: string,
  type: unknown,
  inferred: 'stdio' | 'http' | undefined,
): { readonly value: McpServerTransport } | { readonly error: McpParseError } {
  if (type === 'sse') {
    return {
      error: {
        server: name,
        code: 'unsupported-type',
        field: 'type',
        message: `MCP server "${name}" declares the legacy SSE transport with "type"; use an HTTP URL or set "transport": "sse"`,
      },
    };
  }
  const wanted = typeof type === 'string' && Object.hasOwn(TRANSPORT_BY_TYPE, type) ? TRANSPORT_BY_TYPE[type] : undefined;
  if (wanted === undefined) return unknownType(name, 'type', type);
  const required = wanted === 'stdio' ? 'command' : 'url';
  if (inferred !== wanted) {
    return inferred === undefined
      ? missingField(name, required, `MCP server "${name}" with type ${JSON.stringify(type)} needs a "${required}"`)
      : {
          error: {
            server: name,
            code: 'invalid-value',
            field: 'type',
            message: `MCP server "${name}" has type ${JSON.stringify(type)} but is configured as ${inferred}`,
          },
        };
  }
  return { value: wanted };
}

function missingField(name: string, field: string, message: string): { readonly error: McpParseError } {
  return { error: { server: name, code: 'missing-field', field, message } };
}

function unknownType(name: string, field: string, value: unknown): { readonly error: McpParseError } {
  return {
    error: {
      server: name,
      code: 'unknown-type',
      field,
      message: `MCP server "${name}" has an unsupported ${field} ${JSON.stringify(value)}`,
    },
  };
}

function requireValidServer(name: string, entry: unknown): McpServerConfig {
  const result = validateServer(name, entry);
  if ('error' in result) {
    throw new Error2(ErrorCodes.REQUEST_INVALID, result.error.message, {
      details: { errors: [result.error] },
    });
  }
  return result.config;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function describeError(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

