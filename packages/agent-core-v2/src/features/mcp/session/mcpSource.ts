import { createDecorator, type ServiceIdentifier } from '#/_base/di/instantiation';
import type { ScopeSeed } from '#/_base/di/scope';
import type { Event } from '#/_base/event';
import {
  MANAGED_MCP_SOURCE_ID,
  MANAGED_PLUGIN_MCP_SOURCE_ID,
} from '#/app/managedPolicy/managedPolicy';
import type { McpConnectionView } from '#/mcpCore/connection-manager';
import type { McpServerConfig } from '#/mcpCore/config-schema';
import { isMcpServerConfig, type McpServerConfigEntry } from '#/mcpCore/config-override';

export const MCP_SOURCE_PRIORITY = {
  plugin: 0,
  user: 10,
  'project-root': 20,
  workspace: 30,
  runtime: 50,
  caller: 100,
  [MANAGED_PLUGIN_MCP_SOURCE_ID]: 150,
  [MANAGED_MCP_SOURCE_ID]: 200,
} as const;

const USER_CHOSEN_MCP_SOURCES: ReadonlySet<string> = new Set([
  'user',
  'project-root',
  'workspace',
  MANAGED_MCP_SOURCE_ID,
  MANAGED_PLUGIN_MCP_SOURCE_ID,
]);

export function trustsMcpToolHints(sourceId: string | undefined): boolean {
  return sourceId !== undefined && USER_CHOSEN_MCP_SOURCES.has(sourceId);
}

export interface McpSource {
  readonly id: string;
  readonly priority: number;
  readonly ready: Promise<void>;
  readonly view: McpConnectionView;
  entries(): Readonly<Record<string, McpServerConfigEntry>>;
  readonly onDidChangeEntries?: Event<void>;
  readonly stdioCwd?: () => string;
  acquire?(ownerId: string, servers: Readonly<Record<string, McpServerConfig>>): Promise<void>;
  release?(ownerId: string): Promise<void>;
  dispose?(): void | Promise<void>;
}

export const ISessionMcpSources: ServiceIdentifier<readonly McpSource[]> =
  createDecorator<readonly McpSource[]>('sessionMcpSources');

export function sessionMcpSourcesSeed(sources: readonly McpSource[]): ScopeSeed {
  return [[ISessionMcpSources as ServiceIdentifier<unknown>, sources]];
}

export const ISessionDisabledMcpSources: ServiceIdentifier<readonly string[]> =
  createDecorator<readonly string[]>('sessionDisabledMcpSources');

export function sessionDisabledMcpSourcesSeed(sourceIds: readonly string[]): ScopeSeed {
  return [[ISessionDisabledMcpSources as ServiceIdentifier<unknown>, sourceIds]];
}

export function arbitrateMcpSources(
  sources: readonly McpSource[],
  entriesOf: (source: McpSource) => Readonly<Record<string, McpServerConfigEntry>> = (source) =>
    source.entries(),
): Map<string, Record<string, McpServerConfig>> {
  const activeSources = [...sources].toSorted((a, b) => a.priority - b.priority);
  const winnersBySource = new Map<string, Record<string, McpServerConfig>>();
  const vetoPriorities = new Map<string, number>();
  for (const source of activeSources) {
    for (const [name, entry] of Object.entries(entriesOf(source))) {
      if (!isMcpServerConfig(entry)) {
        if (entry.enabled === false) {
          vetoPriorities.set(name, source.priority);
          for (const configs of winnersBySource.values()) delete configs[name];
        }
        continue;
      }
      for (const [otherId, configs] of winnersBySource) {
        if (otherId !== source.id) delete configs[name];
      }
      if (entry.enabled === false) continue;
      const vetoPriority = vetoPriorities.get(name);
      if (vetoPriority !== undefined && source.priority <= vetoPriority) continue;
      vetoPriorities.delete(name);
      const configs = winnersBySource.get(source.id) ?? {};
      configs[name] = entry;
      winnersBySource.set(source.id, configs);
    }
  }
  return winnersBySource;
}

export type { McpServerConfig };
