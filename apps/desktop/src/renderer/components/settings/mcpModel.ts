import type {
  AppMcpDefinitionLayer,
  AppMcpManagedServer,
  AppMcpRuntimeEntry,
  AppMcpRuntimeStatus,
  AppMcpServerConfigData,
  AppMcpServerConfigInput,
  AppMcpServerTestResult,
  AppMcpToolSummary,
} from '@moonshot-ai/app-core/api';

export type McpViewStatus = AppMcpRuntimeStatus | 'idle';
export type McpScope = 'project' | 'global';

export interface McpServerView {
  readonly name: string;
  readonly scope: McpScope;
  readonly definitionLayer: AppMcpDefinitionLayer;
  readonly sourcePath: string;
  readonly origin: string;
  readonly enabled: boolean;
  readonly toggleable: boolean;
  readonly editable: boolean;
  readonly removable: boolean;
  readonly transport: 'stdio' | 'http' | 'sse';
  readonly target: string;
  readonly envKeys: readonly string[];
  readonly deferred?: boolean;
  readonly status: McpViewStatus;
  readonly tools: readonly AppMcpToolSummary[];
  readonly error?: string;
}

export function scopeOfLayer(layer: AppMcpDefinitionLayer | undefined): McpScope {
  return layer === 'project-root' || layer === 'workspace' ? 'project' : 'global';
}

export function displaySourcePath(server: AppMcpManagedServer): string {
  switch (server.definitionLayer) {
    case 'user':
      return '~/.kimi-code/mcp.json';
    case 'workspace':
      return '.kimi-code/mcp.json';
    case 'project-root':
      return '.mcp.json';
    case 'plugin':
      return server.plugin?.id ?? server.origin;
    case 'managed':
    case undefined:
      return server.origin;
    default:
      return server.origin;
  }
}

export function formatServerTarget(config: AppMcpServerConfigData): string {
  if (config.transport === 'stdio') {
    return [config.command, ...(config.args ?? [])].join(' ');
  }
  return config.url;
}

export function envKeysOf(config: AppMcpServerConfigData): readonly string[] {
  if (config.transport === 'stdio') {
    return config.envKeys ?? Object.keys(config.env ?? {});
  }
  return config.headerKeys ?? Object.keys(config.headers ?? {});
}

export function toMcpServerView(
  server: AppMcpManagedServer,
  runtime?: AppMcpRuntimeEntry,
): McpServerView {
  const layer = server.definitionLayer ?? (server.source === 'plugin' ? 'plugin' : 'user');
  const enabled = server.config.enabled !== false;
  const readOnly = layer === 'plugin' || layer === 'managed' || server.source === 'plugin';
  return {
    name: server.name,
    scope: scopeOfLayer(layer),
    definitionLayer: layer,
    sourcePath: displaySourcePath(server),
    origin: server.origin,
    enabled,
    toggleable: !readOnly,
    editable: server.mutable && layer === 'user',
    removable: server.mutable && layer === 'user',
    transport: server.config.transport,
    target: formatServerTarget(server.config),
    envKeys: envKeysOf(server.config),
    deferred: server.config.deferred,
    status: !enabled ? 'disabled' : runtime?.status ?? 'idle',
    tools: enabled ? runtime?.tools ?? [] : [],
    error: enabled ? runtime?.error : undefined,
  };
}

export function applyProbeResult(
  view: McpServerView,
  result: AppMcpServerTestResult,
): McpServerView {
  if (!view.enabled) return view;
  const status: McpViewStatus =
    result.status ?? (result.success ? 'connected' : result.output.includes('auth') ? 'needs-auth' : 'failed');
  return {
    ...view,
    status,
    tools: result.tools ?? view.tools,
    error: result.success ? undefined : result.output,
  };
}

export interface McpServerFormValues {
  name: string;
  transport: 'stdio' | 'http' | 'sse';
  commandLine: string;
  url: string;
  scope: 'user' | 'workspace';
  envKey: string;
  envValue: string;
  deferred: boolean;
}

export function parseCommandLine(input: string): { command: string; args: string[] } {
  const parts = input.trim().split(/\s+/).filter(Boolean);
  return { command: parts[0] ?? '', args: parts.slice(1) };
}

export function formValuesFromServer(server?: McpServerView): McpServerFormValues {
  if (server === undefined) {
    return {
      name: '',
      transport: 'stdio',
      commandLine: '',
      url: '',
      scope: 'user',
      envKey: '',
      envValue: '',
      deferred: true,
    };
  }
  return {
    name: server.name,
    transport: server.transport,
    commandLine: server.transport === 'stdio' ? server.target : '',
    url: server.transport === 'stdio' ? '' : server.target,
    scope: 'user',
    envKey: '',
    envValue: '',
    deferred: server.deferred ?? true,
  };
}

export function buildConfigFromForm(
  values: McpServerFormValues,
  existing?: AppMcpServerConfigData,
): AppMcpServerConfigInput {
  const common = {
    enabled: existing?.enabled,
    deferred: values.deferred,
    startupTimeoutMs: existing?.startupTimeoutMs,
    toolTimeoutMs: existing?.toolTimeoutMs,
    enabledTools: existing?.enabledTools,
    disabledTools: existing?.disabledTools,
  };
  if (values.transport === 'stdio') {
    const { command, args } = parseCommandLine(values.commandLine);
    const previousEnv = existing?.transport === 'stdio' ? existing.env : undefined;
    const env = { ...previousEnv };
    if (values.envKey.trim()) env[values.envKey.trim()] = values.envValue;
    return {
      transport: 'stdio',
      command,
      args,
      env: Object.keys(env).length > 0 ? env : undefined,
      cwd: existing?.transport === 'stdio' ? existing.cwd : undefined,
      ...common,
    };
  }
  const previousHeaders = existing !== undefined && existing.transport !== 'stdio' ? existing.headers : undefined;
  return {
    transport: values.transport,
    url: values.url.trim(),
    headers: previousHeaders,
    auth: existing !== undefined && existing.transport !== 'stdio' ? existing.auth : undefined,
    bearerTokenEnvVar:
      existing !== undefined && existing.transport !== 'stdio' ? existing.bearerTokenEnvVar : undefined,
    ...common,
  };
}
