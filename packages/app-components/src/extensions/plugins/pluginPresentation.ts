import type { PluginViewModel } from '@moonshot-ai/app-client/composables';

export function matchesPluginSearch(row: PluginViewModel, search: string): boolean {
  const query = search.trim().toLocaleLowerCase();
  if (query === '') return true;
  return [row.displayName, row.shortDescription ?? '']
    .some((value) => value.toLocaleLowerCase().includes(query));
}

export function formatPluginVersion(version: string): string {
  return /^\d/.test(version) ? `v${version}` : version;
}

export function pluginErrorDetails(row: PluginViewModel): string {
  return (row.installedPlugin?.diagnostics ?? [])
    .filter((diagnostic) => diagnostic.severity === 'error')
    .map((diagnostic) => diagnostic.message)
    .join('\n');
}
