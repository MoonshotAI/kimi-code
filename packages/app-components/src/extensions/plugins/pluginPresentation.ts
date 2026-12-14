import type { PluginViewModel } from '@moonshot-ai/app-client/composables';

export function matchesPluginSearch(row: PluginViewModel, search: string): boolean {
  const query = search.trim().toLocaleLowerCase();
  if (query === '') return true;
  return [row.displayName, row.shortDescription ?? '']
    .some((value) => value.toLocaleLowerCase().includes(query));
}
