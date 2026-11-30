import { SyntaxRequestFormatError } from '#/llm/protocol/errors';

import {
  derefJsonSchema as derefSanitizedSchema,
  sanitizeMcpSchema,
} from './schema-sanitize';

export function derefJsonSchema(schema: Record<string, unknown>): Record<string, unknown> {
  return derefSanitizedSchema(schema as Parameters<typeof derefSanitizedSchema>[0]);
}

export function normalizeKimiToolSchema(schema: Record<string, unknown>): Record<string, unknown> {
  if (typeof schema !== 'object' || schema === null || Array.isArray(schema)) {
    throw new SyntaxRequestFormatError('JSON Schema root must normalize to an object.');
  }
  return sanitizeMcpSchema(schema);
}
