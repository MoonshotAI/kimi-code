export function itemProjectLabel(
  entry: { projectId?: string; projectDir?: string },
  projectNameOf?: (projectId: string | undefined) => string | undefined,
): string {
  const segments = (entry.projectDir ?? '').split(/[/\\]/).filter(Boolean);
  const folder = segments[segments.length - 1];
  if (folder !== undefined && folder !== '') return folder;
  const fromStore = projectNameOf?.(entry.projectId);
  if (fromStore !== undefined && fromStore !== '') return fromStore;
  return entry.projectId ?? '';
}

export function matchesItemQuery(query: string, fields: readonly (string | undefined)[]): boolean {
  if (query === '') return true;
  return fields.some((value) => (value ?? '').toLocaleLowerCase().includes(query));
}

export function customScopeNames(
  entries: readonly { name: string; source: string; scope: string; enabled: boolean }[],
  scope: 'global' | 'project',
  options: { enabledOnly?: boolean } = {},
): ReadonlySet<string> {
  const enabledOnly = options.enabledOnly ?? true;
  return new Set(
    entries
      .filter((entry) =>
        entry.source === 'custom' &&
        entry.scope === scope &&
        (!enabledOnly || entry.enabled),
      )
      .map((entry) => entry.name),
  );
}

export function skillEntryKey(entry: {
  source: string;
  scope: string;
  projectId?: string;
  plugin?: { id: string };
  path?: string;
  name: string;
}): string {
  return [entry.source, entry.scope, entry.projectId ?? '', entry.plugin?.id ?? '', entry.path ?? entry.name].join(':');
}
