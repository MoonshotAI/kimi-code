import { misuse, preview, rejection, type Rejection } from '#/model/acceptance/shared';
import { asArray, asRecord } from '#/model/protocols/json';

const SCHEMA_MAPS = ['properties', '$defs', 'definitions', 'patternProperties'] as const;
const SCHEMA_LISTS = ['anyOf', 'oneOf', 'allOf', 'prefixItems'] as const;
const SCHEMA_SLOTS = ['items', 'additionalProperties', 'not', 'contains', 'propertyNames'] as const;

/** The service accepted 119,688 bytes and refused 120,548. */
const SCHEMA_BYTES = 120_000;

type Json = Record<string, unknown>;

interface SchemaProblem {
  /** Where the problem is, in the words of the service: `properties.value.anyOf`. */
  readonly path: string;
  readonly problem: string;
  /** What the service answers. The other problems only break what the documentation of the Moonshot flavored JSON schema asks for. */
  readonly refusal?: string;
}

/** What Kimi says to the parameters of a function in the list of tools. */
export function schemaRejections(where: string, schema: unknown): Rejection[] {
  const wrong = notASchema(where, schema);
  if (wrong !== undefined) return [wrong];
  const root = asRecord(schema);
  if (Object.keys(root).length === 0) return [];
  if (root['type'] !== 'object') {
    const type = root['type'];
    return [
      rejection(
        `${where} has a parameter schema whose root is not an object schema, which Kimi rejects: got ${preview(schema)}`,
        typeof type === 'string' ? `tools.function.parameters.type must be "object", got ${type}` : 'tools.function.parameters.type is required and must be "object"',
      ),
    ];
  }
  const bytes = Buffer.byteLength(JSON.stringify(schema));
  const problems = bytes > SCHEMA_BYTES ? [{ path: 'root', problem: `the schema has ${bytes} bytes, more than ${SCHEMA_BYTES}`, refusal: 'schema exceeds maximum allowed size' }] : problemsOf(schema);
  return problems.map(({ path, problem, refusal }) =>
    refusal === undefined
      ? documented(where, path, problem)
      : rejection(`${where} parameters at ${path}: ${problem}, which Kimi rejects as not a valid Moonshot flavored JSON schema`, `tools.function.parameters is not a valid moonshot flavored json schema, details: <At path '${path}': ${refusal}>`),
  );
}

/** What the documentation has against the parameters of a function. Kimi accepts them in a message. */
export function schemaProblems(where: string, schema: unknown): Rejection[] {
  const wrong = notASchema(where, schema);
  if (wrong !== undefined) return [wrong];
  if (Object.keys(asRecord(schema)).length === 0) return [];
  const root = asRecord(schema)['type'] === 'object' ? [] : [documented(where, 'root', `the root ${preview(schema)} is not an object schema`)];
  return [...root, ...problemsOf(schema).map(({ path, problem }) => documented(where, path, problem))];
}

function notASchema(where: string, schema: unknown): Rejection | undefined {
  if (schema === null || (typeof schema === 'object' && !Array.isArray(schema))) return undefined;
  return rejection(`${where} has the parameters ${preview(schema)}, which are no schema, and Kimi rejects them`, 'Invalid request Error');
}

function documented(where: string, path: string, problem: string): Rejection {
  return misuse(`${where} parameters at ${path}: ${problem}, which Moonshot flavored JSON schema does not allow, although Kimi accepts it`);
}

function problemsOf(schema: unknown): SchemaProblem[] {
  const problems: SchemaProblem[] = [];
  const visit = (node: unknown, path: readonly string[]): void => {
    if (typeof node !== 'object' || node === null || Array.isArray(node)) return;
    const record = node as Json;
    problems.push(...nodeProblems(record, path, schema));
    for (const key of SCHEMA_MAPS) {
      for (const [name, child] of Object.entries(asRecord(record[key]))) visit(child, [...path, key, name]);
    }
    for (const key of SCHEMA_LISTS) {
      for (const child of asArray(record[key])) visit(child, [...path, key]);
    }
    for (const key of SCHEMA_SLOTS) {
      if (!Array.isArray(record[key])) visit(record[key], [...path, key]);
    }
  };
  visit(schema, []);
  return problems;
}

function nodeProblems(node: Json, at: readonly string[], root: unknown): SchemaProblem[] {
  const problems: SchemaProblem[] = [];
  const add = (problem: string, refusal?: string, key?: string): void => {
    problems.push({ path: [...at, ...(key === undefined ? [] : [key])].join('.') || 'root', problem, refusal });
  };
  const { type, properties, $ref: reference } = node;
  if (Array.isArray(type)) add(`type is the array ${preview(type)}`);
  if (Array.isArray(node['enum'])) {
    if (type === undefined) add(`enum ${preview(node['enum'])} has no type`, 'type is not defined');
    else for (const problem of enumProblems(node['enum'], type)) add(problem);
  }
  if (typeof reference === 'string' && reference.startsWith('#/') && !isDefined(reference, root)) add(`$ref ${JSON.stringify(reference)} points to nothing`, `$defs not found for reference: ${reference}`, '$ref');
  if (typeof properties === 'object' && properties !== null && !Array.isArray(properties)) {
    for (const [name, child] of Object.entries(properties)) {
      if (typeof child !== 'object' || child === null || Array.isArray(child)) add(`the schema of property ${JSON.stringify(name)} is ${preview(child)}, not an object`, `property schema for '${name}' must be an object`, 'properties');
    }
    const undefinedNames = asArray(node['required']).filter((name) => typeof name !== 'string' || !Object.hasOwn(properties, name));
    if (undefinedNames.length > 0) add(`required names ${undefinedNames.map((name) => JSON.stringify(name)).join(', ')}, which properties does not define`);
  }
  return problems;
}

function isDefined(reference: string, root: unknown): boolean {
  let node = root;
  for (const step of reference.slice(2).split('/')) {
    const key = decoded(step).replaceAll('~1', '/').replaceAll('~0', '~');
    if (typeof node !== 'object' || node === null || !Object.hasOwn(node, key)) return false;
    node = (node as Json)[key];
  }
  return true;
}

function decoded(step: string): string {
  try {
    return decodeURIComponent(step);
  } catch {
    return step;
  }
}

/** The documentation allows strings and numbers. Kimi also accepts the other values with their own type, and the product sends them that way. */
function enumProblems(values: readonly unknown[], type: unknown): string[] {
  const kinds = new Set(values.map(enumKind));
  if (typeof type === 'string' && values.every((value) => jsonType(value) === type)) return [];
  if (kinds.has('other')) return [`enum ${preview(values)} holds a value that is neither a string nor a number`];
  if (kinds.size > 1) return [`enum ${preview(values)} mixes strings and numbers`];
  const [kind] = kinds;
  if (typeof type !== 'string' || kind === undefined) return [];
  const matches = kind === 'string' ? type === 'string' : type === 'number' || (type === 'integer' && values.every(Number.isInteger));
  return matches ? [] : [`enum ${preview(values)} does not match type ${JSON.stringify(type)}`];
}

function jsonType(value: unknown): string {
  if (value === null) return 'null';
  return Array.isArray(value) ? 'array' : typeof value;
}

function enumKind(value: unknown): 'string' | 'number' | 'other' {
  if (typeof value === 'string') return 'string';
  if (typeof value === 'number' && Number.isFinite(value)) return 'number';
  return 'other';
}
