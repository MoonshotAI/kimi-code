export const SURFACES = ['cli', 'vscode', 'acp', 'desktop'] as const;

export type Surface = (typeof SURFACES)[number];

export interface SurfaceTags {
  readonly origin?: Surface;
  readonly visibility?: readonly Surface[];
}

const NON_DESKTOP_SURFACES: readonly Surface[] = ['cli', 'vscode', 'acp'];

export function initialSurfaceTags(surface: Surface | undefined): SurfaceTags {
  if (surface === undefined) return {};
  if (surface === 'desktop') return { origin: 'desktop' };
  return { origin: surface, visibility: NON_DESKTOP_SURFACES };
}

export function surfaceTagsOf(meta: SurfaceTags): SurfaceTags {
  return {
    ...(meta.origin !== undefined ? { origin: meta.origin } : {}),
    ...(meta.visibility !== undefined ? { visibility: meta.visibility } : {}),
  };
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
