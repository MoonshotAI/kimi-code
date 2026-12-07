export const CLIENT_KINDS = ['desktop', 'desktop/rc', 'cli', 'cli/web', 'cli/rc', 'vscode', 'acp'] as const;

export type ClientKind = (typeof CLIENT_KINDS)[number];

export const VISIBILITY_CLIENT_KINDS = ['desktop', 'cli', 'vscode', 'acp'] as const;

export type VisibilityClientKind = (typeof VISIBILITY_CLIENT_KINDS)[number];

export const IMPORTABLE_CLIENT_KINDS = ['cli'] as const satisfies readonly ClientKind[];

export type ImportableClientKind = (typeof IMPORTABLE_CLIENT_KINDS)[number];

export function initialVisibility(
  clientKind: ClientKind | undefined,
): readonly VisibilityClientKind[] | undefined {
  switch (clientKind) {
    case undefined:
      return undefined;
    case 'desktop':
    case 'desktop/rc':
    case 'cli/web':
    case 'cli/rc':
      return ['desktop', 'cli'];
    case 'cli':
      return ['cli'];
    case 'vscode':
      return ['vscode'];
    case 'acp':
      return ['acp'];
  }
}

export function resolveKapClientKind(
  hostKind: ClientKind | undefined,
  accessChannel: string | undefined,
): ClientKind | undefined {
  const isRc = accessChannel === 'rc';
  if (hostKind === 'desktop') return isRc ? 'desktop/rc' : 'desktop';
  if (hostKind === 'cli') return isRc ? 'cli/rc' : 'cli/web';
  return hostKind;
}

export function visibilityClientKind(
  clientKind: ClientKind | undefined,
): VisibilityClientKind | undefined {
  switch (clientKind) {
    case undefined:
      return undefined;
    case 'desktop':
    case 'desktop/rc':
      return 'desktop';
    case 'cli':
    case 'cli/web':
    case 'cli/rc':
      return 'cli';
    case 'vscode':
      return 'vscode';
    case 'acp':
      return 'acp';
  }
}

export function isVisibleToClient(
  visibility: readonly VisibilityClientKind[] | undefined,
  clientKind: VisibilityClientKind | undefined,
): boolean {
  if (visibility === undefined || clientKind === undefined) return true;
  return visibility.includes(clientKind);
}

export function visibilityBit(clientKind: VisibilityClientKind): number {
  switch (clientKind) {
    case 'desktop':
      return 1;
    case 'cli':
      return 2;
    case 'vscode':
      return 4;
    case 'acp':
      return 8;
  }
}

export function visibilityMask(visibility: readonly VisibilityClientKind[] | undefined): number {
  if (visibility === undefined) return 0;
  let mask = 0;
  for (const kind of visibility) mask |= visibilityBit(kind);
  return mask;
}

export function visibilityFromMask(mask: number): readonly VisibilityClientKind[] | undefined {
  if (mask === 0) return undefined;
  const kinds = VISIBILITY_CLIENT_KINDS.filter((kind) => (mask & visibilityBit(kind)) !== 0);
  return kinds.length === 0 ? undefined : kinds;
}

export function isClientKind(value: unknown): value is ClientKind {
  return typeof value === 'string' && (CLIENT_KINDS as readonly string[]).includes(value);
}

export function isVisibilityClientKind(value: unknown): value is VisibilityClientKind {
  return typeof value === 'string' && (VISIBILITY_CLIENT_KINDS as readonly string[]).includes(value);
}

export function isImportableClientKind(value: unknown): value is ImportableClientKind {
  return typeof value === 'string' && (IMPORTABLE_CLIENT_KINDS as readonly string[]).includes(value);
}

export function parseClientKind(value: unknown): ClientKind | undefined {
  return isClientKind(value) ? value : undefined;
}

export function parseVisibility(value: unknown): readonly VisibilityClientKind[] | undefined {
  if (!Array.isArray(value)) return undefined;
  const kinds = [...new Set(value.filter(isVisibilityClientKind))];
  return kinds.length === 0 ? undefined : kinds;
}
