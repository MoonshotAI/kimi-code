export const SURFACES = ['cli', 'vscode', 'acp', 'desktop'] as const;

export type Surface = (typeof SURFACES)[number];

const NON_DESKTOP_SURFACES: readonly Surface[] = ['cli', 'vscode', 'acp'];

export function initialVisibility(surface: Surface | undefined): readonly Surface[] | undefined {
  return surface === undefined || surface === 'desktop' ? undefined : NON_DESKTOP_SURFACES;
}

export function isSurface(value: unknown): value is Surface {
  return value === 'cli' || value === 'vscode' || value === 'acp' || value === 'desktop';
}

export function parseSurface(value: unknown): Surface | undefined {
  return isSurface(value) ? value : undefined;
}

export function parseVisibility(value: unknown): readonly Surface[] | undefined {
  if (!Array.isArray(value)) return undefined;
  const surfaces = [...new Set(value.filter(isSurface))];
  return surfaces.length === 0 ? undefined : surfaces;
}
