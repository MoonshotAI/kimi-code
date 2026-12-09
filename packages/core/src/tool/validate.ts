import {
  compileToolArgsValidator,
  validateToolArgs,
  validParameterNamesFromSchema,
  type JsonType,
  type ToolArgsValidator,
} from '#/tool/args';
import { repairToolArgs, type ToolArgsRepairResult } from '#/tool/repair';

import type { ExecutableTool } from './types';

export { repairToolArgs, type ToolArgsRepairResult };

interface CachedValidator {
  readonly schema: Record<string, unknown>;
  readonly validator: ToolArgsValidator;
}

const validators = new WeakMap<object, CachedValidator>();

export function toolArgsError(tool: ExecutableTool<any, any, any, any>, args: unknown): string | null {
  const schema = tool.parameters;
  let cached = validators.get(tool);
  if (cached === undefined || cached.schema !== schema) {
    try {
      cached = { schema, validator: compileToolArgsValidator(schema) };
      validators.set(tool, cached);
    } catch (error) {
      return error instanceof Error ? error.message : String(error);
    }
  }
  return validateToolArgs(cached.validator, args as JsonType, validParameterNamesFromSchema(schema));
}
