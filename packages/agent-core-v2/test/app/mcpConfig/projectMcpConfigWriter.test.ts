import { mkdtempSync } from 'node:fs';
import { readdir, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'pathe';
import { afterEach, describe, expect, it } from 'vitest';

import { ErrorCodes } from '#/errors';
import {
  parseRawMcpConfigText,
  readRawMcpConfigFile,
  withoutWorkspaceEnabledOverride,
  withWorkspaceEnabledOverride,
  writeRawMcpConfigFileAtomic,
} from '#/app/mcpConfig/projectMcpConfigWriter';
import { HostFileSystem } from '#/os/backends/node-local/hostFsService';

const fs = new HostFileSystem();
const tempDirs: string[] = [];

afterEach(async () => {
  for (const dir of tempDirs.splice(0)) {
    await rm(dir, { recursive: true, force: true });
  }
});

function makeTempDir(): string {
  const dir = mkdtempSync(join(tmpdir(), 'kimi-project-mcp-writer-'));
  tempDirs.push(dir);
  return dir;
}

describe('parseRawMcpConfigText', () => {
  it('treats blank files as empty configs and rejects malformed shapes', () => {
    expect(parseRawMcpConfigText('  \n', 'mcp.json')).toEqual({ raw: {}, rawServers: {} });
    expect(() => parseRawMcpConfigText('{bad', 'mcp.json')).toThrow(
      expect.objectContaining({ code: ErrorCodes.CONFIG_INVALID }),
    );
    expect(() => parseRawMcpConfigText('[]', 'mcp.json')).toThrow(
      expect.objectContaining({ code: ErrorCodes.CONFIG_INVALID }),
    );
    expect(() => parseRawMcpConfigText('{"mcpServers":[]}', 'mcp.json')).toThrow(
      expect.objectContaining({ code: ErrorCodes.CONFIG_INVALID }),
    );
  });
});

describe('withWorkspaceEnabledOverride', () => {
  it('preserves full workspace connection fields and unrelated top-level keys', () => {
    const file = parseRawMcpConfigText(
      JSON.stringify({
        $schema: 'https://example.com/schema.json',
        mcpServers: {
          local: {
            transport: 'stdio',
            command: 'node',
            args: ['server.mjs', '--verbose'],
            env: { API_KEY: 'secret' },
            cwd: './srv',
            deferred: true,
          },
        },
      }),
      'mcp.json',
    );

    expect(withWorkspaceEnabledOverride(file, 'local', false)).toEqual({
      $schema: 'https://example.com/schema.json',
      mcpServers: {
        local: {
          transport: 'stdio',
          command: 'node',
          args: ['server.mjs', '--verbose'],
          env: { API_KEY: 'secret' },
          cwd: './srv',
          deferred: true,
          enabled: false,
        },
      },
    });
  });

  it('creates a minimal partial override when the entry is defined in .mcp.json', () => {
    const file = parseRawMcpConfigText('{"mcpServers":{"other":{"enabled":false}}}', 'mcp.json');

    expect(withWorkspaceEnabledOverride(file, 'shared', false)).toEqual({
      mcpServers: {
        other: { enabled: false },
        shared: { enabled: false },
      },
    });
  });

  it('preserves existing partial override fields when flipping enabled', () => {
    const file = parseRawMcpConfigText(
      '{"mcpServers":{"shared":{"deferred":false,"enabled":false}}}',
      'mcp.json',
    );

    expect(withWorkspaceEnabledOverride(file, 'shared', true)).toEqual({
      mcpServers: { shared: { deferred: false, enabled: true } },
    });
  });
});

describe('withoutWorkspaceEnabledOverride', () => {
  it('deletes an enabled-only partial override so the workspace inherits the user choice', () => {
    const file = parseRawMcpConfigText(
      '{"mcpServers":{"alpha":{"enabled":false},"beta":{"command":"node"}}}',
      'mcp.json',
    );

    expect(withoutWorkspaceEnabledOverride(file, 'alpha')).toEqual({
      mcpServers: { beta: { command: 'node' } },
    });
  });

  it('keeps other partial override fields and leaves full entries untouched', () => {
    const partial = parseRawMcpConfigText(
      '{"mcpServers":{"alpha":{"enabled":false,"deferred":true}}}',
      'mcp.json',
    );
    expect(withoutWorkspaceEnabledOverride(partial, 'alpha')).toEqual({
      mcpServers: { alpha: { deferred: true } },
    });

    const full = parseRawMcpConfigText(
      '{"mcpServers":{"alpha":{"command":"node","enabled":false}}}',
      'mcp.json',
    );
    expect(withoutWorkspaceEnabledOverride(full, 'alpha')).toBeUndefined();
    expect(withoutWorkspaceEnabledOverride(full, 'missing')).toBeUndefined();
  });
});

describe('readRawMcpConfigFile / writeRawMcpConfigFileAtomic', () => {
  it('creates parent directories, writes valid JSON atomically, and leaves no temp files', async () => {
    const dir = makeTempDir();
    const path = join(dir, '.kimi-code', 'mcp.json');
    expect(await readRawMcpConfigFile(fs, path)).toEqual({ raw: {}, rawServers: {} });

    const next = withWorkspaceEnabledOverride(
      parseRawMcpConfigText('', path),
      'shared',
      false,
    );
    await writeRawMcpConfigFileAtomic(fs, path, next);

    expect(JSON.parse(await readFile(path, 'utf8'))).toEqual(next);
    expect(await readdir(join(dir, '.kimi-code'))).toEqual(['mcp.json']);
  });

  it('rejects corrupt existing JSON before touching the file', async () => {
    const dir = makeTempDir();
    const path = join(dir, 'mcp.json');
    await writeFile(path, '{corrupt', 'utf8');

    await expect(readRawMcpConfigFile(fs, path)).rejects.toMatchObject({
      code: ErrorCodes.CONFIG_INVALID,
    });
    expect(await readFile(path, 'utf8')).toBe('{corrupt');
  });
});
