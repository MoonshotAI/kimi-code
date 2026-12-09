export interface SpecScopeDimension {
  readonly id: string;
  readonly toy: string;
  readonly fullProduction: string;
  readonly active: boolean;
}

export interface SpecScopeMatrix {
  readonly version: 1;
  readonly dimensions: readonly SpecScopeDimension[];
}

export interface SpecScopeMatrixResult {
  readonly matrix?: SpecScopeMatrix;
  readonly error?: string;
}

export function parseScopeMatrix(markdown: string): SpecScopeMatrixResult {
  const marker = /Scope-Matrix/i.exec(markdown);
  if (marker === null) return { error: 'Scope-Matrix is missing' };
  const rest = markdown.slice(marker.index + marker[0].length);
  const fence = /```(?:json)?\s*\n?([\s\S]*?)\n?```/i.exec(rest);
  if (fence?.[1] === undefined) return { error: 'Scope-Matrix fenced JSON is missing' };
  let parsed: unknown;
  try {
    parsed = JSON.parse(fence[1]);
  } catch {
    return { error: 'Scope-Matrix JSON is malformed' };
  }
  if (parsed === null || typeof parsed !== 'object') return { error: 'Scope-Matrix must be an object' };
  const record = parsed as Record<string, unknown>;
  if (record['version'] !== 1) return { error: 'Scope-Matrix version must be 1' };
  if (!Array.isArray(record['dimensions'])) return { error: 'Scope-Matrix dimensions must be an array' };
  if (record['dimensions'].length === 0) return { error: 'Scope-Matrix dimensions must not be empty' };
  const dimensions: SpecScopeDimension[] = [];
  const seen = new Set<string>();
  for (const entry of record['dimensions']) {
    if (entry === null || typeof entry !== 'object') return { error: 'Scope-Matrix dimension must be an object' };
    const dimension = entry as Record<string, unknown>;
    if (
      typeof dimension['id'] !== 'string' ||
      dimension['id'].trim() === '' ||
      typeof dimension['toy'] !== 'string' ||
      typeof dimension['fullProduction'] !== 'string' ||
      typeof dimension['active'] !== 'boolean'
    ) {
      return { error: 'Scope-Matrix dimension needs id, toy, fullProduction and active' };
    }
    if (seen.has(dimension['id'])) return { error: `Scope-Matrix duplicate dimension ${dimension['id']}` };
    seen.add(dimension['id']);
    dimensions.push({
      id: dimension['id'],
      toy: dimension['toy'],
      fullProduction: dimension['fullProduction'],
      active: dimension['active'],
    });
  }
  return { matrix: { version: 1, dimensions } };
}
