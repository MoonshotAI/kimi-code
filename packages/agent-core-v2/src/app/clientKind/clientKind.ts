export const CLIENT_KINDS = ['desktop', 'desktop/rc', 'cli', 'cli/web', 'cli/rc', 'vscode', 'acp'] as const;

export type ClientKind = (typeof CLIENT_KINDS)[number];

export const VISIBILITY_CLIENT_KINDS = ['desktop', 'cli', 'vscode', 'acp'] as const;

export type VisibilityClientKind = (typeof VISIBILITY_CLIENT_KINDS)[number];

export const IMPORTABLE_CLIENT_KINDS = ['cli'] as const satisfies readonly ClientKind[];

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

/**
 * The stored visibility of a Tower Project chat, and of a folder that only holds such chats. Releases without
 * Tower Projects list by visibility and would show these as ordinary sessions. The mark must be a kind they
 * know: they drop unknown kinds and read an empty list as "visible to all".
 */
export const PROJECT_CHAT_VISIBILITY: readonly VisibilityClientKind[] = ['acp'];

/** Where this version lists project chats, whatever is stored. */
export const PROJECT_CHAT_CLIENTS: readonly VisibilityClientKind[] = ['desktop', 'cli'];

export interface VisibilityFields {
  readonly clientKind?: ClientKind;
  readonly visibility?: readonly VisibilityClientKind[];
  readonly kimiProjectId?: string;
}

/** Whether the project chat mark is stored. Nothing else hides what another client than ACP has created. */
export function hasProjectChatMark(fields: VisibilityFields): boolean {
  return (
    fields.clientKind !== 'acp' &&
    visibilityMask(fields.visibility) === visibilityMask(PROJECT_CHAT_VISIBILITY)
  );
}

/** Older releases drop the project id from the index rows they write, so the mark counts too. */
export function isProjectChat(fields: VisibilityFields): boolean {
  return fields.kimiProjectId !== undefined || hasProjectChatMark(fields);
}

/** Whether a project chat has lost its project id that way: the session file still has it. */
export function lostProjectId(fields: VisibilityFields): boolean {
  return fields.kimiProjectId === undefined && hasProjectChatMark(fields);
}

/** The visibility to filter by and to show: every reader in this version uses it instead of the stored one. */
export function listedVisibility(fields: VisibilityFields): readonly VisibilityClientKind[] | undefined {
  return isProjectChat(fields) ? PROJECT_CHAT_CLIENTS : fields.visibility;
}

/** The visibility to store with `next`, which replaces `previous`. */
export function storedVisibility(
  next: VisibilityFields,
  previous?: VisibilityFields,
): readonly VisibilityClientKind[] | undefined {
  if (next.kimiProjectId !== undefined) return PROJECT_CHAT_VISIBILITY;
  return previous?.kimiProjectId === undefined ? next.visibility : initialVisibility(next.clientKind);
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

export function parseClientKind(value: unknown): ClientKind | undefined {
  return isClientKind(value) ? value : undefined;
}

export function parseVisibility(value: unknown): readonly VisibilityClientKind[] | undefined {
  if (!Array.isArray(value)) return undefined;
  const kinds = [...new Set(value.filter(isVisibilityClientKind))];
  return kinds.length === 0 ? undefined : kinds;
}
