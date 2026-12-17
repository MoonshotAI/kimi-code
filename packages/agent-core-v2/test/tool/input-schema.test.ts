import { describe, expect, it } from 'vitest';
import { z } from 'zod';

import { BashInputSchema } from '#/agent/tools/os/bash/bash';
import { GlobInputSchema } from '#/agent/tools/os/glob/glob';
import { GrepInputSchema } from '#/agent/tools/os/grep/grep';
import { ReadInputSchema, ReadPublishedInputSchema } from '#/agent/tools/os/read/read';
import { WriteInputSchema } from '#/agent/tools/os/write/write';
import { EditInputSchema } from '#/agent/tools/edit/edit';
import { ReadMediaFileInputSchema } from '#/agent/tools/read-media-file/read-media-file';
import { TaskListInputSchema } from '#/features/task/tools/task-list/task-list';
import { TaskOutputInputSchema } from '#/features/task/tools/task-output/task-output';
import { TaskStopInputSchema } from '#/features/task/tools/task-stop/task-stop';
import { WaitForInputSchema } from '#/features/task/tools/task-wait/task-wait';
import {
  compileToolArgsValidator,
  validateToolArgs,
} from '#/tool/args-validator';
import { toInputJsonSchema } from '#/tool/input-schema';

function collectUnionNodes(schema: unknown, acc: string[] = [], path = ''): string[] {
  if (Array.isArray(schema)) {
    schema.forEach((item, index) => {
      collectUnionNodes(item, acc, `${path}[${String(index)}]`);
    });
    return acc;
  }
  if (typeof schema !== 'object' || schema === null) return acc;
  for (const key of ['anyOf', 'oneOf']) {
    if (key in schema) acc.push(`${path}/${key}`);
  }
  for (const [key, value] of Object.entries(schema)) {
    if (key === 'anyOf' || key === 'oneOf') continue;
    collectUnionNodes(value, acc, `${path}/${key}`);
  }
  return acc;
}

function collectRequired(schema: unknown, acc: string[] = []): string[] {
  if (Array.isArray(schema)) {
    for (const item of schema) collectRequired(item, acc);
    return acc;
  }
  if (typeof schema !== 'object' || schema === null) return acc;
  for (const [key, value] of Object.entries(schema)) {
    if (key === 'required' && Array.isArray(value)) {
      for (const name of value) if (typeof name === 'string') acc.push(name);
    } else {
      collectRequired(value, acc);
    }
  }
  return acc;
}

describe('tool input JSON Schema', () => {
  const inputSchema = z
    .object({
      mode: z.enum(['read', 'write']).default('read'),
      items: z
        .array(
          z
            .object({
              label: z.string(),
              description: z.string().default(''),
            })
            .strict(),
        )
        .default([]),
    })
    .strict();

  it('keeps defaulted fields out of `required`', () => {
    const schema = toInputJsonSchema(inputSchema);
    const required = collectRequired(schema);

    expect(required).not.toContain('mode');
    expect(required).not.toContain('items');
    expect(required).not.toContain('description');
    expect(required).toContain('label');
  });

  it('accepts an empty object through runtime argument validation', () => {
    const schema = toInputJsonSchema(inputSchema);
    const validator = compileToolArgsValidator(schema);

    expect(validateToolArgs(validator, {})).toBeNull();
  });

  it('rejects an unknown top-level argument through runtime validation', () => {
    const schema = toInputJsonSchema(inputSchema);
    const validator = compileToolArgsValidator(schema);

    expect(validateToolArgs(validator, { bogus: true })).not.toBeNull();
  });

  it('rejects an unknown nested argument through runtime validation', () => {
    const schema = toInputJsonSchema(inputSchema);
    const validator = compileToolArgsValidator(schema);

    expect(
      validateToolArgs(validator, {
        items: [{ label: 'A', bogus: true }],
      }),
    ).not.toBeNull();
  });
});

describe('Read tool input JSON Schema', () => {
  const schema = toInputJsonSchema(ReadPublishedInputSchema);
  const properties = schema['properties'] as Record<string, Record<string, unknown>>;

  it('publishes line_offset as a plain integer', () => {
    expect(collectUnionNodes(schema)).toEqual([]);
    expect(properties['line_offset']).toMatchObject({ type: 'integer' });
  });

  it('accepts an integer line_offset and rejects a string one', () => {
    const validator = compileToolArgsValidator(schema);

    expect(validateToolArgs(validator, { path: 'a.txt', line_offset: 100 })).toBeNull();
    expect(validateToolArgs(validator, { path: 'a.txt', line_offset: -100 })).toBeNull();
    expect(validateToolArgs(validator, { path: 'a.txt', line_offset: '100' })).not.toBeNull();
  });

  it('keeps rejecting a zero offset in the input schema', () => {
    expect(ReadInputSchema.safeParse({ path: 'a.txt', line_offset: 0 }).success).toBe(false);
  });
});

describe('built-in tool input JSON Schema', () => {
  const builtInToolSchemas: ReadonlyArray<readonly [string, z.ZodType]> = [
    ['Bash', BashInputSchema],
    ['Edit', EditInputSchema],
    ['Glob', GlobInputSchema],
    ['Grep', GrepInputSchema],
    ['Read', ReadPublishedInputSchema],
    ['ReadMediaFile', ReadMediaFileInputSchema],
    ['TaskList', TaskListInputSchema],
    ['TaskOutput', TaskOutputInputSchema],
    ['TaskStop', TaskStopInputSchema],
    ['WaitFor', WaitForInputSchema],
    ['Write', WriteInputSchema],
  ];

  it.each(builtInToolSchemas)('publishes %s without union types', (_name, toolSchema) => {
    expect(collectUnionNodes(toInputJsonSchema(toolSchema))).toEqual([]);
  });
});
