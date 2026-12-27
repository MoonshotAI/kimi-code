import { SyntaxRequestFormatError } from '#/llm/protocol/errors';

type JsonSchemaType = 'string' | 'number' | 'integer' | 'boolean' | 'object' | 'array' | 'null';
type SchemaSlotKind = 'single' | 'array' | 'map' | 'schema-or-array';
type StructuralJsonSchemaType = Extract<JsonSchemaType, 'string' | 'object' | 'array'>;

interface ChildSchemaSlot {
  key: string;
  kind: SchemaSlotKind;
  parentType?: StructuralJsonSchemaType;
}

interface ResourceScope {
  readonly root: Record<string, unknown>;
  readonly baseUri?: string;
}

interface DerefContext {
  readonly anchorsByRoot: WeakMap<object, Map<string, unknown>>;
  readonly scopeByNode: WeakMap<object, ResourceScope>;
  readonly resourcesByUri: Map<string, Record<string, unknown>>;
  readonly memo: Map<unknown, unknown>;
  cutoffVersion: number;
}

const MAX_REF_DEPTH = 8;
const UNION_KEYS = ['anyOf', 'oneOf'] as const;
const DEFINITION_BUCKET_KEYS = new Set(['$defs', 'definitions']);
const ANNOTATION_KEYS = new Set([
  'title',
  'description',
  'default',
  'examples',
  'deprecated',
  'readOnly',
  'writeOnly',
  '$comment',
]);
const VALID_SCHEMA_TYPES = new Set<JsonSchemaType>([
  'string',
  'number',
  'integer',
  'boolean',
  'object',
  'array',
  'null',
]);

const TYPE_COMPLETION_SKIP_KEYS = new Set([
  '$ref',
  'allOf',
  'anyOf',
  'else',
  'if',
  'not',
  'oneOf',
  'then',
]);

const CHILD_SCHEMA_SLOTS = [
  { key: '$defs', kind: 'map' },
  { key: 'definitions', kind: 'map' },
  { key: 'dependencies', kind: 'map', parentType: 'object' },
  { key: 'dependentSchemas', kind: 'map', parentType: 'object' },
  { key: 'patternProperties', kind: 'map', parentType: 'object' },
  { key: 'properties', kind: 'map', parentType: 'object' },
  { key: 'additionalItems', kind: 'single', parentType: 'array' },
  { key: 'additionalProperties', kind: 'single', parentType: 'object' },
  { key: 'contains', kind: 'single', parentType: 'array' },
  { key: 'contentSchema', kind: 'single', parentType: 'string' },
  { key: 'else', kind: 'single' },
  { key: 'if', kind: 'single' },
  { key: 'not', kind: 'single' },
  { key: 'propertyNames', kind: 'single', parentType: 'object' },
  { key: 'then', kind: 'single' },
  { key: 'unevaluatedItems', kind: 'single', parentType: 'array' },
  { key: 'unevaluatedProperties', kind: 'single', parentType: 'object' },
  { key: 'allOf', kind: 'array' },
  { key: 'anyOf', kind: 'array' },
  { key: 'oneOf', kind: 'array' },
  { key: 'prefixItems', kind: 'array', parentType: 'array' },
  { key: 'items', kind: 'schema-or-array', parentType: 'array' },
] as const satisfies readonly ChildSchemaSlot[];

const CHILD_SLOT_BY_KEY = new Map<string, SchemaSlotKind>(
  CHILD_SCHEMA_SLOTS.map((slot) => [slot.key, slot.kind]),
);

const OBJECT_STRUCTURE_KEYS = new Set([
  ...childSchemaKeysForParentType('object'),
  'dependentRequired',
  'maxProperties',
  'minProperties',
  'required',
]);

const ARRAY_STRUCTURE_KEYS = new Set([
  ...childSchemaKeysForParentType('array'),
  'maxContains',
  'maxItems',
  'minContains',
  'minItems',
  'uniqueItems',
]);

const STRING_STRUCTURE_KEYS = new Set([
  ...childSchemaKeysForParentType('string'),
  'contentEncoding',
  'contentMediaType',
  'format',
  'maxLength',
  'minLength',
  'pattern',
]);

const NUMERIC_STRUCTURE_KEYS = new Set([
  'exclusiveMaximum',
  'exclusiveMinimum',
  'maximum',
  'minimum',
  'multipleOf',
]);

const CUTOFF_SCALAR_KEYS = [
  'description',
  'title',
  'enum',
  'const',
  'default',
  'examples',
  'format',
  'pattern',
  'minimum',
  'maximum',
  'exclusiveMinimum',
  'exclusiveMaximum',
  'multipleOf',
  'minLength',
  'maxLength',
  'minItems',
  'maxItems',
  'uniqueItems',
  'minProperties',
  'maxProperties',
] as const;

export function derefJsonSchema(schema: Record<string, unknown>): Record<string, unknown> {
  if (!isRecord(schema)) {
    throw new SyntaxRequestFormatError('JSON Schema root must normalize to an object.');
  }
  const ctx: DerefContext = {
    anchorsByRoot: new WeakMap(),
    scopeByNode: new WeakMap(),
    resourcesByUri: new Map(),
    memo: new Map(),
    cutoffVersion: 0,
  };
  const scope = enterResourceScope(schema, { root: schema }, ctx);
  indexSchemaResources(schema, scope, ctx);
  const result = resolveSchemaNode(schema, scope, ctx, new Set(), 0);
  if (!isRecord(result)) {
    throw new SyntaxRequestFormatError('JSON Schema root must normalize to an object.');
  }
  delete result['$defs'];
  delete result['definitions'];
  return result;
}

export function normalizeKimiToolSchema(schema: Record<string, unknown>): Record<string, unknown> {
  const normalized = derefJsonSchema(schema);
  normalizeSchemaNode(normalized, true);
  return normalized;
}

function enterResourceScope(
  node: Record<string, unknown>,
  scope: ResourceScope,
  ctx?: DerefContext,
): ResourceScope {
  const id = node['$id'];
  if (typeof id !== 'string' || id.length === 0 || id.startsWith('#')) return scope;
  const baseUri = resolveResourceUri(id, scope.baseUri);
  if (ctx !== undefined && !ctx.resourcesByUri.has(baseUri)) {
    ctx.resourcesByUri.set(baseUri, node);
  }
  return { root: node, baseUri };
}

function resolveResourceUri(id: string, parentBaseUri?: string): string {
  try {
    const url = parentBaseUri === undefined ? new URL(id) : new URL(id, parentBaseUri);
    url.hash = '';
    return url.toString();
  } catch {
    return id.split('#', 1)[0] ?? id;
  }
}

function indexSchemaResources(node: unknown, scope: ResourceScope, ctx: DerefContext): void {
  if (!isRecord(node)) return;
  const nextScope = enterResourceScope(node, scope, ctx);
  ctx.scopeByNode.set(node, nextScope);
  let anchors = ctx.anchorsByRoot.get(nextScope.root);
  if (anchors === undefined) {
    anchors = new Map();
    ctx.anchorsByRoot.set(nextScope.root, anchors);
  }
  if (typeof node['$anchor'] === 'string' && !anchors.has(node['$anchor'])) {
    anchors.set(node['$anchor'], node);
  }
  const id = node['$id'];
  if (typeof id === 'string' && id.startsWith('#') && id.length > 1) {
    const anchorName = decodeUriFragment(id.slice(1));
    if (!anchors.has(anchorName)) anchors.set(anchorName, node);
  }
  for (const [key, value] of Object.entries(node)) {
    const kind = CHILD_SLOT_BY_KEY.get(key);
    if (kind === undefined) continue;
    if (kind === 'single') {
      indexSchemaResources(value, nextScope, ctx);
    } else if (kind === 'array') {
      if (Array.isArray(value)) {
        for (const item of value) indexSchemaResources(item, nextScope, ctx);
      }
    } else if (kind === 'map') {
      if (isRecord(value)) {
        for (const item of Object.values(value)) indexSchemaResources(item, nextScope, ctx);
      }
    } else if (Array.isArray(value)) {
      for (const item of value) indexSchemaResources(item, nextScope, ctx);
    } else {
      indexSchemaResources(value, nextScope, ctx);
    }
  }
}

function mapChildSlotValue(
  value: unknown,
  kind: SchemaSlotKind,
  resolveChild: (child: unknown) => unknown,
): unknown {
  if (kind === 'single') return resolveChild(value);
  if (kind === 'array') {
    return Array.isArray(value) ? value.map(resolveChild) : cloneJsonValue(value);
  }
  if (kind === 'map') {
    if (!isRecord(value)) return cloneJsonValue(value);
    const mapped: Record<string, unknown> = {};
    for (const [name, child] of Object.entries(value)) {
      mapped[name] = resolveChild(child);
    }
    return mapped;
  }
  return Array.isArray(value) ? value.map(resolveChild) : resolveChild(value);
}

function resolveSchemaKeywords(
  node: Record<string, unknown>,
  scope: ResourceScope,
  ctx: DerefContext,
  activeTargets: Set<unknown>,
  depth: number,
): Record<string, unknown> {
  const resolved: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(node)) {
    if (DEFINITION_BUCKET_KEYS.has(key)) continue;
    const kind = CHILD_SLOT_BY_KEY.get(key);
    if (kind === undefined) {
      resolved[key] = cloneJsonValue(value);
      continue;
    }
    resolved[key] = mapChildSlotValue(value, kind, (child) =>
      resolveSchemaNode(child, scope, ctx, activeTargets, depth),
    );
  }
  return resolved;
}

function resolveSchemaNode(
  node: unknown,
  scope: ResourceScope,
  ctx: DerefContext,
  activeTargets: Set<unknown>,
  depth: number,
): unknown {
  if (!isRecord(node)) return cloneJsonValue(node);
  const nextScope = enterResourceScope(node, scope);
  if (typeof node['$ref'] === 'string') {
    return resolveRefNode(node, node['$ref'], nextScope, ctx, activeTargets, depth);
  }
  return resolveSchemaKeywords(node, nextScope, ctx, activeTargets, depth);
}

function resolveRefNode(
  node: Record<string, unknown>,
  ref: string,
  scope: ResourceScope,
  ctx: DerefContext,
  activeTargets: Set<unknown>,
  depth: number,
): unknown {
  const rest = { ...node };
  delete rest['$ref'];
  delete rest['$anchor'];
  delete rest['$id'];
  const siblings = resolveSchemaKeywords(rest, scope, ctx, activeTargets, depth);

  const target = resolveSchemaRef(scope, ref, ctx);
  if (!target.found) {
    return ref.startsWith('#') ? siblings : { ...siblings, $ref: ref };
  }

  const rawTarget = target.value;
  if (activeTargets.has(rawTarget) || depth >= MAX_REF_DEPTH) {
    ctx.cutoffVersion += 1;
    return { ...createRefCutoff(rawTarget), ...pickAnnotations(siblings) };
  }

  if (typeof rawTarget === 'boolean') {
    return combineRefWithSiblings(rawTarget, siblings);
  }
  if (!isRecord(rawTarget)) {
    throw new SyntaxRequestFormatError(`Local $ref '${ref}' must resolve to an object or boolean schema.`);
  }

  if (ctx.memo.has(rawTarget)) {
    return combineRefWithSiblings(cloneJsonValue(ctx.memo.get(rawTarget)) as Record<string, unknown>, siblings);
  }
  const resolvedTarget = resolveRefTarget(rawTarget, target.scope, ctx, activeTargets, depth);
  return combineRefWithSiblings(resolvedTarget, siblings);
}

function resolveRefTarget(
  rawTarget: Record<string, unknown>,
  scope: ResourceScope,
  ctx: DerefContext,
  activeTargets: Set<unknown>,
  depth: number,
): Record<string, unknown> {
  const startCutoffVersion = ctx.cutoffVersion;
  activeTargets.add(rawTarget);
  const resolved = resolveSchemaNode(rawTarget, scope, ctx, activeTargets, depth + 1);
  activeTargets.delete(rawTarget);
  if (!isRecord(resolved)) {
    throw new SyntaxRequestFormatError('JSON Schema $ref target must resolve to an object.');
  }
  delete resolved['$anchor'];
  delete resolved['$id'];
  if (ctx.cutoffVersion !== startCutoffVersion) return resolved;
  ctx.memo.set(rawTarget, resolved);
  return cloneJsonValue(resolved) as Record<string, unknown>;
}

function createRefCutoff(target: unknown): Record<string, unknown> {
  if (!isRecord(target)) return {};
  const cutoff: Record<string, unknown> = {};
  if (typeof target['type'] === 'string' || Array.isArray(target['type'])) {
    cutoff['type'] = cloneJsonValue(target['type']);
  } else if (hasAnyKey(target, OBJECT_STRUCTURE_KEYS)) {
    cutoff['type'] = 'object';
  } else if (hasAnyKey(target, ARRAY_STRUCTURE_KEYS)) {
    cutoff['type'] = 'array';
  }
  for (const key of CUTOFF_SCALAR_KEYS) {
    if (hasOwn(target, key)) cutoff[key] = cloneJsonValue(target[key]);
  }
  const baseDescription = typeof target['description'] === 'string' ? `${target['description']} ` : '';
  cutoff['description'] = `${baseDescription}(Circular or depth-limited reference)`.trim();
  return cutoff;
}

function combineRefWithSiblings(
  target: boolean | Record<string, unknown>,
  siblings: Record<string, unknown>,
): unknown {
  const { annotations, assertions } = partitionAnnotations(siblings);
  if (typeof target === 'boolean') {
    if (!target) return { ...annotations, not: {} };
    return { ...assertions, ...annotations };
  }

  const targetParts = partitionAnnotations(target);
  const mergedAnnotations = { ...targetParts.annotations, ...annotations };
  if (Object.keys(assertions).length === 0) {
    return { ...target, ...annotations };
  }

  const targetAssertions = targetParts.assertions;
  const targetAllOf: unknown[] =
    Object.keys(targetAssertions).length === 1 && Array.isArray(targetAssertions['allOf'])
      ? (targetAssertions['allOf'] as unknown[])
      : [targetAssertions];
  const siblingAllOf: unknown[] =
    Object.keys(assertions).length === 1 && Array.isArray(assertions['allOf'])
      ? (assertions['allOf'] as unknown[])
      : [assertions];
  return { ...mergedAnnotations, allOf: [...targetAllOf, ...siblingAllOf] };
}

function pickAnnotations(node: Record<string, unknown>): Record<string, unknown> {
  return partitionAnnotations(node).annotations;
}

function partitionAnnotations(node: Record<string, unknown>): {
  annotations: Record<string, unknown>;
  assertions: Record<string, unknown>;
} {
  const annotations: Record<string, unknown> = {};
  const assertions: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(node)) {
    if (ANNOTATION_KEYS.has(key)) annotations[key] = value;
    else assertions[key] = value;
  }
  return { annotations, assertions };
}

function resolveSchemaRef(
  scope: ResourceScope,
  ref: string,
  ctx: DerefContext,
):
  | { found: true; value: unknown; scope: ResourceScope }
  | { found: false } {
  const withScope = (
    value: unknown,
  ): { found: true; value: unknown; scope: ResourceScope } => ({
    found: true,
    value,
    scope: (isRecord(value) ? ctx.scopeByNode.get(value) : undefined) ?? scope,
  });

  const hashIndex = ref.indexOf('#');
  if (hashIndex < 0) {
    const resource = ctx.resourcesByUri.get(resolveResourceUri(ref, scope.baseUri));
    return resource === undefined ? { found: false } : withScope(resource);
  }

  const uriPart = ref.slice(0, hashIndex);
  const fragment = ref.slice(hashIndex + 1);
  const resourceRoot =
    uriPart === ''
      ? scope.root
      : ctx.resourcesByUri.get(resolveResourceUri(uriPart, scope.baseUri));
  if (resourceRoot === undefined) return { found: false };
  if (fragment === '') return withScope(resourceRoot);
  if (fragment.startsWith('/')) {
    const resolved = resolveJsonPointer(resourceRoot, fragment);
    return resolved.found ? withScope(resolved.value) : resolved;
  }

  const value = ctx.anchorsByRoot.get(resourceRoot)?.get(decodeUriFragment(fragment));
  return value === undefined ? { found: false } : withScope(value);
}

function resolveJsonPointer(
  root: Record<string, unknown>,
  pointer: string,
): { found: true; value: unknown } | { found: false } {
  let current: unknown = root;
  for (const rawPart of pointer.slice(1).split('/')) {
    const part = unescapeJsonPointerPart(decodeUriFragment(rawPart));
    if (isRecord(current)) {
      if (!hasOwn(current, part)) return { found: false };
      current = current[part];
    } else if (Array.isArray(current)) {
      const index = parseJsonPointerArrayIndex(part);
      if (index === null || index >= current.length) return { found: false };
      current = current[index];
    } else {
      return { found: false };
    }
  }
  return { found: true, value: current };
}

function decodeUriFragment(part: string): string {
  try {
    return decodeURIComponent(part);
  } catch {
    return part;
  }
}

function unescapeJsonPointerPart(part: string): string {
  return part.replaceAll('~1', '/').replaceAll('~0', '~');
}

function parseJsonPointerArrayIndex(part: string): number | null {
  if (!/^(0|[1-9]\d*)$/.test(part)) return null;
  return Number(part);
}

function normalizeSchemaNode(node: Record<string, unknown>, isRoot: boolean): void {
  normalizeTupleItems(node);
  normalizeOneOf(node);
  normalizeTypeAndUnions(node, isRoot);
  normalizeEnumAndConstTypes(node, isRoot);
  replaceBooleanProperties(node);
  visitChildSchemas(node, (child) => {
    if (isRecord(child)) normalizeSchemaNode(child, false);
  });
  pruneUndefinedRequired(node);
}

function replaceBooleanProperties(node: Record<string, unknown>): void {
  const properties = node['properties'];
  if (!isRecord(properties)) return;
  for (const [name, child] of Object.entries(properties)) {
    if (child === true) properties[name] = {};
    else if (child === false) delete properties[name];
  }
}

function normalizeOneOf(node: Record<string, unknown>): void {
  if (!Array.isArray(node['oneOf'])) return;
  const branches = node['oneOf'] as unknown[];
  delete node['oneOf'];
  if (!Array.isArray(node['anyOf'])) {
    node['anyOf'] = branches;
    return;
  }
  const existing = node['anyOf'] as unknown[];
  node['anyOf'] = [...existing, ...branches];
}

function normalizeTupleItems(node: Record<string, unknown>): void {
  if (Array.isArray(node['items'])) {
    const tupleItems = node['items'];
    const additional = node['additionalItems'];
    if (!hasOwn(node, 'prefixItems')) {
      node['prefixItems'] = tupleItems;
    }
    if (additional === false) {
      clampMaxItems(node, tupleItems.length);
      delete node['items'];
    } else if (isRecord(additional)) {
      node['items'] = additional;
    } else {
      delete node['items'];
    }
    delete node['additionalItems'];
  } else if (node['items'] === false) {
    if (Array.isArray(node['prefixItems'])) {
      clampMaxItems(node, node['prefixItems'].length);
    } else {
      node['maxItems'] = 0;
    }
    delete node['items'];
  } else if (node['items'] === true) {
    delete node['items'];
  }
}

function clampMaxItems(node: Record<string, unknown>, limit: number): void {
  const current = node['maxItems'];
  node['maxItems'] = typeof current === 'number' ? Math.min(current, limit) : limit;
}

function normalizeTypeAndUnions(node: Record<string, unknown>, isRoot: boolean): void {
  if (Array.isArray(node['type'])) {
    const parsed = parseTypeArray(node['type']);
    const allowedTypes = isRoot ? intersectTypeSets(parsed, ['object']) : parsed;
    if (allowedTypes.length === 0) {
      delete node['type'];
      return;
    }
    if (allowedTypes.length === 1) {
      node['type'] = allowedTypes[0];
    } else {
      splitMultiTypeNode(node, allowedTypes);
      return;
    }
  }

  if (typeof node['type'] === 'string' && Array.isArray(node['anyOf'])) {
    intersectUnionWithTypes(node, 'anyOf', [node['type'] as JsonSchemaType]);
  }
}

function parseTypeArray(raw: unknown[]): JsonSchemaType[] {
  const types = new Set<JsonSchemaType>();
  for (const entry of raw) {
    if (typeof entry !== 'string' || !VALID_SCHEMA_TYPES.has(entry as JsonSchemaType)) {
      throw new SyntaxRequestFormatError('JSON Schema type array must contain valid type names.');
    }
    types.add(entry as JsonSchemaType);
  }
  return normalizeInferredTypes(types);
}

function splitMultiTypeNode(node: Record<string, unknown>, types: readonly JsonSchemaType[]): void {
  const branches: Record<string, unknown>[] = [];
  const enumValues = Array.isArray(node['enum']) ? node['enum'] : undefined;
  const hasConst = hasOwn(node, 'const');
  const constValue = node['const'];
  const existingUnion = Array.isArray(node['anyOf']) ? node['anyOf'] : undefined;

  for (const type of types) {
    const branch: Record<string, unknown> = {
      type,
      ...extractStructureKeys(node, type),
    };
    if (existingUnion !== undefined) {
      const narrowed = existingUnion.flatMap((item) => {
        const result = narrowBranchToTypes(cloneJsonValue(item), [type]);
        return result === undefined ? [] : [result];
      });
      if (narrowed.length === 0) continue;
      if (narrowed.length === 1 && isRecord(narrowed[0])) {
        Object.assign(branch, narrowed[0]);
      } else {
        branch['anyOf'] = narrowed;
      }
    }
    if (enumValues !== undefined) {
      const matched = enumValues.filter((value) => valueMatchesSchemaType(value, type));
      if (matched.length === 0) continue;
      branch['enum'] = matched;
    }
    if (hasConst) {
      if (!valueMatchesSchemaType(constValue, type)) continue;
      branch['const'] = constValue;
    }
    branches.push(branch);
  }

  if (enumValues !== undefined) delete node['enum'];
  if (hasConst) delete node['const'];
  if (existingUnion !== undefined) delete node['anyOf'];
  delete node['type'];
  if (branches.length === 1) {
    Object.assign(node, branches[0]);
    return;
  }
  node['anyOf'] = branches;
}

function extractStructureKeys(
  node: Record<string, unknown>,
  type: JsonSchemaType,
): Record<string, unknown> {
  const keys = structureKeysForType(type);
  const extracted: Record<string, unknown> = {};
  for (const key of keys) {
    if (!hasOwn(node, key)) continue;
    const value = node[key];
    if ((key === 'properties' || key === 'patternProperties') && isRecord(value) && Object.keys(value).length === 0) {
      continue;
    }
    if (key === 'required' && Array.isArray(value) && value.length === 0) {
      continue;
    }
    extracted[key] = value;
    delete node[key];
  }
  return extracted;
}

function structureKeysForType(type: JsonSchemaType): ReadonlySet<string> {
  if (type === 'object') return OBJECT_STRUCTURE_KEYS;
  if (type === 'array') return ARRAY_STRUCTURE_KEYS;
  if (type === 'string') return STRING_STRUCTURE_KEYS;
  if (type === 'number' || type === 'integer') return NUMERIC_STRUCTURE_KEYS;
  return new Set();
}

function hasAnyUnionKey(node: Record<string, unknown>): boolean {
  return UNION_KEYS.some((key) => Array.isArray(node[key]));
}

function intersectUnionWithTypes(
  node: Record<string, unknown>,
  key: 'anyOf' | 'oneOf',
  allowedTypes: readonly JsonSchemaType[],
): void {
  const branches = node[key];
  if (!Array.isArray(branches)) return;
  const narrowed: unknown[] = [];
  for (const branch of branches) {
    const result = narrowBranchToTypes(branch, allowedTypes);
    if (result !== undefined) narrowed.push(result);
  }
  node[key] = narrowed;
}

function narrowBranchToTypes(
  branch: unknown,
  allowedTypes: readonly JsonSchemaType[],
): unknown {
  if (branch === false) return undefined;
  if (branch === true) {
    return allowedTypes.length === 1 ? { type: allowedTypes[0] } : { type: [...allowedTypes] };
  }
  if (!isRecord(branch)) return branch;

  if (typeof branch['type'] === 'string') {
    const narrowed = intersectTypeSets(allowedTypes, [branch['type'] as JsonSchemaType]);
    if (narrowed.length === 0) return undefined;
    branch['type'] = narrowed[0];
    return branch;
  }
  if (Array.isArray(branch['type'])) {
    const narrowed = intersectTypeSets(allowedTypes, parseTypeArray(branch['type']));
    if (narrowed.length === 0) return undefined;
    branch['type'] = narrowed.length === 1 ? narrowed[0] : narrowed;
    return branch;
  }
  if (hasOwn(branch, 'const')) {
    return allowedTypes.some((type) => valueMatchesSchemaType(branch['const'], type))
      ? branch
      : undefined;
  }
  if (Array.isArray(branch['enum'])) {
    const filtered = branch['enum'].filter((value) =>
      allowedTypes.some((type) => valueMatchesSchemaType(value, type)),
    );
    if (filtered.length === 0) return undefined;
    branch['enum'] = filtered;
    return branch;
  }
  if (hasAnyUnionKey(branch)) {
    for (const key of UNION_KEYS) {
      intersectUnionWithTypes(branch, key, allowedTypes);
    }
    return branch;
  }
  branch['type'] = allowedTypes.length === 1 ? allowedTypes[0] : [...allowedTypes];
  return branch;
}

function intersectTypeSets(
  allowedTypes: readonly JsonSchemaType[],
  branchTypes: readonly JsonSchemaType[],
): JsonSchemaType[] {
  const result = new Set<JsonSchemaType>();
  for (const allowed of allowedTypes) {
    for (const branch of branchTypes) {
      if (allowed === branch) result.add(allowed);
      else if (allowed === 'integer' && branch === 'number') result.add('integer');
      else if (allowed === 'number' && branch === 'integer') result.add('integer');
    }
  }
  return normalizeInferredTypes(result);
}

function valueMatchesSchemaType(value: unknown, type: JsonSchemaType): boolean {
  const actual = inferValueType(value);
  if (actual === undefined) {
    throw new SyntaxRequestFormatError('Cannot infer JSON Schema type from non-JSON enum or const value.');
  }
  return actual === type || (type === 'number' && actual === 'integer');
}

function normalizeEnumAndConstTypes(node: Record<string, unknown>, isRoot: boolean): void {
  if (isRoot) {
    node['type'] = 'object';
  }
  if (hasAnyKey(node, TYPE_COMPLETION_SKIP_KEYS)) {
    if (!isRoot && !hasOwn(node, 'type') && hasStructuralHints(node)) {
      node['type'] = inferTypeFromStructure(node);
    }
    return;
  }

  if (!hasOwn(node, 'type')) {
    const enumValues = node['enum'];
    if (Array.isArray(enumValues) && enumValues.length > 0) {
      const types = inferEnumTypes(enumValues);
      if (types.length === 1) node['type'] = types[0];
      else splitMultiTypeNode(node, types);
    } else if (hasOwn(node, 'const')) {
      node['type'] = inferTypeFromValues([node['const']]);
    } else if (!isRoot || hasStructuralHints(node)) {
      node['type'] = inferTypeFromStructure(node);
    }
    return;
  }

  if (typeof node['type'] !== 'string') return;
  const declaredType = node['type'] as JsonSchemaType;
  const enumValues = node['enum'];
  if (Array.isArray(enumValues) && enumValues.length > 0) {
    const matching = enumValues.filter((value) => valueMatchesSchemaType(value, declaredType));
    if (matching.length > 0) {
      node['enum'] = matching;
      return;
    }
    const types = inferEnumTypes(enumValues);
    if (types.length === 1) {
      node['type'] = types[0];
      removeIrrelevantStructureKeys(node, types[0]!);
      return;
    }
    splitMultiTypeNode(node, types);
    return;
  }

  if (hasOwn(node, 'const')) {
    const inferred = inferTypeFromValues([node['const']]);
    if (declaredType !== inferred && !(declaredType === 'number' && inferred === 'integer')) {
      node['type'] = inferred;
      removeIrrelevantStructureKeys(node, inferred);
    }
  }
}

function inferEnumTypes(values: unknown[]): JsonSchemaType[] {
  const inferred = new Set<JsonSchemaType>();
  for (const value of values) {
    const valueType = inferValueType(value);
    if (valueType === undefined) {
      throw new SyntaxRequestFormatError('Cannot infer JSON Schema type from non-JSON enum or const value.');
    }
    inferred.add(valueType);
  }
  return normalizeInferredTypes(inferred);
}

function pruneUndefinedRequired(node: Record<string, unknown>): void {
  const required = node['required'];
  if (!Array.isArray(required)) return;
  const properties = node['properties'];
  if (!isRecord(properties)) return;
  const filtered = required.filter((key) => typeof key === 'string' && hasOwn(properties, key));
  if (filtered.length === 0) {
    delete node['required'];
    return;
  }
  node['required'] = filtered;
}

function hasStructuralHints(node: Record<string, unknown>): boolean {
  return (
    hasAnyKey(node, OBJECT_STRUCTURE_KEYS) ||
    hasAnyKey(node, ARRAY_STRUCTURE_KEYS) ||
    hasAnyKey(node, STRING_STRUCTURE_KEYS) ||
    hasAnyKey(node, NUMERIC_STRUCTURE_KEYS)
  );
}

function visitChildSchemas(node: Record<string, unknown>, visit: (schema: unknown) => void): void {
  for (const { key, kind } of CHILD_SCHEMA_SLOTS) {
    const value = node[key];
    if (kind === 'single') {
      if (isRecord(value)) visit(value);
    } else if (kind === 'array') {
      if (Array.isArray(value)) {
        for (const item of value) visit(item);
      }
    } else if (kind === 'map') {
      if (isRecord(value)) {
        for (const item of Object.values(value)) visit(item);
      }
    } else if (kind === 'schema-or-array') {
      if (isRecord(value)) {
        visit(value);
      } else if (Array.isArray(value)) {
        for (const item of value) visit(item);
      }
    }
  }
}

function childSchemaKeysForParentType(parentType: StructuralJsonSchemaType): string[] {
  return CHILD_SCHEMA_SLOTS.flatMap((slot) => {
    if (!('parentType' in slot) || slot.parentType !== parentType) return [];
    return [slot.key];
  });
}

function removeIrrelevantStructureKeys(
  node: Record<string, unknown>,
  newType: JsonSchemaType,
): void {
  if (newType !== 'object') {
    for (const key of OBJECT_STRUCTURE_KEYS) delete node[key];
  }
  if (newType !== 'array') {
    for (const key of ARRAY_STRUCTURE_KEYS) delete node[key];
  }
}

function inferTypeFromStructure(schema: Record<string, unknown>): JsonSchemaType {
  if (hasAnyKey(schema, OBJECT_STRUCTURE_KEYS)) return 'object';
  if (hasAnyKey(schema, ARRAY_STRUCTURE_KEYS)) return 'array';
  if (hasAnyKey(schema, STRING_STRUCTURE_KEYS)) return 'string';
  if (hasAnyKey(schema, NUMERIC_STRUCTURE_KEYS)) return 'number';
  return 'string';
}

function inferTypeFromValues(values: unknown[]): JsonSchemaType {
  const types = inferEnumTypes(values);
  if (types.length === 1) return types[0]!;
  throw new SyntaxRequestFormatError(
    'Mixed JSON Schema enum or const types are not supported by Kimi tool schemas.',
  );
}

function inferValueType(value: unknown): JsonSchemaType | undefined {
  if (value === null) return 'null';
  if (Array.isArray(value)) return 'array';
  switch (typeof value) {
    case 'string':
      return 'string';
    case 'number':
      if (!Number.isFinite(value)) return undefined;
      return Number.isInteger(value) ? 'integer' : 'number';
    case 'boolean':
      return 'boolean';
    case 'object':
      return 'object';
    case 'bigint':
    case 'function':
    case 'symbol':
    case 'undefined':
      return undefined;
  }
  return undefined;
}

function normalizeInferredTypes(types: Set<JsonSchemaType>): JsonSchemaType[] {
  const normalized = new Set(types);
  if (normalized.has('number')) normalized.delete('integer');
  const order: JsonSchemaType[] = [
    'string',
    'number',
    'integer',
    'boolean',
    'object',
    'array',
    'null',
  ];
  return order.filter((type) => normalized.has(type));
}

function hasAnyKey(obj: Record<string, unknown>, keys: ReadonlySet<string>): boolean {
  for (const key of keys) {
    if (hasOwn(obj, key)) return true;
  }
  return false;
}

function cloneJsonValue(value: unknown): unknown {
  if (Array.isArray(value)) return value.map((item) => cloneJsonValue(item));
  if (isRecord(value)) {
    const cloned: Record<string, unknown> = {};
    for (const [key, child] of Object.entries(value)) {
      cloned[key] = cloneJsonValue(child);
    }
    return cloned;
  }
  return value;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function hasOwn(obj: Record<string, unknown>, key: string): boolean {
  return Object.prototype.hasOwnProperty.call(obj, key);
}
