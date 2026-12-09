import { expect, test } from 'bun:test';

import { addedLinesFromDiff, findingKey, scanSource } from './anti-shell.mjs';

function rulesOf(findings) {
  return findings.map((finding) => finding.rule).toSorted();
}

test('flags an empty function body', () => {
  const findings = scanSource('src/noop.ts', 'export function noop(): void {}\n');
  expect(rulesOf(findings)).toEqual(['empty-function']);
});

test('flags an empty catch block', () => {
  const findings = scanSource(
    'src/catch.ts',
    'export function read(): void {\n  try {\n    throw new Error("x");\n  } catch {}\n}\n',
  );
  expect(rulesOf(findings)).toEqual(['empty-catch']);
});

test('flags TODO and placeholder comments', () => {
  const findings = scanSource(
    'src/todo.ts',
    '// TODO: finish this\nexport const x = 1;\n// 其余逻辑类似\n',
  );
  expect(rulesOf(findings)).toEqual(['marker', 'marker']);
});

test('flags lint and type suppressions', () => {
  const findings = scanSource(
    'src/suppress.ts',
    '// eslint-disable-next-line no-empty\nexport const x = 1;\n// @ts-ignore\nexport const y = 2;\n',
  );
  expect(rulesOf(findings)).toEqual(['suppression', 'suppression']);
});

test('flags an underscore-prefixed parameter even when it is read', () => {
  const findings = scanSource(
    'src/underscore.ts',
    'export function echo(_input: string): string {\n  return _input;\n}\n',
  );
  expect(rulesOf(findings)).toEqual(['underscore-param']);
});

test('flags a constant return that ignores every parameter', () => {
  const findings = scanSource(
    'src/order.ts',
    'export function syncOrder(order: string, db: string): boolean {\n  return true;\n}\n',
  );
  expect(rulesOf(findings)).toEqual(['constant-return', 'unused-param', 'unused-param']);
});

test('accepts a constructor whose empty body only declares parameter properties', () => {
  const findings = scanSource(
    'src/storage.ts',
    'export class Storage {\n  constructor(private readonly path: string) {}\n}\n',
  );
  expect(findings).toEqual([]);
});

test('flags an explicit empty constructor without parameter properties', () => {
  const findings = scanSource('src/storage.ts', 'export class Storage {\n  constructor() {}\n}\n');
  expect(rulesOf(findings)).toEqual(['empty-function']);
});

test('flags a constant object return that ignores its parameter', () => {
  const findings = scanSource(
    'src/result.ts',
    'export function save(input: string): { success: boolean } {\n  return { success: true };\n}\n',
  );
  expect(rulesOf(findings)).toEqual(['constant-return', 'unused-param']);
});

test('accepts an object return that uses its parameter', () => {
  const findings = scanSource(
    'src/result.ts',
    'export function save(input: string): { value: string } {\n  return { value: input };\n}\n',
  );
  expect(findings).toEqual([]);
});

test('flags a named arrow that ignores its parameter and returns a constant', () => {
  const findings = scanSource(
    'src/arrow.ts',
    'export const always = (input: string): boolean => true;\n',
  );
  expect(rulesOf(findings)).toEqual(['constant-return', 'unused-param']);
});

test('accepts an inline callback that returns a constant', () => {
  const findings = scanSource(
    'src/map.ts',
    "export const values = ['a'].map((input) => true);\n",
  );
  expect(findings).toEqual([]);
});

test('flags a method that ignores its parameter and returns a constant', () => {
  const findings = scanSource(
    'src/method.ts',
    'export class Checker {\n  check(input: string): boolean {\n    return true;\n  }\n}\n',
  );
  expect(rulesOf(findings)).toEqual(['constant-return', 'unused-param']);
});

test('accepts a function that reads its parameter', () => {
  const findings = scanSource(
    'src/trim.ts',
    'export function trim(input: string): string {\n  return input.trim();\n}\n',
  );
  expect(findings).toEqual([]);
});

test('does not apply structural rules to test files', () => {
  const findings = scanSource(
    'src/decoder.test.ts',
    'export const sink = { onFinish: () => {}, onError: () => {} };\n',
  );
  expect(findings).toEqual([]);
});

test('still scans comments in test files', () => {
  const findings = scanSource('src/decoder.test.ts', '// TODO: cover the error path\nexport const x = 1;\n');
  expect(rulesOf(findings)).toEqual(['marker']);
});

test('parses added line ranges from a unified diff', () => {
  const diff = [
    'diff --git a/src/a.ts b/src/a.ts',
    'index 1111111..2222222 100644',
    '--- a/src/a.ts',
    '+++ b/src/a.ts',
    '@@ -1,0 +2,3 @@',
    '+one',
    '+two',
    '+three',
    'diff --git a/src/b.ts b/src/b.ts',
    '--- a/src/b.ts',
    '+++ b/src/b.ts',
    '@@ -5 +7 @@',
    '+x',
  ].join('\n');
  const ranges = addedLinesFromDiff(diff);
  expect(ranges.get('src/a.ts')).toEqual([[2, 4]]);
  expect(ranges.get('src/b.ts')).toEqual([[7, 7]]);
});

test('scans both Vue script blocks with line offsets', () => {
  const source = [
    '<script>',
    'export function setup(): void {}',
    '</script>',
    '<script setup lang="ts">',
    'export const noop = (): void => {};',
    '</script>',
  ].join('\n');
  const findings = scanSource('src/App.vue', source);
  expect(findings.map((finding) => finding.rule)).toEqual(['empty-function', 'empty-function']);
  expect(findings[1]?.line).toBeGreaterThan(1);
});

test('keys a finding by rule and normalized changed line, not its absolute line number', () => {
  const first = { file: 'src/a.ts', rule: 'marker', line: 2, message: 'x' };
  const second = { ...first, line: 3 };
  const text = ['const a = 1;', '// TODO: finish', 'const b = 2;'].join('\n');
  const secondText = ['const a = 1;', 'const b = 2;', '// TODO:   finish'].join('\n');
  expect(findingKey(first, text)).toBe(findingKey(second, secondText));
  expect(findingKey(first, text)).not.toBe(findingKey(first, '// TODO:   other'));
});
