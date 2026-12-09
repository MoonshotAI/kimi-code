import { mkdir, open as openFile, writeFile, symlink } from 'node:fs/promises';
import { join } from 'node:path';
import { createTestHome, deferred, startFakeMcpHttpServer } from '@moonshot-ai/testkit/fixtures';
import { expect, it, onTestFinished, vi } from 'vitest';
import '#/index';
import { bootstrap } from '#/app/bootstrap/bootstrap';
import { IProjectService } from '#/app/project/project';
import { IProjectTrustStore } from '#/project/projectTrust/projectTrustStore';
import { IMcpConfigStore } from '#/app/mcpConfig/configStore';
import { IPluginService } from '#/app/plugin/plugin';
import { IProjectInstanceManager } from '#/project/projectInstance/projectInstanceManager';
import { logSeed, resolveLoggingConfig } from '#/_base/log/logConfig';
import { stubClientIdentity } from '../bootstrap/stubs';
import { captureMarketOutput, inspectDatasourceResponse, KimiDatasourceConnection, type DatasourceToolLease } from '#/app/marketCards/kimiDatasource';

vi.mock('node:fs/promises', async (original) => {
  const fs = await original<typeof import('node:fs/promises')>();
  return { ...fs, open: vi.fn(fs.open) };
});

it('requires exactly one regular in-run CSV and reads the complete file', async () => {
  const home = await createTestHome('market-output');
  onTestFinished(() => home.remove());
  const output = await captureMarketOutput(home.workspace);
  await expect(output.read()).rejects.toThrow(/one CSV/);
  const path = join(home.workspace, 'quotes_sample.csv');
  const contents = 'price\n' + '128.40\n'.repeat(2000);
  await writeFile(path, contents);
  expect(Buffer.from(await output.read()).toString()).toBe(contents);
  await writeFile(join(home.workspace, 'quotes.csv'), contents);
  await expect(output.read()).rejects.toThrow(/one CSV/);
});

it('rejects an output link outside the run', async () => {
  const home = await createTestHome('market-output-link');
  onTestFinished(() => home.remove());
  const output = await captureMarketOutput(home.workspace);
  const outside = join(home.home, 'outside.csv');
  await writeFile(outside, 'sensitive');
  await symlink(outside, join(home.workspace, 'quotes.csv'));
  await expect(output.read()).rejects.toThrow(/regular/);
});

it.each([
  { isError: true, text: 'Error details with private example value' },
  { isError: false, text: 'Warning: failed to write file private example value' },
])('keeps plugin trace IDs in redacted failure evidence', ({ isError, text }) => {
  const response = { isError, content: [{ type: 'text', text: text + '\n\n[kimi-datasource] request-id: example-request · tool-call-id: example-call' }] };
  expect(() => inspectDatasourceResponse(response)).toThrow(expect.objectContaining({
    evidence: {
      providerRequestId: 'example-request', pluginToolCallId: 'example-call',
      responseText: expect.not.stringContaining('private'),
    },
  }));
});

it.each([
  { isError: true, text: 'Tool API returned an error: EMPTY_DATA - Response data is empty', code: 'EMPTY_DATA' },
  { isError: true, text: 'Tool API returned an error: EMPTY_DATA - Response data is empty\n\n[kimi-datasource] request-id: example-request · tool-call-id: example-call', code: 'EMPTY_DATA' },
  { isError: true, text: 'Connection failed with EMPTY_DATA in provider diagnostics', code: undefined },
  { isError: true, text: 'Tool API returned an error: EMPTY_DATA - Response data is empty\nOther failure details', code: undefined },
])('recognizes only the verified provider empty response envelope %#', ({ isError, text, code }) => {
  expect(() => inspectDatasourceResponse({ isError, content: [{ type: 'text', text }] })).toThrow(expect.objectContaining({ code }));
});

it('does not turn an ordinary response containing EMPTY_DATA into an empty failure', () => {
  expect(inspectDatasourceResponse({ isError: false, content: [{ type: 'text', text: 'Tool API returned an error: EMPTY_DATA - Response data is empty' }] }).text).toContain('EMPTY_DATA');
});

async function setupPlugin() {
  const home = await createTestHome('market-plugin');
  const tool = 'get_data_source_desc' as const;
  const server = await startFakeMcpHttpServer({ tools: [{ name: tool, reply: 'example description' }, { name: 'call_data_source_tool' }] });
  const app = bootstrap({ homeDir: home.home, clientIdentity: stubClientIdentity },
    logSeed(resolveLoggingConfig({ homeDir: home.home, env: { KIMI_LOG_LEVEL: 'off' } }))).app;
  onTestFinished(async () => {
    app.dispose();
    await app.instantiation.disposeAsync();
    await server.close();
    await home.remove();
  });
  const root = join(home.root, 'test-plugin');
  await mkdir(root);
  await writeFile(join(root, 'kimi.plugin.json'), JSON.stringify({
    name: 'kimi-datasource', mcpServers: { data: { url: server.url, disabledTools: ['call_data_source_tool'] } },
  }));
  const plugins = app.accessor.get(IPluginService);
  const project = await app.accessor.get(IProjectService).create({ root: home.workspace });
  const trust = app.accessor.get(IProjectTrustStore).forProject(project);
  const instances = app.accessor.get(IProjectInstanceManager);
  const connection = new KimiDatasourceConnection(plugins, instances);
  return { tool, server, app, root, plugins, project, trust, instances, connection };
}

it('uses a normally installed plugin through the project MCP lease and rejects disabled tools and plugins', async () => {
  const { tool, server, root, plugins, project, trust, instances, connection } = await setupPlugin();
  const call = (name: 'get_data_source_desc' | 'call_data_source_tool') =>
    connection.call(project.id, name, {}, new AbortController().signal);
  await expect(call(tool)).rejects.toThrow(/not trusted/);
  await trust.trust();
  await expect(call(tool)).rejects.toThrow(/unavailable/);
  await plugins.installPlugin({ source: root });
  expect((await call(tool)).text).toBe('example description');
  await expect(call('call_data_source_tool')).rejects.toThrow(/tool is disabled/);
  const projectLease = await instances.acquire({ workspaceId: project.id });
  const pending = deferred<typeof projectLease>();
  const release = vi.spyOn(projectLease, 'dispose');
  vi.spyOn(instances, 'acquire').mockImplementationOnce(() => pending.promise);
  const stop = new AbortController();
  const late = connection.call(project.id, tool, {}, stop.signal);
  stop.abort(new Error('Query expired'));
  await expect(late).rejects.toThrow('Query expired');
  pending.resolve(projectLease);
  await vi.waitFor(() => expect(release).toHaveBeenCalledTimes(1));
  await plugins.setPluginMcpServerEnabled({ id: 'kimi-datasource', server: 'data', enabled: false });
  await expect(call(tool)).rejects.toThrow(/server is disabled/);
  await plugins.setPluginEnabled({ id: 'kimi-datasource', enabled: false });
  await expect(call(tool)).rejects.toThrow(/unavailable/);
  expect(server.requests.filter((request) => request.rpcMethods.includes('tools/call'))).toHaveLength(1);
});

it.each(['program MCP', 'MCP service'])('releases a late %s lease after the caller cancels', async (layer) => {
  const { tool, root, plugins, project, trust, instances, connection, server } = await setupPlugin();
  await trust.trust();
  await plugins.installPlugin({ source: root });
  const projectLease = await instances.acquire({ workspaceId: project.id });
  const program = projectLease.instance.program;
  const mcp = await program.acquireMcp();
  const acquired = deferred();
  const resume = deferred();
  const disposed = deferred();
  const release = vi.fn();
  const gate = layer === 'program MCP'
    ? vi.spyOn(program, 'acquireMcp').mockImplementationOnce(async () => {
        acquired.resolve();
        await resume.promise;
        return { ...mcp, dispose: () => disposed.resolve() };
      })
    : vi.spyOn(mcp.service, 'acquire').mockImplementationOnce(async () => {
        acquired.resolve();
        await resume.promise;
        return async () => { release(); disposed.resolve(); };
      });
  try {
    const controller = new AbortController();
    const pending = connection.call(project.id, tool, {}, controller.signal);
    await acquired.promise;
    controller.abort(new Error('Query expired'));
    await expect(pending).rejects.toThrow('Query expired');
    resume.resolve();
    await disposed.promise;
    expect(release).toHaveBeenCalledTimes(layer === 'MCP service' ? 1 : 0);
    expect(server.requests.filter((request) => request.rpcMethods.includes('tools/call'))).toHaveLength(0);
  } finally {
    resume.resolve();
    gate.mockRestore();
    mcp.dispose();
    projectLease.dispose();
  }
});

it('rejects a second CSV appearing while the selected CSV is read', async () => {
  const home = await createTestHome('market-output-two');
  onTestFinished(() => home.remove());
  const output = await captureMarketOutput(home.workspace);
  await writeFile(output.requestedPath, 'price\n123.45');
  const fs = await vi.importActual<typeof import('node:fs/promises')>('node:fs/promises');
  vi.mocked(openFile).mockImplementationOnce(async (...args) => {
    const handle = await fs.open(...args);
    const stat = handle.stat.bind(handle);
    vi.spyOn(handle, 'stat').mockImplementationOnce(async () => {
      const original = await stat();
      await writeFile(join(home.workspace, 'quotes_other.csv'), 'price\n234.56');
      return original;
    });
    return handle;
  });
  await expect(output.read()).rejects.toThrow(/one CSV/);
});

it.each(['policy reload', 'winner change'])('rejects an old tool response after %s', async (change) => {
  const { tool, server, app, root, plugins, project, trust, instances, connection } = await setupPlugin();
  await trust.trust();
  await plugins.installPlugin({ source: root });
  const lease = await instances.acquire({ workspaceId: project.id });
  const mcp = await lease.instance.program.acquireMcp();
  const release = await mcp.service.acquire();
  const name = 'plugin-kimi-datasource:data';
  const resolved = mcp.service.connectionManager().resolved(name);
  if (!resolved) throw new Error('Missing fixture MCP');
  const entered = deferred();
  const gate = deferred();
  const held = vi.spyOn(resolved.client, 'callTool').mockImplementationOnce(async () => {
    entered.resolve();
    await gate.promise;
    return { content: [{ type: 'text', text: 'stale' }], isError: false };
  });
  try {
    const pending = connection.call(project.id, tool, {}, new AbortController().signal);
    const settled = vi.fn();
    void pending.then(() => settled('accepted'), () => settled('rejected'));
    await entered.promise;
    if (change === 'winner change') {
      await app.accessor.get(IMcpConfigStore).add({ name, transport: 'http', url: server.url });
    } else {
      const entries = await plugins.mcpServerEntries();
      vi.spyOn(plugins, 'mcpServerEntries').mockResolvedValue(entries.map((entry) =>
        entry.name === name ? { ...entry, config: { ...entry.config, disabledTools: [tool] } } : entry));
      await plugins.reloadPlugins();
    }
    await vi.waitFor(() => expect(settled).toHaveBeenCalledWith('rejected'));
    gate.resolve();
  } finally {
    gate.resolve();
    held.mockRestore();
    await release();
    mcp.dispose();
    lease.dispose();
  }
});

it.each(['disable and re-enable', 'reload', 'winner change'] as const)('keeps post-query verification within the original authorization after %s', async (change) => {
  const { tool, server, app, root, plugins, project, trust, connection } = await setupPlugin();
  await trust.trust();
  await plugins.installPlugin({ source: root });
  const entered = deferred<DatasourceToolLease>();
  const gate = deferred();
  const result = connection.withTool(project.id, tool, new AbortController().signal, async (lease) => {
    await lease.call({});
    entered.resolve(lease);
    await gate.promise;
    return 'verified';
  });
  const completion = result.then((value) => ({ value }), (error: unknown) => ({ error }));
  const lease = await entered.promise;
  try {
    if (change === 'disable and re-enable') {
      await plugins.setPluginEnabled({ id: 'kimi-datasource', enabled: false });
      await plugins.setPluginEnabled({ id: 'kimi-datasource', enabled: true });
    } else if (change === 'reload') {
      await plugins.reloadPlugins();
    } else {
      await app.accessor.get(IMcpConfigStore).add({ name: 'plugin-kimi-datasource:data', transport: 'http', url: server.url });
    }
    gate.resolve();
    expect(await completion).toMatchObject({ error: expect.objectContaining({ message: 'Kimi Datasource configuration changed' }) });
    expect(lease.signal.aborted).toBe(true);
    await expect(lease.call({})).rejects.toThrow('Kimi Datasource configuration changed');
    expect(server.requests.filter((request) => request.rpcMethods.includes('tools/call'))).toHaveLength(1);
  } finally {
    gate.resolve();
    await completion;
  }
});

it('does not allow a retained tool lease to outlive its authorized operation', async () => {
  const { tool, server, root, plugins, project, trust, connection } = await setupPlugin();
  await trust.trust();
  await plugins.installPlugin({ source: root });
  const lease = await connection.withTool(project.id, tool, new AbortController().signal, async (active) => {
    await active.call({});
    return active;
  });
  await expect(lease.call({})).rejects.toThrow(/lease ended/u);
  expect(server.requests.filter((request) => request.rpcMethods.includes('tools/call'))).toHaveLength(1);
});
