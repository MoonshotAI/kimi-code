import assert from 'node:assert/strict';

import Ajv2020 from 'ajv/dist/2020';
import { describe, expect, it } from 'vitest';

import { openAIProtocol, type OpenAIOptions } from '#/llm/builtin/protocol/openai/index';
import { kimiOpenAIProtocol } from '#/llm/builtin/provider/kimi/protocol';
import { derefJsonSchema, normalizeKimiToolSchema } from '#/llm/builtin/provider/kimi/schema';
import { SyntaxRequestFormatError } from '#/llm/protocol/errors';

import { testModule } from '../harness';

type Schema = Record<string, unknown>;

function compile2020(schema: Schema) {
  return new Ajv2020({ strict: false }).compile({
    $schema: 'https://json-schema.org/draft/2020-12/schema',
    ...schema,
  });
}

function prop(schema: Schema, name: string): Schema {
  return (schema['properties'] as Record<string, Schema>)[name]!;
}

function collectRefs(node: unknown, refs: string[] = []): string[] {
  if (Array.isArray(node)) {
    for (const item of node) collectRefs(item, refs);
    return refs;
  }
  if (typeof node !== 'object' || node === null) return refs;
  for (const [key, value] of Object.entries(node)) {
    if (key === '$ref' && typeof value === 'string') refs.push(value);
    else collectRefs(value, refs);
  }
  return refs;
}

function assertRequiredSubsetOfProperties(node: unknown): void {
  if (Array.isArray(node)) {
    for (const item of node) assertRequiredSubsetOfProperties(item);
    return;
  }
  if (typeof node !== 'object' || node === null) return;
  const record = node as Schema;
  if (Array.isArray(record['required']) && typeof record['properties'] === 'object' && record['properties'] !== null) {
    const keys = Object.keys(record['properties'] as Schema);
    for (const req of record['required']) {
      assert.ok(keys.includes(req as string), `required property ${String(req)} must be defined in properties`);
    }
  }
  for (const value of Object.values(record)) {
    assertRequiredSubsetOfProperties(value);
  }
}

describe('normalizeKimiToolSchema baseline contracts', () => {
  it('rejects non-object roots', () => {
    expect(() => normalizeKimiToolSchema([] as unknown as Schema)).toThrow(SyntaxRequestFormatError);
    expect(() => normalizeKimiToolSchema(null as unknown as Schema)).toThrow(SyntaxRequestFormatError);
  });

  it('types empty and annotation-only roots as object parameters', () => {
    expect(normalizeKimiToolSchema({})).toEqual({ type: 'object' });
    expect(normalizeKimiToolSchema({ description: 'no arguments' })).toEqual({
      type: 'object',
      description: 'no arguments',
    });
  });

  it('infers missing property types from enum, const, and structural keywords', () => {
    const result = normalizeKimiToolSchema({
      type: 'object',
      properties: {
        mode: { enum: ['fast', 'slow'] },
        count: { const: 3 },
        nested: { properties: { ok: { type: 'boolean' } } },
        list: { items: { type: 'number' } },
        pattern: { pattern: '^a+$' },
        bounded: { minimum: 0 },
        anything: { description: 'free text' },
      },
    });
    expect(prop(result, 'mode')['type']).toBe('string');
    expect(prop(result, 'count')['type']).toBe('integer');
    expect(prop(result, 'nested')['type']).toBe('object');
    expect(prop(result, 'list')['type']).toBe('array');
    expect(prop(result, 'pattern')['type']).toBe('string');
    expect(prop(result, 'bounded')['type']).toBe('number');
    expect(prop(result, 'anything')['type']).toBe('string');
  });

  it('reconciles contradictory type with single-type enum or const and strips irrelevant container keys', () => {
    const result = normalizeKimiToolSchema({
      type: 'object',
      properties: {
        fromEnum: {
          type: 'object',
          properties: { legacy: { type: 'string' } },
          required: ['legacy'],
          enum: ['a', 'b'],
        },
        fromConst: {
          type: 'array',
          items: { type: 'number' },
          minItems: 1,
          const: 'fixed',
        },
      },
    });
    expect(prop(result, 'fromEnum')).toEqual({ type: 'string', enum: ['a', 'b'] });
    expect(prop(result, 'fromConst')).toEqual({ type: 'string', const: 'fixed' });
  });

  it('rejects non-JSON enum or const values', () => {
    expect(() =>
      normalizeKimiToolSchema({ type: 'object', properties: { x: { enum: ['a', undefined] } } }),
    ).toThrow(SyntaxRequestFormatError);
    expect(() =>
      normalizeKimiToolSchema({ type: 'object', properties: { x: { const: 1n } } }),
    ).toThrow(SyntaxRequestFormatError);
    expect(() =>
      normalizeKimiToolSchema({ type: 'object', properties: { x: { enum: [Number.NaN, null] } } }),
    ).toThrow(SyntaxRequestFormatError);
    expect(() =>
      normalizeKimiToolSchema({ type: 'object', properties: { x: { enum: [Infinity] } } }),
    ).toThrow(SyntaxRequestFormatError);
    expect(() =>
      normalizeKimiToolSchema({ type: 'object', properties: { x: { const: -Infinity } } }),
    ).toThrow(SyntaxRequestFormatError);
  });
});

describe('normalizeKimiToolSchema mixed enums and union types', () => {
  it('splits mixed-type enum without type into typed anyOf branches', () => {
    const result = normalizeKimiToolSchema({
      type: 'object',
      properties: {
        mode: { description: 'mode', enum: ['auto', 0, 1, null] },
      },
    });
    const mode = prop(result, 'mode');
    expect(mode['type']).toBeUndefined();
    expect(mode['enum']).toBeUndefined();
    expect(mode['description']).toBe('mode');
    expect(mode['anyOf']).toEqual([
      { type: 'string', enum: ['auto'] },
      { type: 'integer', enum: [0, 1] },
      { type: 'null', enum: [null] },
    ]);
    const validate = compile2020(result);
    expect(validate({ mode: 'auto' })).toBe(true);
    expect(validate({ mode: 1 })).toBe(true);
    expect(validate({ mode: null })).toBe(true);
    expect(validate({ mode: false })).toBe(false);
  });

  it('merges integer and number enum values into number', () => {
    const result = normalizeKimiToolSchema({
      type: 'object',
      properties: { n: { enum: [1, 2.5] } },
    });
    expect(prop(result, 'n')).toEqual({ type: 'number', enum: [1, 2.5] });
  });

  it('intersects mixed enum with explicit type when values match and reconciles when none match', () => {
    const result = normalizeKimiToolSchema({
      type: 'object',
      properties: {
        matching: { type: 'string', enum: ['auto', 1, true] },
        mismatched: { type: 'number', minimum: 0, enum: ['a', 'b'] },
      },
    });
    expect(prop(result, 'matching')).toEqual({ type: 'string', enum: ['auto'] });
    expect(prop(result, 'mismatched')).toEqual({ type: 'string', minimum: 0, enum: ['a', 'b'] });
  });

  it('converts array type into anyOf and distributes type-specific constraints', () => {
    const result = normalizeKimiToolSchema({
      type: 'object',
      properties: {
        nullableName: { type: ['string', 'null'], description: 'name', minLength: 2 },
        single: { type: ['string'] },
        numeric: { type: ['integer', 'number'] },
      },
    });
    expect(prop(result, 'nullableName')).toEqual({
      description: 'name',
      anyOf: [{ type: 'string', minLength: 2 }, { type: 'null' }],
    });
    expect(prop(result, 'single')).toEqual({ type: 'string' });
    expect(prop(result, 'numeric')).toEqual({ type: 'number' });
  });

  it('keeps the object root type beside anyOf at the tool schema root', () => {
    const input = {
      type: 'object',
      $schema: 'https://json-schema.org/draft/2020-12/schema',
      description: 'Provide exactly one variant',
      anyOf: [
        {
          type: 'object',
          properties: { filename: { type: 'string' }, content: { type: 'string' } },
          required: ['filename', 'content'],
        },
        {
          type: 'object',
          properties: { filename: { type: 'string' }, source: { type: 'string' } },
          required: ['filename', 'source'],
        },
      ],
    };
    const result = normalizeKimiToolSchema(input);
    expect(result['type']).toBe('object');
    expect(result['allOf']).toBeUndefined();
    expect(result['anyOf']).toHaveLength(2);
    const original = compile2020(input);
    const validate = compile2020(result);
    for (const candidate of [{ filename: 'a.txt', content: 'hi' }, { filename: 'a.txt', source: 'https://example.com/a' }, {}]) {
      expect(validate(candidate)).toBe(original(candidate));
    }
    expect(validate({})).toBe(false);
  });

  it('keeps the object root type and root properties when converting root oneOf to anyOf', () => {
    const withRootProperties = {
      type: 'object',
      properties: { x: { type: 'number' }, y: { type: 'number' }, index: { type: 'integer' } },
      oneOf: [{ required: ['x', 'y'] }, { required: ['index'] }],
    };
    const result = normalizeKimiToolSchema(withRootProperties);
    expect(result['type']).toBe('object');
    expect(result['oneOf']).toBeUndefined();
    expect(result['allOf']).toBeUndefined();
    expect(Object.keys(result['properties'] as Schema).toSorted()).toEqual(['index', 'x', 'y']);
    expect(result['anyOf']).toHaveLength(2);
    const original = compile2020(withRootProperties);
    const validate = compile2020(result);
    for (const candidate of [{ x: 10, y: 20 }, { index: 3 }, {}, { x: 10 }]) {
      expect(validate(candidate)).toBe(original(candidate));
    }
    expect(validate({})).toBe(false);

    const bareUnion = normalizeKimiToolSchema({
      type: 'object',
      oneOf: [
        { type: 'object', properties: { app: { type: 'string' } }, required: ['app'] },
        { type: 'object', properties: { pid: { type: 'integer' } }, required: ['pid'] },
      ],
    });
    expect(bareUnion['type']).toBe('object');
    expect(bareUnion['oneOf']).toBeUndefined();
    expect(bareUnion['anyOf']).toHaveLength(2);
  });

  it('types root $ref unions and nullable object roots as object parameters', () => {
    const viaRef = normalizeKimiToolSchema({
      $ref: '#/$defs/Args',
      $defs: {
        Args: {
          oneOf: [{ type: 'object', properties: { query: { type: 'string' } }, required: ['query'] }],
        },
      },
    });
    expect(viaRef['type']).toBe('object');
    expect(viaRef['$defs']).toBeUndefined();
    expect(viaRef['anyOf']).toHaveLength(1);

    const nullableRoot = normalizeKimiToolSchema({
      type: ['object', 'null'],
      properties: { query: { type: 'string' } },
      required: ['query'],
    });
    expect(nullableRoot).toEqual({
      type: 'object',
      properties: { query: { type: 'string' } },
      required: ['query'],
    });
  });

  it('filters incompatible union branches and keeps parent type beside anyOf', () => {
    const result = normalizeKimiToolSchema({
      type: 'object',
      properties: {
        text: { type: 'string', anyOf: [{ type: 'string', maxLength: 5 }, { type: 'null' }] },
        ranged: { type: 'string', anyOf: [{ maxLength: 5 }, { minLength: 2 }] },
        multi: { type: ['string', 'null'], oneOf: [{ type: 'string' }, { type: 'number' }, { type: 'null' }] },
      },
    });
    expect(prop(result, 'text')).toEqual({ type: 'string', anyOf: [{ type: 'string', maxLength: 5 }] });
    expect(prop(result, 'ranged')).toEqual({
      type: 'string',
      anyOf: [{ type: 'string', maxLength: 5 }, { type: 'string', minLength: 2 }],
    });
    expect(prop(result, 'multi')).toEqual({ anyOf: [{ type: 'string' }, { type: 'null' }] });
  });

  it('completes a missing object type when properties sit beside anyOf', () => {
    const result = normalizeKimiToolSchema({
      properties: {
        target: {
          properties: { app: { type: 'string' } },
          anyOf: [{ required: ['app'] }],
        },
      },
    });
    expect(result['type']).toBe('object');
    expect(prop(result, 'target')['type']).toBe('object');
    expect(prop(result, 'target')['anyOf']).toEqual([{ type: 'object', required: ['app'] }]);
  });
});

describe('derefJsonSchema and recursive schemas', () => {
  it('inlines local pointers, anchors, percent-encoded segments, and array indices', () => {
    const result = normalizeKimiToolSchema({
      type: 'object',
      properties: {
        direct: { $ref: '#/$defs/a~1b~0c' },
        encoded: { $ref: '#/$defs/special%20name' },
        indexed: { $ref: '#/$defs/List/anyOf/0' },
        anchored: { $ref: '#myAnchor' },
      },
      $defs: {
        'a/b~c': { type: 'string' },
        'special name': { type: 'integer' },
        List: { anyOf: [{ type: 'boolean' }, { type: 'null' }] },
        Anchored: { $anchor: 'myAnchor', type: 'number' },
      },
    });
    expect(result['$defs']).toBeUndefined();
    expect(collectRefs(result)).toEqual([]);
    expect(prop(result, 'direct')).toEqual({ type: 'string' });
    expect(prop(result, 'encoded')).toEqual({ type: 'integer' });
    expect(prop(result, 'indexed')).toEqual({ type: 'boolean' });
    expect(prop(result, 'anchored')).toEqual({ type: 'number' });
  });

  it('conjoins $ref assertion siblings instead of overwriting target constraints', () => {
    const input = {
      type: 'object',
      properties: {
        val: {
          $ref: '#/$defs/Base',
          description: 'overridden description',
          anyOf: [{ maximum: 10 }],
        },
      },
      $defs: {
        Base: { type: 'number', description: 'base description', anyOf: [{ minimum: 0 }] },
      },
    };
    const result = normalizeKimiToolSchema(input);
    const val = prop(result, 'val');
    expect(val['description']).toBe('overridden description');
    expect(val['type']).toBeUndefined();
    const original = compile2020(input);
    const normalized = compile2020(result);
    for (const candidate of [{ val: -5 }, { val: 5 }, { val: 11 }]) {
      expect(normalized(candidate)).toBe(original(candidate));
    }
    expect(normalized({ val: -5 })).toBe(false);
    expect(normalized({ val: 5 })).toBe(true);
    expect(normalized({ val: 11 })).toBe(false);
  });

  it('preserves closed-object semantics when $ref has property siblings', () => {
    const input = {
      type: 'object',
      properties: {
        closed: {
          $ref: '#/$defs/Target',
          properties: { b: { type: 'string' } },
        },
      },
      $defs: {
        Target: {
          type: 'object',
          properties: { a: { type: 'number' } },
          additionalProperties: false,
        },
      },
    };
    const result = normalizeKimiToolSchema(input);
    const original = compile2020(input);
    const normalized = compile2020(result);
    expect(original({ closed: { a: 1 } })).toBe(true);
    expect(original({ closed: { a: 1, b: 'x' } })).toBe(false);
    expect(normalized({ closed: { a: 1 } })).toBe(true);
    expect(normalized({ closed: { a: 1, b: 'x' } })).toBe(false);
  });

  it('cuts off self-recursive refs without dangling refs or invalid required entries', () => {
    const result = normalizeKimiToolSchema({
      type: 'object',
      properties: { node: { $ref: '#/$defs/Node' } },
      $defs: {
        Node: {
          type: 'object',
          required: ['value', 'next'],
          properties: {
            value: { type: 'string' },
            next: { $ref: '#/$defs/Node' },
          },
        },
      },
    });
    expect(result['$defs']).toBeUndefined();
    expect(collectRefs(result)).toEqual([]);
    assertRequiredSubsetOfProperties(result);
    const node = prop(result, 'node');
    expect(node['type']).toBe('object');
    expect(node['required']).toEqual(['value', 'next']);
    expect(prop(node, 'next')['type']).toBe('object');
  });

  it('cuts off mutually recursive refs A -> B -> A with zero dangling refs', () => {
    const result = normalizeKimiToolSchema({
      type: 'object',
      properties: { root: { $ref: '#/$defs/A' } },
      $defs: {
        A: { type: 'object', properties: { b: { $ref: '#/$defs/B' } } },
        B: { type: 'object', properties: { a: { $ref: '#/$defs/A' } } },
      },
    });
    expect(result['$defs']).toBeUndefined();
    expect(collectRefs(result)).toEqual([]);
    assertRequiredSubsetOfProperties(result);
  });

  it('cuts off root self-references and indirect alias cycles', () => {
    const result = normalizeKimiToolSchema({
      type: 'object',
      properties: {
        self: { $ref: '#' },
        alias: { $ref: '#/$defs/Alias' },
      },
      $defs: {
        Alias: { $ref: '#/properties/self' },
      },
    });
    expect(collectRefs(result)).toEqual([]);
    assertRequiredSubsetOfProperties(result);
  });

  it('keeps multiple references to the same definition independent under sibling overrides', () => {
    const input = {
      type: 'object',
      properties: {
        first: { $ref: '#/$defs/Item', description: 'first' },
        second: { $ref: '#/$defs/Item', maxLength: 3 },
      },
      $defs: {
        Item: { type: 'string', minLength: 1, anyOf: [{ pattern: '^a' }, { pattern: '^b' }] },
      },
    };
    const result = normalizeKimiToolSchema(input);
    const validate = compile2020(result);
    expect(validate({ first: 'abcd', second: 'abc' })).toBe(true);
    expect(validate({ first: 'abcd', second: 'abcd' })).toBe(false);
    expect(validate({ first: '', second: 'abc' })).toBe(false);
    expect(prop(result, 'first')['description']).toBe('first');
    expect(prop(result, 'second')['description']).toBeUndefined();
    expect(collectRefs(result)).toEqual([]);
  });

  it('narrows number branches to integer when the parent type is integer', () => {
    const input = {
      type: 'object',
      properties: {
        count: { type: 'integer', anyOf: [{ type: 'number', minimum: 0 }, { type: 'string' }] },
        multi: { type: 'integer', oneOf: [{ type: ['number', 'null'], maximum: 10 }] },
      },
    };
    const result = normalizeKimiToolSchema(input);
    expect(prop(result, 'count')).toEqual({ type: 'integer', anyOf: [{ type: 'integer', minimum: 0 }] });
    expect(prop(result, 'multi')).toEqual({ type: 'integer', anyOf: [{ type: 'integer', maximum: 10 }] });
    const original = compile2020(input);
    const validate = compile2020(result);
    for (const count of [0, 3, -1, 2.5, 'a', null]) {
      expect(validate({ count, multi: 5 })).toBe(original({ count, multi: 5 }));
    }
    expect(validate({ count: 3, multi: 5 })).toBe(true);
    expect(validate({ count: 2.5, multi: 5 })).toBe(false);
  });

  it('dereferences properties whose names collide with schema keywords', () => {
    const result = normalizeKimiToolSchema({
      type: 'object',
      required: ['default', '$defs'],
      properties: {
        default: { $anchor: 'defaultProp', $ref: '#/$defs/Value' },
        const: { $ref: '#/$defs/Value' },
        enum: { $ref: '#/$defs/Value' },
        examples: { $ref: '#defaultProp' },
        $defs: { type: 'string' },
        definitions: { type: 'integer' },
        wrapper: {
          type: 'object',
          patternProperties: {
            '^x-': { $ref: '#/$defs/Value' },
          },
          dependencies: {
            a: ['b'],
            b: { $ref: '#/$defs/Value' },
          },
        },
      },
      $defs: {
        Value: { type: 'number' },
      },
    });
    expect(collectRefs(result)).toEqual([]);
    expect(result['$defs']).toBeUndefined();
    expect(result['required']).toEqual(['default', '$defs']);
    assertRequiredSubsetOfProperties(result);
    expect(prop(result, 'default')).toEqual({ type: 'number' });
    expect(prop(result, 'const')).toEqual({ type: 'number' });
    expect(prop(result, 'enum')).toEqual({ type: 'number' });
    expect(prop(result, 'examples')).toEqual({ type: 'number' });
    expect(prop(result, '$defs')).toEqual({ type: 'string' });
    expect(prop(result, 'definitions')).toEqual({ type: 'integer' });
    const wrapper = prop(result, 'wrapper');
    expect((wrapper['patternProperties'] as Record<string, Schema>)['^x-']).toEqual({ type: 'number' });
    expect((wrapper['dependencies'] as Record<string, unknown>)['a']).toEqual(['b']);
    expect((wrapper['dependencies'] as Record<string, unknown>)['b']).toEqual({ type: 'number' });
  });

  it('scopes anchors and fragment pointers to embedded $id resources', () => {
    const result = normalizeKimiToolSchema({
      type: 'object',
      $defs: {
        Node: { $anchor: 'node', type: 'string' },
      },
      properties: {
        outer: { $ref: '#node' },
        first: {
          $id: 'https://example.com/first',
          type: 'object',
          $defs: {
            Node: { $anchor: 'node', type: 'integer' },
            Leaf: { type: 'number' },
          },
          properties: {
            localAnchor: { $ref: '#node' },
            localPointer: { $ref: '#/$defs/Leaf' },
          },
        },
        second: {
          $id: 'https://example.com/second',
          type: 'object',
          $defs: {
            Node: { $anchor: 'node', type: 'boolean' },
          },
          properties: {
            localAnchor: { $ref: '#node' },
          },
        },
        crossResource: { $ref: 'https://example.com/first#node' },
      },
    });
    expect(collectRefs(result)).toEqual([]);
    expect(result['$defs']).toBeUndefined();
    expect(prop(result, 'outer')).toEqual({ type: 'string' });
    expect(prop(prop(result, 'first'), 'localAnchor')).toEqual({ type: 'integer' });
    expect(prop(prop(result, 'first'), 'localPointer')).toEqual({ type: 'number' });
    expect(prop(prop(result, 'second'), 'localAnchor')).toEqual({ type: 'boolean' });
    expect(prop(result, 'crossResource')).toEqual({ type: 'integer' });
  });

  it('preserves parent type when union branches contain allOf or not combinators', () => {
    const input = {
      type: 'object',
      properties: {
        val: {
          type: 'string',
          anyOf: [{ allOf: [{ minLength: 2 }] }, { not: { const: 'forbidden' } }],
        },
      },
    };
    const result = normalizeKimiToolSchema(input);
    expect(prop(result, 'val')).toEqual({
      type: 'string',
      anyOf: [
        { type: 'string', allOf: [{ type: 'string', minLength: 2 }] },
        { type: 'string', not: { type: 'string', const: 'forbidden' } },
      ],
    });
    const original = compile2020(input);
    const validate = compile2020(result);
    for (const val of ['ok', 'x', 'forbidden', 123, null, {}]) {
      expect(validate({ val })).toBe(original({ val }));
    }
    expect(validate({ val: 123 })).toBe(false);
  });

  it('treats $ref keys inside literal const, default, enum, and examples as data', () => {
    const literal = { $ref: '#/not-a-schema' };
    const result = derefJsonSchema({
      type: 'object',
      properties: {
        literal: {
          type: 'object',
          const: literal,
          default: literal,
          enum: [literal],
          examples: [literal],
        },
      },
    });
    expect(prop(result, 'literal')).toEqual({
      type: 'object',
      const: literal,
      default: literal,
      enum: [literal],
      examples: [literal],
    });
  });

  it('bounds expansion of high-fanout $defs DAGs', () => {
    const defs: Record<string, unknown> = { D0: { type: 'string' } };
    for (let i = 1; i <= 24; i++) {
      defs[`D${i}`] = {
        type: 'object',
        properties: {
          a: { $ref: `#/$defs/D${i - 1}` },
          b: { $ref: `#/$defs/D${i - 1}` },
        },
      };
    }
    const start = Date.now();
    const unused = normalizeKimiToolSchema({ type: 'object', properties: { ok: { type: 'string' } }, $defs: defs });
    const used = normalizeKimiToolSchema({
      type: 'object',
      properties: { deep: { $ref: '#/$defs/D24' } },
      $defs: defs,
    });
    expect(Date.now() - start).toBeLessThan(1000);
    expect(unused['$defs']).toBeUndefined();
    expect(used['$defs']).toBeUndefined();
    expect(collectRefs(used)).toEqual([]);
    expect(JSON.stringify(used).length).toBeLessThan(100_000);
  });
});

describe('normalizeKimiToolSchema required and tuple normalization', () => {
  it('sends boolean property schemas as object schemas wherever a tool declares properties', () => {
    const source = {
      type: 'object',
      properties: { kind: { const: 'inline', type: 'string' }, evidence: true, removed: false },
      required: ['kind', 'evidence'],
      additionalProperties: false,
    };
    const sent = {
      type: 'object',
      properties: { kind: { const: 'inline', type: 'string' }, evidence: { type: 'string' } },
      required: ['kind', 'evidence'],
      additionalProperties: false,
    };

    const result = normalizeKimiToolSchema({
      type: 'object',
      $defs: { Source: { oneOf: [source] } },
      properties: {
        direct: true,
        inline: source,
        union: { oneOf: [source] },
        ref: { $ref: '#/$defs/Source' },
        list: { type: 'array', items: source },
        map: { type: 'object', additionalProperties: source },
        nullable: { type: ['object', 'null'], properties: { value: true } },
        open: { type: 'object', additionalProperties: true },
      },
      required: ['direct'],
    });

    expect(result).toEqual({
      type: 'object',
      properties: {
        direct: { type: 'string' },
        inline: sent,
        union: { anyOf: [sent] },
        ref: { anyOf: [sent] },
        list: { type: 'array', items: sent },
        map: { type: 'object', additionalProperties: sent },
        nullable: {
          anyOf: [{ type: 'object', properties: { value: { type: 'string' } } }, { type: 'null' }],
        },
        open: { type: 'object', additionalProperties: true },
      },
      required: ['direct'],
    });
  });

  it('drops required names that are not declared in properties', () => {
    const result = normalizeKimiToolSchema({
      type: 'object',
      required: ['ghost'],
      properties: {
        workFlow: {
          type: 'array',
          items: {
            type: 'object',
            properties: { name: { type: 'string' } },
            required: ['name', 'codecType'],
          },
        },
        emptyReq: {
          type: 'object',
          properties: { a: { type: 'string' } },
          required: ['missing'],
        },
      },
    });
    assertRequiredSubsetOfProperties(result);
    expect(result['required']).toBeUndefined();
    expect((prop(result, 'workFlow')['items'] as Schema)['required']).toEqual(['name']);
    expect(prop(result, 'emptyReq')['required']).toBeUndefined();
    expect(normalizeKimiToolSchema({ type: 'object', required: ['value'] })).toEqual({
      type: 'object',
      required: ['value'],
    });
  });

  it('converts draft-07 tuple items arrays to prefixItems without losing positional types', () => {
    const input = {
      type: 'object',
      properties: {
        pair: {
          type: 'array',
          items: [{ type: 'string' }, { type: 'number' }],
          additionalItems: false,
        },
        openTuple: {
          type: 'array',
          items: [{ enum: ['head'] }],
          additionalItems: { type: 'number' },
        },
      },
    };
    const result = normalizeKimiToolSchema(input);
    const pair = prop(result, 'pair');
    expect(Array.isArray(pair['items'])).toBe(false);
    expect(pair['prefixItems']).toEqual([{ type: 'string' }, { type: 'number' }]);
    expect(pair['maxItems']).toBe(2);
    expect(pair['additionalItems']).toBeUndefined();
    const openTuple = prop(result, 'openTuple');
    expect(openTuple['prefixItems']).toEqual([{ type: 'string', enum: ['head'] }]);
    expect(openTuple['items']).toEqual({ type: 'number' });
    const validate = compile2020(result);
    expect(validate({ pair: ['x', 1] })).toBe(true);
    expect(validate({ pair: [1, 'x'] })).toBe(false);
    expect(validate({ pair: ['x', 1, 2] })).toBe(false);
  });
});

describe('normalizeKimiToolSchema on schemas MCP servers write by hand', () => {
  const parameter = (value: unknown, rest: Schema = {}): Schema =>
    prop(normalizeKimiToolSchema({ type: 'object', properties: { value }, ...rest }), 'value');

  it.each([
    {
      label: 'an anchor written the draft-06 way',
      ref: '#amount',
      defs: { amount: { $id: '#amount', type: 'number', minimum: 0 } },
    },
    {
      label: 'an anchor with a stray percent sign',
      ref: '#100%',
      defs: { amount: { $id: '#100%', type: 'number', minimum: 0 } },
    },
    {
      label: 'the address of an embedded schema',
      ref: 'https://schemas.example.test/amount',
      defs: { amount: { $id: 'https://schemas.example.test/amount', type: 'number', minimum: 0 } },
    },
    {
      label: 'the file name of an embedded schema',
      ref: 'amount.json',
      defs: { amount: { $id: 'amount.json', type: 'number', minimum: 0 } },
    },
  ])('replaces a reference to $label with what it points to', ({ ref, defs }) => {
    expect(parameter({ $ref: ref, description: 'Price' }, { $defs: defs })).toEqual({
      type: 'number',
      minimum: 0,
      description: 'Price',
    });
  });

  it.each(['#/$defs/missing', '#/$defs/known/title/text', '#nowhere'])(
    'keeps the rest of a parameter whose local reference %s leads nowhere',
    (ref) => {
      expect(
        parameter({ $ref: ref, description: 'Price', minimum: 1 }, { $defs: { known: { title: 'Known', type: 'string' } } }),
      ).toEqual({ type: 'number', description: 'Price', minimum: 1 });
    },
  );

  it('leaves a reference to another document for the API to resolve', () => {
    const $ref = 'https://schemas.example.test/elsewhere.json';
    expect(parameter({ $ref, description: 'Price' })).toEqual({ $ref, description: 'Price' });
  });

  it('follows references to schemas that accept everything or nothing', () => {
    const result = derefJsonSchema({
      properties: {
        any: { $ref: '#/$defs/any', description: 'Anything', minLength: 1 },
        none: { $ref: '#/$defs/none', description: 'Nothing', minLength: 1 },
      },
      $defs: { any: true, none: false },
    });

    expect(prop(result, 'any')).toEqual({ description: 'Anything', minLength: 1 });
    expect(prop(result, 'none')).toEqual({ description: 'Nothing', not: {} });
  });

  it.each([
    {
      label: 'a reference to plain text',
      schema: { title: 'Tool', properties: { value: { $ref: '#/title' } } },
      message: "Local $ref '#/title' must resolve to an object or boolean schema.",
    },
    {
      label: 'an unknown type name',
      schema: { properties: { value: { type: ['string', 'date'] } } },
      message: 'JSON Schema type array must contain valid type names.',
    },
  ])('refuses $label with a message that names the problem', ({ schema, message }) => {
    const normalize = () => normalizeKimiToolSchema({ type: 'object', ...schema });
    expect(normalize).toThrow(SyntaxRequestFormatError);
    expect(normalize).toThrow(message);
  });

  it('keeps the kind of a recursive value that never names its type', () => {
    const cut = '(Circular or depth-limited reference)';
    const $defs = {
      tree: { properties: { child: { $ref: '#/$defs/tree' } } },
      list: { items: { $ref: '#/$defs/list' } },
    };

    expect(prop(parameter({ $ref: '#/$defs/tree' }, { $defs }), 'child')).toEqual({ type: 'object', description: cut });
    expect(parameter({ $ref: '#/$defs/list' }, { $defs })['items']).toEqual({ type: 'array', description: cut });
  });

  it.each([
    {
      label: 'a tuple without a rule for further items',
      value: { type: 'array', items: [{ type: 'string' }, { type: 'number' }] },
      expected: { type: 'array', prefixItems: [{ type: 'string' }, { type: 'number' }] },
    },
    {
      label: 'a closed tuple',
      value: { type: 'array', prefixItems: [{ type: 'string' }, { type: 'number' }], items: false },
      expected: { type: 'array', prefixItems: [{ type: 'string' }, { type: 'number' }], maxItems: 2 },
    },
    {
      label: 'a closed tuple with a tighter limit',
      value: { type: 'array', prefixItems: [{ type: 'string' }, { type: 'number' }], items: false, maxItems: 1 },
      expected: { type: 'array', prefixItems: [{ type: 'string' }, { type: 'number' }], maxItems: 1 },
    },
    { label: 'a list that allows no items', value: { type: 'array', items: false }, expected: { type: 'array', maxItems: 0 } },
    { label: 'a list of anything', value: { type: 'array', items: true }, expected: { type: 'array' } },
    {
      label: 'several types with one fixed value',
      value: { type: ['string', 'null'], const: 'all' },
      expected: { type: 'string', const: 'all' },
    },
    {
      label: 'several types with values of one type',
      value: { type: ['string', 'number'], enum: ['a', 'b'] },
      expected: { type: 'string', enum: ['a', 'b'] },
    },
    {
      label: 'several types with alternatives for one of them',
      value: {
        type: ['string', 'number'],
        anyOf: [{ type: 'string', format: 'date' }, { type: 'string', maxLength: 4 }, { type: 'number', minimum: 1 }],
      },
      expected: {
        anyOf: [
          { type: 'string', anyOf: [{ type: 'string', format: 'date' }, { type: 'string', maxLength: 4 }] },
          { type: 'number', minimum: 1 },
        ],
      },
    },
    {
      label: 'an alternative that accepts everything',
      value: { type: 'string', anyOf: [true, { type: 'number' }] },
      expected: { type: 'string', anyOf: [{ type: 'string' }] },
    },
    {
      label: 'fixed alternatives of the wrong type',
      value: { type: 'string', anyOf: [{ const: 'auto' }, { const: 1 }] },
      expected: { type: 'string', anyOf: [{ type: 'string', const: 'auto' }] },
    },
    {
      label: 'nested alternatives of the wrong type',
      value: { type: 'integer', anyOf: [{ anyOf: [{ type: 'string' }, { type: 'number', minimum: 1 }] }] },
      expected: { type: 'integer', anyOf: [{ anyOf: [{ type: 'integer', minimum: 1 }] }] },
    },
    {
      label: 'fixed objects',
      value: { enum: [{ mode: 'fast' }, { mode: 'slow' }] },
      expected: { type: 'object', enum: [{ mode: 'fast' }, { mode: 'slow' }] },
    },
    {
      label: 'values of several types under another declared type',
      value: { type: 'string', enum: [1, true] },
      expected: { anyOf: [{ type: 'integer', enum: [1] }, { type: 'boolean', enum: [true] }] },
    },
  ])('rewrites $label into a form the API accepts', ({ value, expected }) => {
    expect(parameter(value)).toEqual(expected);
  });

  it('sends object parameters for a tool that declares another root type', () => {
    expect(normalizeKimiToolSchema({ type: ['string', 'null'] })).toEqual({ type: 'object' });
  });
});

describe('Kimi protocol schema isolation', () => {
  it('normalizes only Kimi wire payloads without mutating shared tool parameters', () => {
    const parameters = {
      type: 'object',
      properties: {
        payload: { description: 'arbitrary JSON' },
        mode: { enum: ['auto', 0, 1] },
        node: { $ref: '#/$defs/Node' },
      },
      $defs: {
        Node: { type: 'object', properties: { next: { $ref: '#/$defs/Node' } } },
      },
    };
    const snapshot = structuredClone(parameters);
    const mod = testModule<OpenAIOptions>({
      profile: { tools: [{ name: 'mcp_demo', description: 'demo', parameters }] },
    });

    const openAiReq = openAIProtocol.encode(mod);
    const openAiParams = (openAiReq.params['tools'] as Array<{ function: { parameters: Schema } }>)[0]!
      .function.parameters;
    expect(openAiParams).toEqual(snapshot);

    const kimiReq = kimiOpenAIProtocol.encode(mod);
    const kimiParams = (kimiReq.params['tools'] as Array<{ function: { parameters: Schema } }>)[0]!
      .function.parameters;
    expect(prop(kimiParams, 'payload')['type']).toBe('string');
    expect(prop(kimiParams, 'mode')['anyOf']).toBeDefined();
    expect(kimiParams['$defs']).toBeUndefined();
    expect(collectRefs(kimiParams)).toEqual([]);
    expect(parameters).toEqual(snapshot);
  });

  it('normalizes dynamically loaded root oneOf tools in system messages', () => {
    const parameters = {
      type: 'object',
      properties: { x: { type: 'number' }, y: { type: 'number' }, index: { type: 'integer' } },
      oneOf: [{ required: ['x', 'y'] }, { required: ['index'] }],
    };
    const snapshot = structuredClone(parameters);
    const mod = testModule<OpenAIOptions>({
      model: {
        spec: {
          provider: 'kimi',
          name: 'kimi-for-coding',
          capability: { tool_use: true, dynamically_loaded_tools: true },
        },
      },
      messages: [
        {
          role: 'system',
          content: [],
          tools: [{ name: 'mcp__demo__click', description: 'click', parameters }],
        },
      ],
    });

    const kimiReq = kimiOpenAIProtocol.encode(mod);
    const messages = kimiReq.params['messages'] as unknown as Array<Record<string, unknown>>;
    const dynamic = messages.find((message) => Array.isArray(message['tools']));
    const dynamicTools = dynamic?.['tools'] as Array<{ function: { parameters: Schema } }> | undefined;
    const sent = dynamicTools?.[0]?.function.parameters;
    expect(sent?.['type']).toBe('object');
    expect(sent?.['oneOf']).toBeUndefined();
    expect(sent?.['anyOf']).toHaveLength(2);
    expect(dynamic?.['content']).toBeUndefined();
    expect(parameters).toEqual(snapshot);
  });
});
