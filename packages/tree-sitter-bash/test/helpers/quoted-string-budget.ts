import assert from 'node:assert/strict';

import { descendantsOfType } from '#/node';
import { parse } from '#/parse';

const body = 'a'.repeat(500 * 1024);
const result = parse(`echo "${body}"`);
assert.equal(result.ok, true);
assert.equal(result.hasError, false);
const content = descendantsOfType(result.rootNode, 'string_content');
assert.equal(content.length, 1);
assert.equal(content[0]!.text, body);
process.stdout.write(String(content[0]!.text.length));
