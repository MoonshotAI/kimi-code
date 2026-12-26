import { expect, it } from 'vitest';
import { z } from 'zod';

import { EVENT2_REGISTRY } from '#/app/event/event2';
import '#/index';

function missingFieldFailures(schema: unknown, path: string, seen = new Set<unknown>()): string[] {
  if (seen.has(schema)) return [];
  seen.add(schema);
  if (schema instanceof z.ZodObject) {
    return Object.entries(schema.shape as Record<string, z.ZodType>).flatMap(([key, field]) => {
      const rejected = field.safeParse(undefined).success && !z.object({ [key]: field }).safeParse({}).success;
      return [...(rejected ? [`${path}.${key}`] : []), ...missingFieldFailures(field, `${path}.${key}`, seen)];
    });
  }
  if (schema instanceof z.ZodArray) return missingFieldFailures(schema.element, `${path}[]`, seen);
  if (schema instanceof z.ZodRecord) return missingFieldFailures(schema.valueType, `${path}{}`, seen);
  if (schema instanceof z.ZodPipe) return [schema.in, schema.out].flatMap((side) => missingFieldFailures(side, path, seen));
  if (schema instanceof z.ZodUnion) return schema.options.flatMap((option) => missingFieldFailures(option, path, seen));
  if (
    schema instanceof z.ZodOptional ||
    schema instanceof z.ZodNullable ||
    schema instanceof z.ZodReadonly ||
    schema instanceof z.ZodDefault ||
    schema instanceof z.ZodCatch
  ) {
    return missingFieldFailures(schema.unwrap(), path, seen);
  }
  return [];
}

it('reads stored records that lack a field whose value may be undefined', () => {
  const durable = [...EVENT2_REGISTRY.values()].filter((cls) => cls.durable && cls.schema !== undefined);
  expect(durable.length).toBeGreaterThan(40);
  expect(durable.flatMap((cls) => missingFieldFailures(cls.schema, cls.type))).toEqual([]);
});
