import { shallowReactive } from 'vue';
import type { AppCustomPluginMarketplace, AppPluginSummary } from '../../../core/api';
import { isPluginVersionAhead } from '../../../core/lib';
import { getClientApi } from '../../client/api';
import { formatPluginVersion } from './pluginPresentation';
import { showRetryToast, showSuccessToast } from './retryToast';
import type { PluginsShelfState } from './usePlugins';

function installationKey(plugin: AppPluginSummary): string {
  return JSON.stringify([plugin.originalSource, plugin.version, plugin.installedAt, plugin.updatedAt]);
}

interface UpdateCandidate {
  key: string;
  version: string;
  source: string;
  market?: { id: string; pluginId: string };
}

const candidates = shallowReactive(new Map<string, UpdateCandidate>());
const checks = shallowReactive(new Map<string, Promise<string | undefined>>());

function marketEntry(market: AppCustomPluginMarketplace, id: string) {
  return market.entries.find((entry) => entry.id.toLowerCase() === id.toLowerCase());
}

function sourceOf(state: PluginsShelfState, plugin: AppPluginSummary) {
  if (plugin.managed) return;
  if (plugin.catalogId || plugin.origin === 'marketplace' ||
    (plugin.origin === 'unknown' && state.entries.some((entry) => entry.id === plugin.id))) {
    return { kind: 'catalog', id: plugin.catalogId ?? plugin.id } as const;
  }
  if (!plugin.originalSource) return;
  const previous = candidates.get(plugin.id);
  const known = previous && previous.key === installationKey(plugin) ? previous.market : undefined;
  const market = state.customMarketplaces?.find((item) => known
    ? item.id === known.id && item.pluginId === known.pluginId
    : marketEntry(item, plugin.id)?.installSource === plugin.originalSource);
  if (market) return { kind: 'customMarket', market } as const;
  if (plugin.state === 'error') return { kind: 'restore' } as const;
  if (plugin.source === 'local-path') return { kind: 'local' } as const;
  if (plugin.canCheckUpdates) return { kind: 'remote', source: plugin.originalSource } as const;
}

export function canRestorePlugin(state: PluginsShelfState, plugin?: AppPluginSummary): boolean {
  return plugin?.state === 'error' && sourceOf(state, plugin)?.kind === 'restore';
}

export function pluginSourceAction(state: PluginsShelfState, plugin?: AppPluginSummary) {
  if (!plugin || plugin.state === 'error') return;
  const source = sourceOf(state, plugin);
  if (source?.kind === 'local') return 'reload';
  if (source) return 'check';
}

export function checkingPluginUpdate(id: string): boolean {
  return checks.has(id);
}

export function remoteUpdate(state: PluginsShelfState, plugin: AppPluginSummary) {
  if (plugin.state === 'error' || plugin.managed) return;
  const source = sourceOf(state, plugin);
  if (source?.kind === 'customMarket') {
    const entry = marketEntry(source.market, plugin.id);
    if (entry && isPluginVersionAhead(entry.version, plugin.version)) {
      return { customInstallSource: entry.installSource, customVersion: entry.version, customMarketplaceId: source.market.id };
    }
  }
  const candidate = candidates.get(plugin.id);
  if (source?.kind === 'remote' && candidate && !candidate.market && candidate.key === installationKey(plugin)) {
    return { customInstallSource: candidate.source, customVersion: candidate.version };
  }
}

export function forgetPluginUpdate(id: string): void {
  candidates.delete(id);
  checks.delete(id);
}

export function clearPluginUpdates(): void {
  candidates.clear();
  checks.clear();
}

async function queryUpdate(state: PluginsShelfState, plugin: AppPluginSummary) {
  const source = sourceOf(state, plugin);
  const api = getClientApi();
  if (source?.kind === 'catalog') {
    const entries = await api.listPluginMarketplace();
    const entry = entries.find((item) => item.id === source.id);
    if (!entry?.version) throw new Error('Marketplace version unavailable');
    return { kind: 'catalog', entry, version: entry.updateAvailable ? entry.version : undefined } as const;
  }
  if (source?.kind === 'customMarket') {
    const markets = await api.listCustomPluginMarketplaces?.();
    const market = markets?.find((item) => item.id === source.market.id && item.pluginId === source.market.pluginId);
    const entry = market && marketEntry(market, plugin.id);
    if (!market || market.error || !entry?.version) throw new Error('Custom marketplace version unavailable');
    return {
      kind: 'customMarket', market, source: entry.installSource,
      version: isPluginVersionAhead(entry.version, plugin.version) ? entry.version : undefined,
    } as const;
  }
  if (source?.kind !== 'remote') throw new Error('Plugin source unavailable');
  const { version } = await api.checkPluginUpdate(plugin.id);
  return { ...source, version };
}

function check(state: PluginsShelfState, plugin: AppPluginSummary): Promise<string | undefined> {
  const { id } = plugin;
  const pending = checks.get(id);
  if (pending) return pending;
  const key = installationKey(plugin);
  const request = queryUpdate(state, plugin).then((result) => {
    const current = state.installed.find((p) => p.id === id);
    if (checks.get(id) !== request || !current || installationKey(current) !== key) return;
    const { version } = result;
    if (result.kind === 'catalog') {
      const index = state.entries.findIndex((entry) => entry.id === result.entry.id);
      if (index < 0) state.entries.push(result.entry);
      else state.entries[index] = result.entry;
    } else {
      const market = result.kind === 'customMarket' ? result.market : undefined;
      if (market) {
        state.customMarketplaces = state.customMarketplaces?.map((item) =>
          item.id === market.id && item.pluginId === market.pluginId ? market : item,
        );
      }
      if (version) {
        candidates.set(id, {
          key, version, source: result.source,
          market: market && { id: market.id, pluginId: market.pluginId },
        });
      } else {
        candidates.delete(id);
      }
    }
    return version;
  }).finally(() => {
    if (checks.get(id) === request) checks.delete(id);
  });
  checks.set(id, request);
  return request;
}

export async function checkPluginSourceUpdate(
  state: PluginsShelfState,
  plugin: AppPluginSummary,
  t: (key: string, params?: Record<string, string>) => string,
): Promise<void> {
  const key = installationKey(plugin);
  const current = () => state.installed.some((p) => p.id === plugin.id && installationKey(p) === key);
  if (checkingPluginUpdate(plugin.id) || !current()) return;
  try {
    const version = await check(state, plugin);
    if (!current()) return;
    showSuccessToast(version
      ? t('plugins.updateFound', { version: formatPluginVersion(version) })
      : t('plugins.upToDate'));
  } catch {
    if (!current()) return;
    showRetryToast(t('plugins.checkUpdateFailed'), t('plugins.retry'), () => checkPluginSourceUpdate(state, plugin, t));
  }
}

export async function checkRemotePluginUpdates(state: PluginsShelfState): Promise<void> {
  const queue = state.installed.filter((plugin) => sourceOf(state, plugin)?.kind === 'remote');
  let failed = false;
  async function worker(): Promise<void> {
    for (let plugin = queue.pop(); plugin; plugin = queue.pop()) {
      try {
        await check(state, plugin);
      } catch {
        failed = true;
      }
    }
  }
  await Promise.all(Array.from({ length: Math.min(queue.length, 3) }, worker));
  if (failed) throw new Error('Plugin update check failed');
}
