export function extensionProjectLabel(
  entry: { projectId?: string; projectDir?: string },
  projectNameOf?: (projectId: string | undefined) => string | undefined,
): string {
  const fromStore = projectNameOf?.(entry.projectId);
  if (fromStore !== undefined && fromStore !== '') return fromStore;
  const dir = entry.projectDir ?? '';
  const segments = dir.split(/[/\\]/).filter(Boolean);
  return segments[segments.length - 1] ?? entry.projectId ?? '';
}

export function matchesExtensionQuery(query: string, fields: readonly (string | undefined)[]): boolean {
  if (query === '') return true;
  return fields.some((value) => (value ?? '').toLocaleLowerCase().includes(query));
}
