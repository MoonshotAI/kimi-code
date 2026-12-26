import { preview, rejection, type Rejection } from '#/model/acceptance/shared';
import { asArray, asRecord } from '#/model/protocols/json';

const SCHEMA_MAPS = ['properties', '$defs', 'definitions', 'patternProperties'] as const;
const SCHEMA_LISTS = ['anyOf', 'oneOf', 'allOf', 'prefixItems'] as const;
const SCHEMA_SLOTS = ['items', 'additionalProperties', 'not', 'contains', 'propertyNames'] as const;

type Json = Record<string, unknown>;

export function kimiRootProblem(where: string, schema: unknown): Rejection | undefined {
  const root = asRecord(schema);
  if (root['type'] === 'object') return undefined;
  return rejection(
    `${where} has a parameter schema whose root is not an object schema, which Kimi rejects: got ${preview(schema)}`,
    'Invalid request: tools.function.parameters.type is required and must be "object"',
  );
}

export function mfjsProblems(where: string, schema: unknown): Rejection[] {
  const problems: Rejection[] = [];
  const visit = (node: unknown, path: string): void => {
    if (typeof node !== 'object' || node === null || Array.isArray(node)) return;
    const record = node as Json;
    problems.push(
      ...nodeProblems(record).map((problem) =>
        rejection(
          `${where} parameters${path}: ${problem}, which Kimi rejects as not a valid Moonshot flavored JSON schema`,
          `Invalid request: tools.function.parameters is not a valid moonshot flavored json schema, details: <At path '${path.slice(1)}': ${problem}>`,
        ),
      ),
    );
    for (const key of SCHEMA_MAPS) {
      for (const [name, child] of Object.entries(asRecord(record[key]))) visit(child, `${path}.${key}.${name}`);
    }
    for (const key of SCHEMA_LISTS) asArray(record[key]).forEach((child, index) => visit(child, `${path}.${key}[${index}]`));
    for (const key of SCHEMA_SLOTS) {
      if (!Array.isArray(record[key])) visit(record[key], `${path}.${key}`);
    }
  };
  visit(schema, '');
  return problems;
}

function nodeProblems(node: Json): string[] {
  const problems: string[] = [];
  const type = node['type'];
  if (Array.isArray(type)) problems.push(`type is the array ${preview(type)}`);
  if (Array.isArray(node['enum'])) problems.push(...enumProblems(node['enum'], type));
  const properties = node['properties'];
  if (typeof properties === 'object' && properties !== null && !Array.isArray(properties)) {
    for (const [name, child] of Object.entries(properties)) {
      if (typeof child !== 'object' || child === null || Array.isArray(child)) problems.push(`property schema for '${name}' must be an object`);
    }
    const undefinedNames = asArray(node['required']).filter((name) => typeof name !== 'string' || !Object.hasOwn(properties, name));
    if (undefinedNames.length > 0) problems.push(`required names ${undefinedNames.map((name) => JSON.stringify(name)).join(', ')}, which properties does not define`);
  }
  return problems;
}

function enumProblems(values: readonly unknown[], type: unknown): string[] {
  const kinds = new Set(values.map(enumKind));
  if (kinds.has('other')) return [`enum ${preview(values)} holds a value that is neither a string nor a number`];
  if (kinds.size > 1) return [`enum ${preview(values)} mixes strings and numbers`];
  const [kind] = kinds;
  if (typeof type !== 'string' || kind === undefined) return [];
  const matches = kind === 'string' ? type === 'string' : type === 'number' || (type === 'integer' && values.every(Number.isInteger));
  return matches ? [] : [`enum ${preview(values)} does not match type ${JSON.stringify(type)}`];
}

function enumKind(value: unknown): 'string' | 'number' | 'other' {
  if (typeof value === 'string') return 'string';
  if (typeof value === 'number' && Number.isFinite(value)) return 'number';
  return 'other';
}
