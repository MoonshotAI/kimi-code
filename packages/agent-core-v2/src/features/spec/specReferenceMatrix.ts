export interface SpecReferenceCell {
  readonly entity: string;
  readonly lifecycle: string;
  readonly exception: string;
  readonly taskIds: readonly string[];
  readonly covered: boolean;
}

export interface SpecReferenceMatrix {
  readonly version: 1;
  readonly entities: readonly string[];
  readonly lifecycles: readonly string[];
  readonly exceptions: readonly string[];
  readonly cells: readonly SpecReferenceCell[];
}

export interface SpecReferenceMatrixResult {
  readonly matrix?: SpecReferenceMatrix;
  readonly error?: string;
}

export function parseReferenceMatrix(text: string): SpecReferenceMatrixResult {
  const fence = /```(?:json)?\s*\n?([\s\S]*?)\n?```/i.exec(text);
  const candidate = fence?.[1] ?? text;
  let parsed: unknown;
  try {
    parsed = JSON.parse(candidate);
  } catch {
    return { error: 'Reference matrix JSON is malformed' };
  }
  if (parsed === null || typeof parsed !== 'object') return { error: 'Reference matrix must be an object' };
  const record = parsed as Record<string, unknown>;
  if (record['version'] !== 1) return { error: 'Reference matrix version must be 1' };
  const entities = stringList(record['entities']);
  const lifecycles = stringList(record['lifecycles']);
  const exceptions = stringList(record['exceptions']);
  if (entities === undefined || lifecycles === undefined || exceptions === undefined) {
    return { error: 'Reference matrix needs entities, lifecycles and exceptions arrays' };
  }
  if (!Array.isArray(record['cells'])) return { error: 'Reference matrix cells must be an array' };
  const cells: SpecReferenceCell[] = [];
  for (const entry of record['cells']) {
    if (entry === null || typeof entry !== 'object') return { error: 'Reference matrix cell must be an object' };
    const cell = entry as Record<string, unknown>;
    if (
      typeof cell['entity'] !== 'string' ||
      typeof cell['lifecycle'] !== 'string' ||
      typeof cell['exception'] !== 'string' ||
      typeof cell['covered'] !== 'boolean'
    ) {
      return { error: 'Reference matrix cell needs entity, lifecycle, exception and covered' };
    }
    const taskIds = stringList(cell['taskIds']);
    if (taskIds === undefined) return { error: 'Reference matrix cell taskIds must be an array' };
    cells.push({
      entity: cell['entity'],
      lifecycle: cell['lifecycle'],
      exception: cell['exception'],
      taskIds,
      covered: cell['covered'],
    });
  }
  return { matrix: { version: 1, entities, lifecycles, exceptions, cells } };
}

function stringList(value: unknown): string[] | undefined {
  if (!Array.isArray(value)) return undefined;
  if (!value.every((entry): entry is string => typeof entry === 'string')) return undefined;
  return value;
}
