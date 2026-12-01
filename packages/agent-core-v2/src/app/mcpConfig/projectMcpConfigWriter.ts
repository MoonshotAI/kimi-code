import { randomUUID } from 'node:crypto';
import { dirname } from 'pathe';

import { ErrorCodes, Error2 } from '#/errors';
import {
  McpServerConfigEntrySchema,
  isMcpServerConfig,
  type McpServerConfigEntry,
} from '#/mcpCore/config-override';
import type { IHostFileSystem } from '#/os/interface/hostFileSystem';
import { OsFsErrors, HostFsError } from '#/os/interface/hostFsErrors';
import { toStorageIoError } from '#/persistence/interface/storage';

export interface RawMcpConfigFile {
  readonly raw: Record<string, unknown>;
  readonly rawServers: Record<string, unknown>;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

export function parseRawMcpConfigText(text: string, filePath: string): RawMcpConfigFile {
  if (text.trim() === '') return { raw: {}, rawServers: {} };
  let parsed: unknown;
  try {
    parsed = JSON.parse(text) as unknown;
  } catch (error: unknown) {
    throw new Error2(
      ErrorCodes.CONFIG_INVALID,
      `Invalid JSON in ${filePath}: ${error instanceof Error ? error.message : String(error)}`,
    );
  }
  if (!isRecord(parsed)) {
    throw new Error2(ErrorCodes.CONFIG_INVALID, `Invalid MCP config in ${filePath}: expected a JSON object`);
  }
  const rawServersValue = parsed['mcpServers'];
  if (rawServersValue !== undefined && !isRecord(rawServersValue)) {
    throw new Error2(ErrorCodes.CONFIG_INVALID, `Invalid MCP config in ${filePath}: "mcpServers" must be an object`);
  }
  return { raw: parsed, rawServers: rawServersValue ?? {} };
}

/**
 * Apply an `enabled` toggle for a project-scoped entry to `.kimi-code/mcp.json`.
 * - Full workspace entries keep their connection fields and flip `enabled`.
 * - Entries defined in the git-shared `.mcp.json` get a partial `{ enabled }` override so
 *   `.mcp.json` itself is never modified.
 */
export function withWorkspaceEnabledOverride(
  file: RawMcpConfigFile,
  name: string,
  enabled: boolean,
): Record<string, unknown> {
  const existingRaw = file.rawServers[name];
  let existing: McpServerConfigEntry | undefined;
  if (existingRaw !== undefined) {
    const parsed = McpServerConfigEntrySchema.safeParse(existingRaw);
    if (!parsed.success) {
      throw new Error2(ErrorCodes.CONFIG_INVALID, `Invalid MCP server "${name}" in workspace config: ${parsed.error.message}`);
    }
    existing = parsed.data;
  }
  return {
    ...file.raw,
    mcpServers: {
      ...file.rawServers,
      [name]: { ...existing, enabled },
    },
  };
}

/**
 * When toggling a user-level entry globally, drop a conflicting `enabled` key from a
 * workspace partial override so the workspace inherits the global choice again.
 * Returns `undefined` when the file does not need to change.
 */
export function withoutWorkspaceEnabledOverride(
  file: RawMcpConfigFile,
  name: string,
): Record<string, unknown> | undefined {
  const existingRaw = file.rawServers[name];
  if (existingRaw === undefined || !isRecord(existingRaw)) return undefined;
  const parsed = McpServerConfigEntrySchema.safeParse(existingRaw);
  if (parsed.success && isMcpServerConfig(parsed.data)) return undefined;
  if ('command' in existingRaw || 'url' in existingRaw || 'transport' in existingRaw) return undefined;
  if (!('enabled' in existingRaw)) return undefined;
  const { enabled: _enabled, ...rest } = existingRaw;
  const nextServers = { ...file.rawServers };
  if (Object.keys(rest).length === 0) delete nextServers[name];
  else nextServers[name] = rest;
  return { ...file.raw, mcpServers: nextServers };
}

export async function readRawMcpConfigFile(fs: IHostFileSystem, filePath: string): Promise<RawMcpConfigFile> {
  let text: string;
  try {
    text = await fs.readText(filePath);
  } catch (error: unknown) {
    if (error instanceof HostFsError && error.code === OsFsErrors.codes.OS_FS_NOT_FOUND) {
      return { raw: {}, rawServers: {} };
    }
    throw toStorageIoError(error, { path: filePath, op: 'read' });
  }
  return parseRawMcpConfigText(text, filePath);
}

export async function writeRawMcpConfigFileAtomic(
  fs: IHostFileSystem,
  filePath: string,
  raw: Record<string, unknown>,
): Promise<void> {
  if (fs.rename === undefined) {
    throw new Error2(ErrorCodes.CONFIG_INVALID, 'Project MCP config filesystem does not support atomic replacement');
  }
  const tempPath = `${filePath}.tmp.${process.pid}.${randomUUID()}`;
  let renamed = false;
  try {
    await fs.mkdir(dirname(filePath), { recursive: true });
    await fs.writeText(tempPath, `${JSON.stringify(raw, null, 2)}\n`);
    await fs.rename(tempPath, filePath);
    renamed = true;
  } catch (error: unknown) {
    throw toStorageIoError(error, { path: filePath, op: 'write' });
  } finally {
    if (!renamed) await fs.remove(tempPath).catch(() => undefined);
  }
}
