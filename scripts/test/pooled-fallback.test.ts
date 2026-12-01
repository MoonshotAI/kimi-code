import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { afterEach, expect, test } from 'bun:test';

import { pooledFallbackVerdict } from '../lib/pooled-fallback.mjs';

const dirs: string[] = [];

afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

function packageWith(files: string[]): string {
  const root = mkdtempSync(join(tmpdir(), 'pooled-fallback-'));
  dirs.push(root);
  mkdirSync(join(root, 'test'), { recursive: true });
  for (const file of files) writeFileSync(join(root, 'test', file), 'export {};\n');
  return root;
}

function failureBlock(root: string, rel: string, message: string): string {
  return [
    `${rel}:`,
    '1 | import { test } from "bun:test";',
    'error: ' + message,
    `      at <anonymous> (${join(root, rel)}:1:1)`,
    '(fail) something [0.19ms]',
    '',
  ].join('\n');
}

test('allows the fallback when every failure is an attributed selected file', () => {
  const root = packageWith(['a.test.ts', 'b.test.ts']);
  const output = failureBlock(root, 'test/a.test.ts', 'expect(received).toBe(expected)');

  const verdict = pooledFallbackVerdict({
    output,
    pkgDir: root,
    selectedRel: ['test/a.test.ts', 'test/b.test.ts'],
  });

  expect([...verdict.failing]).toEqual(['test/a.test.ts']);
  expect(verdict.candidates).toEqual(['test/a.test.ts']);
  expect(verdict.unattributed).toEqual([]);
  expect(verdict.ok).toBe(true);
});

test('keeps the pooled verdict when an error line belongs to no failing file', () => {
  const root = packageWith(['a.test.ts']);
  const output = [
    'error: Cannot find module "missing" from "preload"',
    '',
    failureBlock(root, 'test/a.test.ts', 'expect(received).toBe(expected)'),
  ].join('\n');

  const verdict = pooledFallbackVerdict({
    output,
    pkgDir: root,
    selectedRel: ['test/a.test.ts'],
  });

  expect(verdict.unattributed).toEqual(['error: Cannot find module "missing" from "preload"']);
  expect(verdict.ok).toBe(false);
});

test('keeps the pooled verdict when a failing file was not selected', () => {
  const root = packageWith(['a.test.ts', 'heavy.test.ts']);
  const output = failureBlock(root, 'test/heavy.test.ts', 'expect(received).toBe(expected)');

  const verdict = pooledFallbackVerdict({
    output,
    pkgDir: root,
    selectedRel: ['test/a.test.ts'],
  });

  expect([...verdict.failing]).toEqual(['test/heavy.test.ts']);
  expect(verdict.candidates).toEqual([]);
  expect(verdict.ok).toBe(false);
});

test('an unhandled error inside a failing file block stays attributed', () => {
  const root = packageWith(['a.test.ts']);
  const output = [
    'test/a.test.ts:',
    '',
    '# Unhandled error between tests',
    'error: import time boom',
    `      at ${join(root, 'test/a.test.ts')}:2:11`,
    '',
  ].join('\n');

  const verdict = pooledFallbackVerdict({
    output,
    pkgDir: root,
    selectedRel: ['test/a.test.ts'],
  });

  expect(verdict.unattributed).toEqual([]);
  expect(verdict.ok).toBe(true);
});
