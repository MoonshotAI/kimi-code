import { join } from 'pathe';

import { createDecorator, type ServiceIdentifier } from '#/_base/di/instantiation';
import { Disposable } from '#/_base/di/lifecycle';
import { ScopeActivation, registerScopedService } from '#/_base/di/scope';
import type { Event } from '#/_base/event';
import { IBootstrapService } from '#/app/bootstrap/bootstrap';
import { LifecycleScope } from '#/app/scopes';
import { ErrorCodes, Error2 } from '#/errors';
import { McpServerConfigSchema, type McpServerConfig } from '#/mcpCore/config-schema';
import { IFileSystemStorageService } from '#/persistence/interface/storage';

import { McpJsonFile, type McpJsonDocument, type McpJsonWriteEvent } from './mcpJsonFile';

export type GlobalMcpServerConfig = McpServerConfig & { readonly name: string };

export type McpConfigWriteEvent = McpJsonWriteEvent;

export interface IMcpConfigStore {
  readonly _serviceBrand: undefined;
  readonly path: string;
  readonly file: McpJsonFile;
  readonly onDidWrite: Event<McpConfigWriteEvent>;
  list(): Promise<readonly GlobalMcpServerConfig[]>;
  get(name: string): Promise<GlobalMcpServerConfig>;
  add(server: GlobalMcpServerConfig): Promise<readonly GlobalMcpServerConfig[]>;
  update(server: GlobalMcpServerConfig): Promise<readonly GlobalMcpServerConfig[]>;
  remove(name: string): Promise<readonly GlobalMcpServerConfig[]>;
}

export const IMcpConfigStore: ServiceIdentifier<IMcpConfigStore> =
  createDecorator<IMcpConfigStore>('mcpConfigStore');

interface McpConfigFile extends McpJsonDocument {
  readonly servers: readonly GlobalMcpServerConfig[];
}

const CONFIG_SCOPE = '';
const MCP_CONFIG_KEY = 'mcp.json';

export class McpConfigStore extends Disposable implements IMcpConfigStore {
  declare readonly _serviceBrand: undefined;

  readonly path: string;
  readonly onDidWrite: Event<McpConfigWriteEvent>;
  readonly file: McpJsonFile;

  constructor(
    @IFileSystemStorageService storage: IFileSystemStorageService,
    @IBootstrapService bootstrap: IBootstrapService,
  ) {
    super();
    this.path = join(bootstrap.homeDir, MCP_CONFIG_KEY);
    this.file = this._register(
      new McpJsonFile(this.path, {
        read: () => storage.read(CONFIG_SCOPE, MCP_CONFIG_KEY),
        write: (bytes) => storage.write(CONFIG_SCOPE, MCP_CONFIG_KEY, bytes, { atomic: true }),
      }),
    );
    this.onDidWrite = this.file.onDidWrite;
  }

  async list(): Promise<readonly GlobalMcpServerConfig[]> {
    return (await this.read()).servers;
  }

  async get(name: string): Promise<GlobalMcpServerConfig> {
    const normalizedName = normalizeServerName(name);
    const server = (await this.read()).servers.find((entry) => entry.name === normalizedName);
    if (server !== undefined) return server;
    throw serverNotFound(normalizedName);
  }

  add(server: GlobalMcpServerConfig): Promise<readonly GlobalMcpServerConfig[]> {
    return this.file.mutate(async () => {
      const normalized = parseServerInput(server);
      const file = await this.read();
      if (Object.hasOwn(file.rawServers, normalized.name)) {
        throw new Error2(
          ErrorCodes.REQUEST_INVALID,
          `MCP server "${normalized.name}" already exists`,
        );
      }
      await this.file.write(file, {
        ...file.rawServers,
        [normalized.name]: persistedEntry(normalized),
      });
      return this.list();
    });
  }

  update(server: GlobalMcpServerConfig): Promise<readonly GlobalMcpServerConfig[]> {
    return this.file.mutate(async () => {
      const normalized = parseServerInput(server);
      const file = await this.read();
      if (!Object.hasOwn(file.rawServers, normalized.name)) {
        throw serverNotFound(normalized.name);
      }
      await this.file.write(file, {
        ...file.rawServers,
        [normalized.name]: persistedEntry(normalized),
      });
      return this.list();
    });
  }

  remove(name: string): Promise<readonly GlobalMcpServerConfig[]> {
    return this.file.mutate(async () => {
      const normalizedName = normalizeServerName(name);
      const file = await this.read();
      if (!Object.hasOwn(file.rawServers, normalizedName)) return file.servers;
      const nextServers = Object.fromEntries(
        Object.entries(file.rawServers).filter(([entryName]) => entryName !== normalizedName),
      );
      await this.file.write(file, nextServers);
      return this.list();
    });
  }

  private async read(): Promise<McpConfigFile> {
    const document = await this.file.read();
    const servers = Object.entries(document.rawServers).map(([name, value]) =>
      parseServer(name, value),
    );
    return { ...document, servers };
  }
}

function parseServerInput(server: GlobalMcpServerConfig): GlobalMcpServerConfig {
  return parseServer(normalizeServerName(server.name), server);
}

function parseServer(name: string, value: unknown): GlobalMcpServerConfig {
  const result = McpServerConfigSchema.safeParse(value);
  if (!result.success) {
    throw configError(
      `Invalid MCP server "${name}" in global config: ${result.error.message}`,
      result.error,
    );
  }
  return { name, ...result.data };
}

function persistedEntry(server: GlobalMcpServerConfig): McpServerConfig {
  const { name: _name, ...entry } = server;
  return entry;
}

export function normalizeServerName(name: string): string {
  const normalized = name.trim();
  if (normalized.length > 0) return normalized;
  throw new Error2(ErrorCodes.REQUEST_INVALID, 'MCP server name cannot be empty');
}

function serverNotFound(name: string): Error2 {
  return new Error2(ErrorCodes.MCP_SERVER_NOT_FOUND, `MCP server "${name}" was not found`);
}

function configError(message: string, cause?: unknown): Error2 {
  return new Error2(ErrorCodes.CONFIG_INVALID, message, { cause });
}

registerScopedService(
  LifecycleScope.App,
  IMcpConfigStore,
  McpConfigStore,
  ScopeActivation.OnScopeCreated,
  'mcpConfig',
);
