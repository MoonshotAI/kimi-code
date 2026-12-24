import { randomUUID } from 'node:crypto';
import { chmodSync, existsSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import path from 'node:path';

import { runPluginMcpModuleServer as runImpl } from './mcpModuleRunnerScript.mjs';
import RUNNER_SCRIPT_SOURCE from './mcpModuleRunnerScript.mjs?raw';

export interface PluginMcpRunnerIo {
  readonly stdin?: NodeJS.ReadableStream;
  readonly stdout?: NodeJS.WritableStream;
}

export const KIMI_PLUGIN_MCP_MODULE_ENV = 'KIMI_PLUGIN_MCP_MODULE';
export const KIMI_PLUGIN_MCP_MODULE_ENTRY_ENV = 'KIMI_PLUGIN_MCP_MODULE_ENTRY';
export const KIMI_PLUGIN_MCP_RUNNER_STANDALONE_ENV = 'KIMI_PLUGIN_MCP_RUNNER_STANDALONE';

export function resolvePluginMcpRunnerScriptPath(kimiHomeDir: string): string {
  return path.join(kimiHomeDir, 'plugin-data', '_runtime', 'mcp-module-runner.mjs');
}

export function ensurePluginMcpRunnerScriptSync(kimiHomeDir: string): string {
  const runnerPath = resolvePluginMcpRunnerScriptPath(kimiHomeDir);
  try {
    if (existsSync(runnerPath) && readFileSync(runnerPath, 'utf8') === RUNNER_SCRIPT_SOURCE) {
      return runnerPath;
    }
    const parentDir = path.join(kimiHomeDir, 'plugin-data');
    const runtimeDir = path.dirname(runnerPath);
    mkdirSync(runtimeDir, { recursive: true, mode: 0o700 });
    if (process.platform !== 'win32') {
      chmodSync(parentDir, 0o700);
      chmodSync(runtimeDir, 0o700);
    }
    const tmpPath = `${runnerPath}.${process.pid}.${randomUUID().slice(0, 8)}.tmp`;
    try {
      writeFileSync(tmpPath, RUNNER_SCRIPT_SOURCE, { encoding: 'utf8', mode: 0o600 });
      renameSync(tmpPath, runnerPath);
    } catch {
      try {
        rmSync(tmpPath, { force: true });
      } catch {}
      if (!existsSync(runnerPath)) {
        writeFileSync(runnerPath, RUNNER_SCRIPT_SOURCE, { encoding: 'utf8', mode: 0o600 });
      }
    }
  } catch {}
  return runnerPath;
}

export function runPluginMcpModuleServer(
  modulePath: string,
  io?: PluginMcpRunnerIo,
): Promise<void> {
  return runImpl(modulePath, io);
}
