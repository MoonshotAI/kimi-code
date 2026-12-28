import type { AppMcpEntry, AppMcpEntryConfig, AppMcpEntryTransport } from '../../../core/api';
import type { SameNameCompareEntry } from '../plugins/pluginPresentation';

type Translate = (key: string, params?: Record<string, unknown>) => string;

export interface McpOverwritePair {
  incoming: { name: string; transport: AppMcpEntryTransport; summary: string };
  existing?: AppMcpEntry;
}

export function mcpTransportLabel(transport: AppMcpEntryTransport, t: Translate): string {
  if (transport === 'stdio') return t('plugins.mcp.transportStdio');
  if (transport === 'sse') return t('plugins.mcp.transportSse');
  return t('plugins.mcp.transportHttp');
}

export function summarizeMcpConfig(entry: AppMcpEntryConfig, transport: AppMcpEntryTransport): string {
  if (transport === 'stdio') {
    const command = typeof entry['command'] === 'string' ? entry['command'] : '';
    const args = Array.isArray(entry['args'])
      ? entry['args'].filter((arg): arg is string => typeof arg === 'string')
      : [];
    return [command, ...args].filter((part) => part !== '').join(' ');
  }
  return typeof entry['url'] === 'string' ? entry['url'] : '';
}

export function formatMcpCompareMeta(
  side: { transport?: AppMcpEntryTransport; summary?: string },
  t: Translate,
): string {
  const params = {
    scope: t('plugins.scopeGlobal'),
    source: t('settings.plugins.custom'),
    ...(side.transport === undefined ? {} : { transport: mcpTransportLabel(side.transport, t) }),
  };
  if (side.transport === undefined) return t('plugins.mcp.compareMetaBase', params);
  if (side.summary === undefined || side.summary === '') return t('plugins.mcp.compareMetaTransport', params);
  return t('plugins.mcp.compareMetaSummary', { ...params, summary: side.summary });
}

export function mcpOverwriteItems(pairs: readonly McpOverwritePair[], t: Translate): SameNameCompareEntry[] {
  const incomingLabel = t('plugins.mcp.overwriteIncoming');
  const existingLabel = t('plugins.mcp.overwriteExisting');
  return pairs.flatMap((pair) => [
    {
      label: incomingLabel,
      name: pair.incoming.name,
      meta: formatMcpCompareMeta(pair.incoming, t),
      icon: 'mcp' as const,
    },
    {
      label: existingLabel,
      name: pair.existing?.name ?? pair.incoming.name,
      meta: formatMcpCompareMeta(pair.existing ?? {}, t),
      icon: 'mcp' as const,
    },
  ]);
}
