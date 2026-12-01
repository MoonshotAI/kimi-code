import { describe, expect, it } from 'bun:test';

import { BashParserService } from '#/app/bashParser/bashParserService';
import { analyzeBashReadOnly } from '#/agent/permissionPolicy/policies/bash-read-only';

const parser = new BashParserService();

function analyze(command: string): ReturnType<typeof analyzeBashReadOnly> {
  const parsed = parser.parse(command);
  expect(parsed.ok).toBe(true);
  return analyzeBashReadOnly(parsed);
}

describe('bash read-only short option value table', () => {
  it.each([
    'column -o out.txt',
    'column -oout.txt',
    'column -t -o out.txt < in',
    'column -to out.txt',
    'sort -o out.txt notes.txt',
    'uniq -o out.txt',
    'uniq -io out.txt',
    'tee out.txt',
  ])('rejects a short option that writes a file: %s', (command) => {
    expect(analyze(command).rejection).toBeDefined();
  });

  it.each([
    'cat -j notes.txt',
    'ls -j notes.txt',
    'head -5 notes.txt',
    'column -Z notes.txt',
    'cut -Q notes.txt',
  ])('rejects an unknown short option: %s', (command) => {
    expect(analyze(command).rejection).toBeDefined();
  });

  it('rejects a value short option without a value', () => {
    expect(analyze('head -n').rejection).toBeDefined();
  });

  it.each([
    ['ls -la', []],
    ['cat -n notes.txt', ['notes.txt']],
    ['head -n 5 notes.txt', ['notes.txt']],
    ['head -n5 notes.txt', ['notes.txt']],
    ['tail -c 10 notes.txt', ['notes.txt']],
    ['diff -r left right', ['left', 'right']],
    ['cut -d , -f 1 notes.csv', ['notes.csv']],
    ['column -t -s , notes.csv', ['notes.csv']],
  ])('keeps approving a known short option: %s', (command, paths) => {
    const analysis = analyze(command);
    expect(analysis.rejection).toBeUndefined();
    expect(analysis.paths).toEqual(paths);
  });
});
