import { shallowReactive } from 'vue';
import type { AppPluginSummary } from '../../../core/api';
import { getClientApi } from '../../client/api';
import { formatPluginVersion } from './pluginPresentation';
import { showRetryToast, showSuccessToast } from './retryToast';
import type { PluginsShelfState } from './usePlugins';

export function pluginSourceAction(state: PluginsShelfState, plugin?: AppPluginSummary) {
  if (!plugin?.originalSource || plugin.managed || plugin.origin === 'marketplace' || plugin.catalogId) return;
  const fromCustomMarket = state.customMarketplaces?.some((market) => market.entries.some((entry) =>
    entry.id.toLowerCase() === plugin.id.toLowerCase() && entry.installSource === plugin.originalSource,
  ));
  if (fromCustomMarket) return;
  if (plugin.source === 'local-path') return 'reload';
  if (plugin.canCheckUpdates) return 'check';
}

function installationKey(plugin: AppPluginSummary): string {
  return JSON.stringify([plugin.originalSource, plugin.version, plugin.installedAt, plugin.updatedAt]);
}

const candidates = shallowReactive(new Map<string, { key: string; version: string }>());
const checks = shallowReactive(new Map<string, Promise<string | undefined>>());

export function checkingPluginUpdate(id: string): boolean {
  return checks.has(id);
}

export function remoteUpdateVersion(state: PluginsShelfState, plugin: AppPluginSummary): string | undefined {
  const candidate = candidates.get(plugin.id);
  if (candidate && candidate.key === installationKey(plugin) && pluginSourceAction(state, plugin) === 'check') {
    return candidate.version;
  }
  return undefined;
}

export function forgetPluginUpdate(id: string): void {
  candidates.delete(id);
  checks.delete(id);
}

export function clearPluginUpdates(): void {
  candidates.clear();
  checks.clear();
}

function check(state: PluginsShelfState, plugin: AppPluginSummary): Promise<string | undefined> {
  const { id } = plugin;
  const pending = checks.get(id);
  if (pending) return pending;
  const key = installationKey(plugin);
  const request = getClientApi().checkPluginUpdate(id).then(({ version }) => {
    const current = state.installed.find((p) => p.id === id);
    if (checks.get(id) !== request || !current || installationKey(current) !== key) return;
    if (version) candidates.set(id, { key, version });
    else candidates.delete(id);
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
  const queue = state.installed.filter((plugin) => pluginSourceAction(state, plugin) === 'check');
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
