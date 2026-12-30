import assert from 'node:assert/strict';

import { DEFAULT_TIMEOUT_MS } from '#/budget';
import { descendantsOfType } from '#/node';
import { parse } from '#/parse';

import { budgetInputs } from './budget-inputs';
import { assertTreeIntegrity } from './differential';

const name = process.argv[2];
assert(name === 'quoted' || name === 'singleLine' || name === 'manyLines' || name === 'nested');
const input = budgetInputs[name]();
const { source } = input;
assert.equal(DEFAULT_TIMEOUT_MS, 50);

if (name === 'manyLines') {
  const start = performance.now();
  const full = parse(source, { timeoutMs: Number.POSITIVE_INFINITY });
  const fullElapsed = performance.now() - start;
  assert.equal(full.ok, true);
  assert(fullElapsed < 250, `Full heredoc parse took ${fullElapsed} ms`);
}

const result = parse(source);
assert.equal(result.ok, true);
assertTreeIntegrity(result.rootNode, source);
if ('expectError' in input) {
  assert.equal(result.hasError, input.expectError);
  assert(descendantsOfType(result.rootNode, 'ERROR').length > 0);
} else {
  assert.equal(result.hasError, false);
  const content = descendantsOfType(result.rootNode, input.node);
  assert.equal(content.length, 1);
  assert.equal(content[0]!.text, input.content);
}
process.stdout.write(`${name}:${result.rootNode.text.length}`);
