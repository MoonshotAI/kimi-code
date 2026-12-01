import { createDecorator, type ServiceIdentifier } from '#/_base/di/instantiation';

import type { McpServerConfig } from '#/mcpCore/config-schema';
import type { McpFileSourceId } from '#/app/mcpConfig/configLoader';

export type McpServerSource = 'global' | 'plugin' | 'caller';
export type McpDefinitionLayer = McpFileSourceId | 'plugin';

export interface McpRegistryPluginOrigin {
  readonly id: string;
  readonly name: string;
}

export interface McpRegistryEntry {
  readonly name: string;
  readonly config: McpServerConfig;
  readonly source: McpServerSource;
  readonly origin: string;
  readonly mutable: boolean;
  readonly definitionLayer?: McpDefinitionLayer;
  readonly plugin?: McpRegistryPluginOrigin;
}

export interface McpRegistryQuery {
  readonly cwd?: string;
  readonly scope?: 'user' | 'workspace';
}

export interface IMcpRegistryService {
  readonly _serviceBrand: undefined;

  list(query?: McpRegistryQuery): Promise<readonly McpRegistryEntry[]>;

  get(name: string, query?: McpRegistryQuery): Promise<McpRegistryEntry>;

  resolveRuntimeTarget(name: string, query?: McpRegistryQuery): Promise<McpRegistryEntry | undefined>;
}

export const IMcpRegistryService: ServiceIdentifier<IMcpRegistryService> =
  createDecorator<IMcpRegistryService>('mcpRegistryService');

export { mcpServerConfigsEqual } from '#/mcpCore/connection-manager';
