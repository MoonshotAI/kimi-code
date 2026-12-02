import { describe, expect, it } from 'vitest';
import type { AppMcpManagedServer } from '@moonshot-ai/app-core/api';
import {
  applyProbeResult,
  buildConfigFromForm,
  formValuesFromServer,
  parseCommandLine,
  toMcpServerView,
  type McpServerFormValues,
} from '../../src/renderer/components/settings/mcpModel';

function managed(overrides: Partial<AppMcpManagedServer> = {}): AppMcpManagedServer {
  return {
    name: 'docs',
    config: {
      transport: 'stdio',
      command: 'npx',
      args: ['-y', '@example/docs-mcp'],
      envKeys: ['DOCS_TOKEN'],
    },
    source: 'global',
    origin: '/home/user/.kimi-code/mcp.json',
    mutable: true,
    definitionLayer: 'user',
    ...overrides,
  };
}

describe('toMcpServerView', () => {
  it('marks disabled entries without leaking runtime tools or errors', () => {
    const view = toMcpServerView(
      managed({ config: { transport: 'stdio', command: 'npx', enabled: false } }),
      {
        name: 'docs',
        transport: 'stdio',
        status: 'connected',
        toolCount: 1,
        tools: [{ name: 'search', description: 'Search docs' }],
      },
    );
    expect(view.enabled).toBe(false);
    expect(view.status).toBe('disabled');
    expect(view.tools).toEqual([]);
    expect(view.target).toBe('npx');
  });

  it('groups project layers separately and makes plugin entries read-only', () => {
    const repo = toMcpServerView(
      managed({ definitionLayer: 'project-root', mutable: false, origin: '/repo/.mcp.json' }),
    );
    expect(repo.scope).toBe('project');
    expect(repo.sourcePath).toBe('.mcp.json');
    expect(repo.toggleable).toBe(true);
    expect(repo.editable).toBe(false);
    expect(repo.removable).toBe(false);

    const plugin = toMcpServerView(
      managed({
        source: 'plugin',
        definitionLayer: 'plugin',
        mutable: false,
        origin: 'demo-plugin',
        plugin: { id: 'demo-plugin', name: 'docs' },
      }),
    );
    expect(plugin.toggleable).toBe(false);
    expect(plugin.editable).toBe(false);
    expect(plugin.removable).toBe(false);
  });

  it('shows redacted env keys without exposing secret values in the view', () => {
    const view = toMcpServerView(
      managed({
        source: 'plugin',
        definitionLayer: 'plugin',
        mutable: false,
        config: {
          transport: 'stdio',
          command: 'docs-mcp',
          envKeys: ['DOCS_TOKEN'],
        },
      }),
    );
    expect(view.envKeys).toEqual(['DOCS_TOKEN']);
    expect(JSON.stringify(view)).not.toContain('"env":');
  });
});

describe('applyProbeResult', () => {
  it('updates status and tools from a real probe while leaving disabled entries alone', () => {
    const idle = toMcpServerView(managed());
    expect(idle.status).toBe('idle');

    const connected = applyProbeResult(idle, {
      success: true,
      output: 'ok',
      status: 'connected',
      tools: [{ name: 'search', description: 'Search docs' }],
    });
    expect(connected.status).toBe('connected');
    expect(connected.tools).toHaveLength(1);

    const disabled = toMcpServerView(
      managed({ config: { transport: 'stdio', command: 'npx', enabled: false } }),
    );
    expect(applyProbeResult(disabled, { success: true, output: 'ok' })).toBe(disabled);
  });
});

describe('form mapping', () => {
  it('parses command lines and round-trips stdio form values', () => {
    expect(parseCommandLine('  npx -y   @example/mcp  ')).toEqual({
      command: 'npx',
      args: ['-y', '@example/mcp'],
    });

    const values = formValuesFromServer(toMcpServerView(managed()));
    expect(values.commandLine).toBe('npx -y @example/docs-mcp');

    const config = buildConfigFromForm({
      ...values,
      envKey: 'NEW_KEY',
      envValue: 'new-value',
      deferred: false,
    });
    expect(config).toEqual({
      transport: 'stdio',
      command: 'npx',
      args: ['-y', '@example/docs-mcp'],
      env: { NEW_KEY: 'new-value' },
      cwd: undefined,
      enabled: undefined,
      deferred: false,
      startupTimeoutMs: undefined,
      toolTimeoutMs: undefined,
      enabledTools: undefined,
      disabledTools: undefined,
    });
  });

  it('preserves existing secrets, headers, and timeouts when editing a server', () => {
    const values: McpServerFormValues = {
      name: 'remote',
      transport: 'http',
      commandLine: '',
      url: ' https://example.com/mcp ',
      scope: 'user',
      envKey: '',
      envValue: '',
      deferred: true,
    };
    const config = buildConfigFromForm(values, {
      transport: 'http',
      url: 'https://old.example.com/mcp',
      headers: { Authorization: 'Bearer secret' },
      bearerTokenEnvVar: 'MCP_TOKEN',
      enabled: false,
      toolTimeoutMs: 30_000,
    });

    expect(config).toMatchObject({
      transport: 'http',
      url: 'https://example.com/mcp',
      headers: { Authorization: 'Bearer secret' },
      bearerTokenEnvVar: 'MCP_TOKEN',
      enabled: false,
      toolTimeoutMs: 30_000,
    });
  });
});
