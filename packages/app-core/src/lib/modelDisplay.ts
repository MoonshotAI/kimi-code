
import type { AppModel, AppProvider } from '../api/types';
import { MANAGED_KIMI_CODE_PROVIDER_ID } from '../api/types';
import { effortLabel } from './modelThinking';

export function modelDisplayName(
  alias: string | undefined,
  models: readonly AppModel[] | undefined,
): string | undefined {
  if (alias === undefined || alias.length === 0) return undefined;
  const matched = models?.find((m) => m.id === alias) ?? models?.find((m) => m.model === alias);
  return (
    matched?.displayName ||
    matched?.model ||
    (alias.includes('/') ? alias.split('/').pop()! : alias)
  );
}

export function subagentEffortSuffix(effort: string | undefined): string | undefined {
  if (effort === undefined || effort.length === 0 || effort === 'off' || effort === 'on') {
    return undefined;
  }
  return effortLabel(effort);
}

export function providerDisplayName(
  providerId: string,
  t: (key: string) => string,
  providers?: readonly Pick<AppProvider, 'id' | 'displayName'>[],
): string {
  const displayName = providers?.find((provider) => provider.id === providerId)?.displayName;
  if (displayName !== undefined && displayName !== '') return displayName;
  return providerId === MANAGED_KIMI_CODE_PROVIDER_ID ? t('providers.kimiSubscription') : providerId;
}

export function groupModelsByProvider<T extends { id: string; label: string; provider: string }>(
  options: readonly T[],
  t: (key: string) => string,
  providers?: readonly Pick<AppProvider, 'id' | 'displayName'>[],
): Array<{ provider: string; options: T[] }> {
  const map = new Map<string, T[]>();
  for (const provider of providers ?? []) {
    if (provider.id.length > 0 && !map.has(provider.id)) map.set(provider.id, []);
  }
  for (const option of options) {
    const list = map.get(option.provider) ?? [];
    list.push(option);
    map.set(option.provider, list);
  }
  for (const list of map.values()) {
    list.sort((a, b) => a.label.localeCompare(b.label));
  }
  return Array.from(map.entries())
    .toSorted(([a], [b]) => {
      if (a === MANAGED_KIMI_CODE_PROVIDER_ID) return b === MANAGED_KIMI_CODE_PROVIDER_ID ? 0 : -1;
      if (b === MANAGED_KIMI_CODE_PROVIDER_ID) return 1;
      return providerDisplayName(a, t, providers).localeCompare(providerDisplayName(b, t, providers));
    })
    .map(([provider, groupOptions]) => ({ provider, options: groupOptions }));
}

export function providerRegistryHost(url: string): string {
  try {
    return new URL(url).host;
  } catch {
    return url;
  }
}
