import { compileToolArgsValidator, type JsonType, type ToolArgsValidator } from '#/tool/args';

export interface ToolArgsRepairResult {
  readonly value: unknown;
  readonly repaired: boolean;
}

type SchemaObject = Record<string, unknown>;
type SchemaVerdict = 'valid' | 'invalid' | 'unsupported';
type RepairPass = 'structure' | 'full';
type Memo<T> = WeakMap<object, Map<unknown, T>>;
type KeyConstraint = readonly [key: string, allowed: ReadonlySet<string> | undefined];

interface RepairEntry {
  readonly value: unknown;
  readonly contested: boolean;
}

type PassMemos = Readonly<Record<RepairPass, Memo<RepairEntry>>>;

interface RepairContext {
  readonly root: SchemaObject;
  work: number;
  contested: boolean;
  readonly repaired: PassMemos;
  readonly locatedRepairs: WeakMap<object, PassMemos>;
  readonly located: Memo<unknown>;
  readonly verdicts: Memo<SchemaVerdict>;
  readonly texts: Map<string, unknown>;
  readonly artifacts: WeakMap<object, boolean>;
  readonly refs: Map<string, unknown>;
  readonly keyConstraints: WeakMap<object, readonly KeyConstraint[]>;
  readonly patterns: Map<string, RegExp | undefined>;
  readonly itemOwners: WeakMap<readonly unknown[], boolean>;
}

const MAX_REPAIR_DEPTH = 64;
const MAX_REPAIR_WORK = 20_000;
const JSON_TEXT_CHARS_PER_WORK = 1024;
const MAX_REPAIR_JSON_TEXT_LENGTH = 256 * 1024;
const MAX_JSON_NUMBER_LITERAL_LENGTH = 400;
const JSON_TEXT_START = /^\s*[[{]/;
const JSON_NUMBER_LITERAL = /^-?(0|[1-9]\d*)(?:\.(\d+))?([eE][+-]?\d+)?$/;
const NO_REPAIR = Symbol('no-repair');
const SCOPE_ROOT = 'kimiRepairRoot';
const SCOPE_BRANCH = 'kimiRepairBranch';

const compiledValidators = new WeakMap<object, ToolArgsValidator | null>();
const scopedBranches = new WeakMap<
  object,
  { rebasedRoot?: unknown; readonly branches: WeakMap<object, unknown> }
>();

export function repairToolArgs(schema: SchemaObject, value: unknown): ToolArgsRepairResult {
  const initialVerdict = checkSchema(schema, value);
  if (initialVerdict !== 'invalid') {
    return { value, repaired: false };
  }

  let repairedValue: unknown;
  try {
    const context: RepairContext = {
      root: schema,
      work: 0,
      contested: false,
      repaired: { structure: new WeakMap(), full: new WeakMap() },
      locatedRepairs: new WeakMap(),
      located: new WeakMap(),
      verdicts: new WeakMap(),
      texts: new Map(),
      artifacts: new WeakMap(),
      refs: new Map(),
      keyConstraints: new WeakMap(),
      patterns: new Map(),
      itemOwners: new WeakMap(),
    };
    repairedValue = repairLocation(context, schema, value, 0, 'full');
    if (repairedValue !== value && context.texts.size > 0) {
      repairedValue = copyJsonTree(repairedValue);
    }
  } catch {
    return { value, repaired: false };
  }

  if (repairedValue === value) {
    return { value, repaired: false };
  }
  return checkSchema(schema, repairedValue) === 'valid'
    ? { value: repairedValue, repaired: true }
    : { value, repaired: false };
}

function checkSchema(schema: unknown, value: unknown): SchemaVerdict {
  if (typeof schema === 'boolean') return schema ? 'valid' : 'invalid';
  if (!isPlainRecord(schema)) return 'unsupported';
  let validator = compiledValidators.get(schema);
  if (validator === undefined) {
    try {
      validator = compileToolArgsValidator(schema);
    } catch {
      validator = null;
    }
    compiledValidators.set(schema, validator);
  }
  if (validator === null) return 'unsupported';
  try {
    return validator(value as JsonType) ? 'valid' : 'invalid';
  } catch {
    return 'unsupported';
  }
}

function spendRepairWork(context: RepairContext, amount = 1): void {
  context.work += amount;
  if (context.work > MAX_REPAIR_WORK) {
    throw new Error('Repair work budget exhausted');
  }
}

function memoized<T>(
  cache: Memo<T>,
  schema: object,
  value: unknown,
  reentry: T,
  compute: () => T,
): T {
  let byValue = cache.get(schema);
  if (byValue === undefined) {
    byValue = new Map();
    cache.set(schema, byValue);
  }
  if (byValue.has(value)) return byValue.get(value) as T;
  byValue.set(value, reentry);
  const result = compute();
  byValue.set(value, result);
  return result;
}

function repairLocation(
  context: RepairContext,
  schema: unknown,
  value: unknown,
  depth: number,
  pass: RepairPass,
): unknown {
  const outer = context.contested;
  context.contested = false;
  let repaired = repairNode(context, schema, value, depth, pass);
  if (context.contested && pass === 'full' && isPlainRecord(schema)) {
    const preferred = repaired;
    repaired = memoized(context.located, schema, value, preferred, () => {
      if (branchVerdict(context, schema, preferred) !== 'invalid') return preferred;
      const fallback = repairNode(context, schema, value, depth, pass, schema);
      return fallback !== preferred && branchVerdict(context, schema, fallback) === 'valid'
        ? fallback
        : preferred;
    });
  }
  context.contested = outer;
  return repaired;
}

function repairNode(
  context: RepairContext,
  schema: unknown,
  value: unknown,
  depth: number,
  pass: RepairPass,
  location?: object,
): unknown {
  if (depth > MAX_REPAIR_DEPTH || !isPlainRecord(schema)) return value;
  if (pass === 'structure' && !hasArtifacts(context, value, MAX_REPAIR_DEPTH - depth)) {
    return value;
  }

  let memos = context.repaired;
  if (location !== undefined) {
    memos = context.locatedRepairs.get(location) ?? {
      structure: new WeakMap(),
      full: new WeakMap(),
    };
    context.locatedRepairs.set(location, memos);
  }

  const outer = context.contested;
  context.contested = false;
  if (
    (value === null || typeof value !== 'object') &&
    schema['$ref'] === undefined &&
    schema['allOf'] === undefined &&
    schema['anyOf'] === undefined &&
    schema['oneOf'] === undefined
  ) {
    const repaired = repairSchemaNode(context, schema, value, depth, pass, location);
    context.contested = outer || context.contested;
    return repaired;
  }

  const entry = memoized(memos[pass], schema, value, { value, contested: false }, () => ({
    value: repairSchemaNode(context, schema, value, depth, pass, location),
    contested: context.contested,
  }));
  context.contested = outer || entry.contested;
  return entry.value;
}

function repairSchemaNode(
  context: RepairContext,
  node: SchemaObject,
  value: unknown,
  depth: number,
  pass: RepairPass,
  location?: object,
): unknown {
  if (
    (value !== null && typeof value === 'object') ||
    node['$ref'] !== undefined ||
    node['allOf'] !== undefined ||
    node['anyOf'] !== undefined ||
    node['oneOf'] !== undefined
  ) {
    spendRepairWork(context);
  }

  let current = value;
  const ref = node['$ref'];
  if (typeof ref === 'string') {
    const target = resolveRef(context, ref);
    if (target !== undefined) {
      current = repairNode(context, target, current, depth + 1, pass, location);
    }
  }
  const allOf = node['allOf'];
  if (Array.isArray(allOf)) {
    for (const branch of allOf) {
      current = repairNode(context, branch, current, depth + 1, pass, location);
    }
  }
  for (const keyword of ['anyOf', 'oneOf'] as const) {
    const branches = node[keyword];
    if (Array.isArray(branches)) {
      current = repairBranches(
        context,
        { branches, exclusive: keyword === 'oneOf', location },
        current,
        depth + 1,
        pass,
      );
    }
  }

  current = repairShape(context, node['type'], current, pass);
  if (Array.isArray(current)) return repairItems(context, node, current, depth + 1, pass);
  if (isPlainRecord(current)) return repairProperties(context, node, current, depth + 1, pass);
  return current;
}

function resolveJsonPointer(root: unknown, pointer: string): unknown {
  if (pointer === '#') return root;
  if (!pointer.startsWith('#/')) return undefined;
  let current: unknown = root;
  for (const rawSegment of pointer.slice(2).split('/')) {
    if (current === null || typeof current !== 'object') return undefined;
    let segment: string;
    try {
      segment = decodeURIComponent(rawSegment).replaceAll('~1', '/').replaceAll('~0', '~');
    } catch {
      return undefined;
    }
    if (Array.isArray(current)) {
      const idx = Number(segment);
      if (!Number.isInteger(idx) || idx < 0 || idx >= current.length) return undefined;
      current = current[idx];
    } else if (Object.hasOwn(current, segment)) {
      current = (current as SchemaObject)[segment];
    } else {
      return undefined;
    }
  }
  return current;
}

function resolveRef(context: RepairContext, ref: string): unknown {
  if (!context.refs.has(ref)) {
    context.refs.set(ref, resolveJsonPointer(context.root, ref));
  }
  return context.refs.get(ref);
}

function repairItems(
  context: RepairContext,
  node: SchemaObject,
  array: readonly unknown[],
  depth: number,
  pass: RepairPass,
): readonly unknown[] {
  const prefix = Array.isArray(node['prefixItems'])
    ? node['prefixItems']
    : Array.isArray(node['items'])
      ? node['items']
      : [];
  const rest = Array.isArray(node['items']) ? node['additionalItems'] : node['items'];
  let copy: unknown[] | undefined;
  for (let index = 0; index < array.length; index += 1) {
    const itemSchema: unknown = index < prefix.length ? prefix[index] : rest;
    const item = array[index];
    const repaired = repairLocation(context, itemSchema, item, depth, pass);
    if (repaired === item) continue;
    copy ??= [...array];
    copy[index] = repaired;
  }
  return copy ?? array;
}

function repairProperties(
  context: RepairContext,
  node: SchemaObject,
  record: SchemaObject,
  depth: number,
  pass: RepairPass,
): SchemaObject {
  const properties = isPlainRecord(node['properties']) ? node['properties'] : undefined;
  const patternProps = isPlainRecord(node['patternProperties'])
    ? Object.entries(node['patternProperties'])
    : [];
  const additional = node['additionalProperties'];
  let copy: SchemaObject | undefined;
  for (const [key, child] of Object.entries(record)) {
    const schemas: unknown[] = [];
    const declared = properties !== undefined && Object.hasOwn(properties, key);
    if (declared) schemas.push(properties[key]);
    let matchedPattern = false;
    let unknownPattern = false;
    for (const [pattern, patternSchema] of patternProps) {
      const regex = patternRegex(context, pattern);
      if (regex === undefined) unknownPattern = true;
      else if (regex.test(key)) {
        matchedPattern = true;
        schemas.push(patternSchema);
      }
    }
    if (unknownPattern) continue;
    if (!declared && !matchedPattern) schemas.push(additional);
    let repaired = child;
    for (const childSchema of schemas) {
      repaired = repairLocation(context, childSchema, repaired, depth, pass);
    }
    if (repaired === child) continue;
    copy ??= { ...record };
    Object.defineProperty(copy, key, {
      value: repaired,
      enumerable: true,
      writable: true,
      configurable: true,
    });
  }
  return copy ?? record;
}

function patternRegex(context: RepairContext, pattern: string): RegExp | undefined {
  if (!context.patterns.has(pattern)) {
    let regex: RegExp | undefined;
    try {
      regex = new RegExp(pattern, 'u');
    } catch {
      regex = undefined;
    }
    context.patterns.set(pattern, regex);
  }
  return context.patterns.get(pattern);
}

interface Union {
  readonly branches: readonly unknown[];
  readonly exclusive: boolean;
  readonly location: object | undefined;
}

function repairBranches(
  context: RepairContext,
  union: Union,
  value: unknown,
  depth: number,
  pass: RepairPass,
): unknown {
  for (const branch of union.branches) {
    const verdict = branchVerdict(context, branch, value);
    if (verdict === 'unsupported') return value;
    if (verdict === 'valid' && satisfiesLocation(context, union, value)) return value;
  }

  const literal =
    typeof value === 'string' && JSON_TEXT_START.test(value)
      ? parseJsonText(context, value.trim())
      : undefined;
  if (
    literal !== undefined &&
    union.branches.some((branch) => unionAccepts(context, union, branch, literal))
  ) {
    context.contested = true;
    return literal;
  }

  const shape = literal ?? value;
  const keepsItem =
    isPlainRecord(shape) &&
    Object.keys(shape).length === 1 &&
    Object.hasOwn(shape, 'item') &&
    unionDeclaresItem(context, union.branches);

  const structural = hasArtifacts(context, value, MAX_REPAIR_DEPTH)
    ? agreedRepair(context, union, value, shape, depth, 'structure', keepsItem)
    : NO_REPAIR;
  if (structural !== NO_REPAIR) {
    context.contested = true;
    return structural;
  }
  if (pass === 'structure') return value;

  const full = agreedRepair(context, union, value, shape, depth, 'full', keepsItem);
  if (full === value) context.contested = true;
  return full === NO_REPAIR ? value : full;
}

function agreedRepair(
  context: RepairContext,
  union: Union,
  value: unknown,
  shape: unknown,
  depth: number,
  pass: RepairPass,
  keepsItem: boolean,
): unknown {
  let agreed: unknown = NO_REPAIR;
  for (const branch of union.branches) {
    if (excludesRepairs(context, branch, shape)) continue;
    if (agreed !== NO_REPAIR && branchVerdict(context, branch, agreed) === 'valid') continue;
    const candidate = repairNode(context, branch, value, depth, pass, union.location);
    if (candidate === value || (keepsItem && Array.isArray(candidate))) continue;
    if (!unionAccepts(context, union, branch, candidate)) continue;
    if (agreed !== NO_REPAIR) return value;
    agreed = candidate;
  }
  return agreed;
}

function excludesRepairs(context: RepairContext, branch: unknown, value: unknown): boolean {
  if (!isPlainRecord(value)) return false;
  if (Object.hasOwn(value, 'item') && Object.keys(value).length === 1) return false;
  return keyConstraints(context, branch).some(([key, allowed]) => {
    if (!Object.hasOwn(value, key)) return allowed === undefined;
    const property = value[key];
    return allowed !== undefined && typeof property === 'string' && !allowed.has(property);
  });
}

function keyConstraints(context: RepairContext, branch: unknown): readonly KeyConstraint[] {
  if (!isPlainRecord(branch)) return [];
  let constraints = context.keyConstraints.get(branch);
  if (constraints === undefined) {
    const found: KeyConstraint[] = [];
    const visited = new Set<unknown>();
    for (let node: unknown = branch; isPlainRecord(node) && !visited.has(node); ) {
      visited.add(node);
      const required = node['required'];
      if (Array.isArray(required)) {
        for (const key of required) {
          if (typeof key === 'string') found.push([key, undefined]);
        }
      }
      const props = node['properties'];
      if (isPlainRecord(props)) {
        for (const [key, property] of Object.entries(props)) {
          if (!isPlainRecord(property)) continue;
          const values = Object.hasOwn(property, 'const')
            ? [property['const']]
            : property['enum'];
          if (Array.isArray(values) && values.every((entry): entry is string => typeof entry === 'string')) {
            found.push([key, new Set(values)]);
          }
        }
      }
      const ref = node['$ref'];
      node = typeof ref === 'string' ? resolveRef(context, ref) : undefined;
    }
    constraints = found;
    context.keyConstraints.set(branch, constraints);
  }
  return constraints;
}

function unionAccepts(
  context: RepairContext,
  union: Union,
  branch: unknown,
  candidate: unknown,
): boolean {
  return (
    branchVerdict(context, branch, candidate) === 'valid' &&
    (!union.exclusive || acceptedByOneBranch(context, union.branches, candidate)) &&
    satisfiesLocation(context, union, candidate)
  );
}

function satisfiesLocation(context: RepairContext, union: Union, value: unknown): boolean {
  return union.location === undefined || branchVerdict(context, union.location, value) === 'valid';
}

function acceptedByOneBranch(
  context: RepairContext,
  branches: readonly unknown[],
  value: unknown,
): boolean {
  let accepting = 0;
  for (const branch of branches) {
    if (branchVerdict(context, branch, value) !== 'invalid') accepting += 1;
    if (accepting > 1) return false;
  }
  return accepting === 1;
}

function hasArtifacts(context: RepairContext, value: unknown, levels: number): boolean {
  if (typeof value === 'string') return JSON_TEXT_START.test(value);
  if (value === null || typeof value !== 'object') return false;
  if (levels === 0) return true;
  let found = context.artifacts.get(value);
  if (found === undefined) {
    found = isPlainRecord(value) && Object.keys(value).length === 1 && Object.hasOwn(value, 'item');
    for (const child of Object.values(value)) {
      if (found) break;
      found = hasArtifacts(context, child, levels - 1);
    }
    context.artifacts.set(value, found);
  }
  return found;
}

function unionDeclaresItem(context: RepairContext, branches: readonly unknown[]): boolean {
  let owns = context.itemOwners.get(branches);
  if (owns === undefined) {
    const visited = new Set<unknown>();
    owns = branches.some((branch) => declaresItemProperty(context.root, branch, visited));
    context.itemOwners.set(branches, owns);
  }
  return owns;
}

function declaresItemProperty(
  root: SchemaObject,
  branch: unknown,
  visited = new Set<unknown>(),
): boolean {
  if (!isPlainRecord(branch) || visited.has(branch)) return false;
  visited.add(branch);
  if (ownsItemProperty(branch)) return true;
  const ref = branch['$ref'];
  if (typeof ref === 'string' && declaresItemProperty(root, resolveJsonPointer(root, ref), visited)) {
    return true;
  }
  return (['allOf', 'anyOf', 'oneOf'] as const).some((keyword) => {
    const branches = branch[keyword];
    return (
      Array.isArray(branches) &&
      branches.some((nested) => declaresItemProperty(root, nested, visited))
    );
  });
}

function ownsItemProperty(node: SchemaObject): boolean {
  const properties = node['properties'];
  if (!isPlainRecord(properties) || !Object.hasOwn(properties, 'item')) return false;
  const nodeType = node['type'];
  const types: unknown[] = Array.isArray(nodeType) ? nodeType : [nodeType];
  return nodeType === undefined || types.includes('object');
}

function branchVerdict(context: RepairContext, branch: unknown, value: unknown): SchemaVerdict {
  if (!isPlainRecord(branch)) return checkSchema(branch, value);
  if (excludesRepairs(context, branch, value)) return 'invalid';
  return memoized(context.verdicts, branch, value, 'unsupported', () => {
    spendRepairWork(context);
    return checkSchema(scopedBranch(context.root, branch), value);
  });
}

function scopedBranch(root: SchemaObject, branch: unknown): unknown {
  if (!isPlainRecord(branch)) return branch;
  let scope = scopedBranches.get(root);
  if (scope === undefined) {
    scope = { branches: new WeakMap() };
    scopedBranches.set(root, scope);
  }
  let scoped = scope.branches.get(branch);
  if (scoped === undefined) {
    const definitions = usedDefinitions(root, branch);
    if (definitions === undefined) {
      scope.rebasedRoot ??= rebaseRefs(root);
      scoped = {
        $defs: { [SCOPE_ROOT]: scope.rebasedRoot, [SCOPE_BRANCH]: rebaseRefs(branch) },
        $ref: `#/$defs/${SCOPE_BRANCH}`,
      };
    } else {
      scoped = Object.keys(definitions).length > 0 ? { ...definitions, ...branch } : branch;
    }
    scope.branches.set(branch, scoped);
  }
  return scoped;
}

function usedDefinitions(
  root: SchemaObject,
  branch: SchemaObject,
): Record<string, SchemaObject> | undefined {
  const used: Record<string, SchemaObject> = {};
  const whole = new Set<string>();
  const visited = new Set<unknown>();
  const pending: unknown[] = [branch];
  while (pending.length > 0) {
    const current = pending.pop();
    if (current === null || typeof current !== 'object' || visited.has(current)) continue;
    visited.add(current);
    if (Array.isArray(current)) {
      for (const child of current) pending.push(child);
    } else if (isPlainRecord(current)) {
      const ref = current['$ref'];
      if (typeof ref === 'string') {
        const keyword = definitionsKeyword(ref);
        if (keyword === undefined) return undefined;
        const owner = Object.hasOwn(branch, keyword) ? branch : root;
        const map = root[keyword];
        if (owner === root && isPlainRecord(map) && !whole.has(keyword)) {
          const name = definitionName(ref, keyword);
          if (name !== undefined && Object.hasOwn(map, name)) {
            const target = used[keyword] ?? (used[keyword] = {});
            target[name] = map[name];
            pending.push(map[name]);
          } else {
            whole.add(keyword);
            used[keyword] = map;
            pending.push(map);
          }
        }
        pending.push(resolveJsonPointer(owner, ref));
      }
      for (const child of Object.values(current)) pending.push(child);
    }
  }
  return used;
}

function definitionName(ref: string, keyword: '$defs' | 'definitions'): string | undefined {
  const segment = ref.slice(keyword.length + 3).split('/')[0];
  if (segment === undefined) return undefined;
  try {
    return decodeURIComponent(segment).replaceAll('~1', '/').replaceAll('~0', '~');
  } catch {
    return undefined;
  }
}

function definitionsKeyword(ref: string): '$defs' | 'definitions' | undefined {
  if (ref.startsWith('#/$defs/')) return '$defs';
  return ref.startsWith('#/definitions/') ? 'definitions' : undefined;
}

function rebaseRefs(schema: unknown): unknown {
  if (Array.isArray(schema)) return schema.map(rebaseRefs);
  if (!isPlainRecord(schema)) return schema;
  return Object.fromEntries(
    Object.entries(schema).map(([key, child]) => [
      key,
      key === '$ref' && typeof child === 'string' && (child === '#' || child.startsWith('#/'))
        ? `#/$defs/${SCOPE_ROOT}${child.slice(1)}`
        : rebaseRefs(child),
    ]),
  );
}

function repairShape(
  context: RepairContext,
  type: unknown,
  value: unknown,
  pass: RepairPass,
): unknown {
  const types = new Set(
    (Array.isArray(type) ? type : [type]).filter((entry): entry is string => typeof entry === 'string'),
  );
  if (types.size === 0) return value;
  if (typeof value === 'string') {
    if (types.has('string')) return value;
    const text = value.trim();
    if (types.has('array') && text.startsWith('[')) {
      const parsed = parseJsonText(context, text);
      if (Array.isArray(parsed)) return parsed;
    }
    if (types.has('object') && text.startsWith('{')) {
      const parsed = parseJsonText(context, text);
      if (isPlainRecord(parsed)) return parsed;
    }
    if (pass === 'structure') return value;
    if (types.has('integer') || types.has('number')) {
      const parsed = jsonNumberLiteral(text, types.has('number'));
      if (parsed !== undefined) return parsed;
    }
    if (types.has('boolean') && (value === 'true' || value === 'false')) return value === 'true';
    return value;
  }
  if (isPlainRecord(value) && types.has('array') && !types.has('object')) {
    const keys = Object.keys(value);
    if (keys.length === 1 && keys[0] === 'item') {
      const wrapped = value['item'];
      return Array.isArray(wrapped) ? wrapped : [wrapped];
    }
  }
  return value;
}

function decimalValue(match: RegExpExecArray): string {
  const integer = match[1] ?? '';
  const fraction = match[2] ?? '';
  let digits = `${integer}${fraction}`;
  let point = integer.length + Number(match[3]?.slice(1) ?? 0);
  const leading = digits.length - digits.replace(/^0+/, '').length;
  digits = digits.slice(leading).replace(/0+$/, '');
  point -= leading;
  return digits === '' ? '' : `${match[0].startsWith('-') ? '-' : ''}${digits}e${point}`;
}

function jsonNumberLiteral(text: string, allowFraction: boolean): number | undefined {
  if (text.length > MAX_JSON_NUMBER_LITERAL_LENGTH) return undefined;
  const match = JSON_NUMBER_LITERAL.exec(text);
  if (match === null) return undefined;
  const parsed = Number(text);
  const printed = JSON_NUMBER_LITERAL.exec(String(parsed));
  if (printed === null || decimalValue(printed) !== decimalValue(match)) return undefined;
  return allowFraction || Number.isSafeInteger(parsed) ? parsed : undefined;
}

function parseJsonText(context: RepairContext, text: string): unknown {
  if (text.length > MAX_REPAIR_JSON_TEXT_LENGTH) return undefined;
  if (context.texts.has(text)) return context.texts.get(text);
  spendRepairWork(context, 1 + Math.floor(text.length / JSON_TEXT_CHARS_PER_WORK));
  const parsed = decodeJsonText(text);
  context.texts.set(text, parsed);
  return parsed;
}

function decodeJsonText(text: string): unknown {
  let rejected = false;
  const reviver: (
    this: unknown,
    key: string,
    value: unknown,
    context?: { readonly source?: unknown },
  ) => unknown = function (key, value, context) {
    if (key === '__proto__' && isPlainRecord(this)) rejected = true;
    else if (typeof value === 'number') {
      const source = context?.source;
      if (typeof source !== 'string' || jsonNumberLiteral(source, true) === undefined) {
        rejected = true;
      }
    }
    return value;
  };
  let parsed: unknown;
  try {
    parsed = JSON.parse(text, reviver as Parameters<typeof JSON.parse>[1]);
  } catch {
    return undefined;
  }
  return rejected ? undefined : parsed;
}

function copyJsonTree(value: unknown): unknown {
  if (value === null || typeof value !== 'object') return value;
  const copyOf = (child: unknown, pending: [object, object][]): unknown => {
    if (child === null || typeof child !== 'object') return child;
    const copied = Array.isArray(child) ? [] : {};
    pending.push([child, copied]);
    return copied;
  };
  const pending: [object, object][] = [];
  const root = copyOf(value, pending);
  for (let next = pending.pop(); next !== undefined; next = pending.pop()) {
    const [source, target] = next;
    if (Array.isArray(source)) {
      for (const child of source) (target as unknown[]).push(copyOf(child, pending));
      continue;
    }
    for (const key of Object.keys(source)) {
      Object.defineProperty(target, key, {
        value: copyOf((source as SchemaObject)[key], pending),
        enumerable: true,
        writable: true,
        configurable: true,
      });
    }
  }
  return root;
}

function isPlainRecord(value: unknown): value is SchemaObject {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}
