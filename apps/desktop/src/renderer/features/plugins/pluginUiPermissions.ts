import type { IconName } from '../../ui/icons/icons';
import type {
  AppPluginCapabilities,
  AppPluginPermissionScope,
  AppPluginSandboxPermission,
  AppPluginSummary,
  AppPluginUiManifest,
  AppPluginUiPermissions,
} from '../../core/api';

export interface PluginHumanSummaryItem {
  key: string;
  label: string;
  icon: IconName;
  code?: string;
  title?: string;
}

export type PluginUiSlotDescriptors = Pick<
  AppPluginUiManifest,
  'pages' | 'panels' | 'sessionCards' | 'selectionActions' | 'marketplaces'
>;

export interface PluginExtraCapabilitiesInput {
  skillCount?: number;
  mcpServerCount?: number;
  commandCount?: number;
  staticAgentCount?: number;
  hookCount?: number;
  hasBackend?: boolean;
  remoteMcpNames?: readonly string[];
}

type TranslateFn = (key: string, params?: Record<string, unknown>) => string;

const HTTP_SOURCE_RE = /^https?:\/\//i;
const SSH_GIT_RE = /^git@([^:]+):(.+)$/i;
const HOME_PREFIX_RE = /^(?:\/Users\/|\/home\/|[A-Za-z]:\\Users\\)[^/\\]+(?=[/\\]|$)/;

export function formatPluginBytes(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return '0 B';
  if (bytes < 1024) return `${Math.round(bytes)} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
}

export function formatPluginSourceLabel(
  rawSource: string | undefined,
): { label: string; title?: string } | null {
  const trimmed = rawSource?.trim();
  if (!trimmed) return null;
  if (HTTP_SOURCE_RE.test(trimmed)) {
    try {
      const parsed = new URL(trimmed);
      return { label: parsed.host, title: trimmed };
    } catch {
      return { label: trimmed, title: trimmed };
    }
  }
  const sshMatch = SSH_GIT_RE.exec(trimmed);
  if (sshMatch !== null) {
    const repoPath = sshMatch[2]!.replace(/\.git(?=#|$)/i, '');
    return { label: `${sshMatch[1]}/${repoPath}`, title: trimmed };
  }
  if (trimmed.startsWith('/') || trimmed.startsWith('~') || /^[A-Za-z]:[\\/]/.test(trimmed)) {
    return { label: trimmed.replace(HOME_PREFIX_RE, '~'), title: trimmed };
  }
  return { label: trimmed };
}

export function extractExtraCapabilitiesFromPreview(
  preview: AppPluginCapabilities | null | undefined,
  existing?: AppPluginSummary,
): PluginExtraCapabilitiesInput | undefined {
  if (!preview) return undefined;
  const incomingHooks = preview.target?.hookCount ?? preview.hooks?.length ?? 0;
  const addedHooks =
    existing === undefined ? incomingHooks : Math.max(0, incomingHooks - existing.hookCount);
  const hasAddedBackend =
    (preview.backend !== undefined || preview.target?.hasBackend === true) &&
    (existing === undefined || existing.hasBackend !== true);
  const remoteServers =
    existing === undefined || preview.mcpServers.length > existing.mcpServerCount
      ? preview.mcpServers
          .filter((server) => server.transport !== 'stdio')
          .map((server) => server.displayName || server.name)
      : [];
  return {
    skillCount: existing === undefined ? preview.skills.length : 0,
    mcpServerCount: existing === undefined ? preview.mcpServers.length : 0,
    staticAgentCount: existing === undefined ? (preview.staticAgents?.length ?? 0) : 0,
    hookCount: addedHooks,
    hasBackend: hasAddedBackend,
    remoteMcpNames: remoteServers,
  };
}

export function resolvePluginSummaryItemIcon(key: string): IconName {
  if (key.startsWith('slot:marketplace:')) return 'plugin';
  if (key.startsWith('network')) return 'globe';
  if (key.startsWith('mcp:')) return 'mcp';
  if (key.startsWith('backend:')) return 'terminal';
  if (key.startsWith('hooks:')) return 'sparkles';
  if (key === 'sandbox:media') return 'microphone';
  if (key.startsWith('sandbox:')) return 'external-link';
  if (key === 'scope:session') return 'message';
  if (key === 'scope:workspace') return 'folder';
  if (key === 'scope:hooks:register') return 'sparkles';
  if (key === 'scope:providers:register') return 'model';
  if (key === 'scope:plugins:manage') return 'plugin';
  return 'shield-question';
}

function normalizeDisplayHost(rawOrigin: string): string {
  const cleaned = rawOrigin.trim().replace(/\/\*$/, '').replace(/\/$/, '');
  const loopback = /^(?:https?:\/\/)?((?:127\.0\.0\.1|localhost):\S+)$/i.exec(cleaned);
  if (loopback !== null) return loopback[1]!.toLowerCase();
  const wildcard = /^https?:\/\/(\*\.[A-Za-z0-9.-]+(?::\d+)?)$/i.exec(cleaned);
  if (wildcard !== null) return wildcard[1]!.toLowerCase();
  try {
    return new URL(cleaned).host.toLowerCase();
  } catch {
    return cleaned.replace(/^https?:\/\//i, '');
  }
}

export function buildPluginEntryOverview(input: {
  permissions?: AppPluginUiPermissions;
  ui?: PluginUiSlotDescriptors;
  extra?: PluginExtraCapabilitiesInput;
  t: TranslateFn;
}): string[] {
  const { permissions, ui, extra, t } = input;
  const scopes = new Set<AppPluginPermissionScope>(permissions?.scopes ?? []);
  const entries: string[] = [];

  if ((ui?.pages?.length ?? 0) > 0) {
    entries.push(t('settings.plugins.entryPages'));
  }
  if ((ui?.panels?.length ?? 0) > 0) {
    entries.push(t('settings.plugins.entryPanels'));
  }
  if ((ui?.sessionCards?.length ?? 0) > 0) {
    entries.push(t('settings.plugins.entrySessionCards'));
  }
  if (scopes.has('commands:register') || (extra?.commandCount ?? 0) > 0) {
    entries.push(t('settings.plugins.entryCommands'));
  }
  if (scopes.has('mentions:register')) {
    entries.push(t('settings.plugins.entryMentions'));
  }
  if (
    scopes.has('tools:register') ||
    (extra?.skillCount ?? 0) > 0 ||
    (extra?.mcpServerCount ?? 0) > 0 ||
    (extra?.staticAgentCount ?? 0) > 0
  ) {
    entries.push(t('settings.plugins.entryAgentTools'));
  }
  if ((ui?.selectionActions?.length ?? 0) > 0) {
    entries.push(t('settings.plugins.entrySelectionActions'));
  }
  return entries;
}

function buildSandboxSummaryItems(
  sandbox: readonly AppPluginSandboxPermission[],
  t: TranslateFn,
): PluginHumanSummaryItem[] {
  if (sandbox.length === 0) return [];
  const set = new Set(sandbox);
  const out: PluginHumanSummaryItem[] = [];

  if (set.has('media')) {
    out.push({
      key: 'sandbox:media',
      label: t('settings.plugins.permMedia'),
      icon: 'microphone',
      code: 'media',
    });
  }

  const actions: string[] = [];
  const codes: string[] = [];
  if (set.has('clipboardRead') && set.has('clipboardWrite')) {
    actions.push(t('settings.plugins.permActionClipboardReadWrite'));
    codes.push('clipboardRead', 'clipboardWrite');
  } else if (set.has('clipboardRead')) {
    actions.push(t('settings.plugins.permActionClipboardRead'));
    codes.push('clipboardRead');
  } else if (set.has('clipboardWrite')) {
    actions.push(t('settings.plugins.permActionClipboardWrite'));
    codes.push('clipboardWrite');
  }
  if (set.has('downloads')) {
    actions.push(t('settings.plugins.permActionDownloads'));
    codes.push('downloads');
  }
  if (set.has('openExternal')) {
    actions.push(t('settings.plugins.permActionOpenExternal'));
    codes.push('openExternal');
  }

  if (actions.length > 0) {
    const separator = t('settings.plugins.listSeparator');
    const joined = actions.join(separator);
    const capitalized = joined.length > 0 ? joined[0]!.toUpperCase() + joined.slice(1) : joined;
    const icon: IconName =
      codes.length === 1 && (codes[0] === 'clipboardRead' || codes[0] === 'clipboardWrite')
        ? 'copy'
        : codes.length === 1 && codes[0] === 'downloads'
          ? 'download'
          : 'external-link';
    out.push({
      key: 'sandbox:actions',
      label: capitalized,
      icon,
      code: codes[0],
    });
  }

  return out;
}

export function buildPluginHumanSummaryItems(input: {
  permissions?: AppPluginUiPermissions;
  ui?: PluginUiSlotDescriptors;
  extra?: PluginExtraCapabilitiesInput;
  t: TranslateFn;
}): PluginHumanSummaryItem[] {
  const { permissions, ui, extra, t } = input;
  const items: PluginHumanSummaryItem[] = [];
  const scopes = new Set<AppPluginPermissionScope>(permissions?.scopes ?? []);

  const marketplaces = ui?.marketplaces ?? [];
  if (marketplaces.length > 0) {
    items.push({
      key: `slot:marketplace:${marketplaces.map((item) => item.id).join(',')}`,
      label: t('settings.plugins.contribMarketplaceSummary', {
        title: marketplaces.map((item) => item.title).join(t('settings.plugins.listSeparator')),
      }),
      icon: 'plugin',
      code: marketplaces[0]!.url,
      title: marketplaces.map((item) => item.url).join(', '),
    });
  }

  const hasSessionMutate = scopes.has('session:write') || scopes.has('session:interactions');
  if (hasSessionMutate || scopes.has('session:read')) {
    items.push({
      key: 'scope:session',
      label: hasSessionMutate
        ? t('settings.plugins.permGroupSessionReadWrite')
        : t('settings.plugins.permGroupSessionRead'),
      icon: 'message',
      code: scopes.has('session:write')
        ? 'session:write'
        : scopes.has('session:interactions')
          ? 'session:interactions'
          : 'session:read',
    });
  }

  const hasWorkspaceAny =
    scopes.has('workspace:read') ||
    scopes.has('workspace:files') ||
    scopes.has('workspace:git') ||
    scopes.has('workspace:sessions') ||
    scopes.has('workspace:all');
  if (hasWorkspaceAny) {
    const label = scopes.has('workspace:files')
      ? scopes.has('workspace:sessions') || scopes.has('workspace:all')
        ? t('settings.plugins.permGroupWorkspaceFilesAndSessions')
        : t('settings.plugins.permGroupWorkspaceFiles')
      : scopes.has('workspace:all')
        ? t('settings.plugins.permGroupWorkspaceAll')
        : scopes.has('workspace:sessions')
          ? t('settings.plugins.permGroupWorkspaceSessions')
          : t('settings.plugins.permGroupWorkspaceRead');
    const primaryCode = scopes.has('workspace:files')
      ? 'workspace:files'
      : scopes.has('workspace:all')
        ? 'workspace:all'
        : scopes.has('workspace:sessions')
          ? 'workspace:sessions'
          : scopes.has('workspace:git')
            ? 'workspace:git'
            : 'workspace:read';
    items.push({
      key: 'scope:workspace',
      label,
      icon: 'folder',
      code: primaryCode,
    });
  }

  const rawNetwork = permissions?.network ?? [];
  if (rawNetwork.length > 0) {
    const hosts: string[] = [];
    const seen = new Set<string>();
    for (const origin of rawNetwork) {
      const host = normalizeDisplayHost(origin);
      if (host && !seen.has(host)) {
        seen.add(host);
        hosts.push(host);
      }
    }
    if (hosts.length > 0) {
      items.push({
        key: 'network',
        label:
          hosts.length === 1
            ? t('settings.plugins.permGroupNetworkSingle', { host: hosts[0] })
            : t('settings.plugins.permGroupNetworkMultiple', { count: hosts.length }),
        icon: 'globe',
        code: rawNetwork[0],
        title: hosts.join(', '),
      });
    }
  }

  items.push(...buildSandboxSummaryItems(permissions?.sandbox ?? [], t));

  if (scopes.has('hooks:register')) {
    items.push({
      key: 'scope:hooks:register',
      label: t('settings.plugins.permScopeHooksRegister'),
      icon: 'sparkles',
      code: 'hooks:register',
    });
  }
  if (scopes.has('providers:register')) {
    items.push({
      key: 'scope:providers:register',
      label: t('settings.plugins.permScopeProvidersRegister'),
      icon: 'model',
      code: 'providers:register',
    });
  }
  if (scopes.has('plugins:manage')) {
    items.push({
      key: 'scope:plugins:manage',
      label: t('settings.plugins.permScopePluginsManage'),
      icon: 'plugin',
      code: 'plugins:manage',
    });
  }

  if (extra?.remoteMcpNames && extra.remoteMcpNames.length > 0) {
    items.push({
      key: 'mcp:remote',
      label: t('settings.plugins.extraRemoteMcpSummary', {
        names: extra.remoteMcpNames.join(t('settings.plugins.listSeparator')),
      }),
      icon: 'mcp',
      code: 'mcp',
    });
  }
  if (extra?.hasBackend) {
    items.push({
      key: 'backend:manifest',
      label: t('settings.plugins.extraLocalBackendSummary'),
      icon: 'terminal',
      code: 'backend',
    });
  }
  if ((extra?.hookCount ?? 0) > 0) {
    items.push({
      key: 'hooks:manifest',
      label: t('settings.plugins.extraLifecycleHooksSummary', { count: extra!.hookCount }),
      icon: 'sparkles',
      code: 'hooks',
    });
  }

  return items;
}
