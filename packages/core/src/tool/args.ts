import Ajv, { type ErrorObject, type ValidateFunction } from 'ajv';
import Ajv2019 from 'ajv/dist/2019';
import Ajv2020 from 'ajv/dist/2020';
import addFormats from 'ajv-formats';

import { log } from '#/utils/log';

type AnyAjv = Ajv | Ajv2019 | Ajv2020;

const ajvOptions = {
  strict: false,
  allErrors: true,
  logger: {
    log: (...args: unknown[]) => log.debug(args.map(String).join(' ')),
    warn: (...args: unknown[]) => log.warn(args.map(String).join(' ')),
    error: (...args: unknown[]) => log.error(args.map(String).join(' ')),
  },
};

type AjvClass = typeof Ajv | typeof Ajv2019 | typeof Ajv2020;

const schemaCheckers = new Map<AjvClass, AnyAjv>();

function schemaCheckerFor(ajvClass: AjvClass): AnyAjv {
  let checker = schemaCheckers.get(ajvClass);
  if (checker === undefined) {
    checker = new ajvClass(ajvOptions);
    addFormats(checker);
    schemaCheckers.set(ajvClass, checker);
  }
  return checker;
}

function compileAlone(schema: Record<string, unknown>): ToolArgsValidator {
  const ajvClass = ajvClassFor(schema);
  void schemaCheckerFor(ajvClass).validateSchema(schema, true);
  const ajv = new ajvClass({ ...ajvOptions, validateSchema: false });
  addFormats(ajv);
  return ajv.compile(schema) as ToolArgsValidator;
}

const DRAFT_2019_KEYWORDS = new Set([
  'dependentRequired',
  'dependentSchemas',
  'maxContains',
  'minContains',
  'unevaluatedItems',
  'unevaluatedProperties',
  '$recursiveAnchor',
  '$recursiveRef',
]);

const DRAFT_2020_KEYWORDS = new Set(['prefixItems', '$dynamicAnchor', '$dynamicRef']);

function ajvClassFor(schema: Record<string, unknown>): AjvClass {
  const $schema = schema['$schema'];
  if (typeof $schema === 'string') {
    if ($schema.includes('2020-12')) return Ajv2020;
    if ($schema.includes('2019-09')) return Ajv2019;
    return Ajv;
  }
  if (containsSchemaKeyword(schema, DRAFT_2020_KEYWORDS)) return Ajv2020;
  if (containsSchemaKeyword(schema, DRAFT_2019_KEYWORDS)) return Ajv2019;
  return Ajv;
}

function containsSchemaKeyword(value: unknown, keywords: ReadonlySet<string>): boolean {
  if (Array.isArray(value)) {
    return value.some((item) => containsSchemaKeyword(item, keywords));
  }
  if (typeof value !== 'object' || value === null) return false;
  for (const [key, child] of Object.entries(value)) {
    if (keywords.has(key)) return true;
    if (containsSchemaKeyword(child, keywords)) return true;
  }
  return false;
}

export type JsonType = null | number | string | boolean | JsonArray | JsonObject;

export interface JsonArray extends Array<JsonType> {}

export interface JsonObject extends Record<string, JsonType> {}

export type ToolArgsValidator = ValidateFunction<JsonType>;

const compiledValidators = new WeakMap<Record<string, unknown>, ToolArgsValidator>();

export const TOOL_ARGUMENTS_EXCERPT_MAX_CHARS = 2000;

export function formatToolArgumentsExcerpt(raw: string): string {
  if (raw.length <= TOOL_ARGUMENTS_EXCERPT_MAX_CHARS) return raw;
  const omitted = raw.length - TOOL_ARGUMENTS_EXCERPT_MAX_CHARS;
  return `${raw.slice(0, TOOL_ARGUMENTS_EXCERPT_MAX_CHARS)}\n[truncated ${omitted} characters]`;
}

export function formatToolArgumentsIssue(issue: string, received: string): string {
  return `${issue}\n\nReceived arguments:\n${formatToolArgumentsExcerpt(received)}`;
}

export function invalidToolArgsMessage(toolName: string, issue: string): string {
  return `Invalid args for tool "${toolName}": ${issue}\n\nUpdate the arguments and call the tool again.`;
}

function formatValidationError(error: ErrorObject): string {
  if (error.keyword === 'required' && 'missingProperty' in error.params) {
    return `must have required property '${String(error.params['missingProperty'])}'`;
  }

  if (error.keyword === 'additionalProperties' && 'additionalProperty' in error.params) {
    return `must NOT have additional property '${String(error.params['additionalProperty'])}'`;
  }

  const path = error.instancePath ? `${error.instancePath} ` : '';
  return `${path}${error.message ?? 'is invalid'}`;
}

export function compileToolArgsValidator(schema: Record<string, unknown>): ToolArgsValidator {
  const cached = compiledValidators.get(schema);
  if (cached !== undefined) return cached;
  const compiled = compileAlone(schema);
  compiledValidators.set(schema, compiled);
  return compiled;
}

export function validateToolArgs(validator: ToolArgsValidator, args: JsonType): string | null {
  const valid = validator(args);
  if (valid) {
    return null;
  }

  const errors = validator.errors ?? [];
  if (errors.length === 0) {
    return 'Tool parameter validation failed';
  }

  return errors.map((error) => formatValidationError(error)).join('; ');
}

export function parseToolCallArguments(raw: unknown): {
  readonly data: unknown;
  readonly parseFailed: boolean;
  readonly error?: string;
} {
  if (raw === null || raw === undefined || (typeof raw === 'string' && raw.length === 0)) {
    return { data: {}, parseFailed: false };
  }
  if (typeof raw !== 'string') {
    return { data: raw, parseFailed: false };
  }
  try {
    return { data: JSON.parse(raw) as unknown, parseFailed: false };
  } catch (error) {
    return {
      data: {},
      parseFailed: true,
      error: error instanceof Error ? error.message : String(error),
    };
  }
}
