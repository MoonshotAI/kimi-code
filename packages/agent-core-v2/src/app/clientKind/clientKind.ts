export const CLIENT_KINDS = ['cli', 'vscode', 'acp', 'desktop'] as const;

export type ClientKind = (typeof CLIENT_KINDS)[number];

const NON_DESKTOP_CLIENT_KINDS: readonly ClientKind[] = ['cli', 'vscode', 'acp'];

export function initialVisibility(clientKind: ClientKind | undefined): readonly ClientKind[] | undefined {
  return clientKind === undefined || clientKind === 'desktop' ? undefined : NON_DESKTOP_CLIENT_KINDS;
}

export function isVisibleToClient(
  visibility: readonly ClientKind[] | undefined,
  clientKind: ClientKind | undefined,
): boolean {
  if (visibility === undefined || clientKind === undefined) return true;
  return visibility.includes(clientKind);
}

export function isClientKind(value: unknown): value is ClientKind {
  return value === 'cli' || value === 'vscode' || value === 'acp' || value === 'desktop';
}

export function parseClientKind(value: unknown): ClientKind | undefined {
  return isClientKind(value) ? value : undefined;
}

export function parseVisibility(value: unknown): readonly ClientKind[] | undefined {
  if (!Array.isArray(value)) return undefined;
  const kinds = [...new Set(value.filter(isClientKind))];
  return kinds.length === 0 ? undefined : kinds;
}
