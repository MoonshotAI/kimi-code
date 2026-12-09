import { isDeepStrictEqual } from 'node:util';
import { constants } from 'node:fs';
import { lstat, open, readdir, realpath } from 'node:fs/promises';
import { isAbsolute, join } from 'node:path';
import { abortable } from '#/_base/utils/abort';
import { MANAGED_PLUGIN_MCP_SOURCE_ID } from '#/app/managedPolicy/managedPolicy';
import type { IPluginService } from '#/app/plugin/plugin';
import type { MCPToolResult } from '#/mcpCore/types';
import type { IProjectMcpService } from '#/project/projectMcp/projectMcp';
import type { IProjectInstanceManager } from '#/project/projectInstance/projectInstanceManager';
import { arbitrateMcpSources } from '#/session/mcp/mcpSource';

const serverName = 'plugin-kimi-datasource:data';
const pluginId = 'kimi-datasource';
type DatasourceTool = 'get_data_source_desc' | 'call_data_source_tool';

export interface DatasourceToolLease {
  readonly signal: AbortSignal;
  call(args: Record<string, unknown>): Promise<ReturnType<typeof inspectDatasourceResponse>>;
}

export class MarketDataError extends Error {}

export function marketDataErrorMessage(error: unknown): string | undefined {
  return error instanceof MarketDataError ? error.message : undefined;
}

export class MarketSourceError extends MarketDataError {
  constructor(message: 'Datasource could not write the requested output' | 'Datasource tool returned an error', readonly evidence: {
    responseText: string;
    pluginToolCallId?: string;
    providerRequestId?: string;
  }, readonly code?: 'EMPTY_DATA') {
    super(message);
  }
}

export function inspectDatasourceResponse(result: MCPToolResult) {
  const text = result.content.flatMap((item) => item.type === 'text' && typeof item.text === 'string' ? [item.text] : []).join('\n');
  const trace = /(?:^|\n)\[kimi-datasource\] (?:request-id: ([\w.:-]{1,200}) · )?tool-call-id: ([\w.:-]{1,200})\s*$/u.exec(text);
  const metadata = { pluginToolCallId: trace?.[2], providerRequestId: trace?.[1] };
  const warning = /^Warning: (?:skipped returned file|failed to write file) /mu.test(text);
  if (result.isError || warning) {
    const message = warning ? 'Datasource could not write the requested output' : 'Datasource tool returned an error';
    const body = (trace ? text.slice(0, trace.index) : text).trim();
    const code = result.isError && !warning && body === 'Tool API returned an error: EMPTY_DATA - Response data is empty'
      ? 'EMPTY_DATA' : undefined;
    throw new MarketSourceError(message, { ...metadata, responseText: JSON.stringify({ message, ...metadata, code }) }, code);
  }
  return { text, ...metadata };
}

export async function captureMarketOutput(dir: string) {
  if (!isAbsolute(dir) || await realpath(dir) !== dir) throw new MarketDataError('Invalid market output directory');
  const initial = await lstat(dir);
  if (!initial.isDirectory() || (await readdir(dir)).length) throw new MarketDataError('Expected an empty market output directory');
  const verify = async () => {
    const current = await lstat(dir);
    if (current.dev !== initial.dev || current.ino !== initial.ino || await realpath(dir) !== dir)
      throw new MarketDataError('Market output directory changed');
  };
  const soleFile = async () => {
    const files = await readdir(dir, { withFileTypes: true });
    const entry = files[0];
    if (files.length !== 1 || !entry || !/^quotes(?:_[^/\\]+)?\.csv$/u.test(entry.name))
      throw new MarketDataError('Expected exactly one CSV in the market output directory');
    if (!entry.isFile()) throw new MarketDataError('Market CSV must be a regular file');
    return join(dir, entry.name);
  };
  return {
    requestedPath: join(dir, 'quotes.csv'),
    read: async () => {
      await verify();
      const path = await soleFile();
      const file = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
      try {
        const stat = await file.stat();
        if (!stat.isFile() || stat.nlink !== 1 || stat.size > 32 * 1024 * 1024)
          throw new MarketDataError('Invalid market CSV size or file type');
        const bytes = Buffer.alloc(stat.size + 1);
        let offset = 0;
        while (offset < bytes.length) {
          const { bytesRead } = await file.read(bytes, offset, bytes.length - offset);
          if (!bytesRead) break;
          offset += bytesRead;
        }
        const after = await file.stat();
        if (offset !== stat.size || after.ctimeMs !== stat.ctimeMs || after.size !== stat.size)
          throw new MarketDataError('Market CSV changed during read');
        await verify();
        if (await soleFile() !== path) throw new MarketDataError('Market CSV changed during read');
        const final = await lstat(path);
        if (!final.isFile() || final.dev !== stat.dev || final.ino !== stat.ino || final.ctimeMs !== stat.ctimeMs)
          throw new MarketDataError('Market CSV changed during read');
        return bytes.subarray(0, offset);
      } finally {
        await file.close();
      }
    },
  };
}

export class KimiDatasourceConnection {
  constructor(private readonly plugins: IPluginService, private readonly instances: IProjectInstanceManager) {}

  private async enabledSource(tool: DatasourceTool) {
    const plugins = await this.plugins.listPlugins();
    if (!plugins.some((plugin) => plugin.id === pluginId && plugin.enabled && plugin.state === 'ok'))
      throw new MarketDataError('Kimi Datasource plugin is unavailable');
    const entries = await this.plugins.mcpServerEntries();
    const entry = entries.find((item) => item.pluginId === pluginId && item.name === serverName && item.serverName === 'data');
    if (!entry || entry.config.enabled === false) throw new MarketDataError('Kimi Datasource server is disabled');
    if (entry.config.disabledTools?.includes(tool) || (entry.config.enabledTools && !entry.config.enabledTools.includes(tool)))
      throw new MarketDataError('Kimi Datasource tool is disabled');
    return entry.managed ? MANAGED_PLUGIN_MCP_SOURCE_ID : 'plugin';
  }

  async call(workspaceId: string, tool: DatasourceTool, args: Record<string, unknown>, signal: AbortSignal) {
    return this.withTool(workspaceId, tool, signal, (lease) => lease.call(args));
  }

  async withTool<T>(workspaceId: string, tool: DatasourceTool, signal: AbortSignal, run: (lease: DatasourceToolLease) => Promise<T>) {
    signal.throwIfAborted();
    return abortable(this.withProject(workspaceId, tool, run, signal), signal);
  }

  private async invoke<T>(service: IProjectMcpService, tool: DatasourceTool, run: (lease: DatasourceToolLease) => Promise<T>, revoked: AbortController, signal: AbortSignal) {
    const source = await this.enabledSource(tool);
    const manager = service.connectionManager();
    const authorized = () => {
      const sources = service.sources();
      const owner = sources.find((item) => item.id === source);
      const winner = arbitrateMcpSources(sources).get(source)?.[serverName];
      const resolved = manager.resolved(serverName);
      if (!winner || !resolved || owner?.view.resolved(serverName)?.client !== resolved.client)
        throw new MarketDataError('Kimi Datasource connection is unavailable');
      if (!resolved.enabledNames.has(tool)) throw new MarketDataError('Kimi Datasource tool is disabled');
      return { client: resolved.client, winner };
    };
    const initial = authorized();
    const check = () => {
      const current = authorized();
      if (current.client !== initial.client || !isDeepStrictEqual(current.winner, initial.winner))
        throw new MarketDataError('Kimi Datasource configuration changed');
    };
    const changed = () => {
      try { check(); } catch { revoked.abort(new MarketDataError('Kimi Datasource configuration changed')); }
    };
    const refresh = async () => {
      if (await this.enabledSource(tool) !== source) throw new MarketDataError('Kimi Datasource configuration changed');
      check();
      signal.throwIfAborted();
    };
    const subscriptions = service.sources().flatMap((layer) => layer.onDidChangeEntries ? [layer.onDidChangeEntries(changed)] : []);
    const status = manager.onStatusChange((entry) => { if (entry.name === serverName) changed(); });
    const reload = this.plugins.onDidReload(() => {
      revoked.abort(new MarketDataError('Kimi Datasource configuration changed'));
    });
    let open = true;
    try {
      signal.throwIfAborted();
      const value = await abortable(run({
        signal,
        call: async (args) => {
          signal.throwIfAborted();
          if (!open) throw new MarketDataError('Kimi Datasource authorization lease ended');
          await abortable(refresh(), signal);
          signal.throwIfAborted();
          const response = await abortable(initial.client.callTool(tool, args, signal), signal).catch(() => {
            signal.throwIfAborted();
            throw new MarketDataError('Kimi Datasource tool call failed');
          });
          signal.throwIfAborted();
          await abortable(refresh(), signal);
          return inspectDatasourceResponse(response);
        },
      }), signal);
      signal.throwIfAborted();
      await abortable(refresh(), signal);
      return value;
    } finally {
      open = false;
      reload.dispose();
      status();
      for (const subscription of subscriptions) subscription.dispose();
    }
  }

  private async withProject<T>(workspaceId: string, tool: DatasourceTool, run: (lease: DatasourceToolLease) => Promise<T>, signal: AbortSignal) {
    const project = await this.instances.acquire({ workspaceId });
    try {
      signal.throwIfAborted();
      const program = project.instance.program;
      const revoked = new AbortController();
      const active = AbortSignal.any([signal, revoked.signal]);
      const trust = program.trust.onDidChange(() => {
        if (!program.trust.isTrusted()) revoked.abort(new MarketDataError('Workspace trust revoked'));
      });
      const mutation = this.plugins.onDidMutate(({ mutation }) => {
        if (mutation.id === pluginId) revoked.abort(new MarketDataError('Kimi Datasource configuration changed'));
      });
      try {
        if (!await program.trust.get()) throw new MarketDataError('Workspace is not trusted');
        await this.enabledSource(tool);
        active.throwIfAborted();
        const mcp = await program.acquireMcp();
        try {
          active.throwIfAborted();
          const release = await mcp.service.acquire();
          let value: T;
          try {
            active.throwIfAborted();
            value = await this.invoke(mcp.service, tool, run, revoked, active);
          } finally {
            await release();
          }
          active.throwIfAborted();
          return value;
        } finally {
          mcp.dispose();
        }
      } finally {
        mutation.dispose();
        trust.dispose();
      }
    } finally {
      project.dispose();
    }
  }
}
