import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';

import { afterEach, expect, test } from 'bun:test';

import {
  findViolations,
  routeBodySchemas,
} from '../../tools/review/check-strict-request-bodies.mjs';

const roots: string[] = [];

afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

function fixture(files: Record<string, string>): string {
  const root = mkdtempSync(join(tmpdir(), 'strict-request-bodies-'));
  roots.push(root);
  for (const [rel, content] of Object.entries(files)) {
    const target = join(root, rel);
    mkdirSync(dirname(target), { recursive: true });
    writeFileSync(target, content);
  }
  return root;
}

const ROUTE = 'packages/kap-server/src/routes/thing.ts';
const SCHEMAS = 'packages/kap-server/src/protocol/thing.ts';

test('reports a route body schema declared as a non-exported const', () => {
  const root = fixture({
    [ROUTE]: [
      "import { defineRoute } from '../middleware/defineRoute';",
      '',
      'export function register(app: unknown): void {',
      '  defineRoute({',
      "    method: 'POST',",
      "    path: '/thing',",
      '    body: localBodySchema,',
      '  });',
      '}',
      '',
    ].join('\n'),
    [SCHEMAS]: ['const localBodySchema = z.object({ name: z.string() });', ''].join('\n'),
  });

  const violations = findViolations(root);
  expect(violations.map((violation) => violation.name)).toEqual(['localBodySchema']);
  expect(violations[0]?.declaration?.replaceAll('\\', '/')).toBe(
    'packages/kap-server/src/protocol/thing.ts',
  );
});

test('accepts a strict route body schema declared as a non-exported const', () => {
  const root = fixture({
    [ROUTE]: ['const route = {', '  body: localBodySchema,', '};', ''].join('\n'),
    [SCHEMAS]: ['const localBodySchema = z.strictObject({ name: z.string() });', ''].join('\n'),
  });

  expect(findViolations(root)).toEqual([]);
});

test('reports a route body reference whose declaration cannot be found', () => {
  const root = fixture({
    [ROUTE]: ['const route = {', '  body: ghostBodySchema,', '};', ''].join('\n'),
  });

  const violations = findViolations(root);
  expect(violations).toHaveLength(1);
  expect(violations[0]?.name).toBe('ghostBodySchema');
  expect(violations[0]?.declaration).toBeUndefined();
});

test('does not treat a parameter type annotation or an expression as a route body', () => {
  const root = fixture({
    [ROUTE]: [
      'export type SearchBody = { query: string };',
      '',
      'function toQuery(body: SearchBody): string {',
      '  return body.query;',
      '}',
      '',
      'const ctx = {',
      '  body: parsed === undefined ? opts.body : parsed.data,',
      '};',
      '',
      'const other = {',
      '  body: Pick<SearchBody, "query">,',
      '};',
      '',
    ].join('\n'),
  });

  expect(routeBodySchemas(root).size).toBe(0);
  expect(findViolations(root)).toEqual([]);
});
