import { createHash } from 'node:crypto';

import type { ExecutableTool as CoreExecutableTool } from '@moonshot-ai/core/tool/types';

export {
  DEFAULT_TOOL_RESULT_MAX_CHARS,
  DEFAULT_TOOL_RESULT_MAX_RETAINED_CHARS,
  type ToolResultSpill,
} from '@moonshot-ai/core/tool/result-limit';

export const MCP_OAUTH_AUTHORIZATION_URL_TOOL_UPDATE = 'mcp.oauth.authorization_url';

export type ToolExecutionOrigin = 'loop' | 'shellCommand';

// eslint-disable-next-line @typescript-eslint/no-explicit-any
export type AnyNativeExecutableTool = CoreExecutableTool<any, any, any, any> & {
  readonly descriptionVariables?: Readonly<Record<string, string | number>>;
};

export type ToolSource = 'builtin' | 'user' | 'mcp';
export type ToolDisclosure = 'inline' | 'deferred';

export interface ToolDefinition {
  readonly name: string;
  readonly description: string;
  readonly parameters?: Record<string, unknown>;
  readonly source?: ToolSource;
  readonly disclosure?: ToolDisclosure;
  readonly info?: Record<string, unknown>;
}

export interface ToolInfo extends ToolDefinition {
  readonly source: ToolSource;
}

function canonicalToolValue(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(canonicalToolValue);
  if (typeof value !== 'object' || value === null) return value;
  return Object.fromEntries(
    Object.entries(value)
      .toSorted(([left], [right]) => left.localeCompare(right))
      .map(([key, item]) => [key, canonicalToolValue(item)]),
  );
}

export function toolDefinitionSchemaSignature(
  tool: Pick<ToolDefinition, 'name' | 'description' | 'parameters'>,
): string {
  const parameters = tool.parameters ?? { type: 'object', properties: {} };
  return JSON.stringify([tool.name, tool.description, canonicalToolValue(parameters)]);
}

export function toolDefinitionParametersSignature(
  tool: Pick<ToolDefinition, 'name' | 'parameters'>,
): string {
  const parameters = tool.parameters ?? { type: 'object', properties: {} };
  return createHash('sha256')
    .update(JSON.stringify([tool.name, canonicalToolValue(parameters)]))
    .digest('hex');
}

export type ToolFileAccessOperation = 'read' | 'write' | 'readwrite' | 'search';

export interface ToolFileAccess {
  readonly kind: 'file';
  readonly operation: ToolFileAccessOperation;
  readonly path: string;
  readonly recursive?: boolean;
}

export interface ToolResourceAccessAll {
  readonly kind: 'all';
}

export type ToolResourceAccess = ToolFileAccess | ToolResourceAccessAll;
export type ToolAccesses = readonly ToolResourceAccess[];

export const ToolAccesses = {
  none(): ToolAccesses {
    return [];
  },

  all(): ToolAccesses {
    return [{ kind: 'all' }];
  },

  file(
    operation: ToolFileAccessOperation,
    path: string,
    options: { readonly recursive?: boolean } = {},
  ): ToolAccesses {
    return [{ kind: 'file', operation, path, recursive: options.recursive }];
  },

  readFile(path: string): ToolAccesses {
    return ToolAccesses.file('read', path);
  },

  readTree(path: string): ToolAccesses {
    return ToolAccesses.file('read', path, { recursive: true });
  },

  writeFile(path: string): ToolAccesses {
    return ToolAccesses.file('write', path);
  },

  writeTree(path: string): ToolAccesses {
    return ToolAccesses.file('write', path, { recursive: true });
  },

  readWriteFile(path: string): ToolAccesses {
    return ToolAccesses.file('readwrite', path);
  },

  readWriteTree(path: string): ToolAccesses {
    return ToolAccesses.file('readwrite', path, { recursive: true });
  },

  searchTree(path: string): ToolAccesses {
    return ToolAccesses.file('search', path, { recursive: true });
  },
};

export function isConcurrencySafe(
  execution: Pick<ToolConcurrencyMetadata, 'accesses' | 'concurrencySafe'>,
): boolean {
  if (execution.concurrencySafe !== undefined) return execution.concurrencySafe;
  return (execution.accesses ?? ToolAccesses.all()).every(
    (access) => access.kind === 'file' && (access.operation === 'read' || access.operation === 'search'),
  );
}

interface ToolConcurrencyMetadata {
  readonly accesses?: ToolAccesses | undefined;
  readonly concurrencySafe?: boolean | undefined;
}

const MCP_NAME_PREFIX = 'mcp__';

export function isMcpToolName(name: string): boolean {
  return name.startsWith(MCP_NAME_PREFIX);
}
