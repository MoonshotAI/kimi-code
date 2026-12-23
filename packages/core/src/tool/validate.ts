import {
  compileToolArgsValidator,
  validateToolArgs,
  type JsonType,
  type ToolArgsValidator,
} from '#/tool/args';

import type { ExecutableTool } from './types';

export function toolArgsError(tool: ExecutableTool<any, any, any, any>, args: unknown): string | null {
  let validator: ToolArgsValidator;
  try {
    validator = compileToolArgsValidator(tool.parameters);
  } catch (error) {
    return error instanceof Error ? error.message : String(error);
  }
  return validateToolArgs(validator, args as JsonType);
}
